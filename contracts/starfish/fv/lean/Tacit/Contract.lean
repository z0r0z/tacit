import Std

/-!
Hand-written successful-transition model of TacitBlocksV2.sol at the commit
pinned in `source-lock.json`. All amounts in this module are
BASE TOKEN UNITS: multiply the source's inChain/pendingIn by UNIT.
No EVM, external-token, verifier, timestamp-cast or byte-encoding refinement
is claimed. See the accompanying README.md and AXIOMS.md.
-/
namespace Tacit.Contract

structure Book where
  cash : Nat := 0
  chain : Nat := 0
  pending : Nat := 0
  owed : Nat := 0
  deposited : Nat := 0
  donated : Nat := 0
  refunded : Nat := 0
  withdrawn : Nat := 0
  exited : Nat := 0
  writtenOff : Nat := 0
  /-- Cumulative `force` escrow ever posted (TacitBlocksV2.sol:942-971), in base
      units. A side channel: this value enters `cash` but never `deposited`. -/
  forced : Nat := 0
  /-- Outstanding escrow not yet paid at land (`ForcedPaid`, lines 1178-1185) or
      refunded after the freeze (`refundForced`, lines 1016-1027). -/
  escrow : Nat := 0
  deriving Repr, DecidableEq

structure State where
  book : Book := {}
  frozen : Bool := false
  deriving Repr, DecidableEq

def genesis : State := {}

/-- The three independent books: where deposits went, credits versus withdrawals,
    and physical transfers. `writtenOff` records any exodus haircut. Escrow is a
    side channel of `forced`/`escrow`: it is funded by `force`'s own `msg.value`,
    not by `deposited`, so it is added where `deposited` would otherwise be the
    sole source of `exited`/`cash`, never folded into `deposited` itself. -/
def Accounting (s : State) : Prop :=
  s.book.deposited + s.book.forced = s.book.chain + s.book.pending + s.book.exited +
    s.book.refunded + s.book.writtenOff + s.book.escrow ∧
  s.book.exited = s.book.owed + s.book.withdrawn ∧
  s.book.deposited + s.book.donated + s.book.forced =
    s.book.cash + s.book.withdrawn + s.book.refunded

def Solvent (s : State) : Prop :=
  s.book.chain + s.book.pending + s.book.owed + s.book.escrow ≤ s.book.cash

inductive Event where
  | deposit (amount : Nat)
  | land (amount : Nat)
  | credit (amount : Nat)
  | landRefund (taken back : Nat)
  | exodus (reserved paid : Nat)
  | withdraw (amount : Nat)
  | reclaim (amount : Nat)
  | donate (amount : Nat)
  | freeze
  /-- `force`'s own escrow payment (TacitBlocksV2.sol:942-971): `fee` whole value
      units, always paid in alongside the queued entry itself. -/
  | force (fee : Nat)
  /-- A landed block pays the escrow of every entry it took (not of those it passed over,
      which stays in the chain: `ForcedQueue`) to the named payee (or the lander) as a
      single lump sum (lines 1166-1185). Modeled, like
      `credit`, as a credit into `owed`: a payout pushed as the block lands
      (`_payOrCredit`, lines 1215-1229) is that credit followed at once by its
      `withdraw`, as `EntryPoints.landPushedCall_refines` shows. -/
  | escrowPay (fee : Nat)
  /-- After the freeze, `refundForced` credits one queued entry's escrow back to
      its poster (lines 1016-1027). -/
  | refundEscrow (fee : Nat)
  | other
  deriving Repr, DecidableEq

/-- These constructors model SUCCESSFUL calls only. Guard failures/reverts leave
    state unchanged. Splitting a balance as amount + rest is equivalent to the
    checked subtraction in successful Solidity calls. The exodus constructor
    assumes the separately checked frozen scaling pays at most the reserve. -/
