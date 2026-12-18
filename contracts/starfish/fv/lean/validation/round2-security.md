> Retained round-two derivation notes. Current source pins and proof scope are in the round-three README and reports. Historical Ziren arithmetic in these notes is not current DKT26 certification.

# N6: resolver evidence, expanded certificates and conditional union

This is a mathematical and executable-evidence slice, not a cryptographic
soundness proof. Ziren is pinned to
[`7b8ba2963f8388ffa4d563ad05360007eb374665`](https://github.com/z0r0z/Ziren/tree/7b8ba2963f8388ffa4d563ad05360007eb374665).
The original height-21 certificates remain in `Tacit/SecurityBudget.lean`.
`Tacit/ResolverFixtures.lean` adds the finite expanded census;
`Tacit/SecurityComposition.lean` adds explicit event-count bookkeeping.

## What was executed

`scripts/resolver_differential.py` verifies six pinned source inputs and copies
63 selected function, constant and structure bodies verbatim into the retained
[Rust harness](resolver-harness.rs). It executes the actual default core,
compress, Q6 and private solver bodies, including the private fixed-point loop
and source stage-budget checks. Each selected fragment's original location and
SHA-256 are recorded in [resolver-fragments.json](resolver-fragments.json).

Harness scaffolding supplies the specified field constants (prime 2130706433,
extension degree 5, two-adicity 24), default-only environment accessors and
minimal type/trait declarations; serialization derives are omitted. This is
not a complete PCS build and does not test arbitrary environment overrides.
Rust 1.100.1 compiles the harness with optimization and overflow checks. Panic
rejections are retained with their reasons rather than treated as returned
geometries.

| Profile | Tested height logarithms | Returned heights | Returned calls |
|---|---|---|---:|
| Core | 4–26 | 4–26 | 23 |
| Compress | 4–26 | 4–21 | 18 |
| Q6 compact | 4–26 | 18–21 | 4 |
| Private compact | 4–26 | 17–21 | 5 |
| **Total** | **92 calls** | **50 returned; 42 rejected** | **50** |

The returned configurations contain **138 query terms and 547 fold terms**.
Independent 100-digit Decimal evaluation checks each query minimum and fold
floor. The generated Lean tables check exact integer certificates at the
query count and one fewer, and at the fold floor and one bit higher. Ordinary
script runs require byte-for-byte agreement with all retained fixtures and
the harness; `--write` is reserved for an explicit reviewed regeneration.
The [machine report](resolver-differential.json) records zero mismatches.

## What the generalized scope does and does not say

Every recorded fold has at least 111 whole raw bits, and at least one has
exactly 111. Core height 26, round 3, step 1 has rate `1/1024`, code-domain
size `1048576`, multiplicity 3, and approximately **111.491597758180** raw bits.
Its exact integer comparison passes at 111 and fails at 112.

This does not contradict the resolver's documented query-only zero-credit
floor. The standard pinned PCS fixes height 21 in
[`jagged_pcs.rs:97,118–139`](https://github.com/z0r0z/Ziren/blob/7b8ba2963f8388ffa4d563ad05360007eb374665/crates/pcs/src/jagged_pcs.rs#L97-L139),
and its
[decoder rejects a different committed height](https://github.com/z0r0z/Ziren/blob/7b8ba2963f8388ffa4d563ad05360007eb374665/crates/pcs/src/jagged_pcs.rs#L597-L605).
The original 16-query / 62-fold height-21 table retains its 112-bit raw
certificates. A resolver returning a geometry does not establish that the
production verifier implements or deploys it.

The table is a finite extension past height 21. It is not a parametric theorem
about every height or environment override. No generated deployment artifact
or compiler equivalence has been verified.

## Exact comparisons and the real-analysis gap

[security_notes.md](security_notes.md) gives the formulas and cleared integer
comparisons. For a rate `c/d`, multiplicity `m > 0`, and query count `q`, the
query certificate is

\[
((2m+1)^2c)^q 2^{2b} \le (4m^2d)^q.
\]

It is obtained by squaring the positive expression
`(sqrt(c/d) * (2m+1)/(2m))^q`. The folding certificate similarly clears the
positive square root after moving the subtracted term to the other side.
The source's code-domain length is kept distinct from polynomial dimension;
the private resolver has a different domain convention from the core path.

Lean proves these **integer comparisons**. Their real-logarithm/radical
equivalence is documented algebra and independently checked numerically,
not a formal real-analysis theorem. Correspondence with every Rust `f64`
rounding step also remains open. The generic exact cardinality theorem
`floorBits_exact_lower` does not need logarithms and is already proved for
all natural cell counts.

## Batching and the finite-event union

The supplied [audit guide](https://gist.github.com/z0r0z/03acc7cb4e749007b8cc5b2a1aa00b28)
reports corrected rounded batching/union figures and identifies the old
`params.py` expression as superseded. It does not give the precise corrected
batching formula, its complete hypotheses and implementation arities. This
delivery does not infer those from rounded decimal output.

The new general `component_union_bound` theorem applies to any finite list of
events with proved count bounds, including correlated events. It does not
need independence. The concrete Q6 accounting example enumerates:

| Components | Number | Whole-bit budgets |
|---|---:|---|
| Query phases | 5 | 118, 119, 117, 119, 117; exact query certificates |
| Fold terms | 17 | Existing exact Q6 fold floors |
| OOD terms | 4 | Existing exact OOD arithmetic floors |
| Batching | 1 | **114, an unproved protocol premise** |
| **Total** | **27** | Conditional sum has at least 112 whole raw bits |

Using integer units with denominator `2^300`, Lean checks

\[
\sum_i 2^{300-b_i} \le 2^{300-112}.
\]

`q6_union_of_established_budgets` applies this only when the actual experiment
provides all the listed component count bounds. `q6_normalized_union` also
requires that its equally weighted sample list has exactly `2^300` entries,
and concludes `badCount * 2^112 <= sampleCount`. Choosing a denominator does
not prove an arbitrary experiment has that distribution. Protocol event
identification, each probability theorem and the batching bound remain
explicit obligations.

Applying nominal zero/half/full 28-bit grinding conventions to the conservative
112-bit sum gives **112 / 126 / 140**. The corresponding theorem is only an
arithmetic identity. It does not justify the grinding convention, reproduce
the guide's more precise decimals, or establish end-to-end security.

## Round-one changes incorporated

The final-mix regression test now uses a genuinely smaller capped grind, and
the `floor_bits` docstring now calls its result conservative. The historical
Lean counterexamples remain useful facts, with current descriptions. One
final-mix prose paragraph still quotes the old geometry; [FINDINGS.md](../FINDINGS.md)
records the exact location. The `simulationBits` compatibility name aliases
`leafGuessBits` and denotes only the leaf-guessing component, not an entire
simulation-error proof.

The remaining proof and artifact work is listed under N6 in
[REMAINING.md](../REMAINING.md); the corresponding premises are M12, M14 and
P4–P5 in [AXIOMS.md](../AXIOMS.md).
