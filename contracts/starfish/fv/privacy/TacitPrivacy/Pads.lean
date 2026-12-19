import Mathlib
import TacitPrivacy.Uniform
import TacitPrivacy.Stages
import TacitPrivacy.NegativeControls

/-!
# Ordered pad systems (the composition lemma for many independently masked blocks)

The block wrap reveals many groups of field elements ("blocks"): the openings of every column, the
skip message and the round messages of the zerocheck, the rounds of the jagged reduction, the stripe
blinds, the layer values and round messages of the log-up GKR, and, inside the WHIR opening, the
bundle of every stage.  Each block `i` has the same shape:

```
revealed block i   =   (an offset that may depend on the witness and on the pads of EARLIER blocks)
                     + (a surjective additive map applied to the block's own fresh pad cells)
```

`ordered_pads_uniform` is the composition lemma: if the blocks are put in some order, every block's
offset reads only pads of blocks that come before it, and every block's map is onto, then the whole
vector of revealed blocks is uniform.  The offset may be an arbitrary (for instance quadratic)
function of the earlier pads and of the witness; this is the "ordering condition" that any hiding
argument for the wrap needs for the GKR layer cells (a later round message can depend nonlinearly on
an earlier layer value).

Nothing here knows about Rust: the Lean statement is about the abstract blocks.  What ties it to the
protocol is (a) the per-family maps and their surjectivity conditions (`WrapFamilies.lean`), (b) the
sizes bound from the sources (`WrapParams.lean`), and (c) the statement, argued and tested but NOT
proven here, that the real prover's revealed values have this shape with the ordering condition.
-/

open Finset
open scoped BigOperators

set_option linter.unusedSectionVars false

namespace TacitPrivacy

/-- **One block of a pad system**: finite additive groups of pad cells `V` and of revealed values `W`,
and a surjective additive map `L : V →+ W` (the pad matrix of the block at the challenges in force).
Surjectivity is the "rank" condition of the block: it holds exactly when the block has at least as
many independent pad cells as revealed coordinates and the challenge-dependent coefficients are
nondegenerate. -/
structure Blk where
  V : Type
  W : Type
  [instV : AddCommGroup V]
  [finV : Fintype V]
  [instW : AddCommGroup W]
  [finW : Fintype W]
  L : V →+ W
  surj : Function.Surjective L

attribute [instance] Blk.instV Blk.finV Blk.instW Blk.finW

namespace Blk

/-- Two blocks side by side (their pad cells are disjoint and their reveals are both kept). -/
def prod (b₁ b₂ : Blk) : Blk where
  V := b₁.V × b₂.V
  W := b₁.W × b₂.W
  L := b₁.L.prodMap b₂.L
  surj := b₁.surj.prodMap b₂.surj

end Blk

/-- Separate the last coordinate of a dependent tuple. -/
def snocEquiv' {m : ℕ} (α : Fin (m + 1) → Type) :
    ((∀ i : Fin m, α i.castSucc) × α (Fin.last m)) ≃ ∀ i, α i where
  toFun p := Fin.snoc (α := α) p.1 p.2
  invFun v := (Fin.init v, v (Fin.last m))
  left_inv p := by
    refine Prod.ext ?_ ?_
    · show Fin.init (Fin.snoc (α := α) p.1 p.2) = p.1
      simp
    · show Fin.snoc (α := α) p.1 p.2 (Fin.last m) = p.2
      simp
  right_inv v := by
    exact Fin.snoc_init_self v

/-- **Ordered composition of pad blocks** (the composition step of the wrap argument, in exact form).

Blocks `B 0, …, B (m-1)`; the pad cells of all blocks are drawn uniformly and independently.  Block
`i` reveals `a i v + (B i).L (v i)`, where `v` is the vector of all pads and the offset `a i` may be any
function that reads only the pads `v j` of earlier blocks `j < i` (the ordering condition `ha`; the
witness, the challenges and all other randomness are fixed parameters of the function `a i`).  Then
the vector of all revealed blocks is exactly uniform.

