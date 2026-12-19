import Mathlib
import TacitPrivacy.Uniform

/-!
# Masked evaluations are exactly uniform

A committed column is the polynomial `P = P0 + Z * R`, where `P0` carries the witness (it is fixed),
`Z` vanishes on the trace domain `H`, and the mask `R` is a uniformly random polynomial with
coefficient vector in `Fin N → F`.  The proof reveals evaluations of `P`:

* at *base-field nodes* `x j` (the queried points of the low-degree extension), and
* at *extension-field points* `ξ i` (the out-of-domain challenge points, which live in `E`, a
  finite-dimensional field extension of `F`).

If `Z` does not vanish at any of these points, the revealed values are `P0`-values plus the image of
`R` under the linear map `maskMap` below.  We prove that `maskMap` is **surjective** as soon as the
number of base-field functionals plus the total degree of the minimal polynomials of the extension
points is at most `N` (Lagrange interpolation for the base-field nodes and the Chinese remainder
theorem for the extension points).  By `TacitPrivacy.map_unif_affine` the revealed values are then
exactly uniform, whatever `P0` (the witness) is.
-/

open Polynomial Finset
open scoped BigOperators

set_option linter.unusedSectionVars false

namespace TacitPrivacy

section Poly

variable {F : Type*} [Field F]

/-- The polynomial whose coefficient vector is `r`. -/
noncomputable def polyOf {N : ℕ} (r : Fin N → F) : F[X] :=
  ∑ i : Fin N, C (r i) * X ^ (i : ℕ)

@[simp] theorem polyOf_zero {N : ℕ} : polyOf (0 : Fin N → F) = 0 := by simp [polyOf]

theorem polyOf_add {N : ℕ} (r s : Fin N → F) : polyOf (r + s) = polyOf r + polyOf s := by
  simp [polyOf, add_mul, Finset.sum_add_distrib]

theorem polyOf_smul {N : ℕ} (c : F) (r : Fin N → F) : polyOf (c • r) = C c * polyOf r := by
  simp [polyOf, Finset.mul_sum, mul_assoc]

theorem degree_polyOf_lt {N : ℕ} (r : Fin N → F) : (polyOf r).degree < N :=
  degree_sum_fin_lt r

/-- Every polynomial of degree `< N` is `polyOf` of its coefficient vector. -/
theorem exists_polyOf {N : ℕ} (p : F[X]) (hp : p.degree < N) : ∃ r : Fin N → F, polyOf r = p := by
  refine ⟨fun i => p.coeff i, ?_⟩
  by_cases h0 : p = 0
  · subst h0; simp [polyOf]
  · have hnat : p.natDegree < N := (natDegree_lt_iff_degree_lt h0).2 hp
    have h := as_sum_range' p N hnat
    rw [polyOf]
    conv_rhs => rw [h]
    rw [← Fin.sum_univ_eq_sum_range (fun i => monomial i (p.coeff i)) N]
    simp [C_mul_X_pow_eq_monomial]

end Poly

section CRT

variable {F E : Type*} [Field F] [Field E] [Algebra F E] [FiniteDimensional F E]

