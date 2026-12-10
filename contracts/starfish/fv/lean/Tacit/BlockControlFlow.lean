import Tacit.BlockRefinement

/-!
# Source-controlled block selection and its financial projection

Handwritten projection of block/src/lib.rs `posted`, `take`, `choose` and
settlement, reviewed through `8e8dfab21eb04f7b7dfe218ee5feb40ee9987b45`.

Public/header decoding, body hash and proof/membership verification outcomes
are explicit inputs. The selector transcribes own-before-queued order,
cap/u64 checks, used-key checks, proof decisions, skip/read queue progression,
and the final sorted duplicate check. It derives selected effects validity
from effectsArithmetic instead of assuming an already-priced flow.

This is not the entire Rust run/parser or note/list/hash implementation. The
Nat queue-length sum requires source non-overflow. Relating Nat aggregation
to source u128 requires the existing bounded-list hypotheses; this module does
not establish parser cardinality bounds. Rejected error strings become Option.
-/
namespace Tacit.BlockControlFlow
open BlockRefinement

abbrev Pools := Nat → Block.Pool
abbrev Caps := Nat → Nat

structure Candidate where
  args : EffectArgs
  effect : Effects
  keys : List Nat
  proofValid : Bool
  deriving DecidableEq, Repr

def Prepared (prev : Pools) (c : Candidate) : Prop :=
  effectsArithmetic (prev c.args.asset) c.args = some c.effect ∧
  c.keys = spentKeys c.args

def Good (prev : Pools) (c : Candidate) : Prop :=
  Prepared prev c ∧ c.proofValid = true

def makeCandidate (prev : Pools) (a : EffectArgs) (proof : Bool) : Option Candidate :=
  match effectsArithmetic (prev a.asset) a with
  | none => none
  | some e => some ⟨a, e, spentKeys a, proof⟩

structure Own where
  decoded : Option EffectArgs
  proofValid : Bool
  deriving DecidableEq, Repr

def prepareOwn (prev : Pools) (raw : Own) : Option Candidate := do
  let a ← raw.decoded
  let c ← makeCandidate prev a raw.proofValid
  if raw.proofValid then some c else none

def prepareOwns (prev : Pools) : List Own → Option (List Candidate)
  | [] => some []
  | raw :: rest => do
    let c ← prepareOwn prev raw
    let cs ← prepareOwns prev rest
    some (c :: cs)

structure RawPosted where
  payloadHash : Nat
  /-- forced_spend's combined packet/public/header-decoding result. -/
  parsed : Option EffectArgs
  /-- none: no membership proof; some b: the actual nf_member result. -/
  answers : List (Option Bool)
  proofValid : Bool
  deriving DecidableEq, Repr

structure Posted where
  payloadHash : Nat
  candidate : Option Candidate
  deriving DecidableEq, Repr

/-- Source posted: wrong answers reject the block; spent/unusable entries are
read but have no candidate. Proof validity is checked later in take. -/
def preparePosted (prev : Pools) (raw : RawPosted) : Option Posted :=
  match raw.parsed with
  | none => if raw.answers.isEmpty then some ⟨raw.payloadHash, none⟩ else none
  | some a =>
    if raw.answers.length ≠ (spentKeys a).length then none else
    if raw.answers.any (fun answer => answer == some false) then none else
    if raw.answers.any Option.isSome then some ⟨raw.payloadHash, none⟩ else
    some ⟨raw.payloadHash, makeCandidate prev a raw.proofValid⟩

def preparePosts (prev : Pools) : List RawPosted → Option (List Posted)
  | [] => some []
  | raw :: rest => do
    let p ← preparePosted prev raw
    let ps ← preparePosts prev rest
    some (p :: ps)

def raised (held : Pools) (c : Candidate) : Block.Pool :=
  ⟨(held c.args.asset).units + c.effect.paidIn,
    (held c.args.asset).shares + c.effect.sharesIn⟩

def hold (held : Pools) (c : Candidate) : Pools :=
  fun asset => if asset = c.args.asset then raised held c else held asset

