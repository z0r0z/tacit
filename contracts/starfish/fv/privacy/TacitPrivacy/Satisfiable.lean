import Mathlib
import TacitPrivacy.SpendReal

/-!
# Can the hypotheses of the spend theorem all hold at once?  (non-vacuity)

`spend_opening_layer_hides_real` says: *for every* choice of data satisfying a list of hypotheses, the
law of the revealed values equals the simulator's.  A theorem of that shape would be empty if the list
could not be met.  This file proves that it can, at the real sizes:

* `hAIR_satisfiable`: the quotient identity `hAIR` can always be met.  Whatever the circuit function
  `Φ`, the trace witness `aT` and the first `n` quotient chunks are, there is a last chunk making `hAIR`
  true (`last_chunk_formula` says it is then the only one).
* `exists_goodPts`: for every finite field `F` and every extension `E` of prime degree, `m` out-of-domain
  points that are *good* (`GoodPts`) and avoid a given finite set `B` exist as soon as
  `|F| + [E:F] * m + |B| ≤ |E|`.
  `aeval_surjective_of_not_mem_range` is the fact behind it: in a prime-degree extension every element
  outside the base field generates the extension (so the `gen` field of `GoodPts` is just `ξ ∉ F`).
* `spend_hypotheses_satisfiable`: the hypotheses of `spend_opening_layer_hides_real`, all at once, at the
  real sizes (`2 * NUM_QUERIES` distinct trace nodes, `NUM_QUERIES` distinct quotient nodes,
  `ROUND_TRACE_POINTS` and `ROUND_QUOT_POINTS` good out-of-domain points, `QUOTIENT_CHUNKS` chunks), for every
  finite field with at least `NUM_QUERIES + QUOTIENT_CHUNKS * ROWS` elements and every degree-`EXT`
  extension.  The vanishing values it uses are the genuine values `(y/s)^ROWS - 1` of the vanishing
  polynomial of a coset `s·H` of the subgroup `H` of order `ROWS` (the trace domain has `s = 1`; the quotient
  domain is made of cosets), at nodes and points that avoid its zeros, so the nonzero conditions are
  met by the real kind of value and not only by dummy numbers.

What this does not say: that the *real* challenges are good (the probability is argued in the README, not
proved here), that the real circuit satisfies `hAIR` with a public `Φ` (assumption M7), or anything about
the real field beyond its size (the base field of the real proof has `2130706433` elements, far above
the bound used here).
-/

open Polynomial Finset
open scoped BigOperators

set_option linter.unusedSectionVars false

namespace TacitPrivacy

open Params

/-! ## 1. The quotient identity can always be met -/

section LastChunk

variable {F : Type*} [Field F] {K : Type*} [CommRing K] [Algebra F K]

/-- **A last chunk always exists.**  Given the first `n` chunks `low`, the weights `c` (last one nonzero),
the vanishing values `w` with inverses `winv`, and any target `Φ`, the last chunk
`w_last * c_last⁻¹ • (Φ - ∑_{k<n} c_k • (winv_k * low_k))` makes `∑ c_k • (winv_k * q_k) = Φ` true. -/
theorem exists_last_chunk {n : ℕ} (c : Fin (n + 1) → F) (hc : c (Fin.last n) ≠ 0)
    (w winv : Fin (n + 1) → K) (hw : ∀ k, w k * winv k = 1) (Φ : K) (low : Fin n → K) :
    ∃ q : Fin (n + 1) → K, (∀ k : Fin n, q k.castSucc = low k) ∧
      ∑ k : Fin (n + 1), c k • (winv k * q k) = Φ := by
  refine ⟨Fin.snoc (α := fun _ => K) low
    (w (Fin.last n) * ((c (Fin.last n))⁻¹ •
      (Φ - ∑ k : Fin n, c k.castSucc • (winv k.castSucc * low k)))), ?_, ?_⟩
  · intro k
    simp
  · rw [Fin.sum_univ_castSucc]
    simp only [Fin.snoc_castSucc, Fin.snoc_last]
    generalize hS : ∑ k : Fin n, c k.castSucc • (winv k.castSucc * low k) = S
    have h1 : winv (Fin.last n) * (w (Fin.last n) * ((c (Fin.last n))⁻¹ • (Φ - S)))
        = (c (Fin.last n))⁻¹ • (Φ - S) := by
      rw [← mul_assoc, mul_comm (winv (Fin.last n)) (w (Fin.last n)), hw, one_mul]
    rw [h1, smul_smul, mul_inv_cancel₀ hc, one_smul]
    abel

