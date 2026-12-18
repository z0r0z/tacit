import Std

/- ETH projection of TacitBlocksV2.sol at 18df60f57. Successful calls only.
   Isolate the forced fee effect of land from its other balance changes. -/
namespace BetaEscrow

def wei (units : Nat) : Nat := 10000000000 * units

structure Books where
  cash : Nat             -- wei
  owed : Nat             -- totalOwed[ETH], wei
  pending : Nat          -- pendingIn[ETH], units
  escrow : Nat           -- forcedEscrow, units
  waiting : List Nat     -- decoded fees in [queueDone, queued), units
  retained : Nat         -- ghost sum of fees passed over so far, units
  frozen : Bool
  deriving Repr

def kept (s : Books) := wei s.pending + s.owed + wei s.escrow
def held (s : Books) (pool : Nat) := min (s.cash - kept s) (wei pool)

/-- Track the reserve and the exact balance left for unrelated obligations.
    The initial amount free of this reserve need not be zero. -/
def Balanced (s : Books) (free : Nat) : Prop :=
  s.escrow = s.retained + s.waiting.sum ∧ s.cash = kept s + free

theorem whole_units (value : Nat) (h : value % 10000000000 = 0) :
    value = wei (value / 10000000000) := by
  unfold wei
  omega

def post (s : Books) (value fee : Nat) : Books :=
  { s with cash := s.cash + value, escrow := s.escrow + fee, waiting := s.waiting ++ [fee] }

/-- The skipped prefix and taken slice both leave the eligible suffix.
    Only the taken slice funds the immediate payout or fallback credit. -/
def land (s : Books) (skip take rest : List Nat) (paid : Bool) : Books :=
  { s with
    waiting := rest
    retained := s.retained + skip.sum
    escrow := s.escrow - take.sum
    cash := if paid then s.cash - wei take.sum else s.cash
    owed := if paid then s.owed else s.owed + wei take.sum }

/-- The refunded entry stays in the suffix with its fee bits cleared. -/
def refund (s : Books) (left : List Nat) (fee : Nat) (right : List Nat) : Books :=
  { s with waiting := left ++ 0 :: right, escrow := s.escrow - fee,
           owed := s.owed + wei fee }

def withdraw (s : Books) (amount : Nat) : Books :=
  { s with cash := s.cash - amount, owed := s.owed - amount }

/-- A superset of successful escrow accounting steps. Each landing partitions
    the waiting list into three contiguous slices. -/
inductive Step : Books → Books → Prop where
  | force (s : Books) (value fee : Nat) (live : s.frozen = false)
      (whole : value = wei fee) (fits : fee < 2^31) :
      Step s (post s value fee)
  | settle (s : Books) (skip take rest : List Nat) (paid : Bool)
      (live : s.frozen = false) (split : s.waiting = skip ++ take ++ rest) :
      Step s (land s skip take rest paid)
  | freeze (s : Books) (live : s.frozen = false) : Step s { s with frozen := true }
  | reimburse (s : Books) (left : List Nat) (fee : Nat) (right : List Nat)
      (stopped : s.frozen = true) (split : s.waiting = left ++ fee :: right)
      (unpaid : 0 < fee) : Step s (refund s left fee right)
  | pull (s : Books) (amount : Nat) (covered : amount ≤ s.owed) :
      Step s (withdraw s amount)

theorem checked_post (s : Books) (value : Nat) (live : s.frozen = false)
    (whole : value % 10000000000 = 0) (fits : value / 10000000000 ≤ 0x7fffffff) :
    Step s (post s value (value / 10000000000)) :=
  .force s value _ live (whole_units value whole) (by omega)

private theorem sum_append (a b : List Nat) : (a ++ b).sum = a.sum + b.sum := by
  induction a with
  | nil => simp
  | cons x xs ih => simp [ih, Nat.add_assoc]

theorem step_balance {s t : Books} {free : Nat} (b : Balanced s free) (h : Step s t) :
    Balanced t free := by
  obtain ⟨fees, cash⟩ := b
  unfold kept wei at cash
  cases h with
  | force value fee live whole fits =>
    unfold wei at whole
    simp [Balanced, post, kept, wei, sum_append]
    omega
  | settle skip take rest paid live split =>
    rw [split, sum_append, sum_append] at fees
    cases paid <;> simp [Balanced, land, kept, wei, sum_append] <;> omega
  | freeze => exact ⟨fees, cash⟩
  | reimburse left fee right stopped split unpaid =>
    rw [split, sum_append, List.sum_cons] at fees
    simp [Balanced, refund, kept, wei, sum_append]
    omega
  | pull =>
    simp [Balanced, withdraw, kept, wei, sum_append]
    omega

inductive History (start : Books) : Books → Prop where
  | nil : History start start
  | next {s t : Books} : History start s → Step s t → History start t

theorem history_balance {s t : Books} {free : Nat} (b : Balanced s free)
    (h : History s t) : Balanced t free := by
  induction h with
  | nil => exact b
  | next _ step ih => exact step_balance ih step

