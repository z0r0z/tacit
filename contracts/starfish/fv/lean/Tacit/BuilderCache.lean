import Tacit.MerkleRefinement

/-!
# NfTree cached levels and by-value index

Source-directed storage/loop model of block/src/nf_tree.rs:12-85 at
Tacit d26310b301a38dbaf3d936671218566ec77bcf45. Cached levels are represented
explicitly, not recomputed by the put operation. The resize/get/set projection
below gives the source's default-empty behavior. Rust Vec and BTreeMap machine
semantics and byte/hash interpretation remain implementation boundaries.
-/
namespace Tacit.BuilderCache
open Tacit.MerkleRefinement
open Tacit.NullifierTree

/-- One source vector, with the values outside its physical length ignored. -/
structure SparseLevel where
  length : Nat
  raw : Nat → Nat

def read (empty : Nat) (s : SparseLevel) (i : Nat) : Nat :=
  if i < s.length then s.raw i else empty

/-- Resize with the depth-specific empty node, then overwrite exactly i. -/
def putLevel (empty : Nat) (s : SparseLevel) (i value : Nat) : SparseLevel where
  length := max s.length (i + 1)
  raw := fun j => if j = i then value else read empty s j

theorem read_outside (empty : Nat) (s : SparseLevel) (i : Nat)
    (outside : s.length ≤ i) : read empty s i = empty := by
  simp [read, Nat.not_lt.mpr outside]

theorem putLevel_length (empty : Nat) (s : SparseLevel) (i value : Nat) :
    (putLevel empty s i value).length = max s.length (i+1) := rfl

/-- Every read after resize/set is exactly a point update, even beyond either
old or new physical length. Filling a gap cannot create a nonempty node. -/
theorem read_putLevel (empty : Nat) (s : SparseLevel) (i value j : Nat) :
    read empty (putLevel empty s i value) j =
      if j = i then value else read empty s j := by
  by_cases eq : j = i
  · subst j
    have hi : i < max s.length (i+1) := by omega
    simp [read, putLevel, hi]
  · by_cases inside : j < max s.length (i+1)
    · simp [read, putLevel, inside, eq]
    · have outside : s.length ≤ j := by omega
      simp [read, putLevel, inside, eq, Nat.not_lt.mpr outside]

/-- A physical level represents every valid node of the corresponding full level. -/
def LevelRep {height : Nat} (empty : Nat) (s : SparseLevel) (t : Tree height) : Prop :=
  ∀ i : Fin (2^height), read empty s i.val = t.leaf i

theorem putLevel_refines_update {height : Nat} (empty : Nat) (s : SparseLevel)
    (t : Tree height) (i : Fin (2^height)) (value : Nat)
    (rep : LevelRep empty s t) :
    LevelRep empty (putLevel empty s i.val value) (update t i value) := by
  intro j
  rw [read_putLevel]
  by_cases he : j = i
  · subst j; simp [update]
  · have hn : j.val ≠ i.val := fun e => he (Fin.ext e)
    simp [update, he, hn, rep j]

/-- All cached levels, from the leaf level through the single root. -/
def Cache : Nat → Type
  | 0 => Tree 0
  | n+1 => Tree (n+1) × Cache n

def leaves : {height : Nat} → Cache height → Tree height
  | 0, c => c
  | _+1, c => c.1

/-- The mathematical representation to which cached arrays are compared. -/
def build (h : Nat → Nat → Nat) : {height : Nat} → Tree height → Cache height
  | 0, t => t
  | _+1, t => (t, build h (parents h t))

def Consistent (h : Nat → Nat → Nat) {height : Nat} (c : Cache height) : Prop :=
  c = build h (leaves c)

def top : {height : Nat} → Cache height → Nat
  | 0, c => c.leaf ⟨0, by decide⟩
  | _+1, c => top c.2

