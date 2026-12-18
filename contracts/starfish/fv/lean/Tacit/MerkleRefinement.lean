import Tacit.NullifierTree

/-!
# N3: complete Merkle trees, genuine paths, and the two insertion writes

A height-indexed full binary tree is represented by all `2^height` leaves.
Parents hash adjacent even/odd children recursively. This matches
`block/src/lib.rs:272-278` and `nf_tree.rs:36-57` at
d26310b301a38dbaf3d936671218566ec77bcf45. Hashes remain arbitrary natural
numbers and compression is an arbitrary function: these are deterministic
Merkle-algorithm facts, not collision-resistance claims.

The final verifier theorem assumes genuine leaf/path openings at the original
and predecessor-updated snapshots. It derives the returned root after both
writes; no updated-root equality is an input. Deriving genuine paths from a
root equality supplied by an untrusted proof remains a cryptographic boundary.
-/
namespace Tacit.MerkleRefinement

open Tacit.NullifierTree

/-- Every leaf of a complete depth-height binary tree, including empty slots. -/
structure Tree (height : Nat) where
  leaf : Fin (2 ^ height) → Nat

def leftIndex {height : Nat} (i : Fin (2 ^ height)) : Fin (2 ^ (height + 1)) :=
  ⟨2 * i.val, by have hi := i.isLt; rw [Nat.pow_succ]; omega⟩

def rightIndex {height : Nat} (i : Fin (2 ^ height)) : Fin (2 ^ (height + 1)) :=
  ⟨2 * i.val + 1, by have hi := i.isLt; rw [Nat.pow_succ]; omega⟩

def parentIndex {height : Nat} (i : Fin (2 ^ (height + 1))) : Fin (2 ^ height) :=
  ⟨i.val / 2, by have hi := i.isLt; have hp := Nat.pow_succ 2 height; omega⟩

def siblingIndex {height : Nat} (i : Fin (2 ^ (height + 1))) : Fin (2 ^ (height + 1)) :=
  ⟨if i.val % 2 = 1 then i.val - 1 else i.val + 1, by
    have hi := i.isLt
    have hp := Nat.pow_succ 2 height
    split <;> omega⟩

theorem tree_ext {height : Nat} (a b : Tree height)
    (h : ∀ i, a.leaf i = b.leaf i) : a = b := by
  cases a with
  | mk a => cases b with
    | mk b => congr; funext i; exact h i

theorem leftIndex_injective {height : Nat} (i j : Fin (2 ^ height)) :
    leftIndex i = leftIndex j ↔ i = j := by
  constructor
  · intro h
    have hv := congrArg Fin.val h
    apply Fin.ext
    dsimp [leftIndex] at hv
    omega
  · exact congrArg leftIndex

theorem rightIndex_injective {height : Nat} (i j : Fin (2 ^ height)) :
    rightIndex i = rightIndex j ↔ i = j := by
  constructor
  · intro h
    have hv := congrArg Fin.val h
    apply Fin.ext
    dsimp [rightIndex] at hv
    omega
  · exact congrArg rightIndex

theorem leftIndex_ne_rightIndex {height : Nat} (i j : Fin (2 ^ height)) :
    leftIndex i ≠ rightIndex j := by
  intro h
  have hv := congrArg Fin.val h
  dsimp [leftIndex, rightIndex] at hv
  omega

theorem parentIndex_left {height : Nat} (i : Fin (2 ^ height)) :
    parentIndex (leftIndex i) = i := by
  apply Fin.ext
  dsimp [parentIndex, leftIndex]
  omega

theorem parentIndex_right {height : Nat} (i : Fin (2 ^ height)) :
    parentIndex (rightIndex i) = i := by
  apply Fin.ext
  dsimp [parentIndex, rightIndex]
  omega

theorem siblingIndex_left {height : Nat} (i : Fin (2 ^ height)) :
    siblingIndex (leftIndex i) = rightIndex i := by
  apply Fin.ext
  simp only [siblingIndex, leftIndex, rightIndex]
  split <;> omega

