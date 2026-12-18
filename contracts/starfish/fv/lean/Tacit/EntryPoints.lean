import Tacit.CurrencySolvency

/-!
# Guarded financial entry projections and exodus liveness

`TacitBlocksV2.sol` at the commit pinned in `source-lock.json`. Amounts in financial functions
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

/-- `fee` is `msg.value / UNIT`, whole value units (TacitBlocksV2.sol:942-971). -/
def forceCall (s : State) (fee : Nat) (checkedHeaderAndOwner : Bool) : Option State :=
  if s.frozen = false ∧ checkedHeaderAndOwner = true then some (force s fee) else none

/-- `refundForced` (TacitBlocksV2.sol:1016-1027): only after the freeze, and only
for an entry whose recorded fee is still outstanding. -/
def refundForcedCall (s : State) (fee : Nat) (recordOK : Bool) : Option State :=
  if s.frozen = true ∧ recordOK = true ∧ fee ≤ s.escrow then some (refundForced s fee) else none

/-- `switchTac` (TacitBlocksV2.sol:744-759): refused once switched (`Switched`), while a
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

/-- land's escrow summation (TacitBlocksV2.sol:1166-1171): the source sums the fee of every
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

/-- The whole of `land` (TacitBlocksV2.sol:1056-1200): the deposit/exit/migration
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
`freezeHeld`'s own ETH-only convention). `initial` is `inChain()` when the exits
start, at most the frozen `pool` (it is the pool less `exodusTaken`). -/
theorem exodus_credits_keep_pending_and_owed
    (balance pendingUnits oldOwed escrow pool initial rest : Nat) (units : List Nat)
    (covered : pendingUnits * ContractRefinement.unit + oldOwed + escrow ≤ balance)
    (start : initial ≤ pool)
    (accepted : ContractRefinement.takeUnits initial units = some rest) :
    (units.map (ContractRefinement.payout pool
      (ContractRefinement.freezeHeld balance pendingUnits oldOwed escrow pool))).sum +
      pendingUnits * ContractRefinement.unit + oldOwed + escrow ≤ balance := by
  have aggregate := ContractRefinement.aggregate_exodus_le_held pool
    (ContractRefinement.freezeHeld balance pendingUnits oldOwed escrow pool) initial rest units
    start accepted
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

/-! ### Exodus clock and pushed payouts -/

/-- One queue entry as `forcedAt[i]` keeps it for the exodus clock (TacitBlocksV2.sol:277-279):
when it was posted (`queuedAt(i)`, the low 40 bits) and its lag in seconds (bits 71 to 95). -/
structure QueueEntry where
  postedAt : Nat
  lag : Nat
  deriving Repr, DecidableEq

/-- What `freeze` reads (TacitBlocksV2.sol:1391-1400): the queue's counters and records, the last
landing, and the pass-over run (`skipRun`, `runFrom`, `lastSkipped`). -/
structure Clocks where
  lastLanded : Nat
  queueDone : Nat
  queued : Nat
  entry : Nat → QueueEntry
  lastSkipped : Nat
  skipRun : Nat
  runFrom : Nat
  frozen : Bool

open ContractRefinement (exodusAfter stuckAfter)

/-- SERVICE_TIME (:187): the time one queued entry is allowed, in seconds. -/
def serviceTime : Nat := 450

/-- MAX_LAG (:189): 335 days, in seconds. -/
def maxLag : Nat := 28944000

/-- LAG_MASK (:194): the lag field is 25 bits. -/
def lagMask : Nat := 33554431

/-- FEE_MASK (:192): the escrow field is 31 bits. -/
def feeMask : Nat := 2147483647

/-- `_lag(i)` for the entry `i` posted at `now` (TacitBlocksV2.sol:977-986). `prev` is entry
`i - 1`'s record (none for entry 0) and `unread` the entries ahead of `i` that no block has reached
(`i - queueDone`). The lag is how long a server reading one entry every SERVICE_TIME still needs
for what is ahead of `i`: the lesser of what the previous entry's own lag leaves and the unread
entries ahead, at most MAX_LAG. -/
def lagAt : Option QueueEntry → Nat → Nat → Nat
  | none, _, _ => 0
  | some p, now, unread =>
    if p.postedAt + p.lag + serviceTime ≤ now then 0
    else min (min (p.postedAt + p.lag + serviceTime - now) (unread * serviceTime)) maxLag

