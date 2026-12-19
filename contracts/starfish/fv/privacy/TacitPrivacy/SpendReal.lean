import Mathlib
import TacitPrivacy.Spend
import TacitPrivacy.Budget

/-!
# The spend proof at its real parameters

`opening_layer_hides` (in `TacitPrivacy.Spend`) is stated for arbitrary sizes.  Here every size is a
constant of `TacitPrivacy.Params`, which `scripts/bind_constants.py` generates from the Rust sources:
the number of real trace columns (`MAIN_WIDTH`), the random codewords, the quotient chunks, the mask
length (`ROWS`), the number of queries, the number of opening points of each matrix.  The budget side
conditions are discharged from `TacitPrivacy.Budget`, so if a Rust constant changes the regenerated
`Params.lean` makes this file stop compiling.

Also here: the abstract form of the randomizer / FRI stage.
-/

open Polynomial Finset
open scoped BigOperators

set_option linter.unusedSectionVars false

namespace TacitPrivacy

open Params

section Real

variable {F E : Type*} [Field F] [Field E] [Algebra F E] [FiniteDimensional F E]

/-- **Good challenge points** (the conditions of `OpenOK` without the budget): distinct base-field nodes,
extension points that generate `E` over `F`, pairwise non-conjugate (coprime minimal polynomials), and
different from every node.  For `[E : F] = 5` (prime) the generation condition is `ξ i ∉ F`; the
probability that a uniformly random challenge fails these conditions is **not** bounded in this file. -/
structure GoodPts {ι : Type*} (x : ι → F) {m : ℕ} (ξ : Fin m → E) : Prop where
  inj : Function.Injective x
  gen : ∀ i, Function.Surjective (aeval (ξ i) : F[X] →ₐ[F] E)
  cop : ∀ i j, i ≠ j → IsCoprime (minpoly F (ξ i)) (minpoly F (ξ j))
  out : ∀ i j, ξ i ≠ algebraMap F E (x j)

/-- Good points plus a count within the mask length give `OpenOK`. -/
theorem GoodPts.openOK {ι : Type*} [Fintype ι] {x : ι → F} {m : ℕ} {ξ : Fin m → E}
    (h : GoodPts x ξ) {N : ℕ} (hcount : Fintype.card ι + m * Module.finrank F E ≤ N) :
    OpenOK N x ξ :=
  ⟨h.inj, h.gen, h.cop, h.out, budget_of_finrank ξ hcount⟩

variable [Fintype F] [DecidableEq F] [Fintype E]

/-- **The opening layer of the spend proof hides the witness (in the model M), at the real
parameters.**

* `F` is the base field, `E` its degree-`EXT` extension (`hfin`);
* the trace has `MAIN_WIDTH` real columns and `RANDOM_CODEWORDS` random ones; the quotient has
  `QUOTIENT_CHUNKS` chunks, each with `EXT` real and `RANDOM_CODEWORDS` random columns;
* real columns are masked by `ROWS` free coefficients; the trace's random columns are uniform
  polynomials with `2 * ROWS` coefficients, and the quotient's random chunk columns are modelled with
  `ROWS` uniform coefficients (the revealed values need only `quotCount ≤ ROWS` of them to be uniform);
* `ST` is the set of distinct base-field nodes at which the trace is evaluated (the queried nodes and
  their shifts, at most `2 * NUM_QUERIES`), `ξT` its `ROUND_TRACE_POINTS` extension points;
  `SQ`, `ξQ` the same for a quotient chunk (at most `NUM_QUERIES` nodes, `ROUND_QUOT_POINTS` points);
* `zvT`, `zvQ` are the values of the vanishing polynomials at those points (nonzero), `c` the chunk
  balancing constants (last one nonzero), `Φ` the public recombination function;
* the witness is `(aT, aQ, aR)`, and `hAIR` says the true quotient chunks recombine to `Φ` of the trace
  values for every choice of masks.

