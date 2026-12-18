import Std

/- Aggregate ETH accounting for TacitBlocksV2.sol at 18df60f57.
   Natural numbers, successful transitions, decoded amounts. See README. -/
namespace BetaETH

def wei (units : Nat) := 10000000000 * units

structure State where
  cash : Nat       -- contract ETH balance in wei
  pending : Nat    -- pendingIn, units
  pool : Nat       -- pool word, units
  escrow : Nat     -- forcedEscrow, units (includes passed-over fees)
  owed : Nat       -- totalOwed, wei
  frozen : Bool
  taken : Nat      -- exodusTaken, units
  held : Nat       -- exodusHeld snapshot, wei
  issued : Nat     -- ghost cumulative exodus credits, wei

def genesis : State := ⟨0, 0, 0, 0, 0, false, 0, 0, 0⟩
def kept (s : State) := wei s.pending + s.owed + wei s.escrow
def backing (s : State) := kept s + wei (s.pool - s.taken)
def Sound (s : State) : Prop :=
  backing s ≤ s.cash ∧ s.taken ≤ s.pool ∧ s.held ≤ wei s.pool ∧
    (s.frozen = false → s.taken = 0 ∧ s.held = 0)

/-- Per-asset sums for a block. All fields in units except paid (wei).
    fees counts taken entries only. Passed-over entries leave no debit. -/
structure Block where
  funded : Nat
  cost : Nat
  exits : Nat
  migrations : Nat
  fees : Nat
  paid : Nat

def scheduled (b : Block) :=
  wei (b.funded - b.cost) + wei b.exits + wei b.migrations + wei b.fees

def Inputs (s : State) (b : Block) : Prop :=
  s.frozen = false ∧ b.funded ≤ s.pending ∧ b.cost ≤ b.funded ∧
  b.exits + b.migrations ≤ s.pool + b.cost ∧ b.fees ≤ s.escrow

def Admissible (s : State) (b : Block) := Inputs s b ∧ b.paid ≤ scheduled b

def land (s : State) (b : Block) : State :=
  { s with
    pending := s.pending - b.funded
    pool := s.pool + b.cost - b.exits - b.migrations
    escrow := s.escrow - b.fees
    cash := s.cash - b.paid
    owed := s.owed + (scheduled b - b.paid) }

/-- Funding follows from the pre-landing books without any premise on the
    transfer outcomes. The reserve is what remains besides old credits. -/
theorem prefunded (s : State) (b : Block) (ok : Sound s) (inputs : Inputs s b) :
    s.owed + scheduled b + (wei (land s b).pool + wei (land s b).pending +
      wei (land s b).escrow) ≤ s.cash := by
  have bal := ok.1
  obtain ⟨active, _, _, _, _⟩ := inputs
  have zero := (ok.2.2.2 active).1
  simp only [backing, kept, scheduled, land, wei] at bal ⊢
  omega

/-- Cash paid out and the increase in credit together use the schedule. -/
theorem landing_budget (s : State) (b : Block) (ok : Sound s) (a : Admissible s b) :
    let t := land s b
    scheduled b + wei t.pool + wei t.pending + wei t.escrow + s.owed = backing s ∧
    scheduled b ≤ s.cash ∧ t.cash + b.paid = s.cash ∧
    backing t + b.paid = backing s ∧ t.owed + b.paid = s.owed + scheduled b := by
  obtain ⟨bal, _, _, live⟩ := ok
  obtain ⟨⟨active, _, _, _, _⟩, paid⟩ := a
  have zero := (live active).1
  simp only [backing, kept, land, scheduled, wei] at bal paid ⊢
  omega

def freeze (s : State) (reported : Nat) : State :=
  { s with frozen := true, pool := reported, taken := reported - s.pool, issued := 0,
           held := min (s.cash - kept s) (wei reported) }

def amount (pool held units : Nat) :=
  if pool = 0 then 0 else units * held / pool

def exitNote (s : State) (units : Nat) : State :=
  let n := amount s.pool s.held units
  { s with taken := s.taken + units, owed := s.owed + n, issued := s.issued + n }

