import Tacit.CurrencySolvency

/-!
# Guarded financial entry projections and exodus liveness

Tacit 8e8dfab21eb04f7b7dfe218ee5feb40ee9987b45. Amounts in financial functions
are BASE units; source u64 value units must be multiplied by UNIT first.
`checkedGuards` denotes the remaining authenticated parsing/verifier/address
predicates, not a proof that they hold. Each ordered land loop and its checked
subtractions is executable here. None of the entry projections extracts EVM
semantics, token code or hash authentication. Revert rollback is represented
explicitly at the transaction boundary, and requires EVM semantic refinement.
-/
namespace Tacit.EntryPoints
open Tacit.CurrencySolvency

/-- Commit only a successful whole call; no partial state escapes a revert. -/
def atomic (before : State) : Option State → State
  | none => before
  | some after => after

theorem reverted_call_preserves_state (s : State) : atomic s none = s := rfl

theorem committed_call_returns_state (s t : State) : atomic s (some t) = t := rfl

/-- `transferOK` represents an exact successful physical transfer. The explicit
cash bound is its natural-number debit precondition. Actual `_pay` provides it
through supported token/ETH semantics; it is derived from solvency below. -/
def withdrawCall (s : State) (amount : Nat) (addressOK transferOK : Bool) : Option State :=
  if addressOK = true ∧ amount ≤ s.owed ∧ amount ≤ activeCash s ∧ transferOK = true
  then some (withdraw s amount) else none

def reclaimCall (s : State) (amount : Nat) (recordAndTimingOK transferOK : Bool) : Option State :=
  if recordAndTimingOK = true ∧ amount ≤ s.pending ∧ amount ≤ activeCash s ∧ transferOK = true
  then some (reclaim s amount) else none

def depositCall (s : State) (amount : Nat) (checkedGuards exactReceipt : Bool) : Option State :=
  if s.frozen = false ∧ checkedGuards = true ∧ exactReceipt = true
  then some (deposit s amount) else none

/-- `fee` is `msg.value / UNIT`, whole value units (TacitBlocksV2.sol:935-966). -/
def forceCall (s : State) (fee : Nat) (checkedHeaderAndOwner : Bool) : Option State :=
  if s.frozen = false ∧ checkedHeaderAndOwner = true then some (force s fee) else none

/-- `refundForced` (TacitBlocksV2.sol:994-1006): only after the freeze, and only
for an entry whose recorded fee is still outstanding. -/
def refundForcedCall (s : State) (fee : Nat) (recordOK : Bool) : Option State :=
  if s.frozen = true ∧ recordOK = true ∧ fee ≤ s.escrow then some (refundForced s fee) else none

/-- `switchTac` (TacitBlocksV2.sol:735-753): refused once switched (`Switched`), while a
TAC deposit is pending (`PendingTac`) and after the freeze (`Frozen`). `creationOK` is the
successful creation of the token AND its address being `SWITCHED_TAC` (`BadToken`); the
constructor's own `switched == tac` check (`BadToken`) is `replacement ≠ original`. -/
def switchCall (original replacement : Nat) (s : State) (creationOK : Bool) : Option State :=
  if s.frozen = false ∧ s.token = original ∧ s.pending = 0 ∧ s.escrow = 0 ∧
      replacement ≠ original ∧ s.books replacement = ({} : CashBook) ∧ creationOK = true
  then some (switch s replacement) else none

theorem withdrawCall_refines {original replacement : Nat} {s t : State}
    {amount : Nat} {addressOK transferOK : Bool}
    (h : withdrawCall s amount addressOK transferOK = some t) :
    Step original replacement s (.withdraw amount) t := by
  unfold withdrawCall at h
  split at h
  · rename_i hg
    cases Option.some.inj h
    exact Step.withdraw s amount hg.2.1 hg.2.2.1
  · contradiction

