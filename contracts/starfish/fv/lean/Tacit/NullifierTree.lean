import Tacit.Block

/-!
# Indexed nullifier records and the insertion verifier

Faithful hand transcription of the control flow in `block/src/lib.rs:272-278,
325-347`, and the two record writes in `block/src/nf_tree.rs:61-69`, at
d26310b301a38dbaf3d936671218566ec77bcf45. Keys denote the unsigned big-endian
interpretation of the 32-byte arrays; Rust's array comparison has that order.
The SHA-256 compression function is a parameter, not an injective function.
`OpeningBinds` is a *local authenticated-opening premise*, not a global hash
injectivity axiom. The ordered-record preservation proof itself needs no hash.
This does not extract Rust, verify SHA-256, or prove the correspondence between
`NfTree.levels`/`by_value` and the logical record array.
-/
namespace Tacit.NullifierTree

structure Record where
  value : Nat
  next : Nat
  deriving DecidableEq, Repr

structure Records where
  size : Nat
  record : Nat → Record

/-- Index-addressed membership, including the sentinel record with value zero. -/
def Present (t : Records) (key : Nat) : Prop :=
  ∃ i, i < t.size ∧ (t.record i).value = key

/-- `next` is precisely the least larger key, or zero when none exists. -/
def Successor (keys : Nat → Prop) (value next : Nat) : Prop :=
  (next = 0 ∨ value < next) ∧
  (next ≠ 0 → keys next) ∧
  ∀ k, keys k → value < k → next ≠ 0 ∧ next ≤ k

def Ordered (t : Records) : Prop :=
  ∀ i, i < t.size → Successor (Present t) (t.record i).value (t.record i).next

def Unique (t : Records) : Prop :=
  ∀ i j, i < t.size → j < t.size → (t.record i).value = (t.record j).value → i = j

/-- Exact strict predecessor guard in `nf_insert`, lib.rs:338. -/
def Between (low : Record) (v : Nat) : Prop :=
  low.value < v ∧ (low.next = 0 ∨ v < low.next)

/-- An authentic predecessor and its ordered successor prove absence. -/
theorem between_implies_absent (t : Records) (i v : Nat)
    (hi : i < t.size) (ordered : Ordered t) (between : Between (t.record i) v) :
    ¬ Present t v := by
  intro hv
  have hs := (ordered i hi).2.2 v hv between.1
  rcases between.2 with h | h <;> omega

/-- Pointer rewrite followed by append, as in NfTree::insert. -/
def insertRecords (t : Records) (lowIndex v : Nat) : Records where
  size := t.size + 1
  record := fun i =>
    if i = t.size then ⟨v, (t.record lowIndex).next⟩
    else if i = lowIndex then ⟨(t.record lowIndex).value, v⟩
    else t.record i

theorem insert_old_value (t : Records) (lowIndex v i : Nat) (hi : i < t.size) :
    ((insertRecords t lowIndex v).record i).value = (t.record i).value := by
  simp only [insertRecords]
  split
  · omega
  · split <;> simp_all

theorem insert_new_record (t : Records) (lowIndex v : Nat) :
    (insertRecords t lowIndex v).record t.size = ⟨v, (t.record lowIndex).next⟩ := by
  simp [insertRecords]

theorem insert_predecessor_record (t : Records) (lowIndex v : Nat)
    (hi : lowIndex < t.size) :
    (insertRecords t lowIndex v).record lowIndex = ⟨(t.record lowIndex).value, v⟩ := by
  simp [insertRecords, Nat.ne_of_lt hi]

theorem insert_membership (t : Records) (lowIndex v key : Nat) :
    Present (insertRecords t lowIndex v) key ↔ key = v ∨ Present t key := by
  constructor
  · rintro ⟨i, hi, hk⟩
    change i < t.size + 1 at hi
    by_cases he : i = t.size
    · subst i
      rw [insert_new_record] at hk
      exact Or.inl hk.symm
    · right
      have hil : i < t.size := by omega
      exact ⟨i, hil, (insert_old_value t lowIndex v i hil).symm.trans hk⟩
  · rintro (hk | ⟨i, hi, hk⟩)
    · exact ⟨t.size, by simp [insertRecords], by simpa [insertRecords] using hk.symm⟩
    · exact ⟨i, by change i < t.size + 1; omega,
        (insert_old_value t lowIndex v i hi).trans hk⟩

