import Tacit.DKT26
import Tacit.SpendShape

/-!
# Exact arithmetic for the pinned forced-spend security report

The pinned p3-security report takes the minimum bit count across rounds,
then maximizes over admissible multiplicities. This module certifies that
specific convention. It does not assert that a minimum is an additive
whole-protocol error bound, or prove a Fiat-Shamir/grinding reduction.

Source geometry is K=256 coefficients, n=16384 evaluation points, degree
D=255, nominal rate 1/64. The five-dimensional KoalaBear field has at least
2^154 elements; the report conservatively uses that lower bound. The 636
opening powers require challenge degree 635, with a separate interpolation
degree H. Four finite H witnesses below check that premise explicitly.

The coding-theory results of DKT26, the ALI/DEEP reduction, commitments,
uniformity and grinding assumptions, and Rust-to-model correspondence
remain external. The certificate is for the 32-query spend configuration; the spend-security script under `scripts/` reproduces its numbers.
-/

namespace Tacit.SpendSecurity
open Tacit.DKT26

set_option maxRecDepth 100000
set_option maxHeartbeats 0
set_option exponentiation.threshold 10000

def coefficients : Nat := 256
def domain : Nat := 16384
def fieldLowerBound : Nat := 2^154
def constraints : Nat := 371
def maxConstraintDegree : Nat := 3
def quotientChunks : Nat := 8
def maxCombo : Nat := 2
def batchedFunctions : Nat := 636
def queries : Nat := Tacit.SpendShape.queries
def queryGrindingCredit : Nat := 20

/-- Security and codec geometry share one current query-count definition. -/
theorem query_count_matches_shape : queries = Tacit.SpendShape.queries ∧ queries = 32 := by decide

theorem pinned_opening_count :
    2*(254+5) + 2*14 + 8*(5+5) + (5+5) = batchedFunctions := by decide

theorem hiding_height_and_rate :
    coefficients = 2^(7+1) ∧ domain = coefficients*2^6 ∧
    coefficients-1 = 255 := by decide

theorem conservative_field_cardinality : fieldLowerBound ≤ SecurityBudget.fieldCard :=
  SecurityBudget.field_card_bits.1

def deepFactor : Nat :=
  max (maxConstraintDegree*(coefficients+maxCombo-1)+(coefficients-1))
    ((quotientChunks+1)*coefficients+maxCombo-1)

theorem chunked_deep_factor : deepFactor = 2305 := by decide

/-- Exact nominal-rate agreement alpha=(2m+1)/(16m). -/
def agreementNumerator (m : Nat) : Nat := 2*m+1
def agreementDenominator (m : Nat) : Nat := 16*m
def listSize (m : Nat) : Nat := 8*m+4

structure Fraction where
  numerator : Nat
  denominator : Nat
  deriving DecidableEq, Repr

def withinBits (e : Fraction) (bits : Nat) : Bool :=
  decide (0 < e.denominator ∧ e.numerator*2^bits ≤ e.denominator)

def fractionLE (a b : Fraction) : Prop :=
  a.numerator*b.denominator ≤ b.numerator*a.denominator

instance (a b : Fraction) : Decidable (fractionLE a b) := by
  unfold fractionLE
  infer_instance

def larger (a b : Fraction) : Fraction := if fractionLE a b then b else a

def queryError (m credit : Nat) : Fraction :=
  ⟨(agreementNumerator m)^queries, (agreementDenominator m)^queries*2^credit⟩

/-- DKT26 closed exceptional charge n^2 (2m+1)^3 / (3D). -/
def dktCharge (m : Nat) : Fraction :=
  ⟨domain^2*(2*m+1)^3, 3*(coefficients-1)⟩

/-- BCIKS20 source comparison at nominal rate 1/64. -/
def bciksCharge (m : Nat) : Fraction :=
  ⟨4*domain^2*(2*m+1)^7, 3⟩

def scaleOverField (factor : Nat) (e : Fraction) : Fraction :=
  ⟨factor*e.numerator,e.denominator*fieldLowerBound⟩

/-- Seven terms expose both parts of the source's folding maximum.
The weighted term uses n+1, as upstream does, not the local test's n. -/
def terms (m credit : Nat) (bciks : Bool := false) : List Fraction :=
  let charge := if bciks then bciksCharge m else dktCharge m
  [⟨constraints*listSize m,fieldLowerBound⟩,
   ⟨deepFactor*listSize m,fieldLowerBound⟩,
   queryError m credit,
   scaleOverField 7 charge,
   ⟨64*(domain+1)*(2*m+1),fieldLowerBound⟩,
   scaleOverField (batchedFunctions-1) charge,
   ⟨1,2^128⟩]

def reportCertificate (m credit bits : Nat) (bciks : Bool := false) : Bool :=
  (terms m credit bciks).all (fun e => withinBits e bits)

def worstTerm (m credit : Nat) (bciks : Bool := false) : Fraction :=
  (terms m credit bciks).foldl larger ⟨0,1⟩

def admissible (m : Nat) : Bool :=
  decide (3 ≤ m ∧ m ≤ 1000 ∧
    4*maxCombo*m^2 < coefficients*(4*m+1))

def candidates : List Nat := (List.range 1001).filter admissible

theorem candidate_range_exact : candidates = (List.range 126).map (fun i => i+3) := by decide

theorem candidates_satisfy_geometry : candidates.all (fun m => decide
    (3 ≤ m ∧ m ≤ 128 ∧
     agreementNumerator m < agreementDenominator m ∧
     (coefficients+maxCombo)*agreementDenominator m < agreementNumerator m*domain))
    = true := by decide

theorem current_report_clears_113 : reportCertificate 9 20 113 = true := by decide

