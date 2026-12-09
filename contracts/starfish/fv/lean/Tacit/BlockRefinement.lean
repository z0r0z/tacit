import Tacit.Pricing
import Tacit.NullifierTree

/-!
# Source-directed block arithmetic refinement

Handwritten projection of `block/src/lib.rs` at
c04d14c19557d446b238364cfff8e128645e3aea: `effects` (1070-1137), the
five u128 flow accumulators (1275-1285), pool settlement (1317-1331),
and sorted duplicate checking (1225-1233,1300-1303).

`EffectArgs` retains the exact numerical and zero/nonzero guard decisions.
The parser, `body_hash(body_bytes(...))`, proof verification, and output/list
construction are not extracted. Their outcomes enter as explicit arguments;
no theorem below claims execution of the whole Rust `run` was verified.
The fields lifted from Rust u64 values must be bounded by `u64Max`; the
arithmetic implications themselves hold over unbounded naturals. This module
closes numerical Effects -> Flow -> round-one Block.apply, rather than assuming
`Block.Priced` for the aggregate. See `NullifierTree` for authenticated key use.
-/
namespace Tacit.BlockRefinement

abbrev u64Max : Nat := 2 ^ 64 - 1
abbrev u128Max : Nat := 2 ^ 128 - 1

inductive Destination where
  | none
  | address (to : Nat)
  | move (to note : Nat)
  deriving DecidableEq, Repr

structure EffectArgs where
  /-- The zero-based asset_index result, not the public word (which is 1..4). -/
  asset : Nat
  deposit : Nat
  exit : Nat
  fee : Nat
  paidIn : Nat
  paidOut : Nat
  nullifier0 : Nat
  nullifier1 : Nat
  depositKey : Nat
  root : Nat
  bodyMatches : Bool
  output0 : Nat
  output1 : Nat
  memo0 : Nat
  memo1 : Nat
  destination : Destination
  deriving DecidableEq, Repr

/-- Source live_nullifiers and spent_keys, lib.rs:417-431. -/
def liveKeys (a : EffectArgs) : List Nat :=
  [a.nullifier0, a.nullifier1].filter (fun k => k != 0)

def spentKeys (a : EffectArgs) : List Nat :=
  liveKeys a ++ if a.deposit > 0 then [a.depositKey] else []

/-- No deposit means both shares and paid amount are zero. Otherwise both
are positive and the exact checked-u128 `covers` guard holds. -/
def depositGuard (p : Block.Pool) (a : EffectArgs) : Prop :=
  (a.deposit = 0 ∧ a.paidIn = 0) ∨
  (0 < a.deposit ∧ 0 < a.paidIn ∧ Conformance.covers p a.asset a.paidIn a.deposit = true)

instance (p : Block.Pool) (a : EffectArgs) : Decidable (depositGuard p a) :=
  inferInstanceAs (Decidable ((_ ∧ _) ∨ (_ ∧ _ ∧ _)))

/-- Source exit/migration branch conditions, retaining the two distinct
nonzero-recipient variants. Moves and ordinary exits use the same pricing. -/
def exitGuard (p : Block.Pool) (a : EffectArgs) : Prop :=
  match a.destination with
  | .none => a.exit = 0 ∧ a.paidOut = 0
  | .address to => 0 < a.exit ∧ 0 < a.paidOut ∧ to ≠ 0 ∧
      Conformance.pays p a.asset a.paidOut a.exit = true
  | .move to _ => 0 < a.exit ∧ 0 < a.paidOut ∧ to ≠ 0 ∧
      Conformance.pays p a.asset a.paidOut a.exit = true

instance (p : Block.Pool) (a : EffectArgs) : Decidable (exitGuard p a) := by
  unfold exitGuard
  split <;> infer_instance

/-- The rest of effects' rejecting guards; root-recency only selects an
anchor record and does not reject a spend. `bodyMatches` is the actual digest
comparison's input at this projection boundary, not a hash assumption. -/
def ancillaryGuards (a : EffectArgs) : Prop :=
  (spentKeys a).Nodup ∧ a.asset < 4 ∧
  (if (liveKeys a).isEmpty then a.deposit ≠ 0 ∧ a.root = 0 else a.root ≠ 0) ∧
  a.bodyMatches = true ∧
  (a.output0 = 0 → a.memo0 = 0) ∧ (a.output1 = 0 → a.memo1 = 0)

instance (a : EffectArgs) : Decidable (ancillaryGuards a) :=
  inferInstanceAs (Decidable (_ ∧ _ ∧ _ ∧ _ ∧ _ ∧ _))

