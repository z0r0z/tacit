import Tacit.BlockWords

set_option maxRecDepth 4000

/-!
# Front-to-back byte readers of the block program

Hand transcription, at the commit pinned in `source-lock.json`, of the primitives that
`contracts/starfish/block/src/lib.rs` reads its inputs with: `Reader::take` (1410-1414),
`Reader::count` (1416-1418), `Reader::sized` (1420-1423), and the fixed-width reads
`u64::from_be_bytes(r.take(8)?...)`, `u32::from_be_bytes(...)` and `<[u8; N]>::try_into` that the
decoders (`State::from_bytes`, `NfWitness::from_bytes`, `BlockIn::from_bytes`, ...) are made of.

A reader is a function from the unread bytes to `none` or to a value and the bytes after it
(`Rd`). The code reads some fixed layouts through slice offsets (`b[at..at + 8]`); the model reads
the same fields in the same order and widths front to back, which is the same function because each
offset is the running sum of the widths before it. This module does not prove that equivalence, and
no differential check against the Rust exists yet for these readers (see `LIMITATIONS.md`). The
theorems are about this model, not about the Rust.
-/
namespace Tacit.BlockReader
open Tacit.Statement Tacit.BlockWords

/-- A reader: from the unread bytes, a value and the bytes after it, or failure. -/
abbrev Rd (α : Type) := Bytes → Option (α × Bytes)

/-! ### `Reader::take` (lib.rs:1410-1414) -/

/-- `Reader::take(n)`: the next `n` bytes and the rest, or failure when fewer remain. -/
def take (n : Nat) (b : Bytes) : Option (Bytes × Bytes) :=
  if n ≤ b.length then some (b.take n, b.drop n) else none

/-- Reading as many bytes as `x` has from `x ++ rest` returns `x` and `rest`. -/
theorem take_append (x rest : Bytes) : take x.length (x ++ rest) = some (x, rest) := by
  unfold take
  rw [if_pos (by simp), List.take_left' rfl, List.drop_left' rfl]

/-- Whatever `take n` returns is `n` bytes followed by the rest: nothing is dropped or invented. -/
theorem take_some {n : Nat} {b x r : Bytes} (h : take n b = some (x, r)) :
    x.length = n ∧ b = x ++ r := by
  unfold take at h
  split at h
  · rename_i hn
    simp only [Option.some.injEq, Prod.mk.injEq] at h
    obtain ⟨hx, hr⟩ := h
    subst hx
    subst hr
    exact ⟨by rw [List.length_take]; exact Nat.min_eq_left hn, (List.take_append_drop n b).symm⟩
  · contradiction

/-! ### Fixed-width numbers read back from bytes -/

/-- The `u64` a byte string reads as (exact for eight bytes). -/
def toU64 (bs : Bytes) : U64 := ⟨readBE bs % limbLimit, Nat.mod_lt _ (by decide)⟩

/-- The `u32` a byte string reads as (exact for four bytes). -/
def toU32 (bs : Bytes) : U32 := ⟨readBE bs % 4294967296, Nat.mod_lt _ (by decide)⟩

/-- The address a byte string reads as (exact for twenty bytes). -/
def toAddr (bs : Bytes) : Address := ⟨readBE bs % addressLimit, Nat.mod_lt _ (by decide)⟩

theorem toWord_be32 (w : Word) : toWord (be32 w) = w := by
  apply Fin.ext
  show readBE (bytesBE 32 w.val) % wordLimit = w.val
  rw [readBE_bytesBE _ _ (word_lt w), Nat.mod_eq_of_lt w.isLt]

theorem toU64_be8 (x : U64) : toU64 (be8 x) = x := by
  apply Fin.ext
  show readBE (bytesBE 8 x.val) % limbLimit = x.val
  rw [readBE_bytesBE _ _ (u64_lt x), Nat.mod_eq_of_lt x.isLt]

theorem toU32_be4 (x : U32) : toU32 (be4 x) = x := by
  apply Fin.ext
  show readBE (bytesBE 4 x.val) % 4294967296 = x.val
  rw [readBE_bytesBE _ _ (u32_lt x), Nat.mod_eq_of_lt x.isLt]

