import Mathlib
import TacitPrivacy.Pads
import TacitPrivacy.MaskedEval

/-!
# The families of the block wrap as pad blocks

Each revealed family of the wrap proof has the form "offset + (matrix of the challenges) * (fresh pad
cells)".  This file gives, for every family, the block (`Blk`) and proves that its pad map is onto
exactly under the nondegeneracy condition that the verifier enforces:

| family                                   | block                  | onto iff                                   |
|------------------------------------------|------------------------|--------------------------------------------|
| column openings (2 points, 10 random rows) | `matBlk` (base-field matrix) | the rank check of `random_rows_hide` passes |
| zerocheck skip / round, jagged, GKR message | `scalarBlk` (scalar `ρ·2^f`, `ρ·h`) | the scalar is nonzero (`ρ ≠ 0` check)     |
| GKR layer values                         | `layerBlk`             | `Z ≠ 0` (the last-bound challenge is not 0 or 1) |
| stripe blinds                            | `idBlk`                | always                                     |
| WHIR seeds (answers to queries)          | `seedBlk`              | queries ≤ seeds, distinct domain points    |

The GKR virtual leaves are not an additive pad (the masks multiply); `virtual_leaf_hides` treats them
separately.

None of this reads the Rust code; the sizes and the nondegeneracy checks are tied to the code in
`Wrap.lean` through `WrapParams.lean`.
-/

open Polynomial
open scoped BigOperators

set_option linter.unusedSectionVars false

namespace TacitPrivacy

section Scalar

variable {K : Type} [Field K] [Fintype K]

/-- Multiplication of `n` cells by one scalar: the pad matrix `ρ · 2^f · I` of a zerocheck round, `ρ · I`
of a GKR round message, `ρ_J · h` of a jagged round. -/
def scalarHom (n : ℕ) (c : K) : (Fin n → K) →+ (Fin n → K) :=
  AddMonoidHom.mk' (fun v => c • v) (fun a b => smul_add c a b)

theorem scalarHom_surjective (n : ℕ) {c : K} (hc : c ≠ 0) : Function.Surjective (scalarHom n c) := by
  intro w
  refine ⟨c⁻¹ • w, ?_⟩
  show c • (c⁻¹ • w) = w
  rw [smul_smul, mul_inv_cancel₀ hc, one_smul]

/-- `n` fresh cells scaled by a nonzero scalar. -/
def scalarBlk (n : ℕ) (c : K) (hc : c ≠ 0) : Blk where
  V := Fin n → K
  W := Fin n → K
  L := scalarHom n c
  surj := scalarHom_surjective n hc

/-- With a zero scalar the pad vanishes (`n ≥ 1`, nontrivial field): the map is not onto.  This is why the
verifier refuses `ρ = 0`. -/
theorem scalarHom_zero_not_surjective {n : ℕ} (hn : 0 < n) :
    ¬ Function.Surjective (scalarHom n (0 : K)) := by
  intro h
  obtain ⟨v, hv⟩ := h (fun _ => 1)
  have := congrFun hv ⟨0, hn⟩
  simp [scalarHom] at this

end Scalar

section Matrix

variable {K : Type} [Field K]

/-- A matrix of full row rank maps onto (the rank check of the verifier is `rank = number of rows`). -/
theorem surjective_mulVec_of_rank {ι κ : Type} [Fintype ι] [Fintype κ] [DecidableEq ι]
    [DecidableEq κ] (A : Matrix ι κ K) (h : A.rank = Fintype.card ι) :
    Function.Surjective A.mulVec := by
  have hrange : LinearMap.range A.mulVecLin = ⊤ := by
    apply Submodule.eq_top_of_finrank_eq
    rw [Module.finrank_fintype_fun_eq_card]
    exact h
  intro y
  have hy : y ∈ LinearMap.range A.mulVecLin := by rw [hrange]; trivial
  obtain ⟨x, hx⟩ := hy
  exact ⟨x, hx⟩

/-- The additive map `r ↦ A r`. -/
def mulVecHom {ι κ : Type} [Fintype κ] (A : Matrix ι κ K) : (κ → K) →+ (ι → K) :=
  AddMonoidHom.mk' (fun v => A.mulVec v) (Matrix.mulVec_add A)

variable [Fintype K]

/-- **Column openings.**  The `2·DIM` base coordinates of a column's two openings are `A w + B r`, with
`r` the column's random-row cells and `B` the matrix of the weights; the block is onto exactly when
`B` has full row rank. -/
def matBlk {ι κ : Type} [Fintype ι] [Fintype κ] [DecidableEq ι] [DecidableEq κ] (A : Matrix ι κ K)
    (h : A.rank = Fintype.card ι) : Blk where
  V := κ → K
  W := ι → K
  L := mulVecHom A
  surj := surjective_mulVec_of_rank A h

