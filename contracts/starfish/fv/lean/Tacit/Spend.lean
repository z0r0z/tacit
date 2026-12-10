import Std
import Tacit.KoalaBear

/-!
# Spend AIR reference model

Hand-written integer and hash-row models of `spend/src/lib.rs` at
`d26310b301a38dbaf3d936671218566ec77bcf45`.  This file does not extract Rust,
verify Plonky3's Poseidon2 AIR, or prove STARK soundness.  In particular,
`ModEq` is the intended semantics of equality in KoalaBear. `SpendAir.lean`
now proves the arithmetic/local-wiring bridge from a faithful source constraint
transcription, while the Rust field backend and full witness reconstruction
remain explicit implementation obligations.
-/

namespace Tacit.Spend

def modulus : Int := 2130706433
def radix : Int := 65536

/-- Exact integer congruence, with an unbounded quotient witness. -/
def ModEq (a b : Int) : Prop := ∃ q : Int, a - b = modulus * q

theorem modEq_refl (a : Int) : ModEq a a := by
  exact ⟨0, by simp⟩

theorem modEq_trans {a b c : Int} (hab : ModEq a b) (hbc : ModEq b c) :
    ModEq a c := by
  obtain ⟨q, hq⟩ := hab
  obtain ⟨r, hr⟩ := hbc
  refine ⟨q + r, ?_⟩
  dsimp [modulus] at *
  omega

theorem modEq_add {a b c d : Int} (hab : ModEq a b) (hcd : ModEq c d) :
    ModEq (a + c) (b + d) := by
  obtain ⟨q, hq⟩ := hab
  obtain ⟨r, hr⟩ := hcd
  refine ⟨q + r, ?_⟩
  dsimp [modulus] at *
  omega

/-- A zero field residue whose integer representative has magnitude below p
is zero as an integer.  No bound is imposed on the quotient witness. -/
theorem small_zero_residue (x : Int) (lo : -modulus < x) (hi : x < modulus)
    (h : ModEq x 0) : x = 0 := by
  obtain ⟨q, hq⟩ := h
  dsimp [modulus] at *
  omega

/-- The concrete prime-modulus no-zero-divisors property. The next theorem
discharges it mathematically; Rust field representation remains a separate bridge. -/
def NoZeroDivisorsModP : Prop :=
  ∀ a b : Int, ModEq (a * b) 0 → ModEq a 0 ∨ ModEq b 0

/-- KoalaBear has no zero divisors, derived from its checked primality. -/
theorem noZeroDivisorsModP : NoZeroDivisorsModP := by
  intro a b h
  obtain ⟨q, hq⟩ := h
  have hd : (Tacit.KoalaBear.p : Int) ∣ a * b := by
    refine ⟨q, ?_⟩
    simpa [modulus, Tacit.KoalaBear.p] using hq
  rcases Tacit.KoalaBear.int_dvd_mul a b hd with ha | hb
  · left
    obtain ⟨k, hk⟩ := ha
    exact ⟨k, by simpa [modulus, Tacit.KoalaBear.p] using hk⟩
  · right
    obtain ⟨k, hk⟩ := hb
    exact ⟨k, by simpa [modulus, Tacit.KoalaBear.p] using hk⟩

/-- `eval`'s b(1-b)=0 gives a bit with the field fact proved above.
Source: lib.rs:355,364,396-400. -/
theorem boolean_constraint_is_bit
    (b : Int) (range : 0 ≤ b ∧ b < modulus)
    (constraint : ModEq (b * (1 - b)) 0) : b = 0 ∨ b = 1 := by
  rcases noZeroDivisorsModP b (1 - b) constraint with h | h
  · left
    apply small_zero_residue b (by dsimp [modulus] at *; omega) range.2 h
  · right
    have hz := small_zero_residue (1 - b)
      (by dsimp [modulus] at *; omega)
      (by dsimp [modulus] at *; omega) h
    omega

def bitValue : List Bool → Nat
  | [] => 0
  | b :: bs => b.toNat + 2 * bitValue bs

