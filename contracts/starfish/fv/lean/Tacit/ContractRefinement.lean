import Tacit.Contract

/-!
# Source-derived accounting and exodus lemmas

Handwritten local transcriptions of TacitBlocksV2.sol at the commit pinned in
`source-lock.json`. Theorems cover record sums,
source arithmetic updates, freeze reserve and aggregate exodus scaling,
commit timing, skip/stuck predicates, and the one-time TAC switch.
They do not establish whole-EVM refinement, hash/owner authentication,
external token behavior, or complete land/force/governance control flow.
Natural subtraction models successful checked uint256 subtraction only;
its guards are explicit. The README and AXIOMS describe these boundaries.
-/
namespace Tacit.ContractRefinement

def unit : Nat := 10000000000

/-- A finite enumeration of one asset's storage slots. Indices represent
unique authenticated mapping keys/addresses; sum does not authenticate them. -/
def creditAt : List Nat → Nat → Nat → List Nat
  | [], _, _ => []
  | a :: xs, 0, n => (a + n) :: xs
  | a :: xs, i + 1, n => a :: creditAt xs i n

def clearAt : List Nat → Nat → List Nat
  | [], _ => []
  | _ :: xs, 0 => 0 :: xs
  | a :: xs, i + 1 => a :: clearAt xs i

def amountAt : List Nat → Nat → Nat
  | [], _ => 0
  | a :: _, 0 => a
  | _ :: xs, i + 1 => amountAt xs i

theorem creditAt_sum (xs : List Nat) (i n : Nat) (hi : i < xs.length) :
    (creditAt xs i n).sum = xs.sum + n := by
  induction xs generalizing i with
  | nil => simp at hi
  | cons a xs ih =>
    cases i with
    | zero => simp [creditAt, List.sum_cons]; omega
    | succ i =>
      have hh : i < xs.length := by simpa using hi
      simp only [creditAt, List.sum_cons, ih i hh]
      omega

theorem clearAt_sum (xs : List Nat) (i : Nat) :
    (clearAt xs i).sum + amountAt xs i = xs.sum := by
  induction xs generalizing i with
  | nil => simp [clearAt, amountAt]
  | cons a xs ih =>
    cases i with
    | zero => simp [clearAt, amountAt, List.sum_cons, Nat.add_comm]
    | succ i => simp only [clearAt, amountAt, List.sum_cons]; have := ih i; omega

theorem amountAt_le_sum (xs : List Nat) (i : Nat) : amountAt xs i ≤ xs.sum := by
  have := clearAt_sum xs i
  omega

/-- Storage aggregate scalars alongside their finite per-key representation.
Pending record amounts are recovered from the authenticated deposit key,
not a stored amount field in the Solidity Pending struct. -/
structure Records where
  /-- Pending record amounts, in source value units. -/
  pending : List Nat
  /-- Owed credits, in base token units. -/
  credits : List Nat
  pendingIn : Nat
  totalOwed : Nat
  deriving Repr

def Coherent (s : Records) : Prop :=
  s.pendingIn = s.pending.sum ∧ s.totalOwed = s.credits.sum

/-- A fresh deposit key is represented by a fresh slot. -/
def depositRecord (s : Records) (amount : Nat) : Records :=
  {s with pending := amount :: s.pending, pendingIn := s.pendingIn + amount}

/-- Land/reclaim erase the selected record and subtract that record's amount. -/
def consumeRecord (s : Records) (i : Nat) : Records :=
  {s with
    pending := clearAt s.pending i,
    pendingIn := s.pendingIn - amountAt s.pending i}

/-- Land, migration, and exodus add a credit to both the address and its total. -/
def creditRecord (s : Records) (i amount : Nat) : Records :=
  {s with credits := creditAt s.credits i amount, totalOwed := s.totalOwed + amount}

/-- Withdraw clears the address's entire owed slot and subtracts it once. -/
def withdrawRecord (s : Records) (i : Nat) : Records :=
  {s with
    credits := clearAt s.credits i,
    totalOwed := s.totalOwed - amountAt s.credits i}

