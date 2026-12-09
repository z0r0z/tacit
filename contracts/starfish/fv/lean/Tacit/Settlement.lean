import Std

/-!
# Streaming settlement: records, atomic steps, and checked prefixes

Source-directed contract model of ZkStreamBase.sol at
`d26310b301a38dbaf3d936671218566ec77bcf45`.

The actual key function is abstract, not assumed injective. A separate local
binding premise identifies supplied states with recorded provenance. `execute`
models the immutable plan, field checks and STATICCALL segments, returning none
on revert. It must match the actual execution and environment, and does not
assert proof-system soundness. `accept` denotes the exact 32-byte ACCEPT word.
Digest is the unsigned interpretation of bytes32; Carry is decoded digest||ctx.
Byte decoding, uint256 bounds, hashes, EVM atomicity, artifact identity and clean
initial storage remain implementation boundaries. A repeated begin can recreate
a consumed record: no replay is per record incarnation, not a ban on restart.
-/
namespace Tacit.Settlement

abbrev Digest := Nat
abbrev Bytes := List UInt8

structure Carry where
  digest : Digest
  context : Bytes
  deriving DecidableEq, Repr

structure Store where
  recorded : Nat → Bool
  verified : Digest → Bool

structure Result where
  store : Store
  next : Option Carry

structure Config where
  steps : Nat
  /-- keccak256(abi.encode(digest,index,keccak256(digest||ctx))). -/
  key : Nat → Carry → Nat
  accept : Bytes
  execute : Nat → Digest → Bytes → Bytes → Option Bytes

def empty : Store := ⟨fun _ => false, fun _ => false⟩

def record (s : Store) (key : Nat) : Store :=
  {s with recorded := fun q => if q = key then true else s.recorded q}

def clear (s : Store) (key : Nat) : Store :=
  {s with recorded := fun q => if q = key then false else s.recorded q}

def markVerified (s : Store) (digest : Digest) : Store :=
  {s with verified := fun d => if d = digest then true else s.verified d}

def finish (cfg : Config) (s : Store) (k : Nat) (d : Digest) (out : Bytes) : Option Result :=
  if k = cfg.steps then
    if out = cfg.accept then some ⟨markVerified s d, none⟩ else none
  else some ⟨record s (cfg.key k ⟨d, out⟩), some ⟨d, out⟩⟩

def advance (cfg : Config) (s : Store) (k : Nat) (d : Digest)
    (ctx chunk : Bytes) : Option Result :=
  match cfg.execute k d ctx chunk with
  | none => none
  | some out => finish cfg s k d out

def begin (cfg : Config) (s : Store) (d : Digest) (chunk : Bytes) : Option Result :=
  advance cfg s 0 d [] chunk

/-- Typed step after state.length >= 32 and digest||ctx decoding. -/
def step (cfg : Config) (s : Store) (i : Nat) (c : Carry) (chunk : Bytes) : Option Result :=
  if i < cfg.steps then
    if s.recorded (cfg.key i c) then
      advance cfg (clear s (cfg.key i c)) (i + 1) c.digest c.context chunk
    else none
  else none

inductive Call where
  | begin (digest : Digest) (chunk : Bytes)
  /-- none represents a state shorter than its 32-byte digest prefix. -/
  | step (index : Nat) (state : Option Carry) (chunk : Bytes)

def invoke (cfg : Config) (s : Store) : Call → Option Result
  | .begin d chunk => begin cfg s d chunk
  | .step _ none _ => none
  | .step i (some c) chunk => step cfg s i c chunk

/-- An unsuccessful call restores all writes, including the early deletion. -/
def transact (cfg : Config) (s : Store) (call : Call) : Store :=
  match invoke cfg s call with
  | none => s
  | some result => result.store

/-- The entry has no msg.sender check. The execute interface must preserve
this caller neutrality for the same execution environment. -/
def callAs (cfg : Config) (_caller : Nat) (s : Store) (call : Call) : Store :=
  transact cfg s call

@[simp]
theorem record_same (s : Store) (k : Nat) : (record s k).recorded k = true := by
  simp [record]

@[simp]
theorem clear_same (s : Store) (k : Nat) : (clear s k).recorded k = false := by
  simp [clear]

