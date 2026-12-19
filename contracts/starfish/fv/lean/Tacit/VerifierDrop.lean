import Tacit.EntryPoints

/-!
# The verifier set and its drop path

Hand transcription of the verifier governance of `contracts/starfish/src/TacitBlocksV2.sol` at the
commit pinned in `source-lock.json` (`58afa1ea8fbb4da9a515ae516618a1e7aa56cac9`): the verifier slots
V0 to V3 and `VERIFIER_COUNT` (205-210, filled at 560-564), `verifierAt` (613-616), `_enabledCount`
(618-622), `scheduleDrop` (625-632), `cancelDrop` (635-637), `_cancelDrop` (639-645), `drop`
(650-661), the cancel `land` makes (1152-1153) and the time it records (1174), and `stuck`
(669-673), which `ContractRefinement.stuck` already models.

What is modelled, and what is not:
* Natural numbers stand for the uint8, uint64 and uint256 values. `disabled` is the uint8 bit mask
  of dropped verifiers, `dropping` the uint8 "index + 1" of the pending drop (0 for none).
* A revert is an `Except` error carrying the contract's own error name, so the order of the checks
  is part of the model. The order is read off the source by hand; it is not compared with the
  compiled contract by any script or harness (see LIMITATIONS.md).
* `stuck()` is `ContractRefinement.stuck` evaluated on the queue's fields (`QueueView`) and on
  `lastLanded`, which lives in this state because `land` writes it. The queue itself is not
  modelled here: its fields are inputs of every `drop`, so each theorem holds for every queue.
* `land` is modelled only for what it does to this surface: it cancels a pending drop of the first
  verifier and records the landing time. Its other checks are in other modules.
* The ops multisig is not modelled: only `msg.sender == GOVERNANCE != address(0)`.
* `sched`, the time a drop was scheduled at, is a ghost field: the contract does not store it
  (it stores `dropAt = sched + DROP_DELAY`).
* Block timestamps never go back. Where a theorem needs it, it is the premise `lastLanded ≤ now`
  of the step.

Every theorem is about these Lean definitions, not about the deployed bytecode.
-/
namespace Tacit.VerifierDrop

/-- DROP_DELAY (TacitBlocksV2.sol:166): seven days. -/
def dropDelay : Nat := 604800

/-- DROP_GRACE (:170): thirty days. -/
def dropGrace : Nat := 2592000

/-! ### The fixed verifier set -/

/-- The verifier slots V0 to V3 (:205-208) as the constructor fills them (:560-563): the listed
verifier when there is one, else the zero address. -/
def slot (vs : List Nat) (k : Nat) : Nat := if k < vs.length then vs.getD k 0 else 0

/-- `verifierAt(i)` (:613-616): `BadVerifierIndex` (none) from `VERIFIER_COUNT` on, else the slot
the `?:` chain `i == 0 ? V0 : i == 1 ? V1 : i == 2 ? V2 : V3` picks. -/
def verifierAt (vs : List Nat) (i : Nat) : Option Nat :=
  if i < vs.length then
    some (if i = 0 then slot vs 0 else if i = 1 then slot vs 1 else if i = 2 then slot vs 2
      else slot vs 3)
  else none

/-- The constructor's checks on the verifier list (:541-548): one to four verifiers, each with
code, no two equal. `hasCode a` stands for `a.code.length != 0`. -/
def verifierGuard (hasCode : Nat → Bool) (vs : List Nat) : Bool :=
  decide (vs.length ≠ 0 ∧ vs.length ≤ 4) &&
    (List.range vs.length).all fun i =>
      hasCode (vs.getD i 0) && (List.range i).all fun j => vs.getD j 0 != vs.getD i 0

/-- The same checks, as a statement. -/
def verifierSetOK (hasCode : Nat → Bool) (vs : List Nat) : Prop :=
  vs.length ≠ 0 ∧ vs.length ≤ 4 ∧ (∀ i, i < vs.length → hasCode (vs.getD i 0) = true) ∧
    (∀ j i, j < i → i < vs.length → vs.getD j 0 ≠ vs.getD i 0)

theorem verifierGuard_iff (hasCode : Nat → Bool) (vs : List Nat) :
    verifierGuard hasCode vs = true ↔ verifierSetOK hasCode vs := by
  unfold verifierGuard verifierSetOK
  simp only [Bool.and_eq_true, decide_eq_true_eq, List.all_eq_true, List.mem_range, bne_iff_ne,
    ne_eq]
  constructor
  · rintro ⟨⟨a, b⟩, c⟩
    exact ⟨a, b, fun i hi => (c i hi).1, fun j i hj hi => (c i hi).2 j hj⟩
  · rintro ⟨a, b, c, d⟩
    exact ⟨⟨a, b⟩, fun i hi => ⟨c i hi, fun j hj => d j i hj hi⟩⟩

