import Tacit.SecurityBudget
import Tacit.Memo

/-!
Historical Round 2 scope: numerical component premises in this module are
pinned to the old accounting. Generic conditional composition lemmas remain
valid, but these tables do not certify the current DKT26 parameterization.
See ROUND3_PARAMETERS.md and CurrentParameters.

# Explicit conditional batching and union bookkeeping

These theorems bound event counts on finite tapes. Every claimed per-component
cryptographic bound remains a theorem parameter. In particular the reported
corrected batching bound (at least 114 whole raw bits) is NOT derived here from
a proximity theorem. The audit guide reports decimal summaries but does not
specify the corrected expression. No decimal summary is certified by fiat.
-/
namespace Tacit.SecurityComposition
open Tacit.SecurityBudget
set_option exponentiation.threshold 1000

/-- A declared integer budget for one event, with its proof attached. -/
structure Component {α : Type} (tapes : List α) where
  event : α → Bool
  bound : Nat
  valid : Memo.count tapes event ≤ bound

def unionBudget {α : Type} {tapes : List α} (cs : List (Component tapes)) : Nat :=
  (cs.map Component.bound).sum

/-- Arbitrarily many possibly correlated events obey the sum of their
individual bounds. No independence premise is needed. -/
theorem component_union_bound {α : Type} (tapes : List α)
    (cs : List (Component tapes)) :
    Memo.count tapes (Memo.anyEvent (cs.map Component.event)) ≤ unionBudget cs := by
  have hb : ((cs.map Component.event).map (Memo.count tapes)).sum ≤ unionBudget cs := by
    induction cs with
    | nil => simp [unionBudget]
    | cons c cs ih =>
        simp only [List.map_cons, List.sum_cons, unionBudget] at *
        have hc := c.valid
        omega
  have hu := Memo.count_union_le tapes (cs.map Component.event)
  omega

/-- Common denominator 2^300 for the numerical-accounting example. -/
def dyadicUnits (bits : Nat) : Nat := 2 ^ (300 - bits)

/-- Five query floors, seventeen fold floors, four OOD floors, and the
reported corrected batching floor. Exact query/fold/OOD certificates are
checked separately; the batching event bound is an explicit missing premise. -/
def q6RawFloors : List Nat :=
  [118,119,117,119,117] ++ q6Folds.map FoldTerm.floor ++
  q6Ood.map OodTerm.floor ++ [114]

def q6RawUnits : Nat := (q6RawFloors.map dyadicUnits).sum

set_option maxRecDepth 2000 in
set_option exponentiation.threshold 1000 in
/-- The 27 explicitly enumerated budgets have at least 112 whole raw bits
after their sum; this is a conservative integer result, not 114 or 117 bits. -/
theorem q6_conditional_union_certificate :
    q6RawFloors.length = 27 ∧ q6RawUnits ≤ 2^(300-112) := by decide

/-- The example's query floors are themselves kernel-certified. -/
theorem q6_query_floor_certificates :
    (q6Queries.zip [118,119,117,119,117]).all
      (fun (t,b) => queryCertificate t b) = true := by decide

/-- If an actual 27-event experiment establishes these component count bounds,
its union has the certified raw count bound. The premise is intentionally
visible; no proximity/batching theorem is smuggled into the conclusion. -/
theorem q6_union_of_established_budgets {α : Type} (tapes : List α)
    (cs : List (Component tapes))
    (h : cs.map Component.bound = q6RawFloors.map dyadicUnits) :
    Memo.count tapes (Memo.anyEvent (cs.map Component.event)) ≤ 2^(300-112) := by
  have hu := component_union_bound tapes cs
  have hb : unionBudget cs = q6RawUnits := by
    simp only [unionBudget, q6RawUnits, h]
  rw [hb] at hu
  exact Nat.le_trans hu q6_conditional_union_certificate.2

/-- A denominator must actually be justified by the experiment. This wrapper
makes the sample-count normalization explicit instead of calling any count
bound a probability claim. -/
theorem q6_normalized_union {α : Type} (tapes : List α)
    (cs : List (Component tapes)) (length : tapes.length = 2^300)
    (budgets : cs.map Component.bound = q6RawFloors.map dyadicUnits) :
    Memo.count tapes (Memo.anyEvent (cs.map Component.event)) * 2^112 ≤ tapes.length := by
  have hu := q6_union_of_established_budgets tapes cs budgets
  have hm := Nat.mul_le_mul_right (2^112) hu
  rw [length]
  exact Nat.le_trans hm (by decide)

/-- The nominal 0/half/full grinding conventions applied to this conservative
112-bit bound give 112/126/140; the convention itself has no security proof. -/
theorem q6_union_credit_conventions :
    creditTwice 112 28 0 = 224 ∧ creditTwice 112 28 1 = 252 ∧
    creditTwice 112 28 2 = 280 := by decide

end Tacit.SecurityComposition
