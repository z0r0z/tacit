# TacitPrivacy: machine-checked hiding lemmas for Starfish proofs, in an idealised model M

A self-contained Lean 4 package (Lean `v4.19.0`, Mathlib `v4.19.0`). Nothing else in this repository
depends on it, and it changes nothing that is built, deployed or pinned elsewhere.

**Read this first.** The package proves one kind of statement. In an idealised model M (defined in
section 3), the field elements that a Starfish spend proof and a Starfish block-wrap proof publish
have a probability distribution that does not depend on the secret witness, as long as a list of
explicit side conditions holds. Every side condition is either checked against constants read from the
Rust sources, or listed as an assumption. This is a theorem about a **model** of the proofs. It is not
a theorem about the Rust code, it says nothing about soundness (that a false statement cannot be
proven), and it covers only part of what the proofs publish. Section 6 lists what is not covered:
read it before quoting anything from this package.

Wording used throughout: "hides the witness in the model M" means exactly "the law of the published
field elements, in the model M, is equal to the law of a simulator that is given public data only".

Contents: 1 What is proved | 2 The statements in detail | 3 The model M | 4 Status tables (spend,
wrap, can the hypotheses be met) | 5 How the Lean model is tied to the Rust code | 6 NOT COVERED |
7 Negative controls | 8 Build and check | 9 Files | 10 How to try to break it

---

## 1. What is proved, in plain words

The package models the field elements that the two proofs publish as groups of the shape

    published group  =  offset  +  L(pad)

(That the real provers publish groups of this shape, in an order that satisfies the ordering condition
below, is assumption M7 of section 3: it is argued from the code and tested on small instances, not
proved here. The randomizer / FRI part of the spend proof is not modelled in this way at all, see row
S6.) In this shape:

* `pad` is fresh blinding randomness that the prover draws for this group only (mask coefficients,
  random rows, seeds, blinds). In the model M it is uniform and independent.
* `offset` is everything else. It carries the witness, and it may depend (even nonlinearly) on the
  pads of groups published *earlier*.
* `L` is an additive map from the pad to the group. If `L` is **onto** (every possible group value is
  produced by the same number of pads), then `published group` is exactly uniform, whatever the
  offset is. A uniform value tells nothing about the witness (in the model M).

The package does three things with this idea:

1. **Counting core** (`Uniform.lean`, `Stages.lean`): the images of uniform distributions under onto
   additive maps are uniform, for any constant offset and for offsets that depend on earlier
   randomness; plus the "coset" form for offsets known only modulo the range of `L`.
2. **Onto-ness at the real sizes**, family by family: for the spend proof (masked polynomial
   evaluations, `MaskedEval.lean`, `Spend.lean`, `SpendReal.lean`), and for the wrap proof (column
   openings against random rows, skip message, zerocheck / jagged / GKR round messages, GKR layer
   values, GKR virtual leaves, stripe blinds, WHIR seeds: `WrapFamilies.lean`, `Wrap.lean`). The
   sizes are constants **generated from the Rust sources** (section 5): change a constant in the code
   and either `scripts/bind_constants.py --check` fails or the Lean build does.
3. **Composition** (`Pads.lean`): any number of such groups, ordered so that each group's offset reads
   only earlier pads, is jointly exactly uniform (`ordered_pads_uniform`).

And for each hypothesis there is a **negative control** (section 7): a Lean proof that when the
hypothesis fails (one more revealed point than mask coefficients, a zero challenge, a rank-deficient
matrix, one seed too few, a cyclic dependence between groups) the published values *do* depend on the
witness. So each counting hypothesis is necessary (dropping it makes the statement false), and the
instantiation lemmas of `Budget.lean` show that the counting hypotheses hold at the real parameters.

Conversely, the hypotheses can be met, so the theorems are not empty (section 4.3). `Satisfiable.lean`
builds, at the real sizes and for every finite field that is large enough, one complete set of data that
satisfies every side condition of the spend theorem at once (distinct nodes, good out-of-domain points,
nonzero vanishing values that are genuine values of the vanishing polynomials, a balancing constant, and a
last quotient chunk that makes the quotient identity true for any circuit function), and
`SatisfiableWrap.lean` does the same, one by one, for the side conditions of the wrap families. This does
**not** show that the real proofs meet those side conditions; what is not proved is listed in section 4.3
and section 6, item 16.

### Headline theorems

All are in `namespace TacitPrivacy` (the families of `Wrap.lean` and the wrap lemmas of
`SatisfiableWrap.lean` in `TacitPrivacy.Wrap`). `AXIOMS.md` lists the axioms of each of them: only
`propext`, `Classical.choice`, `Quot.sound`.