/-- Read each sibling from the existing cached level and divide the index. -/
def cachedPath : {height : Nat} → Cache height → Fin (2^height) → List Nat
  | 0, _, _ => []
  | _+1, c, i => c.1.leaf (siblingIndex i) :: cachedPath c.2 (parentIndex i)

/-- Source put loop: write the current node, read its unchanged sibling,
hash in index-parity order, then write the parent. No level is rebuilt. -/
def put (h : Nat → Nat → Nat) : {height : Nat} →
    Cache height → Fin (2^height) → Nat → Cache height
  | 0, c, i, value => update c i value
  | _+1, c, i, value =>
      (update c.1 i value,
       put h c.2 (parentIndex i)
        (if i.val % 2 = 1 then h (c.1.leaf (siblingIndex i)) value
         else h value (c.1.leaf (siblingIndex i))))

theorem leaves_build {height : Nat} (h : Nat → Nat → Nat) (t : Tree height) :
    leaves (build h t) = t := by cases height <;> rfl

theorem leaves_put {height : Nat} (h : Nat → Nat → Nat) (c : Cache height)
    (i : Fin (2^height)) (value : Nat) :
    leaves (put h c i value) = update (leaves c) i value := by cases height <;> rfl

theorem build_consistent {height : Nat} (h : Nat → Nat → Nat) (t : Tree height) :
    Consistent h (build h t) := by simp [Consistent, leaves_build]

theorem top_build {height : Nat} (h : Nat → Nat → Nat) (t : Tree height) :
    top (build h t) = root h t := by
  induction height with
  | zero => rfl
  | succ n ih => exact ih (parents h t)

theorem cachedPath_build {height : Nat} (h : Nat → Nat → Nat) (t : Tree height)
    (i : Fin (2^height)) : cachedPath (build h t) i = path h t i := by
  induction height with
  | zero => rfl
  | succ n ih => simp only [build, cachedPath, path, ih]

/-- The complete cache produced by the actual ancestor-write algorithm equals
the mathematical levels of the point-updated tree, for arbitrary height. -/
theorem put_build {height : Nat} (h : Nat → Nat → Nat) (t : Tree height)
    (i : Fin (2^height)) (value : Nat) :
    put h (build h t) i value = build h (update t i value) := by
  induction height generalizing value with
  | zero => rfl
  | succ n ih =>
      obtain ⟨j, hi | hi⟩ := index_as_child i
      · subst i
        have hm : (leftIndex j).val % 2 ≠ 1 := by dsimp [leftIndex]; omega
        simp only [build, put, siblingIndex_left, parentIndex_left, if_neg hm,
          parents_update_left]
        rw [ih]
      · subst i
        have hm : (rightIndex j).val % 2 = 1 := by dsimp [rightIndex]; omega
        simp only [build, put, siblingIndex_right, parentIndex_right, if_pos hm,
          parents_update_right]
        rw [ih]

theorem put_preserves_consistency {height : Nat} (h : Nat → Nat → Nat)
    (c : Cache height) (i : Fin (2^height)) (value : Nat) (hc : Consistent h c) :
    Consistent h (put h c i value) := by
  rw [hc, put_build]
  exact build_consistent h _

theorem cachedPath_genuine {height : Nat} (h : Nat → Nat → Nat)
    (c : Cache height) (i : Fin (2^height)) (hc : Consistent h c) :
    cachedPath c i = path h (leaves c) i := by
  rw [hc, cachedPath_build, leaves_build]

theorem put_root {height : Nat} (h : Nat → Nat → Nat)
    (c : Cache height) (i : Fin (2^height)) (value : Nat) (hc : Consistent h c) :
    top (put h c i value) = root h (update (leaves c) i value) := by
  rw [hc, put_build, top_build, leaves_build]

theorem put_root_matches_witness {height : Nat} (h : Nat → Nat → Nat)
    (c : Cache height) (i : Fin (2^height)) (value : Nat) (hc : Consistent h c) :
    top (put h c i value) = rootOf h value i.val (cachedPath c i) := by
  rw [put_root h c i value hc, cachedPath_genuine h c i hc, rootOf_update]