/-- The bound is for arbitrary bit-vector length, not a bounded search.
Instantiated with 16 it is the range of each value limb. -/
theorem bitValue_lt_pow (bs : List Bool) : bitValue bs < 2 ^ bs.length := by
  induction bs with
  | nil => decide
  | cons b bs ih =>
      cases b <;> simp only [bitValue, Bool.toNat_false, Bool.toNat_true,
        List.length_cons, Nat.pow_succ] <;> omega

theorem sixteen_bits_bound (bs : List Bool) (hlen : bs.length = 16) :
    bitValue bs < 65536 := by
  have h := bitValue_lt_pow bs
  rw [hlen] at h
  exact h

/-- The canonical field limb equals its Boolean decomposition as an integer;
there is no modular alternative in the canonical interval. lib.rs:351-358. -/
theorem limb_constraint_lifts (limb : Int) (bs : List Bool)
    (canonical : 0 ≤ limb ∧ limb < modulus) (hlen : bs.length = 16)
    (constraint : ModEq limb (bitValue bs : Int)) :
    limb = (bitValue bs : Int) ∧ 0 ≤ limb ∧ limb < 65536 := by
  have hb := sixteen_bits_bound bs hlen
  obtain ⟨q, hq⟩ := constraint
  dsimp [modulus] at *
  omega

/-- The three Boolean carry cells in lib.rs:421 encode precisely [-3,4]. -/
def carry (a b c : Bool) : Int :=
  (a.toNat : Int) + 2 * (b.toNat : Int) + 4 * (c.toNat : Int) - 3

theorem carry_bounds (a b c : Bool) : -3 ≤ carry a b c ∧ carry a b c ≤ 4 := by
  cases a <;> cases b <;> cases c <;> decide

structure Limbs where
  a : Int
  b : Int
  c : Int
  d : Int
  aRange : 0 ≤ a ∧ a < 65536
  bRange : 0 ≤ b ∧ b < 65536
  cRange : 0 ≤ c ∧ c < 65536
  dRange : 0 ≤ d ∧ d < 65536

/-- Integer interpretation of four little-endian 16-bit limbs. -/
def value (x : Limbs) : Int :=
  x.a + 65536 * x.b + 4294967296 * x.c + 281474976710656 * x.d

theorem value_is_u64 (x : Limbs) : 0 ≤ value x ∧ value x < 18446744073709551616 := by
  have ha := x.aRange
  have hb := x.bRange
  have hc := x.cRange
  have hd := x.dRange
  dsimp [value]
  omega

/-- The exact bit-splitting in lib.rs:143-144, using integer division. -/
def limbsOf (v : Nat) : Limbs where
  a := (v % 65536 : Nat)
  b := (v / 65536 % 65536 : Nat)
  c := (v / 4294967296 % 65536 : Nat)
  d := (v / 281474976710656 % 65536 : Nat)
  aRange := by omega
  bRange := by omega
  cRange := by omega
  dRange := by omega

theorem limbsOf_reconstructs_u64 (v : Nat) (hv : v < 18446744073709551616) :
    value (limbsOf v) = v := by
  dsimp [value, limbsOf]
  omega

structure SignedLimbs where
  a : Int
  b : Int
  c : Int
  d : Int

/-- The final running accumulator plus deposit minus exit minus fee,
before reducing modulo p.  See lib.rs:415-427 and fv/s1/balance.rs:17-26. -/
def difference (i0 i1 o0 o1 dep exit fee : Limbs) : SignedLimbs :=
  ⟨i0.a + i1.a - o0.a - o1.a + dep.a - exit.a - fee.a,
   i0.b + i1.b - o0.b - o1.b + dep.b - exit.b - fee.b,
   i0.c + i1.c - o0.c - o1.c + dep.c - exit.c - fee.c,
   i0.d + i1.d - o0.d - o1.d + dep.d - exit.d - fee.d⟩

theorem one_difference_bound (i0 i1 o0 o1 dep exit fee : Int)
    (h0 : 0 ≤ i0 ∧ i0 < 65536) (h1 : 0 ≤ i1 ∧ i1 < 65536)
    (h2 : 0 ≤ o0 ∧ o0 < 65536) (h3 : 0 ≤ o1 ∧ o1 < 65536)
    (h4 : 0 ≤ dep ∧ dep < 65536) (h5 : 0 ≤ exit ∧ exit < 65536)
    (h6 : 0 ≤ fee ∧ fee < 65536) :
    -262140 ≤ i0 + i1 - o0 - o1 + dep - exit - fee ∧
    i0 + i1 - o0 - o1 + dep - exit - fee ≤ 196605 := by
  omega

