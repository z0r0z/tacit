import Std

/-!
# Seats `claim`: what one claim pays

Source-directed projection of `TacitSeatsV2.claim` (TacitSeatsV2.sol:182-200). The two records of
an account (`leaving`, `leavingSwitched`) are read once into memory, every record that is due is
deleted, and only then is each due stake sent, from the amount read at the start. A token's
callback during a transfer finds the store as the deletions left it.

Model: a callback runs at most one further `claim` on the store as it then stands. The transfer
itself is not modeled and a callback does nothing else. `due` is `block.timestamp >= until`, fixed
inside one transaction.
-/
namespace Tacit.SeatsStakes

structure Stake where
  amount : Nat
  due : Bool
  deriving Repr, DecidableEq

/-- The two records of one account: `leaving` (`a`) and `leavingSwitched` (`b`). -/
structure Store where
  a : Stake
  b : Stake
  deriving Repr, DecidableEq

/-- `delete leaving[msg.sender]`. -/
def gone : Stake := ⟨0, false⟩

/-- `payA = a.amount != 0 && block.timestamp >= a.until`. -/
def Stake.pays (s : Stake) : Bool := decide (s.amount ≠ 0) && s.due

def Stake.paid (s : Stake) : Nat := if s.pays = true then s.amount else 0

/-- What one claim is entitled to pay from a store: the due stakes. -/
def entitled (st : Store) : Nat := st.a.paid + st.b.paid

/-- A claim whose token does nothing while it pays: deletes and pays every due record. -/
def plain (st : Store) : Nat × Store :=
  (entitled st, ⟨if st.a.pays = true then gone else st.a, if st.b.pays = true then gone else st.b⟩)

/-- What a token's callback does while a stake is sent: nothing, or one further `claim`. -/
def hook (reenter : Bool) (st : Store) : Nat × Store :=
  if reenter = true then plain st else (0, st)

/-- `claim`: delete both due records, then pay A, then pay B, each from the amount read first. -/
def claim (reenter : Bool) (st : Store) : Nat :=
  let st1 : Store := ⟨if st.a.pays = true then gone else st.a, if st.b.pays = true then gone else st.b⟩
  let r1 := if st.a.pays = true then hook reenter st1 else (0, st1)
  let r2 := if st.b.pays = true then hook reenter r1.2 else (0, r1.2)
  (if st.a.pays = true then st.a.amount + r1.1 else 0) +
    (if st.b.pays = true then st.b.amount + r2.1 else 0)

/-- A deleted record pays nothing. -/
theorem deleted_record_pays_nothing : gone.pays = false := by
  simp [gone, Stake.pays]

/-- With every due record deleted before any stake is sent, a callback finds nothing due: the whole
claim pays exactly the stakes that were due when it began, whatever the token calls back into. -/
theorem claim_pays_exactly_the_due_stakes (reenter : Bool) (st : Store) :
    claim reenter st = entitled st := by
  obtain ⟨⟨aa, ad⟩, ⟨ba, bd⟩⟩ := st
  cases reenter <;> cases ad <;> cases bd <;> by_cases ha : aa = 0 <;> by_cases hb : ba = 0 <;>
    simp [claim, hook, plain, entitled, Stake.paid, Stake.pays, gone, ha, hb]

end Tacit.SeatsStakes
