import Tacit.Spend
import Tacit.ApplicationHash

/-!
# Spend AIR implementation bridge

Faithful hand transcription of the arithmetic constraints in
`spend/src/lib.rs:311-433`, specialized to the fixed 128-row layout at
`d26310b301a38dbaf3d936671218566ec77bcf45`. It is not Rust extraction.
All field assertions use exact integer congruence. A `Canonical` premise
expresses `as_canonical_u32`, not an extra circuit constraint.

The permutation chip and the proof system are separate interfaces: this
module does not infer a satisfying trace from proof acceptance, nor infer a
permutation from the vendor's low-level round columns without `ChipCorrect`.
-/
set_option maxHeartbeats 1000000
set_option maxRecDepth 4096

namespace Tacit.SpendAir
open Tacit.Spend

abbrev Lane := Fin 16
abbrev Limb := Fin 4
abbrev Bit := Fin 16

def Canonical (x : Int) : Prop := 0 ≤ x ∧ x < modulus

/-- Main columns, excluding the internal Poseidon round columns. `permuted`
is OUT..OUT+15, i.e. the chip's last full-round post-state. -/
structure Row where
  input : Lane → Int
  permuted : Lane → Int
  side : Int
  secret : Fin 8 → Int
  live : Int
  outputLive : Int
  posLo : Int
  posHi : Int
  valueBits : Limb → Bit → Int
  acc : Limb → Int
  carryBits : Fin 9 → Int

def Row.canonical (r : Row) : Prop :=
  (∀ j, Canonical (r.input j)) ∧ (∀ j, Canonical (r.permuted j)) ∧
  Canonical r.side ∧ (∀ j, Canonical (r.secret j)) ∧
  Canonical r.live ∧ Canonical r.outputLive ∧ Canonical r.posLo ∧
  Canonical r.posHi ∧ (∀ k i, Canonical (r.valueBits k i)) ∧
  (∀ k, Canonical (r.acc k)) ∧ (∀ i, Canonical (r.carryBits i))

/-- The expression `out(j)` in eval, before field reduction. -/
def out (r : Row) (j : Fin 8) : Int :=
  r.permuted ⟨j.val, by omega⟩ + r.input ⟨j.val, by omega⟩

def limb (r : Row) (k : Limb) : Int := r.input ⟨12 + k.val, by omega⟩

/-- The little-endian weighted sum computed by the 16-iteration bit loop. -/
def weighted : List Int → Int
  | [] => 0
  | b :: bs => b + 2 * weighted bs

def limbBits (r : Row) (k : Limb) : List Int := List.ofFn (r.valueBits k)

def carryExpr (r : Row) (k : Fin 3) : Int :=
  r.carryBits ⟨3 * k.val, by omega⟩ +
  2 * r.carryBits ⟨3 * k.val + 1, by omega⟩ +
  4 * r.carryBits ⟨3 * k.val + 2, by omega⟩ - 3

/-- Public values decoded in exactly the order of Statement::public_values,
lib.rs:488-502; the body is deliberately absent from all AIR constraints. -/
structure Public where
  root : Digest
  body : Digest
  asset : Int
  nf : Fin 2 → Digest
  output : Fin 2 → Digest
  dep : Limbs
  exit : Limbs
  fee : Limbs

def publicLimb (v : Limbs) (k : Limb) : Int :=
  match k.val with
  | 0 => v.a | 1 => v.b | 2 => v.c | _ => v.d

def balanceExpr (r : Row) (p : Public) (k : Limb) : Int :=
  r.acc k + publicLimb p.dep k - publicLimb p.exit k - publicLimb p.fee k

/-- Every one of the 14 preprocessing columns in layout(), lib.rs:209-248. -/
structure Fixed where
  owner : Int
  inputLeaf : Int
  path : Int
  root : Int
  nf : Int
  outputLeaf : Int
  slot1 : Int
  weightLo : Int
  weightHi : Int
  carry : Int
  sign : Int
  notFirst : Int
  nk : Int
  salt : Int
  deriving DecidableEq

def flag (p : Prop) [Decidable p] : Int := if p then 1 else 0

def layout (r : Nat) : Fixed where
  owner := flag (r = 1 ∨ r = 38)
  inputLeaf := flag (r = 3 ∨ r = 40)
  path := flag ((4 ≤ r ∧ r < 36) ∨ (41 ≤ r ∧ r < 73))
  root := flag (r = 35 ∨ r = 72)
  nf := flag (r = 36 ∨ r = 73)
  outputLeaf := flag (r = 74 ∨ r = 75)
  slot1 := flag ((37 ≤ r ∧ r < 74) ∨ r = 75)
  weightLo := if 4 ≤ r ∧ r < 20 then 2 ^ (r - 4)
    else if 41 ≤ r ∧ r < 57 then 2 ^ (r - 41) else 0
  weightHi := if 20 ≤ r ∧ r < 36 then 2 ^ (r - 20)
    else if 57 ≤ r ∧ r < 73 then 2 ^ (r - 57) else 0
  carry := flag ((1 ≤ r ∧ r < 37) ∨ (38 ≤ r ∧ r < 74))
  sign := if r = 3 ∨ r = 40 then 1 else if r = 74 ∨ r = 75 then -1 else 0
  notFirst := flag (1 ≤ r ∧ r < 128)
  nk := flag (r = 0 ∨ r = 37)
  salt := flag (r = 2 ∨ r = 39)

/-- The next-row write gates are all zero at wraparound, exactly as claimed
by the implementation comments. No transition selector is silently added. -/
theorem wraparound_gates_zero :
    (layout 0).salt = 0 ∧ (layout 0).inputLeaf = 0 ∧ (layout 0).path = 0 ∧
    (layout 0).carry = 0 ∧ (layout 0).notFirst = 0 := by decide

/-- The four signed contribution rows and all remaining zero rows. -/
theorem layout_sign (r : Nat) :
    (layout r).sign = if r = 3 ∨ r = 40 then 1
      else if r = 74 ∨ r = 75 then -1 else 0 := rfl

