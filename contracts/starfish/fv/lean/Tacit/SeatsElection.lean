import Std
import Tacit.SeatsTable

/-!
# Seats: who leads a slot (`leaderAt`), the seed (`turn`) and the read-only views

Hand transcription of the leader election of `TacitSeatsV2.sol` at the beta commit pinned in
`source-lock.json` (`58afa1ea8`): `turn` (245-256), `leader` (259-261), `leaderAt` (265-273),
`seedAt` (276-278), `epoch` (281-283), `seats` (286-288), `draw` (291-293), `seatAt` (296-298),
`_houseAt` (305-307), `_drawAt` (309-311) and, through `SeatsTable`, `_holderAt` and `_countAt`.

What the model reads and what it takes as a parameter.
* `Board` is the part of the contract's storage these functions read: `house`, `houseGoneFrom`
  (`gone`), the seat count cell, the seat table and `seedOf`. Seat numbers, epochs, slots and
  seeds are natural numbers (a `bytes32` seed is its 256-bit value; zero is "not kept").
* The two hashes are parameters, never computed: `H s slot` stands for
  `uint256(keccak256(abi.encode(s, slot)))` of line 271, and `H1 rand e` for
  `keccak256(abi.encode(block.prevrandao, e))` of line 252. The only property any theorem uses is
  that each is a function of its inputs. `block.prevrandao` is the parameter `rand`.
  Nothing here says that either hash is unpredictable, uniform or collision free, and nothing says
  that the beacon chain's randomness is: the entropy source is outside the model.
* The `uint64` casts of the cells are in `SeatsTable`; `epoch()` is `b / (SLOT_BLOCKS * 16)` for
  the block number `b` the call runs in.

The counting theorems at the end (`drawn_leader_count`, `house_cannot_be_every_outcome`, ...) count
draw indices `i` in `[0, n)`; they say how many indices elect each address. If the hash word
reduced modulo `n` were uniform, an address would lead that fraction of slots; that conditional is
the whole of what they say about fairness, and it is a statement about this model.
-/
namespace Tacit.SeatsElection
open Tacit.SeatsTable

/-- `EPOCH_SLOTS` (TacitSeatsV2.sol:59). -/
def epochSlots : Nat := 16

/-- `SEED_BLOCKS` (TacitSeatsV2.sol:66): the seed is kept in the epoch's blocks 1 to this. -/
def seedBlocks : Nat := 4

/-- The immutables `leaderAt` reads: `SLOT_BLOCKS` (47) and `HOUSE_SEATS` (49). -/
structure Config where
  slotBlocks : Nat
  houseSeats : Nat

/-- `SLOT_BLOCKS * EPOCH_SLOTS`, the length of an epoch in blocks. -/
def Config.epochLen (c : Config) : Nat := c.slotBlocks * epochSlots

/-- `epoch()` (281-283) in a block numbered `b`; also `e` of line 266. -/
def Config.epochOf (c : Config) (b : Nat) : Nat := b / c.epochLen

/-- The slot number hashed on line 271: `b / SLOT_BLOCKS`. -/
def Config.slotOf (c : Config) (b : Nat) : Nat := b / c.slotBlocks

/-- The storage `leaderAt`, `turn` and the views read. -/
structure Board where
  house : Nat
  gone : Nat
  count : Cell
  seat : Table
  seed : Nat → Nat

/-- `_houseAt(e)` (305-307): HOUSE's standing seats in epoch `e`; `gone` is `houseGoneFrom`. -/
def houseAt (c : Config) (gone e : Nat) : Nat :=
  if gone ≠ 0 ∧ gone ≤ e then 0 else c.houseSeats

/-- `_countAt(e)` (313-315): the TAC seats of epoch `e`. -/
def Board.countAt (bd : Board) (e : Nat) : Nat := bd.count.read e

/-- `_holderAt(j, e)` (300-303). -/
def Board.holderAt (bd : Board) (j e : Nat) : Nat := SeatsTable.holderAt bd.seat j e

/-- `seedAt(e)` (276-278): the seed kept for epoch `e`, zero if none. -/
def Board.seedAt (bd : Board) (e : Nat) : Nat := bd.seed e

/-- `_drawAt(e)` (309-311): HOUSE's standing seats plus the TAC seats of epoch `e`. -/
def Board.drawAt (c : Config) (bd : Board) (e : Nat) : Nat := houseAt c bd.gone e + bd.countAt e

/-- `leaderAt(b)` (265-273), line for line, with the hash `H` as a parameter: the epoch `e`, HOUSE's
standing seats `h`, the number of seats drawn from `n`, the seed `s`; with no seat or no seed HOUSE
leads (zero once it has retired); otherwise the index `i` picks HOUSE's seats first, then the TAC
seats. -/
def leaderAt (c : Config) (H : Nat → Nat → Nat) (bd : Board) (b : Nat) : Nat :=
  let e := b / (c.slotBlocks * epochSlots)
  let h := houseAt c bd.gone e
  let n := h + bd.countAt e
  let s := bd.seedAt e
  if n = 0 ∨ s = 0 then (if h ≠ 0 then bd.house else 0)
  else
    let i := H s (b / c.slotBlocks) % n
    if i < h then bd.house else bd.holderAt (i - h) e

