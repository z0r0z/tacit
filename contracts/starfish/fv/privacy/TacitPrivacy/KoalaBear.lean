import Mathlib
import TacitPrivacy.Params
import TacitPrivacy.WrapParams
import TacitPrivacy.SatisfiableWrap
import TacitPrivacy.Satisfiable

/-!
# The characteristic of the real field, from the pinned sources

The skip message of the zerocheck is scaled by `rho * 2^k` (`k` the number of high variables), and the
verifier only refuses `rho = 0`.  So the skip theorem (`Wrap.skip_message_uniform`) needs the scale to be
nonzero, which needs `2 ≠ 0` in the challenge field.  Until now that was a hypothesis (`h2`) that the README
discharged by hand: the base field is KoalaBear, whose prime `2130706433` is odd.

This file removes the by-hand step.

* The prime is **read from the pinned Rust sources** by the constant binders: `Params.KOALABEAR_PRIME`
  from the pinned Plonky3 (`koala-bear/src/koala_bear.rs`, the base field of the spend proof) and
  `WrapParams.KB31_MODULUS` from the pinned Ziren tree (the C++ header of its KoalaBear type; the wrap's
  Rust field type is the external crate `p3_koala_bear`, which is not in that tree).  `wrap_modulus_eq_spend_prime`
  checks that the two agree.
* `koalabear_prime_prime`: it is prime (kernel-checked primality, `norm_num`; no `native_decide`), so
  `ZMod KOALABEAR_PRIME` is a field.  It is `2^31 - 2^24 + 1` and `p - 1 = 127 * 2^24`.
