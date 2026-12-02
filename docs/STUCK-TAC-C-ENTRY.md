# stuck TAC: entry C — price by class, cap the exposure

Reward address: `0xb71d777ae6728241469e65e077926fd23ac3fdae`

## What this does

A provider that screens can take stuck Bitcoin-side TAC, at a price that covers the haircut and within a limit it sets itself. The rule has three classes:

| class | verdict from `lineage()` | extra fee, default model |
|---|---|---|
| clean | tracked / traced within 255 transfers | none |
| long | `state: 'long'`, more than 255 transfers (splits inherit the count) | 7.50% |
| exit | `state: 'unprovable'`, pool exit `0x6d` or a history that cannot be followed home | 25.00% |

A lock is priced by its worst note. The rates come from a model in `dapp/fastbridge-stuck.js`: 50% of long notes are eventually sold at 12% off, 80% of exits at 25% off, plus a 25% margin, rounded up to whole basis points. A provider can ask for more with `longBps` or its own `stuck.model`. It cannot ask for less: a price under the floor is refused. `lineageBps` in the signed ad stays the exit rate, so no new ad member is needed and old pages and providers keep working.

The quote carries the class in the sealed version byte: `01` plain, `02` the older generic price, `03` long, `04` exit. The byte is covered by the quote MAC, so a holder cannot relabel a cheaper quote. An exit price covers a long history; a long price does not cover an exit. A note whose history could not be read is refused at any price.

The provider also keeps a cap on what it holds in class-priced open swaps: `stuckCapBps`, 10% of its lendable inventory by default, settable from 0.01% to 90% in the provider panel. The screen reads what it already holds before accepting another lock. Past the cap, or with no readable inventory, it declines with `retry`. Nothing is sold or spent by this change; it only prices, screens and declines.

## Assumptions

- The tracer's verdicts in `dapp/burndep-ux.js` are read only on confirmed transactions, as they are today. `unread` stays a refusal.
- The signed `lineageBps` is the rate the provider keeps for the dearest class it takes, and covers the exit floor. A provider below that floor takes no stuck TAC under this rule.
- The 50%/12% and 80%/25% inputs are a starting estimate, not measured from a completed sale. They are config, and the PR makes them explicit so they can be argued with.
- The front page's 5% fee warning is about the lending fee. The haircut part of a class-priced quote is judged separately and still shown as "Why more" in the receipt.
- No ad field, quote field beyond the version byte and optional response fields, or deployed contract changes. Old pages see old quotes; the daemon still takes any TAC unless configured to screen.

## Files

- `dapp/fastbridge-stuck.js` — new, no imports: classes, haircut floor, fee rounding, exposure cap.
- `dapp/fastbridge-provider.js` — class-priced quotes, sealed versions `03`/`04`, `/quote` validates the class, `/info` unchanged.
- `dapp/fastbridge-http.js`, `dapp/fastbridge-client.js`, `dapp/fastbridge-price.js` — pass the class through and judge the fee without the haircut part.
- `dapp/fast/wire.js`, `dapp/fastbridge-el.js` — note selection, screen by class and cap, amount passed to the screen.
- `dapp/fast/route.js` — asks for the class the notes need; a class price is not dropped by the 5% warning.
- `dapp/fast/provide.js` — fields for the long rate and the cap, with the floor shown in the panel.
- `docs/FAST-BRIDGE.md` — the prototype section now describes both classes and the cap.
- `tests/fastbridge-stuck-policy.test.mjs` — new; `tests/fastbridge-lineage-fee.test.mjs` and `tests/fastbridge-route.test.mjs` updated for the floor.

## Numbers: ten bridges of 200 TAC each, all exits, against 10,000 TAC of inventory

| | without the rule | with the rule |
|---|---|---|
| bridges accepted | 10 | 5 |
| TAC stuck on Bitcoin | 2,000 | 1,000 |
| TAC still lendable on Ethereum | 8,000 | 9,000 |
| extra fee kept | 0 | 250 TAC |
| expected haircut on what it holds | 400 TAC (20% of 2,000) | 200 TAC, covered by the 250 TAC fee |

The five declined bridges do not cost the provider anything. The extra 1,000 TAC of capacity is the point: the provider's ability to lend shrinks by half as fast.

## Tests

```
node tests/fastbridge-stuck-policy.test.mjs   # 6/6
node tests/fastbridge-lineage-fee.test.mjs    # 5/5
node tests/fastbridge-route.test.mjs          # 17/17
```

Also passed: `fastbridge-fee-bound`, `fastbridge-fee-floor`, `fastbridge-rate`, `fastbridge-alert`, `fastbridge-lp-env`, `fastbridge-lp-rebalance`.

## Risks

- The haircut inputs are estimates. If exit notes sell at 5% off rather than 25%, the provider is overcharged; if they sell below 25%, the margin is thin. The model is config and the panel shows the floor.
- Until there is a buyer for the notes, the provider still holds what it takes. The cap bounds it; it does not remove it.
- A provider that sets `anyTac: true`, which includes the daemon today, is outside this rule. It keeps taking every class. Turning screening on for the daemon is a separate change.
- A holder whose note is a long history now has to pay 7.50% instead of getting it taken for free by a screening provider. That is the intent; the alternative was a refusal.
- A legacy version-`02` quote is still priced at the old generic rate and still covers a long history. The updated page always names a class. Old cached pages can keep asking for `02` until they age out.

## What was not tested

No mainnet, fork or signet run. The new tests are offline and do not build a lock or spend a note. The browser panel was not exercised in a browser: `jsdom` and the package dependencies are not installed in the checkout used to prepare this entry, so the DOM tests could not be run here. The provider panel's new fields were checked by reading the code, not by clicking them. No live provider was configured with a cap or a class rate.