/-- Own deposits check the cap here; their u64 overflows are rejected later
by pool settlement, exactly as in choose. -/
def holdOwns (caps : Caps) : Pools → List Candidate → Option Pools
  | held, [] => some held
  | held, c :: cs =>
    if 0 < c.effect.paidIn ∧ caps c.args.asset < (raised held c).units then none
    else holdOwns caps (hold held c) cs

def NoConflict (used : List Nat) (c : Candidate) : Prop :=
  ∀ key ∈ c.keys, key ∉ used

instance (used : List Nat) (c : Candidate) : Decidable (NoConflict used c) :=
  inferInstanceAs (Decidable (∀ key ∈ c.keys, key ∉ used))

def Capacity (caps : Caps) (held : Pools) (c : Candidate) : Prop :=
  (c.effect.paidIn = 0 ∨ (raised held c).units ≤ caps c.args.asset) ∧
  (raised held c).units ≤ u64Max ∧ (raised held c).shares ≤ u64Max

instance (caps : Caps) (held : Pools) (c : Candidate) : Decidable (Capacity caps held c) :=
  inferInstanceAs (Decidable ((_ ∨ _) ∧ _ ∧ _))

def Eligible (caps : Caps) (held : Pools) (used : List Nat) (c : Candidate) : Prop :=
  NoConflict used c ∧ Capacity caps held c ∧ c.proofValid = true

instance (caps : Caps) (held : Pools) (used : List Nat) (c : Candidate) :
    Decidable (Eligible caps held used c) :=
  inferInstanceAs (Decidable (_ ∧ _ ∧ _))

structure Selection where
  held : Pools
  used : List Nat
  effects : List Candidate
  taken : List Bool

/-- The membership-list representation of used has the BTreeSet's membership
semantics. A rejected entry changes neither held nor used for its successor. -/
def take (caps : Caps) (held : Pools) (used : List Nat) : List Posted → Selection
  | [] => ⟨held, used, [], []⟩
  | p :: ps =>
    match p.candidate with
    | none =>
      let rest := take caps held used ps
      {rest with taken := false :: rest.taken}
    | some c =>
      if Eligible caps held used c then
        let rest := take caps (hold held c) (c.keys ++ used) ps
        {rest with effects := c :: rest.effects, taken := true :: rest.taken}
      else
        let rest := take caps held used ps
        {rest with taken := false :: rest.taken}

def keysOf (cs : List Candidate) : List Nat := cs.flatMap Candidate.keys

structure Chosen where
  effects : List Candidate
  taken : List Bool
  skipped : Nat
  queueLength : Nat
  queueHash : Nat
  deriving DecidableEq, Repr

/-- The input outcomes are explicit; successful selection runs the actual
modeled effects guards before accepting any chosen financial effect. -/
def choose (prev : Pools) (caps : Caps) (queueStep : Nat → Nat → Nat)
    (queueLength queueHash memberGroups : Nat) (own : List Own)
    (skipped : List Nat) (queued : List RawPosted) : Option Chosen := do
  if own.isEmpty && skipped.isEmpty && queued.isEmpty then none else do
  if skipped.length > 2^32 - 1 ∨ memberGroups ≠ queued.length then none else do
  let ownEffects ← prepareOwns prev own
  let posted ← preparePosts prev queued
  let held ← holdOwns caps prev ownEffects
  let selection := take caps held (keysOf ownEffects) posted
  some ⟨ownEffects ++ selection.effects, selection.taken, skipped.length,
    queueLength + skipped.length + queued.length,
    (skipped ++ posted.map Posted.payloadHash).foldl queueStep queueHash⟩

def plan (chosen : Chosen) : Option (List Nat) := planKeys (keysOf chosen.effects)

def effectsFor (asset : Nat) (cs : List Candidate) : List Effects :=
  (cs.filter (fun c => c.args.asset == asset)).map Candidate.effect