inductive Step : State → Event → State → Prop
  | deposit (s : State) (n : Nat) (live : s.frozen = false) :
      Step s (.deposit n) { s with book := { s.book with
        cash := s.book.cash + n, pending := s.book.pending + n,
        deposited := s.book.deposited + n } }
  /-- Exact-cost special case; current overfunded land uses `landRefund`. -/
  | land (s : State) (n rest : Nat) (live : s.frozen = false)
      (enough : s.book.pending = n + rest) :
      Step s (.land n) { s with book := { s.book with
        pending := rest, chain := s.book.chain + n } }
  /-- A landed deposit (TacitBlocksV2.sol:1104-1126): of its `taken + back`
      pending, the pool's `taken` (`Pool::cost`) moves to the chain and the
      `back` is credited to the refund address's `owed`, as an exit's payout. -/
  | landRefund (s : State) (taken back rest : Nat) (live : s.frozen = false)
      (enough : s.book.pending = taken + back + rest) :
      Step s (.landRefund taken back) { s with book := { s.book with
        pending := rest, chain := s.book.chain + taken,
        owed := s.book.owed + back, exited := s.book.exited + back } }
  | credit (s : State) (n rest : Nat) (live : s.frozen = false)
      (enough : s.book.chain = n + rest) :
      Step s (.credit n) { s with book := { s.book with
        chain := rest, owed := s.book.owed + n, exited := s.book.exited + n } }
  | exodus (s : State) (paid lost rest : Nat) (frozen : s.frozen = true)
      (enough : s.book.chain = paid + lost + rest) :
      Step s (.exodus (paid + lost) paid) { s with book := { s.book with
        chain := rest, owed := s.book.owed + paid, exited := s.book.exited + paid,
        writtenOff := s.book.writtenOff + lost } }
  | withdraw (s : State) (n restOwed restCash : Nat)
      (credit : s.book.owed = n + restOwed) (cash : s.book.cash = n + restCash) :
      Step s (.withdraw n) { s with book := { s.book with
        owed := restOwed, cash := restCash, withdrawn := s.book.withdrawn + n } }
  | reclaim (s : State) (n restPending restCash : Nat)
      (pending : s.book.pending = n + restPending) (cash : s.book.cash = n + restCash) :
      Step s (.reclaim n) { s with book := { s.book with
        pending := restPending, cash := restCash, refunded := s.book.refunded + n } }
  | donate (s : State) (n : Nat) :
      Step s (.donate n) { s with book := { s.book with
        cash := s.book.cash + n, donated := s.book.donated + n } }
  | freeze (s : State) (live : s.frozen = false) :
      Step s .freeze { s with frozen := true }
  | force (s : State) (fee : Nat) (live : s.frozen = false) :
      Step s (.force fee) { s with book := { s.book with
        cash := s.book.cash + fee, escrow := s.book.escrow + fee,
        forced := s.book.forced + fee } }
  /-- land's lump escrow payout (TacitBlocksV2.sol:1166-1185): credited like any
      other exit, but drawn from `escrow`/backed by `forced`, not `pending`/`chain`. -/
  | escrowPay (s : State) (fee rest : Nat) (live : s.frozen = false)
      (enough : s.book.escrow = fee + rest) :
      Step s (.escrowPay fee) { s with book := { s.book with
        escrow := rest, owed := s.book.owed + fee, exited := s.book.exited + fee } }
  /-- refundForced (TacitBlocksV2.sol:1016-1027): only after the freeze, same
      credit-into-owed shape as `escrowPay`, backed by `forced` the same way. -/
  | refundEscrow (s : State) (fee rest : Nat) (frozen : s.frozen = true)
      (enough : s.book.escrow = fee + rest) :
      Step s (.refundEscrow fee) { s with book := { s.book with
        escrow := rest, owed := s.book.owed + fee, exited := s.book.exited + fee } }
  | other (s : State) : Step s .other s

theorem accounting_preserved {s t : State} {e : Event}
    (h : Step s e t) (ha : Accounting s) : Accounting t := by
  cases h <;> simp_all [Accounting] <;> omega

theorem accounting_implies_solvency {s : State} (h : Accounting s) : Solvent s := by
  unfold Accounting at h
  unfold Solvent
  omega

theorem solvency_preserved {s t : State} {e : Event}
    (h : Step s e t) (hs : Solvent s) : Solvent t := by
  cases h <;> simp_all [Solvent] <;> omega

inductive Reachable : State → Prop
  | init : Reachable genesis
  | next {s t : State} {e : Event} (past : Reachable s) (step : Step s e t) : Reachable t

theorem reachable_accounting {s : State} (h : Reachable s) : Accounting s := by
  induction h with
  | init => simp [Accounting, genesis]
  | next past step ih => exact accounting_preserved step ih