/-- Selector multiplication used by the Rust polynomial constraints. -/
def Zero (x : Int) : Prop := ModEq x 0

def gated (q x : Int) : Prop := Zero (q * x)

/-- A zero/one fixed-column gate is exactly implication at its active rows. -/
theorem gate_flag_iff (b : Prop) [Decidable b] (x : Int) :
    gated (flag b) x ↔ (b → Zero x) := by
  by_cases h : b
  · simp [gated, flag, h]
  · simp only [gated, flag, if_neg h, Int.zero_mul, Zero, ModEq, Int.sub_zero]
    constructor
    · intro _ hFalse; exact False.elim (h hFalse)
    · intro _; exact ⟨0, by simp⟩

/-- Exact local and next-row polynomial assertions in eval. Each field is
one source assertion or one finite source loop; field multiplication and
subtraction are interpreted through congruence modulo the concrete prime. -/
structure Eval (r next : Row) (q qn : Fixed) (p : Public)
    (first last : Prop) : Prop where
  nkTag : gated q.nk (r.input 8 - 3)
  nkZeros : ∀ j : Fin 7, gated q.nk (r.input ⟨9 + j.val, by omega⟩)
  nkSecret : ∀ j : Fin 8, gated q.nk (r.secret j - out r j)
  nkLo : gated q.nk r.posLo
  nkHi : gated q.nk r.posHi
  owner : ∀ j : Fin 8, gated q.owner (r.input ⟨8 + j.val, by omega⟩ - r.secret j)
  saltTag : gated q.salt (r.input 11 - 5)
  saltZeros : ∀ j : Fin 4, gated q.salt (r.input ⟨12 + j.val, by omega⟩)
  asset : gated (q.inputLeaf + q.outputLeaf) (r.input 11 - p.asset)
  valueBoolean : ∀ k i, gated (q.inputLeaf + q.outputLeaf)
    (r.valueBits k i * (1 - r.valueBits k i))
  valueDecomposition : ∀ k, gated (q.inputLeaf + q.outputLeaf)
    (limb r k - weighted (limbBits r k))
  emptyInput : ∀ k, gated q.inputLeaf ((1 - r.live) * limb r k)
  sideBoolean : gated q.path (r.side * (1 - r.side))
  root : ∀ j, gated q.root (r.live * (out r j - p.root j))
  nfSecret : ∀ j : Fin 8, gated q.nf (r.input ⟨j.val, by omega⟩ - r.secret j)
  nfTag : gated q.nf (r.input 8 - 2)
  nfLo : gated q.nf (r.input 9 - r.posLo)
  nfHi : gated q.nf (r.input 10 - r.posHi)
  nfZeros : ∀ j : Fin 5, gated q.nf (r.input ⟨11 + j.val, by omega⟩)
  nfPublic : ∀ j, gated q.nf (r.live *
    (out r j - ((1 - q.slot1) * p.nf 0 j + q.slot1 * p.nf 1 j)))
  emptyNf : ∀ j, gated q.nf ((1 - r.live) *
    ((1 - q.slot1) * p.nf 0 j + q.slot1 * p.nf 1 j))
  outputPublic : ∀ j, gated q.outputLeaf (r.outputLive *
    (out r j - ((1 - q.slot1) * p.output 0 j + q.slot1 * p.output 1 j)))
  emptyOutput : ∀ j, gated q.outputLeaf ((1 - r.outputLive) *
    ((1 - q.slot1) * p.output 0 j + q.slot1 * p.output 1 j))
  emptyOutputValue : ∀ k, gated q.outputLeaf ((1 - r.outputLive) * limb r k)
  liveBoolean : Zero (r.live * (1 - r.live))
  outputLiveBoolean : Zero (r.outputLive * (1 - r.outputLive))
  carryBoolean : ∀ i, Zero (r.carryBits i * (1 - r.carryBits i))
  saltCopy : ∀ j : Fin 8, gated qn.salt (next.input ⟨j.val, by omega⟩ - out r j)
  leafCopy : ∀ j : Fin 8, gated qn.inputLeaf (next.input ⟨j.val, by omega⟩ - out r j)
  pathCopy : ∀ j : Fin 8, gated qn.path
    ((1 - next.side) * (next.input ⟨j.val, by omega⟩ - out r j) +
      next.side * (next.input ⟨8 + j.val, by omega⟩ - out r j))
  secretCopy : ∀ j, gated qn.carry (next.secret j - r.secret j)
  liveCopy : gated qn.carry (next.live - r.live)
  posLoCopy : gated qn.carry (next.posLo - r.posLo - next.side * qn.weightLo)
  posHiCopy : gated qn.carry (next.posHi - r.posHi - next.side * qn.weightHi)
  accCopy : ∀ k, gated qn.notFirst (next.acc k - r.acc k - qn.sign * limb next k)
  firstAcc : first → ∀ k, Zero (r.acc k - q.sign * limb r k)
  last0 : last → Zero (balanceExpr r p 0 - carryExpr r 0 * 65536)
  last1 : last → Zero (balanceExpr r p 1 + carryExpr r 0 - carryExpr r 1 * 65536)
  last2 : last → Zero (balanceExpr r p 2 + carryExpr r 1 - carryExpr r 2 * 65536)
  last3 : last → Zero (balanceExpr r p 3 + carryExpr r 2)

/-- This is the exact fixed-column commitment binding needed from
verify_with_preprocessed_cached and its authenticated key. It is an explicit
interface; no hash injectivity or proof-system soundness is assumed by definition. -/
def FixedBinding (fixed : Fin 128 → Fixed) : Prop := ∀ i, fixed i = layout i.val

