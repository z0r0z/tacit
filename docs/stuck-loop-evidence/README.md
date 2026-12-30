# Stuck-loop dry-run evidence

Captured at `2026-11-30T14:55:16Z` from the public TAC/BTC endpoints at `https://api.tacit.finance`. The compact source fields used by the tool are in [`book-live.json`](./book-live.json). The run used `FB_LP_STUCK_LOOP=dry` and synthetic, labelled notes.

The notes are explicitly synthetic and contain no private material. The tool installs fake send adapters that fail if called; both runs reported `send_adapter_calls: 0`, `key_reads: 0`, and `transactions: 0`.

## Captured live book

The API returned 9 current bids and 71 asks. The apparent crossed quote came from a manual bid (`1234.031`) with no watchtower; stuck-loop sales deliberately use only auto bids. The actionable best bid is `176`, the best ask is `1137.997598`, and the actionable book is not crossed. Expired, claimed, closed and zero-remaining rows are filtered by the shared book builder. No provider key is loaded, so the evidence has no self order; the synthetic notes are not book orders.

Calibrated limits are derived from that actionable market: `floorUnit = best auto bid × 95% = 167.2`; `maxBuyUnit = best ask × 103% = 1172.137526`; actionable mid `656.998799`. The spread is still too wide for a safe sell-and-buy-back, but a realistically funded proceeds case now plans the live ask as a buy.

| Limits | Input | Planned action | Price (sats/TAC) | Size | Recovered bps | Reason |
|---|---|---:|---:|---:|---:|---|
| floor 167.2 / max buy 1172.137526 | Synthetic 100 TAC stuck note | `hold` | — | 100 TAC | 0 | Auto bid/ask spread cannot recover 90% |
| floor 167.2 / max buy 1172.137526 | Listing fallback projection | `hold` | — | 100 TAC | 0 | Same asks; bids withheld to exercise fallback |
| floor 167.2 / max buy 1172.137526 | Expired listing | `cancel` | — | 100 TAC open | — | TTL elapsed |
| floor 167.2 / max buy 1172.137526 | 455,235 sats proceeds | `buy` | 1137.997598 | 400.0316 TAC | — | Takes the cheapest eligible whole preauth sale |
| floor 167.2 / max buy 1172.137526 | Clean synthetic note | `bridge-home` | — | 100 TAC | — | Dry-run only |
| example: floor 100 / max buy 110 | Short comparison | `hold` / `hold-proceeds` | — | — | 0 | No ask is within the example buy ceiling |

## Synthetic clearing book

This comparison book has a 100 TAC bid at `120` (above the `100` floor) and a 500 TAC ask at `90` (within the `110` buy ceiling). For the listing fallback row, the same ask is retained and the instant bid is withheld.

| Limits | Input | Planned action | Price (sats/TAC) | Size | Recovered bps | Reason |
|---|---|---:|---:|---:|---:|---|
| floor 100 / max buy 110 | Synthetic 100 TAC stuck note | `sell` | 120 | 100 TAC | 10,000 | Full single-bid fill and recoverable buy-back |
| floor 100 / max buy 110 | Listing fallback projection | `list` | 100 | 100 TAC | 9,333 | Above the 9,000 bps minimum |
| floor 100 / max buy 110 | Expired listing | `cancel` | — | 100 TAC open | — | TTL elapsed |
| floor 100 / max buy 110 | 10,000 sats proceeds | `buy` | 90 | 111.11111111 TAC | — | Ask is within the buy ceiling |
| floor 100 / max buy 110 | Clean synthetic note | `bridge-home` | — | 100 TAC | — | Dry-run only |

## Reproduction

```sh
node tools/stuck-loop-dryrun.mjs --book live --save docs/stuck-loop-evidence/book-live.json
node tools/stuck-loop-dryrun.mjs --book clearing
node --test tests/fastbridge-lp-*.test.mjs
```
