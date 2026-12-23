import Tacit.DKT26

/-!
# Curve certificates for the stripe-batching challenge

A jagged opening batches its stripes under one challenge. The combination is a
curve of degree `curve = stripes - 1` over the row code of the first committed
oracle (DKT26 Corollary 6.6: the row-code domain, with no further factor for the
interleaving width). `batching_soundness_bits` in Ziren's `whir/jagged.rs` bounds
the number of exceptional challenges by the least of the expressions it
evaluates, and this file states each of them as an integer certificate over the
same code:

* `paperCertificate`: Lemma 4.3's `E_ord` at the Johnson jet degree and the
  challenge degree of a curve, `H = ceil(curve*(2m+1)^2*n / (12*(K-1))) - 1`
  (DKT26 Remark 6.1, Equation (18)). This is the Remark 6.1 curve bound.
* `finiteCertificate`: the same `E_ord` at a free jet degree `b` and a challenge
  degree `h` for which a finite interpolation count at multiplicity three has
  more unknowns than equations (DKT26 Lemma 3.11). The source searches `b` and
  charges the least bound.
* `plainCertificate`: at the unique-decoding radius, `curve * ((n-K)/2 + 1)`,
  the proximity-gap term of one function times the curve degree.

A `BatchLeg` holds the candidates of one profile side by side. `BatchLeg.charged`
is the largest floor among them, which is the floor of the least bound. The
instances are in the generated block at the end of this file; their numbers come
from `scripts/current_parameters.py`, which compiles the locked Ziren functions
and compares every value with exact arithmetic.

These are integer certificates for explicitly stated expressions. They do not
prove DKT26's coding-theory theorems, its real-analysis bridge, or that the
floating-point source refines the expressions. Every closed computation uses
kernel `decide`.
-/

namespace Tacit.CurveCertificates
open Tacit.DKT26

set_option maxRecDepth 100000
set_option maxHeartbeats 0
set_option exponentiation.threshold 10000

/-- The row code and radius of one batching challenge: `coefficients` is K,
`domain` is n, and `agreement` is `ceil(a n)`. `radiusM = 0` is the
unique-decoding radius, whose theorem multiplicity `m` is the least one the
agreement admits; `radiusM = r > 0` is the Johnson radius
`eta0 = sqrt(rho_-)/(2r)` with theorem multiplicity `max r 3`. `curve` is the
curve degree, one less than the number of stripes. -/
structure Code where
  label : String
  coefficients : Nat
  domain : Nat
  radiusM : Nat
  m : Nat
  agreement : Nat
  curve : Nat
  deriving DecidableEq, Repr

def Code.degree (c : Code) : Nat := c.coefficients - 1

def Code.denominator (c : Code) : Nat := c.agreement - c.degree

/-- The radius half of `DKT26.Geometry`: agreement ceiling, Johnson regime and
theorem multiplicity. The jet and challenge degrees are separate witnesses of
each certificate. -/
def CodeGeometry (c : Code) : Prop :=
  2 ≤ c.coefficients ∧ c.coefficients < c.domain ∧
  c.coefficients ≤ c.agreement ∧ c.agreement ≤ c.domain ∧
  3 ≤ c.m ∧ 1 ≤ c.curve ∧
  c.domain * c.degree < c.agreement^2 ∧
  (if c.radiusM = 0 then
    (c.agreement-1)*2 < c.domain+c.coefficients ∧
    c.domain+c.coefficients ≤ c.agreement*2 ∧
    4*c.degree*c.domain < (c.domain+c.coefficients)^2 ∧
    (2*c.m+1)^2*c.degree*c.domain ≤ c.m^2*(c.domain+c.coefficients)^2 ∧
    (c.m = 3 ∨ (c.m-1)^2*(c.domain+c.coefficients)^2 <
      (2*c.m-1)^2*c.degree*c.domain)
  else
    c.m = theoremMultiplicity c.radiusM ∧
    (c.agreement-1)^2*(2*c.radiusM)^2 <
      (2*c.radiusM+1)^2*c.degree*c.domain ∧
    (2*c.radiusM+1)^2*c.degree*c.domain ≤
      c.agreement^2*(2*c.radiusM)^2)

