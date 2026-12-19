import Mathlib
import TacitPrivacy.WrapFamilies
import TacitPrivacy.NegativeControls

/-!
# The challenge-dependent part of the WHIR joint-rank condition

`Wrap.lean` takes, for every stage of the WHIR opening chain, the onto-ness of the stage's joint linear
map as a hypothesis (the "joint rank" event).  This file proves the part of that event that depends on
one verifier challenge `ε`, under two explicit nondegeneracy hypotheses on the other blocks.

**The shape.**  A stage maps its pad cells `(p, σ)` (`p`: the out-of-domain pad cells, `σ`: the stage's
mask cells, `k` cells each) to the `2k` values it reveals.  Written with the out-of-domain block first,

    J(ε) = [[ A , B ], [ ε·E , L + ε·D ]]          (four `k × k` matrices over the field).

If `A` and `L` are invertible, then `J(0) = [[A, B], [0, L]]` is invertible, and `det J(ε)` is a
polynomial of degree at most `2k` in `ε` that does not vanish at `0`.  Hence `J(ε)` is invertible, so
the stage map is onto, for **all but at most `2k` values of `ε`** (`stage_bad_challenges_le`).

**What is proved.**  The counting statement above, for any field and any matrices of this shape
(`pencil_singular_card_le` is the general fact about a matrix pencil `M₀ + ε M₁` with `det M₀ ≠ 0`).

**What is not proved here** (and stays an assumption of `Wrap.lean`): that the real stage map has this
block shape with these `A, B, D, E, L`; that `det L ≠ 0` (the written argument relies on a lemma of the
paper the code cites for this construction, ePrint 2026/391; not checked here); that `det A ≠ 0` (a
Schwartz-Zippel event over the out-of-domain points, whose probability is not bounded here); and the
stage-0 sumcheck masks.  The control `stage_without_L_leaks` shows the hypothesis on `L` cannot be
dropped.
-/

open Polynomial Matrix
open scoped BigOperators

set_option linter.unusedSectionVars false

namespace TacitPrivacy

section Pencil

variable {K : Type*} [Field K] [Fintype K] [DecidableEq K]
variable {ι : Type*} [Fintype ι] [DecidableEq ι]

/-- **A pencil with a nonsingular start is singular for few parameters.**  If `det M₀ ≠ 0`, then
`det (M₀ + ε • M₁) = 0` for at most `card ι` values of `ε`: it is a polynomial in `ε` of degree at most
`card ι` whose value at `0` is `det M₀ ≠ 0`. -/
theorem pencil_singular_card_le (M₀ M₁ : Matrix ι ι K) (h : M₀.det ≠ 0) :
    (Finset.univ.filter (fun ε : K => (M₀ + ε • M₁).det = 0)).card ≤ Fintype.card ι := by
  classical
  set p : K[X] := det ((X : K[X]) • M₁.map C + M₀.map C) with hp
  have hdeg : p.natDegree ≤ Fintype.card ι := natDegree_det_X_add_C_le M₁ M₀
  have heval : ∀ ε : K, p.eval ε = (M₀ + ε • M₁).det := by
    intro ε
    have h1 := RingHom.map_det (Polynomial.evalRingHom ε)
      ((X : K[X]) • M₁.map C + M₀.map C)
    have h2 : (Polynomial.evalRingHom ε).mapMatrix ((X : K[X]) • M₁.map C + M₀.map C)
        = M₀ + ε • M₁ := by
      ext i j
      simp [add_comm]
      ring
    rw [h2] at h1
    simpa [hp] using h1
  have hne : p ≠ 0 := by
    intro h0
    apply h
    have := heval 0
    rw [h0] at this
    simpa using this.symm
  calc (Finset.univ.filter (fun ε : K => (M₀ + ε • M₁).det = 0)).card
      ≤ p.roots.toFinset.card := by
        apply Finset.card_le_card
        intro ε hε
        simp only [Finset.mem_filter, Finset.mem_univ, true_and] at hε
        rw [Multiset.mem_toFinset, mem_roots hne]
        show p.eval ε = 0
        rw [heval]
        exact hε
    _ ≤ Multiset.card p.roots := Multiset.toFinset_card_le _
    _ ≤ p.natDegree := card_roots' p
    _ ≤ Fintype.card ι := hdeg

end Pencil

section Stage

variable {K : Type} [Field K] [Fintype K] [DecidableEq K]

/-- The joint map of a stage as a matrix on `(p, σ)`: out-of-domain pad cells first. -/
def stageMatrix {k : ℕ} (A B E L D : Matrix (Fin k) (Fin k) K) (ε : K) :
    Matrix (Fin k ⊕ Fin k) (Fin k ⊕ Fin k) K :=
  Matrix.fromBlocks A B (ε • E) (L + ε • D)

theorem stageMatrix_eq {k : ℕ} (A B E L D : Matrix (Fin k) (Fin k) K) (ε : K) :
    stageMatrix A B E L D ε
      = Matrix.fromBlocks A B 0 L + ε • Matrix.fromBlocks 0 0 E D := by
  ext (i | i) (j | j) <;> simp [stageMatrix, Matrix.fromBlocks]

/-- If the stage matrix has a nonzero determinant, the stage map is onto. -/
theorem stage_onto_of_det_ne {k : ℕ} (J : Matrix (Fin k ⊕ Fin k) (Fin k ⊕ Fin k) K)
    (hJ : J.det ≠ 0) : Function.Surjective J.mulVec :=
  Matrix.mulVec_surjective_iff_isUnit.2 ((Matrix.isUnit_iff_isUnit_det J).2 (isUnit_iff_ne_zero.2 hJ))