theorem reclaimCall_refines {original replacement : Nat} {s t : State}
    {amount : Nat} {recordAndTimingOK transferOK : Bool}
    (h : reclaimCall s amount recordAndTimingOK transferOK = some t) :
    Step original replacement s (.reclaim amount) t := by
  unfold reclaimCall at h
  split at h
  · rename_i hg
    cases Option.some.inj h
    exact Step.reclaim s amount hg.2.1 hg.2.2.1
  · contradiction

theorem depositCall_refines {original replacement : Nat} {s t : State}
    {amount : Nat} {checkedGuards exactReceipt : Bool}
    (h : depositCall s amount checkedGuards exactReceipt = some t) :
    Step original replacement s (.deposit amount) t := by
  unfold depositCall at h
  split at h
  · rename_i hg
    cases Option.some.inj h
    exact Step.deposit s amount hg.1
  · contradiction

theorem forceCall_refines {original replacement : Nat} {s t : State}
    {fee : Nat} {checkedHeaderAndOwner : Bool} (h : forceCall s fee checkedHeaderAndOwner = some t) :
    Step original replacement s (.force fee) t := by
  unfold forceCall at h
  split at h
  · rename_i hg
    cases Option.some.inj h
    exact Step.force s fee hg.1
  · contradiction

theorem refundForcedCall_refines {original replacement : Nat} {s t : State}
    {fee : Nat} {recordOK : Bool} (h : refundForcedCall s fee recordOK = some t) :
    Step original replacement s (.refundForced fee) t := by
  unfold refundForcedCall at h
  split at h
  · rename_i hg
    cases Option.some.inj h
    exact Step.refundForced s fee hg.1 hg.2.2
  · contradiction

theorem failed_force_rolls_back (s : State) (fee : Nat) (checkedHeaderAndOwner : Bool)
    (h : forceCall s fee checkedHeaderAndOwner = none) :
    atomic s (forceCall s fee checkedHeaderAndOwner) = s := by
  simp [h, atomic]

theorem failed_refund_forced_rolls_back (s : State) (fee : Nat) (recordOK : Bool)
    (h : refundForcedCall s fee recordOK = none) :
    atomic s (refundForcedCall s fee recordOK) = s := by
  simp [h, atomic]

theorem switchCall_refines {original replacement : Nat} {s t : State} {creationOK : Bool}
    (h : switchCall original replacement s creationOK = some t) :
    Step original replacement s .switchTac t := by
  unfold switchCall at h
  split at h
  · rename_i hg
    cases Option.some.inj h
    exact Step.switchTac s hg.1 hg.2.1 hg.2.2.1 hg.2.2.2.1 hg.2.2.2.2.1 hg.2.2.2.2.2.1
  · contradiction

/-- A frozen chain refuses `switchTac` (`Frozen`): no state change, whatever else holds. -/
theorem switchCall_refused_when_frozen (original replacement : Nat) (s : State)
    (creationOK : Bool) (frozen : s.frozen = true) :
    switchCall original replacement s creationOK = none := by
  simp [switchCall, frozen]

theorem switchCall_frozen_rolls_back (original replacement : Nat) (s : State)
    (creationOK : Bool) (frozen : s.frozen = true) :
    atomic s (switchCall original replacement s creationOK) = s := by
  simp [switchCall_refused_when_frozen original replacement s creationOK frozen, atomic]

/-- A creation that does not answer `SWITCHED_TAC` (`BadToken`) reverts the whole switch. -/
theorem switchCall_bad_token_rolls_back (original replacement : Nat) (s : State) :
    atomic s (switchCall original replacement s false) = s := by
  simp [switchCall, atomic]

theorem failed_transfer_rolls_back (s : State) (amount : Nat) (guards : Bool) :
    atomic s (withdrawCall s amount guards false) = s ∧
    atomic s (reclaimCall s amount guards false) = s := by
  simp [withdrawCall, reclaimCall, atomic]

theorem rejected_receipt_rolls_back (s : State) (amount : Nat) (guards : Bool) :
    atomic s (depositCall s amount guards false) = s := by
  simp [depositCall, atomic]

