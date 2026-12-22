import Tacit.CurveCertificates

/-!
# Stripe cardinality and conditional batching budgets

This models the `area >> 21` cardinality used by the pinned jagged PCS and the
cap check on it: a proof that `check_stripe_cap` (called by
`verify_jagged_no_observe_with_profile`) or the `ZK_MAX_STRIPES` test of
`verify_zk_whir_rounds` accepts has a stripe total within the profile's cap, so
the cap bounds the degree of the batching curve. It checks a finite shape
registry without supplying or assuming that the registry enumerates every native
verifier shape; coverage of the native shapes and the authenticity of the
committed round areas the verifier reads are premises of the registry results.

The five batching legs of `Tacit.CurveCertificates` are evaluated at the cap's
curve degree. They establish arithmetic at that upper bound on the challenge
degree. They do not formalize DKT26, Rust execution, machine-integer overflow,
shape enumeration, or a cryptographic experiment.
-/

namespace Tacit.StripeBounds
open Tacit.DKT26 Tacit.CurveCertificates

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

/-- The profiles with their own cap: `core` also stands for the shrink
profile, which has the same `CORE_MAX_STRIPES`, and `zk` for both zk profiles. -/
inductive Profile where
  | core | compress | wrap | compact | zk
  deriving DecidableEq, Repr

def profiles : List Profile := [.core,.compress,.wrap,.compact,.zk]

/-- The stripe count each profile's batching term is charged at. -/
def cap : Profile → Nat
  | .core => 688
  | .compress => 128
  | .wrap => 24
  | .compact => 544
  | .zk => 544

theorem declared_caps : profiles.map cap = [688,128,24,544,544] := by decide

/-- A source inventory entry, not a theorem about compiled Rust: each profile has
a check that rejects a stripe total past its cap (`check_stripe_cap` in
`verify_jagged_no_observe_with_profile` for the jagged profiles, the
`ZK_MAX_STRIPES` test in `verify_zk_whir_rounds` for the zk profile). -/
def recordedRuntimeCheck : Profile → Bool
  | _ => true

theorem recorded_runtime_inventory :
    profiles.filter recordedRuntimeCheck = profiles := by decide

/-- The verifier's check on the committed round areas: it accepts exactly when
the stripe total is within the profile's cap. The native sum saturates at the
machine maximum, which is far above every cap, so its comparison with a cap
gives the same answer as this unbounded sum. -/
def capCheck (p : Profile) (areas : List Nat) : Bool :=
  decide (totalStripes areas ≤ cap p)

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

instance : Inhabited BatchLeg :=
  ⟨⟨⟨"", 0, 0, 0, 0, 0, 0⟩, none, none, ⟨0, 0, 0⟩⟩⟩

/-- Position of each profile's batching leg in `batchLegs`: `compact` is the q6
leg and `zk` the private one. -/
def legIndex : Profile → Nat
  | .core => 0
  | .compress => 1
  | .wrap => 2
  | .compact => 3
  | .zk => 4

def leg (p : Profile) : BatchLeg := batchLegs.getD (legIndex p) default

theorem legs_are_the_profiles : profiles.map leg = batchLegs := by decide

/-- Each leg's curve has the degree of its profile's cap. -/
theorem cap_curves_use_cap_degree (p : Profile) :
    (leg p).code.curve = curveDegree (cap p) := by cases p <;> decide

/-- Every candidate of every leg passes at its floor and fails one bit above. -/
theorem cap_legs_exact (p : Profile) : (leg p).exact = true := by cases p <;> decide

theorem cap_charged_floors :
    profiles.map (fun p => (leg p).charged) = [128, 116, 120, 114, 115] := by decide

/-- Every profile's charged batching floor is at least 112 raw bits. The core leg rests
on the plain unique-decoding curve bound (128.52 raw bits); the compress, wrap, q6 and
private legs rest on the finite interpolation certificate (116.94, 120.31, 114.21 and
115.21 raw bits). -/
theorem cap_charged_floors_reach_112 (p : Profile) : 112 ≤ (leg p).charged := by
  cases p <;> decide

/-- The arithmetic interface to a curve with degree at most the cap degree.
The coding-theory interpretation of that degree bound stays external. -/
def BatchBudget (profile : Profile) (areas : List Nat) : Prop :=
  totalStripes areas ≤ cap profile ∧
  curveDegree (totalStripes areas) ≤ (leg profile).code.curve ∧
  (leg profile).exact = true ∧ 112 ≤ (leg profile).charged

theorem cap_implies_batch_budget (p : Profile) (areas : List Nat)
    (h : totalStripes areas ≤ cap p) : BatchBudget p areas := by
  refine ⟨h, ?_, cap_legs_exact p, cap_charged_floors_reach_112 p⟩
  rw [cap_curves_use_cap_degree]
  exact curve_degree_monotone _ _ h

/-- A proof the verifier's cap check accepts has the conditional batching
budget. -/
theorem cap_check_batch_budget (p : Profile) (areas : List Nat)
    (h : capCheck p areas = true) : BatchBudget p areas :=
  cap_implies_batch_budget p areas (of_decide_eq_true h)

theorem covered_shape_batch_budget (registry : List Shape) (p : Profile)
    (areas : List Nat) (hc : registryCertificate registry = true)
    (covered : Covered registry p areas) : BatchBudget p areas :=
  cap_implies_batch_budget p areas (covered_shape_cap registry p areas hc covered)

/-- A shape accepted by the modeled guard has the conditional batching budget. -/
theorem accepted_shape_batch_budget (s : Shape)
    (h : shapeCertificate s = true) : BatchBudget s.profile s.areas :=
  cap_implies_batch_budget s.profile s.areas (accepted_shape_cap s h)

end Tacit.StripeBounds
