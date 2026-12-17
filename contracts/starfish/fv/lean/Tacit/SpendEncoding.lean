import Tacit.SpendAir

/-!
# Spend public-value decoder

Faithful lane-level transcription of `spend/src/relation.rs:23-63` and
`Statement::public_values` in `spend/src/lib.rs:488-502` at
`d26310b301a38dbaf3d936671218566ec77bcf45`. A Word is its eight big-endian
32-bit lanes, in byte order. Connecting the Rust byte slices/from_be_bytes
primitives to these lanes is an explicit representation boundary.
-/
namespace Tacit.SpendEncoding

abbrev U32 := Fin 4294967296
abbrev U64 := Fin 18446744073709551616
abbrev Word := Fin 8 → U32
abbrev Digest := Tacit.ApplicationHash.Digest

def wordOf (d : Digest) : Word := fun i => ⟨(d i).val, by have h := (d i).isLt; omega⟩

def digestOf (w : Word) : Option Digest :=
  if h : ∀ i, (w i).val < 2130706433 then
    some (fun i => ⟨(w i).val, h i⟩)
  else none

/-- The decoder rejects a noncanonical field lane; no reduction is accepted. -/
theorem digest_rejects_noncanonical (w : Word) (i : Fin 8)
    (h : 2130706433 ≤ (w i).val) : digestOf w = none := by
  unfold digestOf
  apply dif_neg
  intro hc
  have hi := hc i
  omega

/-- Encoding then decoding a canonical digest is an exact round-trip. -/
theorem digest_word_roundtrip (d : Digest) : digestOf (wordOf d) = some d := by
  unfold digestOf
  rw [dif_pos (by intro i; exact (d i).isLt)]
  rfl

/-- Accepted words are exactly their canonical digest's encoded lanes. -/
theorem word_digest_roundtrip (w : Word) (d : Digest) (h : digestOf w = some d) :
    wordOf d = w := by
  unfold digestOf at h
  split at h
  next hc =>
    cases Option.some.inj h
    rfl
  next hn => cases h

/-- The canonical digest encoding is injective before any hash is applied. -/
theorem wordOf_injective (a b : Digest) (h : wordOf a = wordOf b) : a = b := by
  have he := congrArg digestOf h
  rw [digest_word_roundtrip, digest_word_roundtrip] at he
  exact Option.some.inj he

/-- The first 24 bytes are zero exactly when the first six u32 lanes are zero. -/
def zeroPrefix (w : Word) : Prop := ∀ i : Fin 6, w ⟨i.val, by omega⟩ = 0

instance (w : Word) : Decidable (zeroPrefix w) := inferInstanceAs (Decidable (∀ i : Fin 6, w ⟨i.val, by omega⟩ = 0))

def valueOf (w : Word) : Option U64 :=
  if zeroPrefix w then
    some ⟨(w 6).val * 4294967296 + (w 7).val, by
      have h6 := (w 6).isLt
      have h7 := (w 7).isLt
      omega⟩
  else none

def valueWord (v : U64) : Word := fun i =>
  if i.val < 6 then 0 else if i.val = 6 then
    ⟨v.val / 4294967296, by omega⟩
  else ⟨v.val % 4294967296, Nat.mod_lt _ (by decide)⟩

/-- The u64 adapter rejects nonzero high bytes. -/
theorem value_rejects_high_lane (w : Word) (i : Fin 6)
    (h : w ⟨i.val, by omega⟩ ≠ 0) : valueOf w = none := by
  unfold valueOf
  apply if_neg
  intro hz
  exact h (hz i)

/-- Encoding and decoding u64 values is exact, including both boundary values. -/
theorem value_word_roundtrip (v : U64) : valueOf (valueWord v) = some v := by
  have hz : zeroPrefix (valueWord v) := by
    intro i
    simp [valueWord, i.isLt]
  unfold valueOf
  rw [if_pos hz]
  congr 1
  apply Fin.ext
  change v.val / 4294967296 * 4294967296 + v.val % 4294967296 = v.val
  omega

/-- The decoder returns an actual u64, providing the range required by limbsOf. -/
theorem decoded_value_limbs (w : Word) (v : U64) (_h : valueOf w = some v) :
    Tacit.Spend.value (Tacit.Spend.limbsOf v.val) = (v.val : Int) :=
  Tacit.Spend.limbsOf_reconstructs_u64 v.val v.isLt

structure Statement where
  root : Digest
  body : Digest
  asset : U64
  assetRange : 1 ≤ asset.val ∧ asset.val ≤ 4
  nf : Fin 2 → Digest
  output : Fin 2 → Digest
  dep : U64
  exit : U64
  fee : U64

