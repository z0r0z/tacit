import Tacit.ContractRefinement

/-!
# Currency-aware successful and reverting contract histories

Source-directed financial projection of TacitBlocksV2.sol at the commit
pinned in `source-lock.json`. All amounts here are base token
units. Apply one instance per asset; only TAC has a currency-replacement step.
Every physical balance, funding receipt, donation and payout is indexed by
actual token identity. Replacing TAC mints liability backing in a fresh token
and leaves the old token's entire ledger unchanged.

This is a contract-model theorem. Authentication, EVM rollback and exact token
transfer/creation effects are explicit implementation boundaries. The model
excludes unrecorded negative rebases and malicious transfers that debit more
than requested. It does not price or add balances of different currencies.
-/
namespace Tacit.CurrencySolvency

structure CashBook where
  cash : Nat := 0
  received : Nat := 0
  minted : Nat := 0
  donated : Nat := 0
  paid : Nat := 0
  deriving Repr, DecidableEq

structure State where
  token : Nat
  books : Nat → CashBook
  chain : Nat := 0
  pending : Nat := 0
  owed : Nat := 0
  /-- Outstanding `force` escrow (TacitBlocksV2.sol:261, `forcedEscrow`), in base
      units. Real only for the ETH instance; every other asset's history simply
      never emits `.force`/`.escrowPay`/`.refundForced`, so this stays 0 there. -/
  escrow : Nat := 0
  frozen : Bool := false

/-- Cash conservation for a single physical currency. -/
def Balanced (b : CashBook) : Prop :=
  b.cash + b.paid = b.received + b.minted + b.donated

def AllBalanced (s : State) : Prop := ∀ currency, Balanced (s.books currency)

def liabilities (s : State) : Nat := s.chain + s.pending + s.owed + s.escrow

def activeCash (s : State) : Nat := (s.books s.token).cash

def Solvent (s : State) : Prop := liabilities s ≤ activeCash s

def genesis (original : Nat) : State := ⟨original, fun _ => {}, 0, 0, 0, 0, false⟩

def put (s : State) (currency : Nat) (b : CashBook) : State :=
  {s with books := fun k => if k = currency then b else s.books k}

def deposit (s : State) (n : Nat) : State :=
  {put s s.token {s.books s.token with
    cash := activeCash s + n, received := (s.books s.token).received + n}
    with pending := s.pending + n}

def land (s : State) (n : Nat) : State :=
  {s with pending := s.pending - n, chain := s.chain + n}

/-- The deposit's funded amount leaves pending; only its ceiling cost enters
chain, while the funded excess becomes an owed refund. Both inputs are BASE
units. The successful constructor requires `taken ≤ funded`. -/
def landRefund (s : State) (funded taken : Nat) : State :=
  {s with
    pending := s.pending - funded, chain := s.chain + taken,
    owed := s.owed + (funded - taken)}

def credit (s : State) (n : Nat) : State :=
  {s with chain := s.chain - n, owed := s.owed + n}

def exodus (s : State) (reserve paid : Nat) : State :=
  {s with chain := s.chain - reserve, owed := s.owed + paid}

def withdraw (s : State) (n : Nat) : State :=
  {put s s.token {s.books s.token with
    cash := activeCash s - n, paid := (s.books s.token).paid + n}
    with owed := s.owed - n}

def reclaim (s : State) (n : Nat) : State :=
  {put s s.token {s.books s.token with
    cash := activeCash s - n, paid := (s.books s.token).paid + n}
    with pending := s.pending - n}

def donate (s : State) (n : Nat) : State :=
  put s s.token {s.books s.token with
    cash := activeCash s + n, donated := (s.books s.token).donated + n}

/-- `force`'s own escrow payment (TacitBlocksV2.sol:942-971): `fee` whole value
units arrive as real `msg.value`, counted as `received` in the active token's
cash book exactly like a deposit, and held in `escrow` until land or freeze. -/
def force (s : State) (fee : Nat) : State :=
  {put s s.token {s.books s.token with
    cash := activeCash s + fee, received := (s.books s.token).received + fee}
    with escrow := s.escrow + fee}

/-- land's lump escrow payout (TacitBlocksV2.sol:1166-1185): a credit into
`owed`, drawn from `escrow`, exactly as `escrowPay` does in `Contract.lean`. -/
def escrowPay (s : State) (fee : Nat) : State :=
  {s with escrow := s.escrow - fee, owed := s.owed + fee}

/-- `refundForced` (TacitBlocksV2.sol:1016-1027): the same credit-into-owed shape
as `escrowPay`, available only after the freeze. -/
def refundForced (s : State) (fee : Nat) : State :=
  {s with escrow := s.escrow - fee, owed := s.owed + fee}

