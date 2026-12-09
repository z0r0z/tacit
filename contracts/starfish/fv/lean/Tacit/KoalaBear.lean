import Std

/-!
# Concrete KoalaBear primality

Elementary divisor proofs and a kernel-evaluated trial-division certificate.
No primality oracle, native evaluation, custom axiom, or external mathematics
library is used.  The prime is the modulus in `spend/src/relation.rs:19` at
`c04d14c19557d446b238364cfff8e128645e3aea`.
-/
namespace Tacit.KoalaBear

def p : Nat := 2130706433

/-- The modulus is exactly the standard KoalaBear expression. -/
theorem modulus_formula : p = 2^31 - 2^24 + 1 := by decide

/-- The elementary divisor characterization of a prime natural number. -/
def Prime (n : Nat) : Prop := 2 ≤ n ∧ ∀ d : Nat, d ∣ n → d = 1 ∨ d = n

/-- The complete interval 2 through floor(sqrt(p)), in manageable chunks.
The nested lists keep the kernel reduction depth bounded. -/
def trialCertificate : Bool :=
  (List.range 181).all fun block =>
    (List.range 256).all fun offset =>
      let d := 2 + block * 256 + offset
      decide (46160 ≤ d ∨ p % d ≠ 0)

set_option maxRecDepth 4096 in
set_option maxHeartbeats 0 in
/-- Each possible nontrivial small divisor is excluded by exact division. -/
theorem trial_certificate_checked : trialCertificate = true := by decide

/-- The checked Boolean certificate covers every integer in its stated range. -/
theorem no_small_divisor (d : Nat) (lo : 2 ≤ d) (hi : d < 46160) : ¬ d ∣ p := by
  have h := trial_certificate_checked
  unfold trialCertificate at h
  have b : (d - 2) / 256 < 181 := by omega
  have o : (d - 2) % 256 < 256 := Nat.mod_lt _ (by decide)
  have hb := List.all_eq_true.mp h ((d - 2) / 256) (List.mem_range.mpr b)
  have ho := List.all_eq_true.mp hb ((d - 2) % 256) (List.mem_range.mpr o)
  have reconstruct : 2 + (d - 2) / 256 * 256 + (d - 2) % 256 = d := by omega
  rw [reconstruct] at ho
  have hm : p % d ≠ 0 := by simpa [show ¬46160 ≤ d by omega] using ho
  intro hd
  exact hm (Nat.mod_eq_zero_of_dvd hd)

/-- KoalaBear's concrete modulus is prime.  Any larger proper divisor would
have a complementary nontrivial divisor in the certified small interval. -/
theorem prime : Prime p := by
  refine ⟨by decide, ?_⟩
  intro d hd
  by_cases h1 : d = 1
  · exact Or.inl h1
  by_cases hp : d = p
  · exact Or.inr hp
  have pos : 0 < p := by decide
  have dpos : 0 < d := Nat.pos_of_dvd_of_pos hd pos
  have dl : 2 ≤ d := by omega
  by_cases ds : d < 46160
  · exact False.elim (no_small_divisor d dl ds hd)
  obtain ⟨k, hk⟩ := hd
  have kp : 0 < k := by
    cases k with
    | zero => simp [p] at hk
    | succ k => omega
  have kne : k ≠ 1 := by
    intro h
    simp [h] at hk
    exact hp hk.symm
  have kl : 2 ≤ k := by omega
  have prod : 46160 * k ≤ p := by
    rw [hk]
    exact Nat.mul_le_mul_right k (by omega)
  have ks : k < 46160 := by dsimp [p] at prod; omega
  have kd : k ∣ p := ⟨d, by simpa [Nat.mul_comm] using hk⟩
  exact False.elim (no_small_divisor k kl ks kd)

/-- Euclid's lemma for the certified concrete prime, proved using core gcd
identities rather than assuming a field structure. -/
theorem dvd_mul (a b : Nat) (h : p ∣ a * b) : p ∣ a ∨ p ∣ b := by
  have hg := prime.2 (Nat.gcd p a) (Nat.gcd_dvd_left p a)
  rcases hg with hg | hg
  · right
    have hh := (Nat.dvd_gcd_mul_iff_dvd_mul (k := p) (n := a) (m := b)).mpr h
    simpa [hg] using hh
  · left
    have hh := Nat.gcd_dvd_right p a
    simpa [hg] using hh

/-- The same exact divisibility property for arbitrary signed integers. -/
theorem int_dvd_mul (a b : Int) (h : (p : Int) ∣ a * b) :
    (p : Int) ∣ a ∨ (p : Int) ∣ b := by
  have hn : p ∣ a.natAbs * b.natAbs := by
    have hh := Int.natAbs_dvd_natAbs.mpr h
    simpa [Int.natAbs_mul] using hh
  rcases dvd_mul a.natAbs b.natAbs hn with ha | hb
  · left
    exact Int.natAbs_dvd_natAbs.mp (by simpa using ha)
  · right
    exact Int.natAbs_dvd_natAbs.mp (by simpa using hb)

end Tacit.KoalaBear