theorem solvent_withdraw_needs_no_extra_cash_guard (s : State) (amount : Nat)
    (solvent : Solvent s) (credit : amount ≤ s.owed) :
    withdrawCall s amount true true = some (withdraw s amount) := by
  have cash := owed_is_payable s amount solvent credit
  simp [withdrawCall, credit, cash]

theorem solvent_reclaim_needs_no_extra_cash_guard (s : State) (amount : Nat)
    (solvent : Solvent s) (pending : amount ≤ s.pending) :
    reclaimCall s amount true true = some (reclaim s amount) := by
  have cash := pending_is_refundable s amount solvent pending
  simp [reclaimCall, pending, cash]

/-- Values are BASE units. `taken` is the source `_cost` evaluated against
pre-block pool words and scaled by UNIT; `funded` comes from the authenticated
pending record. `ContractDelta` supplies the pricing/keyed-storage bridges. -/
structure LandInput where
  funded : Nat
  taken : Nat
  deriving Repr, DecidableEq

def LandInput.event (n : LandInput) : Event := .landRefund n.funded n.taken

/-- Source land's deposit loop, projected to one asset, in source order.
The full funding leaves pending, its excess becomes owed, and the cap compares
chain plus cost before exits/migrations. Reverts discard all provisional writes. -/
def landInputs (cap : Nat) : State → List LandInput → Option State
  | s, [] => some s
  | s, n :: ns =>
    if n.funded ≤ s.pending ∧ n.taken ≤ n.funded ∧ s.chain + n.taken ≤ cap then
      landInputs cap (landRefund s n.funded n.taken) ns else none

/-- Source exit and migration-total loops debit chain before adding credits. -/
def creditMany : State → List Nat → Option State
  | s, [] => some s
  | s, n :: ns => if n ≤ s.chain then creditMany (credit s n) ns else none

/-- The financial loop order of land: deposits, exits, migrations, then exact
agreement with the final pool word. All other source checks are in checkedGuards. -/
def landCall (s : State) (cap expectedPool : Nat) (deposits : List LandInput) (exits migrations : List Nat)
    (checkedGuards : Bool) : Option State := do
  if s.frozen = false ∧ checkedGuards = true then
    let a ← landInputs cap s deposits
    let b ← creditMany a exits
    let c ← creditMany b migrations
    if c.chain = expectedPool then some c else none
  else none

theorem execution_append {original replacement : Nat} {s m t : State}
    {xs ys : List Event} (h1 : Execution original replacement s xs m)
    (h2 : Execution original replacement m ys t) :
    Execution original replacement s (xs ++ ys) t := by
  induction h1 with
  | nil => exact h2
  | cons head tail ih => exact Execution.cons head (ih h2)

theorem landInputs_refines {original replacement : Nat} (cap : Nat) (ns : List LandInput)
    {s t : State} (live : s.frozen = false) (h : landInputs cap s ns = some t) :
    Execution original replacement s (ns.map LandInput.event) t ∧ t.frozen = false := by
  induction ns generalizing s with
  | nil =>
    simp only [landInputs, Option.some.injEq] at h
    cases h
    exact ⟨Execution.nil _, live⟩
  | cons n ns ih =>
    simp only [landInputs] at h
    split at h
    · rename_i hg
      obtain ⟨tail, stillLive⟩ := ih (s := landRefund s n.funded n.taken) (by simp [landRefund, live]) h
      exact ⟨Execution.cons (Step.landRefund s n.funded n.taken live hg.1 hg.2.1) tail, stillLive⟩
    · contradiction

theorem creditMany_refines {original replacement : Nat} (ns : List Nat)
    {s t : State} (live : s.frozen = false) (h : creditMany s ns = some t) :
    Execution original replacement s (ns.map Event.credit) t ∧ t.frozen = false := by
  induction ns generalizing s with
  | nil =>
    simp only [creditMany, Option.some.injEq] at h
    cases h
    exact ⟨Execution.nil _, live⟩
  | cons n ns ih =>
    simp only [creditMany] at h
    split at h
    · rename_i hg
      obtain ⟨tail, stillLive⟩ := ih (s := credit s n) (by simp [credit, live]) h
      exact ⟨Execution.cons (Step.credit s n live hg) tail, stillLive⟩
    · contradiction

