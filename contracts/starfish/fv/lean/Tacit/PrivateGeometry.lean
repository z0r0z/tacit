import Tacit.CurrentParameters

/-!
# Private WHIR geometry and the narrow query margin

Source: the Ziren commit pinned in `source-lock.json`,
whir/zk.rs:127-200,380-389,467-503,693-720,960-1033,1621-1672,1741-1783;
whir/sumcheck.rs:116-159.

The adjacent fold and row-major address algebra below explain why both the
remaining message-cell count and the remaining evaluation-cell count shrink
by the same row factor. A separate exact comparison proves the source's
flattened fixed-rate DKT charges dominate the direct row-code line charges
for all sixteen pinned private folds. This avoids assuming that flattening a
batched DFT automatically produces a scalar Reed-Solomon evaluation code.

DKT26 Corollaries 6.6/6.7 and the concrete protocol's conditional challenge
hypotheses remain external coding-theory interfaces. This module proves no
Rust extraction, polynomial interpolation theorem, IEEE/libm semantics or
whole-transcript probability bound. Fractional bit labels below stand for
explicit integer-power inequalities, not Lean real logarithms.
-/
namespace Tacit.PrivateGeometry
open Tacit.DKT26 Tacit.SecurityBudget

set_option maxRecDepth 100000
set_option maxHeartbeats 0
set_option exponentiation.threshold 10000000

structure Stage where
  seeds : Nat
  main : Nat
  aux : Nat
  domainLog : Nat
  folding : Nat
  queries : Nat
  deriving Repr, DecidableEq

def coefficients (s : Stage) : Nat := s.seeds + s.main + s.aux

def rowDomain (s : Stage) : Nat := 2^s.domainLog

def remainingWidth (s : Stage) (j : Nat) : Nat := 2^(s.folding-j)

def messageCells (s : Stage) (j : Nat) : Nat := coefficients s * remainingWidth s j

def oracleCells (s : Stage) (j : Nat) : Nat := rowDomain s * remainingWidth s j

/-- The observable coefficient address in the exact source layout. -/
def address (width q b : Nat) : Nat := q*width+b

/-- Adjacent-pair folding uses the source's lo+r*(hi-lo) callback, abstracted
here as a function so no field or compiler assumption is hidden in indexing. -/
def foldOne {α : Type} (combine : α → α → α) (table : Nat → α) (i : Nat) : α :=
  combine (table (2*i)) (table (2*i+1))

theorem address_bound (K width q b : Nat) (hq : q < K) (hb : b < width) :
    address width q b < K*width := by
  have h : (q+1)*width ≤ K*width := Nat.mul_le_mul_right width (by omega)
  simp only [Nat.add_mul, Nat.one_mul] at h
  unfold address
  omega

/-- The two input cells for one folded row are adjacent columns of the same
coefficient, not coefficients q and q+1 of a single fixed-width message. -/
theorem foldOne_preserves_coefficient_row {α : Type} (combine : α → α → α)
    (table : Nat → α) (width q b : Nat) :
    foldOne combine table (address width q b) =
      combine (table (address (2*width) q (2*b)))
        (table (address (2*width) q (2*b+1))) := by
  simp [foldOne, address, Nat.mul_add, Nat.add_mul, Nat.mul_assoc, Nat.mul_left_comm, Nat.mul_comm,
    Nat.add_assoc]

/-- Source truncate(table.len()/2), when the current row width is even. -/
theorem half_message_cells (K width : Nat) : (K*(2*width))/2 = K*width := by
  rw [show K*(2*width) = (K*width)*2 by simp [Nat.mul_assoc, Nat.mul_comm, Nat.mul_left_comm]]
  simp

theorem half_oracle_cells (n width : Nat) : (n*(2*width))/2 = n*width :=
  half_message_cells n width

/-- The rate is fixed even though the two flattened dimensions change. -/
theorem rate_cross_product (s : Stage) (j : Nat) :
    messageCells s j * rowDomain s = oracleCells s j * coefficients s := by
  simp [messageCells, oracleCells, Nat.mul_comm, Nat.mul_left_comm, Nat.mul_assoc]

theorem final_width (s : Stage) : remainingWidth s s.folding = 1 := by
  simp [remainingWidth]

theorem final_message_coefficients (s : Stage) :
    messageCells s s.folding = coefficients s := by
  simp [messageCells, final_width]

theorem final_oracle_domain (s : Stage) : oracleCells s s.folding = rowDomain s := by
  simp [oracleCells, final_width]

