import Mathlib
import TacitPrivacy.Wrap
import TacitPrivacy.JointRank

/-!
# Can the hypotheses of the wrap theorems be met?  (non-vacuity of the wrap side)

Each family theorem of `Wrap.lean` has a side condition: a weight matrix of full rank, a nonzero challenge
scale, `Z ≠ 0`, distinct opened points, and (for the WHIR chain) an onto stage map.  A theorem with a
side condition that nothing can meet would say nothing.  This file proves, for each of them, that it can
be met, and counts how many challenges fail it.

**What each lemma is worth, in plain words.**

* `column_weight_matrix_exists` is *only* the fact that a `10 × 10` matrix of full rank exists (the identity).
  It does **not** say that the real weight matrix (the base coordinates of the weight `eq(ζ, row)` and of
  the skip weight at `z*`, over the random rows) has full rank at the real challenges.  That is NOT PROVED
  here; the code's verifier rejects a transcript where it fails (README section 4.2, row W1: read from the
  code).
* `skip_scale_ne_zero`, `scale_bad_challenges_le_one`: the skip scale `ρ · 2^k` is nonzero for exactly the
  nonzero `ρ` when `2 ≠ 0` in the field; one bad challenge value (`ρ = 0`).  The shape `ρ · 2^(hi variables)`
  is read from the code (a fingerprint in `WrapParams.lean`); that `2 ≠ 0` holds in the real field (its
  characteristic is odd) is stated in the README, not proved here.
* `layer_Z_ne_zero_iff`, `layer_bad_challenges_le_two`, `exists_layer_challenge`: `Z = r (1 - r)` is nonzero
  exactly for `r ∉ {0, 1}`: two bad challenge values.
* `exists_injective_points`: distinct opened points exist when the domain is large enough.  It does not say
  that the real opened points are distinct.
* `exists_good_stage_challenge`, `exists_good_stage_challenges`: for any `A, B, E, L, D` with `A` and `L`
  invertible, a challenge for which the stage map is onto exists as soon as the field has more than `2k`
  elements; so the hypothesis `h` of `whir_chain_hides_at_good_challenges` can be met.  That the real stage
  maps have `A`, `L` invertible is not proved (`JointRank.lean`).

None of these says anything about the probability that a random challenge is good, except the explicit
counts of bad values for the scales and for `Z`.
-/

open scoped BigOperators
open TacitPrivacy.WrapParams

set_option linter.unusedSectionVars false

namespace TacitPrivacy
namespace Wrap

/-! ## Column openings: a full-rank weight matrix exists -/

section Column

variable (F : Type) [Field F]

/-- **A full-rank weight matrix exists** (the hypothesis `hA` of `column_opening_uniform` is not empty):
the `COLUMN_EVALUATIONS * EXT_DEG` by `RANDOM_ROWS_FACTOR * EXT_DEG` matrix (the two sizes are equal,
`column_coordinates_eq_random_rows`) that is the identity has rank `COLUMN_EVALUATIONS * EXT_DEG`.
This is existence only: nothing is said about the real matrix. -/
theorem column_weight_matrix_exists :
    ∃ A : Matrix (Fin (COLUMN_EVALUATIONS * EXT_DEG)) (Fin (RANDOM_ROWS_FACTOR * EXT_DEG)) F,
      A.rank = COLUMN_EVALUATIONS * EXT_DEG := by
  have h : COLUMN_EVALUATIONS * EXT_DEG = RANDOM_ROWS_FACTOR * EXT_DEG :=
    column_coordinates_eq_random_rows
  refine ⟨Matrix.reindex (Equiv.refl _) (finCongr h) 1, ?_⟩
  rw [Matrix.rank_reindex, Matrix.rank_one, Fintype.card_fin]

end Column

/-! ## Nonzero challenge scales -/

section Scale

variable {E : Type} [Field E]

