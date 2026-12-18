# Round 5: block deposit cost and model correspondence

## Reviewed snapshots and outcome

This lane compares the production block source and its Lean projections after the prior proof delivery at `4d812ae553970b280fa16ea548ec973d99a28e9b` with the frozen source snapshot `8e8dfab21eb04f7b7dfe218ee5feb40ee9987b45`. The inherited main source lock still named `f818d3562ad6d63bdcda027eb569a26e15e5c780`; that stale lock is distinct from the prior proof-delivery commit. The root integration now pins the frozen snapshot. No production source was changed by this lane.

The reviewed current `contracts/starfish/block/src/lib.rs` has SHA-256 `5a54237dbe083d382af770d9fdedb654a1da2c35fcde773ae7114ba6a14b7388`.

The upstream deposit-cost model is mathematically sound. Its rounded intake preserves the existing cross-multiplied non-dilution theorem, and its refund identity remains true. This review preserves all 16 upstream-added theorems in the block/conformance modules, adds 14 theorems, makes the funded record correspondence explicit, and corrects descriptions that could be read as claims about keyed pending-deposit consumption. The seventeenth upstream-added theorem is in the contract lane, outside this lane's ownership.

## Exact source delta

Only two commits change `block/src/lib.rs` between the prior proof delivery and the frozen snapshot.

| Commit | Block source change | Consequence for this lane |
|---|---|---|
| `65c7fba00bbde22751710b4a41823302cb92d8e8` | The forced-spend size comment changes “about 119 KB” to “about 125 KB.” `MAX_FORCED_LEN` remains `126_976`. | No block arithmetic or selection change. Spend-query and proof-size consequences belong to the spend lane. |
| `091dac9e1ca8a2eb2bbef6849ad0e607c0c25245` | Adds `Pool::cost`, which checked-multiplies share amount by the pre-block virtual pool numerator, divides upward by the positive virtual share denominator, and converts the result to `u64`. In the accepted deposit branch, `deposit_record` still receives the original funded amount, while `Effects.paid_in` receives the rounded cost. | Separate funded record amount, pool intake, and refund. Recheck cap accounting and settlement with the new intake. |

