import Tacit.SecurityBudget

/-!
# DKT26 arithmetic certificates with theorem-side multiplicity

The line formula is DKT26 (ePrint 2026/2056), Theorem 4.4 and Lemma 4.3,
`E_ord` at L = D+1. Curve arithmetic must additionally justify the symbolic
interpolant's challenge degree H. `curveCertificate` checks a sufficient
finite interpolation count using Lemma 3.11, then uses that H in E_ord.
Corollary 6.6 concerns interleaving width; it does not remove curve-degree
costs in H. `CurrentParameters` holds the instances; `source-lock.json` holds the pins.

This module proves integer inequalities for those explicit expressions.
It does not prove DKT26's coding-theory theorem, its real-analysis bridge,
or that a concrete PCS experiment meets that theorem's hypotheses. In
particular, source-conformance evidence is separate from the geometry
interpretation of the independent calculator.

`radiusM` fixes eta0; `m` is the theorem multiplicity. Radius 1 is allowed,
but a term charged at theorem multiplicity 1 is rejected. Johnson folds are
certified here; `SecurityBudget.foldCertificate` covers the unique-decoding
folds only.
-/

namespace Tacit.DKT26

set_option maxRecDepth 100000
set_option maxHeartbeats 0
set_option exponentiation.threshold 10000

def theoremMultiplicity (radiusM : Nat) : Nat := max radiusM 3

theorem theorem_multiplicity_ge_three (radiusM : Nat) :
    3 ≤ theoremMultiplicity radiusM := Nat.le_max_right _ _

theorem radius_one_charges_three : theoremMultiplicity 1 = 3 := by decide

theorem theorem_multiplicity_ne_one (radiusM : Nat) :
    theoremMultiplicity radiusM ≠ 1 := by
  have h := theorem_multiplicity_ge_three radiusM
  omega

/-- Exact declared DKT expression. K is coefficient count; D=K-1.
`radiusM=0` requests unique-decoding agreement (1+K/n)/2. Positive
`radiusM` requests eta0=sqrt((K-1)/n)/(2 radiusM). `m` is separately
checked against the clamped theorem rule. Folds charge 3 lists; batching
charges 0. The source and calculator may supply different K for a fold. -/
structure Term where
  label : String
  coefficients : Nat
  domain : Nat
  radiusM : Nat
  m : Nat
  agreement : Nat
  jet : Nat
  zDegree : Nat
  curve : Nat
  listCharge : Nat
  floor : Nat
  deriving DecidableEq, Repr

def degree (t : Term) : Nat := t.coefficients - 1

/-- Two-sided integer comparisons certify the line parameter ceilings. This
alone does not justify using the line's zDegree for a higher-degree curve.
In the positive
radius branch the squared agreement comparisons encode
ceil((1+1/(2 radiusM))*sqrt(D*n)). In the unique branch they encode
ceil((n+K)/2), plus the clamped ceiling for theorem multiplicity.
All denominators of E_ord and the list bound are strictly positive. -/
def Geometry (t : Term) : Prop :=
  2 ≤ t.coefficients ∧ t.coefficients < t.domain ∧
  t.coefficients ≤ t.agreement ∧ t.agreement ≤ t.domain ∧
  3 ≤ t.m ∧ 1 ≤ t.jet ∧ 1 ≤ t.zDegree ∧ 1 ≤ t.curve ∧
  t.domain * degree t < t.agreement^2 ∧
  (if t.radiusM = 0 then
    (t.agreement-1)*2 < t.domain+t.coefficients ∧
    t.domain+t.coefficients ≤ t.agreement*2 ∧
    4*degree t*t.domain < (t.domain+t.coefficients)^2 ∧
    (2*t.m+1)^2*degree t*t.domain ≤ t.m^2*(t.domain+t.coefficients)^2 ∧
    (t.m = 3 ∨ (t.m-1)^2*(t.domain+t.coefficients)^2 <
      (2*t.m-1)^2*degree t*t.domain)
  else
    t.m = theoremMultiplicity t.radiusM ∧
    (t.agreement-1)^2*(2*t.radiusM)^2 <
      (2*t.radiusM+1)^2*degree t*t.domain ∧
    (2*t.radiusM+1)^2*degree t*t.domain ≤
      t.agreement^2*(2*t.radiusM)^2) ∧
  t.jet^2*4*degree t < (2*t.m+1)^2*t.domain ∧
  (2*t.m+1)^2*t.domain ≤ (t.jet+1)^2*4*degree t ∧
  t.zDegree*12*degree t < (2*t.m+1)^2*t.domain ∧
  (2*t.m+1)^2*t.domain ≤ (t.zDegree+1)*12*degree t

instance (t : Term) : Decidable (Geometry t) := by
  unfold Geometry
  infer_instance

