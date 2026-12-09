import Tacit.SpendByteCodec

/-!
# Executable accepted-shape wire parser

`readLayout` reads actual bytes, constructs the full payload atoms, checks every
declared list length and option tag against the source-directed shape, and
returns any unconsumed suffix. Successful decoding itself supplies `FitAll`
and `Parsed`; the canonicality theorem does not ask for a preselected payload.

This parser checks the expected shape while reading. Rust Serde first builds
the proof and `shape::holds` runs afterward. Equality of successful results
needs a source refinement; their allocation/failure behavior is not equated.
-/
namespace Tacit.SpendByteParser
open Tacit.ByteCodec
open Tacit.SpendByteCodec
open Tacit.SpendShape

def readItem (fuel limit : Nat) (item : Item) (bytes : Bytes) : Option (Atom × Bytes) :=
  match item with
  | .raw width =>
      if width ≤ bytes.length then some (.fixed (bytes.take width),bytes.drop width)
      else none
  | .count expected => do
      let (value,rest) ← readUnsigned fuel limit bytes
      if value = expected then some (.unsigned value,rest) else none
  | .tag expected =>
      match bytes with
      | [] => none
      | actual::rest =>
          if actual = expected then some (.fixed [actual],rest) else none

def readLayout (fuel limit : Nat) : Layout → Bytes → Option (List Atom × Bytes)
  | [], bytes => some ([],bytes)
  | item::items, bytes => do
      let (atom,rest) ← readItem fuel limit item bytes
      let (atoms,tail) ← readLayout fuel limit items rest
      pure (atom::atoms,tail)

def ItemBound (fuel limit : Nat) : Item → Prop
  | .count n => varint n ≤ fuel ∧ n < limit
  | _ => True

def LayoutBound (fuel limit : Nat) (layout : Layout) : Prop :=
  ∀ item ∈ layout, ItemBound fuel limit item

theorem readItem_sound {fuel limit : Nat} {item : Item} {bytes rest : Bytes} {atom : Atom}
    (run : readItem fuel limit item bytes = some (atom,rest)) :
    Fits item atom ∧ ∃ consumed, AtomRead atom consumed ∧ bytes = consumed++rest := by
  cases item with
  | raw width =>
      simp only [readItem] at run
      split at run
      next room =>
        cases Option.some.inj run
        exact ⟨.raw (by simp [List.length_take,Nat.min_eq_left room]),bytes.take width,
          .fixed _,(List.take_append_drop width bytes).symm⟩
      next short => cases run
  | count expected =>
      unfold readItem at run
      cases decoded : readUnsigned fuel limit bytes with
      | none => simp [decoded] at run
      | some value =>
          rcases value with ⟨n,tail⟩
          simp only [decoded] at run
          change (if n = expected then some (Atom.unsigned n,tail) else none) =
            some (atom,rest) at run
          split at run
          next eq =>
            cases Option.some.inj run
            subst n
            rcases (readUnsigned_sound decoded).2 with ⟨consumed,hvar,decomposition,_⟩
            exact ⟨.count _,consumed,.unsigned hvar,decomposition⟩
          next ne => cases run
  | tag expected =>
      cases bytes with
      | nil => simp [readItem] at run
      | cons actual tail =>
          simp only [readItem] at run
          split at run
          next eq =>
            cases Option.some.inj run
            subst actual
            exact ⟨.tag _,[expected],.fixed _,rfl⟩
          next ne => cases run

theorem readLayout_sound {fuel limit : Nat} {layout : Layout} {bytes rest : Bytes}
    {atoms : List Atom} (run : readLayout fuel limit layout bytes = some (atoms,rest)) :
    FitAll layout atoms ∧ ∃ consumed, Parsed atoms consumed ∧ bytes = consumed++rest := by
  induction layout generalizing bytes atoms rest with
  | nil =>
      simp [readLayout] at run
      rcases run with ⟨rfl,rfl⟩
      exact ⟨.nil,[],.nil,rfl⟩
  | cons item items ih =>
      unfold readLayout at run
      cases first : readItem fuel limit item bytes with
      | none => simp [first] at run
      | some firstValue =>
          rcases firstValue with ⟨atom,tail⟩
          cases after : readLayout fuel limit items tail with
          | none => simp [first,after] at run
          | some afterValue =>
              rcases afterValue with ⟨more,suffix⟩
              simp [first,after] at run
              rcases run with ⟨rfl,rfl⟩
              rcases readItem_sound first with ⟨fitHead,head,parsedHead,headDecomp⟩
              rcases ih after with ⟨fitTail,chunk,parsedTail,tailDecomp⟩
              exact ⟨.cons fitHead fitTail,head++chunk,.cons parsedHead parsedTail,
                by rw [headDecomp,tailDecomp,List.append_assoc]⟩