In particular its law does not depend on `a`, hence not on the witness. -/
theorem ordered_pads_uniform : ∀ (m : ℕ) (B : Fin m → Blk)
    (a : ∀ i, (∀ j, (B j).V) → (B i).W)
    (_ha : ∀ i (v v' : ∀ j, (B j).V), (∀ j, j < i → v j = v' j) → a i v = a i v'),
    (unif (∀ j, (B j).V)).map (fun v i => a i v + (B i).L (v i)) = unif (∀ i, (B i).W) := by
  intro m
  induction m with
  | zero =>
    intro B a _
    classical
    refine map_unif_of_fiber_card _ 1 ?_
    intro y
    rw [Finset.card_eq_one]
    refine ⟨fun j => j.elim0, ?_⟩
    ext v
    simp only [mem_filter, mem_univ, true_and, mem_singleton]
    constructor
    · intro _
      exact Subsingleton.elim _ _
    · intro _
      exact Subsingleton.elim _ _
  | succ m ih =>
    intro B a ha
    -- values agree off the last index
    have hsn : ∀ (v : ∀ j, (B j).V) (x : (B (Fin.last m)).V) (j : Fin (m + 1)), j ≠ Fin.last m →
        Fin.snoc (α := fun j => (B j).V) (Fin.init v) x j = v j := by
      intro v x j hj
      obtain ⟨j', rfl⟩ := Fin.eq_castSucc_of_ne_last hj
      simp [Fin.snoc_castSucc, Fin.init]
    -- the offset of an earlier block, as a function of the pads before the last block
    let a' : ∀ i : Fin m, (∀ j : Fin m, (B j.castSucc).V) → (B i.castSucc).W :=
      fun i v => a i.castSucc (Fin.snoc (α := fun j => (B j).V) v (0 : (B (Fin.last m)).V))
    have ha' : ∀ (i : Fin m) (v v' : ∀ j : Fin m, (B j.castSucc).V),
        (∀ j, j < i → v j = v' j) → a' i v = a' i v' := by
      intro i v v' hvv
      refine ha i.castSucc _ _ ?_
      intro j hj
      have hjl : j ≠ Fin.last m := ne_of_lt (lt_trans hj (Fin.castSucc_lt_last i))
      obtain ⟨j', rfl⟩ := Fin.eq_castSucc_of_ne_last hjl
      have hj' : j' < i := Fin.castSucc_lt_castSucc_iff.mp hj
      simp only [Fin.snoc_castSucc]
      exact hvv j' hj'
    -- the offset of the last block depends only on the earlier pads
    let aL : (∀ j : Fin m, (B j.castSucc).V) → (B (Fin.last m)).W :=
      fun v => a (Fin.last m) (Fin.snoc (α := fun j => (B j).V) v (0 : (B (Fin.last m)).V))
    let G' : (∀ j : Fin m, (B j.castSucc).V) → ∀ i : Fin m, (B i.castSucc).W :=
      fun v i => a' i v + (B i.castSucc).L (v i)
    have hG : (unif (∀ j : Fin m, (B j.castSucc).V)).map G'
        = unif (∀ i : Fin m, (B i.castSucc).W) := ih (fun i => B i.castSucc) a' ha'
    have hmain := stage_uniform (X := ∀ j : Fin m, (B j.castSucc).V)
      (V := (B (Fin.last m)).V) (W := (B (Fin.last m)).W) G' hG aL (B (Fin.last m)).L
      (B (Fin.last m)).surj
    let e1 := snocEquiv' (fun j => (B j).V)
    let e2 := snocEquiv' (fun j => (B j).W)
    let T : ((∀ j : Fin m, (B j.castSucc).V) × (B (Fin.last m)).V) →
        ((∀ i : Fin m, (B i.castSucc).W) × (B (Fin.last m)).W) :=
      fun p => (G' p.1, aL p.1 + (B (Fin.last m)).L p.2)
    have hmain' : (unif ((∀ j : Fin m, (B j.castSucc).V) × (B (Fin.last m)).V)).map T
        = unif ((∀ i : Fin m, (B i.castSucc).W) × (B (Fin.last m)).W) := hmain
    have hcomp : (fun (v : ∀ j, (B j).V) (i : Fin (m + 1)) => a i v + (B i).L (v i))
        = (e2 ∘ T) ∘ e1.symm := by
      funext v i
      induction i using Fin.lastCases with
      | last =>
        show a (Fin.last m) v + (B (Fin.last m)).L (v (Fin.last m))
          = Fin.snoc (α := fun j => (B j).W) (G' (Fin.init v))
              (aL (Fin.init v) + (B (Fin.last m)).L (v (Fin.last m))) (Fin.last m)
        rw [Fin.snoc_last]
        congr 1
        refine ha (Fin.last m) v _ ?_
        intro j hj
        exact (hsn v 0 j (ne_of_lt hj)).symm
      | cast i =>
        show a i.castSucc v + (B i.castSucc).L (v i.castSucc)
          = Fin.snoc (α := fun j => (B j).W) (G' (Fin.init v))
              (aL (Fin.init v) + (B (Fin.last m)).L (v (Fin.last m))) i.castSucc
        rw [Fin.snoc_castSucc]
        show a i.castSucc v + (B i.castSucc).L (v i.castSucc)
          = a' i (Fin.init v) + (B i.castSucc).L (Fin.init v i)
        congr 1
        refine ha i.castSucc v _ ?_
        intro j hj
        have hjl : j ≠ Fin.last m := ne_of_lt (lt_trans hj (Fin.castSucc_lt_last i))
        exact (hsn v 0 j hjl).symm
    rw [hcomp, ← PMF.map_comp (f := e1.symm), map_unif_equiv e1.symm, ← PMF.map_comp (f := T),
      hmain', map_unif_equiv e2]

/-- The witness cannot be seen: two offset families that both satisfy the ordering condition give the
same law of the revealed vector. -/
theorem ordered_pads_witness_independent (m : ℕ) (B : Fin m → Blk)
    (a a' : ∀ i, (∀ j, (B j).V) → (B i).W)
    (ha : ∀ i (v v' : ∀ j, (B j).V), (∀ j, j < i → v j = v' j) → a i v = a i v')
    (ha' : ∀ i (v v' : ∀ j, (B j).V), (∀ j, j < i → v j = v' j) → a' i v = a' i v') :
    (unif (∀ j, (B j).V)).map (fun v i => a i v + (B i).L (v i))
      = (unif (∀ j, (B j).V)).map (fun v i => a' i v + (B i).L (v i)) := by
  rw [ordered_pads_uniform m B a ha, ordered_pads_uniform m B a' ha']

/-- Anything the verifier computes from the revealed vector and public data (the "derived values":
the constant coefficients fixed by the round identities, the copies of openings, the claims it
rebuilds) has the same law for every witness. -/
theorem derived_values_same {R : Type*} (m : ℕ) (B : Fin m → Blk)
    (a a' : ∀ i, (∀ j, (B j).V) → (B i).W)
    (ha : ∀ i (v v' : ∀ j, (B j).V), (∀ j, j < i → v j = v' j) → a i v = a i v')
    (ha' : ∀ i (v v' : ∀ j, (B j).V), (∀ j, j < i → v j = v' j) → a' i v = a' i v')
    (derive : (∀ i, (B i).W) → R) :
    (unif (∀ j, (B j).V)).map (fun v => derive (fun i => a i v + (B i).L (v i)))
      = (unif (∀ j, (B j).V)).map (fun v => derive (fun i => a' i v + (B i).L (v i))) := by
  have h1 : ∀ (b : ∀ i, (∀ j, (B j).V) → (B i).W),
      (unif (∀ j, (B j).V)).map (fun v => derive (fun i => b i v + (B i).L (v i)))
        = ((unif (∀ j, (B j).V)).map (fun v i => b i v + (B i).L (v i))).map derive := by
    intro b
    rw [PMF.map_comp]
    rfl
  rw [h1 a, h1 a', ordered_pads_uniform m B a ha, ordered_pads_uniform m B a' ha']

end TacitPrivacy
