import Tacit.CurrentParameters

/-!
# Stripe cardinality and conditional batching budgets

This models the `area >> 21` cardinality used by the pinned jagged PCS.
It checks a finite shape registry without supplying or assuming that the
registry enumerates every native verifier shape. At Ziren 6a9a8f2 the
recorded runtime cap check is only in the zk verifier; the other four
numbers are sizing assumptions. A future source patch and enumeration
must supply both coverage and authenticated round areas.

The five batching certificates use separately justified finite curve
interpolation counts. They establish arithmetic at the declared upper
bound on challenge degree. They do not formalize DKT26, Rust execution,
machine-integer overflow, shape enumeration, or a cryptographic experiment.
-/

namespace Tacit.StripeBounds
open Tacit.DKT26

set_option maxRecDepth 100000
set_option maxHeartbeats 0
set_option exponentiation.threshold 10000

def stackHeight : Nat := 21
def stripeArea : Nat := 2^stackHeight

/-- The native expression shifts each round area before adding. -/
def totalStripes (areas : List Nat) : Nat :=
  (areas.map (fun area => area >>> stackHeight)).sum

def Aligned (areas : List Nat) : Prop :=
  ∀ area ∈ areas, area % stripeArea = 0

theorem stripe_area_positive : 0 < stripeArea := by decide

theorem total_stripes_cons (area : Nat) (areas : List Nat) :
    totalStripes (area :: areas) = area / stripeArea + totalStripes areas := by
  simp [totalStripes, stripeArea, Nat.shiftRight_eq_div_pow]

/-- Alignment is the missing premise when moving a shift outside a sum. -/
theorem aligned_area_reconstruction (areas : List Nat) (h : Aligned areas) :
    areas.sum = stripeArea * totalStripes areas := by
  induction areas with
  | nil => simp [totalStripes]
  | cons area areas ih =>
    have ha : area % stripeArea = 0 := h area (by simp)
    have ht : Aligned areas := by
      intro x hx
      exact h x (by simp [hx])
    have he : area = stripeArea * (area / stripeArea) := by
      have hm := Nat.mod_add_div area stripeArea
      omega
    rw [List.sum_cons, total_stripes_cons, Nat.mul_add, ← ih ht, ← he]

theorem aligned_sum_shift (areas : List Nat) (h : Aligned areas) :
    totalStripes areas = areas.sum >>> stackHeight := by
  rw [Nat.shiftRight_eq_div_pow, ← stripeArea, aligned_area_reconstruction areas h]
  exact (Nat.mul_div_cancel_left _ stripe_area_positive).symm

/-- An explicit failure of the unrestricted shift-of-sum rewrite. -/
theorem unaligned_sum_shift_can_differ :
    totalStripes [stripeArea-1,1] = 0 ∧
    ([stripeArea-1,1].sum >>> stackHeight) = 1 := by decide

/-- Unbounded-Nat counterpart of one call site's `next_multiple_of(2^21)`.
It is applied to the packed area of each round, before summing rounds. -/
def paddedArea (packedCells : Nat) : Nat :=
  (packedCells / stripeArea + if packedCells % stripeArea = 0 then 0 else 1) * stripeArea

theorem padded_area_is_aligned (cells : Nat) : paddedArea cells % stripeArea = 0 := by
  simp [paddedArea, Nat.mul_mod]

theorem padded_area_ceil_formula (cells : Nat) :
    paddedArea cells = ((cells + stripeArea - 1) / stripeArea) * stripeArea := by
  unfold paddedArea stripeArea stackHeight
  split <;> omega

theorem padded_area_covers_cells (cells : Nat) : cells ≤ paddedArea cells := by
  unfold paddedArea stripeArea stackHeight
  split <;> omega

theorem per_round_padding_changes_cardinality :
    totalStripes [paddedArea 1,paddedArea 1] = 2 ∧
    totalStripes [paddedArea (1+1)] = 1 := by decide

inductive Profile where
  | core | compress | wrap | compact | zk
  deriving DecidableEq, Repr

def profiles : List Profile := [.core,.compress,.wrap,.compact,.zk]

def cap : Profile → Nat
  | .core => 544
  | .compress => 64
  | .wrap => 24
  | .compact => 544
  | .zk => 544

theorem declared_caps : profiles.map cap = [544,64,24,544,544] := by decide

/-- A source inventory entry, not a theorem about compiled Rust. -/
def recordedRuntimeCheck : Profile → Bool
  | .zk => true
  | _ => false

theorem recorded_runtime_inventory :
    profiles.filter recordedRuntimeCheck = [.zk] := by decide

structure Shape where
  name : String
  profile : Profile
  areas : List Nat
  deriving DecidableEq, Repr

/-- Every round must cover a positive whole number of 2^21-cell stripes. -/
def WellFormed (s : Shape) : Prop :=
  s.areas ≠ [] ∧ ∀ area ∈ s.areas, 0 < area ∧ area % stripeArea = 0

instance (s : Shape) : Decidable (WellFormed s) := by
  unfold WellFormed
  infer_instance

def shapeCertificate (s : Shape) : Bool :=
  decide (WellFormed s) && decide (totalStripes s.areas ≤ cap s.profile)

/-- Empty registries fail closed. Coverage of real shapes is separate. -/
def registryCertificate (registry : List Shape) : Bool :=
  decide (registry ≠ []) && registry.all shapeCertificate

theorem empty_registry_rejected : registryCertificate [] = false := by decide

theorem accepted_shape_well_formed (s : Shape)
    (h : shapeCertificate s = true) : WellFormed s := by
  simp only [shapeCertificate, Bool.and_eq_true, decide_eq_true_eq] at h
  exact h.1

