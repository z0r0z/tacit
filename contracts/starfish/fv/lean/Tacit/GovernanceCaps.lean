import Tacit.ContractDelta

/-!
# Caps governance: packing, `setCaps`' timing rule and which caps apply when

Hand transcription of the cap surface of `contracts/starfish/src/TacitBlocksV2.sol` at the commit
pinned in `source-lock.json` (`58afa1ea8fbb4da9a515ae516618a1e7aa56cac9`): `_units` (913-915),
`_packCaps` (908-910), `_capIn` (903-905), `setCaps` (700-708), `capsAt` (711-713), `capOf`
(716-719), the cap clauses of `deposit` (795-796) and of the deposit loop of `land` (1122-1125), and
the caps `_admit` ties a block to (1261-1263). `ContractDelta.pastCaps` is `_pastCaps` (839-842)
and is connected here to the stored words.

What is modelled, and what is not:
* Natural numbers stand for uint256, uint64 and uint40 values. The one narrowing that matters,
  `capsFrom = uint40(block.timestamp)`, is written as `% 2 ^ 40`; every history theorem carries
  the premise that the clock is below 2^40 seconds (the year 36,812).
* `setCaps` is a function of the caller's address, the block time and the four caps. The ops
  multisig is not modelled: only the contract's rule (`msg.sender == GOVERNANCE != 0`).
* A cap change is modelled as touching the three slots it writes (`caps`, `capsBefore`, `capsFrom`)
  and nothing else. That is a reading of the source, backed by the storage-write check in
  `scripts/governance_differential.py`; it is not a theorem about the bytecode.
* Which financial events consult a cap (`Inflow`) is an inventory of the source, checked by the same
  script: a deposit and the deposits a landing takes in. Exits, moves, withdrawals and reclaims never
  refuse on a cap.

Every theorem is about these Lean definitions, not about the deployed bytecode.
-/
namespace Tacit.GovernanceCaps

/-- `type(uint64).max`, the value `_units` clamps to and the block program's count bound. -/
abbrev maxU64 : Nat := Conformance.maxU64

/-- UNIT (TacitBlocksV2.sol:102): one value unit is 1e10 base units. -/
abbrev unit : Nat := ContractRefinement.unit

/-- TIME_WINDOW (:104): one hour. -/
abbrev timeWindow : Nat := ContractDelta.timeWindow

/-! ### Packing and unpacking the four caps -/

/-- `_units` (:913-915): a cap in base units as the chain counts it, whole value units, at most
u64's: `cap / UNIT > type(uint64).max ? type(uint64).max : uint64(cap / UNIT)`. The `uint64(...)`
cast of the second branch is the identity there. -/
def unitsOf (cap : Nat) : Nat :=
  if cap / unit > maxU64 then maxU64 else cap / unit

/-- `_packCaps` (:908-910): the four caps in base units (`base 0` ETH's, `base 1` TAC's, `base 2`
DAI's, `base 3` wstETH's) packed as the block program's word 17, ETH's in the top 64 bits:
`(units(b0) << 192) | (units(b1) << 128) | (units(b2) << 64) | units(b3)`. -/
def packCaps (base : Nat → Nat) : Nat :=
  (unitsOf (base 0) <<< 192) ||| (unitsOf (base 1) <<< 128) |||
    (unitsOf (base 2) <<< 64) ||| unitsOf (base 3)

/-- `_capIn` (:903-905): the cap of `asset` (1 ETH, 2 TAC, 3 DAI, 4 wstETH) in packed caps,
`uint64(packed >> (64 * (ASSETS - asset)))`. The source's `ASSETS - asset` is a checked
subtraction; callers reach it only through `_isAsset` (the four assets) or a stored deposit. -/
def capIn (packed asset : Nat) : Nat :=
  (packed >>> (64 * (4 - asset))) % 2 ^ 64

/-- `_isAsset` (:889-891): `asset != 0 && uint256(asset) <= ASSETS`. -/
def isAsset (asset : Nat) : Prop := asset ≠ 0 ∧ asset ≤ 4

instance (asset : Nat) : Decidable (isAsset asset) := inferInstanceAs (Decidable (_ ∧ _))

/-- `capOf` (:716-719): `BadAsset` (none) off the four assets, else `uint64(_capIn(caps, asset))`. -/
def capOf (packed asset : Nat) : Option Nat :=
  if isAsset asset then some (capIn packed asset % 2 ^ 64) else none

theorem unitsOf_le_max (cap : Nat) : unitsOf cap ≤ maxU64 := by
  unfold unitsOf
  split <;> omega

/-- A cap that reads back below the u64 bound is its whole value units, rounded down. -/
theorem unitsOf_exact_in_range (cap : Nat) (fits : cap / unit ≤ maxU64) :
    unitsOf cap = cap / unit := by
  unfold unitsOf
  split <;> omega

/-- A cap past the u64 bound is clamped to it. -/
theorem unitsOf_clamps (cap : Nat) (over : maxU64 < cap / unit) : unitsOf cap = maxU64 := by
  unfold unitsOf
  split <;> omega

