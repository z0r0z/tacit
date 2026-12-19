import Tacit.Statement

set_option maxRecDepth 4000

/-!
# Words, hash domains and hash inputs of the block program

Hand transcription, at the commit pinned in `source-lock.json`, of the small functions of
`contracts/starfish/block/src/lib.rs` that build and read 32-byte words and that name the
inputs of its hashes: `word` (146-150), `word_value` (153-155), `address_word` (157-161),
`asset_word` (126-130), `asset_index` (133-136), `is_body_hash` (537-539), the top-bit mask
of `body_hash` (529-535), the eight domain strings (116-123) and the 64-byte block that
`h64` (242-253) feeds to SHA-256's compression function.

Byte arrays are `List Byte`; numbers are big-endian (`Statement.bytesBE`). A 32-byte word that
a hash returns is a `Statement.Word`. Neither SHA-256 nor its compression function is modelled:
a hash is a parameter `H : Bytes → Word`, never assumed injective, and a theorem that would need
injectivity concludes with the explicit alternative `Collision H x y` (two different inputs with one
digest). The theorems are about this model, not about the Rust.
-/
namespace Tacit.BlockWords
open Tacit.Statement

abbrev Bytes := List Byte

/-- `[0u8; n]`. -/
def zeros (n : Nat) : Bytes := List.replicate n (0 : Byte)

/-- A word, an address and a u64 or u32 as the fixed-width big-endian bytes the block program writes. -/
def be32 (w : Word) : Bytes := bytesBE 32 w.val
def be20 (a : Address) : Bytes := bytesBE 20 a.val
def be8 (x : U64) : Bytes := bytesBE 8 x.val
def be4 (x : U32) : Bytes := bytesBE 4 x.val

theorem zeros_length (n : Nat) : (zeros n).length = n := by
  simp [zeros]

theorem be32_length (w : Word) : (be32 w).length = 32 := bytesBE_length _ _
theorem be20_length (a : Address) : (be20 a).length = 20 := bytesBE_length _ _
theorem be8_length (x : U64) : (be8 x).length = 8 := bytesBE_length _ _
theorem be4_length (x : U32) : (be4 x).length = 4 := bytesBE_length _ _

theorem wordLimit_eq : wordLimit = 256 ^ 32 := by decide
theorem limbLimit_eq : limbLimit = 256 ^ 8 := by decide
theorem addressLimit_eq : addressLimit = 256 ^ 20 := by decide

theorem word_lt (w : Word) : w.val < 256 ^ 32 := Nat.lt_of_lt_of_eq w.isLt wordLimit_eq
theorem address_lt (a : Address) : a.val < 256 ^ 20 := Nat.lt_of_lt_of_eq a.isLt addressLimit_eq
theorem u64_lt (x : U64) : x.val < 256 ^ 8 := Nat.lt_of_lt_of_eq x.isLt limbLimit_eq
theorem u32_lt (x : U32) : x.val < 256 ^ 4 := x.isLt

theorem be32_injective {a b : Word} (h : be32 a = be32 b) : a = b :=
  Fin.ext (bytesBE_injective (word_lt a) (word_lt b) h)

theorem be20_injective {a b : Address} (h : be20 a = be20 b) : a = b :=
  Fin.ext (bytesBE_injective (address_lt a) (address_lt b) h)

theorem be8_injective {a b : U64} (h : be8 a = be8 b) : a = b :=
  Fin.ext (bytesBE_injective (u64_lt a) (u64_lt b) h)

theorem be4_injective {a b : U32} (h : be4 a = be4 b) : a = b :=
  Fin.ext (bytesBE_injective (u32_lt a) (u32_lt b) h)

/-! ### Byte arithmetic used by every word function -/

theorem bytesLE_zero (n : Nat) : bytesLE n 0 = zeros n := by
  induction n with
  | zero => rfl
  | succ n ih =>
      show (⟨0 % 256, _⟩ : Byte) :: bytesLE n (0 / 256) = (0 : Byte) :: zeros n
      rw [Nat.zero_div, ih]
      rfl