/-- Arbitrarily many successful modeled calls preserve escrow solvency. -/
theorem reachable_solvency {s : State} (h : Reachable s) : Solvent s :=
  accounting_implies_solvency (reachable_accounting h)

/-- All normal/migration/exodus and deposit-refund credits, including withdrawn ones
    and escrow payouts (`escrowPay`/`refundEscrow`), never exceed deposits plus
    everything ever force-escrowed. Donations do not mint additional chain credit,
    and escrow payouts are exits not funded by deposits: `forced` is the term that
    makes the bound hold once `force`/`escrowPay`/`refundEscrow` are in play. -/
theorem exits_never_exceed_deposits {s : State} (h : Reachable s) :
    s.book.exited ≤ s.book.deposited + s.book.forced := by
  have ha := reachable_accounting h
  unfold Accounting at ha
  omega

theorem paid_never_exceeds_deposits {s : State} (h : Reachable s) :
    s.book.withdrawn + s.book.refunded ≤ s.book.deposited + s.book.forced := by
  have ha := reachable_accounting h
  unfold Accounting at ha
  omega

/-- `force` (TacitBlocksV2.sol:943) and the land-time escrow payout `escrowPay`
    (part of `land`, lines 1166-1185) both require the chain live. `refundEscrow`
    (`refundForced`, lines 1016-1027) is the opposite: it requires the freeze, so it
    is deliberately absent here. -/
def RequiresLive : Event → Prop
  | .deposit _ | .land _ | .landRefund _ _ | .credit _ | .force _ | .escrowPay _ => True
  | _ => False

theorem freeze_is_monotone {s t : State} {e : Event}
    (h : Step s e t) (hf : s.frozen = true) : t.frozen = true := by
  cases h <;> simp_all

theorem freeze_closes_live_entries {s t : State} {e : Event}
    (h : Step s e t) (hf : s.frozen = true) : ¬ RequiresLive e := by
  cases h <;> simp_all [RequiresLive]

inductive Execution : State → List Event → State → Prop
  | nil (s : State) : Execution s [] s
  | cons {s m t : State} {e : Event} {es : List Event}
      (head : Step s e m) (tail : Execution m es t) : Execution s (e :: es) t

theorem freeze_persists_for_entire_execution {s t : State} {es : List Event}
    (h : Execution s es t) (hf : s.frozen = true) : t.frozen = true := by
  induction h with
  | nil => exact hf
  | cons head tail ih => exact ih (freeze_is_monotone head hf)

/-! Pending-slot consumption models the common deletion used by `land` and
`reclaim` (source: `reclaim` line 830 and `land` line 1109). A later NEW deposit at the same
key is a new funded instance; permanent key tombstones are not claimed. -/

abbrev Pending := Nat → Option Nat

def erasePending (p : Pending) (key : Nat) : Pending :=
  fun k => if k = key then none else p k

def consumePending (p : Pending) (key : Nat) : Option (Pending × Nat) :=
  match p key with
  | none => none
  | some amount => some (erasePending p key, amount)

theorem consume_clears_slot {p q : Pending} {key amount : Nat}
    (h : consumePending p key = some (q, amount)) : q key = none := by
  unfold consumePending at h
  cases hp : p key with
  | none => simp [hp] at h
  | some n =>
      simp only [hp, Option.some.injEq, Prod.mk.injEq] at h
      rw [← h.1]
      simp [erasePending]

theorem consume_pays_recorded_amount {p q : Pending} {key amount : Nat}
    (h : consumePending p key = some (q, amount)) : p key = some amount := by
  unfold consumePending at h
  cases hp : p key with
  | none => simp [hp] at h
  | some n =>
      simp only [hp, Option.some.injEq, Prod.mk.injEq] at h
      rw [h.2]

/-- A pending instance consumed by reclaim OR land cannot be consumed again. -/
theorem reclaim_cannot_pay_twice {p q : Pending} {key amount : Nat}
    (h : consumePending p key = some (q, amount)) : consumePending q key = none := by
  simp [consumePending, consume_clears_slot h]

theorem consume_keeps_other_slots {p q : Pending} {key amount other : Nat}
    (h : consumePending p key = some (q, amount)) (hne : other ≠ key) :
    q other = p other := by
  unfold consumePending at h
  cases hp : p key with
  | none => simp [hp] at h
  | some n =>
      simp only [hp, Option.some.injEq, Prod.mk.injEq] at h
      rw [← h.1]
      simp [erasePending, hne]

