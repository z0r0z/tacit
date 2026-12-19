import Mathlib
import TacitPrivacy.Uniform

/-!
# Staged uniformity and the balanced last chunk

Two pieces of pure algebra used by the spend model.

* `stage_uniform`: if the earlier randomness `x` has a uniform reveal `f x`, and a fresh uniform mask
  `v` is added through a surjective homomorphism `L` to an offset `a x` that may depend on **all** of
  `x`, then the pair `(f x, a x + L v)` is uniform.  This is the "fresh pad" argument iterated stage
  by stage (trace masks first, then quotient masks whose offsets are computed from the trace, ...).
* `last_chunk_formula`: the quotient chunks' masks are balanced so that the weighted sum of the masks
  is zero (Plonky3 `get_quotient_ldes`).  The revealed value of the last chunk is then a public
  function of the revealed values of the other chunks and of one number that the trace openings
  determine.
-/

open Finset
open scoped BigOperators

set_option linter.unusedSectionVars false

namespace TacitPrivacy

section Stages

variable {X Y V W : Type*} [Fintype X] [Nonempty X] [Fintype Y] [Nonempty Y] [AddCommGroup V]
  [Fintype V] [Nonempty V] [AddCommGroup W] [Fintype W] [Nonempty W]

/-- **One more stage.**  `x` uniform with uniform reveal `f x`; a fresh uniform `v` through a surjective
homomorphism `L`, added to an offset that depends arbitrarily on `x`: the pair is uniform. -/
theorem stage_uniform (f : X → Y) (hf : (unif X).map f = unif Y) (a : X → W) (L : V →+ W)
    (hL : Function.Surjective L) :
    (unif (X × V)).map (fun p => (f p.1, a p.1 + L p.2)) = unif (Y × W) := by
  rw [unif_prod_map, bind_fresh_pad (unif X) f a L hL, hf, ← unif_prod Y W]

/-- The same, followed by any public function of the pair. -/
theorem stage_out {Rev : Type*} (f : X → Y) (hf : (unif X).map f = unif Y) (a : X → W) (L : V →+ W)
    (hL : Function.Surjective L) (out : Y × W → Rev) :
    (unif (X × V)).map (fun p => out (f p.1, a p.1 + L p.2)) = (unif (Y × W)).map out := by
  rw [← stage_uniform f hf a L hL, PMF.map_comp]
  rfl

omit [Fintype Y] [Nonempty Y] in
/-- **A last stage whose pad has a proper range** (the FRI layers): if the offset is determined modulo
the range of `L` by what was revealed before (`κ`), the offset can be replaced by `κ (f x)`. -/
theorem stage_coset {Rev : Type*} (f : X → Y) (a : X → W) (L : V →+ W) (κ : Y → W)
    (hκ : ∀ x, a x - κ (f x) ∈ L.range) (out : Y × W → Rev) :
    (unif (X × V)).map (fun p => out (f p.1, a p.1 + L p.2))
      = ((unif X).map f).bind (fun y => (unif V).map (fun v => out (y, κ y + L v))) := by
  have h1 : (unif (X × V)).map (fun p => out (f p.1, a p.1 + L p.2))
      = ((unif (X × V)).map (fun p => (f p.1, a p.1 + L p.2))).map out := by
    rw [PMF.map_comp]
    rfl
  rw [h1, unif_prod_map, bind_coset_pad (unif X) f a L κ hκ, PMF.map_bind]
  refine congrArg _ (funext fun y => ?_)
  rw [PMF.map_comp]
  rfl

end Stages

section LastChunk

variable {F : Type*} [Field F]

/-- The balanced last mask (Plonky3 `get_quotient_ldes`): minus the `c`-weighted sum of the free masks,
scaled by the inverse of the last constant, so that `∑ c k • mask k = 0`. -/
def balancedLast {V : Type*} [AddCommGroup V] [Module F V] {n : ℕ} (c : Fin (n + 1) → F)
    (t : Fin n → V) : V :=
  -((c (Fin.last n))⁻¹ • ∑ k : Fin n, c k.castSucc • t k)

/-- The full family of masks: the free ones followed by the balanced one. -/
def fullMasks {V : Type*} [AddCommGroup V] [Module F V] {n : ℕ} (c : Fin (n + 1) → F)
    (t : Fin n → V) : Fin (n + 1) → V :=
  Fin.snoc (α := fun _ => V) t (balancedLast c t)

