import Mathlib
import TacitPrivacy.MaskedEval

/-!
# Negative controls: the mask budget is tight

The uniformity theorems in `TacitPrivacy.MaskedEval` need the number of revealed base-field values
(plus `[E : F]` per extension point) to be at most the number `N` of mask coefficients.  Here we prove
that this hypothesis cannot be dropped, so that the positive theorems are not vacuous:

* `not_surjective_of_over_budget`: with more revealed functionals than mask coefficients the reveal
  map is never surjective (pure counting);
* `exists_offsets_distinguishable`: a non-surjective reveal map lets two different witness parts
  (offsets) produce *different* revealed distributions;
* a concrete instance over `ZMod 5` (`H = {1, 4}`, `Z = X^2 - 1`, `N = 2`): two revealed nodes are
  perfectly hiding, three are not.
-/

open Polynomial Finset
open scoped BigOperators

set_option linter.unusedSectionVars false

namespace TacitPrivacy

section Generic

/-- If the reveal map `L` is not surjective, two different witness parts give different laws. -/
theorem exists_offsets_distinguishable {V W : Type*} [AddCommGroup V] [Fintype V] [Nonempty V]
    [AddCommGroup W] [Fintype W] [Nonempty W] (L : V →+ W) (hL : ¬ Function.Surjective L) :
    ∃ a a' : W, (unif V).map (fun v => L v + a) ≠ (unif V).map (fun v => L v + a') := by
  classical
  simp only [Function.Surjective, not_forall, not_exists] at hL
  obtain ⟨b, hb⟩ := hL
  refine ⟨0, b, fun heq => ?_⟩
  have h1 : b ∈ ((unif V).map (fun v => L v + b)).support := by
    rw [PMF.mem_support_map_iff]
    exact ⟨0, by simp [unif], by simp⟩
  rw [← heq, PMF.mem_support_map_iff] at h1
  obtain ⟨v, -, hv⟩ := h1
  exact hb v (by simpa using hv)

variable {F E : Type*} [Field F] [Field E] [Algebra F E] [FiniteDimensional F E] [Fintype F]
  [Fintype E]

/-- **Counting.**  More revealed functionals than mask coefficients: the reveal map is not
surjective.  (Each extension point costs `[E : F]` base-field functionals.) -/
theorem not_surjective_of_over_budget {N : ℕ} {ι : Type*} [Fintype ι] [DecidableEq ι] {m : ℕ}
    (x zx : ι → F) (ξ zξ : Fin m → E) (h : N < Fintype.card ι + m * Module.finrank F E) :
    ¬ Function.Surjective (maskMap N m x zx ξ zξ) := by
  intro hs
  have hcard := Fintype.card_le_of_surjective _ hs
  have hE : Fintype.card E = Fintype.card F ^ Module.finrank F E := Module.card_eq_pow_finrank
  have hT : Fintype.card ((ι → F) × (Fin m → E))
      = Fintype.card F ^ Fintype.card ι * (Fintype.card F ^ Module.finrank F E) ^ m := by
    rw [Fintype.card_prod, Fintype.card_fun, Fintype.card_fun, Fintype.card_fin, hE]
  have hS : Fintype.card (Fin N → F) = Fintype.card F ^ N := by
    rw [Fintype.card_fun, Fintype.card_fin]
  rw [hT, hS] at hcard
  have hF : 1 < Fintype.card F := Fintype.one_lt_card
  have h2 : Fintype.card F ^ N < Fintype.card F ^ (Fintype.card ι + m * Module.finrank F E) :=
    Nat.pow_lt_pow_right hF h
  have h3 : Fintype.card F ^ (Fintype.card ι + m * Module.finrank F E)
      = Fintype.card F ^ Fintype.card ι * (Fintype.card F ^ Module.finrank F E) ^ m := by
    rw [pow_add, mul_comm m (Module.finrank F E), pow_mul]
  rw [h3] at h2
  exact (not_le.2 h2) hcard

/-- **Over budget leaks (generic).**  If `N < #nodes + m * [E : F]`, there are two witness parts
(values of `P0` at the revealed points) whose revealed distributions differ. -/
theorem over_budget_distinguishable {N : ℕ} {ι : Type*} [Fintype ι] [DecidableEq ι] {m : ℕ}
    (x zx : ι → F) (ξ zξ : Fin m → E) (h : N < Fintype.card ι + m * Module.finrank F E) :
    ∃ a a' : (ι → F) × (Fin m → E),
      (unif (Fin N → F)).map (fun r => maskMap N m x zx ξ zξ r + a)
        ≠ (unif (Fin N → F)).map (fun r => maskMap N m x zx ξ zξ r + a') :=
  exists_offsets_distinguishable _ (not_surjective_of_over_budget x zx ξ zξ h)

end Generic

section Concrete

instance : Fact (Nat.Prime 5) := ⟨by norm_num⟩

/-- The tiny model: `F = ZMod 5`, trace domain `H = {1, 4}` (so `Z = X^2 - 1`), mask degree bound
`N = 2`.  There are no extension points (`m = 0`; `E = F` is a placeholder). -/
abbrev F5 := ZMod 5

def zE (y : F5) : F5 := y ^ 2 - 1

/-- Two revealed nodes `{2, 3}` (both outside `H`): perfectly hiding for every witness part. -/
example (a : (Fin 2 → F5) × (Fin 0 → F5)) :
    (unif (Fin 2 → F5)).map
        (fun r => maskMap (E := F5) 2 0 (![2, 3] : Fin 2 → F5) (fun j => zE (![2, 3] j))
          (Fin.elim0 : Fin 0 → F5) (Fin.elim0 : Fin 0 → F5) r + a)
      = unif ((Fin 2 → F5) × (Fin 0 → F5)) :=
  masked_column_uniform (E := F5) (N := 2) _ _ _ _ (by decide) (by decide) (fun i => i.elim0)
    (fun i => i.elim0) (fun i j => i.elim0) (fun i j => i.elim0) (by simp) a

/-- Three revealed nodes `{0, 2, 3}` (all outside `H`) exceed the mask budget `N = 2`: some two
witness parts give different revealed distributions.  This is the same `maskMap` as above, so the
hypothesis that fails is exactly the budget one. -/
example : ∃ a a' : (Fin 3 → F5) × (Fin 0 → F5),
    (unif (Fin 2 → F5)).map
        (fun r => maskMap (E := F5) 2 0 (![0, 2, 3] : Fin 3 → F5) (fun j => zE (![0, 2, 3] j))
          (Fin.elim0 : Fin 0 → F5) (Fin.elim0 : Fin 0 → F5) r + a)
      ≠ (unif (Fin 2 → F5)).map
        (fun r => maskMap (E := F5) 2 0 (![0, 2, 3] : Fin 3 → F5) (fun j => zE (![0, 2, 3] j))
          (Fin.elim0 : Fin 0 → F5) (Fin.elim0 : Fin 0 → F5) r + a') :=
  over_budget_distinguishable (E := F5) _ _ _ _ (by simp)

end Concrete

end TacitPrivacy