theorem siblingIndex_right {height : Nat} (i : Fin (2 ^ height)) :
    siblingIndex (rightIndex i) = leftIndex i := by
  apply Fin.ext
  simp only [siblingIndex, leftIndex, rightIndex]
  split <;> omega

/-- Every valid leaf index is exactly one even or odd child index. -/
theorem index_as_child {height : Nat} (i : Fin (2 ^ (height + 1))) :
    ∃ j : Fin (2 ^ height), i = leftIndex j ∨ i = rightIndex j := by
  refine ⟨parentIndex i, ?_⟩
  by_cases h : i.val % 2 = 0
  · left
    apply Fin.ext
    dsimp [leftIndex, parentIndex]
    omega
  · right
    apply Fin.ext
    dsimp [rightIndex, parentIndex]
    omega

/-- One full adjacent-pair hashing layer. -/
def parents {height : Nat} (h : Nat → Nat → Nat) (t : Tree (height + 1)) : Tree height :=
  ⟨fun i => h (t.leaf (leftIndex i)) (t.leaf (rightIndex i))⟩

def root (h : Nat → Nat → Nat) : {height : Nat} → Tree height → Nat
  | 0, t => t.leaf ⟨0, by decide⟩
  | height + 1, t => root h (parents h t)

/-- Genuine leaf-to-root sibling path in exactly nf_root_of's order. -/
def path (h : Nat → Nat → Nat) : {height : Nat} →
    (t : Tree height) → Fin (2 ^ height) → List Nat
  | 0, _, _ => []
  | _height + 1, t, i => t.leaf (siblingIndex i) :: path h (parents h t) (parentIndex i)

/-- Changing one leaf keeps every other leaf unchanged. -/
def update {height : Nat} (t : Tree height) (i : Fin (2 ^ height)) (value : Nat) : Tree height :=
  ⟨fun j => if j = i then value else t.leaf j⟩

theorem update_same {height : Nat} (t : Tree height) (i : Fin (2 ^ height)) (value : Nat) :
    (update t i value).leaf i = value := by simp [update]

theorem update_other {height : Nat} (t : Tree height) (i j : Fin (2 ^ height))
    (value : Nat) (hne : j ≠ i) : (update t i value).leaf j = t.leaf j := by
  simp [update, hne]

theorem update_identity {height : Nat} (t : Tree height) (i : Fin (2 ^ height)) :
    update t i (t.leaf i) = t := by
  apply tree_ext
  intro j
  by_cases he : j = i <;> simp [update, he]

/-- Replacing an even child changes exactly one parent, keeping its sibling. -/
theorem parents_update_left {height : Nat} (h : Nat → Nat → Nat)
    (t : Tree (height + 1)) (i : Fin (2 ^ height)) (value : Nat) :
    parents h (update t (leftIndex i) value) =
      update (parents h t) i (h value (t.leaf (rightIndex i))) := by
  apply tree_ext
  intro j
  have hright : rightIndex j ≠ leftIndex i := Ne.symm (leftIndex_ne_rightIndex i j)
  by_cases he : j = i
  · subst j
    simp [parents, update, hright]
  · have hleft : leftIndex j ≠ leftIndex i := fun hh => he ((leftIndex_injective j i).mp hh)
    simp [parents, update, hright, hleft, he]

/-- Replacing an odd child changes exactly one parent, keeping its sibling. -/
theorem parents_update_right {height : Nat} (h : Nat → Nat → Nat)
    (t : Tree (height + 1)) (i : Fin (2 ^ height)) (value : Nat) :
    parents h (update t (rightIndex i) value) =
      update (parents h t) i (h (t.leaf (leftIndex i)) value) := by
  apply tree_ext
  intro j
  have hleft := leftIndex_ne_rightIndex j i
  by_cases he : j = i
  · subst j
    simp [parents, update, hleft]
  · have hright : rightIndex j ≠ rightIndex i := fun hh => he ((rightIndex_injective j i).mp hh)
    simp [parents, update, hright, hleft, he]

