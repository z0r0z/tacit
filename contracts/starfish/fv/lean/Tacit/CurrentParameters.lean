import Tacit.DKT26

/-! Generated exact arithmetic certificates for the source-confirmed 6a9a8f2
accounting and the independently supplied calculator. Source equivalence is
tested by current_parameters.py; it is not a verified Rust extraction.
The two private K conventions stay separate. Release keys remain unbound. -/
namespace Tacit.CurrentParameters
open Tacit.DKT26

set_option maxRecDepth 100000
set_option maxHeartbeats 0
set_option exponentiation.threshold 10000

def sourceCommit : String := "6a9a8f27af5573394a4ee6965e16056d7e473a7d"
def calculatorRevision : String := "b73a6c0c3d83cc3514f36de4a3c3536454eb64cf"

def coreFolds : List Term := [
  ⟨"core/21/1/1",131072,2097152,3,3,611667,14,65,1,3,124⟩,
  ⟨"core/21/1/2",65536,1048576,3,3,305833,14,65,1,3,125⟩,
  ⟨"core/21/1/3",32768,524288,3,3,152915,14,65,1,3,126⟩,
  ⟨"core/21/1/4",16384,262144,3,3,76457,14,65,1,3,127⟩,
  ⟨"core/21/1/5",8192,131072,3,3,38227,14,65,1,3,128⟩,
  ⟨"core/21/1/6",4096,65536,3,3,19113,14,65,1,3,129⟩,
  ⟨"core/21/2/1",2048,262144,3,3,27026,39,522,1,3,124⟩,
  ⟨"core/21/2/2",1024,131072,3,3,13510,39,523,1,3,125⟩,
  ⟨"core/21/2/3",512,65536,3,3,6752,39,523,1,3,126⟩,
  ⟨"core/21/2/4",256,32768,3,3,3373,39,524,1,3,127⟩,
  ⟨"core/21/2/5",128,16384,3,3,1683,39,526,1,3,128⟩,
  ⟨"core/21/2/6",64,8192,3,3,839,39,530,1,3,129⟩]

def compressFolds : List Term := [
  ⟨"compress/21/0/1",1048576,33554432,1,3,8897459,19,130,1,3,119⟩,
  ⟨"compress/21/0/2",524288,16777216,1,3,4448727,19,130,1,3,120⟩,
  ⟨"compress/21/1/1",262144,134217728,1,3,8897446,79,2090,1,3,113⟩,
  ⟨"compress/21/1/2",131072,67108864,1,3,4448715,79,2090,1,3,114⟩,
  ⟨"compress/21/1/3",65536,33554432,1,3,2224349,79,2090,1,3,115⟩,
  ⟨"compress/21/1/4",32768,16777216,1,3,1112166,79,2090,1,3,116⟩,
  ⟨"compress/21/2/1",16384,16777216,1,3,786408,112,4181,1,3,115⟩,
  ⟨"compress/21/2/2",8192,8388608,1,3,393192,112,4181,1,3,116⟩,
  ⟨"compress/21/2/3",4096,4194304,1,3,196584,112,4182,1,3,117⟩,
  ⟨"compress/21/2/4",2048,2097152,1,3,98280,112,4183,1,3,118⟩,
  ⟨"compress/21/3/1",1024,4194304,1,3,98256,224,16741,1,3,115⟩,
  ⟨"compress/21/3/2",512,2097152,1,3,49104,224,16758,1,3,116⟩,
  ⟨"compress/21/3/3",256,1048576,1,3,24528,224,16790,1,3,117⟩,
  ⟨"compress/21/3/4",128,524288,1,3,12240,224,16857,1,3,118⟩]

