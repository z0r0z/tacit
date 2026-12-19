import Tacit.Block

/-!
Executable arithmetic mirror of the constants and Pool methods in
block/src/lib.rs at the commit pinned in `source-lock.json`.
This is hand-written, not extraction. scripts/differential.py compares these
definitions against verbatim Rust functions from the pinned source, including
u128 overflow rejection and u64 saturation. No full-block refinement follows
from that finite test. Preconditions for the Rust comparison: asset<4 and
pool, shares, paid, and share amounts fit u64.
-/
namespace Tacit.Conformance

def maxU128 : Nat := 2 ^ 128 - 1
def maxU64 : Nat := 2 ^ 64 - 1

def virtual (asset : Nat) : Nat :=
  if asset = 0 ∨ asset = 3 then 100000 else 100000000

def minFee (asset : Nat) : Nat :=
  if asset = 0 ∨ asset = 3 then 1000 else if asset = 1 then 1000000 else 2000000

def rate (p : Block.Pool) (asset : Nat) : Nat × Nat :=
  (p.units + virtual asset, p.shares + virtual asset)

def ceilDiv (n d : Nat) : Nat := (n + d - 1) / d

def exitFee (worth : Nat) : Nat :=
  worth / 10000 * 10 + ceilDiv (worth % 10000 * 10) 10000

def covers (p : Block.Pool) (asset paid shares : Nat) : Bool :=
  let (u, s) := rate p asset
  decide (paid * s ≤ maxU128 ∧ shares * u ≤ maxU128 ∧ shares * u ≤ paid * s)

/-- block/src/lib.rs `Pool::cost`: what `shares` are worth at the rate, rounded
up, `none` when the u128 product or the u64 result overflows. A deposit pays at
least this (`covers`); the pool takes in only this, the rest is refunded. -/
def cost (p : Block.Pool) (asset shares : Nat) : Option Nat :=
  let (u, s) := rate p asset
  if shares * u ≤ maxU128 then
    if ceilDiv (shares * u) s ≤ maxU64 then some (ceilDiv (shares * u) s) else none
  else none

def pays (p : Block.Pool) (asset paid shares : Nat) : Bool :=
  let (u, s) := rate p asset
  decide (shares * u ≤ maxU128 ∧ paid * s ≤ maxU128 ∧
    paid * s ≤ shares * u - exitFee (shares * u))

def bought (p : Block.Pool) (asset paid : Nat) : Nat :=
  let (u, s) := rate p asset
  if paid * s ≤ maxU128 then min maxU64 (paid * s / u) else 0

def paidOut (p : Block.Pool) (asset shares : Nat) : Nat :=
  let (u, s) := rate p asset
  if shares * u ≤ maxU128 then min maxU64 ((shares * u - exitFee (shares * u)) / s) else 0

def tip (p : Block.Pool) (asset fee minimum : Nat) : Option Nat :=
  let (u, s) := rate p asset
  let worth := fee * u
  if worth ≤ maxU128 ∧ minimum * s ≤ maxU128 ∧ minimum * s ≤ worth then
    let above := worth - minimum * s
    let out := (above - exitFee above) / s
    if out ≤ maxU64 then some out else none
  else none

def leastFee (p : Block.Pool) (asset : Nat) : Nat :=
  let (u, s) := rate p asset
  min maxU64 (ceilDiv (minFee asset * s) u)

theorem virtual_positive (asset : Nat) : 0 < virtual asset := by
  unfold virtual
  split <;> decide

theorem rate_denominator_positive (p : Block.Pool) (asset : Nat) :
    0 < (rate p asset).2 := by
  have h := virtual_positive asset
  simp only [rate]
  omega

/-- Successful Rust-cost projection: exact round-up result and both machine
width guards. The exact expression is also Solidity `_cost` on matching pools. -/
theorem cost_eq_some_iff (p : Block.Pool) (asset shares c : Nat) :
    cost p asset shares = some c ↔
      shares * (rate p asset).1 ≤ maxU128 ∧
      c = ceilDiv (shares * (rate p asset).1) (rate p asset).2 ∧ c ≤ maxU64 := by
  simp only [cost]
  split
  · split <;> simp_all <;> omega
  · simp_all <;> omega

