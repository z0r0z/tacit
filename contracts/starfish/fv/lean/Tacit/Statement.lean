import Std

set_option maxRecDepth 700

/-!
# The 18-word public statement

Faithful handwritten transcription of `block/src/lib.rs:146-190,751-851`
and of how `src/TacitBlocksV2.sol` reads the words and hashes the lists
(`land` 1056-1200, `_admit` 1233-1273, `_checkOutputs` 1499-1529, `_listHash`
1531-1533), at the commits pinned in `source-lock.json`. Words are unsigned big-endian
integers; `encodeBytes` is the actual fixed-width byte layout. This is not
an extraction of Rust or an EVM semantics. Seven list digests are fields:
no injectivity of SHA-256, or of a digest back to its source list, is asserted.
-/
namespace Tacit.Statement

def wordLimit : Nat := 115792089237316195423570985008687907853269984665640564039457584007913129639936
def limbLimit : Nat := 18446744073709551616
def addressLimit : Nat := 1461501637330902918203684832716283019655932542976
abbrev Word := Fin wordLimit
abbrev U64 := Fin limbLimit
abbrev U32 := Fin 4294967296
abbrev Address := Fin addressLimit
abbrev Byte := Fin 256

structure TimeFields where
  skipped : U32
  feeTo : Address
  time : U64
  deriving DecidableEq, Repr

structure Quad where
  a : U64
  b : U64
  c : U64
  d : U64
  deriving DecidableEq, Repr

/-- Rust time_word and Solidity word 12: u32 skip, address, u64 time. -/
def timeWord (x : TimeFields) : Nat :=
  x.skipped.val * 26959946667150639794667015087019630673637144422540572481103610249216 +
  x.feeTo.val * 18446744073709551616 + x.time.val

/-- Four big-endian u64 lanes. Pools use (pool0,shares0,pool1,shares1);
caps use the four caps in asset order. -/
def quadWord (x : Quad) : Nat :=
  x.a.val * 6277101735386680763835789423207666416102355444464034512896 +
  x.b.val * 340282366920938463463374607431768211456 +
  x.c.val * 18446744073709551616 + x.d.val

theorem timeWord_bound (x : TimeFields) : timeWord x < wordLimit := by
  have h0 := x.skipped.isLt
  have h1 := x.feeTo.isLt
  have h2 := x.time.isLt
  unfold timeWord wordLimit addressLimit limbLimit at *
  omega

theorem quadWord_bound (x : Quad) : quadWord x < wordLimit := by
  have h0 := x.a.isLt
  have h1 := x.b.isLt
  have h2 := x.c.isLt
  have h3 := x.d.isLt
  unfold quadWord wordLimit limbLimit at *
  omega

/-- The three Solidity shifts/casts recover precisely the source fields. -/
theorem timeWord_decode (x : TimeFields) :
    timeWord x / 26959946667150639794667015087019630673637144422540572481103610249216 = x.skipped.val ∧
    timeWord x / 18446744073709551616 % addressLimit = x.feeTo.val ∧
    timeWord x % limbLimit = x.time.val := by
  have h0 := x.skipped.isLt
  have h1 := x.feeTo.isLt
  have h2 := x.time.isLt
  unfold timeWord addressLimit limbLimit at *
  omega

/-- The four shift/mask pairs used by pools/caps recover all four u64 lanes. -/
theorem quadWord_decode (x : Quad) :
    quadWord x / 6277101735386680763835789423207666416102355444464034512896 = x.a.val ∧
    quadWord x / 340282366920938463463374607431768211456 % limbLimit = x.b.val ∧
    quadWord x / 18446744073709551616 % limbLimit = x.c.val ∧
    quadWord x % limbLimit = x.d.val := by
  have h0 := x.a.isLt
  have h1 := x.b.isLt
  have h2 := x.c.isLt
  have h3 := x.d.isLt
  unfold quadWord limbLimit at *
  omega

theorem timeWord_injective {x y : TimeFields} (h : timeWord x = timeWord y) : x = y := by
  have hx := timeWord_decode x
  have hy := timeWord_decode y
  rw [h] at hx
  have h0 : x.skipped = y.skipped := Fin.ext (by omega)
  have h1 : x.feeTo = y.feeTo := Fin.ext (by omega)
  have h2 : x.time = y.time := Fin.ext (by omega)
  cases x
  cases y
  simp_all

