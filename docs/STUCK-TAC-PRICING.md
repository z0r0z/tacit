# Stuck TAC, priced: a pricing and policy rule (bounty option C)

Entry for the [stuck TAC bounty](STUCK-TAC-BOUNTY.md), option **C**. Entrant: `tegoons` (GitHub).
Reward, if merged, to: `0x15084F08B5Fc627F01f69ADBa994651962ab9c18`

## What it does

A provider that screens by history today has one price for every note the bridge's proof cannot follow — its
`lineageBps` — and one kind of stuck TAC is not priced at all: a note whose history is too long comes back from the
lineage walk as `long`, not `unprovable`, so the screen lets it through at the clean price and the provider's
Ethereum-side capacity drains exactly as the brief describes. This entry adds one small file,
`dapp/fastbridge-lineage-policy.js` (no imports, like `fastbridge-price.js`), which:

- **Classifies** each note from the verdict the lineage walk already gives (`burndep-ux.js`): `clean`, `long-warn`
  (192–255 transfers: still goes home, one step from stuck), `long-stuck` (256+ transfers, the burn proof's limit),
  `pool-exit` (a history through Bitcoin's shielded pool, opcode `0x6d`), and `unknown` (unread, or unprovable for a
  reason that is not a pool exit — a pool or farm trade, TAC that arrived from Ethereum, anything else). A lock is
  judged by its worst note.
- **Prices** each class at a fee that covers its expected haircut, plus a stated margin (defaults: long-warn 100 bps
  over a 50 bps haircut; long-stuck 2000 over 1500; pool-exit 3000 over 2500; clean 0). A provider takes stuck TAC
  only when the quote's lineage fee — what it keeps over its ordinary fee — covers its class. A class may also name
  an optional `utilizationSlopeBps` (ported from this entrant's earlier draft of this same rule): a surcharge that
  rises with how full the class's share of the provider's book already is — nothing while the class is empty, the
  whole slope when a lock would fill the class to its cap. Absent or zero, as in the defaults, there is no surcharge;
  a slope that does not read disables the class, like any other bad field. The surcharge only ever raises a fee, so
  it never takes one under the haircut its fee covers.
- **Limits** it, in the provider's own config: a class the config does not name, or names with a fee under its
  haircut, is not taken at any price; per-class share caps bound how much of the provider's book one stuck kind may
  become (defaults: 50% / 10% / 5%); a resale floor refuses a kind that would sell under it. Unknown, unread,
  unpriced, under-priced, over-cap and under-floor are all refusals. Nothing is sold or spent by this rule at all —
  it only decides what a provider takes, and at what price. In the page provider the caps and the slope are fed, not
  left to the library: the screen is given what the provider already holds — its own Bitcoin notes, walked and
  classed, with its pool balance counted in the book's total — read at most once in five minutes, since the walk is
  the longest read there is. A holdings read that fails names no holdings, and the caps then judge a lock on its own;
  the lock's own notes are still walked and priced either way.
- **Wires in where providers already run**: `fastbridge-el.js` passes its quote to `policy.screen` (one more optional
  field; a screen written before it reads the call as it always did), and the page provider in `dapp/fast/wire.js`
  uses the rule's screen only when its settings name a `lineagePolicy`. No policy named: the screen, the prices and
  the ads are exactly as they were. New fields are optional everywhere; old pages and providers keep working.

## What a provider holds after N bridges

From `tools/stuck-tac-sim.mjs` (run it: the fees and haircuts are read from the rule itself). A provider of
10,000 TAC bridging 100 TAC at a time; 5% of what it takes is stuck (the brief's count: 230 of 4,546 notes over the
history limit on 2026-11-22; split here as 4% long-stuck, 1% pool-exit). Without the rule it takes any TAC at its
ordinary fee and keeps the stuck notes; with it, stuck notes are sold on Bitcoin at the haircut and the proceeds
brought home.

| bridges | without: lendable | without: stuck held (face / worth) | with: lendable | with: fees on stuck / haircuts |
|---|---|---|---|---|
| 100 | 9,500 TAC | 500 / 415 TAC | 10,025 TAC | 110 / 85 TAC |
| 1,000 | 5,000 TAC | 5,000 / 4,150 TAC | 10,250 TAC | 1,100 / 850 TAC |
| 2,000 | 0 TAC | 10,000 / 8,300 TAC | 10,500 TAC | 2,200 / 1,700 TAC |

Without the rule the inventory reaches zero after 2,000 such bridges; with it, it does not drain.

## What it assumes

- The haircuts (5% warn is a risk premium, not a loss; 15% long-stuck; 25% pool-exit) are **assumptions, stated so a
  provider can change them in its own config** — no market data in this repo measures what stuck TAC fetches on the
  Bitcoin order book, and pool exits were not in the brief's count, so their 1% share in the simulation is a
  placeholder. The rule's safety does not depend on the defaults being right: a fee under a class's haircut disables
  that class, and the caps bound the damage a wrong haircut can do before it is noticed.
- The lineage verdicts are taken as given; this entry does not re-walk any history.
- A stuck note can in fact be sold on Bitcoin at something like its haircut (the brief, §1: it "can be held, listed
  on the Bitcoin order book, or swapped"). The rule itself sells nothing; the resale is the provider's option B loop
  or manual sale, and the floor is what stops a bad one.

## Risks

- A provider that sets its `lineageBps` under a class's fee will have that class's locks refused by its own screen —
  safe, but it may look like the bridge "stopped working" for such notes until the terms are raised. The refusal says
  which class and which fee its policy names.
- Classification trusts the walk's `through` for pool exits; a history the walk calls unprovable through the pool
  (`through: 'pool'`, a swap or farm trade) is refused as `unknown`, which is stricter than the brief's two kinds —
  deliberate: no price here covers it.
- Warn-band pricing charges for notes that still go home today; holders of nearly-stuck TAC pay 1% they did not pay
  before. That is the point — the next transfers are what strand them — but it is a real price change for them.

## What was not tested

- No live or signet bridge was run: the screen was tested against fabricated verdicts and quotes, offline
  (`tests/fastbridge-lineage-policy.test.mjs`, 11 checks), and the existing lineage fee suite still passes (5/5).
  The page-provider wiring — including the holdings read that feeds the caps and the slope — is checked by reading
  the wired source in the tests, not by running a provider page, so that read has not been run against a live book.
- The daemon (`fastbridge-lp/`) was not wired to the rule: it takes the page's policy shape as a config object via
  `policyFrom`, but no daemon config file or alert was changed, and no daemon run was tested.
- Suites that need installed packages (`fastbridge-wire`, `fastbridge-provide`: `node_modules` is not installed in
  the working copy) could not be run; they fail the same way on the untouched tree.
- The haircuts and the 4%/1% split were not tested against any real order book, sale, or provider book — see above.
