# Round four M6: symbolic specification correspondence and evidence status

## Result status

The brief says Halmos/Kontrol were run on the 15 specifications. **The run
artifacts have not been supplied or independently reviewed.** This package
therefore records zero verified solver results and zero contract-refinement
obligations discharged from those runs. It does not reinterpret compilation,
the user's report that runs occurred, or the existence of a specification as
a solver pass. The two harnesses compile against the reviewed production
source with solc 0.8.39; current compiler reports are retained separately.

The complete machine-readable mapping is `round4-symbolic-map.json`.
`scripts/symbolic_results.py` checks that all 15 source specification names are
covered exactly once, every referenced Lean theorem exists, and the compiler
reports match the actual harness and production source bytes.

## Per-specification map

Each row describes what a complete successful symbolic run would establish
within that harness's reachable states and symbolic inputs. The Lean theorems
already prove their own mathematical statements; symbolic evidence would
support a slice of source/bytecode correspondence, not prove those statements
again or automatically establish their universal runtime instantiation.

| Specification | Related Lean statements | Specified contract behavior | Reviewed result |
|---|---|---|---|
| `check_unrecorded_rejected` | `Settlement.empty_invariant`; `Settlement.step_unrecorded`; `Settlement.step_past_last` | An arbitrary step/index against a fresh two-step instance rejects and creates no record or verified flag. | Pending raw run evidence |
| `check_begin_only_records_zero` | `Settlement.begin_records_zero`; `Settlement.begin_does_not_verify` | A successful fixture begin records its returned state at index zero, not one, and leaves verified false. | Pending raw run evidence |
| `check_cannot_skip_index` | `Settlement.accepted_step_has_prior_prefix`; `Settlement.verified_checks_every_index` | After begin, calling fixture index one with the begin state rejects and preserves the zero record. | Pending raw run evidence |
| `check_consumed_record_rejects_replay` | `Settlement.step_consumes_record`; `Settlement.step_no_immediate_replay`; `Settlement.no_replay_of_binding` | The first fixture step consumes index zero, records one, and immediately repeating the same call rejects. | Pending raw run evidence |
| `check_failed_calls_restore_record` | `Settlement.failed_transaction_unchanged`; `Settlement.failed_stage_rollback` | Bad-length and stage-rejected chunks revert while the recorded state and unverified flag remain. | Pending raw run evidence |
| `check_verifies_only_after_last` | `Settlement.final_step_consumes_and_verifies`; `Settlement.finish_verified_only_last`; `Settlement.intermediate_step_does_not_verify` | The two-step fixture verifies only on its accepting final step and consumes both records. | Pending raw run evidence |
| `check_wrong_accept_reverts_final` | `Settlement.failed_transaction_unchanged`; `Settlement.final_step_consumes_and_verifies` | A fixture returning the wrong final word rejects and preserves the last record and false verified flag. | Pending raw run evidence |
| `check_stranger_can_advance` | `Settlement.caller_neutral`; `Settlement.stranger_preserves_verified` | A second contract calls both successful steps and the fixture reaches verified. | Pending raw run evidence |
| `check_restart_can_recreate_consumed_key` | `Settlement.begin_rerecords` | Repeating the same begin after consumption recreates the same key and permits another first step. | Pending raw run evidence |
| `check_verified_stays_true` | `Settlement.transaction_verified_monotone`; `Settlement.stranger_preserves_verified` | Verified stays true after a failed replay and a new fixture begin. | Pending raw run evidence |
| `check_switch_currency_backing` | `CurrencySolvency.switch_exact_active_backing`; `CurrencySolvency.switch_preserves_old_book`; `CurrencySolvency.switch_keeps_liabilities`; `CurrencySolvency.switch_cannot_repeat` | An actual deposit/land/credit prefix plus old-token donation is followed by one switch with exact replacement backing, preserved old cash and liabilities, and second-switch refusal. | Pending raw run evidence |
| `check_switch_refuses_pending` | `CurrencySolvency.switch_never_mints_for_pending` | A switch with positive pending TAC rejects and preserves the active token, pending units and balance. | Pending raw run evidence |
| `check_failed_withdraw_rolls_back` | `EntryPoints.failed_transfer_rolls_back`; `EntryPoints.withdrawCall_refines`; `CurrencySolvency.step_payout_has_cash_backing` | A false-return transfer preserves owed/cash; a successful retry pays exactly once and preserves backing. | Pending raw run evidence |
| `check_land_and_payout_keep_backing` | `EntryPoints.landCall_keeps_solvency`; `CurrencySolvency.step_payout_has_cash_backing`; `CurrencySolvency.per_currency_payouts_bounded` | Actual deposit, donation, landing, credit and payout retain liability backing and pay the specified units. | Pending raw run evidence |
| `check_skip_only_landing_shuts_exodus` | `EntryPoints.skip_only_landing_shuts_exodus`; `EntryPoints.landing_clock_exact` | A skip-only landing updates lastLanded while a queue item remains; freeze rejects for the selected later-time range. | Pending raw run evidence |