theorem lagAt_first_entry (now unread : Nat) : lagAt none now unread = 0 := rfl

theorem lagAt_le_max (prev : Option QueueEntry) (now unread : Nat) :
    lagAt prev now unread ≤ maxLag := by
  cases prev with
  | none => exact Nat.zero_le _
  | some p =>
    simp only [lagAt]
    split <;> omega

theorem lagAt_le_unread (prev : Option QueueEntry) (now unread : Nat) :
    lagAt prev now unread ≤ unread * serviceTime := by
  cases prev with
  | none => exact Nat.zero_le _
  | some p =>
    simp only [lagAt]
    split <;> omega

/-- Entries posted slower than the service rate earn nothing, however slowly they were read. -/
theorem lagAt_slow_posting_earns_nothing (p : QueueEntry) (now unread : Nat)
    (slow : p.postedAt + p.lag + serviceTime ≤ now) : lagAt (some p) now unread = 0 := by
  simp [lagAt, slow]

/-- A burst that has been read already earns nothing for whoever posts after it. -/
theorem lagAt_read_burst_earns_nothing (prev : Option QueueEntry) (now : Nat) :
    lagAt prev now 0 = 0 := by
  have h := lagAt_le_unread prev now 0
  simpa using h

/-- MAX_LAG is below the field's capacity: the stored lag never truncates. -/
theorem maxLag_fits_field : maxLag ≤ lagMask := by decide

theorem lagAt_fits_field (prev : Option QueueEntry) (now unread : Nat) :
    lagAt prev now unread ≤ lagMask :=
  Nat.le_trans (lagAt_le_max prev now unread) maxLag_fits_field

/-- `force` posts entry `queued` at `now` with the lag `_lag(queued)` (TacitBlocksV2.sol:967-969). -/
def post (s : Clocks) (now : Nat) : Clocks :=
  { s with
    queued := s.queued + 1
    entry := fun j =>
      if j = s.queued then
        ⟨now, lagAt (if s.queued = 0 then none else some (s.entry (s.queued - 1))) now
          (s.queued - s.queueDone)⟩
      else s.entry j }

/-- Every recorded lag is at most MAX_LAG. -/
def WellLagged (s : Clocks) : Prop := ∀ j, (s.entry j).lag ≤ maxLag

theorem post_keeps_well_lagged (s : Clocks) (now : Nat) (h : WellLagged s) :
    WellLagged (post s now) := by
  intro j
  simp only [post]
  split
  · exact lagAt_le_max _ _ _
  · exact h j

/-- `_exodusDue(i)` (TacitBlocksV2.sol:1391-1400), the clause `freeze` is gated on. `i` names a
queue entry; one already reached (so 0 always) reads as the oldest unreached entry `max i queueDone`.
Never before that entry was posted FORCE_DELAY + EXODUS_AFTER ago; then one of: it has waited its
lag besides, or nothing has landed for STUCK_AFTER, or a pass-over run is on (`skipRun`) with every
entry queued before the run reached (`runFrom ≤ queueDone`) and the entry fallen overdue within
EXODUS_AFTER of the last pass-over. -/
def exodusDue (s : Clocks) (now forceDelay i : Nat) : Prop :=
  max i s.queueDone < s.queued ∧
  (s.entry (max i s.queueDone)).postedAt + forceDelay + exodusAfter ≤ now ∧
  ((s.entry (max i s.queueDone)).postedAt + forceDelay + exodusAfter +
      (s.entry (max i s.queueDone)).lag ≤ now ∨
    s.lastLanded + stuckAfter ≤ now ∨
    (s.skipRun ≠ 0 ∧ s.runFrom ≤ s.queueDone ∧
      (s.entry (max i s.queueDone)).postedAt + forceDelay < s.lastSkipped + exodusAfter))

def freezeEligible (s : Clocks) (now forceDelay i : Nat) : Prop :=
  s.frozen = false ∧ exodusDue s now forceDelay i

/-- Every successful landing, including a skip-only one, writes the current
clock through the actual uint64 narrowing cast. -/
def markLanded (s : Clocks) (now done : Nat) : Clocks :=
  {s with lastLanded := now % 2^64, queueDone := done}

theorem landing_clock_exact (s : Clocks) (now done : Nat) (bounded : now < 2^64) :
    (markLanded s now done).lastLanded = now := by
  simp [markLanded, Nat.mod_eq_of_lt bounded]