theorem current_report_fails_114 : reportCertificate 9 20 114 = false := by decide

theorem no_candidate_clears_114 :
    candidates.all (fun m => !(reportCertificate m 20 114)) = true := by decide

theorem current_report_query_binds : worstTerm 9 20 = queryError 9 20 := by decide

/-- The exact fractions, not floating-point tie breaking, select m=9. -/
theorem current_optimum_exact : candidates.all (fun m => decide
    (fractionLE (worstTerm 9 20) (worstTerm m 20))) = true := by decide

theorem current_term_floors :
    ((terms 9 20).zip [139,136,113,120,129,113,128]).all
      (fun (e,b) => withinBits e b && !(withinBits e (b+1))) = true := by decide

theorem zero_credit_report_clears_95 : reportCertificate 128 0 95 = true := by decide

theorem no_zero_credit_candidate_clears_96 :
    candidates.all (fun m => !(reportCertificate m 0 96)) = true := by decide

/-- Removing credit at the credited optimum keeps m fixed; it is not the
reoptimized zero-credit report. This is the source comment's approximate 93. -/
theorem fixed_credited_optimum_without_credit_clears_93 :
    reportCertificate 9 0 93 = true := by decide

theorem fixed_credited_optimum_without_credit_fails_94 :
    reportCertificate 9 0 94 = false := by decide

theorem fixed_credited_optimum_without_credit_query_binds :
    worstTerm 9 0 = queryError 9 0 := by decide

theorem zero_credit_term_floors :
    ((terms 128 0).zip [135,132,95,108,125,102,128]).all
      (fun (e,b) => withinBits e b && !(withinBits e (b+1))) = true := by decide

theorem zero_credit_query_binds : worstTerm 128 0 = queryError 128 0 := by decide

theorem zero_credit_optimum_exact : candidates.all (fun m => decide
    (fractionLE (worstTerm 128 0) (worstTerm m 0))) = true := by decide

theorem bciks_report_clears_96 : reportCertificate 3 20 96 true = true := by decide

theorem no_bciks_candidate_clears_97 :
    candidates.all (fun m => !(reportCertificate m 20 97 true)) = true := by decide

theorem bciks_batch_binds : worstTerm 3 20 true =
    scaleOverField (batchedFunctions-1) (bciksCharge 3) := by decide

theorem bciks_optimum_exact : candidates.all (fun m => decide
    (fractionLE (worstTerm 3 20 true) (worstTerm m 20 true))) = true := by decide

/-- Agreement powers lose exactly the declared query credit at fixed m. -/
theorem credited_query_denominator (m : Nat) :
    (queryError m 20).denominator = (queryError m 0).denominator*2^20 := by
  simp [queryError]

/-- The list code may have degree K after the opening quotient is multiplied
by a linear factor. Its D=256 is separate from the FRI D=255. -/
def listGeometry9 : Term :=
  ⟨"spend/ALI-DEEP/list/m9",257,16384,9,9,2162,75,1925,1,0,0⟩

theorem list_geometry_valid : Geometry listGeometry9 := by decide

theorem source_list_size_conservative :
    listBound listGeometry9 ≤ listSize 9 := by decide

def curveWitnesses : List CurveTerm := [
  ⟨⟨"spend/fold/m9",256,16384,9,9,2158,76,1932,7,0,0⟩,13530,0⟩,
  ⟨⟨"spend/batch/m9",256,16384,9,9,2158,76,1932,635,0,0⟩,1227381,0⟩,
  ⟨⟨"spend/fold/m128",256,16384,128,128,2052,1030,353642,7,0,0⟩,2475499,0⟩,
  ⟨⟨"spend/batch/m128",256,16384,128,128,2052,1030,353642,635,0,0⟩,224563146,0⟩]

theorem curve_interpolation_geometry :
    curveWitnesses.all (fun w => decide (CurveGeometry w)) = true := by decide

/-- H=ceil(ell*(m+1/2)^2*n/(3D))-1, retaining the rounding inside ell. -/
theorem curve_challenge_degree_ceilings : curveWitnesses.all (fun w => decide
    (w.challengeDegree*12*degree w.base <
      w.base.curve*(2*w.base.m+1)^2*w.base.domain ∧
     w.base.curve*(2*w.base.m+1)^2*w.base.domain ≤
      (w.challengeDegree+1)*12*degree w.base)) = true := by decide

theorem curve_dimension_surpluses :
    curveWitnesses.map (fun w => interpolationVariables w-interpolationConstraints w) =
      [45838170,4157294718,51537191647,4675150380014] := by decide

/-- Higher actual agreement, using sqrt(K/n), meets the stricter witness
threshold based on sqrt((K-1)/n); no favorable floating rounding is used. -/
theorem actual_agreement_covers_curve_threshold :
    curveWitnesses.all (fun w => decide
      (w.base.agreement*agreementDenominator w.base.m ≤
       agreementNumerator w.base.m*w.base.domain)) = true := by decide

/-- Independent finite E_ord(H) evaluation is below the source's ell*C.
This closes the numerical curve-H premise without treating a line H as a
degree-635 interpolation certificate. The paper's theorem remains external. -/
theorem finite_curve_count_below_source_charge :
    curveWitnesses.all (fun w => decide
      (curveNumerator w * 3*degree w.base <
       w.base.curve*w.base.domain^2*(2*w.base.m+1)^3*denominator w.base))
      = true := by decide

theorem batch_line_H_has_no_surplus :
    let w : CurveTerm :=
      ⟨⟨"spend/batch/line-H",256,16384,9,9,2158,76,1932,635,0,0⟩,1932,0⟩
    interpolationVariables w ≤ interpolationConstraints w := by decide

end Tacit.SpendSecurity
