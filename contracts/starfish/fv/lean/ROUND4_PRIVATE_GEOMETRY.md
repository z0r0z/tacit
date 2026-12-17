# Round 4: private WHIR geometry and the narrow query margin

## Result and scope

The source's fixed stage rate is consistent with the actual private message layout. After a binary fold, the number of remaining message cells and evaluation cells both halve. The earlier calculator kept a per-row coefficient count while using a larger, flattened evaluation-cell count, which changes the represented rate. That combination does not describe the queried row code.

There is an additional distinction: a flattened batched DFT is not automatically a scalar Reed–Solomon code of the flattened dimensions. The present result derives the actual row geometry, applies the paper at that geometry as an explicit external interface, and **kernel-checks that all sixteen source DKT charges conservatively cover the corresponding row-code charges**. This closes the numerical convention dispute without assuming that a matrix becomes a different scalar code merely by flattening it.

The final mix really has **59 coefficients**. The current source passes 58 to a helper that then uses degree 57. For these exact inputs, its error bound is larger than the expression with the correct coefficient count and degree 58. The discrepancy is conservative at this pin; it is not a general rule about decrementing coefficient counts.

The narrow stage-two query term has computed raw value

\[
112.0095696572740877035492826193345103321\ldots
\]

bits. Its exact integer-power certificate passes 112, and the kernel checks a bracket corresponding to **112.0095 ≤ bits < 112.0096**. A whole additional coefficient at fixed query count would cross below 112. The source-derived count is 545, and no such source off-by-one defect was found. [Sources: row layout and rate](https://github.com/z0r0z/Ziren/blob/6a9a8f27af5573394a4ee6965e16056d7e473a7d/crates/pcs/src/whir/zk.rs#L127-L193), [final-mix accounting](https://github.com/z0r0z/Ziren/blob/6a9a8f27af5573394a4ee6965e16056d7e473a7d/crates/pcs/src/whir/zk.rs#L1601-L1626).

`Tacit/PrivateGeometry.lean` adds **48 theorems** about dimensions, exact rational error comparisons, integer ceilings, query minimality, and perturbations. These are model and arithmetic statements. DKT26's coding theory, correspondence with the full Rust program, the real-log interpretation, Fiat–Shamir assumptions, and whole-transcript error composition remain external. No claim level is promoted to verified Rust execution or end-to-end cryptographic soundness.

## Source identity

This report uses Ziren `6a9a8f27af5573394a4ee6965e16056d7e473a7d`, whose Theorem 4.4 accounting was introduced in `16fd2fe734f8d172569ebe6baaa8df52258b671a`. It builds on the frozen current-parameter table from round three. This source identity is separate from Tacit's deployment pins and the still separate final-pin delivery task.

| Input | SHA256 |
|---|---|
| `crates/pcs/src/whir/zk.rs` | `759cb61f4b61fc840fbdb82ffe87e9fb7ab32c7a137f54cd2db071e6dd8b776f` |
| `crates/pcs/src/zk_mask.rs` | `eec3fb8b98796928a427adcaa296fa53400e44dc4aee8221e8e04f3b0c4d5023` |
| `crates/pcs/src/whir/sumcheck.rs` | `f61cf8409dc8d80fde58eec06b689ae3302b4dda867f2ffbe4d56f2f15cb5ed9` |
| DKT26 primary PDF | `76a387313adbbd8bc1dd74b5450a4c6efa5a2a61012ac54bd6feaa3954339c6f` |

The PDF hash is the same version recorded in `ROUND3_PARAMETERS.md`. The supplemental machine-readable list is `validation/round4-private-source-lock.json`; the first two Rust files are also checked against the prior current-parameter lock. Primary paper: [Dao, Kominers and Thaler, *Reed–Solomon Codes Beyond Johnson: Efficient Decoding and Smaller Cryptographic Proofs*](https://opencryptology.org/2026/2056.pdf).

## M3: dimensions, row codes and conservative charging

### What the message layout actually does

A stage has row width \(w=2^f\), per-row coefficient count

\[
K_s=\text{seeds}_s+\text{main}_s+\text{aux}_s,
\]

and row-domain size \(n_s=2^{\text{domainLog}_s}\). Coefficient \(q\) of row \(b\) lives at address \(qw+b\). The encoding functions perform a batched DFT with that width, padding each row to its row-domain size. A fold replaces each adjacent pair by \(x+r(y-x)\), then truncates to half the cell count. Its two inputs at coefficient index \(q\) are columns \(2b\) and \(2b+1\) of the same coefficient. The number of coefficients per surviving row remains \(K_s\). [Layout and encoding](https://github.com/z0r0z/Ziren/blob/6a9a8f27af5573394a4ee6965e16056d7e473a7d/crates/pcs/src/whir/zk.rs#L127-L193), [batched DFT](https://github.com/z0r0z/Ziren/blob/6a9a8f27af5573394a4ee6965e16056d7e473a7d/crates/pcs/src/whir/zk.rs#L443-L479), [actual sumcheck folder](https://github.com/z0r0z/Ziren/blob/6a9a8f27af5573394a4ee6965e16056d7e473a7d/crates/pcs/src/whir/sumcheck.rs#L116-L159).

After \(j\) binary folds, the remaining width is \(w_j=2^{f-j}\). The total dimensions are therefore

\[
K_j=K_sw_j,\qquad n_j=n_sw_j,\qquad K_j/n_j=K_s/n_s.
\]

The generic address, pairing, halving, final-width and cross-product theorems check this algebra. `source_fold_dimensions` then matches all sixteen pinned source terms to these counts. The actual row code continues to have \(K_s\) coefficients on \(n_s\) evaluation points. The source's flattened counts are a charging convention with the same rate. Keeping \(K_s\) while using \(n_sw_j\), as the old calculator did, reduces the rate by \(w_j\). It is not the actual row-code geometry or the consistent total-cell geometry. [Source fold sizing and charging](https://github.com/z0r0z/Ziren/blob/6a9a8f27af5573394a4ee6965e16056d7e473a7d/crates/pcs/src/whir/zk.rs#L1631-L1758).

The constructor recurrence derives the following values, including seeds and auxiliary carry. Rates and query counts in this recurrence are the frozen resolver outputs; the module does not verify the complete resolver program.

| Stage | Width | Seeds | Main | Auxiliary | Row K | Row n | Queries |
|---|---:|---:|---:|---:|---:|---:|---:|
| 0 | 16 | 48 | 131072 | 1034 | 132154 | 8388608 | 47 |
| 1 | 16 | 30 | 8192 | 70 | 8292 | 4194304 | 29 |
| 2 | 16 | 24 | 512 | 9 | 545 | 1048576 | 23 |
| 3 | 16 | 22 | 32 | 5 | 59 | 262144 | 21 |

The source-directed adapter executes the source stage constructor and the source `fold_low_bits` helper. It checks all four stage tuples and sixteen actual helper output lengths. The main sumcheck folder has the same locked adjacent-index update and truncation; that generic field/challenger function is reviewed but is not executed by this adapter. The adapter uses `i128` for callback arithmetic because its result concerns lengths, not extension-field arithmetic. [Stage construction](https://github.com/z0r0z/Ziren/blob/6a9a8f27af5573394a4ee6965e16056d7e473a7d/crates/pcs/src/whir/zk.rs#L216-L268), [fold helper](https://github.com/z0r0z/Ziren/blob/6a9a8f27af5573394a4ee6965e16056d7e473a7d/crates/pcs/src/whir/zk.rs#L356-L365).

### How Theorem 4.4 is used

Theorem 4.4 takes scalar polynomial coefficient count \(K\), degree \(D=K-1\), and a prescribed set of \(n\) distinct evaluation points. Its \(\rho_-\) is \(D/n\), distinct from the query's coefficient-count rate \(K/n\). For radius parameter one, \(\eta_0=\sqrt{D/n}/2\); the theorem multiplicity is still clamped to three. Thus

\[
A=\left\lceil\tfrac32\sqrt{Dn}\right\rceil,\quad
B=\left\lceil\tfrac72\sqrt{n/D}\right\rceil-1,\quad
H=\left\lceil\frac{49n}{12D}\right\rceil-1.
\]

With \(\Psi=1+(2D-1)(2B-1)+2\max(B-2D-1,0)\), the audited line expression is

\[
E_{\rm ord}=(2B-1)H+(n-D-1)B+
\frac{n-D}{A-D}(B+H\Psi).
\]

The declared list cap and full source charge are

\[
\Lambda=\min\left(B,\left\lfloor\frac{n(A-D)}{A^2-nD}\right\rfloor\right),
\qquad \epsilon=(E_{\rm ord}+3\Lambda)/Q,
\]

where the represented extension-field cardinality is \(Q=2130706433^5\). These are the same exact expressions used by the round-three certificates, independently recomputed with rational arithmetic by the round-four script. [Theorem 4.4, Eqs. 36–39](https://opencryptology.org/2026/2056.pdf#page=29), [Lemma 4.3, Eq. 33](https://opencryptology.org/2026/2056.pdf#page=28).

For the actual row code, Corollary 6.6 transfers the scalar line exceptional-count bound to arbitrary interleaving width. Corollary 6.7 composes binary folds under independent uniform challenges, preserving the full common agreement set. The row code and its interleaving use the same domain \(n_s\). They do not require a claim that flattening a batched DFT creates a scalar RS code on \(n_j\) points. The common-column interleaved code has the same relative minimum distance; the pairwise Johnson list bound is the applicable list-count interface. [Corollaries 6.6–6.7, PDF pages 38–39](https://opencryptology.org/2026/2056.pdf#page=38).

For every one of the sixteen source/row pairs, Lean checks:

- The source exceptional-count rational is at least the direct row-code exceptional-count rational.
- The source and row list caps are equal. The four row caps are 8, 26, 51 and 79, with the pairwise Johnson fraction as the active branch.
- The source total \(E_{\rm ord}+3\Lambda\) is at least the direct row total, by exact cross multiplication.
- The normalized row agreement threshold is no larger than the normalized source threshold, and the latter remains within the common query radius \(\tfrac32\sqrt{K_s/n_s}\), including its integer ceiling.

| Stage | Direct row charge, computed bits | Smallest source fold charge in stage, computed bits |
|---|---:|---:|
| 0 | 120.659120905 | 117.659111877 |
| 1 | 118.685454861 | 115.685305905 |
| 2 | 118.766836515 | 115.766721587 |
| 3 | 119.544117173 | 116.562727250 |

A smaller bit value means a larger, more conservative charged error. The sixteen exact comparisons establish the present finite bridge. They do not establish a general monotonicity theorem for all parameter choices, and they do not formalize the cited coding-theory results or the protocol analysis that allocates the three list terms. The source private-fold minimum remains approximately **115.685305905** raw bits. The old calculator's smaller rate and different minimum belong to the earlier inconsistent input convention.

### Final mix: 59 is the actual count; 58 is conservative here

The final stage begins with \(16\cdot59=944\) message cells. Four row folds leave 59 coefficients. The mask row is allocated with the next stage's full coefficient count, and the disclosed vector combines the complete mask row with the folded message. Both operands therefore have 59 entries. [Final fold, mask allocation and disclosure](https://github.com/z0r0z/Ziren/blob/6a9a8f27af5573394a4ee6965e16056d7e473a7d/crates/pcs/src/whir/zk.rs#L935-L1008).

The source's `final_mix_bits` constructs a rate from `coefficients()-1`, so its DKT helper receives K58 and uses D57. The true row geometry gives K59 and D58. [Source final-mix convention](https://github.com/z0r0z/Ziren/blob/6a9a8f27af5573394a4ee6965e16056d7e473a7d/crates/pcs/src/whir/zk.rs#L1601-L1610).

| Expression | K | D | A | List cap | Computed raw bits |
|---|---:|---:|---:|---:|---:|
| Current source | 58 | 57 | 5799 | 80 | 119.5195447399899184 |
| Actual final row | 59 | 58 | 5849 | 79 | 119.5441171729015144 |

After removing the shared positive field divisor, their exact full-error rationals are respectively \(88225064406373/1914\) and \(262425828026707/5791\). Conservatism follows from the kernel-checked integer comparison

\[
502283034843117198\le510911347977306043.
\]

Both exact line certificates pass 119 and fail 120. The actual K59 agreement threshold remains within the actual K59 query radius, as also checked for the last binary fold. This is a current-input conservatism result, not permission to reuse K58 for a changed schedule.

## M4: exact rate and query margin

Stage two has 24 seeds, 512 main coefficients, and nine auxiliary coefficients. The auxiliary count follows from the previous stage's 70 auxiliary plus 30 seed entries, two OOD pad entries, ceiling division by width 16, and two mask rows:

\[
2+\lceil(70+30+2)/16\rceil=2+7=9.
\]

Its 144 auxiliary cells are not a power of two, so the source's power-of-two escape does not add another row. Its true queried rate is therefore

\[
\rho=\frac{24+512+9}{2^{20}}=\frac{545}{1048576}.
\]

The fold-convention disagreement does not affect this per-row query rate. The source samples indices from the stage row domain. With 23 queries and radius parameter one, the raw expression is

\[
b=-23\log_2\!\left(\tfrac32\sqrt{545/1048576}\right).
\]

The Lean certificate clears the radical and denominator, proving

\[
(9\cdot545)^{23}\,2^{224}\le(4\cdot1048576)^{23}.
\]

It also rejects 113 bits. No floating-point premise enters either comparison. `narrow_query_four_decimal_bracket` checks larger integer powers for the two rational bit targets 1120095/10000 and 1120096/10000. Interpreting these comparisons through positive real powers and logarithms gives the stated four-decimal enclosure; that real-analysis bridge is explained here rather than formalized in Lean. The longer decimal expansion is computed with 100-digit Python `Decimal` arithmetic and is not claimed to have every digit kernel-certified. [Rate and query helper](https://github.com/z0r0z/Ziren/blob/6a9a8f27af5573394a4ee6965e16056d7e473a7d/crates/pcs/src/whir/zk.rs#L188-L192), [query formula](https://github.com/z0r0z/Ziren/blob/6a9a8f27af5573394a4ee6965e16056d7e473a7d/crates/pcs/src/whir/zk.rs#L1624-L1626).

The minimum query count is checked in two ways. At fixed K545, every natural q<23 fails 112. With the actual seed coupling, K(q)=q+522, every q<23 also fails, while q23 gives the current K545 term. This avoids treating a query removal as though its seed coefficient remained present.

### Rounding and off-by-one sensitivity

The printed value 112.010 is a three-decimal rounding of 112.009569657…, so its true margin is approximately **0.009569657 bits**. The table below consists of exact pass/fail comparisons; the decimals explain their sizes.

| Perturbation | K | n | Queries | Computed raw bits | Exact ≥112? |
|---|---:|---:|---:|---:|---|
| Current | 545 | 1048576 | 23 | 112.009569657 | Yes |
| One fewer coefficient | 544 | 1048576 | 23 | 112.040039809 | Yes |
| One extra coefficient | 546 | 1048576 | 23 | 111.979155363 | **No** |
| One fewer query, fixed K | 545 | 1048576 | 22 | 107.139588368 | **No** |
| One fewer query and seed | 544 | 1048576 | 22 | 107.168733730 | **No** |
| One additional query and seed | 546 | 1048576 | 24 | 116.847814292 | Yes |
| One fewer domain point | 545 | 1048575 | 23 | 112.009553835 | Yes |
| One more domain point | 545 | 1048577 | 23 | 112.009585480 | Yes |
| Conservative fractional-rate guard | 545.25 | 1048576 | 23 | 112.001960855 | Yes |

The neighboring domain sizes and fractional K are sensitivity inputs, not claims that the FFT uses those non-power-of-two domains or noninteger coefficient counts. The fractional guard means the exact comparison still passes if a future implementation supplies a rate no larger than 545.25/1048576. A separate proof would be needed to show an actual machine computation satisfies that guard.

Agreement rounding is also checked explicitly. The ceiling of the continuous source radius times n is 35859. Its discrete query charge is about 112.008904375 bits, still above 112; rounding up by one further coordinate to 35860 also passes. The adjacent values 35868 and 35869 straddle the threshold: the first passes and the second fails. The actual DKT row ceiling uses D544 and is only 35826, which the kernel proves is inside the K545 query radius. Thus the finite ceiling needed for the cited row-code theorem is covered conservatively.

The extracted Rust query helper on Rust 1.100.1 reports `112.00956965727408488`; its rate reconstructed as K in the adapter reports `545.00000000000000000`. This observed result agrees with the independent arithmetic well within the script's 1e-10-bit comparison tolerance. It is executable conformance evidence for this run, **not a proof of all IEEE/libm implementations or compiler behavior**. Printing fewer decimal places does not change the exact certificate. A miscounted additional coefficient would change it, which is why the source-derived seed/main/auxiliary accounting is essential.

## Reproduction and remaining boundaries

From the Lean project directory:

```sh
lake build Tacit.PrivateGeometry
python3 scripts/private_geometry.py
```

The script fetches three source files at the immutable Ziren commit and checks their hashes. `--source-dir PATH` can instead use a checkout or a directory containing the source basenames. Ordinary runs compare all outputs with the reviewed fixtures; `--write` is only for deliberate regeneration after source review. The fixture records Rust 1.100.1. The checked artifacts are:

- `validation/round4-private-geometry.json`: full stages, sixteen rational comparisons, final mix, query values and sensitivities.
- `validation/round4-private-source.rs` and `round4-private-fragments.json`: the eleven compiled source fragments and the geometry driver.
- `validation/round4-private-source-lock.json`: the supplemental Rust and paper identity list.
- `validation/round4-private-axioms.txt` and `round4-private-theorems.json`: the 48-theorem individual audit; logical dependencies are only `Quot.sound` and `propext`, with zero custom axioms.
- `round4-private-map.json`: an exact English statement and pinned source/paper link for every theorem.
- `validation/round4-private-validation.log`: retained ordinary reproduction and module-build output.

The remaining interfaces are precise: the batched DFT and field implementation must realize the reviewed row-code semantics; the protocol's accepted transcript must satisfy the code-agreement premises; interleaved list/MCA statements and Corollaries 6.6/6.7 must apply with their common-agreement and challenge-distribution conditions; the protocol analysis must justify the allocation and combination of its error terms; and any claim about machine logarithms must supply a machine-arithmetic argument. These are external obligations, not Lean axioms. The module establishes the discrete geometry and finite arithmetic needed by that conditional argument.
