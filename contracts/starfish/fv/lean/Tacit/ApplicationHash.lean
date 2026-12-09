import Std

/-!
# Application feed-forward hash

The concrete lane construction at Tacit c04d14c19557d446b238364cfff8e128645e3aea,
`spend/src/lib.rs:98-104` and `src/TacitV2Hasher.sol`. The supplied permutation is
one common function. Its identity with the Poseidon2 chip/runtime is a separate
implementation obligation; no ideal-permutation security is asserted here.
-/
namespace Tacit.ApplicationHash

abbrev Cell := Fin 2130706433
abbrev PermState := Fin 16 → Cell
abbrev Digest := Fin 8 → Cell

structure Permutation where
  forward : PermState → PermState
  inverse : PermState → PermState
  leftInverse : ∀ x, inverse (forward x) = x
  rightInverse : ∀ x, forward (inverse x) = x

/-- The exact order of `s[..8]=a; s[8..]=b`. -/
def pack (a b : Digest) : PermState := fun i =>
  if h : i.val < 8 then a ⟨i.val, h⟩ else b ⟨i.val - 8, by omega⟩

/-- First eight output lanes, with the corresponding input lanes added in Fp. -/
def feedForward (p : Permutation) (x : PermState) : Digest :=
  fun i => p.forward x ⟨i.val, by omega⟩ + x ⟨i.val, by omega⟩

/-- Application compression: the definition used by every modeled note hash. -/
def compress (p : Permutation) (a b : Digest) : Digest :=
  feedForward p (pack a b)

theorem pack_left (a b : Digest) (i : Fin 8) :
    pack a b ⟨i.val, by omega⟩ = a i := by
  simp [pack, i.isLt]

theorem pack_right (a b : Digest) (i : Fin 8) :
    pack a b ⟨i.val + 8, by omega⟩ = b i := by
  simp [pack, show ¬ i.val + 8 < 8 by omega]

/-- Equality before permutation determines both input halves. -/
theorem pack_injective (a b c d : Digest) (h : pack a b = pack c d) :
    a = c ∧ b = d := by
  constructor
  · funext i
    have hi := congrFun h ⟨i.val, by omega⟩
    simpa only [pack_left] using hi
  · funext i
    have hi := congrFun h ⟨i.val + 8, by omega⟩
    simpa only [pack_right] using hi

/-- Matches Rust's `from_fn(|j| o[j] + a[j])` for every output lane. -/
theorem compress_lane (p : Permutation) (a b : Digest) (i : Fin 8) :
    compress p a b i = p.forward (pack a b) ⟨i.val, by omega⟩ + a i := by
  simp only [compress, feedForward, pack_left]

/-- Canonical integer semantics of the field addition used by Rust and Solidity. -/
theorem compress_canonical (p : Permutation) (a b : Digest) (i : Fin 8) :
    (compress p a b i).val =
      ((p.forward (pack a b) ⟨i.val, by omega⟩).val + (a i).val) % 2130706433 := by
  rw [compress_lane]
  rfl

def tag (n : Cell) : Digest := fun i => if i.val = 0 then n else 0
def nullifierKey (p : Permutation) (spend : Digest) := compress p spend (tag 3)
def bindHash (p : Permutation) (bind : Digest) := compress p bind (tag 4)
def ownerFrom (p : Permutation) (bind nk : Digest) := compress p bind nk
def ownerOf (p : Permutation) (bind spend : Digest) :=
  ownerFrom p (bindHash p bind) (nullifierKey p spend)
def node (p : Permutation) (left right : Digest) := compress p left right

/-- The note-tree node has the same feed-forward semantics as application hashes. -/
theorem node_lane (p : Permutation) (a b : Digest) (i : Fin 8) :
    node p a b i = p.forward (pack a b) ⟨i.val, by omega⟩ + a i :=
  compress_lane p a b i

end Tacit.ApplicationHash
