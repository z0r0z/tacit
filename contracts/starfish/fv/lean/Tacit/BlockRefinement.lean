import Tacit.Pricing
import Tacit.NullifierTree

/-!
# Source-directed block arithmetic refinement

Handwritten projection of `block/src/lib.rs` reviewed through
8e8dfab21eb04f7b7dfe218ee5feb40ee9987b45: `effects`, the five u128
flow accumulators, pool settlement, and sorted duplicate checking.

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
  /-- What the pool takes in: `Pool::cost` of the deposit's shares. -/
  paidIn : Nat
  /-- Ghost accounting field in pool units: funded amount minus cost. Rust's
  Effects has no refund field; Solidity credits this amount times UNIT. -/
  refund : Nat
  paidOut : Nat
  sharesIn : Nat
  sharesOut : Nat
  tip : Nat
  deriving DecidableEq, Repr

/-- The numerical source return fields plus the ghost refund after all guards
succeed. The Rust field `shares_out` already includes the fee. -/
def returnedEffect (a : EffectArgs) (tip cost : Nat) : Effects :=
  ⟨cost, a.paidIn - cost, a.paidOut, a.deposit, a.exit + a.fee, tip⟩

/-- A deposit's pool intake is `pool.cost(asset, v)` (failing when the cost
overflows); the absent-deposit branch takes in zero. -/
def depositCost (p : Block.Pool) (a : EffectArgs) : Option Nat :=
  if a.deposit = 0 then some 0 else Conformance.cost p a.asset a.deposit

/-- Numerical record projection. The record retains the FUNDED amount, not
the cost credited to the pool. `body` is the already-checked digest input;
the source public asset word is the zero-based asset index plus one. This
projects the four record words, not their byte encoding or hash binding. -/
def emittedDeposit (a : EffectArgs) (body : Nat) : Option Block.DepositRecord :=
  if a.deposit = 0 then none else some ⟨a.asset + 1, a.deposit, body, a.paidIn⟩

def feeMinimum (a : EffectArgs) : Nat :=
  if (liveKeys a).isEmpty then 0 else Conformance.minFee a.asset

/-- Numeric/guard projection of effects. Option collapses error strings.
The tip call precedes body and amount guards, as in the source; the ancillary
conjunction and early cost call reorder only total side-effect-free rejecting
predicates. This models acceptance, not which error is reported first. -/
def effectsArithmetic (p : Block.Pool) (a : EffectArgs) : Option Effects := do
  let tip ← Conformance.tip p a.asset a.fee (feeMinimum a)
  let cost ← depositCost p a
  if ancillaryGuards a ∧ depositGuard p a ∧ exitGuard p a ∧ a.exit + a.fee ≤ u64Max then
    some (returnedEffect a tip cost)
  else none

theorem effectsArithmetic_success (p : Block.Pool) (a : EffectArgs) (e : Effects)
    (h : effectsArithmetic p a = some e) :
    ∃ tip cost, Conformance.tip p a.asset a.fee (feeMinimum a) = some tip ∧
      depositCost p a = some cost ∧
      ancillaryGuards a ∧ depositGuard p a ∧ exitGuard p a ∧
      a.exit + a.fee ≤ u64Max ∧ e = returnedEffect a tip cost := by
  unfold effectsArithmetic at h
  cases ht : Conformance.tip p a.asset a.fee (feeMinimum a) with
  | none => simp [ht] at h
  | some tip =>
      simp only [ht, Option.bind_some] at h
      cases hc : depositCost p a with
      | none => simp [hc] at h
      | some cost =>
          simp only [hc, Option.bind_some] at h
          split at h
          · rename_i hg
            exact ⟨tip, cost, rfl, rfl, hg.1, hg.2.1, hg.2.2.1, hg.2.2.2,
              (Option.some.inj h).symm⟩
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

theorem depositCost_priced (p : Block.Pool) (a : EffectArgs) (c : Nat)
    (h : depositCost p a = some c) :
    Block.Priced p (Conformance.virtual a.asset) ⟨c, 0, a.deposit, 0⟩ := by
  unfold depositCost at h
  split at h
  · rename_i h0
    have := Option.some.inj h
    subst this
    simp [Block.Priced, h0]
  · have hp := Conformance.cost_priced p a.asset a.deposit c h
    exact ⟨hp, by simp⟩

