import Mathlib
import TacitPrivacy.Satisfiable
import TacitPrivacy.KoalaBear

/-!
# How many out-of-domain points are degenerate? (spend row S10)

`spend_opening_layer_hides_real` (in `TacitPrivacy.SpendReal`) is stated for every fixed tuple of
challenge points that satisfies its hypotheses (`GoodPts` for the trace round and for the quotient round,
and nonzero values of the vanishing polynomials at the out-of-domain points).  The README's row S10 asked
how many values of the one random out-of-domain point `ζ` break those hypotheses.  This file answers it
**in the model M** by counting.

## What the model says about `ζ`

* The prover draws one point `ζ` of the extension field `E` (the quintic extension of the base field `F`)
  after the commitments; in the model (M2) `ζ` is uniform in `E` and independent of the masks.
* The trace matrix is opened at the two points `ζ` and `g * ζ`, where `g ∈ F` is the generator of the
  trace domain (`zeta_next = trace_domain.next_point(zeta)` in the prover: the generator of a subgroup of
  order a power of two, so `g ≠ 1` and `g ^ (2 ^ k) = 1`); every quotient chunk (and the randomizer) is
  opened at `ζ` alone (`vendor/p3-uni-stark/src/prover.rs`, the `open` span after `ood_phase`;
  `ROUND_TRACE_POINTS = 2`, `ROUND_QUOT_POINTS = 1` come from the pinned `spend/src/shape.rs`).
* The vanishing values are those of `X^ROWS - 1` (trace domain) and of `(X / s_k)^ROWS - 1` (the quotient
  chunk cosets), exactly as in `TacitPrivacy.Satisfiable`.

## What is proved

* `minpoly_ne_of_pow_ne_one`: for `ζ ≠ 0`, `g ∈ F` and `[E : F] = n`, if `g ^ n ≠ 1` then `g * ζ` is
  never a Galois conjugate of `ζ` (iterate the automorphism `n` times).  For `n = 5` and a generator `g`
  of a subgroup of order a power of two, `g ^ 5 ≠ 1`, so **the non-conjugacy condition of `GoodPts` costs
  no excluded value of `ζ` at all**.
* `goodPts_trace`, `goodPts_quot`: every `ζ ∉ F` gives `GoodPts` for the trace points `(ζ, g * ζ)` and the
  quotient point `ζ`, for every injective node map.
* `oodBad` is an explicit finite set; for `ζ ∉ oodBad g s` every `ζ`-dependent hypothesis of
  `spend_opening_layer_hides_real` holds (`ood_good_of_not_mem_bad`); `card_oodBad_le` bounds its size
  by `|F| + (2 + QUOTIENT_CHUNKS) * ROWS`; `ood_bad_card_lt_real` and `ood_bad_probability_le_real` give,
  for `|F| = KOALABEAR_PRIME` and `[E : F] = EXT`, that it has fewer than `|E| / 2^120` elements: a
  uniform `ζ` is in it with probability below `2^-120`.

Everything is about the model M (ideal commitments, `ζ` uniform and independent of the masks).  That the
real challenge is uniform in `E`, and that the real prover opens at exactly these points, is not proved
here: see the README, row S10 and section 6.
-/

open Polynomial Finset
open scoped BigOperators ENNReal

set_option linter.unusedSectionVars false

namespace TacitPrivacy

open Params

/-! ## 1. `g * ζ` is never conjugate to `ζ` when `g ^ [E : F] ≠ 1` -/

section Conjugate

variable {F E : Type*} [Field F] [Field E] [Algebra F E] [FiniteDimensional F E]

