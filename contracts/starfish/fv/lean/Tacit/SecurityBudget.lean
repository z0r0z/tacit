import Std

/-!
# Historical Round 2 security-accounting certificates (A4)

These historical formulas remain pinned for reproducibility. Their Johnson
folding certificates, including theorem-m=1 rows, are not current DKT26
certificates. Use `DKT26` and `CurrentParameters` for Round 3, including the
separate interpolation guard for batching curves.

Hand-written transcription of Ziren `7b8ba2963f8388ffa4d563ad05360007eb374665`:
`zk_budget.rs`, `whir/zk.rs`, `whir/jagged.rs`, `whir/compact_params.rs`;
and Tacit `c04d14c19557d446b238364cfff8e128645e3aea` `fv/ziren/params.py`.

These are integer certificates for explicitly stated rational/radical error
expressions. They do NOT prove that a cryptographic experiment has those error
probabilities, the floating-point implementation refines these expressions, or
arbitrary environment-overridden schedules satisfy the same bounds.
`ResolverFixtures.lean` separately certifies observed resolver outputs at
heights 4..26, with its precise scope and one below-112 fold made explicit. The
algebraic translation from the paper's real logarithms/radicals is documented
in `validation/security_notes.md`; real-analysis equivalence is not formalized.
All closed computations use kernel `decide`, never `native_decide`.
-/

namespace Tacit.SecurityBudget

set_option maxRecDepth 100000
set_option maxHeartbeats 0
set_option exponentiation.threshold 10000

/-- KoalaBear modulus and degree-five extension cardinality. -/
def p : Nat := 2^31 - 2^24 + 1
def fieldCard : Nat := p^5

def floorBits (elements : Nat) : Nat := elements * 3098 / 100

/-- The centibit approximation is enclosed by exact integer powers. -/
theorem base_centibits : 2^3098 ≤ p^100 ∧ p^100 < 2^3099 := by decide

theorem field_card_bits : 2^154 ≤ fieldCard ∧ fieldCard < 2^155 := by decide

theorem field_floor_bits : floorBits 5 = 154 ∧ floorBits 8 = 247 := by decide

/-- `floor_bits` never rounds its centibit estimate upward. -/
theorem floorBits_conservative (n : Nat) : floorBits n * 100 ≤ n * 3098 := by
  exact Nat.div_mul_le_self _ _

/-- For every cell count, the entropy estimate is a genuine integer-power
lower bound on the number of possible tuples. -/
theorem floorBits_exact_lower (n : Nat) : 2^(floorBits n) ≤ p^n := by
  have hc : floorBits n * 100 ≤ 3098 * n := by
    have h := floorBits_conservative n
    omega
  have hpow : (2^(floorBits n))^100 ≤ (p^n)^100 := calc
    (2^(floorBits n))^100 = 2^(floorBits n*100) := (Nat.pow_mul _ _ _).symm
    _ ≤ 2^(3098*n) := Nat.pow_le_pow_right (by decide) hc
    _ = (2^3098)^n := Nat.pow_mul _ _ _
    _ ≤ (p^100)^n := Nat.pow_le_pow_left base_centibits.1 n
    _ = (p^n)^100 := by rw [←Nat.pow_mul, ←Nat.pow_mul, Nat.mul_comm 100 n]
  by_cases h : 2^(floorBits n) ≤ p^n
  · exact h
  · have hlt : p^n < 2^(floorBits n) := by omega
    have hz := Nat.pow_lt_pow_left hlt (by decide : 100 ≠ 0)
    omega

/-- A documentation counterexample: the centibit formula is a lower estimate,
not literally floor(n log₂ p) for every n. -/
theorem centibit_estimate_is_not_exact :
    floorBits 51 = 1579 ∧ 2^1580 ≤ p^51 ∧ p^51 < 2^1581 := by decide

/-- Number of field elements whose low `bits` bits are zero. -/
def accepted (bits : Nat) : Nat := (p - 1) / 2^bits + 1

