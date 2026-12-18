import Tacit.ForcedQueue

/-!
# Forced ETH escrow over a sequence of calls

Track the fee projection of forcedAt in wei. Positions below done are never read
again. Their passed-over fees remain in retained. Successful pushes can be
represented by withdrawals after the landing credit. The aggregate API alone
does not remember which slot was cleared, so refund callers here supply only i.
-/
namespace Tacit.ForcedEscrow
open Tacit.CurrencySolvency Tacit.EntryPoints Tacit.ForcedQueue

structure Queue where
  book : State
  done : Nat
  queued : Nat
  fee : Nat → Nat
  retained : Nat

def initial (token : Nat) : Queue := ⟨genesis token, 0, 0, fun _ => 0, 0⟩

def Balanced (q : Queue) : Prop :=
  q.done ≤ q.queued ∧ q.book.escrow =
    q.retained + (rangeFees q.fee q.done (q.queued - q.done)).sum

def write (f : Nat → Nat) (i v j : Nat) := if j = i then v else f j

def post (q : Queue) (value : Nat) : Queue :=
  {q with
    book := force q.book value, queued := q.queued + 1,
    fee := write q.fee q.queued (value / ContractRefinement.unit * ContractRefinement.unit)}

def advance (q : Queue) (skip stop : Nat) (t : State) : Queue :=
  {q with
    book := t, done := stop,
    retained := q.retained + (passedFees q.fee q.done skip).sum}

def refundAt (q : Queue) (i : Nat) : Option Queue :=
  (refundForcedCall q.book (q.fee i) (refundRecordOK q.done q.queued i (q.fee i))).map
    fun t => {q with book := t, fee := write q.fee i 0}

/-- Successful fee-changing operations and the frame for other ledger steps.
The caller validates non-accounting guards such as ownership and proof validity. -/
inductive Change (a b : Nat) : Queue → Queue → Prop
  | force (q : Queue) (value : Nat) (live : q.book.frozen = false)
      (whole : value % ContractRefinement.unit = 0)
      (fits : value / ContractRefinement.unit ≤ feeMask) : Change a b q (post q value)
  | land (q : Queue) (skip stop : Nat) (t : State) (live : q.book.frozen = false)
      (order : q.done ≤ stop) (endOK : stop ≤ q.queued) (part : skip ≤ stop - q.done)
      (paid : pushMany q.book (takenFees q.fee q.done skip stop) = some t) :
      Change a b q (advance q skip stop t)
  | refund (q r : Queue) (i : Nat) (ok : refundAt q i = some r) : Change a b q r
  | frame (q : Queue) (t : State) (e : Event) (step : Step a b q.book e t)
      (same : t.escrow = q.book.escrow) : Change a b q {q with book := t}

inductive History (a b : Nat) : Queue → Queue → Prop
  | nil (q : Queue) : History a b q q
  | cons {q r s : Queue} (first : Change a b q r) (rest : History a b r s) : History a b q s

theorem write_outside (f : Nat → Nat) (i v n : Nat) :
    ∀ start, (i < start ∨ start + n ≤ i) →
    rangeFees (write f i v) start n = rangeFees f start n := by
  induction n with
  | zero => intros; rfl
  | succ n ih =>
    intro start h
    rw [rangeFees, rangeFees, ih _ (by omega)]
    simp [write, show start ≠ i by omega]

theorem clear_sum (f : Nat → Nat) (i n : Nat) :
    ∀ start, start ≤ i → i < start + n →
    (rangeFees (write f i 0) start n).sum + f i = (rangeFees f start n).sum := by
  induction n with
  | zero => intros; omega
  | succ n ih =>
    intro start lo hi
    simp only [rangeFees, List.sum_cons]
    by_cases e : start = i
    · subst start
      rw [write_outside _ _ _ _ _ (by omega)]
      simp [write, Nat.add_comm]
    · rw [Nat.add_assoc, ih _ (by omega) (by omega)]
      simp [write, e]

variable {a b : Nat} {q r : Queue}

theorem post_balance (h : Balanced q) (v : Nat) (whole : v % ContractRefinement.unit = 0) :
    Balanced (post q v) := by
  obtain ⟨le, eq⟩ := h
  have exactFee := Nat.div_add_mod v ContractRefinement.unit
  rw [whole, Nat.add_zero, Nat.mul_comm] at exactFee
  simp only [Balanced, post, force, exactFee]
  refine ⟨by omega, ?_⟩
  rw [show q.queued + 1 - q.done = (q.queued - q.done) + 1 by omega,
      rangeFees_append, write_outside _ _ _ _ _ (by omega), sum_append_nat,
      show q.done + (q.queued - q.done) = q.queued by omega]
  simp [rangeFees, write, eq, Nat.add_assoc]

