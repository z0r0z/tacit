import Mathlib
import TacitPrivacy.MaskedEval
import TacitPrivacy.Stages
import TacitPrivacy.Budget

/-!
# The opening layer of the spend proof, in the idealised model M

This file states and proves, for the *opening layer* of the spend proof (the trace, the quotient
chunks and their random codewords), that the revealed field elements have a distribution that does not
depend on the witness.

## The model M (what is assumed here, nothing else)

* The commitments (Merkle roots, authentication paths, salts) are ideal: they reveal nothing beyond
  what is opened.  (Not modelled; see README.)
* The challenges (the out-of-domain points `ζ`, `gζ`, the batching challenge, the query positions) are
  chosen after the commitments and independently of the masks.  Here the theorem is stated for **every**
  fixed good challenge tuple, so it also holds when the challenges are chosen in any way, for example
  adaptively; the probability that a random challenge is not good is *not* part of this file.
* The blinding randomness is uniform and independent: every committed column is `P = P0 + Z * R`
  (`P0` carries the witness, `Z` vanishes on the trace domain, `R` has a uniform coefficient vector),
  the random codewords are uniform polynomials, the quotient chunk masks are uniform except that the
  last one balances the others (Plonky3 `get_quotient_ldes`).

## What is revealed (a superset)

For every committed matrix, the values of all its columns at the base-field nodes `x j` (the queried
low-degree-extension points, plus the shifted points the quotient recombination needs) and at the
out-of-domain extension-field points.  Everything the proof reveals about these matrices is a function
of these values, so equality of their laws implies equality of the laws of what the proof reveals.

## What the theorem needs from the witness

Only the *quotient identity*: for every choice of masks, the true quotient chunks recombine to a value
`Φ` that the trace openings determine (`hAIR`).  This is the algebraic fact that makes the proof verify.
-/

open Polynomial Finset
open scoped BigOperators

set_option linter.unusedSectionVars false

namespace TacitPrivacy

/-- Values at a point set: one base-field value per node, one extension-field value per extension
point. -/
abbrev Vals (F E : Type*) (ι : Type*) (m : ℕ) := (ι → F) × (Fin m → E)

section Basics

variable {F E : Type*} [Field F] [Field E] [Algebra F E]

/-- Componentwise inverse of the vanishing-polynomial values. -/
def vinv {ι : Type*} {m : ℕ} (z : Vals F E ι m) : Vals F E ι m :=
  (fun j => (z.1 j)⁻¹, fun i => (z.2 i)⁻¹)

theorem mul_vinv {ι : Type*} {m : ℕ} (z : Vals F E ι m) (h1 : ∀ j, z.1 j ≠ 0) (h2 : ∀ i, z.2 i ≠ 0) :
    z * vinv z = 1 :=
  Prod.ext (funext fun j => mul_inv_cancel₀ (h1 j)) (funext fun i => mul_inv_cancel₀ (h2 i))

/-- **Good opening points.**  Everything a family of masked columns of mask length `N` needs in order to
be opened at the base-field nodes `x` and the extension points `ξ` without leaking: the nodes are
distinct, each `ξ i` generates `E` over `F` (true when `ξ i ∉ F` and `[E : F]` is prime), the minimal
polynomials of the `ξ i` are pairwise coprime (no two are Galois conjugates), no `ξ i` is a node, and
the total number of revealed base-field functionals is within the mask length. -/
structure OpenOK [FiniteDimensional F E] (N : ℕ) {ι : Type*} [Fintype ι] {m : ℕ} (x : ι → F)
    (ξ : Fin m → E) : Prop where
  inj : Function.Injective x
  gen : ∀ i, Function.Surjective (aeval (ξ i) : F[X] →ₐ[F] E)
  cop : ∀ i j, i ≠ j → IsCoprime (minpoly F (ξ i)) (minpoly F (ξ j))
  out : ∀ i j, ξ i ≠ algebraMap F E (x j)
  budget : Fintype.card ι + ∑ i, (minpoly F (ξ i)).natDegree ≤ N

