# Findings and specification corrections

Pinned source only: Tacit `fc06a10af2c275290882acf36c9d2db492f6eb6c`; Ziren `d639ec4a8ee1726dc336446290872f045ba1ecfa`. No production source was changed. No new funds-loss vulnerability is established by this proof package.

## F1 — final-mix regression test does not weaken the parameter

**Category:** test correctness. **Location:** [Ziren `whir/zk.rs:2316–2319`](https://github.com/z0r0z/Ziren/blob/d639ec4a8ee1726dc336446290872f045ba1ecfa/crates/pcs/src/whir/zk.rs#L2316-L2319), with [the cap/function at 1578–1589](https://github.com/z0r0z/Ziren/blob/d639ec4a8ee1726dc336446290872f045ba1ecfa/crates/pcs/src/whir/zk.rs#L1578-L1589).

**Failing property:** changing the test configuration's final-query grind from 27 to 20 is expected to reduce terminal mix credit below its target.

**Concrete arithmetic trace:** `final_mix_pow_bits = min(final_pow_bits, 14)`. Thus `min(27,14)=14` and `min(20,14)=14`. All other inputs to the terminal calculation stay fixed, so the compared mix credit stays fixed. Lean checks the equality in `SecurityBudget.stale_final_mix_test`. This establishes the test inconsistency; the full upstream Rust test suite was not run here.

**Suggested fix:** set the weakened value to `ZK_FINAL_MIX_POW_BITS - 1` (13 at this pin) and assert the intended lower credit. Update the nearby stale 23-bit credit comment and the earlier 107.6-bit prose. The pinned source formula's final-mix raw value is approximately 116.390452, with a 14-bit cap; the mathematical integer certificate has floor 116.

## F2 — `floor_bits` documentation promises more precision than its implementation

**Category:** conservative documentation discrepancy. **Location:** [Ziren `zk_budget.rs:50–52`](https://github.com/z0r0z/Ziren/blob/d639ec4a8ee1726dc336446290872f045ba1ecfa/crates/pcs/src/zk_budget.rs#L50-L52).

**Failing property:** the docstring calls the function exact `floor(elements * log2(p))`.

**Concrete arithmetic trace:** at 51 elements, the implementation gives `51*3098/100 = 1579`, while `2^1580 <= p^51 < 2^1581`. `SecurityBudget.centibit_estimate_is_not_exact` checks both claims. The separate generic theorem `floorBits_exact_lower` proves that the estimate remains conservative for every natural element count.

**Suggested fix:** call it a conservative whole-bit lower estimate. No security-parameter increase is implied by this documentation correction.

## S1 — forced inclusion requires the work-cap qualification

**Category:** handoff/specification clarification. **Location:** [TacitBlocksV2.sol:874–895](https://github.com/z0r0z/tacit/blob/fc06a10af2c275290882acf36c9d2db492f6eb6c/contracts/starfish/src/TacitBlocksV2.sol#L874-L895).

The literal handoff asks for every due entry to be included or the block invalid. The implemented guard allows a block to read 16 entries while additional due entries remain. For a queue of 17 due entries, 16 reads and zero skips satisfy the progress guard. Reached entries can also be invalid, redundant or cap-exceeding, and the separately checked stuck path permits explicit skips.

**Suggested correction:** state that a landing must reach all due entries or meet the `MAX_FORCED` read limit, subject to the explicit skip rules. Do not reinterpret this as guaranteed execution of every payload in that block. The Lean theorem uses the actual guard.

## S2 — refund binding spans the record and its contract key

**Category:** handoff/specification clarification. **Locations:** [Rust record](https://github.com/z0r0z/tacit/blob/fc06a10af2c275290882acf36c9d2db492f6eb6c/contracts/starfish/block/src/lib.rs#L553-L555) and [Solidity key](https://github.com/z0r0z/tacit/blob/fc06a10af2c275290882acf36c9d2db492f6eb6c/contracts/starfish/src/TacitBlocksV2.sol#L742-L749).

Rust's four-word `deposit_record` has asset, shares, body and amount. Solidity appends the refund word before hashing the deposit key. The Lean injectivity theorem therefore covers the combined unhashed five-word input. A statement that the Rust record alone contains/binds the refund would be false.

## S3 — output AIR witnesses do not establish output-owner preimage knowledge

**Category:** specification/coverage boundary. **Locations:** [output AIR](https://github.com/z0r0z/tacit/blob/fc06a10af2c275290882acf36c9d2db492f6eb6c/contracts/starfish/spend/src/lib.rs#L386-L394) and [witness builder](https://github.com/z0r0z/tacit/blob/fc06a10af2c275290882acf36c9d2db492f6eb6c/contracts/starfish/spend/src/lib.rs#L605-L613).

The output hash row takes a free salted-owner witness. The honest builder computes it from the output owner/rho, but the AIR does not prove knowledge of that preimage. `Spend.output_row_is_leaf_from_salt` states the actual row relation. The stronger owner/preimage claim is intentionally absent. No production vulnerability is inferred from this deliberate distinction.

## Previously acknowledged issue retained

The pinned [FV results](https://github.com/z0r0z/tacit/blob/fc06a10af2c275290882acf36c9d2db492f6eb6c/contracts/starfish/fv/RESULTS.md#L247-L249) already say the `params.py` batching and union summaries are superseded. This package exposes that legacy formula but does not certify its printed union or claim it as a new discovery. Its corrected theorem and actual artifact census remain open.