theorem path_length {height : Nat} (h : Nat → Nat → Nat)
    (t : Tree height) (i : Fin (2 ^ height)) : (path h t i).length = height := by
  induction height with
  | zero => rfl
  | succ n ih => simp [path, ih]

/-- The source rootOf calculation using the old genuine siblings yields the
root of the tree with this leaf replaced, for every height and compression. -/
theorem rootOf_update {height : Nat} (h : Nat → Nat → Nat)
    (t : Tree height) (i : Fin (2 ^ height)) (value : Nat) :
    rootOf h value i.val (path h t i) = root h (update t i value) := by
  induction height generalizing value with
  | zero =>
      have hi : i = ⟨0, by decide⟩ := Fin.ext (by have := i.isLt; simp at this; omega)
      subst i
      simp [rootOf, path, root, update]
  | succ n ih =>
      obtain ⟨j, hi | hi⟩ := index_as_child i
      · subst i
        have hm : (leftIndex j).val % 2 ≠ 1 := by dsimp [leftIndex]; omega
        have hd : (leftIndex j).val / 2 = j.val := by dsimp [leftIndex]; omega
        simp only [path, siblingIndex_left, parentIndex_left, rootOf, if_neg hm, hd,
          root, parents_update_left]
        exact ih (parents h t) j (h value (t.leaf (rightIndex j)))
      · subst i
        have hm : (rightIndex j).val % 2 = 1 := by dsimp [rightIndex]; omega
        have hd : (rightIndex j).val / 2 = j.val := by dsimp [rightIndex]; omega
        simp only [path, siblingIndex_right, parentIndex_right, rootOf, if_pos hm, hd,
          root, parents_update_right]
        exact ih (parents h t) j (h (t.leaf (leftIndex j)) value)

/-- A genuine opening reconstructs the original root without any hash premise. -/
theorem rootOf_genuine_path {height : Nat} (h : Nat → Nat → Nat)
    (t : Tree height) (i : Fin (2 ^ height)) :
    rootOf h (t.leaf i) i.val (path h t i) = root h t := by
  rw [rootOf_update, update_identity]

/-- The exact two hashes written by nf_insert: predecessor first, append second. -/
def twoWrites {height : Nat} (h : Nat → Nat → Nat) (t : Tree height)
    (low slot : Fin (2 ^ height)) (lowValue key lowNext : Nat) : Tree height :=
  update (update t low (h lowValue key)) slot (h key lowNext)

/-- Original and post-predecessor genuine sibling paths suffice to derive
all root checks and the final updated root of nf_insert. The empty append slot
is assumed only in the original tree; it stays empty because low < slot. -/
theorem nfInsert_genuine_paths (h : Nat → Nat → Nat) (t : Tree 32)
    (low slot : Fin (2 ^ 32)) (key : Nat) (w : Witness)
    (lowIndex : w.lowIndex = low.val) (before : low.val < slot.val)
    (lowLeaf : t.leaf low = h w.lowValue w.lowNext) (empty : t.leaf slot = 0)
    (lowPath : w.lowPath = path h t low)
    (slotPath : w.slotPath = path h (update t low (h w.lowValue key)) slot)
    (nonzero : key ≠ 0)
    (between : w.lowValue < key ∧ (w.lowNext = 0 ∨ key < w.lowNext)) :
    nfInsert h (root h t) slot.val key w =
      some (root h (twoWrites h t low slot w.lowValue key w.lowNext)) := by
  have distinct : slot ≠ low := by
    intro he
    have hv := congrArg Fin.val he
    omega
  have pointedEmpty : (update t low (h w.lowValue key)).leaf slot = 0 := by
    rw [update_other t low slot _ distinct]
    exact empty
  have originalRoot : rootOf h (h w.lowValue w.lowNext) w.lowIndex w.lowPath = root h t := by
    rw [lowIndex, lowPath, ← lowLeaf]
    exact rootOf_genuine_path h t low
  have pointedRoot : rootOf h (h w.lowValue key) w.lowIndex w.lowPath =
      root h (update t low (h w.lowValue key)) := by
    rw [lowIndex, lowPath]
    exact rootOf_update h t low _
  have emptyRoot : rootOf h 0 slot.val w.slotPath =
      root h (update t low (h w.lowValue key)) := by
    rw [slotPath, ← pointedEmpty]
    exact rootOf_genuine_path h _ slot
  have finalRoot : rootOf h (h key w.lowNext) slot.val w.slotPath =
      root h (twoWrites h t low slot w.lowValue key w.lowNext) := by
    rw [slotPath]
    exact rootOf_update h _ slot _
  apply (nfInsert_success_iff h (root h t) slot.val key _ w).mpr
  refine ⟨?_, finalRoot.symm⟩
  exact ⟨nonzero, slot.isLt, by rw [lowPath]; exact path_length h t low,
    by rw [slotPath]; exact path_length h _ slot,
    by omega, originalRoot, between.1, between.2, emptyRoot.trans pointedRoot.symm⟩