instance (c : Code) : Decidable (CodeGeometry c) := by
  unfold CodeGeometry
  infer_instance

theorem denominator_pos (c : Code) (h : CodeGeometry c) : 0 < c.denominator := by
  have hk := h.1
  have ha := h.2.2.1
  unfold Code.denominator Code.degree
  omega

/-- The factor multiplying the challenge degree in Lemma 4.3: `DKT26.psi` at
degree `d` and jet degree `b`. -/
def psiAt (d b : Nat) : Nat := 1 + (2*d-1)*(2*b-1) + 2*(b-2*d-1)

/-- Numerator over `A - D` of Lemma 4.3's `E_ord` at jet degree `b` and
challenge degree `h` for a curve of degree `c.curve`. -/
def ordNumerator (c : Code) (b h : Nat) : Nat :=
  ((2*b-1)*h + c.curve*(c.domain-c.coefficients)*b) * c.denominator +
  (c.domain-c.coefficients+1) * (c.curve*b + h*psiAt c.degree b)

def ordCertificate (c : Code) (b h bits : Nat) : Bool :=
  decide (ordNumerator c b h * 2^bits ≤ c.denominator * SecurityBudget.fieldCard)

/-- This is the expression of `DKT26.curveNumerator`; the certificates below differ
in their premises on the challenge degree. -/
theorem ord_numerator_is_curve_numerator (c : Code) (b h z f g : Nat) :
    ordNumerator c b h =
      curveNumerator ⟨⟨c.label, c.coefficients, c.domain, c.radiusM, c.m,
        c.agreement, b, z, c.curve, 0, f⟩, h, g⟩ := rfl

/-- A bound that holds at `bits + 1` holds at `bits`, so a floor that passes
and fails one bit above is the largest. -/
theorem ord_certificate_antitone (c : Code) (b h bits : Nat)
    (hc : ordCertificate c b h (bits+1) = true) :
    ordCertificate c b h bits = true := by
  simp only [ordCertificate, decide_eq_true_eq] at hc ⊢
  exact Nat.le_trans (Nat.mul_le_mul_left _
    (Nat.pow_le_pow_right (by decide) (Nat.le_succ bits))) hc

/-- A jet degree, a challenge degree and the claimed integer floor of the bits
of the certificate they select. -/
structure Witness where
  jet : Nat
  challengeDegree : Nat
  floor : Nat
  deriving DecidableEq, Repr

/-- The jet degree is `ceil((m+1/2)/sqrt(rho_-)) - 1` and the challenge degree
is the curve's `ceil(curve*(m+1/2)^2/(3 rho_-)) - 1`; both ceilings are checked
by two-sided integer comparisons. -/
def PaperGeometry (c : Code) (w : Witness) : Prop :=
  CodeGeometry c ∧
  w.jet^2*4*c.degree < (2*c.m+1)^2*c.domain ∧
  (2*c.m+1)^2*c.domain ≤ (w.jet+1)^2*4*c.degree ∧
  w.challengeDegree*12*c.degree < c.curve*(2*c.m+1)^2*c.domain ∧
  c.curve*(2*c.m+1)^2*c.domain ≤ (w.challengeDegree+1)*12*c.degree

instance (c : Code) (w : Witness) : Decidable (PaperGeometry c w) := by
  unfold PaperGeometry
  infer_instance

def paperCertificate (c : Code) (w : Witness) (bits : Nat) : Bool :=
  decide (PaperGeometry c w) && ordCertificate c w.jet w.challengeDegree bits

theorem paper_certificate_requires_geometry (c : Code) (w : Witness) (bits : Nat)
    (h : paperCertificate c w bits = true) : PaperGeometry c w := by
  simp only [paperCertificate, Bool.and_eq_true, decide_eq_true_eq] at h
  exact h.1