theorem depositRecord_coherent (s : Records) (amount : Nat) (h : Coherent s) :
    Coherent (depositRecord s amount) := by
  simp [Coherent, depositRecord, List.sum_cons] at *
  omega

theorem consumeRecord_coherent (s : Records) (i : Nat) (h : Coherent s) :
    Coherent (consumeRecord s i) := by
  have hh := clearAt_sum s.pending i
  simp only [Coherent, consumeRecord] at *
  omega

theorem creditRecord_coherent (s : Records) (i amount : Nat)
    (hi : i < s.credits.length) (h : Coherent s) : Coherent (creditRecord s i amount) := by
  simp only [Coherent, creditRecord, creditAt_sum _ _ _ hi] at *
  omega

theorem withdrawRecord_coherent (s : Records) (i : Nat) (h : Coherent s) :
    Coherent (withdrawRecord s i) := by
  have hh := clearAt_sum s.credits i
  simp only [Coherent, withdrawRecord] at *
  omega

theorem clearAt_same (xs : List Nat) (i : Nat) : amountAt (clearAt xs i) i = 0 := by
  induction xs generalizing i with
  | nil => rfl
  | cons a xs ih => cases i <;> simp_all [clearAt, amountAt]

/-- Once the same recorded instance is consumed or withdrawn, its second
lookup is zero. A newly funded instance at that key is outside this claim. -/
theorem record_cannot_pay_twice (s : Records) (i : Nat) :
    amountAt (consumeRecord s i).pending i = 0 ∧
    amountAt (withdrawRecord s i).credits i = 0 := by
  exact ⟨clearAt_same _ _, clearAt_same _ _⟩

/-- A fresh pending record plus an exact incoming transfer implements the
base-unit deposit step, under the stated record-to-storage correspondence. -/
theorem deposit_record_refines (s : Tacit.Contract.State) (records : List Nat)
    (amount : Nat) (live : s.frozen = false)
    (pending : s.book.pending = records.sum * unit) :
    Tacit.Contract.Step s (.deposit (amount * unit))
      {s with book := {s.book with
        cash := s.book.cash + amount * unit,
        pending := (amount :: records).sum * unit,
        deposited := s.book.deposited + amount * unit}} := by
  have he : (amount :: records).sum * unit = s.book.pending + amount * unit := by
    simp only [List.sum_cons, Nat.add_mul]
    omega
  rw [he]
  exact Tacit.Contract.Step.deposit s (amount * unit) live

/-- The current land consumes the full authenticated funded record, adds
only its cost to chain, and credits the difference to owed. Values in `records`
and `taken` are source value units; all three ledger updates scale by UNIT. -/
theorem land_record_refines (s : Tacit.Contract.State) (records : List Nat) (i taken : Nat)
    (live : s.frozen = false) (pending : s.book.pending = records.sum * unit)
    (covers : taken ≤ amountAt records i) :
    Tacit.Contract.Step s
      (.landRefund (taken * unit) ((amountAt records i - taken) * unit))
      {s with book := {s.book with
        pending := (clearAt records i).sum * unit,
        chain := s.book.chain + taken * unit,
        owed := s.book.owed + (amountAt records i - taken) * unit,
        exited := s.book.exited + (amountAt records i - taken) * unit}} := by
  have hh := congrArg (fun n => n * unit) (clearAt_sum records i)
  have splitAmount : taken + (amountAt records i - taken) = amountAt records i := by omega
  have scaled := congrArg (fun n => n * unit) splitAmount
  simp only [Nat.add_mul] at hh scaled
  apply Tacit.Contract.Step.landRefund s (taken * unit)
    ((amountAt records i - taken) * unit) ((clearAt records i).sum * unit) live
  omega

