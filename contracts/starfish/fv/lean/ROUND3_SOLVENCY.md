# Round 3: currency solvency, guarded calls, and exodus checks

## Result and claim level

The new `CurrencySolvency.lean` and `EntryPoints.lean` modules contain **63 checked theorems**: 30 about currency accounting and finite histories, and 33 about guarded financial calls, ordered loops, exodus notes and clocks. Their source target is Tacit commit **`d26310b301a38dbaf3d936671218566ec77bcf45`**. The existing switch projection in `ContractRefinement.lean` is corrected to the current source. The five specifications in `symbolic/TacitRound3Solvency.t.sol` compile together with the actual production contract using solc 0.8.39 and pinned Solady v0.1.26.

This is a checked mathematical contract model and a **partial L2 Solidity bridge** in the project's claim-level vocabulary. The round-three request's task named “L3” means the solvency work item; it does not upgrade the project's cryptographic L3 claim. The new source-directed projections are handwritten. No Solidity compiler correctness, EVM extraction, proof-verifier soundness, or arbitrary external-token semantics is established. **Halmos and Kontrol symbolic execution were not run.** The compiled harness is the proposed next executable bridge, not a passed symbolic proof.

## Currency-aware liabilities and physical payouts

For one asset, the state keeps chain liabilities, pending deposit liabilities and owed credits in **base token units**. Its active token is a currency identifier. A separate book for every actual currency tracks cash, exact deposit receipts, switch minting, donations and successful physical payouts. Two invariants are proved:

- For each currency separately, `cash + paid = received + minted + donated`.
- For the active currency, `chain + pending + owed ≤ cash`.

`step_preserves_solvency` checks all constructors of the operational financial relation. A deposit receives exactly its added pending amount. Landing transfers pending liabilities to chain liabilities. Ordinary exits and migration totals transfer checked chain amounts to owed credits. Exodus reduces chain reserve and creates a credit no greater than that reserve. Withdrawals and reclaims reduce their corresponding liability and cash together. Force, failed calls and unrelated metadata steps make no financial change. Freeze preserves the liability fields and makes the frozen flag permanent. Switch installs new minted backing in the replacement currency.

A “payout” in the cumulative cash theorem is a physical withdrawal or pending-deposit refund. An exit in `land`, a migration total and an exodus note first create an owed credit; counting these as an additional physical payout would count the same obligation twice. `step_payout_bounded_by_liabilities` proves each physical payout is no greater than the prestate liability sum. `step_payout_has_cash_backing` derives the cash bound from solvency. `step_paid_counter_exact` proves the counters record precisely those successful physical payments, including identity behavior on failed transactions.

`execution_preserves_solvency` and `execution_preserves_currency_accounting` extend the invariants to every finite mixed model history. From the explicit empty genesis, `all_history_liabilities_backed` gives backing at every final state, and `per_currency_payouts_bounded` gives cumulative payouts no greater than that currency's receipts, donations and switch mint. Neither theorem adds the old and replacement token amounts into a purported common economic value.

These statements assume exact supported transfer behavior. An external token that loses balances independently, refuses needed transfers, or debits extra funds does not satisfy the model's financial transition semantics. Availability of a token transfer is distinct from accounting sufficiency. The proofs do not assert a cash-backing invariant across arbitrary negative rebases or externally induced token losses.

## The current switch guard and the donation finding