def q6Folds : List Term := [
  ⟨"q6/21/0/1",1048576,67108864,1,3,12582906,28,261,1,3,117⟩,
  ⟨"q6/21/0/2",524288,33554432,1,3,6291450,28,261,1,3,118⟩,
  ⟨"q6/21/0/3",262144,16777216,1,3,3145722,28,261,1,3,119⟩,
  ⟨"q6/21/1/1",131072,16777216,1,3,2224358,39,522,1,3,118⟩,
  ⟨"q6/21/1/2",65536,8388608,1,3,1112175,39,522,1,3,119⟩,
  ⟨"q6/21/1/3",32768,4194304,1,3,556083,39,522,1,3,120⟩,
  ⟨"q6/21/1/4",16384,2097152,1,3,278038,39,522,1,3,121⟩,
  ⟨"q6/21/2/1",8192,4194304,1,3,278029,79,2090,1,3,118⟩,
  ⟨"q6/21/2/2",4096,2097152,1,3,139006,79,2091,1,3,119⟩,
  ⟨"q6/21/2/3",2048,1048576,1,3,69495,79,2091,1,3,120⟩,
  ⟨"q6/21/2/4",1024,524288,1,3,34739,79,2092,1,3,121⟩,
  ⟨"q6/21/3/1",512,524288,1,3,24552,112,4189,1,3,120⟩,
  ⟨"q6/21/3/2",256,262144,1,3,12264,112,4197,1,3,121⟩,
  ⟨"q6/21/3/3",128,131072,1,3,6120,112,4214,1,3,122⟩,
  ⟨"q6/21/4/1",64,131072,1,3,4311,159,8495,1,3,121⟩,
  ⟨"q6/21/4/2",32,65536,1,3,2139,160,8632,1,3,122⟩,
  ⟨"q6/21/4/3",16,32768,1,3,1052,163,8920,1,3,123⟩]

def privateFolds : List Term := [
  ⟨"private/21/0/1",1057232,67108864,1,3,12634736,27,259,1,3,117⟩,
  ⟨"private/21/0/2",528616,33554432,1,3,6317365,27,259,1,3,118⟩,
  ⟨"private/21/0/3",264308,16777216,1,3,3158680,27,259,1,3,119⟩,
  ⟨"private/21/0/4",132154,8388608,1,3,1579337,27,259,1,3,120⟩,
  ⟨"private/21/1/1",66336,33554432,1,3,2237885,78,2065,1,3,115⟩,
  ⟨"private/21/1/2",33168,16777216,1,3,1118934,78,2065,1,3,116⟩,
  ⟨"private/21/1/3",16584,8388608,1,3,559459,78,2065,1,3,117⟩,
  ⟨"private/21/1/4",8292,4194304,1,3,279721,78,2065,1,3,118⟩,
  ⟨"private/21/2/1",4360,8388608,1,3,286834,153,7858,1,3,115⟩,
  ⟨"private/21/2/2",2180,4194304,1,3,143401,153,7859,1,3,116⟩,
  ⟨"private/21/2/3",1090,2097152,1,3,71684,153,7863,1,3,117⟩,
  ⟨"private/21/2/4",545,1048576,1,3,35826,153,7870,1,3,118⟩,
  ⟨"private/21/3/1",472,2097152,1,3,47143,233,18181,1,3,116⟩,
  ⟨"private/21/3/2",236,1048576,1,3,23547,233,18219,1,3,117⟩,
  ⟨"private/21/3/3",118,524288,1,3,11749,234,18297,1,3,118⟩,
  ⟨"private/21/3/4",59,262144,1,3,5849,235,18455,1,3,119⟩]

def batchingTerms : List Term := [
  ⟨"batch/core/21",262144,524288,0,9,393216,13,60,543,0,123⟩,
  ⟨"batch/compress/21",524288,16777216,1,3,4448727,19,130,63,0,119⟩,
  ⟨"batch/q6/21",262144,16777216,1,3,3145722,28,261,543,0,116⟩,
  ⟨"batch/private/21",132154,8388608,1,3,1579337,27,259,543,0,117⟩]

def sourceFinalMix : List Term := [
  ⟨"mix/private/21",58,262144,1,3,5799,237,18779,1,3,119⟩]