/-- A concrete refund slot receives exactly the base-unit funded excess while
the full pending record is erased. Record enumeration/authentication is explicit. -/
def landRefundRecord (s : Records) (pendingIndex refundIndex taken : Nat) : Records :=
  creditRecord (consumeRecord s pendingIndex) refundIndex
    ((amountAt s.pending pendingIndex - taken) * unit)

theorem landRefundRecord_coherent (s : Records) (pendingIndex refundIndex taken : Nat)
    (refundSlot : refundIndex < s.credits.length) (h : Coherent s) :
    Coherent (landRefundRecord s pendingIndex refundIndex taken) := by
  exact creditRecord_coherent (consumeRecord s pendingIndex) refundIndex _ refundSlot
    (consumeRecord_coherent s pendingIndex h)

theorem landRefundRecord_pending_consumed (s : Records) (pendingIndex refundIndex taken : Nat) :
    amountAt (landRefundRecord s pendingIndex refundIndex taken).pending pendingIndex = 0 := by
  exact clearAt_same _ _

theorem landRefundRecord_total_credit_exact (s : Records) (pendingIndex refundIndex taken : Nat) :
    (landRefundRecord s pendingIndex refundIndex taken).totalOwed =
      s.totalOwed + (amountAt s.pending pendingIndex - taken) * unit := rfl

/-- Reclaim removes exactly the selected pending record; a successful exact
transfer supplies the explicit cash equation. -/
theorem reclaim_record_refines (s : Tacit.Contract.State) (records : List Nat)
    (i cashRest : Nat) (pending : s.book.pending = records.sum * unit)
    (cash : s.book.cash = amountAt records i * unit + cashRest) :
    Tacit.Contract.Step s (.reclaim (amountAt records i * unit))
      {s with book := {s.book with
        pending := (clearAt records i).sum * unit, cash := cashRest,
        refunded := s.book.refunded + amountAt records i * unit}} := by
  have hh := congrArg (fun n => n * unit) (clearAt_sum records i)
  simp only [Nat.add_mul] at hh
  apply Tacit.Contract.Step.reclaim s (amountAt records i * unit)
    ((clearAt records i).sum * unit) cashRest
  · omega
  · exact cash

/-- Normal exits and migration totals credit a concrete address slot while
the same amount leaves inChain; record summation gives totalOwed's update.
Both `amount` and `records` here are BASE units: instantiate `amount` with
source `out * UNIT`, unlike the pending record amounts above. -/
theorem credit_record_refines (s : Tacit.Contract.State) (records : List Nat)
    (i amount chainRest : Nat) (hi : i < records.length)
    (live : s.frozen = false) (owed : s.book.owed = records.sum)
    (chain : s.book.chain = amount + chainRest) :
    Tacit.Contract.Step s (.credit amount)
      {s with book := {s.book with
        chain := chainRest, owed := (creditAt records i amount).sum,
        exited := s.book.exited + amount}} := by
  rw [creditAt_sum records i amount hi, ← owed]
  exact Tacit.Contract.Step.credit s amount chainRest live chain

/-- Withdraw clears precisely the paid address's record; the finite sum
establishes the checked totalOwed subtraction. -/
theorem withdraw_record_refines (s : Tacit.Contract.State) (records : List Nat)
    (i cashRest : Nat) (owed : s.book.owed = records.sum)
    (cash : s.book.cash = amountAt records i + cashRest) :
    Tacit.Contract.Step s (.withdraw (amountAt records i))
      {s with book := {s.book with
        owed := (clearAt records i).sum, cash := cashRest,
        withdrawn := s.book.withdrawn + amountAt records i}} := by
  apply Tacit.Contract.Step.withdraw s (amountAt records i)
    ((clearAt records i).sum) cashRest
  · have hh := clearAt_sum records i
    omega
  · exact cash

