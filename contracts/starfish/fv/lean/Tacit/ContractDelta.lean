import Tacit.EntryPoints
import Tacit.Conformance

/-!
# Contract projections: deposit cost, reclaim and caps, deposit landing, bind domain

Handwritten projections of `contracts/starfish/src/TacitBlocksV2.sol` at the
commit pinned in `source-lock.json`: cost (`_cost`, 919-923), reclaim and caps
(`reclaim` 816-834, `_pastCaps` 839-842, `stale` 846-850), deposit landing
(`land` 1104-1126), and the bind domain (`commit` 1416-1419, `bind` 1432-1443).

These local bridges retain the boundary between authenticated storage keys,
mathematical arithmetic, and EVM execution. `sourceCost` uses source VALUE
units; the financial and keyed-ledger functions use BASE units. The pricing
bridge explicitly scales by UNIT. Hash evaluation/ABI serialization, original
pending-key authentication, bounded checked uint256 arithmetic, exact token
semantics, and EVM rollback remain implementation obligations. No cryptographic
injectivity or execution of the production bytecode is assumed as an axiom.
-/
namespace Tacit.ContractDelta
open Tacit.CurrencySolvency

/-- Solidity `_cost`, with the asset represented by its zero-based Rust index.
The caller supplies pool words from before the whole block. This expression
is intentionally unbounded; accepted source calls must also avoid uint256
arithmetic overflow. The positive virtual amount makes its divisor nonzero. -/
def sourceCost (p : Block.Pool) (asset shares : Nat) : Nat :=
  (shares * (p.units + Conformance.virtual asset) +
    (p.shares + Conformance.virtual asset) - 1) /
      (p.shares + Conformance.virtual asset)

theorem virtual_bounded (asset : Nat) : Conformance.virtual asset ≤ 100000000 := by
  unfold Conformance.virtual
  split <;> decide

/-- Source pool/share words and authenticated deposit share counts are u64.
Those bounds make every addition/product in Solidity `_cost` fit uint256,
and the positive denominator prevents subtraction underflow and division by
zero. This closes this expression's arithmetic bound under those premises. -/
theorem sourceCost_uint256_safe (p : Block.Pool) (asset shares : Nat)
    (poolBound : p.units ≤ Conformance.maxU64)
    (shareBound : p.shares ≤ Conformance.maxU64)
    (depositBound : shares ≤ Conformance.maxU64) :
    shares * (p.units + Conformance.virtual asset) +
        (p.shares + Conformance.virtual asset) ≤ 2^256 - 1 ∧
      0 < p.shares + Conformance.virtual asset := by
  have hv := virtual_bounded asset
  have product := Nat.mul_le_mul depositBound (Nat.add_le_add poolBound hv)
  have denominator := Nat.add_le_add shareBound hv
  have numeric : Conformance.maxU64 * (Conformance.maxU64 + 100000000) +
      (Conformance.maxU64 + 100000000) ≤ 2^256 - 1 := by decide
  exact ⟨Nat.le_trans (Nat.add_le_add product denominator) numeric,
    Conformance.rate_denominator_positive p asset⟩

theorem u64_amount_to_base_uint256_safe (amount : Nat)
    (bound : amount ≤ Conformance.maxU64) :
    amount * ContractRefinement.unit ≤ 2^256 - 1 := by
  exact Nat.le_trans (Nat.mul_le_mul_right _ bound) (by decide)

theorem sourceCost_eq_ceilDiv (p : Block.Pool) (asset shares : Nat) :
    sourceCost p asset shares = Conformance.ceilDiv
      (shares * (Conformance.rate p asset).1) (Conformance.rate p asset).2 := rfl

/-- A pool no block has touched (no units, no shares) prices `shares` at exactly
`shares`: the virtual amount is on both sides of the rate, so the rounding up
has nothing to round. -/
theorem sourceCost_genesis_eq_shares (asset shares : Nat) :
    sourceCost ⟨0, 0⟩ asset shares = shares := by
  have hv : 0 < Conformance.virtual asset := by
    unfold Conformance.virtual
    split <;> decide
  have hr : Conformance.rate ⟨0, 0⟩ asset =
      (Conformance.virtual asset, Conformance.virtual asset) := by
    simp [Conformance.rate]
  rw [sourceCost_eq_ceilDiv, hr]
  exact Conformance.ceilDiv_mul_eq shares _ hv