theorem accepted_shape_cap (s : Shape)
    (h : shapeCertificate s = true) : totalStripes s.areas ≤ cap s.profile := by
  simp only [shapeCertificate, Bool.and_eq_true, decide_eq_true_eq] at h
  exact h.2

theorem over_cap_shape_rejected (s : Shape)
    (h : cap s.profile < totalStripes s.areas) : shapeCertificate s = false := by
  have hn : ¬ totalStripes s.areas ≤ cap s.profile := by omega
  simp [shapeCertificate, hn]

theorem registry_member_accepted (registry : List Shape) (s : Shape)
    (hc : registryCertificate registry = true) (hm : s ∈ registry) :
    shapeCertificate s = true := by
  simp only [registryCertificate, Bool.and_eq_true, decide_eq_true_eq] at hc
  exact List.all_eq_true.mp hc.2 s hm

theorem registry_member_cap (registry : List Shape) (s : Shape)
    (hc : registryCertificate registry = true) (hm : s ∈ registry) :
    totalStripes s.areas ≤ cap s.profile :=
  accepted_shape_cap s (registry_member_accepted registry s hc hm)

theorem registry_member_sum_shift (registry : List Shape) (s : Shape)
    (hc : registryCertificate registry = true) (hm : s ∈ registry) :
    totalStripes s.areas = s.areas.sum >>> stackHeight := by
  have hw := accepted_shape_well_formed s (registry_member_accepted registry s hc hm)
  exact aligned_sum_shift s.areas (by intro a ha; exact (hw.2 a ha).2)

/-- The bridge that an actual pinned shape-enumeration result must provide. -/
def Covered (registry : List Shape) (profile : Profile) (areas : List Nat) : Prop :=
  ∃ s ∈ registry, s.profile = profile ∧ s.areas = areas

theorem covered_shape_cap (registry : List Shape) (profile : Profile)
    (areas : List Nat) (hc : registryCertificate registry = true)
    (covered : Covered registry profile areas) : totalStripes areas ≤ cap profile := by
  obtain ⟨s, hm, hp, ha⟩ := covered
  simpa [hp, ha] using registry_member_cap registry s hc hm

theorem curve_degree_monotone (a b : Nat) (h : a ≤ b) :
    curveDegree a ≤ curveDegree b := by
  unfold curveDegree
  omega

/-- The wrap profile was not a round-three curve-certificate row. -/
def wrapBatch : CurveTerm :=
  ⟨⟨"batch/wrap/21",524288,4194304,3,3,1730061,9,32,23,0,123⟩,492,120⟩

/-- Concrete witnesses at each declared cap; compact is the source q6 profile. -/
def batchAtCap : Profile → CurveTerm
  | .core =>
      ⟨⟨"batch/core/21",262144,524288,0,9,393216,13,60,543,0,123⟩,11504,116⟩
  | .compress =>
      ⟨⟨"batch/compress/21",524288,16777216,1,3,4448727,19,130,63,0,119⟩,1102,117⟩
  | .wrap => wrapBatch
  | .compact =>
      ⟨⟨"batch/q6/21",262144,16777216,1,3,3145722,28,261,543,0,116⟩,14156,113⟩
  | .zk =>
      ⟨⟨"batch/private/21",132154,8388608,1,3,1579337,27,259,543,0,117⟩,14092,114⟩

theorem cap_curves_use_cap_degree (p : Profile) :
    (batchAtCap p).base.curve = curveDegree (cap p) := by cases p <;> decide

theorem cap_curves_have_interpolation_surplus (p : Profile) :
    CurveGeometry (batchAtCap p) := by cases p <;> decide

theorem cap_curve_floors : profiles.map (fun p => (batchAtCap p).floor) =
    [116,117,120,113,114] := by decide

theorem cap_curve_floors_exact (p : Profile) :
    curveCertificate (batchAtCap p) (batchAtCap p).floor = true ∧
    curveCertificate (batchAtCap p) ((batchAtCap p).floor+1) = false := by
  cases p <;> decide

theorem cap_curves_clear_112 (p : Profile) :
    curveCertificate (batchAtCap p) 112 = true := by cases p <;> decide

/-- The arithmetic interface to a curve with degree at most the cap degree.
The coding-theory interpretation of that degree bound stays external. -/
def BatchBudget (profile : Profile) (areas : List Nat) : Prop :=
  totalStripes areas ≤ cap profile ∧
  curveDegree (totalStripes areas) ≤ (batchAtCap profile).base.curve ∧
  curveNumerator (batchAtCap profile) * 2^112 ≤
    denominator (batchAtCap profile).base * SecurityBudget.fieldCard

theorem cap_implies_batch_budget (p : Profile) (areas : List Nat)
    (h : totalStripes areas ≤ cap p) : BatchBudget p areas := by
  refine ⟨h, ?_, curve_certificate_exact_bound _ 112 (cap_curves_clear_112 p)⟩
  rw [cap_curves_use_cap_degree]
  exact curve_degree_monotone _ _ h

theorem covered_shape_batch_budget (registry : List Shape) (p : Profile)
    (areas : List Nat) (hc : registryCertificate registry = true)
    (covered : Covered registry p areas) : BatchBudget p areas :=
  cap_implies_batch_budget p areas (covered_shape_cap registry p areas hc covered)

/-- The modeled guard itself is sufficient; an absent native guard is not. -/
theorem accepted_shape_batch_budget (s : Shape)
    (h : shapeCertificate s = true) : BatchBudget s.profile s.areas :=
  cap_implies_batch_budget s.profile s.areas (accepted_shape_cap s h)

end Tacit.StripeBounds
