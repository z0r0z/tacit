import Std

/- One asset, in base units. Model the payout loop after the lists are
   validated, and the net effect of withdrawals. See README for assumptions. -/
namespace BetaPayouts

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

private theorem absent (f : Recipient → Nat) (a v : Nat) (xs : List Recipient)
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

end BetaPayouts