theorem difference_bounds (i0 i1 o0 o1 dep exit fee : Limbs) :
    let d := difference i0 i1 o0 o1 dep exit fee
    (-262140 ≤ d.a ∧ d.a ≤ 196605) ∧
    (-262140 ≤ d.b ∧ d.b ≤ 196605) ∧
    (-262140 ≤ d.c ∧ d.c ≤ 196605) ∧
    (-262140 ≤ d.d ∧ d.d ≤ 196605) := by
  exact ⟨one_difference_bound _ _ _ _ _ _ _ i0.aRange i1.aRange o0.aRange o1.aRange dep.aRange exit.aRange fee.aRange,
    one_difference_bound _ _ _ _ _ _ _ i0.bRange i1.bRange o0.bRange o1.bRange dep.bRange exit.bRange fee.bRange,
    one_difference_bound _ _ _ _ _ _ _ i0.cRange i1.cRange o0.cRange o1.cRange dep.cRange exit.cRange fee.cRange,
    one_difference_bound _ _ _ _ _ _ _ i0.dRange i1.dRange o0.dRange o1.dRange dep.dRange exit.dRange fee.dRange⟩

/-- Last-row constraints, with the carries interpreted as signed integers.
The rows contain only modular equations, not the conservation conclusion. -/
structure BalanceConstraints (i0 i1 o0 o1 dep exit fee : Limbs) where
  c0 : Int
  c1 : Int
  c2 : Int
  c0Range : -3 ≤ c0 ∧ c0 ≤ 4
  c1Range : -3 ≤ c1 ∧ c1 ≤ 4
  c2Range : -3 ≤ c2 ∧ c2 ≤ 4
  eq0 : ModEq ((difference i0 i1 o0 o1 dep exit fee).a - c0 * 65536) 0
  eq1 : ModEq ((difference i0 i1 o0 o1 dep exit fee).b + c0 - c1 * 65536) 0
  eq2 : ModEq ((difference i0 i1 o0 o1 dep exit fee).c + c1 - c2 * 65536) 0
  eq3 : ModEq ((difference i0 i1 o0 o1 dep exit fee).d + c2) 0

/-- All four AIR balance equations lift from KoalaBear to the integers.
The worst possible residual is many orders of magnitude below p. -/
theorem balance_equations_do_not_wrap (i0 i1 o0 o1 dep exit fee : Limbs)
    (h : BalanceConstraints i0 i1 o0 o1 dep exit fee) :
    let d := difference i0 i1 o0 o1 dep exit fee
    d.a = h.c0 * 65536 ∧ d.b + h.c0 = h.c1 * 65536 ∧
    d.c + h.c1 = h.c2 * 65536 ∧ d.d + h.c2 = 0 := by
  obtain ⟨ha, hb, hc, hd⟩ := difference_bounds i0 i1 o0 o1 dep exit fee
  have h0 := h.c0Range
  have h1 := h.c1Range
  have h2 := h.c2Range
  have e0 := small_zero_residue _
    (by dsimp [modulus]; omega) (by dsimp [modulus]; omega) h.eq0
  have e1 := small_zero_residue _
    (by dsimp [modulus]; omega) (by dsimp [modulus]; omega) h.eq1
  have e2 := small_zero_residue _
    (by dsimp [modulus]; omega) (by dsimp [modulus]; omega) h.eq2
  have e3 := small_zero_residue _
    (by dsimp [modulus]; omega) (by dsimp [modulus]; omega) h.eq3
  dsimp
  omega

/-- Main A2 arithmetic theorem.  Arbitrary four-limb values, arbitrary signed
carry choices in the AIR's range, and zero field residues imply the full
integer equation, not merely equality modulo 2^64 or modulo KoalaBear.
Source: lib.rs:420-427; the native check is lib.rs:540-544. -/
theorem balance_conserves_value (i0 i1 o0 o1 dep exit fee : Limbs)
    (h : BalanceConstraints i0 i1 o0 o1 dep exit fee) :
    value i0 + value i1 + value dep =
      value o0 + value o1 + value exit + value fee := by
  obtain ⟨h0, h1, h2, h3⟩ := balance_equations_do_not_wrap i0 i1 o0 o1 dep exit fee h
  dsimp [difference, value] at *
  omega