/-- The source's integer formula counts precisely multiples below p. -/
theorem accepted_indexes (bits k : Nat) :
    k < accepted bits ↔ k * 2^bits < p := by
  have hpow : 0 < 2^bits := Nat.pow_pos (by decide)
  have h := Nat.le_div_iff_mul_le (k := 2^bits) (x := k) (y := p - 1) hpow
  have hp : 0 < p := by decide
  simp only [accepted]
  constructor
  · intro hk
    have hle : k ≤ (p-1) / 2^bits := by omega
    have hm := h.mp hle
    omega
  · intro hk
    have hm : k * 2^bits ≤ p-1 := by omega
    have hle := h.mpr hm
    omega

/-- Concrete exact accepted counts; logarithms are presentation only. -/
theorem grinding_counts :
    accepted 0 = p ∧ accepted 14 = 130049 ∧ accepted 23 = 255 ∧
    accepted 27 = 16 ∧ accepted 28 = 8 := by decide

/-- Twice a bit count avoids fractional exponents: the work p/accepted(g)
meets b/2 bits iff this exact square comparison holds. -/
def GrindCredit (bits twiceCredit : Nat) : Prop :=
  accepted bits ^ 2 * 2^twiceCredit ≤ p^2

instance (b t : Nat) : Decidable (GrindCredit b t) := inferInstanceAs
  (Decidable (accepted b ^ 2 * 2^t ≤ p^2))

theorem grind_14_half_bit_certificate : GrindCredit 14 27 := by decide

theorem grind_27_half_bit_certificate : GrindCredit 27 53 := by decide

theorem grind_28_half_bit_certificate : GrindCredit 28 55 := by decide

/-- Exact field sampling gives strictly less than the nominal integer bits. -/
theorem grind_is_not_nominal :
    ¬ GrindCredit 14 28 ∧ ¬ GrindCredit 23 46 ∧
    ¬ GrindCredit 27 54 ∧ ¬ GrindCredit 28 56 := by decide

/-- The maximum final-mix grind in the pinned code is FOURTEEN, not 23. -/
def finalMixPow (finalPow : Nat) : Nat := min finalPow 14

theorem final_mix_cap : finalMixPow 27 = 14 := by decide

/-- Historical regression witness: setting 20 is not a shorter capped grind.
The actual regression test is fixed at the round-two Ziren pin. -/
theorem stale_final_mix_test : finalMixPow 20 = finalMixPow 27 := by decide

theorem genuinely_shorter_mix : finalMixPow 13 < finalMixPow 27 := by decide

/-- Pure bookkeeping: no randomness or entropy conclusion is assumed. -/
def rowSeeds (queries : Nat) := queries + 1
def maskCoefficients (k : Nat) := 2 * (k + 1)
def maskRevealed (k : Nat) := 1 + 2 * k

theorem row_seed_spare (q : Nat) : q < rowSeeds q := by
  simp [rowSeeds]

theorem mask_spare (k : Nat) : maskCoefficients k = maskRevealed k + 1 := by
  simp only [maskCoefficients, maskRevealed]
  omega

/-- Input rate is the rational c / d, not a rounded logarithm. -/
structure QueryTerm where
  label : String
  c : Nat
  d : Nat
  m : Nat
  queries : Nat
  target : Nat
  deriving DecidableEq, Repr

/-- Exact squared Johnson-query error or unique-decoding error, respectively.
For m>0 this checks ((2m+1)^2 c / (4m²d))^q ≤ 2^(-2b).
For m=0 it checks ((d+c)/(2d))^q ≤ 2^(-b). -/
def queryCertificate (t : QueryTerm) (bits : Nat) : Bool :=
  if t.m = 0 then
    decide ((t.d + t.c)^t.queries * 2^bits ≤ (2*t.d)^t.queries)
  else
    decide (((2*t.m+1)^2*t.c)^t.queries * 2^(2*bits) ≤
      (4*t.m^2*t.d)^t.queries)

/-- Each fold charges 3L plus the proximity gap, divided by p^5.
`d` is the rate denominator; `n` is the number of code evaluation points. -/
structure FoldTerm where
  label : String
  c : Nat
  d : Nat
  n : Nat
  m : Nat
  floor : Nat
  deriving DecidableEq, Repr

/-- Squaring positive sides clears the radical in
  (A / sqrt(c/d) - B) / p^5 ≤ 2^(-bits),
