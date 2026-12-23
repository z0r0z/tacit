import Tacit.SettlementFreezeAssets

namespace Tacit.AtomicFreeze
open EntryPoints SettlementFreezeAssets GovernanceHelpers
open ContractRefinement (unit)

abbrev Word := Fin (2^256)
abbrev Count := Fin (2^64)

structure Roots where
  note : Word
  notes : Count
  nf : Word
  size : Count
  deriving DecidableEq

structure Pair where
  pool : Count
  shares : Count
  deriving DecidableEq

structure Image where
  roots : Roots
  pools : Coin → Pair

structure Bytes where
  size : Nat
  get : Fin size → UInt8

-- One abstract decoder and domain-separated digest on the same bytes.
structure Codec where
  digest : Bytes → Word
  decode : Bytes → Image

structure Entry where
  height : Nat
  commitment : Word
  env : Env
  valid : Valid env
  cash : Nat
  pending : Coin → Nat
  owed : Coin → Nat
  forcedEscrow : Nat
  credit : Coin → Nat → Nat
  paid : Coin → Nat → Nat
  other : Nat → Nat

structure Store where
  prior : Entry
  clocks : Clocks
  roots : Roots
  pools : Coin → Pair
  taken : Coin → Nat
  held : Coin → Nat

structure Reply where
  ok : Bool
  len : Nat
  word : Word

structure Call where
  now : Nat
  delay : Nat
  index : Nat
  bytes : Bytes
  codec : Codec
  observe : Store → Nat → Reply

structure Begun where
  height : Nat
  note : Word
  nf : Word
  deriving DecidableEq

structure Result where
  state : Store
  event : Option Begun

variable (s : Store) (c : Call)

def guards := freezeEligible s.clocks c.now c.delay c.index ∧
  c.bytes.size = 2264 ∧ c.codec.digest c.bytes = s.prior.commitment

instance : Decidable (guards s c) := by
  unfold guards freezeEligible exodusDue
  infer_instance

def imageOf := c.codec.decode c.bytes

def beginWrites : Store :=
  { s with clocks := { s.clocks with frozen := true }, roots := (imageOf c).roots }

def reported (a : Coin) := ((imageOf c).pools a).pool.val

def excessOrOld (a : Coin) :=
  if reported c a > (s.pools a).pool.val then reported c a - (s.pools a).pool.val
  else s.taken a

-- Only a positive excess replaces the old value at this key.
def prepare (a : Coin) : Store :=
  { s with taken := fun b => if b = a then excessOrOld s c a else s.taken b }

def kept (e : Entry) (a : Coin) :=
  e.pending a * unit + e.owed a + if a = .eth then e.forcedEscrow * unit else 0

def amount (e : Entry) (a : Coin) (balance : Nat) :=
  min (balance - kept e a) (reported c a * unit)

def recordHeld (a : Coin) (balance : Nat) : Store :=
  { s with held := fun b => if b = a then amount c s.prior a balance else s.held b }

def query (a : Coin) := c.observe s (address s.prior.env a)

-- Later points describe the path conditional on all earlier replies being readable.
def ethPoint := prepare (beginWrites s c) c .eth
def tacPoint := prepare (recordHeld (ethPoint s c) c .eth (ethPoint s c).prior.cash) c .tac
def tac := query (tacPoint s c) c .tac
def daiPoint := prepare (recordHeld (tacPoint s c) c .tac (tac s c).word.val) c .dai
def dai := query (daiPoint s c) c .dai
def wstPoint := prepare (recordHeld (daiPoint s c) c .dai (dai s c).word.val) c .wsteth
def wst := query (wstPoint s c) c .wsteth

def finish : Result :=
  let t := recordHeld (wstPoint s c) c .wsteth (wst s c).word.val
  ⟨{ t with pools := (imageOf c).pools }, some ⟨t.prior.height, t.roots.note, t.roots.nf⟩⟩

def revertTo : Result := ⟨s, none⟩

def readWord (r : Reply) := heldOf r.ok r.len r.word.val

def freeze : Result :=
  if guards s c then
    if readWord (tac s c) = none then revertTo s
    else if readWord (dai s c) = none then revertTo s
    else if readWord (wst s c) = none then revertTo s
    else finish s c
  else revertTo s

def readable (r : Reply) := r.ok = true ∧ 32 ≤ r.len

def passes := guards s c ∧ readable (tac s c) ∧ readable (dai s c) ∧ readable (wst s c)

