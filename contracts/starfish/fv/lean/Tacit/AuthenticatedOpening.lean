import Tacit.MerkleRefinement

/-!
# Deterministic authentication reduction with encountered collision witnesses

Source-directed root calculation at Tacit d26310b301a38dbaf3d936671218566ec77bcf45,
block/src/lib.rs:272-278,325-347 and block/src/nf_tree.rs:103-111.
An accepted opening of the exact height either equals the genuine opening or
exhibits two distinct compression inputs actually used by the claimed and
actual paths, with the same output. Indexed record fields have a separate
explicit record-hash collision alternative. No global injectivity, collision
resistance, random oracle, or computational-security premise is assumed.
The probability/cost of producing these witnesses remains a cryptographic
boundary, as do byte/hash and source-machine semantics.
-/
namespace Tacit.AuthenticatedOpening
open Tacit.NullifierTree Tacit.MerkleRefinement

abbrev Pair := Nat × Nat

def inputPair (node index sibling : Nat) : Pair :=
  if index % 2 = 1 then (sibling, node) else (node, sibling)

def compress (h : Nat → Nat → Nat) (p : Pair) : Nat := h p.1 p.2

/-- Exact ordered compression inputs encountered by the source rootOf loop. -/
def calls (h : Nat → Nat → Nat) : Nat → Nat → List Nat → List Pair
  | _, _, [] => []
  | node, index, sibling :: rest =>
      let p := inputPair node index sibling
      p :: calls h (compress h p) (index / 2) rest

/-- A witness drawn from the two actual path computations, not an assumed
collision elsewhere in the hash's domain. -/
def PathCollision (h : Nat → Nat → Nat) (a b index : Nat) (xs ys : List Nat) : Prop :=
  ∃ p q, p ∈ calls h a index xs ∧ q ∈ calls h b index ys ∧
    p ≠ q ∧ compress h p = compress h q

def RecordCollision (h : Nat → Nat → Nat) (value next actualValue actualNext : Nat) : Prop :=
  (value, next) ≠ (actualValue, actualNext) ∧ h value next = h actualValue actualNext

theorem inputPair_injective (a b index x y : Nat)
    (same : inputPair a index x = inputPair b index y) : a = b ∧ x = y := by
  unfold inputPair at same
  split at same <;> simp only [Prod.mk.injEq] at same <;> constructor <;> omega

theorem rootOf_cons_input (h : Nat → Nat → Nat) (node index sibling : Nat)
    (rest : List Nat) :
    rootOf h node index (sibling :: rest) =
      rootOf h (compress h (inputPair node index sibling)) (index / 2) rest := by
  by_cases parity : index % 2 = 1 <;> simp [rootOf, inputPair, compress, parity]

theorem calls_length (h : Nat → Nat → Nat) (node index : Nat) (siblings : List Nat) :
    (calls h node index siblings).length = siblings.length := by
  induction siblings generalizing node index with
  | nil => rfl
  | cons sibling rest ih => simp [calls, ih]

/-- Equal roots from equal-length paths force exact equality of both opening
inputs, or exhibit a compression collision on the two actual computations. -/
theorem equal_root_openings_or_collision (h : Nat → Nat → Nat)
    (a b index : Nat) (xs ys : List Nat) (lengths : xs.length = ys.length)
    (roots : rootOf h a index xs = rootOf h b index ys) :
    (a = b ∧ xs = ys) ∨ PathCollision h a b index xs ys := by
  induction xs generalizing a b index ys with
  | nil =>
    cases ys with
    | nil => exact Or.inl ⟨roots, rfl⟩
    | cons y ys => simp at lengths
  | cons x xs ih =>
    cases ys with
    | nil => simp at lengths
    | cons y ys =>
      have lengths' : xs.length = ys.length := by simpa using lengths
      rw [rootOf_cons_input, rootOf_cons_input] at roots
      rcases ih (compress h (inputPair a index x)) (compress h (inputPair b index y))
        (index / 2) ys lengths' roots with same | collision
      · by_cases pairs : inputPair a index x = inputPair b index y
        · obtain ⟨ab, xy⟩ := inputPair_injective a b index x y pairs
          exact Or.inl ⟨ab, by rw [xy, same.2]⟩
        · exact Or.inr ⟨inputPair a index x, inputPair b index y,
            by simp [calls], by simp [calls], pairs, same.1⟩
      · obtain ⟨p,q,hp,hq,distinct,output⟩ := collision
        exact Or.inr ⟨p,q,by simp only [calls]; exact List.mem_cons_of_mem _ hp,
          by simp only [calls]; exact List.mem_cons_of_mem _ hq,distinct,output⟩

/-- Authentication at a complete tree's fixed index and exact height. The
right disjunct is a concrete collision witness, not a probabilistic bound. -/
theorem accepted_opening_or_collision {height : Nat} (h : Nat → Nat → Nat)
    (t : Tree height) (i : Fin (2^height)) (claimed : Nat) (siblings : List Nat)
    (length : siblings.length = height)
    (accepted : rootOf h claimed i.val siblings = root h t) :
    (claimed = t.leaf i ∧ siblings = path h t i) ∨
      PathCollision h claimed (t.leaf i) i.val siblings (path h t i) := by
  apply equal_root_openings_or_collision
  · rw [length, path_length]
  · exact accepted.trans (rootOf_genuine_path h t i).symm