def calculatorPrivateFolds : List Term := [
  ⟨"calculator/private/21/0/1",132154,67108864,1,3,4467039,78,2073,1,3,114⟩,
  ⟨"calculator/private/21/0/2",132154,33554432,1,3,3158674,55,1036,1,3,116⟩,
  ⟨"calculator/private/21/0/3",132154,16777216,1,3,2233520,39,518,1,3,118⟩,
  ⟨"calculator/private/21/0/4",132154,8388608,1,3,1579337,27,259,1,3,120⟩,
  ⟨"calculator/private/21/1/1",8292,33554432,1,3,791170,222,16525,1,3,112⟩,
  ⟨"calculator/private/21/1/2",8292,16777216,1,3,559442,157,8262,1,3,114⟩,
  ⟨"calculator/private/21/1/3",8292,8388608,1,3,395585,111,4131,1,3,116⟩,
  ⟨"calculator/private/21/1/4",8292,4194304,1,3,279721,78,2065,1,3,118⟩,
  ⟨"calculator/private/21/2/1",545,8388608,1,3,101330,434,62965,1,3,112⟩,
  ⟨"calculator/private/21/2/2",545,4194304,1,3,71651,307,31482,1,3,114⟩,
  ⟨"calculator/private/21/2/3",545,2097152,1,3,50665,217,15741,1,3,116⟩,
  ⟨"calculator/private/21/2/4",545,1048576,1,3,35826,153,7870,1,3,118⟩,
  ⟨"calculator/private/21/3/1",59,2097152,1,3,16544,665,147644,1,3,113⟩,
  ⟨"calculator/private/21/3/2",59,1048576,1,3,11698,470,73822,1,3,115⟩,
  ⟨"calculator/private/21/3/3",59,524288,1,3,8272,332,36911,1,3,117⟩,
  ⟨"calculator/private/21/3/4",59,262144,1,3,5849,235,18455,1,3,119⟩]

def calculatorFinalMix : List Term := [
  ⟨"calculator/mix/private/21",59,262144,1,3,5849,235,18455,1,3,119⟩]

def curveTerms : List CurveTerm := [
  ⟨⟨"batch/core/21",262144,524288,0,9,393216,13,60,543,0,123⟩,11504,116⟩,
  ⟨⟨"batch/compress/21",524288,16777216,1,3,4448727,19,130,63,0,119⟩,1102,117⟩,
  ⟨⟨"batch/q6/21",262144,16777216,1,3,3145722,28,261,543,0,116⟩,14156,113⟩,
  ⟨⟨"batch/private/21",132154,8388608,1,3,1579337,27,259,543,0,117⟩,14092,114⟩]

def sourceTerms : List Term := coreFolds ++ compressFolds ++ q6Folds ++
  privateFolds ++ batchingTerms ++ sourceFinalMix
def calculatorTerms : List Term := calculatorPrivateFolds ++ calculatorFinalMix
def allDktTerms : List Term := sourceTerms ++ calculatorTerms
def lineTerms : List Term := coreFolds ++ compressFolds ++ q6Folds ++ privateFolds ++
  sourceFinalMix ++ calculatorTerms
def sourceCurveTerms : List CurveTerm := batchingTerms.map (fun t => ⟨t,t.zDegree,t.floor⟩)

def queries : List SecurityBudget.QueryTerm := [
  ⟨"core/21/0",1,2,0,270,112⟩,
  ⟨"core/21/1",1,16,3,64,112⟩,
  ⟨"core/21/2",1,128,3,35,112⟩,
  ⟨"compress/21/0",1,32,1,59,112⟩,
  ⟨"compress/21/1",1,512,1,29,112⟩,
  ⟨"compress/21/2",1,1024,1,26,112⟩,
  ⟨"compress/21/3",1,4096,1,21,112⟩,
  ⟨"q6/21/0",1,64,1,49,117⟩,
  ⟨"q6/21/1",1,128,1,41,117⟩,
  ⟨"q6/21/2",1,512,1,30,117⟩,
  ⟨"q6/21/3",1,1024,1,27,117⟩,
  ⟨"q6/21/4",1,2048,1,24,117⟩,
  ⟨"private/21/0",132154,8388608,1,47,112⟩,
  ⟨"private/21/1",8292,4194304,1,29,112⟩,
  ⟨"private/21/2",545,1048576,1,23,112⟩,
  ⟨"private/21/3",59,262144,1,21,112⟩]