/-- `leader()` (259-261): `leaderAt(block.number)`. -/
def leader (c : Config) (H : Nat → Nat → Nat) (bd : Board) (number : Nat) : Nat :=
  leaderAt c H bd number

/-- Who a slot is drawn for before the address is looked up: HOUSE, the TAC seat with this index,
or no one (address zero: anyone may land). -/
inductive Role where
  | house : Role
  | seat (j : Nat) : Role
  | anyone : Role
  deriving DecidableEq, Repr

/-- The address a role stands for in epoch `e`. -/
def Role.name (bd : Board) (e : Nat) : Role → Nat
  | .house => bd.house
  | .seat j => bd.holderAt j e
  | .anyone => 0

/-- `leaderAt` for epoch `e` and slot number `slot`, locals inlined (`n` is `_drawAt(e)`). -/
def leaderOf (c : Config) (H : Nat → Nat → Nat) (bd : Board) (e slot : Nat) : Nat :=
  if bd.drawAt c e = 0 ∨ bd.seedAt e = 0 then (if houseAt c bd.gone e ≠ 0 then bd.house else 0)
  else if H (bd.seedAt e) slot % bd.drawAt c e < houseAt c bd.gone e then bd.house
  else bd.holderAt (H (bd.seedAt e) slot % bd.drawAt c e - houseAt c bd.gone e) e

/-- The role `leaderOf` names, without looking up an address. -/
def roleOf (c : Config) (H : Nat → Nat → Nat) (bd : Board) (e slot : Nat) : Role :=
  if bd.drawAt c e = 0 ∨ bd.seedAt e = 0 then (if houseAt c bd.gone e ≠ 0 then Role.house else Role.anyone)
  else if H (bd.seedAt e) slot % bd.drawAt c e < houseAt c bd.gone e then Role.house
  else Role.seat (H (bd.seedAt e) slot % bd.drawAt c e - houseAt c bd.gone e)

/-- `seats()` (286-288) in a block numbered `number`. -/
def Config.seats (c : Config) (bd : Board) (number : Nat) : Nat := bd.countAt (c.epochOf number)

/-- `draw()` (291-293) in a block numbered `number`. -/
def Config.draw (c : Config) (bd : Board) (number : Nat) : Nat := bd.drawAt c (c.epochOf number)

/-- `seatAt(i, next)` (296-298) in a block numbered `number`. -/
def Config.seatAt (c : Config) (bd : Board) (number i : Nat) (next : Bool) : Nat :=
  bd.holderAt i (c.epochOf number + if next then 1 else 0)

/-- Lines 252-253: `keccak256(abi.encode(block.prevrandao, e))`, with zero replaced by one. -/
def keepSeed (H1 : Nat → Nat → Nat) (rand e : Nat) : Nat :=
  if H1 rand e = 0 then 1 else H1 rand e