/-- **Chinese remainder theorem for extension points.**  Let `ξ i ∈ E` (`i < m`) be points such that
`F[ξ i] = E` and whose minimal polynomials over `F` are pairwise coprime.  Then for every target
`u : Fin m → E` there is a polynomial `p` over `F`, of degree below the sum of the minimal
polynomial degrees, with `p(ξ i) = u i` for all `i`. -/
theorem exists_poly_crt {m : ℕ} (ξ : Fin m → E)
    (hgen : ∀ i, Function.Surjective (aeval (ξ i) : F[X] →ₐ[F] E))
    (hcop : ∀ i j, i ≠ j → IsCoprime (minpoly F (ξ i)) (minpoly F (ξ j))) (u : Fin m → E) :
    ∃ p : F[X], p.degree < ((∑ i, (minpoly F (ξ i)).natDegree : ℕ) : WithBot ℕ) ∧
      ∀ i, aeval (ξ i) p = u i := by
  classical
  have hint : ∀ i, IsIntegral F (ξ i) := fun i => Algebra.IsIntegral.isIntegral (ξ i)
  have hMonic : ∀ i, (minpoly F (ξ i)).Monic := fun i => minpoly.monic (hint i)
  have hcopi : ∀ i, IsCoprime (minpoly F (ξ i)) (∏ j ∈ univ.erase i, minpoly F (ξ j)) := fun i =>
    IsCoprime.prod_right (fun j hj => hcop i j (Finset.ne_of_mem_erase hj).symm)
  choose a b hab using hcopi
  choose p0 hp0 using fun i => hgen i (u i)
  let R0 : F[X] := ∑ i, p0 i * (b i * ∏ j ∈ univ.erase i, minpoly F (ξ j))
  have hR0 : ∀ j, aeval (ξ j) R0 = u j := by
    intro j
    simp only [R0, map_sum, map_mul]
    rw [Finset.sum_eq_single j]
    · have h1 : aeval (ξ j) (b j) * aeval (ξ j) (∏ k ∈ univ.erase j, minpoly F (ξ k)) = 1 := by
        have h2 : b j * (∏ k ∈ univ.erase j, minpoly F (ξ k))
            = 1 - a j * minpoly F (ξ j) := by linear_combination hab j
        have h3 := congrArg (aeval (ξ j)) h2
        simpa [map_mul, minpoly.aeval] using h3
      rw [h1, mul_one, hp0]
    · intro i _ hij
      have h0 : aeval (ξ j) (∏ k ∈ univ.erase i, minpoly F (ξ k)) = 0 := by
        rw [map_prod]
        exact Finset.prod_eq_zero (Finset.mem_erase.2 ⟨hij.symm, mem_univ j⟩) (minpoly.aeval F (ξ j))
      rw [h0, mul_zero, mul_zero]
    · intro h; exact absurd (mem_univ j) h
  have hMtotMonic : (∏ i, minpoly F (ξ i)).Monic := monic_prod_of_monic _ _ (fun i _ => hMonic i)
  have hMtotRoot : ∀ j, aeval (ξ j) (∏ i, minpoly F (ξ i)) = 0 := fun j => by
    rw [map_prod]
    exact Finset.prod_eq_zero (mem_univ j) (minpoly.aeval F (ξ j))
  refine ⟨R0 %ₘ (∏ i, minpoly F (ξ i)), ?_, fun j => ?_⟩
  · have h := degree_modByMonic_lt R0 hMtotMonic
    rw [degree_eq_natDegree hMtotMonic.ne_zero,
      natDegree_prod_of_monic _ _ (fun i _ => hMonic i)] at h
    exact h
  · rw [aeval_modByMonic_eq_self_of_root hMtotMonic (hMtotRoot j), hR0]

end CRT

section Mixed

variable {F E : Type*} [Field F] [Field E] [Algebra F E] [FiniteDimensional F E]

