import Std

/-!
# Seats: the two-version cell behind `seat[i]` and the seat count

Hand transcription of the seat table of `TacitSeatsV2.sol` at the beta commit pinned in
`source-lock.json` (`58afa1ea8`): `struct Seat` (lines 68-74), the count fields `count`,
`countNext`, `countNextFrom` (76-79), `_holderAt` (300-303), `_countAt` (313-315), `_setSeat`
(318-324) and `_setCount` (326-331).

The seat record and the seat count are the same device: the value in force now, the value that
replaces it from epoch `nextFrom` on, and that epoch (zero while there is none). `_holderAt` and
`_countAt` read it, `_setSeat` and `_setCount` write it with the same four lines, so the model has
one `Cell` and one pair `Cell.read` / `Cell.set`; the seat record is a cell whose `cur` is `holder`,
`nxt` is `next` and `nxtFrom` is `nextFrom`, and the count is a cell whose `cur` is `count`, `nxt`
is `countNext` and `nxtFrom` is `countNextFrom`.

Model and its limits. Natural numbers stand for the `uint64` fields and the `uint64(epoch() + 1)`
and `uint64(n)` casts: a Solidity cast truncates silently, the model does not, so the theorems
describe the contract while every epoch number and seat count stays below 2^64 (a block number
below 2^64 and fewer than 2^64 seats ever taken). `E` is the epoch of the block that makes the
call, `epoch()` in the source. Nothing here is a statement about who may call, about tokens or about
the seed; those are `SeatsElection` and `SeatsContract`. Every theorem is a statement about this
Lean model.
-/
namespace Tacit.SeatsTable

/-- One two-version cell: `cur` is the value in force now, `nxt` the value that takes its place
from epoch `nxtFrom` on (there is none while `nxtFrom = 0`). -/
structure Cell where
  cur : Nat
  nxt : Nat
  nxtFrom : Nat
  deriving DecidableEq, Repr

/-- Storage that was never written: all three fields zero. -/
def Cell.zero : Cell := ⟨0, 0, 0⟩

/-- `_holderAt(i, e)` and `_countAt(e)` (TacitSeatsV2.sol:300-303, 313-315):
`s.nextFrom != 0 && s.nextFrom <= e ? s.next : s.holder`. -/
def Cell.read (c : Cell) (e : Nat) : Nat :=
  if c.nxtFrom ≠ 0 ∧ c.nxtFrom ≤ e then c.nxt else c.cur

/-- `_setSeat(i, who)` and `_setCount(n)` (TacitSeatsV2.sol:318-324, 326-331) called in epoch `E`,
so that `next = E + 1`: a version already in force before `next` becomes the current one, then the
new value is stored to count from `next` on. -/
def Cell.set (c : Cell) (E x : Nat) : Cell :=
  { cur := if c.nxtFrom ≠ 0 ∧ c.nxtFrom < E + 1 then c.nxt else c.cur
    nxt := x
    nxtFrom := E + 1 }

/-- The value a cell will have from every epoch after its last change: the pending value if there
is one, else the current one. -/
def Cell.latest (c : Cell) : Nat := if c.nxtFrom ≠ 0 then c.nxt else c.cur

/-- A cell is `Bounded E` when no change of it counts from an epoch after `E + 1`: what holds in
epoch `E` for every cell the contract has written, since a change made in epoch `E` counts from
`E + 1`. -/
def Cell.Bounded (E : Nat) (c : Cell) : Prop := c.nxtFrom ≤ E + 1

/-- Seat storage: the cell of every seat index. -/
abbrev Table := Nat → Cell

/-- The function `f` with the value at `i` replaced by `x`. -/
def upd {α : Type} (f : Nat → α) (i : Nat) (x : α) : Nat → α :=
  fun j => if j = i then x else f j

/-- `_setSeat` on the whole seat storage: only the cell of seat `i` is written. -/
def setSeat (E : Nat) (t : Table) (i who : Nat) : Table := upd t i ((t i).set E who)

/-- `_holderAt(j, e)` on the whole seat storage. -/
def holderAt (t : Table) (j e : Nat) : Nat := (t j).read e

@[simp] theorem upd_same {α : Type} (f : Nat → α) (i : Nat) (x : α) : upd f i x i = x := by
  simp [upd]

@[simp] theorem upd_other {α : Type} (f : Nat → α) (i : Nat) (x : α) (j : Nat) (h : j ≠ i) :
    upd f i x j = f j := by
  simp [upd, h]

/-- Storage that was never written reads zero in every epoch. -/
theorem zero_read (e : Nat) : Cell.zero.read e = 0 := by
  simp [Cell.zero, Cell.read]

/-- A value written in epoch `E` is the value from epoch `E + 1` on, in every later epoch too. -/
theorem set_read_next (c : Cell) (E x e : Nat) (h : E + 1 ≤ e) : (c.set E x).read e = x := by
  simp [Cell.read, Cell.set, h]

