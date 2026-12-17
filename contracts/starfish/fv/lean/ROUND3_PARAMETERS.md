# Round 3: current parameter certificates and paper alignment

> Historical round-three report. Round four resolves the private-fold convention and confirms K59 final-mix conservatism in [ROUND4_PRIVATE_GEOMETRY.md](ROUND4_PRIVATE_GEOMETRY.md). Its batching caps are assumed sizing bounds; observed enforcement and the new wrap certificate are in [ROUND4_STRIPES.md](ROUND4_STRIPES.md).

## Result and scope

`Tacit/DKT26.lean` and `Tacit/CurrentParameters.lean` add exact integer certificates for the current accounting source and the independently supplied calculator. The Lean kernel checks the parameter ceilings, positivity conditions, theorem multiplicity, exact integer floors, query minima, and four separate finite interpolation witnesses for batching curves. The current source, the calculator, and the paper are identified separately throughout this report.

The four default schedules at stacking height 21 retain the requested raw 112-bit **arithmetic bound** under the declared line geometries and under the conservative curve interpolation construction below. This is a conditional paper application. These modules do not prove DKT26, the coding-theory meaning of the concrete Rust implementation, the algebraic bridge to real logarithms, or an end-to-end probability bound for the PCS. The comparison is executable conformance evidence, not a verified Rust extraction.

Three differences require attention before quoting the source's detailed decimal figures as theorem-backed protocol claims:

1. Private folding uses different coefficient counts in the source and the supplied calculator.
2. The final-mix source subtracts one from the coefficient count before calling a routine which subtracts one again.
3. The source and calculator use the line's symbolic challenge degree for a batching curve. A separate finite interpolation certificate justifies larger challenge degrees and still clears the requested raw floor.

No deployed key, regenerated verifier, or release identity is certified here. The profile digest in the brief remains an identification input, not a theorem connecting these arithmetic tables to a built key.

## Immutable inputs

