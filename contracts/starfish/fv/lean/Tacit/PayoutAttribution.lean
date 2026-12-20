import Tacit.RecipientPayouts

/-! Typed landing projection. Source amounts are value units, including queue fees.
Only the recipient ledger interface and recipient obligations use base units. -/
namespace Tacit.PayoutAttribution
open Tacit.RecipientPayouts Tacit.EntryPoints Tacit.CurrencySolvency Tacit.ForcedQueue

inductive Asset where
  | eth
  | token (id : Nat)
  deriving DecidableEq

def base (n : Nat) := n * Tacit.ContractRefinement.unit

structure Exit where
  asset : Asset
  out : Nat
  to : Recipient

structure Migration where
  successor : Recipient
  asset : Asset
  out : Nat

structure Pending where
  asset : Asset
  funded : Nat
  refund : Recipient

-- An authenticated key identifies the complete deposit and refund pair.
-- The pending lookup here is enriched with the authenticated record fields.
structure Deposit (pending : Nat → Option Pending) where
  key : Nat
  record : Pending
  namedRefund : Recipient
  taken : Nat
  found : pending key = some record
  matchesRefund : namedRefund = record.refund
  nonzero : namedRefund ≠ 0
  covered : taken ≤ record.funded

structure Landing where
  exits : List Exit
  pending : Nat → Option Pending
  deposits : List (Deposit pending)
  distinct : (deposits.map Deposit.key).Nodup
  migrations : List Migration
  fee : Nat → Nat
  queueDone : Nat
  skip : Nat
  done : Nat
  ordered : queueDone + skip ≤ done
  payee : Recipient -- zero means lander
  lander : Recipient

def exits (l : Landing) (a : Asset) := l.exits.filter (·.asset == a)
def deposits (l : Landing) (a : Asset) := l.deposits.filter (·.record.asset == a)
def migrations (l : Landing) (a : Asset) := l.migrations.filter (·.asset == a)

def inputs (l : Landing) (a : Asset) : List LandInput :=
  (deposits l a).map fun d => ⟨base d.record.funded, base d.taken⟩
def outputs (l : Landing) (a : Asset) := (exits l a).map (fun e => base e.out)
def totals (l : Landing) (a : Asset) := (migrations l a).map (fun m => base m.out)
def fees (l : Landing) (a : Asset) :=
  if a = .eth then takenFees (fun i => base (l.fee i)) l.queueDone l.skip l.done else []

structure Payment where
  to : Recipient
  amount : Nat
  deriving DecidableEq

-- Unwritten refund and escrow words are zero. Non-ETH also gets the
-- neutral trailing placeholder required by the projected schedule.
def stash (to : Recipient) (n : Nat) : Payment :=
  ⟨if n = 0 then 0 else to, base n⟩

def escrow (l : Landing) (a : Asset) :=
  if a = .eth then (takenFees l.fee l.queueDone l.skip l.done).sum else 0

def payments (l : Landing) (a : Asset) : List Payment :=
  (exits l a).map (fun e => ⟨e.to, base e.out⟩) ++
  (deposits l a).map (fun d => stash d.namedRefund (d.record.funded - d.taken)) ++
  (migrations l a).map (fun m => ⟨m.successor, base m.out⟩) ++
  [stash (if l.payee = 0 then l.lander else l.payee) (escrow l a)]

structure Outcome where
  dead : Bool
  ok : Bool

-- Indexed within the asset projection, counting even inert positions.
def attach (o : Nat → Outcome) : Nat → List Payment → List Slot
  | _, [] => []
  | i, p :: ps => ⟨p.to, (o i).dead, (o i).ok, p.amount⟩ :: attach o (i+1) ps

def slots (l : Landing) (a : Asset) (o : Nat → Outcome) := attach o 0 (payments l a)

theorem amounts (o : Nat → Outcome) (i : Nat) (ps : List Payment) :
    (attach o i ps).map Slot.amount = ps.map Payment.amount := by
  induction ps generalizing i with
  | nil => rfl
  | cons p ps ih => simp [attach, ih]

theorem scaleFees (f : Nat → Nat) (i n : Nat) :
    base (rangeFees f i n).sum = (rangeFees (fun j => base (f j)) i n).sum := by
  induction n generalizing i with
  | zero => simp [rangeFees, base]
  | succ n ih =>
    simp only [rangeFees, List.sum_cons]
    rw [← ih]
    exact Nat.add_mul _ _ _