/-- `verifierAt` answers the constructor's list: verifier `i` is the `i`-th address given, for every
index below the count. -/
theorem verifierAt_is_the_listed_verifier (hasCode : Nat → Bool) (vs : List Nat)
    (ok : verifierSetOK hasCode vs) (i : Nat) (below : i < vs.length) :
    verifierAt vs i = some (vs.getD i 0) := by
  obtain ⟨_, four, _, _⟩ := ok
  have : i = 0 ∨ i = 1 ∨ i = 2 ∨ i = 3 := by omega
  rcases this with rfl | rfl | rfl | rfl <;> simp [verifierAt, slot, below]

/-- Past the count `verifierAt` reverts (`BadVerifierIndex`): no phantom verifier. -/
theorem verifierAt_reverts_past_the_count (vs : List Nat) (i : Nat) (past : vs.length ≤ i) :
    verifierAt vs i = none := by
  simp [verifierAt, Nat.not_lt_of_le past]

/-- Every verifier of the set has code (it can answer a proof check). -/
theorem every_verifier_has_code (hasCode : Nat → Bool) (vs : List Nat)
    (ok : verifierSetOK hasCode vs) (i : Nat) (below : i < vs.length) :
    hasCode (vs.getD i 0) = true :=
  ok.2.2.1 i below

/-- No address is two verifiers: `verifierAt` is one-to-one on the set, so the verifiers are
distinct contracts and a block must satisfy all of them, not one of them twice. -/
theorem verifiers_are_distinct (hasCode : Nat → Bool) (vs : List Nat)
    (ok : verifierSetOK hasCode vs) (i j : Nat) (hi : i < vs.length) (hj : j < vs.length)
    (same : verifierAt vs i = verifierAt vs j) : i = j := by
  rw [verifierAt_is_the_listed_verifier hasCode vs ok i hi,
    verifierAt_is_the_listed_verifier hasCode vs ok j hj] at same
  have e : vs.getD i 0 = vs.getD j 0 := Option.some.inj same
  rcases Nat.lt_trichotomy i j with lt | eq | gt
  · exact absurd e (ok.2.2.2 i j lt hj)
  · exact eq
  · exact absurd e.symm (ok.2.2.2 j i gt hi)

/-- The zero address is never a verifier, since it has no code. -/
theorem no_verifier_is_the_zero_address (hasCode : Nat → Bool) (vs : List Nat)
    (ok : verifierSetOK hasCode vs) (zeroEmpty : hasCode 0 = false) (i : Nat)
    (below : i < vs.length) : vs.getD i 0 ≠ 0 := by
  intro z
  have := ok.2.2.1 i below
  rw [z, zeroEmpty] at this
  exact Bool.noConfusion this

/-! ### The bit mask of dropped verifiers -/

/-- `disabled & (1 << i) != 0` (:620, 626, 1076). -/
def bitSet (m i : Nat) : Bool := (m &&& (1 <<< i)) != 0

/-- `_enabledCount()` (:618-622): the verifiers below `VERIFIER_COUNT` whose bit is clear. -/
def enabledCount (n m : Nat) : Nat := ((List.range n).filter fun i => !bitSet m i).length

theorem enabledCount_le (n m : Nat) : enabledCount n m ≤ n := by
  unfold enabledCount
  have := List.length_filter_le (fun i => !bitSet m i) (List.range n)
  simpa using this

/-- With nothing dropped every verifier of the set is enabled. -/
theorem enabledCount_when_none_dropped : ∀ n, n ≤ 4 → enabledCount n 0 = n := by decide

/-- `drop` sets one bit (`disabled |= 1 << i`) of a verifier that was enabled, and that leaves
exactly one verifier fewer enabled. -/
theorem dropping_one_removes_exactly_one :
    ∀ n, n ≤ 4 → ∀ m, m < 16 → ∀ i, i < n → bitSet m i = false →
      enabledCount n (m ||| (1 <<< i)) + 1 = enabledCount n m := by decide

/-- The mask stays a four-bit value when a verifier below four is dropped. -/
theorem dropped_mask_stays_below_sixteen :
    ∀ m, m < 16 → ∀ i, i < 4 → (m ||| (1 <<< i)) < 16 := by decide

/-- Setting a bit never clears another: a dropped verifier stays dropped. -/
theorem dropped_bits_stay :
    ∀ m, m < 16 → ∀ i, i < 4 → ∀ k, k < 4 → bitSet m k = true →
      bitSet (m ||| (1 <<< i)) k = true := by decide

/-- An enabled verifier exists whenever the count is positive. -/
theorem enabled_count_positive_gives_an_enabled_verifier (n m : Nat)
    (positive : 1 ≤ enabledCount n m) : ∃ i, i < n ∧ bitSet m i = false := by
  unfold enabledCount at positive
  have h : ((List.range n).filter fun i => !bitSet m i) ≠ [] := by
    intro e
    rw [e] at positive
    exact absurd positive (by decide)
  obtain ⟨x, hx⟩ := List.exists_mem_of_ne_nil _ h
  rw [List.mem_filter, List.mem_range] at hx
  exact ⟨x, hx.1, by simpa using hx.2⟩

/-! ### The drop path -/

/-- The slots of the drop path: `disabled` (:314), `dropping` and `dropAt` (:316-317),
`lastLanded` (:248, which `stuck` reads and `land` writes) and the ghost `sched`. -/
structure DropState where
  disabled : Nat
  dropping : Nat
  dropAt : Nat
  lastLanded : Nat
  sched : Nat
  deriving Repr, DecidableEq