end LastChunk

section HAIR

variable {F E : Type*} [Field F] [Fintype F] [Field E] [Fintype E] [Algebra F E] [FiniteDimensional F E]
  {ColsT RT Dq U : Type*} [Fintype ColsT] [DecidableEq ColsT] [Fintype RT] [DecidableEq RT]
  [Fintype Dq] [DecidableEq Dq] [Fintype U] [Nonempty U]
  {ιT ιQ : Type*} [Fintype ιT] [DecidableEq ιT] [Fintype ιQ] [DecidableEq ιQ] {mT mQ : ℕ}
  {N N2 n : ℕ}

/-- The quotient identity `hAIR` of `opening_layer_hides` (the same expression) as a predicate. -/
def QuotientIdentity (xT : ιT → F) (zvT : Vals F E ιT mT) (ξT : Fin mT → E)
    (zvQ : Fin (n + 1) → Vals F E ιQ mQ) (c : Fin (n + 1) → F)
    (Φ : (ColsT → Vals F E ιT mT) → Dq → Vals F E ιQ mQ) (aT : ColsT → Vals F E ιT mT)
    (aQ : Early F ColsT RT U N N2 → Fin (n + 1) × Dq → Vals F E ιQ mQ) : Prop :=
  ∀ x d, ∑ k : Fin (n + 1), c k • (vinv (zvQ k) * aQ x (k, d)) = Φ (traceReveal xT zvT ξT aT x).1 d

/-- **The quotient identity `hAIR` is satisfiable, for every circuit function `Φ`, every trace witness
`aT` and every choice of the first `n` quotient chunks** (which may depend on all earlier randomness).
The last chunk is the one given by the public formula of `last_chunk_formula`. -/
theorem hAIR_satisfiable
    (xT : ιT → F) (zvT : Vals F E ιT mT) (ξT : Fin mT → E)
    (zvQ : Fin (n + 1) → Vals F E ιQ mQ) (c : Fin (n + 1) → F) (hc : c (Fin.last n) ≠ 0)
    (hzQ1 : ∀ k j, (zvQ k).1 j ≠ 0) (hzQ2 : ∀ k i, (zvQ k).2 i ≠ 0)
    (Φ : (ColsT → Vals F E ιT mT) → Dq → Vals F E ιQ mQ) (aT : ColsT → Vals F E ιT mT)
    (low : Early F ColsT RT U N N2 → Fin n × Dq → Vals F E ιQ mQ) :
    ∃ aQ : Early F ColsT RT U N N2 → Fin (n + 1) × Dq → Vals F E ιQ mQ,
      (∀ x k d, aQ x (k.castSucc, d) = low x (k, d)) ∧
      QuotientIdentity (RT := RT) xT zvT ξT zvQ c Φ aT aQ := by
  classical
  have hw : ∀ k, zvQ k * vinv (zvQ k) = 1 := fun k => mul_vinv _ (hzQ1 k) (hzQ2 k)
  choose q hq1 hq2 using fun (x : Early F ColsT RT U N N2) (d : Dq) =>
    exists_last_chunk c hc zvQ (fun k => vinv (zvQ k)) hw
      (Φ (traceReveal xT zvT ξT aT x).1 d) (fun k => low x (k, d))
  exact ⟨fun x kd => q x kd.2 kd.1, fun x k d => hq1 x d k, fun x d => hq2 x d⟩

end HAIR

/-! ## 2. Good out-of-domain points exist -/

section Points

variable {F E : Type*} [Field F] [Field E] [Algebra F E] [FiniteDimensional F E]

