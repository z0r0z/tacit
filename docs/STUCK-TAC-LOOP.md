# Stuck TAC: bounded order-book recovery loop

This Option-B entry adds `fastbridge-lp/lib/stuck-loop.mjs` and `stuck-live.mjs`: a dry-first state machine and thin adapters over Tacit's existing signed order-book and Bridge-page functions. It classifies only the provider's Bitcoin TAC notes, bridges clean notes home, sells long-lineage or shielded-pool-exit notes whole at a configured floor, buys clean TAC back under a configured ceiling, and counts it as Ethereum inventory only after bridge-home reports a mint. Unread notes are never sold; other unprovable notes are held unless explicitly enabled. Pair providers continue to scan, skipping only outpoints named by an open forward/reverse swap.

Safety is the design: unset means off; bad configuration refuses startup (`floorUnit` and `maxBuyUnit` must each be set, as positive numbers: the buy ceiling never falls back to the floor); dry mode sends nothing; open listings, per-tick amount and UTC-day amount are capped; stale listings are cancelled; proceeds block another sale; and state is persisted before every external send. A bid claim or listing is not called paid until Bitcoin confirms the note spend and an output of exactly the planned sats to the provider. A missing signing/broadcast path, an uncertain send result, a fill below the floor, or a listing or sale spent without a payment the loop can book halts and alerts, with the record kept (in `unbooked` when it cannot be booked). No quote, ad, proof, contract or live-pool field changes.

## Cancelling a listing (hard cancel)

Deleting a preauth sale from the book is only a soft cancel: the seller's pre-signed spend stays valid, and anyone who saved the listing can still complete it. So the loop's cancel is a hard cancel, the same one the dapp's own Cancel button makes: the listed note is first spent to the provider's own key (`buildAndBroadcastCXferMulti`, the whole amount to itself, that note only), which makes the pre-signed sale invalid, and the book's record is deleted after it (a 404 there changes nothing). A hard cancel costs one ordinary Bitcoin transfer fee. The cancelled listing moves to `closing` and is watched until the cancel confirms: if a buyer completed the sale first, that fill is booked like any other sale; if the cancel has not landed after `saleTimeoutSecs`, it is sent again. The cancel is idempotent: it sends nothing if the note is already spent, so a failed cancel (a node error, a 404) is retried next look and reported at most every 6 h, never a halt, and a cancel interrupted by a crash is simply sent again after the restart. The cancel intent is written on the listing before the spend is sent, so a spend that went out with its reply lost is still read as the cancel when it confirms. Until it does, a closing listing stays reserved against `maxOpen` and `maxPerDayTac` (also across a UTC day change), since a buyer may still take it; the reservation ends when the cancel confirms, or becomes a booked sale when a buyer's fill does.

## Interruptions, timeouts and fees

A crash in the middle of a send is resumed from the journal (`pending`) on restart. A cancel is sent again (see above). A list is looked up on the book (one live sale per outpoint) and on the chain: found, it is tracked as an open listing; never sent, its note is free again. A buy is looked up on the chain: if the sale's note was spent by a reveal paying the provider, the buy is booked; if it is unspent, or another buyer took it, the proceeds are still held. A sell found in the journal moves to the sales record. A bridge-home moves to the bridging record. Anything the adapters cannot answer halts and alerts, with the journal kept.

A sell waiting for its payment holds new sells, lists and buys for at most `saleTimeoutSecs` (default 24 h, unless its payment is already in the mempool). After that it moves to `lateSales`: it is still read every look and booked if paid, and its note is not offered again, but it no longer holds the loop. An unconfirmed list or buy in the journal halts after `saleTimeoutSecs`.

When fees are over `maxFee`, bridge-home waits `feeRetrySecs` (default 30 min) and the same look goes on to buy, sell or list; the wait is reported at most every 6 h, and cleared once a bridge-home goes. A note bought back is not quarantined until the bridge has a verdict on it: clean, it is bridged home; stuck, it is quarantined and never sold again; unread, it waits (`bought`) and is not sold.

## Clearing a halt

Stop the daemon, then run `node tools/stuck-loop-reset.mjs <data dir>` to see the halt, the journal and the held records, and add `--yes` to clear the halt. `--drop-pending` also moves an unresolved journal entry to `unbooked`; `--release <txid:vout>` lets a late, quarantined or bought note be offered again. The reset never removes a record of money not yet booked (open, closing, sales, unbooked) and is itself logged in the record's `resets`. There is no need to edit `data/upkeep/stuck-loop.json` by hand.

In a pair provider, `/info` shows the loop's mode and counts only (open, closing, selling, bridging, halted), never an open listing's outpoint, sale id or price.

## Holdings model

Assumptions: 10,000 TAC starts lendable; each bridge consumes 100 TAC; the provider receives 99.7 TAC after 30 bps; 5% of notes are long and 2% are pool exits (the latter is an assumption). Clean notes use today's bridge-home path. The successful-loop row assumes an immediate successful home mint after buyback, no book haircut and no sats dust. The lag row makes the important opposite assumption: home mint has not succeeded, so clean Bitcoin TAC remains non-lendable. Real thin-book fees and dust reduce recovery.

| 100-TAC bridges | Loop/home result | Ethereum lendable | Stuck BTC | Clean BTC awaiting home | Listed | Sats left | Bought and minted home |
|---:|---|---:|---:|---:|---:|---:|---:|
| 100 | without | 9,272.10 | 697.90 | 0 | 0 | 0 | 0 |
| 100 | with, home succeeds | 9,970.00 | 0 | 0 | 0 | 0 | 697.90 |
| 100 | with, home lags/fails | 9,272.10 | 0 | 697.90 | 0 | 0 | 0 |
| 1,000 (100 TAC each) | without | 2,721.00 | 6,979.00 | 0 | 0 | 0 | 0 |
| 10 (1,000 TAC each) | without | 9,272.10 | 697.90 | 0 | 0 | 0 | 0 |

`holdingsOver` exports this model and the tests assert the first three rows. The captured `tests/fixtures/btc-book-tac-2026-09-29.json` is intentionally treated as thin: when a 100-TAC sale cannot both clear the floor and recover `minRecoverBps`, the plan holds instead of overstating recovered inventory.

## Risks and untested work

Book liquidity may vanish, fees may rise, a purchased note may classify stuck, or bridge-home may wait for gas/proof/mint. Those states hold, quarantine or alert rather than assume success. Live mainnet/signet trading and a real bridge-home were not run. The pure planner, signed-adapter calls, confirmed-payout reconciliation, state journal, caps, TTL, dry/on guards, uncertain-send halt and holdings accounting were tested offline with stubs. Payout address: `0x7362ceb1453f97067f0f019a514b89ad9413c6a6`.