/-- A concrete satisfying trace. Poseidon row correctness is deliberately
separate from arithmetic satisfaction. -/
structure Trace (p : Public) where
  row : Fin 128 → Row
  canonical : ∀ i, (row i).canonical
  fixed : Fin 128 → Fixed
  fixedBinding : FixedBinding fixed
  eval : ∀ i : Fin 128,
    Eval (row i) (row ⟨(i.val + 1) % 128, Nat.mod_lt _ (by decide)⟩)
      (fixed i) (fixed ⟨(i.val + 1) % 128, Nat.mod_lt _ (by decide)⟩) p
      (i.val = 0) (i.val = 127)

/-- Fixed-column binding rewrites every polynomial at the exact committed row. -/
theorem trace_eval {p : Public} (t : Trace p) (i : Fin 128) :
    Eval (t.row i) (t.row ⟨(i.val + 1) % 128, Nat.mod_lt _ (by decide)⟩)
      (layout i.val) (layout ((i.val + 1) % 128)) p (i.val = 0) (i.val = 127) := by
  have h := t.eval i
  rw [t.fixedBinding i, t.fixedBinding] at h
  exact h

/-- A canonical field boolean has an actual Bool representative. -/
def decodeBit (x : Int) : Bool := decide (x = 1)

theorem decode_bit_value (x : Int) (hc : Canonical x)
    (hb : Zero (x * (1 - x))) : x = ((decodeBit x).toNat : Int) := by
  rcases boolean_constraint_is_bit x hc hb with h | h <;> simp [h, decodeBit]

theorem weighted_bool (bs : List Bool) :
    weighted (bs.map fun b => (b.toNat : Int)) = (bitValue bs : Int) := by
  induction bs with
  | nil => rfl
  | cons b bs ih =>
    simp only [List.map_cons, weighted, bitValue, ih, Int.natCast_add, Int.natCast_mul]
    rfl

/-- Equality modulo p between canonical field representatives is equality
as integers. This is the only lift used for copy wiring and public binding. -/
theorem canonical_eq_of_modEq (a b : Int) (ha : Canonical a)
    (hb : Canonical b) (h : ModEq a b) : a = b := by
  obtain ⟨k, hk⟩ := h
  dsimp [Canonical, modulus] at *
  omega

/-- All eleven globally Boolean columns are decoded without M9. -/
theorem global_bits {r n : Row} {q qn : Fixed} {p : Public} {first last : Prop}
    (h : Eval r n q qn p first last) (hc : r.canonical) :
    r.live = ((decodeBit r.live).toNat : Int) ∧
    r.outputLive = ((decodeBit r.outputLive).toNat : Int) ∧
    (∀ i, r.carryBits i = ((decodeBit (r.carryBits i)).toNat : Int)) := by
  exact ⟨decode_bit_value r.live hc.2.2.2.2.1 h.liveBoolean,
    decode_bit_value r.outputLive hc.2.2.2.2.2.1 h.outputLiveBoolean,
    fun i => decode_bit_value (r.carryBits i) (hc.2.2.2.2.2.2.2.2.2.2 i) (h.carryBoolean i)⟩

/-- The three packed carry values, on every row, have precisely [-3,4]
representatives. This derives the range from all nine polynomial booleans. -/
theorem carries_from_eval {r n : Row} {q qn : Fixed} {p : Public} {first last : Prop}
    (h : Eval r n q qn p first last) (hc : r.canonical) (k : Fin 3) :
    -3 ≤ carryExpr r k ∧ carryExpr r k ≤ 4 := by
  have hb := (global_bits h hc).2.2
  unfold carryExpr
  rw [hb ⟨3*k.val, by omega⟩, hb ⟨3*k.val+1, by omega⟩, hb ⟨3*k.val+2, by omega⟩]
  exact carry_bounds _ _ _

/-- Value bit booleans are active on each input or output leaf row. -/
theorem leaf_bits_from_eval {r n : Row} {q qn : Fixed} {p : Public} {first last : Prop}
    (h : Eval r n q qn p first last) (hc : r.canonical)
    (hq : q.inputLeaf + q.outputLeaf = 1) (k : Limb) (i : Bit) :
    r.valueBits k i = ((decodeBit (r.valueBits k i)).toNat : Int) := by
  apply decode_bit_value _ (hc.2.2.2.2.2.2.2.2.1 k i)
  have hb := h.valueBoolean k i
  simpa [gated, hq] using hb

/-- Decoding all 16 polynomial booleans gives a genuine 16-bit vector. -/
theorem leaf_weighted_from_eval {r n : Row} {q qn : Fixed} {p : Public} {first last : Prop}
    (h : Eval r n q qn p first last) (hc : r.canonical)
    (hq : q.inputLeaf + q.outputLeaf = 1) (k : Limb) :
    weighted (limbBits r k) = (bitValue ((limbBits r k).map decodeBit) : Int) := by
  have he : limbBits r k = ((limbBits r k).map decodeBit).map (fun b => (b.toNat : Int)) := by
    apply List.ext_get
    · simp
    · intro i hi hj
      simp only [List.get_eq_getElem, List.length_map] at *
      simp only [List.getElem_map]
      have bound : i < 16 := by simpa [limbBits] using hi
      simpa only [limbBits, List.getElem_ofFn] using leaf_bits_from_eval h hc hq k ⟨i, bound⟩
  calc
    weighted (limbBits r k) = weighted (((limbBits r k).map decodeBit).map (fun b => (b.toNat : Int))) := congrArg weighted he
    _ = _ := weighted_bool _

/-- The actual leaf's canonical value cell is in [0,65536), derived from
its 16 AIR booleans and its decomposition equality, without an assumed range. -/
theorem leaf_limb_from_eval {r n : Row} {q qn : Fixed} {p : Public} {first last : Prop}
    (h : Eval r n q qn p first last) (hc : r.canonical)
    (hq : q.inputLeaf + q.outputLeaf = 1) (k : Limb) :
    0 ≤ limb r k ∧ limb r k < 65536 := by
  have hv := h.valueDecomposition k
  have hh : ModEq (limb r k) (weighted (limbBits r k)) := by
    simpa [gated, Zero, ModEq, hq] using hv
  rw [leaf_weighted_from_eval h hc hq k] at hh
  have c := hc.1 ⟨12 + k.val, by omega⟩
  have hr := limb_constraint_lifts (limb r k) ((limbBits r k).map decodeBit)
    c (by simp [limbBits]) hh
  exact hr.2