/-- A cap that is a whole number of value units, at most u64's, reads back exactly: packing keeps
every such cap lossless. -/
theorem unitsOf_whole_units (u : Nat) (fits : u ≤ maxU64) : unitsOf (u * unit) = u := by
  have h : u * unit / unit = u := Nat.mul_div_cancel u (by decide)
  unfold unitsOf
  rw [h]
  split <;> omega

/-- `type(uint256).max`, the constructor's and `setCaps`' "no cap", becomes the u64 maximum. -/
theorem unitsOf_no_cap : unitsOf (2 ^ 256 - 1) = maxU64 := by decide

/-- A cap never rounds up: the stored units, in base units, are at most what governance named. -/
theorem unitsOf_never_rounds_up (cap : Nat) : unitsOf cap * unit ≤ cap := by
  unfold unitsOf
  split
  · rename_i over
    have h1 : maxU64 * unit ≤ (cap / unit) * unit := Nat.mul_le_mul_right _ (by omega)
    have h2 : (cap / unit) * unit ≤ cap := Nat.div_mul_le_self cap unit
    omega
  · exact Nat.div_mul_le_self cap unit

/-- A cap below the clamp loses less than one value unit (1e10 base units). -/
theorem unitsOf_loses_less_than_a_unit (cap : Nat) (fits : cap / unit ≤ maxU64) :
    cap < (unitsOf cap + 1) * unit := by
  rw [unitsOf_exact_in_range cap fits]
  have hu : unit = 10000000000 := rfl
  rw [hu]
  omega

theorem unitsOf_monotone (a b : Nat) (le : a ≤ b) : unitsOf a ≤ unitsOf b := by
  have hu : unit = 10000000000 := rfl
  have hm : maxU64 = 2 ^ 64 - 1 := rfl
  unfold unitsOf
  rw [hu, hm]
  split <;> split <;> omega

/-- The four packed lanes do not overlap, so the source's `|` of the shifted lanes is their sum. -/
theorem packCaps_is_the_sum (base : Nat → Nat) :
    packCaps base = unitsOf (base 0) * 2 ^ 192 + unitsOf (base 1) * 2 ^ 128 +
      unitsOf (base 2) * 2 ^ 64 + unitsOf (base 3) := by
  have l0 := unitsOf_le_max (base 0)
  have l1 := unitsOf_le_max (base 1)
  have l2 := unitsOf_le_max (base 2)
  have l3 := unitsOf_le_max (base 3)
  have hm : maxU64 = 2 ^ 64 - 1 := rfl
  have s1 : (unitsOf (base 2) <<< 64) ||| unitsOf (base 3) =
      unitsOf (base 2) * 2 ^ 64 + unitsOf (base 3) := by
    rw [Nat.shiftLeft_eq, Nat.mul_comm (unitsOf (base 2)) (2 ^ 64)]
    exact (Nat.two_pow_add_eq_or_of_lt (by omega) (unitsOf (base 2))).symm
  have b1 : unitsOf (base 2) * 2 ^ 64 + unitsOf (base 3) < 2 ^ 128 := by omega
  have s2 : (unitsOf (base 1) <<< 128) ||| (unitsOf (base 2) * 2 ^ 64 + unitsOf (base 3)) =
      unitsOf (base 1) * 2 ^ 128 + (unitsOf (base 2) * 2 ^ 64 + unitsOf (base 3)) := by
    rw [Nat.shiftLeft_eq, Nat.mul_comm (unitsOf (base 1)) (2 ^ 128)]
    exact (Nat.two_pow_add_eq_or_of_lt b1 (unitsOf (base 1))).symm
  have b2 : unitsOf (base 1) * 2 ^ 128 + (unitsOf (base 2) * 2 ^ 64 + unitsOf (base 3)) < 2 ^ 192 := by
    omega
  have s3 : (unitsOf (base 0) <<< 192) ||| (unitsOf (base 1) * 2 ^ 128 +
      (unitsOf (base 2) * 2 ^ 64 + unitsOf (base 3))) =
      unitsOf (base 0) * 2 ^ 192 + (unitsOf (base 1) * 2 ^ 128 +
        (unitsOf (base 2) * 2 ^ 64 + unitsOf (base 3))) := by
    rw [Nat.shiftLeft_eq, Nat.mul_comm (unitsOf (base 0)) (2 ^ 192)]
    exact (Nat.two_pow_add_eq_or_of_lt b2 (unitsOf (base 0))).symm
  have e : packCaps base = (unitsOf (base 0) <<< 192) ||| ((unitsOf (base 1) <<< 128) |||
      ((unitsOf (base 2) <<< 64) ||| unitsOf (base 3))) := by
    unfold packCaps
    rw [Nat.or_assoc, Nat.or_assoc]
  rw [e, s1, s2, s3]
  omega

