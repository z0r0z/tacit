import Tacit.ByteCodec

/-!
# Full accepted-shape spend wire accounting

This explicit wire schema follows Proof/OpenedValuesRepr/FriProof field order,
Postcard sequence lengths and option tags, and fixed Monty31/extension/hash
widths. Full fixed-width payload bytes are retained. The old abstract
CodecAccounting length/uniqueness laws are derived for this wire model.
Connecting Rust Serde's actual decoded Proof to this schema remains a source
semantic obligation, not an assumption that bytes already equal their encoding.
-/
namespace Tacit.SpendByteCodec
open Tacit.ByteCodec
open Tacit.SpendShape

inductive Item where
  | raw (width : Nat)
  | count (value : Nat)
  | tag (byte : Byte)
  deriving Repr, DecidableEq

abbrev Layout := List Item

def itemLen : Item → Nat
  | .raw width => width
  | .count n => varint n
  | .tag _ => 1

def layoutLen (xs : Layout) : Nat := (xs.map itemLen).sum

inductive Fits : Item → Atom → Prop
  | raw {bytes : Bytes} {width : Nat} (size : bytes.length = width) :
      Fits (.raw width) (.fixed bytes)
  | count (n : Nat) : Fits (.count n) (.unsigned n)
  | tag (b : Byte) : Fits (.tag b) (.fixed [b])

inductive FitAll : Layout → List Atom → Prop
  | nil : FitAll [] []
  | cons {i : Item} {a : Atom} {is : Layout} {as : List Atom}
      (head : Fits i a) (tail : FitAll is as) : FitAll (i::is) (a::as)

def repeatLayout : Nat → Layout → Layout
  | 0, _ => []
  | n+1, xs => xs ++ repeatLayout n xs

def vector (n : Nat) (item : Layout) : Layout := [.count n] ++ repeatLayout n item

def rawVector (n size : Nat) : Layout := [.count n,.raw (n*size)]

def joined (xs : List Layout) : Layout := xs.flatten

theorem layoutLen_append (xs ys : Layout) :
    layoutLen (xs++ys) = layoutLen xs + layoutLen ys := by
  induction xs with
  | nil => simp [layoutLen]
  | cons x xs ih =>
      change itemLen x + layoutLen (xs++ys) = (itemLen x + layoutLen xs) + layoutLen ys
      rw [ih,Nat.add_assoc]

theorem layoutLen_repeat (n : Nat) (xs : Layout) :
    layoutLen (repeatLayout n xs) = n * layoutLen xs := by
  induction n with
  | zero => simp [repeatLayout,layoutLen]
  | succ n ih => simp [repeatLayout,layoutLen_append,ih,Nat.succ_mul,Nat.add_comm]

theorem layoutLen_vector (n : Nat) (xs : Layout) :
    layoutLen (vector n xs) = varint n + n*layoutLen xs := by
  rw [vector,layoutLen_append,layoutLen_repeat]
  simp [layoutLen,itemLen]

theorem layoutLen_rawVector (n size : Nat) :
    layoutLen (rawVector n size) = listBytes n size := by
  simp [rawVector,layoutLen,itemLen,listBytes]

theorem layoutLen_joined (xs : List Layout) :
    layoutLen (joined xs) = (xs.map layoutLen).sum := by
  induction xs with
  | nil => simp [joined,layoutLen]
  | cons x xs ih => simpa [joined,layoutLen_append] using congrArg (Nat.add (layoutLen x)) ih

theorem fits_length {i : Item} {a : Atom} (h : Fits i a) :
    (atomBytes a).length = itemLen i := by
  cases h with
  | raw size => exact size
  | count n => exact encodeVar_length n
  | tag b => rfl

theorem payload_length {layout : Layout} {atoms : List Atom}
    (fit : FitAll layout atoms) : (encode atoms).length = layoutLen layout := by
  induction fit with
  | nil => rfl
  | @cons i a is as head tail ih =>
      simp only [encode,List.flatMap_cons,List.length_append]
      rw [fits_length head]
      change itemLen i + (encode as).length = itemLen i + layoutLen is
      rw [ih]

def capLayout : Layout := rawVector 1 32

def commitmentsLayout : Layout := capLayout ++ capLayout ++ [.tag 1] ++ capLayout

def openedLayout : Layout :=
  rawVector mainWidth 20 ++ [.tag 1] ++ rawVector mainWidth 20 ++
  [.tag 1] ++ rawVector prepWidth 20 ++ [.tag 1] ++ rawVector prepWidth 20 ++
  vector quotientChunks (rawVector extensionDegree 20) ++ [.tag 1] ++ rawVector extensionDegree 20

def randomLayout : Layout := [.count rounds.length] ++ joined
  (rounds.map (fun r => vector r.matrices (vector r.points (rawVector r.random 20))))

def multiproofLayout (matrices siblings : Nat) : Layout :=
  vector queries (vector matrices (rawVector 4 4)) ++ rawVector siblings 32

def inputsLayout (p : Proof) : Layout := [.count rounds.length] ++ joined
  ((p.inputs.zip rounds).map (fun pair =>
    vector queries (vector pair.2.matrices (rawVector pair.2.width 4)) ++
      multiproofLayout pair.2.matrices pair.1.siblings))