theorem balancedLast_balances {V : Type*} [AddCommGroup V] [Module F V] {n : ℕ}
    (c : Fin (n + 1) → F) (hc : c (Fin.last n) ≠ 0) (t : Fin n → V) :
    ∑ k : Fin (n + 1), c k • fullMasks c t k = 0 := by
  rw [Fin.sum_univ_castSucc]
  simp only [fullMasks, Fin.snoc_castSucc, Fin.snoc_last, balancedLast, smul_neg, smul_smul,
    mul_inv_cancel₀ hc, one_smul]
  abel

/-- **The last chunk is a public function of the others.**  In a commutative `F`-algebra `K`
(the values at the revealed points), let chunk `k` reveal `q k + w k * ev (mask k)` where `w k` is
invertible (`winv k`), the masks are the free ones `t` followed by the balanced one, and the true
chunks recombine to `Φ`: `∑ c k • (winv k * q k) = Φ`.  Then the last revealed chunk equals
`w_last * c_last⁻¹ • (Φ - ∑_{k<last} c k • (winv k * revealed k))`: a function of `Φ` and the other
revealed chunks only. -/
theorem last_chunk_formula {V K : Type*} [AddCommGroup V] [Module F V] [CommRing K] [Algebra F K]
    (ev : V →ₗ[F] K) {n : ℕ} (c : Fin (n + 1) → F) (hc : c (Fin.last n) ≠ 0)
    (w winv q : Fin (n + 1) → K) (hw : ∀ k, w k * winv k = 1) (t : Fin n → V) (Φ : K)
    (hΦ : ∑ k : Fin (n + 1), c k • (winv k * q k) = Φ) :
    q (Fin.last n) + w (Fin.last n) * ev (fullMasks c t (Fin.last n))
      = w (Fin.last n) * ((c (Fin.last n))⁻¹ •
          (Φ - ∑ k : Fin n, c k.castSucc •
            (winv k.castSucc * (q k.castSucc + w k.castSucc * ev (fullMasks c t k.castSucc))))) := by
  have hev : ev (balancedLast c t) = -((c (Fin.last n))⁻¹ • ∑ k : Fin n, c k.castSucc • ev (t k)) := by
    simp [balancedLast, map_neg, map_smul, map_sum]
  have hterm : ∀ k : Fin n, winv k.castSucc * (q k.castSucc + w k.castSucc * ev (t k))
      = winv k.castSucc * q k.castSucc + ev (t k) := by
    intro k
    have h := hw k.castSucc
    calc winv k.castSucc * (q k.castSucc + w k.castSucc * ev (t k))
        = winv k.castSucc * q k.castSucc + (w k.castSucc * winv k.castSucc) * ev (t k) := by ring
      _ = winv k.castSucc * q k.castSucc + ev (t k) := by rw [h, one_mul]
  have hsum : ∑ k : Fin n, c k.castSucc • (winv k.castSucc * (q k.castSucc + w k.castSucc * ev (t k)))
      = ∑ k : Fin n, c k.castSucc • (winv k.castSucc * q k.castSucc)
        + ∑ k : Fin n, c k.castSucc • ev (t k) := by
    rw [← Finset.sum_add_distrib]
    refine Finset.sum_congr rfl (fun k _ => ?_)
    rw [hterm, smul_add]
  rw [Fin.sum_univ_castSucc] at hΦ
  simp only [fullMasks, Fin.snoc_castSucc, Fin.snoc_last]
  rw [hsum, hev, ← hΦ]
  set S1 := ∑ k : Fin n, c k.castSucc • (winv k.castSucc * q k.castSucc) with hS1
  set S2 := ∑ k : Fin n, c k.castSucc • ev (t k) with hS2
  set X := winv (Fin.last n) * q (Fin.last n) with hX
  have h1 : S1 + c (Fin.last n) • X - (S1 + S2) = c (Fin.last n) • X - S2 := by abel
  rw [h1, smul_sub, smul_smul, inv_mul_cancel₀ hc, one_smul, mul_sub]
  have h2 : w (Fin.last n) * X = q (Fin.last n) := by
    rw [hX, ← mul_assoc, hw, one_mul]
  rw [h2]
  ring

end LastChunk

end TacitPrivacy