/-- The scale of the skip message, `ρ · 2^k` (`k` the number of high variables), is nonzero when `ρ ≠ 0` and
`2 ≠ 0`. -/
theorem skip_scale_ne_zero {ρ : E} (hρ : ρ ≠ 0) (h2 : (2 : E) ≠ 0) (k : ℕ) : ρ * 2 ^ k ≠ 0 :=
  mul_ne_zero hρ (pow_ne_zero k h2)

/-- With `2 ≠ 0` the skip scale is zero exactly when `ρ` is. -/
theorem skip_scale_eq_zero_iff (h2 : (2 : E) ≠ 0) (ρ : E) (k : ℕ) : ρ * 2 ^ k = 0 ↔ ρ = 0 := by
  constructor
  · intro h
    by_contra hρ
    exact skip_scale_ne_zero hρ h2 k h
  · intro h
    rw [h, zero_mul]

variable [Fintype E] [DecidableEq E]

/-- **One bad challenge value.**  At most one `ρ` makes the scale `ρ · 2^k` zero (and `k = 0` is the scale `ρ` of
the other round messages). -/
theorem scale_bad_challenges_le_one (h2 : (2 : E) ≠ 0) (k : ℕ) :
    (Finset.univ.filter (fun ρ : E => ρ * 2 ^ k = 0)).card ≤ 1 := by
  have hsub : Finset.univ.filter (fun ρ : E => ρ * 2 ^ k = 0) ⊆ {0} := by
    intro ρ hρ
    simp only [Finset.mem_filter, Finset.mem_univ, true_and] at hρ
    simp [(skip_scale_eq_zero_iff h2 ρ k).1 hρ]
  exact (Finset.card_le_card hsub).trans (by simp)

/-- **The skip message at a challenge.**  For every `ρ ≠ 0` (in a field with `2 ≠ 0`) and every `k`, the
`SKIP_MASK_DEGREE` free coefficients are exactly uniform: `skip_message_uniform` with the scale `ρ · 2^k` of
the code in place of the abstract scale `c`. -/
theorem skip_message_uniform_of_challenge {ρ : E} (hρ : ρ ≠ 0) (h2 : (2 : E) ≠ 0) (k : ℕ)
    (a : Fin SKIP_MASK_DEGREE → E) :
    (unif (Fin SKIP_MASK_DEGREE → E)).map (fun g => (ρ * 2 ^ k) • g + a)
      = unif (Fin SKIP_MASK_DEGREE → E) :=
  skip_message_uniform _ (skip_scale_ne_zero hρ h2 k) a

end Scale

/-! ## The GKR layer: `Z = r (1 - r)` is nonzero for all but two challenges -/

section Layer

variable {E : Type} [Field E]

theorem layer_Z_ne_zero_iff (r : E) : r * (1 - r) ≠ 0 ↔ r ≠ 0 ∧ r ≠ 1 := by
  constructor
  · intro h
    refine ⟨?_, ?_⟩
    · rintro rfl
      simp at h
    · rintro rfl
      simp at h
  · rintro ⟨h0, h1⟩
    exact mul_ne_zero h0 (sub_ne_zero.2 (Ne.symm h1))

variable [Fintype E] [DecidableEq E]

/-- **Two bad challenge values.**  `Z = r (1 - r)` vanishes for at most `r ∈ {0, 1}`. -/
theorem layer_bad_challenges_le_two :
    (Finset.univ.filter (fun r : E => r * (1 - r) = 0)).card ≤ 2 := by
  have hsub : Finset.univ.filter (fun r : E => r * (1 - r) = 0) ⊆ {0, 1} := by
    intro r hr
    simp only [Finset.mem_filter, Finset.mem_univ, true_and] at hr
    by_contra hne
    simp only [Finset.mem_insert, Finset.mem_singleton, not_or] at hne
    exact (layer_Z_ne_zero_iff r).2 hne hr
  exact (Finset.card_le_card hsub).trans ((Finset.card_insert_le _ _).trans (by simp))