## Exact discharge limits

The settlement harness imports the real
[ZkStreamBase](https://github.com/z0r0z/tacit/blob/f818d3562ad6d63bdcda027eb569a26e15e5c780/contracts/starfish/src/zk/ZkStreamBase.sol)
but uses a two-step plan with deterministic test stages. Those stages validate
no cryptographic proof. Thus even all ten passes would concern the selected
framework paths under that plan, including immediate per-attempt replay,
rollback and final-word behavior. They would not discharge a real stage's
continuation closure/availability, final generated entry identity, hash-key
binding, arbitrary-history induction, or the fairness premise of the new
liveness theorem. A stranger completing one fixture is a useful positive
case; it is not a universal anti-griefing result.

The five financial specifications import the actual
[TacitBlocksV2](https://github.com/z0r0z/tacit/blob/f818d3562ad6d63bdcda027eb569a26e15e5c780/contracts/starfish/src/TacitBlocksV2.sol),
reach their preconditions through real public entry points, and use exact
transfer token mocks, accepted-proof stubs and selected queue/time inputs.
Complete passes would check the asserted balances and inspected storage in
these bounded compositions. They would not establish accepted-proof
soundness, arbitrary token/reentrancy behavior, every authenticated storage
projection, or the all-history currency-solvency theorem's entire
implementation boundary. The harness runtime is deliberately large; its
100,000-byte test limit is not a claim that production deployment bypasses
EVM size rules.

The JSON map gives a separate `discharge_limit` for every row. For example,
`check_cannot_skip_index` checks one skip pattern after begin; it does not
replace `verified_checks_every_index`'s induction over arbitrary valid
histories. `check_failed_calls_restore_record` checks selected keys/flags,
not equality of every EVM state component after every failure. The withdrawal
spec includes a successful retry so that rejection alone is not mistaken for
the intended transfer failure behavior.

## How to review the promised artifacts

Retain the unedited output and command, full Tacit source revision, both
harness hashes, all imported-source hashes, compiler/settings, runner/solver
versions, test selection, timeout/unwind settings, and the result for every
specification. Reconcile them against the matching source snapshot before
assigning any contract-level conclusion. A result from another commit can
still apply to identical reviewed source bytes, but that equivalence must be
recorded rather than assumed.

For each Halmos and Kontrol result separately, distinguish a completed proof
from a bounded proof, timeout, unknown, unsupported operation, vacuous domain,
skipped test, or ordinary concrete execution. Inspect path/assumption
coverage and framework semantics before treating a nominal pass as discharge.
The concrete success paths in the harness help assess reachability but do
not themselves prove that a runner covered its symbolic domain. Compiler
success and passing source-hash checks remain compiler/provenance evidence.

No result files have been fabricated and no solver logs have been inferred
from the brief. Once the actual artifacts are supplied, this matrix is ready
for a source-matched result review. The ordinary validation pipeline checks
the map now while retaining `result_artifacts_received: false`.