/-- Source effects' actual guards imply the formerly assumed rate premises,
including fee-share destruction, migration payments, and retained tips. The
deposit leg is priced by the cost the pool actually takes in. -/
theorem effectsArithmetic_priced (p : Block.Pool) (a : EffectArgs) (e : Effects)
    (payTips : Bool) (h : effectsArithmetic p a = some e) :
    Block.Priced p (Conformance.virtual a.asset) (effectFlow payTips e) := by
  obtain ⟨tip, cost, ht, hcost, _, hd, he, _, hr⟩ := effectsArithmetic_success p a e h
  subst e
  have hc := depositCost_priced p a cost hcost
  have hp := Conformance.pays_implies_priced_exit p a.asset a.paidOut a.exit
    (exitGuard_implies_pays p a he)
  cases payTips with
  | false =>
      have hf := Pricing.retained_fee_priced p (Conformance.virtual a.asset) a.fee
      have h := Block.addFlow_priced hc (Block.addFlow_priced hp hf)
      simpa [effectFlow, returnedEffect, Block.addFlow] using h
  | true =>
      have hf := Pricing.tip_implies_priced_exit p a.asset a.fee (feeMinimum a) tip ht
      have h := Block.addFlow_priced hc (Block.addFlow_priced hp hf)
      simpa [effectFlow, returnedEffect, Block.addFlow] using h

/-! ### Deposit cost and refund (lib.rs:1124-1127, TacitBlocksV2.sol:963-972) -/

/-- The pool takes in `cost`; the depositor is refunded the rest, so nothing
paid is lost or created: intake + refund = paidIn. -/
theorem effectsArithmetic_intake_plus_refund (p : Block.Pool) (a : EffectArgs) (e : Effects)
    (h : effectsArithmetic p a = some e) : e.paidIn + e.refund = a.paidIn := by
  obtain ⟨tip, cost, _, hcost, _, hd, _, _, hr⟩ := effectsArithmetic_success p a e h
  subst e
  have hle : cost ≤ a.paidIn := by
    unfold depositCost at hcost
    split at hcost
    · rename_i h0
      have := Option.some.inj hcost
      subst this
      exact Nat.zero_le _
    · have hcov := depositGuard_implies_covers p a hd
      simp only [Conformance.covers, Conformance.rate, decide_eq_true_eq] at hcov
      exact Conformance.cost_minimal p a.asset a.deposit cost a.paidIn hcost
        (by simpa [Conformance.rate] using hcov.2.2)
  simp only [returnedEffect]
  omega

/-- When `covers` holds (so the deposit is accepted) and the amount fits u64,
the cost exists and is at most what was paid. -/
theorem depositGuard_cost_le_paid (p : Block.Pool) (a : EffectArgs)
    (hd : depositGuard p a) (hp : a.paidIn ≤ u64Max) :
    ∃ c, depositCost p a = some c ∧ c ≤ a.paidIn := by
  unfold depositCost
  split
  · exact ⟨0, rfl, Nat.zero_le _⟩
  · exact Conformance.cost_le_paid_of_covers p a.asset a.paidIn a.deposit
      (depositGuard_implies_covers p a hd) hp

/-- The new cost call cannot introduce a rejection after the source's covered
deposit guard when the funded amount has its source u64 type. -/
theorem effectsArithmetic_accepts_covered (p : Block.Pool) (a : EffectArgs) (tip : Nat)
    (ht : Conformance.tip p a.asset a.fee (feeMinimum a) = some tip)
    (ha : ancillaryGuards a) (hd : depositGuard p a) (he : exitGuard p a)
    (hs : a.exit + a.fee ≤ u64Max) (hp : a.paidIn ≤ u64Max) :
    ∃ e, effectsArithmetic p a = some e ∧ e.paidIn ≤ a.paidIn := by
  obtain ⟨cost, hc, hle⟩ := depositGuard_cost_le_paid p a hd hp
  refine ⟨returnedEffect a tip cost, ?_, hle⟩
  simp [effectsArithmetic, ht, hc, ha, hd, he, hs]