theorem record_other (s : Store) (k q : Nat) (h : q ≠ k) :
    (record s k).recorded q = s.recorded q := by simp [record, h]

theorem clear_other (s : Store) (k q : Nat) (h : q ≠ k) :
    (clear s k).recorded q = s.recorded q := by simp [clear, h]

theorem step_success_iff (cfg : Config) (s : Store) (i : Nat) (c : Carry)
    (chunk : Bytes) (r : Result) :
    step cfg s i c chunk = some r ↔
      i < cfg.steps ∧ s.recorded (cfg.key i c) = true ∧
      advance cfg (clear s (cfg.key i c)) (i + 1) c.digest c.context chunk = some r := by
  by_cases hi : i < cfg.steps <;>
    by_cases hr : s.recorded (cfg.key i c) = true <;>
    simp [step, hi, hr]

theorem step_unrecorded (cfg : Config) (s : Store) (i : Nat) (c : Carry)
    (chunk : Bytes) (h : s.recorded (cfg.key i c) = false) :
    step cfg s i c chunk = none := by simp [step, h]

theorem step_past_last (cfg : Config) (s : Store) (i : Nat) (c : Carry)
    (chunk : Bytes) (h : cfg.steps ≤ i) : step cfg s i c chunk = none := by
  simp [step, Nat.not_lt.mpr h]

theorem malformed_state_rejected (cfg : Config) (s : Store) (i : Nat) (chunk : Bytes) :
    invoke cfg s (.step i none chunk) = none := rfl

theorem failed_transaction_unchanged (cfg : Config) (s : Store) (call : Call)
    (h : invoke cfg s call = none) : transact cfg s call = s := by
  simp [transact, h]

theorem caller_neutral (cfg : Config) (s : Store) (call : Call) (a b : Nat) :
    callAs cfg a s call = callAs cfg b s call := rfl

theorem advance_success (cfg : Config) (s : Store) (k : Nat) (d : Digest)
    (ctx chunk : Bytes) (r : Result) :
    advance cfg s k d ctx chunk = some r ↔
      ∃ out, cfg.execute k d ctx chunk = some out ∧ finish cfg s k d out = some r := by
  cases h : cfg.execute k d ctx chunk <;> simp [advance, h]

theorem failed_stage_rollback (cfg : Config) (s : Store) (i : Nat) (c : Carry)
    (chunk : Bytes) (h : cfg.execute (i + 1) c.digest c.context chunk = none) :
    transact cfg s (.step i (some c) chunk) = s := by
  apply failed_transaction_unchanged
  simp only [invoke]
  simp [step, advance, h]

theorem begin_records_zero (cfg : Config) (s : Store) (d : Digest)
    (chunk out : Bytes) (positive : 0 < cfg.steps)
    (h : cfg.execute 0 d [] chunk = some out) :
    begin cfg s d chunk = some ⟨record s (cfg.key 0 ⟨d, out⟩), some ⟨d, out⟩⟩ := by
  simp [begin, advance, h, finish, Nat.ne_of_lt positive]

/-- A successful restart can recreate a consumed record. -/
theorem begin_rerecords (cfg : Config) (s : Store) (d : Digest)
    (chunk out : Bytes) (positive : 0 < cfg.steps)
    (h : cfg.execute 0 d [] chunk = some out) :
    (transact cfg s (.begin d chunk)).recorded (cfg.key 0 ⟨d, out⟩) = true := by
  simp [transact, invoke, begin_records_zero cfg s d chunk out positive h]

theorem finish_verified_monotone (cfg : Config) (s : Store) (k : Nat)
    (d q : Digest) (out : Bytes) (r : Result)
    (h : finish cfg s k d out = some r) (old : s.verified q = true) :
    r.store.verified q = true := by
  unfold finish at h
  split at h
  · split at h
    · cases h; simp [markVerified, old]
    · contradiction
  · cases h; exact old

theorem finish_verified_only_last (cfg : Config) (s : Store) (k : Nat)
    (d q : Digest) (out : Bytes) (r : Result)
    (h : finish cfg s k d out = some r)
    (old : s.verified q = false) (now : r.store.verified q = true) :
    k = cfg.steps ∧ q = d ∧ out = cfg.accept := by
  unfold finish at h
  split at h
  · rename_i hk
    split at h
    · rename_i ho
      cases h
      have hq : q = d := by
        by_cases hn : q = d
        · exact hn
        · simp [markVerified, hn, old] at now
      exact ⟨hk, hq, ho⟩
    · contradiction
  · cases h; simp [record, old] at now