/-- Current source supply excludes pending deposits; its guard requires zero.
The new token is created with exactly this minted balance. -/
def switch (s : State) (replacement : Nat) : State :=
  {put s replacement {cash := s.chain + s.owed, minted := s.chain + s.owed}
    with token := replacement}

inductive Event where
  | deposit (n : Nat)
  | land (n : Nat)
  | landRefund (funded taken : Nat)
  | credit (n : Nat)
  | exodus (reserve paid : Nat)
  | withdraw (n : Nat)
  | reclaim (n : Nat)
  | donate (n : Nat)
  | freeze
  | force (fee : Nat)
  | escrowPay (fee : Nat)
  | refundForced (fee : Nat)
  | switchTac
  | reverted
  | other
  deriving Repr, DecidableEq

/-- Successful financial projections. Failure of a checked guard, external
call, or later check in the same EVM transaction is modeled by `reverted`.
`fresh` is the fresh-token/no-earlier-token-ledger boundary of creation. -/
inductive Step (original replacement : Nat) : State → Event → State → Prop
  | deposit (s : State) (n : Nat) (live : s.frozen = false) :
      Step original replacement s (.deposit n) (deposit s n)
  | land (s : State) (n : Nat) (live : s.frozen = false) (funded : n ≤ s.pending) :
      Step original replacement s (.land n) (land s n)
  | landRefund (s : State) (funded taken : Nat) (live : s.frozen = false)
      (record : funded ≤ s.pending) (covers : taken ≤ funded) :
      Step original replacement s (.landRefund funded taken) (landRefund s funded taken)
  | credit (s : State) (n : Nat) (live : s.frozen = false) (funded : n ≤ s.chain) :
      Step original replacement s (.credit n) (credit s n)
  | exodus (s : State) (reserve paid : Nat) (frozen : s.frozen = true)
      (funded : reserve ≤ s.chain) (cap : paid ≤ reserve) :
      Step original replacement s (.exodus reserve paid) (exodus s reserve paid)
  | withdraw (s : State) (n : Nat) (credit : n ≤ s.owed) (cash : n ≤ activeCash s) :
      Step original replacement s (.withdraw n) (withdraw s n)
  | reclaim (s : State) (n : Nat) (record : n ≤ s.pending) (cash : n ≤ activeCash s) :
      Step original replacement s (.reclaim n) (reclaim s n)
  | donate (s : State) (n : Nat) : Step original replacement s (.donate n) (donate s n)
  | freeze (s : State) (live : s.frozen = false) :
      Step original replacement s .freeze {s with frozen := true}
  | force (s : State) (fee : Nat) (live : s.frozen = false) :
      Step original replacement s (.force fee) (force s fee)
  | escrowPay (s : State) (fee : Nat) (live : s.frozen = false) (funded : fee ≤ s.escrow) :
      Step original replacement s (.escrowPay fee) (escrowPay s fee)
  | refundForced (s : State) (fee : Nat) (frozen : s.frozen = true) (funded : fee ≤ s.escrow) :
      Step original replacement s (.refundForced fee) (refundForced s fee)
  /-- `live` is `switchTac`'s `if (frozen) revert Frozen()` (TacitBlocksV2.sol:749): never after the
      freeze, since an exodus is paid in the token the chain held when it froze.
      `different` is the constructor's `switched == tac` check (`BadToken`) and `initial`
      is `tacToken != SWITCHED_TAC` (`Switched`): the token is always one of the two.
      `escrow : s.escrow = 0` is not a Solidity guard: TAC's own `force` escrow
      is structurally always 0 (escrow is ETH-only), same role as `pending`. -/
  | switchTac (s : State) (live : s.frozen = false) (initial : s.token = original)
      (pending : s.pending = 0) (escrow : s.escrow = 0) (different : replacement ≠ original)
      (fresh : s.books replacement = {}) :
      Step original replacement s .switchTac (switch s replacement)
  | reverted (s : State) : Step original replacement s .reverted s
  | other (s : State) : Step original replacement s .other s

theorem put_balanced (s : State) (currency : Nat) (b : CashBook)
    (hs : AllBalanced s) (hb : Balanced b) : AllBalanced (put s currency b) := by
  intro k
  by_cases h : k = currency
  · simpa [put, h] using hb
  · simpa [put, h] using hs k

theorem deposit_balanced (s : State) (n : Nat) (h : AllBalanced s) :
    AllBalanced (deposit s n) := by
  have hb := h s.token
  have hh := put_balanced s s.token
    {s.books s.token with cash := activeCash s + n, received := (s.books s.token).received + n}
    h (by simp only [Balanced, activeCash] at *; omega)
  exact hh