/-- Absent deposit means no record, no intake, no minted shares and no refund;
the independently checked exit/fee legs may still be present. -/
theorem effectsArithmetic_no_deposit (p : Block.Pool) (a : EffectArgs) (e : Effects)
    (body : Nat) (h : effectsArithmetic p a = some e) (hz : a.deposit = 0) :
    a.paidIn = 0 ∧ e.paidIn = 0 ∧ e.sharesIn = 0 ∧ e.refund = 0 ∧
      emittedDeposit a body = none := by
  obtain ⟨tip, cost, _, hc, _, hd, _, _, hr⟩ := effectsArithmetic_success p a e h
  have hpaid : a.paidIn = 0 := by
    rcases hd with hd | hd
    · exact hd.2
    · omega
  have hcost : cost = 0 := by simpa [depositCost, hz] using hc.symm
  subst e
  simp [returnedEffect, hcost, hpaid, hz, emittedDeposit]

/-- The accepted record keeps the original funding even when the pool intake
is smaller. The cost is positive, and the difference is exactly the refund. -/
theorem effectsArithmetic_funded_record (p : Block.Pool) (a : EffectArgs) (e : Effects)
    (body : Nat) (h : effectsArithmetic p a = some e) (hd : 0 < a.deposit) :
    emittedDeposit a body = some ⟨a.asset + 1, a.deposit, body, a.paidIn⟩ ∧
      Conformance.cost p a.asset a.deposit = some e.paidIn ∧
      0 < e.paidIn ∧ e.paidIn + e.refund = a.paidIn := by
  have hsum := effectsArithmetic_intake_plus_refund p a e h
  obtain ⟨tip, cost, _, hc, _, _, _, _, hr⟩ := effectsArithmetic_success p a e h
  have hz : a.deposit ≠ 0 := by omega
  have hcost : Conformance.cost p a.asset a.deposit = some cost := by
    simpa [depositCost, hz] using hc
  have hpos := Conformance.cost_positive p a.asset a.deposit cost hcost hd
  subst e
  exact ⟨by simp [emittedDeposit, hz], hcost, hpos, hsum⟩

theorem effectsArithmetic_cost_absent_rejected (p : Block.Pool) (a : EffectArgs)
    (hc : depositCost p a = none) : effectsArithmetic p a = none := by
  unfold effectsArithmetic
  cases ht : Conformance.tip p a.asset a.fee (feeMinimum a) <;> simp [hc]

/-- Missing or zero funding for positive shares, and funding without shares,
are rejected by the same source deposit branch. -/
theorem effectsArithmetic_bad_deposit_rejected (p : Block.Pool) (a : EffectArgs)
    (hd : ¬ depositGuard p a) : effectsArithmetic p a = none := by
  unfold effectsArithmetic
  cases ht : Conformance.tip p a.asset a.fee (feeMinimum a) <;> simp
  cases hc : depositCost p a <;> simp [hd]

/-- The pool is never credited more than the paid amount, nor more than the
least priced payment for the shares. -/
theorem effectsArithmetic_pool_not_overcredited (p : Block.Pool) (a : EffectArgs) (e : Effects)
    (h : effectsArithmetic p a = some e) :
    e.paidIn ≤ a.paidIn ∧
    ∀ c, a.deposit * (Conformance.rate p a.asset).1 ≤ c * (Conformance.rate p a.asset).2 →
      e.paidIn ≤ c := by
  have hsum := effectsArithmetic_intake_plus_refund p a e h
  refine ⟨by omega, ?_⟩
  obtain ⟨tip, cost, _, hcost, _, hd, _, _, hr⟩ := effectsArithmetic_success p a e h
  subst e
  intro c hc
  unfold depositCost at hcost
  split at hcost
  · have := Option.some.inj hcost
    subst this
    exact Nat.zero_le _
  · exact Conformance.cost_minimal p a.asset a.deposit cost c hcost hc

/-- The refund the landing credits (`paid - cost`) is zero exactly when the
deposit paid exactly its cost. -/
theorem effectsArithmetic_refund_zero_iff (p : Block.Pool) (a : EffectArgs) (e : Effects)
    (h : effectsArithmetic p a = some e) : e.refund = 0 ↔ e.paidIn = a.paidIn := by
  have := effectsArithmetic_intake_plus_refund p a e h
  omega

