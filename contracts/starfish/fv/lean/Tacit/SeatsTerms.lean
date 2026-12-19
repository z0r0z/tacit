import Std
import Tacit.SeatsElection

/-!
# Seats: the constructor's terms, `stakeToken` and the token-call checks

Hand transcription of three small pieces of `TacitSeatsV2.sol` at the beta commit pinned in
`source-lock.json` (`58afa1ea8`): the constructor (117-127), `stakeToken` (130-136), `_call`
(334-337) and the balance check of `join` (143).

The outside world is a parameter. Whether `tac` has code, what the chain answered to
`tacToken()`, what a token call returned and what the token reported as the contract's balance are
inputs a theorem is stated for; the model says what the contract does with each answer, never what a
token or the chain would answer. Reverts are `none` or a false verdict. Every theorem is a
statement about this Lean model.
-/
namespace Tacit.SeatsTerms
open Tacit.SeatsElection

/-- `type(uint192).max`. -/
def uint192Max : Nat := 2 ^ 192 - 1

/-- `MIN_SLOT_BLOCKS` (TacitSeatsV2.sol:63). -/
def minSlotBlocks : Nat := 5

/-- `MAX_SLOT_BLOCKS` (TacitSeatsV2.sol:64). -/
def maxSlotBlocks : Nat := 300

/-- The most standing seats the constructor allows HOUSE (line 124). -/
def maxHouseSeats : Nat := 1024

/-- The constructor's arguments (117), with `tacHasCode` for `address(tac).code.length != 0`. -/
structure Terms where
  tacHasCode : Bool
  seatStake : Nat
  slotBlocks : Nat
  house : Nat
  houseSeats : Nat

/-- Whether the constructor reverts with `BadTerms`: lines 118, 119 and 124, each as written. -/
def Terms.reverts (t : Terms) : Bool :=
  (!t.tacHasCode || t.seatStake == 0 || decide (t.seatStake > uint192Max / 2 ^ 32)) ||
  (decide (t.slotBlocks < minSlotBlocks) || decide (t.slotBlocks > maxSlotBlocks)) ||
  (t.house == 0 || t.houseSeats == 0 || decide (t.houseSeats > maxHouseSeats))

/-- What the constructor stores (120-126) as the election's configuration. -/
def Terms.config (t : Terms) : Config := ⟨t.slotBlocks, t.houseSeats⟩

/-- The constructor reverts exactly when one of its seven conditions fails: no code at `tac`, a zero
stake, a stake above `type(uint192).max / 2^32`, a slot length outside 5 to 300 blocks, a zero HOUSE
address, no standing seat, or more than 1024. -/
theorem constructor_reverts_iff (t : Terms) :
    t.reverts = true ↔
      (t.tacHasCode = false ∨ t.seatStake = 0 ∨ t.seatStake > uint192Max / 2 ^ 32 ∨
        t.slotBlocks < minSlotBlocks ∨ t.slotBlocks > maxSlotBlocks ∨ t.house = 0 ∨
        t.houseSeats = 0 ∨ t.houseSeats > maxHouseSeats) := by
  unfold Terms.reverts
  cases t.tacHasCode <;> simp [or_assoc]

/-- `type(uint192).max / 2^32` is `2^160 - 1`: a seat's stake is below `2^160`. -/
theorem uint192_headroom : uint192Max / 2 ^ 32 = 2 ^ 160 - 1 := by
  unfold uint192Max
  decide

/-- What a constructed seats contract is guaranteed to have: a nonzero stake below `2^160`, a slot
of 5 to 300 blocks, a nonzero HOUSE and 1 to 1024 standing seats. -/
theorem constructed_terms_are_in_range (t : Terms) (h : t.reverts = false) :
    0 < t.seatStake ∧ t.seatStake < 2 ^ 160 ∧ 5 ≤ t.slotBlocks ∧ t.slotBlocks ≤ 300 ∧
      t.house ≠ 0 ∧ 0 < t.houseSeats ∧ t.houseSeats ≤ 1024 := by
  have hc : ¬(t.tacHasCode = false ∨ t.seatStake = 0 ∨ t.seatStake > uint192Max / 2 ^ 32 ∨
        t.slotBlocks < minSlotBlocks ∨ t.slotBlocks > maxSlotBlocks ∨ t.house = 0 ∨
        t.houseSeats = 0 ∨ t.houseSeats > maxHouseSeats) := by
    intro hh
    have := (constructor_reverts_iff t).2 hh
    rw [h] at this
    exact Bool.false_ne_true this
  have hu := uint192_headroom
  unfold minSlotBlocks maxSlotBlocks maxHouseSeats at hc
  omega

/-- The epoch length of a constructed contract is 80 to 4800 blocks, so `epoch()`'s division is by
a nonzero number and an epoch is long enough to hold the seed window (blocks 1 to `SEED_BLOCKS`). -/
theorem epoch_length_in_range (t : Terms) (h : t.reverts = false) :
    80 ≤ t.config.epochLen ∧ t.config.epochLen ≤ 4800 ∧ seedBlocks < t.config.epochLen := by
  obtain ⟨_, _, h5, h300, _⟩ := constructed_terms_are_in_range t h
  unfold Terms.config Config.epochLen epochSlots seedBlocks
  simp only
  omega