/-- Four canonical limbs extracted from the actual leaf cells. -/
def rowLimbs (r : Row) (h : ∀ k, 0 ≤ limb r k ∧ limb r k < 65536) : Limbs where
  a := limb r 0
  b := limb r 1
  c := limb r 2
  d := limb r 3
  aRange := h 0
  bRange := h 1
  cRange := h 2
  dRange := h 3

def leafAt {p : Public} (t : Trace p) (i : Fin 128)
    (h : (layout i.val).inputLeaf + (layout i.val).outputLeaf = 1) : Limbs :=
  rowLimbs (t.row i) (leaf_limb_from_eval (trace_eval t i) (t.canonical i) h)

def input0 {p : Public} (t : Trace p) : Limbs := leafAt t 3 (by decide)
def input1 {p : Public} (t : Trace p) : Limbs := leafAt t 40 (by decide)
def output0 {p : Public} (t : Trace p) : Limbs := leafAt t 74 (by decide)
def output1 {p : Public} (t : Trace p) : Limbs := leafAt t 75 (by decide)

def rowNat {p : Public} (t : Trace p) (i : Nat) : Row :=
  t.row ⟨i % 128, Nat.mod_lt _ (by decide)⟩

/-- The exact row-by-row signed prefix, including all zero-sign rows. -/
def accPrefix {p : Public} (t : Trace p) (k : Limb) : Nat → Int
  | 0 => 0
  | n + 1 => accPrefix t k n + (layout n).sign * limb (rowNat t n) k

/-- The accumulator is derived from the actual initial/next-row assertions,
not supplied as an already telescoped premise. -/
theorem accumulator_from_eval {p : Public} (t : Trace p) (k : Limb)
    (n : Nat) (hn : n < 128) :
    ModEq ((rowNat t n).acc k) (accPrefix t k (n + 1)) := by
  induction n with
  | zero =>
    have h := (trace_eval t 0).firstAcc rfl k
    simpa [gated, Zero, accPrefix, layout, flag, rowNat] using h
  | succ n ih =>
    have h := (trace_eval t ⟨n, by omega⟩).accCopy k
    have hn1 : (n + 1) % 128 = n + 1 := Nat.mod_eq_of_lt (by omega)
    have hgate : (layout (n + 1)).notFirst = 1 := by
      simp [layout, flag, show 1 ≤ n + 1 ∧ n + 1 < 128 by omega]
    simp only [Fin.val_mk, hn1] at h
    have he : ModEq ((rowNat t (n + 1)).acc k)
        ((rowNat t n).acc k + (layout (n + 1)).sign * limb (rowNat t (n + 1)) k) := by
      obtain ⟨q, hq⟩ := h
      refine ⟨q, ?_⟩
      simp only [hgate, Int.one_mul, Int.sub_zero] at hq
      have hn0 : n % 128 = n := Nat.mod_eq_of_lt (by omega)
      simp only [rowNat, hn1, hn0]
      omega
    have hp := modEq_add (ih (by omega))
      (modEq_refl ((layout (n + 1)).sign * limb (rowNat t (n + 1)) k))
    exact modEq_trans he hp

/-- Computing the fixed layout's signed sum leaves only its four leaf rows. -/
theorem prefix_128 {p : Public} (t : Trace p) (k : Limb) :
    accPrefix t k 128 = limb (t.row 3) k + limb (t.row 40) k -
      limb (t.row 74) k - limb (t.row 75) k := by
  simp [accPrefix, layout, flag, rowNat]
  omega

/-- At row 127, the true AIR accumulator is the input/output limb difference. -/
theorem final_accumulator {p : Public} (t : Trace p) (k : Limb) :
    ModEq ((t.row 127).acc k)
      (limb (t.row 3) k + limb (t.row 40) k - limb (t.row 74) k - limb (t.row 75) k) := by
  have h := accumulator_from_eval t k 127 (by decide)
  simpa only [Nat.reduceAdd, prefix_128, rowNat, Nat.reduceMod] using h

/-- A tuple of the three Boolean cells that encodes a carry. -/
def carryTuple (r : Row) (k : Fin 3) : Bool × Bool × Bool :=
  (decodeBit (r.carryBits ⟨3 * k.val, by omega⟩),
   decodeBit (r.carryBits ⟨3 * k.val + 1, by omega⟩),
   decodeBit (r.carryBits ⟨3 * k.val + 2, by omega⟩))

theorem carry_from_bits {r n : Row} {q qn : Fixed} {p : Public} {first last : Prop}
    (h : Eval r n q qn p first last) (hc : r.canonical) (k : Fin 3) :
    carryExpr r k = carry (carryTuple r k).1 (carryTuple r k).2.1 (carryTuple r k).2.2 := by
  have hb := (global_bits h hc).2.2
  have h0 := hb ⟨3*k.val, by omega⟩
  have h1 := hb ⟨3*k.val+1, by omega⟩
  have h2 := hb ⟨3*k.val+2, by omega⟩
  dsimp [carryExpr, carry, carryTuple]
  omega