theorem retained_never_decreases {s t : Books} (h : History s t) :
    s.retained ≤ t.retained := by
  induction h with
  | nil => exact Nat.le_refl _
  | next _ step ih =>
    cases step <;> first | exact ih | exact Nat.le_trans ih (Nat.le_add_right _ _)

theorem exodus_reserve {s t : Books} {free : Nat} (b : Balanced s free)
    (h : History s t) (pool : Nat) :
    held t pool = min free (wei pool) ∧ held t pool + kept t ≤ t.cash := by
  have cash := (history_balance b h).2
  unfold held
  omega

/-- Offset in the waiting suffix. Once frozen the head never advances. -/
def Refundable (s : Books) (i : Nat) : Prop :=
  s.frozen = true ∧ ∃ fee, s.waiting[i]? = some fee ∧ 0 < fee

theorem refund_guard {s : Books} {left right : List Nat} {fee : Nat}
    (f : s.frozen = true) (split : s.waiting = left ++ fee :: right) (pos : 0 < fee) :
    Refundable s left.length := by
  refine ⟨f, fee, ?_, pos⟩
  simp [split, List.getElem?_append_right]

private theorem clear_stays_clear {s t : Books} {i : Nat}
    (f : s.frozen = true) (z : s.waiting[i]? = some 0) (h : Step s t) :
    t.frozen = true ∧ t.waiting[i]? = some 0 := by
  cases h with
  | force _ _ live | settle _ _ _ _ live | freeze live => simp [f] at live
  | pull => exact ⟨f, z⟩
  | reimburse left fee right stopped split unpaid =>
    refine ⟨f, ?_⟩
    rw [split] at z
    change (left ++ 0 :: right)[i]? = some 0
    by_cases lt : i < left.length
    · rwa [List.getElem?_append_left lt] at z ⊢
    · have le : left.length ≤ i := by omega
      rw [List.getElem?_append_right le] at z ⊢
      cases eq : i - left.length with
      | zero => rfl
      | succ k => rw [eq] at z; exact z

theorem no_second_refund (s : Books) (left : List Nat) (fee : Nat) (right : List Nat)
    (f : s.frozen = true) {t : Books} (h : History (refund s left fee right) t) :
    ¬ Refundable t left.length := by
  have cleared : t.frozen = true ∧ t.waiting[left.length]? = some 0 := by
    induction h with
    | nil =>
      refine ⟨f, ?_⟩
      simp [refund, List.getElem?_append_right]
    | next _ step ih => exact clear_stays_clear ih.1 ih.2 step
  simp [Refundable, cleared.2]

theorem refund_credit (s : Books) (left : List Nat) (fee : Nat) (right : List Nat)
    {free : Nat} (b : Balanced s free) (split : s.waiting = left ++ fee :: right) :
    let t := refund s left fee right
    t.cash = s.cash ∧ t.escrow + fee = s.escrow ∧ t.owed = s.owed + wei fee ∧
      kept t = kept s := by
  have fees := b.1
  rw [split, sum_append, List.sum_cons] at fees
  simp [refund, kept, wei]
  omega

/-- Debiting escrow once settles exactly that amount in cash or credit. -/
theorem payout_split (s : Books) (skip take rest : List Nat) (paid : Bool)
    {free : Nat} (b : Balanced s free) (split : s.waiting = skip ++ take ++ rest) :
    let t := land s skip take rest paid
    (if paid then t.cash + wei take.sum = s.cash ∧ t.owed = s.owed
     else t.cash = s.cash ∧ t.owed = s.owed + wei take.sum) ∧
    s.cash - t.cash + (t.owed - s.owed) = wei take.sum ∧
    (t.cash = s.cash ∨ t.owed = s.owed) ∧ t.escrow + take.sum = s.escrow := by
  obtain ⟨fees, cash⟩ := b
  rw [split, sum_append, sum_append] at fees
  unfold kept wei at cash
  cases paid <;> simp [land, wei] <;> omega

private def eth := 100000000  -- units per ETH
private def empty : Books := ⟨0, 0, 0, 0, [], 0, false⟩
private def add (s : Books) (fee : Nat) := post s (wei fee) fee

theorem mixed_landing :
    let s := add (add (add empty eth) (2 * eth)) (4 * eth)
    let t := land s [eth, 2 * eth] [4 * eth] [] true
    let u := land (add t (5 * eth)) [5 * eth] [] [] true
    t.cash = wei (3 * eth) ∧ t.escrow = 3 * eth ∧
      u.cash = wei (8 * eth) ∧ u.escrow = 8 * eth := by decide

theorem freeze_refund :
    let t := land (add empty eth) [eth] [] [] true
    let s := { add t (2 * eth) with frozen := true }
    let r := refund s [] (2 * eth) []
    let u := withdraw r (wei (2 * eth))
    held s (10 * eth) = 0 ∧ r.owed = wei (2 * eth) ∧
      u.escrow = eth ∧ u.cash = wei eth ∧ u.owed = 0 := by decide

end BetaEscrow
