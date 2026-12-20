import Tacit.EntryPoints

/- One frozen asset, amounts in base units except for pool and note units.
   The identity of an exit is its already computed nullifier. -/
namespace Tacit.ExodusConservation
open Tacit.EntryPoints

structure Snapshot where
  pool : Nat
  shares : Nat
  virtualUnits : Nat
  held : Nat
  counted : Nat
  roster : List Nat

def allocation (cash pending escrow owed pool : Nat) :=
  min (cash - (pending + escrow + owed)) (ContractRefinement.unit * pool)

theorem allocation_safe (cash pending escrow owed pool : Nat)
    (funded : pending + escrow + owed ≤ cash) :
    let a := allocation cash pending escrow owed pool
    a + pending + escrow + owed ≤ cash ∧ a ≤ ContractRefinement.unit * pool := by
  simp only [allocation]
  omega

def units (p : Snapshot) (value : Nat) :=
  noteUnits p.pool p.shares p.virtualUnits ⟨0, value, true, true⟩

def payout (p : Snapshot) (u : Nat) :=
  ContractRefinement.payout p.pool p.held u

theorem share_rounding (p : Snapshot) (v : Nat) (pos : 0 < p.virtualUnits) :
    let d := p.shares + p.virtualUnits
    units p v * d ≤ v * (p.pool + p.virtualUnits) ∧
    v * (p.pool + p.virtualUnits) < (units p v + 1) * d := by
  unfold units noteUnits
  exact ⟨Nat.div_mul_le_self _ _, (Nat.div_lt_iff_lt_mul (by omega)).mp (Nat.lt_succ_self _)⟩

structure State where
  cash : Nat
  pending : Nat
  escrow : Nat
  total : Nat
  credit : Nat → Nat
  seen : Nat → Bool
  taken : Nat
  issued : Nat       -- cumulative exit credits, including those withdrawn
  dust : Nat         -- accumulated remainders, denominator pool
  paid : Nat → Nat   -- cumulative withdrawals
  earned : Nat → Nat -- credits added after freeze, including forced refunds

def put (f : Nat → Nat) (a n : Nat) := fun b => if b = a then n else f b

def sumAt (f : Nat → Nat) : List Nat → Nat
  | [] => 0
  | a :: rest => f a + sumAt f rest

theorem absent (f : Nat → Nat) (a v : Nat) (xs : List Nat)
    (h : a ∉ xs) : sumAt (put f a v) xs = sumAt f xs := by
  induction xs with
  | nil => rfl
  | cons x xs ih =>
    simp at h
    rw [sumAt, sumAt, ih h.2]
    simp [put, Ne.symm h.1]

theorem sum_change (f : Nat → Nat) (a v : Nat) (xs : List Nat)
    (uniq : xs.Nodup) (inside : a ∈ xs) :
    sumAt (put f a v) xs + f a = sumAt f xs + v := by
  induction xs with
  | nil => simp at inside
  | cons x xs ih =>
    obtain ⟨fresh, rest⟩ := List.nodup_cons.mp uniq
    rw [sumAt, sumAt]
    by_cases eq : x = a
    · subst x
      rw [absent f a v xs fresh]
      simp [put, Nat.add_comm, Nat.add_left_comm, Nat.add_assoc]
    · have mem : a ∈ xs := (List.mem_cons.mp inside).resolve_left (Ne.symm eq)
      have same : put f a v x = f x := if_neg eq
      rw [same]
      have := ih rest mem
      omega

def addCredit (s : State) (a n : Nat) : State :=
  { s with total := s.total + n, credit := put s.credit a (s.credit a + n),
           earned := put s.earned a (s.earned a + n) }

def issue (p : Snapshot) (s : State) (nf a v : Nat) : State :=
  let u := units p v
  let n := payout p u
  { addCredit s a n with
    taken := s.taken + u
    seen := fun k => if k = nf then true else s.seen k
    issued := s.issued + n
    dust := s.dust + (u * p.held % p.pool) }