/-- Every successful bounded Rust cost equals the Solidity arithmetic result.
The reverse direction additionally needs Rust's u128/u64 bounds. -/
theorem rust_cost_agrees_with_source (p : Block.Pool) (asset shares taken : Nat)
    (h : Conformance.cost p asset shares = some taken) :
    sourceCost p asset shares = taken := by
  exact ((Conformance.cost_success p asset shares taken h).2.1).symm

theorem sourceCost_le_funded_iff (p : Block.Pool) (asset shares funded : Nat) :
    sourceCost p asset shares ≤ funded ↔
      shares * (Conformance.rate p asset).1 ≤ funded * (Conformance.rate p asset).2 := by
  rw [sourceCost_eq_ceilDiv]
  constructor
  · intro h
    exact Nat.le_trans
      (Conformance.ceilDiv_mul_le _ _ (Conformance.rate_denominator_positive p asset))
      (Nat.mul_le_mul_right _ h)
  · exact Conformance.ceilDiv_le_of_le_mul _ _ _
      (Conformance.rate_denominator_positive p asset)

/-- The contract's explicit Insolvent guard and the block's real-valued covers
inequality agree at the shared pool rate, including every ceiling boundary. -/
theorem nonstale_exactly_covers_sourceCost (p : Block.Pool) (asset shares funded : Nat) :
    ¬ (funded * (Conformance.rate p asset).2 < shares * (Conformance.rate p asset).1) ↔
      sourceCost p asset shares ≤ funded := by
  rw [sourceCost_le_funded_iff]
  omega

def pricedInput (p : Block.Pool) (asset shares funded : Nat) : EntryPoints.LandInput :=
  ⟨funded * ContractRefinement.unit,
    sourceCost p asset shares * ContractRefinement.unit⟩

theorem pricedInput_covers (p : Block.Pool) (asset shares funded : Nat)
    (h : Conformance.covers p asset funded shares = true) :
    (pricedInput p asset shares funded).taken ≤ (pricedInput p asset shares funded).funded := by
  have hg := h
  simp only [Conformance.covers, decide_eq_true_eq] at hg
  have hc := (sourceCost_le_funded_iff p asset shares funded).2 hg.2.2
  exact Nat.mul_le_mul_right _ hc

theorem pricedInput_refund_unit_exact (p : Block.Pool) (asset shares funded : Nat) :
    (pricedInput p asset shares funded).funded - (pricedInput p asset shares funded).taken =
      (funded - sourceCost p asset shares) * ContractRefinement.unit := by
  exact (Nat.sub_mul _ _ _).symm

/-- Literal cap tests at the current storage rate. Every cap is already in
source value units; `_capIn` and authenticated asset selection are external. -/
structure Caps where
  held : Nat
  current : Nat
  previous : Nat
  changedAt : Nat
  deriving Repr, DecidableEq

def timeWindow : Nat := 3600

def reclaimAfter : Nat := 604800

def pastCaps (caps : Caps) (now taken : Nat) : Prop :=
  caps.current < caps.held + taken ∧
    (caps.changedAt + timeWindow ≤ now ∨ caps.previous < caps.held + taken)

instance (caps : Caps) (now taken : Nat) : Decidable (pastCaps caps now taken) :=
  inferInstanceAs (Decidable (_ ∧ (_ ∨ _)))

/-- A pending record has already been found/authenticated. Frozen reclaim
bypasses both timing and forced-queue guards exactly as the source does. -/
def reclaimEligible (frozen : Bool) (madeAt forced done now : Nat) (stale : Bool)
    (caps : Caps) (taken : Nat) : Prop :=
  frozen = true ∨
    ((madeAt + reclaimAfter ≤ now ∨ stale = true ∨ pastCaps caps now taken) ∧ forced ≤ done)

instance (frozen : Bool) (madeAt forced done now : Nat) (stale : Bool)
    (caps : Caps) (taken : Nat) : Decidable (reclaimEligible frozen madeAt forced done now stale caps taken) :=
  inferInstanceAs (Decidable (_ ∨ ((_ ∨ _ ∨ _) ∧ _)))

