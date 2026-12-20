import Tacit.EntryPoints

/-! Aggregate ETH in base units at call boundaries. The history carries the
freeze snapshot alongside the financial projection of CurrencySolvency.
Amounts in the decoded lists and the outcome of transfers are inputs. -/
namespace Tacit.EthSolvency

def wei (units : Nat) := ContractRefinement.unit * units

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
  simp only [backing, kept, scheduled, land, wei, ContractRefinement.unit] at bal ⊢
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
  simp only [backing, kept, land, scheduled, wei, ContractRefinement.unit] at bal paid ⊢
  omega

def freeze (s : State) (reported : Nat) : State :=
  { s with frozen := true, pool := reported, taken := ContractRefinement.takenAtFreeze reported s.pool, issued := 0,
           held := ContractRefinement.freezeHeld s.cash s.pending s.owed (wei s.escrow) reported }

def amount (pool held units : Nat) :=
  ContractRefinement.payout pool held units

def exitNote (s : State) (units : Nat) : State :=
  let n := amount s.pool s.held units
  { s with taken := s.taken + units, owed := s.owed + n, issued := s.issued + n }

theorem freeze_cap (s : State) (reported : Nat) (ok : Sound s) (live : s.frozen = false) :
    let t := freeze s reported
    t.pool - t.taken = min reported s.pool ∧
    wei (t.pool - t.taken) ≤ t.held ∧ t.held + kept s ≤ s.cash := by
  have bal := ok.1
  have zero := (ok.2.2.2 live).1
  simp only [backing, kept, freeze, ContractRefinement.takenAtFreeze, ContractRefinement.freezeHeld, wei, ContractRefinement.unit] at bal ⊢
  omega

theorem exit_bound (pool held units : Nat) (cap : held ≤ wei pool) :
    amount pool held units ≤ wei units := by
  simpa [wei, Nat.mul_comm] using ContractRefinement.payout_le_reserved pool held units (by simpa [wei, Nat.mul_comm] using cap)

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
    refine ⟨?_, ?_, ?_, ?_⟩
    · change kept s + wei ((freeze s reported).pool - (freeze s reported).taken) ≤ s.cash
      exact Nat.le_trans (Nat.add_le_add_left limits.2.1 _) (by rw [Nat.add_comm]; exact limits.2.2)
    · exact Nat.sub_le _ _
    · exact Nat.le_trans (ContractRefinement.freezeHeld_bounds _ _ _ _ _).1 (Nat.le_of_eq (Nat.mul_comm _ _))
    · simp [freeze]
  | note u stop bound =>
    have limit := exit_bound s.pool s.held u cap
    simp [Sound, backing, kept, exitNote, wei, ContractRefinement.unit, stop] at bal cap limit ⊢
    omega
  | _ =>
    simp only [Sound, backing, kept, wei, ContractRefinement.unit] at bal cap ⊢
    all_goals exact ⟨by omega, taken, cap, live⟩

/-- Reclaim and withdrawal cannot be masked by truncated subtraction. -/
theorem cash_available (s : State) (ok : Sound s) (u n : Nat)
    (pending : u ≤ s.pending) (credit : n ≤ s.owed) :
    wei u + n ≤ s.cash := by
  have bal := ok.1
  unfold backing kept wei ContractRefinement.unit at bal
  unfold wei ContractRefinement.unit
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
    simp only [backing, freeze, ContractRefinement.takenAtFreeze, kept, wei, ContractRefinement.unit]
    omega
  | note u stop bound =>
    have limit := exit_bound s.pool s.held u ok.2.2.1
    simp only [backing, exitNote, kept, wei, ContractRefinement.unit] at limit ⊢
    omega
  | _ =>
    simp only [backing, kept, wei, ContractRefinement.unit] at bal ⊢
    omega

inductive Reachable : State → Prop where
  | start : Reachable genesis
  | next {s t : State} : Reachable s → Step s t → Reachable t

theorem solvent {s : State} (h : Reachable s) : Sound s := by
  induction h with
  | start => simp [Sound, backing, kept, genesis, wei, ContractRefinement.unit]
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
  unfold amount ContractRefinement.payout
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
        simp [empty zero, amount, ContractRefinement.payout, zero]
    | deposit _ live | force _ live => simp [Allocated, live]
    | settle _ a => simp [Allocated, land, a.1.1]
    | _ =>
      intro f
      obtain ⟨ratio, empty, bal⟩ := ih f
      refine ⟨ratio, empty, ?_⟩
      simp only [kept, wei, ContractRefinement.unit] at bal ⊢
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
    simp [Admissible, Inputs, genesis, scheduled, wei, ContractRefinement.unit]))
  have frozen := l.next (.stop _ 4 rfl)
  have returned := frozen.next (.reclaim _ 2 (by decide))
  have credited := returned.next (.refund _ 1 rfl (by decide))
  have pulled := credited.next (.withdraw _ (wei 3) (by decide))
  have last := pulled.next (.note _ 4 rfl (by decide))
  simpa [exitNote, freeze, genesis, land, scheduled, amount, wei, ContractRefinement.unit,
    ContractRefinement.payout, ContractRefinement.takenAtFreeze, ContractRefinement.freezeHeld] using last