/-- A stake that passes the constructor leaves room for `2^32` seats in the `uint192` field that
holds the stake of seats left and not yet claimed. -/
theorem stake_fits_the_exit_record (t : Terms) (h : t.reverts = false) :
    2 ^ 32 * t.seatStake ≤ uint192Max := by
  obtain ⟨_, _, _, _, _, _, _⟩ := constructed_terms_are_in_range t h
  have hc : ¬(t.seatStake > uint192Max / 2 ^ 32) := by
    intro hh
    have := (constructor_reverts_iff t).2 (Or.inr (Or.inr (Or.inl hh)))
    rw [h] at this
    exact Bool.false_ne_true this
  have h2 : t.seatStake * 2 ^ 32 ≤ uint192Max :=
    (Nat.le_div_iff_mul_le (by decide : 0 < 2 ^ 32)).1 (Nat.not_lt.mp hc)
  rw [Nat.mul_comm]
  exact h2

/-! ### `stakeToken` -/

/-- What the chain answered to `CHAIN.staticcall(tacToken())`: no code at `CHAIN` (so no call is
made), a failed call or an answer under 32 bytes, or the first word of the answer. -/
inductive ChainAnswer where
  | noCode : ChainAnswer
  | failed : ChainAnswer
  | word (w : Nat) : ChainAnswer

/-- `stakeToken()` (130-136): TAC when `CHAIN` has no code, a revert (`none`) when the call fails or
returns under 32 bytes, else the answer decoded as an address (a word of 160 bits or more is not an
address and `abi.decode` reverts). -/
def stakeToken (tac : Nat) : ChainAnswer → Option Nat
  | .noCode => some tac
  | .failed => none
  | .word w => if w < 2 ^ 160 then some w else none

/-- With no chain (or none deployed yet) a seat's stake is TAC. -/
theorem stakeToken_without_a_chain (tac : Nat) : stakeToken tac .noCode = some tac := rfl

/-- With a chain, a seat joined now is staked in the token the chain answers. -/
theorem stakeToken_follows_the_chain (tac w : Nat) (h : w < 2 ^ 160) :
    stakeToken tac (.word w) = some w := by
  simp [stakeToken, h]

/-- A chain whose call fails (or answers under 32 bytes, or with something that is not an address)
leaves `stakeToken` reverting: no seat is joined and no stake is paid out against a wrong token. -/
theorem stakeToken_reverts_on_a_bad_answer (tac : Nat) :
    stakeToken tac .failed = none ∧ ∀ w, 2 ^ 160 ≤ w → stakeToken tac (.word w) = none := by
  refine ⟨rfl, fun w hw => ?_⟩
  simp [stakeToken, Nat.not_lt.mpr hw]

/-- Every token `stakeToken` returns is an address when `tac` is one. -/
theorem stakeToken_is_an_address (tac : Nat) (htac : tac < 2 ^ 160) (a : ChainAnswer) (t : Nat)
    (h : stakeToken tac a = some t) : t < 2 ^ 160 := by
  cases a with
  | noCode => simp [stakeToken] at h; omega
  | failed => simp [stakeToken] at h
  | word w =>
    simp [stakeToken] at h
    omega

/-! ### `_call` and the balance check of `join` -/

/-- What a token call returned: nothing, a first word of 32 bytes or more, or between 1 and 31
bytes. -/
inductive Returned where
  | nothing : Returned
  | word (w : Nat) : Returned
  | short : Returned

/-- `_call` (334-337) does not revert: the call succeeded and returned nothing or `true`. A false
word reverts with `TransferFailed`; a short answer or a word other than 0 or 1 makes `abi.decode`
revert. -/
def callAccepted (ok : Bool) (r : Returned) : Bool :=
  ok && (match r with
    | .nothing => true
    | .word w => w == 1
    | .short => false)

/-- A call that succeeded and returned nothing is accepted (tokens such as old USDT return nothing). -/
theorem call_accepts_nothing : callAccepted true .nothing = true := rfl

/-- A call that succeeded and returned `true` is accepted. -/
theorem call_accepts_true : callAccepted true (.word 1) = true := rfl

/-- A failed call is never accepted, whatever it returned. -/
theorem call_rejects_a_failed_call (r : Returned) : callAccepted false r = false := by
  simp [callAccepted]

/-- A call that returned `false` (word 0), another word, or a short answer is rejected. -/
theorem call_rejects_false_and_malformed_answers :
    callAccepted true (.word 0) = false ∧ (∀ w, 2 ≤ w → callAccepted true (.word w) = false) ∧
      callAccepted true .short = false := by
  refine ⟨rfl, fun w hw => ?_, rfl⟩
  simp [callAccepted]
  omega

/-- The check of line 143: `balanceOf(this) - before` must be exactly `SEAT`. A balance that grew
by more or by less, or that fell (the subtraction underflows and reverts), is rejected. -/
def receivedExactly (seat before after : Nat) : Bool := decide (before ≤ after) && decide (after - before = seat)

/-- `join` takes a seat only when the stake token's balance of the contract rose by exactly `SEAT`:
a fee-on-transfer token, a token that sends more, or a balance that fell all revert. -/
theorem join_requires_an_exact_stake (seat before after : Nat) :
    receivedExactly seat before after = true ↔ after = before + seat := by
  unfold receivedExactly
  simp only [Bool.and_eq_true, decide_eq_true_eq]
  omega

end Tacit.SeatsTerms