theorem landCall_refines {original replacement : Nat} {s t : State}
    {cap expectedPool : Nat} {deposits : List LandInput} {exits migrations : List Nat} {checkedGuards : Bool}
    (h : landCall s cap expectedPool deposits exits migrations checkedGuards = some t) :
    Execution original replacement s
      (deposits.map LandInput.event ++ exits.map Event.credit ++ migrations.map Event.credit) t ∧
    t.chain = expectedPool ∧ t.frozen = false := by
  unfold landCall at h
  split at h
  · rename_i hg
    cases ha : landInputs cap s deposits with
    | none => simp [ha] at h
    | some a =>
      cases hb : creditMany a exits with
      | none => simp [ha, hb] at h
      | some b =>
        cases hc : creditMany b migrations with
        | none => simp [ha, hb, hc] at h
        | some c =>
          simp [ha, hb, hc] at h
          obtain ⟨hp, ht⟩ := h
          cases ht
          obtain ⟨ea, la⟩ := landInputs_refines (original := original) (replacement := replacement) cap deposits hg.1 ha
          obtain ⟨eb, lb⟩ := creditMany_refines (original := original) (replacement := replacement) exits la hb
          obtain ⟨ec, lc⟩ := creditMany_refines (original := original) (replacement := replacement) migrations lb hc
          exact ⟨execution_append (execution_append ea eb) ec, hp, lc⟩
  · contradiction

theorem landCall_keeps_solvency {s t : State}
    {cap expectedPool : Nat} {deposits : List LandInput} {exits migrations : List Nat} {checkedGuards : Bool}
    (h : landCall s cap expectedPool deposits exits migrations checkedGuards = some t)
    (solvent : Solvent s) : Solvent t := by
  exact execution_preserves_solvency
    (landCall_refines (original := 0) (replacement := 1) h).1 solvent

theorem land_failure_rolls_back (s : State) (cap expectedPool : Nat)
    (deposits : List LandInput) (exits migrations : List Nat) (checkedGuards : Bool)
    (h : landCall s cap expectedPool deposits exits migrations checkedGuards = none) :
    atomic s (landCall s cap expectedPool deposits exits migrations checkedGuards) = s := by
  simp [h, atomic]

/-- land's escrow summation (TacitBlocksV2.sol:1139-1143): the source sums the fee of every
queue entry the block TOOK (positions `queueDone + skip` up to `done`; the escrow of entries it
passed over is not in the sum and stays in the chain, see `ForcedQueue`) into one lump then pays
it once; folding `escrowPay` one entry at a time is the same total transfer, since each step
only moves `escrow`→`owed`. -/
def pushMany : State → List Nat → Option State
  | s, [] => some s
  | s, fee :: fees => if fee ≤ s.escrow then pushMany (escrowPay s fee) fees else none

theorem pushMany_refines {original replacement : Nat} (fees : List Nat)
    {s t : State} (live : s.frozen = false) (h : pushMany s fees = some t) :
    Execution original replacement s (fees.map Event.escrowPay) t ∧ t.frozen = false := by
  induction fees generalizing s with
  | nil =>
    simp only [pushMany, Option.some.injEq] at h
    cases h
    exact ⟨Execution.nil _, live⟩
  | cons fee fees ih =>
    simp only [pushMany] at h
    split at h
    · rename_i hg
      obtain ⟨tail, stillLive⟩ := ih (s := escrowPay s fee) (by simp [escrowPay, live]) h
      exact ⟨Execution.cons (Step.escrowPay s fee live hg) tail, stillLive⟩
    · contradiction

theorem pushMany_failure_rolls_back (s : State) (fees : List Nat)
    (h : pushMany s fees = none) : atomic s (pushMany s fees) = s := by
  simp [h, atomic]