theorem OpenOK.surjective [FiniteDimensional F E] {N : ℕ} {ι : Type*} [Fintype ι] [DecidableEq ι]
    {m : ℕ} {x : ι → F} {ξ : Fin m → E} (h : OpenOK N x ξ) {Cols : Type*} [Fintype Cols]
    [DecidableEq Cols] (zx : Cols → ι → F) (zξ : Cols → Fin m → E) (hzx : ∀ c j, zx c j ≠ 0)
    (hzξ : ∀ c i, zξ c i ≠ 0) : Function.Surjective (maskMapMat N m x zx ξ zξ) :=
  maskMapMat_surjective x zx ξ zξ h.inj hzx hzξ h.gen h.cop h.out h.budget

end Basics

section Experiment

variable {F E : Type*} [Field F] [Fintype F] [Field E] [Fintype E] [Algebra F E]
  [FiniteDimensional F E]
  {ColsT RT Dq RQ U : Type*} [Fintype ColsT] [DecidableEq ColsT] [Fintype RT] [DecidableEq RT]
  [Fintype Dq] [DecidableEq Dq] [Fintype RQ] [DecidableEq RQ] [Fintype U] [Nonempty U]
  {ιT ιQ : Type*} [Fintype ιT] [DecidableEq ιT] [Fintype ιQ] [DecidableEq ιQ] {mT mQ : ℕ}
  {N N2 n : ℕ}

/-- The earlier randomness: the trace masks, the random trace columns, and any further unrevealed
randomness `U` (for the quotient: the masks of the random chunk columns). -/
abbrev Early (F : Type*) [Field F] (ColsT RT U : Type*) (N N2 : ℕ) :=
  ((ColsT → Fin N → F) × (RT → Fin N2 → F)) × U

/-- The quotient layer's fresh randomness: the free mask of every real chunk column (`n` chunks, the
last one is balanced), and the random polynomial of every random chunk column (all `n + 1` chunks). -/
abbrev Fresh (F : Type*) [Field F] (Dq RQ : Type*) (n N : ℕ) :=
  (Fin n × Dq → Fin N → F) × (Fin (n + 1) × RQ → Fin N → F)

/-- The map from the trace masks to what the trace layer reveals (before adding the witness). -/
noncomputable def traceHom (xT : ιT → F) (zvT : Vals F E ιT mT) (ξT : Fin mT → E)
    (N N2 : ℕ) (ColsT RT : Type*) [Fintype ColsT] [DecidableEq ColsT] [Fintype RT] [DecidableEq RT] :
    ((ColsT → Fin N → F) × (RT → Fin N2 → F)) →+
      ((ColsT → Vals F E ιT mT) × (RT → Vals F E ιT mT)) :=
  AddMonoidHom.prod
    ((maskMapMat N mT xT (fun _ => zvT.1) ξT (fun _ => zvT.2)).comp (AddMonoidHom.fst _ _))
    ((maskMapMat N2 mT xT (fun _ _ => 1) ξT (fun _ _ => 1)).comp (AddMonoidHom.snd _ _))

/-- What the trace layer reveals: the real columns at the nodes (witness part `aT` plus the masked
part) and the random columns. -/
noncomputable def traceReveal (xT : ιT → F) (zvT : Vals F E ιT mT) (ξT : Fin mT → E)
    (aT : ColsT → Vals F E ιT mT) (x : Early F ColsT RT U N N2) :
    (ColsT → Vals F E ιT mT) × (RT → Vals F E ιT mT) :=
  traceHom xT zvT ξT N N2 ColsT RT x.1 + (aT, 0)