structure Effects where
  paidIn : Nat
  paidOut : Nat
  sharesIn : Nat
  sharesOut : Nat
  tip : Nat
  deriving DecidableEq, Repr

/-- The exact numerical return fields after all source guards succeed.
The Rust field `shares_out` already includes the fee. -/
def returnedEffect (a : EffectArgs) (tip : Nat) : Effects :=
  ⟨a.paidIn, a.paidOut, a.deposit, a.exit + a.fee, tip⟩

def feeMinimum (a : EffectArgs) : Nat :=
  if (liveKeys a).isEmpty then 0 else Conformance.minFee a.asset

/-- Numeric/guard projection of effects. Option collapses error strings.
The tip call precedes body and amount guards, as in the source; the ancillary
conjunction reorders only total side-effect-free rejecting predicates. -/
def effectsArithmetic (p : Block.Pool) (a : EffectArgs) : Option Effects := do
  let tip ← Conformance.tip p a.asset a.fee (feeMinimum a)
  if ancillaryGuards a ∧ depositGuard p a ∧ exitGuard p a ∧ a.exit + a.fee ≤ u64Max then
    some (returnedEffect a tip)
  else none

theorem effectsArithmetic_success (p : Block.Pool) (a : EffectArgs) (e : Effects)
    (h : effectsArithmetic p a = some e) :
    ∃ tip, Conformance.tip p a.asset a.fee (feeMinimum a) = some tip ∧
      ancillaryGuards a ∧ depositGuard p a ∧ exitGuard p a ∧
      a.exit + a.fee ≤ u64Max ∧ e = returnedEffect a tip := by
  unfold effectsArithmetic at h
  cases ht : Conformance.tip p a.asset a.fee (feeMinimum a) with
  | none => simp [ht] at h
  | some tip =>
      simp only [ht, Option.bind_some] at h
      split at h
      · rename_i hg
        exact ⟨tip, rfl, hg.1, hg.2.1, hg.2.2.1, hg.2.2.2, (Option.some.inj h).symm⟩
      · contradiction

theorem depositGuard_implies_covers (p : Block.Pool) (a : EffectArgs)
    (h : depositGuard p a) : Conformance.covers p a.asset a.paidIn a.deposit = true := by
  rcases h with h | h
  · simp [Conformance.covers, Conformance.rate, h.1, h.2, Conformance.maxU128]
  · exact h.2.2

theorem exitGuard_implies_pays (p : Block.Pool) (a : EffectArgs)
    (h : exitGuard p a) : Conformance.pays p a.asset a.paidOut a.exit = true := by
  unfold exitGuard at h
  split at h
  · simp [Conformance.pays, Conformance.rate, h.1, h.2, Conformance.exitFee,
      Conformance.ceilDiv, Conformance.maxU128]
  · exact h.2.2.2
  · exact h.2.2.2

/-- fee_to != zero is `payTips`; the per-effect projection includes its tip
only when the block actually pays a recipient. -/
def effectFlow (payTips : Bool) (e : Effects) : Block.Flow :=
  ⟨e.paidIn, e.paidOut + (if payTips then e.tip else 0), e.sharesIn, e.sharesOut⟩

/-- Source effects' actual guards imply the formerly assumed rate premises,
including fee-share destruction, migration payments, and retained tips. -/
theorem effectsArithmetic_priced (p : Block.Pool) (a : EffectArgs) (e : Effects)
    (payTips : Bool) (h : effectsArithmetic p a = some e) :
    Block.Priced p (Conformance.virtual a.asset) (effectFlow payTips e) := by
  obtain ⟨tip, ht, _, hd, he, _, hr⟩ := effectsArithmetic_success p a e h
  subst e
  have hc := depositGuard_implies_covers p a hd
  have hp := exitGuard_implies_pays p a he
  cases payTips with
  | false =>
      simpa [effectFlow, returnedEffect, Pricing.effectFlow] using
        Pricing.effects_priced_without_tip p a.asset a.paidIn a.paidOut a.deposit a.exit a.fee hc hp
  | true =>
      simpa [effectFlow, returnedEffect, Pricing.effectFlow] using
        Pricing.effects_priced_with_tip p a.asset a.paidIn a.paidOut a.deposit a.exit a.fee
          (feeMinimum a) tip hc hp ht

/-- Source Flow's five u128 fields, lib.rs:1238-1244. -/
structure Flow where
  paidIn : Nat
  paidOut : Nat
  sharesIn : Nat
  sharesOut : Nat
  tips : Nat
  deriving DecidableEq, Repr

def zeroFlow : Flow := ⟨0, 0, 0, 0, 0⟩

