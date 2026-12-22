import Tacit.BlockWords
import Tacit.Block

set_option maxRecDepth 4000

/-!
# The records, tagged hashes and list digests the block program publishes

Hand transcription, at the commit pinned in `source-lock.json`, of the functions of
`contracts/starfish/block/src/lib.rs` that build the bytes a block publishes or hashes:
`deposit_nullifier` (428-430), `chain_binding` (543-545), `memo_hash` (548-550),
`deposit_record` (553-555), `exit_record` (558-560), `migration_item` (565-567),
`migration_record` (570-572), `migration_total` (575-577), the output record `[leaf, memo hash]`
(1341), `queue_step` (885-887), `payload_hash` (890-892) and `list_hash` (748-757).

SHA-256 is not modelled: it is a parameter `H : Bytes → Word`, never assumed injective. A theorem that
would need injectivity concludes with `Collision H x y`, two different inputs with one digest. The
theorems are about this model, not about the Rust. No differential check against the real Rust
functions exists yet for these records (see `LIMITATIONS.md`).

`Lists` is `BlockData` (lib.rs:868-879): the seven lists the public statement commits. `Commits`
ties them to the seven list-digest slots of `Statement.Public` (`Statement.listDigestFields`).
-/
namespace Tacit.BlockRecords
open Tacit.Statement Tacit.BlockWords

/-! ### The fixed-width records -/

/-- `deposit_record(asset, shares, body, amount)` (lib.rs:553-555): asset ‖ shares word ‖ body hash ‖
amount word, 128 bytes. -/
def depositRecord (asset : Word) (shares : U64) (body : Word) (amount : U64) : Bytes :=
  be32 asset ++ (word shares ++ (be32 body ++ word amount))

/-- `exit_record(asset, amount, to)` (lib.rs:558-560): asset ‖ amount word ‖ address left-padded to 32
bytes, 96 bytes. -/
def exitRecord (asset : Word) (amount : U64) (to : Address) : Bytes :=
  be32 asset ++ (word amount ++ addressWord to)

/-- `migration_total(to, asset, amount)` (lib.rs:575-577): the successor's address left-padded ‖ asset ‖
amount word, 96 bytes. -/
def migrationTotal (to : Address) (asset : Word) (amount : U64) : Bytes :=
  addressWord to ++ (be32 asset ++ word amount)

/-- The output record `[leaf, memo hash].concat()` (lib.rs:1341), 64 bytes. -/
def outputRecord (leaf memo : Word) : Bytes := be32 leaf ++ be32 memo

theorem depositRecord_length (asset : Word) (shares : U64) (body : Word) (amount : U64) :
    (depositRecord asset shares body amount).length = listWidth 4 := by
  simp [depositRecord, be32_length, word_length, listWidth]

theorem exitRecord_length (asset : Word) (amount : U64) (to : Address) :
    (exitRecord asset amount to).length = listWidth 5 := by
  simp [exitRecord, be32_length, word_length, addressWord_length, listWidth]

theorem migrationTotal_length (to : Address) (asset : Word) (amount : U64) :
    (migrationTotal to asset amount).length = listWidth 7 := by
  simp [migrationTotal, be32_length, word_length, addressWord_length, listWidth]

theorem outputRecord_length (leaf memo : Word) : (outputRecord leaf memo).length = listWidth 1 := by
  simp [outputRecord, be32_length, listWidth]

theorem depositRecord_injective {a a' : Word} {s s' : U64} {b b' : Word} {m m' : U64}
    (h : depositRecord a s b m = depositRecord a' s' b' m') :
    a = a' ∧ s = s' ∧ b = b' ∧ m = m' := by
  unfold depositRecord at h
  obtain ⟨h1, h2⟩ := List.append_inj h (by simp [be32_length])
  obtain ⟨h3, h4⟩ := List.append_inj h2 (by simp [word_length])
  obtain ⟨h5, h6⟩ := List.append_inj h4 (by simp [be32_length])
  exact ⟨be32_injective h1, word_injective h3, be32_injective h5, word_injective h6⟩