/-- The block's offset in its epoch, as line 250 computes it: `block.number - e * SLOT_BLOCKS *
EPOCH_SLOTS`. -/
def Config.offset (c : Config) (b : Nat) : Nat := b - c.epochOf b * c.slotBlocks * epochSlots

/-- `turn()` (245-256) up to its return value: in the epoch's blocks 1 to `SEED_BLOCKS`, with a
nonempty draw and no seed yet, the seed of the current epoch is kept; nothing else is written.
`b` is `block.number` and `rand` is `block.prevrandao`. -/
def Board.turn (c : Config) (H1 : Nat → Nat → Nat) (bd : Board) (b rand : Nat) : Board :=
  if bd.seedAt (c.epochOf b) = 0 ∧ bd.drawAt c (c.epochOf b) ≠ 0 ∧ c.offset b ≠ 0 ∧
      c.offset b ≤ seedBlocks then
    { bd with seed := upd bd.seed (c.epochOf b) (keepSeed H1 rand (c.epochOf b)) }
  else bd

/-- What `turn()` returns: `leader()` after the seed was kept. -/
def turnResult (c : Config) (H H1 : Nat → Nat → Nat) (bd : Board) (b rand : Nat) : Nat :=
  leader c H (bd.turn c H1 b rand) b

/-! ### Epoch and slot arithmetic -/

/-- Every slot lies in one epoch: the slot number over `EPOCH_SLOTS` is the epoch number. -/
theorem slot_epoch (c : Config) (b : Nat) : c.slotOf b / epochSlots = c.epochOf b := by
  simp [Config.slotOf, Config.epochOf, Config.epochLen, Nat.div_div_eq_div_mul]

/-- Two blocks of the same slot are in the same epoch. -/
theorem same_slot_same_epoch (c : Config) {b b' : Nat} (h : c.slotOf b = c.slotOf b') :
    c.epochOf b = c.epochOf b' := by
  rw [← slot_epoch, ← slot_epoch, h]

/-- An epoch is exactly sixteen slots: the slots of epoch `e` are the numbers `16 e` to `16 e + 15`. -/
theorem sixteen_slots_per_epoch (c : Config) (b : Nat) :
    epochSlots * c.epochOf b ≤ c.slotOf b ∧ c.slotOf b < epochSlots * c.epochOf b + epochSlots := by
  have h := slot_epoch c b
  unfold epochSlots at *
  omega

/-- Later blocks are never in an earlier epoch. -/
theorem epochOf_mono (c : Config) {b b' : Nat} (h : b ≤ b') : c.epochOf b ≤ c.epochOf b' := by
  unfold Config.epochOf
  by_cases hk : c.epochLen = 0
  · simp [hk]
  · have hpos : 0 < c.epochLen := Nat.pos_of_ne_zero hk
    exact (Nat.le_div_iff_mul_le hpos).2 (Nat.le_trans (Nat.div_mul_le_self b _) h)

private theorem epoch_start_eq (c : Config) (b : Nat) :
    c.epochOf b * c.slotBlocks * epochSlots = c.epochLen * (b / c.epochLen) := by
  unfold Config.epochOf Config.epochLen
  generalize b / (c.slotBlocks * epochSlots) = q
  simp [Nat.mul_comm, Nat.mul_assoc, Nat.mul_left_comm]

/-- Line 250's `block.number - e * SLOT_BLOCKS * EPOCH_SLOTS` is the block's position in its
epoch, `block.number mod (SLOT_BLOCKS * EPOCH_SLOTS)`. -/
theorem offset_eq_mod (c : Config) (b : Nat) : c.offset b = b % c.epochLen := by
  unfold Config.offset
  rw [epoch_start_eq]
  exact Nat.mod_eq_sub_mul_div.symm

/-- The subtraction of line 250 cannot underflow: the epoch starts at or before the block. -/
theorem epoch_start_le_block (c : Config) (b : Nat) : c.epochOf b * c.slotBlocks * epochSlots ≤ b := by
  rw [epoch_start_eq]
  exact Nat.mul_div_le b _

/-- A block's offset is below the epoch's length (when the epoch is not empty). -/
theorem offset_lt (c : Config) (b : Nat) (h : 0 < c.epochLen) : c.offset b < c.epochLen := by
  rw [offset_eq_mod]
  exact Nat.mod_lt _ h

/-! ### HOUSE's standing seats -/

/-- HOUSE never holds more standing seats than `HOUSE_SEATS`. -/
theorem houseAt_le (c : Config) (gone e : Nat) : houseAt c gone e ≤ c.houseSeats := by
  unfold houseAt
  split <;> omega

/-- While HOUSE has not retired it holds all `HOUSE_SEATS` standing seats, in every epoch. -/
theorem houseAt_standing (c : Config) (e : Nat) : houseAt c 0 e = c.houseSeats := by
  simp [houseAt]

/-- From the epoch a retirement counts from, HOUSE holds no standing seat. -/
theorem houseAt_gone (c : Config) (gone e : Nat) (h0 : gone ≠ 0) (h : gone ≤ e) :
    houseAt c gone e = 0 := by
  simp [houseAt, h0, h]

/-- A retirement is for good: once out of the draw in an epoch, HOUSE is out in every later epoch. -/
theorem houseAt_stays_out (c : Config) (gone e e' : Nat) (h0 : gone ≠ 0) (h : gone ≤ e)
    (he : e ≤ e') : houseAt c gone e' = 0 :=
  houseAt_gone c gone e' h0 (Nat.le_trans h he)

/-- `retire` in epoch `E` sets `houseGoneFrom = E + 1`: the draw of epoch `E` keeps HOUSE's seats. -/
theorem retire_keeps_the_current_draw (c : Config) (E : Nat) :
    houseAt c (E + 1) E = houseAt c 0 E := by
  unfold houseAt
  repeat' split
  all_goals first | rfl | omega

/-- `retire` in epoch `E` takes HOUSE's standing seats out of the draw from epoch `E + 1` on. -/
theorem retire_takes_the_house_out_from_next (c : Config) (E e : Nat) (h : E + 1 ≤ e) :
    houseAt c (E + 1) e = 0 :=
  houseAt_gone c (E + 1) e (by omega) h

/-- The draw never has more than `HOUSE_SEATS` seats beyond the TAC seats. -/
theorem drawAt_le (c : Config) (bd : Board) (e : Nat) :
    bd.drawAt c e ≤ c.houseSeats + bd.countAt e := by
  unfold Board.drawAt
  have := houseAt_le c bd.gone e
  omega

/-- `draw()` is HOUSE's standing seats plus `seats()`. -/
theorem draw_eq_house_plus_seats (c : Config) (bd : Board) (number : Nat) :
    c.draw bd number = houseAt c bd.gone (c.epochOf number) + c.seats bd number := rfl

/-! ### The cases of `leaderAt` -/

/-- `leaderAt` read in the shape the proofs use. -/
theorem leaderAt_eq_leaderOf (c : Config) (H : Nat → Nat → Nat) (bd : Board) (b : Nat) :
    leaderAt c H bd b = leaderOf c H bd (c.epochOf b) (c.slotOf b) := rfl

/-- `leaderAt` is the address of the role `roleOf` draws. -/
theorem leaderOf_eq_name_of_roleOf (c : Config) (H : Nat → Nat → Nat) (bd : Board) (e slot : Nat) :
    leaderOf c H bd e slot = (roleOf c H bd e slot).name bd e := by
  unfold leaderOf roleOf
  split
  · split <;> rfl
  · split <;> rfl

/-- `leaderAt` has exactly four outcomes. Nothing to draw from or no seed: HOUSE, or zero once it
has retired. Otherwise the index `H s slot mod n` picks HOUSE if it is below HOUSE's seats, else
the TAC seat numbered `index - HOUSE's seats`. -/
theorem leaderAt_four_outcomes (c : Config) (H : Nat → Nat → Nat) (bd : Board) (e slot : Nat) :
    ((bd.drawAt c e = 0 ∨ bd.seedAt e = 0) ∧ houseAt c bd.gone e ≠ 0 ∧
        leaderOf c H bd e slot = bd.house) ∨
    ((bd.drawAt c e = 0 ∨ bd.seedAt e = 0) ∧ houseAt c bd.gone e = 0 ∧
        leaderOf c H bd e slot = 0) ∨
    (¬(bd.drawAt c e = 0 ∨ bd.seedAt e = 0) ∧
        H (bd.seedAt e) slot % bd.drawAt c e < houseAt c bd.gone e ∧
        leaderOf c H bd e slot = bd.house) ∨
    (¬(bd.drawAt c e = 0 ∨ bd.seedAt e = 0) ∧
        ¬(H (bd.seedAt e) slot % bd.drawAt c e < houseAt c bd.gone e) ∧
        leaderOf c H bd e slot =
          bd.holderAt (H (bd.seedAt e) slot % bd.drawAt c e - houseAt c bd.gone e) e) := by
  unfold leaderOf
  by_cases h1 : bd.drawAt c e = 0 ∨ bd.seedAt e = 0
  · rw [if_pos h1]
    by_cases h2 : houseAt c bd.gone e ≠ 0
    · rw [if_pos h2]
      exact Or.inl ⟨h1, h2, rfl⟩
    · rw [if_neg h2]
      exact Or.inr (Or.inl ⟨h1, Classical.not_not.mp h2, rfl⟩)
  · rw [if_neg h1]
    by_cases h3 : H (bd.seedAt e) slot % bd.drawAt c e < houseAt c bd.gone e
    · rw [if_pos h3]
      exact Or.inr (Or.inr (Or.inl ⟨h1, h3, rfl⟩))
    · rw [if_neg h3]
      exact Or.inr (Or.inr (Or.inr ⟨h1, h3, rfl⟩))