/-- The new index is the only index with the inserted key. -/
theorem insert_unique (t : Records) (lowIndex v : Nat)
    (unique : Unique t) (absent : ¬ Present t v) : Unique (insertRecords t lowIndex v) := by
  intro i j hi hj hv
  change i < t.size + 1 at hi
  change j < t.size + 1 at hj
  by_cases hie : i = t.size
  · by_cases hje : j = t.size
    · omega
    · have hjl : j < t.size := by omega
      subst i
      rw [insert_new_record, insert_old_value t lowIndex v j hjl] at hv
      exact False.elim (absent ⟨j, hjl, hv.symm⟩)
  · have hil : i < t.size := by omega
    by_cases hje : j = t.size
    · subst j
      rw [insert_old_value t lowIndex v i hil, insert_new_record] at hv
      exact False.elim (absent ⟨i, hil, hv⟩)
    · have hjl : j < t.size := by omega
      rw [insert_old_value t lowIndex v i hil, insert_old_value t lowIndex v j hjl] at hv
      exact unique i j hil hjl hv

/-- Both writes preserve every ordered successor, including the old terminal
record case. The proof covers arbitrary finite record counts. -/
theorem insert_ordered (t : Records) (lowIndex v : Nat)
    (hl : lowIndex < t.size) (ordered : Ordered t) (unique : Unique t)
    (between : Between (t.record lowIndex) v) : Ordered (insertRecords t lowIndex v) := by
  have lowPresent : Present t (t.record lowIndex).value := ⟨lowIndex, hl, rfl⟩
  have lowSucc := ordered lowIndex hl
  have subset : ∀ k, Present t k → Present (insertRecords t lowIndex v) k := by
    intro k hk
    exact (insert_membership t lowIndex v k).mpr (Or.inr hk)
  have vPresent : Present (insertRecords t lowIndex v) v :=
    (insert_membership t lowIndex v v).mpr (Or.inl rfl)
  have vNonzero : v ≠ 0 := by have h := between.1; omega
  intro i hi
  change i < t.size + 1 at hi
  by_cases hnew : i = t.size
  · subst i
    rw [insert_new_record]
    dsimp only [Record.value, Record.next]
    refine ⟨between.2, ?_, ?_⟩
    · intro hn
      exact subset _ (lowSucc.2.1 hn)
    · intro k hk hlarge
      rcases (insert_membership t lowIndex v k).mp hk with hk | hk
      · omega
      · exact lowSucc.2.2 k hk (by have h := between.1; omega)
  · have hil : i < t.size := by omega
    by_cases hlow : i = lowIndex
    · subst i
      rw [insert_predecessor_record t lowIndex v hl]
      dsimp only [Record.value, Record.next]
      refine ⟨Or.inr between.1, fun _ => vPresent, ?_⟩
      intro k hk hlarge
      refine ⟨vNonzero, ?_⟩
      rcases (insert_membership t lowIndex v k).mp hk with hk | hk
      · omega
      · have hs := lowSucc.2.2 k hk hlarge
        rcases between.2 with hb | hb <;> omega
    · have same : (insertRecords t lowIndex v).record i = t.record i := by
        simp [insertRecords, hnew, hlow]
      rw [same]
      have oldSucc := ordered i hil
      refine ⟨oldSucc.1, fun hn => subset _ (oldSucc.2.1 hn), ?_⟩
      intro k hk hlarge
      rcases (insert_membership t lowIndex v k).mp hk with hk | hk
      · subst k
        have valueNe : (t.record i).value ≠ (t.record lowIndex).value := by
          intro he
          exact hlow (unique i lowIndex hil hl he)
        by_cases hbefore : (t.record i).value < (t.record lowIndex).value
        · have hs := oldSucc.2.2 _ lowPresent hbefore
          exact ⟨hs.1, by have hb := between.1; omega⟩
        · have hafter : (t.record lowIndex).value < (t.record i).value := by omega
          have hs := lowSucc.2.2 _ ⟨i, hil, rfl⟩ hafter
          rcases between.2 with hb | hb <;> omega
      · exact oldSucc.2.2 k hk hlarge