theorem landing_partition (h : Balanced q) (stop : Nat)
    (lo : q.done ≤ stop) (hi : stop ≤ q.queued) :
    q.book.escrow = q.retained + (rangeFees q.fee q.done (stop - q.done)).sum +
      (rangeFees q.fee stop (q.queued - stop)).sum := by
  rw [h.2, show q.queued - q.done = stop - q.done + (q.queued - stop) by omega,
    rangeFees_append, sum_append_nat, show q.done + (stop - q.done) = stop by omega,
    Nat.add_assoc]

theorem refund_effect {i : Nat} (ok : refundAt q i = some r) :
    q.book.frozen = true ∧ q.done ≤ i ∧ i < q.queued ∧ q.fee i ≠ 0 ∧
    r = {q with book := refundForced q.book (q.fee i), fee := write q.fee i 0} ∧
    r.book.escrow + q.fee i = q.book.escrow ∧ r.book.owed = q.book.owed + q.fee i := by
  simp only [refundAt, refundForcedCall, refundRecordOK, decide_eq_true_eq] at ok
  split at ok
  · rename_i h
    simp at ok
    subst r
    simp only [refundForced]
    exact ⟨h.1, h.2.1.1, h.2.1.2.1, h.2.1.2.2, trivial, Nat.sub_add_cancel h.2.2, trivial⟩
  · simp at ok

theorem change_balance (step : Change a b q r) (h : Balanced q) :
    Balanced r ∧ q.retained ≤ r.retained := by
  cases step with
  | force v _ whole _ => exact ⟨post_balance h v whole, Nat.le_refl _⟩
  | frame t e _ same => exact ⟨⟨h.1, same.trans h.2⟩, Nat.le_refl _⟩
  | land skip stop t _ lo hi part paid =>
    have eq := landing_partition h stop lo hi
    rw [passed_and_taken_partition _ _ _ _ part, sum_append_nat] at eq
    have debit := (pushMany_pays_the_sum _ paid).2
    simp only [Balanced, advance]
    exact ⟨⟨hi, by omega⟩, by omega⟩
  | refund r i ok =>
    obtain ⟨_, lo, hi, _, rfl, debit, _⟩ := refund_effect ok
    have sum := clear_sum q.fee i (q.queued - q.done) q.done lo (by omega)
    have eq := h.2
    simp only [Balanced] at *
    exact ⟨⟨h.1, by omega⟩, Nat.le_refl _⟩

theorem change_solvent (step : Change a b q r) (h : Solvent q.book) : Solvent r.book := by
  cases step with
  | force v live _ _ => exact step_preserves_solvency (Step.force (original := a)
      (replacement := b) q.book v live) h
  | land skip stop t live _ _ _ paid =>
    exact execution_preserves_solvency (pushMany_refines (original := a)
      (replacement := b) _ live paid).1 h
  | frame _ _ step _ => exact step_preserves_solvency step h
  | refund r i ok =>
    obtain ⟨f, _, _, _, rfl, debit, _⟩ := refund_effect ok
    exact step_preserves_solvency (Step.refundForced (original := a)
      (replacement := b) q.book (q.fee i) f (by omega)) h

theorem history_balance (hist : History a b q r) (h : Balanced q) (sol : Solvent q.book) :
    Balanced r ∧ Solvent r.book ∧ q.retained ≤ r.retained := by
  induction hist with
  | nil => exact ⟨h, sol, Nat.le_refl _⟩
  | cons step _ ih =>
    obtain ⟨bal, le⟩ := change_balance step h
    obtain ⟨b', s', le'⟩ := ih bal (change_solvent step sol)
    exact ⟨b', s', Nat.le_trans le le'⟩

theorem from_genesis (hist : History a b (initial a) q) : Balanced q ∧ Solvent q.book :=
  let h := history_balance hist ⟨Nat.le_refl _, rfl⟩ (genesis_solvent a)
  ⟨h.1, h.2.1⟩

theorem landing_covered (hist : History a b (initial a) q) (stop : Nat)
    (lo : q.done ≤ stop) (hi : stop ≤ q.queued) :
    (rangeFees q.fee q.done (stop - q.done)).sum ≤ q.book.escrow := by
  have eq := landing_partition (from_genesis hist).1 stop lo hi
  omega