/-- Per-asset projection after choose and the source's final duplicate gate.
Tree/note/list success is an explicit separate interface, not proved here. -/
def settle (prev : Pools) (payTips : Bool) (chosen : Chosen) (asset : Nat) : Option Block.Pool := do
  let _ ← plan chosen
  applyPool (prev asset) (collect (effectsFor asset chosen.effects)) payTips

theorem makeCandidate_prepared (prev : Pools) (a : EffectArgs) (proof : Bool)
    (c : Candidate) (h : makeCandidate prev a proof = some c) : Prepared prev c := by
  unfold makeCandidate at h
  cases he : effectsArithmetic (prev a.asset) a with
  | none => simp [he] at h
  | some e =>
    simp only [he, Option.some.injEq] at h
    cases h
    exact ⟨he, rfl⟩

/-- The cap accumulator adds the rounded pool intake; adding the corresponding
refund recovers the original funded amount, so it does not count excess funding. -/
theorem prepared_raised_funding_split (prev held : Pools) (c : Candidate)
    (h : Prepared prev c) :
    (raised held c).units + c.effect.refund =
      (held c.args.asset).units + c.args.paidIn := by
  have hs := effectsArithmetic_intake_plus_refund (prev c.args.asset) c.args c.effect h.1
  simp only [raised]
  omega

/-- Every prepared positive deposit has positive cost, so the source's
`paid_in > 0` cap test cannot be bypassed by rounding its cost to zero. -/
theorem prepared_deposit_intake_positive (prev : Pools) (c : Candidate)
    (h : Prepared prev c) (hd : 0 < c.args.deposit) : 0 < c.effect.paidIn := by
  exact (effectsArithmetic_funded_record (prev c.args.asset) c.args c.effect 0 h.1 hd).2.2.1

theorem prepareOwn_good (prev : Pools) (raw : Own) (c : Candidate)
    (h : prepareOwn prev raw = some c) : Good prev c := by
  unfold prepareOwn at h
  cases hd : raw.decoded with
  | none => simp [hd] at h
  | some a =>
    simp only [hd, Option.bind_some] at h
    cases hm : makeCandidate prev a raw.proofValid with
    | none => simp [hm] at h
    | some made =>
      dsimp at h
      rw [hm] at h
      dsimp at h
      split at h
      · rename_i hp
        cases Option.some.inj h
        refine ⟨makeCandidate_prepared prev a raw.proofValid c hm, ?_⟩
        unfold makeCandidate at hm
        cases he : effectsArithmetic (prev a.asset) a with
        | none => simp [he] at hm
        | some e =>
          simp only [he, Option.some.injEq] at hm
          cases hm
          exact hp
      · contradiction

theorem prepareOwns_good (prev : Pools) (raw : List Own) (cs : List Candidate)
    (h : prepareOwns prev raw = some cs) : ∀ c ∈ cs, Good prev c := by
  induction raw generalizing cs with
  | nil => simp [prepareOwns] at h; subst cs; simp
  | cons r rs ih =>
    unfold prepareOwns at h
    cases hc : prepareOwn prev r with
    | none => simp [hc] at h
    | some c =>
      simp only [hc, Option.bind_some] at h
      cases ht : prepareOwns prev rs with
      | none => simp [ht] at h
      | some tail =>
        simp [ht] at h
        subst cs
        intro e he
        rcases List.mem_cons.mp he with same | member
        · subst e; exact prepareOwn_good prev r c hc
        · exact ih tail ht e member

theorem preparePosted_candidate_prepared (prev : Pools) (raw : RawPosted)
    (p : Posted) (c : Candidate) (h : preparePosted prev raw = some p)
    (hc : p.candidate = some c) : Prepared prev c := by
  unfold preparePosted at h
  cases ha : raw.parsed with
  | none =>
    simp only [ha] at h
    split at h
    · cases Option.some.inj h; simp at hc
    · contradiction
  | some a =>
    simp only [ha] at h
    split at h
    · contradiction
    · split at h
      · contradiction
      · split at h
        · cases Option.some.inj h; simp at hc
        · cases Option.some.inj h
          exact makeCandidate_prepared prev a raw.proofValid c hc

