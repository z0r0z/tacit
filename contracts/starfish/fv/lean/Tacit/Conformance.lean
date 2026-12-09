import Tacit.Block

/-!
Executable arithmetic mirror of block/src/lib.rs:99-112,585-645.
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

theorem checked_products_fit {p : Block.Pool} {asset paid shares : Nat}
    (h : covers p asset paid shares = true) :
    paid * (rate p asset).2 < 2 ^ 128 ∧ shares * (rate p asset).1 < 2 ^ 128 := by
  simp only [covers, rate, decide_eq_true_eq] at h
  simp only [rate]
  dsimp [maxU128] at h
  omega

end Tacit.Conformance
