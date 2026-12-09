import Std

/-!
# Research interfaces, deliberately uninhabited by this project

These are proposition DEFINITIONS, not theorems and not global Lean axioms.
No cryptographic conclusion in another module depends on inhabitants of them.
`AXIOMS.md` lists the real-world assumptions that would be needed to instantiate
them. Quantum games, trace distance, and oracle semantics have NOT been
formalized here; their event-count interfaces must be refined to such semantics.

Errors below are nonnegative numerators in an explicitly supplied COMMON
positive denominator. This avoids floating point and does not assert that the
true quantum probabilities must be rational: rational certified upper bounds
are sufficient.
-/
namespace Tacit.Obligations

abbrev Cell := Fin 2130706433
abbrev PermState := Fin 16 → Cell
abbrev Digest := Fin 8 → Cell

structure Permutation where
  forward : PermState → PermState
  inverse : PermState → PermState
  leftInverse : ∀ x, inverse (forward x) = x
  rightInverse : ∀ x, forward (inverse x) = x

/-- B1's actual function, matching kb31_poseidon2.rs:73-80, not an independent RO. -/
def feedForward (p : Permutation) (x : PermState) : Digest :=
  fun i => p.forward x ⟨i.val, by omega⟩ + x ⟨i.val, by omega⟩

structure RationalBound where
  numerator : Nat
  denominator : Nat
  positive : 0 < denominator

def AtMost (a b : RationalBound) : Prop :=
  a.numerator * b.denominator ≤ b.numerator * a.denominator

/-- B1: exact games must allow BOTH forward and inverse queries to the SAME
ideal permutation used by the construction. No concrete bound is supplied. -/
structure CompressorGames where
  Adversary : Type
  admissible : Adversary → Nat → Prop
  collisionProbability : Adversary → Nat → RationalBound
  preimageProbability : Adversary → Nat → RationalBound

def FeedForwardSecurity (g : CompressorGames)
    (collisionBound preimageBound : Nat → RationalBound) : Prop :=
  ∀ adversary q, g.admissible adversary q →
    AtMost (g.collisionProbability adversary q) (collisionBound q) ∧
    AtMost (g.preimageProbability adversary q) (preimageBound q)

/-- C1 game interface: all three modes share one ideal permutation. The actual
leaf prehash, tree heights, unsalted leaf entropy, opening queries, and duplex
transcript must be supplied by an implementation refinement of this interface. -/
structure WholeTreeGames where
  Adversary : Type
  Extractor : Type
  admissible : Adversary → Nat → Nat → Prop
  polynomialTime : Extractor → Prop
  straightLine : Extractor → Prop
  -- Acceptance plus inconsistent extracted vector (or extraction failure).
  extractionFailure : Extractor → Adversary → Nat → Nat → RationalBound
  -- Real oracle and extractor-emulated oracle experiments.
  simulationDistance : Extractor → Adversary → Nat → Nat → RationalBound
  -- Swap extraction with oracle access, including shared-duplex queries.
  commutationDistance : Extractor → Adversary → Nat → Nat → RationalBound
  extractorQueries : Extractor → Nat → Nat → Nat

/-- The C1 obligation, not established: one efficient straightline extractor
works for every admissible adaptive quantum adversary. q includes setup and
ALL uses of the shared oracle; n bounds the full commitment/opening graph. -/
def WholeTreeQuantumExtractability (g : WholeTreeGames)
    (extract simulation commutation : Nat → Nat → RationalBound)
    (queryBound : Nat → Nat → Nat) : Prop :=
  ∃ extractor, g.polynomialTime extractor ∧ g.straightLine extractor ∧
    ∀ adversary q n, g.admissible adversary q n →
      AtMost (g.extractionFailure extractor adversary q n) (extract q n) ∧
      AtMost (g.simulationDistance extractor adversary q n) (simulation q n) ∧
      AtMost (g.commutationDistance extractor adversary q n) (commutation q n) ∧
      g.extractorQueries extractor q n ≤ queryBound q n