/-- **In an extension of prime degree every element outside the base field generates the extension.**
(This is the reason why the README can say that, for the quintic extension, "`ξ` generates `E`" just means
"`ξ` is not in `F`".) -/
theorem aeval_surjective_of_not_mem_range (hp : (Module.finrank F E).Prime) {ξ : E}
    (hξ : ξ ∉ Set.range (algebraMap F E)) : Function.Surjective (aeval ξ : F[X] →ₐ[F] E) := by
  have hint : IsIntegral F ξ := Algebra.IsIntegral.isIntegral ξ
  have hdvd : Module.finrank F (IntermediateField.adjoin F {ξ}) ∣ Module.finrank F E :=
    ⟨Module.finrank (IntermediateField.adjoin F {ξ}) E, (Module.finrank_mul_finrank F _ E).symm⟩
  rcases (Nat.dvd_prime hp).1 hdvd with h1 | h5
  · exfalso
    have hbot : IntermediateField.adjoin F {ξ} = ⊥ := IntermediateField.finrank_eq_one_iff.1 h1
    have hmem : ξ ∈ IntermediateField.adjoin F {ξ} :=
      IntermediateField.subset_adjoin F {ξ} (Set.mem_singleton ξ)
    rw [hbot] at hmem
    exact hξ (IntermediateField.mem_bot.1 hmem)
  · have htop : IntermediateField.adjoin F {ξ} = ⊤ := by
      apply IntermediateField.eq_of_le_of_finrank_eq le_top
      rw [h5, IntermediateField.finrank_top']
    have hrange : (aeval ξ : F[X] →ₐ[F] E).range = ⊤ := by
      rw [← Algebra.adjoin_singleton_eq_range_aeval,
        ← IntermediateField.adjoin_simple_toSubalgebra_of_integral hint, htop]
      exact IntermediateField.top_toSubalgebra
    exact (AlgHom.range_eq_top _).1 hrange

variable [Fintype F] [Fintype E]

/-- **There is always an element that avoids a small set of bad values.**  Outside the base field, outside
`B`, and not a root of the minimal polynomials of the elements chosen so far (each has at most
`finrank F E` roots), provided the field `E` is large enough. -/
theorem exists_avoiding {m : ℕ} (ξ : Fin m → E) (B : Finset E)
    (hcard : Fintype.card F + Module.finrank F E * m + B.card < Fintype.card E) :
    ∃ e : E, e ∉ Set.range (algebraMap F E) ∧ e ∉ B ∧ ∀ i, aeval e (minpoly F (ξ i)) ≠ 0 := by
  classical
  let R : Finset E := Finset.univ.image (algebraMap F E)
  let T : Finset E :=
    Finset.univ.biUnion (fun i : Fin m => ((minpoly F (ξ i)).aroots E).toFinset)
  have hR : R.card ≤ Fintype.card F := by
    calc R.card ≤ (Finset.univ : Finset F).card := Finset.card_image_le
      _ = Fintype.card F := Finset.card_univ
  have hroots : ∀ i : Fin m,
      (((minpoly F (ξ i)).aroots E).toFinset).card ≤ Module.finrank F E := by
    intro i
    calc (((minpoly F (ξ i)).aroots E).toFinset).card
        ≤ Multiset.card ((minpoly F (ξ i)).aroots E) := Multiset.toFinset_card_le _
      _ ≤ ((minpoly F (ξ i)).map (algebraMap F E)).natDegree := Polynomial.card_roots' _
      _ = (minpoly F (ξ i)).natDegree := Polynomial.natDegree_map _
      _ ≤ Module.finrank F E := minpoly.natDegree_le _
  have hT : T.card ≤ Module.finrank F E * m := by
    calc T.card ≤ ∑ i : Fin m, (((minpoly F (ξ i)).aroots E).toFinset).card :=
          Finset.card_biUnion_le
      _ ≤ ∑ _i : Fin m, Module.finrank F E := Finset.sum_le_sum (fun i _ => hroots i)
      _ = Module.finrank F E * m := by simp [mul_comm]
  have hbad : (R ∪ T ∪ B).card < Fintype.card E := by
    have h1 : (R ∪ T ∪ B).card ≤ (R ∪ T).card + B.card := Finset.card_union_le _ _
    have h2 : (R ∪ T).card ≤ R.card + T.card := Finset.card_union_le _ _
    linarith
  have hex : ∃ e : E, e ∉ R ∪ T ∪ B := by
    by_contra hall
    push_neg at hall
    have hsub : (Finset.univ : Finset E) ⊆ R ∪ T ∪ B := fun e _ => hall e
    have := Finset.card_le_card hsub
    rw [Finset.card_univ] at this
    omega
  obtain ⟨e, he⟩ := hex
  refine ⟨e, ?_, ?_, ?_⟩
  · rintro ⟨a, rfl⟩
    exact he (Finset.mem_union_left _ (Finset.mem_union_left _
      (Finset.mem_image.2 ⟨a, Finset.mem_univ _, rfl⟩)))
  · intro hB
    exact he (Finset.mem_union_right _ hB)
  · intro i hi
    apply he
    refine Finset.mem_union_left _ (Finset.mem_union_right _ ?_)
    refine Finset.mem_biUnion.2 ⟨i, Finset.mem_univ _, ?_⟩
    rw [Multiset.mem_toFinset, Polynomial.mem_aroots]
    exact ⟨minpoly.ne_zero (Algebra.IsIntegral.isIntegral (ξ i)), hi⟩

/-- `m` elements of `E` outside the base field and outside `B`, whose minimal polynomials are pairwise
different (so, being monic and irreducible, pairwise coprime). -/
theorem exists_generators (hp : (Module.finrank F E).Prime) (B : Finset E) :
    ∀ m : ℕ, Fintype.card F + Module.finrank F E * m + B.card ≤ Fintype.card E →
      ∃ ξ : Fin m → E, (∀ i, ξ i ∉ Set.range (algebraMap F E)) ∧ (∀ i, ξ i ∉ B) ∧
        ∀ i j, i ≠ j → minpoly F (ξ i) ≠ minpoly F (ξ j) := by
  intro m
  induction m with
  | zero =>
    intro _
    exact ⟨Fin.elim0, fun i => i.elim0, fun i => i.elim0, fun i => i.elim0⟩
  | succ m ih =>
    intro hcard
    have hpos : 0 < Module.finrank F E := hp.pos
    have hmul : Module.finrank F E * (m + 1) = Module.finrank F E * m + Module.finrank F E :=
      Nat.mul_succ _ _
    have hm : Fintype.card F + Module.finrank F E * m + B.card ≤ Fintype.card E := by linarith
    have hlt : Fintype.card F + Module.finrank F E * m + B.card < Fintype.card E := by linarith
    obtain ⟨ξ, h1, h2, h3⟩ := ih hm
    obtain ⟨e, he1, he2, he3⟩ := exists_avoiding ξ B hlt
    refine ⟨Fin.cons e ξ, ?_, ?_, ?_⟩
    · rw [Fin.forall_fin_succ]
      exact ⟨by simpa using he1, fun i => by simpa using h1 i⟩
    · rw [Fin.forall_fin_succ]
      exact ⟨by simpa using he2, fun i => by simpa using h2 i⟩
    · intro i j hij
      induction i using Fin.cases with
      | zero =>
        induction j using Fin.cases with
        | zero => exact absurd rfl hij
        | succ j' =>
          simp only [Fin.cons_zero, Fin.cons_succ]
          intro heq
          apply he3 j'
          rw [← heq]
          exact minpoly.aeval F e
      | succ i' =>
        induction j using Fin.cases with
        | zero =>
          simp only [Fin.cons_zero, Fin.cons_succ]
          intro heq
          apply he3 i'
          rw [heq]
          exact minpoly.aeval F e
        | succ j' =>
          simp only [Fin.cons_succ]
          exact h3 i' j' (fun h => hij (by rw [h]))

/-- **Good points exist.**  For an injective node map `x`, `m` points of `E` that are `GoodPts` for `x`
and avoid the set `B`, as soon as `E` has more than `|F| + [E:F]·m + |B|` elements. -/
theorem exists_goodPts {ι : Type*} (x : ι → F) (hx : Function.Injective x)
    (hp : (Module.finrank F E).Prime) (B : Finset E) {m : ℕ}
    (h : Fintype.card F + Module.finrank F E * m + B.card ≤ Fintype.card E) :
    ∃ ξ : Fin m → E, GoodPts x ξ ∧ ∀ i, ξ i ∉ B := by
  obtain ⟨ξ, h1, h2, h3⟩ := exists_generators hp B m h
  refine ⟨ξ, ⟨hx, fun i => aeval_surjective_of_not_mem_range hp (h1 i), ?_, ?_⟩, h2⟩
  · intro i j hij
    have hirr : Irreducible (minpoly F (ξ i)) :=
      minpoly.irreducible (Algebra.IsIntegral.isIntegral _)
    have hirr' : Irreducible (minpoly F (ξ j)) :=
      minpoly.irreducible (Algebra.IsIntegral.isIntegral _)
    rw [hirr.coprime_iff_not_dvd]
    intro hdvd
    exact h3 i j hij (eq_of_monic_of_associated (minpoly.monic (Algebra.IsIntegral.isIntegral _))
      (minpoly.monic (Algebra.IsIntegral.isIntegral _)) (hirr.associated_of_dvd hirr' hdvd))
  · intro i j hij
    exact h1 i ⟨x j, hij.symm⟩

end Points

/-! ## 3. Nodes, vanishing values, and everything at once -/

section Vanishing

variable {K : Type*} [Field K]

/-- The value at `y` of the vanishing polynomial of the coset `s·H`, where `H` is the subgroup of order
`h`: `(y / s)^h - 1`.  (For `s = 1` it is the vanishing polynomial `X^h - 1` of `H` itself.) -/
def cosetVanish (h : ℕ) (s y : K) : K := (y / s) ^ h - 1

theorem cosetVanish_ne_zero {h : ℕ} {s y : K} (hs : s ≠ 0) (hy : y ^ h ≠ s ^ h) :
    cosetVanish h s y ≠ 0 := by
  intro H
  apply hy
  have h1 : (y / s) ^ h = 1 := sub_eq_zero.1 H
  rw [div_pow, div_eq_one_iff_eq (pow_ne_zero _ hs)] at h1
  exact h1

variable [DecidableEq K]

/-- The at most `h` values `y` with `y^h = s^h` (the zeros of `cosetVanish h s`). -/
noncomputable def vanishBad (h : ℕ) (s : K) : Finset K := (nthRoots h (s ^ h)).toFinset

theorem card_vanishBad_le (h : ℕ) (s : K) : (vanishBad h s).card ≤ h :=
  (Multiset.toFinset_card_le _).trans (card_nthRoots h _)

theorem pow_ne_of_not_mem_vanishBad {h : ℕ} (hh : 0 < h) {s y : K} (hy : y ∉ vanishBad h s) :
    y ^ h ≠ s ^ h := by
  intro e
  apply hy
  simp [vanishBad, mem_nthRoots hh, e]

/-- Distinct nodes avoiding a bad set exist as soon as the field is large enough. -/
theorem exists_nodes [Fintype K] (n : ℕ) (bad : Finset K) (h : n + bad.card ≤ Fintype.card K) :
    ∃ S : Finset K, S.card = n ∧ ∀ y ∈ S, y ∉ bad := by
  have hle : n ≤ (Finset.univ \ bad).card := by
    rw [Finset.card_sdiff (Finset.subset_univ _), Finset.card_univ]
    omega
  obtain ⟨S, hS, hcard⟩ := Finset.exists_subset_card_eq hle
  exact ⟨S, hcard, fun y hy hb => (Finset.mem_sdiff.1 (hS hy)).2 hb⟩

end Vanishing

section Everything

variable {F E : Type*} [Field F] [Fintype F] [DecidableEq F] [Field E] [Fintype E] [Algebra F E]
  [FiniteDimensional F E]

/-- **All the hypotheses of `spend_opening_layer_hides_real` hold at once, at the real sizes.**

For every finite field `F` with at least `NUM_QUERIES + QUOTIENT_CHUNKS * ROWS` elements (the real base field
has `2130706433`), every degree-`EXT` extension `E`, every family of nonzero coset shifts `s` for the
quotient chunks and every `U`, there are:

* `ST`, `2 * NUM_QUERIES` distinct nodes, and `ξT`, `ROUND_TRACE_POINTS` points, that are `GoodPts`;
* `SQ`, `NUM_QUERIES` distinct nodes, and `ξQ`, `ROUND_QUOT_POINTS` points, that are `GoodPts`;
* vanishing values `zvT`, `zvQ` that are the genuine values of `X^ROWS - 1` (trace domain) and of
  `(X/s_k)^ROWS - 1` (the quotient chunk cosets) at those nodes and points, all nonzero;
* balancing constants `c` with the last one nonzero;

and for every circuit function `Φ`, trace witness `aT` and first chunks `low` there is `aQ` meeting the
quotient identity `hAIR`.  These are, one by one, the hypotheses `hST`, `hgT`, `hSQ`, `hgQ`, `hzT1`, `hzT2`,
`hzQ1`, `hzQ2`, `hc`, `hAIR` of `spend_opening_layer_hides_real` (the `example` below feeds them into it). -/
theorem spend_hypotheses_satisfiable (hfin : Module.finrank F E = EXT)
    (hF : NUM_QUERIES + QUOTIENT_CHUNKS * ROWS ≤ Fintype.card F)
    (s : Fin (QUOTIENT_CHUNKS - 1 + 1) → F) (hs : ∀ k, s k ≠ 0)
    {U : Type*} [Fintype U] [Nonempty U] :
    ∃ (ST : Finset F) (ξT : Fin ROUND_TRACE_POINTS → E) (SQ : Finset F)
      (ξQ : Fin ROUND_QUOT_POINTS → E) (zvT : Vals F E ST ROUND_TRACE_POINTS)
      (zvQ : Fin (QUOTIENT_CHUNKS - 1 + 1) → Vals F E SQ ROUND_QUOT_POINTS)
      (c : Fin (QUOTIENT_CHUNKS - 1 + 1) → F),
      ST.card = 2 * NUM_QUERIES ∧ GoodPts (fun y : ST => (y : F)) ξT ∧
      SQ.card = NUM_QUERIES ∧ GoodPts (fun y : SQ => (y : F)) ξQ ∧
      (∀ j, zvT.1 j = cosetVanish ROWS (1 : F) (j : F)) ∧
      (∀ i, zvT.2 i = cosetVanish ROWS (1 : E) (ξT i)) ∧
      (∀ k j, (zvQ k).1 j = cosetVanish ROWS (s k) (j : F)) ∧
      (∀ k i, (zvQ k).2 i = cosetVanish ROWS (algebraMap F E (s k)) (ξQ i)) ∧
      (∀ j, zvT.1 j ≠ 0) ∧ (∀ i, zvT.2 i ≠ 0) ∧
      (∀ k j, (zvQ k).1 j ≠ 0) ∧ (∀ k i, (zvQ k).2 i ≠ 0) ∧
      c (Fin.last (QUOTIENT_CHUNKS - 1)) ≠ 0 ∧
      ∀ (Φ : (Fin MAIN_WIDTH → Vals F E ST ROUND_TRACE_POINTS) → Fin EXT →
            Vals F E SQ ROUND_QUOT_POINTS)
        (aT : Fin MAIN_WIDTH → Vals F E ST ROUND_TRACE_POINTS)
        (low : Early F (Fin MAIN_WIDTH) (Fin RANDOM_CODEWORDS) U ROWS (2 * ROWS) →
          Fin (QUOTIENT_CHUNKS - 1) × Fin EXT → Vals F E SQ ROUND_QUOT_POINTS),
        ∃ aQ : Early F (Fin MAIN_WIDTH) (Fin RANDOM_CODEWORDS) U ROWS (2 * ROWS) →
            Fin (QUOTIENT_CHUNKS - 1 + 1) × Fin EXT → Vals F E SQ ROUND_QUOT_POINTS,
          (∀ x k d, aQ x (k.castSucc, d) = low x (k, d)) ∧
          QuotientIdentity (RT := Fin RANDOM_CODEWORDS) (fun y : ST => (y : F)) zvT ξT zvQ c Φ aT aQ := by
  classical
  -- sizes
  have h1056 : NUM_QUERIES + QUOTIENT_CHUNKS * ROWS = 1056 := by decide
  have hNQ : NUM_QUERIES = 32 := by decide
  have hROWS : ROWS = 128 := by decide
  have hQR : QUOTIENT_CHUNKS * ROWS = 1024 := by decide
  have hq : 1056 ≤ Fintype.card F := by rw [h1056] at hF; exact hF
  have hp : (Module.finrank F E).Prime := by rw [hfin]; show Nat.Prime 5; norm_num
  have hcardE : Fintype.card E = Fintype.card F ^ 5 := by
    rw [Module.card_eq_pow_finrank (K := F) (V := E), hfin]
    rfl
  have hbig : ∀ B : ℕ, B + 12 ≤ Fintype.card F → ∀ m : ℕ, m ≤ 2 →
      Fintype.card F + Module.finrank F E * m + B ≤ Fintype.card E := by
    intro B hB m hm
    have hEXT : EXT = 5 := by decide
    rw [hfin, hcardE, hEXT]
    have h2 : Fintype.card F * Fintype.card F ≤ Fintype.card F ^ 5 := by
      calc Fintype.card F * Fintype.card F = Fintype.card F ^ 2 := (sq _).symm
        _ ≤ Fintype.card F ^ 5 := Nat.pow_le_pow_right (by omega) (by norm_num)
    have h3 : 1056 * Fintype.card F ≤ Fintype.card F * Fintype.card F := by
      rw [mul_comm]; exact Nat.mul_le_mul_left _ hq
    nlinarith
  -- trace: nodes and points
  have hcardV : ((vanishBad ROWS (1 : F))).card ≤ ROWS := card_vanishBad_le _ _
  obtain ⟨ST, hSTc, hSTbad⟩ := exists_nodes (K := F) (2 * NUM_QUERIES) (vanishBad ROWS (1 : F))
    (by omega)
  have hcardVE : ((vanishBad ROWS (1 : E))).card ≤ ROWS := card_vanishBad_le _ _
  obtain ⟨ξT, hgT, hξT⟩ := exists_goodPts (E := E) (fun y : ST => (y : F)) Subtype.val_injective hp
    (vanishBad ROWS (1 : E)) (m := ROUND_TRACE_POINTS)
    (hbig _ (by omega) _ (by decide))
  -- quotient: nodes and points
  let badQ : Finset F :=
    Finset.univ.biUnion (fun k : Fin (QUOTIENT_CHUNKS - 1 + 1) => vanishBad ROWS (s k))
  have hbadQ : badQ.card ≤ 1024 := by
    calc badQ.card ≤ ∑ k : Fin (QUOTIENT_CHUNKS - 1 + 1), (vanishBad ROWS (s k)).card :=
          Finset.card_biUnion_le
      _ ≤ ∑ _k : Fin (QUOTIENT_CHUNKS - 1 + 1), ROWS :=
          Finset.sum_le_sum (fun k _ => card_vanishBad_le _ _)
      _ = 1024 := by
          simp only [Finset.sum_const, Finset.card_univ, Fintype.card_fin, smul_eq_mul]
          decide
  obtain ⟨SQ, hSQc, hSQbad⟩ := exists_nodes (K := F) NUM_QUERIES badQ (by omega)
  let badQE : Finset E := Finset.univ.biUnion
    (fun k : Fin (QUOTIENT_CHUNKS - 1 + 1) => vanishBad ROWS (algebraMap F E (s k)))
  have hbadQE : badQE.card ≤ 1024 := by
    calc badQE.card ≤ ∑ k : Fin (QUOTIENT_CHUNKS - 1 + 1),
            (vanishBad ROWS (algebraMap F E (s k))).card :=
          Finset.card_biUnion_le
      _ ≤ ∑ _k : Fin (QUOTIENT_CHUNKS - 1 + 1), ROWS :=
          Finset.sum_le_sum (fun k _ => card_vanishBad_le _ _)
      _ = 1024 := by
          simp only [Finset.sum_const, Finset.card_univ, Fintype.card_fin, smul_eq_mul]
          decide
  obtain ⟨ξQ, hgQ, hξQ⟩ := exists_goodPts (E := E) (fun y : SQ => (y : F)) Subtype.val_injective hp
    badQE (m := ROUND_QUOT_POINTS) (hbig _ (by omega) _ (by decide))
  -- the data: the genuine vanishing values
  let zvT : Vals F E ST ROUND_TRACE_POINTS :=
    (fun j => cosetVanish ROWS (1 : F) (j : F), fun i => cosetVanish ROWS (1 : E) (ξT i))
  let zvQ : Fin (QUOTIENT_CHUNKS - 1 + 1) → Vals F E SQ ROUND_QUOT_POINTS := fun k =>
    (fun j => cosetVanish ROWS (s k) (j : F),
      fun i => cosetVanish ROWS (algebraMap F E (s k)) (ξQ i))
  have hzT1 : ∀ j, zvT.1 j ≠ 0 := fun j =>
    cosetVanish_ne_zero one_ne_zero (pow_ne_of_not_mem_vanishBad (by decide) (hSTbad _ j.2))
  have hzT2 : ∀ i, zvT.2 i ≠ 0 := fun i =>
    cosetVanish_ne_zero one_ne_zero (pow_ne_of_not_mem_vanishBad (by decide) (hξT i))
  have hzQ1 : ∀ k j, (zvQ k).1 j ≠ 0 := by
    intro k j
    refine cosetVanish_ne_zero (hs k) (pow_ne_of_not_mem_vanishBad (by decide) ?_)
    intro hmem
    exact hSQbad _ j.2 (Finset.mem_biUnion.2 ⟨k, Finset.mem_univ _, hmem⟩)
  have hzQ2 : ∀ k i, (zvQ k).2 i ≠ 0 := by
    intro k i
    refine cosetVanish_ne_zero ((map_ne_zero (algebraMap F E)).2 (hs k))
      (pow_ne_of_not_mem_vanishBad (by decide) ?_)
    intro hmem
    exact hξQ i (Finset.mem_biUnion.2 ⟨k, Finset.mem_univ _, hmem⟩)
  refine ⟨ST, ξT, SQ, ξQ, zvT, zvQ, fun _ => 1, hSTc, hgT, hSQc, hgQ,
    fun _ => rfl, fun _ => rfl, fun _ _ => rfl, fun _ _ => rfl, hzT1, hzT2, hzQ1, hzQ2,
    one_ne_zero, ?_⟩
  intro Φ aT low
  exact hAIR_satisfiable (RT := Fin RANDOM_CODEWORDS) (fun y : ST => (y : F)) zvT ξT zvQ
    (fun _ => 1) one_ne_zero hzQ1 hzQ2 Φ aT low

/-- **Compile-time check that the pieces fit.**  The data produced by `spend_hypotheses_satisfiable` are
accepted, hypothesis by hypothesis, by `spend_opening_layer_hides_real`. -/
example (hfin : Module.finrank F E = EXT)
    (hF : NUM_QUERIES + QUOTIENT_CHUNKS * ROWS ≤ Fintype.card F)
    (s : Fin (QUOTIENT_CHUNKS - 1 + 1) → F) (hs : ∀ k, s k ≠ 0)
    {U : Type*} [Fintype U] [Nonempty U] : True := by
  obtain ⟨ST, ξT, SQ, ξQ, zvT, zvQ, c, hSTc, hgT, hSQc, hgQ, -, -, -, -, hzT1, hzT2, hzQ1, hzQ2, hc,
    hall⟩ := spend_hypotheses_satisfiable (U := U) hfin hF s hs
  obtain ⟨aQ, -, hAIR⟩ := hall (fun _ _ => 0) (fun _ => 0) (fun _ _ => 0)
  have := spend_opening_layer_hides_real hfin ST hSTc.le ξT hgT SQ hSQc.le ξQ hgQ zvT hzT1 hzT2
    zvQ hzQ1 hzQ2 c hc (fun _ _ => 0) (fun _ => 0) aQ (fun _ _ => 0) hAIR
  trivial

end Everything

end TacitPrivacy