theorem current_cap_fit_blocks_early_nonstale_reclaim
    (madeAt forced done now taken : Nat) (caps : Caps)
    (young : now < madeAt + reclaimAfter) (fits : caps.held + taken ≤ caps.current) :
    ¬ reclaimEligible false madeAt forced done now false caps taken := by
  simp only [reclaimEligible, pastCaps, Bool.false_eq_true, false_or] at *
  omega

theorem previous_cap_protects_during_window (caps : Caps) (now taken : Nat)
    (young : now < caps.changedAt + timeWindow)
    (fits : caps.held + taken ≤ caps.previous) : ¬ pastCaps caps now taken := by
  unfold pastCaps
  omega

theorem previous_cap_expires_at_window (caps : Caps) (now taken : Nat)
    (elapsed : caps.changedAt + timeWindow ≤ now) :
    pastCaps caps now taken ↔ caps.current < caps.held + taken := by
  simp [pastCaps, elapsed]

theorem pastCaps_monotone (caps : Caps) (now smaller larger : Nat)
    (h : smaller ≤ larger) (over : pastCaps caps now smaller) : pastCaps caps now larger := by
  unfold pastCaps at *
  omega

theorem live_queued_deposit_cannot_reclaim (madeAt forced done now taken : Nat)
    (stale : Bool) (caps : Caps) (queued : done < forced) :
    ¬ reclaimEligible false madeAt forced done now stale caps taken := by
  simp only [reclaimEligible, Bool.false_eq_true, false_or]
  omega

theorem frozen_reclaim_bypasses_time_and_queue (madeAt forced done now taken : Nat)
    (stale : Bool) (caps : Caps) :
    reclaimEligible true madeAt forced done now stale caps taken := by
  exact Or.inl rfl

theorem reclaim_exact_wait_boundary (madeAt forced done taken : Nat) (stale : Bool)
    (caps : Caps) (served : forced ≤ done) :
    reclaimEligible false madeAt forced done (madeAt + reclaimAfter) stale caps taken := by
  exact Or.inr ⟨Or.inl (Nat.le_refl _), served⟩

/-- Checked model regression: a 30-unit funded record whose current cost is
10 still fits 10 free cap units. Testing the funded amount would incorrectly
permit early reclaim, even after the old-cap window has expired. -/
theorem overfunding_does_not_trigger_cost_cap_reclaim :
    let caps : Caps := ⟨40, 50, 50, 0⟩
    ¬ pastCaps caps 3600 10 ∧ pastCaps caps 3600 30 ∧
      ¬ reclaimEligible false 0 0 0 3600 false caps 10 := by decide

/-- Link the detailed timing/cap predicate to the financial entry projection.
`funded` and `taken` use value units; the actual returned funding is scaled once.
`recordOK` retains pending-key authentication and `transferOK` exact payment. -/
def reclaimAtCall (s : State) (funded madeAt forced done now : Nat) (stale : Bool)
    (caps : Caps) (taken : Nat) (recordOK transferOK : Bool) : Option State :=
  EntryPoints.reclaimCall s (funded * ContractRefinement.unit)
    (decide (recordOK = true ∧ reclaimEligible s.frozen madeAt forced done now stale caps taken)) transferOK

theorem reclaimAtCall_refines (s t : State) (funded madeAt forced done now : Nat) (stale : Bool)
    (caps : Caps) (taken : Nat) (recordOK transferOK : Bool)
    (h : reclaimAtCall s funded madeAt forced done now stale caps taken recordOK transferOK = some t)
    (original replacement : Nat) :
    Step original replacement s (.reclaim (funded * ContractRefinement.unit)) t := by
  exact EntryPoints.reclaimCall_refines h

theorem reclaimAtCall_success_timing (s t : State) (funded madeAt forced done now : Nat) (stale : Bool)
    (caps : Caps) (taken : Nat) (recordOK transferOK : Bool)
    (h : reclaimAtCall s funded madeAt forced done now stale caps taken recordOK transferOK = some t) :
    reclaimEligible s.frozen madeAt forced done now stale caps taken := by
  unfold reclaimAtCall EntryPoints.reclaimCall at h
  split at h
  · rename_i hg
    exact (of_decide_eq_true hg.1).2
  · contradiction