structure CompositionQueries where
  verifier1 : Nat
  verifier2 : Nat
  extractor2 : Nat
  relation2 : Nat
  relation3 : Nat
  deriving Repr, DecidableEq

def firstShift (q : Nat) (c : CompositionQueries) : Nat :=
  q + c.verifier1 + c.verifier2 + c.extractor2

def secondShift (q : Nat) (c : CompositionQueries) : Nat := q + c.verifier1

def commutationShift (q : Nat) (c : CompositionQueries) : Nat :=
  q + 2 * c.verifier1 + c.verifier2 + c.extractor2 + c.relation2 + c.relation3

def commutationCoefficient (c : CompositionQueries) : Nat :=
  2 * (c.verifier1 ^ 2 * c.extractor2 ^ 2 +
    c.extractor2 ^ 2 * (c.relation2 + c.relation3) ^ 2)

/-- Arithmetic transcription of CDHZ26 Theorem 10.6, March 2 revision,
pp.72-73. All error numerators share the caller's common denominator.
This definition does NOT instantiate or prove the cryptographic theorem. -/
def composedExtractionNumerator (error1 error2 commutation3 : Nat → Nat)
    (c : CompositionQueries) (q : Nat) : Nat :=
  2 * error1 (firstShift q c) + 2 * error2 (secondShift q c) +
    commutationCoefficient c * commutation3 (commutationShift q c)

theorem first_shift_accounts_for_work (q : Nat) (c : CompositionQueries) :
    q ≤ firstShift q c := by simp [firstShift]; omega

theorem second_shift_accounts_for_work (q : Nat) (c : CompositionQueries) :
    q ≤ secondShift q c := by simp [secondShift]

theorem commutation_shift_accounts_for_work (q : Nat) (c : CompositionQueries) :
    firstShift q c ≤ commutationShift q c := by
  simp only [firstShift, commutationShift]
  omega

/-- A concrete bookkeeping check: the shifted budgets are 21, 12, 41;
the commutation coefficient here is 16400. -/
theorem composition_bookkeeping_example :
    let c : CompositionQueries := ⟨2, 4, 5, 7, 11⟩
    firstShift 10 c = 21 ∧ secondShift 10 c = 12 ∧
      commutationShift 10 c = 41 ∧ commutationCoefficient c = 16400 := by decide

/-- C1's second obligation. The simulator and commutator must use the SAME
emulated oracle; the paper's exact commutation requirements are obligations,
not supplied by separate random-oracle assumptions for the three hash modes. -/
def RecursiveCompositionObligation
    (error1 error2 commutation3 actualError3 : Nat → Nat)
    (c : CompositionQueries) : Prop :=
  ∀ q, actualError3 q ≤ composedExtractionNumerator error1 error2 commutation3 c q

/-- B2: explicit challenge soundness of the deployed schedule remains open.
Arithmetic certificates in SecurityBudget do not imply this proposition. -/
def ProximitySoundness (Adversary : Type) (admissible : Adversary → Nat → Prop)
    (acceptsFarWord : Adversary → Nat → RationalBound)
    (scheduleBound : Nat → RationalBound) : Prop :=
  ∀ adversary q, admissible adversary q →
    AtMost (acceptsFarWord adversary q) (scheduleBound q)

/-- B3: same-seed determinism is not injectivity or unlinkability. A real
key-hybrid game must include all published keys, revealed bind/nk values,
memo fields, the HMAC PRF hypothesis, and seed entropy/provenance. -/
def WalletKeyUnlinkability (Adversary : Type)
    (realIdealDistance : Adversary → RationalBound)
    (prfReductionBound : Adversary → RationalBound) : Prop :=
  ∀ adversary, AtMost (realIdealDistance adversary) (prfReductionBound adversary)

end Tacit.Obligations
