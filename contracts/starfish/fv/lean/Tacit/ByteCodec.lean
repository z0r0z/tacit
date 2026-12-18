import Tacit.SpendShape
import Tacit.Statement

/-!
# Source-directed Postcard byte accounting

The parser model below admits overlong unsigned base-128 encodings just as
Postcard does. Minimality and uniqueness are proved, then lifted through every
sequence of fixed-width payloads and variable integers. These are concrete
bytes, not merely length metadata. A separate shape layout supplies the
canonical length. Rust/Serde execution correspondence remains explicit.
-/
namespace Tacit.ByteCodec

abbrev Byte := Tacit.Statement.Byte
abbrev Bytes := List Byte

def encodeVar (n : Nat) : Bytes :=
  if h : n < 128 then [⟨n, by omega⟩]
  else ⟨n % 128 + 128, by have := Nat.mod_lt n (by decide : 0 < 128); omega⟩ ::
    encodeVar (n / 128)
termination_by n
decreasing_by
  have : 0 < n := by omega
  exact Nat.div_lt_self this (by decide)

/-- A consumed unsigned-varint prefix. Nonminimal leading continuation groups
are deliberately permitted. Overflow is a separate machine-width gate. -/
inductive Varint : Bytes → Nat → Prop
  | last (b : Byte) (low : b.val < 128) : Varint [b] b.val
  | more (b : Byte) (high : 128 ≤ b.val) {tail : Bytes} {n : Nat}
      (next : Varint tail n) : Varint (b :: tail) (b.val - 128 + 128*n)

theorem varint_nonempty {bs : Bytes} {n : Nat} (h : Varint bs n) : 0 < bs.length := by
  cases h <;> simp

theorem encodeVar_length (n : Nat) : (encodeVar n).length = Tacit.SpendShape.varint n := by
  induction n using Nat.strongRecOn with
  | ind n ih =>
      by_cases small : n < 128
      · rw [encodeVar,dif_pos small,Tacit.SpendShape.varint,if_pos small]
        rfl
      · have lower : n / 128 < n := Nat.div_lt_self (by omega) (by decide)
        rw [encodeVar,dif_neg small,Tacit.SpendShape.varint,if_neg small]
        simp only [List.length_cons,ih _ lower]
        omega

theorem encodeVar_decodes (n : Nat) : Varint (encodeVar n) n := by
  induction n using Nat.strongRecOn with
  | ind n ih =>
      by_cases small : n < 128
      · rw [encodeVar,dif_pos small]
        exact Varint.last (⟨n,by omega⟩ : Byte) small
      · have lower : n / 128 < n := Nat.div_lt_self (by omega) (by decide)
        have tail := ih _ lower
        have step := Varint.more
          (⟨n % 128 + 128, by have := Nat.mod_lt n (by decide : 0 < 128); omega⟩ : Byte)
          (by simp) tail
        have val : n % 128 + 128 - 128 + 128*(n/128) = n := by omega
        rw [encodeVar,dif_neg small]
        simpa only [val] using step

/-- No decoded integer has fewer bytes than its canonical encoding. Equality
of lengths forces equality of every byte, even though overlong forms parse. -/
theorem varint_minimum_unique {bs : Bytes} {n : Nat} (h : Varint bs n) :
    (encodeVar n).length ≤ bs.length ∧
    ((encodeVar n).length = bs.length → bs = encodeVar n) := by
  induction h with
  | last b low =>
      have be : (⟨b.val, by omega⟩ : Byte) = b := rfl
      rw [encodeVar, dif_pos low]
      simp [be]
  | @more b high tail n next ih =>
      have hb := b.isLt
      have hn := varint_nonempty next
      by_cases zero : n = 0
      · subst n
        have low : b.val - 128 + 128*0 < 128 := by omega
        have enc : encodeVar (b.val-128+128*0) = [⟨b.val-128+128*0,by omega⟩] := by
          rw [encodeVar,dif_pos low]
        rw [enc]
        simp only [List.length_singleton,List.length_cons,List.length_nil]
        constructor
        · omega
        · intro he; omega
      · have notSmall : ¬ b.val - 128 + 128*n < 128 := by omega
        have div : (b.val - 128 + 128*n)/128 = n := by omega
        have rem : (b.val - 128 + 128*n)%128 = b.val - 128 := by omega
        have first : (⟨(b.val - 128 + 128*n)%128+128,
            by have := Nat.mod_lt (b.val-128+128*n) (by decide : 0<128);omega⟩ : Byte) = b := by
          apply Fin.ext; simp only [rem]; omega
        have enc : encodeVar (b.val - 128 + 128*n) = b :: encodeVar n := by
          rw [encodeVar, dif_neg notSmall, div, first]
        rw [enc]
        simp only [List.length_cons]
        constructor
        · omega
        · intro eqLen
          have eqTail : (encodeVar n).length = tail.length := by omega
          rw [ih.2 eqTail]