/-- **Mixed interpolation.**  Prescribe the values of a polynomial at distinct base-field nodes
`x j` and at extension points `ξ i` (pairwise coprime minimal polynomials, `F[ξ i] = E`, none of them
equal to a node).  There is a solution of degree below `#nodes + Σ deg (minpoly (ξ i))`. -/
theorem exists_poly_mixed {ι : Type*} [Fintype ι] [DecidableEq ι] {m : ℕ} (x : ι → F)
    (hx : Function.Injective x) (ξ : Fin m → E)
    (hgen : ∀ i, Function.Surjective (aeval (ξ i) : F[X] →ₐ[F] E))
    (hcop : ∀ i j, i ≠ j → IsCoprime (minpoly F (ξ i)) (minpoly F (ξ j)))
    (hout : ∀ i j, ξ i ≠ algebraMap F E (x j)) (tF : ι → F) (u : Fin m → E) :
    ∃ p : F[X], p.degree < ((Fintype.card ι + ∑ i, (minpoly F (ξ i)).natDegree : ℕ) : WithBot ℕ) ∧
      (∀ j, p.eval (x j) = tF j) ∧ ∀ i, aeval (ξ i) p = u i := by
  classical
  -- the vanishing polynomial of the nodes
  let V : F[X] := ∏ j, (X - C (x j))
  have hVmonic : V.Monic := monic_prod_of_monic _ _ (fun j _ => monic_X_sub_C (x j))
  have hVdeg : V.natDegree = Fintype.card ι := by
    simp only [V]
    rw [natDegree_prod_of_monic _ _ (fun j _ => monic_X_sub_C (x j))]
    simp
  have hVeval : ∀ j, V.eval (x j) = 0 := fun j => by
    simp only [V, eval_prod]
    exact Finset.prod_eq_zero (mem_univ j) (by simp)
  have hVξ : ∀ i, aeval (ξ i) V ≠ 0 := by
    intro i
    simp only [V, map_prod, map_sub, aeval_X, aeval_C]
    refine Finset.prod_ne_zero_iff.2 (fun j _ => sub_ne_zero.2 (hout i j))
  -- the base-field part
  let p1 : F[X] := Lagrange.interpolate (Finset.univ : Finset ι) x tF
  have hp1deg : p1.degree < (Fintype.card ι : WithBot ℕ) := by
    have := Lagrange.degree_interpolate_lt (s := (Finset.univ : Finset ι)) (v := x) tF
      (fun a _ b _ h => hx h)
    simpa using this
  have hp1eval : ∀ j, p1.eval (x j) = tF j := fun j =>
    Lagrange.eval_interpolate_at_node tF (fun a _ b _ h => hx h) (mem_univ j)
  -- the correction supported away from the nodes, solved by CRT
  obtain ⟨S, hSdeg, hS⟩ := exists_poly_crt ξ hgen hcop
    (fun i => (u i - aeval (ξ i) p1) / aeval (ξ i) V)
  refine ⟨p1 + V * S, ?_, fun j => ?_, fun i => ?_⟩
  · have hVdeg' : V.degree = (Fintype.card ι : WithBot ℕ) := by
      rw [degree_eq_natDegree hVmonic.ne_zero, hVdeg]
    have hmul : (V * S).degree < ((Fintype.card ι + ∑ i, (minpoly F (ξ i)).natDegree : ℕ) : WithBot ℕ) := by
      by_cases hS0 : S = 0
      · rw [hS0, mul_zero, degree_zero]; exact WithBot.bot_lt_coe _
      · rw [degree_mul, hVdeg']
        have hSnat : S.degree = (S.natDegree : WithBot ℕ) := degree_eq_natDegree hS0
        rw [hSnat] at hSdeg ⊢
        have hlt : S.natDegree < ∑ i, (minpoly F (ξ i)).natDegree := by exact_mod_cast hSdeg
        have : Fintype.card ι + S.natDegree < Fintype.card ι + ∑ i, (minpoly F (ξ i)).natDegree := by omega
        exact_mod_cast this
    refine lt_of_le_of_lt (degree_add_le _ _) (max_lt ?_ hmul)
    refine lt_of_lt_of_le hp1deg ?_
    exact_mod_cast Nat.le_add_right _ _
  · rw [eval_add, eval_mul, hVeval, zero_mul, add_zero, hp1eval]
  · rw [map_add, map_mul, hS i]
    have := hVξ i
    field_simp

end Mixed

section MaskMap

variable {F E : Type*} [Field F] [Field E] [Algebra F E] [FiniteDimensional F E]

/-- The **reveal map of one masked column**: the mask `r` (coefficients of `R`) contributes
`Z(y) * R(y)` at each base-field node `x j` and `Z(ξ i) * R(ξ i)` at each extension point `ξ i`
(`zx j = Z(x j)`, `zξ i = Z(ξ i)`).  The revealed values are this plus the fixed witness part. -/
noncomputable def maskMap (N : ℕ) {ι : Type*} (m : ℕ) (x zx : ι → F) (ξ zξ : Fin m → E) :
    (Fin N → F) →+ ((ι → F) × (Fin m → E)) where
  toFun r := (fun j => zx j * (polyOf r).eval (x j), fun i => zξ i * aeval (ξ i) (polyOf r))
  map_zero' := by
    refine Prod.ext (funext fun j => ?_) (funext fun i => ?_) <;> simp
  map_add' := by
    intro r s
    refine Prod.ext (funext fun j => ?_) (funext fun i => ?_) <;>
      simp [polyOf_add, mul_add]

/-- The evaluations of the mask polynomial itself (no vanishing factor) at the revealed points. -/
noncomputable def evVec (N : ℕ) {ι : Type*} (m : ℕ) (x : ι → F) (ξ : Fin m → E) :
    (Fin N → F) →ₗ[F] ((ι → F) × (Fin m → E)) where
  toFun r := (fun j => (polyOf r).eval (x j), fun i => aeval (ξ i) (polyOf r))
  map_add' := by
    intro r s
    refine Prod.ext (funext fun j => ?_) (funext fun i => ?_) <;> simp [polyOf_add]
  map_smul' := by
    intro c r
    refine Prod.ext (funext fun j => ?_) (funext fun i => ?_)
    · show (polyOf (c • r)).eval (x j) = c * (polyOf r).eval (x j)
      rw [polyOf_smul, eval_mul, eval_C]
    · show aeval (ξ i) (polyOf (c • r)) = c • aeval (ξ i) (polyOf r)
      rw [polyOf_smul, map_mul, aeval_C, Algebra.smul_def]

/-- The reveal map is the vanishing-polynomial values times the mask evaluations, point by point. -/
theorem maskMap_eq_mul (N : ℕ) {ι : Type*} (m : ℕ) (x zx : ι → F) (ξ zξ : Fin m → E)
    (r : Fin N → F) :
    maskMap N m x zx ξ zξ r = (zx, zξ) * evVec N m x ξ r := by
  refine Prod.ext (funext fun j => ?_) (funext fun i => ?_) <;> rfl

/-- The reveal map of a whole matrix: every column has its own mask, its own vanishing values, and
the revealed points are shared. -/
noncomputable def maskMapMat (N : ℕ) {ι : Type*} (m : ℕ) {Cols : Type*} [Fintype Cols]
    [DecidableEq Cols] (x : ι → F) (zx : Cols → ι → F) (ξ : Fin m → E) (zξ : Cols → Fin m → E) :
    (Cols → Fin N → F) →+ (Cols → (ι → F) × (Fin m → E)) :=
  Pi.addMonoidHom fun c =>
    (maskMap N m x (zx c) ξ (zξ c)).comp (Pi.evalAddMonoidHom (fun _ : Cols => Fin N → F) c)

theorem maskMapMat_apply (N : ℕ) {ι : Type*} (m : ℕ) {Cols : Type*} [Fintype Cols]
    [DecidableEq Cols] (x : ι → F) (zx : Cols → ι → F) (ξ : Fin m → E) (zξ : Cols → Fin m → E)
    (rs : Cols → Fin N → F) (c : Cols) :
    maskMapMat N m x zx ξ zξ rs c = maskMap N m x (zx c) ξ (zξ c) (rs c) := rfl

/-- **Surjectivity of the reveal map** (the budget lemma): if `Z` is nonzero at every revealed point
and `#nodes + Σ deg (minpoly ξ_i) ≤ N`, every pattern of revealed values is hit by exactly the same
number of masks. -/
theorem maskMap_surjective {N : ℕ} {ι : Type*} [Fintype ι] [DecidableEq ι] {m : ℕ}
    (x zx : ι → F) (ξ zξ : Fin m → E) (hx : Function.Injective x) (hzx : ∀ j, zx j ≠ 0)
    (hzξ : ∀ i, zξ i ≠ 0)
    (hgen : ∀ i, Function.Surjective (aeval (ξ i) : F[X] →ₐ[F] E))
    (hcop : ∀ i j, i ≠ j → IsCoprime (minpoly F (ξ i)) (minpoly F (ξ j)))
    (hout : ∀ i j, ξ i ≠ algebraMap F E (x j))
    (hN : Fintype.card ι + ∑ i, (minpoly F (ξ i)).natDegree ≤ N) :
    Function.Surjective (maskMap N m x zx ξ zξ) := by
  rintro ⟨tF, tE⟩
  obtain ⟨p, hpdeg, hpF, hpE⟩ := exists_poly_mixed x hx ξ hgen hcop hout
    (fun j => tF j / zx j) (fun i => tE i / zξ i)
  have hpdeg' : p.degree < (N : WithBot ℕ) :=
    lt_of_lt_of_le hpdeg (by exact_mod_cast hN)
  obtain ⟨r, hr⟩ := exists_polyOf p hpdeg'
  refine ⟨r, Prod.ext (funext fun j => ?_) (funext fun i => ?_)⟩
  · show zx j * (polyOf r).eval (x j) = tF j
    rw [hr, hpF]; field_simp [hzx j]
  · show zξ i * aeval (ξ i) (polyOf r) = tE i
    rw [hr, hpE]; field_simp [hzξ i]

theorem maskMapMat_surjective {N : ℕ} {ι : Type*} [Fintype ι] [DecidableEq ι] {m : ℕ}
    {Cols : Type*} [Fintype Cols] [DecidableEq Cols]
    (x : ι → F) (zx : Cols → ι → F) (ξ : Fin m → E) (zξ : Cols → Fin m → E)
    (hx : Function.Injective x) (hzx : ∀ c j, zx c j ≠ 0) (hzξ : ∀ c i, zξ c i ≠ 0)
    (hgen : ∀ i, Function.Surjective (aeval (ξ i) : F[X] →ₐ[F] E))
    (hcop : ∀ i j, i ≠ j → IsCoprime (minpoly F (ξ i)) (minpoly F (ξ j)))
    (hout : ∀ i j, ξ i ≠ algebraMap F E (x j))
    (hN : Fintype.card ι + ∑ i, (minpoly F (ξ i)).natDegree ≤ N) :
    Function.Surjective (maskMapMat N m x zx ξ zξ) := by
  intro t
  choose rs hrs using fun c =>
    maskMap_surjective x (zx c) ξ (zξ c) hx (hzx c) (hzξ c) hgen hcop hout hN (t c)
  exact ⟨rs, funext fun c => by rw [maskMapMat_apply]; exact hrs c⟩

section Uniform

variable [Fintype F] [Fintype E]

/-- **Masked evaluation uniformity (one column).**  Whatever the witness part `a` (the values of
`P0` at the revealed points), the revealed values of `P = P0 + Z * R` are exactly uniform when the
mask `R` is uniform: the distribution does not depend on `a`. -/
theorem masked_column_uniform {N : ℕ} {ι : Type*} [Fintype ι] [DecidableEq ι] {m : ℕ}
    (x zx : ι → F) (ξ zξ : Fin m → E) (hx : Function.Injective x) (hzx : ∀ j, zx j ≠ 0)
    (hzξ : ∀ i, zξ i ≠ 0)
    (hgen : ∀ i, Function.Surjective (aeval (ξ i) : F[X] →ₐ[F] E))
    (hcop : ∀ i j, i ≠ j → IsCoprime (minpoly F (ξ i)) (minpoly F (ξ j)))
    (hout : ∀ i j, ξ i ≠ algebraMap F E (x j))
    (hN : Fintype.card ι + ∑ i, (minpoly F (ξ i)).natDegree ≤ N)
    (a : (ι → F) × (Fin m → E)) :
    (unif (Fin N → F)).map (fun r => maskMap N m x zx ξ zξ r + a) = unif ((ι → F) × (Fin m → E)) :=
  map_unif_affine _ (maskMap_surjective x zx ξ zξ hx hzx hzξ hgen hcop hout hN) a

/-- **Independent columns.**  A whole matrix of independently masked columns is jointly uniform.
Each column has its own vanishing-polynomial values (`zx c`, `zξ c`, nonzero) and its own witness part
(`a c`); the revealed points are shared. -/
theorem masked_columns_uniform {N : ℕ} {ι : Type*} [Fintype ι] [DecidableEq ι] {m : ℕ}
    {Cols : Type*} [Fintype Cols] [DecidableEq Cols]
    (x : ι → F) (zx : Cols → ι → F) (ξ : Fin m → E) (zξ : Cols → Fin m → E)
    (hx : Function.Injective x) (hzx : ∀ c j, zx c j ≠ 0)
    (hzξ : ∀ c i, zξ c i ≠ 0)
    (hgen : ∀ i, Function.Surjective (aeval (ξ i) : F[X] →ₐ[F] E))
    (hcop : ∀ i j, i ≠ j → IsCoprime (minpoly F (ξ i)) (minpoly F (ξ j)))
    (hout : ∀ i j, ξ i ≠ algebraMap F E (x j))
    (hN : Fintype.card ι + ∑ i, (minpoly F (ξ i)).natDegree ≤ N)
    (a : Cols → (ι → F) × (Fin m → E)) :
    (unif (Cols → Fin N → F)).map
        (fun rs c => maskMap N m x (zx c) ξ (zξ c) (rs c) + a c)
      = unif (Cols → (ι → F) × (Fin m → E)) :=
  map_unif_pi_affine (fun c => maskMap N m x (zx c) ξ (zξ c))
    (fun c => maskMap_surjective x (zx c) ξ (zξ c) hx (hzx c) (hzξ c) hgen hcop hout hN) a

end Uniform

/-- The mask budget in terms of the extension degree: `m` extension points cost at most
`m * [E : F]` base-field functionals. -/
theorem budget_of_finrank {ι : Type*} [Fintype ι] {m N : ℕ} (ξ : Fin m → E)
    (h : Fintype.card ι + m * Module.finrank F E ≤ N) :
    Fintype.card ι + ∑ i, (minpoly F (ξ i)).natDegree ≤ N := by
  have h1 : ∀ i, (minpoly F (ξ i)).natDegree ≤ Module.finrank F E := fun i => minpoly.natDegree_le _
  have h2 : ∑ i, (minpoly F (ξ i)).natDegree ≤ m * Module.finrank F E := by
    calc ∑ i, (minpoly F (ξ i)).natDegree ≤ ∑ _i : Fin m, Module.finrank F E :=
          Finset.sum_le_sum (fun i _ => h1 i)
      _ = m * Module.finrank F E := by simp
  omega

end MaskMap

end TacitPrivacy