theorem toAddr_be20 (a : Address) : toAddr (be20 a) = a := by
  apply Fin.ext
  show readBE (bytesBE 20 a.val) % addressLimit = a.val
  rw [readBE_bytesBE _ _ (address_lt a), Nat.mod_eq_of_lt a.isLt]

theorem be8_toU64 (bs : Bytes) (h : bs.length = 8) : be8 (toU64 bs) = bs := by
  have hb : readBE bs < limbLimit := by
    have := readBE_bound bs
    rw [h] at this
    exact Nat.lt_of_lt_of_eq this limbLimit_eq.symm
  unfold be8 toU64
  show bytesBE 8 (readBE bs % limbLimit) = bs
  rw [Nat.mod_eq_of_lt hb]
  have := bytesBE_readBE bs
  rw [h] at this
  exact this

theorem be4_toU32 (bs : Bytes) (h : bs.length = 4) : be4 (toU32 bs) = bs := by
  have hb : readBE bs < 4294967296 := by
    have := readBE_bound bs
    rw [h] at this
    exact this
  unfold be4 toU32
  show bytesBE 4 (readBE bs % 4294967296) = bs
  rw [Nat.mod_eq_of_lt hb]
  have := bytesBE_readBE bs
  rw [h] at this
  exact this

theorem be20_toAddr (bs : Bytes) (h : bs.length = 20) : be20 (toAddr bs) = bs := by
  have hb : readBE bs < addressLimit := by
    have := readBE_bound bs
    rw [h] at this
    exact Nat.lt_of_lt_of_eq this addressLimit_eq.symm
  unfold be20 toAddr
  show bytesBE 20 (readBE bs % addressLimit) = bs
  rw [Nat.mod_eq_of_lt hb]
  have := bytesBE_readBE bs
  rw [h] at this
  exact this

/-! ### The fixed-width reads -/

/-- `<[u8; 32]>::try_into` of the next 32 bytes. -/
def takeWord (b : Bytes) : Option (Word × Bytes) :=
  match take 32 b with
  | none => none
  | some (c, r) => some (toWord c, r)

/-- `u64::from_be_bytes(r.take(8)?.try_into().ok()?)`. -/
def takeU64 (b : Bytes) : Option (U64 × Bytes) :=
  match take 8 b with
  | none => none
  | some (c, r) => some (toU64 c, r)

/-- `u32::from_be_bytes(r.take(4)?.try_into().ok()?)`. -/
def takeU32 (b : Bytes) : Option (U32 × Bytes) :=
  match take 4 b with
  | none => none
  | some (c, r) => some (toU32 c, r)

/-- `<[u8; 20]>::try_into` of the next 20 bytes. -/
def takeAddr (b : Bytes) : Option (Address × Bytes) :=
  match take 20 b with
  | none => none
  | some (c, r) => some (toAddr c, r)

/-- `r.take(1)?[0]`: the next byte. -/
def takeByte (b : Bytes) : Option (Byte × Bytes) :=
  match b with
  | [] => none
  | x :: r => some (x, r)

theorem takeWord_be32 (w : Word) (rest : Bytes) : takeWord (be32 w ++ rest) = some (w, rest) := by
  have h := take_append (be32 w) rest
  rw [be32_length] at h
  simp [takeWord, h, toWord_be32]

theorem takeU64_be8 (x : U64) (rest : Bytes) : takeU64 (be8 x ++ rest) = some (x, rest) := by
  have h := take_append (be8 x) rest
  rw [be8_length] at h
  simp [takeU64, h, toU64_be8]

theorem takeU32_be4 (x : U32) (rest : Bytes) : takeU32 (be4 x ++ rest) = some (x, rest) := by
  have h := take_append (be4 x) rest
  rw [be4_length] at h
  simp [takeU32, h, toU32_be4]

theorem takeAddr_be20 (a : Address) (rest : Bytes) : takeAddr (be20 a ++ rest) = some (a, rest) := by
  have h := take_append (be20 a) rest
  rw [be20_length] at h
  simp [takeAddr, h, toAddr_be20]

