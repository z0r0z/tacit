import Tacit.Settlement

/-!
# Continuation preservation and conditional settlement liveness

This module adds liveness statements to the source-directed
ZkStreamBase model of `Settlement`. It does not obtain progress from permissionless access.
A continuation policy supplies successful-prefix provenance, availability of
one accepting next chunk, and closure of every accepted intermediate output.
The last property permits different encodings/contexts with the same continuing
semantics; bytewise uniqueness is not required. Actual calls additionally use
the local key-binding premise already exposed by Settlement.CallBinds.

All program, stage, hash, environment, gas, data-availability and scheduler
interpretations remain explicit. No finite hash is globally injective. A new
begin may re-create an old record, but cannot erase the continuing frontier.
-/
namespace Tacit.SettlementLiveness
open Tacit.Settlement

/-- Local semantic conditions for one statement, not an assumed eventual
verification theorem. `closed` covers ALL successful intermediate outputs;
`enabled` only requires one available accepting continuation at each state. -/
structure Policy (cfg : Config) (d : Digest) where
  good : Nat → Bytes → Prop
  ready : ∀ i ctx, good i ctx → Ready cfg i ⟨d, ctx⟩
  closed : ∀ i ctx, good i ctx → ∀ chunk out,
    cfg.execute (i+1) d ctx chunk = some out → i+1 < cfg.steps → good (i+1) out
  enabled : ∀ i ctx, good i ctx → ∃ chunk out,
    cfg.execute (i+1) d ctx chunk = some out ∧ (i+1 = cfg.steps → out = cfg.accept)

/-- The statement is verified or has a recorded viable frontier at least k.
A greater k means more progress; old/restarted records may coexist. -/
def Progress (cfg : Config) (d : Digest) (p : Policy cfg d) (s : Store) (k : Nat) : Prop :=
  s.verified d = true ∨ ∃ i ctx, k ≤ i ∧ p.good i ctx ∧
    s.recorded (cfg.key i ⟨d,ctx⟩) = true

theorem verified_progress (cfg : Config) (d : Digest) (p : Policy cfg d)
    (s : Store) (k : Nat) (h : s.verified d = true) : Progress cfg d p s k := Or.inl h

theorem progress_weaken (cfg : Config) (d : Digest) (p : Policy cfg d)
    (s : Store) (a b : Nat) (h : Progress cfg d p s b) (hab : a ≤ b) :
    Progress cfg d p s a := by
  rcases h with verified | ⟨i,ctx,hi,hg,hr⟩
  · exact Or.inl verified
  · exact Or.inr ⟨i,ctx,Nat.le_trans hab hi,hg,hr⟩

theorem progress_at_end_verified (cfg : Config) (d : Digest) (p : Policy cfg d)
    (s : Store) (h : Progress cfg d p s cfg.steps) : s.verified d = true := by
  rcases h with verified | ⟨i,ctx,hi,hg,hr⟩
  · exact verified
  · have bound := (p.ready i ctx hg).1
    omega

/-- finish only adds a record or marks verified, so never erases a true key. -/
theorem finish_keeps_record (cfg : Config) (s : Store) (k : Nat) (d : Digest)
    (out : Bytes) (r : Result) (q : Nat) (h : finish cfg s k d out = some r)
    (hr : s.recorded q = true) : r.store.recorded q = true := by
  unfold finish at h
  split at h
  · split at h
    · cases h; exact hr
    · contradiction
  · cases h
    by_cases eqkey : q = cfg.key k ⟨d,out⟩
    · simp [record, eqkey]
    · simpa [record, eqkey] using hr

theorem advance_keeps_record (cfg : Config) (s : Store) (k : Nat) (d : Digest)
    (ctx chunk : Bytes) (r : Result) (q : Nat)
    (h : advance cfg s k d ctx chunk = some r) (hr : s.recorded q = true) :
    r.store.recorded q = true := by
  obtain ⟨out,_,hf⟩ := (advance_success cfg s k d ctx chunk r).mp h
  exact finish_keeps_record cfg s k d out r q hf hr

/-- A successful consumption of a viable record either finishes the statement
or records a viable successor. The new index is strictly larger. -/
theorem accepted_good_step_progresses (cfg : Config) (d : Digest) (p : Policy cfg d)
    (s : Store) (i : Nat) (ctx chunk : Bytes) (r : Result)
    (hg : p.good i ctx) (hs : step cfg s i ⟨d,ctx⟩ chunk = some r) :
    Progress cfg d p r.store (i+1) := by
  have bound := (p.ready i ctx hg).1
  by_cases last : i+1 = cfg.steps
  · exact Or.inl (final_step_consumes_and_verifies cfg s i ⟨d,ctx⟩ chunk r last hs).2.1
  · have before : i+1 < cfg.steps := by omega
    have advanced := ((step_success_iff cfg s i ⟨d,ctx⟩ chunk r).mp hs).2.2
    obtain ⟨out,he,hf⟩ := (advance_success cfg _ _ _ _ _ r).mp advanced
    have hg' := p.closed i ctx hg chunk out he before
    simp only [finish, last, ↓reduceIte, Option.some.injEq] at hf
    cases hf
    exact Or.inr ⟨i+1,out,Nat.le_refl _,hg',record_same _ _⟩