theorem preparePosts_prepared (prev : Pools) (raw : List RawPosted) (ps : List Posted)
    (h : preparePosts prev raw = some ps) :
    ∀ p ∈ ps, ∀ c, p.candidate = some c → Prepared prev c := by
  induction raw generalizing ps with
  | nil => simp [preparePosts] at h; subst ps; simp
  | cons r rs ih =>
    unfold preparePosts at h
    cases hp : preparePosted prev r with
    | none => simp [hp] at h
    | some p =>
      simp only [hp, Option.bind_some] at h
      cases ht : preparePosts prev rs with
      | none => simp [ht] at h
      | some tail =>
        simp [ht] at h
        subst ps
        intro q hq c hc
        rcases List.mem_cons.mp hq with same | member
        · subst q; exact preparePosted_candidate_prepared prev r p c hp hc
        · exact ih tail ht q member c hc

theorem take_length (caps : Caps) (held : Pools) (used : List Nat) (ps : List Posted) :
    (take caps held used ps).taken.length = ps.length := by
  induction ps generalizing held used with
  | nil => rfl
  | cons p ps ih =>
    cases hp : p.candidate with
    | none => simpa [take, hp] using congrArg Nat.succ (ih held used)
    | some c =>
      by_cases he : Eligible caps held used c
      · simpa [take, hp, he] using congrArg Nat.succ (ih (hold held c) (c.keys ++ used))
      · simpa [take, hp, he] using congrArg Nat.succ (ih held used)

theorem take_good (prev : Pools) (caps : Caps) (held : Pools) (used : List Nat)
    (ps : List Posted)
    (prepared : ∀ p ∈ ps, ∀ c, p.candidate = some c → Prepared prev c) :
    ∀ c ∈ (take caps held used ps).effects, Good prev c := by
  induction ps generalizing held used with
  | nil => simp [take]
  | cons p ps ih =>
    have tail := fun q hq c hc => prepared q (List.mem_cons_of_mem p hq) c hc
    cases hp : p.candidate with
    | none => simpa [take, hp] using ih held used tail
    | some c =>
      by_cases eligible : Eligible caps held used c
      · simp only [take, hp, if_pos eligible]
        intro e he
        rcases List.mem_cons.mp he with same | member
        · subst e; exact ⟨prepared p (by simp) c hp, eligible.2.2⟩
        · exact ih _ _ tail e member
      · simpa [take, hp, eligible] using ih held used tail


theorem take_preserves_queue_order (caps : Caps) (held : Pools) (used : List Nat)
    (ps : List Posted) :
    (take caps held used ps).effects.Sublist (ps.filterMap Posted.candidate) := by
  induction ps generalizing held used with
  | nil => exact List.Sublist.refl []
  | cons p ps ih =>
    cases hp : p.candidate with
    | none => simpa [take, hp] using ih held used
    | some c =>
      by_cases eligible : Eligible caps held used c
      · simpa [take, hp, eligible] using
          List.Sublist.cons₂ c (ih (hold held c) (c.keys ++ used))
      · simpa [take, hp, eligible] using List.Sublist.cons c (ih held used)

theorem take_keys_fresh (caps : Caps) (held : Pools) (used : List Nat)
    (ps : List Posted) :
    ∀ key ∈ keysOf (take caps held used ps).effects, key ∉ used := by
  induction ps generalizing held used with
  | nil => simp [take, keysOf]
  | cons p ps ih =>
    cases hp : p.candidate with
    | none => simpa [take, hp] using ih held used
    | some c =>
      by_cases eligible : Eligible caps held used c
      · simp only [take, hp, if_pos eligible]
        intro key member inUsed
        change key ∈ c.keys ++ keysOf (take caps (hold held c) (c.keys ++ used) ps).effects at member
        rcases List.mem_append.mp member with here | later
        · exact eligible.1 key here inUsed
        · exact ih (hold held c) (c.keys ++ used) key later (List.mem_append_right _ inUsed)
      · simpa [take, hp, eligible] using ih held used