theorem quadWord_injective {x y : Quad} (h : quadWord x = quadWord y) : x = y := by
  have hx := quadWord_decode x
  have hy := quadWord_decode y
  rw [h] at hx
  have h0 : x.a = y.a := Fin.ext (by omega)
  have h1 : x.b = y.b := Fin.ext (by omega)
  have h2 : x.c = y.c := Fin.ext (by omega)
  have h3 : x.d = y.d := Fin.ext (by omega)
  cases x
  cases y
  simp_all

structure Public where
  prev : Word
  next : Word
  prevRoot : Word
  nextRoot : Word
  outputsHash : Word
  nullifiersHash : Word
  anchorsHash : Word
  depositsHash : Word
  exitsHash : Word
  relation : Word
  queueLen : U64
  queueHash : Word
  timing : TimeFields
  pools01 : Quad
  pools23 : Quad
  migrationsHash : Word
  migrationTotalsHash : Word
  caps : Quad
  deriving DecidableEq, Repr

/-- Exactly BlockOut::words, zero-based words 0 through 17. -/
def words (x : Public) : List Nat :=
  [x.prev.val, x.next.val, x.prevRoot.val, x.nextRoot.val,
   x.outputsHash.val, x.nullifiersHash.val, x.anchorsHash.val,
   x.depositsHash.val, x.exitsHash.val, x.relation.val, x.queueLen.val,
   x.queueHash.val, timeWord x.timing, quadWord x.pools01, quadWord x.pools23,
   x.migrationsHash.val, x.migrationTotalsHash.val, quadWord x.caps]

theorem words_length (x : Public) : (words x).length = 18 := by rfl

theorem words_bound (x : Public) : ∀ w ∈ words x, w < wordLimit := by
  intro w hw
  have hqueue := x.queueLen.isLt
  have hq : x.queueLen.val < wordLimit := by
    unfold limbLimit wordLimit at *
    omega
  simp only [words, List.mem_cons, List.not_mem_nil, or_false] at hw
  rcases hw with h | h | h | h | h | h | h | h | h | h | h | h | h | h | h | h | h | h
  · simpa only [h] using x.prev.isLt
  · simpa only [h] using x.next.isLt
  · simpa only [h] using x.prevRoot.isLt
  · simpa only [h] using x.nextRoot.isLt
  · simpa only [h] using x.outputsHash.isLt
  · simpa only [h] using x.nullifiersHash.isLt
  · simpa only [h] using x.anchorsHash.isLt
  · simpa only [h] using x.depositsHash.isLt
  · simpa only [h] using x.exitsHash.isLt
  · simpa only [h] using x.relation.isLt
  · simpa only [h] using hq
  · simpa only [h] using x.queueHash.isLt
  · simpa only [h] using timeWord_bound x.timing
  · simpa only [h] using quadWord_bound x.pools01
  · simpa only [h] using quadWord_bound x.pools23
  · simpa only [h] using x.migrationsHash.isLt
  · simpa only [h] using x.migrationTotalsHash.isLt
  · simpa only [h] using quadWord_bound x.caps

theorem words_injective {x y : Public} (h : words x = words y) : x = y := by
  simp only [words, List.cons.injEq, and_true] at h
  obtain ⟨h0,h1,h2,h3,h4,h5,h6,h7,h8,h9,h10,h11,h12,h13,h14,h15,h16,h17⟩ := h
  have e0 := Fin.ext h0
  have e1 := Fin.ext h1
  have e2 := Fin.ext h2
  have e3 := Fin.ext h3
  have e4 := Fin.ext h4
  have e5 := Fin.ext h5
  have e6 := Fin.ext h6
  have e7 := Fin.ext h7
  have e8 := Fin.ext h8
  have e9 := Fin.ext h9
  have e10 := Fin.ext h10
  have e11 := Fin.ext h11
  have e12 := timeWord_injective h12
  have e13 := quadWord_injective h13
  have e14 := quadWord_injective h14
  have e15 := Fin.ext h15
  have e16 := Fin.ext h16
  have e17 := quadWord_injective h17
  cases x
  cases y
  simp_all

/-- Fixed-width base-256 digits, low byte first. -/
def bytesLE : Nat → Nat → List Byte
  | 0, _ => []
  | n + 1, x => ⟨x % 256, Nat.mod_lt _ (by decide)⟩ :: bytesLE n (x / 256)

