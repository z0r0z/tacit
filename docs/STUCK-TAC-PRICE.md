# stuck TAC: a pricing and policy rule (entry C)

Entry for [`STUCK-TAC-BOUNTY.md`](STUCK-TAC-BOUNTY.md), option **C**.

## What it does

`dapp/fast/stuck-price.js` adds `stuckPriceScreen(vet, rule)`, a `policy.screen` of the same shape as `lineageScreen` in
[`dapp/fast/wire.js`](../dapp/fast/wire.js). A provider uses it in place of the all-or-nothing choice between `anyTac` (take everything,
drain capacity) and screening (refuse every stuck note). It sorts a lock's inputs into classes from the lineage verdicts the bridge
already reads:

| class | verdict | default |
|---|---|---|
| clean | `tracked`, `traced` | goes on, as today |
| long | `long` (history over the proof's bound) | taken only at `baseFeeBps + haircutBps.long` |
| poolExit | `unprovable` (pool exit and the like) | taken only at `baseFeeBps + haircutBps.poolExit` |
| unread | none or `unread` | refused with `retry`, as today |

A lock is priced by its worst input, on its whole value. A class with no haircut in the config is refused. A lock that would put the
provider's stuck holding over `maxStuck` is refused with `retry`, and an optional `maxStuckByClass: { long, poolExit }` caps each class
inside that total (plenty of `long`, little `poolExit`, say); a class left out is bounded only by the total. Every limit sits in the
provider's own config.

## Turning it on

It is opt-in in the provider settings (`openProvider` in [`dapp/fast/wire.js`](../dapp/fast/wire.js)): a screening provider
(`anyTac: false`) that adds `stuck` gets this screen in place of `lineageScreen`, priced off its own `feeBps`:

```js
start({ settings: { feeBps: 30, flatFee, minAmount, maxAmount, anyTac: false,
  stuck: { haircutBps: { long: 200, poolExit: 500 }, maxStuck: 50_000n * 10n ** 8n,
           maxStuckByClass: { poolExit: 10_000n * 10n ** 8n } } } });
```

Without `stuck` nothing changes: `anyTac` providers take everything and screening providers keep `lineageScreen`, quotes and ads
included. With `stuck` set, the dearest haircut is advertised as the provider's `lineageBps` (`stuckLineageBps`), so a holder is
quoted up front: the page already asks providers that name a price for a lineage quote, the quoter seals it (version 02) at the base
fee plus that rate, and a lock at that price passes the screen for every class taken (the screen allows the quoter's two floorings,
up to 2 base units, on a sealed quote). The ad carries one rate, so a cheaper class overpays by the difference, and a class with no
haircut set is refused even on a sealed quote. An incomplete or mistyped `stuck`
(no `haircutBps`, an empty one, a class name that does not exist, no `maxStuck`, a per-class cap over the total or on a class never
taken, a fee over the whole lock) is a config error at
start, not a silent refusal of every stuck lock. A daemon wiring the screen itself can still do so directly, with its real holding:

```js
import { stuckPriceScreen } from './fast/stuck-price.js';
policy.screen = stuckPriceScreen(vet, { baseFeeBps: 30, haircutBps: { long: 200, poolExit: 500 }, maxStuck: 50_000n * 10n ** 8n },
  { stuckHeld: async () => myStuckBalance() });
```

## The changes outside the new file

Two, both small. `dapp/fastbridge-el.js` passes `{ value, amount }` of the offer as a second argument to `policy.screen`;
`lineageScreen` ignores it. `dapp/fast/wire.js` builds the screen from the provider settings above (kept across starts of the page,
so a stop/start does not reset the cap) and advertises the dearest haircut as `lineageBps` in the quote config, which `/info` and the
signed ad already carry. No new quote, ad, request, reply, contract, key or proof format, and a page or provider that
knows nothing of this keeps working.

## What it assumes

- The fee a lock pays is `offer.btc.value - offer.evm.amount` (same asset, base units), already held equal to the quote. What the
  provider keeps is what counts, so a `flatFee` already in the quote counts toward covering the haircut; amounts that do not add up
  (a payout over the locked value, a non-positive value) are refused, never priced.
- A quote is made before the notes are known, so the up-front price is the dearest class's: a `long` lock quoted at the `poolExit`
  rate overpays by the difference. A per-class ad field (`{ long, poolExit }` in bps) would price each class exactly; it needs a new
  ad member and the rollout that goes with it, so this entry reuses the one `lineageBps` rate that already ships. A holder who locks
  against a plain quote still gets a refusal naming the fee needed and the largest payout that would pass.
- The caps are reservations, not just checks: cap decisions run one at a time, a lock that passes reserves its value against the total
  and its class synchronously, a failed holding read reserves nothing, and the same lock screened again reserves once. Two locks
  screened at once cannot both pass a cap that fits one, total or per-class. Each reservation is weighed as
  `max(reported holding, reserved)`, so a lock the holding already counts is not counted twice, and selling stuck TAC does not reopen
  cap room until the screen is remade.
- `stuckHeld()` should be the provider's real holding of stuck TAC, as one total or a `{ long, poolExit, total? }` breakdown. A bare
  total is weighed whole against each class cap (it might all be that class), so a breakdown avoids false refusals there. Without it
  (the page wiring above) the caps count only what this screen let through since it was made. **Restart warning:** that count resets
  on a page reload or daemon restart, so a provider that already holds stuck TAC must pass `stuckHeld`, or lower the caps by what it
  holds, before restarting.

## Numbers

From `model()` in the same file (also printed by the test). 1,000 bridges of 1,000 TAC, 5% stuck (the 2026-11-22 count), fee 30 bps,
stuck TAC assumed to sell 400 bps under par, surcharge 500 bps (every stuck bridge priced at the example's `poolExit` surcharge; a
`long` bridge at 200 bps earns less against a haircut expected to be smaller, which the model does not split out), cap 30,000 TAC:

| | stuck TAC held | refused | net fee after haircut |
|---|---|---|---|
| `anyTac`, today | 50,000 | 0 | 1,000 TAC |
| with this rule | 30,000 (capped) | 20,000 | 3,240 TAC |

The stuck holding stops at the cap, and what is taken pays for its own haircut. The haircut figure is an assumption, not measured,
so the same model across haircuts (`sensitivity()` in the same file, asserted in the test):

| real haircut | `anyTac` net | with this rule net | stuck held / refused |
|---|---|---|---|
| 200 bps | 2,000 TAC | 3,840 TAC | 30,000 / 20,000 TAC |
| 400 bps | 1,000 TAC | 3,240 TAC | 30,000 / 20,000 TAC |
| 800 bps | −1,000 TAC | 2,040 TAC | 30,000 / 20,000 TAC |
| 1,500 bps | −4,500 TAC | −60 TAC | 30,000 / 20,000 TAC |

Even if stuck TAC in fact sells 800 bps under par — well past the 500 bps surcharge — the capped, surcharged holding still nets
more than taking everything; it only turns negative near a 1,480 bps haircut, where the cap has bounded the loss to almost nothing.

## A finding

`lineageScreen` and `followed` refuse only `unprovable`. A `long` verdict passes them, even though such a note cannot go home either
(bounty §1). This rule treats `long` as stuck. It may be worth the same change in `lineageScreen`.

## Tests

`node tests/fastbridge-stuck-price.test.mjs`: 21 offline checks (classes, worst input, config checks including mistyped and
impossible configs, rounding up, fee floor naming the payout that would pass, refused classes, no-ctx fallback, amounts that do not
add up, cap with and without a reported holding, per-class caps binding inside the total with the other class still passing,
concurrent per-class reservation, a lock that can never fit a cap refused without retry, the provider-settings wiring through the
exact call wire.js makes, concurrent cap reservation, rollback on a failed, negative or inconsistent holding read, same-lock retry,
the advertised `lineageBps` and a sealed lineage quote from the real quoter passing the screen at awkward sizes, model and its
sensitivity table). `fastbridge-bl-guards` and `fastbridge-el-prepare` still pass.

## Not tested

Not run against a live provider, signet or a fork; wire.js itself only loads in a page, so its one-line screen choice is covered
through `stuckScreenForSettings`/`stuckLineageBps`, not by importing wire.js in Node. The per-class ad field above is not built. The haircut a real
market gives stuck TAC is not measured.

## Risks

- A surcharge set too low leaves the provider holding stuck TAC at a loss. The cap bounds that loss (see the sensitivity table).
- Pricing by worst input overcharges a lock that mixes one stuck note with many clean ones. That is safe, but less friendly.
- An in-memory cap without `stuckHeld` resets on restart (warning above); selling stuck TAC does not reopen cap room until the
  screen is remade, which is the safe side but can leave a provider refusing locks it could take. The screen also remembers each
  accepted stuck lock for its lifetime (so a retry reserves once), one small entry per lock.
- A verdict state this rule does not know is treated as `unread` and refused with retry, never priced on a guess.