/-- The whole of `land` (TacitBlocksV2.sol:1027-1165): the deposit/exit/migration
loop of `landCall`, then the one escrow payout for every entry the block took. -/
def landPaidCall (s : State) (cap expectedPool : Nat) (deposits : List LandInput)
    (exits migrations feesTaken : List Nat) (checkedGuards : Bool) : Option State := do
  let a ← landCall s cap expectedPool deposits exits migrations checkedGuards
  pushMany a feesTaken

theorem landPaidCall_refines {original replacement : Nat} {s t : State}
    {cap expectedPool : Nat} {deposits : List LandInput} {exits migrations feesTaken : List Nat}
    {checkedGuards : Bool}
    (h : landPaidCall s cap expectedPool deposits exits migrations feesTaken checkedGuards = some t) :
    Execution original replacement s
      (deposits.map LandInput.event ++ exits.map Event.credit ++ migrations.map Event.credit ++
        feesTaken.map Event.escrowPay) t := by
  unfold landPaidCall at h
  cases ha : landCall s cap expectedPool deposits exits migrations checkedGuards with
  | none => simp [ha] at h
  | some a =>
    simp only [ha, Option.bind_some] at h
    obtain ⟨ela, _, lfa⟩ := landCall_refines (original := original) (replacement := replacement) ha
    obtain ⟨epush, _⟩ := pushMany_refines (original := original) (replacement := replacement) feesTaken lfa h
    simpa [List.map_append] using execution_append ela epush

theorem landPaidCall_keeps_solvency {s t : State}
    {cap expectedPool : Nat} {deposits : List LandInput} {exits migrations feesTaken : List Nat}
    {checkedGuards : Bool}
    (h : landPaidCall s cap expectedPool deposits exits migrations feesTaken checkedGuards = some t)
    (solvent : Solvent s) : Solvent t :=
  execution_preserves_solvency (landPaidCall_refines (original := 0) (replacement := 1) h) solvent

theorem landPaidCall_failure_rolls_back (s : State) (cap expectedPool : Nat)
    (deposits : List LandInput) (exits migrations feesTaken : List Nat) (checkedGuards : Bool)
    (h : landPaidCall s cap expectedPool deposits exits migrations feesTaken checkedGuards = none) :
    atomic s (landPaidCall s cap expectedPool deposits exits migrations feesTaken checkedGuards) = s := by
  simp [h, atomic]