/-- Exact source freeze expression: max(balance-kept,0), capped by pool worth.
`escrow` is the source's `(a == 0 ? uint256(forcedEscrow) * UNIT : 0)` term
(TacitBlocksV2.sol:1376-1379, already in base units here): callers pass the
live escrow balance for the ETH instance and zero for every other asset, since
only ETH ever carries a `force` escrow. Nat subtraction already saturates,
including the source's balance≤kept branch. -/
def freezeHeld (balance pendingIn totalOwed escrow pool : Nat) : Nat :=
  min (balance - (pendingIn * unit + totalOwed + escrow)) (pool * unit)

theorem freezeHeld_bounds (balance pendingIn totalOwed escrow pool : Nat) :
    freezeHeld balance pendingIn totalOwed escrow pool ≤ pool * unit ∧
    freezeHeld balance pendingIn totalOwed escrow pool ≤
      balance - (pendingIn * unit + totalOwed + escrow) := by
  exact ⟨Nat.min_le_right _ _, Nat.min_le_left _ _⟩

/-- A positive reserve cannot consume the pending/owed/escrow amounts observed
at freeze. The explicit coverage premise is necessary if the token is already
insolvent. -/
theorem freezeHeld_preserves_kept (balance pendingIn totalOwed escrow pool : Nat)
    (covered : pendingIn * unit + totalOwed + escrow ≤ balance) :
    freezeHeld balance pendingIn totalOwed escrow pool +
      pendingIn * unit + totalOwed + escrow ≤ balance := by
  have := (freezeHeld_bounds balance pendingIn totalOwed escrow pool).2
  omega

/-- When `escrow = 0` (every non-ETH asset), `freezeHeld` is exactly the pre-escrow
expression: the ETH-only widening changes nothing for the other three assets. -/
theorem freezeHeld_zero_escrow_is_unchanged (balance pendingIn totalOwed pool : Nat) :
    freezeHeld balance pendingIn totalOwed 0 pool =
      min (balance - (pendingIn * unit + totalOwed)) (pool * unit) := by
  simp [freezeHeld]

/-- The source's _exit scaling, including its zero-pool branch. -/
def payout (pool held units : Nat) : Nat :=
  if pool = 0 then 0 else units * held / pool

/-- The freeze bound derives (rather than assumes) the abstract model's paid≤reserve
premise for each successful exodus note, in base token units. -/
theorem payout_le_reserved (pool held units : Nat) (bound : held ≤ pool * unit) :
    payout pool held units ≤ units * unit := by
  unfold payout
  split
  · omega
  · apply Nat.div_le_of_le_mul
    have hh := Nat.mul_le_mul_left units bound
    simpa [Nat.mul_assoc, Nat.mul_left_comm, Nat.mul_comm] using hh

/-- The guard and checked subtraction performed by _exit, iterated over any
finite list of accepted note units. Authentication is outside this function. -/
def takeUnits : Nat → List Nat → Option Nat
  | remaining, [] => some remaining
  | remaining, u :: us =>
    if u ≤ remaining then takeUnits (remaining - u) us else none

theorem takeUnits_conservation {initial rest : Nat} {us : List Nat}
    (h : takeUnits initial us = some rest) : us.sum + rest = initial := by
  induction us generalizing initial with
  | nil => simp only [takeUnits, Option.some.injEq] at h; simp [h]
  | cons u us ih =>
    simp only [takeUnits] at h
    split at h
    · rename_i hu
      have hh := ih h
      simp only [List.sum_cons]
      omega
    · contradiction

theorem payouts_weighted_bound (pool held : Nat) (us : List Nat) :
    (us.map (payout pool held)).sum * pool ≤ us.sum * held := by
  induction us with
  | nil => simp
  | cons u us ih =>
    have hsingle : payout pool held u * pool ≤ u * held := by
      by_cases hp : pool = 0
      · simp [payout, hp]
      · simpa [payout, hp] using Nat.div_mul_le_self (u * held) pool
    simp only [List.map_cons, List.sum_cons, Nat.add_mul]
    omega

