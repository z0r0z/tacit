# A4: security arithmetic, source map, and limits

## Delivered claim

`Tacit/SecurityBudget.lean` kernel-checks **16 query-phase certificates and 62 folding-step certificates at a raw 112-bit threshold**, for the **default stacking-height logarithm 21** in four pinned schedules: core, compress, private compact, and Q6 compact. It also checks exact query-count minimality, exact whole-bit folding floors, the final-mix interval, grinding acceptance counts, OOD and sumcheck arithmetic, mask-cell and soundness-unit counts, and the simulation-budget arithmetic.

These are proofs about explicitly defined integer inequalities. They are **not** a formal cryptographic soundness theorem, a formal extraction of Rust, a proof of all possible environment overrides, or a proof that deployed verifier artifacts use these parameters. The bridge from the source's real logarithm/radical expressions to these cleared integer inequalities is explained below but **not proved in Lean real analysis**. This distinction is part of the statement, not an axiom silently granting a desired result.

The numerical presentation table is [security_table.md](security_table.md); machine-readable numbers are [security_census.json](security_census.json). `python3 scripts/security_census.py` independently evaluates the original logarithm/square-root formulas using 100-digit Decimal arithmetic and cross-checks the Lean table's floors and query minima. That is a numerical transcription check, **not a Rust differential test** and not part of the proof's trusted base.

## Pins and source links

All Ziren links use `d639ec4a8ee1726dc336446290872f045ba1ecfa`. All Tacit links use `fc06a10af2c275290882acf36c9d2db492f6eb6c`.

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

## Plain-English theorem inventory

Every name below is prefixed `Tacit.SecurityBudget.`.