theorem finish_record_origin (cfg : Config) (s : Store) (k : Nat)
    (d : Digest) (out : Bytes) (r : Result) (q : Nat)
    (h : finish cfg s k d out = some r) (hq : r.store.recorded q = true) :
    s.recorded q = true ∨ (k ≠ cfg.steps ∧ q = cfg.key k ⟨d, out⟩) := by
  unfold finish at h
  split at h
  · split at h
    · cases h; exact Or.inl hq
    · contradiction
  · rename_i hk
    cases h
    by_cases he : q = cfg.key k ⟨d, out⟩
    · exact Or.inr ⟨hk, he⟩
    · exact Or.inl (by simpa [record, he] using hq)

theorem finish_other_record (cfg : Config) (s : Store) (k : Nat)
    (d : Digest) (out : Bytes) (r : Result) (q : Nat)
    (h : finish cfg s k d out = some r)
    (other : q ≠ cfg.key k ⟨d, out⟩) :
    r.store.recorded q = s.recorded q := by
  unfold finish at h
  split at h
  · split at h
    · cases h; rfl
    · contradiction
  · cases h; exact record_other s _ q other

/-- Different old/new keys suffice; no global hash injectivity is used. -/
theorem step_consumes_record (cfg : Config) (s : Store) (i : Nat) (c : Carry)
    (chunk : Bytes) (r : Result) (h : step cfg s i c chunk = some r)
    (separate : ∀ out, cfg.execute (i + 1) c.digest c.context chunk = some out →
      cfg.key i c ≠ cfg.key (i + 1) ⟨c.digest, out⟩) :
    r.store.recorded (cfg.key i c) = false := by
  obtain ⟨_, _, ha⟩ := (step_success_iff cfg s i c chunk r).mp h
  obtain ⟨out, he, hf⟩ := (advance_success cfg _ _ _ _ _ r).mp ha
  rw [finish_other_record cfg _ _ _ out r _ hf (separate out he)]
  exact clear_same s _

theorem step_no_immediate_replay (cfg : Config) (s : Store) (i : Nat) (c : Carry)
    (chunk replay : Bytes) (r : Result) (h : step cfg s i c chunk = some r)
    (separate : ∀ out, cfg.execute (i + 1) c.digest c.context chunk = some out →
      cfg.key i c ≠ cfg.key (i + 1) ⟨c.digest, out⟩) :
    step cfg r.store i c replay = none := by
  exact step_unrecorded cfg r.store i c replay
    (step_consumes_record cfg s i c chunk r h separate)

/-- Every stage from zero through k succeeded, with linked contexts. -/
inductive Prefix (cfg : Config) (d : Digest) : Nat → Bytes → Prop where
  | first (chunk out : Bytes) (h : cfg.execute 0 d [] chunk = some out) :
      Prefix cfg d 0 out
  | next {k : Nat} {ctx : Bytes} (before : Prefix cfg d k ctx)
      (chunk out : Bytes) (h : cfg.execute (k + 1) d ctx chunk = some out) :
      Prefix cfg d (k + 1) out

def Ready (cfg : Config) (i : Nat) (c : Carry) : Prop :=
  i < cfg.steps ∧ Prefix cfg c.digest i c.context

/-- Active records have ordered successful provenance; verified flags have a
complete accepting prefix. -/
def Invariant (cfg : Config) (s : Store) : Prop :=
  (∀ q, s.recorded q = true → ∃ i c, Ready cfg i c ∧ q = cfg.key i c) ∧
  (∀ d, s.verified d = true → Prefix cfg d cfg.steps cfg.accept)

/-- Local binding against the active record's successful provenance, rather
than injectivity of Keccak on all possible inputs. -/
def InputBinds (cfg : Config) (s : Store) (i : Nat) (c : Carry) : Prop :=
  ∀ j prior, Ready cfg j prior → s.recorded (cfg.key j prior) = true →
    cfg.key i c = cfg.key j prior → i = j ∧ c = prior