/-- What `freeze` marks as taken from one asset's pool before any exit (TacitBlocksV2.sol:1371-1373):
when the frozen state names a larger `pool` than the chain's own count of it (`counted`, the pool
the last block named), the excess is counted as taken already (`exodusTaken`). Both are in value
units. -/
def takenAtFreeze (pool counted : Nat) : Nat := pool - counted

/-- `inChain()` as the exits first see it (TacitBlocksV2.sol:289-291): the frozen pool less what
the freeze counted as taken. -/
def inChainAtFreeze (pool counted : Nat) : Nat := pool - takenAtFreeze pool counted

/-- The exits of an asset start from the lesser of the frozen state's pool and the chain's count. -/
theorem inChainAtFreeze_eq_min (pool counted : Nat) :
    inChainAtFreeze pool counted = min pool counted := by
  unfold inChainAtFreeze takenAtFreeze
  omega

theorem inChainAtFreeze_le_pool (pool counted : Nat) : inChainAtFreeze pool counted ≤ pool := by
  unfold inChainAtFreeze takenAtFreeze
  omega

/-- A frozen state whose pool is the one the chain counted (every honest one) takes nothing at the
freeze: the exits start from the whole pool. -/
theorem nothing_taken_when_pool_is_counted (pool : Nat) :
    takenAtFreeze pool pool = 0 ∧ inChainAtFreeze pool pool = pool := by
  unfold inChainAtFreeze takenAtFreeze
  omega

/-- Aggregate exodus payments, including every rounding operation, never
exceed the frozen reserve when the exits start from an inChain of at most the frozen pool:
`inChain()` is the pool less `exodusTaken`, so it is the pool itself unless the freeze counted
part of it as taken. -/
theorem aggregate_exodus_le_held (pool held initial rest : Nat) (us : List Nat)
    (start : initial ≤ pool) (accepted : takeUnits initial us = some rest) :
    (us.map (payout pool held)).sum ≤ held := by
  by_cases hp : pool = 0
  · subst pool
    have hz : (us.map (payout 0 held)).sum = 0 := by
      clear accepted
      induction us with
      | nil => rfl
      | cons u us ih => simp [payout, ih]
    omega
  · have hsum := takeUnits_conservation accepted
    have hu : us.sum ≤ pool := by omega
    have hw := payouts_weighted_bound pool held us
    have hm := Nat.mul_le_mul_right held hu
    have hh : (us.map (payout pool held)).sum * pool ≤ held * pool := by
      rw [Nat.mul_comm held pool]
      exact Nat.le_trans hw hm
    exact Nat.le_of_mul_le_mul_right hh (by omega)

/-- The same bound from the freeze's own start: exits that begin at `inChain()` after `freeze`
(the lesser of the state's pool and the chain's count) cannot be paid more than the reserve. -/
theorem aggregate_exodus_le_held_from_freeze (pool counted held rest : Nat) (us : List Nat)
    (accepted : takeUnits (inChainAtFreeze pool counted) us = some rest) :
    (us.map (payout pool held)).sum ≤ held :=
  aggregate_exodus_le_held pool held _ rest us (inChainAtFreeze_le_pool pool counted) accepted

/-- A successful _exit arithmetic update refines Contract.Step.exodus.
The abstract book is in base units, so its chain reserve must correspond to the
source inChain units. External authentication and storage correspondence
remain named premises, not part of this local arithmetic theorem. -/
theorem scaled_exit_refines_exodus (s : Tacit.Contract.State)
    (pool held units remaining : Nat) (frozen : s.frozen = true)
    (chain : s.book.chain = (units + remaining) * unit)
    (reserve : held ≤ pool * unit) :
    Tacit.Contract.Step s (.exodus (units * unit) (payout pool held units))
      {s with book := {s.book with
        chain := remaining * unit,
        owed := s.book.owed + payout pool held units,
        exited := s.book.exited + payout pool held units,
        writtenOff := s.book.writtenOff + (units * unit - payout pool held units)}} := by
  have hp := payout_le_reserved pool held units reserve
  have hs : payout pool held units + (units * unit - payout pool held units) = units * unit := by omega
  have hc : s.book.chain = payout pool held units + (units * unit - payout pool held units) + remaining * unit := by
    rw [hs, chain, Nat.add_mul]
  have hh := Tacit.Contract.Step.exodus s (payout pool held units)
    (units * unit - payout pool held units) (remaining * unit) frozen hc
  simpa only [hs] using hh

