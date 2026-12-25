# Stuck TAC, priced by class and measured against the book — daffy.wei

Entry for the stuck TAC bounty (`docs/STUCK-TAC-BOUNTY.md`), options C with the holding policy of B: a provider prices
each stuck class on its own, the price is measured against the order book the TAC would really exit into, and what it
then holds has a stated way back. Nothing deployed changes; with no policy configured, every behaviour below is today's
exactly.

## The problem, as measured in the code

A provider that takes any TAC (`anyTac`) ends up holding Bitcoin TAC the regular bridge cannot carry home, so its
Ethereum-side capacity shrinks with every such bridge. A provider that screens refuses the holder instead. The one
price that exists today, `lineageBps`, has three gaps this entry closes:

- **A long history is free.** The screen (`lineageScreen`, `followed`) refuses only `unprovable` verdicts. A note with
  more than 255 transfers behind it — about 5% of unspent notes in the brief's count — passes a screening provider at
  the ordinary fee, and the provider cannot bridge it home either. That is the drain, at full size, unpriced.
- **One rate for every history.** A shielded-pool exit, a pool trade and a cross-out mint exit at different depths, but
  `lineageBps` names one number, and a quote priced at it settles any of them.
- **The number is a guess.** Nothing ties the rate to what selling the note actually returns.

## What this does

`dapp/stuck-tac.js` is a pure module, no imports, shared by page, daemon and tests:

- **Classes.** A verdict is `clean`, `long`, `arrived`, `pool`, `other`, `shielded` or `unread`; a lock is its worst
  note, and unread wins over everything, because a price never buys a guess.
- **Measured exit.** `exitQuote` walks the Bitcoin order book's bids from the highest, dropping closed and expired
  entries, repeated listings of one coin, bids under the provider's own floor, and fills under a bid's minimum. It
  returns exact proceeds in sats, the depth above the floor, what is unfilled past that depth, and the haircut against
  the best ask. Past the depth is `unfilled`, never a haircut invented for bids that are not there.
- **Policy.** Per class, `{ bps }` (a fixed add-on over the ordinary fee) or `{ marginBps }` (the measured haircut plus
  a margin, so the price moves with the depth in hand), a floor the provider reads in its own config, and
  `maxShareBps`, a cap on what share of its inventory may sit stuck. A class with no price, an unread note, an amount
  past the book's depth above the floor, and holdings past the cap are all refused with their reason. **The ordinary
  fee is never counted as covering the haircut**: it pays for the bridge, and counting it twice is how a provider that
  looks covered still drains.
- **Recovery.** `recoveryPlan` is the trace end to end: sell the stuck TAC into the bids above the floor, buy tracked
  TAC from the asks with the proceeds, bridge that home, lend it again — each leg at the book's prices, Bitcoin fees
  named per leg, and what the book cannot take left stuck and said so.
- **Numbers.** `simulate` gives a provider's holdings after N bridges, with and without the rule.

Wiring, all opt-in and backwards compatible:

- **Quote.** `POST /quote { amount, lineageClass }` answers at that class's add-on, sealed as a version-03 quote with
  the class digit under the MAC: a quote priced for a cheap class cannot be edited into one for a dearer lock.
  Version-01 and version-02 quotes read back exactly as they do today. `/info` carries `stuckBps` only when configured,
  and such a provider no longer says `anyTac`.
- **Screen.** `lineageScreen(vet, policy)`: with a policy, a stuck lock settles only under a quote priced for its own
  worst class, and only a class the provider names. A long lock no longer slips through at the ordinary fee, and an old
  single-rate quote, which names no class, does not settle a class-priced lock. Without a policy, the screen is
  byte-for-byte today's.
- **Page.** Terms read `stuckBps`; `quoteAll` asks for a class from providers that price it (single-rate providers are
  asked in their own words, as the fallback they already were); `aboveTerms` is judged with the class fee. A screening
  provider that prices classes is not given a priced class under a plain quote — the note is left out, the refusal
  names its class, and the Bridge tab (`fast/route.js`) asks for that class's quote and says on the receipt which
  history the note actually has, not always "the shielded pool".
- **Daemon.** `stuck` in the config (or `quote.stuckBps`) is read and validated — an unreadable policy stops the
  process — quotes price the class asked for, `/info` stops saying `anyTac`, and an alert fires when what class-priced
  swaps have left on Bitcoin passes the policy's share of inventory. The lock itself is screened by class there too:
  the daemon already loads the page's tacit namespace, whose `bridgeUx().lineage` is the vet the page provider
  screens with, and the screen is the same `lineageScreen` (it lives in `stuck-tac.js` for that), so a lock sent
  straight to the API settles only under a quote priced for its own worst class; a policy whose vet cannot be had
  stops the process. Margin-priced classes are validated but not quotable by the daemon, which has no book feed; it
  quotes the fixed `bps` classes.

## The numbers, on the saved book

`tests/fixtures/btc-book-tac-2026-09-29.json`, floor 100 sat/TAC. Asks 212.09 sat/TAC. Bids above the floor total
**762.07730662 TAC** (209.99 / 207.90 / 203.74 / 195.01 sat/TAC); one closed bid at the ask and one bid of 10,000 TAC at
0.198 sat/TAC are not depth and are dropped.

| sell | proceeds | measured haircut |
| --- | --- | --- |
| 10 TAC | 2,099 sats | 103 bps |
| 100 TAC | 20,534 sats | 318 bps |
| 500 TAC | 101,755 sats | 404 bps |
| 1,000 TAC | 152,863 sats for 762.08 TAC filled, 237.92 TAC unfilled | 542 bps on the filled part |