where A=4t+n(2t^5/(3ρ)+t), B=t(1+1/(2m))n, t=m+1/2.
This implements the cleared integer comparison directly, without f64. -/
def foldCertificate (t : FoldTerm) (bits : Nat) : Bool :=
  if t.m = 0 then
    decide (((t.d-t.c)*t.n + 8*t.d) * 2^bits ≤ 2*t.d*fieldCard)
  else
    let u := 2*t.m+1
    let a := 96*u*t.c + t.n*(u^5*t.d + 24*u*t.c)
    let z := 4*t.m*fieldCard + u^2*t.n*2^bits
    decide (a^2*t.d*(4*t.m*2^bits)^2 ≤ t.c*(48*t.c)^2*z^2)

/-- All calls use the default lsh=21 and the pinned source's explicit defaults. -/
def coreQueries : List QueryTerm := [
  ⟨"core/0",1,2^1,0,270,112⟩,
  ⟨"core/1",1,2^4,3,64,112⟩,
  ⟨"core/2",1,2^7,3,35,112⟩]

def compressQueries : List QueryTerm := [
  ⟨"compress/0",1,2^5,1,59,112⟩,
  ⟨"compress/1",1,2^9,1,29,112⟩,
  ⟨"compress/2",1,2^10,1,26,112⟩,
  ⟨"compress/3",1,2^12,1,21,112⟩]

def q6Queries : List QueryTerm := [
  ⟨"q6/0",1,2^6,1,49,117⟩,
  ⟨"q6/1",1,2^7,1,41,117⟩,
  ⟨"q6/2",1,2^9,1,30,117⟩,
  ⟨"q6/3",1,2^10,1,27,117⟩,
  ⟨"q6/4",1,2^11,1,24,117⟩]

/-- Geometry after seed counts reach [48,30,24,22]. Aux rows are
[1034,70,9,5]; main rows are [131072,8192,512,32]. -/
def privateQueries : List QueryTerm := [
  ⟨"private/0",48+131072+1034,2^23,1,47,112⟩,
  ⟨"private/1",30+8192+70,2^22,1,29,112⟩,
  ⟨"private/2",24+512+9,2^20,1,23,112⟩,
  ⟨"private/3",22+32+5,2^18,1,21,112⟩]

def allQueries := coreQueries ++ compressQueries ++ q6Queries ++ privateQueries

/-- Every one of the 16 query phases has at least the 112-bit raw certificate. -/
theorem all_queries_raw_floor :
    allQueries.all (fun t => queryCertificate t 112) = true := by decide

/-- Query targets and their exact minimality (112 raw, or 117 for Q6 +28).
This checks both sides of each ceiling operation without using logarithms. -/
theorem all_query_counts_minimal :
    allQueries.all (fun t => queryCertificate t t.target &&
      !(queryCertificate {t with queries := t.queries-1} t.target)) = true := by decide

/-- A reusable member statement, not just a collection-level Boolean. -/
theorem query_member_raw_floor (t : QueryTerm) (h : t ∈ allQueries) :
    queryCertificate t 112 = true :=
  List.all_eq_true.mp all_queries_raw_floor t h

-- FOLD_TABLE
def coreFolds : List FoldTerm := [
  ⟨"core/0/1",1,2^1,2^21,0,135⟩,
  ⟨"core/0/2",1,2^1,2^20,0,136⟩,
  ⟨"core/0/3",1,2^1,2^19,0,137⟩,
  ⟨"core/1/1",1,2^4,2^21,3,119⟩,
  ⟨"core/1/2",1,2^4,2^20,3,120⟩,
  ⟨"core/1/3",1,2^4,2^19,3,121⟩,
  ⟨"core/1/4",1,2^4,2^18,3,122⟩,
  ⟨"core/1/5",1,2^4,2^17,3,123⟩,
  ⟨"core/1/6",1,2^4,2^16,3,124⟩,
  ⟨"core/2/1",1,2^7,2^18,3,117⟩,
  ⟨"core/2/2",1,2^7,2^17,3,118⟩,
  ⟨"core/2/3",1,2^7,2^16,3,119⟩,
  ⟨"core/2/4",1,2^7,2^15,3,120⟩,
  ⟨"core/2/5",1,2^7,2^14,3,121⟩,
  ⟨"core/2/6",1,2^7,2^13,3,122⟩]