theorem varint_minimum {bs : Bytes} {n : Nat} (h : Varint bs n) :
    Tacit.SpendShape.varint n ≤ bs.length := by
  rw [← encodeVar_length]
  exact (varint_minimum_unique h).1

theorem varint_canonical_of_length {bs : Bytes} {n : Nat} (h : Varint bs n)
    (length : bs.length = Tacit.SpendShape.varint n) : bs = encodeVar n := by
  exact (varint_minimum_unique h).2 (by rw [encodeVar_length,length])

structure Scan where
  value : Nat
  consumed : Bytes
  rest : Bytes
  deriving Repr, DecidableEq

/-- The low-seven-bit / continuation loop, bounded by an explicit fuel. The
subsequent width check models the overflow restriction separately. -/
def scanVar : Nat → Bytes → Option Scan
  | 0, _ => none
  | _+1, [] => none
  | fuel+1, b::bs =>
      if b.val < 128 then some ⟨b.val,[b],bs⟩
      else do
        let s ← scanVar fuel bs
        pure ⟨b.val-128+128*s.value,b::s.consumed,s.rest⟩

theorem scanVar_sound {fuel : Nat} {bytes : Bytes} {s : Scan}
    (accepted : scanVar fuel bytes = some s) :
    Varint s.consumed s.value ∧ bytes = s.consumed ++ s.rest ∧
      s.consumed.length ≤ fuel := by
  induction fuel generalizing bytes s with
  | zero => simp [scanVar] at accepted
  | succ fuel ih =>
      cases bytes with
      | nil => simp [scanVar] at accepted
      | cons b bs =>
          by_cases low : b.val < 128
          · simp [scanVar, low] at accepted
            subst s
            exact ⟨Varint.last b low,rfl,by simp⟩
          · cases ht : scanVar fuel bs with
            | none => simp [scanVar, low, ht] at accepted
            | some t =>
                simp [scanVar, low, ht] at accepted
                subst s
                have h := ih ht
                exact ⟨Varint.more b (by omega) h.1,
                  by simpa using congrArg (List.cons b) h.2.1,
                  by simpa using Nat.succ_le_succ h.2.2⟩

/-- A successfully described varint is read exactly, preserving any suffix.
This proves the operational decoder accepts every canonical serialization as
well as the explicitly modeled nonminimal variants within its fuel bound. -/
theorem scanVar_complete {chunk : Bytes} {n fuel : Nat} (h : Varint chunk n)
    (room : chunk.length ≤ fuel) (suffix : Bytes) :
    scanVar fuel (chunk++suffix) = some ⟨n,chunk,suffix⟩ := by
  induction h generalizing fuel with
  | last b low =>
      cases fuel with
      | zero => simp at room
      | succ fuel => simp [scanVar,low]
  | @more b high tail n next ih =>
      cases fuel with
      | zero => simp at room
      | succ fuel =>
          have left : tail.length ≤ fuel := by simpa using room
          have step := ih left
          simp [scanVar,show ¬ b.val < 128 by omega,step]