/-- A value written in epoch `E` does not change what epoch `E` reads: a change counts from the
next epoch (the contract's "no holder can choose its turns" rests on this). -/
theorem set_read_current (c : Cell) (E x : Nat) : (c.set E x).read E = c.read E := by
  simp only [Cell.read, Cell.set]
  repeat' split
  all_goals first | rfl | omega

/-- Two writes in the same epoch: the second replaces the first and leaves no trace of it. -/
theorem set_set_same_epoch (c : Cell) (E x y : Nat) : (c.set E x).set E y = c.set E y := by
  simp [Cell.set]

/-- A write in epoch `E` leaves the cell `Bounded E`. -/
theorem set_bounded (c : Cell) (E x : Nat) : (c.set E x).Bounded E := by
  simp [Cell.Bounded, Cell.set]

/-- A bound that holds in epoch `E` holds in every later epoch. -/
theorem bounded_mono {c : Cell} {E E' : Nat} (h : c.Bounded E) (hE : E ≤ E') : c.Bounded E' := by
  unfold Cell.Bounded at h ⊢
  omega

/-- The last value written is the latest value of the cell. -/
theorem set_latest (c : Cell) (E x : Nat) : (c.set E x).latest = x := by
  simp [Cell.latest, Cell.set]

/-- Once a cell is bounded in epoch `E`, every epoch after `E` reads the cell's latest value: the
next epoch's view is final, and later epochs read it too. -/
theorem read_eq_latest_after (c : Cell) (E e : Nat) (hb : c.Bounded E) (he : E + 1 ≤ e) :
    c.read e = c.latest := by
  unfold Cell.Bounded at hb
  simp only [Cell.read, Cell.latest]
  repeat' split
  all_goals first | rfl | omega

/-- With the bound, epoch `E + 1` and every later epoch read the same value of a cell. -/
theorem read_next_eq_read_later (c : Cell) (E e : Nat) (hb : c.Bounded E) (he : E + 1 ≤ e) :
    c.read e = c.read (E + 1) := by
  rw [read_eq_latest_after c E e hb he, read_eq_latest_after c E (E + 1) hb (Nat.le_refl _)]

/-- Before its start epoch a pending version is not read: the cell reads its current value. -/
theorem read_before_start (c : Cell) (e : Nat) (h : e < c.nxtFrom) : c.read e = c.cur := by
  simp only [Cell.read]
  repeat' split
  all_goals first | rfl | omega

/-- From its start epoch on a pending version is read. -/
theorem read_from_start (c : Cell) (e : Nat) (h0 : c.nxtFrom ≠ 0) (h : c.nxtFrom ≤ e) :
    c.read e = c.nxt := by
  simp [Cell.read, h0, h]

/-- No history is kept: a write can change what a past epoch reads (here epoch 2 read 1 and reads
2 after a write in epoch 3), which is why `leaderAt` of a past block is "as the seats stand". -/
theorem set_can_rewrite_a_past_epoch :
    (Cell.mk 1 2 3).read 2 = 1 ∧ ((Cell.mk 1 2 3).set 3 9).read 2 = 2 := by
  decide

/-- Writing seat `i` leaves every other seat's cell untouched, in every epoch. -/
theorem holderAt_setSeat_other (E : Nat) (t : Table) (i who j e : Nat) (h : j ≠ i) :
    holderAt (setSeat E t i who) j e = holderAt t j e := by
  simp [holderAt, setSeat, upd, h]

/-- A holder written to seat `i` in epoch `E` holds it from epoch `E + 1` on. -/
theorem holderAt_setSeat_next (E : Nat) (t : Table) (i who e : Nat) (h : E + 1 ≤ e) :
    holderAt (setSeat E t i who) i e = who := by
  simp [holderAt, setSeat, set_read_next _ _ _ _ h]

/-- Writing a seat in epoch `E` changes no seat's holder in epoch `E`: the epoch's table is fixed
before the epoch's blocks can change anything. -/
theorem holderAt_setSeat_current (E : Nat) (t : Table) (i who j : Nat) :
    holderAt (setSeat E t i who) j E = holderAt t j E := by
  by_cases h : j = i
  · subst h
    simp [holderAt, setSeat, set_read_current]
  · exact holderAt_setSeat_other E t i who j E h

/-- A write in epoch `E` keeps every seat's cell bounded in epoch `E`. -/
theorem setSeat_bounded (E : Nat) (t : Table) (i who : Nat) (hb : ∀ j, (t j).Bounded E) (j : Nat) :
    (setSeat E t i who j).Bounded E := by
  by_cases h : j = i
  · subst h
    simpa [setSeat] using set_bounded (t j) E who
  · simpa [setSeat, upd, h] using hb j

end Tacit.SeatsTable
