/-!
# Seats `claim`: records deleted before either stake is paid

Source-directed projection of `TacitSeatsV2.claim` (TacitSeatsV2.sol:184-203) at the 225f01baf
core. `claim` has no reentrancy guard; what keeps a token that calls back while it pays from
being paid twice is the order of writes. The two records (`leaving`, `leavingSwitched`) are
read once into memory, then every record that pays is deleted, and only then is a stake sent,
each from the amount read at the start. The order before 225f01baf deleted the second
record only after the first stake was sent, so a callback during the first payment could
claim the second record, and the outer call then paid it again from its stale copy
(`claimOld_can_overpay`).

Model: a token callback may re-enter `claim` once on the store as it then stands. This is
the whole of the claim logic; the transfer itself is not modeled and a callback can do
nothing else. `due` is `block.timestamp >= until`, fixed inside one transaction.
-/
namespace Tacit.SeatsClaim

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

/-- What one claim is entitled to pay from a store: the due stakes, once each. -/
def entitled (st : Store) : Nat := st.a.paid + st.b.paid

/-- A claim with no re-entry: pays and deletes every due record. -/
def plain (st : Store) : Nat × Store :=
  (entitled st, ⟨if st.a.pays = true then gone else st.a, if st.b.pays = true then gone else st.b⟩)

/-- What a paid token's callback does: nothing, or a nested `claim` on the store as it stands. -/
def hook (reenter : Bool) (st : Store) : Nat × Store :=
  if reenter = true then plain st else (0, st)

/-- 225f01baf: delete both paying records, then pay A, then pay B from the stale amounts. -/
def claimNew (reenter : Bool) (st : Store) : Nat :=
  let st1 : Store := ⟨if st.a.pays = true then gone else st.a, if st.b.pays = true then gone else st.b⟩
  let r1 := if st.a.pays = true then hook reenter st1 else (0, st1)
  let r2 := if st.b.pays = true then hook reenter r1.2 else (0, r1.2)
  (if st.a.pays = true then st.a.amount + r1.1 else 0) +
    (if st.b.pays = true then st.b.amount + r2.1 else 0)

/-- Before 225f01baf: delete A, pay A, then delete B, pay B. -/
def claimOld (reenter : Bool) (st : Store) : Nat :=
  let st1 : Store := ⟨if st.a.pays = true then gone else st.a, st.b⟩
  let r1 := if st.a.pays = true then hook reenter st1 else (0, st1)
  let st3 : Store := ⟨r1.2.a, if st.b.pays = true then gone else r1.2.b⟩
  let r2 := if st.b.pays = true then hook reenter st3 else (0, st3)
  (if st.a.pays = true then st.a.amount + r1.1 else 0) +
    (if st.b.pays = true then st.b.amount + r2.1 else 0)

theorem gone_never_pays : gone.pays = false := by
  simp [gone, Stake.pays]

/-- With every record deleted before any payment, a callback that claims again finds nothing
due: the whole claim, re-entry included, pays exactly the stakes it was entitled to. -/
theorem claimNew_pays_exactly_entitled (reenter : Bool) (st : Store) :
    claimNew reenter st = entitled st := by
  obtain ⟨⟨aa, ad⟩, ⟨ba, bd⟩⟩ := st
  cases reenter <;> cases ad <;> cases bd <;> by_cases ha : aa = 0 <;> by_cases hb : ba = 0 <;>
    simp [claimNew, hook, plain, entitled, Stake.paid, Stake.pays, gone, ha, hb]

/-- The pre-225f01baf order could pay a stake twice: both records due, a callback during the
first payment claims the second, and the outer call pays it again from its stale copy. -/
theorem claimOld_can_overpay : ∃ st : Store, entitled st < claimOld true st :=
  ⟨⟨⟨1, true⟩, ⟨1, true⟩⟩, by decide⟩

/-- The same store under the new order pays what it should. -/
theorem claimNew_same_store_exact :
    claimNew true ⟨⟨1, true⟩, ⟨1, true⟩⟩ = 2 := by decide

end Tacit.SeatsClaim
