# Round-four spend byte codec

## Result and claim level

Round four adds **49 kernel-checked theorems** in `ByteCodec.lean`, `SpendByteCodec.lean` and `SpendByteParser.lean`. The full accepted-shape wire model now has concrete bytes, an unsigned scanner, a canonical encoder, an executable parser that constructs its payload, and proved canonicality and encoder injectivity. The two difficult laws of the earlier `SpendShape.CodecAccounting` interface are derived for this model rather than supplied as assumptions.

The actual pinned implementation agrees on **133,084 finite comparisons**, including **24 full canonical spend containers totaling 2,454,991 bytes**. This is an L0 model result with substantial executable L1 evidence. It does **not** complete the universal Rust/Serde-to-Lean refinement, the block decoder, proof-system soundness, or adversarial opening authentication.

Reviewed source is Tacit `f818d3562ad6d63bdcda027eb569a26e15e5c780`, Plonky3 `0d803737b681774186cd283b1fd2d8e493655c82`, and the **locked Postcard 1.2.0** crate. The compatible `1.1.3` dependency declaration in the spend manifest is not the resolved crate version. Exact source hashes and immutable URLs are in [the codec source lock](validation/round4-codec-source-lock.json); its Postcard archive checksum matches the spend `Cargo.lock`. The Tacit commit is a reviewed source commit, not the promised final deployment-pin commit.

## What the proof establishes

### Concrete unsigned bytes

`ByteCodec.Byte` is `Fin 256`; a byte string is a list of these bytes. `encodeVar` implements canonical unsigned base-128 serialization. `Varint` deliberately permits overlong representations. `scanVar` follows the continuation bits with explicit fuel and returns the decoded natural number, consumed bytes and untouched suffix. `readUnsigned` applies the explicit machine-width upper bound.

The central `varint_minimum_unique` theorem proves both facts needed by the source's total-length guard: no decoded unsigned integer can be represented in fewer bytes than its canonical encoding, and equal lengths force equality of every byte. The scanner soundness and completeness theorems connect this consumed-prefix relation to actual evaluation of the Lean parser. Canonical serialization roundtrips with any suffix. Empty input, exhausted fuel, unterminated continuation prefixes and values at or above the selected width limit are rejected.

The model is parameterized by fuel and limit. The execution checks use `(5, 2^32)` for `u32` and `(10, 2^64)` for `u64`, matching the source's possible `usize` branches. This does not assert that a native host run executes the RV32 guest branch; the primitive `u32` runtime comparison and the Lean 32-bit full-layout run are reported separately from native full-container execution.

### Field-byte canonicality

Pinned Monty31 binary Serde writes **four little-endian bytes of the stored Montgomery representative**. Its decoder requires the integer to be strictly below `0x7f000001`. It rejects larger representatives instead of reducing them modulo the prime. These bytes are different in meaning from the canonical, big-endian public-word lanes handled by the spend relation adapter.

`monty_roundtrip`, `accepted_monty_canonical`, `monty_rejects_alias` and `monty_rejects_wrong_width` prove the corresponding concrete byte properties. The model's `Fin 2130706433` denotes the stored representative; it does not silently substitute the ordinary field-value representative. The finite runtime harness exercises the actual Postcard/Monty31 implementations.

### Complete accepted-shape payload layout

The wire schema follows the real serialization order: commitments; flattened `OpenedValuesRepr`; random opening values; the FRI object; `degree_bits`; the OOD witness. The preprocessed local and next vectors have **two separate option tags**, as the custom source serializer specifies. They are not encoded as a nested `Option<PreprocessedOpenedValues>` value. FRI ordering includes the batch witness, commit-phase commitments and witnesses, input multiproofs, folding multiproofs, final polynomial and query witness.

`SpendByteCodec.Layout` identifies every unsigned list prefix, option tag and fixed-width payload span. `rawVector` groups fixed-size content into one span but retains every byte. Its layout covers base elements, extension elements, digest bytes and all seven variable multiproof sibling counts. A `WireProof` includes the complete payload atoms; shape metadata alone never determines those bytes.

`spend_layout_length` proves that this complete layout has exactly the existing `SpendShape.encodedLen` expression. `payload_length` then derives the canonical size of every fitting full payload. `Parsed` composes actual fixed payload bytes and all permissible unsigned representations. It is not defined as equality to the canonical encoder.

`parsed_minimum` and `parsed_unique_of_length` lift unsigned minimality to the entire payload. An overlong prefix adds bytes; no other successfully parsed component can become shorter to compensate. This derives the old `CodecAccounting.lengthAccounting` and `uniqueWithoutPadding` laws for the wire model. The instantiated accounting interface uses the total nonnegative excess length as its padding record, while the proof of uniqueness proceeds through the actual individual atom encodings.

### Executable full-payload decoding

`SpendByteParser.readLayout` reads bytes and constructs the payload atoms. It checks raw widths, expected decoded counts and exact option tags, and returns a remaining suffix. `readLayout_sound` derives both the layout fit and the parsed-prefix witness from this successful run. The caller does not supply an already selected full payload or assume that the input equals an encoding.

`accepted_parser_canonical` combines that run with the source-style `ReadAccepts` guard. It proves the suffix is empty and the entire input equals the canonical encoding of the parser's constructed payload. `readLayout_roundtrip` proves the inverse direction for every full payload fitting the layout, subject to explicit width/fuel bounds on its counts. `encode_injective_for_layout` uses that operational inverse to prove that two fitting full payloads with equal canonical bytes are equal, including all retained content bytes.

The layout is parameterized by shape metadata, including the seven sibling counts. It checks these supplied expected counts against the actual bytes. It does not independently discover all Rust proof geometry and construct a typed `Proof<Config>` from scratch. This distinction is part of the remaining implementation-refinement obligation.