/-- Credit summation in pool units. Matching Solidity owed balances requires
the contract refinement's UNIT conversion and keyed pending-deposit checks. -/
def creditRefund (owed : Nat → Nat) (who refund : Nat) : Nat → Nat :=
  fun k => if k = who then owed k + refund else owed k

/-- Address-indexed summation of already accepted refund effects, in pool
units. This helper has no pending map, no deletion and no replay/absence guard;
those obligations belong to ContractRefinement and ContractDelta. -/
def landRefunds (owed : Nat → Nat) : List (Nat × Effects) → (Nat → Nat)
  | [] => owed
  | (who, e) :: rest => landRefunds (creditRefund owed who e.refund) rest

theorem creditRefund_depositor (owed : Nat → Nat) (who refund : Nat) :
    creditRefund owed who refund who = owed who + refund := by
  simp [creditRefund]

theorem creditRefund_others (owed : Nat → Nat) (who refund k : Nat) (hk : k ≠ who) :
    creditRefund owed who refund k = owed k := by
  simp [creditRefund, hk]

/-- A SINGLE supplied effect adds its refund once to its named address and
does not change other addresses. This is not a keyed replay-prevention theorem. -/
theorem land_one_credits_exactly_once (p : Block.Pool) (a : EffectArgs) (e : Effects)
    (h : effectsArithmetic p a = some e) (owed : Nat → Nat) (who : Nat) :
    landRefunds owed [(who, e)] who = owed who + (a.paidIn - e.paidIn) ∧
    ∀ k, k ≠ who → landRefunds owed [(who, e)] k = owed k := by
  have hsum := effectsArithmetic_intake_plus_refund p a e h
  refine ⟨?_, fun k hk => by simp [landRefunds, creditRefund, hk]⟩
  simp only [landRefunds, creditRefund, if_true]
  omega

/-- Over a whole block's deposits, each address is credited the sum of exactly
the refunds named for it. -/
theorem landRefunds_sum (owed : Nat → Nat) (ds : List (Nat × Effects)) (k : Nat) :
    landRefunds owed ds k =
      owed k + ((ds.filter (fun d => d.1 = k)).map (fun d => d.2.refund)).sum := by
  induction ds generalizing owed with
  | nil => simp [landRefunds]
  | cons d ds ih =>
      obtain ⟨who, e⟩ := d
      simp only [landRefunds, ih]
      by_cases hk : who = k
      · subst hk; simp [creditRefund]; omega
      · simp [creditRefund, hk, Ne.symm hk]

/-- Source Flow's five u128 fields, lib.rs:1247-1253. -/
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

/-- Effect refunds of a whole block. -/
def totalRefund : List Effects → Nat
  | [] => 0
  | e :: es => e.refund + totalRefund es

/-- Algebraic aggregation of intake and ghost refunds. Relating this to the
original funded amounts additionally requires accepted effects; see below. -/
theorem collect_intake_plus_refund (es : List Effects) :
    (collect es).paidIn + totalRefund es = (es.map (fun e => e.paidIn + e.refund)).sum := by
  induction es with
  | nil => simp [collect, zeroFlow, totalRefund]
  | cons e es ih =>
      simp only [collect, addEffect, totalRefund, List.map_cons, List.sum_cons]
      omega

/-- For any finite list of accepted effects, aggregate pool intake plus the
refunds equals the original funding recorded in their EffectArgs. -/
theorem accepted_intake_plus_refunds (p : Block.Pool) (aes : List (EffectArgs × Effects))
    (h : ∀ ae ∈ aes, effectsArithmetic p ae.1 = some ae.2) :
    (collect (aes.map Prod.snd)).paidIn + totalRefund (aes.map Prod.snd) =
      (aes.map (fun ae => ae.1.paidIn)).sum := by
  induction aes with
  | nil => simp [collect, zeroFlow, totalRefund]
  | cons ae aes ih =>
      have hone := effectsArithmetic_intake_plus_refund p ae.1 ae.2 (h ae (by simp))
      have htail := ih (fun next hn => h next (by simp [hn]))
      simp only [List.map_cons, List.sum_cons, collect, addEffect, totalRefund]
      omega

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