/-- Accepted checked note units and actual freeze reserve jointly bound all
exodus credits plus the pending/owed amounts protected at the freeze. `escrow`
is the live `force` escrow at the freeze (0 for every asset but ETH, per
`freezeHeld`'s own ETH-only convention). -/
theorem exodus_credits_keep_pending_and_owed (balance pendingUnits oldOwed escrow pool rest : Nat)
    (units : List Nat)
    (covered : pendingUnits * ContractRefinement.unit + oldOwed + escrow ≤ balance)
    (accepted : ContractRefinement.takeUnits pool units = some rest) :
    (units.map (ContractRefinement.payout pool
      (ContractRefinement.freezeHeld balance pendingUnits oldOwed escrow pool))).sum +
      pendingUnits * ContractRefinement.unit + oldOwed + escrow ≤ balance := by
  have aggregate := ContractRefinement.aggregate_exodus_le_held pool
    (ContractRefinement.freezeHeld balance pendingUnits oldOwed escrow pool) rest units accepted
  have kept := ContractRefinement.freezeHeld_preserves_kept balance pendingUnits oldOwed escrow pool covered
  omega

/-- Per-note checked source scaling derives the currency model's reserve
premise; no paid<=reserve hypothesis is inserted at this interface. -/
theorem scaled_note_refines {original replacement : Nat} (s : State)
    (pool held units : Nat) (frozen : s.frozen = true)
    (enough : units * ContractRefinement.unit ≤ s.chain)
    (freezeBound : held ≤ pool * ContractRefinement.unit) :
    Step original replacement s
      (.exodus (units * ContractRefinement.unit) (ContractRefinement.payout pool held units))
      (exodus s (units * ContractRefinement.unit) (ContractRefinement.payout pool held units)) := by
  exact Step.exodus s _ _ frozen enough
    (ContractRefinement.payout_le_reserved pool held units freezeBound)

/-- Financial projection of one exodus note. `basicOK` is the source's asset,
nonzero-value and position checks. `openingOK` is note membership plus the
nullifier predecessor witness; it is deliberately not proved by arithmetic. -/
structure ExitNote where
  nullifier : Nat
  shares : Nat
  basicOK : Bool
  openingOK : Bool
  deriving Repr, DecidableEq

structure ExitState where
  ledger : State
  exited : List Nat

def noteUnits (pool shares virtual : Nat) (n : ExitNote) : Nat :=
  n.shares * (pool + virtual) / (shares + virtual)

/-- The latest source first validates basic fields, skips an already-exited
nullifier, then checks its openings and debits the source quotient. -/
def exitOne (pool shares virtual held : Nat) (s : ExitState) (n : ExitNote) :
    Option (ExitState × Bool) :=
  if n.basicOK = true then
    if n.nullifier ∈ s.exited then some (s, false)
    else
      let units := noteUnits pool shares virtual n
      if n.openingOK = true ∧ units * ContractRefinement.unit ≤ s.ledger.chain then
        some (⟨exodus s.ledger (units * ContractRefinement.unit)
          (ContractRefinement.payout pool held units), n.nullifier :: s.exited⟩, true)
      else none
  else none

def exitNotes (pool shares virtual held : Nat) : ExitState → List ExitNote → Option (ExitState × Nat)
  | s, [] => some (s, 0)
  | s, n :: ns => do
    let (a, didPay) ← exitOne pool shares virtual held s n
    let (b, count) ← exitNotes pool shares virtual held a ns
    some (b, count + if didPay then 1 else 0)

def exitCall (pool shares virtual held : Nat) (s : ExitState) (ns : List ExitNote)
    (bindingOK : Bool) : Option ExitState := do
  if s.ledger.frozen = true ∧ bindingOK = true ∧ ns ≠ [] then
    let (t, count) ← exitNotes pool shares virtual held s ns
    if count = 0 then none else some t
  else none

def atomicExit (s : ExitState) : Option ExitState → ExitState
  | none => s
  | some t => t

theorem exitOne_skips_already_exited (pool shares virtual held : Nat) (s : ExitState)
    (n : ExitNote) (basic : n.basicOK = true) (seen : n.nullifier ∈ s.exited) :
    exitOne pool shares virtual held s n = some (s, false) := by
  simp [exitOne, basic, seen]

theorem exitOne_financial_step {original replacement : Nat} (pool shares virtual held : Nat)
    {s t : ExitState} {n : ExitNote} {didPay : Bool}
    (h : exitOne pool shares virtual held s n = some (t, didPay))
    (frozen : s.ledger.frozen = true) (bound : held ≤ pool * ContractRefinement.unit) :
    ∃ event, Step original replacement s.ledger event t.ledger := by
  unfold exitOne at h
  split at h
  · split at h
    · have he := Option.some.inj h
      have ht := congrArg Prod.fst he
      cases ht
      exact ⟨.other, Step.other s.ledger⟩
    · dsimp only at h
      split at h
      · rename_i hg
        have he := Option.some.inj h
        have ht := congrArg Prod.fst he
        cases ht
        exact ⟨_, scaled_note_refines s.ledger pool held (noteUnits pool shares virtual n)
          frozen hg.2 bound⟩
      · contradiction
  · contradiction

theorem exitOne_marks_new_nullifier (pool shares virtual held : Nat) {s t : ExitState}
    {n : ExitNote} (h : exitOne pool shares virtual held s n = some (t, true)) :
    n.nullifier ∈ t.exited := by
  unfold exitOne at h
  split at h
  · split at h
    · simp at h
    · dsimp only at h
      split at h
      · have ht := congrArg Prod.fst (Option.some.inj h)
        cases ht
        simp
      · contradiction
  · contradiction

theorem exitOne_cannot_credit_same_nullifier_twice (pool shares virtual held : Nat)
    {s t : ExitState} {n : ExitNote}
    (first : exitOne pool shares virtual held s n = some (t, true))
    (basic : n.basicOK = true) :
    exitOne pool shares virtual held t n = some (t, false) := by
  exact exitOne_skips_already_exited pool shares virtual held t n basic
    (exitOne_marks_new_nullifier pool shares virtual held first)

theorem exitNotes_refines {original replacement : Nat} (pool shares virtual held : Nat)
    (ns : List ExitNote) {s t : ExitState} {count : Nat}
    (h : exitNotes pool shares virtual held s ns = some (t, count))
    (frozen : s.ledger.frozen = true) (bound : held ≤ pool * ContractRefinement.unit) :
    ∃ events, Execution original replacement s.ledger events t.ledger := by
  induction ns generalizing s t count with
  | nil =>
    simp only [exitNotes, Option.some.injEq, Prod.mk.injEq] at h
    rw [← h.1]
    exact ⟨[], Execution.nil _⟩
  | cons n ns ih =>
    unfold exitNotes at h
    cases ha : exitOne pool shares virtual held s n with
    | none => simp [ha] at h
    | some a =>
      rcases a with ⟨a, didPay⟩
      cases hb : exitNotes pool shares virtual held a ns with
      | none => simp [ha, hb] at h
      | some b =>
        rcases b with ⟨b, restCount⟩
        simp [ha, hb] at h
        obtain ⟨event, hs⟩ := exitOne_financial_step (original := original)
          (replacement := replacement) pool shares virtual held ha frozen bound
        have stillFrozen := freeze_is_permanent hs frozen
        obtain ⟨events, tail⟩ := ih hb stillFrozen
        have ht := h.1
        cases ht
        exact ⟨event :: events, Execution.cons hs tail⟩

theorem exitCall_preserves_solvency (pool shares virtual held : Nat)
    {s t : ExitState} {ns : List ExitNote} {bindingOK : Bool}
    (h : exitCall pool shares virtual held s ns bindingOK = some t)
    (bound : held ≤ pool * ContractRefinement.unit) (solvent : Solvent s.ledger) :
    Solvent t.ledger := by
  unfold exitCall at h
  split at h
  · rename_i hg
    cases he : exitNotes pool shares virtual held s ns with
    | none => simp [he] at h
    | some p =>
      rcases p with ⟨a, count⟩
      simp [he] at h
      obtain ⟨countNonzero, ht⟩ := h
      cases ht
      obtain ⟨events, trace⟩ := exitNotes_refines (original := 0) (replacement := 1)
        pool shares virtual held ns he hg.1 bound
      exact execution_preserves_solvency trace solvent
  · contradiction

theorem already_exited_notes_pay_nothing (pool shares virtual held : Nat) (s : ExitState)
    (ns : List ExitNote)
    (seen : ∀ n ∈ ns, n.basicOK = true ∧ n.nullifier ∈ s.exited) :
    exitNotes pool shares virtual held s ns = some (s, 0) := by
  induction ns with
  | nil => rfl
  | cons n ns ih =>
    have hn := seen n (by simp)
    have ht : ∀ n ∈ ns, n.basicOK = true ∧ n.nullifier ∈ s.exited := by
      intro n h; exact seen n (by simp [h])
    simp [exitNotes, exitOne_skips_already_exited pool shares virtual held s n hn.1 hn.2, ih ht]

theorem all_duplicate_exit_batch_reverts (pool shares virtual held : Nat) (s : ExitState)
    (ns : List ExitNote) (bindingOK : Bool)
    (seen : ∀ n ∈ ns, n.basicOK = true ∧ n.nullifier ∈ s.exited) :
    exitCall pool shares virtual held s ns bindingOK = none := by
  simp [exitCall, already_exited_notes_pay_nothing pool shares virtual held s ns seen]

theorem failed_exit_batch_rolls_back_nullifiers_and_books (s : ExitState) :
    atomicExit s none = s := rfl

structure Clocks where
  lastLanded : Nat
  queueDone : Nat
  queued : Nat
  firstQueuedAt : Nat
  frozen : Bool
  deriving Repr, DecidableEq

def exodusAfter : Nat := 2592000

def freezeEligible (s : Clocks) (now forceDelay : Nat) : Prop :=
  s.frozen = false ∧ s.queueDone < s.queued ∧
  s.firstQueuedAt + forceDelay + exodusAfter ≤ now

/-- Every successful landing, including a skip-only one, writes the current
clock through the actual uint64 narrowing cast. -/
def markLanded (s : Clocks) (now done : Nat) : Clocks :=
  {s with lastLanded := now % 2^64, queueDone := done}

theorem landing_clock_exact (s : Clocks) (now done : Nat) (bounded : now < 2^64) :
    (markLanded s now done).lastLanded = now := by
  simp [markLanded, Nat.mod_eq_of_lt bounded]

/-- `lastLanded` is still written, but no longer participates in freeze's
eligibility guard. Equal queue metadata gives equal eligibility at every clock. -/
theorem freeze_ignores_last_landed (s : Clocks) (landed now forceDelay : Nat) :
    freezeEligible {s with lastLanded := landed} now forceDelay ↔
      freezeEligible s now forceDelay := Iff.rfl

/-- A landing that leaves the oldest unserved queue entry unchanged cannot
postpone its exodus deadline, including a recent or skip-only landing. -/
theorem landing_preserves_unserved_exodus (s : Clocks) (landed now forceDelay : Nat) :
    freezeEligible (markLanded s landed s.queueDone) now forceDelay ↔
      freezeEligible s now forceDelay := Iff.rfl

theorem empty_queue_shuts_exodus (s : Clocks) (now forceDelay : Nat)
    (empty : s.queued ≤ s.queueDone) : ¬ freezeEligible s now forceDelay := by
  intro h
  unfold freezeEligible at h
  omega

theorem freeze_demands_unserved_queue_age (s : Clocks) (now forceDelay : Nat)
    (h : freezeEligible s now forceDelay) :
    s.firstQueuedAt + forceDelay + exodusAfter ≤ now ∧ s.queueDone < s.queued := by
  exact ⟨h.2.2, h.2.1⟩

/-- At the exact oldest-entry deadline a live chain with remaining demand is
eligible, irrespective of recent landings. This is eligibility, not a promise
that anyone submits freeze or that its authenticated-state guard succeeds. -/
theorem unserved_queue_deadline_suffices (s : Clocks) (forceDelay : Nat)
    (live : s.frozen = false) (demand : s.queueDone < s.queued) :
    freezeEligible s (s.firstQueuedAt + forceDelay + exodusAfter) forceDelay := by
  exact ⟨live, demand, Nat.le_refl _⟩

theorem unserved_queue_age_necessary (s : Clocks) (now forceDelay : Nat)
    (young : now < s.firstQueuedAt + forceDelay + exodusAfter) :
    ¬ freezeEligible s now forceDelay := by
  intro h
  exact Nat.not_le_of_lt young h.2.2

/-- A concrete current-source model state refutes the retired round-three
claim that every recent landing shuts exodus for another thirty days. -/
theorem recent_landing_can_remain_freezable :
    let s : Clocks := ⟨0, 0, 1, 0, false⟩
    freezeEligible (markLanded s (exodusAfter + 3600) 0)
      (exodusAfter + 3600) 3600 := by
  simp [freezeEligible, markLanded, exodusAfter]

/-- A continuing fourth skip stall has a 56-day wait, so the 30-day freeze
age arrives first for the same unserved queue entry. -/
theorem fourth_skip_wait_exceeds_exodus :
    exodusAfter < ContractRefinement.skipWait 3 := by decide

end Tacit.EntryPoints