| Theorem | File | In words (always: in the model M) |
|---|---|---|
| `map_unif_affine`, `map_unif_of_surjective_addHom` | `Uniform.lean` | An onto additive map sends a uniform pad to a uniform value, for every constant offset. |
| `bind_fresh_pad`, `stage_uniform`, `stage_out` | `Uniform.lean`, `Stages.lean` | A fresh pad added to an offset that depends on earlier randomness gives a uniform value that is independent of that earlier randomness. |
| `stage_coset`, `bind_coset_pad`, `map_unif_coset` | `Uniform.lean`, `Stages.lean` | If the offset is determined only modulo the range of the pad map by data revealed earlier, the law depends on the witness only through that public function. |
| `maskMap_surjective`, `masked_column_uniform`, `masked_columns_uniform` | `MaskedEval.lean` | For `P = P0 + Z*R` with `R` a polynomial with `N` uniform coefficients: the values of `P` at distinct base-field nodes (where `Z` is nonzero) and at extension-field points are jointly uniform, for every `P0`, provided the number of revealed base-field functionals is at most `N`. Independent columns give independent uniform values. |
| `opening_layer_hides` | `Spend.lean` | The spend proof's opening layer (trace columns, random trace columns, quotient chunks, random chunk columns, at the queried nodes and the out-of-domain points) has a law equal to a simulator's, which uses public data only. The last quotient chunk is computed by a public formula (`last_chunk_formula`). |
| `spend_opening_layer_hides_real` | `SpendReal.lean` | The same at the real sizes (254 real and 5 random trace columns, 8 quotient chunks, mask length 128, 32 queries, ...), every size taken from `Params.lean`. |
| `spend_opening_layer_witness_independent` | `SpendReal.lean` | Two witnesses that satisfy the quotient identity for the same public data give the same law. |
| `fri_stage_hides` | `SpendReal.lean` | **Abstract reduction only** for the randomizer / FRI part of the spend proof. Its key hypothesis is exactly the part that is not proved (section 4, row S6). |
| `trace_code_budget_ok`, `quot_code_budget_ok`, `rand_code_budget_ok`, `trace_count_ok`, `quot_count_ok`, `our_trace_count_le_code_budget`, `our_quot_count_le_code_budget` | `Budget.lean` | At the real parameters, the code's own budget check (84, 74, 74 against a mask length of 128) passes, and our count of revealed functionals per column (74 for the trace, 37 for a quotient chunk) is at most the code's budget. For any parameters: whenever the code's check passes, our count is within the mask length. |
| `ordered_pads_uniform`, `ordered_pads_witness_independent`, `derived_values_same` | `Pads.lean` | Any ordered system of pad groups, each with an onto pad map and an offset that reads only earlier pads, is jointly uniform; so two witnesses give the same law, and so does anything computed from the published values. |
| `column_opening_uniform` | `Wrap.lean` | A column's `COLUMN_EVALUATIONS * EXT_DEG = 10` revealed base coordinates are uniform against its 10 random-row cells, when the weight matrix has full rank. |
| `skip_message_uniform`, `zerocheck_round_uniform`, `jagged_round_uniform`, `gkr_round_uniform` | `Wrap.lean` | A round message of `c*g + a` form with `g` a uniform mask vector (60, 4, 2, 5 free coefficients) is uniform when the challenge scale `c` is nonzero. |
| `gkr_layer_uniform` | `Wrap.lean` | The four masked GKR layer values (numerator and denominator at the two children, each a true value plus `Z` times a combination of two mask cells) are jointly uniform when `Z` (computed from the last-bound challenge `r` as `r(1-r)`) is nonzero. |
| `virtual_leaves_uniform`, `virtual_leaf_hides`, `virtual_leaf_fourth` | `Wrap.lean`, `WrapFamilies.lean` | The three free values of the GKR top layer (two denominators and one numerator) are jointly uniform on nonzero x nonzero x field, for any real fraction sums with nonzero denominators, conditioned on the verifier accepting (zero masks are refused); the fourth value is fixed by the public balance relation. |
| `stripe_blind_uniform` | `Wrap.lean` | Each stripe blind (one extension-field cell) makes its stripe value uniform. |
| `seed_answers_uniform` | `Wrap.lean` | A hiding oracle row is `seeds(X) + X^T * message(X)` with `queries + 1` seeds: the answers at at most `queries` distinct opened points are uniform. |
| `whir_chain_hides` | `Wrap.lean` | The chain of WHIR stages (and any ordered system of groups) reveals the same law for every witness, **given** that each stage's joint linear map is onto (a hypothesis). |
| `pencil_singular_card_le`, `stage_bad_challenges_le` | `JointRank.lean` | For a stage whose joint map has the block form `[[A, B], [ε E, L + ε D]]` (four `k x k` blocks over a finite field) with `A` and `L` invertible, the map is onto for all but at most `2k` values of the challenge `ε`. The general fact: a matrix pencil `M0 + ε M1` with `det M0 ≠ 0` is singular for at most `n` values of `ε` (`n` the size). |
| `whir_chain_hides_at_good_challenges` | `JointRank.lean` | A chain of such stages, each at a challenge for which its map is onto, reveals the same law for every witness. |
| `stage_without_L_leaks` | `JointRank.lean` | Control: with the whole lower block row zero (`L = 0` and no `ε` terms) the stage map is not onto and two offsets give different laws. |
| `column_rank_deficient_leaks`, `column_extra_opening_leaks`, `zero_challenge_leaks`, `layer_zero_leaks`, `too_few_seeds_leaks`, `ordering_condition_needed` | `Wrap.lean` | Negative controls for the wrap (section 7). |
| `exists_offsets_distinguishable`, `not_surjective_of_over_budget`, `over_budget_distinguishable` | `NegativeControls.lean` | Negative controls for the spend side: a non-onto reveal map gives two witnesses with different laws; more revealed points than mask coefficients is never onto. |
| `exists_last_chunk`, `hAIR_satisfiable` | `Satisfiable.lean` | The quotient identity `hAIR` can be met: for every circuit function, trace witness, balancing constants with a nonzero last entry, and first seven quotient chunks (which may depend on all earlier randomness), a last chunk exists that makes it true. |
| `aeval_surjective_of_not_mem_range`, `exists_avoiding`, `exists_goodPts` | `Satisfiable.lean` | `GoodPts` can be met: in an extension of prime degree every element outside the base field generates it, and `m` good out-of-domain points, also avoiding any given finite set `B`, exist as soon as the extension field has at least `\|F\| + [E:F] * m + \|B\|` elements. |
| `cosetVanish_ne_zero`, `exists_nodes`, `spend_hypotheses_satisfiable` | `Satisfiable.lean` | All side conditions of `spend_opening_layer_hides_real` hold at once at the real sizes, for every finite field with at least `32 + 8 * 128 = 1056` elements and every degree-5 extension: 64 distinct trace nodes and 32 distinct quotient nodes, good out-of-domain points, the genuine nonzero values of `X^128 - 1` and `(X/s)^128 - 1` at them, a balancing constant, and a quotient identity that can be met. An `example` in the file feeds these data into `spend_opening_layer_hides_real`. |
| `column_weight_matrix_exists`, `skip_scale_ne_zero`, `scale_bad_challenges_le_one`, `skip_message_uniform_of_challenge`, `layer_Z_ne_zero_iff`, `layer_bad_challenges_le_two`, `exists_layer_challenge`, `gkr_layer_uniform_of_challenge`, `exists_injective_points`, `exists_good_stage_challenge`, `exists_good_stage_challenges` | `SatisfiableWrap.lean` | The side conditions of the wrap theorems can be met: a full-rank 10 x 10 matrix exists (existence only); the skip scale `rho * 2^k` vanishes for at most one `rho` (when `2 != 0` in the field) and `Z = r (1 - r)` for at most two values of `r`; distinct opened points exist when the domain is large enough; a WHIR stage with invertible `A` and `L` has a good challenge as soon as the field has more than `2k` elements. |
| `wrap_modulus_eq_spend_prime`, `koalabear_prime_prime`, `two_ne_zero_of_charP`, `two_ne_zero_of_zmod_algebra`, `skip_message_uniform_real`, `scale_bad_challenges_le_one_real`, `koalabear_card_ge`, `spend_hypotheses_satisfiable_koalabear` | `KoalaBear.lean` | The prime that the scripts read from the pinned Plonky3 (spend) and from the pinned Ziren tree (wrap) is the same number, `2^31 - 2^24 + 1 = 2130706433`, and it is prime (kernel-checked); `2 != 0` in every field of that characteristic, so the skip theorem and its count of one bad challenge hold there with no hypothesis on `2`; `1056 <= p` is proved from the bound constant and the spend side conditions are satisfiable at the base field `ZMod KOALABEAR_PRIME`. |
| `minpoly_ne_of_pow_ne_one`, `goodPts_trace`, `goodPts_quot`, `ood_good_of_not_mem_bad`, `card_oodBad_le`, `ood_bad_real_size`, `ood_bad_card_lt_real`, `ood_bad_probability_le_real` | `OodPoints.lean` | Spend row S10 in the model M: `g ζ` is never conjugate to `ζ` when `g^[E:F] ≠ 1`; every `ζ` outside the base field gives `GoodPts` for the trace points `(ζ, g ζ)` and the quotient point `ζ`; outside the explicit set `oodBad` every `ζ`-dependent hypothesis of `spend_opening_layer_hides_real` holds; `oodBad` has at most `|F| + 1280` elements, fewer than `|E| / 2^120` at `|F| = KOALABEAR_PRIME`, `[E:F] = EXT` (kernel-checked numerals), so a uniform `ζ` is excluded with probability at most `2^-120`. Not proved: that the real point is uniform and independent of the masks, that the prover opens at these points. |