/-- Every premise of the round-1 raw balance theorem follows from the
transcribed eval, canonical field representation, and the bound fixed layout. -/
def Trace.rawLast {p : Public} (t : Trace p) :
    RawLastRow (input0 t) (input1 t) (output0 t) (output1 t) p.dep p.exit p.fee where
  acc := ⟨(t.row 127).acc 0, (t.row 127).acc 1, (t.row 127).acc 2, (t.row 127).acc 3⟩
  rawC0 := carryExpr (t.row 127) 0
  rawC1 := carryExpr (t.row 127) 1
  rawC2 := carryExpr (t.row 127) 2
  bits0 := carryTuple (t.row 127) 0
  bits1 := carryTuple (t.row 127) 1
  bits2 := carryTuple (t.row 127) 2
  accA := final_accumulator t 0
  accB := final_accumulator t 1
  accC := final_accumulator t 2
  accD := final_accumulator t 3
  carry0 := by rw [carry_from_bits (trace_eval t 127) (t.canonical 127)]; exact modEq_refl _
  carry1 := by rw [carry_from_bits (trace_eval t 127) (t.canonical 127)]; exact modEq_refl _
  carry2 := by rw [carry_from_bits (trace_eval t 127) (t.canonical 127)]; exact modEq_refl _
  eq0 := (trace_eval t 127).last0 rfl
  eq1 := (trace_eval t 127).last1 rfl
  eq2 := (trace_eval t 127).last2 rfl
  eq3 := (trace_eval t 127).last3 rfl

/-- Spend conservation now starts at the faithful arithmetic eval
transcription, rather than assuming accumulator/carry/limb premises M10. -/
theorem eval_conserves_value {p : Public} (t : Trace p) :
    value (input0 t) + value (input1 t) + value p.dep =
      value (output0 t) + value (output1 t) + value p.exit + value p.fee :=
  raw_last_row_conserves_value _ _ _ _ _ _ _ t.rawLast


/-- A raw zero subtraction is exactly a field equality. -/
theorem zero_sub_iff (a b : Int) : Zero (a - b) ↔ ModEq a b := by
  simp [Zero, ModEq]

theorem canonical_zero (x : Int) (h : Canonical x) (hz : Zero x) : x = 0 :=
  small_zero_residue x (by dsimp [Canonical, modulus] at *; omega) h.2 hz

/-- Canonical reduction is congruent to the unreduced expression. -/
theorem reduce_congruent (x : Int) : ModEq (x % modulus) x := by
  refine ⟨-(x / modulus), ?_⟩
  have h := Int.emod_add_ediv x modulus
  dsimp [modulus] at *
  omega

theorem reduce_canonical (x : Int) : Canonical (x % modulus) := by
  constructor
  · exact Int.emod_nonneg x (by decide)
  · exact Int.emod_lt_of_pos x (by decide)

theorem reduced_eq_of_zero_difference (x y : Int) (hy : Canonical y)
    (h : Zero (x - y)) : x % modulus = y :=
  canonical_eq_of_modEq _ _ (reduce_canonical x) hy
    (modEq_trans (reduce_congruent x) ((zero_sub_iff x y).mp h))

/-- An absent input slot has zero value in every leaf limb. -/
theorem empty_input_zero {r n : Row} {q qn : Fixed} {p : Public} {first last : Prop}
    (h : Eval r n q qn p first last) (hc : r.canonical)
    (hq : q.inputLeaf = 1) (he : r.live = 0) (k : Limb) : limb r k = 0 := by
  have hz := h.emptyInput k
  apply canonical_zero _ (hc.1 ⟨12 + k.val, by omega⟩)
  simpa [gated, hq, he] using hz

/-- An absent output slot has zero value in every leaf limb. -/
theorem empty_output_zero {r n : Row} {q qn : Fixed} {p : Public} {first last : Prop}
    (h : Eval r n q qn p first last) (hc : r.canonical)
    (hq : q.outputLeaf = 1) (he : r.outputLive = 0) (k : Limb) : limb r k = 0 := by
  have hz := h.emptyOutputValue k
  apply canonical_zero _ (hc.1 ⟨12 + k.val, by omega⟩)
  simpa [gated, hq, he] using hz

/-- Input liveness is exactly copied across every enabled carry edge. -/
theorem live_copy_from_eval {r n : Row} {q qn : Fixed} {p : Public} {first last : Prop}
    (h : Eval r n q qn p first last) (hr : r.canonical) (hn : n.canonical)
    (hq : qn.carry = 1) : n.live = r.live := by
  apply canonical_eq_of_modEq _ _ hn.2.2.2.2.1 hr.2.2.2.2.1
  have hh := h.liveCopy
  simpa [gated, Zero, ModEq, hq] using hh

/-- The nullifier-key witness is exactly copied across enabled carry edges. -/
theorem secret_copy_from_eval {r n : Row} {q qn : Fixed} {p : Public} {first last : Prop}
    (h : Eval r n q qn p first last) (hr : r.canonical) (hn : n.canonical)
    (hq : qn.carry = 1) (j : Fin 8) : n.secret j = r.secret j := by
  apply canonical_eq_of_modEq _ _ (hn.2.2.2.1 j) (hr.2.2.2.1 j)
  have hh := h.secretCopy j
  simpa [gated, Zero, ModEq, hq] using hh

/-- Enabled owner/salt/leaf copies bind the previous row's feed-forward
result, not the bare permutation post-state. -/
theorem leaf_copy_from_eval {r n : Row} {q qn : Fixed} {p : Public} {first last : Prop}
    (h : Eval r n q qn p first last) (hn : n.canonical)
    (hq : qn.inputLeaf = 1 ∨ qn.salt = 1) (j : Fin 8) :
    n.input ⟨j.val, by omega⟩ = out r j % modulus := by
  symm
  apply reduced_eq_of_zero_difference _ _ (hn.1 ⟨j.val, by omega⟩)
  rcases hq with hq | hq
  · have hh := h.leafCopy j
    obtain ⟨k, hk⟩ := hh
    refine ⟨-k, ?_⟩
    simp only [hq, Int.one_mul, Int.sub_zero] at hk
    dsimp [modulus] at *
    omega
  · have hh := h.saltCopy j
    obtain ⟨k, hk⟩ := hh
    refine ⟨-k, ?_⟩
    simp only [hq, Int.one_mul, Int.sub_zero] at hk
    dsimp [modulus] at *
    omega