* `two_ne_zero_of_charP`: in every field of characteristic `KOALABEAR_PRIME`, in particular in every field
  that is an algebra over `ZMod KOALABEAR_PRIME` (the model's challenge field `E` is one), `2 ≠ 0`.
* `skip_message_uniform_real`, `scale_bad_challenges_le_one_real`: the skip theorem and its count of bad
  challenges (one: `rho = 0`) without the hypothesis `2 ≠ 0`.
* `spend_hypotheses_satisfiable_koalabear`: the satisfiability of the spend side conditions at the real base
  field `ZMod KOALABEAR_PRIME`, with the bound `1056 ≤ p` proved from the bound constant.

All of it is about the model M.  What is not shown: that the Rust type the wrap and the spend proof use
*is* the integers modulo this prime (a statement about the Rust implementation, outside Lean); and the
real extension field is not constructed here (see `Quintic.lean`).
-/

set_option linter.unusedSectionVars false

namespace TacitPrivacy

open Params

/-- The prime the spend side reads from the pinned Plonky3 and the modulus the wrap side reads from the pinned
Ziren tree are the same number. -/
theorem wrap_modulus_eq_spend_prime : WrapParams.KB31_MODULUS = KOALABEAR_PRIME := by decide

/-- The source's own description of the prime: `2^31 - 2^24 + 1`. -/
theorem koalabear_prime_eq : KOALABEAR_PRIME = 2 ^ 31 - 2 ^ 24 + 1 := by decide

/-- `p - 1 = 127 * 2^24` (two-adicity 24). -/
theorem koalabear_prime_sub_one : KOALABEAR_PRIME - 1 = 127 * 2 ^ 24 := by decide

/-- The prime is odd. -/
theorem koalabear_prime_odd : KOALABEAR_PRIME % 2 = 1 := by decide

/-- **The KoalaBear prime is prime** (kernel-checked, by `norm_num`'s primality extension; the number is the
one the binder read from the pinned Plonky3 source). -/
theorem koalabear_prime_prime : Nat.Prime KOALABEAR_PRIME := by
  show Nat.Prime 2130706433
  norm_num

instance : Fact (Nat.Prime KOALABEAR_PRIME) := ⟨koalabear_prime_prime⟩

instance : NeZero KOALABEAR_PRIME := ⟨by decide⟩

/-- **`2 ≠ 0` in every field of characteristic `KOALABEAR_PRIME`.**  The characteristic of a field is the prime
`p` with `(p : E) = 0`; `p ∣ 2` would force `p ≤ 2`, but `p` is `2130706433`. -/
theorem two_ne_zero_of_charP {E : Type*} [Field E] [CharP E KOALABEAR_PRIME] : (2 : E) ≠ 0 := by
  intro h
  have h2 : ((2 : ℕ) : E) = 0 := by exact_mod_cast h
  have hd : KOALABEAR_PRIME ∣ 2 := (CharP.cast_eq_zero_iff E KOALABEAR_PRIME 2).1 h2
  have hle : KOALABEAR_PRIME ≤ 2 := Nat.le_of_dvd (by norm_num) hd
  revert hle
  decide

/-- Every field that is an algebra over `ZMod KOALABEAR_PRIME` has characteristic `KOALABEAR_PRIME`: this is
how the model's challenge field `E` (a field extension of the base field) gets its characteristic. -/
theorem charP_of_zmod_algebra (E : Type*) [Field E] [Algebra (ZMod KOALABEAR_PRIME) E] :
    CharP E KOALABEAR_PRIME :=
  charP_of_injective_algebraMap (algebraMap (ZMod KOALABEAR_PRIME) E).injective KOALABEAR_PRIME

/-- `2 ≠ 0` in every field extension of the real base field. -/
theorem two_ne_zero_of_zmod_algebra (E : Type*) [Field E] [Algebra (ZMod KOALABEAR_PRIME) E] :
    (2 : E) ≠ 0 :=
  haveI := charP_of_zmod_algebra E
  two_ne_zero_of_charP

section Skip

variable {E : Type} [Field E] [Fintype E] [DecidableEq E] [CharP E KOALABEAR_PRIME]

/-- **The skip message at a challenge, in the real characteristic.**  `Wrap.skip_message_uniform_of_challenge`
without its hypothesis `2 ≠ 0`: for every `ρ ≠ 0` and every `k`, the `SKIP_MASK_DEGREE` free coefficients
`a + (ρ * 2^k) • g` are exactly uniform, in every field of characteristic `KOALABEAR_PRIME`. -/
theorem skip_message_uniform_real {ρ : E} (hρ : ρ ≠ 0) (k : ℕ)
    (a : Fin WrapParams.SKIP_MASK_DEGREE → E) :
    (unif (Fin WrapParams.SKIP_MASK_DEGREE → E)).map (fun g => (ρ * 2 ^ k) • g + a)
      = unif (Fin WrapParams.SKIP_MASK_DEGREE → E) :=
  Wrap.skip_message_uniform_of_challenge hρ two_ne_zero_of_charP k a

/-- **One bad challenge value, in the real characteristic.**  At most one `ρ` makes the skip scale `ρ * 2^k`
zero (namely `ρ = 0`), whatever `k`. -/
theorem scale_bad_challenges_le_one_real (k : ℕ) :
    (Finset.univ.filter (fun ρ : E => ρ * 2 ^ k = 0)).card ≤ 1 :=
  Wrap.scale_bad_challenges_le_one two_ne_zero_of_charP k

end Skip

section Spend

/-- The real base field has at least as many elements as the spend side conditions need. -/
theorem koalabear_card_ge : NUM_QUERIES + QUOTIENT_CHUNKS * ROWS ≤ Fintype.card (ZMod KOALABEAR_PRIME) := by
  rw [ZMod.card]
  decide

/-- **The spend side conditions are satisfiable at the real base field.**  `spend_hypotheses_satisfiable` for
`F = ZMod KOALABEAR_PRIME` (the real base field, with the prime read from the pinned source) and every degree-`EXT`
field extension `E` of it: the hypothesis `1056 ≤ |F|` is proved here from the bound constant instead of being
quoted. -/
theorem spend_hypotheses_satisfiable_koalabear {E : Type*} [Field E] [Fintype E]
    [Algebra (ZMod KOALABEAR_PRIME) E] [FiniteDimensional (ZMod KOALABEAR_PRIME) E]
    (hfin : Module.finrank (ZMod KOALABEAR_PRIME) E = EXT)
    (s : Fin (QUOTIENT_CHUNKS - 1 + 1) → ZMod KOALABEAR_PRIME) (hs : ∀ k, s k ≠ 0)
    {U : Type*} [Fintype U] [Nonempty U] :
    ∃ (ST : Finset (ZMod KOALABEAR_PRIME)) (ξT : Fin ROUND_TRACE_POINTS → E)
      (SQ : Finset (ZMod KOALABEAR_PRIME)) (ξQ : Fin ROUND_QUOT_POINTS → E)
      (zvT : Vals (ZMod KOALABEAR_PRIME) E ST ROUND_TRACE_POINTS)
      (zvQ : Fin (QUOTIENT_CHUNKS - 1 + 1) → Vals (ZMod KOALABEAR_PRIME) E SQ ROUND_QUOT_POINTS)
      (c : Fin (QUOTIENT_CHUNKS - 1 + 1) → ZMod KOALABEAR_PRIME),
      ST.card = 2 * NUM_QUERIES ∧ GoodPts (fun y : ST => (y : ZMod KOALABEAR_PRIME)) ξT ∧
      SQ.card = NUM_QUERIES ∧ GoodPts (fun y : SQ => (y : ZMod KOALABEAR_PRIME)) ξQ ∧
      (∀ j, zvT.1 j = cosetVanish ROWS (1 : ZMod KOALABEAR_PRIME) (j : ZMod KOALABEAR_PRIME)) ∧
      (∀ i, zvT.2 i = cosetVanish ROWS (1 : E) (ξT i)) ∧
      (∀ k j, (zvQ k).1 j = cosetVanish ROWS (s k) (j : ZMod KOALABEAR_PRIME)) ∧
      (∀ k i, (zvQ k).2 i = cosetVanish ROWS (algebraMap (ZMod KOALABEAR_PRIME) E (s k)) (ξQ i)) ∧
      (∀ j, zvT.1 j ≠ 0) ∧ (∀ i, zvT.2 i ≠ 0) ∧
      (∀ k j, (zvQ k).1 j ≠ 0) ∧ (∀ k i, (zvQ k).2 i ≠ 0) ∧
      c (Fin.last (QUOTIENT_CHUNKS - 1)) ≠ 0 ∧
      ∀ (Φ : (Fin MAIN_WIDTH → Vals (ZMod KOALABEAR_PRIME) E ST ROUND_TRACE_POINTS) → Fin EXT →
            Vals (ZMod KOALABEAR_PRIME) E SQ ROUND_QUOT_POINTS)
        (aT : Fin MAIN_WIDTH → Vals (ZMod KOALABEAR_PRIME) E ST ROUND_TRACE_POINTS)
        (low : Early (ZMod KOALABEAR_PRIME) (Fin MAIN_WIDTH) (Fin RANDOM_CODEWORDS) U ROWS (2 * ROWS) →
          Fin (QUOTIENT_CHUNKS - 1) × Fin EXT → Vals (ZMod KOALABEAR_PRIME) E SQ ROUND_QUOT_POINTS),
        ∃ aQ : Early (ZMod KOALABEAR_PRIME) (Fin MAIN_WIDTH) (Fin RANDOM_CODEWORDS) U ROWS (2 * ROWS) →
            Fin (QUOTIENT_CHUNKS - 1 + 1) × Fin EXT → Vals (ZMod KOALABEAR_PRIME) E SQ ROUND_QUOT_POINTS,
          (∀ x k d, aQ x (k.castSucc, d) = low x (k, d)) ∧
          QuotientIdentity (RT := Fin RANDOM_CODEWORDS) (fun y : ST => (y : ZMod KOALABEAR_PRIME)) zvT ξT
            zvQ c Φ aT aQ :=
  spend_hypotheses_satisfiable hfin koalabear_card_ge s hs

end Spend

end TacitPrivacy