theorem empty_invariant (cfg : Config) : Invariant cfg empty := by
  constructor <;> intro q h <;> simp [empty] at h

theorem recorded_input_has_prefix (cfg : Config) (s : Store) (i : Nat) (c : Carry)
    (inv : Invariant cfg s) (recorded : s.recorded (cfg.key i c) = true)
    (binding : InputBinds cfg s i c) : Ready cfg i c := by
  obtain ⟨j, prior, ready, eqkey⟩ := inv.1 _ recorded
  have hrec : s.recorded (cfg.key j prior) = true := by rw [←eqkey]; exact recorded
  obtain ⟨hi, hc⟩ := binding j prior ready hrec eqkey
  simpa [hi, hc] using ready

theorem clear_invariant (cfg : Config) (s : Store) (q : Nat)
    (inv : Invariant cfg s) : Invariant cfg (clear s q) := by
  refine ⟨?_, inv.2⟩
  intro other h
  have hh : s.recorded other = true := by
    by_cases he : other = q
    · simp [clear, he] at h
    · simpa [clear, he] using h
  exact inv.1 _ hh

theorem finish_invariant (cfg : Config) (s : Store) (k : Nat) (d : Digest)
    (out : Bytes) (r : Result) (inv : Invariant cfg s)
    (bound : k ≤ cfg.steps) (checkedPrefix : Prefix cfg d k out)
    (h : finish cfg s k d out = some r) : Invariant cfg r.store := by
  constructor
  · intro q hq
    rcases finish_record_origin cfg s k d out r q h hq with old | ⟨neq, eqkey⟩
    · exact inv.1 _ old
    · exact ⟨k, ⟨d, out⟩, ⟨by omega, checkedPrefix⟩, eqkey⟩
  · intro q hq
    by_cases old : s.verified q = true
    · exact inv.2 q old
    · have oldFalse : s.verified q = false := by cases hh : s.verified q <;> simp_all
      obtain ⟨hk, hqd, hout⟩ := finish_verified_only_last cfg s k d q out r h oldFalse hq
      simpa [hk, hqd, hout] using checkedPrefix

theorem begin_invariant (cfg : Config) (s : Store) (d : Digest)
    (chunk : Bytes) (r : Result) (inv : Invariant cfg s)
    (h : begin cfg s d chunk = some r) : Invariant cfg r.store := by
  obtain ⟨out, he, hf⟩ := (advance_success cfg s 0 d [] chunk r).mp h
  exact finish_invariant cfg s 0 d out r inv (Nat.zero_le _)
    (Prefix.first chunk out he) hf

theorem step_invariant (cfg : Config) (s : Store) (i : Nat) (c : Carry)
    (chunk : Bytes) (r : Result) (inv : Invariant cfg s)
    (binding : InputBinds cfg s i c) (h : step cfg s i c chunk = some r) :
    Invariant cfg r.store := by
  obtain ⟨hi, hr, ha⟩ := (step_success_iff cfg s i c chunk r).mp h
  have hp := (recorded_input_has_prefix cfg s i c inv hr binding).2
  obtain ⟨out, he, hf⟩ := (advance_success cfg _ _ _ _ _ r).mp ha
  exact finish_invariant cfg _ (i + 1) c.digest out r (clear_invariant cfg s _ inv)
    (by omega) (Prefix.next hp chunk out he) hf

def CallBinds (cfg : Config) (s : Store) : Call → Prop
  | .begin _ _ => True
  | .step _ none _ => True
  | .step i (some c) _ => InputBinds cfg s i c

theorem transaction_invariant (cfg : Config) (s : Store) (call : Call)
    (inv : Invariant cfg s) (binding : CallBinds cfg s call) :
    Invariant cfg (transact cfg s call) := by
  cases h : invoke cfg s call with
  | none => simpa [transact, h] using inv
  | some r =>
    simp only [transact, h]
    cases call with
    | begin d chunk => exact begin_invariant cfg s d chunk r inv h
    | step i state chunk =>
      cases state with
      | none => simp [invoke] at h
      | some c => exact step_invariant cfg s i c chunk r inv binding h

inductive History (cfg : Config) : Store → Store → Prop where
  | nil (s : Store) : History cfg s s
  | cons {a b z : Store} (call : Call) (binding : CallBinds cfg a call)
      (transition : transact cfg a call = b) (tail : History cfg b z) : History cfg a z