theorem scanVar_roundtrip (n fuel : Nat) (suffix : Bytes)
    (room : Tacit.SpendShape.varint n ≤ fuel) :
    scanVar fuel (encodeVar n++suffix) = some ⟨n,encodeVar n,suffix⟩ :=
  scanVar_complete (encodeVar_decodes n) (by rw [encodeVar_length]; exact room) suffix

/-- A truncated prefix containing no terminal byte never decodes. -/
theorem unterminated_rejected (fuel : Nat) (bytes : Bytes)
    (high : ∀ b ∈ bytes, 128 ≤ b.val) : scanVar fuel bytes = none := by
  induction fuel generalizing bytes with
  | zero => rfl
  | succ fuel ih =>
      cases bytes with
      | nil => rfl
      | cons b bs =>
          have hb := high b (by simp)
          have tail := ih bs (fun x hx => high x (List.mem_cons_of_mem b hx))
          simp [scanVar,show ¬ b.val < 128 by omega,tail]

def readUnsigned (fuel limit : Nat) (bytes : Bytes) : Option (Nat × Bytes) := do
  let s ← scanVar fuel bytes
  if s.value < limit then some (s.value,s.rest) else none

theorem readUnsigned_sound {fuel limit : Nat} {bytes rest : Bytes} {n : Nat}
    (accepted : readUnsigned fuel limit bytes = some (n,rest)) :
    n < limit ∧ ∃ consumed, Varint consumed n ∧ bytes = consumed ++ rest ∧
      consumed.length ≤ fuel := by
  unfold readUnsigned at accepted
  cases hs : scanVar fuel bytes with
  | none => simp [hs] at accepted
  | some s =>
      simp only [hs] at accepted
      change (if s.value < limit then some (s.value,s.rest) else none) = some (n,rest) at accepted
      split at accepted
      next bound =>
        cases Option.some.inj accepted
        exact ⟨bound,s.consumed,(scanVar_sound hs).1,(scanVar_sound hs).2⟩
      next bad => cases accepted

theorem scan_empty_rejected (fuel : Nat) : scanVar fuel [] = none := by
  cases fuel <;> rfl

theorem scan_no_fuel_rejected (bs : Bytes) : scanVar 0 bs = none := rfl

theorem read_overflow_rejected (fuel limit : Nat) (bytes : Bytes) (s : Scan)
    (scan : scanVar fuel bytes = some s) (overflow : limit ≤ s.value) :
    readUnsigned fuel limit bytes = none := by simp [readUnsigned,scan,show ¬s.value<limit by omega]

/-- Fixed atom bytes retain every content bit. Length prefixes and degree_bits
are unsigned atoms; struct/tuple concatenation is ordinary list concatenation. -/
inductive Atom where
  | fixed (bytes : Bytes)
  | unsigned (value : Nat)
  deriving Repr, DecidableEq

def atomBytes : Atom → Bytes
  | .fixed bs => bs
  | .unsigned n => encodeVar n

def encode (atoms : List Atom) : Bytes := atoms.flatMap atomBytes

inductive AtomRead : Atom → Bytes → Prop
  | fixed (bs : Bytes) : AtomRead (.fixed bs) bs
  | unsigned {bs : Bytes} {n : Nat} (h : Varint bs n) : AtomRead (.unsigned n) bs

inductive Parsed : List Atom → Bytes → Prop
  | nil : Parsed [] []
  | cons {a : Atom} {atoms : List Atom} {chunk rest : Bytes}
      (head : AtomRead a chunk) (tail : Parsed atoms rest) :
      Parsed (a::atoms) (chunk++rest)

theorem atom_minimum_unique {a : Atom} {bytes : Bytes} (h : AtomRead a bytes) :
    (atomBytes a).length ≤ bytes.length ∧
    ((atomBytes a).length = bytes.length → bytes = atomBytes a) := by
  cases h with
  | fixed bs => exact ⟨Nat.le_refl _,fun _ => rfl⟩
  | unsigned h => exact varint_minimum_unique h

theorem parsed_minimum {atoms : List Atom} {bytes : Bytes} (h : Parsed atoms bytes) :
    (encode atoms).length ≤ bytes.length := by
  induction h with
  | nil => simp [encode]
  | @cons a atoms chunk rest head tail ih =>
      have ha := (atom_minimum_unique head).1
      simp only [encode,List.flatMap_cons,List.length_append] at *
      omega

