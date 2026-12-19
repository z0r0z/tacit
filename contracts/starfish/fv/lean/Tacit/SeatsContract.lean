import Std
import Tacit.SeatsTable
import Tacit.SeatsElection
import Tacit.SeatsTerms
import Tacit.HouseTransfer

/-!
# Seats: the calls of the contract as state transitions (`join`, `leave`, `claim`, `announce`,
# `turn`, HOUSE's four calls) and what each does to the draw, the seat table and the books

Hand transcription of `TacitSeatsV2.sol` at the beta commit pinned in `source-lock.json`
(`58afa1ea8`): `join` (139-151), `leave` (155-178), `claim` (182-200), `retire` (204-208),
`proposeHouse` (212-217), `cancelHouseProposal` (220-225), `acceptHouse` (229-236), `announce`
(239-242) and `turn` (245-256), on the storage of lines 41-93. The seat table, the count and the
election are `SeatsTable` and `SeatsElection`; the constructor, `stakeToken` and `_call` are
`SeatsTerms`; the claim's reentrancy argument is `SeatsStakes`, which this module's `claim` is
not yet related to; the house transfer is `HouseTransfer`, of which this module's four house calls
are shown to be steps (`house_calls_are_house_transfer_steps`).

How a call is modeled. Each call is a function from the storage to `Option` of the storage:
`none` is a revert. What the call reads from outside is an argument: the block (`Env`: number,
timestamp, prevrandao, caller), what `stakeToken()` answered, whether a token call was accepted and
the balances `join` reads around its transfer. A token is never run: the model says what the
contract does with an answer, not what a token would answer. The hash of the seed is the parameter
`H1` (see `SeatsElection`).

Premises the model makes, each named.
* Naturals for `uint64`/`uint192`: a Solidity cast truncates, the model does not. The theorems
  describe the contract while block numbers and seat counts stay below 2^64 and a timestamp plus
  `EXIT_DELAY` stays below 2^64. The `uint192` overflow of an exit record's amount is a revert in
  the contract and is modeled as one (`leave` returns `none` there).
* A caller is never the zero address: no theorem below needs it, but a run-level invariant would
  (`msg.sender` of a transaction is never zero).
* Token amounts: `inTac`/`outTac`/`inNew`/`outNew` are ghost totals per holder, the stake the model
  recorded going in and the stake it recorded going out. Going in is the contract's own
  measurement (`join` reverts unless the balance grew by exactly `SEAT`); going out assumes the
  token paid exactly what `transfer` was asked for, as the other models in this package do. Whether
  the ghost totals equal a token balance is not a theorem here: donations to the contract and a
  token that does not pay exactly are outside the model.

What is proved here is one step at a time: when each call succeeds and what it then leaves
(`join_succeeds_iff`, `leave_succeeds_iff`, `claim_succeeds_iff`, `announce_succeeds_iff`,
`turn_never_reverts`), that no call changes the draw of the epoch it runs in
(`every_call_keeps_the_current_draw`), what `join` and `leave` do to the next epoch's table and
to the books, and what the constructor's storage elects. What is NOT proved here: an invariant over
whole runs of calls (that the number of seats an address holds equals the number of times it
appears in the next epoch's table, that no seat holder is the zero address, that the ghost totals
balance, that `leave` never underflows), nor a link from `claim` to `SeatsStakes`.
Those are listed in `REMAINING.md`.

Every theorem below is a statement about this Lean model.
-/
namespace Tacit.SeatsContract
open Tacit.SeatsTable Tacit.SeatsElection

/-- The immutables: `SEAT` (45), `address(TAC)` (41), and `SLOT_BLOCKS`, `HOUSE_SEATS` (47-49). -/
structure Params where
  seat : Nat
  tac : Nat
  cfg : Config

/-- `EXIT_DELAY = 7 days` in seconds (TacitSeatsV2.sol:61). -/
def exitDelay : Nat := 7 * 24 * 60 * 60

/-- `2^192`: an exit record's amount is a `uint192`. -/
def u192 : Nat := 2 ^ 192

/-- `struct Leaving { uint192 amount; uint64 until; }` (86-89); `until` is `unlockAt`. -/
structure Leaving where
  amount : Nat
  unlockAt : Nat
  deriving DecidableEq, Repr

/-- `delete leaving[...]`: both fields zero. -/
def Leaving.deleted : Leaving := ⟨0, 0⟩

/-- What a call reads of the block it runs in. -/
structure Env where
  number : Nat
  time : Nat
  rand : Nat
  sender : Nat