/-- **At most `2k` bad challenges per stage.**  If `A` and `L` are invertible, the stage map is onto for
every `ε` except at most `2k` of them. -/
theorem stage_bad_challenges_le {k : ℕ} (A B E L D : Matrix (Fin k) (Fin k) K) (hA : A.det ≠ 0)
    (hL : L.det ≠ 0) :
    (Finset.univ.filter
      (fun ε : K => ¬ Function.Surjective (stageMatrix A B E L D ε).mulVec)).card ≤ 2 * k := by
  classical
  set J₀ : Matrix (Fin k ⊕ Fin k) (Fin k ⊕ Fin k) K := Matrix.fromBlocks A B 0 L with hJ₀
  set J₁ : Matrix (Fin k ⊕ Fin k) (Fin k ⊕ Fin k) K := Matrix.fromBlocks 0 0 E D with hJ₁
  have h0 : J₀.det ≠ 0 := by
    rw [hJ₀, Matrix.det_fromBlocks_zero₂₁]
    exact mul_ne_zero hA hL
  have hpen := pencil_singular_card_le J₀ J₁ h0
  have hcard : Fintype.card (Fin k ⊕ Fin k) = 2 * k := by
    simp [Fintype.card_sum]
    omega
  calc (Finset.univ.filter
        (fun ε : K => ¬ Function.Surjective (stageMatrix A B E L D ε).mulVec)).card
      ≤ (Finset.univ.filter
          (fun ε : K => (J₀ + ε • J₁).det = 0)).card := by
        apply Finset.card_le_card
        intro ε hε
        simp only [Finset.mem_filter, Finset.mem_univ, true_and] at hε ⊢
        by_contra hne
        exact hε (by rw [stageMatrix_eq]; exact stage_onto_of_det_ne _ hne)
    _ ≤ Fintype.card (Fin k ⊕ Fin k) := hpen
    _ = 2 * k := hcard

/-- The pad block of a stage at a challenge for which its map is onto (any `ε` outside the at most `2k`
bad ones of `stage_bad_challenges_le`). -/
noncomputable def stageBlk {k : ℕ} (A B E L D : Matrix (Fin k) (Fin k) K) (ε : K)
    (h : Function.Surjective (stageMatrix A B E L D ε).mulVec) : Blk where
  V := Fin k ⊕ Fin k → K
  W := Fin k ⊕ Fin k → K
  L := mulVecHom (stageMatrix A B E L D ε)
  surj := h

/-- **A chain of stages hides the witness at every good choice of challenges.**  `m` stages with block
matrices `A s, B s, E s, L s, D s` and challenges `ε s`, each stage's map onto (which, by
`stage_bad_challenges_le`, holds for all but at most `2k` values of `ε s` when `A s` and `L s` are
invertible).  Any two offset families that read only pads of earlier stages (the witnesses, and any
incoming messages) give the same law of the revealed vector.  This is `ordered_pads_witness_independent`
specialised to the stage blocks. -/
theorem whir_chain_hides_at_good_challenges {m k : ℕ}
    (A B E L D : Fin m → Matrix (Fin k) (Fin k) K) (ε : Fin m → K)
    (h : ∀ s, Function.Surjective (stageMatrix (A s) (B s) (E s) (L s) (D s) (ε s)).mulVec)
    (a a' : ∀ i, (∀ j, (stageBlk (A j) (B j) (E j) (L j) (D j) (ε j) (h j)).V) →
      (stageBlk (A i) (B i) (E i) (L i) (D i) (ε i) (h i)).W)
    (ha : ∀ i (v v' : ∀ j, (stageBlk (A j) (B j) (E j) (L j) (D j) (ε j) (h j)).V),
      (∀ j, j < i → v j = v' j) → a i v = a i v')
    (ha' : ∀ i (v v' : ∀ j, (stageBlk (A j) (B j) (E j) (L j) (D j) (ε j) (h j)).V),
      (∀ j, j < i → v j = v' j) → a' i v = a' i v') :
    (unif (∀ j, (stageBlk (A j) (B j) (E j) (L j) (D j) (ε j) (h j)).V)).map
        (fun v i => a i v + (stageBlk (A i) (B i) (E i) (L i) (D i) (ε i) (h i)).L (v i))
      = (unif (∀ j, (stageBlk (A j) (B j) (E j) (L j) (D j) (ε j) (h j)).V)).map
        (fun v i => a' i v + (stageBlk (A i) (B i) (E i) (L i) (D i) (ε i) (h i)).L (v i)) :=
  ordered_pads_witness_independent m (fun s => stageBlk (A s) (B s) (E s) (L s) (D s) (ε s) (h s))
    a a' ha ha'

/-- **The control for `L`.**  If the matrix `L` (and the `ε`-terms) vanish, the lower half of the stage's
values is a constant: the stage map is not onto, and two offsets give different laws. -/
theorem stage_without_L_leaks {k : ℕ} (hk : 0 < k) (A B : Matrix (Fin k) (Fin k) K) :
    ∃ a a' : Fin k ⊕ Fin k → K,
      (unif (Fin k ⊕ Fin k → K)).map (fun v => (mulVecHom (Matrix.fromBlocks A B 0 0)) v + a)
        ≠ (unif (Fin k ⊕ Fin k → K)).map (fun v => (mulVecHom (Matrix.fromBlocks A B 0 0)) v + a') := by
  refine exists_offsets_distinguishable _ ?_
  intro h
  obtain ⟨v, hv⟩ := h (Pi.single (Sum.inr ⟨0, hk⟩) 1)
  have := congrFun hv (Sum.inr ⟨0, hk⟩)
  simp [mulVecHom, Matrix.mulVec, dotProduct, Fintype.sum_sum_type, Matrix.fromBlocks] at this

end Stage

end TacitPrivacy
