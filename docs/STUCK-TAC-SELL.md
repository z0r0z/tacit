# Stuck TAC: sell it at a floor, buy back what the bridge can carry

Option B of [the stuck TAC bounty](STUCK-TAC-BOUNTY.md). It is a tool the provider runs beside its daemon, like `tools/fastbridge-lp-inventory.mjs` and
`tools/fastbridge-lp-bridge-home.mjs`. Nothing deployed changes, and no ad, quote or reply changes.

## What it does

`tools/fastbridge-lp-stuck-sell.mjs` (rules in `tools/lib/fastbridge-lp-stuck-sell.mjs`) runs one loop over the inventory's notes:

1. **Sell.** It lists each stuck note (`shielded-pool exit`, `too long`) whole on the Bitcoin order book with the page's own `publishPreauthSale`.
   That is a signature only, so it costs no fee. The first price is the best other ask, or `startSatsPerTac`. After `stepSecs` unsold, the price
   drops by at most `stepBps`, and never below `floorSatsPerTac`.
2. **Settle.** A sale counts only when the note's spend is confirmed, its input carries the listing's own `0x83` signature, and the paired output
   pays the key's script at least the price. Any other spend raises an alert.
3. **Buy back.** It spends only what the sales brought in, on asks at or under `buy.ceilingSatsPerTac`. It buys only if the bridge's own trace
   (`/reflection/burndep/trace`) says the note can go home, with room for the one transfer the purchase adds. The bought note goes into the
   inventory, and bridge-home carries it.

`plan`, and `tick` without `--send`, only read the chain and the book. `status` reads the state file.

## Safe by default

- **It signs nothing without a limit.** It lists nothing without a floor and buys nothing without `buy.enabled` and a ceiling. `--send` needs `--config`.
- **A signed price is a standing offer.** The listing is signed `SIGHASH_SINGLE|ANYONECANPAY` with locktime 0. The book's expiry and cancel only
  hide it: anyone who kept the signature can take the note at that price until the note moves. So the tool only ever lowers a price. It records
  the lowest price ever signed before it signs, and the daily cap counts TAC newly offered, not TAC sold.
- **Caps:** `maxListedTac` on offer, `maxOfferedPerDayTac` a day, one buy per look, `buy.maxPerBuySats`, `buy.maxPerDaySats`, plus a fee reserve
  charged to each buy.
- **It leaves notes it did not list alone:** a note in this key's other listings, a note in an opening listing or atomic intent, and a note
  whose opened amount differs from the inventory's.
- **A take that may have spent** holds all buying until `resolve`.

## Numbers

From `node tools/fastbridge-lp-stuck-sell-model.mjs`, a model, not a measurement. Every input is a flag. Defaults: a 10,000 TAC start, 100 TAC
bridges, 5.06% stuck (230 of 4,546 notes on 2026-11-22), a 1,600 sats/TAC market (the live book on 2026-12-10), buys at the market plus 1%.

| after | case | lendable TAC | vs without | stuck TAC held | lost to the haircut |
|---|---|---:|---:|---:|---:|
| 100 bridges | without it | 9,522.5 | 0 | 507.5 | 0 |
| 100 bridges | sold at the market | 10,021.3 | +498.8 | 0 | 8.7 |
| 1,000 bridges | without it | 5,224.8 | 0 | 5,075.2 | 0 |
| 1,000 bridges | sold at the market | 10,218.2 | +4,993.4 | 0 | 81.8 |
| 1,000 bridges | sold at the floor (1,000) | 8,345.0 | +3,120.2 | 0 | 1,955.0 |
| 1,000 bridges | half sold | 7,720.6 | +2,495.8 | 2,537.6 | 41.8 |

Without the tool, the stuck share drains lending. With it, the drain is only the haircut: under 2% at the market, and at worst what the floor allows.

## Tested on signet

`tools/fastbridge-lp-stuck-sell-signet.mjs` runs the seller on signet against a test asset. Key B etches the asset and sends key A, the provider,
one token by transfer. The seller, with A's key, lists the note at 2,000 sats. Ten minutes later it lowers to 1,600 sats under a new listing and
takes the old one off the book. B buys it, and the seller books the sale from the chain alone. All 17 checks passed. Transactions:
etch [f2ff48e4…](https://mempool.space/signet/tx/f2ff48e4e0199385cda6e24ac3267bafbdbc318e973b60d8c4692ad5dc97bc09),
send [addbb8f4…](https://mempool.space/signet/tx/addbb8f47416859a9fe19bf3976e5dfd7f487e2873a70bfceab6b46dbbc0e695),
take [b37edaa0…](https://mempool.space/signet/tx/b37edaa0a1a789f361399815ba1dba87fb5457320140decfcbb1ea9dd46cab83).
In the take, input 1 is A's note with its `0x83` signature, and output 1 pays A's address 1,600 sats.

Offline: `tests/fastbridge-lp-stuck-sell.test.mjs` has 25 checks: prices, caps, 2,000 random markets, takes, buys, and the loop against a stood-in book.
`tests/fastbridge-lp-stuck-sell-sign.test.mjs` checks the real signature against a BIP143 digest: it holds at the planned price to the key's script,
and fails at one sat less or to another payee.

## What it assumes

- The book has buyers at or above the floor, and sellers of carryable notes at or under the ceiling. If not, the notes stay listed and the sats stay sats.
- A buyer of a stuck note gets valid TAC on Bitcoin that the regular bridge cannot carry. The book does not label it so today.
- The bridge's trace decides what can go home. A bought note the bridge later refuses is simply stuck, and the next run sells it.

## Risks

- **Price.** A falling market walks every listing down to the floor. A floor set too low sells too low, and a signed price cannot be raised
  except by moving the note, which costs a fee.
- **The trace** is rate limited, so the tool traces at most two asks per look. A trace that cannot be read counts as a no.
- **Run one instance per key.** The state file records every price ever signed: back it up.

## What was not tested

- **Buying, on any chain.** It rests on the bridge's trace, which reads mainnet only, so the signet run had buying off.
  `takePreauthSale` did run on signet, from the buyer's side.
- **The trace's classes, on signet.** The run's script put A's note in the inventory as `shielded-pool exit`.
- **Anything on mainnet.** That includes bridge-home carrying a bought note: its opener opens one (tested on three real mainnet takes), and the
  bridge's own checks decide from there.
- **Node 20.** It ran on Node 26 only.
