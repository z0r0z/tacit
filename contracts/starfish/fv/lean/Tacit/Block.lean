import Std

/-!
Hand-written arithmetic and transition model of the pinned block program.
This is not extraction of Rust, a model of its byte parser, or a proof of its hash functions.
Source: contracts/starfish/block/src/lib.rs at the commit pinned in `source-lock.json`
(pool settlement, virtual-share pricing, record fields, key selection, and nullifier
projection), and the queue guard of `TacitBlocksV2.sol` (`_admit`, `backlogged`).
-/
namespace Tacit.Block

structure Pool where
  units : Nat
  shares : Nat
  deriving DecidableEq, Repr

structure Flow where
  paidIn : Nat
  paidOut : Nat
  minted : Nat
  burned : Nat
  deriving DecidableEq, Repr

def maxU64 : Nat := 2 ^ 64 - 1

/-- `paidOut` includes migration payments and tips that actually leave the pool. -/
def apply (p : Pool) (f : Flow) : Option Pool :=
  if f.paidOut ≤ p.units + f.paidIn ∧ f.burned ≤ p.shares + f.minted ∧
      p.units + f.paidIn - f.paidOut ≤ maxU64 ∧
      p.shares + f.minted - f.burned ≤ maxU64 then
    some ⟨p.units + f.paidIn - f.paidOut, p.shares + f.minted - f.burned⟩
  else none

/-- The successful arithmetic update has no natural-number underflow. -/
theorem apply_conservation {p q : Pool} {f : Flow} (h : apply p f = some q) :
    q.units + f.paidOut = p.units + f.paidIn ∧
    q.shares + f.burned = p.shares + f.minted := by
  unfold apply at h
  split at h
  · rename_i hg
    cases Option.some.inj h
    simp only
    omega
  · contradiction

theorem apply_bounded {p q : Pool} {f : Flow} (h : apply p f = some q) :
    q.units ≤ maxU64 ∧ q.shares ≤ maxU64 := by
  unfold apply at h
  split at h
  · rename_i hg
    cases Option.some.inj h
    exact ⟨hg.2.2.1, hg.2.2.2⟩
  · contradiction

/-- Consequence of the source's `covers`, `pays`, and fee/tip pricing, summed
    at the PRE-BLOCK virtual-share rate. Deriving this for Rust `effects` is a
    separate refinement obligation, not an axiom hidden in the theorem. -/
def Priced (p : Pool) (virtual : Nat) (f : Flow) : Prop :=
  f.minted * (p.units + virtual) ≤ f.paidIn * (p.shares + virtual) ∧
  f.paidOut * (p.shares + virtual) ≤ f.burned * (p.units + virtual)

def addFlow (f g : Flow) : Flow :=
  ⟨f.paidIn + g.paidIn, f.paidOut + g.paidOut,
    f.minted + g.minted, f.burned + g.burned⟩

def sumFlows : List Flow → Flow
  | [] => ⟨0, 0, 0, 0⟩
  | f :: fs => addFlow f (sumFlows fs)

theorem addFlow_priced {p : Pool} {virtual : Nat} {f g : Flow}
    (hf : Priced p virtual f) (hg : Priced p virtual g) :
    Priced p virtual (addFlow f g) := by
  unfold Priced addFlow at *
  simp only [Nat.add_mul]
  constructor
  · exact Nat.add_le_add hf.1 hg.1
  · exact Nat.add_le_add hf.2 hg.2

/-- All spends in a block use the same pre-block rate, so their inequalities
    aggregate for any number of spends. This closes the sum, not the Rust/AIR bridge. -/
theorem sumFlows_priced {p : Pool} {virtual : Nat} (fs : List Flow)
    (h : ∀ f ∈ fs, Priced p virtual f) : Priced p virtual (sumFlows fs) := by
  induction fs with
  | nil => simp [sumFlows, Priced]
  | cons f fs ih =>
      exact addFlow_priced (h f (by simp)) (ih (fun g hg => h g (by simp [hg])))

/-- The virtual-share price cannot fall across a successful priced update.
    Cross multiplication avoids division/rounding and is meaningful as a price
    comparison when both share denominators are positive (e.g. virtual > 0). -/
theorem apply_rate_nondecreasing {p q : Pool} {f : Flow} {virtual : Nat}
    (h : apply p f = some q) (hp : Priced p virtual f) :
    (p.units + virtual) * (q.shares + virtual) ≤
      (q.units + virtual) * (p.shares + virtual) := by
  obtain ⟨hu, hs⟩ := apply_conservation h
  let P := p.units + virtual
  let S := p.shares + virtual
  let QP := q.units + virtual
  let QS := q.shares + virtual
  have hu' : QP + f.paidOut = P + f.paidIn := by dsimp [QP, P]; omega
  have hs' : QS + f.burned = S + f.minted := by dsimp [QS, S]; omega
  have a := congrArg (fun n => n * S) hu'
  have b := congrArg (fun n => n * P) hs'
  simp only [Nat.add_mul] at a b
  rw [Nat.mul_comm S P, Nat.mul_comm QS P] at b
  change f.minted * P ≤ f.paidIn * S ∧ f.paidOut * S ≤ f.burned * P at hp
  change P * QS ≤ QP * S
  omega