/-- A materially false exact-height opening of the committed tree exposes
encountered collision inputs. This is deterministic, for every hash function. -/
theorem false_opening_exposes_collision {height : Nat} (h : Nat → Nat → Nat)
    (t : Tree height) (i : Fin (2^height)) (claimed : Nat) (siblings : List Nat)
    (length : siblings.length = height)
    (accepted : rootOf h claimed i.val siblings = root h t)
    (wrong : ¬ (claimed = t.leaf i ∧ siblings = path h t i)) :
    PathCollision h claimed (t.leaf i) i.val siblings (path h t i) := by
  exact (accepted_opening_or_collision h t i claimed siblings length accepted).resolve_left wrong

/-- A record leaf may authenticate through either the tree compression or its
record hash. Wrong value/next fields produce one of these explicit witnesses. -/
theorem indexed_record_or_collision {height : Nat}
    (h recordHash : Nat → Nat → Nat) (t : Tree height) (i : Fin (2^height))
    (value next actualValue actualNext : Nat) (siblings : List Nat)
    (leaf : t.leaf i = recordHash actualValue actualNext)
    (length : siblings.length = height)
    (accepted : rootOf h (recordHash value next) i.val siblings = root h t) :
    (value = actualValue ∧ next = actualNext ∧ siblings = path h t i) ∨
    RecordCollision recordHash value next actualValue actualNext ∨
    PathCollision h (recordHash value next) (t.leaf i) i.val siblings (path h t i) := by
  rcases accepted_opening_or_collision h t i (recordHash value next) siblings length accepted
    with same | collision
  · by_cases pair : (value,next) = (actualValue,actualNext)
    · have fields := Prod.mk.inj pair
      exact Or.inl ⟨fields.1,fields.2,same.2⟩
    · exact Or.inr (Or.inl ⟨pair,same.1.trans leaf⟩)
  · exact Or.inr (Or.inr collision)

/-- Source nfInsert success establishes the path-length and root checks. Under
an actual record/tree binding, its predecessor is genuine (including path),
or explicit record/path collision inputs are available. -/
theorem nfInsert_predecessor_or_collision (h : Nat → Nat → Nat) (t : Tree 32)
    (records : Records) (binding : RecordBinding h t records)
    (low : Fin (2^32)) (key result : Nat) (w : Witness)
    (index : w.lowIndex = low.val)
    (accepted : nfInsert h (root h t) records.size key w = some result) :
    (w.lowValue = (records.record low.val).value ∧
      w.lowNext = (records.record low.val).next ∧ w.lowPath = path h t low) ∨
    RecordCollision h w.lowValue w.lowNext
      (records.record low.val).value (records.record low.val).next ∨
    PathCollision h (h w.lowValue w.lowNext) (t.leaf low) low.val w.lowPath (path h t low) := by
  have checks := ((nfInsert_success_iff h (root h t) records.size key result w).mp accepted).1
  have occupied : low.val < records.size := by rw [← index]; exact checks.2.2.2.2.1
  apply indexed_record_or_collision h h t low w.lowValue w.lowNext
    (records.record low.val).value (records.record low.val).next w.lowPath
  · exact bound_record_leaf h t records binding low occupied
  · exact checks.2.2.1
  · rw [← index]; exact checks.2.2.2.2.2.1

/-- Funds-relevant consequence: a successful insertion into an ordered bound
record tree is fresh, unless the submitted opening exposes a concrete record
or Merkle compression collision. No OpeningBinds hypothesis is supplied. -/
theorem nfInsert_fresh_or_collision (h : Nat → Nat → Nat) (t : Tree 32)
    (records : Records) (binding : RecordBinding h t records) (ordered : Ordered records)
    (low : Fin (2^32)) (key result : Nat) (w : Witness)
    (index : w.lowIndex = low.val)
    (accepted : nfInsert h (root h t) records.size key w = some result) :
    (key ≠ 0 ∧ ¬ Present records key) ∨
    RecordCollision h w.lowValue w.lowNext
      (records.record low.val).value (records.record low.val).next ∨
    PathCollision h (h w.lowValue w.lowNext) (t.leaf low) low.val w.lowPath (path h t low) := by
  rcases nfInsert_predecessor_or_collision h t records binding low key result w index accepted
    with genuine | collision
  · have checks := ((nfInsert_success_iff h (root h t) records.size key result w).mp accepted).1
    have occupied : low.val < records.size := by rw [← index]; exact checks.2.2.2.2.1
    refine Or.inl ⟨checks.1,between_implies_absent records low.val key occupied ordered ?_⟩
    unfold Between
    rw [← genuine.1, ← genuine.2.1]
    exact ⟨checks.2.2.2.2.2.2.1,checks.2.2.2.2.2.2.2.1⟩
  · exact Or.inr collision

end Tacit.AuthenticatedOpening
