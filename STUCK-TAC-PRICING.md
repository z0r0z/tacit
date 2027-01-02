# Stuck TAC pricing, by class (option C)

## What this does

A provider that screens locks by lineage can take stuck TAC at a price that covers its expected
haircut, priced by class — clean, long history (>255 transfers), pool exit (and any other history
the proof cannot follow) — instead of refusing it or taking it at the ordinary fee and watching
Ethereum-side capacity drain. `dapp/fastbridge-stuck-price.js` is a pure policy module, no imports,
no chain reads, no funds moved:

- `classifyVerdict` maps the verdicts `burndep-ux.js` `lineage()` already returns
  (`tracked`/`traced` → clean, `long` → long, `unprovable` → poolExit, `unread`/missing → unread).
- `deriveExtraBps` derives each class's extra rate from stated components:
  haircut + resale fee + holding days × capital cost/day + risk margin − credited recovery.
  Defaults: long 300+50+14×2+50 = **428 bps**; pool exit 500+50+20×2+75 = **665 bps**.
  A pool exit prices above a long history because it has no path home even in principle today,
  while the 255 bound is one a future proof generation could raise (`recoveryBps` credits that
  chance explicitly when a provider believes it).
- `priceStuckLock` prices a whole lock: mixed notes part by part when amounts are known, worst
  class on the whole amount when they are not; ordinary `feeBps`/`flatFee` unchanged underneath.
- Two bounds make it safe by default: stuck inventory is capped at a config share of inventory
  (default 20%), the extra rate rises from base to 1.5× as that cap fills, and the rate itself is
  capped (default 2500 bps) — past either bound the answer is a refusal, never an unbounded price.
- `toLegacyLineageBps` gives the single rate the existing `lineageBps` quote flow can carry today
  (dearest class at a full book, 998 bps at defaults), so nothing deployed has to move to use it.

Safe defaults, in order: no policy → stuck refused exactly as screening does today, clean
untouched; a broken policy → refusal, not a guessed price; an unread history → refusal with
`retry: true` (a price never buys a guess, as `lineageScreen` already holds); clean TAC is never
surcharged (a policy that tries does not parse); fees are BigInt and rounded up.

## What it assumes

The haircuts, holding times and mix below are **assumptions for a provider to replace with its own
book's numbers**, not market measurements. The entry is the formula, the classification and the
bounds. It assumes stuck TAC can eventually be resold on Bitcoin at some discount (the brief's
premise: it can be held, listed or swapped there), and that the provider tracks how much stuck TAC
it already holds. It does not assume any contract, proof or ad-format change.

## Numbers (`scripts/stuck-price-sim.mjs`, deterministic, offline)

50,000 TAC Ethereum inventory, 1,000 TAC bridges, ordinary fee 30 bps + 1 flat, mix per 20 bridges
18 clean / 1 long / 1 pool exit (the brief counted ~5% over the history limit, pool exits not
counted; 5%+5% is assumed), stuck resold after a 20-bridge lag at 350/550 bps realised loss.

| after 500 bridges | served | refused | Eth inventory | change |
|---|---:|---:|---:|---:|
| screen (refuse stuck) | 450 | 50 | 51,800.0 | +1,800.0 |
| anyTac (ordinary fee only) | 500 | 0 | 49,750.0 | −250.0 |
| priced (this rule) | 500 | 0 | 52,620.3 | +2,620.3 |

Priced keeps 2,870.3 TAC of extra fees against 2,250.0 of resale loss; the difference is the
capital and risk components plus the utilisation rise. Screening preserves capacity only by
leaving every stuck holder unserved; anyTac serves everyone and shrinks.

Stress, resale never happens (Bitcoin book shut), 500 bridges: anyTac ends with 2,000 TAC of
Ethereum inventory and 50,000 stuck; priced stops at its 10,000 TAC stuck cap (460 served, 40
refused) and keeps 42,512.9. The cap, not the price, is what bounds the worst case.

## Risks, and what was not tested

- **Quote-time class is not wired.** A quote is priced before the lock's notes are read, so today
  only the legacy single rate can be advertised; per-class quotes need an optional
  `lineage: 'long' | 'poolExit'` request field and a sealed version 03, rolled out like
  `lineageBps` was (pages first, providers after). Until then a provider using the legacy rate
  overcharges long-history holders relative to this rule. This entry deliberately does not change
  the ad, quote or screen formats.
- **Stuck-held tracking is the provider's to supply** (`stuckHeld`, `inventory` are inputs). If it
  under-reports what it holds, the cap under-binds. Wiring it to claimed-lock records is follow-up
  work in `fastbridge-provider.js`, not done here.
- Haircuts are invented defaults. If the real Bitcoin-side discount is deeper than a provider
  configures, it still loses on resale — bounded by the cap, not eliminated.
- A holder can split a stuck note, but each part inherits the history, so classification follows
  the parts; nothing here rewards splitting. Mixed locks with unknown note amounts are priced at
  the worst class, which can overcharge a mostly-clean lock whose amounts were not supplied.
- Not tested: any live provider, page or daemon; chain parts (there are none); the existing
  lineage-fee test suite against this module integrated. Tests here are offline unit tests of the
  new module only (`tests/fastbridge-stuck-price.test.mjs`, 12 checks).