Conclusion: the law of everything revealed equals `simOut`, which does not mention the witness. -/
theorem spend_opening_layer_hides_real
    (hfin : Module.finrank F E = EXT) {U : Type*} [Fintype U] [Nonempty U]
    (ST : Finset F) (hST : ST.card ≤ 2 * NUM_QUERIES)
    (ξT : Fin ROUND_TRACE_POINTS → E) (hgT : GoodPts (fun y : ST => (y : F)) ξT)
    (SQ : Finset F) (hSQ : SQ.card ≤ NUM_QUERIES)
    (ξQ : Fin ROUND_QUOT_POINTS → E) (hgQ : GoodPts (fun y : SQ => (y : F)) ξQ)
    (zvT : Vals F E ST ROUND_TRACE_POINTS) (hzT1 : ∀ j, zvT.1 j ≠ 0) (hzT2 : ∀ i, zvT.2 i ≠ 0)
    (zvQ : Fin (QUOTIENT_CHUNKS - 1 + 1) → Vals F E SQ ROUND_QUOT_POINTS)
    (hzQ1 : ∀ k j, (zvQ k).1 j ≠ 0) (hzQ2 : ∀ k i, (zvQ k).2 i ≠ 0)
    (c : Fin (QUOTIENT_CHUNKS - 1 + 1) → F) (hc : c (Fin.last (QUOTIENT_CHUNKS - 1)) ≠ 0)
    (Φ : (Fin MAIN_WIDTH → Vals F E ST ROUND_TRACE_POINTS) → Fin EXT → Vals F E SQ ROUND_QUOT_POINTS)
    (aT : Fin MAIN_WIDTH → Vals F E ST ROUND_TRACE_POINTS)
    (aQ : Early F (Fin MAIN_WIDTH) (Fin RANDOM_CODEWORDS) U ROWS (2 * ROWS) →
      Fin (QUOTIENT_CHUNKS - 1 + 1) × Fin EXT → Vals F E SQ ROUND_QUOT_POINTS)
    (aR : Early F (Fin MAIN_WIDTH) (Fin RANDOM_CODEWORDS) U ROWS (2 * ROWS) →
      Fin (QUOTIENT_CHUNKS - 1 + 1) × Fin RANDOM_CODEWORDS → Vals F E SQ ROUND_QUOT_POINTS)
    (hAIR : ∀ x d, ∑ k : Fin (QUOTIENT_CHUNKS - 1 + 1), c k • (vinv (zvQ k) * aQ x (k, d))
      = Φ (traceReveal (fun y : ST => (y : F)) zvT ξT aT x).1 d) :
    (unif (Early F (Fin MAIN_WIDTH) (Fin RANDOM_CODEWORDS) U ROWS (2 * ROWS) ×
          Fresh F (Fin EXT) (Fin RANDOM_CODEWORDS) (QUOTIENT_CHUNKS - 1) ROWS)).map
        (realReveal (fun y : ST => (y : F)) zvT ξT (fun y : SQ => (y : F)) ξQ zvQ c aT aQ aR)
      = (unif (((Fin MAIN_WIDTH → Vals F E ST ROUND_TRACE_POINTS) ×
            (Fin RANDOM_CODEWORDS → Vals F E ST ROUND_TRACE_POINTS)) ×
          ((Fin (QUOTIENT_CHUNKS - 1) × Fin EXT → Vals F E SQ ROUND_QUOT_POINTS) ×
            (Fin (QUOTIENT_CHUNKS - 1 + 1) × Fin RANDOM_CODEWORDS →
              Vals F E SQ ROUND_QUOT_POINTS)))).map
          (simOut (RT := Fin RANDOM_CODEWORDS) (RQ := Fin RANDOM_CODEWORDS) (ιT := ST)
            (mT := ROUND_TRACE_POINTS) zvQ c Φ) := by
  classical
  have hcountT : Fintype.card ST + ROUND_TRACE_POINTS * Module.finrank F E ≤ ROWS := by
    rw [hfin, Fintype.card_coe]
    have h1 := trace_count_ok
    have h2 := mask_height_eq_rows
    unfold traceCount at h1
    omega
  have hcountT2 : Fintype.card ST + ROUND_TRACE_POINTS * Module.finrank F E ≤ 2 * ROWS := by omega
  have hcountQ : Fintype.card SQ + ROUND_QUOT_POINTS * Module.finrank F E ≤ ROWS := by
    rw [hfin, Fintype.card_coe]
    have h1 := quot_count_ok
    have h2 := mask_height_eq_rows
    unfold quotCount at h1
    omega
  exact opening_layer_hides (U := U) (N := ROWS) (N2 := 2 * ROWS) _ zvT ξT _ ξQ zvQ c hc Φ
    (hgT.openOK hcountT) (hgT.openOK hcountT2) (hgQ.openOK hcountQ) (hgQ.openOK hcountQ)
    hzT1 hzT2 hzQ1 hzQ2 aT aQ aR hAIR