def readLE : List Byte → Nat
  | [] => 0
  | b :: bs => b.val + 256 * readLE bs

def bytesBE (n x : Nat) : List Byte := (bytesLE n x).reverse

def readBE (bs : List Byte) : Nat := readLE bs.reverse

theorem bytesLE_length (n x : Nat) : (bytesLE n x).length = n := by
  induction n generalizing x with
  | zero => rfl
  | succ n ih => simp [bytesLE, ih]

theorem bytesBE_length (n x : Nat) : (bytesBE n x).length = n := by
  simp [bytesBE, bytesLE_length]

/-- Kernel-checked bounded numeral-to-bytes roundtrip; no hash assumption. -/
theorem readLE_bytesLE (n x : Nat) (bound : x < 256 ^ n) :
    readLE (bytesLE n x) = x := by
  induction n generalizing x with
  | zero =>
    simp only [Nat.pow_zero] at bound
    have hx : x = 0 := by omega
    simp [bytesLE, readLE, hx]
  | succ n ih =>
    have hb : x / 256 < 256 ^ n := by
      rw [Nat.pow_succ] at bound
      omega
    simp only [bytesLE, readLE]
    rw [ih _ hb]
    omega

theorem readBE_bytesBE (n x : Nat) (bound : x < 256 ^ n) :
    readBE (bytesBE n x) = x := by
  simpa only [readBE, bytesBE, List.reverse_reverse] using readLE_bytesLE n x bound

theorem bytesBE_injective {n x y : Nat} (hx : x < 256 ^ n) (hy : y < 256 ^ n)
    (h : bytesBE n x = bytesBE n y) : x = y := by
  have hh := congrArg readBE h
  simpa only [readBE_bytesBE n x hx, readBE_bytesBE n y hy] using hh

def wordsBytes (ws : List Nat) : List Byte := ws.flatMap (bytesBE 32)

theorem wordsBytes_length (ws : List Nat) : (wordsBytes ws).length = 32 * ws.length := by
  induction ws with
  | nil => rfl
  | cons w ws ih => simp only [wordsBytes, List.flatMap_cons, List.length_append, bytesBE_length, List.length_cons] at *; omega

theorem wordsBytes_injective {xs ys : List Nat}
    (hx : ∀ w ∈ xs, w < wordLimit) (hy : ∀ w ∈ ys, w < wordLimit)
    (hlen : xs.length = ys.length) (h : wordsBytes xs = wordsBytes ys) : xs = ys := by
  induction xs generalizing ys with
  | nil => cases ys <;> simp_all
  | cons x xs ih =>
    cases ys with
    | nil => simp at hlen
    | cons y ys =>
      have pieces := List.append_inj h (by simp [bytesBE_length] : (bytesBE 32 x).length = (bytesBE 32 y).length)
      have hx0 : x < 256 ^ 32 := hx x (by simp)
      have hy0 : y < 256 ^ 32 := hy y (by simp)
      have heq := bytesBE_injective hx0 hy0 pieces.1
      have htail := ih (fun w hw => hx w (by simp [hw]))
        (fun w hw => hy w (by simp [hw])) (by simpa using hlen) pieces.2
      simp [heq, htail]

/-- The eighteen 32-byte big-endian words concatenated, just as BlockOut::encode. -/
def encodeBytes (x : Public) : List Byte := wordsBytes (words x)

theorem encodeBytes_length (x : Public) : (encodeBytes x).length = 576 := by
  simp [encodeBytes, wordsBytes_length, words_length]

theorem encodeBytes_injective {x y : Public} (h : encodeBytes x = encodeBytes y) : x = y := by
  exact words_injective (wordsBytes_injective (words_bound x) (words_bound y)
    (by rw [words_length, words_length]) h)

/-- The Solidity ABI bytes32[18] view is precisely the 18 complete big-endian
words; no padding or optional tail bytes are admitted by this interface. -/
def abiWords (x : Public) : List (List Byte) := (words x).map (bytesBE 32)

theorem abiWords_concat (x : Public) : (abiWords x).flatten = encodeBytes x := by
  simp [abiWords, encodeBytes, wordsBytes, List.flatMap]