theorem withdraw_balanced (s : State) (n : Nat) (cash : n ≤ activeCash s)
    (h : AllBalanced s) : AllBalanced (withdraw s n) := by
  have hb := h s.token
  exact put_balanced s s.token _ h (by simp only [Balanced, activeCash] at *; omega)

theorem reclaim_balanced (s : State) (n : Nat) (cash : n ≤ activeCash s)
    (h : AllBalanced s) : AllBalanced (reclaim s n) := by
  have hb := h s.token
  exact put_balanced s s.token _ h (by simp only [Balanced, activeCash] at *; omega)

theorem donate_balanced (s : State) (n : Nat) (h : AllBalanced s) :
    AllBalanced (donate s n) := by
  have hb := h s.token
  exact put_balanced s s.token _ h (by simp only [Balanced, activeCash] at *; omega)

theorem switch_balanced (s : State) (replacement : Nat) (h : AllBalanced s) :
    AllBalanced (switch s replacement) := by
  exact put_balanced s replacement _ h (by simp [Balanced])

/-- `force`'s own `msg.value` lands in the active token's cash book exactly
like a deposit: it is `received`, never `minted` or `donated`. -/
theorem force_balanced (s : State) (fee : Nat) (h : AllBalanced s) :
    AllBalanced (force s fee) := by
  have hb := h s.token
  exact put_balanced s s.token
    {s.books s.token with cash := activeCash s + fee, received := (s.books s.token).received + fee}
    h (by simp only [Balanced, activeCash] at *; omega)

theorem step_preserves_currency_accounting {original replacement : Nat}
    {s t : State} {event : Event} (h : Step original replacement s event t)
    (balanced : AllBalanced s) : AllBalanced t := by
  cases h with
  | deposit n _ => exact deposit_balanced _ n balanced
  | land => exact balanced
  | landRefund => exact balanced
  | credit => exact balanced
  | exodus => exact balanced
  | withdraw n _ hc => exact withdraw_balanced _ n hc balanced
  | reclaim n _ hc => exact reclaim_balanced _ n hc balanced
  | donate n => exact donate_balanced _ n balanced
  | freeze => exact balanced
  | force fee _ => exact force_balanced _ fee balanced
  | escrowPay => exact balanced
  | refundForced => exact balanced
  | switchTac _ _ _ _ _ => exact switch_balanced _ replacement balanced
  | reverted => exact balanced
  | other => exact balanced

theorem step_preserves_solvency {original replacement : Nat}
    {s t : State} {event : Event} (h : Step original replacement s event t)
    (solvent : Solvent s) : Solvent t := by
  cases h <;> simp_all [Solvent, liabilities, activeCash, deposit, land, landRefund, credit,
    exodus, withdraw, reclaim, donate, switch, put, force, escrowPay, refundForced] <;> omega

/-- A withdrawal's cash sufficiency follows from backing and its credit bound.
It need not be assumed independently when applying the successful model. -/
theorem owed_is_payable (s : State) (n : Nat) (h : Solvent s) (owed : n ≤ s.owed) :
    n ≤ activeCash s := by
  unfold Solvent liabilities at h
  omega

theorem pending_is_refundable (s : State) (n : Nat) (h : Solvent s)
    (pending : n ≤ s.pending) : n ≤ activeCash s := by
  unfold Solvent liabilities at h
  omega

theorem switch_preserves_old_book (s : State) (replacement : Nat)
    (different : replacement ≠ s.token) :
    (switch s replacement).books s.token = s.books s.token := by
  simp [switch, put, Ne.symm different]

/-- `switchTac` never checks TAC's own escrow because TAC structurally never
carries one: `force`'s escrow (TacitBlocksV2.sol:942-971) is ETH-only, so this
instance's `escrow` is always 0 by construction, not by an explicit source
guard. The premise records that structural fact, matching `pending`'s role. -/
theorem switch_exact_active_backing (s : State) (replacement : Nat)
    (pending : s.pending = 0) (escrow : s.escrow = 0) :
    activeCash (switch s replacement) = liabilities (switch s replacement) := by
  simp [activeCash, liabilities, switch, put, pending, escrow]

theorem switch_keeps_liabilities (s : State) (replacement : Nat) :
    liabilities (switch s replacement) = liabilities s := rfl

theorem switch_never_mints_for_pending {original replacement : Nat} {s t : State}
    (h : Step original replacement s .switchTac t) :
    s.pending = 0 ∧ (t.books replacement).minted = s.chain + s.owed := by
  cases h
  simp [switch, put, *]

