# Round four M8: the forced-spend security report

## Finding

The pinned forced-spend calculator's **109-bit DKT26 report is reproduced exactly under its declared convention**. Its optimal multiplicity is 25, with a binding query term of approximately **109.142925434 bits** and a nearby batching term of **109.251427130 bits**. The integer floor is 109, and no multiplicity admitted by the source search clears 110. These facts are kernel-checked as integer comparisons, not inferred from rounded logs.

The report credits **20 query-grinding bits** and takes the minimum bit count across rounds. Setting that credit to zero yields **89.831263524 bits**, floor **89**, at multiplicity 128. The 109 figure therefore is not a raw 109-bit figure directly comparable to the block schedules' raw 112-bit floor. It also is not a whole-protocol summed-error or quantum-security theorem. The current [QUANTUM-STATUS.md](https://github.com/z0r0z/tacit/blob/f818d3562ad6d63bdcda027eb569a26e15e5c780/docs/QUANTUM-STATUS.md#L19-L22) already acknowledges grinding credit and the event-composition distinction; this certificate supplies the exact 89-bit zero-credit floor behind its approximate 90-bit description.

`Tacit/SpendSecurity.lean` contributes 29 L0 arithmetic theorems. A separate Rust probe calls the real `SpendAir` and `StarkSecurityParams::from_air` at the pinned source, providing L1 executable correspondence evidence. Neither completes L1, L3 cryptographic reduction, or L4 quantum extraction/composition.

## Pins and independent reproduction

The checked Tacit base is `f818d3562ad6d63bdcda027eb569a26e15e5c780`. The spend dependency is Plonky3 `0d803737b681774186cd283b1fd2d8e493655c82`, using Tacit's local `p3-uni-stark` adapter. The paper is the SHA-256-pinned DKT26 PDF `76a387313adbbd8bc1dd74b5450a4c6efa5a2a61012ac54bd6feaa3954339c6f`; its current numbering is Theorem 4.4 and Lemma 4.3. The Plonky3 comments still use older Theorem 5.12 / Appendix section labels. All inspected source hashes and immutable URLs are recorded separately.

The pinned ignored source test `tests::security_bits` passed and reported DKT26 109, BCIKS20 96.6, and conjectured 128. The new probe independently derives the shape by running the AIR analysis. It is compiled in a temporary copy of the original spend crate using its unchanged lockfile; production source files are checked byte-for-byte unchanged. `scripts/round4_spend_security.py` then reconstructs all comparisons using Python integer fractions. Decimals are for display only.

## Geometry from the actual spend configuration

| Quantity | Checked value | Role |
|---|---:|---|
| Original trace rows | 128 | `LOG_ROWS = 7` |
| Committed coefficient count K | 256 | The hiding construction doubles the committed height. |
| FRI domain n | 16,384 | K multiplied by blowup 64 |
| Nominal rate | 1/64 | Query agreement and source list-size convention |
| FRI polynomial degree bound D | 255 | K minus one |
| Finite Johnson rate | 255/16,384 | D/n in the exceptional-count formula |
| FRI queries | 30 | Current proof configuration |
| Maximum arity | 8 | Maximum challenge-curve degree 7 |
| Query / commit grinding credit | 20 / 0 | As the pinned source report accounts for them |
| Random hiding columns | 5 | Added to each applicable committed matrix |
| Main / preprocessed widths | 254 / 14 | Both open local and next rows. |
| AIR constraints / maximum degree | 371 / 3 | Derived by the real symbolic AIR analysis |
| Committed quotient chunks | 8 | Includes hiding adjustments |
| Batched opening powers | 636 | Challenge-curve degree 635 |
| Field denominator used by report | 2^154 | Conservative lower bound for KoalaBear's quintic field cardinality |
| Hash collision cap | 128 bits | Source parameter, not a newly proved hash property |

The 636 powers are exactly

\[
2(254+5)+2(14)+8(5+5)+(5+5)=636.
\]

