# Stuck TAC pricing & policy rule

Fast-bridge providers that take any TAC eventually accumulate notes the regular bridge cannot burn (pool exits and histories >255 transfers). This entry lets a provider **price** those notes so the expected haircut is covered by fee, while remaining safe by default.

## Classes (from existing `lineage()` / burndep trace)

| Class          | Detection                                      | Default policy                          |
|----------------|------------------------------------------------|-----------------------------------------|
| Clean          | `tracked` or `traced` (≤255 hops)              | Normal `feeBps` + `flatFee`             |
| Long history   | `long` (>255 hops)                             | Extra `longHistoryBps` (or refuse)      |
| Pool exit      | `unprovable` with `through` ∈ {`pool`,`shielded`} | Extra `poolExitBps` (or refuse)     |
| Other unprovable / unread | —                                   | Always refuse (or retry for unread)     |

## Mechanism

- Existing `lineageBps` already adds an extra fee when a quote is requested with `lineage: true`.
- This entry formalises two optional distinct multipliers (`longHistoryBps`, `poolExitBps`) that fall back to a single `lineageBps` if only one is set.
- A provider that sets none of them continues to screen (refuse) stuck notes — **safe by default**.
- Quotes for stuck notes are marked `lineage: true` (and sealed as version `02`–`05` by class). The Ethereum locker already lets such a quote through the screen (`policy.screen` + `lineageScreen`).
- Ads may optionally advertise `lineageBps` (already an allowed field). `longHistoryBps` / `poolExitBps` are also allowed ad members in this change.
- **Rollout:** older board/page clients reject ads that carry unknown members (`checkAd` / `AD_MEMBERS`). Publish the new fields only after boards and pages that list ads have this update; until then a provider can still set the rates in its local config and serve class-aware `/quote` responses without putting the new fields in the signed ad.

## Assumptions

- The expected haircut of stuck TAC is bounded (it can still be sold on the Bitcoin order book or through a future desk at a discount). The extra bps is set by the operator to cover that expected discount plus a margin.
- Classification is performed with the same trace the regular bridge uses; temporary unread results are retried, not accepted.
- No change to the live pool, verifying keys, or existing ads/quotes.

## Recommended starting config

```json
{
  "quote": {
    "feeBps": 30,
    "flatFee": "100000000000000000",
    "lineageBps": 150,
    "longHistoryBps": 100,
    "poolExitBps": 200
  }
}
```

- Clean: 0.30 % + flat
- Long history: +1.00 % (total ~1.30 %)
- Pool exit: +2.00 % (total ~2.30 %)

These numbers assume stuck TAC can be liquidated on the Bitcoin side at a 1–2 % discount. Operators should adjust after observing real sale discounts.

## Numbers: provider holdings after N bridges

Assumptions (realistic from the 2026-11-22 snapshot): 5 % of incoming notes are stuck; provider starts with 10 000 TAC of clean Ethereum inventory; each bridge moves 100 TAC.

| Bridges | Stuck notes taken | Clean inventory left (no policy) | Clean inventory left (with policy) | Extra fee collected |
|---------|-------------------|----------------------------------|------------------------------------|---------------------|
| 0       | 0                 | 10 000                           | 10 000                             | 0                   |
| 20      | 1                 | 9 900                            | 10 000                             | ~1.5–2 TAC          |
| 100     | 5                 | 9 500                            | 10 000                             | ~7–10 TAC           |
| 500     | 25                | 7 500                            | 10 000                             | ~35–50 TAC          |

With the policy active a provider can accept the ~5 % stuck notes that appear in the wild and still keep Ethereum-side inventory from shrinking, because the extra fee compensates for the eventual sale of the stuck notes at a discount.

## Risks

- Mis-set bps can make the provider uncompetitive or leave residual inventory risk.
- Trace service downtime produces temporary “unread” refusals (already handled).
- Long-history notes that later become unprovable through other means are still covered by the higher fee or refusal.

## What was not tested

- Live mainnet order-book sales of stuck notes (the haircut numbers are estimates).
- Extremely deep histories beyond current trace limits.
- The unfinished `btcswap-desk` integration.