theorem switch_cannot_repeat {original replacement : Nat} {s t u : State}
    (h : Step original replacement s .switchTac t) :
    ¬ Step original replacement t .switchTac u := by
  cases h with
  | switchTac live initial pending escrow different fresh =>
    intro h2
    cases h2 with
    | switchTac _ initial2 _ _ _ _ =>
      exact different initial2

/-- `switchTac` is refused once the chain has frozen (TacitBlocksV2.sol:749, `Frozen`). -/
theorem no_switchTac_after_freeze {original replacement : Nat} {s t : State}
    (frozen : s.frozen = true) : ¬ Step original replacement s .switchTac t := by
  intro h
  cases h with
  | switchTac live => simp [frozen] at live

/-- Once frozen a chain stays frozen, whatever step follows. -/
theorem frozen_step_stays_frozen {original replacement : Nat} {s t : State} {e : Event}
    (frozen : s.frozen = true) (h : Step original replacement s e t) : t.frozen = true := by
  cases h <;> simp_all [deposit, land, landRefund, credit, exodus, withdraw, reclaim, donate,
    switch, put, force, escrowPay, refundForced]

/-- After the freeze the active token never changes: an exodus is paid in the token the
chain held when it froze (`switchTac`'s `Frozen` guard is what rules the switch out). -/
theorem frozen_step_keeps_token {original replacement : Nat} {s t : State} {e : Event}
    (frozen : s.frozen = true) (h : Step original replacement s e t) : t.token = s.token := by
  cases h <;> simp_all [deposit, land, landRefund, credit, exodus, withdraw, reclaim, donate,
    switch, put, force, escrowPay, refundForced]

/-- All non-switch steps preserve token identity; a switch changes it once to
replacement. This also covers reverted transactions. -/
theorem replacement_stays_active {original replacement : Nat} {s t : State} {e : Event}
    (active : s.token = replacement)
    (h : Step original replacement s e t) : t.token = replacement := by
  cases h <;> simp_all [deposit, land, landRefund, credit, exodus, withdraw, reclaim, donate,
    switch, put, force, escrowPay, refundForced]

theorem retired_book_unchanged {original replacement : Nat} {s t : State} {e : Event}
    (different : replacement ≠ original) (active : s.token = replacement)
    (h : Step original replacement s e t) : t.books original = s.books original := by
  have reverse := Ne.symm different
  cases h <;> simp_all [deposit, land, landRefund, credit, exodus, withdraw, reclaim, donate,
    switch, put, force, escrowPay, refundForced]

/-- Physical payouts occur only at withdraw/reclaim. Deposit refunds, exodus and
escrow payouts (`escrowPay`/`refundForced`) create credits into `owed`, pulled
by a later `withdraw`; `force` itself only receives, it never pays. A payout the
contract pushes as a block lands (`_payOrCredit`) is that credit followed at once by
its `withdraw` (`EntryPoints.landPushedCall_refines`); one its receiver refuses
stays a credit. -/
def paidBy : Event → Nat
  | .withdraw n | .reclaim n => n
  | _ => 0

theorem step_payout_bounded_by_liabilities {original replacement : Nat}
    {s t : State} {event : Event} (h : Step original replacement s event t) :
    paidBy event ≤ liabilities s := by
  cases h <;> simp_all [paidBy, liabilities] <;> omega

theorem step_payout_has_cash_backing {original replacement : Nat}
    {s t : State} {event : Event} (h : Step original replacement s event t)
    (solvent : Solvent s) : paidBy event ≤ activeCash s :=
  Nat.le_trans (step_payout_bounded_by_liabilities h) solvent

/-- The per-currency payout counter records exactly the successful external
payment at the active currency. Fresh creation cannot erase an earlier payout. -/
theorem step_paid_counter_exact {original replacement : Nat}
    {s t : State} {event : Event} (h : Step original replacement s event t)
    (currency : Nat) :
    (t.books currency).paid = (s.books currency).paid +
      (if currency = s.token then paidBy event else 0) := by
  cases h <;> simp_all [paidBy, deposit, land, landRefund, credit, exodus, withdraw,
    reclaim, donate, switch, put, force, escrowPay, refundForced]
  all_goals split <;> simp_all

theorem step_paid_counter_monotone {original replacement : Nat}
    {s t : State} {event : Event} (h : Step original replacement s event t)
    (currency : Nat) : (s.books currency).paid ≤ (t.books currency).paid := by
  rw [step_paid_counter_exact h currency]
  omega

inductive Execution (original replacement : Nat) : State → List Event → State → Prop
  | nil (s : State) : Execution original replacement s [] s
  | cons {s m t : State} {e : Event} {es : List Event}
      (step : Step original replacement s e m) (tail : Execution original replacement m es t) :
      Execution original replacement s (e :: es) t

theorem execution_preserves_currency_accounting {original replacement : Nat}
    {s t : State} {events : List Event} (h : Execution original replacement s events t)
    (balanced : AllBalanced s) : AllBalanced t := by
  induction h with
  | nil => exact balanced
  | cons head tail ih => exact ih (step_preserves_currency_accounting head balanced)

/-- Across any finite continuation from a frozen chain the active token is unchanged: the exodus
is paid in the token the chain held when it froze. -/
theorem frozen_execution_keeps_token {original replacement : Nat} {s t : State}
    {events : List Event} (frozen : s.frozen = true)
    (h : Execution original replacement s events t) : t.token = s.token := by
  induction h with
  | nil => rfl
  | cons step tail ih =>
    rw [ih (frozen_step_stays_frozen frozen step), frozen_step_keeps_token frozen step]

theorem execution_preserves_solvency {original replacement : Nat}
    {s t : State} {events : List Event} (h : Execution original replacement s events t)
    (solvent : Solvent s) : Solvent t := by
  induction h with
  | nil => exact solvent
  | cons head tail ih => exact ih (step_preserves_solvency head solvent)

theorem retired_book_fixed_for_history {original replacement : Nat}
    {s t : State} {events : List Event} (h : Execution original replacement s events t)
    (different : replacement ≠ original) (active : s.token = replacement) :
    t.books original = s.books original := by
  induction h with
  | nil => rfl
  | cons head tail ih =>
    have ha := replacement_stays_active active head
    have hb := retired_book_unchanged different active head
    exact (ih ha).trans hb

theorem genesis_balanced (original : Nat) : AllBalanced (genesis original) := by
  intro currency
  simp [AllBalanced, genesis, Balanced]

theorem genesis_solvent (original : Nat) : Solvent (genesis original) := by
  simp [Solvent, liabilities, activeCash, genesis]

/-- Across any finite mixed history, each actual currency separately pays no
more than its received deposits, donations and newly minted switch backing. -/
theorem per_currency_payouts_bounded {original replacement : Nat} {t : State}
    {events : List Event} (h : Execution original replacement (genesis original) events t)
    (currency : Nat) :
    (t.books currency).paid ≤ (t.books currency).received +
      (t.books currency).minted + (t.books currency).donated := by
  have hb := execution_preserves_currency_accounting h (genesis_balanced original) currency
  unfold Balanced at hb
  omega

theorem all_history_liabilities_backed {original replacement : Nat} {t : State}
    {events : List Event} (h : Execution original replacement (genesis original) events t) :
    liabilities t ≤ activeCash t :=
  execution_preserves_solvency h (genesis_solvent original)

theorem freeze_is_permanent {original replacement : Nat} {s t : State} {e : Event}
    (h : Step original replacement s e t) (frozen : s.frozen = true) : t.frozen = true := by
  cases h <;> simp_all [deposit, land, landRefund, credit, exodus, withdraw, reclaim, donate,
    switch, put, force, escrowPay, refundForced]

/-- Regression: the old donation survives in the old currency; the new active
balance is exactly 100 liabilities. -/
theorem donation_switch_example :
    let s : State := ⟨1, fun k => if k = 1 then ⟨110,100,0,10,0⟩ else {},100,0,0,0,false⟩
    activeCash (switch s 2) = 100 ∧
    (switch s 2).books 1 = s.books 1 ∧
    liabilities (switch s 2) = 100 := by decide

/-- Refunding overfunding reallocates liabilities without creating physical
cash or changing any currency's received/minted/donated/paid counters. -/
theorem landRefund_liabilities_exact (s : State) (funded taken : Nat)
    (record : funded ≤ s.pending) (covers : taken ≤ funded) :
    liabilities (landRefund s funded taken) = liabilities s := by
  simp only [liabilities, landRefund]
  omega

theorem landRefund_books_unchanged (s : State) (funded taken : Nat) :
    (landRefund s funded taken).books = s.books := rfl

theorem landRefund_excess_credit_exact (s : State) (funded taken : Nat) :
    (landRefund s funded taken).owed = s.owed + (funded - taken) := rfl

/-- The original pending-to-chain primitive is the exact-cost case of the
current deposit-refund update, retained as an arithmetic special case. -/
theorem landRefund_exact_cost_is_land (s : State) (funded : Nat) :
    landRefund s funded funded = land s funded := by
  simp [landRefund, land]

end Tacit.CurrencySolvency