theorem paper_certificate_has_exact_bound (c : Code) (w : Witness) (bits : Nat)
    (h : paperCertificate c w bits = true) :
    ordNumerator c w.jet w.challengeDegree * 2^bits ≤
      c.denominator * SecurityBudget.fieldCard := by
  simp only [paperCertificate, ordCertificate, Bool.and_eq_true,
    decide_eq_true_eq] at h
  exact h.2

/-- Unknown coefficients of the interpolant at multiplicity three: support
`i + D*j < 3A` with `j <= b`, the coefficient of `X^i Y^j` of challenge degree at
most `h - curve*j`. -/
def finiteVariables (c : Code) (w : Witness) : Nat :=
  ((List.range (w.jet+1)).map fun j =>
    (3*c.agreement - c.degree*j) * (w.challengeDegree+1 - c.curve*j)).sum

/-- Scalar equations of the multiplicity conditions at the `n` points, orders
`j <= min 2 b`. -/
def finiteConstraints (c : Code) (w : Witness) : Nat :=
  c.domain * ((List.range (min 2 w.jet + 1)).map fun j =>
    (3-j) * (w.challengeDegree+1 - c.curve*j)).sum

/-- The finite certificate fixes the interpolation multiplicity at three. The
jet degree is free: it is not the Johnson jet degree of the paper certificate.
`curve*b <= h` keeps every count free of natural-number truncation. A strict
surplus of unknowns over equations is the premise of DKT26 Lemma 3.11. -/
def FiniteGeometry (c : Code) (w : Witness) : Prop :=
  CodeGeometry c ∧ c.m = 3 ∧ 1 ≤ w.jet ∧
  c.degree*w.jet < 3*c.agreement ∧ c.curve*w.jet ≤ w.challengeDegree ∧
  finiteConstraints c w < finiteVariables c w

instance (c : Code) (w : Witness) : Decidable (FiniteGeometry c w) := by
  unfold FiniteGeometry
  infer_instance

def finiteCertificate (c : Code) (w : Witness) (bits : Nat) : Bool :=
  decide (FiniteGeometry c w) && ordCertificate c w.jet w.challengeDegree bits

theorem finite_certificate_requires_geometry (c : Code) (w : Witness) (bits : Nat)
    (h : finiteCertificate c w bits = true) : FiniteGeometry c w := by
  simp only [finiteCertificate, Bool.and_eq_true, decide_eq_true_eq] at h
  exact h.1

theorem finite_certificate_fixes_multiplicity (c : Code) (w : Witness) (bits : Nat)
    (h : finiteCertificate c w bits = true) : c.m = 3 :=
  (finite_certificate_requires_geometry c w bits h).2.1

theorem finite_certificate_requires_surplus (c : Code) (w : Witness) (bits : Nat)
    (h : finiteCertificate c w bits = true) :
    finiteConstraints c w < finiteVariables c w :=
  (finite_certificate_requires_geometry c w bits h).2.2.2.2.2

theorem finite_certificate_rejects_no_surplus (c : Code) (w : Witness) (bits : Nat)
    (h : finiteVariables c w ≤ finiteConstraints c w) :
    finiteCertificate c w bits = false := by
  have hn : ¬ FiniteGeometry c w := by
    intro hg
    have hs := hg.2.2.2.2.2
    omega
  simp [finiteCertificate, hn]

theorem finite_certificate_has_exact_bound (c : Code) (w : Witness) (bits : Nat)
    (h : finiteCertificate c w bits = true) :
    ordNumerator c w.jet w.challengeDegree * 2^bits ≤
      c.denominator * SecurityBudget.fieldCard := by
  simp only [finiteCertificate, ordCertificate, Bool.and_eq_true,
    decide_eq_true_eq] at h
  exact h.2

/-- At the unique-decoding radius, `curve * ((n-K)/2 + 1)`, cleared of the
denominator two. -/
def PlainGeometry (c : Code) : Prop := CodeGeometry c ∧ c.radiusM = 0

instance (c : Code) : Decidable (PlainGeometry c) := by
  unfold PlainGeometry
  infer_instance

