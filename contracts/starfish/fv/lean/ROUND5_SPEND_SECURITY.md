# Round 5: the 32-query spend delta

The current source is frozen at [`8e8dfab21eb04f7b7dfe218ee5feb40ee9987b45`](https://github.com/z0r0z/tacit/tree/8e8dfab21eb04f7b7dfe218ee5feb40ee9987b45). The reviewed proof baseline is `4d812ae553970b280fa16ea548ec973d99a28e9b`. Upstream commit `65c7fba00` raised the spend query count from 30 to 32 and changed its relation description and SHA-256 identity. The upstream Lean change updated only `SpendShape.queries`; it left the 30-query security certificates and the codec corpus's sibling caps stale. The production changes are visible in the [spend parameters](https://github.com/z0r0z/tacit/blob/8e8dfab21eb04f7b7dfe218ee5feb40ee9987b45/contracts/starfish/spend/src/lib.rs#L727-L756) and [relation identity](https://github.com/z0r0z/tacit/blob/8e8dfab21eb04f7b7dfe218ee5feb40ee9987b45/contracts/starfish/spend/src/relation.rs#L13-L64).

The corrected exact report has a **113-bit integer floor at multiplicity 9 with 20 credited query-grinding bits**. With the credit removed and the multiplicity search rerun, it has a **95-bit floor at multiplicity 128**. Holding the credited optimum at multiplicity 9 while removing the credit gives **93 bits**, which explains the source comment's approximate 93-bit figure. These are certificates for the source calculator's minimum across separately charged rounds, not a whole-protocol soundness theorem. Exact fractions, source-probe inputs and curve witnesses are retained in [the current arithmetic report](validation/round5-spend-security.json).

## Historical results stay historical

`ROUND4_SPEND_SECURITY.md`, `round4-spend-security-map.json`, `validation/round4-spend-security.json`, `validation/round4-spend-source-shape.json`, and the Round 4 codec report remain unchanged. Their 30-query report is still 109 credited bits at multiplicity 25 and 89 bits after reoptimizing without query-grinding credit. Those numbers must not be relabeled as 32-query results.

The new reproducer is `scripts/round5_spend_security.py`, with a new Rust source probe and separate `validation/round5-*` outputs. The historical Python reproducer now checks that its original `f818d3562ad6d63bdcda027eb569a26e15e5c780` source pin is active before it can write anything. On the current pin it exits with a clear historical notice; [the retained guard log](validation/round5-spend-historical-guard.log) records this behavior. The Round 4 Rust probe remains unchanged.

## Exact arithmetic and source correspondence

The unmodified Rust spend crate was compiled with its existing lockfile. A temporary example reads the actual AIR analysis and calls `ProvenSecurity::compute_from_proof`, both with the configured credit and with that credit disabled. The resulting [source-shape record](validation/round5-spend-source-shape.json) confirms 32 queries, 371 constraints, maximum constraint degree 3, 254 main columns, 14 preprocessed columns, eight quotient chunks, 636 batched opening functions, and the conservative 154-bit challenge-field lower bound. The report retains the source geometry of 256 hiding-expanded coefficients, 16,384 evaluation points, FRI degree 255, and nominal rate 1/64. The Rust build and execution are retained in [the probe log](validation/round5-spend-probe-rust.log).

The exact search admits precisely the integers 3 through 128. It compares fractions before displaying decimal logarithms. Its outcomes are:

| Calculation | Multiplicity | Largest error term | Approximate bits | Exact integer floor |
|---|---:|---|---:|---:|
| DKT26, 20-bit query-grinding credit | 9 | Query | 113.503919616 | 113 |
| DKT26, zero credit, multiplicity held at 9 | 9 | Query | 93.503919616 | 93 |
| DKT26, zero credit, multiplicity reoptimized | 128 | Query | 95.820014426 | 95 |
| BCIKS20 source comparison, 20-bit credit | 3 | Opening batch | 96.622865265 | 96 |

`SpendSecurity.queries` now refers directly to `SpendShape.queries`. A new theorem certifies their shared value of 32, and the executable source binding checks the same value against Rust. The current query fraction is

\[
  \frac{(2m+1)^{32}}{(16m)^{32} 2^{\mathrm{credit}}}.
\]

The seven term floors at the credited optimum are ALI 139, DEEP 136, query 113, fold curve 120, fold weighted 129, batch curve 113, and collision 128. At the reoptimized zero-credit optimum they are 135, 132, 95, 108, 125, 102, and 128. The Lean certificates check every term, the next-bit failures, the binding query term, and exact optimality over every admitted candidate. BCIKS20's binding batch term and its 96-bit floor remain unchanged. These calculations use the pinned [FRI formulas](https://github.com/Plonky3/Plonky3/blob/0d803737b681774186cd283b1fd2d8e493655c82/security/src/fri.rs#L205-L280), including the upstream `n+1` weighted-agreement convention.

The Rust report independently returns LDR floors 113 and 95, UDR floors 51 and 31, and the conjectured figure 128. The conjectured figure is reported as a source output; it is not promoted into a proved cryptographic claim.

### Updated finite curve witnesses

The credited optimum changes the required witnesses from multiplicity 25 to 9. The zero-credit optimum still uses multiplicity 128. Each folding witness has curve degree 7; each opening-batch witness has degree 635. The finite counts certify a strict interpolation surplus and a finite exceptional count below the source's closed charge, using the current [curve derivation](https://github.com/Plonky3/Plonky3/blob/0d803737b681774186cd283b1fd2d8e493655c82/security/src/proximity.rs#L23-L113).

| Multiplicity | Curve degree | Agreement threshold | Jet bound | Line H | Curve H | Variables minus constraints |
|---:|---:|---:|---:|---:|---:|---:|
| 9 | 7 | 2,158 | 76 | 1,932 | 13,530 | 45,838,170 |
| 9 | 635 | 2,158 | 76 | 1,932 | 1,227,381 | 4,157,294,718 |
| 128 | 7 | 2,052 | 1,030 | 353,642 | 2,475,499 | 51,537,191,647 |
| 128 | 635 | 2,052 | 1,030 | 353,642 | 224,563,146 | 4,675,150,380,014 |

All four witnesses satisfy the two exact H-ceiling inequalities and the agreement-threshold comparison. Reusing the multiplicity-9 line H for the degree-635 batch still fails to supply a strict surplus, and that failure is also certified. The separate ALI/DEEP list witness uses degree 256, agreement 2,162, jet 75 and line H 1,925; its finite list bound is at most the source charge 76. The coding-theory construction and its applicability remain external mathematical obligations.

## Relation identity is bound to the actual parameters

The current relation ID is:

```text
43f9d81777712d01fb2f81e718e7633476c3de291f1c563e112e8bd23907519d
```

`scripts/round5_relation_binding.py` reads the actual production `ID_DESCRIPTION` and 32-byte ID literal. It hashes the exact UTF-8 description with SHA-256 and requires byte equality with the literal. It reconstructs the complete expected description from the source's query count, grinding bits, hiding codewords, row count, blowup, arity and rho constants, and checks the named Plonky3 revision against the manifest. It also requires production `NUM_QUERIES = 32`, Lean `SpendShape.queries = 32`, and the shared security query definition. The frozen `current_tacit` pin and the four reviewed source/artifact SHA-256 hashes are mandatory, even in a standalone ZIP without `.git`; each hash must also match its source-lock entry. When the frozen commit object is locally available, the gate additionally compares its bytes and records that evidence. A shallow checkout without the frozen object records `unavailable_shallow_checkout` and does not claim Git comparison passed; the mandatory reviewed hash checks still run. A present-object mismatch or unexpected Git read failure stops the check. It compares both the observed `sp1.relation_id` and `ziren.relation_id` artifact pins with the computed source identity; this does not finalize the broader release artifact identity.

Seven in-memory negative cases demonstrate rejection of a changed ID byte, changed description query count, changed production query count, changed Lean shape count, an independent security query literal, and a mismatched relation pin for either SP1 or Ziren. A separate [portability check](validation/round5-relation-portability.json) passes without `.git` and in a shallow checkout without the frozen object. It rejects a wrong current pin, source-byte drift, simultaneous source/locked-hash drift against the independently retained reviewed hashes, and an unexpected Git read failure. The Rust probe separately hashes `ID_DESCRIPTION` using the crate's actual SHA-256 dependency and compares it with `<SpendRelation as Relation>::ID`. [The binding report](validation/round5-relation-binding.json) records both the digest and the source/model hashes. This is executable source correspondence evidence, not a formal SHA-256 implementation or collision-resistance theorem.

## Shape, field count and bytes

The shape guard's dimensions continue to come from the same parameterized Lean definitions. A new theorem derives the current caps, and the codec generator reads its configuration from the compiled Rust harness before constructing its corpus:

| Quantity | Historical 30 queries | Current 32 queries |
|---|---:|---:|
| Each of four input sibling caps | 420 | 448 |
| Three fold sibling caps | 330, 240, 180 | 352, 256, 192 |
| Base-field elements in the fixed contents | 18,311 | 19,319 |
| Zero-sibling synthetic container | 74,719 bytes | 78,831 bytes |
| All-caps synthetic container | 152,486 bytes | 161,782 bytes |

The field census includes every extension coordinate, input row, salt, final-polynomial coefficient and grinding witness. Digest bytes are counted separately. The new `fixed_field_elements_32_queries` theorem certifies the 19,319-element formula. The Rust harness independently counts the fields in each actual typed `Proof<Config>` and the Lean vector runner checks that count. The metadata constructor is shared with `SpendShape`, avoiding a second copy of the dimensions in the vector runner.

The generic byte-codec, parser, serializer-injectivity and source-style shape/length canonicality proofs required no changes to their statements. They instantiate the current shared shape and passed a fresh kernel build and axiom audit. The finite differential run covers:

- 66,370 u32 and 66,370 u64 cases, including every zero-, one- and two-byte input and longer boundary, suffix, overlong, truncation and overflow cases.
- 320 Montgomery-representation cases.
- 24 complete synthetic containers with distinct contents: zero/one sibling counts, the 127/128 varint transition, all current caps, each individual cap, and twelve deterministic additional geometries.

All **133,084 comparisons passed with zero mismatches**, including both 32-bit and 64-bit Lean parser modes. The full containers total **2,650,964 serialized bytes**. [The differential report](validation/round5-codec-differential.json) retains counts, lengths, seeds, payload hashes, external-source hashes and the harness lock hash; [the Rust log](validation/round5-codec-runtime.log) and [Lean log](validation/round5-codec-lean.log) retain their executions.

The synthetic upper endpoint is a shape-cap case, not an honest-proof measurement. It does not establish the source comment's typical or largest measured proof size, nor guarantee that every shape-conforming container fits a transaction. No cryptographic verification is performed by these codec cases.

## Theorem inventory and validation

The targeted audit covers six existing modules:

| Module | Baseline theorems | Current theorems |
|---|---:|---:|
| `SpendShape` | 7 | 9 |
| `SpendSecurity` | 29 | 34 |
| `SpendEncoding` | 11 | 11 |
| `ByteCodec` | 24 | 24 |
| `SpendByteCodec` | 16 | 16 |
| `SpendByteParser` | 9 | 9 |
| **Total** | **96** | **103** |

The net increase is seven. Twelve declaration names are new and five historical numerical names are replaced. Eighteen existing security entries change through their explicit statements or their current parameter definitions; thirteen shape/security entries are revalidated. The other 60 codec and public-decoder declarations are unchanged. [The delta map](round5-spend-map.json) supplies the current English statements, source anchors and deleted-name replacements. [The theorem inventory](validation/round5-spend-theorems.json) and [axiom output](validation/round5-spend-axioms.txt) establish that all 103 are accounted for, with no custom axioms or proof shortcuts. [The targeted build log](validation/round5-spend-lean-build.log) records the successful module build.

From `contracts/starfish/fv/lean`, reproduce with:

```sh
lake build Tacit.SpendSecurity Tacit.SpendByteParser Tacit.SpendEncoding
python scripts/round5_relation_binding.py
python scripts/round5_spend_security.py --rust --offline
python scripts/codec_differential.py
python scripts/round5_spend_audit.py
```

Omit `--offline` if the pinned Rust dependencies are not cached. No production source or lockfile is modified by these commands.

## Remaining boundaries

The arithmetic uses the source's round-by-round minimum convention and does not certify an additive whole-protocol error bound. DKT26's coding-theory results, the ALI/DEEP and PCS applicability, uniform-challenge and commitment assumptions, field implementation, Fiat-Shamir/grinding reduction, and full Rust-to-model refinement remain explicit external obligations. No quantum security claim is made. The finite codec checks do not prove universal Rust/Serde correspondence, actual field validity for arbitrary raw payload spans, or allocation/failure equivalence between Rust's decode-then-guard flow and Lean's shape-directed parser. Raising the query count does not close any of those boundaries.