The main and preprocessed traces contribute two openings; the eight quotient chunks and randomizing word contribute their five extension coordinates plus hiding columns where applicable. The correspondence is in [the adapter](https://github.com/z0r0z/tacit/blob/f818d3562ad6d63bdcda027eb569a26e15e5c780/contracts/starfish/vendor/p3-uni-stark/src/security.rs#L87-L133), and the probe result is `validation/round4-spend-source-shape.json`.

Using K=128 would omit the hiding expansion; using K=512 would add a second expansion. The existing source test's separate “taller” case reports 108 for the latter. The present certificates use the committed K=256 and retain D=255 in the exceptional count. The list term for ALI/DEEP has a separate degree bound D=256, because the opening quotient is multiplied by a linear factor; these two degree conventions are not silently identified.

## Exact source convention

For a candidate multiplicity m, nominal-rate agreement and list charge are

\[
\alpha_m=\frac{2m+1}{16m},\qquad L_m=8m+4.
\]

The source search's exact admissibility test is

\[
4(2)m^2<256(4m+1),\qquad 3\le m\le1000.
\]

The admissible set is exactly 3 through 128. Every candidate also meets the agreement and DEEP geometry guards. The DKT closed exceptional charge is

\[
C_m=\frac{n^2(2m+1)^3}{3D},\qquad n=16384,\ D=255.
\]

The seven explicit error expressions below expose the two parts of the folding bound separately. Let F0=2^154. The source report takes the largest error among these expressions, equivalently the smallest bit count, and then minimizes that error over candidates.

| Component | Exact expression | Bits at m=25, credit=20 |
|---|---|---:|
| ALI | 371 L_m / F0 | 137.792299281 |
| DEEP | 2305 L_m / F0 | 135.157023623 |
| Query | alpha_m^30 / 2^20 | **109.142925434** |
| Folding curve | 7 C_m / F0 | 115.754684990 |
| Folding weighted agreement | 64(n+1)(2m+1) / F0 | 128.327486606 |
| Opening batch | 635 C_m / F0 | 109.251427130 |
| Collision cap | 2^-128 | 128 |

The DEEP factor is the maximum of the two source expressions: `3*(256+2-1)+(256-1)` and `(8+1)*256+2-1`; the latter is 2305. The weighted expression above includes **n+1**, matching upstream [fri.rs](https://github.com/Plonky3/Plonky3/blob/0d803737b681774186cd283b1fd2d8e493655c82/security/src/fri.rs#L205-L280). The local ignored test's manual comparator uses n there. This small discrepancy does not bind or change the 109 floor, but the independent certificate uses the upstream expression.

`current_optimum_exact`, `current_report_query_binds`, `current_report_clears_109`, and `no_candidate_clears_110` prove the selection and floor under this convention. The source's “rounded terms” printout rounds to nearest whole numbers; it is not a list of integer floors. For example, ALI 137.792 prints as 138, while its floor is 137.

The BCIKS20 comparison changes only the source exceptional charge to `4*n^2*(2m+1)^7/3` at this nominal rate. The exact optimum is m=3 and is batch-limited at **96.622865265**, floor 96. This certifies the legacy source comparison expression; it does not formalize BCIKS20. The conjectured report remains 128 because of the source cap; this deliverable does not promote that conjecture to a proof.

## The curve challenge-degree premise is checked

Round three identified that a line's symbolic challenge degree cannot simply be reused for a degree-635 curve. Here the pinned [Plonky3 proximity derivation](https://github.com/Plonky3/Plonky3/blob/0d803737b681774186cd283b1fd2d8e493655c82/security/src/proximity.rs#L23-L113) chooses a challenge-degree witness with the curve factor **inside** the ceiling:

\[
H=\left\lceil\frac{\ell(2m+1)^2n}{12D}\right\rceil-1.
\]

The new Lean module independently checks four concrete witnesses. At m=25 the stricter, D-based agreement threshold is A=2085 and Bjet=204. The actual nominal-rate agreement is larger, so it meets that threshold.

| Candidate | Curve degree ell | Line BZ | Curve H | Variables minus equation bound |
|---|---:|---:|---:|---:|
| m=25 folding envelope | 7 | 13,926 | 97,484 | 562,336,475 |
| m=25 opening batch | 635 | 13,926 | 8,843,263 | 51,011,429,600 |
| m=128 folding envelope | 7 | 353,642 | 2,475,499 | 51,537,191,647 |
| m=128 opening batch | 635 | 353,642 | 224,563,146 | 4,675,150,380,014 |

For each row, the module proves the exact H ceiling inequalities, positive finite interpolation surplus, base DKT geometry, and

\[
E_{\rm ord}^{(\ell)}(D,A,n;B_{\rm jet},H)
<\ell\frac{n^2(2m+1)^3}{3D}.
\]

It also checks that reusing the line H for the m=25 batch does **not** give the required surplus. Thus the numerical premise behind the source's ell*C charge is addressed explicitly. The interpolation construction, Lemma 4.3, Theorem 4.4, and interleaving transfer are still external mathematical results, not hidden Lean axioms. The list certificate separately uses D=256, A=2089, Bjet=203 and verifies the source charge L=204 is conservative.

## Claims that remain conditional

The report is a minimum across separately charged phases. DKT26 [Section 7.1](https://opencryptology.org/2026/2056.pdf#page=39) expressly distinguishes sums for shared error targets from phases with separate targets. These arithmetic certificates do not establish a complete event accounting that would justify a whole-protocol sum, so no such bound is claimed here.

The 20 credited query-grinding bits are the source calculator's convention. A theorem connecting that accounting to actual adversarial cost, Fiat-Shamir soundness, or quantum queries is not supplied. With that credit disabled, the exact report floor is 89, not 109. DKT26's coding-theory conclusions, ALI/DEEP applicability, uniform challenges, commitment binding, curve interpretation of actual openings, field implementation, and the full execution/refinement chain remain explicit external premises. The direct source probe is valuable evidence of the inputs; it is not a proof of those premises.

## Reproduction

```sh
cargo test --locked --release --lib tests::security_bits -- --ignored --exact --nocapture
# Run the command above in contracts/starfish/spend.

# Run these in contracts/starfish/fv/lean:
python scripts/round4_spend_security.py --rust --offline
lake build Tacit.SpendSecurity
lake env lean Tacit/SpendSecurity.lean
```

Omit `--offline` if the pinned Cargo dependencies are not cached. The source test, Rust probe, exact fractions, curve witnesses, Lean build, and axiom check are retained in the `validation/round4-spend-*` and `validation/round4-stripes-spend-*` artifacts. `round4-spend-security-map.json` supplies one precise English statement and source/paper anchor per new theorem. No production parameters were changed.
