# Round five: contract accounting, reclaim, freeze and binding

## Scope and outcome

The contract lane is reviewed against the frozen source commit
`8e8dfab21eb04f7b7dfe218ee5feb40ee9987b45`, with the requested earlier proof
commit `4d812ae553970b280fa16ea548ec973d99a28e9b` as the delta reference.
Production Solidity is unchanged. The source SHA-256 checked by the compiler
harness is `fb326480d98043b026255263aa53671309987476fdb99e26d3e94d98c9ad31b3`.

The detailed financial model now consumes the entire funded pending record,
adds only its ceiling cost to `inChain`, and credits the excess to `owed`.
The queue-age freeze model no longer includes `lastLanded`. Two previous
freeze claims are retired rather than weakened under their original names.
New local proofs connect the source cost expression, exact UNIT scaling,
cost-based reclaim eligibility, keyed pending consumption, atomic refund
rollback, and the five-word chain-id bind commitment interface.

The accompanying `round5-contract-map.json` has 55 `new`, 30 `changed`, and
2 `retired` entries relative to the requested proof review. The 55 new entries
include `Contract.landRefund_moves_exactly_paid`, already added upstream by
`8ffaa5bc`; this lane preserves it and adds 54 theorems to the frozen checkout.
The map's retired entries must not be merged into the active theorem index.

## Reviewed source deltas

| Source change | Current meaning | Modeling result |
| --- | --- | --- |
| `091dac9e1` deposit settlement | Full funding leaves pending; ceiling cost enters chain; excess becomes an owed refund | Extended both aggregate and currency-aware financial transitions, changed current land entry projections, and proved per-record/refund consequences |
| `fea9b022e` early reclaim | `_pastCaps` receives shares' current cost rather than funded amount | Added exact current/previous cap timing, cost-fit exclusion, forced-queue and frozen branches, and a bridge into financial reclaim |
| `1551196c6` freeze | Oldest unserved queue age alone supplies the inactivity-related timing test | Replaced `freezeEligible`, retired two false old claims, and proved recent landings cannot reset an unchanged old entry's deadline |
| `1551196c6` bind | Commitment ABI input begins with `block.chainid` | Added five-word preimage and current-domain lookup model; retained an explicit hash-collision boundary |
| `65c7fba00` comments | Documentation of the updated source behavior | Reviewed with the semantic changes; comments alone create no additional theorem |