/-- The logical genesis record agrees with NfTree::default and nf_genesis_root. -/
def genesis : Records := ⟨1, fun _ => ⟨0, 0⟩⟩

theorem genesis_ordered : Ordered genesis := by
  intro i hi
  refine ⟨Or.inl rfl, ?_, ?_⟩
  · simp [genesis]
  · intro k hk hlarge
    obtain ⟨j, hj, hval⟩ := hk
    simp only [genesis] at hval hlarge
    omega

theorem genesis_unique : Unique genesis := by
  intro i j hi hj _
  change i < 1 at hi
  change j < 1 at hj
  omega

/-- SHA-256 tree root calculation in integer index notation; index division by
2 corresponds to moving right one bit. Path order is leaf-to-root. -/
def rootOf (h : Nat → Nat → Nat) : Nat → Nat → List Nat → Nat
  | node, _, [] => node
  | node, index, sibling :: rest =>
      rootOf h (if index % 2 = 1 then h sibling node else h node sibling)
        (index / 2) rest

structure Witness where
  lowValue : Nat
  lowNext : Nat
  lowIndex : Nat
  lowPath : List Nat
  slotPath : List Nat
  deriving DecidableEq, Repr

/-- Boolean-free form of every nf_insert acceptance check, in source order. -/
def Accepted (h : Nat → Nat → Nat) (root size v : Nat) (w : Witness) : Prop :=
  v ≠ 0 ∧ size < 2 ^ 32 ∧
  w.lowPath.length = 32 ∧ w.slotPath.length = 32 ∧
  w.lowIndex < size ∧ rootOf h (h w.lowValue w.lowNext) w.lowIndex w.lowPath = root ∧
  w.lowValue < v ∧ (w.lowNext = 0 ∨ v < w.lowNext) ∧
  rootOf h 0 size w.slotPath = rootOf h (h w.lowValue v) w.lowIndex w.lowPath

instance (h : Nat → Nat → Nat) (root size v : Nat) (w : Witness) :
    Decidable (Accepted h root size v w) := inferInstanceAs (Decidable (_ ∧ _ ∧ _ ∧ _ ∧ _ ∧ _ ∧ _ ∧ _ ∧ _))

/-- Hand-transcribed verifier. Error strings are collapsed to none; every
success/failure condition and the final root expression is retained. -/
def nfInsert (h : Nat → Nat → Nat) (root size v : Nat) (w : Witness) : Option Nat :=
  if Accepted h root size v w then
    some (rootOf h (h v w.lowNext) size w.slotPath)
  else none

theorem nfInsert_success_iff (h : Nat → Nat → Nat) (root size v result : Nat)
    (w : Witness) :
    nfInsert h root size v w = some result ↔
      Accepted h root size v w ∧ result = rootOf h (h v w.lowNext) size w.slotPath := by
  simp only [nfInsert]
  split
  · rename_i ha
    simp [ha, eq_comm]
  · rename_i ha
    simp [ha]

/-- Local cryptographic obligation: this specific opening under this committed
root names the actual occupied record. No collision-free hash is postulated. -/
def OpeningBinds (h : Nat → Nat → Nat) (root : Nat) (t : Records) (w : Witness) : Prop :=
  w.lowIndex < t.size → w.lowPath.length = 32 →
  rootOf h (h w.lowValue w.lowNext) w.lowIndex w.lowPath = root →
  t.record w.lowIndex = ⟨w.lowValue, w.lowNext⟩