theorem bytesBE_zero (n : Nat) : bytesBE n 0 = zeros n := by
  unfold bytesBE
  rw [bytesLE_zero]
  simp [zeros]

theorem readBE_zeros (n : Nat) : readBE (zeros n) = 0 := by
  unfold readBE zeros
  rw [List.reverse_replicate]
  induction n with
  | zero => rfl
  | succ n ih =>
      rw [List.replicate_succ]
      show (0 : Byte).val + 256 * readLE (List.replicate n (0 : Byte)) = 0
      rw [ih]
      rfl

/-- A zero-filled window of `n` bytes is exactly the numeral zero. -/
theorem bytesBE_eq_zeros_iff (n x : Nat) (hx : x < 256 ^ n) : bytesBE n x = zeros n ↔ x = 0 := by
  constructor
  · intro h
    have := congrArg readBE h
    rw [readBE_bytesBE n x hx, readBE_zeros] at this
    exact this
  · intro h
    rw [h, bytesBE_zero]

/-- A big-endian numeral splits into its high and low windows. -/
theorem bytesBE_split (a b x : Nat) (hx : x < 256 ^ (a + b)) :
    bytesBE (a + b) x = bytesBE a (x / 256 ^ b) ++ bytesBE b (x % 256 ^ b) := by
  have hb : 0 < 256 ^ b := Nat.pow_pos (by decide)
  have hhi : x / 256 ^ b < 256 ^ a := by
    rw [Nat.div_lt_iff_lt_mul hb, ← Nat.pow_add]
    exact hx
  have hlo : x % 256 ^ b < 256 ^ b := Nat.mod_lt _ hb
  apply readBE_injective
  · simp [bytesBE_length]
  · rw [readBE_bytesBE _ _ hx, readBE_append, readBE_bytesBE _ _ hhi, readBE_bytesBE _ _ hlo,
      bytesBE_length]
    have := Nat.div_add_mod x (256 ^ b)
    rw [Nat.mul_comm] at this
    exact this.symm

/-! ### `word`, `word_value`, `address_word` (lib.rs:146-161) -/

/-- `word(n)`: a u64 as a 32-byte word, its low eight bytes (lib.rs:146-150). -/
def word (n : U64) : Bytes := zeros 24 ++ be8 n

/-- `word_value(w)`: the u64 a word holds when its first 24 bytes are zero (lib.rs:153-155). -/
def wordValue (w : Bytes) : Option Nat :=
  if w.take 24 = zeros 24 then some (readBE (w.drop 24)) else none

/-- `address_word(a)`: an address left-padded to 32 bytes (lib.rs:157-161). -/
def addressWord (a : Address) : Bytes := zeros 12 ++ be20 a

theorem word_length (n : U64) : (word n).length = 32 := by
  simp [word, zeros_length, be8_length]

theorem addressWord_length (a : Address) : (addressWord a).length = 32 := by
  simp [addressWord, zeros_length, be20_length]

/-- The u64 word is the 32-byte big-endian numeral of the same number. -/
theorem word_eq_be32 (n : U64) : word n = bytesBE 32 n.val := by
  have hx : n.val < 256 ^ (24 + 8) :=
    Nat.lt_of_lt_of_le (u64_lt n) (Nat.pow_le_pow_right (by decide) (by decide))
  have hsplit : bytesBE 32 n.val = bytesBE 24 (n.val / 256 ^ 8) ++ bytesBE 8 (n.val % 256 ^ 8) :=
    bytesBE_split 24 8 n.val hx
  rw [hsplit]
  have hz : n.val / 256 ^ 8 = 0 := Nat.div_eq_of_lt (u64_lt n)
  have hm : n.val % 256 ^ 8 = n.val := Nat.mod_eq_of_lt (u64_lt n)
  rw [hz, hm, bytesBE_zero]
  rfl