/-- A seat the draw names is a seat of the epoch: its index is below the number of TAC seats. -/
theorem roleOf_seat_in_range (c : Config) (H : Nat → Nat → Nat) (bd : Board) (e slot j : Nat)
    (h : roleOf c H bd e slot = Role.seat j) : j < bd.countAt e := by
  unfold roleOf at h
  by_cases h1 : bd.drawAt c e = 0 ∨ bd.seedAt e = 0
  · rw [if_pos h1] at h
    by_cases h2 : houseAt c bd.gone e ≠ 0
    · rw [if_pos h2] at h
      cases h
    · rw [if_neg h2] at h
      cases h
  · rw [if_neg h1] at h
    by_cases h3 : H (bd.seedAt e) slot % bd.drawAt c e < houseAt c bd.gone e
    · rw [if_pos h3] at h
      cases h
    · rw [if_neg h3] at h
      have hj : H (bd.seedAt e) slot % bd.drawAt c e - houseAt c bd.gone e = j :=
        Role.seat.inj h
      have hd : 0 < bd.drawAt c e := by omega
      have hlt := Nat.mod_lt (H (bd.seedAt e) slot) hd
      have hD : bd.drawAt c e = houseAt c bd.gone e + bd.countAt e := rfl
      omega

/-- The draw index is in range: `H s slot mod n` is below `n`, whenever there is something to
draw from (so the `% n` of line 271 never divides by zero). -/
theorem draw_index_in_range (c : Config) (H : Nat → Nat → Nat) (bd : Board) (e slot : Nat)
    (h : ¬(bd.drawAt c e = 0 ∨ bd.seedAt e = 0)) :
    0 < bd.drawAt c e ∧ H (bd.seedAt e) slot % bd.drawAt c e < bd.drawAt c e := by
  have hd : 0 < bd.drawAt c e := by omega
  exact ⟨hd, Nat.mod_lt _ hd⟩

/-- The leader is HOUSE, no one (zero), or the holder of a TAC seat of the epoch. -/
theorem leaderOf_is_house_nobody_or_a_seat (c : Config) (H : Nat → Nat → Nat) (bd : Board)
    (e slot : Nat) :
    leaderOf c H bd e slot = bd.house ∨ leaderOf c H bd e slot = 0 ∨
      ∃ j, j < bd.countAt e ∧ leaderOf c H bd e slot = bd.holderAt j e := by
  rw [leaderOf_eq_name_of_roleOf]
  cases hr : roleOf c H bd e slot with
  | house => exact Or.inl rfl
  | anyone => exact Or.inr (Or.inl rfl)
  | seat j => exact Or.inr (Or.inr ⟨j, roleOf_seat_in_range c H bd e slot j hr, rfl⟩)

/-- The same for `leaderAt` at a block: the leader of any block is HOUSE, no one, or the holder of
a TAC seat of that block's epoch. -/
theorem leaderAt_is_house_nobody_or_a_seat (c : Config) (H : Nat → Nat → Nat) (bd : Board)
    (b : Nat) :
    leaderAt c H bd b = bd.house ∨ leaderAt c H bd b = 0 ∨
      ∃ j, j < bd.countAt (c.epochOf b) ∧ leaderAt c H bd b = bd.holderAt j (c.epochOf b) :=
  leaderOf_is_house_nobody_or_a_seat c H bd (c.epochOf b) (c.slotOf b)

