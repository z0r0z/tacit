import Tacit.Block

/-!
# Land admission order: the spend cap is checked before any proof is verified

Source-directed projection of `TacitBlocksV2.land` at the commit pinned in `source-lock.json`
(TacitBlocksV2.sol:1056-1078). After the frozen and turn checks, `land` checks the proof
count, then `nSpends = lists.nullifiers.length <= MAX_SPENDS` (`TooManySpends(n)`), then
`_admit` (public values, time, caps and queue guards), and only then runs the verifiers. A
block that fails an earlier guard therefore costs no verification. A verifier that is
disabled is skipped by the source; `accepts i` is true for it here. The verifiers' answers
are inputs, not facts: no accepted-proof soundness is asserted.
-/
namespace Tacit.LandAdmission

/-- `MAX_SPENDS` (TacitBlocksV2.sol:125): the most nullifiers a landed block may publish. The
guest commits the nullifier list's own hash, so the count is what the block's proof attests. -/
def maxSpends : Nat := 45

theorem maxSpends_is_45 : maxSpends = 45 := rfl

inductive Rejection where
  | badProofCount (n : Nat)
  | tooManySpends (n : Nat)
  | admission
  | badProof (i : Nat)
  deriving Repr, DecidableEq

/-- The reverting guard, if any, and how many verifier calls were made before it. -/
structure Outcome where
  result : Option Rejection
  verifierCalls : Nat
  deriving Repr, DecidableEq

/-- Verifiers `i, i+1, ...` (`n` of them) run in order; the first that rejects stops the run. -/
def verifyFrom (accepts : Nat → Bool) : Nat → Nat → Outcome
  | _, 0 => ⟨none, 0⟩
  | i, n + 1 =>
    if accepts i = true then
      ⟨(verifyFrom accepts (i + 1) n).result, (verifyFrom accepts (i + 1) n).verifierCalls + 1⟩
    else ⟨some (.badProof i), 1⟩

/-- The guards of `land` after the frozen and turn checks, in source order. `admitOK` is
`_admit` passing. -/
def landGuards (verifierCount proofsLen nSpends : Nat) (admitOK : Bool)
    (accepts : Nat → Bool) : Outcome :=
  if proofsLen ≠ verifierCount then ⟨some (.badProofCount proofsLen), 0⟩
  else if maxSpends < nSpends then ⟨some (.tooManySpends nSpends), 0⟩
  else if admitOK = false then ⟨some .admission, 0⟩
  else verifyFrom accepts 0 verifierCount

/-- A block with more than `maxSpends` nullifiers is rejected with the count, before any
verifier is called, whatever the proofs or the other guards would have said. -/
theorem too_many_spends_rejected_before_verification
    (verifierCount nSpends : Nat) (admitOK : Bool) (accepts : Nat → Bool)
    (over : maxSpends < nSpends) :
    landGuards verifierCount verifierCount nSpends admitOK accepts =
      ⟨some (.tooManySpends nSpends), 0⟩ := by
  simp [landGuards, over]

/-- At or under the cap the spend count never rejects: an admitted block goes on to
verification. -/
theorem within_cap_reaches_verification
    (verifierCount nSpends : Nat) (accepts : Nat → Bool)
    (within : nSpends ≤ maxSpends) :
    landGuards verifierCount verifierCount nSpends true accepts =
      verifyFrom accepts 0 verifierCount := by
  have : ¬ maxSpends < nSpends := by omega
  simp [landGuards, this]

/-- A verifier run never reports the spend cap: only the guard before it does. -/
theorem verifyFrom_never_cap (accepts : Nat → Bool) (k : Nat) :
    ∀ i n, (verifyFrom accepts i n).result ≠ some (.tooManySpends k) := by
  intro i n
  induction n generalizing i with
  | zero => simp [verifyFrom]
  | succ n ih =>
    by_cases h : accepts i = true <;> simp [verifyFrom, h, ih (i + 1)]

/-- The cap is exactly 45: 45 does not trip this guard, 46 does. -/
theorem cap_boundary (verifierCount : Nat) (admitOK : Bool) (accepts : Nat → Bool) :
    (landGuards verifierCount verifierCount 45 admitOK accepts).result ≠
        some (.tooManySpends 45) ∧
    landGuards verifierCount verifierCount 46 admitOK accepts =
        ⟨some (.tooManySpends 46), 0⟩ := by
  constructor
  · have h45 : ¬ maxSpends < 45 := by decide
    cases admitOK <;> simp [landGuards, h45, verifyFrom_never_cap]
  · exact too_many_spends_rejected_before_verification _ _ _ _ (by decide)

end Tacit.LandAdmission