def compressFolds : List FoldTerm := [
  ⟨"compress/0/1",1,2^5,2^25,1,120⟩,
  ⟨"compress/0/2",1,2^5,2^24,1,121⟩,
  ⟨"compress/1/1",1,2^9,2^27,1,112⟩,
  ⟨"compress/1/2",1,2^9,2^26,1,113⟩,
  ⟨"compress/1/3",1,2^9,2^25,1,114⟩,
  ⟨"compress/1/4",1,2^9,2^24,1,115⟩,
  ⟨"compress/2/1",1,2^10,2^24,1,113⟩,
  ⟨"compress/2/2",1,2^10,2^23,1,114⟩,
  ⟨"compress/2/3",1,2^10,2^22,1,115⟩,
  ⟨"compress/2/4",1,2^10,2^21,1,116⟩,
  ⟨"compress/3/1",1,2^12,2^22,1,112⟩,
  ⟨"compress/3/2",1,2^12,2^21,1,113⟩,
  ⟨"compress/3/3",1,2^12,2^20,1,114⟩,
  ⟨"compress/3/4",1,2^12,2^19,1,115⟩]

def q6Folds : List FoldTerm := [
  ⟨"q6/0/1",1,2^6,2^26,1,117⟩,
  ⟨"q6/0/2",1,2^6,2^25,1,118⟩,
  ⟨"q6/0/3",1,2^6,2^24,1,119⟩,
  ⟨"q6/1/1",1,2^7,2^24,1,118⟩,
  ⟨"q6/1/2",1,2^7,2^23,1,119⟩,
  ⟨"q6/1/3",1,2^7,2^22,1,120⟩,
  ⟨"q6/1/4",1,2^7,2^21,1,121⟩,
  ⟨"q6/2/1",1,2^9,2^22,1,117⟩,
  ⟨"q6/2/2",1,2^9,2^21,1,118⟩,
  ⟨"q6/2/3",1,2^9,2^20,1,119⟩,
  ⟨"q6/2/4",1,2^9,2^19,1,120⟩,
  ⟨"q6/3/1",1,2^10,2^19,1,118⟩,
  ⟨"q6/3/2",1,2^10,2^18,1,119⟩,
  ⟨"q6/3/3",1,2^10,2^17,1,120⟩,
  ⟨"q6/4/1",1,2^11,2^17,1,119⟩,
  ⟨"q6/4/2",1,2^11,2^16,1,120⟩,
  ⟨"q6/4/3",1,2^11,2^15,1,121⟩]

def privateFolds : List FoldTerm := [
  ⟨"private/0/1",132154,2^23,2^26,1,117⟩,
  ⟨"private/0/2",132154,2^23,2^25,1,118⟩,
  ⟨"private/0/3",132154,2^23,2^24,1,119⟩,
  ⟨"private/0/4",132154,2^23,2^23,1,120⟩,
  ⟨"private/1/1",8292,2^22,2^25,1,114⟩,
  ⟨"private/1/2",8292,2^22,2^24,1,115⟩,
  ⟨"private/1/3",8292,2^22,2^23,1,116⟩,
  ⟨"private/1/4",8292,2^22,2^22,1,117⟩,
  ⟨"private/2/1",545,2^20,2^23,1,113⟩,
  ⟨"private/2/2",545,2^20,2^22,1,114⟩,
  ⟨"private/2/3",545,2^20,2^21,1,115⟩,
  ⟨"private/2/4",545,2^20,2^20,1,116⟩,
  ⟨"private/3/1",59,2^18,2^21,1,113⟩,
  ⟨"private/3/2",59,2^18,2^20,1,114⟩,
  ⟨"private/3/3",59,2^18,2^19,1,115⟩,
  ⟨"private/3/4",59,2^18,2^18,1,116⟩]

def allFolds := coreFolds ++ compressFolds ++ q6Folds ++ privateFolds

/-- All 62 folding steps have a raw 112-bit certificate. -/
theorem all_folds_raw_floor :
    allFolds.all (fun t => foldCertificate t 112) = true := by decide

/-- Every reported integer floor is bounded on both sides, exactly. -/
theorem all_fold_floors_exact :
    allFolds.all (fun t => foldCertificate t t.floor &&
      !(foldCertificate t (t.floor+1))) = true := by decide