/-- List digest slots and tags: outputs, nullifiers, anchors, deposits, exits,
migrations, migration totals. -/
def listDigestFields (x : Public) : List (Nat × Nat) :=
  [(1,x.outputsHash.val),(2,x.nullifiersHash.val),(3,x.anchorsHash.val),
   (4,x.depositsHash.val),(5,x.exitsHash.val),(6,x.migrationsHash.val),(7,x.migrationTotalsHash.val)]

theorem list_digest_slots (x : Public) :
    (listDigestFields x).map Prod.snd =
    [ (words x)[4]!, (words x)[5]!, (words x)[6]!, (words x)[7]!,
      (words x)[8]!, (words x)[15]!, (words x)[16]! ] := by
  rfl

/-- Equal-length byte strings have equal integer interpretations only when
all their bytes agree. The length premise matters for leading zeros. -/
theorem readLE_injective {xs ys : List Byte} (hlen : xs.length = ys.length)
    (h : readLE xs = readLE ys) : xs = ys := by
  induction xs generalizing ys with
  | nil => cases ys <;> simp_all
  | cons x xs ih =>
    cases ys with
    | nil => simp at hlen
    | cons y ys =>
      have hx := x.isLt
      have hy := y.isLt
      simp only [readLE] at h
      have hv : x.val = y.val := by omega
      have he : x = y := Fin.ext hv
      have ht : readLE xs = readLE ys := by omega
      have hl : xs.length = ys.length := by simpa using hlen
      simp [he, ih hl ht]

theorem readBE_injective {xs ys : List Byte} (hlen : xs.length = ys.length)
    (h : readBE xs = readBE ys) : xs = ys := by
  have he := readLE_injective (by simpa using hlen : xs.reverse.length = ys.reverse.length) h
  have hh := congrArg List.reverse he
  simpa using hh

theorem readLE_append (xs ys : List Byte) :
    readLE (xs ++ ys) = readLE xs + 256 ^ xs.length * readLE ys := by
  induction xs with
  | nil => simp [readLE]
  | cons b bs ih =>
    simp [readLE, ih, Nat.pow_succ, Nat.mul_add, Nat.mul_assoc, Nat.mul_left_comm, Nat.add_assoc]

theorem readBE_append (xs ys : List Byte) :
    readBE (xs ++ ys) = readBE xs * 256 ^ ys.length + readBE ys := by
  simp only [readBE, List.reverse_append, readLE_append, List.length_reverse]
  simp [Nat.add_comm, Nat.mul_comm]

/-- The numerical mixed-radix word is exactly Rust's byte concatenation,
not merely an injective surrogate for the same fields. -/
theorem timeWord_bytes (x : TimeFields) :
    bytesBE 32 (timeWord x) =
    bytesBE 4 x.skipped.val ++ (bytesBE 20 x.feeTo.val ++ bytesBE 8 x.time.val) := by
  apply readBE_injective
  · simp [bytesBE_length]
  · rw [readBE_bytesBE 32 _ (timeWord_bound x), readBE_append, readBE_append]
    rw [readBE_bytesBE 4 _ x.skipped.isLt, readBE_bytesBE 20 _ x.feeTo.isLt,
      readBE_bytesBE 8 _ x.time.isLt]
    simp only [List.length_append, bytesBE_length]
    unfold timeWord
    omega

/-- The four-lane numeric word is exactly the concatenation of the four
u64 big-endian byte arrays in the Rust pools_word/caps_word loops. -/
theorem quadWord_bytes (x : Quad) :
    bytesBE 32 (quadWord x) = bytesBE 8 x.a.val ++
      (bytesBE 8 x.b.val ++ (bytesBE 8 x.c.val ++ bytesBE 8 x.d.val)) := by
  apply readBE_injective
  · simp [bytesBE_length]
  · rw [readBE_bytesBE 32 _ (quadWord_bound x), readBE_append, readBE_append, readBE_append]
    rw [readBE_bytesBE 8 _ x.a.isLt, readBE_bytesBE 8 _ x.b.isLt,
      readBE_bytesBE 8 _ x.c.isLt, readBE_bytesBE 8 _ x.d.isLt]
    simp only [List.length_append, bytesBE_length]
    unfold quadWord
    omega

/-- All seven lists use the same 13-byte ASCII domain. -/
def listDomain : List Byte :=
  [116,97,99,105,116,45,118,50,45,108,105,115,116]