theorem clear_persists (hist : History a b q r) (i : Nat)
    (f : q.book.frozen = true) (z : q.fee i = 0) : r.fee i = 0 := by
  induction hist with
  | nil => exact z
  | cons step _ ih =>
    apply ih
    · cases step with
      | force _ live _ _ | land _ _ _ live _ _ _ _ => simp [live] at f
      | frame _ _ s _ => exact frozen_step_stays_frozen f s
      | refund _ _ ok => rw [(refund_effect ok).2.2.2.2.1]; exact f
    · cases step with
      | force _ live _ _ | land _ _ _ live _ _ _ _ => simp [live] at f
      | frame _ _ _ _ => exact z
      | refund _ _ ok => rw [(refund_effect ok).2.2.2.2.1]; simp [write, z]

theorem no_second_refund {i : Nat} {s : Queue} (ok : refundAt q i = some r)
    (hist : History a b r s) : refundAt s i = none := by
  obtain ⟨f, _, _, _, rfl, _⟩ := refund_effect ok
  have z := clear_persists hist i f (by simp [write])
  simp [refundAt, refundForcedCall, refundRecordOK, z]

/-- Even after refunds of other entries, an outstanding slot is funded. -/
theorem refund_available (h : Balanced q) (i : Nat) (f : q.book.frozen = true)
    (lo : q.done ≤ i) (hi : i < q.queued) (pos : q.fee i ≠ 0) :
    ∃ t, refundAt q i = some t := by
  have eq := h.2
  have total := clear_sum q.fee i (q.queued - q.done) q.done lo (by omega)
  have funds : q.fee i ≤ q.book.escrow := by omega
  simp [refundAt, refundForcedCall, refundRecordOK, f, lo, hi, pos, funds]

/-- The original one-landing result now follows without an escrow premise. -/
theorem reachable_pass_over (hist : History a b (initial a) q)
    (skip stop : Nat) (lo : q.done ≤ stop) (hi : stop ≤ q.queued)
    (part : skip ≤ stop - q.done) {t : State}
    (paid : pushMany q.book (takenFees q.fee q.done skip stop) = some t) :
    t.owed = q.book.owed + (takenFees q.fee q.done skip stop).sum ∧
    (passedFees q.fee q.done skip).sum ≤ t.escrow :=
  passed_over_escrow_stays part (landing_covered hist stop lo hi) paid

/-- The reserve leaves room for pending deposits, credits and both parts of
the escrow. Pending deposits in the ledger are already scaled to wei. -/
theorem reserve_covered (hist : History a b (initial a) q) (pool pending : Nat)
    (scale : q.book.pending = pending * ContractRefinement.unit) :
    ContractRefinement.freezeHeld (activeCash q.book) pending q.book.owed q.book.escrow pool +
      q.book.pending + q.book.owed + q.retained +
      (rangeFees q.fee q.done (q.queued - q.done)).sum ≤ activeCash q.book := by
  obtain ⟨⟨_, eq⟩, sol⟩ := from_genesis hist
  unfold Solvent liabilities at sol
  have bound := ContractRefinement.freezeHeld_preserves_kept (activeCash q.book)
    pending q.book.owed q.book.escrow pool (by omega)
  omega

-- Pass over one fee, credit another, freeze and refund the third. The fourth
-- fee still covers a second debit numerically, but only its own index can claim it.
example :
    let u := ContractRefinement.unit
    let q := post (post (post (post (initial 0) u) (2*u)) (3*u)) (4*u)
    let t := escrowPay q.book (2*u)
    let s := advance q 1 2 {t with frozen := true}
    History 0 1 (initial 0) s ∧
    (refundAt s 0).isSome = false ∧
    (refundAt s 2).map (fun r => (r.retained, r.book.escrow, r.book.owed,
      (refundAt r 2).isSome, (refundAt r 3).isSome)) = some (u, 5*u, 5*u, false, true) := by
  refine ⟨?_, by decide⟩
  let u := ContractRefinement.unit
  let q := post (post (post (post (initial 0) u) (2*u)) (3*u)) (4*u)
  let t := escrowPay q.book (2*u)
  exact .cons (.force _ u rfl (by decide) (by decide)) <|
    .cons (.force _ (2*u) rfl (by decide) (by decide)) <|
    .cons (.force _ (3*u) rfl (by decide) (by decide)) <|
    .cons (.force _ (4*u) rfl (by decide) (by decide)) <|
    .cons (.land q 1 2 t rfl (by decide) (by decide) (by decide) (by
      rw [show takenFees q.fee q.done 1 2 = [2*u] by decide]
      rw [pushMany, if_pos (by decide)]
      rfl)) <|
    .cons (.frame _ _ _ (.freeze t rfl) rfl) (.nil _)

end Tacit.ForcedEscrow
