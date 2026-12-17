# Security certificate formulas and height-21 baseline

## Baseline claim and round-two extension

`Tacit/SecurityBudget.lean` kernel-checks **16 query-phase certificates and 62 folding-step certificates at a raw 112-bit threshold**, for the **default stacking-height logarithm 21** in four pinned schedules: core, compress, private compact, and Q6 compact. It also checks exact query-count minimality, exact whole-bit folding floors, the final-mix interval, grinding acceptance counts, OOD and sumcheck arithmetic, mask-cell and soundness-unit counts, and the leaf-guess component arithmetic.

These are proofs about explicitly defined integer inequalities. They are **not** a formal cryptographic soundness theorem, a formal extraction of Rust, a proof of all possible environment overrides, or a proof that deployed verifier artifacts use these parameters. The bridge from the source's real logarithm/radical expressions to these cleared integer inequalities is explained below but **not proved in Lean real analysis**. This distinction is part of the statement, not an axiom silently granting a desired result.

The numerical presentation table is [security_table.md](security_table.md); machine-readable numbers are [security_census.json](security_census.json). `python3 scripts/security_census.py` independently evaluates the original logarithm/square-root formulas using 100-digit Decimal arithmetic and cross-checks the Lean table's floors and query minima. That is a numerical transcription check, **not a Rust differential test** and not part of the proof's trusted base.

The expanded resolver experiment, conditional union, current findings and remaining proof boundaries are in [round2-security.md](round2-security.md). Every security theorem has its current individual statement in the [main theorem index](../README.md#complete-theorem-index).

## Pins and source links

All Ziren links use `7b8ba2963f8388ffa4d563ad05360007eb374665`. All Tacit links use `c04d14c19557d446b238364cfff8e128645e3aea`.

- [B: `zk_budget.rs`, field bits, grinding, budgets and errors][B]
- [Z: `whir/zk.rs`, private stage geometry, schedules and final mix][Z]
- [J: `whir/jagged.rs`, core and compress schedules and formulas][J]
- [C: `whir/compact_params.rs`, Q6 configuration][C]
- [M: `zk_mask.rs`, mask layout and degrees][M]
- [P: `fv/ziren/params.py`, legacy exported-verifier accounting][P]

## Exact meaning of the certificates

Let `p = 2^31 - 2^24 + 1`, `F = p^5`, and the code rate be `rho = c/d`.

For Johnson multiplicity `m > 0`, the query error expression is

\[
\left(\sqrt{c/d}\,\frac{2m+1}{2m}\right)^q.
\]

Squaring positive quantities gives the exact natural-number comparison

\[
((2m+1)^2c)^q\,2^{2b} \le (4m^2d)^q.
\]

For unique decoding (`m=0`), the corresponding comparison is

\[
(d+c)^q\,2^b\le(2d)^q.
\]

`queryCertificate` defines those comparisons. `all_query_counts_minimal` checks both acceptance at the source count and rejection at one query fewer. For core, compress and private compact, the target is 112 raw. For Q6 it is 117 raw, the source resolver's 145-bit nominal target less its 28-bit nominal grind.

For a Johnson fold, write `t = m + 1/2`, `s = sqrt(rho)`, and let `n` be the **code-domain length**, not the polynomial dimension. The source charges

\[
E = \frac{4t/s + (2t^5+3t(1-s-s/(2m))\rho)n/(3\rho s)}{F}.
\]

Expanding the radius term gives

\[
E=\frac{A/s-B}{F},\quad
A=4t+n\left(\frac{2t^5}{3\rho}+t\right),\quad
B=t\left(1+\frac1{2m}\right)n.
\]

With `u=2m+1`, define

\[
a=96uc+n(u^5d+24uc),\qquad
z=4mF+u^2n2^b.
\]

The cleared comparison for `E <= 2^-b` is

\[
a^2d(4m2^b)^2\le c(48c)^2z^2.
\]

`foldCertificate` defines that comparison. For unique decoding, its definition directly clears the denominator in `((1-rho)n/2+4)/F`. `all_fold_floors_exact` checks acceptance at each listed integer floor and rejection at the next integer. `certificate_side_conditions` checks positive rate/domain/query counts and a strictly positive Johnson decoding radius for every listed term.

The source has two domain conventions. In `jagged.rs` and `params.py`, `n=2^log_dim/rho`; the table therefore uses `2^(remaining-step+rate)`. In `zk.rs::fold_soundness_bits_at`, the input is already a code-domain logarithm, and the table uses `2^(stage.domain_log+folding_factor-step)`. Treating these inputs as interchangeable would be a serious transcription mistake; the table preserves the distinction.

For the final mix, the coefficient count is 59, so the **maximum-degree** rate is `58/2^18` throughout the entire bound. The checked floor is 116; the numerical value is approximately 116.390452461057. The private schedule's ordinary last-stage folds instead use coefficient-count rate `59/2^18`.

`GrindCredit g t` means `accepted(g)^2 * 2^t <= p^2`, where `accepted(g)=floor((p-1)/2^g)+1`. Thus `t` is a twice-bit threshold. This definition concerns the arithmetic of the expected work ratio. Any claim that a Fiat–Shamir adversary's advantage enjoys this credit requires a separate reduction. The `zero_credit`, `half_credit`, and `full_credit` theorems are arithmetic identities and do not justify any convention cryptographically.

## Current status

The field-bit docstring and capped final-mix regression test were fixed at the round-two pin. Historical arithmetic counterexamples remain valid facts. The legacy batching expression is retained only as a labeled example of superseded accounting. The corrected batching theorem, full protocol union, real-analysis equivalence and Rust floating-point refinement remain open; the new finite-event union result is explicitly conditional. See [round2-security.md](round2-security.md) and [REMAINING.md](../REMAINING.md).

[B]: https://github.com/z0r0z/Ziren/blob/7b8ba2963f8388ffa4d563ad05360007eb374665/crates/pcs/src/zk_budget.rs
[Z]: https://github.com/z0r0z/Ziren/blob/7b8ba2963f8388ffa4d563ad05360007eb374665/crates/pcs/src/whir/zk.rs
[J]: https://github.com/z0r0z/Ziren/blob/7b8ba2963f8388ffa4d563ad05360007eb374665/crates/pcs/src/whir/jagged.rs
[C]: https://github.com/z0r0z/Ziren/blob/7b8ba2963f8388ffa4d563ad05360007eb374665/crates/pcs/src/whir/compact_params.rs
[M]: https://github.com/z0r0z/Ziren/blob/7b8ba2963f8388ffa4d563ad05360007eb374665/crates/pcs/src/zk_mask.rs
[P]: https://github.com/z0r0z/tacit/blob/c04d14c19557d446b238364cfff8e128645e3aea/contracts/starfish/fv/ziren/params.py
[known]: https://github.com/z0r0z/tacit/blob/c04d14c19557d446b238364cfff8e128645e3aea/contracts/starfish/fv/RESULTS.md#L247-L249
