> Retained round-two derivation notes. Current source pins and proof scope are in the round-three README and reports. Historical Ziren arithmetic in these notes is not current DKT26 certification.

# Round 2 spend bridge: exact scope and source map

## Result and level

The source pin is Tacit `c04d14c19557d446b238364cfff8e128645e3aea`. These modules are **faithful hand transcriptions**, not Aeneas/hax extraction.

- **N1 is mathematically closed.** `KoalaBear.prime` proves the standard divisor definition of primality for `2^31 - 2^24 + 1 = 2130706433`. The complete interval 2 through 46159 is checked by Lean's kernel using ordinary `decide`. The complementary-divisor argument covers every larger possible factor. Core gcd identities prove Euclid's lemma over Nat and Int. `Spend.noZeroDivisorsModP` follows, and `Spend.boolean_constraint_is_bit` no longer has an unproved field parameter. This closes the mathematical part of M9. Refinement of Rust's field representation is still an implementation boundary.
- **N2 has checked L1 components.** `SpendAir.Eval` transcribes every non-chip assertion in the source `eval`; its `Trace` pins the fixed table by an explicit `FixedBinding` premise. `eval_conserves_value` derives the round-1 `RawLastRow` premises from these assertions: actual 16-bit decompositions, all nine carry booleans, all 128 accumulator rows, and the four final equations. `position_halves_from_eval` derives both 16-bit position cells from the exact 32 Merkle side bits through all 36 slot copy edges. Local copy, live/empty and public-binding consequences are also proved.
- **The chip boundary is precise.** `ChipCorrect` means that all 16 canonical final columns equal the same concrete 16-lane permutation of the first 16 columns. `chip_implies_rowCorrect` then proves the round-1 `RowCorrect` predicate for the shared `ApplicationHash.compress`, including feed-forward and modular reduction. No chip correctness or cryptographic assumption is asserted as a global axiom.
- **The relation decoder has checked lane-level L1 components.** `SpendEncoding` models each 32-byte word as eight ordered big-endian u32 lanes. Canonical digest decoding/encoding round-trips and is injective. The u64 adapter rejects nonzero high lanes and round-trips all u64s. `Statement.toAir` discharges public digest canonicality and derives deposit/exit/fee limb ranges from the u64 type. `decoded_eval_conserves_value` combines this adapter with the AIR arithmetic theorem. The primitive Rust byte-slice/from_be_bytes implementation is not extracted.
- **The shape/codec work is partial.** `SpendShape` faithfully transcribes the metadata read by every `shape::holds` check and the complete `encoded_len` formula. Guard consequences are checked. `read_unique_encoding` is explicitly conditional on `CodecAccounting`: it does not assert that postcard satisfies this missing parser/serializer law.

This is not a theorem from accepted proof bytes to a complete spend witness. It does not establish full N2 completion or full L1 completion.

## Exhaustive arithmetic AIR transcription