theorem exitRecord_injective {a a' : Word} {m m' : U64} {t t' : Address}
    (h : exitRecord a m t = exitRecord a' m' t') : a = a' ∧ m = m' ∧ t = t' := by
  unfold exitRecord at h
  obtain ⟨h1, h2⟩ := List.append_inj h (by simp [be32_length])
  obtain ⟨h3, h4⟩ := List.append_inj h2 (by simp [word_length])
  exact ⟨be32_injective h1, word_injective h3, addressWord_injective h4⟩

theorem migrationTotal_injective {t t' : Address} {a a' : Word} {m m' : U64}
    (h : migrationTotal t a m = migrationTotal t' a' m') : t = t' ∧ a = a' ∧ m = m' := by
  unfold migrationTotal at h
  obtain ⟨h1, h2⟩ := List.append_inj h (by simp [addressWord_length])
  obtain ⟨h3, h4⟩ := List.append_inj h2 (by simp [be32_length])
  exact ⟨addressWord_injective h1, be32_injective h3, word_injective h4⟩

theorem outputRecord_injective {l l' m m' : Word} (h : outputRecord l m = outputRecord l' m') :
    l = l' ∧ m = m' := by
  unfold outputRecord at h
  obtain ⟨h1, h2⟩ := List.append_inj h (by simp [be32_length])
  exact ⟨be32_injective h1, be32_injective h2⟩

/-- The record bytes are the 32-byte big-endian words of `Block.deposit_record`, the four-number record
the arithmetic model (`BlockRefinement.emittedDeposit`) projects. -/
theorem depositRecord_words (asset : Word) (shares : U64) (body : Word) (amount : U64) :
    depositRecord asset shares body amount =
      wordsBytes (Block.deposit_record ⟨asset.val, shares.val, body.val, amount.val⟩) := by
  simp [depositRecord, Block.deposit_record, wordsBytes, be32, word_eq_be32]

theorem exitRecord_words (asset : Word) (amount : U64) (to : Address) :
    exitRecord asset amount to = wordsBytes [asset.val, amount.val, to.val] := by
  simp [exitRecord, wordsBytes, be32, word_eq_be32, addressWord_eq_be32]

theorem migrationTotal_words (to : Address) (asset : Word) (amount : U64) :
    migrationTotal to asset amount = wordsBytes [to.val, asset.val, amount.val] := by
  simp [migrationTotal, wordsBytes, be32, word_eq_be32, addressWord_eq_be32]

/-! ### The tagged hashes -/

/-- `deposit_nullifier(body)` preimage: `"tacit-v2-deposit-nf" ‖ body` (lib.rs:428-430). -/
def depositNfPre (body : Word) : Bytes := depositNfDomain ++ be32 body

/-- `chain_binding(chain_id, lander)` preimage: `"tacit-v2-chain" ‖ chain id as a word ‖ lander`
(lib.rs:543-545). -/
def chainPre (chainId : U64) (lander : Address) : Bytes :=
  chainDomain ++ (word chainId ++ be20 lander)

/-- `memo_hash(memo)` preimage: `"tacit-v2-memo" ‖ memo` (lib.rs:548-550). -/
def memoPre (memo : Bytes) : Bytes := memoDomain ++ memo

/-- `migration_item(to, asset, note, amount)` preimage: `"tacit-v2-migrate" ‖ to ‖ asset ‖ note ‖
amount (u64 BE)` (lib.rs:565-567). -/
def migratePre (to : Address) (asset note : Word) (amount : U64) : Bytes :=
  migrateDomain ++ (be20 to ++ (be32 asset ++ (be32 note ++ be8 amount)))

/-- `queue_step(before, payload_hash)` preimage: `"tacit-v2-queue" ‖ before ‖ payload hash`
(lib.rs:885-887). -/
def queuePre (before payload : Word) : Bytes := queueDomain ++ (be32 before ++ be32 payload)

def depositNullifier (H : Bytes → Word) (body : Word) : Word := H (depositNfPre body)
def chainBinding (H : Bytes → Word) (chainId : U64) (lander : Address) : Word :=
  H (chainPre chainId lander)
def memoHash (H : Bytes → Word) (memo : Bytes) : Word := H (memoPre memo)
def migrationItem (H : Bytes → Word) (to : Address) (asset note : Word) (amount : U64) : Word :=
  H (migratePre to asset note amount)
def queueStep (H : Bytes → Word) (before payload : Word) : Word := H (queuePre before payload)

/-- `payload_hash(p)` (lib.rs:890-892): SHA-256 of the posted bytes with no domain string, the only
hash of the program (besides `h64`'s compression function) with none. -/
def payloadHash (H : Bytes → Word) (p : Bytes) : Word := H p

/-- `migration_record(to, asset, note, amount)` (lib.rs:570-572): the successor ‖ the move's item,
52 bytes. -/
def migrationRecord (H : Bytes → Word) (to : Address) (asset note : Word) (amount : U64) : Bytes :=
  be20 to ++ be32 (migrationItem H to asset note amount)

theorem migrationRecord_length (H : Bytes → Word) (to : Address) (asset note : Word) (amount : U64) :
    (migrationRecord H to asset note amount).length = listWidth 6 := by
  simp [migrationRecord, be20_length, be32_length, listWidth]

theorem depositNfPre_injective {b b' : Word} (h : depositNfPre b = depositNfPre b') : b = b' :=
  be32_injective (List.append_cancel_left h)

theorem chainPre_injective {c c' : U64} {l l' : Address} (h : chainPre c l = chainPre c' l') :
    c = c' ∧ l = l' := by
  unfold chainPre at h
  obtain ⟨h1, h2⟩ := List.append_inj (List.append_cancel_left h) (by simp [word_length])
  exact ⟨word_injective h1, be20_injective h2⟩

theorem memoPre_injective {m m' : Bytes} (h : memoPre m = memoPre m') : m = m' :=
  List.append_cancel_left h

theorem migratePre_injective {t t' : Address} {a a' n n' : Word} {m m' : U64}
    (h : migratePre t a n m = migratePre t' a' n' m') : t = t' ∧ a = a' ∧ n = n' ∧ m = m' := by
  unfold migratePre at h
  obtain ⟨h1, h2⟩ := List.append_inj (List.append_cancel_left h) (by simp [be20_length])
  obtain ⟨h3, h4⟩ := List.append_inj h2 (by simp [be32_length])
  obtain ⟨h5, h6⟩ := List.append_inj h4 (by simp [be32_length])
  exact ⟨be20_injective h1, be32_injective h3, be32_injective h5, be8_injective h6⟩

theorem queuePre_injective {b b' p p' : Word} (h : queuePre b p = queuePre b' p') :
    b = b' ∧ p = p' := by
  unfold queuePre at h
  obtain ⟨h1, h2⟩ := List.append_inj (List.append_cancel_left h) (by simp [be32_length])
  exact ⟨be32_injective h1, be32_injective h2⟩

/-- Two body hashes with one deposit nullifier are equal, or SHA-256 collides. -/
theorem depositNullifier_eq_or_collision (H : Bytes → Word) {b b' : Word}
    (h : depositNullifier H b = depositNullifier H b') :
    b = b' ∨ Collision H (depositNfPre b) (depositNfPre b') :=
  digest_eq_or_collision depositNfPre (fun _ _ e => depositNfPre_injective e) H h

/-- Two chains with one binding are the same chain and lander, or SHA-256 collides. -/
theorem chainBinding_eq_or_collision (H : Bytes → Word) {c c' : U64} {l l' : Address}
    (h : chainBinding H c l = chainBinding H c' l') :
    (c = c' ∧ l = l') ∨ Collision H (chainPre c l) (chainPre c' l') := by
  by_cases hp : c = c' ∧ l = l'
  · exact Or.inl hp
  · exact Or.inr ⟨fun e => hp (chainPre_injective e), h⟩

/-- Two memos with one memo hash are equal, or SHA-256 collides. -/
theorem memoHash_eq_or_collision (H : Bytes → Word) {m m' : Bytes}
    (h : memoHash H m = memoHash H m') : m = m' ∨ Collision H (memoPre m) (memoPre m') :=
  digest_eq_or_collision memoPre (fun _ _ e => memoPre_injective e) H h

/-- Two moves with one item are the same successor, asset, note and amount, or SHA-256 collides. -/
theorem migrationItem_eq_or_collision (H : Bytes → Word) {t t' : Address} {a a' n n' : Word}
    {m m' : U64} (h : migrationItem H t a n m = migrationItem H t' a' n' m') :
    (t = t' ∧ a = a' ∧ n = n' ∧ m = m') ∨
      Collision H (migratePre t a n m) (migratePre t' a' n' m') := by
  by_cases hp : t = t' ∧ a = a' ∧ n = n' ∧ m = m'
  · exact Or.inl hp
  · exact Or.inr ⟨fun e => hp (migratePre_injective e), h⟩

/-- Two published move records are equal exactly when the moves are, unless SHA-256 collides: the
record binds the successor, asset, note and amount. -/
theorem migrationRecord_eq_or_collision (H : Bytes → Word) {t t' : Address} {a a' n n' : Word}
    {m m' : U64} (h : migrationRecord H t a n m = migrationRecord H t' a' n' m') :
    (t = t' ∧ a = a' ∧ n = n' ∧ m = m') ∨
      Collision H (migratePre t a n m) (migratePre t' a' n' m') := by
  unfold migrationRecord at h
  obtain ⟨_, h2⟩ := List.append_inj h (by simp [be20_length])
  exact migrationItem_eq_or_collision H (be32_injective h2)

/-- Two queue steps with one result have the same hash before and the same payload hash, or SHA-256
collides. -/
theorem queueStep_eq_or_collision (H : Bytes → Word) {b b' p p' : Word}
    (h : queueStep H b p = queueStep H b' p') :
    (b = b' ∧ p = p') ∨ Collision H (queuePre b p) (queuePre b' p') := by
  by_cases hp : b = b' ∧ p = p'
  · exact Or.inl hp
  · exact Or.inr ⟨fun e => hp (queuePre_injective e), h⟩

/-- Two posted payloads with one payload hash are equal, or SHA-256 collides. -/
theorem payloadHash_eq_or_collision (H : Bytes → Word) {p q : Bytes}
    (h : payloadHash H p = payloadHash H q) : p = q ∨ Collision H p q := by
  by_cases hp : p = q
  · exact Or.inl hp
  · exact Or.inr ⟨hp, h⟩

/-! ### Domain separation between the hashed kinds -/

/-- A deposit nullifier's preimage and a chain binding's never coincide. -/
theorem depositNf_chain_preimages_differ (body : Word) (c : U64) (l : Address) :
    depositNfPre body ≠ chainPre c l :=
  tagged_preimages_differ (a := depositNfDomain) (b := chainDomain) (by simp [domains])
    (by simp [domains]) (by decide) _ _

/-- A deposit nullifier's preimage and a migration item's never coincide. -/
theorem depositNf_migrate_preimages_differ (body : Word) (t : Address) (a n : Word) (m : U64) :
    depositNfPre body ≠ migratePre t a n m :=
  tagged_preimages_differ (a := depositNfDomain) (b := migrateDomain) (by simp [domains])
    (by simp [domains]) (by decide) _ _

/-- A memo hash's preimage and a queue step's never coincide. -/
theorem memo_queue_preimages_differ (memo : Bytes) (b p : Word) : memoPre memo ≠ queuePre b p :=
  tagged_preimages_differ (a := memoDomain) (b := queueDomain) (by simp [domains])
    (by simp [domains]) (by decide) _ _

/-- A migration item's preimage and a chain binding's never coincide. -/
theorem migrate_chain_preimages_differ (t : Address) (a n : Word) (m : U64) (c : U64) (l : Address) :
    migratePre t a n m ≠ chainPre c l :=
  tagged_preimages_differ (a := migrateDomain) (b := chainDomain) (by simp [domains])
    (by simp [domains]) (by decide) _ _

/-- A list's preimage (domain `tacit-v2-list`) is never a deposit nullifier's: a nullifier of the
deposit tree is never a list digest preimage either. -/
theorem list_depositNf_preimages_differ (tag : Byte) (xs : List Bytes) (body : Word) :
    listPreimage tag xs ≠ depositNfPre body :=
  tagged_preimages_differ (a := listDomain) (b := depositNfDomain) (by simp [domains])
    (by simp [domains]) (by decide) _ _

/-- Lists of different tags have different preimages, whatever their records are. -/
theorem listPreimage_tag_differs {t u : Byte} (hne : t ≠ u) (xs ys : List Bytes) :
    listPreimage t xs ≠ listPreimage u ys := by
  intro h
  have h1 := List.append_cancel_left h
  exact hne (List.cons.inj h1).1

/-- Exit records and migration totals are both 96 bytes wide and carry no tag of their own, so two
lists of them, tags 5 and 7, are told apart only by the tag inside the list preimage. -/
theorem exits_totals_preimages_differ (xs ys : List Bytes) :
    listPreimage ⟨5, by decide⟩ xs ≠ listPreimage ⟨7, by decide⟩ ys :=
  listPreimage_tag_differs (by decide) xs ys

/-- Two lists, an exit list and a migration-total list, with one digest are a collision. -/
theorem exits_totals_digest_collision (H : Bytes → Word) (xs ys : List Bytes)
    (h : H (listPreimage ⟨5, by decide⟩ xs) = H (listPreimage ⟨7, by decide⟩ ys)) :
    Collision H (listPreimage ⟨5, by decide⟩ xs) (listPreimage ⟨7, by decide⟩ ys) :=
  ⟨exits_totals_preimages_differ xs ys, h⟩

/-- The two 96-byte record kinds are not told apart by their bytes: this exit record (asset 1, amount 1,
to address 5) is the migration total (successor 1, asset 1, amount 5). Both are records the program
accepts (nonzero address, asset one of the chain's, positive amount). Only the list tag separates
them. -/
theorem exit_total_records_coincide :
    exitRecord ⟨1, by decide⟩ ⟨1, by decide⟩ ⟨5, by decide⟩ =
      migrationTotal ⟨1, by decide⟩ ⟨1, by decide⟩ ⟨5, by decide⟩ := by
  decide

/-! ### Lists and the public statement -/

/-- `BlockData` (lib.rs:868-879): the seven lists a block's public statement commits, as fixed-width
byte records. -/
structure Lists where
  outputs : List Bytes
  nullifiers : List Bytes
  anchors : List Bytes
  deposits : List Bytes
  exits : List Bytes
  migrations : List Bytes
  totals : List Bytes

/-- The list with list-hash tag `t`: 1 outputs, 2 nullifiers, 3 anchors, 4 deposits, 5 exits, 6 moves,
7 successor totals (`apply`, lib.rs:1367-1380). -/
def Lists.items (L : Lists) : Nat → List Bytes
  | 1 => L.outputs
  | 2 => L.nullifiers
  | 3 => L.anchors
  | 4 => L.deposits
  | 5 => L.exits
  | 6 => L.migrations
  | 7 => L.totals
  | _ => []

/-- A tag as the byte `list_hash` writes. -/
def tagOf (t : Nat) : Byte := ⟨t % 256, Nat.mod_lt _ (by decide)⟩

/-- `list_hash(tag, items)` (lib.rs:748-757): SHA-256 of `"tacit-v2-list" ‖ tag ‖ count (u64 BE) ‖
items`, written as `Statement.listPreimage`. -/
def listHash (H : Bytes → Word) (t : Nat) (items : List Bytes) : Word :=
  H (listPreimage (tagOf t) items)

/-- A list of `w`-byte records whose count fits the u64 the digest writes. -/
def Sized (w : Nat) (xs : List Bytes) : Prop := (∀ b ∈ xs, b.length = w) ∧ xs.length < limbLimit

/-- All seven lists have the record width of their tag (`Statement.listWidth`). -/
def Lists.WellFormed (L : Lists) : Prop :=
  Sized (listWidth 1) L.outputs ∧ Sized (listWidth 2) L.nullifiers ∧ Sized (listWidth 3) L.anchors ∧
  Sized (listWidth 4) L.deposits ∧ Sized (listWidth 5) L.exits ∧
  Sized (listWidth 6) L.migrations ∧ Sized (listWidth 7) L.totals

/-- The seven list-digest slots of the public statement are the digests of these lists, tag for tag
(`Statement.listDigestFields`). -/
def Commits (H : Bytes → Word) (p : Public) (L : Lists) : Prop :=
  ∀ f ∈ listDigestFields p, f.2 = (listHash H f.1 (L.items f.1)).val

/-- `Commits` is the seven equalities of `apply` (lib.rs:1367-1380), slot by slot. -/
theorem commits_iff (H : Bytes → Word) (p : Public) (L : Lists) :
    Commits H p L ↔
      p.outputsHash = listHash H 1 L.outputs ∧ p.nullifiersHash = listHash H 2 L.nullifiers ∧
      p.anchorsHash = listHash H 3 L.anchors ∧ p.depositsHash = listHash H 4 L.deposits ∧
      p.exitsHash = listHash H 5 L.exits ∧ p.migrationsHash = listHash H 6 L.migrations ∧
      p.migrationTotalsHash = listHash H 7 L.totals := by
  simp only [Commits, listDigestFields, List.mem_cons, List.not_mem_nil, or_false,
    forall_eq_or_imp, forall_eq, Lists.items, Fin.ext_iff]

/-- A digest of a list of fixed-width records identifies the list, or exhibits a collision of SHA-256. -/
theorem listHash_eq_or_collision (H : Bytes → Word) {t w : Nat} {xs ys : List Bytes}
    (hx : Sized w xs) (hy : Sized w ys) (h : listHash H t xs = listHash H t ys) :
    xs = ys ∨ Collision H (listPreimage (tagOf t) xs) (listPreimage (tagOf t) ys) := by
  by_cases e : xs = ys
  · exact Or.inl e
  · exact Or.inr ⟨fun hp => e (listPreimage_injective hx.1 hy.1 hx.2 hy.2 hp).2, h⟩

/-- The public statement binds the lists: two well-formed list sets that both match one statement's
seven digests are the same lists, or SHA-256 collides. -/
theorem commits_binds (H : Bytes → Word) {p : Public} {L L' : Lists} (hw : L.WellFormed)
    (hw' : L'.WellFormed) (h : Commits H p L) (h' : Commits H p L') :
    L = L' ∨ ∃ x y, Collision H x y := by
  rw [commits_iff] at h h'
  obtain ⟨a1, a2, a3, a4, a5, a6, a7⟩ := h
  obtain ⟨b1, b2, b3, b4, b5, b6, b7⟩ := h'
  obtain ⟨w1, w2, w3, w4, w5, w6, w7⟩ := hw
  obtain ⟨v1, v2, v3, v4, v5, v6, v7⟩ := hw'
  by_cases hc : ∃ x y, Collision H x y
  · exact Or.inr hc
  · have no : ∀ x y, ¬ Collision H x y := fun x y c => hc ⟨x, y, c⟩
    left
    have e1 : L.outputs = L'.outputs := by
      rcases listHash_eq_or_collision H w1 v1 (a1.symm.trans b1) with e | c
      · exact e
      · exact absurd c (no _ _)
    have e2 : L.nullifiers = L'.nullifiers := by
      rcases listHash_eq_or_collision H w2 v2 (a2.symm.trans b2) with e | c
      · exact e
      · exact absurd c (no _ _)
    have e3 : L.anchors = L'.anchors := by
      rcases listHash_eq_or_collision H w3 v3 (a3.symm.trans b3) with e | c
      · exact e
      · exact absurd c (no _ _)
    have e4 : L.deposits = L'.deposits := by
      rcases listHash_eq_or_collision H w4 v4 (a4.symm.trans b4) with e | c
      · exact e
      · exact absurd c (no _ _)
    have e5 : L.exits = L'.exits := by
      rcases listHash_eq_or_collision H w5 v5 (a5.symm.trans b5) with e | c
      · exact e
      · exact absurd c (no _ _)
    have e6 : L.migrations = L'.migrations := by
      rcases listHash_eq_or_collision H w6 v6 (a6.symm.trans b6) with e | c
      · exact e
      · exact absurd c (no _ _)
    have e7 : L.totals = L'.totals := by
      rcases listHash_eq_or_collision H w7 v7 (a7.symm.trans b7) with e | c
      · exact e
      · exact absurd c (no _ _)
    cases L
    cases L'
    simp_all

end Tacit.BlockRecords