/-- Array/tree representation: occupied leaves hash their full record;
every unoccupied leaf is the literal zero digest. -/
def RecordBinding {height : Nat} (h : Nat → Nat → Nat) (t : Tree height)
    (records : Records) : Prop :=
  records.size ≤ 2 ^ height ∧
  ∀ i, t.leaf i = if i.val < records.size then
    h (records.record i.val).value (records.record i.val).next else 0

theorem bound_record_leaf {height : Nat} (h : Nat → Nat → Nat) (t : Tree height)
    (records : Records) (binding : RecordBinding h t records)
    (i : Fin (2 ^ height)) (occupied : i.val < records.size) :
    t.leaf i = h (records.record i.val).value (records.record i.val).next := by
  simpa only [if_pos occupied] using binding.2 i

theorem bound_empty_leaf {height : Nat} (h : Nat → Nat → Nat) (t : Tree height)
    (records : Records) (binding : RecordBinding h t records)
    (i : Fin (2 ^ height)) (empty : records.size ≤ i.val) : t.leaf i = 0 := by
  simpa only [if_neg (by omega : ¬ i.val < records.size)] using binding.2 i

/-- Deterministic two-write Merkle update agrees at every leaf with the
indexed-record insertion. This also proves all unwritten leaves unchanged. -/
theorem twoWrites_preserves_record_binding {height : Nat} (h : Nat → Nat → Nat)
    (t : Tree height) (records : Records) (binding : RecordBinding h t records)
    (low slot : Fin (2 ^ height)) (key : Nat)
    (before : low.val < records.size) (nextSlot : slot.val = records.size) :
    RecordBinding h
      (twoWrites h t low slot (records.record low.val).value key (records.record low.val).next)
      (insertRecords records low.val key) := by
  have capacity : records.size < 2 ^ height := by rw [← nextSlot]; exact slot.isLt
  refine ⟨by change records.size + 1 ≤ 2 ^ height; omega, ?_⟩
  intro i
  by_cases atSlot : i = slot
  · subst i
    simp [RecordBinding, twoWrites, update, insertRecords, nextSlot]
  · have valNotSlot : i.val ≠ records.size := by
      intro he
      apply atSlot
      apply Fin.ext
      omega
    by_cases atLow : i = low
    · subst i
      simp [twoWrites, update, atSlot, insertRecords, valNotSlot,
        show low.val < records.size + 1 by omega]
    · have valNotLow : i.val ≠ low.val := fun he => atLow (Fin.ext he)
      have oldLeaf := binding.2 i
      by_cases occupied : i.val < records.size
      · have newOccupied : i.val < records.size + 1 := by omega
        simpa [twoWrites, update, atSlot, atLow, insertRecords,
          valNotSlot, valNotLow, occupied, newOccupied] using oldLeaf
      · have notNew : ¬ i.val < records.size + 1 := by omega
        simpa [twoWrites, update, atSlot, atLow, insertRecords,
          valNotSlot, valNotLow, occupied, notNew] using oldLeaf