theorem ordered_amounts (l : Landing) (a : Asset) (o : Nat → Outcome) :
    (slots l a o).map Slot.amount = schedule (inputs l a) (outputs l a) (totals l a) (fees l a) := by
  have eq : base (escrow l a) = (fees l a).sum := by
    unfold escrow fees takenFees
    split
    · exact scaleFees _ _ _
    · rfl
  simp [slots, amounts, payments, stash, schedule, inputs, outputs, totals,
    Function.comp_def, eq, show ∀ n m, base (n-m) = base n - base m from
      fun _ _ => Nat.sub_mul _ _ _]

-- Independently sum source records, using stored refund ownership and
-- the fee range in value units. No reference to slots, pushes or schedule.
def obligation (l : Landing) (a : Asset) (r : Recipient) :=
  (l.exits.map (fun e => if e.asset = a then
    (if r = e.to then base e.out else 0) else 0)).sum +
  (l.deposits.map (fun d => if d.record.asset = a then
    (if r = d.record.refund then base (d.record.funded - d.taken) else 0) else 0)).sum +
  (l.migrations.map (fun m => if m.asset = a then
    (if r = m.successor then base m.out else 0) else 0)).sum +
  (if a = .eth ∧ r = (if l.payee = 0 then l.lander else l.payee) then
    base (rangeFees l.fee (l.queueDone + l.skip) (l.done - (l.queueDone + l.skip))).sum else 0)

theorem select_sum {α : Type} (xs : List α) (asset : α → Asset)
    (a : Asset) (f : α → Nat) :
    ((xs.filter (fun x => asset x == a)).map f).sum =
      (xs.map (fun x => if asset x = a then f x else 0)).sum := by
  induction xs with
  | nil => rfl
  | cons x xs ih => by_cases h : asset x = a <;> simp [List.filter_cons, h, ih]

private def due (r : Recipient) (p : Payment) := if r = p.to then p.amount else 0

theorem requested_attach (r : Recipient) (o : Nat → Outcome) (i : Nat) (ps : List Payment) :
    requested r ((attach o i ps).map Slot.push) = (ps.map (due r)).sum := by
  induction ps generalizing i with
  | nil => rfl
  | cons p ps ih => simp [attach, requested, ih, Slot.push, due]

theorem due_append (r : Recipient) (xs ys : List Payment) :
    ((xs ++ ys).map (due r)).sum = (xs.map (due r)).sum + (ys.map (due r)).sum := by
  induction xs with
  | nil => simp
  | cons p ps ih =>
    rw [List.cons_append, List.map_cons, List.sum_cons, ih, List.map_cons, List.sum_cons,
      Nat.add_assoc]

theorem due_stash (r to n : Nat) :
    due r (stash to n) = if r = to then base n else 0 := by
  by_cases z : n = 0 <;> simp [due, stash, z, base]

theorem attributed (l : Landing) (a : Asset) (o : Nat → Outcome) (r : Recipient) :
    requested r ((slots l a o).map Slot.push) = obligation l a r := by
  unfold slots payments
  rw [requested_attach, due_append, due_append, due_append]
  simp only [List.map_map, Function.comp_def, List.map_cons, List.map_nil, List.sum_cons,
    List.sum_nil, Nat.add_zero, due_stash, Deposit.matchesRefund]
  unfold exits deposits migrations obligation
  rw [select_sum, select_sum, select_sum]
  by_cases h : a = .eth <;> simp [due, escrow, takenFees, h, base]

theorem history (l : Landing) (a : Asset) (o : Nat → Outcome) (u : Books) (r : Recipient) :
    let v := run u ((slots l a o).map Slot.push)
    v.paid r + v.credit r = u.paid r + u.credit r + obligation l a r := by
  dsimp only
  rw [recipient_history, attributed]