/-- No seed for the epoch: HOUSE leads every slot, or no one if it has retired. -/
theorem leaderOf_unseeded (c : Config) (H : Nat → Nat → Nat) (bd : Board) (e slot : Nat)
    (hs : bd.seedAt e = 0) :
    leaderOf c H bd e slot = if houseAt c bd.gone e ≠ 0 then bd.house else 0 := by
  unfold leaderOf
  rw [if_pos (Or.inr hs)]

/-- Nothing to draw from: no one leads. -/
theorem leaderOf_empty_draw (c : Config) (H : Nat → Nat → Nat) (bd : Board) (e slot : Nat)
    (h0 : bd.drawAt c e = 0) : leaderOf c H bd e slot = 0 := by
  have hh : houseAt c bd.gone e = 0 := by
    unfold Board.drawAt at h0
    omega
  unfold leaderOf
  rw [if_pos (Or.inl h0), hh]
  simp

/-- With no TAC seat in the epoch and HOUSE standing, HOUSE leads every slot, seed or no seed
(the contract's "with no TAC seats it leads every slot"). -/
theorem house_leads_every_slot_without_tac_seats (c : Config) (H : Nat → Nat → Nat) (bd : Board)
    (e slot : Nat) (hc : bd.countAt e = 0) (hh : houseAt c bd.gone e ≠ 0) :
    leaderOf c H bd e slot = bd.house := by
  rcases leaderAt_four_outcomes c H bd e slot with ⟨_, _, h⟩ | ⟨_, h2, _⟩ | ⟨_, _, h⟩ | ⟨h1, h3, _⟩
  · exact h
  · exact absurd h2 hh
  · exact h
  · exfalso
    have hd : 0 < bd.drawAt c e := by omega
    have hlt := Nat.mod_lt (H (bd.seedAt e) slot) hd
    have hD : bd.drawAt c e = houseAt c bd.gone e + bd.countAt e := rfl
    omega

/-- With HOUSE retired from the epoch, the leader is no one exactly when there is no TAC seat or
no seed; otherwise it is a seat holder. This holds when the house address is nonzero and every
seat of the epoch has a nonzero holder (an address that is the zero address cannot send a call). -/
theorem leaderOf_zero_iff (c : Config) (H : Nat → Nat → Nat) (bd : Board) (e slot : Nat)
    (hhouse : bd.house ≠ 0) (hseats : ∀ j, j < bd.countAt e → bd.holderAt j e ≠ 0) :
    leaderOf c H bd e slot = 0 ↔
      (houseAt c bd.gone e = 0 ∧ (bd.countAt e = 0 ∨ bd.seedAt e = 0)) := by
  have hD : bd.drawAt c e = houseAt c bd.gone e + bd.countAt e := rfl
  rcases leaderAt_four_outcomes c H bd e slot with ⟨h1, h2, h⟩ | ⟨h1, h2, h⟩ | ⟨h1, h3, h⟩ | ⟨h1, h3, h⟩
  · rw [h]; constructor
    · intro hz; exact absurd hz hhouse
    · intro hz; exact absurd hz.1 h2
  · rw [h]; constructor
    · intro _; refine ⟨h2, ?_⟩; omega
    · intro _; rfl
  · rw [h]; constructor
    · intro hz; exact absurd hz hhouse
    · intro hz; omega
  · rw [h]
    have hd : 0 < bd.drawAt c e := by omega
    have hlt := Nat.mod_lt (H (bd.seedAt e) slot) hd
    have hj : H (bd.seedAt e) slot % bd.drawAt c e - houseAt c bd.gone e < bd.countAt e := by omega
    have hne := hseats _ hj
    constructor
    · intro hz; exact absurd hz hne
    · intro hz; omega

/-- Two blocks of the same slot have the same leader: one seat leads each slot. -/
theorem leaderAt_same_slot (c : Config) (H : Nat → Nat → Nat) (bd : Board) {b b' : Nat}
    (h : c.slotOf b = c.slotOf b') : leaderAt c H bd b = leaderAt c H bd b' := by
  rw [leaderAt_eq_leaderOf, leaderAt_eq_leaderOf, same_slot_same_epoch c h, h]

/-- The draw of an epoch is read through its view only: states that agree on HOUSE's address and
standing seats, the seed, the number of TAC seats and the holders of those seats in the epoch have
the same `leaderAt` for every slot of the epoch. Nothing else in storage is read. -/
theorem leaderOf_reads_only_the_epoch_view (c : Config) (H : Nat → Nat → Nat) (bd bd' : Board)
    (e slot : Nat) (hhouse : bd.house = bd'.house)
    (hh : houseAt c bd.gone e = houseAt c bd'.gone e) (hs : bd.seedAt e = bd'.seedAt e)
    (hn : bd.countAt e = bd'.countAt e)
    (hj : ∀ j, j < bd.countAt e → bd.holderAt j e = bd'.holderAt j e) :
    leaderOf c H bd e slot = leaderOf c H bd' e slot := by
  have hd : bd.drawAt c e = bd'.drawAt c e := by
    unfold Board.drawAt
    rw [hh, hn]
  have hr : roleOf c H bd e slot = roleOf c H bd' e slot := by
    unfold roleOf
    rw [hd, hs, hh]
  rw [leaderOf_eq_name_of_roleOf, leaderOf_eq_name_of_roleOf, ← hr]
  cases hrole : roleOf c H bd e slot with
  | house => exact hhouse
  | anyone => rfl
  | seat j => exact hj j (roleOf_seat_in_range c H bd e slot j hrole)

/-- Which role is drawn does not depend on who HOUSE is: changing the address `house` leaves every
role unchanged (a handover moves no slot from HOUSE to a seat or back). -/
theorem roleOf_ignores_the_house_address (c : Config) (H : Nat → Nat → Nat) (bd : Board)
    (x e slot : Nat) : roleOf c H { bd with house := x } e slot = roleOf c H bd e slot := rfl

/-- After a handover to `x`, a slot drawn for HOUSE is led by `x`, from any epoch (no history is
kept); every other slot keeps its leader. -/
theorem leaderOf_after_a_handover (c : Config) (H : Nat → Nat → Nat) (bd : Board) (x e slot : Nat) :
    leaderOf c H { bd with house := x } e slot =
      if roleOf c H bd e slot = Role.house then x else leaderOf c H bd e slot := by
  rw [leaderOf_eq_name_of_roleOf, leaderOf_eq_name_of_roleOf, roleOf_ignores_the_house_address]
  cases hrole : roleOf c H bd e slot <;> rfl

/-! ### The seed: `turn` -/

/-- The seed that `turn` keeps is never zero (zero means "not kept"). -/
theorem keepSeed_ne_zero (H1 : Nat → Nat → Nat) (rand e : Nat) : keepSeed H1 rand e ≠ 0 := by
  unfold keepSeed
  split <;> omega

/-- `turn` writes only the seed of the current epoch: every other epoch's seed is as it was. -/
theorem turn_keeps_other_epochs_seeds (c : Config) (H1 : Nat → Nat → Nat) (bd : Board)
    (b rand e : Nat) (h : e ≠ c.epochOf b) : (bd.turn c H1 b rand).seedAt e = bd.seedAt e := by
  unfold Board.turn
  split
  · simp [Board.seedAt, upd, h]
  · rfl

/-- A seed once kept is never changed: `turn` leaves every nonzero seed as it was. -/
theorem turn_seed_write_once (c : Config) (H1 : Nat → Nat → Nat) (bd : Board) (b rand e : Nat)
    (h : bd.seedAt e ≠ 0) : (bd.turn c H1 b rand).seedAt e = bd.seedAt e := by
  by_cases he : e = c.epochOf b
  · subst he
    unfold Board.turn
    rw [if_neg (fun hc => h hc.1)]
  · exact turn_keeps_other_epochs_seeds c H1 bd b rand e he

/-- In the window and with a nonempty draw and no seed yet, `turn` keeps `keepSeed`. -/
theorem turn_keeps_the_seed_in_the_window (c : Config) (H1 : Nat → Nat → Nat) (bd : Board)
    (b rand : Nat) (hs : bd.seedAt (c.epochOf b) = 0) (hd : bd.drawAt c (c.epochOf b) ≠ 0)
    (h0 : c.offset b ≠ 0) (h4 : c.offset b ≤ seedBlocks) :
    (bd.turn c H1 b rand).seedAt (c.epochOf b) = keepSeed H1 rand (c.epochOf b) := by
  unfold Board.turn
  rw [if_pos ⟨hs, hd, h0, h4⟩]
  simp [Board.seedAt]

/-- After `turn` in the window the epoch has a seed, so a nonempty draw is never left without one
once anyone has called `turn` in blocks 1 to `SEED_BLOCKS` of its epoch. -/
theorem turn_leaves_a_seed_in_the_window (c : Config) (H1 : Nat → Nat → Nat) (bd : Board)
    (b rand : Nat) (hd : bd.drawAt c (c.epochOf b) ≠ 0) (h0 : c.offset b ≠ 0)
    (h4 : c.offset b ≤ seedBlocks) : (bd.turn c H1 b rand).seedAt (c.epochOf b) ≠ 0 := by
  by_cases hs : bd.seedAt (c.epochOf b) = 0
  · rw [turn_keeps_the_seed_in_the_window c H1 bd b rand hs hd h0 h4]
    exact keepSeed_ne_zero H1 rand _
  · rw [turn_seed_write_once c H1 bd b rand _ hs]
    exact hs

/-- A seed changes only in the current epoch, from zero, with a nonempty draw, and in the block
numbered 1 to `SEED_BLOCKS` of that epoch. -/
theorem turn_changes_a_seed_only_in_the_window (c : Config) (H1 : Nat → Nat → Nat) (bd : Board)
    (b rand e : Nat) (h : (bd.turn c H1 b rand).seedAt e ≠ bd.seedAt e) :
    e = c.epochOf b ∧ bd.seedAt e = 0 ∧ bd.drawAt c e ≠ 0 ∧
      1 ≤ b % c.epochLen ∧ b % c.epochLen ≤ seedBlocks := by
  by_cases he : e = c.epochOf b
  · subst he
    unfold Board.turn at h
    by_cases hc : bd.seedAt (c.epochOf b) = 0 ∧ bd.drawAt c (c.epochOf b) ≠ 0 ∧ c.offset b ≠ 0 ∧
        c.offset b ≤ seedBlocks
    · have hm := offset_eq_mod c b
      refine ⟨rfl, hc.1, hc.2.1, ?_, ?_⟩ <;> omega
    · rw [if_neg hc] at h
      exact absurd rfl h
  · exact absurd (turn_keeps_other_epochs_seeds c H1 bd b rand e he) h

/-- No seed is kept in an epoch's first block: its randomness is its parent's reveal, which the
parent's proposer knows while it can still take or leave seats for this epoch. -/
theorem turn_in_the_first_block_keeps_nothing (c : Config) (H1 : Nat → Nat → Nat) (bd : Board)
    (b rand : Nat) (h : b % c.epochLen = 0) : bd.turn c H1 b rand = bd := by
  have hm := offset_eq_mod c b
  unfold Board.turn
  rw [if_neg (fun hc => hc.2.2.1 (by omega))]

/-- No seed is kept after the window: from block `SEED_BLOCKS + 1` of an epoch on, `turn` writes
nothing. -/
theorem turn_after_the_window_keeps_nothing (c : Config) (H1 : Nat → Nat → Nat) (bd : Board)
    (b rand : Nat) (h : seedBlocks < b % c.epochLen) : bd.turn c H1 b rand = bd := by
  have hm := offset_eq_mod c b
  unfold Board.turn
  rw [if_neg (fun hc => by have := hc.2.2.2; omega)]

/-- `turn` with an empty draw writes nothing (the contract's "with no seat in the draw no seed is
needed"). -/
theorem turn_with_an_empty_draw_keeps_nothing (c : Config) (H1 : Nat → Nat → Nat) (bd : Board)
    (b rand : Nat) (h : bd.drawAt c (c.epochOf b) = 0) : bd.turn c H1 b rand = bd := by
  unfold Board.turn
  rw [if_neg (fun hc => hc.2.1 h)]

/-- The first call that keeps a seed fixes it: a second `turn`, in any block with any randomness,
leaves the epoch's seed as the first call set it. -/
theorem first_caller_fixes_the_seed (c : Config) (H1 : Nat → Nat → Nat) (bd : Board)
    (b rand b' rand' e : Nat) (h : (bd.turn c H1 b rand).seedAt e ≠ 0) :
    ((bd.turn c H1 b rand).turn c H1 b' rand').seedAt e = (bd.turn c H1 b rand).seedAt e :=
  turn_seed_write_once c H1 (bd.turn c H1 b rand) b' rand' e h

/-- `turn` changes nothing in storage but `seedOf`: HOUSE, its retirement, the seat count and the
seat table are as they were. -/
theorem turn_writes_only_a_seed (c : Config) (H1 : Nat → Nat → Nat) (bd : Board) (b rand : Nat) :
    (bd.turn c H1 b rand).house = bd.house ∧ (bd.turn c H1 b rand).gone = bd.gone ∧
      (bd.turn c H1 b rand).count = bd.count ∧ (bd.turn c H1 b rand).seat = bd.seat := by
  unfold Board.turn
  split <;> simp

/-- `turn` leaves the draw of every epoch as it was: HOUSE's standing seats, the number of TAC
seats and the holders, in every epoch. -/
theorem turn_leaves_every_draw_alone (c : Config) (H1 : Nat → Nat → Nat) (bd : Board) (b rand e : Nat) :
    (bd.turn c H1 b rand).drawAt c e = bd.drawAt c e ∧
      (∀ j, (bd.turn c H1 b rand).holderAt j e = bd.holderAt j e) := by
  obtain ⟨_, hg, hc, hs⟩ := turn_writes_only_a_seed c H1 bd b rand
  refine ⟨?_, fun j => ?_⟩
  · simp [Board.drawAt, Board.countAt, hg, hc]
  · simp [Board.holderAt, hs]

/-- Three places where `turn` could revert are unreachable: the subtraction of line 250 (the
epoch starts at or before the block), the `% n` of line 271 (`n` is nonzero when it is evaluated)
and the `i - h` of line 272 (`i` is not below `h` there). -/
theorem turn_has_no_revert_condition (c : Config) (H : Nat → Nat → Nat) (bd : Board) (b : Nat) :
    c.epochOf b * c.slotBlocks * epochSlots ≤ b ∧
      (¬(bd.drawAt c (c.epochOf b) = 0 ∨ bd.seedAt (c.epochOf b) = 0) →
        0 < bd.drawAt c (c.epochOf b) ∧
          H (bd.seedAt (c.epochOf b)) (c.slotOf b) % bd.drawAt c (c.epochOf b) <
            bd.drawAt c (c.epochOf b)) :=
  ⟨epoch_start_le_block c b, fun h => draw_index_in_range c H bd (c.epochOf b) (c.slotOf b) h⟩

/-! ### The views and the epoch boundary -/

/-- `seatAt(i, false)` is the holder `leaderAt` reads for the current epoch. -/
theorem seatAt_current (c : Config) (bd : Board) (number i : Nat) :
    c.seatAt bd number i false = bd.holderAt i (c.epochOf number) := rfl

/-- `seatAt(i, true)` is the holder of the next epoch's table. -/
theorem seatAt_next (c : Config) (bd : Board) (number i : Nat) :
    c.seatAt bd number i true = bd.holderAt i (c.epochOf number + 1) := rfl

/-- The next epoch's table, read ahead with `seatAt(i, true)`, is the table the next epoch reads
as its own once it starts: nothing but a call changes it. -/
theorem next_view_is_the_next_epochs_view (c : Config) (bd : Board) (number number' i : Nat)
    (h : c.epochOf number' = c.epochOf number + 1) :
    c.seatAt bd number i true = c.seatAt bd number' i false := by
  simp [Config.seatAt, h]

/-- The same for the number of seats: `seats()` of the next epoch is what the current epoch's next
view says. -/
theorem seats_next_view (c : Config) (bd : Board) (number number' : Nat)
    (h : c.epochOf number' = c.epochOf number + 1) :
    c.seats bd number' = bd.countAt (c.epochOf number + 1) := by
  simp [Config.seats, h]

/-! ### Counting the draw indices (a statement about the model) -/

/-- The leader the draw index `i` selects when `h` standing seats and the epoch's TAC seats are
drawn from, HOUSE's seats first. -/
def drawnLeader (bd : Board) (h e i : Nat) : Nat :=
  if i < h then bd.house else bd.holderAt (i - h) e

/-- How many of the draw indices `0, ..., n - 1` satisfy `p`. -/
def countIdx (n : Nat) (p : Nat → Bool) : Nat := List.countP p (List.range n)

/-- The number of TAC seats of epoch `e` below index `k` that `a` holds. -/
def seatsHeldBy (bd : Board) (e k a : Nat) : Nat :=
  countIdx k (fun j => decide (bd.holderAt j e = a))

private theorem countIdx_succ (n : Nat) (p : Nat → Bool) :
    countIdx (n + 1) p = countIdx n p + if p n = true then 1 else 0 := by
  unfold countIdx
  rw [List.range_succ, List.countP_append]
  simp [List.countP_cons]

private theorem countIdx_const (n : Nat) (b : Bool) : countIdx n (fun _ => b) = if b then n else 0 := by
  induction n with
  | zero => cases b <;> simp [countIdx]
  | succ n ih => cases b <;> simp_all [countIdx_succ]

private theorem countIdx_congr (n : Nat) (p q : Nat → Bool) (h : ∀ i, i < n → p i = q i) :
    countIdx n p = countIdx n q := by
  induction n with
  | zero => rfl
  | succ n ih =>
    rw [countIdx_succ, countIdx_succ, ih (fun i hi => h i (by omega)), h n (by omega)]

private theorem countIdx_add (h k : Nat) (p : Nat → Bool) :
    countIdx (h + k) p = countIdx h p + countIdx k (fun j => p (h + j)) := by
  induction k with
  | zero => simp [countIdx]
  | succ k ih =>
    rw [← Nat.add_assoc, countIdx_succ, ih, countIdx_succ]
    omega

/-- Counting the draw outcomes: among the `h + k` draw indices, `a` is the leader of exactly as many
as it has TAC seats among the first `k`, plus `h` more if `a` is the house address. If the hash
word reduced modulo `h + k` were uniform, `a` would lead that many parts in `h + k` of the slots. -/
theorem drawn_leader_count (bd : Board) (h e k a : Nat) :
    countIdx (h + k) (fun i => decide (drawnLeader bd h e i = a)) =
      (if bd.house = a then h else 0) + seatsHeldBy bd e k a := by
  rw [countIdx_add]
  have h1 : countIdx h (fun i => decide (drawnLeader bd h e i = a)) =
      countIdx h (fun _ => decide (bd.house = a)) :=
    countIdx_congr h _ _ (fun i hi => by simp [drawnLeader, hi])
  have h2 : countIdx k (fun j => decide (drawnLeader bd h e (h + j) = a)) = seatsHeldBy bd e k a := by
    unfold seatsHeldBy
    exact countIdx_congr k _ _ (fun j _ => by
      have hn : ¬(h + j < h) := by omega
      simp [drawnLeader, hn, Nat.add_sub_cancel_left])
  rw [h1, h2, countIdx_const]
  by_cases hb : bd.house = a <;> simp [hb]

/-- Exactly `h` of the `h + k` draw indices elect HOUSE's own seats, and `k` elect TAC seats. -/
theorem house_index_count (h k : Nat) :
    countIdx (h + k) (fun i => decide (i < h)) = h := by
  rw [countIdx_add]
  have h1 : countIdx h (fun i => decide (i < h)) = countIdx h (fun _ => true) :=
    countIdx_congr h _ _ (fun i hi => by simp [hi])
  have h2 : countIdx k (fun j => decide (h + j < h)) = countIdx k (fun _ => false) :=
    countIdx_congr k _ _ (fun j _ => by simp)
  rw [h1, h2, countIdx_const, countIdx_const]
  simp

/-- An address other than HOUSE leads at most as many draw indices as it has TAC seats, which is
below the number of indices whenever HOUSE has a standing seat: no outside holder can be drawn for
every index while HOUSE stands (one outside seat leads 1 in `HOUSE_SEATS + 1` indices). -/
theorem house_cannot_be_every_outcome (bd : Board) (h e k a : Nat) (hh : 0 < h) (ha : bd.house ≠ a) :
    countIdx (h + k) (fun i => decide (drawnLeader bd h e i = a)) < h + k := by
  rw [drawn_leader_count]
  have hle : seatsHeldBy bd e k a ≤ k := by
    unfold seatsHeldBy countIdx
    exact Nat.le_trans List.countP_le_length (by simp)
  simp [ha]
  omega

end Tacit.SeatsElection