/-- The packed word is a 256-bit word: the four lanes fill it exactly. -/
theorem packCaps_lt (base : Nat → Nat) : packCaps base < 2 ^ 256 := by
  have l0 := unitsOf_le_max (base 0)
  have l1 := unitsOf_le_max (base 1)
  have l2 := unitsOf_le_max (base 2)
  have l3 := unitsOf_le_max (base 3)
  have hm : maxU64 = 2 ^ 64 - 1 := rfl
  rw [packCaps_is_the_sum]
  omega

/-- Unpacking is lossless in range: lane `asset` of the packed caps is that asset's cap in whole
value units (clamped to u64), for each of the four assets (ETH 1, TAC 2, DAI 3, wstETH 4). -/
theorem capIn_packCaps (base : Nat → Nat) (asset : Nat) (a : isAsset asset) :
    capIn (packCaps base) asset = unitsOf (base (asset - 1)) := by
  obtain ⟨a0, a4⟩ := a
  have l0 := unitsOf_le_max (base 0)
  have l1 := unitsOf_le_max (base 1)
  have l2 := unitsOf_le_max (base 2)
  have l3 := unitsOf_le_max (base 3)
  have hm : maxU64 = 2 ^ 64 - 1 := rfl
  unfold capIn
  rw [Nat.shiftRight_eq_div_pow, packCaps_is_the_sum]
  have : asset = 1 ∨ asset = 2 ∨ asset = 3 ∨ asset = 4 := by omega
  rcases this with rfl | rfl | rfl | rfl <;> simp <;> omega

theorem capIn_le_max (packed asset : Nat) : capIn packed asset ≤ maxU64 := by
  have h : capIn packed asset < 2 ^ 64 := Nat.mod_lt _ (by decide)
  have hm : maxU64 = 2 ^ 64 - 1 := rfl
  omega