All source references below are to [spend/src/lib.rs at the pinned commit](https://github.com/z0r0z/tacit/blob/c04d14c19557d446b238364cfff8e128645e3aea/contracts/starfish/spend/src/lib.rs). `Zero` means exact congruence modulo the proven prime. `gated q x` means the source assertion `q*x = 0`; multiplication reassociation uses integer ring semantics. `weighted_expansion_16` checks that the recursive bit sum is exactly the 16 terms in the source loop.

| Source lines | `SpendAir.Eval` field(s) | Consequence / boundary |
|---|---|---|
| 313–315 | `ChipCorrect` is a separate interface | `chip_implies_rowCorrect`; the vendor proof remains outside this module. |
| 330 | `out` | Exact permutation-output plus input expression; reduced only when interpreted as a canonical digest. |
| 333–341 | `nkTag`, `nkZeros`, `nkSecret`, `nkLo`, `nkHi` | Exact key/tag/storage equations; the zero-position assertions start `position_accumulator`. Tagged-row assembly into one full input witness remains open. |
| 344–345 | `owner` | Exact bind-hash/nullifier-key half wiring; full input-witness assembly remains open. |
| 349–351 | `saltTag`, `saltZeros` | Exact note-domain tag/zero suffix; full input-witness assembly remains open. |
| 355–364 | `asset`, `valueBoolean`, `valueDecomposition` | `leaf_bits_from_eval`, `leaf_weighted_from_eval`, `leaf_limb_from_eval`; range is derived, not assumed. |
| 366 | `emptyInput` | `empty_input_zero`. |
| 370–372 | `sideBoolean`, `root` | `side_bit_from_eval`, `live_root_from_eval`, and position linkage. |
| 377–384 | `nfSecret`, `nfTag`, `nfLo`, `nfHi`, `nfZeros` | Exact nullifier preimage/tag/position equations; full input-witness assembly remains open. |
| 387–389 | `nfPublic`, `emptyNf` | `selected_slot_zero/one`, `live_nf_from_eval`, `empty_nf_from_eval`. |
| 394–399 | `outputPublic`, `emptyOutput`, `emptyOutputValue` | `live_output_from_eval`, `empty_output_public_from_eval`, `empty_output_zero`. |
| 402–405 | `liveBoolean`, `outputLiveBoolean`, `carryBoolean` | `global_bits`, `carries_from_eval`, `carry_from_bits`. |
| 411–412 | `saltCopy`, `leafCopy` | `leaf_copy_from_eval` binds the previous feed-forward output. |
| 414 | `pathCopy` | `path_copy_from_eval` identifies the selected half; the sibling half remains free. |
| 416 | `secretCopy` | `secret_copy_from_eval`. |
| 418 | `liveCopy` | `live_copy_from_eval`. |
| 419–420 | `posLoCopy`, `posHiCopy` | `position_accumulator`, exact fixed-weight expansion, bit extraction and `position_halves_from_eval`. |
| 422–423 | `accCopy`, `firstAcc` | `accumulator_from_eval`, `prefix_128`, `final_accumulator`. |
| 427–433 | `last0`, `last1`, `last2`, `last3` | `Trace.rawLast`, `eval_conserves_value`, and `SpendEncoding.decoded_eval_conserves_value`. |

The complete 14-column table is `SpendAir.layout`, transcribed from source lines 209–248. Row 0's next-row write gates are all zero. Nonzero accounting signs occur only at 3, 40, 74 and 75. The proof's position weights use rows 4–19/20–35 and 41–56/57–72. `scripts/spend_layout_differential.py` executes the **verbatim extracted Rust layout function** through a signed-constant adapter and compares every one of its 1792 cells with the Lean table. The actual Rust field/chip tests are separate evidence.

## Exact vendor chip obligation

The external source pin is Plonky3 `0d803737b681774186cd283b1fd2d8e493655c82`.

- [poseidon2-air/src/columns.rs:12–38](https://github.com/Plonky3/Plonky3/blob/0d803737b681774186cd283b1fd2d8e493655c82/poseidon2-air/src/columns.rs#L12-L38) places 16 inputs first and the last full-round post-state last. With zero S-box registers, 4 initial and 4 final full rounds, and 20 partial rounds, the chip has 164 columns. The application has 90 additional columns, so `MAIN_WIDTH = 254`.
- [poseidon2-air/src/air.rs:189–218](https://github.com/Plonky3/Plonky3/blob/0d803737b681774186cd283b1fd2d8e493655c82/poseidon2-air/src/air.rs#L189-L218) applies the initial external linear layer, the initial full rounds, the partial rounds, and the final full rounds. The proof still needed is that satisfying every round/S-box assertion forces the final post-state to equal this computation.
- [koala-bear/src/poseidon2.rs](https://github.com/Plonky3/Plonky3/blob/0d803737b681774186cd283b1fd2d8e493655c82/koala-bear/src/poseidon2.rs) fixes the KoalaBear linear layers, round constants and schedule. Those functions/constants must instantiate the SAME `ApplicationHash.Permutation` used by the spend, note tree and exodus model. The model does not replace related hash invocations with independent oracles.

`ChipCorrect` is stated for every lane, not merely the first eight, and supplies the permutation output only. The addition of the input lanes and reduction modulo p are proved separately in `chip_implies_rowCorrect`.

## Decoder and shape coverage

The lane decoder follows [relation.rs:19–58](https://github.com/z0r0z/tacit/blob/c04d14c19557d446b238364cfff8e128645e3aea/contracts/starfish/spend/src/relation.rs#L19-L58). The asset filter is 1–4. The word order is root, body, asset, two nullifiers, two output leaves, deposit, exit, fee. [Statement::public_values](https://github.com/z0r0z/tacit/blob/c04d14c19557d446b238364cfff8e128645e3aea/contracts/starfish/spend/src/lib.rs#L488-L502) becomes exactly 61 field elements. The body is included in this vector but deliberately absent from arithmetic AIR equations; binding it to the proof remains a transcript/soundness requirement.

`SpendShape.Holds` covers [shape.rs:72–120](https://github.com/z0r0z/tacit/blob/c04d14c19557d446b238364cfff8e128645e3aea/contracts/starfish/spend/src/shape.rs#L72-L120): commitment root counts, every option tag and opened dimension, random values, all input-opening shapes and salts, three FRI folds, all multiproof sibling caps, all required zero witnesses, the final polynomial length, and degree bits 8. The query grinding witness's value is not checked by this guard, matching the source. `encodedLen` transcribes [shape.rs:149–171](https://github.com/z0r0z/tacit/blob/c04d14c19557d446b238364cfff8e128645e3aea/contracts/starfish/spend/src/shape.rs#L149-L171).

Metadata erasure is sufficient to state the shape predicate but not to prove byte-codec uniqueness. `CodecAccounting (Value Payload)` is indexed by the **full decoded proof value**, with a separate `metadata : Value -> Proof` projection to the erased shape model. It explicitly requires that all extra parsed bytes are nonnegative varint padding and that zero padding uniquely determines the canonical bytes of that same full value. Distinct proof values may have identical metadata; the interface never requires their encodings to coincide. `sum_padding_zero` and `read_unique_encoding` prove the size argument once that law is established. No instance asserts the actual postcard codec satisfies it.

## Remaining obligations

1. Prove the source Rust field and byte primitives refine canonical integer/ordered-lane semantics; this work is not language/compiler extraction.
2. Establish the proof-acceptance-to-trace and intended-public-vector statement, including the 128-row relation under the hiding-expanded 256-row proof. The degree-bits shape guard alone is insufficient.
3. Establish authenticated preprocessing-key binding to `layout`. `FixedBinding` is an explicit premise, not a proof of hash collision resistance or deployed-key identity.
4. Prove or instantiate the explicitly permitted `ChipCorrect` vendor interface.
5. Assemble the tagged-row constraints and local hash/copy/path consequences into a single `Trace -> InputWiring/PathRows -> full spend relation` theorem. Arithmetic conservation and position linkage are already connected end to end; full witness reconstruction is not.
6. Prove actual postcard parsing/serialization satisfies `CodecAccounting` and refine raw Rust bytes to the lane/shape models. The shape/read uniqueness theorem is currently conditional.
7. Preserve the real output relation: it supplies a salted-owner witness, not an owner/rho3..5 preimage witness. No theorem in this bridge claims the stronger relation.

No implementation mismatch was found by this work. The remaining items above are proof gaps, not vulnerability claims.