theorem classification (r : Reply) : readWord r = none ↔ ¬ readable r := by
  simp [readWord, heldOf, readable]

theorem success : (freeze s c).event.isSome = true ↔ passes s c := by
  unfold freeze passes
  repeat' split
  all_goals simp_all [classification, revertTo, finish]

theorem rollback (h : ¬ passes s c) : freeze s c = revertTo s := by
  unfold freeze
  repeat' split
  all_goals simp_all [classification, passes]

theorem guard_failure
    (h : s.clocks.frozen = true ∨ ¬ exodusDue s.clocks c.now c.delay c.index ∨
      c.bytes.size ≠ 2264 ∨ c.codec.digest c.bytes ≠ s.prior.commitment) :
    freeze s c = revertTo s := by
  apply rollback
  rintro ⟨⟨⟨hf, hd⟩, hl, ha⟩, _⟩
  simp [hf, hd, hl, ha] at h

def failed (r : Reply) := r.ok = false ∨ r.len < 32

theorem reply_failure (h : failed (tac s c) ∨ failed (dai s c) ∨ failed (wst s c)) :
    freeze s c = revertTo s := by
  apply rollback
  rintro ⟨_, ⟨ht, lt⟩, ⟨hd, ld⟩, hw, lw⟩
  simp [failed, ht, hd, hw, Nat.not_lt.mpr lt, Nat.not_lt.mpr ld, Nat.not_lt.mpr lw] at h

theorem commit (h : passes s c) : freeze s c = finish s c := by
  obtain ⟨hg, ht, hd, hw⟩ := h
  simp [freeze, hg, classification, ht, hd, hw]

def observed : Coin → Nat
  | .eth => s.prior.cash
  | .tac => (tac s c).word.val
  | .dai => (dai s c).word.val
  | .wsteth => (wst s c).word.val

theorem takenField (a : Coin) : (finish s c).state.taken a = excessOrOld s c a := by cases a <;> rfl

private theorem write (a b : Coin) (x : Nat) :
    (recordHeld s c a x).held b = if b = a then amount c s.prior a x else s.held b := rfl

private theorem unchanged (a : Coin) : (prepare s c a).held = s.held := rfl

theorem heldField (a : Coin) :
    (finish s c).state.held a = amount c s.prior a (observed s c a) := by
  change (recordHeld (wstPoint s c) c .wsteth (wst s c).word.val).held a = _
  simp only [write, wstPoint, unchanged, daiPoint, tacPoint, ethPoint]
  cases a <;> simp only [observed, ↓reduceIte, reduceCtorEq] <;> rfl

theorem fields (h : passes s c) :
    (freeze s c).state.prior = s.prior ∧
    (freeze s c).state.clocks = { s.clocks with frozen := true } ∧
    (freeze s c).state.roots = (imageOf c).roots ∧
    (freeze s c).state.pools = (imageOf c).pools ∧
    (freeze s c).event = some ⟨s.prior.height, (imageOf c).roots.note, (imageOf c).roots.nf⟩ ∧
    ∀ a, (freeze s c).state.taken a = excessOrOld s c a ∧
      (freeze s c).state.held a = amount c s.prior a (observed s c a) := by
  rw [commit s c h]
  refine ⟨rfl, rfl, rfl, rfl, rfl, fun a => ?_⟩
  exact ⟨takenField s c a, heldField s c a⟩

theorem firstWord (r : Reply) (h : readable r) : readWord r = some r.word.val := by
  unfold readWord
  rw [h.1]
  exact heldOf_answers_the_first_word _ _ h.2

theorem late (hg : guards s c) (ht : readable (tac s c)) (hd : readable (dai s c))
    (h : failed (wst s c)) :
    readWord (tac s c) = some (tac s c).word.val ∧
    readWord (dai s c) = some (dai s c).word.val ∧
    readWord (wst s c) = none ∧ wstPoint s c ≠ s ∧ freeze s c = ⟨s, none⟩ := by
  refine ⟨firstWord _ ht, firstWord _ hd, heldOf_reverts_when_unread _ _ _ h,
    ?_, reply_failure s c (.inr (.inr h))⟩
  intro eq
  have hf : true = s.clocks.frozen := congrArg (fun t : Store => t.clocks.frozen) eq
  exact Bool.noConfusion (hf.trans hg.1.1)

end Tacit.AtomicFreeze