theorem cost_fit_reclaim_rolls_back (s : State) (funded madeAt forced done now taken : Nat)
    (caps : Caps) (recordOK transferOK : Bool) (live : s.frozen = false)
    (young : now < madeAt + reclaimAfter) (fits : caps.held + taken ≤ caps.current) :
    EntryPoints.atomic s (reclaimAtCall s funded madeAt forced done now false caps taken recordOK transferOK) = s := by
  have rejected := current_cap_fit_blocks_early_nonstale_reclaim madeAt forced done now taken caps young fits
  simp [reclaimAtCall, EntryPoints.reclaimCall, EntryPoints.atomic, live, rejected]

/-- The full funding amount is recovered from an authenticated deposit key,
not asserted to be a field stored in Solidity's Pending struct. `refund` is
the stored refund destination. Key/hash correspondence is an explicit boundary. -/
structure PendingRecord where
  funded : Nat
  refund : Nat
  deriving Repr, DecidableEq

structure DepositClaim where
  key : Nat
  funded : Nat
  taken : Nat
  refund : Nat
  deriving Repr, DecidableEq

structure KeyedState where
  ledger : State
  pending : Nat → Option PendingRecord
  credits : Nat → Nat

def eraseRecord (pending : Nat → Option PendingRecord) (key : Nat) : Nat → Option PendingRecord :=
  fun k => if k = key then none else pending k

def provisionalLand (s : KeyedState) (d : DepositClaim) : KeyedState :=
  { ledger := landRefund s.ledger d.funded d.taken
    pending := eraseRecord s.pending d.key
    credits := fun to => if to = d.refund then s.credits to + (d.funded - d.taken) else s.credits to }

/-- Source order: authenticate the pending instance, consume full funding,
credit its excess, and then check the cap against chain plus cost. Every write
is provisional until the whole call is accepted by the atomic boundary. -/
def landOne (cap : Nat) (s : KeyedState) (d : DepositClaim) : Option KeyedState := do
  let record ← s.pending d.key
  if s.ledger.frozen = false ∧ record.funded = d.funded ∧ record.refund = d.refund ∧
      d.refund ≠ 0 ∧ d.funded ≤ s.ledger.pending ∧ d.taken ≤ d.funded then
    let after := provisionalLand s d
    if after.ledger.chain ≤ cap then some after else none
  else none

def atomicKeyed (before : KeyedState) : Option KeyedState → KeyedState
  | none => before
  | some after => after

theorem landOne_success (cap : Nat) (s t : KeyedState) (d : DepositClaim)
    (h : landOne cap s d = some t) :
    t = provisionalLand s d ∧ s.ledger.frozen = false ∧
      d.funded ≤ s.ledger.pending ∧ d.taken ≤ d.funded ∧
      s.ledger.chain + d.taken ≤ cap := by
  unfold landOne at h
  cases hp : s.pending d.key with
  | none => simp [hp] at h
  | some record =>
    simp only [hp, bind, Option.bind] at h
    split at h
    · rename_i hg
      split at h
      · rename_i hc
        exact ⟨(Option.some.inj h).symm, hg.1, hg.2.2.2.2.1, hg.2.2.2.2.2, hc⟩
      · contradiction
    · contradiction

theorem landOne_refines (cap : Nat) (s t : KeyedState) (d : DepositClaim)
    (h : landOne cap s d = some t) (original replacement : Nat) :
    Step original replacement s.ledger (.landRefund d.funded d.taken) t.ledger := by
  obtain ⟨rfl, live, funded, covers, _⟩ := landOne_success cap s t d h
  exact Step.landRefund s.ledger d.funded d.taken live funded covers

theorem landOne_keeps_solvency (cap : Nat) (s t : KeyedState) (d : DepositClaim)
    (h : landOne cap s d = some t) (hs : Solvent s.ledger) : Solvent t.ledger :=
  step_preserves_solvency (landOne_refines cap s t d h 0 1) hs