/-- The quotient layer's reveal map (before adding the offsets): real chunk columns scaled by the
vanishing values of their chunk, random chunk columns unscaled. -/
noncomputable def quotHom (xQ : ιQ → F) (ξQ : Fin mQ → E) (zvQ : Fin (n + 1) → Vals F E ιQ mQ)
    (Dq RQ : Type*) [Fintype Dq] [DecidableEq Dq] [Fintype RQ] [DecidableEq RQ] (N : ℕ) :
    Fresh F Dq RQ n N →+
      ((Fin n × Dq → Vals F E ιQ mQ) × (Fin (n + 1) × RQ → Vals F E ιQ mQ)) :=
  AddMonoidHom.prod
    ((maskMapMat N mQ xQ (fun kd : Fin n × Dq => (zvQ kd.1.castSucc).1) ξQ
        (fun kd : Fin n × Dq => (zvQ kd.1.castSucc).2)).comp (AddMonoidHom.fst _ _))
    ((maskMapMat N mQ xQ (fun _ _ => 1) ξQ (fun _ _ => 1)).comp (AddMonoidHom.snd _ _))

/-- The offsets of the quotient layer: the unmasked chunk values `aQ` (the first `n` chunks) of the
real columns, and the offsets `aR` of the random chunk columns. -/
def quotOffset (aQ : Early F ColsT RT U N N2 → Fin (n + 1) × Dq → Vals F E ιQ mQ)
    (aR : Early F ColsT RT U N N2 → Fin (n + 1) × RQ → Vals F E ιQ mQ)
    (x : Early F ColsT RT U N N2) :
    (Fin n × Dq → Vals F E ιQ mQ) × (Fin (n + 1) × RQ → Vals F E ιQ mQ) :=
  (fun kd => aQ x (kd.1.castSucc, kd.2), aR x)

/-- The last chunk as the prover computes it: its own unmasked value plus its vanishing values times
the evaluations of the balanced mask. -/
noncomputable def lastReal (xQ : ιQ → F) (ξQ : Fin mQ → E) (zvQ : Fin (n + 1) → Vals F E ιQ mQ)
    (c : Fin (n + 1) → F) (aQ : Early F ColsT RT U N N2 → Fin (n + 1) × Dq → Vals F E ιQ mQ)
    (x : Early F ColsT RT U N N2) (v : Fresh F Dq RQ n N) (d : Dq) : Vals F E ιQ mQ :=
  aQ x (Fin.last n, d) + zvQ (Fin.last n) *
    evVec N mQ xQ ξQ (balancedLast c (fun k : Fin n => v.1 (k, d)))

/-- The last chunk as a public function of the first `n` revealed chunks and of the recombination
value `Φ` (which the trace openings determine). -/
noncomputable def lastFormula (zvQ : Fin (n + 1) → Vals F E ιQ mQ) (c : Fin (n + 1) → F)
    (Φ : (ColsT → Vals F E ιT mT) → Dq → Vals F E ιQ mQ) (A : ColsT → Vals F E ιT mT)
    (low : Fin n × Dq → Vals F E ιQ mQ) (d : Dq) : Vals F E ιQ mQ :=
  zvQ (Fin.last n) * ((c (Fin.last n))⁻¹ •
    (Φ A d - ∑ k : Fin n, c k.castSucc • (vinv (zvQ k.castSucc) * low (k, d))))

/-- Everything revealed by the opening layer: the trace layer, the quotient layer's first `n` chunks
and random columns, and the last chunk of every real column. -/
abbrev Rev (F E : Type*) [Field F] [Field E] [Algebra F E] (ColsT RT Dq RQ ιT ιQ : Type*) (mT mQ n : ℕ) :=
  ((ColsT → Vals F E ιT mT) × (RT → Vals F E ιT mT)) ×
    ((Fin n × Dq → Vals F E ιQ mQ) × (Fin (n + 1) × RQ → Vals F E ιQ mQ)) ×
    (Dq → Vals F E ιQ mQ)