/-- A current viable state has at least one actually successful modeled call. -/
theorem enabled_good_step (cfg : Config) (d : Digest) (p : Policy cfg d)
    (s : Store) (i : Nat) (ctx : Bytes) (hg : p.good i ctx)
    (hr : s.recorded (cfg.key i ⟨d,ctx⟩) = true) :
    ∃ chunk r, step cfg s i ⟨d,ctx⟩ chunk = some r ∧
      Progress cfg d p r.store (i+1) := by
  obtain ⟨chunk,out,he,ha⟩ := p.enabled i ctx hg
  have hi := (p.ready i ctx hg).1
  have successful : ∃ r, step cfg s i ⟨d,ctx⟩ chunk = some r := by
    by_cases last : i+1 = cfg.steps
    · refine ⟨⟨markVerified (clear s (cfg.key i ⟨d,ctx⟩)) d, none⟩,?_⟩
      have heFinal : cfg.execute cfg.steps d ctx chunk = some cfg.accept := by
        rw [←last, he, ha last]
      simp [step, hi, hr, advance, finish, last, heFinal]
    · refine ⟨⟨record (clear s (cfg.key i ⟨d,ctx⟩)) (cfg.key (i+1) ⟨d,out⟩), some ⟨d,out⟩⟩,?_⟩
      simp [step, hi, hr, advance, he, finish, last]
  obtain ⟨r,hs⟩ := successful
  exact ⟨chunk,r,hs,accepted_good_step_progresses cfg d p s i ctx chunk r hg hs⟩

/-- Any caller's call preserves every lower bound on a viable frontier.
A failed call rolls back; an unrelated call keeps the record; a same-key call
must consume that very carried state and preserve continuation or finalize. -/
theorem transaction_preserves_progress (cfg : Config) (d : Digest) (p : Policy cfg d)
    (s : Store) (k : Nat) (call : Call) (h : Progress cfg d p s k)
    (binding : CallBinds cfg s call) : Progress cfg d p (transact cfg s call) k := by
  rcases h with verified | ⟨i,ctx,lower,hg,recorded⟩
  · exact Or.inl (transaction_verified_monotone cfg s call d verified)
  · cases invoked : invoke cfg s call with
    | none =>
      rw [failed_transaction_unchanged cfg s call invoked]
      exact Or.inr ⟨i,ctx,lower,hg,recorded⟩
    | some r =>
      simp only [transact,invoked]
      cases call with
      | begin other chunk =>
        have kept := advance_keeps_record cfg s 0 other [] chunk r _ invoked recorded
        exact Or.inr ⟨i,ctx,lower,hg,kept⟩
      | step j state chunk =>
        cases state with
        | none => simp [invoke] at invoked
        | some c =>
          have hs : step cfg s j c chunk = some r := invoked
          by_cases same : cfg.key j c = cfg.key i ⟨d,ctx⟩
          · obtain ⟨ji,cc⟩ := binding i ⟨d,ctx⟩ (p.ready i ctx hg) recorded same
            subst j; subst c
            exact progress_weaken cfg d p r.store k (i+1)
              (accepted_good_step_progresses cfg d p s i ctx chunk r hg hs) (by omega)
          · have hc : (clear s (cfg.key j c)).recorded (cfg.key i ⟨d,ctx⟩) = true := by
              rw [clear_other s _ _ (Ne.symm same)]; exact recorded
            have advanced := ((step_success_iff cfg s j c chunk r).mp hs).2.2
            have kept := advance_keeps_record cfg _ _ _ _ _ r _ advanced hc
            exact Or.inr ⟨i,ctx,lower,hg,kept⟩

theorem stranger_preserves_progress (cfg : Config) (d caller : Nat) (p : Policy cfg d)
    (s : Store) (k : Nat) (call : Call) (h : Progress cfg d p s k)
    (binding : CallBinds cfg s call) : Progress cfg d p (callAs cfg caller s call) k :=
  transaction_preserves_progress cfg d p s k call h binding

theorem history_preserves_progress (cfg : Config) (d : Digest) (p : Policy cfg d)
    {a z : Store} (history : History cfg a z) (k : Nat) (h : Progress cfg d p a k) :
    Progress cfg d p z k := by
  induction history with
  | nil => exact h
  | cons call binding transition tail ih =>
    apply ih
    rw [←transition]
    exact transaction_preserves_progress cfg d p _ k call h binding