| Input | Identity | Role |
|---|---|---|
| Tacit PR 267 | `d26310b301a38dbaf3d936671218566ec77bcf45` | User's current PR head; integration baseline |
| Current Ziren accounting | `6a9a8f27af5573394a4ee6965e16056d7e473a7d` | User-confirmed branch head used by the new harness |
| DKT accounting introduction | `16fd2fe734f8d172569ebe6baaa8df52258b671a` | Parent introducing the DKT functions; the subsequent merge leaves those functions unchanged |
| Frozen schedule base | `7b8ba2963f8388ffa4d563ad05360007eb374665` | Historical resolver/schedule accounting in Round 2 |
| Chunk profile commit | `cd1304ceffc68e72d7339274661116db32d33ff7` | Adds the profile file to the schedule base; does not introduce DKT accounting |
| Independent calculator gist | `b73a6c0c3d83cc3514f36de4a3c3536454eb64cf` | Revision of [the calculator supplied by the user](https://gist.github.com/z0r0z/9ae6837ddb12852e2aab9971c67fae0a) |
| DKT26 paper | PDF SHA256 `76a387313adbbd8bc1dd74b5450a4c6efa5a2a61012ac54bd6feaa3954339c6f` | 107-page PDF, front page dated November 2, 2026 |

The seven Ziren source files and their full SHA256 values are in `validation/current-parameters-source-lock.json`. The exact calculator files are preserved in `validation/independent-calculator/` with a revision/hash manifest. They are not silently edited to agree with Rust. The script copies 84 selected source fragments byte for byte; `validation/current-parameters-fragments.json` gives paths, line spans, and hashes. Production environment accessors are copied from the actual source, so default selection is no longer supplied by synthetic environment stubs in this current harness.

Primary paper: Quang Dao, Scott Duke Kominers, and Justin Thaler, [Reed–Solomon Codes Beyond Johnson: Efficient Decoding and Smaller Cryptographic Proofs](https://opencryptology.org/2026/2056.pdf). The downloaded PDF hash was checked against the primary site's metadata. The article is CC BY 4.0. PDF page numbers below count from its cover page.

## What is certified

The generated tables contain:

- 64 current-source arithmetic expressions: 59 Johnson fold terms, four batching expressions, and one final mix.
- Three unique-decoding folds, checked with their separate formula.
- Sixteen query counts, each checked for the raw target and exact minimality.
- Seventeen independent-calculator private expressions: sixteen folds and the final mix.
- Four additional curve expressions with explicit finite interpolation witnesses.

Every positive-radius term separates `radiusM` from the theorem multiplicity `m`. The definition is

\[
m=\max(m_0,3),\qquad \eta_0=\frac{\sqrt{(K-1)/n}}{2m_0}.
\]

A radius parameter `m0=1` is permitted. Charging the theorem at `m=1` is rejected, even at a requested bound of zero bits. Both a generic rejection theorem and all 81 concrete mutations are checked. Historical `SecurityBudget.foldCertificate` is used here only for the three unique-decoding rows with `m=0`; its legacy Johnson branch is not used for current line or curve certificates.

### Exact equations

For coefficient count \(K\), let \(D=K-1\), domain size \(n\), \(\rho_-=D/n\), agreement threshold \(A\), and \(t=m+1/2\). The line parameters from [Theorem 4.4, PDF pages 29–30](https://opencryptology.org/2026/2056.pdf#page=29) are

\[
A=\lceil(\sqrt{\rho_-}+\eta_0)n\rceil,\quad
B=\lceil t/\sqrt{\rho_-}\rceil-1,\quad
B_Z=\lceil t^2/(3\rho_-)\rceil-1.
\]

The kernel checks both sides of each ceiling using integer products and squares. It also checks \(1\le D\le n-2\), \(K\le A\le n\), \(A^2>nD\), \(m\ge3\), and positive degree bounds. These prevent undefined denominators and invalid use of the theorem's multiplicity. The unique-agreement batching row uses \(A=\lceil(n+K)/2\rceil\), with its own exact squared comparisons for the clamped multiplicity.

At \(L=K\), [Lemma 4.3 and Eq. (33), PDF pages 28–29](https://opencryptology.org/2026/2056.pdf#page=28), give the ordinary exceptional expression

\[
\Psi_D(B)=1+(2D-1)(2B-1)+2\max(B-2D-1,0),
\]

\[
E^{(\ell)}=(2B-1)H+
\frac{n-D}{A-D}\bigl(\ell B+H\Psi_D(B)\bigr)
+\ell(n-D-1)B.
\]

For lines, \(\ell=1\) and Theorem 4.4 supplies \(H=B_Z\). The list expression is

\[
\Lambda=\min\left(B,\left\lfloor\frac{n(A-D)}{A^2-nD}\right\rfloor\right).
\]

The declared fold charge is \(E^{(1)}+3\Lambda\); batching charges \(E^{(\ell)}\) alone. No list charge is silently added to batching. With \(p=2130706433\), the exact bit certificate checks

\[
N\,2^b\le (A-D)p^5,
\]

where \(N\) is the integer numerator of the declared charge. It also checks that the inequality fails at \(b+1\). Logarithms are used only for readable decimal output. No floating-point result is a Lean premise.

## Source and calculator reconciliation

| Profile | Minimum raw query bits | Rust/source minimum raw fold bits | Calculator minimum raw fold bits | Conservative integer fold floor |
|---|---:|---:|---:|---:|
| Core | 112.060125 | 124.112810 | 124.112810 | 124 |
| Compress | 112.987212 | 113.658450 | 113.658450 | 113 |
| Step 3 private | 112.009570 | 115.685306 | 112.699374 | 112 across both interpretations |
| Step 5 Q6 | 117.451125 | 117.600916 | 117.600916 | 117 |

The plain schedules reproduce the brief's approximations. The supplied calculator reproduces the brief's private minimum of about 112.70. The Rust function returns a different private minimum for an identifiable reason, not floating-point rounding.

For a private stage with row coefficient count \(K_s\), row domain \(n_s\), fold width \(2^f\), and binary step \(j\), both evaluate the error on

\[
n_j=n_s2^{f-j}.
\]

Rust `fold_soundness_bits_at(stage.log_inv_rate(), log_len, m)` holds the row rate fixed, hence supplies \(K_j=K_s2^{f-j}\) to `dkt_bounds`. Calculator `zk_dkt` supplies \(K_j=K_s\) throughout the stage. At stage 1, step 1, the shared domain is \(2^{25}\), but the respective coefficient counts are 66,336 and 8,292. The expressions coincide at the final binary step. The exact per-fold input map is in `private_geometry_comparison` in the JSON and is not replaced by a single global rate assumption.

For final mixing, the source derives a rate from `last.coefficients()-1` and then `dkt_bounds` subtracts one again. The source therefore uses \(K=58,D=57,n=2^{18}\), producing 119.519545 bits. The calculator uses \(K=59,D=58\), producing 119.544117 bits. Both exact expressions have integer floor 119. This report does not assert that either convention is automatically the correct code-to-theorem refinement.

### Batching and the missing challenge-degree premise

The source uses \(\ell=\max(\text{stripes}-1,1)\) and the first oracle's row domain. For plain profiles this is \(n=2^{21-f_0+r_0}\); for the private profile it is \(2^{23}\). The declared caps are core 544, compress 64, Q6 544, and private 544 stripes.

[Corollary 6.6, PDF page 38](https://opencryptology.org/2026/2056.pdf#page=38), transfers a valid scalar curve bound to arbitrary interleaving width without another width factor. It does not remove the scalar curve's challenge-degree cost. [Remark 6.1, PDF page 36](https://opencryptology.org/2026/2056.pdf#page=36), and [Proposition 3.13, Eq. (18), PDF page 20](https://opencryptology.org/2026/2056.pdf#page=20), track the curve degree in the symbolic interpolant. Lemma 4.3 separately requires an upper bound \(H\) on that interpolant's degree in the challenge.

Both the current Rust function and the supplied calculator set \(H=B_Z\) from the line construction while changing \(\ell\). Their resulting arithmetic is reproduced exactly. This agreement does not provide a proof that the same \(H\) works for the higher-degree received curve. A different interpolation construction, or a source-level proof that the actual received family is a line, could change the analysis. Neither is supplied by these two numerical functions. In particular, failure of the sufficient test below does not prove no smaller interpolant exists.

We supply a separate construction using ordinary interpolation with support

\[
0\le j\le B,\qquad 0\le i<mA-Dj,
\]

and challenge coefficient degree at most \(H-\ell j\). The scalar variable count and constraint upper bound are

\[
V(H)=\sum_{j=0}^{B}(mA-Dj)\max(H-\ell j+1,0),
\]

\[
C(H)=n\sum_{b=0}^{m-1}(m-b)\max(H-\ell b+1,0).
\]

`curveCertificate` requires \(DB<mA\) and **\(V(H)>C(H)\)**. These are the finite dimension premises for the weighted polynomial-kernel construction of [Lemma 3.11, PDF pages 19–20](https://opencryptology.org/2026/2056.pdf#page=19). A strict surplus yields a nonzero interpolation relation; primitive normalization handles nonvanishing specializations; the support bound makes a candidate with \(A\) agreements vanish with the required multiplicities. Those linear-algebra and coding-theory arguments are explained here and remain external to the Lean arithmetic proof. There is no custom axiom representing them inside Lean.

The selected witnesses are:

| Profile | Stripes | Source line H | Separate curve H | Variables V(H) | Constraint bound C(H) | Source expression bits | Conservative curve bits |
|---|---:|---:|---:|---:|---:|---:|---:|
| Core | 544 | 60 | 11,504 | 237,275,394,174 | 237,274,398,720 | 123.270666 | 116.800906 |
| Compress | 64 | 130 | 1,102 | 106,811,783,667 | 106,803,757,056 | 119.711831 | 117.427530 |
| Q6 | 544 | 261 | 14,156 | 1,388,651,466,384 | 1,388,650,168,320 | 116.845420 | 113.707913 |
| Private | 544 | 259 | 14,092 | 691,130,460,423 | 691,103,858,688 | 117.898896 | 114.761512 |

All four source H values fail this particular sufficient interpolation test. The stronger certificate explicitly rejects those inputs. The four larger H witnesses pass and give exact integer floors `[116,117,113,114]`, each above 112.

The handoff's batching range of 119–124 should therefore not be treated as a cap-wide theorem-backed guarantee. Even source arithmetic falls below that range at the Q6/private cap of 544. For example, source arithmetic at six stripes gives about 119.541 for Q6 and 120.599 for private. Such smaller-count values require a proven bound on the actual stripe count; they do not replace the enforced cap.

## Reproduce and review

From `contracts/starfish/fv/lean`:

```sh
python3 scripts/current_parameters.py
lake build Tacit.DKT26 Tacit.CurrentParameters
```

Use `--source-dir /path/to/a/complete/source/cache` to avoid downloads. Ordinary runs require exact equality with all reviewed generated outputs. `--write` is for deliberately regenerating those outputs after review. The source commit and file digests must still match the committed lock.

The harness runs actual selected current source bodies at the default height 21. It checks four accepted resolvers, all 62 fold outputs, 16 query minima, four cap batching values, and final mixing. Every current source DKT output agrees with the independently computed exact expression within `1e-10` bits, and integer floors agree exactly. At these fixed inputs DKT is the branch selected by the source's DKT/BCHKS minimum; a future stronger fallback triggers review rather than silently changing the certificate expression. Tests at other heights remain historical Round 2 evidence until separately regenerated under this current gate.

`round3-parameters-map.json` maps every new theorem to its English statement and source/paper location. The kernel uses `decide`, not `native_decide`. The modules contain no `sorry` or custom axioms. The separate axiom audit records the actual transitive dependencies.

## Historical and current claims

`SecurityBudget.lean`, `ResolverFixtures.lean`, `SecurityComposition.lean`, `security_census.py`, and `resolver_differential.py` retain their original pinned computations for reproducibility. A historical theorem-m=1 row remains a theorem about its written integer formula; it is not a current DKT26 theorem certificate. Current entry points use the separate multiplicity gate, the direct line gate, and the finite interpolation gate for curves.

The current arithmetic does not settle which private coefficient convention is the faithful code geometry, supply a smaller curve interpolant for the source's H, bind the tables to regenerated verification keys, model Fiat–Shamir, or prove whole-transcript security. It also does not convert grinding work credit into unconditional statistical soundness. Those boundaries remain explicit so that a successful arithmetic check cannot be mistaken for a released or end-to-end cryptographic claim.