theorem prepared_keys_nodup (prev : Pools) (c : Candidate)
    (h : Prepared prev c) : c.keys.Nodup := by
  obtain ⟨_, _, _, _, guards, _⟩ := effectsArithmetic_success (prev c.args.asset) c.args c.effect h.1
  rw [h.2]
  exact guards.1

theorem take_keys_nodup (caps : Caps) (held : Pools) (used : List Nat)
    (ps : List Posted)
    (unique : ∀ p ∈ ps, ∀ c, p.candidate = some c → c.keys.Nodup) :
    (keysOf (take caps held used ps).effects).Nodup := by
  induction ps generalizing held used with
  | nil => simp [take, keysOf]
  | cons p ps ih =>
    have tail := fun q hq c hc => unique q (List.mem_cons_of_mem p hq) c hc
    cases hp : p.candidate with
    | none => simpa [take, hp] using ih held used tail
    | some c =>
      by_cases eligible : Eligible caps held used c
      · simp only [take, hp, if_pos eligible]
        change (c.keys ++ keysOf (take caps (hold held c) (c.keys ++ used) ps).effects).Nodup
        apply List.pairwise_append.mpr
        refine ⟨unique p (by simp) c hp, ih (hold held c) (c.keys ++ used) tail, ?_⟩
        intro a ha b hb equal
        subst b
        exact take_keys_fresh caps (hold held c) (c.keys ++ used) ps a hb
          (List.mem_append_left _ ha)
      · simpa [take, hp, eligible] using ih held used tail

theorem preparePosts_length (prev : Pools) (raw : List RawPosted) (ps : List Posted)
    (h : preparePosts prev raw = some ps) : ps.length = raw.length := by
  induction raw generalizing ps with
  | nil => simp [preparePosts] at h; subst ps; rfl
  | cons r rs ih =>
    unfold preparePosts at h
    cases hp : preparePosted prev r with
    | none => simp [hp] at h
    | some p =>
      simp only [hp, Option.bind_some] at h
      cases ht : preparePosts prev rs with
      | none => simp [ht] at h
      | some tail =>
        simp [ht] at h
        subst ps
        simpa using congrArg Nat.succ (ih tail ht)

theorem take_absent_rejected (caps : Caps) (held : Pools) (used : List Nat)
    (p : Posted) (ps : List Posted) (h : p.candidate = none) :
    (take caps held used (p :: ps)).taken.head? = some false := by simp [take, h]

theorem take_conflict_rejected (caps : Caps) (held : Pools) (used : List Nat)
    (p : Posted) (ps : List Posted) (c : Candidate) (h : p.candidate = some c)
    (conflict : ∃ key ∈ c.keys, key ∈ used) :
    (take caps held used (p :: ps)).taken.head? = some false := by
  have bad : ¬Eligible caps held used c := by
    intro e
    obtain ⟨key, inKeys, inUsed⟩ := conflict
    exact e.1 key inKeys inUsed
  simp [take, h, bad]

theorem take_eligible_taken (caps : Caps) (held : Pools) (used : List Nat)
    (p : Posted) (ps : List Posted) (c : Candidate) (h : p.candidate = some c)
    (eligible : Eligible caps held used c) :
    (take caps held used (p :: ps)).taken.head? = some true ∧
    (take caps held used (p :: ps)).effects.head? = some c := by
  simp [take, h, eligible]

theorem take_rejected_passes_state (caps : Caps) (held : Pools) (used : List Nat)
    (p : Posted) (ps : List Posted) (c : Candidate) (h : p.candidate = some c)
    (rejected : ¬Eligible caps held used c) :
    take caps held used (p :: ps) =
      {take caps held used ps with taken := false :: (take caps held used ps).taken} := by
  simp [take, h, rejected]