## 2. The statements in detail

### 2.1 The distribution object

`unif X` is `PMF.uniformOfFintype X`: the uniform distribution on a finite nonempty type. "Law of the
revealed values" is `(unif Pads).map reveal`, where `reveal` is a function from all pads to what is
published. A statement `(unif Pads).map reveal_w = (unif Pads).map reveal_w'` is "same law for the two
witnesses `w`, `w'`", and `(unif Pads).map reveal_w = (unif Rev).map sim` with `sim` independent of `w`
is "a simulator reproduces the law".

### 2.2 The spend opening layer (`Spend.lean`, `SpendReal.lean`)

A committed column of the spend proof is `P = P0 + Z*R`: `P0` is the polynomial that carries the
witness (the trace column, or a quotient chunk), `Z` vanishes on the trace domain, and `R` has `N`
uniform coefficients (`N` is the mask length, `ROWS = 128`). Five extra random columns per matrix are
uniform polynomials. The last quotient chunk's mask is *not* free: it balances the others, which is
what the real prover does (`balancedLast`).

`opening_layer_hides` quantifies over everything it needs:

* the opened points: base-field nodes `x` (the queried points of the low-degree extension and the
  shifted points the quotient recombination needs) and extension-field points `ξ` (the out-of-domain
  points), with the *good points* conditions `GoodPts`/`OpenOK`: nodes distinct, each `ξ` generating
  the extension field over the base field (for a degree-5 extension: `ξ` is not in the base field),
  different `ξ` not Galois-conjugate (coprime minimal polynomials), no `ξ` equal to a node, and
  `#nodes + (#ξ)*[E:F] ≤ N`;
* the vanishing-polynomial values at those points (all nonzero), the balancing constants `c` (the last
  one nonzero) and the public recombination function `Φ`;
* the witness as arbitrary offset functions `aT`, `aQ`, `aR` (the unmasked trace values and the unmasked
  quotient chunks, which may depend on all earlier randomness);
* the **quotient identity** `hAIR`: for every choice of the earlier randomness, the true chunks
  recombine to `Φ` of the revealed trace values. This is the algebraic fact that makes the proof
  verify. `Φ` is the circuit's constraint-evaluation function and must be a function of public data
  only (the revealed trace values, the fixed columns and the public inputs). That the real circuit
  and prover satisfy `hAIR` with such a `Φ` is part of M7; if `Φ` were allowed to depend on the
  witness, the simulator would depend on it too.

The conclusion is an equality of laws: the real experiment (all masks uniform, reveal what the proof
reveals) equals a simulator whose output map `simOut` mentions only the public data `zvQ`, `c` and
`Φ`. Because the right-hand side contains no witness, the equality says the revealed field elements
carry no witness information in the model M.