structure Binding where
  committedAt : Nat
  destination : Nat
  boundAt : Nat
  deriving Repr, DecidableEq

/-- Models eligible reveals only; eligibility (commit exists, delay, valid address,
    authenticated owner) is a separate source guard. Ties preserve the incumbent. -/
def bind (current : Option Binding) (candidate : Binding) : Option Binding :=
  match current with
  | none => some candidate
  | some old => if candidate.committedAt < old.committedAt then some candidate else none

theorem bind_only_replaces_with_earlier {old candidate result : Binding}
    (h : bind (some old) candidate = some result) :
    result = candidate ∧ candidate.committedAt < old.committedAt := by
  simp only [bind] at h
  split at h
  · rename_i ht
    exact ⟨(Option.some.inj h).symm, ht⟩
  · contradiction

theorem bind_refuses_ties_or_later (old candidate : Binding)
    (h : old.committedAt ≤ candidate.committedAt) : bind (some old) candidate = none := by
  simp [bind, Nat.not_lt.mpr h]

def keepEarliest (old candidate : Binding) : Binding :=
  if candidate.committedAt < old.committedAt then candidate else old

theorem keepEarliest_agrees_with_bind (old candidate : Binding) :
    (bind (some old) candidate).getD old = keepEarliest old candidate := by
  by_cases h : candidate.committedAt < old.committedAt <;> simp [bind, keepEarliest, h]

theorem keepEarliest_no_later (old candidate : Binding) :
    (keepEarliest old candidate).committedAt ≤ old.committedAt ∧
    (keepEarliest old candidate).committedAt ≤ candidate.committedAt := by
  unfold keepEarliest
  split <;> simp_all <;> omega

def bindRun (current : Binding) : List Binding → Binding
  | [] => current
  | candidate :: rest => bindRun (keepEarliest current candidate) rest

theorem bindRun_no_later_than_initial (initial : Binding) (reveals : List Binding) :
    (bindRun initial reveals).committedAt ≤ initial.committedAt := by
  induction reveals generalizing initial with
  | nil => simp [bindRun]
  | cons candidate rest ih =>
      have h1 := ih (keepEarliest initial candidate)
      have h2 := (keepEarliest_no_later initial candidate).1
      simp only [bindRun]
      omega

/-- Over arbitrarily many eligible reveals, the retained timestamp is no later
    than ANY revealed commitment. Unrevealed commitments are not considered. -/
theorem bindRun_honours_earliest (initial : Binding) (reveals : List Binding)
    {candidate : Binding} (h : candidate ∈ reveals) :
    (bindRun initial reveals).committedAt ≤ candidate.committedAt := by
  induction reveals generalizing initial with
  | nil => simp at h
  | cons first rest ih =>
      simp only [List.mem_cons] at h
      rcases h with rfl | hrest
      · have h1 := bindRun_no_later_than_initial (keepEarliest initial candidate) rest
        have h2 := (keepEarliest_no_later initial candidate).2
        simp only [bindRun]
        omega
      · exact ih (keepEarliest initial first) hrest

/-- A landed deposit with a refund keeps escrow solvent and accounted, and
moves exactly `taken + back` out of pending: nothing paid is created or lost. -/
theorem landRefund_moves_exactly_paid {s t : State} {taken back : Nat}
    (h : Step s (.landRefund taken back) t) :
    t.book.chain + t.book.owed + t.book.pending =
      s.book.chain + s.book.owed + s.book.pending := by
  cases h
  simp only
  omega

/-- Owed refunds are liabilities, not an external transfer at landing. -/
theorem landRefund_no_external_payment {s t : State} {taken back : Nat}
    (h : Step s (.landRefund taken back) t) :
    t.book.cash = s.book.cash ∧ t.book.withdrawn = s.book.withdrawn ∧
    t.book.refunded = s.book.refunded := by
  cases h
  simp

theorem landRefund_credits_exact_excess {s t : State} {taken back : Nat}
    (h : Step s (.landRefund taken back) t) :
    t.book.owed = s.book.owed + back ∧
    t.book.chain = s.book.chain + taken ∧
    t.book.pending + taken + back = s.book.pending := by
  cases h <;> simp_all <;> omega

end Tacit.Contract