theorem takeByte_cons (x : Byte) (rest : Bytes) : takeByte (x :: rest) = some (x, rest) := rfl

attribute [simp] takeWord_be32 takeU64_be8 takeU32_be4 takeAddr_be20 takeByte_cons

theorem takeWord_some {b r : Bytes} {w : Word} (h : takeWord b = some (w, r)) : b = be32 w ++ r := by
  unfold takeWord at h
  cases hc : take 32 b with
  | none => simp [hc] at h
  | some p =>
    obtain ⟨c, r'⟩ := p
    simp only [hc, Option.some.injEq, Prod.mk.injEq] at h
    obtain ⟨hw, hr⟩ := h
    obtain ⟨hl, hb⟩ := take_some hc
    subst hr
    rw [hb, ← hw, be32_toWord c hl]

theorem takeU64_some {b r : Bytes} {x : U64} (h : takeU64 b = some (x, r)) : b = be8 x ++ r := by
  unfold takeU64 at h
  cases hc : take 8 b with
  | none => simp [hc] at h
  | some p =>
    obtain ⟨c, r'⟩ := p
    simp only [hc, Option.some.injEq, Prod.mk.injEq] at h
    obtain ⟨hw, hr⟩ := h
    obtain ⟨hl, hb⟩ := take_some hc
    subst hr
    rw [hb, ← hw, be8_toU64 c hl]

theorem takeU32_some {b r : Bytes} {x : U32} (h : takeU32 b = some (x, r)) : b = be4 x ++ r := by
  unfold takeU32 at h
  cases hc : take 4 b with
  | none => simp [hc] at h
  | some p =>
    obtain ⟨c, r'⟩ := p
    simp only [hc, Option.some.injEq, Prod.mk.injEq] at h
    obtain ⟨hw, hr⟩ := h
    obtain ⟨hl, hb⟩ := take_some hc
    subst hr
    rw [hb, ← hw, be4_toU32 c hl]

theorem takeAddr_some {b r : Bytes} {a : Address} (h : takeAddr b = some (a, r)) :
    b = be20 a ++ r := by
  unfold takeAddr at h
  cases hc : take 20 b with
  | none => simp [hc] at h
  | some p =>
    obtain ⟨c, r'⟩ := p
    simp only [hc, Option.some.injEq, Prod.mk.injEq] at h
    obtain ⟨hw, hr⟩ := h
    obtain ⟨hl, hb⟩ := take_some hc
    subst hr
    rw [hb, ← hw, be20_toAddr c hl]

theorem takeByte_some {b r : Bytes} {x : Byte} (h : takeByte b = some (x, r)) : b = x :: r := by
  cases b with
  | nil => simp [takeByte] at h
  | cons y ys =>
    simp only [takeByte, Option.some.injEq, Prod.mk.injEq] at h
    obtain ⟨hx, hr⟩ := h
    rw [hx, hr]

/-! ### `Reader::count` and `Reader::sized` (lib.rs:1416-1423) -/

/-- `Reader::count`: a `u32` big-endian count, as a number. -/
def count (b : Bytes) : Option (Nat × Bytes) :=
  match takeU32 b with
  | none => none
  | some (n, r) => some (n.val, r)

/-- `Reader::sized`: a count, then that many bytes. -/
def sized (b : Bytes) : Option (Bytes × Bytes) :=
  match count b with
  | none => none
  | some (n, r) => take n r

theorem count_bytes (n : Nat) (hn : n < 4294967296) (rest : Bytes) :
    count (bytesBE 4 n ++ rest) = some (n, rest) := by
  have h := takeU32_be4 ⟨n, hn⟩ rest
  have e : be4 (⟨n, hn⟩ : U32) = bytesBE 4 n := rfl
  rw [e] at h
  simp [count, h]

theorem count_some {b r : Bytes} {n : Nat} (h : count b = some (n, r)) :
    n < 4294967296 ∧ b = bytesBE 4 n ++ r := by
  unfold count at h
  cases hc : takeU32 b with
  | none => simp [hc] at h
  | some p =>
    obtain ⟨x, r'⟩ := p
    simp only [hc, Option.some.injEq, Prod.mk.injEq] at h
    obtain ⟨hn, hr⟩ := h
    have hb := takeU32_some hc
    subst hr
    subst hn
    exact ⟨x.isLt, hb⟩