open Tacit.EntryPoints
abbrev Ledger := CurrencySolvency.State

/-- ETH fields of the canonical ledger, all in wei. The snapshot lives in
State, since the aggregate ledger alone does not record the original reserve. -/
def Matches (s : State) (l : Ledger) : Prop :=
  CurrencySolvency.activeCash l = s.cash ∧ l.pending = wei s.pending ∧
  l.escrow = wei s.escrow ∧ l.owed = s.owed ∧
  l.chain = wei (s.pool - s.taken) ∧ l.frozen = s.frozen

variable {s : State} {l : Ledger}

theorem ledger_solvent (h : Reachable s) (m : Matches s l) : CurrencySolvency.Solvent l := by
  obtain ⟨c, p, e, o, chain, _⟩ := m
  have bal := (solvent h).1
  unfold backing kept at bal
  unfold CurrencySolvency.Solvent CurrencySolvency.liabilities
  omega

/-- In addition to setting the frozen flag, reset the counted chain amount to
the source's inChainAtFreeze. This may lower the pre-freeze ledger count. -/
def snapshotLedger (l : Ledger) (reported counted : Nat) : Ledger :=
  {l with frozen := true, chain := wei (ContractRefinement.inChainAtFreeze reported counted)}

theorem snapshot_matches (m : Matches s l) (reported : Nat) :
    Matches (freeze s reported) (snapshotLedger l reported s.pool) :=
  ⟨m.1, m.2.1, m.2.2.1, m.2.2.2.1, rfl, rfl⟩

theorem snapshot_fixed {t : State} (step : Step s t) (stop : s.frozen = true) :
    t.frozen = true ∧ t.pool = s.pool ∧ t.held = s.held ∧ s.issued ≤ t.issued := by
  cases step with
  | settle _ a => have live := a.1.1; simp [stop] at live
  | _ => simp_all [exitNote]

theorem debit_matches (m : Matches s l) (u : Nat) :
    Matches (exitNote s u) (CurrencySolvency.exodus l (wei u) (amount s.pool s.held u)) := by
  obtain ⟨c, p, e, o, chain, f⟩ := m
  simp only [Matches, exitNote, CurrencySolvency.exodus, o, chain]
  refine ⟨c, p, e, trivial, ?_, f⟩
  simp only [wei, ContractRefinement.unit]
  omega

theorem unit_bound {u v : Nat} (h : wei u ≤ wei v) : u ≤ v := by
  unfold wei ContractRefinement.unit at h
  omega

/-- A canonical exit, evaluated with this snapshot, either skips a duplicate
or extends the ETH history with exactly the decoded note amount. -/
theorem one_exit {x y : ExitState} {n : ExitNote} {paid : Bool} {shares virtual : Nat}
    (h : Reachable s) (m : Matches s x.ledger) (stop : s.frozen = true)
    (call : exitOne s.pool shares virtual s.held x n = some (y, paid)) :
    ∃ t, Reachable t ∧ Matches t y.ledger ∧ t.frozen = true ∧
      t.pool = s.pool ∧ t.held = s.held ∧ s.issued ≤ t.issued := by
  unfold exitOne at call
  split at call
  · split at call
    · have eq := congrArg Prod.fst (Option.some.inj call)
      change x = y at eq
      subst y
      exact ⟨s, h, m, stop, rfl, rfl, Nat.le_refl _⟩
    · dsimp only at call
      split at call
      · rename_i guard
        let u := noteUnits s.pool shares virtual n
        have funds : wei u ≤ x.ledger.chain := by rw [wei, Nat.mul_comm]; exact guard.2
        have limit := unit_bound (Nat.le_trans funds (Nat.le_of_eq m.2.2.2.2.1))
        have eq := congrArg Prod.fst (Option.some.inj call)
        simp only at eq
        subst y
        refine ⟨exitNote s u, h.next (.note s u stop limit), ?_, stop, rfl, rfl, Nat.le_add_right _ _⟩
        simpa only [wei, Nat.mul_comm u ContractRefinement.unit, u] using debit_matches m u
      · contradiction
  · contradiction