*What was deliberately made stronger than needed:* the modelled "revealed set" is chosen to be a
**superset** of what the real proof opens: it contains the trace values at the shifted nodes that the
quotient recombination needs (the proof's own openings are the queried rows). Equality of laws for the
superset implies equality of laws for any function of it. That the superset really contains
everything the proof opens is part of M7.

### 2.3 Ordered pad systems (`Pads.lean`)

A `Blk` is a block of the proof: a finite additive group `V` of pad cells, a finite group `W` of
published values and an **onto** additive map `L : V →+ W`. `ordered_pads_uniform` says: if block `i`
publishes `a i v + L_i (v i)` and `a i` reads only the pads of earlier blocks `j < i`, the whole
vector of published blocks is exactly uniform, for every such family `a`. The proof is an induction on
the number of blocks; the offset of a block may be an arbitrary function of the earlier pads, which is
what is needed for the GKR layer cells (a later message depends nonlinearly on an earlier layer
value). `ordering_condition_needed` shows the ordering condition cannot be dropped.

### 2.4 The wrap families (`WrapFamilies.lean`, `Wrap.lean`)

Each family's pad map is written down and proved onto under the side condition the verifier enforces:
a full-rank 10 x 10 random-row matrix (column openings), a nonzero scalar (skip, zerocheck, jagged and
GKR round messages), `Z ≠ 0` (GKR layers), the injective evaluation map of `q + 1` seeds into at most
`q` opened points (WHIR rows), a bijection `(u0, u1, p) ↦ (u0 d0, u1 d1, u0 (n0 + p d0))` on nonzero
`u0, u1` (virtual leaves). The counts that make these maps square are checked by `decide` against the
generated constants (`column_coordinates_eq_random_rows`: 10 = 10, `skip_cells_eq_free_coefficients`:
60 = 60, `virtual_cells_eq_free`: 3 = 4 - 1, `stage_masks_cover_fold_messages`: `1 + 2k ≤ 2(k+1)` at
the four production folds, ...).

## 3. The model M

M is the following list of assumptions. Each one is an idealisation; none is proved here.

* **M1 ideal commitments.** Merkle roots, salts and authentication paths reveal nothing beyond the
  values that are opened. (Hash commitments are only computationally hiding.)
* **M2 challenges.** The Fiat-Shamir challenges (out-of-domain points, batching and round
  challenges, query positions) are values chosen after the commitments and independent of the
  blinding randomness. The theorems are stated for *every fixed* challenge tuple that meets explicit
  non-degeneracy conditions, so they hold for any way of choosing the challenges that is independent
  of the masks. The probability that a random challenge is degenerate is **not** formalised.
* **M3 blinding randomness.** Every blinding cell is uniform over its field and independent of all
  other cells. (In the code it comes from a pseudo-random generator seeded by the platform; the
  generator and the platform source are not modelled.)
* **M4 what is published.** The published field elements are the listed openings, round messages and
  blinds; all other published values (Merkle paths, hash outputs, proof-of-work values, lengths) are
  either functions of these (see `derived_values_same`) or outside the model (section 6).
* **M5 sizes.** Sizes and counts are the ones the generator reads from the pinned sources (section 5).
* **M6 public data.** Public inputs, the circuit and fixed (key-derived) data are public and are not
  modelled as hidden.
* **M7 shape of the prover.** For the spend proof: the quotient identity `hAIR` holds for the real
  circuit, with a recombination function `Φ` that depends on public data only, and the real prover
  reveals a subset of the modelled set. For the wrap proof: the real
  prover's published values decompose into the modelled blocks, with every block's offset reading only
  earlier blocks' pads (the ordering condition) and with pads that do not overlap. These are the
  assumptions that bridge the Lean model and the Rust code; they are argued from code reading and
  tested numerically on small instances, **not proved**.

## 4. Status tables

Status words: **Lean** = proved in Lean in the model M, under the side conditions named in the row.
**Tested** = checked only by running the real prover or the real proofs (rank tests, statistical
scans); the tests are in separate testing reports, not in this package. **Argued** = a written
argument or code reading, no machine check. **Not covered** = nothing here.

### 4.1 Spend proof

| # | Item | Status | Where / side conditions |
|---|---|---|---|
| S1 | Trace columns (254 real, 5 random) at the queried nodes and at the two out-of-domain points | **Lean** | `opening_layer_hides`, `spend_opening_layer_hides_real`. Needs `GoodPts` (challenge points not degenerate), nonzero vanishing values at the nodes, `hAIR`. 74 revealed functionals per column against mask length 128 |
| S2 | Quotient chunks (8 chunks, the last one balanced) and their random columns | **Lean** | same theorems; the last chunk equals a public formula of the others and of the trace openings (`last_chunk_formula`); 37 functionals against 128 |
| S3 | Two witnesses, same public data, same law | **Lean** | `spend_opening_layer_witness_independent` |
| S4 | Mask budget at the real parameters, and its relation to the code's own check | **Lean** (by `decide`) | `Budget.lean`; constants generated from the Rust sources |
| S5 | The budget is tight in the model | **Lean** | `not_surjective_of_over_budget`, `over_budget_distinguishable`, concrete `ZMod 5` example |
| S6 | The randomizer, the batched FRI polynomial, the folding layers (7, 7 and 3 sibling values per query), the final constant | **Not proved.** Lean has only the abstract reduction `fri_stage_hides`. **Argued** and **Tested** elsewhere | In the code the first folding round reveals, per query, the 7 siblings of the queried node (arity 8): up to 32 x 8 = 256 values of one batched polynomial whose degree bound is 255 (`Budget.lean`: `layer0_nodes`, `fri_degree_bound`). So this part publishes essentially the whole batched polynomial. Its hiding is argued separately (the upstream construction relies on the randomizer polynomial and the random columns), not by the per-column mask budget. That the randomizer hides it, given everything revealed before, is the unproved hypothesis `hκ`. The upstream source carries its own note that this hiding is only statistical |
| S7 | Where the blinding randomness comes from | **Not covered** by Lean (M3) | code reading and tests elsewhere |
| S8 | Proof length and shape do not depend on the witness | **Not covered** by Lean | tested elsewhere |
| S9 | Merkle commitments, 4 salt elements per leaf, SHA-256, Fiat-Shamir | **Not covered** (M1, M2) | |
| S10 | Probability that the random challenge points are degenerate | **Lean** for the count in the model M (one random point `ζ`, uniform in `E` and independent of the masks, M2); the Rust-side facts below stay **Argued** | counting: ζ in the base field, or `gζ` Galois-conjugate to ζ, excludes fewer than `5p` of the `p^5` points (`p` the base prime), below `2^-120`. **Lean** (`OodPoints.lean`), for the points of the real shape (trace opened at `ζ` and `g ζ`, every quotient chunk at `ζ`; `g` the trace-domain generator, with `g ≠ 0` and `g^5 ≠ 1`, hypotheses of the theorems): `minpoly_ne_of_pow_ne_one` (`g ζ` is never a Galois conjugate of `ζ` when `g^[E:F] ≠ 1`: the conjugacy part excludes **no** value of `ζ`, sharper than the `5p` above), `goodPts_trace`, `goodPts_quot` (every `ζ` outside the base field gives `GoodPts` for those points, for every injective node map), `ood_good_of_not_mem_bad` (outside the explicit set `oodBad`, every `ζ`-dependent hypothesis of `spend_opening_layer_hides_real` holds, the nonzero vanishing values included), `card_oodBad_le` (`oodBad` has at most `|F| + (2 + 8) * 128 = |F| + 1280` elements), `ood_bad_real_size`, `ood_bad_card_lt_real`, `ood_bad_probability_le_real` (with `|F| = KOALABEAR_PRIME` and `[E:F] = EXT`: a uniform `ζ` is in `oodBad` with probability at most `2^-120`; the true figure is about `2^-124`). Open: that the real `ζ` is uniform in `E` and independent of the masks (M2, Fiat-Shamir); that the prover opens at exactly these points (read from `prover.rs`, **Argued**); that the trace-domain generator is as stated (`g^5 ≠ 1` is a hypothesis); the node-dependent hypotheses (vanishing values at the queried nodes, the balancing constants) do not depend on `ζ` and stay in section 4.3; a single total-variation statement joining this count to `spend_opening_layer_hides_real` is **not formalised** (each `ζ` outside `oodBad` is covered by that theorem; the step that turns the two into one bound on the distance between two laws is not machine-checked) |
| S11 | That the real circuit satisfies `hAIR` and that the real proof reveals a subset of the modelled set | **Argued**, partly **Tested** | M7 |
| S12 | Other public fields of a spend and the encrypted memo | **Not covered** | |

### 4.2 Block wrap proof (pinned fork revision, section 5)

| # | Family (what is published) | Cells vs revealed | Status | Lean / side conditions |
|---|---|---|---|---|
| W1 | Column openings at the two out-of-domain points | 10 random-row cells for 10 base coordinates (margin 0) | **Lean** given the rank condition; **Tested** at small size | `column_opening_uniform`; the 10 x 10 weight matrix has full rank (checked by the code, `zk.rs:242`, enforced per chip). Controls: `column_rank_deficient_leaks`, `column_extra_opening_leaks` |
| W2 | Zerocheck skip message | 60 mask coefficients for 60 free ones | **Lean** given a nonzero scale | `skip_message_uniform`; the code adds `ρ * 2^(hi variables)` times the mask coefficient and the verifier refuses `ρ = 0`. That the scale is then nonzero also needs `2 ≠ 0` in the field (`skip_scale_ne_zero`, `skip_message_uniform_of_challenge`): true in the real field, whose characteristic is odd; proved in Lean for every field of characteristic `KOALABEAR_PRIME`, a prime the script reads from the pinned sources (`two_ne_zero_of_charP`, `skip_message_uniform_real`); that the real challenge field has that characteristic (it is the quintic extension of KoalaBear) is a statement about the Rust types, pinned by fingerprints and not proved in Lean (section 6, item 16) |
| W3 | Zerocheck round messages | 4 free coefficients per variable | **Lean** given a nonzero scale | `zerocheck_round_uniform`; each round message is the unmasked message plus `ρ` times the mask's message; that the mask's free coefficients are independent uniform cells is read from the code (**Argued**) |
| W4 | Jagged reduction round messages | 2 per variable | **Lean** given a nonzero scale | `jagged_round_uniform`; the verifier refuses a zero mask challenge; the scale and the cell layout are read from the code (**Argued**) |
| W5 | GKR round messages | 5 per variable | **Lean** given a nonzero scale | `gkr_round_uniform`; the verifier refuses a zero mask challenge; the scale and the cell layout are read from the code (**Argued**) |
| W6 | GKR layer values | 4 cells for 4 values | **Lean** given `Z ≠ 0` | `gkr_layer_uniform`; the verifier refuses a last-bound challenge in `{0, 1}`. Control `layer_zero_leaks`. The dependence of later round messages on layer cells is nonlinear and is covered by the ordering condition (W12), not by this row |
| W7 | GKR output / virtual leaves | 3 mask cells for 4 values with 1 public relation | **Lean**, conditioned on acceptance | `virtual_leaf_hides`, `virtual_leaves_uniform`, `virtual_leaf_fourth`; the verifier refuses a zero top denominator. The unconditioned law differs from the conditioned one by at most the probability that a mask is zero (about `2/|E|`; not formalised) |
| W8 | Stripe blinds | 1 extension cell per stripe | **Lean** | `stripe_blind_uniform` |
| W9 | WHIR leaf rows (seeds) | `q + 1` seeds for at most `q` opened points | **Lean** for the opened rows; the extra seed's role for unopened leaves is **Argued** | `seed_answers_uniform`, `seeds_cover_queries`; control `too_few_seeds_leaks` |
| W10 | WHIR stage masks, mask-region cells, out-of-domain pads and sumcheck messages of later stages | per stage `1 + 2k` free values against `2(k+1)` mask cells (one to spare at the four production folds) | **Lean** for the composition, the counts, and the challenge-dependent part of the joint-rank condition (at most `2k` bad values of one challenge per stage); the rest of the joint-rank condition is a **hypothesis**, **Argued** | `whir_chain_hides`, `stage_masks_cover_fold_messages`, `stage_bad_challenges_le`, `whir_chain_hides_at_good_challenges`. Not formalised: that the real stage map has the block form `[[A, B], [ε E, L + ε D]]`, that `det L ≠ 0` (the written argument relies on a lemma of the paper the code cites for this construction, Chiesa-Fenzi-Weissenberg, ePrint 2026/391; the paper was not checked for this package), that `det A ≠ 0` (a Schwartz-Zippel event over the out-of-domain points, whose probability is not bounded here), and the stage-0 sumcheck masks of that paper |
| W11 | Derived values (copy of an opening, claims the verifier rebuilds from the mask layout) | none new | **Lean** that a public function of published values adds nothing; that the code's values are such functions is **Argued** | `derived_values_same` |
| W12 | Composition of all the families | | **Lean** | `ordered_pads_uniform`, `ordered_pads_witness_independent`; that the real prover satisfies the ordering condition and uses disjoint pads is **Argued** and **Tested** at small size |
| W13 | Budget checks inside the code (the rank check, the stage-budget assertion, the stage pad check) | | counts **Lean**; what the code enforces, and where, is **Argued** | the relevant source lines are pinned by fingerprints in `WrapParams.lean`; whether each check is made by the prover, the verifier or both is not established here |
| W14 | Hash commitments, Fiat-Shamir compilation, the random-oracle use of the hash, the random generator | | **Not covered** (M1-M3) | |
| W15 | The shape of a wrap (chip heights, stripes, query counts) does not depend on the block | | **Not covered**; **Argued** and **Tested** elsewhere | |
| W16 | That the deployed prover is built from the pinned source, with test hooks off | | **Not covered** | the deployed binary was not compared with this source |
| W17 | Statistical probes and rank tests on the real prover | | **Tested** elsewhere; not part of this package | all of them on small synthetic instances |

### 4.3 Can the hypotheses be met? (non-vacuity)

A theorem of the form "for all data that satisfy H, the law of the revealed values is X" would say
nothing if H could never hold. `Satisfiable.lean` (spend) and `SatisfiableWrap.lean` (wrap) prove that
each H can hold, at the real sizes. They are existence and counting statements about the **model**, not
statements about the real proofs. The last column says, row by row, what is **not proved** (section 6,
item 16 repeats it).

| Side condition (rows) | What Lean proves | NOT PROVED |
|---|---|---|
| Quotient identity `hAIR` (S1, S2) | `hAIR_satisfiable`, `exists_last_chunk`: for every circuit function `Φ`, trace witness, constants `c` with a nonzero last entry, nonzero vanishing values, and the first quotient chunks (7 of the 8 at the real size; they may depend on all earlier randomness), a last chunk exists that makes `hAIR` true: the one of `last_chunk_formula` | that the real circuit and prover satisfy `hAIR` with a `Φ` of public data (M7) |
| `GoodPts`: distinct nodes, every out-of-domain point generates the extension, no two are Galois-conjugate, none equals a node (S1, S2) | `exists_goodPts` (with `aeval_surjective_of_not_mem_range` and `exists_avoiding`): for any finite field `F`, any injective node map and any extension `E` of prime degree, `m` points exist that are `GoodPts` and avoid a given finite set `B`, whenever `\|F\| + [E:F] * m + \|B\| <= \|E\|` | that the real challenge points are good: Lean now counts the bad values for the model's points (S10, `goodPts_trace`, `goodPts_quot`, `card_oodBad_le`, `ood_bad_probability_le_real` in `OodPoints.lean`: at most `|F| + 1280` excluded, probability at most `2^-120` for a uniform point), but that the real challenge is uniform in `E` and independent of the masks, and that the real prover opens at exactly the modelled points, is not proved |
| Nonzero vanishing values `hzT1`, `hzT2`, `hzQ1`, `hzQ2` and last constant `hc` (S1, S2) | `spend_hypotheses_satisfiable`: for the vanishing polynomial `(y/s)^128 - 1` of a coset `s*H` of the order-128 subgroup (`s = 1` is the trace domain), nodes and points that avoid its at most 128 zeros exist, and the value is then nonzero there; `c` can have a nonzero last entry | that the real nodes, points and coset shifts avoid those zeros and are the values modelled (M7) |
| All spend side conditions together | `spend_hypotheses_satisfiable`: simultaneously, at the real sizes (64 trace nodes, 32 quotient nodes, 2 trace and 1 quotient out-of-domain points, 8 chunks, 254 columns, `ROWS = 128`; all read from `Params.lean`), for every finite field with at least `NUM_QUERIES + QUOTIENT_CHUNKS * ROWS = 1056` elements and every extension of degree `EXT = 5`. An `example` in the file feeds the produced data into `spend_opening_layer_hides_real`, so the hypotheses match | the real extension field is not constructed in Lean. The real base field is: the script reads the KoalaBear prime `2130706433` (`0x7f000001`) from the pinned Plonky3 revision, Lean proves it is prime and above 1056, and `spend_hypotheses_satisfiable_koalabear` is the theorem at the base field `ZMod KOALABEAR_PRIME`. That the Rust type `KoalaBear` is the integers modulo that prime is not proved in Lean |
| Full-rank weight matrix `hA` of `column_opening_uniform` (W1) | `column_weight_matrix_exists`: a matrix of that shape with rank 10 exists (the identity). **Existence only** | that the real 10 x 10 weight matrix (the base coordinates of the weight `eq(ζ, row)` and of the skip weight at `z*`, over the random rows; the fingerprints in `WrapParams.lean` pin the lines that build it) has full rank at the real challenges, and with what probability. The code's verifier rejects a transcript where its own rank check fails (read from the code, W1); that is not proved |
| Nonzero scale `hc` (W2-W5) | `skip_scale_ne_zero`, `scale_bad_challenges_le_one`, `skip_message_uniform_of_challenge`: with `2 != 0` in the field, the skip scale `rho * 2^k` is nonzero exactly when `rho != 0`, so at most one challenge value is bad; the skip theorem restated for the challenge `rho`. `koalabear_prime_prime`, `two_ne_zero_of_charP`, `skip_message_uniform_real`, `scale_bad_challenges_le_one_real` (`KoalaBear.lean`): the prime read from the pinned sources is prime, `2 != 0` in every field of that characteristic, and the two statements above hold there without any hypothesis on `2` | that each message's scale has this shape (code reading, W2-W5, **Argued**), and that the real challenge field has characteristic `KOALABEAR_PRIME`, i.e. that the Rust challenge type is an extension of KoalaBear (types pinned by fingerprints; not proved in Lean) |
| `Z != 0` (W6) | `layer_Z_ne_zero_iff`, `layer_bad_challenges_le_two`, `exists_layer_challenge`, `gkr_layer_uniform_of_challenge`: `r (1 - r) != 0` exactly when `r` is neither 0 nor 1: at most two bad values, a good one exists in any field with more than two elements; the layer theorem restated for the challenge `r` | that the code's `Z` is `r (1 - r)` for the challenge the verifier checks (code reading and fingerprints, **Argued**) |
| Distinct opened points of a hiding row `hx` (W9) | `exists_injective_points`: distinct points exist when the domain has enough elements. **Existence only** | that the real opened points are distinct |
| Onto stage map, the hypothesis `h` of `whir_chain_hides_at_good_challenges` (W10) | `exists_good_stage_challenge`, `exists_good_stage_challenges`: for block matrices with `A`, `L` invertible, a good challenge exists for each stage when the field has more than `2k` elements | that `A` and `L` of the real stage maps are invertible and that the real stage maps have the block form (W10, section 6, item 10) |
| The randomizer / FRI part (S6) | nothing | everything: the key hypothesis `hκ` of `fri_stage_hides` is the unproved statement itself, so no satisfiability claim is made for it |

## 5. How the Lean model is tied to the Rust code

There is no proof that the Rust code does what the Lean model says. The link is made of two checks:

1. **Constant binding.** `scripts/bind_constants.py` (spend) and `scripts/bind_wrap_constants.py`
   (wrap) read the numeric parameters the Lean statements use directly from the Rust sources and
   write them, each with its `file:line` citation, to `TacitPrivacy/Params.lean` and
   `TacitPrivacy/WrapParams.lean`. The theorems use these constants. `--check` regenerates the file
   in memory and fails if the file on disk differs. If a Rust constant changes, the check fails; if
   the regenerated file is committed, the Lean build fails when a count no longer fits.
2. **Structure fingerprints.** The same scripts record the sha256 prefix of source lines whose *shape*
   the model relies on (the nonzero-challenge checks, how a mask is added to a message, the layer-mask
   formula, the rank check, the seeds draw, the balanced last chunk, ...). If such a line moves or
   changes, `--check` fails: the model has to be re-read against the new code.

What is bound: the spend proof (this repository, `contracts/starfish/spend`, and the vendored and
pinned Plonky3 revision `0d803737b681774186cd283b1fd2d8e493655c82`) and the wrap proof (the public
Ziren fork, https://github.com/z0r0z/Ziren, tag `starfish-beta`, pinned revision
`9dad0989406fb25943e8ffd2945a7abc8e5b321f`). The wrap sources are read with `git show REV:path` from a
checkout that contains that revision, so the checkout's own working tree does not matter.
`bind_wrap_constants.py` needs `--ziren DIR` or `$ZIREN_DIR`: a checkout of that public fork that
contains the pinned revision. A shallow fetch of the one revision is enough:

    git init ziren-pin && cd ziren-pin
    git remote add origin https://github.com/z0r0z/Ziren.git
    git fetch --depth 1 origin 9dad0989406fb25943e8ffd2945a7abc8e5b321f
    export ZIREN_DIR="$PWD"

The scripts themselves make no network access; the fetch is a separate step. Without `ZIREN_DIR`,
`scripts/check_clean.sh` prints "NOT CHECKED" for the wrap constants instead of passing silently.

The prime of the base field is read the same way: `KOALABEAR_PRIME` from the pinned Plonky3
(`koala-bear/src/koala_bear.rs`, the base field `F = KoalaBear` of the spend proof) and `KB31_MODULUS` from the
pinned Ziren tree (the C++ header of its KoalaBear type, which states the modulus in words and as a hex literal;
the wrap's Rust field type is the external crate `p3_koala_bear`, which is not part of that tree, so what is pinned
for the wrap is the import line and the modulus statement of the tree). `KoalaBear.lean` checks that the two
numbers are equal.

What this does **not** establish: that the code computes the quantities the model calls offsets and
pads, that its published values decompose into the modelled blocks, and that nothing else is published.

## 6. NOT COVERED

Nothing below is addressed by any theorem here. Several are exactly the places where a real attack
on a deployed system would look.

1. **The Rust code itself.** It is bridged only by constant binding, source-line fingerprints and
   tests (section 5).
2. **Soundness.** Nothing says that a false statement cannot be proven.
3. **Computational hiding of the hash commitments, Fiat-Shamir, and the random-oracle use of the
   hash** (SHA-256 for the spend proof's salted Merkle tree, Poseidon2 for the wrap): modelled as
   ideal (M1, M2). Unopened salted leaves and their entropy are not analysed.
4. **The random generator**: that blinding randomness is uniform and independent (M3), the quality
   of the platform generator, and any side channel that could leak it.
5. **Side channels, timing, proof length, network and traffic metadata.**
6. **The memo encryption and key derivation**, and every other public field of a spend.
7. **The anonymity set**: who else could have produced a spend.
8. **The prover.** A wallet that makes a spend proof, and the leader or prover that wraps blocks,
   know the witness (or what a spend reveals to them). These statements concern what the *published
   proof* reveals to everyone who watches the chain, not what the block builder learns.
9. **The FRI query phase** of the spend proof (randomizer, batched polynomial, folding layers): only
   an abstract reduction is proved (row S6).
10. **The probability that random challenges are degenerate** (the wrap's nonzero-challenge
    and rank conditions; for the spend proof, S10 is counted in the model M by `OodPoints.lean`, which leaves
    open that the real challenge is uniform and independent of the masks and that the real opening points
    are the modelled ones), and, for the WHIR joint-rank condition, everything except the one-challenge
    count of `JointRank.lean`: that the real stage maps have the assumed block form, `det L ≠ 0`,
    `det A ≠ 0` and its probability, and the stage-0 sumcheck masks of the paper the code cites for this
    construction (ePrint 2026/391).
11. **That the real prover has the modelled shape** (M7): the quotient identity for the real circuit,
    the ordering condition, pad disjointness, and that no published value was left out of the model.
12. **Post-quantum security, grinding / proof-of-work, and the compilation of the interactive
    protocol into the non-interactive one.**
13. **Public (key-derived) data** is not modelled as hidden.
14. **Size scaling**: the per-block statements are exact at the real per-block sizes and the
    composition is for any number of blocks, but that the real wrap at its full size has exactly
    these blocks has only been tested on small instances.
15. **The deployed system**: whether the binaries and the wasm that run in production are built from
    the sources whose constants are bound here.
16. **That the real proofs meet the side conditions the theorems need.** Section 4.3 and the files
    `Satisfiable.lean` and `SatisfiableWrap.lean` show that the side conditions of the spend theorem can
    be met together, and those of each wrap family on its own, so the theorems are not empty. That is
    existence and counting inside the model. NOT PROVED, in plain words:
    * that the real `10 x 10` weight matrix of a column has full rank at the real challenges (Lean has
      only: a full-rank matrix of that size exists; the code's verifier rejects a transcript whose rank
      check fails, which is read from the code, not proved);
    * that the real out-of-domain points are good (not in the base field, no two conjugate): Lean has:
      good points exist (every field with at least 1056 elements, every degree-5 extension) and, in the
      model M, the count of the bad ones for the points `(ζ, g ζ)` and `ζ` (S10, `OodPoints.lean`:
      at most `|F| + 1280`, probability at most `2^-120` for a uniform `ζ`); NOT PROVED: that the real
      challenge is uniform in the extension field and independent of the masks, and that the real prover
      opens at exactly these points;
    * that the real nodes, coset shifts and out-of-domain points avoid the zeros of the vanishing
      polynomials, and that the real balancing constants are the ones modelled (Lean has: such data exist,
      and the vanishing values are then genuine and nonzero);
    * that the real circuit satisfies the quotient identity with a recombination function of public data
      (M7; Lean has: for every such function a last quotient chunk making it true exists);
    * that the real challenge field has characteristic `KOALABEAR_PRIME` (needed for `2 != 0`, hence for
      the skip scale `rho * 2^k` to vanish only at `rho = 0`; the verifier's check `rho != 0` alone does not
      give it). Lean has: the scripts read the prime `2130706433` from the pinned sources, it is prime, and
      `2 != 0` in every field of that characteristic (`two_ne_zero_of_charP`). What stays unproved: that the
      Rust challenge type is an extension field of KoalaBear (the type names are pinned by fingerprints);
    * that `A` and `L` of the real WHIR stage maps are invertible (Lean has: given that, a good challenge
      exists when the field has more than `2k` elements);
    * that the real opened points of a hiding row are distinct.

## 7. Negative controls

Each positive theorem has a hypothesis the proof needs, and each is shown necessary by a Lean proof
that, without it, two witnesses give different laws:

| Hypothesis | Control | File |
|---|---|---|
| number of revealed points within the mask length | `not_surjective_of_over_budget`, `over_budget_distinguishable`; a concrete `ZMod 5` example (two revealed nodes hide, three do not) | `NegativeControls.lean` |
| reveal map onto | `exists_offsets_distinguishable` | `NegativeControls.lean` |
| random-row matrix of full rank | `column_rank_deficient_leaks` | `Wrap.lean` |
| not one coordinate more than random-row cells | `column_extra_opening_leaks` | `Wrap.lean` |
| nonzero challenge scale | `zero_challenge_leaks` | `Wrap.lean` |
| `Z ≠ 0` | `layer_zero_leaks` | `Wrap.lean` |
| at least as many seeds as opened points | `too_few_seeds_leaks` | `Wrap.lean` |
| ordering condition (no cycle between blocks) | `ordering_condition_needed` | `Wrap.lean` |

## 8. Build and check

```
cd contracts/starfish/fv/privacy
lake build                                  # needs Lean v4.19.0 and the Mathlib v4.19.0 cache
bash scripts/check_clean.sh                 # hygiene gate, see below
python3 scripts/bind_constants.py --check   # spend constants against the Rust sources
export ZIREN_DIR=<checkout of the public Ziren fork at the pinned revision, see section 5>
python3 scripts/bind_wrap_constants.py --ziren "$ZIREN_DIR" --check
```

`scripts/check_clean.sh` fails unless: no `sorry`, `sorryAx`, `axiom`, `native_decide`, `unsafe`,
`implemented_by`, `extern`, `opaque`, `csimp` or `ofReduceBool` appears in the Lean sources (the scan
strips comments and strings first); the constants match the sources (when the sources are available);
`lake build` is clean; `#print axioms` of every headline theorem (`TacitPrivacy/Headline.lean`) and
of every declaration of the package (`scripts/Axioms.lean`) lists only `propext`, `Classical.choice`
and `Quot.sound`; and `AXIOMS.md` equals the current output. `--write-axioms` rewrites `AXIOMS.md`,
`--no-build` runs only the source scan, `--skip-bind` skips the constant checks on a machine that has
the Lean toolchain but not the Rust sources.

Numeric facts about the bound constants are proved by `decide` (kernel evaluation), `omega` or `simp`;
there is no `native_decide`.

## 9. Files

| File | Content |
|---|---|
| `TacitPrivacy/Uniform.lean` | counting core: images of uniform laws under onto additive maps, fresh pads, cosets, products |
| `TacitPrivacy/MaskedEval.lean` | masked polynomial evaluations are uniform (Lagrange and a hand-built Chinese-remainder step for the extension points) |
| `TacitPrivacy/NegativeControls.lean` | over-budget and non-onto controls |
| `TacitPrivacy/Stages.lean` | staged randomness, coset form, the balanced last quotient chunk |
| `TacitPrivacy/Params.lean` | **generated**: spend constants and fingerprints, with citations |
| `TacitPrivacy/Budget.lean` | the mask budget at the real parameters |
| `TacitPrivacy/Spend.lean` | the spend opening layer, general sizes |
| `TacitPrivacy/SpendReal.lean` | the same at the real sizes; the abstract FRI stage |
| `TacitPrivacy/Pads.lean` | ordered pad systems (composition) |
| `TacitPrivacy/WrapParams.lean` | **generated**: wrap constants and fingerprints, with citations |
| `TacitPrivacy/WrapFamilies.lean` | the pad maps of the wrap families and their onto-ness |
| `TacitPrivacy/Wrap.lean` | the families at the real sizes, counts, controls |
| `TacitPrivacy/JointRank.lean` | the challenge-dependent part of the WHIR joint-rank condition |
| `TacitPrivacy/Satisfiable.lean` | the side conditions of the spend theorem can all be met at the real sizes (non-vacuity, section 4.3) |
| `TacitPrivacy/SatisfiableWrap.lean` | the side conditions of the wrap theorems can be met (non-vacuity, section 4.3) |
| `TacitPrivacy/KoalaBear.lean` | the prime of the real base field, read from the pinned sources: prime, `2 != 0` in that characteristic, the skip theorem without a hypothesis on `2`, the spend side conditions at `ZMod KOALABEAR_PRIME` |
| `TacitPrivacy/OodPoints.lean` | the random out-of-domain point of the spend proof: which values are excluded (`oodBad`), that `g ζ` is never conjugate to `ζ`, `GoodPts` for the real shape of the points, the count `|F| + 1280` and the bound `2^-120` at the real sizes |
| `TacitPrivacy/Headline.lean` | `#print axioms` of the headline theorems |
| `scripts/bind_constants.py`, `scripts/bind_wrap_constants.py` | constant binding (section 5) |
| `scripts/check_clean.sh`, `scripts/Axioms.lean` | hygiene gate (section 8) |
| `AXIOMS.md` | generated axiom report |

## 10. How to try to break it

If you want to check that the Lean statements say what this README says, these are the places where
a mistake would be hidden:

* **Definitions of the objects**: `unif`, `Blk`, `Vals`, `OpenOK`, `GoodPts`, `realReveal`, `simOut`.
  The theorem `opening_layer_hides` is only as good as `realReveal` is faithful to the real prover.
* **Hypotheses that are assumptions, not consequences**: `hAIR` (the quotient identity), the
  nonzero-vanishing-value hypotheses, `GoodPts`, the nonzero challenge scales, the rank hypotheses, the
  ordering condition `ha`, the per-stage onto-ness in `whir_chain_hides`, the invertibility of `A` and
  `L` in `stage_bad_challenges_le`, and `hκ` in `fri_stage_hides`.
  Section 4 says for each theorem which of them it takes.
* **The non-vacuity lemmas** (section 4.3): check that the data they build are of the real kind (for
  example that the vanishing values are the values of `X^128 - 1` and `(X/s)^128 - 1`, not arbitrary
  nonzero numbers), and read the NOT PROVED column: they do not say the real proofs meet the conditions.
* **The simulator's inputs**: the right-hand side of each equality must mention no witness. In
  `opening_layer_hides` it is `simOut zvQ c Φ`; check that `Φ`, `c`, `zvQ` are public in the real
  protocol.
* **The offsets are arbitrary functions**, which makes the statements strong, but it also means the
  statements do not say that the real prover's values *are* of the form "offset plus onto map": that is
  M7.
* **Rank / count facts that depend on the code**: every number comes from `Params.lean` and
  `WrapParams.lean`, with the line it was read from; spot-check a few against the sources.