/-- A landing that passes entries over (`land`, TacitBlocksV2.sol:1159-1165). `run` is
`_skipRun()` before the landing: the run grows by one (at most MAX_SKIP_RUN = 3), a run's first
pass-over marks `runFrom` at the entries queued so far, and the time is kept in `lastSkipped`. -/
def passOver (s : Clocks) (now run : Nat) : Clocks :=
  { s with
    skipRun := min (run + 1) 3
    runFrom := if run = 0 then s.queued else s.runFrom
    lastSkipped := now }

theorem passOver_starts_a_run (s : Clocks) (now run : Nat) : (passOver s now run).skipRun ≠ 0 := by
  simp only [passOver]
  omega

theorem passOver_run_at_most_three (s : Clocks) (now run : Nat) :
    (passOver s now run).skipRun ≤ 3 := by
  simp only [passOver]
  omega

theorem first_pass_over_marks_run_start (s : Clocks) (now : Nat) :
    (passOver s now 0).runFrom = s.queued := by
  simp [passOver]

theorem later_pass_over_keeps_run_start (s : Clocks) (now run : Nat) (later : run ≠ 0) :
    (passOver s now run).runFrom = s.runFrom := by
  simp [passOver, later]

theorem empty_queue_shuts_exodus (s : Clocks) (now forceDelay i : Nat)
    (empty : s.queued ≤ s.queueDone) : ¬ freezeEligible s now forceDelay i := by
  intro h
  have := h.2.1
  have h2 : s.queueDone ≤ max i s.queueDone := Nat.le_max_right _ _
  omega

/-- Freeze eligibility entails remaining queue demand and that the entry it is judged on, `i` or
the oldest unreached one, was posted FORCE_DELAY + EXODUS_AFTER ago. -/
theorem freeze_demands_unserved_queue_age (s : Clocks) (now forceDelay i : Nat)
    (h : freezeEligible s now forceDelay i) :
    (s.entry (max i s.queueDone)).postedAt + forceDelay + exodusAfter ≤ now ∧
      s.queueDone < s.queued := by
  have h2 : s.queueDone ≤ max i s.queueDone := Nat.le_max_right _ _
  exact ⟨h.2.2.1, by have := h.2.1; omega⟩

theorem unserved_queue_age_necessary (s : Clocks) (now forceDelay i : Nat)
    (young : now < (s.entry (max i s.queueDone)).postedAt + forceDelay + exodusAfter) :
    ¬ freezeEligible s now forceDelay i := by
  intro h
  exact Nat.not_le_of_lt young h.2.2.1

/-- A live chain whose entry has waited FORCE_DELAY + EXODUS_AFTER + its lag is freeze-eligible,
whatever landed meanwhile: `lastLanded`, the pass-over run and every landing leave this clause as
it is. -/
theorem unserved_queue_deadline_suffices (s : Clocks) (now forceDelay i : Nat)
    (live : s.frozen = false) (demand : max i s.queueDone < s.queued)
    (due : (s.entry (max i s.queueDone)).postedAt + forceDelay + exodusAfter +
      (s.entry (max i s.queueDone)).lag ≤ now) :
    freezeEligible s now forceDelay i := by
  refine ⟨live, demand, by omega, Or.inl due⟩

/-- A landing that leaves the entry unreached cannot postpone its lag deadline, including a recent
or skip-only landing. -/
theorem landing_preserves_unserved_exodus (s : Clocks) (landed now forceDelay i : Nat)
    (live : s.frozen = false) (demand : max i s.queueDone < s.queued)
    (due : (s.entry (max i s.queueDone)).postedAt + forceDelay + exodusAfter +
      (s.entry (max i s.queueDone)).lag ≤ now) :
    freezeEligible (markLanded s landed s.queueDone) now forceDelay i :=
  unserved_queue_deadline_suffices (markLanded s landed s.queueDone) now forceDelay i live demand due

/-- A chain nobody serves freezes as early as ever: once the entry is FORCE_DELAY + EXODUS_AFTER
old and nothing has landed for STUCK_AFTER, the lag no longer matters. -/
theorem stuck_chain_freezes_at_age (s : Clocks) (now forceDelay i : Nat)
    (live : s.frozen = false) (demand : max i s.queueDone < s.queued)
    (age : (s.entry (max i s.queueDone)).postedAt + forceDelay + exodusAfter ≤ now)
    (stuck : s.lastLanded + stuckAfter ≤ now) : freezeEligible s now forceDelay i :=
  ⟨live, demand, age, Or.inr (Or.inl stuck)⟩

