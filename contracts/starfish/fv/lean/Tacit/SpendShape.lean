import Std

/-!
# Spend proof shape and the byte-codec boundary

Faithful metadata transcription of `spend/src/shape.rs` at
`8e8dfab21eb04f7b7dfe218ee5feb40ee9987b45` (32-query configuration).
The shape guard only inspects
lengths, option tags, and zero grinding witnesses, so this model erases other
contents while retaining every value the guard reads. The serializer/parser
are not extracted. `SpendByteCodec` supplies `CodecAccounting` for the Lean
full-payload model; the Rust/Serde-to-Lean correspondence remains external.
-/
namespace Tacit.SpendShape

abbrev Base := Fin 2130706433

def mainWidth : Nat := 254
def prepWidth : Nat := 14
def queries : Nat := 32
def extensionDegree : Nat := 5
def quotientChunks : Nat := 8
def degreeBits : Nat := 8
def logLde : Nat := 14

structure Round where
  matrices : Nat
  width : Nat
  points : Nat
  random : Nat
  deriving DecidableEq

def rounds : List Round := [⟨1,10,1,5⟩, ⟨1,259,2,5⟩, ⟨8,10,1,5⟩, ⟨1,14,2,0⟩]
def logArities : List Nat := [3,3,2]
def roundHeights : List Nat := [11,8,6]

/-- Per-round multiproof caps derived from the current source query count. -/
def inputSiblingCaps : List Nat := List.replicate rounds.length (queries*logLde)
def foldSiblingCaps : List Nat := roundHeights.map (fun h => queries*h)
def siblingCaps : List Nat := inputSiblingCaps ++ foldSiblingCaps

theorem current_query_and_sibling_caps :
    queries = 32 ∧ siblingCaps = [448,448,448,448,352,256,192] := by decide

/-- Base-field elements in the fixed accepted-shape contents, including every
extension coordinate, salt, and grinding witness; digest bytes are separate. -/
def fixedFieldElements : Nat :=
  extensionDegree*(2*mainWidth + 2*prepWidth + quotientChunks*extensionDegree +
    extensionDegree + (rounds.map (fun r => r.matrices*r.points*r.random)).sum + 1) +
  queries*((rounds.map (fun r => r.matrices*(r.width+4))).sum +
    (logArities.map (fun a => (2^a-1)*extensionDegree+4)).sum) +
  logArities.length + 3

theorem fixed_field_elements_32_queries : fixedFieldElements = 19319 := by decide

structure InputOpening where
  rowWidths : List (List Nat)
  saltLengths : List (List Nat)
  siblings : Nat
  deriving DecidableEq

structure FoldOpening where
  siblingValueCounts : List Nat
  saltLengths : List (List Nat)
  siblings : Nat
  deriving DecidableEq

structure Proof where
  traceRoots : Nat
  quotientRoots : Nat
  randomRoots : Option Nat
  traceLocal : Nat
  traceNext : Option Nat
  preprocessed : Option (Nat × Option Nat)
  quotientWidths : List Nat
  randomOpened : Option Nat
  randomValues : List (List (List Nat))
  inputs : List InputOpening
  foldRoots : List Nat
  foldPow : List Base
  folds : List FoldOpening
  finalPoly : Nat
  batchPow : Base
  oodPow : Base
  degree : Nat
  deriving DecidableEq

def salts (ls : List (List Nat)) (matrices : Nat) : Prop :=
  ls.length = queries ∧ ∀ q ∈ ls, q.length = matrices ∧ ∀ m ∈ q, m = 4

def opened (p : Proof) : Prop :=
  p.traceLocal = mainWidth ∧ p.traceNext = some mainWidth ∧
  p.preprocessed = some (prepWidth, some prepWidth) ∧
  p.quotientWidths.length = quotientChunks ∧
  (∀ q ∈ p.quotientWidths, q = extensionDegree) ∧ p.randomOpened = some extensionDegree

def randomOK (p : Proof) : Prop :=
  p.randomValues.length = rounds.length ∧
  ∀ pair ∈ p.randomValues.zip rounds,
    pair.1.length = pair.2.matrices ∧
    ∀ m ∈ pair.1, m.length = pair.2.points ∧ ∀ v ∈ m, v = pair.2.random

def inputsOK (p : Proof) : Prop :=
  p.inputs.length = rounds.length ∧
  ∀ pair ∈ p.inputs.zip rounds,
    pair.1.rowWidths.length = queries ∧
    (∀ q ∈ pair.1.rowWidths, q.length = pair.2.matrices ∧ ∀ row ∈ q, row = pair.2.width) ∧
    salts pair.1.saltLengths pair.2.matrices ∧ pair.1.siblings ≤ queries * logLde