/-- The native `check` sums cannot overflow u128, including all public edge
amounts. Source: lib.rs:540-544. -/
theorem native_sums_fit_u128 (i0 i1 o0 o1 dep exit fee : Limbs) :
    value i0 + value i1 + value dep < 340282366920938463463374607431768211456 ∧
    value o0 + value o1 + value exit + value fee < 340282366920938463463374607431768211456 := by
  have h0 := value_is_u64 i0
  have h1 := value_is_u64 i1
  have h2 := value_is_u64 o0
  have h3 := value_is_u64 o1
  have h4 := value_is_u64 dep
  have h5 := value_is_u64 exit
  have h6 := value_is_u64 fee
  omega

/-- An arbitrary-length trace of the accumulator recurrence, starting before
the first row with zero.  `step` is each fixed sign times its value limb. -/
inductive AccTrace : Int → List Int → Int → Prop
  | nil (a : Int) : AccTrace a [] a
  | cons {a b z : Int} {x : Int} {xs : List Int} :
      ModEq b (a + x) → AccTrace b xs z → AccTrace a (x :: xs) z

/-- Unbounded row count: local AIR accumulator equations telescope modulo p.
Source: lib.rs:415-417. -/
theorem accumulator_telescopes {a z : Int} {xs : List Int}
    (h : AccTrace a xs z) : ModEq z (a + xs.sum) := by
  induction h with
  | nil a => simpa using modEq_refl a
  | @cons a b z x xs hs ht ih =>
      have hh := modEq_add hs (modEq_refl xs.sum)
      have he := modEq_trans ih hh
      simpa only [List.sum_cons, Int.add_assoc] using he

/-- At the four nonzero sign rows, the recurrence is inputs minus outputs.
Zero-sign rows can be inserted freely by the preceding theorem. -/
theorem four_leaf_accumulator {i0 i1 o0 o1 z : Int}
    (h : AccTrace 0 [i0, i1, -o0, -o1] z) :
    ModEq z (i0 + i1 - o0 - o1) := by
  have hz := accumulator_telescopes h
  obtain ⟨q, hq⟩ := hz
  refine ⟨q, ?_⟩
  simp only [List.sum_cons, List.sum_nil] at hq
  dsimp [modulus] at *
  omega

/-- Actual nonzero Q_SIGN rows are 3,40,74,75 (lib.rs:209-243).
All other rows contribute zero. -/
def spendContributions (i0 i1 o0 o1 : Int) : List Int :=
  List.replicate 3 0 ++ [i0] ++ List.replicate 36 0 ++ [i1] ++
    List.replicate 33 0 ++ [-o0, -o1] ++ List.replicate 52 0

theorem spend_contributions_have_128_rows (i0 i1 o0 o1 : Int) :
    (spendContributions i0 i1 o0 o1).length = 128 := by
  simp [spendContributions]

theorem sum_zero_replicate (n : Nat) : (List.replicate n (0 : Int)).sum = 0 := by
  induction n with
  | zero => rfl
  | succ n ih => simp [List.replicate_succ, ih]

theorem sum_append_int (xs ys : List Int) : (xs ++ ys).sum = xs.sum + ys.sum := by
  induction xs with
  | nil => simp
  | cons x xs ih =>
      simp only [List.cons_append, List.sum_cons, ih]
      omega

theorem spend_contributions_sum (i0 i1 o0 o1 : Int) :
    (spendContributions i0 i1 o0 o1).sum = i0 + i1 - o0 - o1 := by
  simp only [spendContributions, sum_append_int, sum_zero_replicate,
    List.sum_cons, List.sum_nil]
  omega

/-- This instantiates unbounded accumulator induction at the exact 128-row
sign layout, with the first-row initialization represented by starting at 0. -/
theorem full_layout_accumulator {i0 i1 o0 o1 z : Int}
    (h : AccTrace 0 (spendContributions i0 i1 o0 o1) z) :
    ModEq z (i0 + i1 - o0 - o1) := by
  have hz := accumulator_telescopes h
  simpa only [spend_contributions_sum, Int.zero_add] using hz