theorem valid_multiplicity (t : Term) (h : Geometry t) : 3 ≤ t.m := h.2.2.2.2.1

theorem multiplicity_one_invalid (t : Term) (h : t.m = 1) : ¬ Geometry t := by
  intro hg
  have hm := valid_multiplicity t hg
  omega

/-- The factor multiplying H in Lemma 4.3's ordinary derivative expression. -/
def psi (t : Term) : Nat :=
  1 + (2*degree t-1)*(2*t.jet-1) + 2*(t.jet-2*degree t-1)

def denominator (t : Term) : Nat := t.agreement - degree t

theorem denominator_pos (t : Term) (h : Geometry t) : 0 < denominator t := by
  have hk := h.1
  have ha := h.2.2.1
  unfold denominator degree
  omega

/-- Numerator of E_ord^(curve)(D,A,n;jet,zDegree) at L=K, over
denominator A-D. Nat subtractions agree with integer subtractions under
Geometry. This is the exact curve expression, not stripes times a line. -/
def exceptionalNumerator (t : Term) : Nat :=
  ((2*t.jet-1)*t.zDegree + t.curve*(t.domain-t.coefficients)*t.jet) *
    denominator t +
  (t.domain-t.coefficients+1)*(t.curve*t.jet+t.zDegree*psi t)

def listBound (t : Term) : Nat :=
  min t.jet (t.domain*(t.agreement-degree t) /
    (t.agreement^2-t.domain*degree t))

theorem list_bounded_by_jet (t : Term) : listBound t ≤ t.jet :=
  Nat.min_le_left _ _

theorem list_denominator_pos (t : Term) (h : Geometry t) :
    0 < t.agreement^2-t.domain*degree t := by
  have ha := h.2.2.2.2.2.2.2.2.1
  omega

def numerator (t : Term) : Nat :=
  exceptionalNumerator t + t.listCharge*listBound t*denominator t

theorem list_charge_is_additional (t : Term) :
    exceptionalNumerator t ≤ numerator t := Nat.le_add_right _ _

theorem batching_has_no_list_charge (t : Term) (h : t.listCharge = 0) :
    numerator t = exceptionalNumerator t := by simp [numerator, h]

/-- Arithmetic-expression certificate. Geometry is mandatory: a small
numerical bound alone cannot approve theorem multiplicity 1. For a curve
of degree > 1 this does NOT establish that its symbolic interpolant has
the line's zDegree. Use curveCertificate and its additional H witness. -/
def certificate (t : Term) (bits : Nat) : Bool :=
  decide (Geometry t) &&
  decide (numerator t * 2^bits ≤ denominator t * SecurityBudget.fieldCard)

theorem certificate_requires_geometry (t : Term) (bits : Nat)
    (h : certificate t bits = true) : Geometry t := by
  simp only [certificate, Bool.and_eq_true, decide_eq_true_eq] at h
  exact h.1

theorem certificate_rejects_multiplicity_one (t : Term) (bits : Nat)
    (h : t.m = 1) : certificate t bits = false := by
  have hn := multiplicity_one_invalid t h
  simp [certificate, hn]

theorem certificate_has_exact_bound (t : Term) (bits : Nat)
    (h : certificate t bits = true) :
    numerator t * 2^bits ≤ denominator t * SecurityBudget.fieldCard := by
  simp only [certificate, Bool.and_eq_true, decide_eq_true_eq] at h
  exact h.2

/-- Direct Theorem 4.4 line arithmetic; the source and independent
calculator agree on this formula once K and n are fixed. -/
def lineCertificate (t : Term) (bits : Nat) : Bool :=
  decide (t.curve = 1) && certificate t bits

theorem line_certificate_requires_degree_one (t : Term) (bits : Nat)
    (h : lineCertificate t bits = true) : t.curve = 1 := by
  simp only [lineCertificate, Bool.and_eq_true, decide_eq_true_eq] at h
  exact h.1

/-- A curve needs a separately justified symbolic challenge degree H. The
base term retains line parameters B_jet and B_Z for transparent comparison
with the source; H is used in the curve's actual exceptional expression. -/
structure CurveTerm where
  base : Term
  challengeDegree : Nat
  floor : Nat
  deriving DecidableEq, Repr

/-- Ordinary support i+D*j < m*A, j≤B_jet. An unknown coefficient of
X^i Y^j may have degree ≤ H-curve*j in the challenge. -/
def interpolationVariables (t : CurveTerm) : Nat :=
  ((List.range (t.base.jet+1)).map fun j =>
    (t.base.m*t.base.agreement-degree t.base*j) *
      (t.challengeDegree+1-t.base.curve*j)).sum