/-- The address word is the 32-byte big-endian numeral of the address. -/
theorem addressWord_eq_be32 (a : Address) : addressWord a = bytesBE 32 a.val := by
  have hx : a.val < 256 ^ (12 + 20) :=
    Nat.lt_of_lt_of_le (address_lt a) (Nat.pow_le_pow_right (by decide) (by decide))
  have hsplit : bytesBE 32 a.val = bytesBE 12 (a.val / 256 ^ 20) ++ bytesBE 20 (a.val % 256 ^ 20) :=
    bytesBE_split 12 20 a.val hx
  rw [hsplit]
  have hz : a.val / 256 ^ 20 = 0 := Nat.div_eq_of_lt (address_lt a)
  have hm : a.val % 256 ^ 20 = a.val := Nat.mod_eq_of_lt (address_lt a)
  rw [hz, hm, bytesBE_zero]
  rfl

theorem word_injective {a b : U64} (h : word a = word b) : a = b := by
  have := List.append_inj_right h (by simp [zeros_length])
  exact be8_injective this

theorem addressWord_injective {a b : Address} (h : addressWord a = addressWord b) : a = b := by
  have := List.append_inj_right h (by simp [zeros_length])
  exact be20_injective this

/-- `word_value` reads back what `word` wrote. -/
theorem wordValue_word (n : U64) : wordValue (word n) = some n.val := by
  unfold wordValue word
  rw [List.take_left' (zeros_length 24), List.drop_left' (zeros_length 24), if_pos rfl]
  unfold be8
  rw [readBE_bytesBE _ _ (u64_lt n)]