theorem exit_batch {x y : ExitState} {count shares virtual : Nat} (ns : List ExitNote)
    (h : Reachable s) (m : Matches s x.ledger) (stop : s.frozen = true)
    (call : exitNotes s.pool shares virtual s.held x ns = some (y, count)) :
    ∃ t, Reachable t ∧ Matches t y.ledger ∧ t.frozen = true ∧
      t.pool = s.pool ∧ t.held = s.held ∧ s.issued ≤ t.issued := by
  induction ns generalizing s x count with
  | nil =>
    simp [exitNotes] at call
    obtain ⟨rfl, _⟩ := call
    exact ⟨s, h, m, stop, rfl, rfl, Nat.le_refl _⟩
  | cons n ns ih =>
    cases first : exitOne s.pool shares virtual s.held x n with
    | none => simp [exitNotes, first] at call
    | some pair =>
      obtain ⟨z, paid⟩ := pair
      obtain ⟨mid, hm, mm, fm, pool, held, le⟩ := one_exit h m stop first
      cases rest : exitNotes s.pool shares virtual s.held z ns with
      | none => simp [exitNotes, first, rest] at call
      | some pair =>
        obtain ⟨last, k⟩ := pair
        simp [exitNotes, first, rest] at call
        obtain ⟨rfl, _⟩ := call
        rw [← pool, ← held] at rest
        obtain ⟨t, ht, mt, ft, pt, rt, lt⟩ := ih hm mm fm rest
        exact ⟨t, ht, mt, ft, pt.trans pool, rt.trans held, Nat.le_trans le lt⟩

/-- Success carries both bounds to the next call, including after mixed
duplicate and fresh notes. A rejected batch leaves the input state intact. -/
theorem exit_call {x : ExitState} (shares virtual : Nat) (ns : List ExitNote) (binding : Bool)
    (h : Reachable s) (m : Matches s x.ledger) (stop : s.frozen = true) :
    let y := atomicExit x (exitCall s.pool shares virtual s.held x ns binding)
    ∃ t, Reachable t ∧ Matches t y.ledger ∧ t.frozen = true ∧
      t.pool = s.pool ∧ t.held = s.held ∧ s.issued ≤ t.issued ∧
      CurrencySolvency.Solvent y.ledger ∧ t.issued ≤ t.held ∧
      kept t + (t.held - t.issued) ≤ t.cash := by
  have unchanged := And.intro (ledger_solvent h m) (exodus_solvency h stop)
  unfold exitCall
  split
  · cases run : exitNotes s.pool shares virtual s.held x ns with
    | none => exact ⟨s, h, m, stop, rfl, rfl, Nat.le_refl _, unchanged⟩
    | some pair =>
      obtain ⟨y, k⟩ := pair
      by_cases zero : k = 0
      · subst k
        exact ⟨s, h, m, stop, rfl, rfl, Nat.le_refl _, unchanged⟩
      · obtain ⟨t, ht, mt, ft, pt, rt, lt⟩ := exit_batch ns h m stop run
        simp only [Bind.bind, Option.bind, if_neg zero, atomicExit]
        exact ⟨t, ht, mt, ft, pt, rt, lt, ledger_solvent ht mt, exodus_solvency ht ft⟩
  · exact ⟨s, h, m, stop, rfl, rfl, Nat.le_refl _, unchanged⟩

/-- One ledger operation per summed category. These are financial totals,
not a reconstruction of the source's validated arrays or payees. -/
def settled (l : Ledger) (b : Block) : Ledger :=
  let d := CurrencySolvency.landRefund l (wei b.funded) (wei b.cost)
  let x := CurrencySolvency.credit d (wei b.exits)
  let m := CurrencySolvency.credit x (wei b.migrations)
  CurrencySolvency.withdraw (CurrencySolvency.escrowPay m (wei b.fees)) b.paid

theorem settlement_matches (m : Matches s l) (ok : Sound s) (b : Block)
    (a : Admissible s b) : Matches (land s b) (settled l b) := by
  obtain ⟨c, p, e, o, chain, f⟩ := m
  obtain ⟨⟨live, funded, cost, exits, fees⟩, paid⟩ := a
  have zero := (ok.2.2.2 live).1
  simp only [Matches, settled, CurrencySolvency.withdraw, CurrencySolvency.put,
    CurrencySolvency.credit, CurrencySolvency.landRefund, CurrencySolvency.escrowPay,
    CurrencySolvency.activeCash, land, scheduled, wei, ContractRefinement.unit,
    f, if_true] at c p e chain paid ⊢
  repeat' first | constructor | omega

/-- Two units counted, four reported. The first credit is half a unit.
Replaying its nullifier in the second batch leaves only the fresh note. -/
example :
    let l : Ledger := { token := 0, books := fun _ => { cash := wei 2 }, chain := wei 2 }
    let x : ExitState := ⟨snapshotLedger l 4 2, []⟩
    let n : ExitNote := ⟨1, 1, true, true⟩
    let held := ContractRefinement.freezeHeld (wei 2) 0 0 0 4
    let first := exitCall 4 4 1 held x [n] true
    first.map (fun y => y.ledger.owed) = some 5000000000 ∧
    (first.bind fun y => exitCall 4 4 1 held y [n, ⟨2, 1, true, true⟩] true).map
      (fun z => (z.ledger.owed, z.ledger.chain)) = some (wei 1, 0) := by decide

end Tacit.EthSolvency