def pull (s : State) (a : Nat) : State :=
  { s with cash := s.cash - s.credit a, total := s.total - s.credit a,
           credit := put s.credit a 0, paid := put s.paid a (s.paid a + s.credit a) }

def canIssue (p : Snapshot) (s : State) (nf v : Nat) : Prop :=
  s.seen nf = false ∧ 0 < v ∧ units p v ≤ p.pool - s.taken

inductive Step (p : Snapshot) : State → State → Prop where
  | fresh (s : State) (nf a v : Nat) (inside : a ∈ p.roster)
      (allowed : canIssue p s nf v) : Step p s (issue p s nf a v)
  | withdraw (s : State) (a : Nat) (inside : a ∈ p.roster) : Step p s (pull s a)
  | reclaim (s : State) (n : Nat) (fits : n ≤ s.pending) :
      Step p s { s with pending := s.pending - n, cash := s.cash - n }
  | refund (s : State) (a n : Nat) (inside : a ∈ p.roster) (fits : n ≤ s.escrow) :
      Step p s { addCredit s a n with escrow := s.escrow - n }
  | unchanged (s : State) : Step p s s -- skipped duplicates or whole-call rollback

inductive History (p : Snapshot) (start : State) : State → Prop where
  | nil : History p start start
  | next {s t : State} : History p start s → Step p s t → History p start t

def Balanced (p : Snapshot) (s : State) (extra : Nat) : Prop :=
  s.taken ≤ p.pool ∧ p.pool - p.counted ≤ s.taken ∧
  s.issued * p.pool + s.dust = (s.taken - (p.pool - p.counted)) * p.held ∧
  (p.pool = 0 → s.issued = 0) ∧
  s.cash + s.issued = s.pending + s.escrow + s.total + p.held + extra

theorem cap {p : Snapshot} {s : State} {extra : Nat} (b : Balanced p s extra) :
    s.issued ≤ p.held := by
  obtain ⟨bound, _, exactSum, zero, _⟩ := b
  by_cases h : p.pool = 0
  · simp [zero h]
  · apply Nat.le_of_mul_le_mul_right _ (Nat.pos_of_ne_zero h)
    rw [Nat.mul_comm p.held p.pool]
    have le := Nat.mul_le_mul_right p.held (show s.taken - (p.pool - p.counted) ≤ p.pool by omega)
    omega

theorem coverage {p : Snapshot} {s : State} {extra : Nat} (b : Balanced p s extra) :
    s.cash = s.pending + s.escrow + s.total + (p.held - s.issued) + extra := by
  have h := cap b
  unfold Balanced at b
  omega

def Ledger (p : Snapshot) (s : State) :=
  p.roster.Nodup ∧ sumAt s.credit p.roster = s.total

theorem ledger_step {p : Snapshot} {s t : State} (l : Ledger p s)
    (step : Step p s t) : Ledger p t := by
  refine ⟨l.1, ?_⟩
  have total := l.2
  cases step with
  | fresh nf a v inside _ =>
    have := sum_change s.credit a (s.credit a + payout p (units p v)) p.roster l.1 inside
    simp only [issue, addCredit]
    omega
  | refund a n inside _ =>
    have := sum_change s.credit a (s.credit a + n) p.roster l.1 inside
    simp only [addCredit]
    omega
  | withdraw a inside =>
    have := sum_change s.credit a 0 p.roster l.1 inside
    simp only [pull]
    omega
  | _ => exact total

theorem withdrawable {p : Snapshot} {s : State} (l : Ledger p s)
    {a : Nat} (inside : a ∈ p.roster) : s.credit a ≤ s.total := by
  have := sum_change s.credit a 0 p.roster l.1 inside
  rw [← l.2]
  omega