/-- At each of n positions, the multiplicity constraints a+b<m have
challenge degree at most H-curve*b. This counts scalar equations, allowing
dependencies. It is therefore a sufficient upper bound on their rank. -/
def interpolationConstraints (t : CurveTerm) : Nat :=
  t.base.domain * ((List.range t.base.m).map fun b =>
    (t.base.m-b)*(t.challengeDegree+1-t.base.curve*b)).sum

/-- A finite dimension surplus supplies the arithmetic premise for the
weighted polynomial-kernel construction in DKT26 Lemma 3.11 (Eq.15).
Constructing that interpolant and proving its coding-theory properties
are external mathematical obligations, not hidden Lean axioms. -/
def CurveGeometry (t : CurveTerm) : Prop :=
  Geometry t.base ∧ t.base.listCharge = 0 ∧
  degree t.base*t.base.jet < t.base.m*t.base.agreement ∧
  interpolationConstraints t < interpolationVariables t

instance (t : CurveTerm) : Decidable (CurveGeometry t) := by
  unfold CurveGeometry
  infer_instance

def curveNumerator (t : CurveTerm) : Nat :=
  ((2*t.base.jet-1)*t.challengeDegree +
      t.base.curve*(t.base.domain-t.base.coefficients)*t.base.jet) *
    denominator t.base +
  (t.base.domain-t.base.coefficients+1) *
    (t.base.curve*t.base.jet+t.challengeDegree*psi t.base)

def curveCertificate (t : CurveTerm) (bits : Nat) : Bool :=
  decide (CurveGeometry t) && decide
    (curveNumerator t * 2^bits ≤ denominator t.base * SecurityBudget.fieldCard)

theorem curve_certificate_requires_surplus (t : CurveTerm) (bits : Nat)
    (h : curveCertificate t bits = true) :
    interpolationConstraints t < interpolationVariables t := by
  simp only [curveCertificate, Bool.and_eq_true, decide_eq_true_eq] at h
  exact h.1.2.2.2

theorem curve_certificate_multiplicity (t : CurveTerm) (bits : Nat)
    (h : curveCertificate t bits = true) : 3 ≤ t.base.m := by
  simp only [curveCertificate, Bool.and_eq_true, decide_eq_true_eq] at h
  exact valid_multiplicity t.base h.1.1

theorem curve_certificate_rejects_no_surplus (t : CurveTerm) (bits : Nat)
    (h : interpolationVariables t ≤ interpolationConstraints t) :
    curveCertificate t bits = false := by
  have hn : ¬ CurveGeometry t := by
    intro hg
    have hs := hg.2.2.2
    omega
  simp [curveCertificate, hn]

theorem curve_certificate_exact_bound (t : CurveTerm) (bits : Nat)
    (h : curveCertificate t bits = true) :
    curveNumerator t * 2^bits ≤ denominator t.base * SecurityBudget.fieldCard := by
  simp only [curveCertificate, Bool.and_eq_true, decide_eq_true_eq] at h
  exact h.2

/-- This only says that the same H gives the same E_ord arithmetic. It
does not supply the separate interpolation-surplus premise. -/
theorem source_H_recovers_source_expression (t : Term) :
    curveNumerator ⟨t,t.zDegree,0⟩ = exceptionalNumerator t := by rfl

/-- The curve degree depends on the number of stripes. Interleaving width
is deliberately absent: Corollary 6.6 transfers a scalar bound over the
same row-code domain without another width factor. This definition does
not by itself prove the corollary's coding-theory hypotheses. -/
def curveDegree (stripes : Nat) : Nat := max (stripes-1) 1

theorem curve_degree_positive (stripes : Nat) : 1 ≤ curveDegree stripes :=
  Nat.le_max_right _ _

theorem curve_degree_of_multiple_stripes (stripes : Nat) (h : 2 ≤ stripes) :
    curveDegree stripes = stripes-1 := by
  unfold curveDegree
  omega

/-- Per-fold evaluation domain; this input must come from the actual
folded code, and is separate from its coefficient count. -/
def foldDomain (rowDomain foldWidth step : Nat) : Nat :=
  rowDomain * 2^(foldWidth-step)

theorem final_fold_uses_row_domain (rowDomain width : Nat) :
    foldDomain rowDomain width width = rowDomain := by simp [foldDomain]

/-- The two private-fold interpretations coincide only at the last binary
fold. For earlier folds, source code scales K with n; the calculator
retains the stage's K. Concrete non-equality witnesses are in CurrentParameters. -/
def sourceFoldCoefficients (coefficients foldWidth step : Nat) : Nat :=
  coefficients * 2^(foldWidth-step)

theorem final_fold_coefficient_conventions_agree (coefficients width : Nat) :
    sourceFoldCoefficients coefficients width width = coefficients := by
  simp [sourceFoldCoefficients]

end Tacit.DKT26