theorem landOne_deletes_pending (cap : Nat) (s t : KeyedState) (d : DepositClaim)
    (h : landOne cap s d = some t) : t.pending d.key = none := by
  rw [(landOne_success cap s t d h).1]
  simp [provisionalLand, eraseRecord]

theorem landOne_keeps_other_pending (cap : Nat) (s t : KeyedState) (d : DepositClaim)
    (h : landOne cap s d = some t) (other : Nat) (hne : other ≠ d.key) :
    t.pending other = s.pending other := by
  rw [(landOne_success cap s t d h).1]
  simp [provisionalLand, eraseRecord, hne]

theorem landOne_refund_exact (cap : Nat) (s t : KeyedState) (d : DepositClaim)
    (h : landOne cap s d = some t) :
    t.credits d.refund = s.credits d.refund + (d.funded - d.taken) ∧
    t.ledger.owed = s.ledger.owed + (d.funded - d.taken) := by
  rw [(landOne_success cap s t d h).1]
  simp [provisionalLand, landRefund]

theorem landOne_keeps_other_credits (cap : Nat) (s t : KeyedState) (d : DepositClaim)
    (h : landOne cap s d = some t) (other : Nat) (hne : other ≠ d.refund) :
    t.credits other = s.credits other := by
  rw [(landOne_success cap s t d h).1]
  simp [provisionalLand, hne]

theorem absent_pending_rejects (cap : Nat) (s : KeyedState) (d : DepositClaim)
    (absent : s.pending d.key = none) : landOne cap s d = none := by
  simp [landOne, absent]

theorem landOne_cannot_consume_twice (cap : Nat) (s t : KeyedState) (d e : DepositClaim)
    (h : landOne cap s d = some t) (same : e.key = d.key) : landOne cap t e = none := by
  apply absent_pending_rejects
  rw [same]
  exact landOne_deletes_pending cap s t d h

theorem over_cost_land_rejects (cap : Nat) (s : KeyedState) (d : DepositClaim)
    (underfunded : d.funded < d.taken) : landOne cap s d = none := by
  unfold landOne
  cases hp : s.pending d.key with
  | none => simp [hp]
  | some record => simp [hp, Nat.not_le_of_lt underfunded]

theorem over_cap_land_rejects (cap : Nat) (s : KeyedState) (d : DepositClaim)
    (over : cap < s.ledger.chain + d.taken) : landOne cap s d = none := by
  unfold landOne
  cases hp : s.pending d.key with
  | none => simp [hp]
  | some record => simp [hp, provisionalLand, landRefund, Nat.not_le_of_lt over]

/-- A cap failure occurs after provisional refund/deletion in source order;
the atomic boundary restores pending, both owed ledgers, and physical books. -/
theorem cap_failure_rolls_back_refund_and_pending (cap : Nat) (s : KeyedState) (d : DepositClaim)
    (over : cap < s.ledger.chain + d.taken) :
    atomicKeyed s (landOne cap s d) = s := by
  rw [over_cap_land_rejects cap s d over]
  rfl

def landKeyedInputs (cap : Nat) : KeyedState → List DepositClaim → Option KeyedState
  | s, [] => some s
  | s, d :: ds => do
    let after ← landOne cap s d
    landKeyedInputs cap after ds

theorem duplicate_deposit_batch_rejects (cap : Nat) (s : KeyedState) (d : DepositClaim) :
    landKeyedInputs cap s [d, d] = none := by
  simp only [landKeyedInputs]
  cases h : landOne cap s d with
  | none => simp [h]
  | some t =>
    have second := landOne_cannot_consume_twice cap s t d d h rfl
    simp [h, second]

theorem duplicate_batch_rolls_back_first_refund (cap : Nat) (s : KeyedState) (d : DepositClaim) :
    atomicKeyed s (landKeyedInputs cap s [d, d]) = s := by
  rw [duplicate_deposit_batch_rejects]
  rfl

/-- Five ABI words in the exact current bind order. Each Nat stands for one
already range-checked 32-byte ABI word; byte encoding and Keccak are separate. -/
def bindWords (chainId deployment bindKey nullifierKey destination : Nat) : List Nat :=
  [chainId, deployment, bindKey, nullifierKey, destination]