def run (cfg : Config) : Store → List Call → Store
  | s, [] => s
  | s, call::rest => run cfg (transact cfg s call) rest

/-- Availability gives an existential completion using at most the remaining
step count. This is not a bound on failed/unrelated calls or elapsed time. -/
theorem completion_with_fuel (cfg : Config) (d : Digest) (p : Policy cfg d)
    (fuel : Nat) : ∀ s k, Progress cfg d p s k → cfg.steps ≤ k+fuel →
      ∃ calls, calls.length ≤ fuel ∧ (run cfg s calls).verified d = true := by
  induction fuel with
  | zero =>
    intro s k h bound
    refine ⟨[],by simp,?_⟩
    rcases h with verified | ⟨i,ctx,lower,hg,_⟩
    · exact verified
    · have hi := (p.ready i ctx hg).1
      omega
  | succ fuel ih =>
    intro s k h bound
    rcases h with verified | ⟨i,ctx,lower,hg,hr⟩
    · exact ⟨[],by simp,verified⟩
    · obtain ⟨chunk,r,hs,hp⟩ := enabled_good_step cfg d p s i ctx hg hr
      have next : Progress cfg d p r.store (k+1) :=
        progress_weaken cfg d p r.store (k+1) (i+1) hp (by omega)
      obtain ⟨rest,len,done⟩ := ih r.store (k+1) next (by omega)
      refine ⟨Call.step i (some ⟨d,ctx⟩) chunk :: rest,by simpa using Nat.succ_le_succ len,?_⟩
      simpa [run,transact,invoke,hs] using done

theorem completion_with_remaining_steps (cfg : Config) (d : Digest) (p : Policy cfg d)
    (s : Store) (k : Nat) (h : Progress cfg d p s k) :
    ∃ calls, calls.length ≤ cfg.steps-k ∧ (run cfg s calls).verified d = true :=
  completion_with_fuel cfg d p (cfg.steps-k) s k h (by omega)

/-- Arbitrarily many finite stranger calls cannot remove the ability to finish
under the same policy and per-call binding conditions. -/
theorem completion_after_interference (cfg : Config) (d : Digest) (p : Policy cfg d)
    {a z : Store} (history : History cfg a z) (k : Nat) (h : Progress cfg d p a k) :
    ∃ calls, calls.length ≤ cfg.steps-k ∧ (run cfg z calls).verified d = true :=
  completion_with_remaining_steps cfg d p z k (history_preserves_progress cfg d p history k h)

/-- Explicit scheduler/recovery assumption: every viable frontier is eventually
advanced (or already completed). It is a rank-progress fairness condition, not
something supplied by the EVM or by permissionless entry-point access. -/
def ProgressFair (cfg : Config) (d : Digest) (p : Policy cfg d)
    (states : Nat → Store) : Prop :=
  ∀ t k, Progress cfg d p (states t) k →
    ∃ u, t < u ∧ Progress cfg d p (states u) (k+1)

theorem fair_progress_reaches_rank (cfg : Config) (d : Digest) (p : Policy cfg d)
    (states : Nat → Store) (fair : ProgressFair cfg d p states)
    (t k : Nat) (h : Progress cfg d p (states t) k) (n : Nat) :
    ∃ u, t ≤ u ∧ Progress cfg d p (states u) (k+n) := by
  induction n generalizing t k with
  | zero => exact ⟨t,Nat.le_refl _,by simpa using h⟩
  | succ n ih =>
    obtain ⟨v,tv,hv⟩ := fair t k h
    obtain ⟨u,vu,hu⟩ := ih v (k+1) hv
    exact ⟨u,by omega,by simpa [Nat.add_assoc,Nat.add_comm,Nat.add_left_comm] using hu⟩

theorem eventual_verified_of_progress_fairness (cfg : Config) (d : Digest) (p : Policy cfg d)
    (states : Nat → Store) (fair : ProgressFair cfg d p states)
    (initial : Progress cfg d p (states 0) 0) : ∃ t, (states t).verified d = true := by
  obtain ⟨t,_,ht⟩ := fair_progress_reaches_rank cfg d p states fair 0 0 initial cfg.steps
  exact ⟨t,progress_at_end_verified cfg d p (states t) (by simpa using ht)⟩