/-- Two cap vectors pack to the same word exactly when each of the four caps counts the same
whole value units: the clamp and the rounding down are the only information packing loses. -/
theorem packCaps_eq_iff (base base' : Nat → Nat) :
    packCaps base = packCaps base' ↔
      unitsOf (base 0) = unitsOf (base' 0) ∧ unitsOf (base 1) = unitsOf (base' 1) ∧
      unitsOf (base 2) = unitsOf (base' 2) ∧ unitsOf (base 3) = unitsOf (base' 3) := by
  constructor
  · intro h
    have e1 := capIn_packCaps base 1 ⟨by decide, by decide⟩
    have e2 := capIn_packCaps base 2 ⟨by decide, by decide⟩
    have e3 := capIn_packCaps base 3 ⟨by decide, by decide⟩
    have e4 := capIn_packCaps base 4 ⟨by decide, by decide⟩
    have f1 := capIn_packCaps base' 1 ⟨by decide, by decide⟩
    have f2 := capIn_packCaps base' 2 ⟨by decide, by decide⟩
    have f3 := capIn_packCaps base' 3 ⟨by decide, by decide⟩
    have f4 := capIn_packCaps base' 4 ⟨by decide, by decide⟩
    rw [h] at e1 e2 e3 e4
    simp only [Nat.reduceSub] at e1 e2 e3 e4 f1 f2 f3 f4
    exact ⟨by omega, by omega, by omega, by omega⟩
  · rintro ⟨h0, h1, h2, h3⟩
    rw [packCaps_is_the_sum, packCaps_is_the_sum, h0, h1, h2, h3]

/-- `capOf` answers the packed lane on the four assets and refuses every other asset (`BadAsset`). -/
theorem capOf_on_assets (packed asset : Nat) (a : isAsset asset) :
    capOf packed asset = some (capIn packed asset) := by
  have h : capIn packed asset % 2 ^ 64 = capIn packed asset := Nat.mod_eq_of_lt (Nat.mod_lt _ (by decide))
  simp [capOf, a, h]

theorem capOf_refuses_other_assets (packed asset : Nat) (a : ¬ isAsset asset) :
    capOf packed asset = none := by
  simp [capOf, a]

/-- A cap vector read through `capOf` gives each asset's cap in whole value units. -/
theorem capOf_packCaps (base : Nat → Nat) (asset : Nat) (a : isAsset asset) :
    capOf (packCaps base) asset = some (unitsOf (base (asset - 1))) := by
  rw [capOf_on_assets _ _ a, capIn_packCaps base asset a]

/-! ### Which deposits a cap admits -/

/-- The cap clauses of `deposit` (:795-796): `held` is `inChain(asset)`, `pendingIn` the asset's
pending deposits, `amount` the deposit, all in value units, and `cap` is `_capIn(caps, asset)`:
the deposit is refused (`OverCap`) when `held + pendingIn + amount > type(uint64).max` or
`held + amount > cap`. -/
def depositFits (held pendingIn amount cap : Nat) : Prop :=
  ¬ (held + pendingIn + amount > maxU64 ∨ held + amount > cap)

theorem depositFits_iff (held pendingIn amount cap : Nat) :
    depositFits held pendingIn amount cap ↔
      held + pendingIn + amount ≤ maxU64 ∧ held + amount ≤ cap := by
  unfold depositFits
  omega

/-- Pending deposits count nothing against a cap: with the u64 bound met, whether a deposit fits
does not depend on how much is pending. -/
theorem deposit_cap_ignores_pending (held p p' amount cap : Nat)
    (fits : depositFits held p amount cap) (bound : held + p' + amount ≤ maxU64) :
    depositFits held p' amount cap := by
  rw [depositFits_iff] at *
  exact ⟨bound, fits.2⟩

/-- A stored cap equal to the u64 maximum ("no cap", `unitsOf_no_cap`) adds nothing to the u64
bound that `deposit` always applies. -/
theorem no_cap_is_the_u64_bound (held pendingIn amount : Nat) :
    depositFits held pendingIn amount maxU64 ↔ held + pendingIn + amount ≤ maxU64 := by
  rw [depositFits_iff]
  omega

/-- A zero cap (the TAC cap to prepare a `switchTac`) refuses every deposit: `depositKey` needs
`amount > 0`. -/
theorem zero_cap_refuses_every_deposit (held pendingIn amount : Nat) (positive : 0 < amount) :
    ¬ depositFits held pendingIn amount 0 := by
  rw [depositFits_iff]
  omega

/-- Raising a cap never turns a fitting deposit away. -/
theorem depositFits_monotone (held pendingIn amount cap cap' : Nat) (le : cap ≤ cap')
    (fits : depositFits held pendingIn amount cap) : depositFits held pendingIn amount cap' := by
  rw [depositFits_iff] at *
  omega

/-- The deposit loop of `land` (:1122-1125) tests the cap in value units
(`inChain_[a] + taken > _capIn(capsThen, asset)` reverts); the financial projection
`ContractDelta.landOne` tests base units. The two tests agree once the cap is scaled by UNIT. -/
theorem land_cap_test_scales (chainUnits takenUnits capUnits : Nat) :
    chainUnits * unit + takenUnits * unit ≤ capUnits * unit ↔ chainUnits + takenUnits ≤ capUnits := by
  rw [← Nat.add_mul]
  exact Nat.mul_le_mul_right_iff (by decide)

/-- A landing that would take a deposit in past the cap named for its block is refused, in the
financial projection with the cap in base units: the cap of the packed word, in value units, times
UNIT. -/
theorem land_refuses_past_the_packed_cap (packed asset : Nat) (s : ContractDelta.KeyedState)
    (d : ContractDelta.DepositClaim)
    (over : capIn packed asset * unit < s.ledger.chain + d.taken) :
    ContractDelta.landOne (capIn packed asset * unit) s d = none :=
  ContractDelta.over_cap_land_rejects _ s d over

/-- Raising a cap never makes a landing fail: a deposit list the financial projection accepts under
a cap is accepted under any larger one, with the same result. -/
theorem landInputs_monotone_in_cap (cap cap' : Nat) (le : cap ≤ cap') :
    ∀ (s t : CurrencySolvency.State) (ns : List EntryPoints.LandInput),
      EntryPoints.landInputs cap s ns = some t → EntryPoints.landInputs cap' s ns = some t := by
  intro s t ns
  induction ns generalizing s with
  | nil => intro h; simpa [EntryPoints.landInputs] using h
  | cons n ns ih =>
    intro h
    simp only [EntryPoints.landInputs] at h ⊢
    split at h
    · rename_i hg
      have hg' : n.funded ≤ s.pending ∧ n.taken ≤ n.funded ∧ s.chain + n.taken ≤ cap' :=
        ⟨hg.1, hg.2.1, Nat.le_trans hg.2.2 le⟩
      rw [if_pos hg']
      exact ih _ h
    · contradiction

/-- A landing that takes no deposit in reads no cap: exits and moves go through under every cap,
however low. -/
theorem landCall_without_deposits_ignores_the_cap (s : CurrencySolvency.State) (cap cap' expectedPool : Nat)
    (exits migrations : List Nat) (guards : Bool) :
    EntryPoints.landCall s cap expectedPool [] exits migrations guards =
      EntryPoints.landCall s cap' expectedPool [] exits migrations guards := rfl

/-! ### `setCaps`: who, when, and what it writes -/

/-- The three storage slots `setCaps` reads and writes: `caps` (:331), `capsBefore` (:333) and
`capsFrom` (:256, a uint40). `caps` and `capsBefore` are packed words. -/
structure CapsState where
  caps : Nat
  capsBefore : Nat
  capsFrom : Nat
  deriving Repr, DecidableEq

/-- The constructor (:582-584) stores the packed initial caps in both slots and never writes
`capsFrom`, which stays zero. -/
def CapsState.genesis (packed : Nat) : CapsState := ⟨packed, packed, 0⟩

/-- The two refusals of `setCaps`: `NotGovernance` (:501-504) and `TooSoon` (:701). -/
inductive Refusal where
  | notGovernance
  | tooSoon
  deriving Repr, DecidableEq

/-- `setCaps` (:700-708). `governance` is the immutable `GOVERNANCE` (zero for none), `sender` the
caller, `now` the block time and `newCaps` the four caps in base units. The modifier
`onlyGovernance` (:501-504) reverts unless `msg.sender == GOVERNANCE && GOVERNANCE != address(0)`;
then the call reverts when `block.timestamp != capsFrom && block.timestamp <= capsFrom + TIME_WINDOW`;
else, when `capsFrom < block.timestamp`, `capsBefore` takes the old `caps`, and `caps`, `capsFrom`
take the new packed caps and the time (a second change in the same second leaves `capsBefore`
as it was). -/
def setCaps (governance sender now : Nat) (s : CapsState) (newCaps : Nat → Nat) :
    Except Refusal CapsState :=
  if ¬ (sender = governance ∧ governance ≠ 0) then .error .notGovernance
  else if now ≠ s.capsFrom ∧ now ≤ s.capsFrom + timeWindow then .error .tooSoon
  else .ok { caps := packCaps newCaps
             capsBefore := if s.capsFrom < now then s.caps else s.capsBefore
             capsFrom := now % 2 ^ 40 }

/-- `capsAt(t)` (:711-713): the caps a block timed `t` takes deposits in under. -/
def capsAt (s : CapsState) (t : Nat) : Nat :=
  if t ≥ s.capsFrom then s.caps else s.capsBefore

/-- Only `GOVERNANCE` may call `setCaps`, and only when one is set. -/
theorem setCaps_needs_governance (governance sender now : Nat) (s s' : CapsState)
    (newCaps : Nat → Nat) (ok : setCaps governance sender now s newCaps = .ok s') :
    sender = governance ∧ governance ≠ 0 := by
  unfold setCaps at ok
  split at ok
  · contradiction
  · rename_i g
    exact Decidable.of_not_not g

/-- With no governance (`GOVERNANCE == address(0)`), nobody can set the caps. -/
theorem no_governance_no_caps_change (sender now : Nat) (s : CapsState) (newCaps : Nat → Nat) :
    setCaps 0 sender now s newCaps = .error .notGovernance := by
  simp [setCaps]

/-- Any other caller is refused as not governance, before the timing rule is read. -/
theorem other_callers_are_refused (governance sender now : Nat) (s : CapsState)
    (newCaps : Nat → Nat) (other : sender ≠ governance) :
    setCaps governance sender now s newCaps = .error .notGovernance := by
  simp [setCaps, other]

/-- The timing rule, exactly: governance's change goes through iff it is in the same second as the
last one or strictly more than TIME_WINDOW after it. -/
theorem setCaps_timing_rule (governance now : Nat) (s : CapsState) (newCaps : Nat → Nat)
    (gov : governance ≠ 0) :
    (∃ s', setCaps governance governance now s newCaps = .ok s') ↔
      (now = s.capsFrom ∨ s.capsFrom + timeWindow < now) := by
  have hg : ¬ ¬ (governance = governance ∧ governance ≠ 0) := by simp [gov]
  unfold setCaps
  rw [if_neg hg]
  by_cases h : now ≠ s.capsFrom ∧ now ≤ s.capsFrom + timeWindow
  · rw [if_pos h]
    constructor
    · rintro ⟨s', e⟩
      cases e
    · intro hh
      exfalso
      omega
  · rw [if_neg h]
    constructor
    · intro _
      omega
    · intro _
      exact ⟨_, rfl⟩

/-- The boundary: a change exactly TIME_WINDOW after the last one is refused (`TooSoon`); one second
later is accepted. -/
theorem setCaps_window_boundary (governance : Nat) (s : CapsState) (newCaps : Nat → Nat)
    (gov : governance ≠ 0) :
    setCaps governance governance (s.capsFrom + timeWindow) s newCaps = .error .tooSoon ∧
    (∃ s', setCaps governance governance (s.capsFrom + timeWindow + 1) s newCaps = .ok s') := by
  have hw : timeWindow = 3600 := rfl
  constructor
  · unfold setCaps
    rw [if_neg (by simp [gov]), if_pos (by omega)]
  · rw [setCaps_timing_rule governance _ s newCaps gov]
    omega

/-- Changes at different times are more than TIME_WINDOW apart, and time never goes back: a
successful change leaves `capsFrom` equal to the last change's time or past it by more than the
window. -/
theorem setCaps_spacing (governance sender now : Nat) (s s' : CapsState) (newCaps : Nat → Nat)
    (clock : now < 2 ^ 40) (ok : setCaps governance sender now s newCaps = .ok s') :
    s'.capsFrom = now ∧ (s'.capsFrom = s.capsFrom ∨ s.capsFrom + timeWindow < s'.capsFrom) := by
  unfold setCaps at ok
  split at ok
  · contradiction
  · split at ok
    · contradiction
    · rename_i hgov hwin
      cases ok
      have hn : now % 2 ^ 40 = now := Nat.mod_eq_of_lt clock
      have hw : timeWindow = 3600 := rfl
      show now % 2 ^ 40 = now ∧ (now % 2 ^ 40 = s.capsFrom ∨ s.capsFrom + timeWindow < now % 2 ^ 40)
      rw [hn]
      refine ⟨rfl, ?_⟩
      omega

/-- The slots written: `caps` takes the packed new caps, `capsFrom` the time, and `capsBefore` the
old `caps` when the time is later than `capsFrom`, else it stays. -/
theorem setCaps_writes (governance sender now : Nat) (s s' : CapsState) (newCaps : Nat → Nat)
    (clock : now < 2 ^ 40) (ok : setCaps governance sender now s newCaps = .ok s') :
    s'.caps = packCaps newCaps ∧ s'.capsFrom = now ∧
      s'.capsBefore = (if s.capsFrom < now then s.caps else s.capsBefore) := by
  unfold setCaps at ok
  split at ok
  · contradiction
  · split at ok
    · contradiction
    · cases ok
      exact ⟨rfl, Nat.mod_eq_of_lt clock, rfl⟩

/-- A refused call changes nothing (the call reverts). -/
theorem refused_setCaps_is_a_noop (governance sender now : Nat) (s : CapsState) (newCaps : Nat → Nat)
    (r : Refusal) (h : setCaps governance sender now s newCaps = .error r) :
    (match setCaps governance sender now s newCaps with | .ok t => t | .error _ => s) = s := by
  rw [h]

/-! ### Which caps apply at which time -/

/-- The changes of an execution, most recent first: (time, packed caps). -/
abbrev History := List (Nat × Nat)

/-- The caps in force at time `t` in a history that began with `initial`: those of the latest change
made at or before `t` (the most recent of several in one second), else `initial`. -/
def inForce (initial : Nat) : History → Nat → Nat
  | [], _ => initial
  | (c, p) :: rest, t => if c ≤ t then p else inForce initial rest t

/-- Every execution of `setCaps` from the constructor's state, with its history of changes. -/
inductive Reach (governance initial : Nat) : CapsState → History → Prop
  | start : Reach governance initial (CapsState.genesis initial) []
  | change {s : CapsState} {h : History} (sender now : Nat) (newCaps : Nat → Nat) (s' : CapsState)
      (before : Reach governance initial s h)
      (clock : now < 2 ^ 40)
      (ok : setCaps governance sender now s newCaps = .ok s') :
      Reach governance initial s' ((now, packCaps newCaps) :: h)

/-- The invariant that makes two stored words enough: for every time `t` within TIME_WINDOW of the
last change (or after it), the stored caps give the caps in force at `t`. -/
def Tracks (initial : Nat) (s : CapsState) (h : History) : Prop :=
  ∀ t, s.capsFrom ≤ t + timeWindow → capsAt s t = inForce initial h t

theorem reach_tracks {governance initial : Nat} {s : CapsState} {h : History}
    (r : Reach governance initial s h) : Tracks initial s h := by
  induction r with
  | start =>
    intro t _
    simp [capsAt, CapsState.genesis, inForce]
  | change sender now newCaps s' before clock ok ih =>
    rename_i s h
    intro t near
    obtain ⟨wc, wf, wb⟩ := setCaps_writes governance sender now s s' newCaps clock ok
    obtain ⟨_, spaced⟩ := setCaps_spacing governance sender now s s' newCaps clock ok
    rw [wf] at spaced near
    have hw : timeWindow = 3600 := rfl
    show capsAt s' t = (if now ≤ t then packCaps newCaps else inForce initial h t)
    by_cases tn : now ≤ t
    · rw [if_pos tn]
      unfold capsAt
      rw [if_pos (by omega)]
      exact wc
    · rw [if_neg tn]
      have tlt : t < now := by omega
      have c1 : capsAt s' t = s'.capsBefore := by
        unfold capsAt
        rw [if_neg (by omega)]
      rw [c1, wb]
      have ih' := ih t (by omega)
      unfold capsAt at ih'
      by_cases fresh : s.capsFrom < now
      · rw [if_pos fresh]
        rw [if_pos (by omega)] at ih'
        exact ih'
      · rw [if_neg fresh]
        rw [if_neg (by omega)] at ih'
        exact ih'

/-- Every block finds its caps: a block timed `t` that can still land at `now` (the contract refuses
`block.timestamp > t + TIME_WINDOW`, `BadTime`), at or after the last change, is held to exactly the
caps in force at `t` -- the two words `caps` and `capsBefore` are enough, because changes at
different times are more than TIME_WINDOW apart. -/
theorem block_finds_the_caps_in_force {governance initial : Nat} {s : CapsState} {h : History}
    (r : Reach governance initial s h) (t now : Nat)
    (landable : now ≤ t + timeWindow) (afterChange : s.capsFrom ≤ now) :
    capsAt s t = inForce initial h t :=
  reach_tracks r t (by omega)

/-- `_admit` (:1261-1263): a block lands only if its word 17 is `capsAt(t)`. Then, for a block that
can land, word 17 is the packed caps in force at its time. -/
theorem admitted_block_names_the_caps_in_force {governance initial : Nat} {s : CapsState}
    {h : History} (r : Reach governance initial s h) (t now word17 : Nat)
    (landable : now ≤ t + timeWindow) (afterChange : s.capsFrom ≤ now)
    (named : word17 = capsAt s t) : word17 = inForce initial h t := by
  rw [named]
  exact block_finds_the_caps_in_force r t now landable afterChange

/-- Before any change, one set of caps is in force at every time: the constructor's. -/
theorem genesis_caps_apply_at_every_time (packed t : Nat) :
    capsAt (CapsState.genesis packed) t = packed := by
  simp [capsAt, CapsState.genesis]

/-- A successful change at `now` puts the new caps in force for every block timed `now` or later,
and leaves the caps of earlier blocks to `capsBefore`. -/
theorem change_takes_effect_from_its_time (governance sender now : Nat) (s s' : CapsState)
    (newCaps : Nat → Nat) (clock : now < 2 ^ 40)
    (ok : setCaps governance sender now s newCaps = .ok s') :
    (∀ t, now ≤ t → capsAt s' t = packCaps newCaps) ∧
    (∀ t, t < now → capsAt s' t = s'.capsBefore) := by
  obtain ⟨_, wf, _⟩ := setCaps_writes governance sender now s s' newCaps clock ok
  obtain ⟨wc, _, _⟩ := setCaps_writes governance sender now s s' newCaps clock ok
  constructor
  · intro t le
    simp [capsAt, wf, wc, le]
  · intro t lt
    simp only [capsAt, wf, ge_iff_le]
    rw [if_neg (by omega)]

/-! ### The reclaim test reads the same two words -/

/-- The record `ContractDelta.pastCaps` reads for `asset` (:841): `held` is `inChain(asset)`; the
current cap is `_capIn(caps, asset)`, the previous one `_capIn(capsBefore, asset)` and the change
time `capsFrom`. -/
def capsRecord (s : CapsState) (asset held : Nat) : ContractDelta.Caps :=
  ⟨held, capIn s.caps asset, capIn s.capsBefore asset, s.capsFrom⟩

/-- A deposit `_pastCaps` counts past the caps would be turned away by every block that can still
land: no block timed within TIME_WINDOW of `now` is held to a cap that fits it (with the same
`held`). So an early reclaim for the caps never takes a deposit a still-landable block could take in. -/
theorem past_caps_refuses_every_landable_block (s : CapsState) (asset held now taken : Nat)
    (past : ContractDelta.pastCaps (capsRecord s asset held) now taken) (t : Nat)
    (landable : now ≤ t + timeWindow) :
    capIn (capsAt s t) asset < held + taken := by
  unfold ContractDelta.pastCaps capsRecord at past
  simp only at past
  obtain ⟨cur, window⟩ := past
  unfold capsAt
  split
  · exact cur
  · rename_i lt
    rcases window with w | w
    · exfalso
      have : ContractDelta.timeWindow = timeWindow := rfl
      omega
    · exact w

/-- ... and it is exact: a deposit that is not past the caps would still be taken in by some block
that can land at `now` (given the last change is not after `now`, and, if it is the genesis state,
that both slots agree). -/
theorem not_past_caps_fits_a_landable_block (s : CapsState) (asset held now taken : Nat)
    (afterChange : s.capsFrom ≤ now) (started : 0 < s.capsFrom ∨ s.capsBefore = s.caps)
    (fits : ¬ ContractDelta.pastCaps (capsRecord s asset held) now taken) :
    ∃ t, t ≤ now ∧ now ≤ t + timeWindow ∧ held + taken ≤ capIn (capsAt s t) asset := by
  unfold ContractDelta.pastCaps capsRecord at fits
  simp only at fits
  have tw : ContractDelta.timeWindow = timeWindow := rfl
  by_cases cur : capIn s.caps asset < held + taken
  · have inner : ¬ (s.capsFrom + ContractDelta.timeWindow ≤ now ∨ capIn s.capsBefore asset < held + taken) := by
      intro h; exact fits ⟨cur, h⟩
    rw [not_or] at inner
    obtain ⟨wait, prev⟩ := inner
    rcases started with pos | same
    · refine ⟨s.capsFrom - 1, by omega, by omega, ?_⟩
      unfold capsAt
      rw [if_neg (by omega)]
      omega
    · exfalso
      rw [same] at prev
      omega
  · refine ⟨now, Nat.le_refl _, by omega, ?_⟩
    unfold capsAt
    rw [if_pos afterChange]
    omega

/-- Lowering a cap can only make a deposit more reclaimable: the cap values appear only on the
"past" side of the test. -/
theorem past_caps_antitone_in_caps (held cur cur' prev prev' at_ now taken : Nat)
    (c : cur' ≤ cur) (p : prev' ≤ prev)
    (past : ContractDelta.pastCaps ⟨held, cur, prev, at_⟩ now taken) :
    ContractDelta.pastCaps ⟨held, cur', prev', at_⟩ now taken := by
  unfold ContractDelta.pastCaps at *
  simp only at *
  omega

/-- After RECLAIM_AFTER, caps cannot hold a deposit: eligibility is the clock, the frozen flag and the
forced queue alone, whatever the caps. -/
theorem reclaim_after_the_wait_ignores_caps (frozen : Bool) (madeAt forced done now taken : Nat)
    (stale : Bool) (caps caps' : ContractDelta.Caps)
    (waited : madeAt + ContractDelta.reclaimAfter ≤ now) :
    ContractDelta.reclaimEligible frozen madeAt forced done now stale caps taken ↔
      ContractDelta.reclaimEligible frozen madeAt forced done now stale caps' taken := by
  unfold ContractDelta.reclaimEligible
  constructor
  · intro h
    rcases h with h | ⟨_, q⟩
    · exact Or.inl h
    · exact Or.inr ⟨Or.inl waited, q⟩
  · intro h
    rcases h with h | ⟨_, q⟩
    · exact Or.inl h
    · exact Or.inr ⟨Or.inl waited, q⟩

/-! ### A cap change cannot strand a balance -/

open CurrencySolvency (Event State Step Solvent) in
/-- The financial events a cap can refuse: a deposit (:795-796) and the deposits a landing takes in
(:1124). Every other event -- exits, migrations, withdrawals, reclaims, forced-entry escrow, the
freeze and the TAC switch -- reads no cap (source inventory, `scripts/governance_differential.py`;
an early reclaim can be enabled by a cap, never refused by one). -/
def Inflow : Event → Prop
  | .deposit _ => True
  | .land _ => True
  | .landRefund _ _ => True
  | _ => False

/-- The chain as this surface sees it: the financial books and the three cap slots. -/
structure Joint where
  fin : CurrencySolvency.State
  caps : CapsState

inductive JointEvent where
  | setCaps (now : Nat) (newCaps : Nat → Nat)
  | money (e : CurrencySolvency.Event)

open CurrencySolvency (Event State Step Solvent) in
/-- One successful call of the joint system. A cap change writes the cap slots by `setCaps` and
leaves the books alone. A financial event is a `CurrencySolvency.Step`; one that is an `Inflow` must
also pass `capFits`, the cap test of that event under the caps stored now (what that test is lives
in `depositFits` and `land_cap_test_scales`; here it is any predicate). -/
inductive JointStep (governance sender original replacement : Nat)
    (capFits : CapsState → Event → Prop) : Joint → JointEvent → Joint → Prop
  | change (j : Joint) (now : Nat) (newCaps : Nat → Nat) (c : CapsState)
      (ok : setCaps governance sender now j.caps newCaps = .ok c) :
      JointStep governance sender original replacement capFits j (.setCaps now newCaps) { j with caps := c }
  | money (j : Joint) (e : Event) (t : State)
      (step : Step original replacement j.fin e t)
      (fits : Inflow e → capFits j.caps e) :
      JointStep governance sender original replacement capFits j (.money e) { j with fin := t }

open CurrencySolvency (Event State Step Solvent) in
/-- A cap change touches no book: the financial state after it is the state before. -/
theorem cap_change_leaves_the_books_alone {governance sender original replacement : Nat}
    {capFits : CapsState → Event → Prop} {j j' : Joint} {now : Nat} {newCaps : Nat → Nat}
    (h : JointStep governance sender original replacement capFits j (.setCaps now newCaps) j') :
    j'.fin = j.fin := by
  cases h
  rfl

open CurrencySolvency (Event State Step Solvent) in
/-- Solvency survives any interleaving of cap changes and financial steps, and so does the
per-token cash accounting: no cap change, however low the new cap, can leave a balance unbacked. -/
theorem solvent_across_cap_changes {governance sender original replacement : Nat}
    {capFits : CapsState → Event → Prop} {j j' : Joint} {ev : JointEvent}
    (h : JointStep governance sender original replacement capFits j ev j')
    (solvent : Solvent j.fin) (balanced : CurrencySolvency.AllBalanced j.fin) :
    Solvent j'.fin ∧ CurrencySolvency.AllBalanced j'.fin := by
  cases h with
  | change => exact ⟨solvent, balanced⟩
  | money e t step _ =>
    exact ⟨CurrencySolvency.step_preserves_solvency step solvent,
      CurrencySolvency.step_preserves_currency_accounting step balanced⟩

open CurrencySolvency (Event State Step Solvent) in
/-- No cap change strands a balance: a financial event that is not an inflow and is enabled in a
state stays enabled, with the same result, under any other cap slots -- whatever a cap change did
or will do. -/
theorem non_inflow_survives_every_cap_change {governance sender original replacement : Nat}
    {capFits : CapsState → Event → Prop} {j j' : Joint} {e : Event}
    (h : JointStep governance sender original replacement capFits j (.money e) j')
    (notInflow : ¬ Inflow e) (other : CapsState) :
    JointStep governance sender original replacement capFits { j with caps := other } (.money e)
      { j' with caps := other } := by
  cases h with
  | money e t step _ =>
    exact JointStep.money { j with caps := other } e t step (fun i => absurd i notInflow)

end Tacit.GovernanceCaps