/-- A matrix with a zero row cannot be onto: if the random rows lose one dimension (rank 9 against 10),
the openings are not uniform. -/
theorem mulVecHom_not_surjective_of_zero_row {n n' : ℕ} [Nontrivial K]
    (A : Matrix (Fin (n + 1)) (Fin n') K)
    (hA : ∀ j, A (Fin.last n) j = 0) : ¬ Function.Surjective (mulVecHom A) := by
  intro h
  obtain ⟨v, hv⟩ := h (fun _ => 1)
  have := congrFun hv (Fin.last n)
  simp [mulVecHom, Matrix.mulVec, dotProduct, hA] at this

end Matrix

section Layer

variable {K : Type} [Field K] [Fintype K]

/-- The layer mask of one GKR round on one of the two children: the pad `(a₀, a₁)` shifts the value at
`h = 0` by `Z a₀` and at `h = 1` by `Z (a₀ + a₁)`. -/
def layerHom (Z : K) : (K × K) →+ (K × K) :=
  AddMonoidHom.mk' (fun p => (Z * p.1, Z * (p.1 + p.2))) (by
    intro a b
    refine Prod.ext ?_ ?_
    · simp only [Prod.fst_add]; ring
    · simp only [Prod.fst_add, Prod.snd_add]; ring)

theorem layerHom_surjective {Z : K} (hZ : Z ≠ 0) : Function.Surjective (layerHom Z) := by
  rintro ⟨s0, s1⟩
  refine ⟨(s0 / Z, s1 / Z - s0 / Z), ?_⟩
  refine Prod.ext ?_ ?_
  · show Z * (s0 / Z) = s0
    field_simp
  · show Z * (s0 / Z + (s1 / Z - s0 / Z)) = s1
    field_simp

/-- With `Z = 0` the layer mask does nothing. -/
theorem layerHom_zero_not_surjective [Nontrivial K] : ¬ Function.Surjective (layerHom (0 : K)) := by
  intro h
  obtain ⟨v, hv⟩ := h (1, 1)
  have := congrArg Prod.fst hv
  simp [layerHom] at this

/-- The two children (numerator and denominator) of one GKR layer: four pad cells `a₀ a₁ b₀ b₁`, four
revealed shifts. -/
def pairBlk (Z : K) (hZ : Z ≠ 0) : Blk where
  V := K × K
  W := K × K
  L := layerHom Z
  surj := layerHom_surjective hZ

/-- **GKR layer values.**  `ñ_h = n_h + Z (a₀ + a₁ h)`, `d̃_h = d_h + Z (b₀ + b₁ h)`. -/
def layerBlk (Z : K) (hZ : Z ≠ 0) : Blk := (pairBlk Z hZ).prod (pairBlk Z hZ)

end Layer

section Blind

/-- **Stripe blinds** `v_j = ⟨eq, S_j⟩ + δ_j`: the blind is added as it is. -/
def idBlk (A : Type) [AddCommGroup A] [Fintype A] : Blk where
  V := A
  W := A
  L := AddMonoidHom.id A
  surj := Function.surjective_id

end Blind

section Seeds

variable {K : Type} [Field K] [Fintype K] {ι : Type} [Fintype ι] [DecidableEq ι]

/-- A row of a hiding oracle is `seed(X) + X^T · (message)(X)`, the seeds being the `T` low coefficients.
The answers at the opened domain points `x j` are the message part plus `seed(x j)`: this is the map from
the seeds to the answers (plain Vandermonde). -/
noncomputable def seedHom (T : ℕ) (x : ι → K) : (Fin T → K) →+ (ι → K) where
  toFun s := fun j => (polyOf s).eval (x j)
  map_zero' := by
    funext j
    simp [polyOf]
  map_add' := by
    intro r s
    funext j
    simp [polyOf_add]

/-- **Seeds hide the opened positions** (Vandermonde): if the opened domain points are distinct and there
are at least as many seeds as opened points, every pattern of answers is hit equally often.  The code
draws `queries + 1` seeds for `queries` opened points. -/
theorem seedHom_surjective {T : ℕ} (x : ι → K) (hx : Function.Injective x)
    (hT : Fintype.card ι ≤ T) : Function.Surjective (seedHom T x) := by
  intro t
  obtain ⟨r, hr⟩ := maskMap_surjective (F := K) (E := K) (N := T) (m := 0) x (fun _ => 1)
    (fun i => i.elim0) (fun i => i.elim0) hx (fun _ => one_ne_zero) (fun i => i.elim0)
    (fun i => i.elim0) (fun i => i.elim0) (fun i => i.elim0) (by simpa using hT)
    (t, fun i => i.elim0)
  refine ⟨r, ?_⟩
  funext j
  have := congrArg (fun p => p.1 j) hr
  simpa [maskMap, seedHom] using this

/-- **WHIR seeds.**  The block of the answers to the opened points of one row. -/
noncomputable def seedBlk (T : ℕ) (x : ι → K) (hx : Function.Injective x) (hT : Fintype.card ι ≤ T) :
    Blk where
  V := Fin T → K
  W := ι → K
  L := seedHom T x
  surj := seedHom_surjective x hx hT

/-- With fewer seeds than opened points the answers are not uniform (a counting argument: fewer seed
vectors than answer patterns). -/
theorem seedHom_not_surjective {T : ℕ} (x : ι → K) (hT : T < Fintype.card ι) :
    ¬ Function.Surjective (seedHom T x) := by
  intro h
  have h1 := Fintype.card_le_of_surjective _ h
  rw [Fintype.card_fun, Fintype.card_fun, Fintype.card_fin] at h1
  have hK : 1 < Fintype.card K := Fintype.one_lt_card
  have h2 : Fintype.card K ^ T < Fintype.card K ^ Fintype.card ι := Nat.pow_lt_pow_right hK hT
  exact absurd h1 (not_le.2 h2)

end Seeds

section Virtual

variable {E : Type} [Field E] [Fintype E] [DecidableEq E]

/-- Nonzero field elements. -/
abbrev NZ (E : Type) [Field E] : Type := {a : E // a ≠ 0}

instance : Nonempty (NZ E) := ⟨⟨1, one_ne_zero⟩⟩

/-- **The GKR virtual leaves** (three masks `p, u₀, u₁`): the top layer of the extended output holds
`n'₀ = u₀ (n₀ + p d₀)`, `d'₀ = u₀ d₀`, `n'₁ = u₁ (n₁ − p d₁)`, `d'₁ = u₁ d₁` for the real fraction sums
`(n_h, d_h)`.  The first coordinate triple `(d'₀, d'₁, n'₀)` as a function of the masks, for fixed real
values. -/
def virtMap (n0 d0 d1 : E) (hd0 : d0 ≠ 0) (hd1 : d1 ≠ 0) :
    ((NZ E × NZ E) × E) ≃ ((NZ E × NZ E) × E) where
  toFun x := ((⟨x.1.1.1 * d0, mul_ne_zero x.1.1.2 hd0⟩, ⟨x.1.2.1 * d1, mul_ne_zero x.1.2.2 hd1⟩),
    x.1.1.1 * (n0 + x.2 * d0))
  invFun y := ((⟨y.1.1.1 / d0, div_ne_zero y.1.1.2 hd0⟩, ⟨y.1.2.1 / d1, div_ne_zero y.1.2.2 hd1⟩),
    (y.2 / (y.1.1.1 / d0) - n0) / d0)
  left_inv x := by
    obtain ⟨⟨⟨u0, hu0⟩, ⟨u1, hu1⟩⟩, p⟩ := x
    refine Prod.ext (Prod.ext (Subtype.ext ?_) (Subtype.ext ?_)) ?_
    · show u0 * d0 / d0 = u0
      field_simp
    · show u1 * d1 / d1 = u1
      field_simp
    · show (u0 * (n0 + p * d0) / (u0 * d0 / d0) - n0) / d0 = p
      field_simp
  right_inv y := by
    obtain ⟨⟨⟨a, ha⟩, ⟨b, hb⟩⟩, c⟩ := y
    refine Prod.ext (Prod.ext (Subtype.ext ?_) (Subtype.ext ?_)) ?_
    · show a / d0 * d0 = a
      field_simp
    · show b / d1 * d1 = b
      field_simp
    · show a / d0 * (n0 + (c / (a / d0) - n0) / d0 * d0) = c
      field_simp
      ring

/-- **Virtual leaves hide the real fraction sums** (on accepted transcripts: the verifier refuses a zero top
denominator, i.e. `u₀ u₁ ≠ 0` and `d₀ d₁ ≠ 0`).  For every real numerator `n₀` and nonzero denominators
`d₀, d₁`, the revealed triple `(d'₀, d'₁, n'₀)` is exactly uniform on `NZ × NZ × E`, whatever the real
values: the fourth value `n'₁` is then fixed by the public balance (`virtual_leaf_fourth`). -/
theorem virtual_leaf_hides (n0 d0 d1 : E) (hd0 : d0 ≠ 0) (hd1 : d1 ≠ 0) :
    (unif ((NZ E × NZ E) × E)).map (virtMap n0 d0 d1 hd0 hd1) = unif ((NZ E × NZ E) × E) :=
  map_unif_equiv (virtMap n0 d0 d1 hd0 hd1)

/-- The fourth top-layer value is determined by the other three and the public sum `S = n₀/d₀ + n₁/d₁`
(the balance the verifier checks): no new information. -/
theorem virtual_leaf_fourth (n0 d0 n1 d1 u0 u1 p S : E) (hd0 : d0 ≠ 0) (hd1 : d1 ≠ 0) (hu0 : u0 ≠ 0)
    (hS : n0 / d0 + n1 / d1 = S) :
    u1 * (n1 - p * d1) = (u1 * d1) * (S - (u0 * (n0 + p * d0)) / (u0 * d0)) := by
  rw [← hS]
  field_simp
  ring

end Virtual

end TacitPrivacy