theorem bindWords_injective {chainId deployment bindKey nullifierKey destination : Nat}
    {chainId' deployment' bindKey' nullifierKey' destination' : Nat}
    (h : bindWords chainId deployment bindKey nullifierKey destination =
      bindWords chainId' deployment' bindKey' nullifierKey' destination') :
    chainId = chainId' ∧ deployment = deployment' ∧ bindKey = bindKey' ∧
      nullifierKey = nullifierKey' ∧ destination = destination' := by
  simpa [bindWords] using h

theorem different_chain_ids_have_distinct_bind_inputs (chainId other deployment bindKey nullifierKey destination : Nat)
    (different : chainId ≠ other) :
    bindWords chainId deployment bindKey nullifierKey destination ≠
      bindWords other deployment bindKey nullifierKey destination := by
  intro h
  exact different (bindWords_injective h).1

/-- A supplied digest function exposes the real hash boundary rather than
assuming equal/different words decide equal/different commitments. -/
def bindLookup (digest : List Nat → Nat) (commits : Nat → Nat)
    (chainId deployment bindKey nullifierKey destination : Nat) : Nat :=
  commits (digest (bindWords chainId deployment bindKey nullifierKey destination))

def domainBindCall (digest : List Nat → Nat) (commits : Nat → Nat)
    (chainId deployment bindKey nullifierKey destination now : Nat)
    (frozen validDestination : Bool) (current : Option Contract.Binding) : Option Contract.Binding :=
  ContractRefinement.bindCall frozen validDestination now
    (bindLookup digest commits chainId deployment bindKey nullifierKey destination)
    destination current

theorem domainBindCall_requires_current_domain_commitment
    (digest : List Nat → Nat) (commits : Nat → Nat)
    (chainId deployment bindKey nullifierKey destination now : Nat)
    (frozen validDestination : Bool) (current : Option Contract.Binding)
    (absent : bindLookup digest commits chainId deployment bindKey nullifierKey destination = 0) :
    domainBindCall digest commits chainId deployment bindKey nullifierKey destination now
      frozen validDestination current = none := by
  simp [domainBindCall, ContractRefinement.bindCall, absent]

theorem domainBindCall_success_uses_chain_commitment
    (digest : List Nat → Nat) (commits : Nat → Nat)
    (chainId deployment bindKey nullifierKey destination now : Nat)
    (frozen validDestination : Bool) (current : Option Contract.Binding) (result : Contract.Binding)
    (h : domainBindCall digest commits chainId deployment bindKey nullifierKey destination now
      frozen validDestination current = some result) :
    bindLookup digest commits chainId deployment bindKey nullifierKey destination ≠ 0 ∧
    bindLookup digest commits chainId deployment bindKey nullifierKey destination + 3600 ≤ now ∧
    Contract.bind current
      ⟨bindLookup digest commits chainId deployment bindKey nullifierKey destination, destination, now⟩ = some result := by
  have guards := ContractRefinement.bindCall_success_guards frozen validDestination now _ destination current result h
  exact ⟨guards.2.2.2.1, guards.2.2.2.2,
    ContractRefinement.bindCall_refines_earliest frozen validDestination now _ destination current result h⟩

/-- With an explicit pairwise noncollision premise, different-chain words
produce different commitment keys. This is not a proof of Keccak security. -/
theorem different_chain_commitments_under_noncollision
    (digest : List Nat → Nat) (chainId other deployment bindKey nullifierKey destination : Nat)
    (different : chainId ≠ other)
    (noncollision : digest (bindWords chainId deployment bindKey nullifierKey destination) =
      digest (bindWords other deployment bindKey nullifierKey destination) →
      bindWords chainId deployment bindKey nullifierKey destination =
        bindWords other deployment bindKey nullifierKey destination) :
    digest (bindWords chainId deployment bindKey nullifierKey destination) ≠
      digest (bindWords other deployment bindKey nullifierKey destination) := by
  intro equal
  exact different_chain_ids_have_distinct_bind_inputs chainId other deployment bindKey nullifierKey destination
    different (noncollision equal)

end Tacit.ContractDelta
