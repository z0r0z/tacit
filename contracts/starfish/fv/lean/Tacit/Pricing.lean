import Tacit.Conformance

/-!
Arithmetic bridge from the executable Pool-pricing mirror to Block's rate
invariant. Source: block/src/lib.rs:599-621,1109-1137,1275-1285,1317-1331
at d26310b301a38dbaf3d936671218566ec77bcf45. This closes the numerical
`Priced` implication for covers/pays/tips, but not the Rust parser, proof
verification, hash binding, or extraction of effects from source execution.
-/
namespace Tacit.Pricing

open Tacit

/-- The rounded tip never takes more than the worth of the fee shares burned. -/
theorem tip_implies_priced_exit (p : Block.Pool) (asset fee minimum out : Nat)
    (h : Conformance.tip p asset fee minimum = some out) :
    Block.Priced p (Conformance.virtual asset) ⟨0, out, 0, fee⟩ := by
  simp only [Conformance.tip, Conformance.rate] at h
  split at h
  · split at h
    · rename_i hg hfit
      have hout := Option.some.inj h
      subst out
      constructor
      · simp
      · exact Nat.le_trans
          (Nat.div_mul_le_self _ _)
          (Nat.le_trans (Nat.sub_le _ _) (Nat.sub_le _ _))
    · contradiction
  · contradiction

/-- A burned fee with no recipient leaves its entire worth in the pool. -/
theorem retained_fee_priced (p : Block.Pool) (virtual fee : Nat) :
    Block.Priced p virtual ⟨0, 0, 0, fee⟩ := by
  constructor <;> simp

/-- The numerical fields of a source `Effects`: ordinary exit plus optional tip;
    burned shares include BOTH the exit and fee. -/
def effectFlow (paidIn paidOut sharesIn sharesOut fee tipOut : Nat) : Block.Flow :=
  ⟨paidIn, paidOut + tipOut, sharesIn, sharesOut + fee⟩

theorem effects_priced_with_tip (p : Block.Pool)
    (asset paidIn paidOut sharesIn sharesOut fee minimum tipOut : Nat)
    (hin : Conformance.covers p asset paidIn sharesIn = true)
    (hout : Conformance.pays p asset paidOut sharesOut = true)
    (htip : Conformance.tip p asset fee minimum = some tipOut) :
    Block.Priced p (Conformance.virtual asset)
      (effectFlow paidIn paidOut sharesIn sharesOut fee tipOut) := by
  have hd := Conformance.covers_implies_priced_deposit p asset paidIn sharesIn hin
  have he := Conformance.pays_implies_priced_exit p asset paidOut sharesOut hout
  have ht := tip_implies_priced_exit p asset fee minimum tipOut htip
  have h := Block.addFlow_priced hd (Block.addFlow_priced he ht)
  simpa [Block.addFlow, effectFlow] using h

theorem effects_priced_without_tip (p : Block.Pool)
    (asset paidIn paidOut sharesIn sharesOut fee : Nat)
    (hin : Conformance.covers p asset paidIn sharesIn = true)
    (hout : Conformance.pays p asset paidOut sharesOut = true) :
    Block.Priced p (Conformance.virtual asset)
      (effectFlow paidIn paidOut sharesIn sharesOut fee 0) := by
  have hd := Conformance.covers_implies_priced_deposit p asset paidIn sharesIn hin
  have he := Conformance.pays_implies_priced_exit p asset paidOut sharesOut hout
  have ht := retained_fee_priced p (Conformance.virtual asset) fee
  have h := Block.addFlow_priced hd (Block.addFlow_priced he ht)
  simpa [Block.addFlow, effectFlow] using h

/-- All three numerical pricing guards suffice for nondecreasing virtual-share
    rate after a successful update, including the paid fee tip. -/
theorem successful_effect_rate (p q : Block.Pool)
    (asset paidIn paidOut sharesIn sharesOut fee minimum tipOut : Nat)
    (hin : Conformance.covers p asset paidIn sharesIn = true)
    (hout : Conformance.pays p asset paidOut sharesOut = true)
    (htip : Conformance.tip p asset fee minimum = some tipOut)
    (happly : Block.apply p (effectFlow paidIn paidOut sharesIn sharesOut fee tipOut) = some q) :
    (p.units + Conformance.virtual asset) * (q.shares + Conformance.virtual asset) ≤
      (q.units + Conformance.virtual asset) * (p.shares + Conformance.virtual asset) :=
  Block.apply_rate_nondecreasing happly
    (effects_priced_with_tip p asset paidIn paidOut sharesIn sharesOut fee minimum tipOut hin hout htip)

/-- For any finite number of effects priced at the one pre-block rate, their
    successful aggregate update cannot dilute holders. -/
theorem successful_block_rate (p q : Block.Pool) (asset : Nat) (flows : List Block.Flow)
    (hpriced : ∀ f ∈ flows, Block.Priced p (Conformance.virtual asset) f)
    (happly : Block.apply p (Block.sumFlows flows) = some q) :
    (p.units + Conformance.virtual asset) * (q.shares + Conformance.virtual asset) ≤
      (q.units + Conformance.virtual asset) * (p.shares + Conformance.virtual asset) :=
  Block.apply_rate_nondecreasing happly (Block.sumFlows_priced flows hpriced)

end Tacit.Pricing