theorem fold_member_raw_floor (t : FoldTerm) (h : t ∈ allFolds) :
    foldCertificate t 112 = true :=
  List.all_eq_true.mp all_folds_raw_floor t h

theorem number_of_components : allQueries.length = 16 ∧ allFolds.length = 62 := by decide

/-- Final mix uses degree coefficients-1=58, with the *entire* bound's rate
changed to 58/2^18, as the code specifies. -/
def finalMix : FoldTerm := ⟨"final-mix",58,2^18,2^18,1,116⟩

theorem final_mix_floor_exact :
    foldCertificate finalMix 116 = true ∧ foldCertificate finalMix 117 = false := by decide

theorem final_mix_raw_floor : foldCertificate finalMix 112 = true := by decide

/-- Floor116 + effective grind14 ≥129.5. This is accounting only; it is not
an assumption-free theorem that grinding reduces an adversary's probability. -/
theorem final_mix_credited_target :
    foldCertificate finalMix 116 = true ∧ GrindCredit (finalMixPow 27) 27 ∧
    2*116+27 = 259 := by decide

/-- o OOD samples: error expression L²·2^(o·dimension)/(2·|F|^o).
For rational rate c/d, L²=(2m+1)²d/(4c). -/
structure OodTerm where
  dimension : Nat
  rate : Nat
  samples : Nat
  floor : Nat
  deriving Repr

def oodCertificate (t : OodTerm) (bits : Nat) : Bool :=
  decide (9 * 2^t.rate * 2^(t.samples*t.dimension) * 2^bits ≤
    8 * fieldCard^t.samples)

def q6Ood : List OodTerm := [⟨18,7,2,266⟩, ⟨14,9,2,272⟩,
  ⟨10,10,2,279⟩, ⟨7,11,2,284⟩]

theorem q6_ood_floor_certificates :
    q6Ood.all (fun t => oodCertificate t t.floor &&
      !(oodCertificate t (t.floor+1))) = true := by decide

/-- params.py's sumcheck expression is 3/p^5. -/
theorem sumcheck_floor : 3*2^153 ≤ fieldCard ∧ fieldCard < 3*2^154 := by decide

/-- Historical batching expression from params.py: (nb-1)(3L+n)/|F|.
For Q6 rho=1/64, m=1, L=12 and n=2^27. This transcribes the
SCRIPT ONLY; the source's own RESULTS.md says this is superseded.
The arity is parameterized because program.json is not in this source pin. -/
def legacyBatchUnits (nb : Nat) : Nat := max 1 (nb-1) * (36 + 2^27)

def legacyBatchCertificate (nb bits : Nat) : Bool :=
  decide (legacyBatchUnits nb * 2^bits ≤ fieldCard)

theorem legacy_eight_column_batch_floor :
    legacyBatchCertificate 8 125 = true ∧ legacyBatchCertificate 8 126 = false := by decide

/-- How bit-credit conventions compose arithmetically. Integers represent
half-bit units; choosing a convention does not prove its cryptographic validity. -/
def creditTwice (rawBits grindBits creditNumerator : Nat) : Nat :=
  2*rawBits + creditNumerator*grindBits

theorem zero_credit (b g : Nat) : creditTwice b g 0 = 2*b := by
  simp [creditTwice]

theorem half_credit (b g : Nat) : creditTwice b g 1 = 2*b+g := by
  simp [creditTwice]

theorem full_credit (b g : Nat) : creditTwice b g 2 = 2*(b+g) := by
  simp [creditTwice, Nat.mul_add]

theorem q6_nominal_fold_target :
    q6Folds.all (fun t => decide (t.floor+28 ≥ 145)) = true := by decide

/-- ceil(log₂ n), with the source's n=0 convention (next_power_of_two=1). -/
def floorLog2Aux : Nat → Nat → Nat
  | 0, _ => 0
  | fuel+1, n => if 2 ≤ n then floorLog2Aux fuel (n/2)+1 else 0

def ceilLog2 (n : Nat) : Nat := if n ≤ 1 then 0 else floorLog2Aux n (n-1)+1