/-- Actual last-row field cells may hold canonical representatives of negative
accumulators/carries. These hypotheses are local congruences, rather than the
integer balance equation we want to establish. Boolean cells have already
been extracted using `boolean_constraint_is_bit` at this model boundary. -/
structure RawLastRow (i0 i1 o0 o1 dep exit fee : Limbs) where
  acc : SignedLimbs
  rawC0 : Int
  rawC1 : Int
  rawC2 : Int
  bits0 : Bool × Bool × Bool
  bits1 : Bool × Bool × Bool
  bits2 : Bool × Bool × Bool
  accA : ModEq acc.a (i0.a + i1.a - o0.a - o1.a)
  accB : ModEq acc.b (i0.b + i1.b - o0.b - o1.b)
  accC : ModEq acc.c (i0.c + i1.c - o0.c - o1.c)
  accD : ModEq acc.d (i0.d + i1.d - o0.d - o1.d)
  carry0 : ModEq rawC0 (carry bits0.1 bits0.2.1 bits0.2.2)
  carry1 : ModEq rawC1 (carry bits1.1 bits1.2.1 bits1.2.2)
  carry2 : ModEq rawC2 (carry bits2.1 bits2.2.1 bits2.2.2)
  eq0 : ModEq (acc.a + dep.a - exit.a - fee.a - rawC0 * 65536) 0
  eq1 : ModEq (acc.b + dep.b - exit.b - fee.b + rawC0 - rawC1 * 65536) 0
  eq2 : ModEq (acc.c + dep.c - exit.c - fee.c + rawC1 - rawC2 * 65536) 0
  eq3 : ModEq (acc.d + dep.d - exit.d - fee.d + rawC2) 0

/-- Changing the representatives used for accumulators and carries does not
change the constraints. This connects the canonical raw cells to signed lifts. -/
def RawLastRow.toBalance {i0 i1 o0 o1 dep exit fee : Limbs}
    (h : RawLastRow i0 i1 o0 o1 dep exit fee) :
    BalanceConstraints i0 i1 o0 o1 dep exit fee where
  c0 := carry h.bits0.1 h.bits0.2.1 h.bits0.2.2
  c1 := carry h.bits1.1 h.bits1.2.1 h.bits1.2.2
  c2 := carry h.bits2.1 h.bits2.2.1 h.bits2.2.2
  c0Range := carry_bounds _ _ _
  c1Range := carry_bounds _ _ _
  c2Range := carry_bounds _ _ _
  eq0 := by
    obtain ⟨qa, ha⟩ := h.accA
    obtain ⟨qc, hc⟩ := h.carry0
    obtain ⟨qe, he⟩ := h.eq0
    refine ⟨qe - qa + 65536 * qc, ?_⟩
    dsimp [modulus, difference] at *
    omega
  eq1 := by
    obtain ⟨qa, ha⟩ := h.accB
    obtain ⟨qc, hc⟩ := h.carry0
    obtain ⟨qd, hd⟩ := h.carry1
    obtain ⟨qe, he⟩ := h.eq1
    refine ⟨qe - qa - qc + 65536 * qd, ?_⟩
    dsimp [modulus, difference] at *
    omega
  eq2 := by
    obtain ⟨qa, ha⟩ := h.accC
    obtain ⟨qc, hc⟩ := h.carry1
    obtain ⟨qd, hd⟩ := h.carry2
    obtain ⟨qe, he⟩ := h.eq2
    refine ⟨qe - qa - qc + 65536 * qd, ?_⟩
    dsimp [modulus, difference] at *
    omega
  eq3 := by
    obtain ⟨qa, ha⟩ := h.accD
    obtain ⟨qc, hc⟩ := h.carry2
    obtain ⟨qe, he⟩ := h.eq3
    refine ⟨qe - qa - qc, ?_⟩
    dsimp [modulus, difference] at *
    omega