theorem advance {p : Snapshot} {s t : State} {extra : Nat} (b : Balanced p s extra)
    (l : Ledger p s) (step : Step p s t) : Balanced p t extra := by
  have cash := coverage b
  obtain ⟨bound, floor, ratio, zero, balance⟩ := b
  cases step with
  | fresh nf a v inside allowed =>
    have fits := allowed.2.2
    simp only [Balanced, issue, addCredit]
    refine ⟨by omega, by omega, ?_, ?_, by omega⟩
    · rw [Nat.add_mul, show s.taken + units p v - (p.pool - p.counted) =
          s.taken - (p.pool - p.counted) + units p v by omega, Nat.add_mul]
      have r : payout p (units p v) * p.pool + units p v * p.held % p.pool =
          units p v * p.held := by
        unfold payout ContractRefinement.payout
        split
        · simp_all
        · rw [Nat.mul_comm _ p.pool, Nat.add_comm]
          exact Nat.mod_add_div _ _
      omega
    · intro h
      simp [payout, ContractRefinement.payout, h, zero h]
  | withdraw a inside =>
    have := withdrawable l inside
    refine ⟨bound, floor, ratio, zero, ?_⟩
    simp only [pull]
    omega
  | _ =>
    refine ⟨bound, floor, ratio, zero, ?_⟩
    try simp only [pull, addCredit]
    omega


theorem conservation {p : Snapshot} {s t : State} {extra : Nat}
    (l : Ledger p s) (b : Balanced p s extra) (h : History p s t) :
    Ledger p t ∧ Balanced p t extra := by
  induction h with
  | nil => exact ⟨l, b⟩
  | next _ step ih => exact ⟨ledger_step ih.1 step, advance ih.2 ih.1 step⟩

theorem recipient {p : Snapshot} {s t : State} (a : Nat) (h : History p s t) :
    t.credit a + t.paid a + s.earned a = s.credit a + s.paid a + t.earned a := by
  induction h with
  | nil => rfl
  | next _ step ih =>
    cases step <;> first
    | exact ih
    | simp only [issue, addCredit, pull, put] <;> split <;> subst_vars <;> omega

theorem seen_stays {p : Snapshot} {s t : State} (nf : Nat) (seen : s.seen nf = true)
    (h : History p s t) : t.seen nf = true := by
  induction h with
  | nil => exact seen
  | next _ step ih =>
    cases step <;> simp [issue, addCredit, pull, ih]

theorem no_reissue {p : Snapshot} {s t : State} (nf a v : Nat)
    (h : History p (issue p s nf a v) t) (v2 : Nat) : ¬ canIssue p t nf v2 := by
  have := seen_stays nf (by simp [issue]) h
  simp [canIssue, this]

theorem full_withdrawal {p : Snapshot} {s : State} {a extra : Nat}
    (l : Ledger p s) (b : Balanced p s extra) (inside : a ∈ p.roster) :
    let t := pull s a
    t.cash + s.credit a = s.cash ∧ t.total + s.credit a = s.total ∧
      t.paid a = s.paid a + s.credit a ∧ t.credit a = 0 ∧ pull t a = t := by
  have cash := coverage b
  have enough := withdrawable l inside
  simp [pull, put, funext_iff]
  omega

def initial (p : Snapshot) (cash pending escrow owed : Nat) (credits : Nat → Nat) : State :=
  ⟨cash, pending, escrow, owed, credits, fun _ => false, ContractRefinement.takenAtFreeze p.pool p.counted,
   0, 0, fun _ => 0, fun _ => 0⟩

theorem from_freeze (p : Snapshot) (cash pending escrow owed : Nat) (credits : Nat → Nat)
    (unique : p.roster.Nodup) (books : sumAt credits p.roster = owed)
    (funded : pending + escrow + owed ≤ cash)
    (held : p.held = allocation cash pending escrow owed p.pool)
    {t : State} (h : History p (initial p cash pending escrow owed credits) t) :
    Ledger p t ∧ t.issued ≤ p.held ∧
    t.cash = t.pending + t.escrow + t.total + (p.held - t.issued) +
      (cash - (pending + escrow + owed + p.held)) := by
  have start : Balanced p (initial p cash pending escrow owed credits)
      (cash - (pending + escrow + owed + p.held)) := by
    have le := (allocation_safe cash pending escrow owed p.pool funded).1
    simp [Balanced, initial, ContractRefinement.takenAtFreeze]
    omega
  obtain ⟨l, b⟩ := conservation ⟨unique, books⟩ start h
  exact ⟨l, cap b, coverage b⟩