def foldsLayout (p : Proof) : Layout := [.count logArities.length] ++ joined
  ((p.folds.zip logArities).map (fun pair =>
    vector queries (rawVector (2^pair.2-1) 20) ++ multiproofLayout 1 pair.1.siblings))

def friLayout (p : Proof) : Layout := [.raw 4] ++
  vector logArities.length capLayout ++ rawVector logArities.length 4 ++
  inputsLayout p ++ foldsLayout p ++ rawVector 1 20 ++ [.raw 4]

def spendLayout (p : Proof) : Layout :=
  commitmentsLayout ++ openedLayout ++ randomLayout ++ friLayout p ++
    [.count degreeBits,.raw 4]

theorem multiproof_layout_length (matrices siblings : Nat) :
    layoutLen (multiproofLayout matrices siblings) = multiproofBytes matrices siblings := by
  simp only [multiproofLayout,layoutLen_append,layoutLen_vector,layoutLen_rawVector,
    multiproofBytes,listBytes]

theorem spend_layout_length (p : Proof) : layoutLen (spendLayout p) = encodedLen p := by
  simp only [spendLayout,commitmentsLayout,openedLayout,randomLayout,friLayout,
    inputsLayout,foldsLayout,layoutLen_append,layoutLen_vector,layoutLen_rawVector,
    layoutLen_joined,multiproof_layout_length,List.map_map,Function.comp_def]
  simp only [layoutLen,List.map_cons,List.map_nil,List.sum_cons,List.sum_nil,itemLen,
    capLayout,rawVector,encodedLen,capBytes,listBytes]
  simp only [Nat.add_zero,Nat.add_assoc]

/-- Full payload atoms are constrained by the exact accepted-shape wire layout.
`Fits` fixes values of length prefixes and option tags and the width of each
content block. It does not discard the contents of those blocks. -/
structure WireProof where
  metadata : Proof
  atoms : List Atom
  fits : FitAll (spendLayout metadata) atoms

def canonical (p : WireProof) : Bytes := encode p.atoms

theorem canonical_size (p : WireProof) : (canonical p).length = encodedLen p.metadata := by
  exact (payload_length p.fits).trans (spend_layout_length p.metadata)

/-- The previous abstract accounting interface is instantiated. Its two hard
laws come from the concrete unsigned parser and full payload composition;
no uniqueness or padding law is supplied as a parameter. -/
def codec : CodecAccounting WireProof Bytes where
  metadata := WireProof.metadata
  length := List.length
  canonical := canonical
  padding := fun p bytes => [bytes.length-(canonical p).length]
  decoded := fun p bytes => Parsed p.atoms bytes
  lengthAccounting := by
    intro p bytes parsed _
    have accounting := parsed_length_accounting parsed
    change bytes.length = (canonical p).length +
      (bytes.length-(canonical p).length) at accounting
    simpa only [List.sum_cons,List.sum_nil,Nat.add_zero,canonical_size] using
      accounting
  uniqueWithoutPadding := by
    intro p bytes parsed _ zero
    have hz := zero (bytes.length-(canonical p).length) (by simp)
    apply parsed_unique_of_length parsed
    have hmin := parsed_minimum parsed
    change (canonical p).length ≤ bytes.length at hmin
    change bytes.length = (canonical p).length
    omega

/-- Complete source-style shape/length/no-tail acceptance implies the unique
canonical encoding of the FULL wire value, with no CodecAccounting premise. -/
theorem accepted_wire_unique (p : WireProof) (bytes : Bytes)
    (parsed : Parsed p.atoms bytes)
    (accepted : ReadAccepts p.metadata bytes.length 0) : bytes = canonical p :=
  read_unique_encoding codec p bytes parsed accepted

theorem canonical_wire_parses (p : WireProof) : Parsed p.atoms (canonical p) :=
  canonical_parses p.atoms

theorem canonical_wire_accepted (p : WireProof) (shape : Holds p.metadata) :
    ReadAccepts p.metadata (canonical p).length 0 :=
  ⟨rfl,shape,canonical_size p⟩

/-- After an actual decoder separates its prefix and suffix, the no-tail guard
forces the entire supplied byte string to be the canonical representation. -/
theorem accepted_slice_unique (p : WireProof) (bytes consumed rest : Bytes)
    (decomposition : bytes = consumed++rest) (parsed : Parsed p.atoms consumed)
    (accepted : ReadAccepts p.metadata bytes.length rest.length) :
    rest = [] ∧ bytes = canonical p := by
  have empty : rest = [] := List.length_eq_zero_iff.mp accepted.1
  subst rest
  simp only [List.append_nil] at decomposition
  subst bytes
  exact ⟨rfl,accepted_wire_unique p consumed parsed accepted⟩

theorem extra_bytes_rejected (p : Proof) (length rest : Nat) (nonempty : 0 < rest) :
    ¬ ReadAccepts p length rest := by
  intro h
  have := h.1
  omega

/-- The same decoded full wire value cannot pass at two different byte strings. -/
theorem accepted_wire_injective (p : WireProof) (a b : Bytes)
    (pa : Parsed p.atoms a) (pb : Parsed p.atoms b)
    (ha : ReadAccepts p.metadata a.length 0) (hb : ReadAccepts p.metadata b.length 0) : a = b := by
  rw [accepted_wire_unique p a pa ha,accepted_wire_unique p b pb hb]

end Tacit.SpendByteCodec