def uniqueFolds : List SecurityBudget.FoldTerm := [
  ⟨"core/21/0/1",1,2,2097152,0,135⟩,
  ⟨"core/21/0/2",1,2,1048576,0,136⟩,
  ⟨"core/21/0/3",1,2,524288,0,137⟩]

/-- Every base line parameter ceiling, agreement, and denominator side condition. -/
theorem all_geometry_valid : allDktTerms.all (fun t => decide (Geometry t)) = true := by decide

/-- Exact floors for 81 declared expressions; curve interpolation is checked separately. -/
theorem all_floors_exact : allDktTerms.all (fun t =>
    certificate t t.floor && !(certificate t (t.floor+1))) = true := by decide

/-- Radius m0=1 survives; charging the theorem itself at m=1 does not. -/
theorem radius_one_exists : sourceTerms.any (fun t => decide (t.radiusM = 1 ∧ t.m = 3)) = true := by decide

/-- Regression gate: all old theorem-m=1 mutations fail, independently of bit count. -/
theorem old_multiplicity_mutations_rejected : allDktTerms.all (fun t =>
    !(certificate { t with m := 1 } 0)) = true := by decide

/-- All declared expressions clear 112 arithmetically; this does not justify curve H. -/
theorem declared_expression_floor_112 : allDktTerms.all (fun t => certificate t 112) = true := by decide

/-- Unique decoding uses its own expression, with no Johnson multiplicity. -/
theorem unique_folds_exact : uniqueFolds.all (fun t =>
    SecurityBudget.foldCertificate t t.floor &&
    !(SecurityBudget.foldCertificate t (t.floor+1))) = true := by decide

theorem unique_folds_raw_floor : uniqueFolds.all (fun t =>
    SecurityBudget.foldCertificate t 112) = true := by decide

/-- All 16 raw query targets and minimal counts, with radius m0 separate from theorem m. -/
theorem query_counts_minimal : queries.all (fun t =>
    SecurityBudget.queryCertificate t t.target &&
    !(SecurityBudget.queryCertificate { t with queries := t.queries-1 } t.target)) = true := by decide

theorem query_floor_112 : queries.all (fun t => SecurityBudget.queryCertificate t 112) = true := by decide

/-- Reusable member-level arithmetic statement; crypto hypotheses remain external. -/
theorem member_floor (t : Term) (h : t ∈ allDktTerms) :
    certificate t 112 = true := List.all_eq_true.mp declared_expression_floor_112 t h

/-- A current certificate entails theorem-side admissibility for that member. -/
theorem member_multiplicity (t : Term) (h : t ∈ allDktTerms) : 3 ≤ t.m :=
  valid_multiplicity t (certificate_requires_geometry t 112 (member_floor t h))

/-- Assumed batching sizing caps are 544, 64, 544, 544 stripes; native enforcement is separate. -/
theorem batching_curve_degrees : batchingTerms.map Term.curve =
    [curveDegree 544, curveDegree 64, curveDegree 544, curveDegree 544] := by decide

/-- Interleaving is not an additional factor in the bound; these are row domains. -/
theorem batching_row_domains : batchingTerms.map Term.domain =
    [2^(21-3+1), 2^(21-2+5), 2^(21-3+6), 2^23] := by decide

theorem batching_has_zero_list_charge : batchingTerms.all (fun t => decide (t.listCharge = 0)) = true := by decide

/-- Source and calculator differ at private stage 1, binary fold 1. -/
theorem private_coefficient_conventions_differ :
    sourceFoldCoefficients 8292 4 1 = 66336 ∧
    foldDomain (2^22) 4 1 = 2^25 ∧
    sourceFoldCoefficients 8292 4 1 ≠ 8292 := by decide