Recovery trace, 500 TAC stuck: sell for 101,755 sats, fees 3,000 sats (two Bitcoin legs and the bridge home at the
bridge's own ~1,000 sats a step, `docs/BRIDGE.md`), buy **465.63489330 tracked TAC** back, bridge it home, lend it
again. Realised loss 687 bps of the sold face, fees included; 9,313 bps of the stuck face is lendable again. At
100 TAC the realised loss is 1,733 bps: under a few hundred TAC the fixed Bitcoin fees, not the haircut, are the loss,
so recovery is a batch operation and the policy cap is what tells a provider when to batch. At 1,000 TAC, 237.92 TAC
stays stuck past the book's depth and is reported as such, not assumed sold.

Provider after N bridges (start 100,000 TAC lendable, bridges of 100 TAC, 93% clean / 5% long / 2% shielded, haircut
542 bps — the measured haircut at the book's whole depth — add-on 650 bps):

| | pool side after | stuck held | expected loss | add-ons kept | net |
| --- | --- | --- | --- | --- | --- |
| N=1,000, no rule | 93,000 | 7,000 | 379.4 | 0 | −379.4 |
| N=1,000, this rule | 93,455 | 7,000 | 379.4 | 455 | +75.6 |
| N=100, no rule | 99,300 | 700 | 56 | 0 | −56 |
| N=100, this rule | 99,345.5 | 700 | 56 | 63 | +7 |

A class the provider does not price is refused and moves nothing: with only `long` priced, 2,000 of the 7,000 stuck
face above is refused rather than drained.

## The same measurement on the live book, 2026-12-25

Read read-only from the public book the pages use (`api.tacit.finance/assets/<TAC>/preauth-sales?network=mainnet&view=book`
and `.../bid-intents?network=mainnet`, no credentials): 84 asks, best ask **2,028 sat/TAC** — about ten times the saved
book's 212 — and only **2 bids**: 1,000 TAC at 1,500 sat/TAC (minimum fill 100 TAC) and 3,000 TAC at 1,000 sat/TAC
(minimum fill 300 TAC). Depth above a 100 sat/TAC floor is 4,000 TAC, deeper than September's 762, but the spread is
far wider: selling 100, 500 or 1,000 TAC measures a **2,604 bps** haircut against the ask, and 10 TAC does not fill at
all (under both bids' minimums). Recovery of 500 TAC at those prices returns 368.34 tracked TAC — 7,367 bps of face,
realised loss 2,633 bps, against 9,313 bps restored on the saved book.

That is the argument for the mechanism over any number in this write-up: a fixed add-on set from the September book
(the 650 bps example below) would underprice today's exit by about 2,000 bps. `marginBps` over a fresh book, or a
fixed `bps` re-measured when the book moves, is the rule; the numbers are a snapshot and say so.

## Assumptions

- The book's bids take a stuck note at the price they name for TAC. The measured haircut is therefore the exit spread
  and depth against the ask, not a class discount the book itself quotes; if buyers learn to discount stuck notes,
  `marginBps` over a fresh book is where that lands, and a fixed `bps` set from today's book goes stale. The example
  add-on above (650 bps) is the measured 542 plus about 100 of margin, stated as a choice, not a measurement.
- Class shares in the simulation use the brief's 5% long count and an assumed 2% shielded; the brief did not count
  pool exits.
- Bitcoin fees are the bridge's published ~1,000 sats a step at 1–2 sat/vB. A fee spike widens the realised loss and
  pushes the batch size up; the plan names the fees so a caller can reprice them.

## Risks

- **Depth is thin.** 762 TAC above a 100 sat/TAC floor is the whole measured exit. A provider that prices classes but
  sets no cap can still accumulate stuck TAC faster than the book takes it back; that is what `maxShareBps` is for,
  and a policy without it is only half the rule.
- **The daemon screens, the margin does not quote there.** The daemon screens locks by class with the page's own vet
  (above), but a `marginBps` class still cannot be quoted by it for want of a book feed, so a daemon provider names
  fixed `bps` — and a fixed number goes stale, as the live book below shows.
- **Ads do not carry `stuckBps` yet.** An ad member a page does not know hides the provider, so `stuckBps` travels in
  `/info` (direct HTTP providers) first; board discovery learns it when `AD_MEMBERS` and the pages ship it, the same
  rollout `lineageBps` used. Until then a board provider's class prices are not discovered, and the single-rate
  fallback is what the page asks it for.
- **A cheaper class is still a class.** The screen binds a lock to its worst class, so a lock mixing a long note with
  a shielded one prices as shielded. That is deliberate — the provider holds both — but it means holders pay for their
  worst note, and splitting notes before bridging is on them.

## What was not tested

No mainnet fill, no live bridge-home of bought-back TAC, and no signet run: the recovery trace is priced on the book,
not executed. The daemon's cap alert and its class screen are not exercised against a live daemon (the screen itself
is the tested `lineageScreen`; the vet wiring is the page provider's own). The Ethereum fork harness
(`tests/fastbridge-fork.mjs`) was not run: it needs the SP1 exec-stdin binary built from `tests/exec-stdin`
(Rust/SP1, not present) plus anvil and a fork RPC, and it exercises neither class quotes nor the screen. What is tested is offline and exact: `tests/stuck-tac.test.mjs` (classes, the book at
10/100/500/1,000 TAC, policy refusals, the version-03 seal and its MAC, the screen both ways, `followed` with and
without named classes, the recovery trace, the simulation), and the suites this touches — `fastbridge-route`,
`fastbridge-lineage-fee`, `fastbridge-wire`, `fastbridge-client`, `fastbridge-sim` — pass unchanged in behaviour where
no policy is configured.