The concrete financial updates are in
[TacitBlocksV2.sol:956–980](https://github.com/z0r0z/tacit/blob/8e8dfab21eb04f7b7dfe218ee5feb40ee9987b45/contracts/starfish/src/TacitBlocksV2.sol#L956-L980).
Reclaim and its cap grace period are in
[lines 719–745](https://github.com/z0r0z/tacit/blob/8e8dfab21eb04f7b7dfe218ee5feb40ee9987b45/contracts/starfish/src/TacitBlocksV2.sol#L719-L745).
Freeze is in
[lines 1088–1110](https://github.com/z0r0z/tacit/blob/8e8dfab21eb04f7b7dfe218ee5feb40ee9987b45/contracts/starfish/src/TacitBlocksV2.sol#L1088-L1110),
and the bind commitment domain is in
[lines 1120–1153](https://github.com/z0r0z/tacit/blob/8e8dfab21eb04f7b7dfe218ee5feb40ee9987b45/contracts/starfish/src/TacitBlocksV2.sol#L1120-L1153).

## 1. Funded amount, cost, refund and physical cash

Write the authenticated pending funding as `funded`, its pre-block ceiling
cost as `taken`, and its excess as `funded - taken`. A successful current
landing requires `taken ≤ funded`. In base token units its financial update is:

- `pending' = pending - funded`;
- `chain' = chain + taken`;
- `owed' = owed + funded - taken`;
- every physical currency cash book remains unchanged.

`CurrencySolvency.landRefund` and its guarded `Step.landRefund` constructor
now represent this transition. The previous all-funded-to-chain `land`
primitive is explicitly retained as the exact-cost arithmetic special case;
`landRefund_exact_cost_is_land` proves that equality. Current `EntryPoints`
deposit loops use `LandInput { funded, taken }` and always emit `landRefund`
events, including the zero-excess case.

The current loop checks pending sufficiency, cost coverage and
`chain + taken ≤ cap` before proceeding to the next deposit. It then executes
exits, migrations, and the final pool equality check in the existing source
order. `landInputs_refines`, `landCall_refines`, and `landCall_keeps_solvency`
have changed signatures and map entries so they no longer describe full
funding as the amount added to chain.

All currency conservation, active-currency backing, payout-counter,
retired-currency and finite-history solvency proofs were rechecked for the
expanded transition set. Their conclusions remain unchanged in strength.
`landRefund_liabilities_exact` separately proves that successful funding
redistribution preserves `chain + pending + owed` exactly. Refund credit is
not a physical payout: it affects neither cash nor any currency's cumulative
paid counter until a successful withdrawal.

The earlier aggregate `Contract.Book.exited` field is a ghost counter of
credits created, including deposit-refund credits. Its name is retained for
compatibility; the documentation now states that interpretation. The
accounting equation still counts each funded unit once, and cumulative
withdrawals plus reclaim payments remain bounded by deposited funding.

`ContractRefinement.land_record_refines` now takes a cost and its coverage
premise, consumes the whole authenticated record, and refines a `landRefund`
event. The new `landRefundRecord_*` theorems preserve finite-record aggregate
coherence, prove consumption of the selected pending slot, and establish
exact `totalOwed` credit in base units.

**Admission remains distinct.** The unchanged `deposit` entry still checks
the funded amount against its admission cap and counts the full funding in
pending. This review changes no such guard; cost-based accounting applies to
landing and the early reclaim cap test.
[Source: lines 686–712](https://github.com/z0r0z/tacit/blob/8e8dfab21eb04f7b7dfe218ee5feb40ee9987b45/contracts/starfish/src/TacitBlocksV2.sol#L686-L712).

## 2. Cost arithmetic and the Solidity/Rust boundary

`ContractDelta.sourceCost` transcribes Solidity's arithmetic:

`ceil(shares × (pool + virtual) / (poolShares + virtual))`.

It uses the same pre-block pool words for all deposits in a block. `land`
does not replace those words until after the complete deposit/exit/migration
processing. Advancing `inChain` between deposits therefore does not change
the cost rate within that block.
[Source: lines 963–1021](https://github.com/z0r0z/tacit/blob/8e8dfab21eb04f7b7dfe218ee5feb40ee9987b45/contracts/starfish/src/TacitBlocksV2.sol#L963-L1021).

The new bridge proves that every successful bounded `Conformance.cost`
result equals this mathematical source expression. It also proves that
`sourceCost ≤ funded` is equivalent to the exact rational coverage
inequality, including nonintegral price boundaries. Thus a nonstale deposit
covers the rounded-up cost. These are generic theorems, not just the
one-to-one pricing cases used in the Solidity harness.

With u64 pool/share words and u64 authenticated deposit shares,
`sourceCost_uint256_safe` proves the entire multiply/add numerator fits
uint256 and its divisor is positive. This also excludes subtract-one
underflow in that expression. `u64_amount_to_base_uint256_safe` proves the
UNIT multiplication bound, and `pricedInput_refund_unit_exact` proves the
refund unit conversion exactly.

This does not assert unconditional equivalence on arbitrary numerical
inputs: Rust cost still has checked-u128 product and u64 output bounds.
The bridge starts from a successful Rust cost result, or from its explicit
covers predicate where appropriate. These range checks must not be erased
when instantiating it. Pool/asset decoding and the link from authenticated
records to their u64 fields remain implementation correspondence obligations.

## 3. Reclaim timing and changing caps

`pastCaps` models the actual conjunction: cost plus current holdings exceeds
the current cap, and either the previous-cap window has expired or the same
cost also exceeds the previous cap. The fixed window is 3,600 seconds.

The new theorems establish the following boundary cases:

- Before the seven-day reclaim wait, a live nonstale record whose cost fits
  the current cap cannot reclaim early. Its funded excess is irrelevant to
  this cap comparison.
- A fitting previous cap protects the record strictly before its change
  timestamp plus `TIME_WINDOW`.
- At exactly that boundary and afterward, only the current cap matters.
- An outstanding forced queue position blocks every live reclaim, even if
  age, staleness or cap conditions would otherwise permit it.
- Frozen reclaim bypasses the age and forced-queue restrictions.
- At the exact seven-day stored-timestamp deadline, a served or unforced
  record satisfies the timing predicate.

`reclaimAtCall` connects those predicates to the existing financial reclaim
entry with full funded-value reimbursement and one UNIT multiplication.
Its success theorem exposes timing eligibility rather than hiding it inside
the old opaque `recordAndTimingOK` flag. Record authentication and exact
external transfer success remain named input boundaries. Timestamps here
are the stored values: interpreting the stored uint40 `madeAt` as the
original full deposit clock additionally requires nontruncation.

## 4. Keyed pending records and atomic cap failure

`ContractDelta.KeyedState` adds per-key pending instances and per-address
refund credits to the currency-aware ledger. `PendingRecord.funded` is a
ghost value recovered from the authenticated deposit key; Solidity does not
store a funded-amount member in its `Pending` struct. The model explicitly
checks correspondence between the claim and this authenticated record.

The local keyed landing proves that:

- the selected pending instance disappears, and other pending instances are
  preserved;
- the selected refund address and aggregate owed receive the same exact
  excess, while other credits are unchanged;
- absent records and underfunded claims reject;
- immediate reuse of the same consumed key rejects;
- a two-element duplicate batch rejects and rolls back its first provisional
  credit/deletion under the atomic transaction model.

The source writes the refund credit before its cap test. Accordingly,
`provisionalLand` includes deletion, financial reallocation and the refund
credit before testing the resulting chain balance. `cap_failure_rolls_back_refund_and_pending`
shows that the atomic model returns the whole prestate when that later cap
check fails. This closes the model-level refund rollback consequence; it
still requires the external EVM rollback correspondence. A fresh deposit at
the same key is a new funded instance and is not prohibited by these claims.

## 5. Freeze claims retired and replaced

`EntryPoints.freezeEligible` now requires only a live chain, remaining queue
demand, and:

`firstQueuedAt + FORCE_DELAY + EXODUS_AFTER ≤ now`.

It does not read `lastLanded`. The following theorem names are retired:

| Retired theorem | Reason | Replacement |
| --- | --- | --- |
| `skip_only_landing_shuts_exodus` | Recent landing alone no longer prevents freeze | `freeze_ignores_last_landed`, `landing_preserves_unserved_exodus`, `recent_landing_can_remain_freezable` |
| `freeze_demands_full_stall` | Landing inactivity is no longer a freeze precondition | `freeze_demands_unserved_queue_age`, `unserved_queue_deadline_suffices` |

`markLanded` still models the uint64 timestamp write, and its existing cast
lemma remains valid. A landing that changes the queue head may expose a
newer timestamp; the invariance lemma deliberately assumes the unserved
head and timestamp remain unchanged. Empty queues still exclude freeze.
The 56-day fourth skip wait still exceeds the 30-day overdue-age threshold
for the same entry, but that numeric inequality is not a global fairness or
eventual-exit theorem.

The separate source `stuck()` and skip guards still use `lastLanded` for
verifier-drop and skip eligibility. Their existing models were retained;
removing the landing-clock guard from `freeze` does not remove it from those
other entry points.
[Source: stuck and skipWait, lines 581–607](https://github.com/z0r0z/tacit/blob/8e8dfab21eb04f7b7dfe218ee5feb40ee9987b45/contracts/starfish/src/TacitBlocksV2.sol#L581-L607);
[land skip guards, lines 920–937](https://github.com/z0r0z/tacit/blob/8e8dfab21eb04f7b7dfe218ee5feb40ee9987b45/contracts/starfish/src/TacitBlocksV2.sol#L920-L937).

## 6. Chain-id bind interface

The current commitment input is five ABI words in this order:

`[chainId, deployment, bindKey, nullifierKey, destination]`.

`bindWords_injective` proves injectivity of this mathematical word list.
Different chain ids therefore give different input words even at the same
address with identical keys and destination. `domainBindCall` performs its
lookup using a supplied digest function and precisely those words. Success
requires a nonzero current-domain commitment old enough for the reveal delay,
and it refines the existing earliest-commitment binding rule.

Distinct words alone do not prove distinct Keccak outputs. The only theorem
asserting distinct commitment keys takes an explicit pairwise noncollision
premise. ABI word-width/byte encoding, real Keccak behavior, real owner
hashing, owner authentication, and uint40 binding-clock correspondence are
not silently supplied. The new interface does not change the existing
eligible-reveal ordering theorem or establish a broader cross-chain exit
security result.

## Validation and evidence

`validation/round5-contract-lean.log` and its JSON companion record direct
Lean 4.19.0 source elaboration of `Contract`, `ContractRefinement`,
`CurrencySolvency`, `EntryPoints`, and the new `ContractDelta`, after a
successful targeted `lake build Tacit.ContractDelta`. The JSON records the
exact SHA-256 of each elaborated source. No `sorry`, `admit`, new axiom or
`native_decide` was introduced.

The updated `scripts/compile_round3_solvency.py` is intentionally kept at its
existing entry-point path. It checks the current production source digest,
pinned Solady files and solc 0.8.39, then writes new round-five evidence files
without overwriting the round-three compiler artifacts. Explicit relative
compiler paths are resolved before the subprocess changes its directory.
The actual command used was:

```sh
python3 scripts/compile_round3_solvency.py --solc .cache/tools/solc-0.8.39
```

Compilation passed for the actual production contract and eleven
financial/liveness/domain specifications. The compiler ABI's `check_*` list
is matched exactly against `round5-contract-symbolic-map.json`.
`validation/round5-solvency-solc.json` and `.log` record the compiler,
source/harness digests, template bytecode sizes/hashes, exact specification
list, warnings and exit status.

The old `check_skip_only_landing_shuts_exodus` specification is retired. Its
young-new-head scenario is renamed `check_young_queue_after_skip_delays_freeze`.
A complementary positive case queues seventeen old entries, lands after
reading sixteen at the exact exodus deadline, and specifies a successful
freeze immediately after that landing. A serialized 2,264-byte state fixture
provides the actual freeze state digest.

Additional specifications cover overfunded refund credit/withdrawal,
refund/deletion rollback on cap failure with a successful retry, cost-fit
reclaim exclusion, the previous-cap boundary, and the chain-id bind domain.
The bind specification explicitly assumes its foreign/current Keccak outputs
differ and uses an explicitly identified owner-hasher stub for its positive
branch. The financial fixtures use accepted-proof and exact-transfer stubs.

**No current-source Halmos, Kontrol or ordinary EVM test execution is claimed.**
The eleven rows are compiled specifications, not discharged production
invariants. The test harness is 58,409 runtime bytes and 58,435 initcode bytes;
solc reports ordinary deployment size-limit warnings for it, so execution
requires a test-runner configuration that supports oversized harnesses or a
future harness split. Production runtime is 23,742 bytes under the recorded
compiler settings. All sizes are compiler templates, not deployed-code
measurements. The symbolic matrix marks every row as not executed and
`reviewed_contract_discharge: false`.

## Remaining assumptions

The local closures above do not turn the handwritten projections into
extracted Solidity/EVM semantics. Remaining obligations are authenticated
key/record correspondence and mapping enumeration; supported-asset and
pool-word parsing; supplying pre-block cost to the entry projection; the
unchecked external portions of `checkedGuards`; real verifier and hash
behavior; exact token transfers and fresh-token creation; EVM transactional
rollback; appropriate clock and storage-cast correspondence; and actual
transaction availability/fairness for eventual execution. The frozen queue
age establishes eligibility only; state authentication and balance reads
must still succeed for a real freeze. No production-source change or
exploit reproduction was needed for this review.
