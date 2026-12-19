import Mathlib.Probability.Distributions.Uniform
import Mathlib.GroupTheory.Index

/-!
# Uniform distributions and their images (the counting core of every pad lemma)

Everything in this package reduces to one fact: the image of a uniform distribution under a map whose
fibres all have the same size is uniform.  An affine map `v ↦ L v + a` with `L` a surjective group
homomorphism has that property, and so does a "triangular" map whose later components add a fresh
surjective pad to an offset that may depend, in any way, on the earlier randomness.

All statements are about `PMF.uniformOfFintype` (exact distributions on finite types, no sampling).
-/

open scoped ENNReal BigOperators
open Finset

namespace TacitPrivacy

/-- The uniform distribution on a finite nonempty type. -/
noncomputable abbrev unif (α : Type*) [Fintype α] [Nonempty α] : PMF α := PMF.uniformOfFintype α

section Counting

variable {X Y : Type*} [Fintype X] [Nonempty X] [Fintype Y] [Nonempty Y] [DecidableEq Y]

/-- The probability of `y` under the image of the uniform distribution is `|fibre| / |X|`. -/
theorem map_unif_apply (f : X → Y) (y : Y) :
    (unif X).map f y = ((univ.filter fun x => f x = y).card : ℝ≥0∞) / (Fintype.card X : ℝ≥0∞) := by
  classical
  rw [PMF.map_apply, tsum_fintype]
  simp only [PMF.uniformOfFintype_apply]
  have h : (∑ x : X, if y = f x then (Fintype.card X : ℝ≥0∞)⁻¹ else 0)
      = ((univ.filter fun x => f x = y).card : ℝ≥0∞) * (Fintype.card X : ℝ≥0∞)⁻¹ := by
    have e : ∀ x : X, (if y = f x then (Fintype.card X : ℝ≥0∞)⁻¹ else 0)
        = if f x = y then (Fintype.card X : ℝ≥0∞)⁻¹ else 0 := by
      intro x
      by_cases hx : f x = y
      · simp [hx]
      · have : ¬ y = f x := fun h => hx h.symm
        simp [hx, this]
    simp only [e]
    rw [← Finset.sum_filter]
    simp
  rw [h, div_eq_mul_inv]

/-- **Equal fibres give a uniform image.** If every fibre of `f` has the same size, the image of the
uniform distribution on `X` under `f` is the uniform distribution on `Y`. -/
theorem map_unif_of_fiber_card (f : X → Y) (c : ℕ)
    (h : ∀ y, (univ.filter fun x => f x = y).card = c) : (unif X).map f = unif Y := by
  classical
  ext y
  rw [map_unif_apply, h y, PMF.uniformOfFintype_apply]
  have hX : Fintype.card X = c * Fintype.card Y := by
    have := Finset.card_eq_sum_card_fiberwise (s := (univ : Finset X)) (t := (univ : Finset Y))
      (f := f) (fun x _ => mem_univ _)
    simp only [card_univ] at this
    rw [this]
    simp [h, mul_comm]
  have hc : c ≠ 0 := by
    intro h0
    have : Fintype.card X = 0 := by rw [hX, h0, zero_mul]
    exact (Fintype.card_pos (α := X)).ne' this
  have hc' : (c : ℝ≥0∞) ≠ 0 := by simpa using hc
  have hcT : (c : ℝ≥0∞) ≠ ⊤ := ENNReal.natCast_ne_top c
  rw [hX]
  push_cast
  rw [ENNReal.div_eq_inv_mul, ENNReal.mul_inv (Or.inl hc') (Or.inl hcT), mul_right_comm,
    ENNReal.inv_mul_cancel hc' hcT, one_mul]

end Counting

section Hom

variable {V W : Type*} [AddCommGroup V] [Fintype V] [Nonempty V] [AddCommGroup W] [Fintype W]
  [Nonempty W] [DecidableEq W]

/-- A surjective additive homomorphism of finite groups pushes the uniform distribution to the
uniform distribution. -/
theorem map_unif_of_surjective_addHom (L : V →+ W) (hL : Function.Surjective L) :
    (unif V).map L = unif W := by
  classical
  refine map_unif_of_fiber_card L (Finset.card (univ.filter fun v => L v = 0)) ?_
  intro y
  exact AddMonoidHom.card_fiber_eq_of_mem_range L (hL y) (hL 0)

/-- Adding any fixed offset after a surjective homomorphism still gives the uniform distribution:
the offset (for us: the witness) cannot be seen. -/
theorem map_unif_affine (L : V →+ W) (hL : Function.Surjective L) (a : W) :
    (unif V).map (fun v => L v + a) = unif W := by
  classical
  have h1 : (fun v => L v + a) = (fun w => w + a) ∘ L := rfl
  rw [h1, ← PMF.map_comp, map_unif_of_surjective_addHom L hL]
  refine map_unif_of_fiber_card (fun w : W => w + a) 1 ?_
  intro y
  rw [Finset.card_eq_one]
  exact ⟨y - a, by ext w; simp only [mem_filter, mem_univ, true_and, mem_singleton]; exact eq_sub_iff_add_eq.symm⟩

/-- A bijection preserves uniformity. -/
theorem map_unif_equiv {X Y : Type*} [Fintype X] [Nonempty X] [Fintype Y] [Nonempty Y]
    (e : X ≃ Y) : (unif X).map e = unif Y := by
  classical
  refine map_unif_of_fiber_card e 1 ?_
  intro y
  rw [Finset.card_eq_one]
  exact ⟨e.symm y, by ext x; simp [Equiv.apply_eq_iff_eq_symm_apply]⟩

end Hom

section Extend

variable {X Y V W : Type*} [AddCommGroup V] [Fintype V] [Nonempty V] [AddCommGroup W] [Fintype W]
  [Nonempty W] [DecidableEq W]

/-- **One fresh pad.**  Whatever the (arbitrary) law `μ` of the earlier randomness `x`, and whatever the
(arbitrary) offset `a x` that depends on it, adding a fresh surjective pad `L v` gives a pair
`(f x, a x + L v)` whose second component is uniform and independent of the first. -/
theorem bind_fresh_pad (μ : PMF X) (f : X → Y) (a : X → W) (L : V →+ W)
    (hL : Function.Surjective L) :
    μ.bind (fun x => (unif V).map (fun v => (f x, a x + L v)))
      = (μ.map f).bind (fun y => (unif W).map (Prod.mk y)) := by
  classical
  rw [PMF.bind_map]
  refine congrArg μ.bind (funext fun x => ?_)
  have h1 : (fun v => (f x, a x + L v)) = Prod.mk (f x) ∘ (fun v => L v + a x) := by
    funext v; simp [add_comm]
  simp only [Function.comp_apply]
  rw [h1, ← PMF.map_comp, map_unif_affine L hL]

end Extend

end TacitPrivacy