/-- Source commit: zero is the absent sentinel. -/
def commitTime (old now : Nat) : Nat := if old = 0 then now else old

theorem commit_keeps_first_nonzero (old now : Nat) (h : old ≠ 0) : commitTime old now = old := by
  simp [commitTime, h]

theorem commit_new_then_repeat (first later : Nat) (h : first ≠ 0) :
    commitTime (commitTime 0 first) later = first := by
  simp [commitTime, h]

/-- Local bind control flow. `committed` is the timestamp from the
commitment keyed by chain id, this deployment, the two keys, and destination. Owner/hash
authentication is not inferred from this timestamp. Values are mathematical
uint40 timestamps under the caller's explicit non-truncation boundary. -/
def bindCall (frozen validDestination : Bool) (now committed destination : Nat)
    (current : Option Tacit.Contract.Binding) : Option Tacit.Contract.Binding :=
  if frozen = true ∧ validDestination = true ∧ destination ≠ 0 ∧ committed ≠ 0 ∧ committed + 3600 ≤ now then
    Tacit.Contract.bind current ⟨committed, destination, now⟩
  else none

theorem bindCall_success_guards (frozen validDestination : Bool)
    (now committed destination : Nat) (current : Option Tacit.Contract.Binding)
    (result : Tacit.Contract.Binding)
    (h : bindCall frozen validDestination now committed destination current = some result) :
    frozen = true ∧ validDestination = true ∧ destination ≠ 0 ∧ committed ≠ 0 ∧ committed + 3600 ≤ now := by
  unfold bindCall at h
  split at h
  · assumption
  · contradiction

theorem bindCall_refines_earliest (frozen validDestination : Bool)
    (now committed destination : Nat) (current : Option Tacit.Contract.Binding)
    (result : Tacit.Contract.Binding)
    (h : bindCall frozen validDestination now committed destination current = some result) :
    Tacit.Contract.bind current ⟨committed, destination, now⟩ = some result := by
  unfold bindCall at h
  split at h
  · exact h
  · contradiction

theorem bindCall_replacement_is_earlier (frozen validDestination : Bool)
    (now committed destination : Nat) (old result : Tacit.Contract.Binding)
    (h : bindCall frozen validDestination now committed destination (some old) = some result) :
    committed < old.committedAt := by
  have hh := bindCall_refines_earliest frozen validDestination now committed destination (some old) result h
  exact (Tacit.Contract.bind_only_replaces_with_earlier hh).2

/-- EXODUS_AFTER (TacitBlocksV2.sol:184) and STUCK_AFTER (:167), in seconds: thirty and eight days. -/
def exodusAfter : Nat := 2592000

def stuckAfter : Nat := 691200

/-- `_skipRun()` (TacitBlocksV2.sol:687-690): skipWait's run selection. skipRun itself is capped by
land. -/
def effectiveRun (queueDone queued queuedAt forceDelay lastSkipped skipRun : Nat) : Nat :=
  if queueDone < queued ∧ queuedAt + forceDelay < lastSkipped + exodusAfter then skipRun else 0

def skipWait (run : Nat) : Nat := 604800 * 2 ^ run

def stuck (retired : Bool) (queueDone queued now lastLanded queuedAt forceDelay run : Nat) : Prop :=
  retired = true ∧ queueDone < queued ∧
  lastLanded + (skipWait run + 86400) ≤ now ∧
  queuedAt + forceDelay + (skipWait run + 86400) ≤ now