theorem readItem_roundtrip {fuel limit : Nat} {item : Item} {atom : Atom}
    (fit : Fits item atom) (bound : ItemBound fuel limit item) (suffix : Bytes) :
    readItem fuel limit item (atomBytes atom++suffix) = some (atom,suffix) := by
  cases fit with
  | @raw bytes width length =>
      subst width
      simp [readItem,atomBytes,List.take_left,List.drop_left]
  | count n =>
      have scan := scanVar_roundtrip n fuel suffix bound.1
      simp [readItem,atomBytes,readUnsigned,scan,bound.2]
  | tag b => simp [readItem,atomBytes]

/-- Every full canonical payload roundtrips, including its arbitrary suffix,
when each declared count fits the chosen source integer width. -/
theorem readLayout_roundtrip {fuel limit : Nat} {layout : Layout} {atoms : List Atom}
    (fit : FitAll layout atoms) (bound : LayoutBound fuel limit layout) (suffix : Bytes) :
    readLayout fuel limit layout (encode atoms++suffix) = some (atoms,suffix) := by
  induction fit with
  | nil => rfl
  | @cons item atom items atoms head tail ih =>
      have headBound := bound item (by simp)
      have tailBound : LayoutBound fuel limit items :=
        fun i hi => bound i (List.mem_cons_of_mem item hi)
      have first := readItem_roundtrip head headBound (encode atoms++suffix)
      have after := ih tailBound
      change readLayout fuel limit (item::items) ((atomBytes atom++encode atoms)++suffix) =
        some (atom::atoms,suffix)
      rw [List.append_assoc]
      simp [readLayout,first,after]

/-- At one declared layout, no two distinct full payloads have equal canonical
bytes. This is encoder injectivity, including every retained content byte. -/
theorem encode_injective_for_layout {fuel limit : Nat} {layout : Layout}
    {left right : List Atom} (leftFit : FitAll layout left) (rightFit : FitAll layout right)
    (bound : LayoutBound fuel limit layout) (equal : encode left = encode right) : left = right := by
  have first := readLayout_roundtrip leftFit bound []
  have second := readLayout_roundtrip rightFit bound []
  simp only [List.append_nil] at first second
  rw [equal] at first
  exact congrArg Prod.fst (Option.some.inj (first.symm.trans second))

/-- The operational parser constructs the full value. Acceptance of the
source-style guard forces no tail and exact canonical bytes of that result;
there is no externally supplied Parsed or byte-equality premise. -/
theorem accepted_parser_canonical {fuel limit : Nat} (metadata : Proof)
    {bytes rest : Bytes} {atoms : List Atom}
    (run : readLayout fuel limit (spendLayout metadata) bytes = some (atoms,rest))
    (accepted : ReadAccepts metadata bytes.length rest.length) :
    rest = [] ∧ bytes = encode atoms ∧ FitAll (spendLayout metadata) atoms := by
  rcases readLayout_sound run with ⟨fit,consumed,parsed,decomposition⟩
  let value : WireProof := ⟨metadata,atoms,fit⟩
  have unique := accepted_slice_unique value bytes consumed rest decomposition parsed accepted
  exact ⟨unique.1,unique.2,fit⟩

theorem raw_truncation_rejected (fuel limit width : Nat) (bytes : Bytes)
    (short : bytes.length < width) : readItem fuel limit (.raw width) bytes = none := by
  simp [readItem,show ¬width ≤ bytes.length by omega]

theorem tag_mismatch_rejected (fuel limit : Nat) (expected actual : Byte) (rest : Bytes)
    (wrong : actual ≠ expected) :
    readItem fuel limit (.tag expected) (actual::rest) = none := by
  simp [readItem,wrong]

theorem count_mismatch_rejected (fuel limit expected actual : Nat) (bytes rest : Bytes)
    (decoded : readUnsigned fuel limit bytes = some (actual,rest))
    (wrong : actual ≠ expected) : readItem fuel limit (.count expected) bytes = none := by
  simp [readItem,decoded,wrong]

end Tacit.SpendByteParser