/-- The constructor's state (:607): nothing dropped or scheduled, `lastLanded` the deployment time. -/
def DropState.init (deployedAt : Nat) : DropState := ⟨0, 0, 0, deployedAt % 2 ^ 64, 0⟩

/-- The errors of the drop path, by the contract's names. -/
inductive DropError where
  | notGovernance
  | badVerifierIndex
  | badVerifierSet
  | tooSoon
  | dropExpired
  | notStuck
  deriving Repr, DecidableEq

/-- The modifier `onlyGovernance` (:501-504). -/
def onlyGovernance (governance sender : Nat) : Prop := sender = governance ∧ governance ≠ 0

instance (governance sender : Nat) : Decidable (onlyGovernance governance sender) :=
  inferInstanceAs (Decidable (_ ∧ _))

/-- `_cancelDrop` (:639-645): nothing when no drop is pending, else both slots cleared. -/
def cancelPending (s : DropState) : DropState :=
  if s.dropping = 0 then s else { s with dropping := 0, dropAt := 0 }

/-- `scheduleDrop(i)` (:625-632) on a set of `n` verifiers. -/
def scheduleDrop (n governance sender now : Nat) (s : DropState) (i : Nat) :
    Except DropError DropState :=
  if ¬ onlyGovernance governance sender then .error .notGovernance
  else if i ≥ n ∨ bitSet s.disabled i = true then .error .badVerifierIndex
  else if enabledCount n s.disabled < 2 then .error .badVerifierSet
  else .ok { cancelPending s with
             dropping := i + 1
             dropAt := (now + dropDelay) % 2 ^ 64
             sched := now }

/-- `cancelDrop()` (:635-637). -/
def cancelDrop (governance sender : Nat) (s : DropState) : Except DropError DropState :=
  if ¬ onlyGovernance governance sender then .error .notGovernance else .ok (cancelPending s)

/-- The queue as `stuck()` reads it (:669-673): whether the chain is retired (`successor != 0`),
the queue's counters, the first unreached entry's posting time, FORCE_DELAY and the pass-over run
`skipWait` counts. -/
structure QueueView where
  retired : Bool
  queueDone : Nat
  queued : Nat
  headPostedAt : Nat
  forceDelay : Nat
  run : Nat

/-- `stuck()` at `now`, given the last landing: `ContractRefinement.stuck`. -/
def stuckNow (q : QueueView) (now lastLanded : Nat) : Prop :=
  ContractRefinement.stuck q.retired q.queueDone q.queued now lastLanded q.headPostedAt
    q.forceDelay q.run

instance (q : QueueView) (now lastLanded : Nat) : Decidable (stuckNow q now lastLanded) := by
  unfold stuckNow ContractRefinement.stuck
  infer_instance

/-- `drop()` (:650-661), callable by anyone: it has no caller argument (the source has no sender
check). The checks run in the source's order:
`TooSoon` (nothing pending, or before `dropAt`), `DropExpired` (more than DROP_GRACE past
`dropAt`), `BadVerifierSet` (fewer than two enabled), `NotStuck` (the first verifier, index 0, only
while `stuck()`). -/
def drop (n now : Nat) (q : QueueView) (s : DropState) : Except DropError DropState :=
  if s.dropping = 0 ∨ now < s.dropAt then .error .tooSoon
  else if now > s.dropAt + dropGrace then .error .dropExpired
  else if enabledCount n s.disabled < 2 then .error .badVerifierSet
  else if s.dropping - 1 = 0 ∧ ¬ stuckNow q now s.lastLanded then .error .notStuck
  else .ok { s with
             disabled := s.disabled ||| (1 <<< (s.dropping - 1))
             dropping := 0
             dropAt := 0 }

/-- What `land` does to this surface: a pending drop of the first verifier is cancelled (:1153),
and the landing time is recorded (:1174). -/
def landed (now : Nat) (s : DropState) : DropState :=
  { (if s.dropping = 1 then cancelPending s else s) with lastLanded := now % 2 ^ 64 }

/-! #### Who may call, and what a refusal leaves -/