/-- **A good last-bound challenge exists** as soon as the field has more than two elements. -/
theorem exists_layer_challenge (h : 2 < Fintype.card E) : ∃ r : E, r * (1 - r) ≠ 0 := by
  by_contra hall
  push_neg at hall
  have hfull : Finset.univ.filter (fun r : E => r * (1 - r) = 0) = Finset.univ := by
    ext r
    simp only [Finset.mem_filter, Finset.mem_univ, true_and, iff_true]
    exact hall r
  have := layer_bad_challenges_le_two (E := E)
  rw [hfull, Finset.card_univ] at this
  omega

/-- **The GKR layer values at a challenge.**  For every last-bound challenge `r ∉ {0, 1}` (the verifier refuses
`r ∈ {0, 1}`) the four masked layer values are exactly uniform: `gkr_layer_uniform` with `Z = r (1 - r)`. -/
theorem gkr_layer_uniform_of_challenge {r : E} (h0 : r ≠ 0) (h1 : r ≠ 1) (a : (E × E) × (E × E)) :
    (unif ((E × E) × (E × E))).map
        (fun p => ((layerHom (r * (1 - r))) p.1, (layerHom (r * (1 - r))) p.2) + a)
      = unif ((E × E) × (E × E)) :=
  gkr_layer_uniform _ ((layer_Z_ne_zero_iff r).2 ⟨h0, h1⟩) a

end Layer

/-! ## Seeds: distinct opened points exist -/

section Points

/-- **Distinct opened points exist** whenever the field has at least as many elements as there are points
(the hypothesis `hx` of `seed_answers_uniform` is not empty).  Existence only. -/
theorem exists_injective_points {K ι : Type} [Fintype K] [Fintype ι]
    (h : Fintype.card ι ≤ Fintype.card K) : ∃ x : ι → K, Function.Injective x := by
  obtain ⟨e⟩ := Function.Embedding.nonempty_of_card_le h
  exact ⟨e, e.injective⟩

end Points

end Wrap

/-! ## The joint-rank hypothesis of a WHIR stage can be met -/

section Stage

variable {K : Type} [Field K] [Fintype K] [DecidableEq K]

/-- **A good challenge exists for every stage.**  For any `A, B, E, L, D` with `A` and `L` invertible, if the
field has more than `2k` elements there is a challenge `ε` for which the stage map is onto (by
`stage_bad_challenges_le` at most `2k` values fail). -/
theorem exists_good_stage_challenge {k : ℕ} (A B E L D : Matrix (Fin k) (Fin k) K) (hA : A.det ≠ 0)
    (hL : L.det ≠ 0) (hK : 2 * k < Fintype.card K) :
    ∃ ε : K, Function.Surjective (stageMatrix A B E L D ε).mulVec := by
  classical
  by_contra hno
  push_neg at hno
  have hall : Finset.univ.filter
      (fun ε : K => ¬ Function.Surjective (stageMatrix A B E L D ε).mulVec) = Finset.univ := by
    ext ε
    simp [hno ε]
  have := stage_bad_challenges_le A B E L D hA hL
  rw [hall, Finset.card_univ] at this
  omega

/-- **A good challenge for every stage of a chain at once**, the hypothesis `h` of
`whir_chain_hides_at_good_challenges`. -/
theorem exists_good_stage_challenges {m k : ℕ} (A B E L D : Fin m → Matrix (Fin k) (Fin k) K)
    (hA : ∀ s, (A s).det ≠ 0) (hL : ∀ s, (L s).det ≠ 0) (hK : 2 * k < Fintype.card K) :
    ∃ ε : Fin m → K,
      ∀ s, Function.Surjective (stageMatrix (A s) (B s) (E s) (L s) (D s) (ε s)).mulVec := by
  choose ε hε using fun s =>
    exists_good_stage_challenge (A s) (B s) (E s) (L s) (D s) (hA s) (hL s) hK
  exact ⟨ε, hε⟩

end Stage

end TacitPrivacy