/-- BTreeMap's observable value-to-index lookup. The map binding quantifies
only over occupied records and includes the sentinel value zero. -/
abbrev ByValue := Nat → Option Nat

def IndexBinding (t : Records) (m : ByValue) : Prop :=
  ∀ value i, m value = some i ↔ i < t.size ∧ (t.record i).value = value

def putIndex (m : ByValue) (value i : Nat) : ByValue :=
  fun key => if key = value then some i else m key

theorem putIndex_same (m : ByValue) (value i : Nat) :
    putIndex m value i value = some i := by simp [putIndex]

theorem putIndex_other (m : ByValue) (value i key : Nat) (hne : key ≠ value) :
    putIndex m value i key = m key := by simp [putIndex, hne]

/-- Re-indexing the predecessor without changing its value is an identity. -/
theorem predecessor_index_unchanged (t : Records) (m : ByValue) (low : Nat)
    (bound : low < t.size) (binding : IndexBinding t m) :
    putIndex m (t.record low).value low = m := by
  funext key
  by_cases he : key = (t.record low).value
  · subst key
    have hm := (binding (t.record low).value low).mpr ⟨bound, rfl⟩
    simp [putIndex, hm]
  · simp [putIndex, he]

theorem index_some_iff_present (t : Records) (m : ByValue) (value : Nat)
    (binding : IndexBinding t m) :
    (∃ i, m value = some i) ↔ Present t value := by
  constructor
  · rintro ⟨i, hi⟩
    have hb := (binding value i).mp hi
    exact ⟨i, hb.1, hb.2⟩
  · rintro ⟨i, hi, hv⟩
    exact ⟨i, (binding value i).mpr ⟨hi,hv⟩⟩

theorem index_none_iff_absent (t : Records) (m : ByValue) (value : Nat)
    (binding : IndexBinding t m) : m value = none ↔ ¬ Present t value := by
  have hp := index_some_iff_present t m value binding
  cases hv : m value with
  | none => simp [hv] at hp; simp [hv, hp]
  | some i =>
      have present : Present t value := hp.mp ⟨i, hv⟩
      simp [hv, present]

/-- Both source map writes preserve lookup correctness after fresh insertion. -/
theorem insert_preserves_index (t : Records) (m : ByValue) (low value : Nat)
    (binding : IndexBinding t m) (fresh : ¬ Present t value) :
    IndexBinding (insertRecords t low value) (putIndex m value t.size) := by
  intro key i
  by_cases hk : key = value
  · subst key
    constructor
    · intro h
      have hi : i = t.size := by simpa [putIndex] using h.symm
      subst i
      exact ⟨by simp [insertRecords], by simp [insertRecords]⟩
    · rintro ⟨hi, hv⟩
      by_cases he : i = t.size
      · subst i; simp [putIndex]
      · have old : i < t.size := by change i < t.size+1 at hi; omega
        rw [insert_old_value t low value i old] at hv
        exact False.elim (fresh ⟨i,old,hv⟩)
  · rw [putIndex_other m value t.size key hk, binding]
    constructor
    · rintro ⟨hi,hv⟩
      exact ⟨by change i < t.size+1; omega,
        (insert_old_value t low value i hi).trans hv⟩
    · rintro ⟨hi,hv⟩
      have old : i < t.size := by
        change i < t.size+1 at hi
        by_cases he : i = t.size
        · subst i; rw [insert_new_record] at hv; exact False.elim (hk hv.symm)
        · omega
      exact ⟨old,(insert_old_value t low value i old).symm.trans hv⟩