/-- A length-prefixed chunk reads back: the count is the chunk's length. -/
theorem sized_bytes (x rest : Bytes) (hx : x.length < 4294967296) :
    sized (bytesBE 4 x.length ++ (x ++ rest)) = some (x, rest) := by
  simp only [sized, count_bytes x.length hx, take_append]

theorem sized_some {b x r : Bytes} (h : sized b = some (x, r)) :
    x.length < 4294967296 ∧ b = bytesBE 4 x.length ++ (x ++ r) := by
  unfold sized at h
  cases hc : count b with
  | none => simp [hc] at h
  | some p =>
    obtain ⟨n, r'⟩ := p
    simp only [hc] at h
    obtain ⟨hl, hb⟩ := take_some h
    obtain ⟨hn, hcb⟩ := count_some hc
    subst hl
    exact ⟨hn, by rw [hcb, hb]⟩

/-! ### Repeated reads: the `for _ in 0..n` loops of the decoders -/

/-- `n` successive reads by `p`, collected in order. -/
def rep {α : Type} (p : Rd α) : Nat → Bytes → Option (List α × Bytes)
  | 0, b => some ([], b)
  | n + 1, b =>
      match p b with
      | none => none
      | some (a, r) =>
          match rep p n r with
          | none => none
          | some (as, r') => some (a :: as, r')

/-- Reading back a list of items that were written one after another reads exactly those items. -/
theorem rep_flatMap {α : Type} {p : Rd α} {enc : α → Bytes}
    (hp : ∀ a r, p (enc a ++ r) = some (a, r)) (xs : List α) (rest : Bytes) :
    rep p xs.length (xs.flatMap enc ++ rest) = some (xs, rest) := by
  induction xs with
  | nil => rfl
  | cons x xs ih =>
    simp only [List.length_cons, List.flatMap_cons, List.append_assoc, rep, hp, ih]

/-- Whatever `n` successive reads return was `n` items written one after another, then the rest. -/
theorem rep_some {α : Type} {p : Rd α} {enc : α → Bytes}
    (hp : ∀ b a r, p b = some (a, r) → b = enc a ++ r) :
    ∀ (n : Nat) (b : Bytes) (xs : List α) (r : Bytes),
      rep p n b = some (xs, r) → xs.length = n ∧ b = xs.flatMap enc ++ r := by
  intro n
  induction n with
  | zero =>
    intro b xs r h
    simp only [rep, Option.some.injEq, Prod.mk.injEq] at h
    obtain ⟨hx, hr⟩ := h
    subst hx
    subst hr
    exact ⟨rfl, rfl⟩
  | succ n ih =>
    intro b xs r h
    unfold rep at h
    cases ha : p b with
    | none => simp [ha] at h
    | some q =>
      obtain ⟨a, r1⟩ := q
      simp only [ha] at h
      cases hr : rep p n r1 with
      | none => simp [hr] at h
      | some q2 =>
        obtain ⟨as, r2⟩ := q2
        simp only [hr, Option.some.injEq, Prod.mk.injEq] at h
        obtain ⟨hxs, hr2⟩ := h
        subst hxs
        subst hr2
        have h1 := hp b a r1 ha
        obtain ⟨hl, hb⟩ := ih r1 as r2 hr
        refine ⟨by simp [hl], ?_⟩
        rw [h1, hb]
        simp [List.flatMap_cons]

theorem rep_word (xs : List Word) (rest : Bytes) :
    rep takeWord xs.length (xs.flatMap be32 ++ rest) = some (xs, rest) :=
  rep_flatMap (fun a r => takeWord_be32 a r) xs rest

theorem rep_word_some {n : Nat} {b r : Bytes} {xs : List Word} (h : rep takeWord n b = some (xs, r)) :
    xs.length = n ∧ b = xs.flatMap be32 ++ r :=
  rep_some (fun _ _ _ h => takeWord_some h) n b xs r h

end Tacit.BlockReader
