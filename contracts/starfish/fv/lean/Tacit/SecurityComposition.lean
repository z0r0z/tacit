import Tacit.CurrentParameters
import Tacit.StripeBounds
import Tacit.Memo

/-!
# Explicit conditional batching and union bookkeeping

These theorems bound event counts on finite tapes. Every per-component
cryptographic bound stays a theorem parameter. The Q6 example takes its 27
floors from the certified tables: `CurrentParameters` for the queries and the
folds, `StripeBounds` and `CurveCertificates` for the batching term,
`SecurityBudget` for the out-of-domain samples.
The union theorems only add the declared bounds; that each floor bounds the
matching event of an actual experiment is the cited paper theorem and is not
derived here.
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

/-- The five Q6 query phases of the certified query table. -/
def q6Queries : List QueryTerm := (CurrentParameters.queries.drop 7).take 5

/-- The Q6 batching floor: the charged floor of the q6 batching leg. -/
def q6BatchingFloor : Nat := (StripeBounds.leg .compact).charged

/-- The q6 batching floor is 114, carried by the finite interpolation certificate
(114.21 raw bits); the Remark 6.1 curve bound alone gives floor 110. -/
theorem q6_batching_floor_certificate :
    q6BatchingFloor = 114 ∧ (StripeBounds.leg .compact).carrier = "finite" ∧
    (StripeBounds.leg .compact).paper.floor = 110 := by decide

/-- Five query floors, seventeen fold floors, four OOD floors and the batching
floor. Each is checked against its certified table below. -/
def q6RawFloors : List Nat :=
  [118,119,117,119,117] ++ CurrentParameters.q6Folds.map DKT26.Term.floor ++
  q6Ood.map OodTerm.floor ++ [q6BatchingFloor]

def q6RawUnits : Nat := (q6RawFloors.map dyadicUnits).sum

set_option maxRecDepth 2000 in
set_option exponentiation.threshold 1000 in
/-- The 27 explicitly enumerated budgets have at least 112 whole raw bits
after their sum; this is a conservative integer result, not the smallest
floor of the list. -/
theorem q6_conditional_union_certificate :
    q6RawFloors.length = 27 ∧ q6RawUnits ≤ 2^(300-112) := by decide

/-- The example's query floors are themselves kernel-certified. -/
theorem q6_query_floor_certificates :
    q6Queries.map QueryTerm.label =
      ["q6/21/0", "q6/21/1", "q6/21/2", "q6/21/3", "q6/21/4"] ∧
    (q6Queries.zip [118,119,117,119,117]).all
      (fun (t,b) => queryCertificate t b) = true := by decide

/-- Every Q6 fold of the certified table reaches the 145-bit component target
of `params.py` with its integer floor plus the nominal 28 grind bits. -/
theorem q6_nominal_fold_target :
    CurrentParameters.q6Folds.all
      (fun t => decide (145 ≤ t.floor + 28)) = true := by decide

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