/-- The path selector's polynomial gives an actual side bit. -/
theorem side_bit_from_eval {r n : Row} {q qn : Fixed} {p : Public} {first last : Prop}
    (h : Eval r n q qn p first last) (hc : r.canonical)
    (hq : q.path = 1) : r.side = 0 ∨ r.side = 1 := by
  apply boolean_constraint_is_bit _ hc.2.2.1
  have hh := h.sideBoolean
  simpa [gated, hq] using hh

/-- An enabled Merkle edge selects precisely one half for its previous
feed-forward digest; the other half remains the sibling witness. -/
theorem path_copy_from_eval {r n : Row} {q qn : Fixed} {p : Public} {first last : Prop}
    (h : Eval r n q qn p first last) (hn : n.canonical)
    (hq : qn.path = 1) (hb : n.side = 0 ∨ n.side = 1) (j : Fin 8) :
    (n.side = 0 ∧ n.input ⟨j.val, by omega⟩ = out r j % modulus) ∨
    (n.side = 1 ∧ n.input ⟨8 + j.val, by omega⟩ = out r j % modulus) := by
  have hp := h.pathCopy j
  rcases hb with hb | hb
  · left
    refine ⟨hb, ?_⟩
    have hz : Zero (n.input ⟨j.val, by omega⟩ - out r j) := by
      simpa [gated, hq, hb] using hp
    have hh : Zero (out r j - n.input ⟨j.val, by omega⟩) := by
      obtain ⟨k, hk⟩ := hz
      refine ⟨-k, ?_⟩
      dsimp [modulus] at *
      omega
    exact (reduced_eq_of_zero_difference _ _ (hn.1 ⟨j.val, by omega⟩) hh).symm
  · right
    refine ⟨hb, ?_⟩
    have hz : Zero (n.input ⟨8 + j.val, by omega⟩ - out r j) := by
      simpa [gated, hq, hb] using hp
    have hh : Zero (out r j - n.input ⟨8 + j.val, by omega⟩) := by
      obtain ⟨k, hk⟩ := hz
      refine ⟨-k, ?_⟩
      dsimp [modulus] at *
      omega
    exact (reduced_eq_of_zero_difference _ _ (hn.1 ⟨8 + j.val, by omega⟩) hh).symm

/-- A live input's last Merkle step is the canonical public root. -/
theorem live_root_from_eval {r n : Row} {q qn : Fixed} {p : Public} {first last : Prop}
    (h : Eval r n q qn p first last) (hq : q.root = 1) (hl : r.live = 1)
    (hp : ∀ j, Canonical (p.root j)) (j : Fin 8) : out r j % modulus = p.root j := by
  apply reduced_eq_of_zero_difference _ _ (hp j)
  have hh := h.root j
  simpa [gated, hq, hl] using hh

/-- The two public-slot selectors are fixed, never witness-controlled. -/
def selectedSlot (q : Fixed) (v : Fin 2 → Digest) (j : Fin 8) : Int :=
  (1 - q.slot1) * v 0 j + q.slot1 * v 1 j

theorem selected_slot_zero (q : Fixed) (v : Fin 2 → Digest) (h : q.slot1 = 0) :
    selectedSlot q v = v 0 := by funext j; simp [selectedSlot, h]

theorem selected_slot_one (q : Fixed) (v : Fin 2 → Digest) (h : q.slot1 = 1) :
    selectedSlot q v = v 1 := by funext j; simp [selectedSlot, h]

/-- A live input exposes its computed nullifier as its selected public word. -/
theorem live_nf_from_eval {r n : Row} {q qn : Fixed} {p : Public} {first last : Prop}
    (h : Eval r n q qn p first last) (hq : q.nf = 1) (hl : r.live = 1)
    (hp : ∀ j, Canonical (selectedSlot q p.nf j)) (j : Fin 8) :
    out r j % modulus = selectedSlot q p.nf j := by
  apply reduced_eq_of_zero_difference _ _ (hp j)
  have hh := h.nfPublic j
  simpa [gated, hq, hl, selectedSlot] using hh

/-- An empty input's selected public nullifier is the zero digest. -/
theorem empty_nf_from_eval {r n : Row} {q qn : Fixed} {p : Public} {first last : Prop}
    (h : Eval r n q qn p first last) (hq : q.nf = 1) (hl : r.live = 0)
    (hp : ∀ j, Canonical (selectedSlot q p.nf j)) (j : Fin 8) :
    selectedSlot q p.nf j = 0 := by
  apply canonical_zero _ (hp j)
  have hh := h.emptyNf j
  simpa [gated, hq, hl, selectedSlot] using hh

/-- A live output exposes its feed-forward leaf as its selected public word. -/
theorem live_output_from_eval {r n : Row} {q qn : Fixed} {p : Public} {first last : Prop}
    (h : Eval r n q qn p first last) (hq : q.outputLeaf = 1) (hl : r.outputLive = 1)
    (hp : ∀ j, Canonical (selectedSlot q p.output j)) (j : Fin 8) :
    out r j % modulus = selectedSlot q p.output j := by
  apply reduced_eq_of_zero_difference _ _ (hp j)
  have hh := h.outputPublic j
  simpa [gated, hq, hl, selectedSlot] using hh

/-- An empty output's selected public leaf is the zero digest. -/
theorem empty_output_public_from_eval {r n : Row} {q qn : Fixed} {p : Public} {first last : Prop}
    (h : Eval r n q qn p first last) (hq : q.outputLeaf = 1) (hl : r.outputLive = 0)
    (hp : ∀ j, Canonical (selectedSlot q p.output j)) (j : Fin 8) :
    selectedSlot q p.output j = 0 := by
  apply canonical_zero _ (hp j)
  have hh := h.emptyOutput j
  simpa [gated, hq, hl, selectedSlot] using hh