/-- **Two witnesses, one law.**  Two witnesses with the same public values (same `Φ`, same points)
that both satisfy the quotient identity produce exactly the same distribution of revealed opening
values. -/
theorem spend_opening_layer_witness_independent
    (hfin : Module.finrank F E = EXT) {U : Type*} [Fintype U] [Nonempty U]
    (ST : Finset F) (hST : ST.card ≤ 2 * NUM_QUERIES)
    (ξT : Fin ROUND_TRACE_POINTS → E) (hgT : GoodPts (fun y : ST => (y : F)) ξT)
    (SQ : Finset F) (hSQ : SQ.card ≤ NUM_QUERIES)
    (ξQ : Fin ROUND_QUOT_POINTS → E) (hgQ : GoodPts (fun y : SQ => (y : F)) ξQ)
    (zvT : Vals F E ST ROUND_TRACE_POINTS) (hzT1 : ∀ j, zvT.1 j ≠ 0) (hzT2 : ∀ i, zvT.2 i ≠ 0)
    (zvQ : Fin (QUOTIENT_CHUNKS - 1 + 1) → Vals F E SQ ROUND_QUOT_POINTS)
    (hzQ1 : ∀ k j, (zvQ k).1 j ≠ 0) (hzQ2 : ∀ k i, (zvQ k).2 i ≠ 0)
    (c : Fin (QUOTIENT_CHUNKS - 1 + 1) → F) (hc : c (Fin.last (QUOTIENT_CHUNKS - 1)) ≠ 0)
    (Φ : (Fin MAIN_WIDTH → Vals F E ST ROUND_TRACE_POINTS) → Fin EXT → Vals F E SQ ROUND_QUOT_POINTS)
    (aT aT' : Fin MAIN_WIDTH → Vals F E ST ROUND_TRACE_POINTS)
    (aQ aQ' : Early F (Fin MAIN_WIDTH) (Fin RANDOM_CODEWORDS) U ROWS (2 * ROWS) →
      Fin (QUOTIENT_CHUNKS - 1 + 1) × Fin EXT → Vals F E SQ ROUND_QUOT_POINTS)
    (aR aR' : Early F (Fin MAIN_WIDTH) (Fin RANDOM_CODEWORDS) U ROWS (2 * ROWS) →
      Fin (QUOTIENT_CHUNKS - 1 + 1) × Fin RANDOM_CODEWORDS → Vals F E SQ ROUND_QUOT_POINTS)
    (hAIR : ∀ x d, ∑ k : Fin (QUOTIENT_CHUNKS - 1 + 1), c k • (vinv (zvQ k) * aQ x (k, d))
      = Φ (traceReveal (fun y : ST => (y : F)) zvT ξT aT x).1 d)
    (hAIR' : ∀ x d, ∑ k : Fin (QUOTIENT_CHUNKS - 1 + 1), c k • (vinv (zvQ k) * aQ' x (k, d))
      = Φ (traceReveal (fun y : ST => (y : F)) zvT ξT aT' x).1 d) :
    (unif (Early F (Fin MAIN_WIDTH) (Fin RANDOM_CODEWORDS) U ROWS (2 * ROWS) ×
          Fresh F (Fin EXT) (Fin RANDOM_CODEWORDS) (QUOTIENT_CHUNKS - 1) ROWS)).map
        (realReveal (fun y : ST => (y : F)) zvT ξT (fun y : SQ => (y : F)) ξQ zvQ c aT aQ aR)
      = (unif (Early F (Fin MAIN_WIDTH) (Fin RANDOM_CODEWORDS) U ROWS (2 * ROWS) ×
          Fresh F (Fin EXT) (Fin RANDOM_CODEWORDS) (QUOTIENT_CHUNKS - 1) ROWS)).map
        (realReveal (fun y : ST => (y : F)) zvT ξT (fun y : SQ => (y : F)) ξQ zvQ c aT' aQ' aR') := by
  rw [spend_opening_layer_hides_real hfin ST hST ξT hgT SQ hSQ ξQ hgQ zvT hzT1 hzT2 zvQ hzQ1 hzQ2 c hc
      Φ aT aQ aR hAIR,
    spend_opening_layer_hides_real hfin ST hST ξT hgT SQ hSQ ξQ hgQ zvT hzT1 hzT2 zvQ hzQ1 hzQ2 c hc
      Φ aT' aQ' aR' hAIR']

end Real

/-! ## The randomizer / FRI stage (abstract form) -/

section FRI

variable {X Rev V W Out : Type*} [Fintype X] [Nonempty X] [AddCommGroup V] [Fintype V]
  [Nonempty V] [AddCommGroup W] [Fintype W] [Nonempty W]

/-- **The last stage, whose pad has a proper range.**  `x` is all earlier randomness and `real x` what has
been revealed so far (its law is the simulator's `sim`, by `spend_opening_layer_hides_real`).  The
randomizer masks `v` are added through the additive map `L` (the randomizer's openings and the batched
FRI polynomial) to an offset `a x` that may depend on all of `x` (the batched polynomial of the other
matrices).  If the offset is determined **modulo the range of `L`** by what was revealed before
(`κ`, a function that does not mention the witness), the final law is
`sim.bind (fun y => map (fun v => out (y, κ y + L v)))`: witness-independent.

The hypothesis `hκ` is *not* proved here for the real FRI polynomial: it is the statement that the
batched polynomial's values at the revealed nodes, and at the conjugates of the out-of-domain point,
are functions of the revealed openings (what the FRI verifier recomputes).  See README. -/
theorem fri_stage_hides (real : X → Rev) (sim : PMF Rev) (hsim : (unif X).map real = sim)
    (a : X → W) (L : V →+ W) (κ : Rev → W) (hκ : ∀ x, a x - κ (real x) ∈ L.range)
    (out : Rev × W → Out) :
    (unif (X × V)).map (fun p => out (real p.1, a p.1 + L p.2))
      = sim.bind (fun y => (unif V).map (fun v => out (y, κ y + L v))) := by
  rw [stage_coset real a L κ hκ out, hsim]

end FRI

end TacitPrivacy