theorem nfInsert_authenticates_predecessor (h : Nat → Nat → Nat)
    (root v result : Nat) (t : Records) (w : Witness)
    (accepted : nfInsert h root t.size v w = some result)
    (binding : OpeningBinds h root t w) :
    w.lowIndex < t.size ∧ t.record w.lowIndex = ⟨w.lowValue, w.lowNext⟩ := by
  have ha := ((nfInsert_success_iff h root t.size v result w).mp accepted).1
  exact ⟨ha.2.2.2.2.1, binding ha.2.2.2.2.1 ha.2.2.1 ha.2.2.2.2.2.1⟩

/-- Any accepted insertion is fresh, conditional only on the authenticated
opening and the ordered-record invariant, not on absence as a premise. -/
theorem nfInsert_fresh (h : Nat → Nat → Nat) (root v result : Nat)
    (t : Records) (w : Witness)
    (accepted : nfInsert h root t.size v w = some result)
    (binding : OpeningBinds h root t w) (ordered : Ordered t) :
    v ≠ 0 ∧ ¬ Present t v := by
  have ha := ((nfInsert_success_iff h root t.size v result w).mp accepted).1
  obtain ⟨hi, he⟩ := nfInsert_authenticates_predecessor h root v result t w accepted binding
  refine ⟨ha.1, between_implies_absent t w.lowIndex v hi ordered ?_⟩
  rw [he]
  exact ⟨ha.2.2.2.2.2.2.1, ha.2.2.2.2.2.2.2.1⟩

/-- A duplicate key cannot be accepted under an authentic ordered tree. -/
theorem nfInsert_rejects_present (h : Nat → Nat → Nat) (root v : Nat)
    (t : Records) (w : Witness) (binding : OpeningBinds h root t w)
    (ordered : Ordered t) (present : Present t v) :
    nfInsert h root t.size v w = none := by
  cases he : nfInsert h root t.size v w with
  | none => rfl
  | some result =>
      exact False.elim ((nfInsert_fresh h root v result t w he binding ordered).2 present)

/-- The sentinel is not a spent key. The abstract set contains exactly the
nonzero values of occupied indexed records. -/
def Represents (t : Records) (used : List Nat) : Prop :=
  ∀ k, k ∈ used ↔ k ≠ 0 ∧ Present t k

theorem genesis_represents_empty : Represents genesis [] := by
  intro k
  simp only [List.not_mem_nil, false_iff, not_and]
  intro hk hp
  obtain ⟨i, hi, he⟩ := hp
  simp only [genesis] at he
  exact hk he.symm

/-- Exactly the inserted nonzero key joins the represented spent set. -/
theorem insert_represents_cons (t : Records) (lowIndex v : Nat) (used : List Nat)
    (representation : Represents t used) (nonzero : v ≠ 0) :
    Represents (insertRecords t lowIndex v) (v :: used) := by
  intro k
  rw [List.mem_cons, insert_membership]
  constructor
  · rintro (hk | hk)
    · subst k
      exact ⟨nonzero, Or.inl rfl⟩
    · have ho := (representation k).mp hk
      exact ⟨ho.1, Or.inr ho.2⟩
  · rintro ⟨hk, hv | hp⟩
    · exact Or.inl hv
    · exact Or.inr ((representation k).mpr ⟨hk, hp⟩)

/-- The source verifier's success discharges the guard of round one's abstract
set-backed transition. `representation` only identifies the abstract key set. -/
theorem nfInsert_refines_spendNullifier (h : Nat → Nat → Nat) (root v result : Nat)
    (t : Records) (w : Witness) (used : List Nat)
    (accepted : nfInsert h root t.size v w = some result)
    (binding : OpeningBinds h root t w) (ordered : Ordered t)
    (representation : Represents t used) :
    Block.spendNullifier used v = some (v :: used) := by
  obtain ⟨nonzero, fresh⟩ := nfInsert_fresh h root v result t w accepted binding ordered
  have notUsed : v ∉ used := fun hk => fresh ((representation v).mp hk).2
  simp [Block.spendNullifier, nonzero, notUsed]

