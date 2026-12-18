import Tacit.ForcedQueue

/-! Per-asset payout histories and their correspondence to the landing and
withdrawal calls. Amounts are in base units. Transfer outcomes, dead-end
checks and the address attached to each validated slot are inputs. -/
namespace Tacit.RecipientPayouts

abbrev Recipient := Nat

structure Books where
  cash : Nat
  total : Nat
  credit : Recipient → Nat
  paid : Recipient → Nat  -- ghost cumulative transfers

structure Event where
  to : Recipient
  dead : Bool            -- observed _deadEnd at this call
  ok : Bool              -- exact transfer succeeds
  amount : Option Nat    -- some n = push, none = withdraw full credit

def setAt (f : Recipient → Nat) (a : Recipient) (v : Nat) :=
  fun b => if b = a then v else f b

def send (s : Books) (a : Recipient) (n : Nat) : Books :=
  { s with cash := s.cash - n, paid := setAt s.paid a (s.paid a + n) }

def step (s : Books) (e : Event) : Books :=
  match e.amount with
  | some n =>
    if n = 0 then s
    else if !e.dead && e.ok then send s e.to n
    else { s with total := s.total + n, credit := setAt s.credit e.to (s.credit e.to + n) }
  | none =>
    if e.dead || !e.ok then s -- rejected or reverted
    else
      let n := s.credit e.to
      send { s with total := s.total - n, credit := setAt s.credit e.to 0 } e.to n

def run (s : Books) : List Event → Books
  | [] => s
  | e :: es => run (step s e) es

def requested (a : Recipient) : List Event → Nat
  | [] => 0
  | e :: es => (if a = e.to then e.amount.getD 0 else 0) + requested a es

/-- Each recipient's paid plus outstanding amount grows by exactly their
    scheduled payouts. Pulls only move value between these categories. -/