def addEffect (e : Effects) (f : Flow) : Flow :=
  ⟨e.paidIn + f.paidIn, e.paidOut + f.paidOut,
    e.sharesIn + f.sharesIn, e.sharesOut + f.sharesOut, e.tip + f.tips⟩

def collect : List Effects → Flow
  | [] => zeroFlow
  | e :: es => addEffect e (collect es)

def toBlockFlow (payTips : Bool) (f : Flow) : Block.Flow :=
  ⟨f.paidIn, f.paidOut + (if payTips then f.tips else 0), f.sharesIn, f.sharesOut⟩

/-- Payout of one aggregate tip equals the sum of the per-spend rounded tips;
there is no second fee/rounding computation at settlement. -/
theorem collect_refines_sum (payTips : Bool) (es : List Effects) :
    toBlockFlow payTips (collect es) = Block.sumFlows (es.map (effectFlow payTips)) := by
  induction es with
  | nil => cases payTips <;> rfl
  | cons e es ih =>
      simp only [collect, List.map_cons, Block.sumFlows, ← ih]
      cases payTips <;> simp [toBlockFlow, addEffect, effectFlow, Block.addFlow,
        Nat.add_assoc, Nat.add_comm, Nat.add_left_comm]

/-- The source's checked subtraction and u64 conversion, written separately
from Block.apply; an overflowing aggregate tip is rejected first. -/
def applyPool (p : Block.Pool) (f : Flow) (payTips : Bool) : Option Block.Pool :=
  if payTips ∧ f.tips > 0 ∧ f.tips > u64Max then none else
  let out := f.paidOut + if payTips then f.tips else 0
  if out > p.units + f.paidIn then none else
  if p.units + f.paidIn - out > u64Max then none else
  if f.sharesOut > p.shares + f.sharesIn then none else
  if p.shares + f.sharesIn - f.sharesOut > u64Max then none else
  some ⟨p.units + f.paidIn - out, p.shares + f.sharesIn - f.sharesOut⟩

/-- Every successful source-style pool settlement is a Block.apply step. -/
theorem applyPool_refines (p q : Block.Pool) (f : Flow) (payTips : Bool)
    (h : applyPool p f payTips = some q) :
    Block.apply p (toBlockFlow payTips f) = some q := by
  let out := f.paidOut + (if payTips then f.tips else 0)
  change (if payTips ∧ f.tips > 0 ∧ f.tips > u64Max then none else
    if out > p.units + f.paidIn then none else
    if p.units + f.paidIn - out > u64Max then none else
    if f.sharesOut > p.shares + f.sharesIn then none else
    if p.shares + f.sharesIn - f.sharesOut > u64Max then none else
    some ⟨p.units + f.paidIn - out, p.shares + f.sharesIn - f.sharesOut⟩) = some q at h
  split at h
  · contradiction
  · split at h
    · contradiction
    · split at h
      · contradiction
      · split at h
        · contradiction
        · split at h
          · contradiction
          · rename_i htip hout hu hs hsq
            unfold Block.apply
            simp only [toBlockFlow]
            have guards : f.paidOut + (if payTips then f.tips else 0) ≤ p.units + f.paidIn ∧
                f.sharesOut ≤ p.shares + f.sharesIn ∧
                p.units + f.paidIn - (f.paidOut + if payTips then f.tips else 0) ≤ Block.maxU64 ∧
                p.shares + f.sharesIn - f.sharesOut ≤ Block.maxU64 := by
              dsimp [out, Block.maxU64] at *
              omega
            simp only [guards, if_pos]
            exact h

theorem applyPool_conservation (p q : Block.Pool) (f : Flow) (payTips : Bool)
    (h : applyPool p f payTips = some q) :
    q.units + f.paidOut + (if payTips then f.tips else 0) = p.units + f.paidIn ∧
    q.shares + f.sharesOut = p.shares + f.sharesIn := by
  have hc := Block.apply_conservation (applyPool_refines p q f payTips h)
  simpa [toBlockFlow, Nat.add_assoc] using hc

/-- A finite collection of source guard-accepted effects, all for the same
asset/pre-block pool, preserves the rate whenever settlement succeeds.
The list may be empty too: no hidden lower or upper unwind bound is imposed. -/
theorem effects_settlement_rate (p q : Block.Pool) (asset : Nat) (es : List Effects)
    (payTips : Bool)
    (effectsValid : ∀ e ∈ es, ∃ a, a.asset = asset ∧ effectsArithmetic p a = some e)
    (settled : applyPool p (collect es) payTips = some q) :
    (p.units + Conformance.virtual asset) * (q.shares + Conformance.virtual asset) ≤
      (q.units + Conformance.virtual asset) * (p.shares + Conformance.virtual asset) := by
  have happly := applyPool_refines p q (collect es) payTips settled
  rw [collect_refines_sum] at happly
  apply Pricing.successful_block_rate p q asset _ ?_ happly
  intro f hf
  obtain ⟨e, he, rfl⟩ := List.mem_map.mp hf
  obtain ⟨a, ha, hv⟩ := effectsValid e he
  simpa [ha] using effectsArithmetic_priced p a e payTips hv

