> Historical round-one notes, retained with their original source pins. Round two supersedes parts of the open-work list. See [current bridge notes](../ROUND2_N3.md), [contract notes](../ROUND2_STATEMENT_CONTRACT.md), [AXIOMS](../AXIOMS.md) and [REMAINING](../REMAINING.md) for current claims.

# A1 and A3: checked model proofs and refinement boundary

Source commit: `fc06a10af2c275290882acf36c9d2db492f6eb6c` in `z0r0z/tacit`.
Toolchain: Lean 4.19.0, `Std`; no Mathlib dependency, custom axiom, `sorry`, `admit`, or `native_decide` is used in these modules.

These are hand-written mathematical models. Neither Rust nor Solidity has been extracted. Their safety proofs quantify over arbitrarily long finite traces, but a compiler/parser/bytecode refinement has **not** been proved. “No fixed trace bound” therefore refers to these models, not every execution of the deployed system.

## A1 theorem inventory

All names below are in namespace `Tacit.Block`. `apply` is the per-asset numerical update after effects have been computed; `run` executes a list of those updates. The model `run` is not the byte-decoding Rust `run`.

| Theorem | Plain-English checked statement | Pinned source modeled |
|---|---|---|
| `apply_conservation` | A successful update satisfies `new pool + outgoing = old pool + incoming` and the same equation for minted/burned shares. | [lib.rs:1319–1331](https://github.com/z0r0z/tacit/blob/fc06a10af2c275290882acf36c9d2db492f6eb6c/contracts/starfish/block/src/lib.rs#L1319-L1331) |
| `apply_bounded` | Successful output pool and share counts fit u64. | [lib.rs:1328–1331](https://github.com/z0r0z/tacit/blob/fc06a10af2c275290882acf36c9d2db492f6eb6c/contracts/starfish/block/src/lib.rs#L1328-L1331) |
| `addFlow_priced` | Two flows priced at the same pre-block rate remain priced when added. | [lib.rs:1275–1285](https://github.com/z0r0z/tacit/blob/fc06a10af2c275290882acf36c9d2db492f6eb6c/contracts/starfish/block/src/lib.rs#L1275-L1285) |
| `sumFlows_priced` | The preceding statement holds for any finite number of spends. | [lib.rs:1275–1285](https://github.com/z0r0z/tacit/blob/fc06a10af2c275290882acf36c9d2db492f6eb6c/contracts/starfish/block/src/lib.rs#L1275-L1285) |
| `apply_rate_nondecreasing` | The virtual-share exchange rate cannot fall when accepted incoming and outgoing flows satisfy the cover/pay inequalities. | [lib.rs:591–621](https://github.com/z0r0z/tacit/blob/fc06a10af2c275290882acf36c9d2db492f6eb6c/contracts/starfish/block/src/lib.rs#L591-L621), [1109–1137](https://github.com/z0r0z/tacit/blob/fc06a10af2c275290882acf36c9d2db492f6eb6c/contracts/starfish/block/src/lib.rs#L1109-L1137) |
| `run_conservation` | Initial pool plus all incoming funds equals final pool plus all outgoing funds across any accepted finite sequence. | [lib.rs:1319–1331](https://github.com/z0r0z/tacit/blob/fc06a10af2c275290882acf36c9d2db492f6eb6c/contracts/starfish/block/src/lib.rs#L1319-L1331) |
| `run_no_excess_exit` | Cumulative outgoing funds never exceed the initial pool plus incoming funds. | Same arithmetic update |
| `pools_word_injective` | The four ordered numerical lanes uniquely identify both pools. This is a lane model, not a theorem about bytes. | [lib.rs:184–190](https://github.com/z0r0z/tacit/blob/fc06a10af2c275290882acf36c9d2db492f6eb6c/contracts/starfish/block/src/lib.rs#L184-L190) |
| `deposit_key_input_injective` | The four-word record plus refund word uniquely determines asset, shares, body, amount, and refund before hashing. | [lib.rs:553–555](https://github.com/z0r0z/tacit/blob/fc06a10af2c275290882acf36c9d2db492f6eb6c/contracts/starfish/block/src/lib.rs#L553-L555), [TacitBlocksV2.sol:742–749](https://github.com/z0r0z/tacit/blob/fc06a10af2c275290882acf36c9d2db492f6eb6c/contracts/starfish/src/TacitBlocksV2.sol#L742-L749) |
| `spendNullifier_rejects_present` | An abstract nullifier already in the spent set is refused. | [lib.rs:325–347](https://github.com/z0r0z/tacit/blob/fc06a10af2c275290882acf36c9d2db492f6eb6c/contracts/starfish/block/src/lib.rs#L325-L347) |
| `spendNullifier_nodup` | One accepted abstract insertion preserves distinctness. | Same insertion guard |
| `nullifier_run_nodup` | Any finite accepted abstract insertion history preserves distinctness. | [lib.rs:1298–1310](https://github.com/z0r0z/tacit/blob/fc06a10af2c275290882acf36c9d2db492f6eb6c/contracts/starfish/block/src/lib.rs#L1298-L1310) |
| `nullifier_run_keeps_used` | Once spent, a key stays in the spent set throughout a finite history. | Same insertion loop |
| `nullifier_cannot_be_respent` | A key spent before an accepted history is rejected afterward. | Same insertion loop |
| `queue_due_progress` | If the next unreached entry is overdue, an accepted landing must have read at least 16 entries, excluding explicit skips. | [TacitBlocksV2.sol:874–895](https://github.com/z0r0z/tacit/blob/fc06a10af2c275290882acf36c9d2db492f6eb6c/contracts/starfish/src/TacitBlocksV2.sol#L874-L895) |
| `queue_no_due_left_below_cap` | With ordered queue timestamps and fewer than 16 reads, every unreached entry is not yet overdue at the judged time. | Same queue guard |

### A1 explicit hypotheses and omitted refinement

1. `Priced` states two *input* inequalities, not the desired price-monotonicity conclusion. They reflect `covers` and the upper bound implied by `pays`/`tip`. The numerical bridge from the executable `Conformance` mirror, including exit fees, integer flooring, and optional fee payout, is proved in `Pricing.lean` below. Summation and the consequent price theorem are proved. Showing the actual Rust `effects` executes those mirrored definitions with those fields remains a source-refinement task.
2. `paidOut` must include all outgoing migrations and all tips actually paid. If the fee recipient is zero, tips stay in the pool and do not enter `paidOut`.
3. Intermediate u128 accumulation and all Rust decoding are outside this natural-number model. Output u64 bounds and arithmetic non-underflow are checked within it.
4. Abstract spent-set membership must be refined to authenticated, ordered predecessor records in the indexed Merkle tree. In particular, authenticity of an opening and preservation of the global successor-list invariant are not proved by the list model. A collision-resistance slogan alone is not such a refinement.
5. Hash equality does not imply byte equality unconditionally. `deposit_key_input_injective` proves uniqueness of the *unhashed* fixed-lane input. Applying it to a Keccak key requires a collision-binding assumption. The 32-byte big-endian lane encoding is a separate obligation/differential-test target.
6. Queue guards use the source's already-computed `judged = max(blockTime, clock - slack)` and `dueAt = queuedAt + FORCE_DELAY`. The theorem does not prove timestamp trust, queue-hash authenticity, skip timing, fair scheduling, eventual inclusion, or proof validity. The source's additional backlog guard narrows this overapproximated model further and cannot weaken the proved safety statement.

### Executable pricing bridge

`Tacit/Pricing.lean` imports the independently differential-tested `Tacit.Conformance` mirror. These additional names are in namespace `Tacit.Pricing`.

| Theorem | Plain-English checked statement | Pinned source modeled |
|---|---|---|
| `tip_implies_priced_exit` | A successfully computed rounded tip costs at most the worth of its burned fee shares. | [lib.rs:612–621](https://github.com/z0r0z/tacit/blob/fc06a10af2c275290882acf36c9d2db492f6eb6c/contracts/starfish/block/src/lib.rs#L612-L621) |
| `retained_fee_priced` | If no tip leaves the pool, burning fee shares satisfies the same outgoing-value bound. | [lib.rs:1316–1325](https://github.com/z0r0z/tacit/blob/fc06a10af2c275290882acf36c9d2db492f6eb6c/contracts/starfish/block/src/lib.rs#L1316-L1325) |
| `effects_priced_with_tip` | Passing the mirrored deposit, exit, and tip checks implies the aggregate spend's two pricing inequalities. | [lib.rs:1080–1137](https://github.com/z0r0z/tacit/blob/fc06a10af2c275290882acf36c9d2db492f6eb6c/contracts/starfish/block/src/lib.rs#L1080-L1137) |
| `effects_priced_without_tip` | Passing the deposit and exit checks implies those inequalities when the entire fee stays in the pool. | Same effects and fee aggregation |
| `successful_effect_rate` | A successful numerical update satisfying all three mirrored pricing checks cannot reduce the virtual-share rate. | [lib.rs:1319–1331](https://github.com/z0r0z/tacit/blob/fc06a10af2c275290882acf36c9d2db492f6eb6c/contracts/starfish/block/src/lib.rs#L1319-L1331) |
| `successful_block_rate` | Any finite collection of such effects, all priced at the pre-block rate, cannot reduce the rate when its aggregate update succeeds. | [lib.rs:1275–1331](https://github.com/z0r0z/tacit/blob/fc06a10af2c275290882acf36c9d2db492f6eb6c/contracts/starfish/block/src/lib.rs#L1275-L1331) |

This bridge proves the arithmetic implication; finite differential tests remain evidence, not a proof of Rust/Lean equivalence. `effects_priced_without_tip` proves non-dilution only; it does not assert the minimum fee was paid. The source separately calls `tip` even when the fee recipient is zero, enforcing that minimum.

## A3 theorem inventory

All names below are in namespace `Tacit.Contract`. Financial fields use base token units; source `inChain` and `pendingIn` are multiplied by `UNIT`. `exited`, `withdrawn`, `refunded`, `deposited`, `donated`, and `writtenOff` are ghost counters, not extra contract storage.

| Theorem | Plain-English checked statement | Pinned source modeled |
|---|---|---|
| `accounting_preserved` | Every modeled successful transition preserves the three financial book identities. | [deposit/reclaim:661–709](https://github.com/z0r0z/tacit/blob/fc06a10af2c275290882acf36c9d2db492f6eb6c/contracts/starfish/src/TacitBlocksV2.sol#L661-L709), [land:911–951](https://github.com/z0r0z/tacit/blob/fc06a10af2c275290882acf36c9d2db492f6eb6c/contracts/starfish/src/TacitBlocksV2.sol#L911-L951), [migrate/withdraw:980–1009](https://github.com/z0r0z/tacit/blob/fc06a10af2c275290882acf36c9d2db492f6eb6c/contracts/starfish/src/TacitBlocksV2.sol#L980-L1009), [exodus:1132–1144](https://github.com/z0r0z/tacit/blob/fc06a10af2c275290882acf36c9d2db492f6eb6c/contracts/starfish/src/TacitBlocksV2.sol#L1132-L1144) |
| `accounting_implies_solvency` | The three identities imply cash covers chain funds, pending deposits, and owed credits. | Same financial paths |
| `solvency_preserved` | One modeled successful transition from solvent books leaves solvent books. | Same financial paths |
| `reachable_accounting` | All finite histories from zero balances satisfy the financial identities. | Same financial paths |
| `reachable_solvency` | All such histories remain solvent. | Same financial paths |
| `exits_never_exceed_deposits` | Cumulative normal, migration, and exodus exit credits cannot exceed cumulative deposits. | Same financial paths |
| `paid_never_exceeds_deposits` | Withdrawals plus refunds cannot exceed deposits. | Same financial paths |
| `freeze_is_monotone` | A successful transition cannot unfreeze a frozen state. | [freeze:1020–1056](https://github.com/z0r0z/tacit/blob/fc06a10af2c275290882acf36c9d2db492f6eb6c/contracts/starfish/src/TacitBlocksV2.sol#L1020-L1056) and entry guards |
| `freeze_closes_live_entries` | No successful deposit, land, normal credit, or force transition exists from frozen state. | [deposit:661–663](https://github.com/z0r0z/tacit/blob/fc06a10af2c275290882acf36c9d2db492f6eb6c/contracts/starfish/src/TacitBlocksV2.sol#L661-L663), [force:804–806](https://github.com/z0r0z/tacit/blob/fc06a10af2c275290882acf36c9d2db492f6eb6c/contracts/starfish/src/TacitBlocksV2.sol#L804-L806), [land:851–853](https://github.com/z0r0z/tacit/blob/fc06a10af2c275290882acf36c9d2db492f6eb6c/contracts/starfish/src/TacitBlocksV2.sol#L851-L853) |
| `freeze_persists_for_entire_execution` | Freeze persists across arbitrarily many further modeled calls. | Same freeze/entry guards |
| `consume_clears_slot` | Successful pending consumption removes that key. | [reclaim:693–709](https://github.com/z0r0z/tacit/blob/fc06a10af2c275290882acf36c9d2db492f6eb6c/contracts/starfish/src/TacitBlocksV2.sol#L693-L709), [land:915–921](https://github.com/z0r0z/tacit/blob/fc06a10af2c275290882acf36c9d2db492f6eb6c/contracts/starfish/src/TacitBlocksV2.sol#L915-L921) |
| `consume_pays_recorded_amount` | The consumed amount is exactly the amount associated with the slot in the model. | Same pending paths |
| `reclaim_cannot_pay_twice` | Without a new funded deposit at that key, land/reclaim consumption cannot succeed again. | Same pending paths |
| `consume_keeps_other_slots` | Consuming one key preserves every other pending key. | Same pending paths |
| `bind_only_replaces_with_earlier` | A successful replacement must have a strictly earlier commitment timestamp. | [bind:1084–1097](https://github.com/z0r0z/tacit/blob/fc06a10af2c275290882acf36c9d2db492f6eb6c/contracts/starfish/src/TacitBlocksV2.sol#L1084-L1097) |
| `bind_refuses_ties_or_later` | Equal or later commitment timestamps cannot replace the current binding. | Same binding guard |
| `keepEarliest_agrees_with_bind` | Retaining the old binding on a rejected reveal gives the executable earliest-binding fold. | Same binding guard |
| `keepEarliest_no_later` | The retained timestamp is no later than either candidate. | Same binding guard |
| `bindRun_no_later_than_initial` | Arbitrarily many eligible reveals cannot move a binding to a later commitment. | Same binding guard |
| `bindRun_honours_earliest` | The final binding's timestamp is no later than every eligible revealed commitment. | Same binding guard |

### A3 refinement map to existing Halmos checks

| Lean result | Existing harness | Required implementation-to-model link |
|---|---|---|
| `solvency_preserved` over `deposit` | `check_deposit_keeps_solvency`, `TacitBlocksV2HalmosC.t.sol:159–176` | The exact received-balance delta equals the credited deposit, with the `UNIT` conversion. |
| `solvency_preserved` over `withdraw` | `check_withdraw_keeps_solvency`, lines 111–117 | The owed slot and total owed decrease by the same amount; successful external transfer decreases cash by that amount. |
| `reclaim_cannot_pay_twice`, `consume_pays_recorded_amount` | `check_reclaim_waits`, lines 135–155 | Pending-slot existence, full record/refund binding, deletion, and its agreement with the aggregate pending counter. The Lean proof does not establish reclaim timing. |
| `accounting_preserved` over `other` | `check_governance_moves_nothing`, lines 210 onward | The modeled governance event leaves financial books unchanged. The one-time TAC-token switch needs an explicit denomination-preserving refinement; it is not covered by a silent no-op assumption. |

The references are a proposed refinement map, **not** a machine-checked refinement theorem and not a claim to have rerun Halmos.

### A3 explicit hypotheses and omissions

1. Successful token transfers change balances exactly as modeled, reverts are atomic, and tokens cannot reduce the contract's balance asynchronously. Positive donations are modeled explicitly. The code's deposit delta check helps, but arbitrary malicious/rebasing-token behavior is not proved safe.
2. Exodus payout is at most the reserved base-unit amount. The model records the difference as a haircut. The source's `exodusHeld ≤ pool × UNIT` and division-floor argument must establish this premise; neither actual hash-verified note ownership nor the frozen root binding is modeled here.
3. The per-asset financial model and pending-slot model are separate. Their consistency with each other and with hashed records remains a refinement obligation. This is not an end-to-end proof that every source reclaim selects the intended amount.
4. The binding model takes only eligible authenticated reveals. It does not prove commitment hiding/binding, hash-owner correctness, reveal delay, settlement delay, or protection against disclosures on another chain.
5. Timestamps are natural numbers. Relating `uint40` timestamps to this model needs the environmental range condition `timestamp < 2^40`; Solidity u256 arithmetic and compiler/EVM behavior are not formalized here.
6. Freeze may happen at any time in the overapproximation. Closure and monotonicity remain valid, but its 30-day/demand preconditions and scheduling liveness are not proved.
7. Reentrancy exclusions, governance verifier changes, `switchTac`, external call semantics, and complete call atomicity are outside this model. `other` must only represent an implementation transition that actually leaves these books unchanged.

## Specification clarifications exposed by source alignment

No new production-code bug is claimed by these two model proofs. Two literal handoff formulations need qualification before they can be theorem statements:

1. **Forced entry: reached is not always executed.** The handoff asks for every due forced entry to be included or the block invalid. The actual acceptance rule permits the bounded-work alternative (`MAX_FORCED = 16`), and entries can be refused as invalid, redundant, or cap-exceeding, or passed over under the separately checked stuck rule. An abstract queue of 17 due entries with 16 reads satisfies the progress guard while one remains. The checked theorem expresses the implemented exception; the suggested correction is to state this exception in the formal requirement, not remove the contract's work cap.
2. **Refund binding spans two components.** Rust's `deposit_record` holds four words; the contract appends the refund address for the key. The checked encoding theorem therefore covers that five-word input. The suggested wording is “the deposit's contract key binds the four-word record and its refund address.”

## Verification commands

From `contracts/starfish/fv/lean`:

```sh
lake env lean Tacit/Block.lean
lake env lean Tacit/Contract.lean
lake build Tacit.Pricing
```

All passed with Lean 4.19.0 in this work session. The root project also runs the integrated build and a separate axiom audit.