theorem raw_last_row_conserves_value (i0 i1 o0 o1 dep exit fee : Limbs)
    (h : RawLastRow i0 i1 o0 o1 dep exit fee) :
    value i0 + value i1 + value dep =
      value o0 + value o1 + value exit + value fee :=
  balance_conserves_value i0 i1 o0 o1 dep exit fee h.toBalance

/-! ## Hash-row wiring

The compression function is an explicit parameter.  These are functional
correctness statements for row connections; no collision-resistance,
preimage-resistance, or knowledge-soundness assumption is used in their proofs.
Connecting each row's `output` to Poseidon2 requires a separate proof of the
vendored Poseidon2 AIR and the fixed preprocessing layout.
-/

abbrev Digest := Fin 8 → Int
abbrev Rho := Fin 6 → Int
abbrev Compress := Digest → Digest → Digest

def word8 (a b c d e f g h : Int) : Digest := fun i =>
  match i.val with
  | 0 => a | 1 => b | 2 => c | 3 => d
  | 4 => e | 5 => f | 6 => g | _ => h

def tag (n : Int) : Digest := word8 n 0 0 0 0 0 0 0
def nullifierKey (compress : Compress) (spend : Digest) : Digest :=
  compress spend (tag 3)
def bindHash (compress : Compress) (bind : Digest) : Digest :=
  compress bind (tag 4)
def ownerFrom (compress : Compress) (bh nk : Digest) : Digest := compress bh nk
def ownerOf (compress : Compress) (bind spend : Digest) : Digest :=
  ownerFrom compress (bindHash compress bind) (nullifierKey compress spend)
def saltWord (rho : Rho) : Digest := word8 (rho 3) (rho 4) (rho 5) 5 0 0 0 0
def leafWord (rho : Rho) (asset : Int) (v : Limbs) : Digest :=
  word8 (rho 0) (rho 1) (rho 2) asset v.a v.b v.c v.d
def salted (compress : Compress) (owner : Digest) (rho : Rho) : Digest :=
  compress owner (saltWord rho)
def leaf (compress : Compress) (owner : Digest) (rho : Rho)
    (asset : Int) (v : Limbs) : Digest :=
  compress (salted compress owner rho) (leafWord rho asset v)
def nfWord (lo hi : Int) : Digest := word8 2 lo hi 0 0 0 0 0
def nullifier (compress : Compress) (nk : Digest) (lo hi : Int) : Digest :=
  compress nk (nfWord lo hi)

/-- Source lib.rs:111-127. The owner names the bind hash and derived nullifier
key; it is not merely a hash of the spend key or the bind key alone. -/
theorem owner_of_is_split (compress : Compress) (bind spend : Digest) :
    ownerOf compress bind spend =
      compress (compress bind (tag 4)) (compress spend (tag 3)) := rfl

structure HashRow where
  left : Digest
  right : Digest
  output : Digest

def RowCorrect (compress : Compress) (r : HashRow) : Prop :=
  r.output = compress r.left r.right

structure InputRows where
  keyRow : HashRow
  ownerRow : HashRow
  saltRow : HashRow
  leafRow : HashRow
  nfRow : HashRow
  storedNK : Nat → Digest
  rho : Rho
  asset : Int
  val : Limbs
  posLo : Int
  posHi : Int

/-- Direct local connections of the five named hash rows, including the
37-row input slot's carried nullifier key. Merkle rows are handled below. -/
structure InputWiring (compress : Compress) (t : InputRows) : Prop where
  keyPermutation : RowCorrect compress t.keyRow
  ownerPermutation : RowCorrect compress t.ownerRow
  saltPermutation : RowCorrect compress t.saltRow
  leafPermutation : RowCorrect compress t.leafRow
  nfPermutation : RowCorrect compress t.nfRow
  keyTag : t.keyRow.right = tag 3
  keyColumn : t.storedNK 0 = t.keyRow.output
  carryColumn : ∀ j, j < 36 → t.storedNK (j + 1) = t.storedNK j
  ownerRight : t.ownerRow.right = t.storedNK 1
  saltLeft : t.saltRow.left = t.ownerRow.output
  saltRight : t.saltRow.right = saltWord t.rho
  leafLeft : t.leafRow.left = t.saltRow.output
  leafRight : t.leafRow.right = leafWord t.rho t.asset t.val
  nfLeft : t.nfRow.left = t.storedNK 36
  nfRight : t.nfRow.right = nfWord t.posLo t.posHi