/-- Mixing the unflattened K with the flattened n changes the represented
rate whenever a nontrivial number of rows remains. -/
theorem fixed_K_is_distinct (K width : Nat) (hK : 0 < K) (hw : 1 < width) :
    K ≠ K*width := by
  have h := Nat.mul_lt_mul_of_pos_left hw hK
  simpa using Nat.ne_of_lt h

def privateStages : List Stage := [
  ⟨48,131072,1034,23,4,47⟩,
  ⟨30,8192,70,22,4,29⟩,
  ⟨24,512,9,20,4,23⟩,
  ⟨22,32,5,18,4,21⟩]

def stageTwo : Stage := ⟨24,512,9,20,4,23⟩
def stageLast : Stage := ⟨22,32,5,18,4,21⟩

def ceilDiv (a b : Nat) : Nat := (a+b-1)/b

def isPowerOfTwo (n : Nat) : Bool := n != 0 && (n &&& (n-1)) == 0

/-- Source auxiliary count at the pinned width and two OOD pad samples. -/
def nextAux (previous : Stage) : Nat :=
  let base := 2 + ceilDiv (previous.aux + previous.seeds + 2) 16
  if isPowerOfTwo (base*16) then base+1 else base

def makeStage (remaining rate queries aux : Nat) : Stage :=
  ⟨queries+1,2^remaining/16,aux,remaining-4+rate,4,queries⟩

def derivedStages : List Stage :=
  let s0 := makeStage 21 6 47 (2*5+16384/16)
  let s1 := makeStage 17 9 29 (nextAux s0)
  let s2 := makeStage 13 11 23 (nextAux s1)
  let s3 := makeStage 9 13 21 (nextAux s2)
  [s0,s1,s2,s3]

/-- The concrete source stage recurrence derives every displayed dimension;
queries/rates are the frozen resolver outputs, not independently chosen rows. -/
theorem source_stage_recurrence : derivedStages = privateStages := by decide

theorem stage_two_auxiliary_count :
    ceilDiv (70+30+2) 16 = 7 ∧ 2+ceilDiv (70+30+2) 16 = 9 ∧
    isPowerOfTwo (9*16) = false := by decide

/-- Per-row coefficient counts are derived from every block, including seeds. -/
theorem stage_coefficients : privateStages.map coefficients = [132154,8292,545,59] := by decide

theorem stage_seeds : privateStages.all (fun s => decide (s.seeds = s.queries+1)) = true := by decide

/-- The sixteen source terms use the exact remaining message/evaluation cell
counts after binary steps 1 through 4 of each stage. -/
theorem source_fold_dimensions :
    CurrentParameters.privateFolds.map (fun t => (t.coefficients,t.domain)) =
      privateStages.flatMap (fun s => (List.range s.folding).map
        (fun j => (messageCells s (j+1),oracleCells s (j+1)))) := by decide

theorem source_query_dimensions :
    (CurrentParameters.queries.drop 12).map (fun t => (t.c,t.d,t.queries)) =
      privateStages.map (fun s => (coefficients s,rowDomain s,s.queries)) := by decide

/-- The four direct scalar row-code line expressions, one for each stage.
Interleaving transfers these over the same row domain under DKT26 Cor.6.6. -/
def rowTerms : List Term := [
  ⟨"row/private/21/0",132154,8388608,1,3,1579337,27,259,1,3,120⟩,
  ⟨"row/private/21/1",8292,4194304,1,3,279721,78,2065,1,3,118⟩,
  ⟨"row/private/21/2",545,1048576,1,3,35826,153,7870,1,3,118⟩,
  ⟨"row/private/21/3",59,262144,1,3,5849,235,18455,1,3,119⟩]

def pairedCharges : List (Term × Term) :=
  CurrentParameters.privateFolds.zip (rowTerms.flatMap (fun t => List.replicate 4 t))

/-- Cross-multiplied exact rational error comparison; field cardinality is
shared. It does not compare rounded decimal bit displays. -/
def Dominates (source row : Term) : Prop :=
  numerator row * denominator source ≤ numerator source * denominator row

instance (source row : Term) : Decidable (Dominates source row) := by
  unfold Dominates
  infer_instance

theorem row_geometry_matches : rowTerms.map (fun t => (t.coefficients,t.domain)) =
    privateStages.map (fun s => (coefficients s,rowDomain s)) := by decide

theorem row_line_certificates : rowTerms.all (fun t => lineCertificate t t.floor) = true := by decide

theorem all_sixteen_paired : pairedCharges.length = 16 := by decide