/-- Observable result of range(..value).next_back(): the largest existing
strict predecessor. Correctness of Rust BTreeMap ordering is an explicit
representation boundary, not a cryptographic assumption. -/
def GreatestBelow (t : Records) (low value : Nat) : Prop :=
  low < t.size ∧ (t.record low).value < value ∧
  ∀ j, j < t.size → (t.record j).value < value →
    (t.record j).value ≤ (t.record low).value

/-- For a fresh key, the map-selected predecessor's ordered successor is past
that key (or is the terminal zero). This derives the verifier's strict guard. -/
theorem greatestBelow_between (t : Records) (low value : Nat)
    (ordered : Ordered t) (fresh : ¬ Present t value)
    (greatest : GreatestBelow t low value) : Between (t.record low) value := by
  refine ⟨greatest.2.1, ?_⟩
  by_cases terminal : (t.record low).next = 0
  · exact Or.inl terminal
  · right
    have hs := ordered low greatest.1
    have nextPresent := hs.2.1 terminal
    obtain ⟨j,hj,hv⟩ := nextPresent
    have higher : (t.record low).value < (t.record low).next := by
      rcases hs.1 with h | h
      · exact False.elim (terminal h)
      · exact h
    by_cases he : (t.record low).next = value
    · exact False.elim (fresh ⟨j,hj,hv.trans he⟩)
    by_cases hb : value < (t.record low).next
    · exact hb
    · have hn : (t.record j).value < value := by rw [hv]; omega
      have hm := greatest.2.2 j hj hn
      rw [hv] at hm
      omega

/-- The map's two writes are precisely the fresh-key index extension. -/
theorem two_map_writes (t : Records) (m : ByValue) (low value : Nat)
    (bound : low < t.size) (binding : IndexBinding t m) :
    putIndex (putIndex m (t.record low).value low) value t.size =
      putIndex m value t.size := by rw [predecessor_index_unchanged t m low bound binding]

theorem top_consistent {height : Nat} (h : Nat → Nat → Nat)
    (c : Cache height) (hc : Consistent h c) : top c = root h (leaves c) := by
  rw [hc, top_build, leaves_build]

/-- The actual builder takes low_path before the predecessor write and
slot_path after it. Each path is read from the corresponding cache. -/
def builderWitness (h : Nat → Nat → Nat) (c : Cache 32) (records : Records)
    (low slot : Fin (2^32)) (value : Nat) : Witness where
  lowValue := (records.record low.val).value
  lowNext := (records.record low.val).next
  lowIndex := low.val
  lowPath := cachedPath c low
  slotPath := cachedPath (put h c low (h (records.record low.val).value value)) slot

def builderInsert (h : Nat → Nat → Nat) (c : Cache 32) (records : Records)
    (low slot : Fin (2^32)) (value : Nat) : Cache 32 :=
  put h (put h c low (h (records.record low.val).value value)) slot
    (h value (records.record low.val).next)

theorem builderInsert_consistent (h : Nat → Nat → Nat) (c : Cache 32)
    (records : Records) (low slot : Fin (2^32)) (value : Nat)
    (hc : Consistent h c) :
    Consistent h (builderInsert h c records low slot value) := by
  apply put_preserves_consistency
  exact put_preserves_consistency h c low _ hc