/-- The record writes associated with an accepted authenticated insertion
preserve ordering and uniqueness. MerkleRefinement proves the new-root/array
correspondence for genuine paths at both insertion snapshots; deriving those
paths from adversarial accepted openings remains an authentication obligation. -/
theorem nfInsert_preserves_record_invariant (h : Nat → Nat → Nat)
    (root v result : Nat) (t : Records) (w : Witness)
    (accepted : nfInsert h root t.size v w = some result)
    (binding : OpeningBinds h root t w) (ordered : Ordered t) (unique : Unique t) :
    Ordered (insertRecords t w.lowIndex v) ∧ Unique (insertRecords t w.lowIndex v) := by
  have ha := ((nfInsert_success_iff h root t.size v result w).mp accepted).1
  obtain ⟨hi, he⟩ := nfInsert_authenticates_predecessor h root v result t w accepted binding
  have between : Between (t.record w.lowIndex) v := by
    rw [he]
    exact ⟨ha.2.2.2.2.2.2.1, ha.2.2.2.2.2.2.2.1⟩
  exact ⟨insert_ordered t w.lowIndex v hi ordered unique between,
    insert_unique t w.lowIndex v unique (nfInsert_fresh h root v result t w accepted binding ordered).2⟩

/-- The source loop's accepted insertions and its record-array projection.
Each step carries its own authenticated-opening premise at the current root;
this makes the cryptographic boundary explicit throughout the history. -/
inductive VerifiedRun (h : Nat → Nat → Nat) : Records → Nat → List Nat → Records → Nat → Prop
  | nil (t : Records) (root : Nat) : VerifiedRun h t root [] t root
  | cons {t : Records} {root key next : Nat} {w : Witness} {keys : List Nat}
      {final : Records} {finalRoot : Nat}
      (accepted : nfInsert h root t.size key w = some next)
      (binding : OpeningBinds h root t w)
      (tail : VerifiedRun h (insertRecords t w.lowIndex key) next keys final finalRoot) :
      VerifiedRun h t root (key :: keys) final finalRoot

/-- Any finite sequence of authenticated source-style insertions refines
round one's abstract NullifierRun and preserves both indexed invariants. -/
theorem verifiedRun_refines (h : Nat → Nat → Nat) {t final : Records}
    {root finalRoot : Nat} {keys : List Nat}
    (run : VerifiedRun h t root keys final finalRoot) (used : List Nat)
    (representation : Represents t used) (ordered : Ordered t) (unique : Unique t) :
    ∃ finalUsed, Represents final finalUsed ∧ Ordered final ∧ Unique final ∧
      Block.NullifierRun used keys finalUsed := by
  induction run generalizing used with
  | nil t root =>
      exact ⟨used, representation, ordered, unique, Block.NullifierRun.nil used⟩
  | @cons t root key next w keys final finalRoot accepted binding tail ih =>
      have fresh := nfInsert_fresh h root key next t w accepted binding ordered
      have invariants := nfInsert_preserves_record_invariant h root key next t w
        accepted binding ordered unique
      have rep := insert_represents_cons t w.lowIndex key used representation fresh.1
      obtain ⟨finalUsed, finalRep, finalOrd, finalUniq, abstractTail⟩ :=
        ih (key :: used) rep invariants.1 invariants.2
      exact ⟨finalUsed, finalRep, finalOrd, finalUniq,
        Block.NullifierRun.cons
          (nfInsert_refines_spendNullifier h root key next t w used
            accepted binding ordered representation) abstractTail⟩

/-- Once spent, a key remains spent through every authenticated finite
insertion history and is rejected by the abstract transition thereafter. -/
theorem verifiedRun_cannot_respend (h : Nat → Nat → Nat) {t final : Records}
    {root finalRoot : Nat} {keys : List Nat}
    (run : VerifiedRun h t root keys final finalRoot) (used : List Nat)
    (representation : Represents t used) (ordered : Ordered t) (unique : Unique t)
    (key : Nat) (spent : key ∈ used) :
    key ≠ 0 ∧ Present final key := by
  obtain ⟨finalUsed, rep, _, _, abstractRun⟩ :=
    verifiedRun_refines h run used representation ordered unique
  exact (rep key).mp (Block.nullifier_run_keeps_used abstractRun key spent)

end Tacit.NullifierTree