theorem freeze_cap (s : State) (reported : Nat) (ok : Sound s) (live : s.frozen = false) :
    let t := freeze s reported
    t.pool - t.taken = min reported s.pool ∧
    wei (t.pool - t.taken) ≤ t.held ∧ t.held + kept s ≤ s.cash := by
  have bal := ok.1
  have zero := (ok.2.2.2 live).1
  simp only [backing, freeze, wei] at bal ⊢
  omega

theorem exit_bound (pool held units : Nat) (cap : held ≤ wei pool) :
    amount pool held units ≤ wei units := by
  unfold amount
  split
  · exact Nat.zero_le _
  · apply Nat.div_le_of_le_mul
    exact Nat.le_trans (Nat.mul_le_mul_left units cap)
      (by simp [wei, Nat.mul_comm, Nat.mul_left_comm, Nat.mul_assoc])

inductive Step : State → State → Prop where
  | deposit (s : State) (u : Nat) (live : s.frozen = false) :
      Step s { s with cash := s.cash + wei u, pending := s.pending + u }
  | reclaim (s : State) (u : Nat) (bound : u ≤ s.pending) :
      Step s { s with cash := s.cash - wei u, pending := s.pending - u }
  | force (s : State) (u : Nat) (live : s.frozen = false) :
      Step s { s with cash := s.cash + wei u, escrow := s.escrow + u }
  | settle (s : State) (b : Block) (a : Admissible s b) : Step s (land s b)
  | refund (s : State) (u : Nat) (stop : s.frozen = true) (bound : u ≤ s.escrow) :
      Step s { s with escrow := s.escrow - u, owed := s.owed + wei u }
  | withdraw (s : State) (n : Nat) (bound : n ≤ s.owed) :
      Step s { s with cash := s.cash - n, owed := s.owed - n }
  | stop (s : State) (reported : Nat) (live : s.frozen = false) :
      Step s (freeze s reported)
  | note (s : State) (u : Nat) (stop : s.frozen = true) (bound : u ≤ s.pool - s.taken) :
      Step s (exitNote s u)
  | donate (s : State) (n : Nat) : Step s { s with cash := s.cash + n }
  | unchanged (s : State) : Step s s

theorem preserves {s t : State} (ok : Sound s) (h : Step s t) : Sound t := by
  obtain ⟨bal, taken, cap, live⟩ := ok
  have old : Sound s := ⟨bal, taken, cap, live⟩
  cases h with
  | settle b a =>
    have budget := (landing_budget s b old a).2.2
    have active := a.1.1
    obtain ⟨zero, empty⟩ := live active
    refine ⟨by omega, ?_, ?_, ?_⟩ <;> simp [land, zero, empty]
  | stop reported active =>
    have limits := freeze_cap s reported old active
    simp only [freeze] at limits
    simp [Sound, backing, kept, freeze] at *
    omega
  | note u stop bound =>
    have limit := exit_bound s.pool s.held u cap
    simp [Sound, backing, kept, exitNote, wei, stop] at bal cap limit ⊢
    omega
  | _ =>
    simp only [Sound, backing, kept, wei] at bal cap ⊢
    all_goals exact ⟨by omega, taken, cap, live⟩

/-- Reclaim and withdrawal cannot be masked by truncated subtraction. -/
theorem cash_available (s : State) (ok : Sound s) (u n : Nat)
    (pending : u ≤ s.pending) (credit : n ≤ s.owed) :
    wei u + n ≤ s.cash := by
  have bal := ok.1
  unfold backing kept wei at bal
  unfold wei
  omega

/-- Funds outside the counted obligations never subsidize a modeled step.
    New donations, a smaller reported pool and rounding may increase slack. -/