The current [switch implementation](https://github.com/z0r0z/tacit/blob/d26310b301a38dbaf3d936671218566ec77bcf45/contracts/starfish/src/TacitBlocksV2.sol#L662-L674) rejects `pendingIn[TAC_ASSET] != 0` and mints exactly `inChain[TAC_ASSET] * UNIT + totalOwed[TAC_ASSET]`. The inherited round-two projection had included pending in supply and lacked this guard. It now has:

- `switchSupply = chainUnits * UNIT + totalOwed`.
- Successful `switchTac` requires original token identity and `pendingUnits = 0`.
- `switched_supply_exact_backing` explicitly takes the zero-pending premise.

The previous liabilities-preservation and once-only theorems still hold. Their English/source entries are supplied as three inherited updates in `round3-solvency-map.json`.

The new history does not model switch as an unchanged balance. If the old currency has 100 units of deposit backing and 10 donated units, switch leaves the old book at 110 and creates exactly 100 replacement units for the retained liabilities. `donation_switch_example` checks this instance. `switch_preserves_old_book`, `switch_exact_active_backing`, and `retired_book_fixed_for_history` prove the general properties. The operational switch requires a distinct, fresh replacement currency book; this is the named constructor/address semantic boundary. It prevents silently overwriting a book that had already recorded payouts. Donations to a retired token after switch are outside the active-currency event vocabulary; adding such donations would increase its cash without creating active liabilities, but the present “retired book fixed” theorem intentionally covers only modeled contract histories.

Switch is permitted after freeze, matching the source. The frozen flag and existing exodus payout ratio remain fixed. Newly minted nominal backing does not silently recompute `exodusHeld` or increase a note's already-fixed payout ratio.

## Guarded entry projections and source order

`EntryPoints` uses `Option` for a whole projected call and an `atomic` boundary for commit or rollback. `none` returns the complete prestate. This makes failed external transfers and failures in later checks explicit; it remains an abstraction of EVM transaction rollback.

The source-directed financial entry projections cover deposits, refunds, withdrawal, force, switch, land and exodus exit batches. A successful projection refines the financial relation. Boolean arguments named `checkedGuards`, `addressOK`, `recordAndTimingOK`, `bindingOK`, `openingOK`, `exactReceipt` and `creationOK` carry remaining source/authentication/external-call facts. Proving that deployed Solidity establishes those predicates is still required. They are not proved true by the financial arithmetic.

The [land financial loops](https://github.com/z0r0z/tacit/blob/d26310b301a38dbaf3d936671218566ec77bcf45/contracts/starfish/src/TacitBlocksV2.sol#L938-L980) execute in their actual order: deposits, exits, migration totals, then equality to the final pool word. Each deposit checks its pending debit and cap before outgoing exits are applied. Each outgoing credit checks its chain debit. `landCall_refines` constructs the finite financial trace in this order and derives the final pool equality; it does not assume the desired output balance. A later failed cap, debit or pool-word check makes the whole projected call fail. Record-key lookup, multi-asset decoding, list hashing, verifier results, leader rules, queue selection and the rest of the source entry remain explicit correspondence work.

Amounts in these functions are already multiplied into base units. Source `uint64` counts, `uint256` arithmetic overflow/revert behavior and all byte encodings are not fully reduced to these natural-number functions. Existing record-sum and public-statement proofs can supply parts of that connection, but their composition into a full entry-point theorem remains open.

## Freeze reserve, exodus and duplicate notes

The freeze-reserve theorem uses the observed balance and the protected amount `pending * UNIT + oldOwed`. If that protected amount is covered, `exodus_credits_keep_pending_and_owed` proves that all accepted scaled note credits plus the protected amount fit within the observed freeze balance. It reuses the checked sum of nominal note-unit debits and the exact floor scaling. This theorem does **not** assume that the full nominal note pool still has cash backing. It therefore describes the source's haircut behavior as well as full backing, while explicitly requiring coverage of the protected pending/owed amounts. If even those are not covered, this particular preservation statement does not apply.

For the ordinary history solvency theorem, by contrast, the initial state is solvent and no unrecorded token loss is included. `scaled_note_refines` derives `paid ≤ nominal reserve` from `held ≤ pool * UNIT`, so the financial exodus step does not need an unexplained extra payout inequality. That source reserve bound holds for the `min(available, poolWorth)` freeze construction.

The [current exit loop](https://github.com/z0r0z/tacit/blob/d26310b301a38dbaf3d936671218566ec77bcf45/contracts/starfish/src/TacitBlocksV2.sol#L1132-L1173) validates basic asset/value/position fields before testing the exited-nullifier set. A basic-valid duplicate is skipped before expensive opening checks. A fresh note checks its openings, debits the quotient-derived nominal amount and records its nullifier. A batch with no fresh note is rejected. The model preserves this order:

- `exitOne_skips_already_exited` proves the duplicate branch is an identity.
- `exitOne_cannot_credit_same_nullifier_twice` proves a fresh credit cannot be repeated by the same basic-valid note.
- `exitNotes_refines` handles arbitrary finite note batches.
- `all_duplicate_exit_batch_reverts` matches the current all-duplicate rejection.
- `exitCall_preserves_solvency` combines the ordered loop with the reserve bound.
- A failed whole batch rolls back both exited nullifiers and financial books in `atomicExit`.

The nullifier value, note membership, predecessor nonmembership and owner binding are still input predicates at this financial interface. The batch proof is a replay/accounting proof conditional on those authentication facts, not a cryptographic authentication theorem.

## Skip-only land and exodus eligibility

Every successful [landing writes `lastLanded`](https://github.com/z0r0z/tacit/blob/d26310b301a38dbaf3d936671218566ec77bcf45/contracts/starfish/src/TacitBlocksV2.sol#L989-L1000), including a skip-only landing. The clock projection models the actual narrowing cast as `now % 2^64`. Under the stated `now < 2^64` bound, `skip_only_landing_shuts_exodus` proves freeze cannot become eligible before that landing plus 30 days, even with queue demand still present. `freeze_demands_full_stall` separately requires both landing inactivity and an entry overdue throughout that 30-day interval; `empty_queue_shuts_exodus` rules out an idle queue.

`fourth_skip_wait_exceeds_exodus` checks that the continuing fourth skip wait is 56 days while the freeze age is 30 days. It does not prove all schedules eventually freeze: continued successful ordinary landings reset the clock, and termination/fairness claims require additional temporal premises. The current work claims the exact shut-window and stall predicates.

## Compiled symbolic specifications

The harness deploys the unchanged real `TacitBlocksV2` constructor and reaches its states through actual public calls. It does not seed private storage slots or reuse a prior runtime fixture. Three small dependencies expose their scope: an exact-transfer token with a controllable false-return mode, a proof verifier that accepts every proof, and a hasher placeholder that is never called by these five specifications. This intentionally isolates financial and clock control flow. It does not test proof soundness or exodus opening cryptography.

| Harness specification | Concrete assertions | Lean correspondence |
|---|---|---|
| `check_switch_currency_backing` | Deposit, land, credit, donate, switch; original cash stays; replacement balance equals liabilities; second switch rejected | `switch_preserves_old_book`, `switch_exact_active_backing`, `switch_cannot_repeat`, `donation_switch_example` |
| `check_switch_refuses_pending` | A real pending deposit prevents switch and leaves currency and balances unchanged | `switch_never_mints_for_pending`, `switchCall_refines` |
| `check_failed_withdraw_rolls_back` | False-return transfer reverts actual liability writes; successful retry pays exactly once and stays backed | `failed_transfer_rolls_back`, `owed_is_payable`, `step_preserves_solvency` |
| `check_land_and_payout_keep_backing` | Actual deposit/land/credit/withdraw sequence stays backed with an optional donation | `landCall_keeps_solvency`, `step_payout_has_cash_backing`, `per_currency_payouts_bounded` |
| `check_skip_only_landing_shuts_exodus` | Actual skip-only land leaves a fresh queue item; every elapsed interval below 30 days fails freeze specifically with `NotStuck` | `skip_only_landing_shuts_exodus` |

The failed-withdraw test retries successfully with the same credit after removing token refusal, avoiding a meaningless assertion satisfied by an unrelated earlier failure. The skip-only test deliberately keeps a fresh second queue entry, so it does not pass only because the queue became empty. A full symbolic run must also demonstrate the successful setup paths are reachable.

### Reproduce compilation

Install solc **0.8.39+commit.ce47f2c8**. The exact tool used in this environment was verified against the official release manifest by the parent validation work. Place Solady **v0.1.26**, commit **`acd959aa4bd04720d640bf4e6a5c71037510cc4b`**, in `contracts/lib/solady`, or point the driver at an existing checkout. The compiler driver verifies the exact content hashes of the two consumed Solady files, so a supplied source snapshot does not require Git metadata.

From `contracts/starfish/fv/lean`:

```sh
lake build Tacit.CurrencySolvency Tacit.EntryPoints
python3 scripts/compile_round3_solvency.py --solc /path/to/solc-0.8.39
```

If the dependency is not included in the received snapshot, from the repository root:

```sh
git clone --branch v0.1.26 --depth 1 https://github.com/Vectorized/solady.git contracts/lib/solady
git -C contracts/lib/solady rev-parse HEAD
```

The driver fixes via-IR, optimizer runs 200, Prague EVM, and disabled metadata hash/CBOR. It records actual compiler warnings, exact source hashes, sizes and compiler bytecode-template hashes in `validation/round3-solvency-solc.log` and `.json`. Template hashes are not deployed-runtime hashes: constructor immutables and deployment environment still matter. The production runtime template is 23,451 bytes; the test wrapper is 43,813 bytes because it embeds creation code. The isolated `symbolic/foundry.toml` increases the **test wrapper** code-size limit and does not alter production build configuration.

### Run symbolic tools as a separate gate

The isolated Foundry configuration is prepared for these specifications and the settlement harness. With compatible Foundry/Halmos installed, the intended command from the Lean directory is:

```sh
halmos --root symbolic --contract TacitRound3Solvency --function 'check_'
```

This invocation and its tool-version compatibility were **not executed here**. Inspect the compiled functions and choose per-function runs if solver cost requires it. Record Halmos version, compiler settings, solver results, unsupported operations, path counts and whether any setup path reverted. A Kontrol port should preserve the same exact public-call setup and assertions; no Kontrol proof result is claimed by supplying this harness. An inconclusive, unsupported or timed-out run must remain inconclusive rather than be recorded as passing.

## Files and integration

`round3-solvency-map.json` gives one precise English statement and pinned source anchor for every new theorem, plus the three inherited switch-description updates. The parent integration owns the aggregate README index, AXIOMS, REMAINING, source lock and global validation. The focused axiom report records the logical foundations used by the 63 new theorems; the full-project audit remains the authoritative combined inventory. No production contract file was modified by this work.