theorem full_rate (p : Snapshot) (u : Nat) (fits : u ≤ p.pool)
    (full : p.held = ContractRefinement.unit * p.pool) : payout p u = ContractRefinement.unit * u := by
  unfold payout ContractRefinement.payout
  split
  · simp [show u = 0 by omega]
  · rw [full, ← Nat.mul_assoc, Nat.mul_comm u, Nat.mul_div_cancel _ (by omega)]

/-- Synthetic shortfall. Eight units are available from a reported ten.
    Initial credit, pending and escrow leave 97 base units for exits. -/
private def fixture : Snapshot := ⟨10, 10, 100000, 97, 8, [1, 2]⟩
private def start := initial fixture 120 10 10 3 (fun a => if a = 1 then 3 else 0)
private def first := issue fixture start 11 1 3
private def second := issue fixture first 12 2 5

theorem shortfall_example :
    let w := pull second 1
    let r := { addCredit w 2 10 with escrow := 0 }
    let t := pull r 2
    History fixture start t ∧ t.paid 1 = 32 ∧ t.paid 2 = 58 ∧
      t.issued = 77 ∧ t.dust = 6 ∧ t.cash = 30 ∧ t.total = 0 ∧
      t.pending = 10 ∧ t.taken = 10 := by
  have one : History fixture start first :=
    .next .nil (.fresh start 11 1 3 (by decide) (by unfold canIssue; decide))
  have two : History fixture start second :=
    .next one (.fresh first 12 2 5 (by decide) (by unfold canIssue; decide))
  have paid := two.next (.withdraw _ 1 (by decide))
  have credited := paid.next (.refund _ 2 10 (by decide) (by decide))
  exact ⟨credited.next (.withdraw _ 2 (by decide)), by decide⟩


/-- The ledger carries face value in chain, even when the reserve is smaller.
Only non-note obligations must already be covered at freeze. -/
def Matches (p : Snapshot) (s : State) (x : ExitState) : Prop :=
  CurrencySolvency.activeCash x.ledger = s.cash ∧ x.ledger.pending = s.pending ∧
  x.ledger.escrow = s.escrow ∧ x.ledger.owed = s.total ∧ x.ledger.frozen = true ∧
  x.ledger.chain = ContractRefinement.unit * (p.pool - s.taken) ∧
  ∀ k, s.seen k = true ↔ k ∈ x.exited

variable {p : Snapshot} {s origin : State} {x y : ExitState}

theorem freeze_allocation (cash pendingUnits escrow owed pool : Nat) :
    allocation cash (pendingUnits * ContractRefinement.unit) escrow owed pool =
      ContractRefinement.freezeHeld cash pendingUnits owed escrow pool := by
  unfold allocation ContractRefinement.freezeHeld
  rw [Nat.mul_comm ContractRefinement.unit pool, Nat.add_right_comm]

/-- Reset the counted balance at freeze. All ledger fields are in base units. -/
def frozenLedger (p : Snapshot) (l : CurrencySolvency.State) : ExitState :=
  ⟨{l with frozen := true,
           chain := ContractRefinement.unit * ContractRefinement.inChainAtFreeze p.pool p.counted}, []⟩

theorem initial_matches (p : Snapshot) (l : CurrencySolvency.State) (credits : Nat → Nat) :
    Matches p (initial p (CurrencySolvency.activeCash l) l.pending l.escrow l.owed credits)
      (frozenLedger p l) := by
  refine ⟨rfl, rfl, rfl, rfl, rfl, rfl, ?_⟩
  simp [initial, frozenLedger]