/-- Nonfinal success returns the precise viable carried state that was recorded.
Connecting this result to public traces/logs is a separate availability duty. -/
theorem nonfinal_returns_viable_carry (cfg : Config) (d : Digest) (p : Policy cfg d)
    (s : Store) (i : Nat) (ctx chunk : Bytes) (r : Result)
    (hg : p.good i ctx) (before : i+1 < cfg.steps)
    (hs : step cfg s i ⟨d,ctx⟩ chunk = some r) :
    ∃ out, r.next = some ⟨d,out⟩ ∧ p.good (i+1) out ∧
      r.store.recorded (cfg.key (i+1) ⟨d,out⟩) = true := by
  have advanced := ((step_success_iff cfg s i ⟨d,ctx⟩ chunk r).mp hs).2.2
  obtain ⟨out,he,hf⟩ := (advance_success cfg _ _ _ _ _ r).mp advanced
  have notlast : i+1 ≠ cfg.steps := by omega
  simp only [finish,notlast,↓reduceIte,Option.some.injEq] at hf
  cases hf
  exact ⟨out,rfl,p.closed i ctx hg chunk out he before,record_same _ _⟩

/-- The trace follows the same immutable contract-model execution function. -/
def Execution (cfg : Config) (states : Nat → Store) (calls : Nat → Call) : Prop :=
  ∀ t, states (t+1) = transact cfg (states t) (calls t)

/-- A concrete inclusion/recovery fairness condition. At every unfinished viable
frontier, some later included call successfully advances a viable record at
least that far. The actor can be honest or a stranger. This condition is NOT
proved from mere transaction submission, gas funding, or caller neutrality. -/
def ContinuationFair (cfg : Config) (d : Digest) (p : Policy cfg d)
    (states : Nat → Store) (calls : Nat → Call) : Prop :=
  ∀ t k, Progress cfg d p (states t) k →
    (states t).verified d = true ∨ ∃ u i ctx chunk r,
      t ≤ u ∧ k ≤ i ∧ p.good i ctx ∧
      calls u = Call.step i (some ⟨d,ctx⟩) chunk ∧
      step cfg (states u) i ⟨d,ctx⟩ chunk = some r

theorem execution_verified_persists (cfg : Config) (d : Digest)
    (states : Nat → Store) (calls : Nat → Call) (exec : Execution cfg states calls)
    (t n : Nat) (h : (states t).verified d = true) :
    (states (t+n)).verified d = true := by
  induction n with
  | zero => simpa using h
  | succ n ih =>
    have step := transaction_verified_monotone cfg (states (t+n)) (calls (t+n)) d ih
    rw [←exec (t+n)] at step
    simpa [Nat.add_assoc] using step

theorem continuation_fair_implies_progress_fair (cfg : Config) (d : Digest)
    (p : Policy cfg d) (states : Nat → Store) (calls : Nat → Call)
    (exec : Execution cfg states calls) (fair : ContinuationFair cfg d p states calls) :
    ProgressFair cfg d p states := by
  intro t k h
  rcases fair t k h with verified | ⟨u,i,ctx,chunk,r,tu,ki,hg,hc,hs⟩
  · refine ⟨t+1,by omega,Or.inl ?_⟩
    exact execution_verified_persists cfg d states calls exec t 1 verified
  · have hp := accepted_good_step_progresses cfg d p (states u) i ctx chunk r hg hs
    have stateEq : states (u+1) = r.store := by
      rw [exec u,hc]
      simp [transact,invoke,hs]
    refine ⟨u+1,by omega,?_⟩
    rw [stateEq]
    exact progress_weaken cfg d p r.store (k+1) (i+1) hp (by omega)

theorem eventual_verified_of_continuation_fairness (cfg : Config) (d : Digest)
    (p : Policy cfg d) (states : Nat → Store) (calls : Nat → Call)
    (exec : Execution cfg states calls) (fair : ContinuationFair cfg d p states calls)
    (initial : Progress cfg d p (states 0) 0) :
    ∃ t, ∀ n, (states (t+n)).verified d = true := by
  obtain ⟨t,ht⟩ := eventual_verified_of_progress_fairness cfg d p states
    (continuation_fair_implies_progress_fair cfg d p states calls exec fair) initial
  exact ⟨t,fun n => execution_verified_persists cfg d states calls exec t n ht⟩

/-- A successful begin producing a policy-good state establishes the initial
viable frontier. Goodness of that initial semantic state remains explicit. -/
theorem begin_establishes_progress (cfg : Config) (d : Digest) (p : Policy cfg d)
    (s : Store) (chunk out : Bytes) (good : p.good 0 out)
    (executed : cfg.execute 0 d [] chunk = some out) :
    Progress cfg d p (transact cfg s (.begin d chunk)) 0 := by
  have positive := (p.ready 0 out good).1
  have rec := begin_rerecords cfg s d chunk out positive executed
  exact Or.inr ⟨0,out,Nat.le_refl _,good,rec⟩

end Tacit.SettlementLiveness