/-- The contract's storage (lines 53-93) apart from the immutables, plus ghost totals. -/
structure State where
  board : Board
  proposed : Nat
  seatsOf : Nat → Nat
  tacSeatsOf : Nat → Nat
  leaving : Nat → Leaving
  leavingSwitched : Nat → Leaving
  inTac : Nat → Nat
  inNew : Nat → Nat
  outTac : Nat → Nat
  outNew : Nat → Nat

/-- Storage right after the constructor with HOUSE `house`: nothing written. -/
def State.init (house : Nat) : State where
  board := ⟨house, 0, Cell.zero, fun _ => Cell.zero, fun _ => 0⟩
  proposed := 0
  seatsOf := fun _ => 0
  tacSeatsOf := fun _ => 0
  leaving := fun _ => Leaving.deleted
  leavingSwitched := fun _ => Leaving.deleted
  inTac := fun _ => 0
  inNew := fun _ => 0
  outTac := fun _ => 0
  outNew := fun _ => 0

/-- The storage `join()` leaves (lines 144-149) when it does not revert: the caller takes seat
`_countAt(epoch() + 1)` for the next epoch, `seatsOf` and, for a seat staked in TAC, `tacSeatsOf`
grow by one, and the stake is booked in. `tok` is what `stakeToken()` answered. -/
def State.joinEffect (p : Params) (env : Env) (tok : Nat) (s : State) : State :=
  let E := p.cfg.epochOf env.number
  let i := s.board.countAt (E + 1)
  { s with
    board := { s.board with
      seat := setSeat E s.board.seat i env.sender
      count := s.board.count.set E (i + 1) }
    seatsOf := upd s.seatsOf env.sender (s.seatsOf env.sender + 1)
    tacSeatsOf :=
      if tok = p.tac then upd s.tacSeatsOf env.sender (s.tacSeatsOf env.sender + 1)
      else s.tacSeatsOf
    inTac :=
      if tok = p.tac then upd s.inTac env.sender (s.inTac env.sender + p.seat) else s.inTac
    inNew :=
      if tok = p.tac then s.inNew else upd s.inNew env.sender (s.inNew env.sender + p.seat) }

/-- `join()` (139-151). `tok` is what `stakeToken()` answered; `accepted` is the verdict of
`_call(transferFrom)`; `before` and `after` are the contract's balance of that token read before
and after it. Reverts unless the transfer was accepted and the balance grew by exactly `SEAT`. -/
def State.join (p : Params) (env : Env) (tok : Nat) (accepted : Bool) (before after : Nat)
    (s : State) : Option State :=
  if accepted = true ∧ before ≤ after ∧ after - before = p.seat then
    some (s.joinEffect p env tok)
  else none

/-- The record `leave` adds to (lines 168-174): the TAC record when the caller still has a seat
staked in TAC, else the switched-token record. -/
def State.leaveRecord (env : Env) (s : State) : Leaving :=
  if s.tacSeatsOf env.sender ≠ 0 then s.leaving env.sender else s.leavingSwitched env.sender