The relevant current source locations are [`Pool::cost` at 624–630](https://github.com/z0r0z/tacit/blob/8e8dfab21eb04f7b7dfe218ee5feb40ee9987b45/contracts/starfish/block/src/lib.rs#L624-L630), [`effects` at 1078–1147](https://github.com/z0r0z/tacit/blob/8e8dfab21eb04f7b7dfe218ee5feb40ee9987b45/contracts/starfish/block/src/lib.rs#L1078-L1147), and [cap accumulation/selection at 1193–1213](https://github.com/z0r0z/tacit/blob/8e8dfab21eb04f7b7dfe218ee5feb40ee9987b45/contracts/starfish/block/src/lib.rs#L1193-L1213). The selector, aggregate flow accumulation, and pool settlement code do not otherwise change in this delta.

## Review of the inherited proofs

Let `P = pool + virtual`, `S = shareCount + virtual`, and `v` be deposited shares. The model's `Conformance.ceilDiv (v * P) S` is `(v * P + S - 1) / S` over naturals. Virtual shares make `S` strictly positive. This expression equals the Rust intrinsic upward division and the Solidity `_cost` expression on matching, bounded source inputs; the source comparison includes a case where the mathematical ceiling numerator exceeds `u128` while Rust's `div_ceil` and the valid final result still agree. The Lean model correctly does not introduce a spurious checked-addition rejection there.

The inherited `cost_priced` proves `v * P ≤ cost * S`, while `cost_minimal` proves that no smaller whole-unit payment satisfies that inequality. The inherited `cost_le_paid_of_covers` combines `covers` with u64 funding to prove both cost existence and `cost ≤ funded`. Thus the new Rust cost call cannot overflow after a successful source-typed covered-deposit guard. The explicit overflow branch remains represented, including direct calls to `Pool::cost` outside an accepted deposit.

`effectsArithmetic_priced` now builds the incoming flow from cost, rather than from full funding. It combines this with the retained fee or paid-tip pricing proofs. The existing `effects_settlement_rate` and `choose_settlement_rate` therefore still prove nondecreasing virtual-share price after successful settlement, for either tip policy. They do not assert exact rate equality; upward deposit rounding can increase the rate.

The inherited single-effect refund identity is sound. The old `collect_intake_plus_refund` theorem is an algebraic identity for arbitrary `Effects` values; it does not itself relate an arbitrary effect list to actual source funding. The new `accepted_intake_plus_refunds` supplies that missing accepted-effect premise and concludes equality with the original funding in `EffectArgs`.

## Added model correspondence and scope corrections

| Addition or correction | Checked meaning |
|---|---|
| `cost_eq_some_iff`, `cost_success` | Cost succeeds exactly with the checked product, exact upward-rounded result, and u64 result bound. |
| `cost_eq_none_iff` | Absent cost is exactly product overflow or result overflow. There is no zero-denominator case in the model. |
| `cost_zero`, `cost_positive`, `cost_rounding_bounds` | Zero shares cost zero; successful positive shares cost strictly positive units; scaled rounding excess is strictly below one denominator. |
| `effectsArithmetic_accepts_covered` | When the other guards hold and funding is u64, a covered deposit still produces an effect with intake no greater than funding. |
| `effectsArithmetic_no_deposit` | An accepted absent deposit has no record, zero funding/intake/minted shares, and zero ghost refund. Exit and fee legs remain independently possible. |
| `emittedDeposit`, `effectsArithmetic_funded_record` | The emitted four-word record keeps the original funding, even if cost is smaller; it uses the public asset word `assetIndex + 1` and an explicit already-checked body digest. |
| Explicit rejection theorems | Missing cost and failed deposit-branch guards reject the arithmetic projection. |
| `accepted_intake_plus_refunds` | Across any finite list of accepted effects, total pool intake plus ghost refunds equals original funding. |
| `prepared_raised_funding_split` | The selector's held-pool accumulator counts cost; adding the corresponding refund recovers old held units plus funding. |
| `prepared_deposit_intake_positive` | Every positive prepared deposit activates the source's positive-intake cap guard; upward rounding cannot produce a zero-cost bypass. |

`BlockRefinement.Effects.refund` is a ghost accounting field in pool units. Rust's `Effects` has no refund field. Solidity credits the refund times `UNIT` to base-unit `owed` balances. The comments now say this directly.

The existing `creditRefund`/`landRefunds` definitions only sum supplied ghost credits by address. They have no pending map, no deletion, no missing-key rejection, no replay-prevention mechanism, and no UNIT conversion. Their Lean theorem statements were not weakened or removed; their comments and theorem-map descriptions now accurately identify that limited scope. Keyed pending consumption, refund ownership, UNIT scaling, and replay/absence are handled by the contract lane's model changes and `ContractDelta` correspondence.

The effects projection evaluates a total cost operation before the conjunction of guards, whereas Rust reaches cost inside its accepted deposit branch. This preserves acceptance/rejection, as checked by the finite source comparison and supported by the cost-existence proof for covered u64 funding. It does not preserve which error string is returned first; `Option` deliberately discards error strings.

## Theorem delta

| Module | Prior proof delivery | Upstream frozen HEAD | After this lane | Added in this lane |
|---|---:|---:|---:|---:|
| `Tacit.Block` | 16 | 16 | 16 | 0 |
| `Tacit.Conformance` | 5 | 11 | 17 | 6 |
| `Tacit.BlockRefinement` | 13 | 23 | 29 | 6 |
| `Tacit.BlockControlFlow` | 27 | 27 | 29 | 2 |
| **Lane total** | **61** | **77** | **91** | **14** |

No theorem was removed. All 16 upstream block/conformance additions were retained. [The machine-readable delta](validation/round5-block-theorem-delta.json) names every addition. [round5-block-map.json](round5-block-map.json) contains exactly 14 new theorem entries and seven corrected descriptions of retained theorems, all linked to the frozen source snapshot. The root integration owns the global inventory, source lock, and final axiom audit.

## Validation evidence

The final lane run used Lean `4.19.0` and Rust `1.100.1`. [round5-block-verification.log](validation/round5-block-verification.log) retains each command, its output, and its exit status.

| Check | Result |
|---|---|
| `lake build Tacit.BlockControlFlow` | Pass; builds the relevant Block, Conformance, Pricing, NullifierTree, BlockRefinement and BlockControlFlow dependencies. |
| Targeted `#print axioms` | Pass for the 21 mapped new/re-described declarations; only `propext`, `Classical.choice`, and `Quot.sound` occur, or no axioms. No custom axioms or proof holes were introduced. |
| Pricing differential | **22,393 cases**, **156,751 comparisons**, **0 mismatches** across seven verbatim Rust Pool operations and the Lean mirror. |
| Selector differential | **863 cases**, **0 mismatches** for verbatim `take` and the exact held/cap/u64/proof callback with explicit candidate fields. |
| New effects/record differential | **1,575 cases**, **798 accepted**, **777 rejected**, **0 mismatches** for verbatim Rust `effects`, Pool methods, `asset_index`, `word`, and `deposit_record`. |

The pricing corpus now includes the precise kernel-checked funded-20/cost-13/refund-7 vector; its prior comment said the vector was fed to the differential, but the previous edge/random corpus did not explicitly contain it. Named cases also cover exact cost, insufficient payment, zero shares, a positive cost below unit rate, exact u64 maximum cost, both overflow classes, and a ceiling numerator above u128 whose cost still fits.

The selector corpus includes the cost-13 intake against a cap only 13 units above the held pool, then a rejected competing deposit and a later candidate reusing the rejected key. This specifically exercises the intake/cap consequence while preserving the selector adapter's explicit-field boundary.

The new effects corpus compares result acceptance and all six numerical/ghost fields, plus all four emitted deposit-record words. For the concrete vector, both implementations return pool intake `13`, ghost refund `7`, and record amount `20`. Named rejected cases include missing/zero funding, funding without shares, no-input/no-deposit, overflowing cost, a bad asset, conflicting/duplicate keys, bad body equality, memo without output, a root without notes, a zero exit recipient, and exit-plus-fee share overflow. It also includes accepted absent-deposit note spends and ordinary exit/migration fixture families.

The effects driver supplies decoded spend fields, explicit body-hash equality, and irrelevant-to-this-output record/hash stubs. Its refund is computed from the source's accepted funding and intake, because Rust does not return a refund. These choices are recorded in the script and JSON scope fields. They are not claims about actual hashes, proof validity, parsing, root recency, or executable Solidity.

All three final JSON reports record the frozen source commit and exact source hash. The pricing and selector guards now reject an unreviewed full-source hash; the new effects script also embeds the reviewed hash and commit. Root integration wires the new effects differential into the aggregate validator.

## Remaining boundaries

The models are handwritten projections, not extracted or machine-checked Rust/Solidity refinements. Source correspondence assumes valid asset indices and source u64 inputs; the Lean functions are total on larger natural-number domains. Concrete Rust comparisons are finite evidence, not universal implementation proofs. Arithmetic theorems are universal about the modeled functions under their stated premises.

This lane does not verify parser/byte decoding, body hashing, deposit-key hashing, proof verification, full `choose`/`apply`/`run`, compiler correctness, the EVM, keyed pending-deposit consumption, token behavior, or deployed program identity. It does not infer that a source repin establishes a production deployment pin. Existing successful-settlement, aggregate-width, tree, and cryptographic boundary premises remain in force.
