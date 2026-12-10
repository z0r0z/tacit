# Stuck TAC: sell it at a floor, buy back what the bridge can carry

An entry for option B of [the stuck TAC bounty](STUCK-TAC-BOUNTY.md): a rebalance loop for a fast bridge provider. Nothing deployed changes, and no
ad, quote, request or reply changes. It is a tool the provider runs beside its daemon, the way it already runs `tools/fastbridge-lp-inventory.mjs` and
`tools/fastbridge-lp-bridge-home.mjs`.

## What it does

A provider that takes any TAC holds Bitcoin TAC the regular bridge cannot carry home. `tools/fastbridge-lp-stuck-sell.mjs` runs one loop:

1. **Sell.** Each stuck note in the inventory (by default the classes `shielded-pool exit` and `too long`) is listed whole on the Bitcoin order book
   (`publishPreauthSale`, the page's own instant listing). A whole note is listed by a signature alone, so listing costs no Bitcoin fee. The first
   price is the lowest other ask of 10 TAC or more (or `startSatsPerTac` on an empty book). After `stepSecs` with no sale and a cheaper ask on the book,
   or none at all, the price drops by at most `stepBps`. It never goes below `floorSatsPerTac`.
2. **Settle.** A listed note that is spent is read from its spending transaction. `SIGHASH_SINGLE` pairs the note's input with the output of the same
   index (1 in a take of one listing, 1+i for the i-th lot of a batch take). A sale is counted only when the spend is confirmed (a take signals
   RBF and can be replaced while it waits), the note's input carries the listing's own `0x83` signature, and that output pays the key's own script
   at least the price. Anything else that spends it is alerted, and never counted.
3. **Buy back.** What the sales brought in, and only that, buys asks on the same book. An ask is bought only if all of these hold: it is not
   this key's; it is at or under `buy.ceilingSatsPerTac`; it fits the budget, with a reserve kept for the take's fees; it is under the per-buy and
   per-day caps; and the bridge's own trace (`POST /reflection/burndep/trace`) answers `ok` for its note, with room for the one transfer the
   purchase adds (`hops + 1 ≤ buy.maxHops`, 200 by default against the proof's 255). The bought note is added to the inventory as `bridgeable`,
   and `tools/fastbridge-lp-bridge-home.mjs` carries it to the pool like any other.

`plan` and `tick` without `--send` read and say what they would do. `status` reads the state file. `resolve` settles by hand a buy that did not finish.

```
FB_LP_KEY=… EXPECT_ADDRESS=bc1q… node tools/fastbridge-lp-inventory.mjs            # classes every note (existing tool)
FB_LP_KEY=… EXPECT_ADDRESS=bc1q… node tools/fastbridge-lp-stuck-sell.mjs plan --config fastbridge-lp/config.stuck-sell.example.json
FB_LP_KEY=… EXPECT_ADDRESS=bc1q… node tools/fastbridge-lp-stuck-sell.mjs tick --send --watch --config my-stuck-sell.json
FB_LP_KEY=… EXPECT_ADDRESS=bc1q… node tools/fastbridge-lp-bridge-home.mjs start --send   # carries the bought notes home (existing tool)
```

## Safe by default

- **Nothing is signed without a floor.** With no `floorSatsPerTac`, the tool lists nothing; with no `buy.ceilingSatsPerTac` and `buy.enabled`, it buys nothing.
  `--send` needs `--config`. Buying is off by default.
- **A signed price is a standing offer.** The listing signature is `SIGHASH_SINGLE|ANYONECANPAY` with locktime 0. The book's expiry and its cancel only
  hide a listing: whoever kept the signature can take the note at that price until the note moves. So a note's price only goes down, the lowest price
  ever signed is the one on record, and the day's cap (`maxOfferedPerDayTac`) counts TAC newly offered, not TAC sold. The price is saved before it
  is signed, so a crash cannot leave a higher price on record than the one in circulation. `tests/fastbridge-lp-stuck-sell-sign.test.mjs` checks the real
  signature against a BIP143 digest computed in the test: it verifies at the planned price to the key's script, and not at one sat less or to another payee.
- **Caps.** At most `maxListedTac` is on offer at once, and at most `maxOfferedPerDayTac` is newly offered in a UTC day. One buy per look, each
  at most `buy.maxPerBuySats`, at most `buy.maxPerDaySats` a day, never more than the sales brought in. Each buy is charged its price plus
  `buy.feeReserveSats` (15,000 by default, several times what a take's commit and reveal cost at a few sat/vB), so the take fees come out of the
  proceeds too.
- **Raising the floor** stops new prices under it at once. A lapsed listing offered under the new floor is not put back; its old signature still
  stands until the note moves.
- **It does not touch what it did not list.** A note already in another listing of this key (a market maker on the same address) is left alone. So is
  a note in an opening listing or an atomic intent; every page of those is read, or nothing is listed. A note that does not open to the
  inventory's amount is left alone too.
- **A take that fails** before its commit returns its sats to the budget. A take that fails after it (or one cut short by a crash) keeps them
  counted as spent. It is alerted, and buying stays held until `resolve <sale> bought <txid> | nothing | lost`.
- **No new dependencies**, nothing remote but the book, the explorers and the trace the dapp already uses. The key is read from the environment
  and never printed, as in the other provider tools.

## Also in this change

`fastbridge-lp/lib/note-open.mjs` opens a note the key holds from its transaction alone, for a transfer (`T_CXFER`, `0x23`/`0x22`) and for a
purchase on the order book (`T_AXFER`, `0x26`/`0x3c`). The inventory and bridge-home tools opened only the first: a note the provider bought on the book was
reported as "envelope opcode 0x26" and never counted. Both now use it, and their behaviour on transfers is unchanged.
`tests/fastbridge-lp-note-open.test.mjs` builds each kind with the dapp's own crypto, the way `_takePreauthSale` builds the buyer's output. It
checks the key opens it, another key does not, and the take's derivation still matches.

## Numbers: what a provider can lend after N bridges

`node tools/fastbridge-lp-stuck-sell-model.mjs --markdown` (a model, not a measurement; every input is a flag). It assumes a 10,000 TAC start, bridges
of 100 TAC at a 30 bps fee, and 5.06% of the TAC taken stuck (230 of 4,546 notes on 2026-11-22, pool exits not counted). It takes a 1,600 sats/TAC
market (the live book on 2026-12-10 asked 1,600 to 1,700 for lots of 20 TAC and up), buys in lots of 300 TAC at the market plus 1%, and 3,000 sats a take.

| bridges | case | lendable on Ethereum | vs without | stuck TAC still held | TAC bought back | TAC lost to the haircut |
|---|---|---:|---:|---:|---:|---:|
| 100 | without the tool | 9,522.5 | 0.0 | 507.5 | 0.0 | 0.0 |
| 100 | sold at the market | 10,021.3 | 498.8 | 0.0 | 498.8 | 8.7 |
| 100 | sold at the floor (1000) | 9,832.8 | 310.3 | 0.0 | 310.3 | 197.2 |
| 100 | half sold, at the market | 9,771.9 | 249.4 | 253.8 | 249.4 | 4.4 |
| 1,000 | without the tool | 5,224.8 | 0.0 | 5,075.2 | 0.0 | 0.0 |
| 1,000 | sold at the market | 10,218.2 | 4,993.4 | 0.0 | 4,993.4 | 81.8 |
| 1,000 | sold at the floor (1000) | 8,345.0 | 3,120.2 | 0.0 | 3,120.2 | 1,955.0 |
| 1,000 | half sold, at the market | 7,720.6 | 2,495.8 | 2,537.6 | 2,495.8 | 41.8 |

Without the tool the provider's lending drains by the stuck share of every bridge. With it, the drain is the haircut: under 2% at the market, and
what the floor allows at worst. The bridge-home's own Bitcoin fees are the same in both cases and are left out.

## What it assumes

- The order book has buyers for the stuck notes at or above the floor, and sellers of notes the bridge can carry at or under the ceiling. Neither is
  guaranteed. With no buyers the notes stay listed at the floor; with no sellers the proceeds stay in sats. Both show in `status`.
- A buyer of a stuck note gets valid TAC on Bitcoin that the regular bridge cannot carry either. The book does not say so on a listing today.
  The brief names the book as a place this TAC can go; a label on the book would be a page change and is not in this entry.
- The bridge's trace is the judge of what can go home. If it says `ok` and the bridge later refuses the bought note, the note is held like any other
  stuck note, and the next run can sell it.

## Risks

- **Price.** A fall in the market walks every listing down to the floor, one step per `stepSecs`. A floor set too low sells too low. The tool cannot
  raise a price already signed; only moving the note (a transfer to itself, which costs a fee) withdraws it.
- **The trace.** It is rate limited (five at once, then one a minute), so at most two asks are traced per look. A trace that cannot be read is no.
- **Classes.** The default sells only `shielded-pool exit` and `too long`. Adding `other` would also sell a note whose inventory trace failed for a
  passing reason (a 502 is classed `other`): run the inventory again before adding it.
- **Two writers.** Run one instance per key, as with the daemon. The state file is the record of every price signed: back it up with the swaps.

## What was not tested

- **No listing was published, no note sold, and nothing bought on mainnet, signet or a fork.** The chain, the book and the trace are stood in for
  in the tests. The signature, the note opening and the price arithmetic use the dapp's real code. `publishPreauthSale` is called for real, with the
  network caught.
- `takePreauthSale` was not run; the tool hands it the book's sale as the page does. Its errors are sorted into "nothing spent" and "maybe spent"
  by their text, and an unknown error is taken as spent.
- A bought note is added to the inventory when its take is sent, before it confirms; the bridge-home tool's own checks then wait or refuse.
- The bridge-home tool was not run on a bought note. Its opener now opens one (tested), and the bridge's own checks then decide as for any note.
- Not run on Node 20; the new suites use nothing the existing ones do not.

```
node tests/fastbridge-lp-stuck-sell.test.mjs        # 25 checks: settings, prices, caps, 2,000 random markets, takes, buys, the loop, the model
node tests/fastbridge-lp-stuck-sell-sign.test.mjs   # the signed listing binds the planned price to the key's own script
node tests/fastbridge-lp-note-open.test.mjs         # transfers and purchases opened with the dapp's crypto
```