theorem cost_success (p : Block.Pool) (asset shares c : Nat)
    (h : cost p asset shares = some c) :
    shares * (rate p asset).1 ≤ maxU128 ∧
      c = ceilDiv (shares * (rate p asset).1) (rate p asset).2 ∧ c ≤ maxU64 :=
  (cost_eq_some_iff p asset shares c).mp h

/-- Cost has no zero-denominator failure: virtual shares make it positive.
Its only absent-result cases are the checked product and u64 result bounds. -/
theorem cost_eq_none_iff (p : Block.Pool) (asset shares : Nat) :
    cost p asset shares = none ↔
      maxU128 < shares * (rate p asset).1 ∨
      maxU64 < ceilDiv (shares * (rate p asset).1) (rate p asset).2 := by
  simp only [cost]
  split
  · split <;> simp_all <;> omega
  · simp_all <;> omega

theorem cost_zero (p : Block.Pool) (asset : Nat) : cost p asset 0 = some 0 := by
  have hd := rate_denominator_positive p asset
  have hdiv : ((rate p asset).2 - 1) / (rate p asset).2 = 0 :=
    Nat.div_eq_of_lt (by omega)
  apply (cost_eq_some_iff p asset 0 0).mpr
  simp [ceilDiv, hdiv, maxU128, maxU64]

theorem covers_implies_priced_deposit (p : Block.Pool) (asset paid shares : Nat)
    (h : covers p asset paid shares = true) :
    Block.Priced p (virtual asset) ⟨paid, 0, shares, 0⟩ := by
  simp only [covers, rate, decide_eq_true_eq] at h
  exact ⟨h.2.2, by simp⟩

theorem pays_implies_priced_exit (p : Block.Pool) (asset paid shares : Nat)
    (h : pays p asset paid shares = true) :
    Block.Priced p (virtual asset) ⟨0, paid, 0, shares⟩ := by
  simp only [pays, rate, decide_eq_true_eq] at h
  constructor
  · simp
  · exact Nat.le_trans h.2.2 (Nat.sub_le _ _)

theorem ceilDiv_mul_le (n d : Nat) (hd : 0 < d) : n ≤ ceilDiv n d * d := by
  unfold ceilDiv
  have h1 := Nat.div_add_mod (n + d - 1) d
  have h2 := Nat.mod_lt (n + d - 1) hd
  rw [Nat.mul_comm] at h1
  omega

theorem ceilDiv_le_of_le_mul (n d c : Nat) (hd : 0 < d) (h : n ≤ c * d) :
    ceilDiv n d ≤ c := by
  unfold ceilDiv
  have h1 := Nat.div_add_mod (n + d - 1) d
  have h2 := Nat.mod_lt (n + d - 1) hd
  refine Nat.le_of_not_lt (fun hc => ?_)
  have h3 : c + 1 ≤ (n + d - 1) / d := hc
  have h4 : d * (c + 1) ≤ d * ((n + d - 1) / d) := Nat.mul_le_mul_left d h3
  rw [Nat.mul_add, Nat.mul_comm d c] at h4
  omega

/-- Rounding up changes nothing on a multiple of the divisor. -/
theorem ceilDiv_mul_eq (k d : Nat) (hd : 0 < d) : ceilDiv (k * d) d = k := by
  refine Nat.le_antisymm (ceilDiv_le_of_le_mul _ _ _ hd (Nat.le_refl _)) ?_
  exact Nat.le_of_mul_le_mul_right (ceilDiv_mul_le (k * d) d hd) hd

/-- The cost is worth at least the shares: they are never bought for less. -/
theorem cost_priced (p : Block.Pool) (asset shares c : Nat)
    (h : cost p asset shares = some c) :
    shares * (rate p asset).1 ≤ c * (rate p asset).2 := by
  simp only [cost] at h
  split at h
  · split at h
    · have := Option.some.inj h
      subst this
      exact ceilDiv_mul_le _ _ (rate_denominator_positive p asset)
    · contradiction
  · contradiction