| Theorem | Plain-English checked statement | Source model |
|---|---|---|
| `base_centibits` | `3098 <= 100 log2(p) < 3099`, expressed as integer powers. | [B lines36–37](https://github.com/z0r0z/Ziren/blob/d639ec4a8ee1726dc336446290872f045ba1ecfa/crates/pcs/src/zk_budget.rs#L36-L37) |
| `field_card_bits` | The degree-five field cardinality lies between `2^154` and `2^155`. | [B lines38–39](https://github.com/z0r0z/Ziren/blob/d639ec4a8ee1726dc336446290872f045ba1ecfa/crates/pcs/src/zk_budget.rs#L38-L39) |
| `field_floor_bits` | The source's centibit function returns 154 for five cells and 247 for eight. | [B lines50–53](https://github.com/z0r0z/Ziren/blob/d639ec4a8ee1726dc336446290872f045ba1ecfa/crates/pcs/src/zk_budget.rs#L50-L53) |
| `floorBits_conservative` | For every natural cell count, integer division never rounds the centibit estimate upward. | [B lines50–53](https://github.com/z0r0z/Ziren/blob/d639ec4a8ee1726dc336446290872f045ba1ecfa/crates/pcs/src/zk_budget.rs#L50-L53) |
| `floorBits_exact_lower` | For every number of cells, `2^floorBits(n) <= p^n`, so the estimate is a true cardinality lower bound. | [B lines36–53](https://github.com/z0r0z/Ziren/blob/d639ec4a8ee1726dc336446290872f045ba1ecfa/crates/pcs/src/zk_budget.rs#L36-L53) |
| `centibit_estimate_is_not_exact` | At 51 cells, the source returns 1579 while the exact whole-bit entropy is 1580. | [B lines50–53](https://github.com/z0r0z/Ziren/blob/d639ec4a8ee1726dc336446290872f045ba1ecfa/crates/pcs/src/zk_budget.rs#L50-L53) |
| `accepted_indexes` | For every grind length, `k` indexes an accepted low-bit-zero sample exactly when `k*2^g < p`. | [B lines59–71](https://github.com/z0r0z/Ziren/blob/d639ec4a8ee1726dc336446290872f045ba1ecfa/crates/pcs/src/zk_budget.rs#L59-L71) |
| `grinding_counts` | Exact accepted sample counts for 0, 14, 23, 27, 28 grind bits are checked. | [B lines59–71](https://github.com/z0r0z/Ziren/blob/d639ec4a8ee1726dc336446290872f045ba1ecfa/crates/pcs/src/zk_budget.rs#L59-L71) |
| `grind_14_half_bit_certificate` | The 14-bit field grind's work ratio exceeds 13.5 bits. | [B lines59–71](https://github.com/z0r0z/Ziren/blob/d639ec4a8ee1726dc336446290872f045ba1ecfa/crates/pcs/src/zk_budget.rs#L59-L71) |
| `grind_27_half_bit_certificate` | The 27-bit field grind's work ratio exceeds 26.5 bits. | [B lines59–71](https://github.com/z0r0z/Ziren/blob/d639ec4a8ee1726dc336446290872f045ba1ecfa/crates/pcs/src/zk_budget.rs#L59-L71) |
| `grind_28_half_bit_certificate` | The 28-bit field grind's work ratio exceeds 27.5 bits. | [B lines59–71](https://github.com/z0r0z/Ziren/blob/d639ec4a8ee1726dc336446290872f045ba1ecfa/crates/pcs/src/zk_budget.rs#L59-L71) |
| `grind_is_not_nominal` | For each positive grind above, the exact field work ratio is strictly below its nominal integer bits. | [B lines59–71](https://github.com/z0r0z/Ziren/blob/d639ec4a8ee1726dc336446290872f045ba1ecfa/crates/pcs/src/zk_budget.rs#L59-L71) |
| `final_mix_cap` | A nominal 27-bit final-query grind gives a 14-bit pre-mix grind. | [Z lines1575–1590](https://github.com/z0r0z/Ziren/blob/d639ec4a8ee1726dc336446290872f045ba1ecfa/crates/pcs/src/whir/zk.rs#L1575-L1590) |
| `stale_final_mix_test` | Replacing 27 by 20 does not change the capped pre-mix grind. | [Z lines2316–2319](https://github.com/z0r0z/Ziren/blob/d639ec4a8ee1726dc336446290872f045ba1ecfa/crates/pcs/src/whir/zk.rs#L2316-L2319) |
| `genuinely_shorter_mix` | Replacing 27 by 13 actually lowers the capped pre-mix grind. | [Z lines1578–1589](https://github.com/z0r0z/Ziren/blob/d639ec4a8ee1726dc336446290872f045ba1ecfa/crates/pcs/src/whir/zk.rs#L1578-L1589) |
| `row_seed_spare` | For every query count, the source assigns strictly more seed coefficients than queries. | [Z lines120–125](https://github.com/z0r0z/Ziren/blob/d639ec4a8ee1726dc336446290872f045ba1ecfa/crates/pcs/src/whir/zk.rs#L120-L125) |
| `mask_spare` | For every fold-variable count, the source's mask has exactly one more coefficient than revealed values. | [B lines200–201](https://github.com/z0r0z/Ziren/blob/d639ec4a8ee1726dc336446290872f045ba1ecfa/crates/pcs/src/zk_budget.rs#L200-L201) |
| `all_queries_raw_floor` | All 16 listed query phases satisfy the exact 112-bit raw certificate. | [J lines1113–1165](https://github.com/z0r0z/Ziren/blob/d639ec4a8ee1726dc336446290872f045ba1ecfa/crates/pcs/src/whir/jagged.rs#L1113-L1165), [Z lines2267–2292](https://github.com/z0r0z/Ziren/blob/d639ec4a8ee1726dc336446290872f045ba1ecfa/crates/pcs/src/whir/zk.rs#L2267-L2292), [C lines25–35](https://github.com/z0r0z/Ziren/blob/d639ec4a8ee1726dc336446290872f045ba1ecfa/crates/pcs/src/whir/compact_params.rs#L25-L35) |
| `all_query_counts_minimal` | Each listed query count is the smallest meeting its raw target. | [J lines175–185](https://github.com/z0r0z/Ziren/blob/d639ec4a8ee1726dc336446290872f045ba1ecfa/crates/pcs/src/whir/jagged.rs#L175-L185), [Z lines1684–1690](https://github.com/z0r0z/Ziren/blob/d639ec4a8ee1726dc336446290872f045ba1ecfa/crates/pcs/src/whir/zk.rs#L1684-L1690) |
| `query_member_raw_floor` | Any member of the listed query table inherits its112-bit certificate. | Same schedules as `all_queries_raw_floor`. |
| `all_folds_raw_floor` | All 62 listed folds satisfy the exact 112-bit raw certificate. | [J lines527–545](https://github.com/z0r0z/Ziren/blob/d639ec4a8ee1726dc336446290872f045ba1ecfa/crates/pcs/src/whir/jagged.rs#L527-L545), [Z lines1628–1640](https://github.com/z0r0z/Ziren/blob/d639ec4a8ee1726dc336446290872f045ba1ecfa/crates/pcs/src/whir/zk.rs#L1628-L1640) |
| `all_fold_floors_exact` | Each reported fold floor is bounded on both sides. | Same fold formulas as above. |
| `fold_member_raw_floor` | Any member of the listed folding table inherits its112-bit certificate. | Same fold formulas as above. |
| `number_of_components` | The checked census contains 16 query phases and 62 folds. | The four schedules above. |
| `final_mix_floor_exact` | The final-mix certificate passes at 116 bits and fails at 117. | [Z lines1598–1607](https://github.com/z0r0z/Ziren/blob/d639ec4a8ee1726dc336446290872f045ba1ecfa/crates/pcs/src/whir/zk.rs#L1598-L1607) |
| `final_mix_raw_floor` | The same final-mix expression passes the 112-bit raw threshold. | Same source as above. |
| `final_mix_credited_target` | Floor 116 plus a 13.5-bit lower certificate for the actual capped grind reaches the 129.5 accounting target. | [Z lines1613–1617](https://github.com/z0r0z/Ziren/blob/d639ec4a8ee1726dc336446290872f045ba1ecfa/crates/pcs/src/whir/zk.rs#L1613-L1617) |
| `q6_ood_floor_certificates` | The four Q6 OOD expressions have floors 266, 272, 279, 284. | [P lines117–123](https://github.com/z0r0z/tacit/blob/fc06a10af2c275290882acf36c9d2db492f6eb6c/contracts/starfish/fv/ziren/params.py#L117-L123) |
| `sumcheck_floor` | The expression 3/p^5 has a 153-bit floor. | [P lines130–131](https://github.com/z0r0z/tacit/blob/fc06a10af2c275290882acf36c9d2db492f6eb6c/contracts/starfish/fv/ziren/params.py#L130-L131) |
| `legacy_eight_column_batch_floor` | For the illustrative arity 8, the script's legacy batching expression has raw floor 125; this is not a valid soundness certification. | [P lines124–129](https://github.com/z0r0z/tacit/blob/fc06a10af2c275290882acf36c9d2db492f6eb6c/contracts/starfish/fv/ziren/params.py#L124-L129) |
| `zero_credit` | Zero grind credit leaves twice the raw bit count. | [P lines100–108](https://github.com/z0r0z/tacit/blob/fc06a10af2c275290882acf36c9d2db492f6eb6c/contracts/starfish/fv/ziren/params.py#L100-L108) |
| `half_credit` | Half credit adds the grind count in half-bit units. | Same source as above. |
| `full_credit` | Full nominal credit adds the raw and grind bit counts. | Same source as above. |
| `q6_nominal_fold_target` | Every Q6 fold's integer floor plus nominal 28 reaches 145. | [P lines111–114](https://github.com/z0r0z/tacit/blob/fc06a10af2c275290882acf36c9d2db492f6eb6c/contracts/starfish/fv/ziren/params.py#L111-L114) |
| `budget_test_census` | All 10 source-test interaction shapes meet the 140-bit mask accounting threshold and fit 16,384 cells. | [B lines433–450](https://github.com/z0r0z/Ziren/blob/d639ec4a8ee1726dc336446290872f045ba1ecfa/crates/pcs/src/zk_budget.rs#L433-L450), [M lines122–165](https://github.com/z0r0z/Ziren/blob/d639ec4a8ee1726dc336446290872f045ba1ecfa/crates/pcs/src/zk_mask.rs#L122-L165) |
| `simulation_census` | The source simulation arithmetic gives 252 or 1244 bits for one or three main stripes. | [B lines410–412](https://github.com/z0r0z/Ziren/blob/d639ec4a8ee1726dc336446290872f045ba1ecfa/crates/pcs/src/zk_budget.rs#L410-L412) |
| `ood_pad_counts` | The three folded private stages have 6, 12, 15 spare OOD pad cells, each covering two samples. | [Z lines236–245](https://github.com/z0r0z/Ziren/blob/d639ec4a8ee1726dc336446290872f045ba1ecfa/crates/pcs/src/whir/zk.rs#L236-L245) |
| `column_coordinates` | Two degree-five extension openings account for ten base coordinates. | [B lines220–221](https://github.com/z0r0z/Ziren/blob/d639ec4a8ee1726dc336446290872f045ba1ecfa/crates/pcs/src/zk_budget.rs#L220-L221) |
| `certificate_side_conditions` | All certified entries have positive valid rates and domains, and positive Johnson radii where used. | Source query/fold formula side conditions above. |
| `final_mix_side_conditions` | The final-mix parameters satisfy the same positive-rate and positive-radius conditions. | [Z lines1598–1607](https://github.com/z0r0z/Ziren/blob/d639ec4a8ee1726dc336446290872f045ba1ecfa/crates/pcs/src/whir/zk.rs#L1598-L1607) |
| `mask_error_census_exact` | Each conservative mask bit count directly upper-bounds its rational units/p^5 error expression. | [B lines380–405](https://github.com/z0r0z/Ziren/blob/d639ec4a8ee1726dc336446290872f045ba1ecfa/crates/pcs/src/zk_budget.rs#L380-L405) |

## Findings exposed by this work

### A4-F1 — stale final-mix regression test

**File/lines:** Ziren `crates/pcs/src/whir/zk.rs:2316–2319`; cap at 1578, function at 1588–1589.

**Failing property:** the test expects setting `weak.final_pow_bits=20` to make terminal mix credit fall below 129.5.

**Concrete arithmetic trace:** the original configuration has `final_pow_bits=27`; `min(27,14)=14`. The supposed weak configuration yields `min(20,14)=14`. Geometry and the 14-bit pre-mix grind are unchanged, so terminal credit is unchanged. `stale_final_mix_test` proves the cap equality. This is a regression-test error, **not an identified funds-security flaw**.

**Suggested fix:** set `weak.final_pow_bits = ZK_FINAL_MIX_POW_BITS - 1` (13 at this pin), then assert the weakened effective-credit result. Correct the 23-bit comment at 2312 and the older 107.6-bit prose near 1596. No production source was changed by this package.

### A4-F2 — centibit function's docstring overstates exactness

**File/lines:** Ziren `crates/pcs/src/zk_budget.rs:50–52`.

**Failing property:** the docstring describes exact `floor(elements*log2(p))`, but the function floors a previously truncated centibit approximation.

**Concrete arithmetic trace:** for 51 cells, `51*3098/100 = 1579` under integer division; `2^1580 <= p^51 < 2^1581`, so the exact whole-bit entropy is 1580. Both sides are kernel checked by `centibit_estimate_is_not_exact`.

**Suggested fix:** describe the function as a **conservative whole-bit lower estimate**. The discrepancy is conservative, so this finding does not lower the claimed security accounting.

### Known limitation retained — superseded batching and union accounting

`params.py:127` uses `(nb-1)(3L+n)/F`. The pinned [RESULTS.md lines247–249][known] already states that this row and its printed weakest/union summaries are superseded. This package exposes the legacy definition and checks an illustrative arity; it **does not certify the script's 142.02-bit union as protocol security**, invent an unavailable `program.json`, or silently substitute an unreviewed corrected theorem. The corrected batching theorem and a certified union over the actual deployed artifact remain open work.

## What remains to fully close A4

1. Prove the real-analysis equivalence of the source formulas and these integer certificates in Mathlib, including all positive-root and logarithm transformations. The numerical Decimal cross-check is evidence against transcription errors, not a replacement for that proof.
2. Extract or refine the actual Rust resolver, including floating-point rounding and its query fixed-point iteration. The private coefficients are hand-transcribed from the source geometry; the table is pinned, not extracted.
3. Connect the model to the actual generated Yul and `program.json`, which the pin does not supply; prove its field/arity/schedule parsing and deployment identity.
4. Replace the acknowledged superseded batching bound with its precise theorem and hypotheses, then certify the full union. OOD and sumcheck numbers here are arithmetic expressions only; their proof-system validity is TierB work.
5. Extend the table or give parametric proofs for all supported stacking heights and admissible environment overrides. The 112-bit claim here is specifically the default 21-height table, not every configuration the Rust can accept.
6. Formalize the entropy and game assumptions behind leaf, mask, simulation and grinding formulas. No PQ security level follows from this arithmetic package.

[B]: https://github.com/z0r0z/Ziren/blob/d639ec4a8ee1726dc336446290872f045ba1ecfa/crates/pcs/src/zk_budget.rs
[Z]: https://github.com/z0r0z/Ziren/blob/d639ec4a8ee1726dc336446290872f045ba1ecfa/crates/pcs/src/whir/zk.rs
[J]: https://github.com/z0r0z/Ziren/blob/d639ec4a8ee1726dc336446290872f045ba1ecfa/crates/pcs/src/whir/jagged.rs
[C]: https://github.com/z0r0z/Ziren/blob/d639ec4a8ee1726dc336446290872f045ba1ecfa/crates/pcs/src/whir/compact_params.rs
[M]: https://github.com/z0r0z/Ziren/blob/d639ec4a8ee1726dc336446290872f045ba1ecfa/crates/pcs/src/zk_mask.rs
[P]: https://github.com/z0r0z/tacit/blob/fc06a10af2c275290882acf36c9d2db492f6eb6c/contracts/starfish/fv/ziren/params.py
[known]: https://github.com/z0r0z/tacit/blob/fc06a10af2c275290882acf36c9d2db492f6eb6c/contracts/starfish/fv/RESULTS.md#L247-L249
