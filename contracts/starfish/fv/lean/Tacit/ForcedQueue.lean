import Tacit.EntryPoints

/-!
# Per-entry forced-queue escrow: what a landing pays and what a pass-over leaves

Source-directed projection of `TacitBlocksV2.sol` at the 225f01baf core. A landing takes
queue positions `queueDone + skip` up to `done` and pays their escrow; the `skip` positions
before them are passed over, and since 225f01baf their escrow is paid to no one: it stays in
the chain, counted in `forcedEscrow`, never distributed (a stalled round costs the entries'
poster its escrow, where paying it to the lander, who may be the poster, would price the
stall at nothing). `refundForced` only reaches positions at or after `queueDone`, so a
passed-over position is never refunded either. Fees here are in base units (the source's
`forcedFee(i)` value units times UNIT).

The aggregate `escrow` book of `CurrencySolvency` is unchanged by this: it counts every
outstanding fee, paid-over ones included, so solvency and the freeze reserve stay as proved.
What these theorems add is the per-entry statement the aggregate cannot make. `covers`
below is the model premise that the aggregate escrow holds at least the fees of every
queue position from `queueDone` on (the source maintains `forcedEscrow` as the sum of the
unpaid fees); it is not derived here.
-/
namespace Tacit.ForcedQueue
open Tacit.CurrencySolvency Tacit.EntryPoints

/-- The fees of `n` queue positions from `start`, in order. -/
def rangeFees (fee : Nat → Nat) (start : Nat) : Nat → List Nat
  | 0 => []
  | n + 1 => fee start :: rangeFees fee (start + 1) n

/-- Positions the landing takes: `for (i = queueDone + skip; i < done; ++i) escrow += forcedFee(i)`
(TacitBlocksV2.sol:1142-1146). -/
def takenFees (fee : Nat → Nat) (queueDone skip done : Nat) : List Nat :=
  rangeFees fee (queueDone + skip) (done - (queueDone + skip))

/-- Positions the landing passes over: `queueDone` up to `queueDone + skip`. -/
def passedFees (fee : Nat → Nat) (queueDone skip : Nat) : List Nat :=
  rangeFees fee queueDone skip

theorem rangeFees_append (fee : Nat → Nat) (m n : Nat) :
    ∀ a, rangeFees fee a (m + n) = rangeFees fee a m ++ rangeFees fee (a + m) n := by
  induction m with
  | zero => intro a; simp [rangeFees]
  | succ m ih =>
    intro a
    have h1 : m + 1 + n = (m + n) + 1 := by omega
    have h2 : a + 1 + m = a + (m + 1) := by omega
    rw [h1]
    simp only [rangeFees]
    rw [ih (a + 1), h2]
    rfl

/-- Every position from `queueDone` to `done` is either passed over or taken, nothing else
and nothing twice. -/
theorem passed_and_taken_partition (fee : Nat → Nat) (queueDone skip done : Nat)
    (hskip : skip ≤ done - queueDone) :
    rangeFees fee queueDone (done - queueDone) =
      passedFees fee queueDone skip ++ takenFees fee queueDone skip done := by
  have h : done - queueDone = skip + (done - (queueDone + skip)) := by omega
  rw [h, rangeFees_append]
  rfl

/-- What the landing's payee receives does not depend on the passed-over entries' fees. -/
theorem takenFees_ignores_passed_over (fee fee' : Nat → Nat) (queueDone skip done : Nat)
    (same : ∀ i, queueDone + skip ≤ i → fee i = fee' i) :
    takenFees fee queueDone skip done = takenFees fee' queueDone skip done := by
  unfold takenFees
  generalize done - (queueDone + skip) = n
  generalize hs : queueDone + skip = a at same
  clear hs
  induction n generalizing a with
  | zero => rfl
  | succ n ih =>
    simp only [rangeFees]
    rw [same a (Nat.le_refl a), ih (a + 1) (fun i hi => same i (by omega))]

/-- A landing that reads only passed-over entries takes nothing, so it pays nothing. -/
theorem pure_pass_over_pays_nothing (fee : Nat → Nat) (queueDone skip done : Nat)
    (h : done ≤ queueDone + skip) : takenFees fee queueDone skip done = [] := by
  have : done - (queueDone + skip) = 0 := by omega
  simp [takenFees, this, rangeFees]

/-- The lump the source pays out, in units of the fees summed. -/
theorem pushMany_pays_the_sum (fees : List Nat) :
    ∀ {s t : State}, pushMany s fees = some t →
      t.owed = s.owed + fees.sum ∧ t.escrow + fees.sum = s.escrow := by
  induction fees with
  | nil =>
    intro s t h
    simp only [pushMany, Option.some.injEq] at h
    cases h
    simp
  | cons fee fees ih =>
    intro s t h
    simp only [pushMany] at h
    split at h
    · rename_i hg
      obtain ⟨ho, he⟩ := ih h
      simp only [escrowPay] at ho he
      simp only [List.sum_cons]
      constructor <;> omega
    · contradiction

theorem sum_append_nat (xs ys : List Nat) : (xs ++ ys).sum = xs.sum + ys.sum := by
  induction xs with
  | nil => simp
  | cons x xs ih => simp [List.sum_cons, ih]; omega

/-- A landing that passes entries over pays the payee exactly the taken entries' fees, and
the passed-over entries' escrow stays held in the chain: after the payout the aggregate
escrow still covers every passed-over fee. -/
theorem passed_over_escrow_stays {s t : State} {fee : Nat → Nat} {queueDone skip done : Nat}
    (hskip : skip ≤ done - queueDone)
    (covers : (rangeFees fee queueDone (done - queueDone)).sum ≤ s.escrow)
    (h : pushMany s (takenFees fee queueDone skip done) = some t) :
    t.owed = s.owed + (takenFees fee queueDone skip done).sum ∧
    (passedFees fee queueDone skip).sum ≤ t.escrow := by
  obtain ⟨ho, he⟩ := pushMany_pays_the_sum _ h
  rw [passed_and_taken_partition fee queueDone skip done hskip, sum_append_nat] at covers
  exact ⟨ho, by omega⟩

/-- `refundForced(i)`'s record test (TacitBlocksV2.sol:998-1010): a position before
`queueDone`, at or past `queued`, or already without a fee is `NotPending`. -/
def refundRecordOK (queueDone queued i fee : Nat) : Bool :=
  decide (queueDone ≤ i ∧ i < queued ∧ fee ≠ 0)

/-- No position a landing has read (passed over or taken) can be refunded after the freeze:
`refundForced` refuses every position before the new `queueDone = done`. -/
theorem settled_entry_never_refundable (s : State) (fee queued i done : Nat) (hi : i < done) :
    refundForcedCall s fee (refundRecordOK done queued i fee) = none := by
  have : ¬ (done ≤ i) := by omega
  simp [refundRecordOK, refundForcedCall, this]

end Tacit.ForcedQueue