/-- Exactly the ten source words and their order, including the asset filter. -/
def statementOf (words : Fin 10 → Word) : Option Statement := do
  let asset ← valueOf (words 2)
  if h : 1 ≤ asset.val ∧ asset.val ≤ 4 then
    let root ← digestOf (words 0)
    let body ← digestOf (words 1)
    let nf0 ← digestOf (words 3)
    let nf1 ← digestOf (words 4)
    let out0 ← digestOf (words 5)
    let out1 ← digestOf (words 6)
    let dep ← valueOf (words 7)
    let exit ← valueOf (words 8)
    let fee ← valueOf (words 9)
    pure { root := root
           body := body
           asset := asset
           assetRange := h
           nf := fun i => if i.val = 0 then nf0 else nf1
           output := fun i => if i.val = 0 then out0 else out1
           dep := dep
           exit := exit
           fee := fee }
  else none

def intDigest (d : Digest) : Tacit.Spend.Digest := fun i => (d i).val

def Statement.toAir (s : Statement) : Tacit.SpendAir.Public where
  root := intDigest s.root
  body := intDigest s.body
  asset := s.asset.val
  nf := fun i => intDigest (s.nf i)
  output := fun i => intDigest (s.output i)
  dep := Tacit.Spend.limbsOf s.dep.val
  exit := Tacit.Spend.limbsOf s.exit.val
  fee := Tacit.Spend.limbsOf s.fee.val

/-- Every digest cell given to the AIR is canonical by construction from the
real decoder's no-reduction check. -/
theorem decoded_digest_canonical (d : Digest) (i : Fin 8) :
    Tacit.SpendAir.Canonical (intDigest d i) := by
  have hi := (d i).isLt
  dsimp [intDigest, Tacit.SpendAir.Canonical, Tacit.Spend.modulus]
  omega

/-- All public digest canonicality premises used by SpendAir are discharged
for a decoded statement; the body's canonicality does not imply transcript binding. -/
theorem statement_publics_canonical (s : Statement) :
    (∀ j, Tacit.SpendAir.Canonical (s.toAir.root j)) ∧
    (∀ j, Tacit.SpendAir.Canonical (s.toAir.body j)) ∧
    (∀ i j, Tacit.SpendAir.Canonical (s.toAir.nf i j)) ∧
    (∀ i j, Tacit.SpendAir.Canonical (s.toAir.output i j)) := by
  exact ⟨decoded_digest_canonical s.root, decoded_digest_canonical s.body,
    fun i => decoded_digest_canonical (s.nf i),
    fun i => decoded_digest_canonical (s.output i)⟩

/-- The 61 field elements absorbed by the verifier, in source order. -/
def publicValues (s : Statement) : List Int :=
  List.ofFn (intDigest s.root) ++ List.ofFn (intDigest s.body) ++ [(s.asset.val : Int)] ++
  List.ofFn (intDigest (s.nf 0)) ++ List.ofFn (intDigest (s.nf 1)) ++
  List.ofFn (intDigest (s.output 0)) ++ List.ofFn (intDigest (s.output 1)) ++
  List.ofFn (Tacit.SpendAir.publicLimb s.toAir.dep) ++
  List.ofFn (Tacit.SpendAir.publicLimb s.toAir.exit) ++
  List.ofFn (Tacit.SpendAir.publicLimb s.toAir.fee)

theorem public_values_length (s : Statement) : (publicValues s).length = 61 := by
  simp [publicValues]

/-- Combining the decoder and AIR bridges yields conservation in the exact
u64 deposit/exit/fee values read from words 7,8,9. -/
theorem decoded_eval_conserves_value (s : Statement) (t : Tacit.SpendAir.Trace s.toAir) :
    Tacit.Spend.value (Tacit.SpendAir.input0 t) + Tacit.Spend.value (Tacit.SpendAir.input1 t) + (s.dep.val : Int) =
      Tacit.Spend.value (Tacit.SpendAir.output0 t) + Tacit.Spend.value (Tacit.SpendAir.output1 t) +
        (s.exit.val : Int) + (s.fee.val : Int) := by
  have h := Tacit.SpendAir.eval_conserves_value t
  dsimp [Statement.toAir] at h
  rw [Tacit.Spend.limbsOf_reconstructs_u64 s.dep.val s.dep.isLt,
    Tacit.Spend.limbsOf_reconstructs_u64 s.exit.val s.exit.isLt,
    Tacit.Spend.limbsOf_reconstructs_u64 s.fee.val s.fee.isLt] at h
  exact h

end Tacit.SpendEncoding