/-- Convert any integer to the same prime-field element; canonical inputs
are unchanged by the following theorem. -/
def cell (x : Int) : Tacit.ApplicationHash.Cell :=
  ⟨(x % modulus).toNat, by have h := reduce_canonical x; dsimp [Canonical, modulus] at *; omega⟩

theorem cell_of_canonical (x : Int) (h : Canonical x) :
    ((cell x).val : Int) = x := by
  have he : x % modulus = x := Int.emod_eq_of_lt h.1 h.2
  dsimp [cell]
  rw [he]
  exact Int.toNat_of_nonneg h.1

def inputState (r : Row) : Tacit.ApplicationHash.PermState := fun j => cell (r.input j)

/-- Exact requirement on the external Poseidon2 chip: the last 16 columns
are the 16-lane permutation of the first 16 columns, using the SAME
KoalaBear constants, linear layers, round schedule, and canonical field
interpretation as ApplicationHash. This does not assert its proof. -/
def ChipCorrect (perm : Tacit.ApplicationHash.Permutation) (r : Row) : Prop :=
  ∀ j : Fin 16, r.permuted j = ((perm.forward (inputState r) j).val : Int)

/-- Integer-facing specialization of the shared concrete feed-forward hash. -/
def compressInt (perm : Tacit.ApplicationHash.Permutation) : Compress :=
  fun a b j => ((Tacit.ApplicationHash.compress perm (fun k => cell (a k))
    (fun k => cell (b k)) j).val : Int)

def hashRow (r : Row) : HashRow where
  left := fun j => r.input ⟨j.val, by omega⟩
  right := fun j => r.input ⟨8 + j.val, by omega⟩
  output := fun j => out r j % modulus

/-- The chip's state uses exactly the left/right halves used by compression. -/
theorem packed_input (r : Row) :
    Tacit.ApplicationHash.pack (fun j => cell ((hashRow r).left j))
      (fun j => cell ((hashRow r).right j)) = inputState r := by
  funext i
  by_cases h : i.val < 8
  · simp [Tacit.ApplicationHash.pack, h, hashRow, inputState]
  · simp only [Tacit.ApplicationHash.pack, h, dite_false, hashRow, inputState]
    congr 2
    apply Fin.ext
    simp only [Fin.val_mk]
    omega

/-- The precise M11 interface implies round-1 RowCorrect for the actual
feed-forward function. In particular, raw permutation output alone is not
used as the application digest. -/
theorem chip_implies_rowCorrect (perm : Tacit.ApplicationHash.Permutation)
    (r : Row) (hc : r.canonical) (hchip : ChipCorrect perm r) :
    RowCorrect (compressInt perm) (hashRow r) := by
  funext j
  have he := congrArg (fun n : Nat => (n : Int))
    (Tacit.ApplicationHash.compress_canonical perm
      (fun k => cell ((hashRow r).left k))
      (fun k => cell ((hashRow r).right k)) j)
  rw [packed_input] at he
  simp only [Int.ofNat_emod, Int.natCast_add, hashRow] at he
  rw [cell_of_canonical _ (hc.1 ⟨j.val, by omega⟩)] at he
  dsimp only [hashRow, compressInt]
  rw [he]
  unfold out
  rw [hchip ⟨j.val, by omega⟩]
  rfl


/-- A slot begins at row 0 or 37. -/
def SlotBase (b : Nat) : Prop := b = 0 ∨ b = 37

theorem slot_carry_gate (b i : Nat) (hb : SlotBase b) (hi : 1 ≤ i ∧ i ≤ 36) :
    (layout (b + i)).carry = 1 := by
  unfold SlotBase at hb
  rcases hb with rfl | rfl <;> dsimp [layout, flag] <;> apply if_pos <;> omega

theorem slot_path_gate (b i : Nat) (hb : SlotBase b) (hi : 4 ≤ i ∧ i ≤ 35) :
    (layout (b + i)).path = 1 := by
  unfold SlotBase at hb
  rcases hb with rfl | rfl <;> dsimp [layout, flag] <;> apply if_pos <;> omega

def position (r : Row) (high : Bool) : Int := if high then r.posHi else r.posLo
def positionWeight (q : Fixed) (high : Bool) : Int := if high then q.weightHi else q.weightLo

def positionPrefix {p : Public} (t : Trace p) (base : Nat) (high : Bool) : Nat → Int
  | 0 => 0
  | n + 1 => positionPrefix t base high n +
      (rowNat t (base + (n + 1))).side * positionWeight (layout (base + (n + 1))) high

/-- All 36 copy edges, starting with the key row's zero initialization,
link the final position cells to the weighted path-bit sum. -/
theorem position_accumulator {p : Public} (t : Trace p) (base : Nat)
    (hb : SlotBase base) (high : Bool) (n : Nat) (hn : n ≤ 36) :
    ModEq (position (rowNat t (base + n)) high) (positionPrefix t base high n) := by
  have hbase : base = 0 ∨ base = 37 := hb
  induction n with
  | zero =>
    have hbound : base < 128 := by omega
    have h := trace_eval t ⟨base, hbound⟩
    have hg : (layout base).nk = 1 := by rcases hbase with rfl | rfl <;> decide
    have hc : base % 128 = base := Nat.mod_eq_of_lt hbound
    cases high
    · have hh := h.nkLo
      simpa [position, positionPrefix, rowNat, hc, gated, hg, Zero] using hh
    · have hh := h.nkHi
      simpa [position, positionPrefix, rowNat, hc, gated, hg, Zero] using hh
  | succ n ih =>
    have hbound : base + n < 128 := by omega
    have hnext : base + n + 1 < 128 := by omega
    have hm : (base + n + 1) % 128 = base + n + 1 := Nat.mod_eq_of_lt hnext
    have hm0 : (base + n) % 128 = base + n := Nat.mod_eq_of_lt hbound
    have h := trace_eval t ⟨base+n, hbound⟩
    have hg : (layout (base + n + 1)).carry = 1 := by
      simpa only [Nat.add_assoc] using slot_carry_gate base (n+1) hb (by omega)
    have step : ModEq (position (rowNat t (base + (n+1))) high)
        (position (rowNat t (base+n)) high +
          (rowNat t (base + (n+1))).side * positionWeight (layout (base+(n+1))) high) := by
      cases high
      · have hh := h.posLoCopy
        simp only [Fin.val_mk, hm, gated, hg, Int.one_mul, Zero, ModEq, Int.sub_zero] at hh
        obtain ⟨q, hq⟩ := hh
        refine ⟨q, ?_⟩
        simp only [position, positionWeight, Bool.false_eq_true, if_false, rowNat, ← Nat.add_assoc, hm, hm0]
        omega
      · have hh := h.posHiCopy
        simp only [Fin.val_mk, hm, gated, hg, Int.one_mul, Zero, ModEq, Int.sub_zero] at hh
        obtain ⟨q, hq⟩ := hh
        refine ⟨q, ?_⟩
        simp only [position, positionWeight, if_true, rowNat, ← Nat.add_assoc, hm, hm0]
        omega
    exact modEq_trans step (modEq_add (ih (by omega)) (modEq_refl _))