/-- Two elements with different minimal polynomials have coprime minimal polynomials (the minimal
polynomials are monic and irreducible). -/
theorem isCoprime_minpoly_of_ne {a b : E} (h : minpoly F a ≠ minpoly F b) :
    IsCoprime (minpoly F a) (minpoly F b) := by
  have hirr : Irreducible (minpoly F a) := minpoly.irreducible (Algebra.IsIntegral.isIntegral _)
  have hirr' : Irreducible (minpoly F b) := minpoly.irreducible (Algebra.IsIntegral.isIntegral _)
  rw [hirr.coprime_iff_not_dvd]
  intro hdvd
  exact h (eq_of_monic_of_associated (minpoly.monic (Algebra.IsIntegral.isIntegral _))
    (minpoly.monic (Algebra.IsIntegral.isIntegral _)) (hirr.associated_of_dvd hirr' hdvd))

/-- **A base-field multiple of `ζ` is a Galois conjugate of `ζ` only if the multiplier is an `n`-th root of
unity** (`n = [E : F]`).  If `σ ζ = g ζ` for an automorphism `σ` over `F`, then `σ^k ζ = g^k ζ` for all `k`,
and `σ^n = 1` because the Galois group has `n` elements, so `ζ = g^n ζ`.  In the model M. -/
theorem minpoly_ne_of_pow_ne_one [IsGalois F E] {ζ : E} (hζ : ζ ≠ 0) {g : F}
    (hg : g ^ Module.finrank F E ≠ 1) :
    minpoly F (algebraMap F E g * ζ) ≠ minpoly F ζ := by
  intro h
  obtain ⟨σ, hσ⟩ := (Normal.minpoly_eq_iff_mem_orbit (F := F) E).1 h
  have hσ' : σ ζ = algebraMap F E g * ζ := hσ
  have key : ∀ k : ℕ, (σ ^ k) ζ = algebraMap F E g ^ k * ζ := by
    intro k
    induction k with
    | zero => simp
    | succ k ih =>
      rw [pow_succ', AlgEquiv.mul_apply, ih, map_mul, map_pow, AlgEquiv.commutes, hσ']
      ring
  have hone : σ ^ Module.finrank F E = 1 := by
    rw [← IsGalois.card_aut_eq_finrank F E, Fintype.card_eq_nat_card]
    exact pow_card_eq_one'
  have h2 := key (Module.finrank F E)
  rw [hone] at h2
  have h3 : (1 : E ≃ₐ[F] E) ζ = ζ := rfl
  rw [h3, ← map_pow] at h2
  have h4 : (algebraMap F E (g ^ Module.finrank F E) - 1) * ζ = 0 := by
    rw [sub_mul, ← h2]; ring
  rcases mul_eq_zero.1 h4 with h5 | h5
  · apply hg
    have := sub_eq_zero.1 h5
    exact (algebraMap F E).injective (by rw [this, map_one])
  · exact hζ h5

end Conjugate

/-! ## 2. The real shape of the out-of-domain points, and `GoodPts` -/

section Points

variable {F E : Type*} [Field F] [Field E] [Algebra F E] [FiniteDimensional F E]

/-- The trace round's two out-of-domain points: `ζ` and the next-row point `g * ζ`, where `g` is the
generator of the trace domain (`zeta_next = trace_domain.next_point(zeta)`).  (The model's description of
the prover; that the code opens the trace at exactly these two points is read from the source, not proved.) -/
def traceOodPoints (g : F) (ζ : E) : Fin ROUND_TRACE_POINTS → E :=
  fun i => if (i : ℕ) = 0 then ζ else algebraMap F E g * ζ

/-- The out-of-domain point of a quotient chunk (and of the randomizer round): `ζ` alone. -/
def quotOodPoints (ζ : E) : Fin ROUND_QUOT_POINTS → E := fun _ => ζ

theorem traceOodPoints_not_mem_range {g : F} (hg0 : g ≠ 0) {ζ : E}
    (hζ : ζ ∉ Set.range (algebraMap F E)) (i : Fin ROUND_TRACE_POINTS) :
    traceOodPoints g ζ i ∉ Set.range (algebraMap F E) := by
  unfold traceOodPoints
  split_ifs
  · exact hζ
  · rintro ⟨a, ha⟩
    apply hζ
    refine ⟨g⁻¹ * a, ?_⟩
    have hg' : algebraMap F E g ≠ 0 := (map_ne_zero (algebraMap F E)).2 hg0
    rw [map_mul, map_inv₀, ha]
    field_simp

/-- **Every `ζ` outside the base field gives good trace points `(ζ, g * ζ)`.**  The nodes are distinct
(`hx`), both points generate `E` (`E` has prime degree), neither equals a node, and their minimal
polynomials are coprime because `g * ζ` is not conjugate to `ζ` (`g ^ [E : F] ≠ 1`).  In the model M. -/
theorem goodPts_trace [IsGalois F E] (hp : (Module.finrank F E).Prime) {ι : Type*} {x : ι → F}
    (hx : Function.Injective x) {g : F} (hg0 : g ≠ 0) (hg : g ^ Module.finrank F E ≠ 1) {ζ : E}
    (hζ : ζ ∉ Set.range (algebraMap F E)) : GoodPts x (traceOodPoints g ζ) := by
  have hn := traceOodPoints_not_mem_range hg0 hζ
  refine ⟨hx, fun i => aeval_surjective_of_not_mem_range hp (hn i), ?_, ?_⟩
  · intro i j hij
    have h2 : ROUND_TRACE_POINTS = 2 := by decide
    have hζ0 : ζ ≠ 0 := fun h => hζ ⟨0, by rw [h, map_zero]⟩
    have hne : minpoly F (algebraMap F E g * ζ) ≠ minpoly F ζ :=
      minpoly_ne_of_pow_ne_one hζ0 hg
    have hi := i.2
    have hj := j.2
    have hcases : ((i : ℕ) = 0 ∧ (j : ℕ) = 1) ∨ ((i : ℕ) = 1 ∧ (j : ℕ) = 0) := by
      have : (i : ℕ) ≠ (j : ℕ) := fun h => hij (Fin.ext h)
      omega
    rcases hcases with ⟨h0, h1⟩ | ⟨h1, h0⟩
    · simp only [traceOodPoints, h0, h1, if_true, one_ne_zero, if_false]
      exact isCoprime_minpoly_of_ne hne.symm
    · simp only [traceOodPoints, h0, h1, if_true, one_ne_zero, if_false]
      exact isCoprime_minpoly_of_ne hne
  · intro i j hEq
    exact hn i ⟨x j, hEq.symm⟩

/-- **Every `ζ` outside the base field gives a good quotient point `ζ`.**  (One point: the coprimality
condition is empty.)  In the model M. -/
theorem goodPts_quot (hp : (Module.finrank F E).Prime) {ι : Type*} {x : ι → F}
    (hx : Function.Injective x) {ζ : E} (hζ : ζ ∉ Set.range (algebraMap F E)) :
    GoodPts x (quotOodPoints ζ) := by
  refine ⟨hx, fun i => aeval_surjective_of_not_mem_range hp hζ, ?_, ?_⟩
  · intro i j hij
    have h1 : ROUND_QUOT_POINTS = 1 := by decide
    have hi := i.2
    have hj := j.2
    exact absurd (Fin.ext (by omega)) hij
  · intro i j hEq
    exact hζ ⟨x j, hEq.symm⟩

end Points

/-! ## 3. The excluded set and its size -/

section Counting

variable {F E : Type*} [Field F] [Fintype F] [Field E] [Fintype E] [DecidableEq E] [Algebra F E]
  [FiniteDimensional F E]

/-- **The excluded out-of-domain points.**  `ζ` is excluded when it lies in the base field, or makes one of
the vanishing values at the trace points (`ζ`, `g * ζ`) or at the quotient point (`ζ`, for every chunk
coset `s k`) zero.  Every other `ζ` meets all the `ζ`-dependent hypotheses of
`spend_opening_layer_hides_real` (`ood_good_of_not_mem_bad`). -/
noncomputable def oodBad (g : F) (s : Fin (QUOTIENT_CHUNKS - 1 + 1) → F) : Finset E :=
  Finset.univ.image (algebraMap F E) ∪ vanishBad ROWS (1 : E) ∪
    (vanishBad ROWS (1 : E)).image (fun y => (algebraMap F E g)⁻¹ * y) ∪
    Finset.univ.biUnion (fun k => vanishBad ROWS (algebraMap F E (s k)))

theorem not_mem_range_of_not_mem_oodBad {g : F} {s : Fin (QUOTIENT_CHUNKS - 1 + 1) → F} {ζ : E}
    (hζ : ζ ∉ oodBad g s) : ζ ∉ Set.range (algebraMap F E) := by
  rintro ⟨a, rfl⟩
  apply hζ
  unfold oodBad
  exact Finset.mem_union_left _ (Finset.mem_union_left _ (Finset.mem_union_left _
    (Finset.mem_image.2 ⟨a, Finset.mem_univ _, rfl⟩)))

/-- The trace vanishing values at `ζ` and `g * ζ` are nonzero for `ζ ∉ oodBad`. -/
theorem trace_vanish_ne_zero {g : F} (hg0 : g ≠ 0) {s : Fin (QUOTIENT_CHUNKS - 1 + 1) → F} {ζ : E}
    (hζ : ζ ∉ oodBad g s) (i : Fin ROUND_TRACE_POINTS) :
    cosetVanish ROWS (1 : E) (traceOodPoints g ζ i) ≠ 0 := by
  have hR : 0 < ROWS := by decide
  refine cosetVanish_ne_zero one_ne_zero (pow_ne_of_not_mem_vanishBad hR ?_)
  unfold traceOodPoints
  split_ifs
  · intro h
    apply hζ
    unfold oodBad
    exact Finset.mem_union_left _ (Finset.mem_union_left _ (Finset.mem_union_right _ h))
  · intro h
    apply hζ
    unfold oodBad
    refine Finset.mem_union_left _ (Finset.mem_union_right _ (Finset.mem_image.2 ⟨_, h, ?_⟩))
    have hg' : algebraMap F E g ≠ 0 := (map_ne_zero (algebraMap F E)).2 hg0
    field_simp

/-- The quotient vanishing values at `ζ`, for every chunk coset, are nonzero for `ζ ∉ oodBad`. -/
theorem quot_vanish_ne_zero {g : F} {s : Fin (QUOTIENT_CHUNKS - 1 + 1) → F} (hs : ∀ k, s k ≠ 0)
    {ζ : E} (hζ : ζ ∉ oodBad g s) (k : Fin (QUOTIENT_CHUNKS - 1 + 1))
    (i : Fin ROUND_QUOT_POINTS) :
    cosetVanish ROWS (algebraMap F E (s k)) (quotOodPoints ζ i) ≠ 0 := by
  have hR : 0 < ROWS := by decide
  refine cosetVanish_ne_zero ((map_ne_zero (algebraMap F E)).2 (hs k))
    (pow_ne_of_not_mem_vanishBad hR ?_)
  intro h
  apply hζ
  unfold oodBad
  exact Finset.mem_union_right _ (Finset.mem_biUnion.2 ⟨k, Finset.mem_univ _, h⟩)

/-- **For every `ζ` outside the excluded set, every `ζ`-dependent hypothesis of the opening-layer theorem
holds.**  For injective node maps `x` (trace) and `y` (quotient chunk): `GoodPts` for the trace points
`(ζ, g * ζ)` and for the quotient point `ζ`, and nonzero vanishing values at those points.  The side
conditions are those of the real shape: `[E : F]` prime, `g ≠ 0`, `g ^ [E : F] ≠ 1`, nonzero coset
shifts.  In the model M. -/
theorem ood_good_of_not_mem_bad [IsGalois F E] (hp : (Module.finrank F E).Prime) {g : F} (hg0 : g ≠ 0)
    (hg : g ^ Module.finrank F E ≠ 1) {s : Fin (QUOTIENT_CHUNKS - 1 + 1) → F} (hs : ∀ k, s k ≠ 0)
    {ζ : E} (hζ : ζ ∉ oodBad g s) {ι κ : Type*} {x : ι → F} {y : κ → F}
    (hx : Function.Injective x) (hy : Function.Injective y) :
    GoodPts x (traceOodPoints g ζ) ∧ GoodPts y (quotOodPoints ζ) ∧
      (∀ i, cosetVanish ROWS (1 : E) (traceOodPoints g ζ i) ≠ 0) ∧
      (∀ k i, cosetVanish ROWS (algebraMap F E (s k)) (quotOodPoints ζ i) ≠ 0) :=
  ⟨goodPts_trace hp hx hg0 hg (not_mem_range_of_not_mem_oodBad hζ),
    goodPts_quot hp hy (not_mem_range_of_not_mem_oodBad hζ),
    trace_vanish_ne_zero hg0 hζ, quot_vanish_ne_zero hs hζ⟩

/-- **The excluded set has at most `|F| + (2 + QUOTIENT_CHUNKS) * ROWS = |F| + 1280` elements** (at most `|F|`
for the base field, `ROWS` zeros of each of the two trace vanishing values, `ROWS` zeros for each of the
`QUOTIENT_CHUNKS` chunk cosets).  The sizes come from `Params.lean`.  In the model M. -/
theorem card_oodBad_le (g : F) (s : Fin (QUOTIENT_CHUNKS - 1 + 1) → F) :
    (oodBad g s : Finset E).card ≤ Fintype.card F + (2 + QUOTIENT_CHUNKS) * ROWS := by
  have h1 : (Finset.univ.image (algebraMap F E)).card ≤ Fintype.card F :=
    Finset.card_image_le.trans (by rw [Finset.card_univ])
  have h2 : (vanishBad ROWS (1 : E)).card ≤ ROWS := card_vanishBad_le _ _
  have h3 : ((vanishBad ROWS (1 : E)).image (fun y => (algebraMap F E g)⁻¹ * y)).card ≤ ROWS :=
    Finset.card_image_le.trans h2
  have h4 : (Finset.univ.biUnion
      (fun k : Fin (QUOTIENT_CHUNKS - 1 + 1) => vanishBad ROWS (algebraMap F E (s k)))).card
        ≤ QUOTIENT_CHUNKS * ROWS := by
    calc _ ≤ ∑ k : Fin (QUOTIENT_CHUNKS - 1 + 1), (vanishBad ROWS (algebraMap F E (s k))).card :=
          Finset.card_biUnion_le
      _ ≤ ∑ _k : Fin (QUOTIENT_CHUNKS - 1 + 1), ROWS :=
          Finset.sum_le_sum (fun k _ => card_vanishBad_le _ _)
      _ = QUOTIENT_CHUNKS * ROWS := by
          have hQ : QUOTIENT_CHUNKS - 1 + 1 = QUOTIENT_CHUNKS := by decide
          simp only [Finset.sum_const, Finset.card_univ, Fintype.card_fin, smul_eq_mul, hQ]
  unfold oodBad
  calc _ ≤ _ := Finset.card_union_le _ _
    _ ≤ _ := Nat.add_le_add_right (Finset.card_union_le _ _) _
    _ ≤ _ := Nat.add_le_add_right (Nat.add_le_add_right (Finset.card_union_le _ _) _) _
    _ ≤ Fintype.card F + (2 + QUOTIENT_CHUNKS) * ROWS := by nlinarith

/-! ## 4. At the real sizes -/

/-- **The real sizes, as a statement about numbers**: `(KOALABEAR_PRIME + 1280) * 2^120 < KOALABEAR_PRIME^EXT`,
i.e. the excluded set is smaller than `2^-120` of the extension field.  Every constant is read from
`Params.lean`, which `scripts/bind_constants.py` generates from the pinned sources. -/
theorem ood_bad_real_size :
    (KOALABEAR_PRIME + (2 + QUOTIENT_CHUNKS) * ROWS) * 2 ^ 120 < KOALABEAR_PRIME ^ EXT := by
  unfold KOALABEAR_PRIME QUOTIENT_CHUNKS ROWS EXT
  norm_num

/-- **At the real sizes the excluded set is smaller than `|E| / 2^120`**: for a base field with
`KOALABEAR_PRIME` elements and an extension of degree `EXT`, whatever the generator `g` and the coset
shifts `s`.  In the model M. -/
theorem ood_bad_card_lt_real (hfin : Module.finrank F E = EXT)
    (hF : Fintype.card F = KOALABEAR_PRIME) (g : F) (s : Fin (QUOTIENT_CHUNKS - 1 + 1) → F) :
    (oodBad g s : Finset E).card * 2 ^ 120 < Fintype.card E := by
  have hE : Fintype.card E = Fintype.card F ^ Module.finrank F E :=
    Module.card_eq_pow_finrank (K := F) (V := E)
  have hle := card_oodBad_le (E := E) g s
  rw [hF] at hle
  rw [hE, hfin, hF]
  exact lt_of_le_of_lt (Nat.mul_le_mul_right _ hle) ood_bad_real_size

/-- **A uniform out-of-domain point is excluded with probability below `2^-120`** (at the real sizes, in
the model M: `ζ` uniform in `E`).  This is the counting statement of README row S10. -/
theorem ood_bad_probability_le_real (hfin : Module.finrank F E = EXT)
    (hF : Fintype.card F = KOALABEAR_PRIME) (g : F) (s : Fin (QUOTIENT_CHUNKS - 1 + 1) → F) :
    (unif E).toOuterMeasure ((oodBad g s : Finset E) : Set E) ≤ (2⁻¹ : ℝ≥0∞) ^ 120 := by
  have hlt := ood_bad_card_lt_real (E := E) hfin hF g s
  have hc : Fintype.card (((oodBad g s : Finset E) : Set E)) = (oodBad g s : Finset E).card := by
    simp
  rw [unif, PMF.toOuterMeasure_uniformOfFintype_apply, hc]
  apply ENNReal.div_le_of_le_mul
  have h : ((oodBad g s : Finset E).card : ℝ≥0∞) * 2 ^ 120 ≤ (Fintype.card E : ℝ≥0∞) := by
    exact_mod_cast hlt.le
  have h2 : (2 : ℝ≥0∞) ^ 120 ≠ 0 := pow_ne_zero _ (by norm_num)
  have h3 : (2 : ℝ≥0∞) ^ 120 ≠ ⊤ := ENNReal.pow_ne_top (by norm_num)
  calc ((oodBad g s : Finset E).card : ℝ≥0∞)
      = ((oodBad g s : Finset E).card : ℝ≥0∞) * 2 ^ 120 * ((2 : ℝ≥0∞) ^ 120)⁻¹ := by
        rw [mul_assoc, ENNReal.mul_inv_cancel h2 h3, mul_one]
    _ ≤ (Fintype.card E : ℝ≥0∞) * ((2 : ℝ≥0∞) ^ 120)⁻¹ := by
        exact mul_le_mul_right' h _
    _ = (2⁻¹ : ℝ≥0∞) ^ 120 * (Fintype.card E : ℝ≥0∞) := by
        rw [mul_comm, ENNReal.inv_pow]

end Counting

end TacitPrivacy