/-- Runs already-computed per-asset block flows. This is not the source's byte
    parser `run`; the parser, proof verification and flow extraction are outside
    this arithmetic model. -/
def run (p : Pool) : List Flow → Option Pool
  | [] => some p
  | f :: fs => (apply p f).bind (fun q => run q fs)

def totalIn : List Flow → Nat
  | [] => 0
  | f :: fs => f.paidIn + totalIn fs

def totalOut : List Flow → Nat
  | [] => 0
  | f :: fs => f.paidOut + totalOut fs

/-- Unbounded finite-trace conservation: no bound on the number of blocks. -/
theorem run_conservation (fs : List Flow) {p q : Pool} (h : run p fs = some q) :
    q.units + totalOut fs = p.units + totalIn fs := by
  induction fs generalizing p with
  | nil =>
      simp only [run] at h
      cases Option.some.inj h
      simp [totalIn, totalOut]
  | cons f fs ih =>
      simp only [run] at h
      cases ha : apply p f with
      | none => simp [ha] at h
      | some next =>
          simp only [ha, Option.bind_some] at h
          have one := (apply_conservation ha).1
          have rest := ih h
          simp only [totalIn, totalOut]
          omega

theorem run_no_excess_exit (fs : List Flow) {p q : Pool} (h : run p fs = some q) :
    totalOut fs ≤ p.units + totalIn fs := by
  have hc := run_conservation fs h
  omega

/-- Four u64 lanes, in precisely the Rust `pools_word` order. Byte-level
    big-endian encoding is deliberately not claimed to be verified here. -/
def pools_word (a b : Pool) : List Nat := [a.units, a.shares, b.units, b.shares]

theorem pools_word_injective {a b c d : Pool}
    (h : pools_word a b = pools_word c d) : a = c ∧ b = d := by
  cases a; cases b; cases c; cases d
  simp_all [pools_word]

structure DepositRecord where
  asset : Nat
  shares : Nat
  body : Nat
  amount : Nat
  deriving DecidableEq, Repr

def deposit_record (d : DepositRecord) : List Nat := [d.asset, d.shares, d.body, d.amount]

/-- The refund ADDRESS is appended by Solidity `depositKey`, not part of Rust's
record. Its amount remains the original funding; the separate refund credit
is funding minus rounded cost. Keyed consumption belongs to ContractRefinement. -/
def deposit_key_input (d : DepositRecord) (refund : Nat) : List Nat :=
  deposit_record d ++ [refund]

theorem deposit_key_input_injective {d e : DepositRecord} {r s : Nat}
    (h : deposit_key_input d r = deposit_key_input e s) : d = e ∧ r = s := by
  cases d; cases e
  simp_all [deposit_key_input, deposit_record]

/-- An abstract set-backed nullifier accumulator. Refinement from authenticated
    predecessor witnesses requires authentic tree openings and ordered records. -/
def spendNullifier (used : List Nat) (key : Nat) : Option (List Nat) :=
  if key = 0 ∨ key ∈ used then none else some (key :: used)

theorem spendNullifier_rejects_present (used : List Nat) (key : Nat) (h : key ∈ used) :
    spendNullifier used key = none := by simp [spendNullifier, h]

inductive NullifierRun : List Nat → List Nat → List Nat → Prop
  | nil (used) : NullifierRun used [] used
  | cons {used next final : List Nat} {key : Nat} {keys : List Nat}
      (head : spendNullifier used key = some next)
      (tail : NullifierRun next keys final) : NullifierRun used (key :: keys) final

theorem spendNullifier_nodup {used next : List Nat} {key : Nat}
    (h : spendNullifier used key = some next) (hu : used.Nodup) : next.Nodup := by
  unfold spendNullifier at h
  split at h
  · contradiction
  · rename_i hf
    cases Option.some.inj h
    exact List.nodup_cons.mpr ⟨fun hk => hf (Or.inr hk), hu⟩

/-- No duplicate survives any finite accepted history, not just one block. -/
theorem nullifier_run_nodup {used keys final : List Nat}
    (h : NullifierRun used keys final) (hu : used.Nodup) : final.Nodup := by
  induction h with
  | nil => exact hu
  | cons head tail ih => exact ih (spendNullifier_nodup head hu)

theorem nullifier_run_keeps_used {used keys final : List Nat}
    (h : NullifierRun used keys final) : ∀ key, key ∈ used → key ∈ final := by
  induction h with
  | nil => intro key hk; exact hk
  | @cons used next final key keys head tail ih =>
      unfold spendNullifier at head
      split at head
      · contradiction
      · cases Option.some.inj head
        intro k hk
        exact ih k (List.mem_cons_of_mem key hk)

theorem nullifier_cannot_be_respent {used keys final : List Nat}
    (h : NullifierRun used keys final) {key : Nat} (hk : key ∈ used) :
    spendNullifier final key = none :=
  spendNullifier_rejects_present final key (nullifier_run_keeps_used h key hk)