theorem history_invariant (cfg : Config) {a z : Store}
    (history : History cfg a z) (initial : Invariant cfg a) : Invariant cfg z := by
  induction history with
  | nil => exact initial
  | cons call binding transition tail ih =>
    apply ih
    rw [←transition]
    exact transaction_invariant cfg _ call initial binding

theorem verified_has_complete_prefix (cfg : Config) (s : Store)
    (history : History cfg empty s) (d : Digest) (verified : s.verified d = true) :
    Prefix cfg d cfg.steps cfg.accept :=
  (history_invariant cfg history (empty_invariant cfg)).2 d verified

theorem accepted_step_has_prior_prefix (cfg : Config) (s : Store) (i : Nat)
    (c : Carry) (chunk : Bytes) (r : Result) (history : History cfg empty s)
    (binding : InputBinds cfg s i c) (accepted : step cfg s i c chunk = some r) :
    i < cfg.steps ∧ Prefix cfg c.digest i c.context := by
  have hr := ((step_success_iff cfg s i c chunk r).mp accepted).2.1
  exact recorded_input_has_prefix cfg s i c
    (history_invariant cfg history (empty_invariant cfg)) hr binding

theorem advance_verified_monotone (cfg : Config) (s : Store) (k : Nat)
    (d q : Digest) (ctx chunk : Bytes) (r : Result)
    (h : advance cfg s k d ctx chunk = some r) (old : s.verified q = true) :
    r.store.verified q = true := by
  obtain ⟨out, _, hf⟩ := (advance_success cfg s k d ctx chunk r).mp h
  exact finish_verified_monotone cfg s k d q out r hf old

theorem transaction_verified_monotone (cfg : Config) (s : Store) (call : Call)
    (d : Digest) (old : s.verified d = true) :
    (transact cfg s call).verified d = true := by
  cases h : invoke cfg s call with
  | none => simpa [transact, h] using old
  | some r =>
    simp only [transact, h]
    cases call with
    | begin digest chunk => exact advance_verified_monotone cfg s 0 digest d [] chunk r h old
    | step i state chunk =>
      cases state with
      | none => simp [invoke] at h
      | some c =>
        have hs := ((step_success_iff cfg s i c chunk r).mp h).2.2
        exact advance_verified_monotone cfg _ (i + 1) c.digest d c.context chunk r hs old

theorem stranger_preserves_verified (cfg : Config) (s : Store) (call : Call)
    (caller d : Nat) (old : s.verified d = true) :
    (callAs cfg caller s call).verified d = true :=
  transaction_verified_monotone cfg s call d old

theorem finish_nonfinal_verified_unchanged (cfg : Config) (s : Store)
    (k : Nat) (d q : Digest) (out : Bytes) (r : Result)
    (nonfinal : k ≠ cfg.steps) (h : finish cfg s k d out = some r) :
    r.store.verified q = s.verified q := by
  simp only [finish, nonfinal, ↓reduceIte, Option.some.injEq] at h
  cases h
  rfl

theorem begin_does_not_verify (cfg : Config) (s : Store) (d q : Digest)
    (chunk : Bytes) (r : Result) (positive : 0 < cfg.steps)
    (h : begin cfg s d chunk = some r) : r.store.verified q = s.verified q := by
  obtain ⟨out, _, hf⟩ := (advance_success cfg s 0 d [] chunk r).mp h
  exact finish_nonfinal_verified_unchanged cfg s 0 d q out r (by omega) hf

theorem intermediate_step_does_not_verify (cfg : Config) (s : Store)
    (i : Nat) (c : Carry) (chunk : Bytes) (r : Result)
    (beforeLast : i + 1 < cfg.steps) (h : step cfg s i c chunk = some r)
    (q : Digest) : r.store.verified q = s.verified q := by
  have hs := ((step_success_iff cfg s i c chunk r).mp h).2.2
  obtain ⟨out, _, hf⟩ := (advance_success cfg _ _ _ _ _ r).mp hs
  exact finish_nonfinal_verified_unchanged cfg (clear s (cfg.key i c)) (i + 1) c.digest q out r (by omega) hf