def foldsOK (p : Proof) : Prop :=
  p.foldRoots.length = logArities.length ∧ (∀ r ∈ p.foldRoots, r = 1) ∧
  p.foldPow.length = logArities.length ∧ (∀ w ∈ p.foldPow, w = 0) ∧
  p.folds.length = logArities.length ∧
  ∀ pair ∈ p.folds.zip (logArities.zip roundHeights),
    pair.1.siblingValueCounts.length = queries ∧
    (∀ q ∈ pair.1.siblingValueCounts, q = 2 ^ pair.2.1 - 1) ∧
    salts pair.1.saltLengths 1 ∧ pair.1.siblings ≤ queries * pair.2.2

/-- Every branch/loop/option check made by shape::holds, including all zero
PoW witnesses. The query grinding witness is not zeroed by this source guard. -/
def Holds (p : Proof) : Prop :=
  p.traceRoots = 1 ∧ p.quotientRoots = 1 ∧ p.randomRoots = some 1 ∧
  opened p ∧ randomOK p ∧ inputsOK p ∧ foldsOK p ∧
  p.finalPoly = 1 ∧ p.batchPow = 0 ∧ p.oodPow = 0 ∧ p.degree = degreeBits

/-- The pinned shape has four opening rounds and exactly three FRI folds. -/
theorem fixed_round_counts (p : Proof) (h : Holds p) :
    p.randomValues.length = 4 ∧ p.inputs.length = 4 ∧
    p.folds.length = 3 ∧ p.foldRoots.length = 3 ∧ p.foldPow.length = 3 := by
  exact ⟨h.2.2.2.2.1.1, h.2.2.2.2.2.1.1,
    h.2.2.2.2.2.2.1.2.2.2.2.1,
    h.2.2.2.2.2.2.1.1, h.2.2.2.2.2.2.1.2.2.1⟩

/-- The guard pins opened dimensions to the spend AIR and its preprocessing. -/
theorem opened_dimensions (p : Proof) (h : Holds p) :
    p.traceLocal = 254 ∧ p.traceNext = some 254 ∧
    p.preprocessed = some (14, some 14) ∧
    p.quotientWidths.length = 8 ∧ p.randomOpened = some 5 := by
  exact ⟨h.2.2.2.1.1, h.2.2.2.1.2.1, h.2.2.2.1.2.2.1,
    h.2.2.2.1.2.2.2.1, h.2.2.2.1.2.2.2.2.2⟩

/-- Shape acceptance requires the three unground interfaces' exact zero witnesses. -/
theorem unground_witnesses_zero (p : Proof) (h : Holds p) :
    p.batchPow = 0 ∧ p.oodPow = 0 ∧ ∀ w ∈ p.foldPow, w = 0 := by
  exact ⟨h.2.2.2.2.2.2.2.2.1, h.2.2.2.2.2.2.2.2.2.1,
    h.2.2.2.2.2.2.1.2.2.2.1⟩

/-- The degree-bits guard pins the hiding-expanded trace to 256 rows. It does
not itself prove that a valid proof has an underlying 128-row AIR trace. -/
theorem degree_bits_fixed (p : Proof) (h : Holds p) : p.degree = 8 :=
  h.2.2.2.2.2.2.2.2.2.2

/-- Base-128 unsigned varint length, as used by the source helper. -/
def varint (n : Nat) : Nat := if n < 128 then 1 else 1 + varint (n / 128)
termination_by n
decreasing_by
  have hn : 0 < n := by omega
  exact Nat.div_lt_self hn (by decide)

def listBytes (n item : Nat) : Nat := varint n + n * item
def capBytes : Nat := listBytes 1 32

def multiproofBytes (matrices siblings : Nat) : Nat :=
  listBytes queries (listBytes matrices (listBytes 4 4)) + listBytes siblings 32

/-- Exact source encoded_len formula: fixed dimensions plus the seven
multiproof sibling counts. It is meaningful as a canonical size only under Holds. -/
def encodedLen (p : Proof) : Nat :=
  let commitments := capBytes + capBytes + 1 + capBytes
  let opening := listBytes mainWidth 20 + 1 + listBytes mainWidth 20 +
    1 + listBytes prepWidth 20 + 1 + listBytes prepWidth 20 +
    listBytes quotientChunks (listBytes extensionDegree 20) + 1 + listBytes extensionDegree 20
  let random := varint rounds.length +
    (rounds.map (fun r => listBytes r.matrices (listBytes r.points (listBytes r.random 20)))).sum
  let inputs := varint rounds.length +
    ((p.inputs.zip rounds).map (fun pair =>
      listBytes queries (listBytes pair.2.matrices (listBytes pair.2.width 4)) +
      multiproofBytes pair.2.matrices pair.1.siblings)).sum
  let folds := varint logArities.length +
    ((p.folds.zip logArities).map (fun pair =>
      listBytes queries (listBytes (2 ^ pair.2 - 1) 20) +
      multiproofBytes 1 pair.1.siblings)).sum
  let fri := 4 + listBytes logArities.length capBytes + listBytes logArities.length 4 +
    inputs + folds + listBytes 1 20 + 4
  commitments + opening + random + fri + varint degreeBits + 4