def plainNumerator (c : Code) : Nat := c.curve * ((c.domain-c.coefficients)+2)

def plainCertificate (c : Code) (bits : Nat) : Bool :=
  decide (PlainGeometry c) &&
    decide (plainNumerator c * 2^bits ≤ 2 * SecurityBudget.fieldCard)

theorem plain_certificate_requires_unique_decoding (c : Code) (bits : Nat)
    (h : plainCertificate c bits = true) : c.radiusM = 0 := by
  simp only [plainCertificate, Bool.and_eq_true, decide_eq_true_eq] at h
  exact h.1.2

theorem plain_certificate_has_exact_bound (c : Code) (bits : Nat)
    (h : plainCertificate c bits = true) :
    plainNumerator c * 2^bits ≤ 2 * SecurityBudget.fieldCard := by
  simp only [plainCertificate, Bool.and_eq_true, decide_eq_true_eq] at h
  exact h.2

/-- The candidates of one profile's batching challenge over one code: the
Remark 6.1 curve bound (`paper`), the finite interpolation certificate if the
code's multiplicity is three, and the plain bound if its radius is unique
decoding. -/
structure BatchLeg where
  code : Code
  finite : Option Witness
  plain : Option Nat
  paper : Witness
  deriving DecidableEq, Repr

def BatchLeg.finiteFloor (l : BatchLeg) : Nat := (l.finite.map Witness.floor).getD 0

def BatchLeg.plainFloor (l : BatchLeg) : Nat := l.plain.getD 0

/-- The floor of the least bound: the largest candidate floor. -/
def BatchLeg.charged (l : BatchLeg) : Nat :=
  max l.paper.floor (max l.finiteFloor l.plainFloor)

/-- The candidate whose floor is the charged one. -/
def BatchLeg.carrier (l : BatchLeg) : String :=
  if l.plainFloor = l.charged then "plain"
  else if l.finiteFloor = l.charged then "finite" else "paper"

/-- Each candidate passes at its floor and fails one bit above. -/
def BatchLeg.exact (l : BatchLeg) : Bool :=
  (paperCertificate l.code l.paper l.paper.floor &&
    !paperCertificate l.code l.paper (l.paper.floor+1)) &&
  (match l.finite with
    | none => true
    | some w => finiteCertificate l.code w w.floor &&
        !finiteCertificate l.code w (w.floor+1)) &&
  (match l.plain with
    | none => true
    | some f => plainCertificate l.code f && !plainCertificate l.code (f+1))

theorem paper_floor_le_charged (l : BatchLeg) : l.paper.floor ≤ l.charged :=
  Nat.le_max_left _ _

theorem finite_floor_le_charged (l : BatchLeg) : l.finiteFloor ≤ l.charged :=
  Nat.le_trans (Nat.le_max_left _ _) (Nat.le_max_right _ _)

theorem plain_floor_le_charged (l : BatchLeg) : l.plainFloor ≤ l.charged :=
  Nat.le_trans (Nat.le_max_right _ _) (Nat.le_max_right _ _)

-- BEGIN GENERATED (scripts/current_parameters.py)
/-! ### The batching legs of the five profiles at stacking height 21

Raw bits are the displayed value of the exact bound; the premises of every theorem below are the
integer comparisons. Each row lists the charged candidate and the Remark 6.1 curve bound side by side.

| leg | stripes | K | n | charged candidate | charged raw bits | Remark 6.1 curve bound, raw bits |
| --- | --- | --- | --- | --- | --- | --- |
| core | 688 | 262144 | 524288 | plain unique-decoding curve bound | 128.52 | 114.96 |
| compress | 128 | 524288 | 16777216 | finite interpolation certificate | 116.94 | 113.64 |
| wrap | 24 | 524288 | 4194304 | finite interpolation certificate | 120.31 | 119.67 |
| q6 | 544 | 262144 | 16777216 | finite interpolation certificate | 114.21 | 110.51 |
| private | 544 | 132154 | 8388608 | finite interpolation certificate | 115.21 | 111.57 |
-/