/-- The preimage of list_hash/_listHash, before SHA-256 is applied. -/
def listPreimage (tag : Byte) (items : List (List Byte)) : List Byte :=
  listDomain ++ (tag :: (bytesBE 8 items.length ++ items.flatten))

def listWidth (tag : Nat) : Nat :=
  match tag with
  | 1 => 64
  | 2 | 3 => 32
  | 4 => 128
  | 5 | 7 => 96
  | 6 => 52
  | _ => 0

theorem list_widths : (List.range 7).map (fun n => listWidth (n+1)) =
    [64,32,32,128,96,52,96] := by decide

theorem flatten_fixed_injective {width : Nat} {xs ys : List (List Byte)}
    (hx : ∀ b ∈ xs, b.length = width) (hy : ∀ b ∈ ys, b.length = width)
    (hlen : xs.length = ys.length) (h : xs.flatten = ys.flatten) : xs = ys := by
  induction xs generalizing ys with
  | nil => cases ys <;> simp_all
  | cons x xs ih =>
    cases ys with
    | nil => simp at hlen
    | cons y ys =>
      have hp := List.append_inj h ((hx x (by simp)).trans (hy y (by simp)).symm)
      have ht := ih (fun b hb => hx b (by simp [hb])) (fun b hb => hy b (by simp [hb]))
        (by simpa using hlen) hp.2
      simp [hp.1, ht]

/-- The tag, canonical u64 count, and fixed-size record boundaries make the
list-hash input unambiguous. This theorem concerns preimages, not SHA-256. -/
theorem listPreimage_injective {tag other : Byte} {width : Nat}
    {xs ys : List (List Byte)}
    (hx : ∀ b ∈ xs, b.length = width) (hy : ∀ b ∈ ys, b.length = width)
    (cx : xs.length < limbLimit) (cy : ys.length < limbLimit)
    (h : listPreimage tag xs = listPreimage other ys) : tag = other ∧ xs = ys := by
  have htail := List.append_inj_right h (rfl : listDomain.length = listDomain.length)
  have hc := List.cons.inj htail
  have hp := List.append_inj hc.2 (by simp [bytesBE_length] :
    (bytesBE 8 xs.length).length = (bytesBE 8 ys.length).length)
  have hn := bytesBE_injective cx cy hp.1
  exact ⟨hc.1, flatten_fixed_injective hx hy hn hp.2⟩

/-- Every byte array is within the canonical range for its actual width. -/
theorem readLE_bound (bs : List Byte) : readLE bs < 256 ^ bs.length := by
  induction bs with
  | nil => decide
  | cons b bs ih =>
    have hb := b.isLt
    simp only [readLE, List.length_cons, Nat.pow_succ]
    omega

theorem readBE_bound (bs : List Byte) : readBE bs < 256 ^ bs.length := by
  simpa only [readBE, List.length_reverse] using readLE_bound bs.reverse

/-- Arbitrary fixed-width source byte arrays are represented losslessly by
the natural-word model, including all leading zeros. -/
theorem bytesBE_readBE (bs : List Byte) : bytesBE bs.length (readBE bs) = bs := by
  apply readBE_injective
  · exact bytesBE_length _ _
  · exact readBE_bytesBE _ _ (readBE_bound bs)

/-- Direct bit-shift/bit-mask form of Solidity's word-12 casts. -/
theorem timeWord_bitOps (x : TimeFields) :
    timeWord x >>> 224 = x.skipped.val ∧
    ((timeWord x >>> 64) &&& (2^160-1)) = x.feeTo.val ∧
    (timeWord x &&& (2^64-1)) = x.time.val := by
  simpa only [Nat.shiftRight_eq_div_pow, Nat.and_two_pow_sub_one_eq_mod] using timeWord_decode x

/-- Direct bit-shift/bit-mask form of the Solidity pool/cap lane reads. -/
theorem quadWord_bitOps (x : Quad) :
    quadWord x >>> 192 = x.a.val ∧
    ((quadWord x >>> 128) &&& (2^64-1)) = x.b.val ∧
    ((quadWord x >>> 64) &&& (2^64-1)) = x.c.val ∧
    (quadWord x &&& (2^64-1)) = x.d.val := by
  simpa only [Nat.shiftRight_eq_div_pow, Nat.and_two_pow_sub_one_eq_mod] using quadWord_decode x

end Tacit.Statement