/-- Source-shaped metadata used by the deterministic codec probes. Contents
remain arbitrary; these lengths do not imply cryptographic proof validity. -/
def metadataWithSiblings (counts : List Nat) : Proof := {
  traceRoots := 1, quotientRoots := 1, randomRoots := some 1,
  traceLocal := mainWidth, traceNext := some mainWidth,
  preprocessed := some (prepWidth,some prepWidth),
  quotientWidths := List.replicate quotientChunks extensionDegree,
  randomOpened := some extensionDegree,
  randomValues := rounds.map (fun r => List.replicate r.matrices (List.replicate r.points r.random)),
  inputs := ((counts.take 4).zip rounds).map (fun (n,r) => {
    rowWidths := List.replicate queries (List.replicate r.matrices r.width),
    saltLengths := List.replicate queries (List.replicate r.matrices 4), siblings := n }),
  foldRoots := List.replicate 3 1, foldPow := List.replicate 3 0,
  folds := ((counts.drop 4).zip logArities).map (fun (n,a) => {
    siblingValueCounts := List.replicate queries (2^a-1),
    saltLengths := List.replicate queries [4], siblings := n }),
  finalPoly := 1, batchPow := 0, oodPow := 0, degree := degreeBits }

/-- Source read() acceptance AFTER successful postcard decoding, lib.rs:799-805. -/
def ReadAccepts (p : Proof) (byteLength trailingLength : Nat) : Prop :=
  trailingLength = 0 ∧ Holds p ∧ byteLength = encodedLen p

/-- Neither trailing bytes nor incorrect total length can pass the read guard. -/
theorem read_guard (p : Proof) (bytes rest : Nat) (h : ReadAccepts p bytes rest) :
    rest = 0 ∧ bytes = encodedLen p ∧ Holds p := ⟨h.1, h.2.2, h.2.1⟩

/-- Core arithmetic fact: if no component can be shorter than its canonical
representation, equality of total sizes rules out every overlong component. -/
theorem sum_padding_zero (padding : List Nat) (h : padding.sum = 0) :
    ∀ n ∈ padding, n = 0 := by
  induction padding with
  | nil => simp
  | cons x xs ih =>
    simp only [List.sum_cons] at h
    have hx : x = 0 := by omega
    have hs : xs.sum = 0 := by omega
    intro n hn
    rcases List.mem_cons.mp hn with hn | hn
    · simpa [hn] using hx
    · exact ih hs n hn

/-- Exact missing postcard law, expressed as premises instead of an axiom.
For a successfully parsed FULL proof value: all extra bytes arise from
overlong varints; with all padding zero its byte string is that value’s
canonical encoding. `metadata` projects the value to the guard-readable
shape; canonical bytes are NOT determined by shape metadata alone.
The actual Rust/postcard decoder is not proved to satisfy this structure. -/
structure CodecAccounting (Value Payload : Type) where
  metadata : Value → Proof
  length : Payload → Nat
  canonical : Value → Payload
  padding : Value → Payload → List Nat
  decoded : Value → Payload → Prop
  lengthAccounting : ∀ value bytes, decoded value bytes → Holds (metadata value) →
    length bytes = encodedLen (metadata value) + (padding value bytes).sum
  uniqueWithoutPadding : ∀ value bytes, decoded value bytes → Holds (metadata value) →
    (∀ n ∈ padding value bytes, n = 0) → bytes = canonical value

/-- The source's length-and-shape guard implies one encoding of each FULL
proof value WHEN the explicit postcard accounting/uniqueness law has been
established. Distinct proof values may share identical shape metadata. -/
theorem read_unique_encoding {Value Payload : Type} (codec : CodecAccounting Value Payload)
    (value : Value) (bytes : Payload) (hd : codec.decoded value bytes)
    (hr : ReadAccepts (codec.metadata value) (codec.length bytes) 0) :
    bytes = codec.canonical value := by
  have hl := codec.lengthAccounting value bytes hd hr.2.1
  have hs : (codec.padding value bytes).sum = 0 := by have he := hr.2.2; omega
  exact codec.uniqueWithoutPadding value bytes hd hr.2.1 (sum_padding_zero _ hs)

end Tacit.SpendShape