/-- Every extra varint group adds bytes and no later component can compensate
by becoming shorter. A total canonical-size guard therefore rejects all
noncanonical parsed variants for the FULL payload, not only its shape. -/
theorem parsed_unique_of_length {atoms : List Atom} {bytes : Bytes}
    (h : Parsed atoms bytes) (length : bytes.length = (encode atoms).length) :
    bytes = encode atoms := by
  induction h with
  | nil => rfl
  | @cons a atoms chunk rest head tail ih =>
      have ha := atom_minimum_unique head
      have ht := parsed_minimum tail
      simp only [encode,List.flatMap_cons,List.length_append] at length ht
      have hhead : (atomBytes a).length = chunk.length := by omega
      have htail : rest.length = (encode atoms).length := by
        change (encode atoms).length ≤ rest.length at ht
        change chunk.length+rest.length=(atomBytes a).length+(encode atoms).length at length
        omega
      simp [encode,ha.2 hhead,ih htail]

theorem canonical_parses (atoms : List Atom) : Parsed atoms (encode atoms) := by
  induction atoms with
  | nil => exact .nil
  | cons a atoms ih =>
      apply Parsed.cons (tail := ih)
      cases a with
      | fixed bs => exact .fixed bs
      | unsigned n => exact .unsigned (encodeVar_decodes n)

/-- Concatenated struct/tuple fields preserve the exact parser decomposition. -/
theorem parsed_append {as bs : List Atom} {xs ys : Bytes}
    (ha : Parsed as xs) (hb : Parsed bs ys) : Parsed (as++bs) (xs++ys) := by
  induction ha with
  | nil => simpa using hb
  | @cons a atoms chunk rest head tail ih =>
      simpa [List.append_assoc] using Parsed.cons head ih

theorem parsed_length_accounting {atoms : List Atom} {bytes : Bytes}
    (h : Parsed atoms bytes) :
    bytes.length = (encode atoms).length + (bytes.length-(encode atoms).length) := by
  have hmin := parsed_minimum h
  omega

/-- Canonical Monty31 binary serialization is four little-endian bytes of an
already range-checked Montgomery representative; it does not reduce aliases. -/
def readMonty (bs : Bytes) : Option (Fin 2130706433) :=
  if bs.length = 4 then
    if h : Tacit.Statement.readLE bs < 2130706433 then some ⟨Tacit.Statement.readLE bs,h⟩
    else none
  else none

def encodeMonty (x : Fin 2130706433) : Bytes := Tacit.Statement.bytesLE 4 x.val

theorem monty_roundtrip (x : Fin 2130706433) : readMonty (encodeMonty x) = some x := by
  have bound : x.val < 256^4 := by have := x.isLt; omega
  simp [readMonty,encodeMonty,Tacit.Statement.bytesLE_length,
    Tacit.Statement.readLE_bytesLE 4 x.val bound,x.isLt]

theorem accepted_monty_canonical {bs : Bytes} {x : Fin 2130706433}
    (h : readMonty bs = some x) : bs = encodeMonty x := by
  unfold readMonty at h
  split at h
  next length =>
    split at h
    next valid =>
      cases Option.some.inj h
      apply Tacit.Statement.readLE_injective
      · simpa [encodeMonty,Tacit.Statement.bytesLE_length] using length
      · exact (Tacit.Statement.readLE_bytesLE 4 (Tacit.Statement.readLE bs) (by omega)).symm
    next invalid => cases h
  next length => cases h

theorem monty_rejects_alias (bs : Bytes) (large : 2130706433 ≤ Tacit.Statement.readLE bs) :
    readMonty bs = none := by
  simp [readMonty,show ¬Tacit.Statement.readLE bs < 2130706433 by omega]

theorem monty_rejects_wrong_width (bs : Bytes) (wrong : bs.length ≠ 4) :
    readMonty bs = none := by simp [readMonty,wrong]

end Tacit.ByteCodec
