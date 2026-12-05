# Stuck TAC: bounded order-book recovery loop

This Option-B entry adds `fastbridge-lp/lib/stuck-loop.mjs` and `stuck-live.mjs`: a dry-first state machine and thin adapters over Tacit's existing signed order-book and Bridge-page functions. It classifies only the provider's Bitcoin TAC notes, bridges clean notes home, sells long-lineage or shielded-pool-exit notes whole at a configured floor, buys clean TAC back under a configured ceiling, and counts it as Ethereum inventory only after bridge-home reports a mint. Unread notes are never sold; other unprovable notes are held unless explicitly enabled. Pair providers continue to scan, skipping only outpoints named by an open forward/reverse swap.

Safety is the design: unset means off; bad configuration refuses startup; dry mode sends nothing; open listings, per-tick amount and UTC-day amount are capped; stale listings are cancelled; proceeds block another sale; and state is persisted before every external send. A bid claim or listing is not called paid until Bitcoin confirms the note spend and an output of exactly the planned sats to the provider. A missing signing/broadcast path, an uncertain send result, or a fill below the floor halts without retrying. No quote, ad, proof, contract or live-pool field changes.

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

Book liquidity may vanish, fees may rise, a purchased note may classify stuck, or bridge-home may wait for gas/proof/mint. Those states hold, quarantine or alert rather than assume success. Live mainnet/signet trading and a real bridge-home were not run. The pure planner, signed-adapter calls, confirmed-payout reconciliation, state journal, caps, TTL, dry/on guards, uncertain-send halt and holdings accounting were tested offline with stubs. Payout address: `0x7362ceb1453f97067f0f019a514b89ad9413c6a6` (replace if required before submission).