/-- These row-code list caps use the pairwise Johnson fraction; the jet cap
is not the active branch. The common-column interleaved code has the same
relative minimum distance, an external coding-theory interpretation. -/
theorem row_lists_are_johnson : rowTerms.map listBound = [8,26,51,79] ∧
    rowTerms.all (fun t => decide (listBound t =
      t.domain*(t.agreement-degree t)/(t.agreement^2-t.domain*degree t))) = true := by decide

theorem source_row_list_bounds_equal : pairedCharges.all
    (fun p => decide (listBound p.1 = listBound p.2)) = true := by decide

/-- The exceptional counts themselves are conservative as well as their
combined charges; equal list caps cannot conceal a smaller MCA charge. -/
theorem source_exceptional_dominates_row : pairedCharges.all (fun p => decide
    (exceptionalNumerator p.2 * denominator p.1 ≤
      exceptionalNumerator p.1 * denominator p.2)) = true := by decide

/-- For each pinned fold, the current source charge conservatively covers
its stage's direct row-code charge. This is the finite parameter bridge;
applicability of the line/interleaving theorems is separately named. -/
theorem source_dominates_row_charges :
    pairedCharges.all (fun p => decide (Dominates p.1 p.2)) = true := by decide

/-- The direct row-code agreement threshold is no larger than the source
flattened threshold, after normalization to each evaluation domain. -/
theorem row_thresholds_compatible : pairedCharges.all (fun p => decide
    (p.2.agreement*p.1.domain ≤ p.1.agreement*p.2.domain)) = true := by decide

/-- Each source DKT ceiling also remains inside the common coefficient-count
query radius 3/2*sqrt(K_s/n_s), despite its integer ceiling. -/
theorem all_fold_thresholds_inside_query_radius : pairedCharges.all (fun p => decide
    (4*p.1.agreement^2*p.2.domain ≤ 9*p.2.coefficients*p.1.domain^2)) = true := by decide

theorem member_source_dominates (p : Term × Term) (hp : p ∈ pairedCharges) :
    Dominates p.1 p.2 := by
  have h := List.all_eq_true.mp source_dominates_row_charges p hp
  exact of_decide_eq_true h

/-- Exact final-mix geometry: all 16 rows have already been folded, and both
mask and disclosed coefficient vectors have the full last-row length. -/
theorem final_mix_coefficients :
    messageCells stageLast 0 = 944 ∧ messageCells stageLast 4 = 59 ∧
    coefficients stageLast = 59 ∧ rowDomain stageLast = 262144 := by decide

def sourceMix : Term := ⟨"mix/private/21",58,262144,1,3,5799,237,18779,1,3,119⟩
def trueMix : Term := ⟨"mix/true/private/21",59,262144,1,3,5849,235,18455,1,3,119⟩

theorem final_mix_source_count : sourceMix.coefficients = coefficients stageLast-1 := by decide

theorem final_mix_true_count : trueMix.coefficients = coefficients stageLast := by decide

theorem final_mix_degrees : degree sourceMix = 57 ∧ degree trueMix = 58 := by decide

theorem final_mix_source_is_conservative : Dominates sourceMix trueMix := by decide

theorem both_final_mix_exact_floors :
    lineCertificate sourceMix 119 = true ∧ lineCertificate sourceMix 120 = false ∧
    lineCertificate trueMix 119 = true ∧ lineCertificate trueMix 120 = false := by decide

/-- Floor 119 plus a 13.5-bit lower certificate for the capped 14-bit grind
reaches the 129.5-bit component target. This is accounting only; it is not an
assumption-free theorem that grinding reduces an adversary's probability. -/
theorem final_mix_credited_target :
    lineCertificate sourceMix 119 = true ∧ GrindCredit (finalMixPow 27) 27 ∧
    259 ≤ 2*119+27 := by decide

/-- The narrow query uses coefficient count K, not the theorem degree D=K-1. -/
def narrowQuery : QueryTerm := ⟨"private/21/2",545,1048576,1,23,112⟩

theorem stage_two_geometry :
    coefficients stageTwo = 545 ∧ rowDomain stageTwo = 2^20 ∧
    stageTwo.seeds = stageTwo.queries+1 ∧ stageTwo.main = 512 ∧ stageTwo.aux = 9 := by decide

theorem narrow_query_is_current : narrowQuery ∈ CurrentParameters.queries := by decide

theorem narrow_query_matches_stage : narrowQuery.c = coefficients stageTwo ∧
    narrowQuery.d = rowDomain stageTwo ∧ narrowQuery.queries = stageTwo.queries := by decide

theorem narrow_query_floor : queryCertificate narrowQuery 112 = true ∧
    queryCertificate narrowQuery 113 = false := by decide