theorem stuck_has_demand_and_skip_age (retired : Bool)
    (queueDone queued now lastLanded queuedAt forceDelay run : Nat)
    (h : stuck retired queueDone queued now lastLanded queuedAt forceDelay run) :
    queueDone < queued ∧ lastLanded + skipWait run ≤ now ∧
    queuedAt + forceDelay + skipWait run ≤ now := by
  unfold stuck at h
  omega

theorem capped_skip_waits (run : Nat) (h : run ≤ 3) :
    skipWait run = 604800 ∨ skipWait run = 1209600 ∨
    skipWait run = 2419200 ∨ skipWait run = 4838400 := by
  have hc : run = 0 ∨ run = 1 ∨ run = 2 ∨ run = 3 := by omega
  rcases hc with rfl | rfl | rfl | rfl <;> decide

theorem fourth_wait_after_exodus : exodusAfter < skipWait 3 := by decide

/-- STUCK_AFTER is the first stall's `skipWait` and a day (`stuck` waits `skipWait run + 86400`). -/
theorem stuckAfter_is_first_wait_and_a_day : stuckAfter = skipWait 0 + 86400 := by decide

structure TacAccount where
  token : Nat
  chainUnits : Nat
  pendingUnits : Nat
  totalOwed : Nat
  deriving Repr, DecidableEq

def switchSupply (s : TacAccount) : Nat :=
  s.chainUnits * unit + s.totalOwed

/-- Successful constructor creation is abstracted by its fixed fresh address.
Actual token deployment and minting behavior are explicit external premises. The source
(TacitBlocksV2.sol:744-761) refuses a chain already switched by
`tacToken == SWITCHED_TAC` (`Switched`), and a creation that does not answer `SWITCHED_TAC`
(`BadToken`); the model's `s.token = initialTac` is that once-only guard (see
`not_switched_iff_initial`). The freeze guard is in `CurrencySolvency.Step.switchTac`. -/
def switchTac (initialTac newTac : Nat) (s : TacAccount) : Option TacAccount :=
  if s.token = initialTac ∧ s.pendingUnits = 0 then some {s with token := newTac} else none

theorem switchTac_preserves_liabilities (initialTac newTac : Nat) (s t : TacAccount)
    (h : switchTac initialTac newTac s = some t) :
    t.chainUnits = s.chainUnits ∧ t.pendingUnits = s.pendingUnits ∧
    t.totalOwed = s.totalOwed ∧ switchSupply t = switchSupply s := by
  unfold switchTac at h
  split at h
  · have ht := Option.some.inj h
    cases ht
    simp [switchSupply]
  · contradiction

theorem switchTac_once (initialTac newTac : Nat) (s t : TacAccount)
    (fresh : newTac ≠ initialTac) (h : switchTac initialTac newTac s = some t) :
    switchTac initialTac newTac t = none := by
  unfold switchTac at h
  split at h
  · have ht := Option.some.inj h
    cases ht
    simp [switchTac, fresh]
  · contradiction

/-- The source tests `tacToken == SWITCHED_TAC`. The constructor rejects `SWITCHED_TAC == TAC`
(`BadToken`) and `switchTac` rejects a creation that is not `SWITCHED_TAC`, so the token is
always one of the two: "not yet switched" is exactly `token = initialTac`. -/
theorem not_switched_iff_initial (initialTac switchedTac token : Nat)
    (distinct : switchedTac ≠ initialTac)
    (known : token = initialTac ∨ token = switchedTac) :
    token ≠ switchedTac ↔ token = initialTac := by
  omega

/-- If the fresh token mints precisely switchingSupply to the chain, its
balance backs all three TAC liabilities exactly when the source pending guard holds,
regardless of old balance. -/
theorem switched_supply_exact_backing (s : TacAccount) (pending : s.pendingUnits = 0) :
    switchSupply s = s.chainUnits * unit + s.pendingUnits * unit + s.totalOwed := by
  simp [switchSupply, pending]

end Tacit.ContractRefinement