/-- ZkErrors::new: merge variables, layer variables, 5-vs-3 degree delta. -/
def gkrVariables (maxLogRows interactions : Nat) : List Nat :=
  ((List.range (interactions+1)).map (·+1)) ++
  ((List.range (maxLogRows-1)).map (·+(interactions+1)))

def soundnessUnits (maxLogRows interactions stages : Nat) : Nat :=
  let vars := gkrVariables maxLogRows interactions
  2 + ((vars.zipIdx).map (fun (v,k) =>
    1 + (if k < interactions+1 then 5*v else (5-3)*v))).sum +
    (vars.length+4) + stages+1

def maskSoundnessBits (maxLogRows interactions stages : Nat) : Nat :=
  floorBits 5 - ceilLog2 (soundnessUnits maxLogRows interactions stages)

/-- Number of base cells consumed by ZkCellLayout::new, dimension five. -/
def maskCellsUsed (maxLogRows interactions stripes : Nat) : Nat :=
  60*5 + 4*32*5 + 2*32*5 + 3*5 +
  ((gkrVariables maxLogRows interactions).map (fun v => 5*v*5+4*5)).sum + stripes*5

def privateLeafBits (mainStripes : Nat) : Nat :=
  min (floorBits (mainStripes*16-5)) (floorBits (16*5-5))

def privateLeaves : Nat := 2^23+2^22+2^20+2^18

def leafGuessBits (mainStripes : Nat) : Nat :=
  privateLeafBits mainStripes - (64 + ceilLog2 privateLeaves)

/-- Compatibility name retained from round one. This is ONLY the leaf-guess
component; it is not the whole simulation error. -/
abbrev simulationBits := leafGuessBits

/-- Exact finite census used by zk_budget.rs's own tests (interactions1..10,
max rows20, main stripes3, total stripes6), now kernel checked. -/
theorem budget_test_census :
    (List.range 10).all (fun i =>
      decide (maskSoundnessBits 20 (i+1) 4 ≥ 140 ∧
        maskCellsUsed 20 (i+1) 6 ≤ 2^14)) = true := by decide

/-- Historical theorem name; the certified expression is the renamed
source leaf_guess_bits component only, not a complete simulation bound. -/
theorem simulation_census :
    privateLeaves = 13893632 ∧ ceilLog2 privateLeaves = 24 ∧
    simulationBits 1 = 252 ∧ simulationBits 3 = 1244 := by decide

/-- Private stage OOD-pad capacities after its two extension mask rows. -/
def privatePads : List Nat := [70*16-2*16-1082, 9*16-2*16-100, 5*16-2*16-33]

theorem ood_pad_counts : privatePads = [6,12,15] ∧
    privatePads.all (fun pad => decide (2 ≤ pad)) = true := by decide

/-- The masked-column accounting has exactly ten random base coordinates. -/
theorem column_coordinates : 2*5 = 10 := by decide

/-- All certified tables satisfy the positivity and Johnson-radius side
conditions needed when clearing squares. This is geometry, not proximity soundness. -/
theorem certificate_side_conditions :
    allQueries.all (fun t => decide (0 < t.c ∧ t.c < t.d ∧
      0 < t.queries ∧ (t.m = 0 ∨ (2*t.m+1)^2*t.c < 4*t.m^2*t.d))) = true ∧
    allFolds.all (fun t => decide (0 < t.c ∧ t.c < t.d ∧ 0 < t.n ∧
      (t.m = 0 ∨ (2*t.m+1)^2*t.c < 4*t.m^2*t.d))) = true := by decide

/-- The final mix also satisfies the positivity/radius conditions. -/
theorem final_mix_side_conditions :
    0 < finalMix.c ∧ finalMix.c < finalMix.d ∧ 0 < finalMix.n ∧
    (2*finalMix.m+1)^2*finalMix.c < 4*finalMix.m^2*finalMix.d := by decide

/-- The conservative mask bit counts indeed bound the rational units/p^5
expression directly, without relying on a logarithm implementation. -/
theorem mask_error_census_exact :
    (List.range 10).all (fun i => decide
      (soundnessUnits 20 (i+1) 4 * 2^(maskSoundnessBits 20 (i+1) 4) ≤ fieldCard))
      = true := by decide

end Tacit.SecurityBudget