/-- Build the fixed snapshot from a ledger with whole-unit pending and
counted balances. No premise requires the note pool to be fully backed. -/
def capture (l : CurrencySolvency.State) (pool shares virtualUnits counted pendingUnits : Nat)
    (roster : List Nat) : Snapshot :=
  ⟨pool, shares, virtualUnits,
    ContractRefinement.freezeHeld (CurrencySolvency.activeCash l) pendingUnits
      l.owed l.escrow pool, counted, roster⟩

theorem capture_start (l : CurrencySolvency.State) (pool shares virtualUnits counted pendingUnits : Nat)
    (roster : List Nat) (credits : Nat → Nat)
    (chain : l.chain = ContractRefinement.unit * counted)
    (pending : l.pending = pendingUnits * ContractRefinement.unit)
    (unique : roster.Nodup) (books : sumAt credits roster = l.owed)
    (funded : l.pending + l.escrow + l.owed ≤ CurrencySolvency.activeCash l) :
    let p := capture l pool shares virtualUnits counted pendingUnits roster
    let cash := CurrencySolvency.activeCash l
    let s := initial p cash l.pending l.escrow l.owed credits
    let x := frozenLedger p l
    x.ledger.chain = min (ContractRefinement.unit * pool) l.chain ∧
    Matches p s x ∧ Ledger p s ∧ Balanced p s (cash - (l.pending + l.escrow + l.owed + p.held)) := by
  refine ⟨?_, initial_matches _ _ _, ⟨unique, books⟩, ?_⟩
  · simp only [frozenLedger, capture, ContractRefinement.inChainAtFreeze_eq_min, chain,
      ContractRefinement.unit]
    omega
  · have cap := (allocation_safe _ _ _ _ pool funded).1
    rw [pending, freeze_allocation] at cap
    simp [Balanced, initial, capture, ContractRefinement.takenAtFreeze, pending]
    omega

theorem issue_matches (m : Matches p s x) (n : ExitNote) (a : Nat) :
    Matches p (issue p s n.nullifier a n.shares)
      ⟨CurrencySolvency.exodus x.ledger (ContractRefinement.unit * units p n.shares) (payout p (units p n.shares)), n.nullifier :: x.exited⟩ := by
  obtain ⟨cash, pending, escrow, owed, frozen, chain, seen⟩ := m
  refine ⟨cash, pending, escrow, congrArg (fun v => v + payout p (units p n.shares)) owed,
    frozen, ?_, ?_⟩
  · change x.ledger.chain - ContractRefinement.unit * units p n.shares =
      ContractRefinement.unit * (p.pool - (s.taken + units p n.shares))
    rw [chain]
    simp only [ContractRefinement.unit]
    omega
  · intro k
    by_cases eq : k = n.nullifier <;> simp [issue, eq, seen]

/-- The supplied destination gets all new credit. No transfer takes place
inside an exit, including when the caller repeats a nullifier. -/
def CreditsOnly (a : Nat) (s t : State) : Prop :=
  (∀ b, b ≠ a → t.credit b = s.credit b) ∧ t.paid = s.paid ∧
  s.total ≤ t.total ∧ t.credit a + s.total = s.credit a + t.total