/-- Final mix subtracts one before the DKT routine subtracts one again in the source. -/
theorem final_mix_conventions_differ :
    sourceFinalMix.map Term.coefficients = [58] ∧
    calculatorFinalMix.map Term.coefficients = [59] ∧
    sourceFinalMix.map degree = [57] ∧ calculatorFinalMix.map degree = [58] := by decide

/-- Both final-mix conventions have the same conservative integer floor. -/
theorem both_final_mix_floors_119 :
    (sourceFinalMix ++ calculatorFinalMix).all (fun t =>
      certificate t 119 && !(certificate t 120)) = true := by decide

/-- Exact minimum floor over coreFolds; displayed decimals are not premises. -/
theorem coreFolds_minimum : coreFolds.all (fun t => certificate t 124) = true ∧
    coreFolds.any (fun t => decide (t.floor = 124)) = true := by decide

/-- Exact minimum floor over compressFolds; displayed decimals are not premises. -/
theorem compressFolds_minimum : compressFolds.all (fun t => certificate t 113) = true ∧
    compressFolds.any (fun t => decide (t.floor = 113)) = true := by decide

/-- Exact minimum floor over q6Folds; displayed decimals are not premises. -/
theorem q6Folds_minimum : q6Folds.all (fun t => certificate t 117) = true ∧
    q6Folds.any (fun t => decide (t.floor = 117)) = true := by decide

/-- Exact minimum floor over privateFolds; displayed decimals are not premises. -/
theorem privateFolds_minimum : privateFolds.all (fun t => certificate t 115) = true ∧
    privateFolds.any (fun t => decide (t.floor = 115)) = true := by decide

/-- Exact minimum floor over calculatorPrivateFolds; displayed decimals are not premises. -/
theorem calculatorPrivateFolds_minimum : calculatorPrivateFolds.all (fun t => certificate t 112) = true ∧
    calculatorPrivateFolds.any (fun t => decide (t.floor = 112)) = true := by decide

/-- Exact minimum floor over batchingTerms; displayed decimals are not premises. -/
theorem batchingTerms_minimum : batchingTerms.all (fun t => certificate t 116) = true ∧
    batchingTerms.any (fun t => decide (t.floor = 116)) = true := by decide

/-- The 77 line expressions satisfy the direct line gate as well as the raw floor. -/
theorem line_floor_112 : lineTerms.all (fun t => lineCertificate t 112) = true := by decide

/-- Explicit finite interpolation witnesses for the four assumed stripe sizing caps. -/
theorem curve_interpolation_surplus : curveTerms.all (fun t => decide (CurveGeometry t)) = true := by decide

/-- Both sides of the conservative curve floors; H is independently justified. -/
theorem curve_floors_exact : curveTerms.all (fun t =>
    curveCertificate t t.floor && !(curveCertificate t (t.floor+1))) = true := by decide

/-- Sufficient curve arithmetic clears 112 at every assumed stripe sizing cap. -/
theorem curve_floor_112 : curveTerms.all (fun t => curveCertificate t 112) = true := by decide

/-- The current source H fails THIS sufficient interpolation test. This does
not prove that no different construction can achieve a smaller H. -/
theorem source_curve_H_has_no_surplus : sourceCurveTerms.all (fun t =>
    decide (interpolationVariables t ≤ interpolationConstraints t)) = true := by decide

/-- Consequently source arithmetic alone cannot pass the stronger curve gate. -/
theorem source_curve_H_rejected_by_interpolation_gate : sourceCurveTerms.all (fun t =>
    !(curveCertificate t 0)) = true := by decide

/-- These explicit H values are certified; no line-to-curve guess is a premise. -/
theorem curve_challenge_degrees : curveTerms.map CurveTerm.challengeDegree =
    [11504,1102,14156,14092] := by decide

/-- Their conservative integer floors differ from source-reported batching floors. -/
theorem curve_floor_values : curveTerms.map CurveTerm.floor = [116,117,113,114] := by decide

end Tacit.CurrentParameters