/-- Full concrete bridge for one insertion: bound indexed records and genuine
paths derive the returned Merkle root and the updated array/tree binding.
The predecessor equality is a genuine-record opening, not a root-update premise. -/
theorem nfInsert_record_root (h : Nat → Nat → Nat) (t : Tree 32)
    (records : Records) (binding : RecordBinding h t records)
    (low slot : Fin (2 ^ 32)) (key : Nat) (w : Witness)
    (lowIndex : w.lowIndex = low.val) (before : low.val < records.size)
    (nextSlot : slot.val = records.size)
    (lowRecord : records.record low.val = ⟨w.lowValue, w.lowNext⟩)
    (lowPath : w.lowPath = path h t low)
    (slotPath : w.slotPath = path h (update t low (h w.lowValue key)) slot)
    (nonzero : key ≠ 0)
    (between : w.lowValue < key ∧ (w.lowNext = 0 ∨ key < w.lowNext)) :
    nfInsert h (root h t) records.size key w =
      some (root h (twoWrites h t low slot w.lowValue key w.lowNext)) ∧
    RecordBinding h (twoWrites h t low slot w.lowValue key w.lowNext)
      (insertRecords records w.lowIndex key) := by
  have lowLeaf := bound_record_leaf h t records binding low before
  rw [lowRecord] at lowLeaf
  have empty := bound_empty_leaf h t records binding slot (by omega)
  have verifier := nfInsert_genuine_paths h t low slot key w lowIndex (by omega)
    lowLeaf empty lowPath slotPath nonzero between
  have treeBinding := twoWrites_preserves_record_binding h t records binding low slot key before nextSlot
  rw [lowRecord] at treeBinding
  exact ⟨by simpa only [nextSlot] using verifier,
    by simpa only [lowIndex] using treeBinding⟩

/-- Combined one-step refinement: genuine two-snapshot openings yield the
source root, the updated complete-tree/indexed-record correspondence, preserved
ordered uniqueness, and exactly the abstract spent-key insertion. Freshness is
derived from the predecessor guard and invariant; it is not assumed. -/
theorem genuine_insert_refines_abstract (h : Nat → Nat → Nat) (t : Tree 32)
    (records : Records) (binding : RecordBinding h t records)
    (low slot : Fin (2 ^ 32)) (key : Nat) (w : Witness) (used : List Nat)
    (lowIndex : w.lowIndex = low.val) (before : low.val < records.size)
    (nextSlot : slot.val = records.size)
    (lowRecord : records.record low.val = ⟨w.lowValue, w.lowNext⟩)
    (lowPath : w.lowPath = path h t low)
    (slotPath : w.slotPath = path h (update t low (h w.lowValue key)) slot)
    (nonzero : key ≠ 0)
    (between : w.lowValue < key ∧ (w.lowNext = 0 ∨ key < w.lowNext))
    (ordered : Ordered records) (unique : Unique records)
    (representation : Represents records used) :
    nfInsert h (root h t) records.size key w =
      some (root h (twoWrites h t low slot w.lowValue key w.lowNext)) ∧
    RecordBinding h (twoWrites h t low slot w.lowValue key w.lowNext)
      (insertRecords records w.lowIndex key) ∧
    Ordered (insertRecords records w.lowIndex key) ∧
    Unique (insertRecords records w.lowIndex key) ∧
    Represents (insertRecords records w.lowIndex key) (key :: used) ∧
    Tacit.Block.spendNullifier used key = some (key :: used) := by
  obtain ⟨accepted, treeBinding⟩ := nfInsert_record_root h t records binding
    low slot key w lowIndex before nextSlot lowRecord lowPath slotPath nonzero between
  have opening : OpeningBinds h (root h t) records w := by
    intro _ _ _
    simpa only [lowIndex] using lowRecord
  have invariants := nfInsert_preserves_record_invariant h (root h t) key _ records w
    accepted opening ordered unique
  exact ⟨accepted, treeBinding, invariants.1, invariants.2,
    insert_represents_cons records w.lowIndex key used representation nonzero,
    nfInsert_refines_spendNullifier h (root h t) key _ records w used
      accepted opening ordered representation⟩

end Tacit.MerkleRefinement