def coreCode : Code :=
  ⟨"core/21", 262144, 524288, 0, 9, 393216, 687⟩
def compressCode : Code :=
  ⟨"compress/21", 524288, 16777216, 1, 3, 4448727, 127⟩
def wrapCode : Code :=
  ⟨"wrap/21", 524288, 4194304, 3, 3, 1730061, 23⟩
def q6Code : Code :=
  ⟨"q6/21", 262144, 16777216, 1, 3, 3145722, 543⟩
def privateCode : Code :=
  ⟨"private/21", 132154, 8388608, 1, 3, 1579337, 543⟩

/-- The legs in the order core, compress, wrap, q6, private: code, finite interpolation witness,
plain bound floor, Remark 6.1 witness (jet degree, challenge degree, floor). -/
def batchLegs : List BatchLeg := [
  ⟨coreCode, none, some 128, ⟨13, 41334, 114⟩⟩,
  ⟨compressCode, some ⟨12, 2517, 116⟩, none, ⟨19, 16594, 113⟩⟩,
  ⟨wrapCode, some ⟨8, 543, 120⟩, none, ⟨9, 751, 119⟩⟩,
  ⟨q6Code, some ⟨17, 16960, 114⟩, none, ⟨28, 141904, 110⟩⟩,
  ⟨privateCode, some ⟨17, 16786, 115⟩, none, ⟨27, 140743, 111⟩⟩]

/-- Each row code satisfies its radius, agreement and theorem-multiplicity conditions. -/
theorem batch_codes_valid :
    batchLegs.all (fun l => decide (CodeGeometry l.code)) = true := by decide

/-- Every candidate passes at its floor and fails one bit above it. -/
theorem batch_candidates_exact : batchLegs.all BatchLeg.exact = true := by decide

/-- The charged floor of each leg is the largest floor among its candidates. -/
theorem batch_charged_floors :
    batchLegs.map BatchLeg.charged = [128, 116, 120, 114, 115] := by decide

/-- The certificate that carries each leg: core = the plain unique-decoding curve bound (128.52 raw bits); compress, wrap, q6, private = the finite interpolation certificate (116.94, 120.31, 114.21, 115.21 raw bits). -/
theorem batch_certificates :
    batchLegs.map BatchLeg.carrier =
      ["plain", "finite", "finite", "finite", "finite"] := by decide

/-- For q6 and private, the charged batching floor is the finite interpolation certificate (114.21 and 115.21 raw bits); the Remark 6.1 curve bound alone gives 110.51 and 111.57 raw bits; the code charges the better of the two, and both are checked in `Tacit/CurveCertificates.lean`. -/
theorem paper_floors :
    batchLegs.map (fun l => l.paper.floor) = [114, 113, 119, 110, 111] ∧
    batchLegs.all (fun l => decide (l.paper.floor < l.charged)) = true := by decide

/-- The curve degree is the stripe cap less one: `CORE_MAX_STRIPES`, `COMPRESS_MAX_STRIPES`,
`WRAP_MAX_STRIPES`, `COMPACT_MAX_STRIPES` and `ZK_MAX_STRIPES` of the locked sources. -/
theorem batch_curve_degrees : batchLegs.map (fun l => l.code.curve) =
    [curveDegree 688, curveDegree 128, curveDegree 24, curveDegree 544, curveDegree 544] := by decide

/-- Row-code domains `2^(lsh - first fold + rate)`; interleaving width is not a further factor. -/
theorem batch_row_domains : batchLegs.map (fun l => l.code.domain) =
    [2^(21-3+1), 2^(21-2+5), 2^(21-2+3), 2^(21-3+6), 2^23] := by decide

/-- Row-code coefficient counts; the private one is the first zk stage's seeds, main and auxiliary rows. -/
theorem batch_row_coefficients : batchLegs.map (fun l => l.code.coefficients) =
    [2^(21-3), 2^(21-2), 2^(21-2), 2^(21-3), 132154] := by decide
-- END GENERATED

end Tacit.CurveCertificates