/-- With the represented rate fixed, every smaller query count fails 112. -/
theorem narrow_query_minimal (q : Nat) (hq : q < 23) :
    queryCertificate {narrowQuery with queries := q} 112 = false := by
  have hall : (List.range 23).all (fun q => decide
      (queryCertificate {narrowQuery with queries := q} 112 = false)) = true := by decide
  exact of_decide_eq_true (List.all_eq_true.mp hall q (List.mem_range.mpr hq))

/-- Stage-two seeds equal q+1, so changing its query count changes K as well.
The main and auxiliary counts are fixed by the preceding stages. -/
def seedCoupledQuery (q : Nat) : QueryTerm :=
  {narrowQuery with c := q+522, queries := q}

theorem seed_coupled_query_minimal : seedCoupledQuery 23 = narrowQuery ∧
    ∀ q : Nat, q < 23 → queryCertificate (seedCoupledQuery q) 112 = false := by
  constructor
  · decide
  · intro q hq
    have hall : (List.range 23).all (fun q => decide
        (queryCertificate (seedCoupledQuery q) 112 = false)) = true := by decide
    exact of_decide_eq_true (List.all_eq_true.mp hall q (List.mem_range.mpr hq))

/-- Integer-power encoding of a rational bit threshold units/scale. Its
interpretation via positive real logarithms remains an explicit boundary. -/
def scaledQueryCertificate (t : QueryTerm) (scale units : Nat) : Bool :=
  decide (((2*t.m+1)^2*t.c)^(t.queries*scale) * 2^(2*units) ≤
    (4*t.m^2*t.d)^(t.queries*scale))

/-- 112.0095 ≤ raw bits < 112.0096, encoded without floating point. -/
theorem narrow_query_four_decimal_bracket :
    scaledQueryCertificate narrowQuery 10000 1120095 = true ∧
    scaledQueryCertificate narrowQuery 10000 1120096 = false := by decide

/-- A quarter-coefficient upward perturbation of the rate still passes. This
is a precise interval guard for implementations, not an IEEE error theorem. -/
def safeUpperRateQuery : QueryTerm := ⟨"private/21/2/safe-upper",2181,4194304,1,23,112⟩

theorem quarter_coefficient_margin : queryCertificate safeUpperRateQuery 112 = true := by decide

/-- A whole additional coefficient would cross 112: no broad off-by-one
robustness claim is justified by the small positive margin. -/
theorem one_extra_coefficient_fails :
    queryCertificate {narrowQuery with c := 546} 112 = false := by decide

theorem one_less_coefficient_passes :
    queryCertificate {narrowQuery with c := 544} 112 = true := by decide

/-- The same ±1 sensitivity in the million-point domain does not cross 112. -/
theorem neighboring_domains_pass :
    queryCertificate {narrowQuery with d := 1048575} 112 = true ∧
    queryCertificate {narrowQuery with d := 1048577} 112 = true := by decide

/-- Re-solving with one additional query also adds one seed coefficient;
that coupled change remains safely above the threshold. -/
theorem additional_query_and_seed_pass :
    queryCertificate {narrowQuery with c := 546, queries := 24} 112 = true := by decide

/-- The ceiling of the source continuous agreement radius has exactly
35,859 coordinates; both sides are squared positive integer comparisons. -/
theorem query_agreement_ceiling :
    4*(35859-1)^2 < 9*545*1048576 ∧ 9*545*1048576 ≤ 4*35859^2 := by decide

/-- A direct finite bad-set/query comparison, for uniform independent samples
with replacement. Its application to Fiat-Shamir remains external. -/
def agreementCertificate (agreement domain queries bits : Nat) : Bool :=
  decide (agreement^queries * 2^bits ≤ domain^queries)

/-- Even rounding the continuous radius upward to one whole domain point
preserves the raw 112-bit comparison. -/
theorem rounded_agreement_passes : agreementCertificate 35859 1048576 23 112 = true := by decide

theorem one_more_agreement_passes : agreementCertificate 35860 1048576 23 112 = true := by decide

/-- Exact count sensitivity: 35,868 bad coordinates pass, 35,869 do not. -/
theorem largest_integer_agreement_at_112 :
    agreementCertificate 35868 1048576 23 112 = true ∧
    agreementCertificate 35869 1048576 23 112 = false := by decide

/-- DKT's actual row-code ceiling uses D=544 and is below the source query
radius based on K=545. This is a conservative radius distinction. -/
theorem row_agreement_inside_query_radius : 4*35826^2 ≤ 9*545*1048576 := by decide

end Tacit.PrivateGeometry
