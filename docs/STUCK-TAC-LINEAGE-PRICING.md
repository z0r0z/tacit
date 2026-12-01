# Stuck TAC: opt-in recovery-floor pricing (option C)

This entry does **not** change a pool, verifier, Bitcoin envelope, bridge proof, or deployed contract. It prices inventory the provider may have to sell on Bitcoin, instead of lending near face value against every accepted TAC note. It does not make stuck TAC bridgeable or automatically sell/replenish inventory.

## Operator policy and deployment

Off by default. In a TAC provider's existing JSON config add:

~~~json
"lineagePricing": {
  "haircutBps": { "clean": 0, "long": 1000, "pool": 2500 },
  "costUnits": "10000000",
  "marginBps": 30
}
~~~

These are example assumptions, **not measured market recovery prices**. All monetary amounts are integer **1e-8 TAC units**, not ERC-20 wei. The example reserves 0.1 TAC per bridge plus 30 bps margin. Set the existing quote minAmount high enough to cover all enabled haircuts, reserves and margin (e.g. 100000000 = 1 TAC here); initialization fails otherwise. An absent/null class is refused. Explicit cost and margin are required, even if zero. A haircut of 10000 with zero margin makes that class unquoteable; haircut+margin above 10000 is rejected. Existing base fee/flat fee still apply as a second, possibly stricter, payout bound. No new package or remote service is introduced.

The daemon wires its already-loaded Tacit module's read-only bridge lineage reader only when this setting is present. The browser provider also accepts settings.lineagePricing with the same structure, using its existing vet callback; this entry does not add a configuration form. Existing configuration and quote bytes remain unchanged when the feature is absent.

POST /quote may include an optional lineageClass (clean, long, pool). Missing means the worst enabled haircut for old pages. This **hint is not trusted evidence**, is not a new mandatory protocol field, and is not serialized as authority in the quote seal. The existing v1 seal authenticates the actual gross input and payout. Admission independently verifies the actual lock output and its recovery floor; a fake clean hint cannot buy pool-origin TAC at the clean price. GET /info adds the optional lineagePricing object. Its legacy feeBps/flatFee advertise a conservative upper bound (maximum percentage and flat reserve plus two rounding units), so old routers do not discard a properly risk-priced quote as above the provider's own terms. The actual quote payout is authoritative. Explicit anyTac:false still wins, and partial class policies do not advertise anyTac:true. Old pages ignore it. Their anyTac capability is broad: a client with unsupported ancestry may already have spent a Bitcoin lock fee before being refused and waiting for its normal refund. Clients should preflight lineage and compare their actual quote, not infer unconditional eligibility from anyTac.

## Classification and arithmetic

Classify the **lock output**, not just the largest parent depth: merges can have a large distinct ancestor DAG even with individually short branches. Existing cross-lane validation and note-proof checks still run first.

- tracked or fully traced with lock hops <=254: clean. The provider's take and burn-home migration each add one transfer, leaving the verifier's 256-hop budget. No additional split/transfer is budgeted.
- fully traced with lock hops >=255: long.
- state long from the capped reader: incomplete, may hide a pool ancestor. It requires both long and pool floors and uses the worse haircut; if either is disabled, refuse. Request a default/worst quote for these notes; a cheaper long hint may be refused. This is conservative pricing of an incomplete history, **not a claim to have proven its origin**.
- unprovable through shielded or pool: pool-origin bucket. The reader groups 0x6c/0x6d and AMM/farm origins; this is intentionally broader than just opcode 0x6d.
- unread/missing/reader failure: retry without locking funds. arrived, other or future kinds: refuse, not guessed as pool exits.

For gross G, haircut h, margin m, cost reserve C (all basis points integers):

~~~text
payoutLimit = G - ceil(G * (h + m) / 10000) - C - guard
where guard = 1 base unit if h>0 and m>0, otherwise 0.
actual payout = min(existing fee quote payout, payoutLimit).
~~~

The aggregate ceiling plus guard covers ceil(G*h/10000)+ceil(G*m/10000), while keeping payout monotone for the existing capacity binary search. Separate ceilings can decrease payout by a unit when gross rises, so are deliberately not used for quote inversion. A nonpositive payout is refused. The same check runs on admission and before a not-yet-submitted EVM lock, including resume; known on-chain locks and submitted proof jobs continue through the existing monitor/refund path. A durable recoverySubmitted marker is written before each remote submission so a response-lost job cannot be abandoned on restart. Once any send may have happened, recovery-policy changes cannot revoke that monitor obligation. In-flight records from before opt-in are grandfathered (no recoveryChecked marker), since an older response-lost submission cannot be distinguished from never-sent. Drain/reconcile them before expecting all inventory to follow the new policy. The upstream reader caches resolved ancestry; rechecking enforces local economic policy, not a guarantee of a fresh network trace.

## Inventory evidence (offline model)

Run node fastbridge-lp/simulate-lineage-pricing.mjs. Starting EVM inventory 10000 TAC; each bridge takes 100 Bitcoin TAC; mix 80% clean, 10% long, 10% pool; assumed recovery 100/90/75%; base legacy fee 30 bps + 0.1 TAC. Costs are debited from model wealth; no sales are simulated.

| N | Legacy EVM left | Priced EVM left | Bitcoin clean / stuck face | Assumed stuck recovery | Legacy / priced net change |
|---|---:|---:|---:|---:|---:|
| 10 | 9004 | 9039.00000002 | 800 / 200 | 165 | -32 / +3.00000002 |
| 100 | 40 | 390.00000020 | 8000 / 2000 | 1650 | -320 / +30.00000020 |

This preserves an **assumed economic recovery floor**, not liquid Ethereum capacity forever. EVM balance still declines until a separate, operator-controlled sale/rebalance happens. If stuck notes recover only 50% instead, the priced model loses 61.99999998 TAC after 10 and 619.99999980 after 100. Haircuts therefore need a conservative bid/valuation and enough inventory limits; when no defensible floor exists, leave that class disabled. No common custody key is added; no automatic sale or change to live contracts occurs.

## Verification and limits

Pure property tests cover integer rounding/monotonicity, malformed configuration, all reader categories, capped-depth ambiguity, spoofed hints, and locked-output verification. Integration tests exercise v1 sealed quotes, service HTTP, reserve capacity, successful discounted swaps in the existing simulator, refusal before pool spend, changed policy on resume, and continued monitoring of a known on-chain lock. Existing fastbridge LP/wire/fee/preparation suites are regression checks. See tests/fastbridge-lineage-pricing*.test.mjs.

Build verification: use an LF checkout (git -c core.autocrlf=false worktree add --detach PATH HEAD), because the upstream chrome section parser is newline-sensitive. node build/build.mjs succeeds there; node build/build.mjs --verify-only checks the resulting fingerprints/preloads. Generated changes are cache-bust/preload references only; no vendor rebundle, new minified code or remote deploy is included. The browser-safety test now uses fileURLToPath instead of URL.pathname so it also runs on Windows paths containing spaces.

No mainnet transaction, live deployment, Bitcoin sale, fork/signet execution, or realized recovery/liquidity measurement was performed. The pure pricing and state-machine tests use offline synthetic inputs, not proof of current bids. Prices are operator assumptions; the classifier and its upstream cache/availability retain existing trust boundaries. Admission does not add a complete exposure ledger: the existing provider inventory/reservation bounds remain necessary.