/-- A batch uses a single bound destination. basicOK abstracts the source's
positive-value check, so we give that implication explicitly. -/
theorem one_note {n : ExitNote} {paid : Bool} {a : Nat}
    (h : History p origin s) (m : Matches p s x) (inside : a ∈ p.roster)
    (value : n.basicOK = true → 0 < n.shares)
    (call : exitOne p.pool p.shares p.virtualUnits p.held x n = some (y, paid)) :
    ∃ t, History p origin t ∧ Matches p t y ∧ CreditsOnly a s t := by
  unfold exitOne at call
  split at call
  · rename_i basic
    split at call
    · have eq := congrArg Prod.fst (Option.some.inj call)
      change x = y at eq
      subst y
      exact ⟨s, h, m, by simp [CreditsOnly]⟩
    · rename_i unseen
      dsimp only at call
      split at call
      · rename_i guard
        have fresh : s.seen n.nullifier = false := by
          have := (m.2.2.2.2.2.2 n.nullifier).mp
          cases e : s.seen n.nullifier
          · rfl
          · exact False.elim (unseen (this e))
        have fits : units p n.shares * ContractRefinement.unit ≤ x.ledger.chain := guard.2
        rw [m.2.2.2.2.2.1, Nat.mul_comm ContractRefinement.unit] at fits
        have allowed : canIssue p s n.nullifier n.shares :=
          ⟨fresh, value basic, Nat.le_of_mul_le_mul_right fits (by decide)⟩
        have eq := congrArg Prod.fst (Option.some.inj call)
        simp only at eq
        subst y
        refine ⟨_, h.next (.fresh s n.nullifier a n.shares inside allowed), ?_, ?_⟩
        case refine_2 =>
          refine ⟨?_, rfl, Nat.le_add_right _ _, ?_⟩
          · intro b other
            simp [issue, addCredit, put, other]
          · simp [issue, addCredit, put, Nat.add_assoc, Nat.add_comm, Nat.add_left_comm]
        rw [Nat.mul_comm _ ContractRefinement.unit]
        exact issue_matches m n a
      · contradiction
  · contradiction

theorem exit_batch {a count : Nat} (ns : List ExitNote)
    (h : History p origin s) (m : Matches p s x) (inside : a ∈ p.roster)
    (positive : ∀ n ∈ ns, n.basicOK = true → 0 < n.shares)
    (call : exitNotes p.pool p.shares p.virtualUnits p.held x ns = some (y, count)) :
    ∃ t, History p origin t ∧ Matches p t y ∧ CreditsOnly a s t := by
  induction ns generalizing s x count with
  | nil =>
    simp [exitNotes] at call
    obtain ⟨rfl, _⟩ := call
    exact ⟨s, h, m, by simp [CreditsOnly]⟩
  | cons n ns ih =>
    cases firstCall : exitOne p.pool p.shares p.virtualUnits p.held x n with
    | none => simp [exitNotes, firstCall] at call
    | some pair =>
      obtain ⟨z, paid⟩ := pair
      obtain ⟨mid, hm, mm, others, paidFirst, le, delta⟩ := one_note h m inside (positive n (by simp)) firstCall
      cases rest : exitNotes p.pool p.shares p.virtualUnits p.held z ns with
      | none => simp [exitNotes, firstCall, rest] at call
      | some pair =>
        obtain ⟨last, k⟩ := pair
        simp [exitNotes, firstCall, rest] at call
        obtain ⟨rfl, _⟩ := call
        obtain ⟨t, ht, mt, restOther, paidRest, leRest, deltaRest⟩ :=
          ih hm mm (fun n hn => positive n (by simp [hn])) rest
        exact ⟨t, ht, mt, fun b hb => (restOther b hb).trans (others b hb),
          paidRest.trans paidFirst, Nat.le_trans le leRest, by omega⟩

/-- Commit a complete canonical batch or discard every provisional update. -/
theorem exit_call {a : Nat} (ns : List ExitNote) (binding : Bool)
    (h : History p origin s) (m : Matches p s x) (inside : a ∈ p.roster)
    (positive : ∀ n ∈ ns, n.basicOK = true → 0 < n.shares) :
    let result := exitCall p.pool p.shares p.virtualUnits p.held x ns binding
    ∃ t, History p origin t ∧ Matches p t (atomicExit x result) ∧ CreditsOnly a s t := by
  unfold exitCall
  split
  · cases run : exitNotes p.pool p.shares p.virtualUnits p.held x ns with
    | none => exact ⟨s, h, m, by simp [CreditsOnly]⟩
    | some pair =>
      obtain ⟨z, k⟩ := pair
      by_cases zero : k = 0
      · subst k; exact ⟨s, h, m, by simp [CreditsOnly]⟩
      · simp only [Bind.bind, Option.bind, if_neg zero, atomicExit]
        exact exit_batch ns h m inside positive run
  · exact ⟨s, h, m, by simp [CreditsOnly]⟩