theorem recipient_history (s : Books) (es : List Event) (a : Recipient) :
    (run s es).paid a + (run s es).credit a =
      s.paid a + s.credit a + requested a es := by
  induction es generalizing s with
  | nil => simp [run, requested]
  | cons e es ih =>
    rw [run, ih, requested]
    cases h : e.amount <;> by_cases eq : a = e.to <;>
      simp [step, h, send, eq] <;> (repeat' split) <;> simp_all [setAt] <;> omega

theorem successful_pull (s : Books) (a : Recipient) (covered : s.credit a ≤ s.total)
    (backed : s.total ≤ s.cash) :
    let t := step s ⟨a, false, true, none⟩
    t.credit a = 0 ∧ t.paid a = s.paid a + s.credit a ∧
    t.cash + s.credit a = s.cash ∧ t.total + s.credit a = s.total := by
  simp [step, send, setAt]
  omega

theorem no_double_pull (s : Books) (a : Recipient) (dead ok : Bool) :
    let t := step s ⟨a, false, true, none⟩
    step t ⟨a, dead, ok, none⟩ = t := by
  cases dead <;> cases ok <;> simp [step, send, setAt, funext_iff]

theorem failed_pull (s : Books) (a : Recipient) (dead ok : Bool)
    (h : dead = true ∨ ok = false) : step s ⟨a, dead, ok, none⟩ = s := by
  rcases h with h | h <;> simp [step, h]

theorem fallback (s : Books) (a : Recipient) (dead ok : Bool) (n : Nat)
    (h : dead = true ∨ ok = false) :
    let t := step s ⟨a, dead, ok, some n⟩
    t.credit a = s.credit a + n ∧ t.total = s.total + n ∧
      t.cash = s.cash ∧ t.paid = s.paid := by
  rcases h with h | h <;> by_cases z : n = 0 <;> simp [step, setAt, h, z]

theorem immediate (s : Books) (a : Recipient) (n : Nat) (funded : n ≤ s.cash) :
    let t := step s ⟨a, false, true, some n⟩
    t.cash + n = s.cash ∧ t.paid a = s.paid a + n ∧
      t.credit = s.credit ∧ t.total = s.total := by
  by_cases z : n = 0 <;> simp [step, send, setAt, z]
  omega

def sumAt (f : Recipient → Nat) : List Recipient → Nat
  | [] => 0
  | a :: rest => f a + sumAt f rest

theorem absent (f : Recipient → Nat) (a v : Nat) (xs : List Recipient)
    (h : a ∉ xs) : sumAt (setAt f a v) xs = sumAt f xs := by
  induction xs with
  | nil => rfl
  | cons x xs ih =>
    simp at h
    rw [sumAt, sumAt, ih h.2]
    simp [setAt, Ne.symm h.1]

theorem sum_change (f : Recipient → Nat) (a v : Nat) (xs : List Recipient)
    (uniq : xs.Nodup) (inside : a ∈ xs) :
    sumAt (setAt f a v) xs + f a = sumAt f xs + v := by
  induction xs with
  | nil => simp at inside
  | cons x xs ih =>
    obtain ⟨fresh, rest⟩ := List.nodup_cons.mp uniq
    rw [sumAt, sumAt]
    by_cases eq : x = a
    · subst x
      rw [absent f a v xs fresh]
      simp [setAt, Nat.add_comm, Nat.add_left_comm, Nat.add_assoc]
    · have mem : a ∈ xs := (List.mem_cons.mp inside).resolve_left (Ne.symm eq)
      have same : setAt f a v x = f x := if_neg eq
      rw [same]
      have := ih rest mem
      omega

/-- Aggregate credit equals the ledger sum and is covered alongside
    the remaining payout budget and any unrelated reserve. -/
def Backed (s : Books) (xs : List Recipient) (budget : Nat) : Prop :=
  s.total = sumAt s.credit xs ∧ s.cash = s.total + budget

def cost : List Event → Nat
  | [] => 0
  | e :: es => e.amount.getD 0 + cost es

theorem backed_step (s : Books) (e : Event) (xs : List Recipient) (reserve : Nat)
    (uniq : xs.Nodup) (inside : e.to ∈ xs)
    (b : Backed s xs (e.amount.getD 0 + reserve)) :
    Backed (step s e) xs reserve ∧
    (step s e).cash + sumAt (step s e).paid xs = s.cash + sumAt s.paid xs := by
  obtain ⟨total, cash⟩ := b
  cases h : e.amount with
  | none =>
    simp [h] at cash
    have cr := sum_change s.credit e.to 0 xs uniq inside
    have sent := sum_change s.paid e.to (s.paid e.to + s.credit e.to) xs uniq inside
    simp only [step, h]
    split <;> simp [Backed, send] <;> omega
  | some n =>
    simp [h] at cash
    have cr := sum_change s.credit e.to (s.credit e.to + n) xs uniq inside
    have sent := sum_change s.paid e.to (s.paid e.to + n) xs uniq inside
    simp only [step, h]
    split
    · simp [Backed]; omega
    · split <;> simp [Backed, send] <;> omega

/-- A fixed duplicate-free roster covers all scheduled recipients. Prefund
    the pushes once. Pulls spend existing credit, never a second budget. -/
theorem backed_history (s : Books) (es : List Event) (xs : List Recipient) (reserve : Nat)
    (uniq : xs.Nodup) (inside : ∀ e ∈ es, e.to ∈ xs)
    (b : Backed s xs (cost es + reserve)) :
    Backed (run s es) xs reserve ∧
    (run s es).cash + sumAt (run s es).paid xs = s.cash + sumAt s.paid xs := by
  induction es generalizing s with
  | nil => simpa [cost, run] using b
  | cons e es ih =>
    rw [cost, Nat.add_assoc] at b
    obtain ⟨after, paid⟩ := backed_step s e xs _ uniq (inside e (by simp)) b
    obtain ⟨final, sent⟩ := ih _ (fun x hx => inside x (by simp [hx])) after
    exact ⟨final, sent.trans paid⟩

theorem other_recipient (s : Books) (e : Event) (a : Recipient) (other : a ≠ e.to) :
    (step s e).credit a = s.credit a ∧ (step s e).paid a = s.paid a := by
  cases h : e.amount <;> simp only [step, h] <;> (repeat' split) <;>
    simp [send, setAt, other]

theorem zero_push (s : Books) (a : Recipient) (dead ok : Bool) :
    step s ⟨a, dead, ok, some 0⟩ = s := by simp [step]

/-- A cleared credit stays zero through other recipients' operations and
    any pulls until a new positive payout is scheduled for this recipient. -/
theorem no_replay (s : Books) (es : List Event) (a : Recipient)
    (noneDue : requested a es = 0) :
    let t := step s ⟨a, false, true, none⟩
    (run t es).credit a = 0 ∧ (run t es).paid a = t.paid a := by
  have clear : ∀ u : Books, u.credit a = 0 → (run u es).credit a = 0 := by
    induction es with
    | nil => exact fun _ h => h
    | cons e es ih =>
      simp only [requested, Nat.add_eq_zero_iff] at noneDue
      intro u hu
      rw [run]
      apply ih noneDue.2
      by_cases eq : a = e.to
      · have zero := noneDue.1
        cases h : e.amount <;> simp [eq, h] at zero <;>
          simp [step, h, zero, send, setAt, ← eq, hu] <;> split <;> simp [setAt, hu]
      · exact (other_recipient u e a eq).1.trans hu
  let t := step s ⟨a, false, true, none⟩
  have z : t.credit a = 0 := by simp [t, step, send, setAt]
  have hc := clear t z
  exact ⟨hc, by simpa [hc, z, noneDue] using recipient_history t es a⟩

private def initial : Books := ⟨100, 0, fun _ => 0, fun _ => 0⟩

theorem mixed_batch :
    let t := run initial [⟨1, false, false, some 10⟩, ⟨2, true, true, some 20⟩,
      ⟨1, false, true, some 30⟩, ⟨1, false, false, some 5⟩, ⟨1, false, false, none⟩]
    let u := run t [⟨1, false, true, none⟩, ⟨1, false, true, none⟩, ⟨2, true, true, none⟩]
    t.credit 1 = 15 ∧ t.total = 35 ∧ t.cash = 70 ∧
    u.paid 1 = 45 ∧ u.credit 1 = 0 ∧ u.paid 2 = 0 ∧ u.credit 2 = 20 ∧
    u.total = 20 ∧ u.cash = 55 := by decide

open Tacit.EntryPoints Tacit.CurrencySolvency

/-- One projected slot of the source pay array. A pull cannot appear here. -/
structure Slot where
  to : Recipient
  dead : Bool
  ok : Bool
  amount : Nat

def Slot.push (p : Slot) : Event := ⟨p.to, p.dead, p.ok, some p.amount⟩

/-- Exact source order, including zero padding and the single lump of taken fees.
Input lists and slots are for the same asset. -/
def schedule (deposits : List LandInput) (exits migrations fees : List Nat) :=
  exits ++ deposits.map (fun d => d.funded - d.taken) ++ migrations ++ [fees.sum]

def pushed : List Slot → List Nat
  | [] => []
  | p :: ps =>
    if p.amount = 0 then pushed ps
    else if !p.dead && p.ok then p.amount :: pushed ps else pushed ps

def Agrees (s : State) (u : Books) : Prop :=
  activeCash s = u.cash ∧ s.owed = u.total

variable {s t : State}

theorem deposit_budget (cap : Nat) (ds : List LandInput) (h : landInputs cap s ds = some t) :
    activeCash t = activeCash s ∧
    t.owed = s.owed + (ds.map (fun d => d.funded - d.taken)).sum := by
  induction ds generalizing s with
  | nil => simp [landInputs] at h; subst t; simp
  | cons d ds ih =>
    rw [landInputs] at h
    split at h
    · simpa [activeCash, landRefund, Nat.add_assoc] using ih h
    · contradiction

theorem credit_budget (ns : List Nat) (h : creditMany s ns = some t) :
    activeCash t = activeCash s ∧ t.owed = s.owed + ns.sum := by
  induction ns generalizing s with
  | nil => simp [creditMany] at h; subst t; simp
  | cons n ns ih =>
    rw [creditMany] at h
    split at h
    · simpa [activeCash, credit, Nat.add_assoc] using ih h
    · contradiction

theorem fee_cash (ns : List Nat) (h : pushMany s ns = some t) :
    activeCash t = activeCash s := by
  induction ns generalizing s with
  | nil => simp [pushMany] at h; subst t; rfl
  | cons n ns ih =>
    rw [pushMany] at h
    split at h
    · exact ih (s := escrowPay s n) h
    · contradiction

variable {cap pool : Nat} {ds : List LandInput} {xs ms fs : List Nat} {guards : Bool}

theorem landing_budget (h : landPaidCall s cap pool ds xs ms fs guards = some t) :
    activeCash t = activeCash s ∧ t.owed = s.owed + (schedule ds xs ms fs).sum := by
  unfold landPaidCall landCall at h
  split at h
  · cases hd : landInputs cap s ds with
    | none => simp [hd] at h
    | some d =>
      cases hx : creditMany d xs with
      | none => simp [hd, hx] at h
      | some x =>
        cases hm : creditMany x ms with
        | none => simp [hd, hx, hm] at h
        | some m =>
          by_cases final : m.chain = pool
          · simp [hd, hx, hm, final] at h
            obtain ⟨dc, do'⟩ := deposit_budget cap ds hd
            obtain ⟨xc, xo⟩ := credit_budget xs hx
            obtain ⟨mc, mo⟩ := credit_budget ms hm
            have fo := (Tacit.ForcedQueue.pushMany_pays_the_sum fs h).1
            refine ⟨(fee_cash fs h).trans (mc.trans (xc.trans dc)), ?_⟩
            simp only [schedule, Tacit.ForcedQueue.sum_append_nat, List.sum_cons, List.sum_nil]
            omega
          · simp [hd, hx, hm, final] at h
  · simp at h

/-- The aggregate has already credited the entire list. The recipient books
process one slot at a time, so the gap is exactly the unprocessed suffix. -/
theorem push_bridge (ps : List Slot) (u : Books) (sol : Solvent s)
    (cash : activeCash s = u.cash) (owed : s.owed = u.total + (ps.map Slot.amount).sum) :
    ∃ v, pushPayouts s (pushed ps) = some v ∧ Agrees v (run u (ps.map Slot.push)) := by
  induction ps generalizing s u with
  | nil => exact ⟨s, rfl, cash, by simpa using owed⟩
  | cons p ps ih =>
    simp only [List.map_cons, List.sum_cons] at owed
    rw [List.map_cons, run, pushed]
    split
    · rename_i z
      apply ih _ sol
      · simp [Slot.push, step, z, cash]
      · simp [Slot.push, step, z] at owed ⊢
        exact owed
    · rename_i nz
      split
      · rename_i ok
        have co : p.amount ≤ s.owed := by omega
        have cc : p.amount ≤ activeCash s := by unfold Solvent liabilities at sol; omega
        rw [pushPayouts, if_pos ⟨co, cc⟩]
        apply ih _ (step_preserves_solvency (Step.withdraw (original := 0)
          (replacement := 1) s p.amount co cc) sol)
        · have h := (push_keeps_backing_gap s p.amount co cc).2
          simp only [Slot.push, step, if_neg nz, if_pos ok, send]
          omega
        · simp only [Slot.push, step, if_neg nz, if_pos ok, send, withdraw]
          omega
      · rename_i refused
        apply ih _ sol
        · simp only [Slot.push, step, if_neg nz, if_neg refused]; exact cash
        · simp only [Slot.push, step, if_neg nz, if_neg refused]; omega

theorem scheduled_cost (ps : List Slot) :
    cost (ps.map Slot.push) = (ps.map Slot.amount).sum := by
  induction ps with
  | nil => rfl
  | cons p ps ih => simp only [List.map_cons, cost, List.sum_cons, ih, Slot.push, Option.getD]

/-- For an accepted, solvent landing the schedule funds the recipient proof.
No unrelated credit is needed to meet the push budget. -/
theorem scheduled_landing (h : landPaidCall s cap pool ds xs ms fs guards = some t)
    (sol : Solvent s) (ps : List Slot) (slots : ps.map Slot.amount = schedule ds xs ms fs)
    (u : Books) (start : Agrees s u) :
    cost (ps.map Slot.push) + u.total ≤ u.cash ∧
    ∃ v, landPushedCall s cap pool ds xs ms fs (pushed ps) guards = some v ∧
      Solvent v ∧ Agrees v (run u (ps.map Slot.push)) := by
  obtain ⟨cash, owed⟩ := landing_budget h
  have funded := landPaidCall_keeps_solvency h sol
  rw [start.1] at cash
  rw [start.2, ← slots] at owed
  obtain ⟨v, pushes, same⟩ := push_bridge ps u funded cash owed
  have call : landPushedCall s cap pool ds xs ms fs (pushed ps) guards = some v := by
    simp [landPushedCall, h, pushes]
  refine ⟨?_, v, call, landPushedCall_keeps_solvency call sol, same⟩
  rw [scheduled_cost]
  unfold Solvent liabilities at funded
  omega

theorem pushes_preserve_old_credit (ps : List Slot) (u : Books) (a : Recipient) :
    u.credit a ≤ (run u (ps.map Slot.push)).credit a := by
  induction ps generalizing u with
  | nil => exact Nat.le_refl _
  | cons p ps ih =>
    rw [List.map_cons, run]
    apply Nat.le_trans _ (ih _)
    simp only [Slot.push, step]
    by_cases eq : a = p.to <;> simp [eq, send, setAt] <;> (repeat' split) <;> simp [eq, send, setAt]

/-- A pull uses exactly the recipient's outstanding balance. Failed transfers
and dead endpoints return the original aggregate through atomic rollback. -/
theorem withdrawal_bridge (u : Books) (a : Recipient) (dead ok : Bool)
    (same : Agrees s u) (covered : u.credit a ≤ u.total) (sol : Solvent s) :
    Agrees (atomic s (withdrawCall s (u.credit a) (!dead) ok))
      (step u ⟨a, dead, ok, none⟩) := by
  have co : u.credit a ≤ s.owed := same.2.symm ▸ covered
  have cc : u.credit a ≤ activeCash s := by unfold Solvent liabilities at sol; omega
  have paid : u.credit a ≤ u.cash := by rw [← same.1]; exact cc
  cases dead <;> cases ok <;>
    simp [Agrees, atomic, withdrawCall, co, cc, step, send, withdraw, activeCash, put] at *
  all_goals simp [same.1, same.2, paid]

/-- The reserve is derived from the accepted landing, rather than supplied as
an extra prefunding assumption. The roster is fixed for this asset. -/
theorem roster_landing (h : landPaidCall s cap pool ds xs ms fs guards = some t)
    (sol : Solvent s) (ps : List Slot) (slots : ps.map Slot.amount = schedule ds xs ms fs)
    (u : Books) (start : Agrees s u) (roster : List Recipient) (uniq : roster.Nodup)
    (inside : ∀ p ∈ ps, p.to ∈ roster) (total : u.total = sumAt u.credit roster) :
    let v := run u (ps.map Slot.push)
    Backed v roster (u.cash - (u.total + cost (ps.map Slot.push))) ∧
    v.cash + sumAt v.paid roster = u.cash + sumAt u.paid roster := by
  have funds := (scheduled_landing h sol ps slots u start).1
  apply backed_history _ _ _ _ uniq
  · intro e he
    obtain ⟨p, hp, rfl⟩ := List.mem_map.mp he
    exact inside p hp
  · exact ⟨total, by omega⟩

-- Exit, excess deposit, migration and two fees paid as one lump.
-- The successful exit must leave the recipient's old credit intact.
theorem mixed_landing :
    let s : State := {
      token := 0, books := fun _ => { cash := 100 },
      chain := 40, pending := 20, owed := 7, escrow := 5 }
    let u : Books := ⟨100, 7, fun i => if i = 1 then 7 else 0, fun _ => 0⟩
    let ps : List Slot := [⟨1, false, true, 10⟩, ⟨2, true, true, 8⟩,
      ⟨1, false, false, 3⟩, ⟨2, false, true, 5⟩]
    let v := run u (ps.map Slot.push)
    ps.map Slot.amount = schedule [⟨20,12⟩] [10] [3] [2,3] ∧
    (landPushedCall s 52 39 [⟨20,12⟩] [10] [3] [2,3] (pushed ps) true).map
      (fun t => (activeCash t, t.owed)) = some (85, 18) ∧
    v.cash = 85 ∧ v.total = 18 ∧ v.credit 1 = 10 ∧ v.credit 2 = 8 ∧
    v.paid 1 = 10 ∧ v.paid 2 = 5 := by decide

end Tacit.RecipientPayouts
