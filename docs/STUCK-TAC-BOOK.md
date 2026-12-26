# stuck TAC: order book

Pull request title: `stuck TAC: fuluyan8866`

Payout Ethereum address: `0x601Cb7712F86a279d0fBd5F6bAD26407DdEA1c26` (`rengelao9.wei`)

Option B. A fast-bridge provider that takes any TAC ends up holding Bitcoin notes the regular bridge cannot burn (a pool exit, opcode 0x6d, or a history over the proof's bound). This loop sells those notes on the Bitcoin order book the trade page already uses, at a floor in the provider's own config, and buys back notes the bridge can carry. It does not change the pool, the verifying key, ads, or quotes. It is off unless `FB_LP_STUCK_BOOK` is `dry` or `on`.

## What it does

`fastbridge-lp/lib/stuck-book.mjs` plans one action a tick with `dapp/btc-book.js` (`planSell`, `planBuy`).

- A note is classed from the lineage verdict the bridge already returns (`tracked`/`traced` clean, `long`, `unprovable` through `shielded` for opcode 0x6c or 0x6d, anything else unprovable as its own stuck class). Unread is not sold.
- A clean note is not sold. A stuck note is sold whole. It is not split: a split adds a transfer, and a long history is already over the bound.
- A watchtower bid is taken only when the whole note fills at or above `floorUnit` (sats per TAC) and the sats, after the book's fee estimate, buy back at least `minRecoverBps` of the note at or under `maxBuyUnit`. A manual bid is not hit. If no watchtower bid qualifies, one note may be listed at `floorUnit` itself, never under it, and only when that same recovery check passes. `maxOpen` (default 1), `maxPerTickTac` and `maxPerDayTac` bound how much.
- Proceeds sit until an ask under the buy cap can take them. They are not spent on a dearer ask, and another sale does not start while they sit.
- A fill under the floor is a halt. A send whose reply is lost after it may have landed is a halt, and it is not sent again.
- `dry` alerts the plan and sends nothing. `on` sends only through `broadcast`. This process does not set one, so turning it on stores the order, alerts, and signs nothing.
- A bought note is classed again. Clean notes are listed on `/info` as `stuckBook.toBridge` for `tools/fastbridge-lp-bridge-home.mjs`. The loop does not run that tool. A bought note the bridge cannot carry is held and not listed again.

## Assumptions

- The provider starts with 10,000 TAC lendable and takes bridges of 100 TAC, or of 1,000, at 30 bps and no flat fee. Clean notes are bridged home, which is what the bridge-home tool already does. Stuck notes are not, until this loop buys a clean note.
- Of each hundred bridges, five are long (indices 0, 20, 40, 60, 80) and two are pool exits (10 and 50). Five percent is the count of 2026-11-22 (230 of 4,546). Two percent pool exits is an assumption; that count did not include them.
- The clearing book is a watchtower bid at the floor, 180 sats per TAC, and an ask at 192.10, the cheapest ask on the captured book `tests/fixtures/btc-book-tac-2026-09-29.json`. The buy cap is 250 and the recovery floor is 8,000 bps. Both books are deep enough that one note does not empty them.
- Bought-back TAC is counted as lendable once it is clean. One sat can be left over, under the dust limit, and is not spent.

## What a provider holds

TAC, from `holdingsOver` in the same module. "Without" is today's daemon. "With" is the loop on the clearing book.

| bridges | size | lendable without | stuck without | lendable with | bought back |
|---|---|---|---|---|---|
| 1 | 100 | 9,900.3000 | 100.0000 | 9,985.6722 | 85.3722 |
| 20 | 100 | 9,806.0000 | 200.0000 | 9,976.7496 | 170.7496 |
| 100 | 100 | 9,330.0000 | 700.0000 | 9,927.6366 | 597.6366 |
| 20 | 1,000 | 8,060.0000 | 2,000.0000 | 9,917.3711 | 1,857.3711 |

A hundred bridges carry 10,000 TAC. Seven of them are stuck (700 TAC). Without the loop the provider has 9,330 TAC left to lend. With it, 597.6366 of that 700 is bought back and 9,927.6366 is lendable. One sat is unspent. The 102.3634 TAC that does not return is the gap between 180 and 192.10 plus the book's fee estimate.

On the captured book itself nothing is spent for a 100 TAC note: there is no watchtower bid, and the proceeds cannot buy a whole lot and still clear 8,000 bps, so after 20 such bridges the provider still has 9,806 lendable and 200 stuck. A 1,000 TAC note is listed at 180 (preview recovery 8,727 bps, least fill 177,600 sats). With `maxOpen` 1, twenty bridges of 1,000 leave lendable unchanged at 8,060, one note listed, and 1,000 still free. Nothing is bought back until that listing fills.

## Risks, and what was not tested

- The daemon does not sign a book trade. `fulfilBidIntent` lives in the page. Until a broadcast is passed, `on` does not move a coin. The tests pass a broadcast that fills at the planned sats.
- A listing that never fills ties up one note (`maxOpen`). It is not cancelled here.
- The recovery check uses the book's fee estimate, not the fee a miner actually takes. A fill under the floor halts; it does not unwind a trade that already landed.
- Notes are not scanned while the reverse side is on, because that scan uses the same wallet. The loop then sells nothing.
- Not tested: a live mainnet or signet sale, a listing filling on the real book, bridge-home on a note this loop bought, the trace service under load, or a book that moves between the plan and the send. The captured book is the snapshot of 2026-09-29, not a live read.