/-- A positive number of shares cannot enter a positive-virtual pool for zero
units, even when the pre-block pool has no real units or shares. -/
theorem cost_positive (p : Block.Pool) (asset shares c : Nat)
    (h : cost p asset shares = some c) (hs : 0 < shares) : 0 < c := by
  have hp := virtual_positive asset
  have hn : 0 < shares * (rate p asset).1 :=
    Nat.mul_pos hs (by simp only [rate]; omega)
  have hc := cost_priced p asset shares c h
  by_cases hz : c = 0
  · simp only [hz, Nat.zero_mul] at hc
    omega
  · omega

/-- Exact ceiling error: the scaled cost covers the worth, and the extra
scaled payment is strictly less than one whole unit at that denominator. -/
theorem cost_rounding_bounds (p : Block.Pool) (asset shares c : Nat)
    (h : cost p asset shares = some c) :
    shares * (rate p asset).1 ≤ c * (rate p asset).2 ∧
      c * (rate p asset).2 < shares * (rate p asset).1 + (rate p asset).2 := by
  refine ⟨cost_priced p asset shares c h, ?_⟩
  have hd := rate_denominator_positive p asset
  have he := (cost_success p asset shares c h).2.1
  rw [he]
  unfold ceilDiv
  have hb := Nat.div_mul_le_self
    (shares * (rate p asset).1 + (rate p asset).2 - 1) (rate p asset).2
  omega

/-- The cost is the least whole payment that is priced: the pool is never
credited more than the shares' worth rounded up. -/
theorem cost_minimal (p : Block.Pool) (asset shares c c' : Nat)
    (h : cost p asset shares = some c)
    (hc' : shares * (rate p asset).1 ≤ c' * (rate p asset).2) : c ≤ c' := by
  simp only [cost] at h
  split at h
  · split at h
    · have := Option.some.inj h
      subst this
      exact ceilDiv_le_of_le_mul _ _ _ (rate_denominator_positive p asset) hc'
    · contradiction
  · contradiction

/-- Whenever `covers` accepts a deposit that fits u64, its cost exists and is
at most what was paid, so `paid - cost` is a true refund. -/
theorem cost_le_paid_of_covers (p : Block.Pool) (asset paid shares : Nat)
    (hc : covers p asset paid shares = true) (hp : paid ≤ maxU64) :
    ∃ c, cost p asset shares = some c ∧ c ≤ paid := by
  have hcov := hc
  simp only [covers, rate, decide_eq_true_eq] at hcov
  have hpos := rate_denominator_positive p asset
  have hle : ceilDiv (shares * (rate p asset).1) (rate p asset).2 ≤ paid :=
    ceilDiv_le_of_le_mul _ _ _ hpos hcov.2.2
  refine ⟨ceilDiv (shares * (rate p asset).1) (rate p asset).2, ?_, hle⟩
  simp only [cost, rate]
  simp only [rate] at hle
  rw [if_pos hcov.2.1, if_pos (Nat.le_trans hle hp)]

/-- Concrete refund vector (also fed to the Rust differential): ETH, pool 1000000,
shares 500000, 7 shares are worth 12.83.. units, so cost is 13; a deposit paying
20 is covered and is refunded 7. -/
theorem cost_refund_vector :
    covers ⟨1000000, 500000⟩ 0 20 7 = true ∧
    cost ⟨1000000, 500000⟩ 0 7 = some 13 ∧ 20 - 13 = 7 := by
  decide

theorem checked_products_fit {p : Block.Pool} {asset paid shares : Nat}
    (h : covers p asset paid shares = true) :
    paid * (rate p asset).2 < 2 ^ 128 ∧ shares * (rate p asset).1 < 2 ^ 128 := by
  simp only [covers, rate, decide_eq_true_eq] at h
  simp only [rate]
  dsimp [maxU128] at h
  omega

end Tacit.Conformance