/-- **The real experiment.**  Sample all the masks; reveal what the proof reveals. -/
noncomputable def realReveal (xT : ιT → F) (zvT : Vals F E ιT mT) (ξT : Fin mT → E)
    (xQ : ιQ → F) (ξQ : Fin mQ → E) (zvQ : Fin (n + 1) → Vals F E ιQ mQ) (c : Fin (n + 1) → F)
    (aT : ColsT → Vals F E ιT mT)
    (aQ : Early F ColsT RT U N N2 → Fin (n + 1) × Dq → Vals F E ιQ mQ)
    (aR : Early F ColsT RT U N N2 → Fin (n + 1) × RQ → Vals F E ιQ mQ)
    (p : Early F ColsT RT U N N2 × Fresh F Dq RQ n N) :
    Rev F E ColsT RT Dq RQ ιT ιQ mT mQ n :=
  (traceReveal xT zvT ξT aT p.1,
   quotOffset aQ aR p.1 + quotHom xQ ξQ zvQ Dq RQ N p.2,
   fun d => lastReal xQ ξQ zvQ c aQ p.1 p.2 d)

/-- The public output map of the simulator: from the uniform trace values and the uniform first `n`
chunks to everything revealed, the last chunk being computed by `lastFormula`. -/
noncomputable def simOut (zvQ : Fin (n + 1) → Vals F E ιQ mQ) (c : Fin (n + 1) → F)
    (Φ : (ColsT → Vals F E ιT mT) → Dq → Vals F E ιQ mQ)
    (q : ((ColsT → Vals F E ιT mT) × (RT → Vals F E ιT mT)) ×
      ((Fin n × Dq → Vals F E ιQ mQ) × (Fin (n + 1) × RQ → Vals F E ιQ mQ))) :
    Rev F E ColsT RT Dq RQ ιT ιQ mT mQ n :=
  (q.1, q.2, fun d => lastFormula zvQ c Φ q.1.1 q.2.1 d)

/-- **The opening layer reveals nothing about the witness (in the model M).**