/-- Cached witness construction and the two ancestor-write loops are accepted
by the actual nfInsert model and return exactly the builder's updated root.
No output root equality or cache consistency is assumed after either write. -/
theorem builder_witness_verifies (h : Nat → Nat → Nat) (c : Cache 32)
    (records : Records) (low slot : Fin (2^32)) (value : Nat)
    (hc : Consistent h c) (binding : RecordBinding h (leaves c) records)
    (slotIndex : slot.val = records.size) (lowBound : low.val < records.size)
    (nonzero : value ≠ 0) (between : Between (records.record low.val) value) :
    nfInsert h (top c) records.size value (builderWitness h c records low slot value) =
      some (top (builderInsert h c records low slot value)) := by
  have lowLeaf : (leaves c).leaf low =
      h (records.record low.val).value (records.record low.val).next := by
    rw [binding.2 low, if_pos lowBound]
  have empty : (leaves c).leaf slot = 0 := by
    rw [binding.2 slot, if_neg (by omega)]
  have midConsistent := put_preserves_consistency h c low
    (h (records.record low.val).value value) hc
  have lowPath : (builderWitness h c records low slot value).lowPath =
      path h (leaves c) low := cachedPath_genuine h c low hc
  have slotPath : (builderWitness h c records low slot value).slotPath =
      path h (update (leaves c) low (h (records.record low.val).value value)) slot := by
    dsimp only [builderWitness]
    rw [cachedPath_genuine h _ slot midConsistent, leaves_put]
  have verified := nfInsert_genuine_paths h (leaves c) low slot value
    (builderWitness h c records low slot value) rfl (by omega)
    lowLeaf empty lowPath slotPath nonzero between
  have finalRoot : top (builderInsert h c records low slot value) =
      root h (twoWrites h (leaves c) low slot
        (records.record low.val).value value (records.record low.val).next) := by
    unfold builderInsert
    rw [put_root h _ slot _ midConsistent, leaves_put]
    rfl
  rw [top_consistent h c hc, ← slotIndex, finalRoot]
  exact verified

/-- The cache and by-value predecessor invariants jointly derive the guard
needed by builder_witness_verifies for any nonzero fresh key. -/
theorem fresh_builder_witness_verifies (h : Nat → Nat → Nat) (c : Cache 32)
    (records : Records) (low slot : Fin (2^32)) (value : Nat)
    (hc : Consistent h c) (binding : RecordBinding h (leaves c) records)
    (slotIndex : slot.val = records.size) (ordered : Ordered records)
    (greatest : GreatestBelow records low.val value)
    (fresh : ¬ Present records value) (nonzero : value ≠ 0) :
    nfInsert h (top c) records.size value (builderWitness h c records low slot value) =
      some (top (builderInsert h c records low slot value)) :=
  builder_witness_verifies h c records low slot value hc binding slotIndex
    greatest.1 nonzero (greatestBelow_between records low.val value ordered fresh greatest)

theorem builderInsert_record_binding (h : Nat → Nat → Nat) (c : Cache 32)
    (records : Records) (low slot : Fin (2^32)) (value : Nat)
    (binding : RecordBinding h (leaves c) records)
    (slotIndex : slot.val = records.size) (lowBound : low.val < records.size) :
    RecordBinding h (leaves (builderInsert h c records low slot value))
      (insertRecords records low.val value) := by
  simp only [builderInsert, leaves_put]
  exact twoWrites_preserves_record_binding h (leaves c) records binding low slot value
    lowBound slotIndex

structure Builder where
  records : Records
  cache : Cache 32
  byValue : ByValue

def WellFormed (h : Nat → Nat → Nat) (b : Builder) : Prop :=
  Consistent h b.cache ∧ RecordBinding h (leaves b.cache) b.records ∧
  IndexBinding b.records b.byValue ∧ Ordered b.records ∧ Unique b.records

/-- The source's predecessor put, then append put, including both map writes. -/
def insert (h : Nat → Nat → Nat) (b : Builder) (low slot : Fin (2^32))
    (value : Nat) : Builder where
  records := insertRecords b.records low.val value
  cache := builderInsert h b.cache b.records low slot value
  byValue := putIndex (putIndex b.byValue (b.records.record low.val).value low.val)
    value b.records.size