/-- The storage `leave(i)` leaves (lines 159-177) when it does not revert: seat `i` of the next
epoch's table is replaced by the last seat (nothing to replace when it is the last), the count
falls by one, the caller has one seat fewer and the record grows by `SEAT` with its wait restarted
at `time + EXIT_DELAY`. -/
def State.leaveEffect (p : Params) (env : Env) (i : Nat) (s : State) : State :=
  let E := p.cfg.epochOf env.number
  let n := s.board.countAt (E + 1)
  let l' : Leaving := ⟨(s.leaveRecord env).amount + p.seat, env.time + exitDelay⟩
  { s with
    board := { s.board with
      seat :=
        if i ≠ n - 1 then setSeat E s.board.seat i (s.board.holderAt (n - 1) (E + 1))
        else s.board.seat
      count := s.board.count.set E (n - 1) }
    seatsOf := upd s.seatsOf env.sender (s.seatsOf env.sender - 1)
    tacSeatsOf :=
      if s.tacSeatsOf env.sender ≠ 0 then upd s.tacSeatsOf env.sender (s.tacSeatsOf env.sender - 1)
      else s.tacSeatsOf
    leaving := if s.tacSeatsOf env.sender ≠ 0 then upd s.leaving env.sender l' else s.leaving
    leavingSwitched :=
      if s.tacSeatsOf env.sender ≠ 0 then s.leavingSwitched else upd s.leavingSwitched env.sender l' }

/-- `leave(i)` (155-178). Reverts with `NotYours` unless `i` is a seat of the next epoch's table
held by the caller, on the checked subtraction of line 166 and on the `uint192` overflow of
line 175. -/
def State.leave (p : Params) (env : Env) (i : Nat) (s : State) : Option State :=
  if i < s.board.countAt (p.cfg.epochOf env.number + 1) ∧
      s.board.holderAt i (p.cfg.epochOf env.number + 1) = env.sender then
    if 1 ≤ s.seatsOf env.sender then
      if (s.leaveRecord env).amount + p.seat < u192 then some (s.leaveEffect p env i) else none
    else none
  else none

/-- `payA` of line 186: the TAC record is nonempty and due. -/
def State.payA (env : Env) (s : State) : Prop :=
  (s.leaving env.sender).amount ≠ 0 ∧ (s.leaving env.sender).unlockAt ≤ env.time

/-- `payB` of line 187: the switched-token record is nonempty and due. -/
def State.payB (env : Env) (s : State) : Prop :=
  (s.leavingSwitched env.sender).amount ≠ 0 ∧ (s.leavingSwitched env.sender).unlockAt ≤ env.time

instance (env : Env) (s : State) : Decidable (s.payA env) := by
  unfold State.payA; infer_instance

instance (env : Env) (s : State) : Decidable (s.payB env) := by
  unfold State.payB; infer_instance

/-- The storage `claim()` leaves (lines 190-199): every due record is deleted and its stake booked
out. -/
def State.claimEffect (env : Env) (s : State) : State :=
  { s with
    leaving := if s.payA env then upd s.leaving env.sender Leaving.deleted else s.leaving
    leavingSwitched :=
      if s.payB env then upd s.leavingSwitched env.sender Leaving.deleted else s.leavingSwitched
    outTac :=
      if s.payA env then upd s.outTac env.sender (s.outTac env.sender + (s.leaving env.sender).amount)
      else s.outTac
    outNew :=
      if s.payB env then
        upd s.outNew env.sender (s.outNew env.sender + (s.leavingSwitched env.sender).amount)
      else s.outNew }

/-- `claim()` (182-200): reverts with `Nothing` when both records are empty, with `TooSoon` when
no nonempty record is due, and when a transfer of a due stake is not accepted (`okA` for the TAC
record, `okB` for the switched-token record). -/
def State.claim (env : Env) (okA okB : Bool) (s : State) : Option State :=
  if (s.leaving env.sender).amount = 0 ∧ (s.leavingSwitched env.sender).amount = 0 then none
  else if ¬s.payA env ∧ ¬s.payB env then none
  else if (s.payA env ∧ okA = false) ∨ (s.payB env ∧ okB = false) then none
  else some (s.claimEffect env)

/-- `retire()` (204-208): HOUSE's standing seats leave the draw from the next epoch on. -/
def State.retire (p : Params) (env : Env) (s : State) : Option State :=
  if env.sender ≠ s.board.house ∨ s.board.gone ≠ 0 then none
  else some { s with board := { s.board with gone := p.cfg.epochOf env.number + 1 } }

/-- `proposeHouse(next)` (212-217). -/
def State.proposeHouse (env : Env) (next : Nat) (s : State) : Option State :=
  if env.sender ≠ s.board.house then none
  else if next = 0 then none
  else some { s with proposed := next }

/-- `cancelHouseProposal()` (220-225). -/
def State.cancelHouseProposal (env : Env) (s : State) : Option State :=
  if env.sender ≠ s.board.house then none
  else if s.proposed = 0 then none
  else some { s with proposed := 0 }

/-- `acceptHouse()` (229-236). -/
def State.acceptHouse (env : Env) (s : State) : Option State :=
  if env.sender ≠ s.proposed ∨ s.proposed = 0 then none
  else some { s with board := { s.board with house := env.sender }, proposed := 0 }

/-- `announce(url)` (239-242): reverts unless the caller holds a seat (from the next epoch on) or is
HOUSE; otherwise it only emits an event, so storage is unchanged. -/
def State.announce (env : Env) (s : State) : Option State :=
  if s.seatsOf env.sender = 0 ∧ env.sender ≠ s.board.house then none else some s

/-- `turn()` (245-256) up to its return value; it never reverts. -/
def State.turn (p : Params) (H1 : Nat → Nat → Nat) (env : Env) (s : State) : State :=
  { s with board := s.board.turn p.cfg H1 env.number env.rand }

/-- The calls of the contract this module models, with the outside answers each reads. -/
inductive Call where
  | join (tok : Nat) (accepted : Bool) (before after : Nat) : Call
  | leave (i : Nat) : Call
  | claim (okA okB : Bool) : Call
  | announce : Call
  | turn : Call
  | retire : Call
  | proposeHouse (next : Nat) : Call
  | cancelHouseProposal : Call
  | acceptHouse : Call

/-- Run one call on the storage; `none` is a revert. -/
def Call.run (p : Params) (H1 : Nat → Nat → Nat) (env : Env) : Call → State → Option State
  | .join tok accepted before after, s => s.join p env tok accepted before after
  | .leave i, s => s.leave p env i
  | .claim okA okB, s => s.claim env okA okB
  | .announce, s => s.announce env
  | .turn, s => some (s.turn p H1 env)
  | .retire, s => s.retire p env
  | .proposeHouse next, s => s.proposeHouse env next
  | .cancelHouseProposal, s => s.cancelHouseProposal env
  | .acceptHouse, s => s.acceptHouse env

/-! ### What each call needs and does -/

/-- `join` succeeds exactly when the transfer was accepted and the stake token's balance of the
contract grew by exactly `SEAT`; the storage then is `joinEffect`. -/
theorem join_succeeds_iff (p : Params) (env : Env) (tok : Nat) (accepted : Bool)
    (before after : Nat) (s t : State) :
    s.join p env tok accepted before after = some t ↔
      (accepted = true ∧ before ≤ after ∧ after - before = p.seat) ∧
        t = s.joinEffect p env tok := by
  unfold State.join
  by_cases h : accepted = true ∧ before ≤ after ∧ after - before = p.seat
  · rw [if_pos h]
    exact ⟨fun h2 => ⟨h, (Option.some.inj h2).symm⟩, fun h2 => by rw [h2.2]⟩
  · rw [if_neg h]
    exact ⟨fun h2 => (by cases h2), fun h2 => absurd h2.1 h⟩

/-- `leave(i)` succeeds exactly when seat `i` is in the next epoch's table and held by the caller
(`NotYours` otherwise), the caller has a seat to give up (the checked subtraction of line 166) and
the record's amount plus `SEAT` fits a `uint192` (line 175); the storage then is `leaveEffect`. -/
theorem leave_succeeds_iff (p : Params) (env : Env) (i : Nat) (s t : State) :
    s.leave p env i = some t ↔
      ((i < s.board.countAt (p.cfg.epochOf env.number + 1) ∧
          s.board.holderAt i (p.cfg.epochOf env.number + 1) = env.sender) ∧
        1 ≤ s.seatsOf env.sender ∧ (s.leaveRecord env).amount + p.seat < u192) ∧
        t = s.leaveEffect p env i := by
  unfold State.leave
  by_cases h1 : i < s.board.countAt (p.cfg.epochOf env.number + 1) ∧
      s.board.holderAt i (p.cfg.epochOf env.number + 1) = env.sender
  · rw [if_pos h1]
    by_cases h2 : 1 ≤ s.seatsOf env.sender
    · rw [if_pos h2]
      by_cases h3 : (s.leaveRecord env).amount + p.seat < u192
      · rw [if_pos h3]
        exact ⟨fun h4 => ⟨⟨h1, h2, h3⟩, (Option.some.inj h4).symm⟩, fun h4 => by rw [h4.2]⟩
      · rw [if_neg h3]
        exact ⟨fun h4 => (by cases h4), fun h4 => absurd h4.1.2.2 h3⟩
    · rw [if_neg h2]
      exact ⟨fun h4 => (by cases h4), fun h4 => absurd h4.1.2.1 h2⟩
  · rw [if_neg h1]
    exact ⟨fun h4 => (by cases h4), fun h4 => absurd h4.1.1 h1⟩

/-- `claim` succeeds exactly when some record is nonempty (else `Nothing`), a nonempty record is due
(else `TooSoon`) and every due stake is paid by an accepted transfer; the storage then is
`claimEffect`. -/
theorem claim_succeeds_iff (env : Env) (okA okB : Bool) (s t : State) :
    s.claim env okA okB = some t ↔
      (¬((s.leaving env.sender).amount = 0 ∧ (s.leavingSwitched env.sender).amount = 0) ∧
        ¬(¬s.payA env ∧ ¬s.payB env) ∧ ¬((s.payA env ∧ okA = false) ∨ (s.payB env ∧ okB = false))) ∧
        t = s.claimEffect env := by
  unfold State.claim
  by_cases h1 : (s.leaving env.sender).amount = 0 ∧ (s.leavingSwitched env.sender).amount = 0
  · rw [if_pos h1]
    exact ⟨fun h4 => (by cases h4), fun h4 => absurd h1 h4.1.1⟩
  · rw [if_neg h1]
    by_cases h2 : ¬s.payA env ∧ ¬s.payB env
    · rw [if_pos h2]
      exact ⟨fun h4 => (by cases h4), fun h4 => absurd h2 h4.1.2.1⟩
    · rw [if_neg h2]
      by_cases h3 : (s.payA env ∧ okA = false) ∨ (s.payB env ∧ okB = false)
      · rw [if_pos h3]
        exact ⟨fun h4 => (by cases h4), fun h4 => absurd h3 h4.1.2.2⟩
      · rw [if_neg h3]
        exact ⟨fun h4 => ⟨⟨h1, h2, h3⟩, (Option.some.inj h4).symm⟩, fun h4 => by rw [h4.2]⟩

/-- `announce` succeeds exactly for a caller that holds a seat (from the next epoch on) or is HOUSE,
and then it changes nothing in storage: the url only goes into an event. -/
theorem announce_succeeds_iff (env : Env) (s t : State) :
    s.announce env = some t ↔
      (s.seatsOf env.sender ≠ 0 ∨ env.sender = s.board.house) ∧ t = s := by
  unfold State.announce
  by_cases h : s.seatsOf env.sender = 0 ∧ env.sender ≠ s.board.house
  · rw [if_pos h]
    refine ⟨fun h2 => (by cases h2), fun h2 => ?_⟩
    rcases h2.1 with h3 | h3
    · exact absurd h.1 h3
    · exact absurd h3 h.2
  · rw [if_neg h]
    constructor
    · intro h2
      refine ⟨?_, (Option.some.inj h2).symm⟩
      by_cases h3 : s.seatsOf env.sender = 0
      · exact Or.inr (Classical.not_not.mp fun h4 => h ⟨h3, h4⟩)
      · exact Or.inl h3
    · intro h2
      rw [h2.2]

/-- `turn` never reverts. -/
theorem turn_never_reverts (p : Params) (H1 : Nat → Nat → Nat) (env : Env) (s : State) :
    Call.run p H1 env Call.turn s = some (s.turn p H1 env) := rfl

/-- What `turn` does and what it returns do not depend on who calls it: the leader every caller
sees is the same (the caller is not an argument of `turn`, of `leaderAt` or of the draw). -/
theorem turn_ignores_the_caller (p : Params) (H1 : Nat → Nat → Nat) (env : Env) (x : Nat)
    (s : State) : s.turn p H1 { env with sender := x } = s.turn p H1 env := rfl

/-! ### The draw of the current epoch is fixed by the call -/

/-- Two boards give the same draw in epoch `e`: HOUSE's standing seats, the number of TAC seats and
the holder of every seat are the same. -/
def SameDraw (c : Config) (bd bd' : Board) (e : Nat) : Prop :=
  houseAt c bd.gone e = houseAt c bd'.gone e ∧ bd.countAt e = bd'.countAt e ∧
    ∀ j, bd.holderAt j e = bd'.holderAt j e

theorem SameDraw.refl (c : Config) (bd : Board) (e : Nat) : SameDraw c bd bd e :=
  ⟨rfl, rfl, fun _ => rfl⟩

theorem SameDraw.trans {c : Config} {bd bd' bd'' : Board} {e : Nat} (h : SameDraw c bd bd' e)
    (h' : SameDraw c bd' bd'' e) : SameDraw c bd bd'' e :=
  ⟨h.1.trans h'.1, h.2.1.trans h'.2.1, fun j => (h.2.2 j).trans (h'.2.2 j)⟩

/-- A `join` in epoch `E` changes nothing of epoch `E`'s draw: the new seat counts from `E + 1`. -/
theorem join_keeps_the_current_draw (p : Params) (env : Env) (tok : Nat) (s : State) :
    SameDraw p.cfg s.board (s.joinEffect p env tok).board (p.cfg.epochOf env.number) := by
  refine ⟨rfl, ?_, fun j => ?_⟩
  · simp [State.joinEffect, Board.countAt, set_read_current]
  · simp [State.joinEffect, Board.holderAt, holderAt_setSeat_current]

/-- A `leave` in epoch `E` changes nothing of epoch `E`'s draw: the leaver can still be drawn in
epoch `E`, and is out of the draw from `E + 1`. -/
theorem leave_keeps_the_current_draw (p : Params) (env : Env) (i : Nat) (s : State) :
    SameDraw p.cfg s.board (s.leaveEffect p env i).board (p.cfg.epochOf env.number) := by
  refine ⟨rfl, ?_, fun j => ?_⟩
  · simp [State.leaveEffect, Board.countAt, set_read_current]
  · by_cases hi : i ≠ s.board.countAt (p.cfg.epochOf env.number + 1) - 1
    · simp [State.leaveEffect, Board.holderAt, hi, holderAt_setSeat_current]
    · simp [State.leaveEffect, Board.holderAt, hi]

/-- `retire` in epoch `E` leaves epoch `E`'s draw alone: HOUSE's standing seats leave from `E + 1`. -/
theorem retire_keeps_the_current_draw_of_the_house (p : Params) (env : Env) (s t : State)
    (h : s.retire p env = some t) :
    SameDraw p.cfg s.board t.board (p.cfg.epochOf env.number) := by
  unfold State.retire at h
  by_cases hc : env.sender ≠ s.board.house ∨ s.board.gone ≠ 0
  · rw [if_pos hc] at h
    cases h
  · rw [if_neg hc] at h
    have hg : s.board.gone = 0 := by
      by_cases h0 : s.board.gone = 0
      · exact h0
      · exact absurd (Or.inr h0) hc
    have h' := Option.some.inj h
    subst h'
    refine ⟨?_, rfl, fun j => rfl⟩
    simp only [hg]
    exact (retire_keeps_the_current_draw p.cfg _).symm

private theorem turn_keeps_every_epochs_draw (c : Config) (H1 : Nat → Nat → Nat) (bd : Board)
    (b rand e : Nat) : SameDraw c bd (bd.turn c H1 b rand) e := by
  obtain ⟨_, hg, hc, hs⟩ := turn_writes_only_a_seed c H1 bd b rand
  exact ⟨by rw [hg], by simp only [Board.countAt, hc], fun j => by simp only [Board.holderAt, hs]⟩

/-- No successful call changes the draw of the epoch it runs in: HOUSE's standing seats, the
number of TAC seats and the holder of every seat of that epoch are what they were before the call. -/
theorem every_call_keeps_the_current_draw (p : Params) (H1 : Nat → Nat → Nat) (env : Env)
    (c : Call) (s t : State) (h : c.run p H1 env s = some t) :
    SameDraw p.cfg s.board t.board (p.cfg.epochOf env.number) := by
  cases c with
  | join tok accepted before after =>
    have h' : s.join p env tok accepted before after = some t := h
    obtain ⟨_, rfl⟩ := (join_succeeds_iff p env tok accepted before after s t).1 h'
    exact join_keeps_the_current_draw p env tok s
  | leave i =>
    have h' : s.leave p env i = some t := h
    obtain ⟨_, rfl⟩ := (leave_succeeds_iff p env i s t).1 h'
    exact leave_keeps_the_current_draw p env i s
  | claim okA okB =>
    have h' : s.claim env okA okB = some t := h
    obtain ⟨_, rfl⟩ := (claim_succeeds_iff env okA okB s t).1 h'
    exact SameDraw.refl _ _ _
  | announce =>
    have h' : s.announce env = some t := h
    obtain ⟨_, rfl⟩ := (announce_succeeds_iff env s t).1 h'
    exact SameDraw.refl _ _ _
  | turn =>
    have h' : some (s.turn p H1 env) = some t := h
    have h'' := Option.some.inj h'
    subst h''
    exact turn_keeps_every_epochs_draw p.cfg H1 s.board env.number env.rand _
  | retire =>
    have h' : s.retire p env = some t := h
    exact retire_keeps_the_current_draw_of_the_house p env s t h'
  | proposeHouse next =>
    have h' : s.proposeHouse env next = some t := h
    unfold State.proposeHouse at h'
    by_cases c1 : env.sender ≠ s.board.house
    · rw [if_pos c1] at h'
      cases h'
    · rw [if_neg c1] at h'
      by_cases c2 : next = 0
      · rw [if_pos c2] at h'
        cases h'
      · rw [if_neg c2] at h'
        have h'' := Option.some.inj h'
        subst h''
        exact SameDraw.refl _ _ _
  | cancelHouseProposal =>
    have h' : s.cancelHouseProposal env = some t := h
    unfold State.cancelHouseProposal at h'
    by_cases c1 : env.sender ≠ s.board.house
    · rw [if_pos c1] at h'
      cases h'
    · rw [if_neg c1] at h'
      by_cases c2 : s.proposed = 0
      · rw [if_pos c2] at h'
        cases h'
      · rw [if_neg c2] at h'
        have h'' := Option.some.inj h'
        subst h''
        exact SameDraw.refl _ _ _
  | acceptHouse =>
    have h' : s.acceptHouse env = some t := h
    unfold State.acceptHouse at h'
    by_cases c1 : env.sender ≠ s.proposed ∨ s.proposed = 0
    · rw [if_pos c1] at h'
      cases h'
    · rw [if_neg c1] at h'
      have h'' := Option.some.inj h'
      subst h''
      exact ⟨rfl, rfl, fun _ => rfl⟩

/-! ### What `join` and `leave` do to the next epoch's table and to the books -/

/-- A successful `join` in epoch `E` appends the caller as the last seat of epoch `E + 1`'s table:
the count grows by one, the new seat is the caller's and every earlier seat keeps its holder. -/
theorem join_appends_the_next_seat (p : Params) (env : Env) (tok : Nat) (s : State) :
    (s.joinEffect p env tok).board.countAt (p.cfg.epochOf env.number + 1) =
        s.board.countAt (p.cfg.epochOf env.number + 1) + 1 ∧
      (s.joinEffect p env tok).board.holderAt (s.board.countAt (p.cfg.epochOf env.number + 1))
        (p.cfg.epochOf env.number + 1) = env.sender ∧
      (∀ j, j < s.board.countAt (p.cfg.epochOf env.number + 1) →
        (s.joinEffect p env tok).board.holderAt j (p.cfg.epochOf env.number + 1) =
          s.board.holderAt j (p.cfg.epochOf env.number + 1)) := by
  refine ⟨?_, ?_, fun j hj => ?_⟩
  · simp only [State.joinEffect, Board.countAt]
    exact set_read_next _ _ _ _ (Nat.le_refl _)
  · simp only [State.joinEffect, Board.holderAt]
    exact holderAt_setSeat_next _ _ _ _ _ (Nat.le_refl _)
  · simp only [State.joinEffect, Board.holderAt]
    exact holderAt_setSeat_other _ _ _ _ _ _ (by omega)

/-- A successful `leave(i)` in epoch `E` fills the gap at seat `i` of epoch `E + 1`'s table with
the last seat and shrinks the table by one: the count falls by one, seat `i` (when it is not the
last) now belongs to whoever held the last seat, and every other seat keeps its holder. -/
theorem leave_moves_the_last_seat_into_the_gap (p : Params) (env : Env) (i : Nat) (s : State) :
    (s.leaveEffect p env i).board.countAt (p.cfg.epochOf env.number + 1) =
        s.board.countAt (p.cfg.epochOf env.number + 1) - 1 ∧
      (i ≠ s.board.countAt (p.cfg.epochOf env.number + 1) - 1 →
        (s.leaveEffect p env i).board.holderAt i (p.cfg.epochOf env.number + 1) =
          s.board.holderAt (s.board.countAt (p.cfg.epochOf env.number + 1) - 1)
            (p.cfg.epochOf env.number + 1)) ∧
      (∀ j, j ≠ i → (s.leaveEffect p env i).board.holderAt j (p.cfg.epochOf env.number + 1) =
        s.board.holderAt j (p.cfg.epochOf env.number + 1)) := by
  refine ⟨?_, fun hi => ?_, fun j hj => ?_⟩
  · simp only [State.leaveEffect, Board.countAt]
    exact set_read_next _ _ _ _ (Nat.le_refl _)
  · simp only [State.leaveEffect, Board.holderAt, if_pos hi]
    exact holderAt_setSeat_next _ _ _ _ _ (Nat.le_refl _)
  · by_cases hi : i ≠ s.board.countAt (p.cfg.epochOf env.number + 1) - 1
    · simp only [State.leaveEffect, Board.holderAt, if_pos hi]
      exact holderAt_setSeat_other _ _ _ _ _ _ hj
    · simp only [State.leaveEffect, Board.holderAt, if_neg hi]

/-- A successful `join` books the stake in as one `SEAT` of the token `stakeToken()` answered: for
TAC, `inTac` and `tacSeatsOf` of the caller grow; for any other token, `inNew` grows; the caller's
`seatsOf` grows by one either way. -/
theorem join_books_the_stake_in (p : Params) (env : Env) (tok : Nat) (s : State) :
    (s.joinEffect p env tok).seatsOf env.sender = s.seatsOf env.sender + 1 ∧
      (tok = p.tac →
        (s.joinEffect p env tok).inTac env.sender = s.inTac env.sender + p.seat ∧
          (s.joinEffect p env tok).tacSeatsOf env.sender = s.tacSeatsOf env.sender + 1 ∧
          (s.joinEffect p env tok).inNew env.sender = s.inNew env.sender) ∧
      (tok ≠ p.tac →
        (s.joinEffect p env tok).inNew env.sender = s.inNew env.sender + p.seat ∧
          (s.joinEffect p env tok).inTac env.sender = s.inTac env.sender ∧
          (s.joinEffect p env tok).tacSeatsOf env.sender = s.tacSeatsOf env.sender) := by
  refine ⟨?_, fun h => ?_, fun h => ?_⟩
  · simp [State.joinEffect]
  · simp [State.joinEffect, h]
  · simp [State.joinEffect, h]

/-- A successful `leave` gives one seat back and restarts the wait: the caller has one seat fewer
and the record that grew (the TAC record while the caller still has a TAC seat, else the
switched-token record) holds `SEAT` more, unlocking at `time + EXIT_DELAY`; the other record is
untouched. -/
theorem leave_restarts_the_wait (p : Params) (env : Env) (i : Nat) (s : State) :
    (s.leaveEffect p env i).seatsOf env.sender = s.seatsOf env.sender - 1 ∧
      (s.tacSeatsOf env.sender ≠ 0 →
        (s.leaveEffect p env i).leaving env.sender =
            ⟨(s.leaving env.sender).amount + p.seat, env.time + exitDelay⟩ ∧
          (s.leaveEffect p env i).leavingSwitched env.sender = s.leavingSwitched env.sender) ∧
      (s.tacSeatsOf env.sender = 0 →
        (s.leaveEffect p env i).leavingSwitched env.sender =
            ⟨(s.leavingSwitched env.sender).amount + p.seat, env.time + exitDelay⟩ ∧
          (s.leaveEffect p env i).leaving env.sender = s.leaving env.sender) := by
  refine ⟨?_, fun h => ?_, fun h => ?_⟩
  · simp [State.leaveEffect]
  · simp [State.leaveEffect, State.leaveRecord, h]
  · simp [State.leaveEffect, State.leaveRecord, h]

/-- Right after the constructor nothing is drawn yet: HOUSE leads every slot of every epoch while
it has seats (`HOUSE_SEATS` is not zero), and no one leads when it has none. -/
theorem init_house_leads_every_slot (c : Config) (H : Nat → Nat → Nat) (house b : Nat) :
    leaderAt c H (State.init house).board b = if c.houseSeats ≠ 0 then house else 0 := by
  rw [leaderAt_eq_leaderOf, leaderOf_unseeded c H _ _ _ rfl]
  simp [houseAt, State.init]

/-! ### The house calls are steps of `HouseTransfer` -/

/-- The part of the storage `HouseTransfer` models: `house`, `proposedHouse`, `houseGoneFrom`. -/
def State.houseView (s : State) : Tacit.HouseTransfer.State :=
  ⟨s.board.house, s.proposed, s.board.gone⟩

/-- In the model, each successful house call (`retire`, `proposeHouse`, `cancelHouseProposal`,
`acceptHouse`) takes the storage to a storage whose house view is the `HouseTransfer` step of the
same name from the house view of the storage before. So every fact `HouseTransfer` proves about
all histories (the house is never the zero address, a retirement is permanent, `house` only ever
changes through an accepted proposal) holds of the house view of any history of this module's calls. -/
theorem house_calls_are_house_transfer_steps (p : Params) (env : Env) (s t : State) :
    (s.retire p env = some t →
      Tacit.HouseTransfer.Step s.houseView .retire t.houseView) ∧
    (∀ next, s.proposeHouse env next = some t →
      Tacit.HouseTransfer.Step s.houseView (.propose next) t.houseView) ∧
    (s.cancelHouseProposal env = some t →
      Tacit.HouseTransfer.Step s.houseView .cancel t.houseView) ∧
    (s.acceptHouse env = some t →
      Tacit.HouseTransfer.Step s.houseView (.accept s.houseView.proposed) t.houseView) := by
  refine ⟨fun h => ?_, fun next h => ?_, fun h => ?_, fun h => ?_⟩
  · unfold State.retire at h
    by_cases c : env.sender ≠ s.board.house ∨ s.board.gone ≠ 0
    · rw [if_pos c] at h
      cases h
    · rw [if_neg c] at h
      have hg : s.board.gone = 0 := by
        by_cases h0 : s.board.gone = 0
        · exact h0
        · exact absurd (Or.inr h0) c
      have h' := Option.some.inj h
      subst h'
      exact Tacit.HouseTransfer.Step.retire s.houseView hg (p.cfg.epochOf env.number + 1)
  · unfold State.proposeHouse at h
    by_cases c1 : env.sender ≠ s.board.house
    · rw [if_pos c1] at h
      cases h
    · rw [if_neg c1] at h
      by_cases c2 : next = 0
      · rw [if_pos c2] at h
        cases h
      · rw [if_neg c2] at h
        have h' := Option.some.inj h
        subst h'
        exact Tacit.HouseTransfer.Step.propose s.houseView next c2
  · unfold State.cancelHouseProposal at h
    by_cases c1 : env.sender ≠ s.board.house
    · rw [if_pos c1] at h
      cases h
    · rw [if_neg c1] at h
      by_cases c2 : s.proposed = 0
      · rw [if_pos c2] at h
        cases h
      · rw [if_neg c2] at h
        have h' := Option.some.inj h
        subst h'
        exact Tacit.HouseTransfer.Step.cancel s.houseView c2
  · unfold State.acceptHouse at h
    by_cases c : env.sender ≠ s.proposed ∨ s.proposed = 0
    · rw [if_pos c] at h
      cases h
    · rw [if_neg c] at h
      have hs : env.sender = s.proposed := by
        by_cases h0 : env.sender = s.proposed
        · exact h0
        · exact absurd (Or.inl h0) c
      have hp : s.proposed ≠ 0 := fun h0 => c (Or.inr h0)
      have h' := Option.some.inj h
      subst h'
      rw [hs]
      exact Tacit.HouseTransfer.Step.accept s.houseView hp

end Tacit.SeatsContract