theorem eligible_capacity_bounds (caps : Caps) (held : Pools) (used : List Nat)
    (c : Candidate) (h : Eligible caps held used c) :
    (hold held c c.args.asset).units ≤ u64Max ∧
    (hold held c c.args.asset).shares ≤ u64Max ∧
    (0 < c.effect.paidIn → (hold held c c.args.asset).units ≤ caps c.args.asset) := by
  have cap := h.2.1
  simp only [hold, ↓reduceIte]
  exact ⟨cap.2.1, cap.2.2, fun positive => cap.1.resolve_left (by omega)⟩

theorem choose_success (prev : Pools) (caps : Caps) (queueStep : Nat → Nat → Nat)
    (queueLength queueHash memberGroups : Nat) (own : List Own)
    (skipped : List Nat) (queued : List RawPosted) (chosen : Chosen)
    (h : choose prev caps queueStep queueLength queueHash memberGroups own skipped queued = some chosen) :
    ∃ ownEffects posted held,
      prepareOwns prev own = some ownEffects ∧ preparePosts prev queued = some posted ∧
      holdOwns caps prev ownEffects = some held ∧
      chosen.effects = ownEffects ++ (take caps held (keysOf ownEffects) posted).effects ∧
      chosen.taken = (take caps held (keysOf ownEffects) posted).taken ∧
      chosen.skipped = skipped.length ∧
      chosen.queueLength = queueLength + skipped.length + queued.length ∧
      chosen.queueHash = (skipped ++ posted.map Posted.payloadHash).foldl queueStep queueHash ∧
      skipped.length ≤ 2^32 - 1 ∧ memberGroups = queued.length := by
  unfold choose at h
  split at h
  · contradiction
  · split at h
    · contradiction
    · rename_i guard
      cases ho : prepareOwns prev own with
      | none => simp [ho] at h
      | some ownEffects =>
        simp only [ho, Option.bind_some] at h
        cases hp : preparePosts prev queued with
        | none => simp [hp] at h
        | some posted =>
          simp only [hp, Option.bind_some] at h
          cases hh : holdOwns caps prev ownEffects with
          | none => simp [hh] at h
          | some held =>
            dsimp at h
            rw [hh] at h
            dsimp at h
            cases Option.some.inj h
            exact ⟨ownEffects, posted, held, rfl, rfl, hh, rfl, rfl, rfl, rfl, rfl, by omega, by omega⟩

theorem choose_good (prev : Pools) (caps : Caps) (queueStep : Nat → Nat → Nat)
    (queueLength queueHash memberGroups : Nat) (own : List Own)
    (skipped : List Nat) (queued : List RawPosted) (chosen : Chosen)
    (h : choose prev caps queueStep queueLength queueHash memberGroups own skipped queued = some chosen) :
    ∀ c ∈ chosen.effects, Good prev c := by
  obtain ⟨ownEffects, posted, held, ho, hp, _, hc, _⟩ :=
    choose_success prev caps queueStep queueLength queueHash memberGroups own skipped queued chosen h
  intro c member
  rw [hc] at member
  rcases List.mem_append.mp member with ownMember | queuedMember
  · exact prepareOwns_good prev own ownEffects ho c ownMember
  · exact take_good prev caps held (keysOf ownEffects) posted
      (preparePosts_prepared prev queued posted hp) c queuedMember


theorem choose_mask_length (prev : Pools) (caps : Caps) (queueStep : Nat → Nat → Nat)
    (queueLength queueHash memberGroups : Nat) (own : List Own)
    (skipped : List Nat) (queued : List RawPosted) (chosen : Chosen)
    (h : choose prev caps queueStep queueLength queueHash memberGroups own skipped queued = some chosen) :
    chosen.taken.length = queued.length := by
  obtain ⟨ownEffects, posted, held, _, hp, _, _, ht, _⟩ :=
    choose_success prev caps queueStep queueLength queueHash memberGroups own skipped queued chosen h
  rw [ht, take_length, preparePosts_length prev queued posted hp]

theorem choose_rejects_empty (prev : Pools) (caps : Caps) (queueStep : Nat → Nat → Nat)
    (queueLength queueHash memberGroups : Nat) :
    choose prev caps queueStep queueLength queueHash memberGroups [] [] [] = none := by
  simp [choose]

