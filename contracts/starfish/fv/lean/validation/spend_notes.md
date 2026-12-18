> Historical round-one notes, retained with their original source pins. Round two supersedes parts of the open-work list. See [current bridge notes](../SPEND_BRIDGE.md), [contract notes](../ROUND2_STATEMENT_CONTRACT.md), [AXIOMS](../AXIOMS.md) and [REMAINING](../REMAINING.md) for current claims.

# A2: spend arithmetic and row-wiring model

Source pin: `z0r0z/tacit@fc06a10af2c275290882acf36c9d2db492f6eb6c`.

## Status and useful result

`Tacit/Spend.lean` builds with Lean 4.19.0 and `Std`, without Mathlib, custom
axioms, admitted proofs, or native decision procedures. Its most substantial
result is `raw_last_row_conserves_value`: all four balance residues being zero,
the accumulator recurrence, 16-bit value limbs, and the AIR's Boolean carry
encoding imply

```
input0 + input1 + deposit = output0 + output1 + exit + fee
```

over the integers. This is not equality merely modulo KoalaBear or modulo
2^64. It covers every assignment of the seven u64 values and every permitted
carry; the Lean proof has no testing/unwinding bound. It closes the mathematical
whole-sum obligation which the pinned `fv/RESULTS.md` reports as unfinished by
the Kani harness `s1_balance_implies_integer_conservation`. It does **not** turn
that result into an extracted proof of the Rust AIR.

## Plain-English theorem inventory and source map

The source links below all use the immutable commit.