/-- The run clause: with a pass-over run on, every entry queued before it reached, and the entry
fallen overdue within EXODUS_AFTER of the last pass-over, the lag does not matter. -/
theorem pass_over_run_freezes_at_age (s : Clocks) (now forceDelay i : Nat)
    (live : s.frozen = false) (demand : max i s.queueDone < s.queued)
    (age : (s.entry (max i s.queueDone)).postedAt + forceDelay + exodusAfter ≤ now)
    (run : s.skipRun ≠ 0) (started : s.runFrom ≤ s.queueDone)
    (within : (s.entry (max i s.queueDone)).postedAt + forceDelay < s.lastSkipped + exodusAfter) :
    freezeEligible s now forceDelay i :=
  ⟨live, demand, age, Or.inr (Or.inr ⟨run, started, within⟩)⟩

/-- Entries queued before a run began keep their lag: while one is unreached
(`queueDone < runFrom`) the run clause is shut, whichever entry is named. -/
theorem queued_before_the_run_keep_their_lag (s : Clocks) (now forceDelay i : Nat)
    (before : s.queueDone < s.runFrom) :
    exodusDue s now forceDelay i ↔
      (max i s.queueDone < s.queued ∧
        (s.entry (max i s.queueDone)).postedAt + forceDelay + exodusAfter ≤ now ∧
        ((s.entry (max i s.queueDone)).postedAt + forceDelay + exodusAfter +
            (s.entry (max i s.queueDone)).lag ≤ now ∨
          s.lastLanded + stuckAfter ≤ now)) := by
  unfold exodusDue
  constructor
  · rintro ⟨h1, h2, h3 | h3 | ⟨_, h4, _⟩⟩
    · exact ⟨h1, h2, Or.inl h3⟩
    · exact ⟨h1, h2, Or.inr h3⟩
    · omega
  · rintro ⟨h1, h2, h3 | h3⟩
    · exact ⟨h1, h2, Or.inl h3⟩
    · exact ⟨h1, h2, Or.inr (Or.inl h3)⟩

/-- A later landing never makes the freeze due sooner: `lastLanded` matters only through the
STUCK_AFTER clause, which it can only delay. -/
theorem later_landing_never_hastens_exodus (s : Clocks) (now forceDelay i early late : Nat)
    (order : early ≤ late)
    (h : exodusDue {s with lastLanded := late} now forceDelay i) :
    exodusDue {s with lastLanded := early} now forceDelay i := by
  unfold exodusDue at *
  dsimp only at h ⊢
  obtain ⟨h1, h2, h3⟩ := h
  refine ⟨h1, h2, ?_⟩
  rcases h3 with h3 | h3 | h3
  · exact Or.inl h3
  · exact Or.inr (Or.inl (by omega))
  · exact Or.inr (Or.inr h3)

