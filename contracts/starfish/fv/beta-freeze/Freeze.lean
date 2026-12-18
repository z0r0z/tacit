import Std

/- Handwritten model of TacitBlocksV2.sol at a3fc2b0ed. Seconds, natural
   arithmetic, fixed storage snapshot. Only the first two guards of freeze. -/
namespace BetaFreeze

def day : Nat := 86400
def service : Nat := 450
def cap : Nat := 335 * day

structure Queue where
  frozen : Bool
  done : Nat
  queued : Nat
  delay : Nat
  lastLanded : Nat
  skipRun : Nat
  runFrom : Nat
  lastSkipped : Nat
  word : Nat → Nat

def posted (v : Nat) := v % 2^40
def lag (v : Nat) := (v / 2^71) % 2^25

/-- _lag at posting. Nat subtraction implements both zero floors. -/
def nextLag (q : Queue) (i now : Nat) :=
  if i = 0 then 0 else
  let prev := q.word (i - 1)
  min (min (posted prev + lag prev + service - now) ((i - q.done) * service)) cap

theorem nextLag_bound (q : Queue) (i now : Nat) : nextLag q i now ≤ cap := by
  unfold nextLag
  split
  · exact Nat.zero_le _
  · exact Nat.min_le_right _ _

/-- Poster and fee fields cannot affect the two timing fields. -/
theorem unpack (time fee delay poster : Nat) (ht : time < 2^40)
    (hf : fee < 2^31) (hd : delay ≤ cap) :
    let v := time + fee * 2^40 + delay * 2^71 + poster * 2^96
    posted v = time ∧ lag v = delay := by
  simp only [posted, lag, cap, day] at *
  omega

/-- Source order, including clamping before the bounds check. -/
def eligible (q : Queue) (i now : Nat) : Bool :=
  let j := if i < q.done then q.done else i
  if q.frozen || j >= q.queued then false else
  let v := q.word j
  let late := posted v + q.delay
  if now < late + 30 * day then false else
  decide (now ≥ late + 30 * day + lag v) ||
  decide (now ≥ q.lastLanded + 8 * day) ||
  (decide (q.skipRun ≠ 0) && decide (q.done ≥ q.runFrom) &&
    decide (late < q.lastSkipped + 30 * day))

def selected (q : Queue) (i : Nat) := q.word (max i q.done)
def due (q : Queue) (i : Nat) := posted (selected q i) + q.delay + 30 * day
def pass (q : Queue) (i : Nat) : Bool :=
  decide (0 < q.skipRun ∧ q.runFrom ≤ q.done ∧
    posted (selected q i) + q.delay < q.lastSkipped + 30 * day)

/-- Earliest time with this snapshot, not a prediction of future queue state. -/
def opens (q : Queue) (i : Nat) : Nat :=
  if pass q i then due q i else
    max (due q i) (min (due q i + lag (selected q i)) (q.lastLanded + 8 * day))

theorem exact_boundary (q : Queue) (i now : Nat) :
    eligible q i now = true ↔
      q.frozen = false ∧ max i q.done < q.queued ∧ opens q i ≤ now := by
  have clamp : (if i < q.done then q.done else i) = max i q.done := by split <;> omega
  simp only [eligible, clamp, opens, pass, due, selected, Bool.or_eq_true,
    Bool.and_eq_true, decide_eq_true_eq, ge_iff_le]
  cases h : q.frozen <;> simp [h] <;> intro _ <;> split <;> omega

theorem age_floor (q : Queue) (i now : Nat) (h : eligible q i now = true) :
    due q i ≤ now := by
  have t := ((exact_boundary q i now).mp h).2.2
  unfold opens at t
  split at t <;> omega

theorem no_entry (q : Queue) (i now : Nat) (h : q.queued ≤ q.done ∨ q.queued ≤ i) :
    eligible q i now = false := by
  rw [← Bool.not_eq_true, exact_boundary]
  omega

theorem clamp_to_head (q : Queue) (i now : Nat) (h : i ≤ q.done) :
    eligible q i now = eligible q q.done now := by
  apply Bool.eq_iff_iff.mpr
  simp [exact_boundary, opens, pass, due, selected, Nat.max_eq_right h]

theorem bounded_wait (q : Queue) (i now : Nat)
    (live : q.frozen = false) (pending : max i q.done < q.queued)
    (stored : lag (selected q i) ≤ cap)
    (waited : posted (selected q i) + q.delay + 365 * day ≤ now) :
    eligible q i now = true := by
  refine (exact_boundary q i now).mpr ⟨live, pending, ?_⟩
  unfold opens due
  simp only [cap, day] at *
  split <;> omega

/-- The possible opening times before the lag expires. -/
theorem before_lag (q : Queue) (i now : Nat)
    (live : q.frozen = false) (pending : max i q.done < q.queued)
    (old : due q i ≤ now) (early : now < due q i + lag (selected q i)) :
    eligible q i now = true ↔ pass q i = true ∨ q.lastLanded + 8 * day ≤ now := by
  rw [exact_boundary]
  simp only [live, pending, true_and, opens]
  split <;> simp_all <;> omega

/-- When the selected word is a posting with bounded fields, derive the
    wait bound without assuming anything about lag in the previous word. -/
theorem posted_bound (q before : Queue) (i now time fee poster : Nat)
    (live : q.frozen = false) (pending : max i q.done < q.queued)
    (ht : time < 2^40) (hf : fee < 2^31)
    (word : selected q i = time + fee * 2^40 +
      nextLag before (max i q.done) time * 2^71 + poster * 2^96)
    (waited : time + q.delay + 365 * day ≤ now) :
    eligible q i now = true := by
  have bound := nextLag_bound before (max i q.done) time
  obtain ⟨pt, dl⟩ := unpack time fee _ poster ht hf bound
  apply bounded_wait q i now live pending
  · rwa [word, dl]
  · rwa [word, pt]

/-- Test snapshots use seconds relative to T0 and the fixture's 10 minute delay.
    The burst has 400 simultaneous posts. Index j carries j × 450 seconds. -/
private def burst (done last : Nat) : Queue :=
  ⟨false, done, 400, 600, last, 0, 0, 0, fun j => j * 450 * 2^71⟩

private def t : Nat := 600 + 30 * day

theorem burst_boundary :
    let q := burst 100 (t - 3600)
    eligible q 0 t = false ∧ eligible q 0 (t + 45000 - 1) = false ∧
      eligible q 0 (t + 45000) = true := by decide

theorem inactivity_boundary :
    let q := burst 300 (t - 7 * day)
    eligible q 0 (t + day - 1) = false ∧ eligible q 0 (t + day) = true ∧
      eligible (burst 300 (t - 7 * day + 1)) 0 (t + day) = false := by decide

/-- Synthetic boundary inputs for the strict late comparison and runFrom.
    These are predicate checks, not claims about reachable histories. -/
theorem pass_boundary :
    let q := { burst 100 (2 * t - 3600) with
      skipRun := 1, runFrom := 100, lastSkipped := 1200, word := fun _ => t + 45000 * 2^71 }
    eligible q 0 (2 * t) = false ∧
    eligible { q with lastSkipped := 1201 } 0 (2 * t) = true ∧
    eligible { q with lastSkipped := 1201, runFrom := 101 } 0 (2 * t) = false := by decide

end BetaFreeze