theorem slack_preserved {s t : State} (ok : Sound s) (h : Step s t) :
    s.cash - backing s ≤ t.cash - backing t := by
  have bal := ok.1
  cases h with
  | settle b a =>
    have budget := (landing_budget s b ok a).2.2
    omega
  | stop reported active =>
    have zero := (ok.2.2.2 active).1
    simp only [backing, freeze, kept, wei]
    omega
  | note u stop bound =>
    have limit := exit_bound s.pool s.held u ok.2.2.1
    simp only [backing, exitNote, kept, wei] at limit ⊢
    omega
  | _ =>
    simp only [backing, kept, wei] at bal ⊢
    omega

inductive Reachable : State → Prop where
  | start : Reachable genesis
  | next {s t : State} : Reachable s → Step s t → Reachable t

theorem solvent {s : State} (h : Reachable s) : Sound s := by
  induction h with
  | start => simp [Sound, backing, kept, genesis, wei]
  | next _ step ih => exact preserves ih step

/-- No claim on the exodus reserve before freeze. Afterwards track both
    proportional rounding and the unspent part of the original allocation. -/
def Allocated (s : State) : Prop :=
  s.frozen = true →
    s.issued * s.pool ≤ s.taken * s.held ∧
    (s.pool = 0 → s.issued = 0) ∧
    kept s + s.held ≤ s.cash + s.issued

theorem rounded (pool held u : Nat) :
    amount pool held u * pool ≤ u * held := by
  unfold amount
  split
  · simp
  · exact Nat.div_mul_le_self _ _

theorem allocation_history {s : State} (h : Reachable s) : Allocated s := by
  induction h with
  | start => simp [Allocated, genesis]
  | @next s t prev step ih =>
    have ok := solvent prev
    cases step with
    | stop reported live =>
      have cap := (freeze_cap s reported ok live).2.2
      simp [Allocated, freeze, kept] at cap ⊢
      omega
    | note u stop bound =>
      obtain ⟨ratio, empty, bal⟩ := ih stop
      intro _
      simp only [exitNote, kept] at bal ⊢
      refine ⟨?_, ?_, by omega⟩
      · rw [Nat.add_mul, Nat.add_mul]
        exact Nat.add_le_add ratio (rounded _ _ _)
      · intro zero
        simp [empty zero, amount, zero]
    | deposit _ live | force _ live => simp [Allocated, live]
    | settle _ a => simp [Allocated, land, a.1.1]
    | _ =>
      intro f
      obtain ⟨ratio, empty, bal⟩ := ih f
      refine ⟨ratio, empty, ?_⟩
      simp only [kept, wei] at bal ⊢
      omega

theorem exodus_solvency {s : State} (h : Reachable s) (stop : s.frozen = true) :
    s.issued ≤ s.held ∧ kept s + (s.held - s.issued) ≤ s.cash := by
  obtain ⟨ratio, empty, bal⟩ := allocation_history h stop
  have bound : s.issued ≤ s.held := by
    by_cases zero : s.pool = 0
    · simp [empty zero]
    · have le := Nat.le_trans ratio (Nat.mul_le_mul_right s.held (solvent h).2.1)
      rw [Nat.mul_comm s.pool s.held] at le
      exact Nat.le_of_mul_le_mul_right le (by omega)
  exact ⟨bound, by omega⟩

/-- A witness for the aggregate relation, not a claim about reachable EVM
    storage. Numbers are small to make the reserve arithmetic transparent. -/
theorem worked_history :
    Reachable ⟨wei 5, 0, 4, 1, wei 4, true, 4, wei 4, wei 4⟩ := by
  have d := Reachable.next .start (.deposit genesis 12 rfl)
  have f := d.next (.force _ 3 rfl)
  -- 10 funded, 8 taken, 2 exits, 2 migrations, 1 fee. Of 7 due, 5 paid.
  have l := f.next (.settle _ ⟨10, 8, 2, 2, 1, wei 5⟩ (by
    simp [Admissible, Inputs, genesis, scheduled, wei]))
  have frozen := l.next (.stop _ 4 rfl)
  have returned := frozen.next (.reclaim _ 2 (by decide))
  have credited := returned.next (.refund _ 1 rfl (by decide))
  have pulled := credited.next (.withdraw _ (wei 3) (by decide))
  exact pulled.next (.note _ 4 rfl (by decide))

end BetaETH