/-- Coverage of pending, escrow and credit suffices to pay a valid pull.
The full face value of the chain need not be backed. -/
theorem withdrawal_call {a extra : Nat} (m : Matches p s x)
    (l : Ledger p s) (b : Balanced p s extra) (inside : a ∈ p.roster)
    (addressOK transferOK : Bool) :
    let call := withdrawCall x.ledger (s.credit a) addressOK transferOK
    let t := if addressOK && transferOK then pull s a else s
    Step p s t ∧ Matches p t {x with ledger := atomic x.ledger call} := by
  have bound := withdrawable l inside
  have funds := coverage b
  obtain ⟨c, pen, esc, o, f, ch, seen⟩ := m
  have co : s.credit a ≤ x.ledger.owed := by omega
  have cc : s.credit a ≤ CurrencySolvency.activeCash x.ledger := by omega
  cases addressOK <;> cases transferOK <;>
    simp only [withdrawCall, co, cc, and_self, and_true, Bool.false_eq_true,
      false_and, true_and, and_false, if_true, if_false, atomic, Bool.and_self,
      Bool.false_and, Bool.and_false]
  all_goals first
    | exact ⟨.unchanged _, c, pen, esc, o, f, ch, seen⟩
    | refine ⟨.withdraw _ a inside, ?_, pen, esc, ?_, f, ch, seen⟩
      · simp [CurrencySolvency.activeCash, CurrencySolvency.withdraw, CurrencySolvency.put, pull] at c ⊢
        rw [c]
      · exact congrArg (fun n => n - s.credit a) o

theorem refund_call {a amount : Nat} (m : Matches p s x) (inside : a ∈ p.roster)
    (fits : amount ≤ s.escrow) :
    let t := {addCredit s a amount with escrow := s.escrow - amount}
    ∃ book, refundForcedCall x.ledger amount true = some book ∧
      Step p s t ∧ Matches p t {x with ledger := book} := by
  obtain ⟨c, pen, esc, o, f, ch, seen⟩ := m
  refine ⟨CurrencySolvency.refundForced x.ledger amount, ?_, .refund s a amount inside fits,
    c, pen, congrArg (fun n => n - amount) esc, congrArg (fun n => n + amount) o, f, ch, seen⟩
  simp [refundForcedCall, f, esc, fits]

theorem reclaim_call {extra amount : Nat} (m : Matches p s x)
    (b : Balanced p s extra) (fits : amount ≤ s.pending) :
    let t := {s with pending := s.pending - amount, cash := s.cash - amount}
    ∃ book, reclaimCall x.ledger amount true true = some book ∧
      Step p s t ∧ Matches p t {x with ledger := book} := by
  have funds := coverage b
  obtain ⟨c, pen, esc, o, f, ch, seen⟩ := m
  refine ⟨CurrencySolvency.reclaim x.ledger amount, ?_, .reclaim s amount fits,
    ?_, congrArg (fun n => n - amount) pen, esc, o, f, ch, seen⟩
  · simp [reclaimCall, pen, c, fits, show amount ≤ s.cash by omega]
  · simp [CurrencySolvency.activeCash, CurrencySolvency.reclaim, CurrencySolvency.put] at c ⊢
    rw [c]

theorem append_history {t : State} (past : History p origin s) (more : History p s t) :
    History p origin t := by
  induction more with
  | nil => exact past
  | next _ step ih => exact ih.next step