For every good challenge tuple and every witness `(aT, aQ, aR)` whose quotient identity holds (`hAIR`),
the law of everything the opening layer reveals equals the law `simOut` of the simulator, which is a
function of the public data only (`xT, ξT, zvT, xQ, ξQ, zvQ, c, Φ`): the trace values are independent
uniform, the first `n` quotient chunks and all random columns are independent uniform, and the last
chunk is computed from them by the public formula.  Hence two witnesses with the same public values
produce the same distribution. -/
theorem opening_layer_hides
    (xT : ιT → F) (zvT : Vals F E ιT mT) (ξT : Fin mT → E) (xQ : ιQ → F) (ξQ : Fin mQ → E)
    (zvQ : Fin (n + 1) → Vals F E ιQ mQ) (c : Fin (n + 1) → F) (hc : c (Fin.last n) ≠ 0)
    (Φ : (ColsT → Vals F E ιT mT) → Dq → Vals F E ιQ mQ)
    (hT : OpenOK (F := F) N xT ξT) (hTR : OpenOK (F := F) N2 xT ξT) (hQ : OpenOK (F := F) N xQ ξQ)
    (hQR : OpenOK (F := F) N xQ ξQ)
    (hzT1 : ∀ j, zvT.1 j ≠ 0) (hzT2 : ∀ i, zvT.2 i ≠ 0)
    (hzQ1 : ∀ k j, (zvQ k).1 j ≠ 0) (hzQ2 : ∀ k i, (zvQ k).2 i ≠ 0)
    (aT : ColsT → Vals F E ιT mT)
    (aQ : Early F ColsT RT U N N2 → Fin (n + 1) × Dq → Vals F E ιQ mQ)
    (aR : Early F ColsT RT U N N2 → Fin (n + 1) × RQ → Vals F E ιQ mQ)
    (hAIR : ∀ x d, ∑ k : Fin (n + 1), c k • (vinv (zvQ k) * aQ x (k, d))
      = Φ (traceReveal xT zvT ξT aT x).1 d) :
    (unif (Early F ColsT RT U N N2 × Fresh F Dq RQ n N)).map
        (realReveal xT zvT ξT xQ ξQ zvQ c aT aQ aR)
      = (unif (((ColsT → Vals F E ιT mT) × (RT → Vals F E ιT mT)) ×
          ((Fin n × Dq → Vals F E ιQ mQ) × (Fin (n + 1) × RQ → Vals F E ιQ mQ)))).map
          (simOut (RT := RT) (RQ := RQ) (ιT := ιT) (mT := mT) zvQ c Φ) := by
  classical
  -- 1. the trace layer's reveal is uniform
  have hTs : Function.Surjective (traceHom xT zvT ξT N N2 ColsT RT) := by
    rintro ⟨y1, y2⟩
    obtain ⟨r, hr⟩ := hT.surjective (fun _ => zvT.1) (fun _ => zvT.2) (fun _ j => hzT1 j)
      (fun _ i => hzT2 i) y1
    obtain ⟨s, hs⟩ := hTR.surjective (fun _ _ => 1) (fun _ _ => 1) (fun _ _ => one_ne_zero)
      (fun _ _ => one_ne_zero) y2
    exact ⟨(r, s), Prod.ext hr hs⟩
  have hf0 : (unif (Early F ColsT RT U N N2)).map (traceReveal xT zvT ξT aT)
      = unif ((ColsT → Vals F E ιT mT) × (RT → Vals F E ιT mT)) := by
    have h1 := map_unif_fst _ U
      (fun rs => traceHom xT zvT ξT N N2 ColsT RT rs + (aT, 0))
    have h2 := map_unif_affine (traceHom xT zvT ξT N N2 ColsT RT) hTs (aT, 0)
    exact h1.trans h2
  -- 2. the quotient layer's reveal map is onto
  have hQs : Function.Surjective (quotHom xQ ξQ zvQ Dq RQ N) := by
    rintro ⟨y1, y2⟩
    obtain ⟨v1, hv1⟩ := hQ.surjective (fun kd : Fin n × Dq => (zvQ kd.1.castSucc).1)
      (fun kd : Fin n × Dq => (zvQ kd.1.castSucc).2) (fun kd j => hzQ1 _ j) (fun kd i => hzQ2 _ i) y1
    obtain ⟨v2, hv2⟩ := hQR.surjective (fun _ _ => 1) (fun _ _ => 1) (fun _ _ => one_ne_zero)
      (fun _ _ => one_ne_zero) y2
    exact ⟨(v1, v2), Prod.ext hv1 hv2⟩
  -- 3. the real experiment is the simulator's output map applied to the pair
  have hpt : realReveal xT zvT ξT xQ ξQ zvQ c aT aQ aR = fun p =>
      simOut (RT := RT) (RQ := RQ) (ιT := ιT) (mT := mT) zvQ c Φ
        (traceReveal xT zvT ξT aT p.1, quotOffset aQ aR p.1 + quotHom xQ ξQ zvQ Dq RQ N p.2) := by
    funext p
    obtain ⟨x, v⟩ := p
    refine Prod.ext rfl (Prod.ext rfl (funext fun d => ?_))
    show lastReal xQ ξQ zvQ c aQ x v d = lastFormula zvQ c Φ _ _ d
    have hw : ∀ k, zvQ k * vinv (zvQ k) = 1 := fun k => mul_vinv _ (hzQ1 k) (hzQ2 k)
    have key := last_chunk_formula (evVec N mQ xQ ξQ) c hc zvQ (fun k => vinv (zvQ k))
      (fun k => aQ x (k, d)) hw (fun k : Fin n => v.1 (k, d)) (Φ (traceReveal xT zvT ξT aT x).1 d)
      (hAIR x d)
    simp only [fullMasks, Fin.snoc_castSucc, Fin.snoc_last] at key
    unfold lastReal lastFormula
    rw [key]
    congr 4
  rw [hpt]
  exact stage_out (traceReveal xT zvT ξT aT) hf0 (quotOffset aQ aR) (quotHom xQ ξQ zvQ Dq RQ N) hQs
    (simOut (RT := RT) (RQ := RQ) (ιT := ιT) (mT := mT) zvQ c Φ)

end Experiment

end TacitPrivacy