/-- Each aggregate column is at most length * bound. This justifies the u128
accumulators for lists whose number and entries come from bounded parsing. -/
theorem collect_column_bound (es : List Effects) (bound : Nat)
    (h : ∀ e ∈ es, e.paidIn ≤ bound ∧ e.paidOut ≤ bound ∧
      e.sharesIn ≤ bound ∧ e.sharesOut ≤ bound ∧ e.tip ≤ bound) :
    (collect es).paidIn ≤ es.length * bound ∧
    (collect es).paidOut ≤ es.length * bound ∧
    (collect es).sharesIn ≤ es.length * bound ∧
    (collect es).sharesOut ≤ es.length * bound ∧
    (collect es).tips ≤ es.length * bound := by
  induction es with
  | nil => simp [collect, zeroFlow]
  | cons e es ih =>
      have he := h e (by simp)
      have ht := ih (fun x hx => h x (by simp [hx]))
      simp only [collect, addEffect, List.length_cons, Nat.add_mul, Nat.one_mul]
      omega

/-- Own count and queued count each come from a u32 input count; even their
combined worst-case u64 columns (and a paid-out-plus-tip sum) fit u128. -/
theorem two_u32_batches_fit_u128 (count total out tips : Nat)
    (hc : count ≤ 2 * (2 ^ 32 - 1))
    (ht : total ≤ count * u64Max) (ho : out ≤ count * u64Max)
    (hp : tips ≤ count * u64Max) :
    total ≤ u128Max ∧ out + tips ≤ u128Max := by
  dsimp [u64Max, u128Max] at *
  omega

/-- Exactly the adjacent duplicate predicate used after Rust's ascending sort. -/
def adjacentDistinct : List Nat → Bool
  | [] => true
  | [_] => true
  | a :: b :: rest => (a != b) && adjacentDistinct (b :: rest)

/-- A sorted list with no adjacent duplicate has no duplicate anywhere. -/
theorem sorted_adjacentDistinct_nodup (keys : List Nat)
    (sorted : keys.Pairwise (· ≤ ·)) (h : adjacentDistinct keys = true) : keys.Nodup := by
  induction keys with
  | nil => simp
  | cons a tail ih =>
      cases tail with
      | nil => simp
      | cons b rest =>
          have hs := List.pairwise_cons.mp sorted
          have hsTail := List.pairwise_cons.mp hs.2
          have hab : a ≤ b := hs.1 b (by simp)
          simp only [adjacentDistinct, Bool.and_eq_true, bne_iff_ne] at h
          apply List.nodup_cons.mpr
          constructor
          · intro ha
            rcases List.mem_cons.mp ha with he | he
            · exact h.1 he
            · have hba := hsTail.1 a he
              exact h.1 (by omega)
          · exact ih hs.2 h.2

/-- Keys before/after this function are exactly choose's flattened effect
keys; choose/parser/proof acceptance is a separate boundary. -/
def planKeys (keys : List Nat) : Option (List Nat) :=
  let sorted := keys.mergeSort (· ≤ ·)
  if adjacentDistinct sorted then some sorted else none

theorem planKeys_success (keys sorted : List Nat) (h : planKeys keys = some sorted) :
    sorted = keys.mergeSort (· ≤ ·) ∧ sorted.Nodup ∧ sorted.Perm keys := by
  unfold planKeys at h
  dsimp only at h
  split at h
  · rename_i ha
    have he := (Option.some.inj h).symm
    subst sorted
    refine ⟨rfl, ?_, List.mergeSort_perm _ _⟩
    apply sorted_adjacentDistinct_nodup _ ?_ ha
    have hs := List.sorted_mergeSort
      (le := fun a b : Nat => decide (a ≤ b))
      (by intro a b c hab hbc; simp_all; omega)
      (by intro a b; simp; omega) keys
    simpa using hs
  · contradiction

/-- Sorting and the adjacent check retain exactly every supplied key. -/
theorem planKeys_preserves_keys (keys sorted : List Nat) (h : planKeys keys = some sorted)
    (key : Nat) : key ∈ sorted ↔ key ∈ keys :=
  (planKeys_success keys sorted h).2.2.mem_iff

end Tacit.BlockRefinement