/-- Full record/cache/index invariant for the modeled builder is inductive.
Freshness is an honest-builder precondition: source NfTree::insert itself does
not reject duplicates; verifier rejection is a separate established theorem. -/
theorem insert_preserves_wellFormed (h : Nat → Nat → Nat) (b : Builder)
    (low slot : Fin (2^32)) (value : Nat) (wf : WellFormed h b)
    (slotIndex : slot.val = b.records.size)
    (greatest : GreatestBelow b.records low.val value)
    (fresh : ¬ Present b.records value) :
    WellFormed h (insert h b low slot value) := by
  have between := greatestBelow_between b.records low.val value wf.2.2.2.1 fresh greatest
  refine ⟨builderInsert_consistent h b.cache b.records low slot value wf.1,
    builderInsert_record_binding h b.cache b.records low slot value wf.2.1 slotIndex greatest.1,
    ?_, insert_ordered b.records low.val value greatest.1 wf.2.2.2.1 wf.2.2.2.2 between,
    insert_unique b.records low.val value wf.2.2.2.2 fresh⟩
  dsimp only [insert]
  rw [two_map_writes b.records b.byValue low.val value greatest.1 wf.2.2.1]
  exact insert_preserves_index b.records b.byValue low.val value wf.2.2.1 fresh

/-- Source genesis starts from all-empty cached levels and performs put(0,0,0). -/
def emptyTree : Tree 32 := ⟨fun _ => 0⟩
def zeroIndex : Fin (2^32) := ⟨0, by decide⟩

def initial (h : Nat → Nat → Nat) : Builder where
  records := NullifierTree.genesis
  cache := put h (build h emptyTree) zeroIndex (h 0 0)
  byValue := putIndex (fun _ => none) 0 0

theorem initial_wellFormed (h : Nat → Nat → Nat) : WellFormed h (initial h) := by
  refine ⟨put_preserves_consistency h _ zeroIndex _ (build_consistent h emptyTree),
    ?_, ?_, genesis_ordered, genesis_unique⟩
  · constructor
    · change 1 ≤ 2^32; decide
    · intro i
      simp only [initial, leaves_put, leaves_build, update, NullifierTree.genesis]
      by_cases he : i = zeroIndex
      · subst i; simp [zeroIndex]
      · have hn : i.val ≠ 0 := fun e => he (Fin.ext e)
        have hi : ¬ i.val < 1 := by omega
        simp [he, hi, emptyTree]
  · intro value i
    change (if value = 0 then some 0 else none) = some i ↔ i < 1 ∧ 0 = value
    by_cases hi : i = 0
    · subst i
      by_cases hz : value = 0 <;> simp [hz, Eq.comm]
    · have hi0 : 0 ≠ i := Ne.symm hi
      have hlt : ¬ i < 1 := by omega
      by_cases hz : value = 0 <;> simp [hz, hi0, hlt]

inductive Run (h : Nat → Nat → Nat) : Builder → List Nat → Builder → Prop
  | nil (b) : Run h b [] b
  | cons {b middle final : Builder} {value : Nat} {rest : List Nat}
      (low slot : Fin (2^32))
      (slotIndex : slot.val = b.records.size)
      (greatest : GreatestBelow b.records low.val value)
      (fresh : ¬ Present b.records value)
      (step : middle = insert h b low slot value)
      (tail : Run h middle rest final) : Run h b (value::rest) final

/-- No fixed history-length bound is used for cache/index/ordering preservation. -/
theorem run_preserves_wellFormed (h : Nat → Nat → Nat) {b final : Builder}
    {values : List Nat} (run : Run h b values final) (wf : WellFormed h b) :
    WellFormed h final := by
  induction run with
  | nil _ => exact wf
  | cons low slot slotIndex greatest fresh step tail ih =>
      apply ih
      rw [step]
      exact insert_preserves_wellFormed h _ low slot _ wf slotIndex greatest fresh

/-- Any fresh builder history from the actual sentinel genesis has valid cached
paths, exact by-value lookups, ordered successors and unique records. -/
theorem reachable_wellFormed (h : Nat → Nat → Nat) {final : Builder}
    {values : List Nat} (run : Run h (initial h) values final) :
    WellFormed h final := run_preserves_wellFormed h run (initial_wellFormed h)

end Tacit.BuilderCache
