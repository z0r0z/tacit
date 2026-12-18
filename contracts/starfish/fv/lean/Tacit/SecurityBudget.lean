import Std

/-!
# Field, grinding and mask-budget arithmetic

Integer certificates for the formulas of Ziren's `zk_budget.rs`, `whir/zk.rs`
and `whir/jagged.rs` that do not read a parameter table: the floored field
entropy, the exact worth of a proof-of-work grind, the final-mix grind cap,
the spare seed and mask coefficients, the mask soundness and cell census, and
the credit conventions of `fv/ziren/params.py`. `QueryTerm` and `FoldTerm`
with their certificates are the shapes the generated tables of
`CurrentParameters` use; the parameter tables themselves are there.

Hand-written transcription of the Ziren commit pinned in `source-lock.json`
and of Tacit `fv/ziren/params.py` at the commit pinned there.

These are integer certificates for explicitly stated rational/radical error
expressions. They do NOT prove that a cryptographic experiment has those error
probabilities, that the floating-point implementation refines these expressions,
or that arbitrary environment-overridden schedules satisfy the same bounds.
All closed computations use kernel `decide`.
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

/-- `final_mix_pow_bits`: the final grind, capped at `ZK_FINAL_MIX_POW_BITS` = 14. -/
def finalMixPow (finalPow : Nat) : Nat := min finalPow 14

theorem final_mix_cap : finalMixPow 27 = 14 := by decide

/-- A schedule whose final grind is 10 (the source's weak-schedule test) mixes
with a 10-bit grind: below the cap the cap does not apply. -/
theorem final_mix_weak_grind_uncapped : finalMixPow 10 = 10 := by decide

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

/-- A unique-decoding fold (`m = 0`) of `fold_soundness_bits`. `c/d` is the
rate and `n` the number of code evaluation points. -/
structure FoldTerm where
  label : String
  c : Nat
  d : Nat
  n : Nat
  m : Nat
  floor : Nat
  deriving DecidableEq, Repr

/-- The unique-decoding fold charges three lists of size one and the
proximity gap `(1-ρ)/2·n + 1` of BCHKS25 Theorem 1.3, divided by p^5, so the
cleared comparison is `((d-c)·n + 8d)/(2d) ≤ p^5/2^bits`. Folds at positive
multiplicity are `DKT26.Term`s; this certificate rejects them. -/
def foldCertificate (t : FoldTerm) (bits : Nat) : Bool :=
  decide (t.m = 0 ∧ ((t.d-t.c)*t.n + 8*t.d) * 2^bits ≤ 2*t.d*fieldCard)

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

/-- The batching expression of params.py: (nb-1)(3L+n)/|F|. For Q6 rho=1/64,
m=1, L=12 and n=2^27. This transcribes the script only; the beta's batching
terms are the curve certificates of `CurrentParameters`, not this expression.
The arity is parameterized because program.json is not in this source pin. -/
def scriptBatchUnits (nb : Nat) : Nat := max 1 (nb-1) * (36 + 2^27)

def scriptBatchCertificate (nb bits : Nat) : Bool :=
  decide (scriptBatchUnits nb * 2^bits ≤ fieldCard)

theorem script_eight_column_batch_floor :
    scriptBatchCertificate 8 125 = true ∧ scriptBatchCertificate 8 126 = false := by decide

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

/-- Exact finite census used by zk_budget.rs's own tests (interactions1..10,
max rows20, main stripes3, total stripes6), now kernel checked. -/
theorem budget_test_census :
    (List.range 10).all (fun i =>
      decide (maskSoundnessBits 20 (i+1) 4 ≥ 140 ∧
        maskCellsUsed 20 (i+1) 6 ≤ 2^14)) = true := by decide

/-- The source's `leaf_guess_bits` component only, not a complete simulation
bound. -/
theorem leaf_guess_census :
    privateLeaves = 13893632 ∧ ceilLog2 privateLeaves = 24 ∧
    leafGuessBits 1 = 252 ∧ leafGuessBits 3 = 1244 := by decide

/-- Private stage OOD-pad capacities after its two extension mask rows. -/
def privatePads : List Nat := [70*16-2*16-1082, 9*16-2*16-100, 5*16-2*16-33]

theorem ood_pad_counts : privatePads = [6,12,15] ∧
    privatePads.all (fun pad => decide (2 ≤ pad)) = true := by decide

/-- The masked-column accounting has exactly ten random base coordinates. -/
theorem column_coordinates : 2*5 = 10 := by decide

/-- The conservative mask bit counts indeed bound the rational units/p^5
expression directly, without relying on a logarithm implementation. -/
theorem mask_error_census_exact :
    (List.range 10).all (fun i => decide
      (soundnessUnits 20 (i+1) 4 * 2^(maskSoundnessBits 20 (i+1) 4) ≤ fieldCard))
      = true := by decide

end Tacit.SecurityBudget