theorem carried_key_constant (sec : Nat → Digest)
    (h : ∀ j, j < 36 → sec (j + 1) = sec j) :
    ∀ j, j ≤ 36 → sec j = sec 0 := by
  intro j
  induction j with
  | zero => intro _; rfl
  | succ j ih =>
      intro hj
      rw [h j (by omega), ih (by omega)]

/-- Composition of local row equations derives the exact input leaf,
nullifier, and split owner. It requires no injectivity of the hash.
Source: lib.rs:326-358,369-383,403-410. -/
theorem input_rows_derive_relation (compress : Compress) (t : InputRows)
    (h : InputWiring compress t) :
    t.keyRow.output = nullifierKey compress t.keyRow.left ∧
    t.ownerRow.output = ownerFrom compress t.ownerRow.left
      (nullifierKey compress t.keyRow.left) ∧
    t.leafRow.output = leaf compress
      (ownerFrom compress t.ownerRow.left (nullifierKey compress t.keyRow.left))
      t.rho t.asset t.val ∧
    t.nfRow.output = nullifier compress (nullifierKey compress t.keyRow.left)
      t.posLo t.posHi := by
  have hnk : t.keyRow.output = nullifierKey compress t.keyRow.left := by
    rw [h.keyPermutation, h.keyTag]
    rfl
  have sec1 := carried_key_constant t.storedNK h.carryColumn 1 (by decide)
  have sec36 := carried_key_constant t.storedNK h.carryColumn 36 (by decide)
  have howner : t.ownerRow.output = ownerFrom compress t.ownerRow.left
      (nullifierKey compress t.keyRow.left) := by
    rw [h.ownerPermutation, h.ownerRight, sec1, h.keyColumn, hnk]
    rfl
  refine ⟨hnk, howner, ?_, ?_⟩
  · rw [h.leafPermutation, h.leafLeft, h.leafRight,
      h.saltPermutation, h.saltLeft, h.saltRight, howner]
    rfl
  · rw [h.nfPermutation, h.nfLeft, h.nfRight, sec36, h.keyColumn, hnk]
    rfl

/-- The output AIR has a free salted-owner witness, not an owner/rho3..5
preimage witness. Source lib.rs:386-394,605-613. -/
theorem output_row_is_leaf_from_salt (compress : Compress) (row : HashRow)
    (rho : Rho) (asset : Int) (v : Limbs)
    (hperm : RowCorrect compress row)
    (hright : row.right = leafWord rho asset v) :
    row.output = compress row.left (leafWord rho asset v) := by
  rw [hperm, hright]

def pathRoot (compress : Compress) (start : Digest) : List (Bool × Digest) → Digest
  | [] => start
  | (bit, sibling) :: rest =>
      pathRoot compress (if bit then compress sibling start else compress start sibling) rest

/-- Each step is exactly one local hash-row constraint and its side bit. -/
inductive PathRows (compress : Compress) : Digest → List (Bool × Digest) → Digest → Prop
  | nil (start : Digest) : PathRows compress start [] start
  | cons {start finish : Digest} {bit : Bool} {sibling : Digest}
      {rest : List (Bool × Digest)} (row : HashRow) :
      RowCorrect compress row →
      row.left = (if bit then sibling else start) →
      row.right = (if bit then start else sibling) →
      PathRows compress row.output rest finish →
      PathRows compress start ((bit, sibling) :: rest) finish

/-- An arbitrary number of constrained Merkle rows implements the specified
path fold. The Rust instance has exactly 32 steps, established by layout.
Source lib.rs:363-366,407-408,523-526. -/
theorem path_rows_compute_root (compress : Compress)
    {start finish : Digest} {steps : List (Bool × Digest)}
    (h : PathRows compress start steps finish) :
    finish = pathRoot compress start steps := by
  induction h with
  | nil start => rfl
  | @cons start finish bit sibling rest row hp hl hr ht ih =>
      rw [ih]
      dsimp [pathRoot]
      rw [hp, hl, hr]
      cases bit <;> rfl

end Tacit.Spend