theorem final_step_consumes_and_verifies (cfg : Config) (s : Store)
    (i : Nat) (c : Carry) (chunk : Bytes) (r : Result)
    (last : i + 1 = cfg.steps) (h : step cfg s i c chunk = some r) :
    r.store.recorded (cfg.key i c) = false ∧
    r.store.verified c.digest = true ∧ r.next = none := by
  have hs := ((step_success_iff cfg s i c chunk r).mp h).2.2
  obtain ⟨out, _, hf⟩ := (advance_success cfg _ _ _ _ _ r).mp hs
  simp only [finish, last, ↓reduceIte] at hf
  split at hf
  · cases hf
    simp [markVerified]
  · contradiction

theorem step_preserves_other_records (cfg : Config) (s : Store) (i : Nat)
    (c : Carry) (chunk : Bytes) (r : Result) (q : Nat)
    (h : step cfg s i c chunk = some r) (notConsumed : q ≠ cfg.key i c)
    (notCreated : ∀ out, cfg.execute (i + 1) c.digest c.context chunk = some out →
      q ≠ cfg.key (i + 1) ⟨c.digest, out⟩) :
    r.store.recorded q = s.recorded q := by
  have hs := ((step_success_iff cfg s i c chunk r).mp h).2.2
  obtain ⟨out, he, hf⟩ := (advance_success cfg _ _ _ _ _ r).mp hs
  rw [finish_other_record cfg _ _ c.digest out r q hf (notCreated out he)]
  exact clear_other s _ q notConsumed

theorem prefix_checks_every_index (cfg : Config) (d : Digest) {k : Nat} {out : Bytes}
    (checked : Prefix cfg d k out) (j : Nat) (bound : j ≤ k) :
    ∃ ctx chunk next, cfg.execute j d ctx chunk = some next := by
  induction checked with
  | first chunk out h =>
    have hj : j = 0 := by omega
    exact ⟨[], chunk, out, by simpa [hj] using h⟩
  | @next k ctx before chunk out h ih =>
    by_cases last : j = k + 1
    · exact ⟨ctx, chunk, out, by simpa [last] using h⟩
    · exact ih (by omega)

theorem verified_checks_every_index (cfg : Config) (s : Store) (d : Digest)
    (history : History cfg empty s) (verified : s.verified d = true)
    (j : Nat) (bound : j ≤ cfg.steps) :
    ∃ ctx chunk next, cfg.execute j d ctx chunk = some next :=
  prefix_checks_every_index cfg d (verified_has_complete_prefix cfg s history d verified) j bound

/-- The local provenance binding already separates the next record from its
consumed predecessor; the final branch needs no key separation at all. -/
theorem step_consumes_of_binding (cfg : Config) (s : Store) (i : Nat)
    (c : Carry) (chunk : Bytes) (r : Result) (inv : Invariant cfg s)
    (binding : InputBinds cfg s i c) (accepted : step cfg s i c chunk = some r) :
    r.store.recorded (cfg.key i c) = false := by
  obtain ⟨hi, recorded, _⟩ := (step_success_iff cfg s i c chunk r).mp accepted
  by_cases last : i + 1 = cfg.steps
  · exact (final_step_consumes_and_verifies cfg s i c chunk r last accepted).1
  · apply step_consumes_record cfg s i c chunk r accepted
    intro out executed sameKey
    have hp := (recorded_input_has_prefix cfg s i c inv recorded binding).2
    have ready : Ready cfg (i + 1) ⟨c.digest, out⟩ :=
      ⟨by omega, Prefix.next hp chunk out executed⟩
    have active : s.recorded (cfg.key (i + 1) ⟨c.digest, out⟩) = true := by
      rw [←sameKey]
      exact recorded
    have impossible := (binding (i + 1) ⟨c.digest, out⟩ ready active sameKey).1
    omega

theorem no_replay_of_binding (cfg : Config) (s : Store) (i : Nat)
    (c : Carry) (chunk replay : Bytes) (r : Result) (inv : Invariant cfg s)
    (binding : InputBinds cfg s i c) (accepted : step cfg s i c chunk = some r) :
    step cfg r.store i c replay = none :=
  step_unrecorded cfg r.store i c replay
    (step_consumes_of_binding cfg s i c chunk r inv binding accepted)

end Tacit.Settlement