The modeled parser also checks the expected shape while reading; actual Rust Serde first constructs a value, and `shape::holds` runs afterward. Consequently the model makes no claim of equal allocation behavior or equal rejection timing. Raw content spans overapproximate field payloads; the separate Monty31 lemma supplies their canonical fixed-width property, but `readMonty` is **not composed into `readLayout`**. The raw spans also retain the grinding-witness bytes without tying them to `metadata.batchPow`, `metadata.foldPow` or `metadata.oodPow`. `Holds metadata` constrains those metadata values, not the separate raw payload bytes. Thus the theorem proves canonicality of complete wire atoms conditional on the supplied metadata and guards; it does **not** prove that the modeled accepted language equals actual Rust `read()` acceptance. Payload-to-metadata consistency and field validity are explicit remaining bridges.

## Actual-source execution evidence

[The differential driver](scripts/codec_differential.py) runs a separate locked Cargo harness against the unchanged spend crate and its real dependencies. It does not copy their encoder/decoder algorithms into Rust adapters. `harnesses/round4-codec/Cargo.lock` fixes the dependency resolution, including Serde 1.0.229 and Postcard 1.2.0. The build uses Rust 1.100.1; the Lean model and executable driver use Lean 4.19.0.

| Check | Cases | What is compared |
|---|---:|---|
| Unsigned `u32` | 66,370 | Actual Postcard decode result, suffix and canonical serialization against Lean; all zero-, one- and two-byte strings, plus longer boundary, overlong, truncated and overflowing cases |
| Unsigned `u64` | 66,370 | The same corpus design at the 64-bit numeric/fuel limits |
| Montgomery field bytes | 320 | Actual Postcard/Monty31 acceptance and reserialization against the Lean exact-width/range reader, including representatives at and beyond the prime |
| Full spend containers | 24 | Actual `Proof<Config>` serialization, `shape::holds`, `shape::encoded_len`, `read`, and exact reserialization; the resulting bytes also parse and reencode identically in the Lean 32- and 64-bit layout modes |
| **Total** | **133,084** | **No mismatches** |

The full-container cases use distinct generated field elements and digest contents. They cover all-zero and all-one sibling counts, the 127/128 varint transition, every maximum sibling count, a maximum in each individual position, and twelve deterministic additional geometries within the caps. Canonical lengths range from 74,719 to 152,486 bytes. Payload hashes, all sibling counts and seeds are recorded in [the machine-readable result](validation/round4-codec-differential.json).

These full containers conform to the accepted **serialization shape**. They are synthetic values, not cryptographic proofs of a spend, and no verifier or proof mutation is run. The primitive noncanonical inputs test the standalone integer reader. This evidence checks the real wire layout and primitive behavior without claiming proof-system soundness or exhaustive coverage of the unbounded runtime input space.

The expected-output and Lean-output SHA-256 hashes are both `d925ffc8faf8ec64d1c99243d7469b0191d9b7e378540b7061873079a38e851d`. The runtime report records hashes of every source file used to justify the schema. Postcard source files at the crate's VCS commit `f02e1047fb7fcab023000aa63ffca06fea44836e` were independently fetched and matched the files compiled by Cargo.

## Remaining obligations, in order

1. **Actual typed decoder correspondence.** For every successful real `postcard::take_from_bytes::<Proof<Config>>`, project its shape metadata and prove that the same consumed bytes produce the full corresponding wire atoms under `readLayout`. Cover every Serde primitive, vector, tuple, fixed array, option, field/extension representation, the custom `OpenedValuesRepr` conversion, Merkle-cap checks and phantom fields. Tie every retained payload value to its metadata projection, especially the batch, fold and OOD grinding witnesses; compose actual field-validity checks rather than accepting arbitrary fixed-width spans. Establish the reverse serializer correspondence for every typed value satisfying the source shape. The new model proves the downstream codec consequences once this implementation bridge is supplied; finite examples do not replace it.
2. **Machine and resource semantics.** Prove bitwise bounded Rust varint loops agree universally with natural-number accumulation and the final width bound, including the `usize` target-width branch. Connect the source shape bounds to every declared parser count bound. Establish any desired allocation/length-overflow/OOM behavior before `shape::holds`; none follows from this accepted-input result. A VM/compiler/runtime refinement remains separate.
3. **Other M7 work.** Complete the remaining block control-flow and decoder refinements listed in `REMAINING.md`, and extend adversarial authentication from its existing explicit collision alternatives through the appropriate cryptographic assumptions/reductions. This codec change does not discharge those obligations.

No hash injectivity, compression collision resistance, proof-system soundness, decoded-payload byte equality, or imported `CodecAccounting` law is an axiom of these 49 theorems. All actual-source correspondence boundaries are explicit. Claim levels L0–L4 retain their earlier meanings.

## Reproduction and audit

From `contracts/starfish/fv/lean`:

```sh
lake build Tacit.ByteCodec Tacit.SpendByteCodec Tacit.SpendByteParser
python3 scripts/codec_differential.py
python3 scripts/audit_axioms.py
```

The last command audits the integrated project after the root import has been updated. The focused codec audit is preserved in [the declaration inventory](validation/round4-codec-theorems.json) and [raw Lean axiom output](validation/round4-codec-axioms.txt). All 49 declarations were checked. The only transitive logical foundations used are `Classical.choice`, `Quot.sound` and `propext`; there are no custom axioms or proof holes. [The exact theorem/source map](round4-codec-map.json) provides one description and pinned source mapping per theorem.

The differential script reads the reviewed source commit from `source-lock.json`, so it works from the full source ZIP without Git and does not relabel the source pin as the delivery's proof commit. Build products are ignored and are not delivery inputs.