theorem choose_rejects_wrong_members (prev : Pools) (caps : Caps) (queueStep : Nat → Nat → Nat)
    (queueLength queueHash memberGroups : Nat) (own : List Own)
    (skipped : List Nat) (queued : List RawPosted) (wrong : memberGroups ≠ queued.length) :
    choose prev caps queueStep queueLength queueHash memberGroups own skipped queued = none := by
  simp [choose, wrong]

theorem settle_rejects_duplicate_keys (prev : Pools) (payTips : Bool)
    (chosen : Chosen) (asset : Nat) (duplicate : ¬ (keysOf chosen.effects).Nodup) :
    settle prev payTips chosen asset = none := by
  unfold settle
  cases hp : plan chosen with
  | none => simp [hp]
  | some keys =>
    have result := planKeys_success (keysOf chosen.effects) keys hp
    have hnodup : (keysOf chosen.effects).Nodup := result.2.2.nodup_iff.mp result.2.1
    exact False.elim (duplicate hnodup)

theorem plan_no_duplicate (chosen : Chosen) (keys : List Nat)
    (h : plan chosen = some keys) : keys.Nodup ∧ keys.Perm (keysOf chosen.effects) :=
  (planKeys_success (keysOf chosen.effects) keys h).2

theorem selected_asset_effects_valid (prev : Pools) (cs : List Candidate) (asset : Nat)
    (good : ∀ c ∈ cs, Good prev c) :
    ∀ e ∈ effectsFor asset cs, ∃ a, a.asset = asset ∧ effectsArithmetic (prev asset) a = some e := by
  intro e member
  obtain ⟨c, hc, he⟩ := List.mem_map.mp member
  obtain ⟨inList, equal⟩ := List.mem_filter.mp hc
  have sameAsset : c.args.asset = asset := by simpa using equal
  refine ⟨c.args, sameAsset, ?_⟩
  have prepared := (good c inList).1.1
  simpa [sameAsset, he] using prepared

theorem choose_settlement_rate (prev : Pools) (caps : Caps) (queueStep : Nat → Nat → Nat)
    (queueLength queueHash memberGroups : Nat) (own : List Own)
    (skipped : List Nat) (queued : List RawPosted) (chosen : Chosen)
    (h : choose prev caps queueStep queueLength queueHash memberGroups own skipped queued = some chosen)
    (payTips : Bool) (asset : Nat) (next : Block.Pool)
    (settled : settle prev payTips chosen asset = some next) :
    ((prev asset).units + Conformance.virtual asset) * (next.shares + Conformance.virtual asset) ≤
      (next.units + Conformance.virtual asset) * ((prev asset).shares + Conformance.virtual asset) := by
  unfold settle at settled
  cases hp : plan chosen with
  | none => simp [hp] at settled
  | some keys =>
    simp only [hp, Option.bind_some] at settled
    apply effects_settlement_rate (prev asset) next asset (effectsFor asset chosen.effects) payTips ?_ settled
    exact selected_asset_effects_valid prev chosen.effects asset
      (choose_good prev caps queueStep queueLength queueHash memberGroups own skipped queued chosen h)

theorem settle_conservation (prev : Pools) (payTips : Bool) (chosen : Chosen)
    (asset : Nat) (next : Block.Pool) (h : settle prev payTips chosen asset = some next) :
    next.units + (collect (effectsFor asset chosen.effects)).paidOut +
      (if payTips then (collect (effectsFor asset chosen.effects)).tips else 0) =
      (prev asset).units + (collect (effectsFor asset chosen.effects)).paidIn ∧
    next.shares + (collect (effectsFor asset chosen.effects)).sharesOut =
      (prev asset).shares + (collect (effectsFor asset chosen.effects)).sharesIn := by
  unfold settle at h
  cases hp : plan chosen with
  | none => simp [hp] at h
  | some keys =>
    simp only [hp, Option.bind_some] at h
    exact applyPool_conservation (prev asset) next _ payTips h

end Tacit.BlockControlFlow