/-- No queue however deep holds the exodus past EXODUS_AFTER + MAX_LAG: an entry whose lag is within
MAX_LAG (every posted entry's is, `post_keeps_well_lagged`) makes a live chain freeze-eligible once
it has waited FORCE_DELAY + EXODUS_AFTER + MAX_LAG. -/
theorem exodus_due_within_max_lag (s : Clocks) (now forceDelay i : Nat)
    (live : s.frozen = false) (demand : max i s.queueDone < s.queued)
    (bounded : (s.entry (max i s.queueDone)).lag ≤ maxLag)
    (late : (s.entry (max i s.queueDone)).postedAt + forceDelay + exodusAfter + maxLag ≤ now) :
    freezeEligible s now forceDelay i :=
  unserved_queue_deadline_suffices s now forceDelay i live demand (by omega)

theorem exodus_due_within_max_lag_of_well_lagged (s : Clocks) (now forceDelay i : Nat)
    (wl : WellLagged s) (live : s.frozen = false) (demand : max i s.queueDone < s.queued)
    (late : (s.entry (max i s.queueDone)).postedAt + forceDelay + exodusAfter + maxLag ≤ now) :
    freezeEligible s now forceDelay i :=
  exodus_due_within_max_lag s now forceDelay i live demand (wl _) late

/-- A concrete model state: a lone entry (its lag is zero) is freezable at its deadline right after a
recent landing that leaves it unserved. -/
theorem recent_landing_can_remain_freezable :
    let s : Clocks := ⟨0, 0, 1, fun _ => ⟨0, 0⟩, 0, 0, 0, false⟩
    freezeEligible (markLanded s (exodusAfter + 3600) 0) (exodusAfter + 3600) 3600 0 := by
  refine ⟨rfl, ?_, ?_, ?_⟩
  · simp [markLanded]
  · simp [markLanded, exodusAfter, ContractRefinement.exodusAfter]
  · left
    simp [markLanded, ContractRefinement.exodusAfter]

/-- A continuing fourth skip stall has a 56-day wait, so the 30-day freeze
age arrives first for the same unserved queue entry. -/
theorem fourth_skip_wait_exceeds_exodus :
    exodusAfter < ContractRefinement.skipWait 3 := by decide

/-- The open day after a pass-over (`openUntil`, TacitBlocksV2.sol:1032-1034) is shorter than the two
days a run's third pass-over (28 days) leaves before EXODUS_AFTER (30 days); the source asks that it
not be lengthened. -/
theorem open_day_fits_third_pass_over_margin :
    86400 + ContractRefinement.skipWait 2 < exodusAfter := by decide

/-! ### `forcedAt`: the packed entry word -/

/-- `forcedAt[i]` (TacitBlocksV2.sol:277-279, 967): the posting time in bits 0 to 39, the escrow in
value units in bits 40 to 70, the lag in seconds in bits 71 to 95 and the poster in bits 96 to 255.
The fields do not overlap, so the source's `|` of the shifted fields is their sum. -/
def packForced (postedAt fee lag poster : Nat) : Nat :=
  postedAt + fee * 2 ^ 40 + lag * 2 ^ 71 + poster * 2 ^ 96

def postedAtOf (v : Nat) : Nat := v % 2 ^ 40

def feeOf (v : Nat) : Nat := (v / 2 ^ 40) % 2 ^ 31

def lagOf (v : Nat) : Nat := (v / 2 ^ 71) % 2 ^ 25

def posterOf (v : Nat) : Nat := (v / 2 ^ 96) % 2 ^ 160

/-- The layout tiles the word: 40 + 31 + 25 + 160 = 256 bits, and the constants name its shifts. -/
theorem forcedAt_layout : 40 + 31 = 71 ∧ 71 + 25 = 96 ∧ 96 + 160 = 256 ∧
    feeMask = 2 ^ 31 - 1 ∧ lagMask = 2 ^ 25 - 1 := by decide

theorem forcedAt_roundtrip (postedAt fee lag poster : Nat) (t : postedAt < 2 ^ 40)
    (f : fee < 2 ^ 31) (l : lag < 2 ^ 25) (p : poster < 2 ^ 160) :
    postedAtOf (packForced postedAt fee lag poster) = postedAt ∧
    feeOf (packForced postedAt fee lag poster) = fee ∧
    lagOf (packForced postedAt fee lag poster) = lag ∧
    posterOf (packForced postedAt fee lag poster) = poster := by
  unfold packForced postedAtOf feeOf lagOf posterOf
  refine ⟨by omega, by omega, by omega, by omega⟩

/-- The packing is the source's `block.timestamp | (fee << 40) | (_lag(i) << LAG_SHIFT) | (poster << 96)`
(TacitBlocksV2.sol:967) bit for bit, given the field widths `force` and `_lag` keep. -/
theorem packForced_is_the_source_or (postedAt fee lag poster : Nat) (t : postedAt < 2 ^ 40)
    (f : fee < 2 ^ 31) (l : lag < 2 ^ 25) :
    packForced postedAt fee lag poster =
      postedAt ||| (fee <<< 40) ||| (lag <<< 71) ||| (poster <<< 96) := by
  have s1 : (fee <<< 40) ||| postedAt = fee * 2 ^ 40 + postedAt := by
    rw [Nat.shiftLeft_eq, Nat.mul_comm fee (2 ^ 40)]
    exact (Nat.two_pow_add_eq_or_of_lt t fee).symm
  have b1 : fee * 2 ^ 40 + postedAt < 2 ^ 71 := by omega
  have s2 : (lag <<< 71) ||| ((fee <<< 40) ||| postedAt) = lag * 2 ^ 71 + (fee * 2 ^ 40 + postedAt) := by
    rw [Nat.shiftLeft_eq, s1, Nat.mul_comm lag (2 ^ 71)]
    exact (Nat.two_pow_add_eq_or_of_lt b1 lag).symm
  have b2 : lag * 2 ^ 71 + (fee * 2 ^ 40 + postedAt) < 2 ^ 96 := by omega
  have s3 : (poster <<< 96) ||| ((lag <<< 71) ||| ((fee <<< 40) ||| postedAt)) =
      poster * 2 ^ 96 + (lag * 2 ^ 71 + (fee * 2 ^ 40 + postedAt)) := by
    rw [Nat.shiftLeft_eq, s2, Nat.mul_comm poster (2 ^ 96)]
    exact (Nat.two_pow_add_eq_or_of_lt b2 poster).symm
  have e : postedAt ||| (fee <<< 40) ||| (lag <<< 71) ||| (poster <<< 96) =
      (poster <<< 96) ||| ((lag <<< 71) ||| ((fee <<< 40) ||| postedAt)) := by
    apply Nat.eq_of_testBit_eq
    intro j
    simp only [Nat.testBit_or]
    generalize Nat.testBit postedAt j = a
    generalize Nat.testBit (fee <<< 40) j = b
    generalize Nat.testBit (lag <<< 71) j = c
    generalize Nat.testBit (poster <<< 96) j = d
    cases a <;> cases b <;> cases c <;> cases d <;> rfl
  rw [e, s3]
  unfold packForced
  omega

/-- The fields are read as the source reads them: `(v >> 40) & FEE_MASK`, `(v >> LAG_SHIFT) & LAG_MASK`
(TacitBlocksV2.sol:980, 1007). -/
theorem field_masks_read_the_fields (v : Nat) :
    feeOf v = (v >>> 40) &&& feeMask ∧ lagOf v = (v >>> 71) &&& lagMask := by
  have hf : feeMask = 2 ^ 31 - 1 := by decide
  have hl : lagMask = 2 ^ 25 - 1 := by decide
  rw [hf, hl, Nat.and_two_pow_sub_one_eq_mod, Nat.and_two_pow_sub_one_eq_mod,
    Nat.shiftRight_eq_div_pow, Nat.shiftRight_eq_div_pow]
  exact ⟨rfl, rfl⟩

/-- `force` accepts an escrow of at most FEE_MASK value units, so it fits its field. -/
theorem escrow_within_mask_fits_field (fee : Nat) (ok : fee ≤ feeMask) : fee < 2 ^ 31 := by
  unfold feeMask at ok
  omega

/-- `refundForced` clears the escrow field alone: `v & ~(FEE_MASK << 40)` leaves the time, the lag and the
poster (TacitBlocksV2.sol:1021). -/
theorem refund_clears_only_the_fee (postedAt fee lag poster : Nat) :
    packForced postedAt fee lag poster - fee * 2 ^ 40 = packForced postedAt 0 lag poster := by
  unfold packForced
  omega

/-! ### Payouts pushed as a block lands -/

/-- The payouts of one landing that went out by push (`_payOrCredit`, TacitBlocksV2.sol:1215-1229) after
its books were settled. A payout is pushed with at most PUSH_GAS of gas in the receiver, so it
leaves as cash at once; one that cannot be paid that way (a dead end, a receiver that refuses or
needs more gas, a token that refuses) stays credited in `owed` for a later `withdraw`. The credit
of every payout is already in the landing's events (`landRefund`, `credit`, `escrowPay`); a pushed
payout is the `withdraw` of its credit in the same transaction, so it is a `withdraw` step here.
`ns` are the amounts that were pushed, in payout order. -/
def pushPayouts : State → List Nat → Option State
  | s, [] => some s
  | s, n :: ns => if n ≤ s.owed ∧ n ≤ activeCash s then pushPayouts (withdraw s n) ns else none

theorem pushPayouts_refines {original replacement : Nat} (ns : List Nat) {s t : State}
    (h : pushPayouts s ns = some t) :
    Execution original replacement s (ns.map Event.withdraw) t := by
  induction ns generalizing s with
  | nil =>
    simp only [pushPayouts, Option.some.injEq] at h
    cases h
    exact Execution.nil _
  | cons n ns ih =>
    simp only [pushPayouts] at h
    split at h
    · rename_i hg
      exact Execution.cons (Step.withdraw s n hg.1 hg.2) (ih h)
    · contradiction

theorem pushPayouts_keeps_solvency {s t : State} {ns : List Nat}
    (h : pushPayouts s ns = some t) (solvent : Solvent s) : Solvent t :=
  execution_preserves_solvency (pushPayouts_refines (original := 0) (replacement := 1) ns h) solvent

/-- Whatever a landing credited can be pushed: from a solvent state, pushes totalling at most
`owed` can always be paid in cash, so a push never fails for want of cash. -/
theorem pushPayouts_payable (ns : List Nat) {s : State} (solvent : Solvent s)
    (within : ns.sum ≤ s.owed) : ∃ t, pushPayouts s ns = some t := by
  induction ns generalizing s with
  | nil => exact ⟨s, rfl⟩
  | cons n ns ih =>
    simp only [List.sum_cons] at within
    have hn : n ≤ s.owed := by omega
    have hc := owed_is_payable s n solvent hn
    have hs : Solvent (withdraw s n) :=
      step_preserves_solvency (original := 0) (replacement := 1) (Step.withdraw s n hn hc) solvent
    have hw : ns.sum ≤ (withdraw s n).owed := by
      simp only [withdraw]
      omega
    obtain ⟨t, ht⟩ := ih hs hw
    exact ⟨t, by simp only [pushPayouts, hn, hc, and_self, if_true]; exact ht⟩

/-- A push takes the same amount out of `owed` and out of cash: the backing gap is as it was. -/
theorem push_keeps_backing_gap (s : State) (n : Nat) (owed : n ≤ s.owed) (cash : n ≤ activeCash s) :
    liabilities (withdraw s n) + n = liabilities s ∧
    activeCash (withdraw s n) + n = activeCash s := by
  have hc : activeCash (withdraw s n) = activeCash s - n := by
    simp [activeCash, withdraw, put]
  have hl : liabilities (withdraw s n) = liabilities s - n := by
    simp only [liabilities, withdraw, put]
    omega
  have h1 : n ≤ liabilities s := by
    simp only [liabilities]
    omega
  constructor <;> omega

/-- `land` with its payouts made as the source makes them: the books settled by `landPaidCall`, then
the payouts that went out by push; the rest stay credited. -/
def landPushedCall (s : State) (cap expectedPool : Nat) (deposits : List LandInput)
    (exits migrations feesTaken pushed : List Nat) (checkedGuards : Bool) : Option State := do
  let a ← landPaidCall s cap expectedPool deposits exits migrations feesTaken checkedGuards
  pushPayouts a pushed

theorem landPushedCall_refines {original replacement : Nat} {s t : State}
    {cap expectedPool : Nat} {deposits : List LandInput}
    {exits migrations feesTaken pushed : List Nat} {checkedGuards : Bool}
    (h : landPushedCall s cap expectedPool deposits exits migrations feesTaken pushed
      checkedGuards = some t) :
    Execution original replacement s
      (deposits.map LandInput.event ++ exits.map Event.credit ++ migrations.map Event.credit ++
        feesTaken.map Event.escrowPay ++ pushed.map Event.withdraw) t := by
  unfold landPushedCall at h
  cases ha : landPaidCall s cap expectedPool deposits exits migrations feesTaken checkedGuards with
  | none => simp [ha] at h
  | some a =>
    simp only [ha, Option.bind_some] at h
    have e1 := landPaidCall_refines (original := original) (replacement := replacement) ha
    have e2 := pushPayouts_refines (original := original) (replacement := replacement) pushed h
    simpa [List.map_append] using execution_append e1 e2

theorem landPushedCall_keeps_solvency {s t : State}
    {cap expectedPool : Nat} {deposits : List LandInput}
    {exits migrations feesTaken pushed : List Nat} {checkedGuards : Bool}
    (h : landPushedCall s cap expectedPool deposits exits migrations feesTaken pushed
      checkedGuards = some t)
    (solvent : Solvent s) : Solvent t :=
  execution_preserves_solvency (landPushedCall_refines (original := 0) (replacement := 1) h) solvent

theorem landPushedCall_failure_rolls_back (s : State) (cap expectedPool : Nat)
    (deposits : List LandInput) (exits migrations feesTaken pushed : List Nat)
    (checkedGuards : Bool)
    (h : landPushedCall s cap expectedPool deposits exits migrations feesTaken pushed
      checkedGuards = none) :
    atomic s (landPushedCall s cap expectedPool deposits exits migrations feesTaken pushed
      checkedGuards) = s := by
  simp [h, atomic]

end Tacit.EntryPoints