/-- `MAX_FORCED` (TacitBlocksV2.sol:115): the floor of queue entries a landing must read
    before it may stop short of an overdue one. It is what the weakest landing the design counts
    on can prove, so a queue of valid entries cannot stop every landing. -/
def maxForced : Nat := 4

/-- Contract queue guard, including the intentional MAX_FORCED work cap and the open day.
    `done` counts reached entries, including invalid/capped entries and skips.
    Source: `_admit`, TacitBlocksV2.sol:1268-1271 (`block.timestamp >= openUntil() &&
    done < queued && judged >= queuedAt(done) + FORCE_DELAY && done - queueDone - skip <
    MAX_FORCED` reverts `QueueOverdue`). `dueAt` includes FORCE_DELAY; `now` is
    `block.timestamp` and `openUntil` is `openUntil()` (`lastSkipped + 1 days`): until then no
    entry is owed. -/
def queueAccepts (old done skipped queued now openUntil judged : Nat) (dueAt : Nat → Nat) : Bool :=
  decide (old ≤ done ∧ done ≤ queued ∧ skipped ≤ done - old ∧
    ¬(openUntil ≤ now ∧ done < queued ∧ dueAt done ≤ judged ∧ done - old - skipped < maxForced))

/-- `openUntil()` (TacitBlocksV2.sol:1032-1034): a day after the last block that passed
    entries over landed. -/
def openUntil (lastSkipped : Nat) : Nat := lastSkipped + 86400

/-- `backlogged()` (TacitBlocksV2.sol:1037-1039): a queued entry has waited FORCE_DELAY +
    WINDOW, and `openUntil` is past. Then anyone may land a block that reaches it. -/
def backlogged (queueDone queued now openUntil queuedAt forceDelay window : Nat) : Prop :=
  queueDone < queued ∧ openUntil ≤ now ∧ queuedAt + forceDelay + window ≤ now

theorem queue_due_progress {old done skipped queued now openUntil judged : Nat}
    {dueAt : Nat → Nat}
    (h : queueAccepts old done skipped queued now openUntil judged dueAt = true)
    (hopen : openUntil ≤ now) (hleft : done < queued) (hdue : dueAt done ≤ judged) :
    maxForced ≤ done - old - skipped := by
  simp only [queueAccepts, decide_eq_true_eq] at h
  omega

/-- The cap is the deployed value, not a model parameter. -/
theorem maxForced_is_four : maxForced = 4 := rfl

/-- With the open day over and an overdue entry still unreached, the guard accepts a landing
    exactly when it read at least `maxForced` entries beyond its explicit skips (and the
    counters are consistent): the cap is both necessary (`queue_due_progress`) and sufficient. -/
theorem queue_overdue_head_accepts_iff {old done skipped queued now openUntil judged : Nat}
    {dueAt : Nat → Nat} (hopen : openUntil ≤ now) (hleft : done < queued)
    (hdue : dueAt done ≤ judged) :
    queueAccepts old done skipped queued now openUntil judged dueAt = true ↔
      (old ≤ done ∧ done ≤ queued ∧ skipped ≤ done - old ∧
        maxForced ≤ done - old - skipped) := by
  simp only [queueAccepts, decide_eq_true_eq]
  constructor
  · intro h
    omega
  · intro h
    omega

/-- Inside the open day no entry is owed: the guard asks only for consistent counters, whatever
    the queue holds and however old its head is. -/
theorem queue_open_day_owes_nothing {old done skipped queued now openUntil judged : Nat}
    {dueAt : Nat → Nat} (hopen : now < openUntil) :
    queueAccepts old done skipped queued now openUntil judged dueAt = true ↔
      (old ≤ done ∧ done ≤ queued ∧ skipped ≤ done - old) := by
  simp only [queueAccepts, decide_eq_true_eq]
  constructor
  · intro h
    exact ⟨h.1, h.2.1, h.2.2.1⟩
  · intro h
    refine ⟨h.1, h.2.1, h.2.2, ?_⟩
    intro hc
    omega

/-- Below the work cap, with the open day over, no overdue entry remains unreached, provided
    queue timestamps are ordered. This does NOT assert every entry executes. -/
theorem queue_no_due_left_below_cap {old done skipped queued now openUntil judged : Nat}
    {dueAt : Nat → Nat}
    (h : queueAccepts old done skipped queued now openUntil judged dueAt = true)
    (hopen : openUntil ≤ now) (hcap : done - old - skipped < maxForced)
    (ordered : ∀ i j, i ≤ j → dueAt i ≤ dueAt j)
    {j : Nat} (hlo : done ≤ j) (hhi : j < queued) : judged < dueAt j := by
  have ht := ordered done j hlo
  simp only [queueAccepts, decide_eq_true_eq] at h
  omega

/-- Nothing is backlogged inside the open day, whatever the queue holds. -/
theorem open_day_is_never_backlogged {queueDone queued now openUntil queuedAt forceDelay window : Nat}
    (hopen : now < openUntil) :
    ¬ backlogged queueDone queued now openUntil queuedAt forceDelay window := by
  intro h
  unfold backlogged at h
  omega

end Tacit.Block