def positionBitList {p : Public} (t : Trace p) (base : Nat) (high : Bool) : List Int :=
  List.ofFn (fun i : Fin 16 => (rowNat t (base + (if high then 20 else 4) + i.val)).side)

/-- Exact 16-bit low/high weights in both slots; other copy rows add zero. -/
theorem position_prefix_36 {p : Public} (t : Trace p) (base : Nat)
    (hb : SlotBase base) (high : Bool) :
    positionPrefix t base high 36 = weighted (positionBitList t base high) := by
  rcases hb with rfl | rfl <;> cases high <;>
    simp [positionPrefix, positionWeight, layout, flag, positionBitList, weighted] <;> omega

/-- Every bit used for either position half is constrained on a path row. -/
theorem position_bit_boolean {p : Public} (t : Trace p) (base : Nat)
    (hb : SlotBase base) (high : Bool) (i : Fin 16) :
    let r := rowNat t (base + (if high then 20 else 4) + i.val)
    r.side = ((decodeBit r.side).toNat : Int) := by
  have hbase : base = 0 ∨ base = 37 := hb
  have hsmall : base + (if high then 20 else 4) + i.val < 128 := by cases high <;> simp at * <;> omega
  let n := base + (if high then 20 else 4) + i.val
  have hm : n % 128 = n := Nat.mod_eq_of_lt hsmall
  have hpath : (layout n).path = 1 := by
    have h := slot_path_gate base ((if high then 20 else 4) + i.val) hb
      (by cases high <;> simp <;> omega)
    simpa only [n, Nat.add_assoc] using h
  have hc := t.canonical ⟨n, hsmall⟩
  have h := (trace_eval t ⟨n, hsmall⟩).sideBoolean
  apply decode_bit_value
  · change Canonical (rowNat t n).side
    simpa only [rowNat, hm] using hc.2.2.1
  · change Zero ((rowNat t n).side * (1 - (rowNat t n).side))
    simpa only [rowNat, hm, gated, hpath, Int.one_mul] using h

/-- The weighted position half is a genuine 16-bit integer, not merely an
arbitrary field element accepted as a Merkle index. -/
theorem position_weighted_value {p : Public} (t : Trace p) (base : Nat)
    (hb : SlotBase base) (high : Bool) :
    weighted (positionBitList t base high) =
      (bitValue ((positionBitList t base high).map decodeBit) : Int) := by
  have he : positionBitList t base high =
      ((positionBitList t base high).map decodeBit).map (fun b => (b.toNat : Int)) := by
    apply List.ext_get
    · simp
    · intro i hi hj
      simp only [List.get_eq_getElem, List.length_map] at *
      simp only [List.getElem_map]
      have bound : i < 16 := by simpa only [positionBitList, List.length_ofFn] using hi
      simpa only [positionBitList, List.getElem_ofFn] using position_bit_boolean t base hb high ⟨i, bound⟩
  calc
    weighted (positionBitList t base high) =
        weighted (((positionBitList t base high).map decodeBit).map (fun b => (b.toNat : Int))) := congrArg weighted he
    _ = _ := weighted_bool _

/-- The two 16-bit position cells at the nullifier row are EXACTLY the bits
that selected the preceding 32 Merkle edges. Canonicality excludes wraparound. -/
theorem position_halves_from_eval {p : Public} (t : Trace p) (base : Nat)
    (hb : SlotBase base) (high : Bool) :
    position (rowNat t (base+36)) high =
      (bitValue ((positionBitList t base high).map decodeBit) : Int) ∧
    0 ≤ position (rowNat t (base+36)) high ∧ position (rowNat t (base+36)) high < 65536 := by
  have h := position_accumulator t base hb high 36 (by decide)
  rw [position_prefix_36 t base hb high, position_weighted_value t base hb high] at h
  have hc := t.canonical ⟨(base+36)%128, Nat.mod_lt _ (by decide)⟩
  have hp : Canonical (position (rowNat t (base+36)) high) := by
    cases high
    · exact hc.2.2.2.2.2.2.1
    · exact hc.2.2.2.2.2.2.2.1
  exact limb_constraint_lifts _ _ hp (by simp [positionBitList]) h


/-- The recursive weighted sum is the exact expanded 16-iteration source
sum of bit_i times 2^i, with no change of bit order. -/
theorem weighted_expansion_16 (b : Fin 16 → Int) :
    weighted (List.ofFn b) =
      b 0 + 2*b 1 + 4*b 2 + 8*b 3 + 16*b 4 + 32*b 5 + 64*b 6 + 128*b 7 +
      256*b 8 + 512*b 9 + 1024*b 10 + 2048*b 11 + 4096*b 12 +
      8192*b 13 + 16384*b 14 + 32768*b 15 := by
  simp [weighted]
  omega

end Tacit.SpendAir