/-- On a 32-byte word, `word_value` is exactly the range test "the number is below 2^64". -/
theorem wordValue_be32 (w : Word) :
    wordValue (be32 w) = if w.val < limbLimit then some w.val else none := by
  have hx : w.val < 256 ^ (24 + 8) := word_lt w
  have hsplit : bytesBE 32 w.val = bytesBE 24 (w.val / 256 ^ 8) ++ bytesBE 8 (w.val % 256 ^ 8) :=
    bytesBE_split 24 8 w.val hx
  unfold wordValue be32
  rw [hsplit, List.take_left' (by simp [bytesBE_length]),
    List.drop_left' (by simp [bytesBE_length])]
  have hlow : w.val % 256 ^ 8 < 256 ^ 8 := Nat.mod_lt _ (by decide)
  by_cases hs : w.val < limbLimit
  · have hs' : w.val < 256 ^ 8 := Nat.lt_of_lt_of_eq hs limbLimit_eq
    have hq : w.val / 256 ^ 8 = 0 := Nat.div_eq_of_lt hs'
    have hm : w.val % 256 ^ 8 = w.val := Nat.mod_eq_of_lt hs'
    rw [hq, bytesBE_zero, hm, readBE_bytesBE _ _ (by rw [← hm]; exact hlow)]
    simp [hs]
  · have hq : w.val / 256 ^ 8 ≠ 0 := by
      intro h0
      apply hs
      have := Nat.div_add_mod w.val (256 ^ 8)
      rw [h0] at this
      exact Nat.lt_of_lt_of_eq (by omega) limbLimit_eq.symm
    have hne : bytesBE 24 (w.val / 256 ^ 8) ≠ zeros 24 := by
      intro h
      apply hq
      exact (bytesBE_eq_zeros_iff 24 _ (by
        rw [Nat.div_lt_iff_lt_mul (by decide), ← Nat.pow_add]
        exact hx)).mp h
    simp [hne, hs]

/-- A 32-byte word that `word_value` accepts is the `word` of that number. -/
theorem wordValue_canonical {w : Bytes} (hw : w.length = 32) {n : Nat}
    (h : wordValue w = some n) : ∃ u : U64, u.val = n ∧ w = word u := by
  unfold wordValue at h
  split at h
  · rename_i hz
    have hn : readBE (w.drop 24) = n := Option.some.inj h
    have hlen : (w.drop 24).length = 8 := by simp [hw]
    have hb : n < limbLimit := by
      have := readBE_bound (w.drop 24)
      rw [hlen, hn] at this
      exact Nat.lt_of_lt_of_eq this limbLimit_eq.symm
    have hbytes : bytesBE 8 n = w.drop 24 := by
      have := bytesBE_readBE (w.drop 24)
      rw [hlen, hn] at this
      exact this
    refine ⟨⟨n, hb⟩, rfl, ?_⟩
    show w = zeros 24 ++ bytesBE 8 n
    rw [hbytes, ← hz, List.take_append_drop]
  · simp at h

/-! ### `asset_word`, `asset_index` (lib.rs:126-136) -/

/-- `asset_word(n)` (lib.rs:126-130): 31 zero bytes then `n`. -/
def assetWord (n : Byte) : Bytes := zeros 31 ++ [n]

/-- `asset_index(w)` (lib.rs:133-136): with `n = w[31]`, the asset's index `n - 1` when `w[..31]` is
zero and `1 <= n <= ASSETS` (4). -/
def assetIndex (w : Bytes) : Option Nat :=
  if w.take 31 = zeros 31 ∧ 1 ≤ ((w.drop 31).headD (0 : Byte)).val ∧
      ((w.drop 31).headD (0 : Byte)).val ≤ 4
  then some (((w.drop 31).headD (0 : Byte)).val - 1) else none

theorem assetWord_length (n : Byte) : (assetWord n).length = 32 := by
  simp [assetWord, zeros_length]

/-- The index of `asset_word(n)` is `n - 1` for the chain's four assets. -/
theorem assetIndex_assetWord (n : Byte) (h1 : 1 ≤ n.val) (h4 : n.val ≤ 4) :
    assetIndex (assetWord n) = some (n.val - 1) := by
  unfold assetIndex assetWord
  rw [List.take_left' (zeros_length 31), List.drop_left' (zeros_length 31)]
  simp [h1, h4]

/-- A word is one of the chain's assets exactly when its number is one of 1, 2, 3, 4, and its index is
that number less one. -/
theorem assetIndex_be32 (w : Word) (i : Nat) :
    assetIndex (be32 w) = some i ↔ i < 4 ∧ w.val = i + 1 := by
  have hx : w.val < 256 ^ (31 + 1) := word_lt w
  have hone : bytesBE 1 (w.val % 256) = [(⟨w.val % 256, Nat.mod_lt _ (by decide)⟩ : Byte)] := by
    show [(⟨(w.val % 256) % 256, Nat.mod_lt _ (by decide)⟩ : Byte)] = _
    exact congrArg (fun b => [b]) (Fin.ext (Nat.mod_mod _ _))
  have hsplit : bytesBE 32 w.val =
      bytesBE 31 (w.val / 256) ++ [(⟨w.val % 256, Nat.mod_lt _ (by decide)⟩ : Byte)] := by
    have h := bytesBE_split 31 1 w.val hx
    rw [Nat.pow_one, hone] at h
    exact h
  have hq : bytesBE 31 (w.val / 256) = zeros 31 ↔ w.val / 256 = 0 :=
    bytesBE_eq_zeros_iff 31 _ (by
      rw [Nat.div_lt_iff_lt_mul (by decide), ← Nat.pow_succ]
      exact hx)
  unfold assetIndex be32
  rw [hsplit, List.take_left' (by simp [bytesBE_length]), List.drop_left' (by simp [bytesBE_length])]
  simp only [List.headD_cons, hq]
  by_cases hc : w.val / 256 = 0 ∧ 1 ≤ w.val % 256 ∧ w.val % 256 ≤ 4
  · rw [if_pos hc]
    simp only [Option.some.injEq]
    omega
  · rw [if_neg hc]
    simp only [reduceCtorEq, false_iff]
    omega

/-! ### `is_body_hash` and the mask of `body_hash` (lib.rs:529-539) -/

/-- `is_body_hash(w)`: `(0..8).all(|i| w[4 * i] & 0xc0 == 0)` (lib.rs:537-539). -/
def isBodyHash (w : Bytes) : Bool :=
  (List.range 8).all fun i => ((w.drop (4 * i)).headD (0 : Byte)).val &&& 0xc0 == 0

/-- `h[4 * i] &= 0x3f` for `i` in `0..8` (lib.rs:531-533), written as one pass that carries the
position `j` of the current byte. -/
def bodyMask : Nat → Bytes → Bytes
  | _, [] => []
  | j, b :: bs =>
      (if j % 4 = 0 ∧ j < 32 then
        (⟨b.val &&& 0x3f, Nat.lt_of_le_of_lt Nat.and_le_right (by decide)⟩ : Byte)
      else b) :: bodyMask (j + 1) bs

theorem byte_and_clear (b : Byte) : (b.val &&& 0x3f) &&& 0xc0 = 0 := by
  revert b
  decide

theorem byte_clear_fixes (b : Byte) (h : b.val &&& 0xc0 = 0) : b.val &&& 0x3f = b.val := by
  revert b h
  decide

theorem bodyMask_length (j : Nat) (bs : Bytes) : (bodyMask j bs).length = bs.length := by
  induction bs generalizing j with
  | nil => rfl
  | cons b bs ih => simp [bodyMask, ih]

/-- The byte at distance `k` is masked exactly when its position is a multiple of four below 32. -/
theorem bodyMask_head (j k : Nat) (bs : Bytes) :
    (((bodyMask j bs).drop k).headD (0 : Byte)).val =
      if (j + k) % 4 = 0 ∧ j + k < 32 then ((bs.drop k).headD (0 : Byte)).val &&& 0x3f
      else ((bs.drop k).headD (0 : Byte)).val := by
  induction bs generalizing j k with
  | nil =>
      simp only [bodyMask, List.drop_nil, List.headD_nil]
      split <;> simp
  | cons b bs ih =>
      cases k with
      | zero =>
          simp only [bodyMask, List.drop_zero, List.headD_cons, Nat.add_zero]
          split <;> simp_all
      | succ k =>
          simp only [bodyMask, List.drop_succ_cons]
          have := ih (j + 1) k
          rw [show j + 1 + k = j + (k + 1) by omega] at this
          exact this

/-- Whatever 32 bytes a hash returns, the mask leaves a word that passes `is_body_hash`. -/
theorem bodyMask_isBodyHash (h : Bytes) : isBodyHash (bodyMask 0 h) = true := by
  unfold isBodyHash
  simp only [List.all_eq_true, List.mem_range, beq_iff_eq]
  intro i hi
  rw [bodyMask_head 0 (4 * i) h, if_pos ⟨by omega, by omega⟩]
  exact byte_and_clear _

theorem bodyMask_eq_self (bs : Bytes) : ∀ (j : Nat),
    (∀ k, (j + k) % 4 = 0 → j + k < 32 → ((bs.drop k).headD (0 : Byte)).val &&& 0xc0 = 0) →
    bodyMask j bs = bs := by
  induction bs with
  | nil => intro j _; rfl
  | cons b bs ih =>
      intro j hc
      have tail : bodyMask (j + 1) bs = bs := by
        apply ih
        intro k h1 h2
        have := hc (k + 1) (by omega) (by omega)
        simpa using this
      simp only [bodyMask, tail]
      split
      · rename_i hj
        have := hc 0 (by omega) (by omega)
        simp only [List.drop_zero, List.headD_cons] at this
        have e : b.val &&& 0x3f = b.val := byte_clear_fixes b this
        congr 1
        exact Fin.ext e
      · rfl

/-- The mask changes nothing in a word that already passes `is_body_hash`. -/
theorem bodyMask_fixes (h : Bytes) (hb : isBodyHash h = true) : bodyMask 0 h = h := by
  apply bodyMask_eq_self
  intro k h1 h2
  unfold isBodyHash at hb
  simp only [List.all_eq_true, List.mem_range, beq_iff_eq] at hb
  have := hb (k / 4) (by omega)
  rw [show 4 * (k / 4) = k by omega] at this
  simpa using this

/-- The `Word` that `n` bytes read as (reduced into range; exact for 32 bytes). -/
def toWord (bs : Bytes) : Word := ⟨readBE bs % wordLimit, Nat.mod_lt _ (by decide)⟩

theorem be32_toWord (bs : Bytes) (h : bs.length = 32) : be32 (toWord bs) = bs := by
  have hb : readBE bs < wordLimit := by
    have := readBE_bound bs
    rw [h] at this
    exact Nat.lt_of_lt_of_eq this wordLimit_eq.symm
  unfold be32 toWord
  show bytesBE 32 (readBE bs % wordLimit) = bs
  rw [Nat.mod_eq_of_lt hb]
  have := bytesBE_readBE bs
  rw [h] at this
  exact this

/-- `body_hash(body)`: SHA-256 of the body with the top two bits of each 4-byte word cleared
(lib.rs:529-535). `H` is SHA-256, abstract. -/
def bodyHash (H : Bytes → Word) (body : Bytes) : Word :=
  toWord (bodyMask 0 (be32 (H body)))

/-- Every body hash passes `is_body_hash`. -/
theorem bodyHash_isBodyHash (H : Bytes → Word) (body : Bytes) :
    isBodyHash (be32 (bodyHash H body)) = true := by
  unfold bodyHash
  rw [be32_toWord _ (by rw [bodyMask_length]; exact be32_length _)]
  exact bodyMask_isBodyHash _

/-! ### The eight hash domains (lib.rs:116-123) -/

/-- The ASCII bytes of a string literal. -/
def ascii (s : String) : Bytes :=
  s.toList.map fun c => (⟨c.toNat % 256, Nat.mod_lt _ (by decide)⟩ : Byte)

def stateDomain : Bytes := ascii "tacit-v2-state"
def chainDomain : Bytes := ascii "tacit-v2-chain"
def queueDomain : Bytes := ascii "tacit-v2-queue"
def memoDomain : Bytes := ascii "tacit-v2-memo"
def bodyDomain : Bytes := ascii "tacit-v2-body"
def depositNfDomain : Bytes := ascii "tacit-v2-deposit-nf"
def migrateDomain : Bytes := ascii "tacit-v2-migrate"

/-- `Statement.listDomain` is the ASCII string `tacit-v2-list`. -/
theorem listDomain_is_ascii : listDomain = ascii "tacit-v2-list" := by decide

/-- All eight domains, in the order of lib.rs:116-123. -/
def domains : List Bytes :=
  [stateDomain, listDomain, chainDomain, queueDomain, memoDomain, bodyDomain, depositNfDomain,
    migrateDomain]

theorem domain_lengths : domains.map List.length = [14, 13, 14, 14, 13, 13, 19, 16] := by decide

/-- No domain is a prefix of another: a preimage's first bytes name its kind uniquely. -/
theorem domains_prefix_free : ∀ a ∈ domains, ∀ b ∈ domains, a <+: b → a = b := by decide

/-- Inputs of two different domains never coincide, whatever follows the domain. -/
theorem tagged_preimages_differ {a b : Bytes} (ha : a ∈ domains) (hb : b ∈ domains) (hne : a ≠ b)
    (x y : Bytes) : a ++ x ≠ b ++ y := by
  intro h
  have h1 : a <+: b ++ y := ⟨x, h⟩
  have h2 : b <+: b ++ y := List.prefix_append b y
  rcases Nat.le_total a.length b.length with hl | hl
  · exact hne (domains_prefix_free a ha b hb (List.prefix_of_prefix_length_le h1 h2 hl))
  · exact hne ((domains_prefix_free b hb a ha (List.prefix_of_prefix_length_le h2 h1 hl)).symm)

/-! ### The collision alternative -/

/-- Two different inputs with the same digest under `H`. -/
def Collision (H : Bytes → Word) (x y : Bytes) : Prop := x ≠ y ∧ H x = H y

/-- A digest of an injective preimage identifies it, or exhibits a collision of `H`. -/
theorem digest_eq_or_collision {α : Type} (pre : α → Bytes) (inj : ∀ a b, pre a = pre b → a = b)
    (H : Bytes → Word) {a b : α} (h : H (pre a) = H (pre b)) :
    a = b ∨ Collision H (pre a) (pre b) := by
  by_cases hab : a = b
  · exact Or.inl hab
  · exact Or.inr ⟨fun e => hab (inj a b e), h⟩

/-- Equal digests of preimages from two different domains are a collision. -/
theorem tagged_digest_collision {a b : Bytes} (ha : a ∈ domains) (hb : b ∈ domains) (hne : a ≠ b)
    (x y : Bytes) (H : Bytes → Word) (h : H (a ++ x) = H (b ++ y)) :
    Collision H (a ++ x) (b ++ y) :=
  ⟨tagged_preimages_differ ha hb hne x y, h⟩

/-! ### The block `h64` hands SHA-256's compression function (lib.rs:242-258) -/

/-- The 64-byte block of `h64(a, b)`: `a ‖ b`. -/
def h64Block (a b : Word) : Bytes := be32 a ++ be32 b

/-- `h64(a, b)` with the compression function from SHA-256's IV, `C`, abstract. -/
def h64 (C : Bytes → Word) (a b : Word) : Word := C (h64Block a b)

/-- `nf_record(value, next)` is `h64(value, next)` (lib.rs:256-258). -/
def nfRecord (C : Bytes → Word) (value next : Word) : Word := h64 C value next

theorem h64Block_length (a b : Word) : (h64Block a b).length = 64 := by
  simp [h64Block, be32_length]

theorem h64Block_injective {a b a' b' : Word} (h : h64Block a b = h64Block a' b') :
    a = a' ∧ b = b' := by
  have := List.append_inj h (by simp [be32_length])
  exact ⟨be32_injective this.1, be32_injective this.2⟩

theorem nfRecord_eq_h64 (C : Bytes → Word) (value next : Word) :
    nfRecord C value next = h64 C value next := rfl

/-- Equal `h64` digests are equal pairs or a collision of the compression function on two different
64-byte blocks. Records and inner nodes of the nullifier tree hash alike, so one alternative covers
both. -/
theorem h64_eq_or_collision (C : Bytes → Word) {a b a' b' : Word}
    (h : h64 C a b = h64 C a' b') :
    (a = a' ∧ b = b') ∨ Collision C (h64Block a b) (h64Block a' b') := by
  by_cases hp : a = a' ∧ b = b'
  · exact Or.inl hp
  · refine Or.inr ⟨fun e => hp (h64Block_injective e), h⟩

/-- The two-argument hash on numerals that `NullifierTree`, `MerkleRefinement` and
`AuthenticatedOpening` take, instantiated with `h64` (numerals below 2^256 as 32-byte words). -/
def h64Nat (C : Bytes → Word) (a b : Nat) : Nat := (C (bytesBE 32 a ++ bytesBE 32 b)).val

/-- A collision of the numeral model between two different in-range pairs is a collision of the
compression function on two different 64-byte blocks. -/
theorem h64Nat_collision (C : Bytes → Word) {a b a' b' : Nat}
    (ha : a < 256 ^ 32) (hb : b < 256 ^ 32) (ha' : a' < 256 ^ 32) (hb' : b' < 256 ^ 32)
    (hne : (a, b) ≠ (a', b')) (h : h64Nat C a b = h64Nat C a' b') :
    Collision C (bytesBE 32 a ++ bytesBE 32 b) (bytesBE 32 a' ++ bytesBE 32 b') := by
  refine ⟨?_, Fin.ext h⟩
  intro e
  have := List.append_inj e (by simp [bytesBE_length])
  exact hne (by rw [bytesBE_injective ha ha' this.1, bytesBE_injective hb hb' this.2])

end Tacit.BlockWords