theorem scheduleDrop_needs_governance (n governance sender now : Nat) (s s' : DropState) (i : Nat)
    (ok : scheduleDrop n governance sender now s i = .ok s') :
    sender = governance ∧ governance ≠ 0 := by
  unfold scheduleDrop at ok
  split at ok
  · contradiction
  · rename_i g
    exact Decidable.of_not_not g

theorem cancelDrop_needs_governance (governance sender : Nat) (s s' : DropState)
    (ok : cancelDrop governance sender s = .ok s') : sender = governance ∧ governance ≠ 0 := by
  unfold cancelDrop at ok
  split at ok
  · contradiction
  · rename_i g
    exact Decidable.of_not_not g

/-- With no governance set, nobody can schedule or cancel a drop. -/
theorem no_governance_no_drop_changes (n sender now : Nat) (s : DropState) (i : Nat) :
    scheduleDrop n 0 sender now s i = .error .notGovernance ∧
    cancelDrop 0 sender s = .error .notGovernance := by
  simp [scheduleDrop, cancelDrop, onlyGovernance]

/-- Anyone else is refused before anything is read: a caller that is not governance gets
`NotGovernance` whatever the index and the state. -/
theorem other_callers_cannot_touch_the_drop_path (n governance sender now : Nat) (s : DropState)
    (i : Nat) (other : sender ≠ governance) :
    scheduleDrop n governance sender now s i = .error .notGovernance ∧
    cancelDrop governance sender s = .error .notGovernance := by
  simp [scheduleDrop, cancelDrop, onlyGovernance, other]

/-! #### `scheduleDrop` -/

/-- A verifier past the count, or already dropped, cannot be scheduled (`BadVerifierIndex`). -/
theorem scheduleDrop_refuses_a_bad_index (n governance now : Nat) (s : DropState) (i : Nat)
    (gov : governance ≠ 0) (bad : i ≥ n ∨ bitSet s.disabled i = true) :
    scheduleDrop n governance governance now s i = .error .badVerifierIndex := by
  unfold scheduleDrop
  rw [if_neg (by simp [onlyGovernance, gov]), if_pos bad]

/-- With one verifier left enabled nothing can be scheduled (`BadVerifierSet`): the last verifier
is never droppable. -/
theorem scheduleDrop_refuses_the_last_verifier (n governance now : Nat) (s : DropState) (i : Nat)
    (gov : governance ≠ 0) (good : i < n ∧ bitSet s.disabled i = false)
    (last : enabledCount n s.disabled < 2) :
    scheduleDrop n governance governance now s i = .error .badVerifierSet := by
  unfold scheduleDrop
  have g : ¬ (i ≥ n ∨ bitSet s.disabled i = true) := by
    rintro (h | h)
    · omega
    · rw [good.2] at h
      exact Bool.noConfusion h
  rw [if_neg (by simp [onlyGovernance, gov]), if_neg g, if_pos last]

/-- A successful schedule names the verifier (`dropping = i + 1`), is due `DROP_DELAY` after the
call, and leaves `disabled` and `lastLanded` alone; it needed an enabled verifier of the set and
two or more enabled. -/
theorem scheduleDrop_effect (n governance sender now : Nat) (s s' : DropState) (i : Nat)
    (ok : scheduleDrop n governance sender now s i = .ok s') :
    s'.dropping = i + 1 ∧ s'.dropAt = (now + dropDelay) % 2 ^ 64 ∧ s'.sched = now ∧
      s'.disabled = s.disabled ∧ s'.lastLanded = s.lastLanded ∧ i < n ∧
      bitSet s.disabled i = false ∧ 2 ≤ enabledCount n s.disabled := by
  unfold scheduleDrop at ok
  split at ok
  · contradiction
  · split at ok
    · contradiction
    · split at ok
      · contradiction
      · rename_i _ bad few
        have b : i < n ∧ bitSet s.disabled i = false := by
          refine ⟨by omega, ?_⟩
          cases hb : bitSet s.disabled i
          · rfl
          · exact absurd (Or.inr hb) bad
        cases ok
        refine ⟨rfl, rfl, rfl, ?_, ?_, b.1, b.2, by omega⟩
        · unfold cancelPending
          split <;> rfl
        · unfold cancelPending
          split <;> rfl

/-- A schedule forgets any drop pending before it: two states that differ only in what they have
pending give the same result, so there is never more than one drop pending and it is the latest
scheduled. -/
theorem scheduleDrop_forgets_the_prior_drop (n governance sender now : Nat) (s : DropState)
    (i d1 a1 d2 a2 : Nat) :
    scheduleDrop n governance sender now { s with dropping := d1, dropAt := a1 } i =
      scheduleDrop n governance sender now { s with dropping := d2, dropAt := a2 } i := by
  have key : ∀ (t : DropState) (x y z : Nat),
      { cancelPending t with dropping := x, dropAt := y, sched := z } =
        { t with dropping := x, dropAt := y, sched := z } := by
    intro t x y z
    unfold cancelPending
    split <;> rfl
  unfold scheduleDrop
  simp only [key]

/-! #### `cancelDrop` -/

/-- A cancel clears the pending drop and nothing else: `disabled` is untouched, so a cancel never
brings a dropped verifier back. -/
theorem cancelDrop_clears_the_pending_drop (governance sender : Nat) (s s' : DropState)
    (ok : cancelDrop governance sender s = .ok s') :
    s'.dropping = 0 ∧ s'.dropAt = (if s.dropping = 0 then s.dropAt else 0) ∧
      s'.disabled = s.disabled ∧ s'.lastLanded = s.lastLanded := by
  unfold cancelDrop at ok
  split at ok
  · contradiction
  · cases ok
    unfold cancelPending
    split
    · rename_i h
      exact ⟨h, rfl, rfl, rfl⟩
    · exact ⟨rfl, rfl, rfl, rfl⟩

/-- With nothing pending a cancel changes nothing. -/
theorem cancelDrop_with_nothing_pending_changes_nothing (governance sender : Nat) (s : DropState)
    (ok : onlyGovernance governance sender) (none : s.dropping = 0) :
    cancelDrop governance sender s = .ok s := by
  unfold cancelDrop cancelPending
  rw [if_neg (fun h => h ok), if_pos none]

/-- Cancelling twice is cancelling once. -/
theorem cancelPending_idempotent (s : DropState) :
    cancelPending (cancelPending s) = cancelPending s := by
  unfold cancelPending
  split
  · rename_i h
    simp [h]
  · simp

/-- Right after a cancel, `drop` is refused (`TooSoon`): a cancelled drop cannot be made, so it
takes a fresh schedule and a fresh `DROP_DELAY`. -/
theorem drop_after_cancel_is_refused (governance sender : Nat) (s s' : DropState)
    (ok : cancelDrop governance sender s = .ok s') (n now : Nat) (q : QueueView) :
    drop n now q s' = .error .tooSoon := by
  have h := (cancelDrop_clears_the_pending_drop governance sender s s' ok).1
  unfold drop
  rw [if_pos (Or.inl h)]

/-! #### `drop` -/

/-- Everything a successful `drop` needed: a pending drop, due, not past its grace, two or more
verifiers enabled, and for the first verifier a chain that is `stuck()`. -/
theorem drop_success_guards (n now : Nat) (q : QueueView) (s s' : DropState)
    (ok : drop n now q s = .ok s') :
    s.dropping ≠ 0 ∧ s.dropAt ≤ now ∧ now ≤ s.dropAt + dropGrace ∧
      2 ≤ enabledCount n s.disabled ∧ (s.dropping = 1 → stuckNow q now s.lastLanded) := by
  unfold drop at ok
  split at ok
  · contradiction
  · rename_i a
    split at ok
    · contradiction
    · rename_i b
      split at ok
      · contradiction
      · rename_i c
        split at ok
        · contradiction
        · rename_i d
          refine ⟨by omega, by omega, by omega, by omega, ?_⟩
          intro one
          cases hs : decide (stuckNow q now s.lastLanded)
          · exact absurd ⟨by omega, of_decide_eq_false hs⟩ d
          · exact of_decide_eq_true hs

/-- A drop is never made early: before `dropAt` it is refused `TooSoon`. -/
theorem drop_before_its_time_is_refused (n now : Nat) (q : QueueView) (s : DropState)
    (early : now < s.dropAt) : drop n now q s = .error .tooSoon := by
  unfold drop
  rw [if_pos (Or.inr early)]

/-- A drop scheduled long ago and forgotten lapses: more than DROP_GRACE past `dropAt` it is refused
(`DropExpired`), so governance must schedule it anew. -/
theorem drop_after_the_grace_is_refused (n now : Nat) (q : QueueView) (s : DropState)
    (pending : s.dropping ≠ 0) (due : s.dropAt ≤ now) (late : s.dropAt + dropGrace < now) :
    drop n now q s = .error .dropExpired := by
  unfold drop
  rw [if_neg (by omega), if_pos late]

/-- The effect: the verifier's bit is set and the pending drop cleared. -/
theorem drop_effect (n now : Nat) (q : QueueView) (s s' : DropState)
    (ok : drop n now q s = .ok s') :
    s'.disabled = (s.disabled ||| (1 <<< (s.dropping - 1))) ∧ s'.dropping = 0 ∧ s'.dropAt = 0 ∧
      s'.lastLanded = s.lastLanded ∧ s'.sched = s.sched := by
  unfold drop at ok
  split at ok
  · contradiction
  · split at ok
    · contradiction
    · split at ok
      · contradiction
      · split at ok
        · contradiction
        · cases ok
          exact ⟨rfl, rfl, rfl, rfl, rfl⟩

/-- The first verifier, the hash-based leg, is dropped only from a `stuck()` chain, and `stuck()`
asks the chain to be retired (a successor named), to have an unserved queue entry, and silence
for a day past `skipWait` -- all three, each against `lastLanded` and the entry's age. -/
theorem first_verifier_needs_a_stuck_retired_chain (n now : Nat) (q : QueueView) (s s' : DropState)
    (ok : drop n now q s = .ok s') (first : s.dropping = 1) :
    q.retired = true ∧ q.queueDone < q.queued ∧
      s.lastLanded + (ContractRefinement.skipWait q.run + 86400) ≤ now ∧
      q.headPostedAt + q.forceDelay + (ContractRefinement.skipWait q.run + 86400) ≤ now :=
  (drop_success_guards n now q s s' ok).2.2.2.2 first

/-- On a first stall (no pass-over run) that silence is the exodus's STUCK_AFTER: the drop of the
first verifier waits the same eight days since the last landing as the freeze's silence clause
(`EntryPoints.exodusDue`). -/
theorem first_stall_drop_gate_is_the_freeze_silence (q : QueueView) (now lastLanded : Nat)
    (stuck : stuckNow q now lastLanded) (firstStall : q.run = 0) :
    lastLanded + ContractRefinement.stuckAfter ≤ now := by
  unfold stuckNow ContractRefinement.stuck at stuck
  rw [firstStall] at stuck
  have h : ContractRefinement.stuckAfter = ContractRefinement.skipWait 0 + 86400 := by decide
  rw [h]
  exact stuck.2.2.1

/-- The landing time this model records is the one the exodus model (`EntryPoints.markLanded`)
records: `now` narrowed to uint64. -/
theorem landing_clock_is_the_exodus_clock (c : EntryPoints.Clocks) (s : DropState) (now done : Nat) :
    (landed now s).lastLanded = (EntryPoints.markLanded c now done).lastLanded := by
  unfold landed EntryPoints.markLanded
  rfl

/-! #### What `land` does to a pending drop -/

/-- A landing cancels a pending drop of the first verifier: afterwards none is pending, so dropping
it takes a fresh schedule made after the last landing. -/
theorem landing_cancels_a_pending_first_verifier_drop (now : Nat) (s : DropState)
    (first : s.dropping = 1) : (landed now s).dropping = 0 := by
  unfold landed
  rw [if_pos first]
  unfold cancelPending
  rw [if_neg (by omega)]

/-- A pending drop of any other verifier survives a landing. -/
theorem landing_keeps_a_pending_later_drop (now : Nat) (s : DropState) (other : s.dropping ≠ 1) :
    (landed now s).dropping = s.dropping ∧ (landed now s).dropAt = s.dropAt ∧
      (landed now s).disabled = s.disabled ∧ (landed now s).sched = s.sched := by
  unfold landed
  rw [if_neg other]
  exact ⟨rfl, rfl, rfl, rfl⟩

/-- A landing never changes which verifiers are dropped. -/
theorem landing_keeps_the_dropped_set (now : Nat) (s : DropState) :
    (landed now s).disabled = s.disabled := by
  unfold landed
  split
  · unfold cancelPending
    split <;> rfl
  · rfl

/-! #### Executions from the constructor -/

/-- One successful call of the drop path or one landing. The premises are the clock: block time
does not go back (`lastLanded ≤ now`) and the uint64 casts do not wrap. -/
inductive Step (n governance : Nat) : DropState → DropState → Prop
  | schedule {s s' : DropState} (sender now i : Nat) (clock : s.lastLanded ≤ now)
      (small : now + dropDelay < 2 ^ 64)
      (ok : scheduleDrop n governance sender now s i = .ok s') : Step n governance s s'
  | cancel {s s' : DropState} (sender : Nat) (ok : cancelDrop governance sender s = .ok s') :
      Step n governance s s'
  | drop {s s' : DropState} (now : Nat) (q : QueueView) (ok : drop n now q s = .ok s') :
      Step n governance s s'
  | land {s : DropState} (now : Nat) (clock : s.lastLanded ≤ now) (small : now < 2 ^ 64) :
      Step n governance s (landed now s)

/-- Any finite run of successful calls. -/
inductive Run (n governance : Nat) : DropState → DropState → Prop
  | refl (s : DropState) : Run n governance s s
  | step {s m t : DropState} : Step n governance s m → Run n governance m t → Run n governance s t

/-- The states the contract can be in, from its constructor, for a verifier set of `n`. -/
def Reachable (n governance : Nat) (s : DropState) : Prop :=
  ∃ deployedAt, Run n governance (DropState.init deployedAt) s

/-- What every reachable state satisfies: the mask is four bits and leaves a verifier enabled; a
pending drop names an enabled verifier of the set, with two or more enabled, is due exactly
`DROP_DELAY` after the call that scheduled it, and, if it is the first verifier's, was scheduled no
earlier than the last landing. -/
def Inv (n : Nat) (s : DropState) : Prop :=
  s.disabled < 16 ∧ 1 ≤ enabledCount n s.disabled ∧
    (s.dropping ≠ 0 → s.dropping - 1 < n ∧ bitSet s.disabled (s.dropping - 1) = false ∧
      2 ≤ enabledCount n s.disabled ∧ s.dropAt = s.sched + dropDelay) ∧
    (s.dropping = 1 → s.lastLanded ≤ s.sched)

theorem init_satisfies_the_invariant (n : Nat) (one : 1 ≤ n) (four : n ≤ 4) (deployedAt : Nat) :
    Inv n (DropState.init deployedAt) := by
  have d0 : (DropState.init deployedAt).disabled = 0 := rfl
  have p0 : (DropState.init deployedAt).dropping = 0 := rfl
  refine ⟨by rw [d0]; decide, ?_, fun h => absurd p0 h, fun h => by rw [p0] at h; omega⟩
  rw [d0, enabledCount_when_none_dropped n four]
  exact one

theorem step_preserves_the_invariant {n governance : Nat} (one : 1 ≤ n) (four : n ≤ 4)
    {s s' : DropState} (h : Step n governance s s') (inv : Inv n s) : Inv n s' := by
  obtain ⟨dis, cnt, pend, fresh⟩ := inv
  cases h with
  | schedule sender now i clock small ok =>
    obtain ⟨hd, hat, hs, hdis, hll, hi, hb, h2⟩ :=
      scheduleDrop_effect n governance sender now s s' i ok
    unfold Inv
    rw [hdis]
    refine ⟨dis, cnt, ?_, ?_⟩
    · intro _
      refine ⟨by omega, ?_, h2, ?_⟩
      · rw [hd]
        simpa using hb
      · rw [hat, hs, Nat.mod_eq_of_lt small]
    · intro _
      rw [hs, hll]
      exact clock
  | cancel sender ok =>
    obtain ⟨hd, _, hdis, _⟩ := cancelDrop_clears_the_pending_drop governance sender s s' ok
    unfold Inv
    rw [hdis]
    exact ⟨dis, cnt, fun h => absurd hd h, fun h => absurd h (by omega)⟩
  | drop now q ok =>
    obtain ⟨hdrop, _, _, h2, _⟩ := drop_success_guards n now q s s' ok
    obtain ⟨he, hd, _, _, _⟩ := drop_effect n now q s s' ok
    obtain ⟨hlt, hbit, _, _⟩ := pend hdrop
    have n4 : s.dropping - 1 < 4 := by omega
    have under : s'.disabled < 16 := by
      rw [he]
      exact dropped_mask_stays_below_sixteen s.disabled dis (s.dropping - 1) n4
    have gone := dropping_one_removes_exactly_one n four s.disabled dis (s.dropping - 1) hlt hbit
    unfold Inv
    refine ⟨under, ?_, fun h => absurd hd h, fun h => absurd h (by omega)⟩
    rw [he]
    omega
  | land now clock small =>
    have same := landing_keeps_the_dropped_set now s
    unfold Inv
    rw [same]
    refine ⟨dis, cnt, ?_, ?_⟩
    · intro hp
      by_cases d : s.dropping = 1
      · exact absurd (landing_cancels_a_pending_first_verifier_drop now s d) hp
      · obtain ⟨k1, k2, _, k4⟩ := landing_keeps_a_pending_later_drop now s d
        have hp' : s.dropping ≠ 0 := by
          rw [← k1]
          exact hp
        obtain ⟨a, b, c, e⟩ := pend hp'
        rw [k1, k2, k4]
        exact ⟨a, b, c, e⟩
    · intro one'
      by_cases d : s.dropping = 1
      · have z := landing_cancels_a_pending_first_verifier_drop now s d
        omega
      · obtain ⟨k1, _, _, _⟩ := landing_keeps_a_pending_later_drop now s d
        exact absurd (by rw [← k1]; exact one') d

theorem run_preserves_the_invariant {n governance : Nat} (one : 1 ≤ n) (four : n ≤ 4)
    {s t : DropState} : Run n governance s t → Inv n s → Inv n t := by
  intro r
  induction r with
  | refl => exact fun inv => inv
  | step h _ ih => exact fun inv => ih (step_preserves_the_invariant one four h inv)

theorem reachable_satisfies_the_invariant {n governance : Nat} (one : 1 ≤ n) (four : n ≤ 4)
    {s : DropState} (r : Reachable n governance s) : Inv n s := by
  obtain ⟨t, run⟩ := r
  exact run_preserves_the_invariant one four run (init_satisfies_the_invariant n one four t)

/-- One verifier always stays: in every reachable state some verifier of the set is enabled, so no
sequence of governance calls, drops and landings can leave a block with nothing to check it. -/
theorem one_verifier_always_stays {n governance : Nat} (one : 1 ≤ n) (four : n ≤ 4)
    {s : DropState} (r : Reachable n governance s) : 1 ≤ enabledCount n s.disabled :=
  (reachable_satisfies_the_invariant one four r).2.1

/-- The verification loop of `land` (:1075-1078): every verifier not dropped must accept. -/
def landVerifies (n disabled : Nat) (accepts : Nat → Bool) : Prop :=
  ∀ i, i < n → bitSet disabled i = false → accepts i = true

/-- Every landed block was accepted by at least one verifier of the fixed set: the drop path can
shrink the set the block must satisfy, never to nothing. -/
theorem landed_block_was_accepted_by_a_verifier {n governance : Nat} (one : 1 ≤ n) (four : n ≤ 4)
    {s : DropState} (r : Reachable n governance s) (accepts : Nat → Bool)
    (verified : landVerifies n s.disabled accepts) :
    ∃ i, i < n ∧ bitSet s.disabled i = false ∧ accepts i = true := by
  obtain ⟨i, hi, hb⟩ := enabled_count_positive_gives_an_enabled_verifier n s.disabled
    (one_verifier_always_stays one four r)
  exact ⟨i, hi, hb, verified i hi hb⟩

/-- A pending drop always names an enabled verifier of the set, and the set is large enough to
lose one: so the second `BadVerifierSet` check of `drop` (:655) and the `verifierAt` read of its
event (:660) can never fail in a reachable state. -/
theorem drop_never_refused_for_the_set_size {n governance : Nat} (one : 1 ≤ n) (four : n ≤ 4)
    {s : DropState} (r : Reachable n governance s) (pending : s.dropping ≠ 0) :
    2 ≤ enabledCount n s.disabled ∧ s.dropping - 1 < n ∧ bitSet s.disabled (s.dropping - 1) = false :=
  let inv := (reachable_satisfies_the_invariant one four r).2.2.1 pending
  ⟨inv.2.2.1, inv.1, inv.2.1⟩

/-- A drop is made only `DROP_DELAY` after the call that scheduled it, and not more than DROP_GRACE
later still. -/
theorem drop_waits_the_delay_and_expires {n governance : Nat} (one : 1 ≤ n) (four : n ≤ 4)
    {s s' : DropState} (r : Reachable n governance s) (now : Nat) (q : QueueView)
    (ok : drop n now q s = .ok s') :
    s.sched + dropDelay ≤ now ∧ now ≤ s.sched + dropDelay + dropGrace := by
  obtain ⟨pend, due, grace, _, _⟩ := drop_success_guards n now q s s' ok
  obtain ⟨_, _, _, at_⟩ := (reachable_satisfies_the_invariant one four r).2.2.1 pend
  omega

/-- A first-verifier drop is made only for a schedule made at or after the last landing: no block
has landed since it was scheduled (one that had would have cancelled it). -/
theorem first_verifier_drop_follows_the_last_landing {n governance : Nat} (one : 1 ≤ n)
    (four : n ≤ 4) {s s' : DropState} (r : Reachable n governance s) (now : Nat) (q : QueueView)
    (ok : drop n now q s = .ok s') (first : s.dropping = 1) :
    s.lastLanded ≤ s.sched ∧ s.sched + dropDelay ≤ now ∧ stuckNow q now s.lastLanded := by
  obtain ⟨_, _, _, _, st⟩ := drop_success_guards n now q s s' ok
  exact ⟨(reachable_satisfies_the_invariant one four r).2.2.2 first,
    (drop_waits_the_delay_and_expires one four r now q ok).1, st first⟩

/-- A step never brings a dropped verifier back: every dropped bit stays set. -/
theorem step_never_re_enables_a_verifier {n governance : Nat} (one : 1 ≤ n) (four : n ≤ 4)
    {s s' : DropState} (h : Step n governance s s') (inv : Inv n s) (k : Nat) (hk : k < 4)
    (dropped : bitSet s.disabled k = true) : bitSet s'.disabled k = true := by
  cases h with
  | schedule sender now i clock small ok =>
    rw [(scheduleDrop_effect n governance sender now s s' i ok).2.2.2.1]
    exact dropped
  | cancel sender ok =>
    rw [(cancelDrop_clears_the_pending_drop governance sender s s' ok).2.2.1]
    exact dropped
  | drop now q ok =>
    rw [(drop_effect n now q s s' ok).1]
    have hp := (drop_success_guards n now q s s' ok).1
    have hlt := (inv.2.2.1 hp).1
    exact dropped_bits_stay s.disabled inv.1 (s.dropping - 1) (by omega) k hk dropped
  | land now clock small =>
    rw [landing_keeps_the_dropped_set]
    exact dropped

theorem run_never_re_enables_a_verifier {n governance : Nat} (one : 1 ≤ n) (four : n ≤ 4)
    {s t : DropState} : Run n governance s t → Inv n s → ∀ k, k < 4 →
      bitSet s.disabled k = true → bitSet t.disabled k = true := by
  intro r
  induction r with
  | refl => exact fun _ k _ d => d
  | step h _ ih =>
    exact fun inv k hk d =>
      ih (step_preserves_the_invariant one four h inv) k hk
        (step_never_re_enables_a_verifier one four h inv k hk d)

/-- Scheduling and then dropping removes exactly the scheduled verifier: the bit set is the one the
schedule named. -/
theorem scheduled_verifier_is_the_one_dropped (n governance sender now : Nat) (s s1 s2 : DropState)
    (i : Nat) (now' : Nat) (q : QueueView)
    (scheduled : scheduleDrop n governance sender now s i = .ok s1)
    (made : drop n now' q s1 = .ok s2) :
    s2.disabled = (s.disabled ||| (1 <<< i)) := by
  obtain ⟨hd, _, _, hdis, _⟩ := scheduleDrop_effect n governance sender now s s1 i scheduled
  rw [(drop_effect n now' q s1 s2 made).1, hdis, hd]
  simp

/-- A schedule made at `now` is made, if at all, inside `[now + DROP_DELAY, now + DROP_DELAY +
DROP_GRACE]`: the schedule and the drop of the contract, read from the schedule's own call. -/
theorem scheduled_drop_is_made_inside_its_window (n governance sender now : Nat)
    (s s1 s2 : DropState) (i : Nat) (now' : Nat) (q : QueueView)
    (small : now + dropDelay < 2 ^ 64)
    (scheduled : scheduleDrop n governance sender now s i = .ok s1)
    (made : drop n now' q s1 = .ok s2) :
    now + dropDelay ≤ now' ∧ now' ≤ now + dropDelay + dropGrace := by
  obtain ⟨_, hat, _, _⟩ := scheduleDrop_effect n governance sender now s s1 i scheduled
  obtain ⟨_, due, grace, _, _⟩ := drop_success_guards n now' q s1 s2 made
  rw [hat, Nat.mod_eq_of_lt small] at due grace
  omega

end Tacit.VerifierDrop