theorem landing (l : Landing) (a : Asset) (o : Nat → Outcome)
    {s t : State} {cap pool : Nat} {guards : Bool}
    (h : landPaidCall s cap pool (inputs l a) (outputs l a) (totals l a) (fees l a) guards = some t)
    (sol : Solvent s) (u : Books) (start : Agrees s u) :
    let ps := slots l a o
    let b := run u (ps.map Slot.push)
    cost (ps.map Slot.push) + u.total ≤ u.cash ∧
    (∀ r, b.paid r + b.credit r = u.paid r + u.credit r + obligation l a r) ∧
    ∃ v, landPushedCall s cap pool (inputs l a) (outputs l a) (totals l a) (fees l a)
        (pushed ps) guards = some v ∧ Solvent v ∧ Agrees v b := by
  obtain ⟨budget, result⟩ := scheduled_landing h sol _ (ordered_amounts l a o) u start
  exact ⟨budget, history l a o u, result⟩


open Tacit.RecipientPayouts

private def pending : Nat → Option Pending
  | 7 => some ⟨.eth, 9, 22⟩
  | 8 => some ⟨.eth, 5, 11⟩
  | 9 => some ⟨.token 2, 9, 33⟩
  | _ => none

private def mixed : Landing where
  exits := [⟨.eth, 1, 11⟩, ⟨.token 2, 4, 33⟩, ⟨.eth, 1, 22⟩]
  pending := pending
  deposits := [
    ⟨7, ⟨.eth, 9, 22⟩, 22, 6, rfl, rfl, by decide, by decide⟩,
    ⟨8, ⟨.eth, 5, 11⟩, 11, 5, rfl, rfl, by decide, by decide⟩,
    ⟨9, ⟨.token 2, 9, 33⟩, 33, 7, rfl, rfl, by decide, by decide⟩]
  distinct := by decide
  migrations := [⟨11, .eth, 7⟩, ⟨44, .token 2, 8⟩]
  fee := fun i => if i = 1 then 99 else i
  queueDone := 1
  skip := 1
  done := 4
  ordered := by decide
  payee := 22
  lander := 55

theorem projection :
    payments mixed .eth = [⟨11, 10000000000⟩, ⟨22, base 1⟩, ⟨22, base 3⟩,
      ⟨0, 0⟩, ⟨11, base 7⟩, ⟨22, base 5⟩] ∧
    payments mixed (.token 2) = [⟨33, base 4⟩, ⟨33, base 2⟩, ⟨44, base 8⟩, ⟨0, 0⟩] ∧
    fees mixed .eth = [base 2, base 3] ∧ fees mixed (.token 2) = [] ∧
    obligation mixed .eth 22 = base 9 ∧ obligation mixed .eth 11 = base 8 ∧
    obligation mixed .eth 55 = 0 ∧
    (payments { mixed with payee := 0 } .eth).getLast? = some ⟨55, base 5⟩ := by decide

private def initial : Books := ⟨base 100, 0, fun _ => 0, fun _ => 0⟩

theorem outcomes :
    let ps := slots mixed .eth (fun i => ⟨i == 2, i != 0⟩)
    let b := run initial (ps.map Slot.push)
    pushed ps = [base 1, base 7, base 5] ∧ b.credit 11 = base 1 ∧
    b.credit 22 = base 3 ∧ b.paid 11 = base 7 ∧ b.paid 22 = base 6 := by decide

private def single : Landing :=
  { mixed with
    exits := [⟨.eth, 1, 11⟩]
    deposits := []
    distinct := by decide
    migrations := []
    done := 2
    ordered := by decide }

-- An amount-only premise admits the substituted address. Attribution rejects it.
theorem substitution :
    let ps := slots single .eth (fun _ => ⟨false, false⟩)
    let qs : List Slot := [⟨22, false, false, 10000000000⟩, ⟨0, false, false, 0⟩]
    let ns := schedule (inputs single .eth) (outputs single .eth) (totals single .eth) (fees single .eth)
    let b := run initial (ps.map Slot.push)
    let c := run initial (qs.map Slot.push)
    ps.map Slot.amount = ns ∧ qs.map Slot.amount = ns ∧ pushed ps = [] ∧ pushed qs = [] ∧
    b.total = 10000000000 ∧ c.total = b.total ∧ b.credit 11 = b.total ∧ b.credit 22 = 0 ∧
    c.credit 11 = 0 ∧ c.credit 22 = c.total ∧
    requested 11 (qs.map Slot.push) ≠ obligation single .eth 11 ∧
    requested 22 (qs.map Slot.push) ≠ obligation single .eth 22 := by decide

end Tacit.PayoutAttribution