/-- A canonical call can follow any tracked history. The same extra balance
and the same denominator for rounding remainders apply on both sides. -/
theorem exit_conservation {a extra : Nat} (ns : List ExitNote) (binding : Bool)
    (l : Ledger p origin) (b : Balanced p origin extra)
    (h : History p origin s) (m : Matches p s x) (inside : a ∈ p.roster)
    (positive : ∀ n ∈ ns, n.basicOK = true → 0 < n.shares) :
    let result := exitCall p.pool p.shares p.virtualUnits p.held x ns binding
    ∃ t, History p s t ∧ History p origin t ∧ Matches p t (atomicExit x result) ∧
      CreditsOnly a s t ∧ Ledger p t ∧ Balanced p t extra ∧ t.issued ≤ p.held ∧
      t.cash = t.pending + t.escrow + t.total + (p.held - t.issued) + extra := by
  obtain ⟨t, ext, mt, attribution⟩ := exit_call ns binding (.nil : History p s s) m inside positive
  have ht := append_history h ext
  obtain ⟨lt, bt⟩ := conservation l b ht
  exact ⟨t, ext, ht, mt, attribution, lt, bt, cap bt, coverage bt⟩

/-- Exercise the canonical calls at a shortfall with scaled pending units.
One note is repeated. Replacing the last fresh note with an oversized one
must roll back even the first provisional credit and nullifier. -/
theorem canonical_shortfall :
    let u := ContractRefinement.unit
    let l : CurrencySolvency.State := {
      token := 0, books := fun _ => {cash := u + 100}, pending := u, owed := 3, chain := 8 * u }
    let x := frozenLedger fixture l
    let n : ExitNote := ⟨11, 3, true, true⟩
    let call := fun v => exitCall 10 10 100000 97 x [n, n, ⟨12, v, true, true⟩] true
    let failed := atomicExit x (call 6)
    ContractRefinement.freezeHeld (u + 100) 1 3 0 10 = fixture.held ∧
    (call 5).map (fun y => (y.ledger.chain, y.ledger.owed, y.exited)) = some (0, 80, [12,11]) ∧
    second.issued * fixture.pool + second.dust = 8 * fixture.held ∧
    failed.ledger.owed = 3 ∧ failed.exited = [] ∧ failed.ledger.chain = 8 * u := by decide

-- Compose capture and exit on the same shortfall. Address 1 already has
-- three units of credit. Address 2 receives both fresh notes, once each.
example :
    let u := ContractRefinement.unit
    let l : CurrencySolvency.State := {
      token := 0, books := fun _ => {cash := u + 100}, pending := u, owed := 3, chain := 8 * u }
    let p := capture l 10 10 100000 8 1 [1, 2]
    let s := initial p (u + 100) u 0 3 (fun a => if a = 1 then 3 else 0)
    ∃ t, History p s t ∧ t.credit 1 = 3 ∧ t.credit 2 = 77 ∧ t.paid = s.paid := by
  let u := ContractRefinement.unit
  let l : CurrencySolvency.State := {
    token := 0, books := fun _ => {cash := u + 100}, pending := u, owed := 3, chain := 8 * u }
  let p := capture l 10 10 100000 8 1 [1, 2]
  let credits := fun a : Nat => if a = 1 then 3 else 0
  let n : ExitNote := ⟨11, 3, true, true⟩
  let ns : List ExitNote := [n, n, ⟨12, 5, true, true⟩]
  obtain ⟨_, m, ledger, bal⟩ := capture_start l 10 10 100000 8 1 [1, 2] credits
    (by decide) (by decide) (by decide) (by decide) (by decide)
  have positive : ∀ note ∈ ns, note.basicOK = true → 0 < note.shares := by
    intro note mem
    simp [ns] at mem
    rcases mem with rfl | rfl <;> decide
  obtain ⟨t, hist, _, mt, attr, _⟩ := exit_conservation (a := 2) ns true ledger bal
    .nil m (by decide) positive
  have result : (atomicExit (frozenLedger p l)
      (exitCall p.pool p.shares p.virtualUnits p.held (frozenLedger p l) ns true)).ledger.owed = 80 :=
    by decide
  have total : t.total = 80 := mt.2.2.2.1.symm.trans result
  refine ⟨t, hist, attr.1 1 (by decide), ?_, attr.2.1⟩
  have delta := attr.2.2.2
  change t.credit 2 + 3 = 0 + t.total at delta
  omega

end Tacit.ExodusConservation