| Lean theorem(s), namespace `Tacit.Spend` | Plain-English statement | Source modeled |
|---|---|---|
| `modEq_refl`, `modEq_trans`, `modEq_add` | Integer congruence is reflexive, transitive, and preserved by addition. Quotients are unbounded integers. | Mathematical helpers for [field arithmetic in `eval`](https://github.com/z0r0z/tacit/blob/fc06a10af2c275290882acf36c9d2db492f6eb6c/contracts/starfish/spend/src/lib.rs#L307-L428) |
| `small_zero_residue` | An integer strictly between -p and p that is zero modulo p is zero. | [Four balance equations](https://github.com/z0r0z/tacit/blob/fc06a10af2c275290882acf36c9d2db492f6eb6c/contracts/starfish/spend/src/lib.rs#L420-L427) |
| `boolean_constraint_is_bit` | Given the explicit no-zero-divisors field hypothesis, a canonical field cell satisfying b(1-b)=0 is 0 or 1. | [Bit and carry constraints](https://github.com/z0r0z/tacit/blob/fc06a10af2c275290882acf36c9d2db492f6eb6c/contracts/starfish/spend/src/lib.rs#L351-L400) |
| `bitValue_lt_pow`, `sixteen_bits_bound`, `limb_constraint_lifts` | Any n bits encode a number below 2^n; 16 bits bound a limb below 65536; a canonical field limb equal to this encoding modulo p equals it as an integer. | [Value decomposition](https://github.com/z0r0z/tacit/blob/fc06a10af2c275290882acf36c9d2db492f6eb6c/contracts/starfish/spend/src/lib.rs#L348-L360) |
| `carry_bounds` | Three Boolean carry cells encode a signed carry from -3 through 4. | [Carry definition](https://github.com/z0r0z/tacit/blob/fc06a10af2c275290882acf36c9d2db492f6eb6c/contracts/starfish/spend/src/lib.rs#L420-L421) |
| `value_is_u64`, `limbsOf_reconstructs_u64` | Four 16-bit limbs represent a u64 without wrap, and splitting any u64 into these limbs reconstructs it exactly. | [`limbs`](https://github.com/z0r0z/tacit/blob/fc06a10af2c275290882acf36c9d2db492f6eb6c/contracts/starfish/spend/src/lib.rs#L142-L145) |
| `one_difference_bound`, `difference_bounds` | Each signed balance limb lies between -262140 and 196605 before carry propagation. | [Balance definition](https://github.com/z0r0z/tacit/blob/fc06a10af2c275290882acf36c9d2db492f6eb6c/contracts/starfish/spend/src/lib.rs#L420-L427) |
| `balance_equations_do_not_wrap` | Every last-row modular equation is the same equation over the integers under those bounds. | [Four final equations](https://github.com/z0r0z/tacit/blob/fc06a10af2c275290882acf36c9d2db492f6eb6c/contracts/starfish/spend/src/lib.rs#L423-L427) |
| `balance_conserves_value`, `raw_last_row_conserves_value` | Weighting the four integer equations by powers of 65536 cancels all carries, giving complete integer conservation. The latter also handles canonical representatives of negative field accumulators/carries. | [AIR balance](https://github.com/z0r0z/tacit/blob/fc06a10af2c275290882acf36c9d2db492f6eb6c/contracts/starfish/spend/src/lib.rs#L420-L427), [native check](https://github.com/z0r0z/tacit/blob/fc06a10af2c275290882acf36c9d2db492f6eb6c/contracts/starfish/spend/src/lib.rs#L540-L544) |
| `native_sums_fit_u128` | Summing the two inputs and deposit, or the two outputs, exit and fee, cannot overflow u128 when each is u64. | [Native aggregate arithmetic](https://github.com/z0r0z/tacit/blob/fc06a10af2c275290882acf36c9d2db492f6eb6c/contracts/starfish/spend/src/lib.rs#L540-L544) |
| `accumulator_telescopes`, `four_leaf_accumulator`, `full_layout_accumulator` | Local modular accumulator transitions telescope for any trace length. At the specified 128-row layout, the final accumulator equals inputs minus outputs modulo p. | [Accumulator constraints](https://github.com/z0r0z/tacit/blob/fc06a10af2c275290882acf36c9d2db492f6eb6c/contracts/starfish/spend/src/lib.rs#L415-L417) |
| `spend_contributions_have_128_rows`, `spend_contributions_sum` | The written sign layout has 128 rows and nonzero contributions exactly at input rows 3 and 40 and output rows 74 and 75. | [Fixed layout](https://github.com/z0r0z/tacit/blob/fc06a10af2c275290882acf36c9d2db492f6eb6c/contracts/starfish/spend/src/lib.rs#L209-L243) |
| `sum_zero_replicate`, `sum_append_int` | Zero-sign rows sum to zero and concatenated integer contribution lists add their sums. | Mathematical helpers for the same [layout](https://github.com/z0r0z/tacit/blob/fc06a10af2c275290882acf36c9d2db492f6eb6c/contracts/starfish/spend/src/lib.rs#L209-L243) |
| `owner_of_is_split` | The owner function is compress(compress(bind,tag4),compress(spend,tag3)). | [Key functions](https://github.com/z0r0z/tacit/blob/fc06a10af2c275290882acf36c9d2db492f6eb6c/contracts/starfish/spend/src/lib.rs#L110-L128) |
| `carried_key_constant` | A key copied through each of the 36 transitions is the initial key at every input-slot row. | [Key carry](https://github.com/z0r0z/tacit/blob/fc06a10af2c275290882acf36c9d2db492f6eb6c/contracts/starfish/spend/src/lib.rs#L409-L410) |
| `input_rows_derive_relation` | Correct local hash rows and their wiring imply the specified nullifier key, split owner, salted input leaf and nullifier derivations. | [Key/leaf rows](https://github.com/z0r0z/tacit/blob/fc06a10af2c275290882acf36c9d2db492f6eb6c/contracts/starfish/spend/src/lib.rs#L326-L358), [nullifier/wiring](https://github.com/z0r0z/tacit/blob/fc06a10af2c275290882acf36c9d2db492f6eb6c/contracts/starfish/spend/src/lib.rs#L369-L410) |
| `output_row_is_leaf_from_salt` | An output row hashes the witnessed salted owner with rho0..2, asset, and value limbs. It does not assert knowledge of an output-owner preimage. | [Output AIR](https://github.com/z0r0z/tacit/blob/fc06a10af2c275290882acf36c9d2db492f6eb6c/contracts/starfish/spend/src/lib.rs#L386-L394), [witness construction](https://github.com/z0r0z/tacit/blob/fc06a10af2c275290882acf36c9d2db492f6eb6c/contracts/starfish/spend/src/lib.rs#L605-L613) |
| `path_rows_compute_root` | Any length of locally constrained Merkle steps computes the corresponding ordered path fold. | [Path constraints](https://github.com/z0r0z/tacit/blob/fc06a10af2c275290882acf36c9d2db492f6eb6c/contracts/starfish/spend/src/lib.rs#L363-L366), [side selection](https://github.com/z0r0z/tacit/blob/fc06a10af2c275290882acf36c9d2db492f6eb6c/contracts/starfish/spend/src/lib.rs#L407-L408) |

`RawLastRow.toBalance` is a proof-carrying definition: it constructs the
signed integer constraints from raw field-cell congruences and carry bits.
It is not a new axiom.

## Assumptions and remaining refinement obligations

There are no `axiom` declarations in this module. Assumptions appear as theorem
parameters or local constraint structures, so a user cannot obtain a source
claim by importing the module alone.

1. **Field semantics:** `ModEq` represents equality in KoalaBear. The Rust
   field implementation's refinement to this semantics is not extracted.
   `NoZeroDivisorsModP` is an explicit parameter of
   `boolean_constraint_is_bit`, not an axiom silently inserted into Lean.
   Proving primality/field algebra for the concrete modulus would discharge
   this mathematical hypothesis.
2. **Whole-AIR extraction:** the transition from every actual `eval` constraint
   to `RawLastRow`, `InputWiring`, and `PathRows` is not mechanically extracted.
   In particular, proving that the fixed column commitment is precisely the
   specified layout remains outside this module.
3. **Poseidon2 AIR:** `RowCorrect compress row` is the explicit per-row
   correctness premise. The vendored Poseidon2 constraints implying it are not
   proved here. The wiring results hold for every compression function and
   require no cryptographic hardness assumption.
4. **Path position and liveness:** the path fold is proved, but the complete
   connection between the 32 side bits, the low/high position accumulators,
   the nullifier's position, and live/empty public-slot selectors is still a
   source-refinement obligation. `input_rows_derive_relation` derives the
   nullifier for the supplied position halves; it does not claim this missing
   connection.
5. **Proof-system acceptance:** accepted STARK proof to satisfying AIR trace
   is the explicit soundness assumption requested by the handoff. Neither
   soundness nor knowledge extraction is a theorem in this module.
6. **Body binding:** `PV_BODY` has no AIR constraint; the source relies on
   public-value absorption into the Fiat-Shamir transcript
   ([lib.rs:264-267](https://github.com/z0r0z/tacit/blob/fc06a10af2c275290882acf36c9d2db492f6eb6c/contracts/starfish/spend/src/lib.rs#L264-L267)).
   This module does not turn AIR satisfaction into a theorem about binding the
   exit address or memo body.
7. **Shape and decoder:** `shape::holds`, `shape::encoded_len`, `read`, and
   `relation::statement_of` were inspected, but are not extracted or proved by
   this model. Canonical encodings and public u64 parsing remain dependencies.

## Deliberate difference from a stronger, incorrect model

It would be incorrect to assert that AIR satisfaction proves knowledge of each
**output** note's owner and all six rho elements. The pinned source explicitly
uses a free salted-owner witness for the output row. The native `check` and
honest witness builder calculate it from an output owner, but the AIR does not
require a preimage of that salt. The Lean theorem preserves this distinction.
This is a specification/coverage observation, not a demonstrated funds-loss
bug. Likewise, an input's bind hash is a witness; the spend AIR does not require
knowledge of the bind secret.

## Differential evidence

After building the Lean library:

```
python3 scripts/spend_differential.py
```

The test compiles `scripts/spend_vectors.rs`, which includes the **unchanged
pinned** `fv/s1/balance.rs`; it compares that implementation to the Lean
arithmetic evaluator in `scripts/spend_vectors.lean`.

Observed result: **3,767 vectors, zero differences**, comparing 28 value limbs,
three canonical carries, four field residues and an integer-balance predicate
per vector. The corpus exercises each u64 limb boundary in every value slot,
all 512 nine-bit carry encodings on three value patterns, 1,000 deterministic
random assignments, and 1,000 independent balanced partitions with deposits,
exits and fees. Of these, 1,009 satisfy all four residues; every such case
satisfies integer balance.

- Pinned Rust transcription SHA-256:
  `78811c1ec306ea339c32cb58684016c4aedb6d17630d78a77c0f971dc5be7d37`.
- Corpus SHA-256:
  `11960b67a3237b126161fec1f230521239c8364ec47044e61817197103451b03`.
- Equal output SHA-256:
  `62523d1382efb7b04e1796e238588ed8d58802ba2b8802c80a70b45cc8998893`.

This is differential evidence against the repository's existing Rust
**transcription**, not execution of `SpendAir::eval`. The pre-existing
`fv/s1/air_mutation.rs` has a separate transcription-vs-AIR test; it was not
rerun as part of this module. Finite testing does not replace the remaining
extraction/refinement proofs.

## Findings

No new production-code bug is established by these proofs. The strongest
completed result is the whole integer-balance implication. No claim of full
A2 completion, source-level extraction, or post-quantum security follows.
