//! TacitBlocks v2's block program: the state transition of the staging ground's chain, which `TacitBlocksV2` lands.
//!
//! It is the live tacit chain's (`contracts/sp1/confidential/tacit-block/common`) with the changes `docs/TACITBLOCKS-V2.md` lists.
//! A block checks many spend proofs and moves one state by all of them:
//! - every nullifier enters the nullifier tree, a sorted list of records in a depth-32 SHA-256 Merkle tree, in ascending order, so a
//!   note spent in this block or in any earlier one cannot be spent again, and the tree is the same whoever builds it from the
//!   published nullifiers;
//! - the block's new notes join the note tree sorted by value, so a note's position does not say which spend made it.
//!
//! What changed from the live program:
//! - the spend relation is a parameter (`Relation`: its proof check, its field and its note tree's hash), so nothing here is tied to
//!   BN254 or to one proof system (`contracts/starfish/spend` is the relation, a Plonky3 AIR over KoalaBear);
//! - four assets, ETH, TAC, DAI and wstETH, each with a share pool as the live chain's TAC: an asset's notes count shares of its pool,
//!   and a spend of notes gives the holders a fee in shares worth at least the asset's least (`MIN_FEE`); what a fee is worth above
//!   the least is a tip, which the block pays to the address it names (`apply`'s `fee_to`) or leaves to the holders;
//! - each asset's pool may be capped, by caps the landing contract's governance sets and the block names (`BlockIn::caps`, word
//!   17), which the contract holds to those in force at the block's time: a block takes a deposit in only while its pool stays
//!   within the cap, and passes a queued one over otherwise (its deposit stays pending, reclaimable);
//! - a spend has two inputs and two outputs of one asset, and its deposit, exit and fee values are public values of its proof, so
//!   there is no commitment to open;
//! - hops into the v1 pool, locks and their claims and the blob path are gone: a spend moves value within the chain, exits it, or
//!   moves it to a successor chain (`Dest::Move`), as the live chain's migrations did, now in any asset: the block publishes each
//!   move as its successor and an item that hides the note there and the value (`migration_item`), and each successor's total in
//!   each asset, which the landing contract credits to it;
//! - a block may pass over the queue's next entries unread, given only their payload hashes (`BlockIn::skipped`), so an entry that
//!   would stop the program, or that one zkVM's run of it refuses and the other's takes, cannot hold the chain; the landing contract
//!   allows that only once the chain is stuck.
//!
//! Each spend's body hash, which its proof binds, is checked against the chain's binding, the spend's asset, outputs and values, the
//! outputs' memo hashes, where its exit goes, the amounts that cross the chain's edge and a salt the spender keeps, so whoever proves
//! the block can change none of them. Deposits and exits are committed as plain records for the landing contract to match and pay.
//! A body is never published; a depositor's body hash is, and its salt keeps anyone from matching it to the outputs it names.
//!
//! A spend's anchor, the note root its inputs are proven against, is checked against the last `RECENT` roots the state remembers;
//! only an older one is listed in `anchors`, for the landing contract to check against the roots it has seen.
//!
//! What the lists cannot hide from whoever proves the block: which nullifiers, outputs, deposit and exit came from the same spend,
//! and each spend's values.

use sha2::digest::generic_array::GenericArray;
use sha2::{Digest, Sha256};
use std::collections::BTreeSet;
use std::sync::OnceLock;

#[cfg(any(test, feature = "tree"))]
pub mod nf_tree;
pub mod relation;
#[cfg(any(test, feature = "testing"))]
pub mod testing;

pub use relation::Relation;

/// Levels of the note tree: room for 2^32 notes.
pub const TREE_DEPTH: usize = 32;
/// Levels of the nullifier tree: room for 2^32 records.
pub const NF_LEVELS: usize = 32;
/// How many of the latest note roots a block accepts as anchors without listing them.
pub const RECENT: usize = 32;
/// `State::to_bytes`: note root, leaf count (u64 BE), the 32 filled nodes, nullifier root, record count, recent roots, chain
/// binding, the queue's position (u64 BE) and its hash there, then each asset's pool and shares in asset order (u64 BE each).
pub const STATE_LEN: usize = 32 + 8 + 32 * TREE_DEPTH + 32 + 8 + 32 * RECENT + 32 + 8 + 32 + 16 * ASSETS;
/// A spend's public values, 32-byte words (`Spend::from_publics`).
pub const PUBLICS: usize = 10;
/// `NfWitness::to_bytes`: low value, low next, low index (u64 BE), low path, slot path.
pub const NF_WITNESS_LEN: usize = 32 + 32 + 8 + 2 * 32 * NF_LEVELS;
/// `NfMember::to_bytes`: the record's next value, its index (u64 BE) and its path.
pub const NF_MEMBER_LEN: usize = 32 + 8 + 32 * NF_LEVELS;
/// Every memo's length: an ML-KEM-768 ciphertext (1,088) ‖ a secp256k1 ephemeral key (33) ‖ the value (8) ‖ a tag (16), padded to a
/// multiple of 128, so a memo's size says nothing of what wrote it. The program never reads inside one; only its hash and size are
/// fixed.
pub const MEMO_LEN: usize = 1152;
/// A deposit record: asset ‖ shares (word) ‖ body hash ‖ amount (word).
pub const DEPOSIT_LEN: usize = 128;
/// An exit record: asset ‖ amount (word) ‖ address (left-padded).
pub const EXIT_LEN: usize = 96;
/// A move to a successor as a block publishes it: the successor's address ‖ the move's item (`migration_item`).
pub const MIGRATION_LEN: usize = 52;
/// A successor's total in one asset for a block: its address (left-padded) ‖ asset ‖ amount (word).
pub const MIGRATION_TOTAL_LEN: usize = 96;
/// A posted spend's header, which the landing contract reads before queueing it: anchor ‖ asset ‖ flags (bit 0: it takes a deposit
/// in; bit 1: it exits), then for a deposit its shares (8) ‖ amount (8) ‖ body hash.
pub const FORCED_HEADER: usize = 32 + 32 + 1;
pub const FORCED_DEPOSIT: usize = 8 + 8 + 32;
/// The landing contract's limit on what one may post: 124 KiB, so a forced spend (at most about 125 KB with its proof, memos and
/// data) is one transaction the public mempool takes (128 KB in all, framing included).
pub const MAX_FORCED_LEN: usize = 126_976;

// ──────────────────── the assets and their share pools ────────────────────
//
// Every asset's notes count shares of that asset's pool: the value behind them all (`Pool::pool`, in value units, 1e-8 of a token)
// over the shares there are (`Pool::shares`), one unit a share while there are none. Value comes in at that rate (a deposit buys
// shares) and leaves at it less EXIT_FEE_BPS (an exit pays out units for shares). A spend of notes pays a fee in shares worth at
// least its asset's MIN_FEE at the rate before its block. The fee's shares end: what they are worth up to the least stays in the
// pool and raises the rate for every holder, and what they are worth above it is a tip, which the block pays out to the address it
// names or leaves in the pool too (`apply`). The exit fee stays in the pool.

/// The assets, as the public word a spend names: ETH 1, TAC 2, DAI 3, wstETH 4. Every per-asset table (`MIN_FEE`, `State::pools`)
/// is in this order.
pub const ASSETS: usize = 4;
pub const ETH_ASSET: [u8; 32] = asset_word(1);
pub const TAC_ASSET: [u8; 32] = asset_word(2);
pub const DAI_ASSET: [u8; 32] = asset_word(3);
pub const WSTETH_ASSET: [u8; 32] = asset_word(4);
/// What an exit leaves in its asset's pool, in basis points of its shares' worth (rounded up).
pub const EXIT_FEE_BPS: u128 = 10;
/// The least a spend of notes pays, in value units, by asset: ETH 0.00001, TAC 0.01, DAI 0.02, wstETH 0.00001. A spend of no notes
/// (a deposit alone) has no least, so its whole fee is a tip.
pub const MIN_FEE: [u128; ASSETS] = [1_000, 1_000_000, 2_000_000, 1_000];
/// Every asset's rate counts this many units of pool and shares that no note holds, by asset: ETH 0.001, TAC 1, DAI 1, wstETH 0.001
/// (a few dollars' worth or less). No deposit or burn can set a share's price alone, what is left in a pool with no shares is not
/// the next depositor's, and the part of every fee these shares earn, which no note can ever take out, stays small.
pub const VIRTUAL: [u128; ASSETS] = [100_000, 100_000_000, 100_000_000, 100_000];
/// An asset's cap when it has none: the most its pool's u64 count holds.
pub const NO_CAP: u64 = u64::MAX;

const STATE_DOMAIN: &[u8] = b"tacit-v2-state";
const LIST_DOMAIN: &[u8] = b"tacit-v2-list";
const CHAIN_DOMAIN: &[u8] = b"tacit-v2-chain";
const QUEUE_DOMAIN: &[u8] = b"tacit-v2-queue";
const MEMO_DOMAIN: &[u8] = b"tacit-v2-memo";
const BODY_DOMAIN: &[u8] = b"tacit-v2-body";
const DEPOSIT_NF_DOMAIN: &[u8] = b"tacit-v2-deposit-nf";
const MIGRATE_DOMAIN: &[u8] = b"tacit-v2-migrate";
const SHA256_IV: [u32; 8] = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];

const fn asset_word(n: u8) -> [u8; 32] {
    let mut w = [0u8; 32];
    w[31] = n;
    w
}

/// The index of the asset a public word names (its number less one), when it is one of the chain's.
pub fn asset_index(w: &[u8; 32]) -> Option<usize> {
    let n = w[31] as usize;
    (w[..31] == [0u8; 31] && (1..=ASSETS).contains(&n)).then(|| n - 1)
}

fn sha256(parts: &[&[u8]]) -> [u8; 32] {
    let mut h = Sha256::new();
    for p in parts {
        h.update(p);
    }
    h.finalize().into()
}

fn word(n: u64) -> [u8; 32] {
    let mut w = [0u8; 32];
    w[24..].copy_from_slice(&n.to_be_bytes());
    w
}

/// The value a 32-byte word holds when it is a u64 (its first 24 bytes zero).
fn word_value(w: &[u8; 32]) -> Option<u64> {
    (w[..24] == [0u8; 24]).then(|| u64::from_be_bytes(w[24..].try_into().unwrap()))
}

fn address_word(a: &[u8; 20]) -> [u8; 32] {
    let mut w = [0u8; 32];
    w[12..].copy_from_slice(a);
    w
}

/// Public word 12: how many queue entries the block passed over unread (u32 big-endian) ‖ who the block's tips are paid to (20) ‖
/// the block's time (u64 big-endian).
pub fn time_word(skipped: u32, fee_to: &[u8; 20], time: u64) -> [u8; 32] {
    let mut w = [0u8; 32];
    w[..4].copy_from_slice(&skipped.to_be_bytes());
    w[4..24].copy_from_slice(fee_to);
    w[24..].copy_from_slice(&time.to_be_bytes());
    w
}

/// Public word 17: the caps the block takes deposits in under, each asset's in asset order (u64 big-endian each, `NO_CAP` for none).
pub fn caps_word(caps: &[u64; ASSETS]) -> [u8; 32] {
    let mut w = [0u8; 32];
    for (a, c) in caps.iter().enumerate() {
        w[8 * a..8 * a + 8].copy_from_slice(&c.to_be_bytes());
    }
    w
}

/// Two assets' pools in one word (public words 13 and 14): the first's pool ‖ its shares ‖ the second's pool ‖ its shares (u64
/// big-endian each).
pub fn pools_word(a: &Pool, b: &Pool) -> [u8; 32] {
    let mut w = [0u8; 32];
    for (i, v) in [a.pool, a.shares, b.pool, b.shares].iter().enumerate() {
        w[8 * i..8 * i + 8].copy_from_slice(&v.to_be_bytes());
    }
    w
}

// ──────────────────── the note tree ────────────────────

/// The note tree as a block carries it: the node at each level that a later leaf pairs with on its left, the leaf count and the root.
#[derive(Clone, Debug, PartialEq)]
pub struct Notes {
    pub filled: [[u8; 32]; TREE_DEPTH],
    pub len: u64,
    pub root: [u8; 32],
}

impl Notes {
    pub fn empty<R: Relation>() -> Notes {
        Notes { filled: [[0u8; 32]; TREE_DEPTH], len: 0, root: R::zeros()[TREE_DEPTH] }
    }

    /// Appends `leaves` in order, one pass per level: about k + 32 hashes for k leaves. The tree is the one built from every leaf, with
    /// the empty subtree's root where nothing is.
    pub fn append<R: Relation>(&mut self, leaves: &[[u8; 32]]) -> Result<(), &'static str> {
        if leaves.is_empty() {
            return Ok(());
        }
        let end = self.len.checked_add(leaves.len() as u64).filter(|e| *e <= 1u64 << TREE_DEPTH).ok_or("note tree full")?;
        let z = R::zeros();
        let mut pos = self.len;
        let mut level = leaves.to_vec();
        for d in 0..TREE_DEPTH {
            let mut up = Vec::with_capacity(level.len() / 2 + 1);
            let mut i = 0;
            if pos & 1 == 1 {
                up.push(R::node(&self.filled[d], &level[0]));
                i = 1;
            }
            while i < level.len() {
                self.filled[d] = level[i];
                up.push(R::node(&level[i], if i + 1 < level.len() { &level[i + 1] } else { &z[d] }));
                i += 2;
            }
            level = up;
            pos >>= 1;
        }
        self.root = level[0];
        self.len = end;
        Ok(())
    }
}

// ──────────────────── the nullifier tree (the live program's, unchanged) ────────────────────

/// The nullifier tree's hash: SHA-256's compression function on the one 64-byte block a ‖ b, from SHA-256's IV. A record and an inner
/// node hash alike; every path is NF_LEVELS long, so a record is only ever read at a leaf.
pub fn h64(a: &[u8; 32], b: &[u8; 32]) -> [u8; 32] {
    let mut block = [0u8; 64];
    block[..32].copy_from_slice(a);
    block[32..].copy_from_slice(b);
    let mut s = SHA256_IV;
    sha2::compress256(&mut s, &[GenericArray::from(block)]);
    let mut out = [0u8; 32];
    for (i, w) in s.iter().enumerate() {
        out[4 * i..4 * i + 4].copy_from_slice(&w.to_be_bytes());
    }
    out
}

/// A record's leaf: its value and the next value up in the list (zero after the largest).
pub fn nf_record(value: &[u8; 32], next: &[u8; 32]) -> [u8; 32] {
    h64(value, next)
}

/// The nullifier tree's empty subtree roots, the empty slot (32 zero bytes) first.
pub fn nf_zeros() -> &'static [[u8; 32]; NF_LEVELS + 1] {
    static Z: OnceLock<[[u8; 32]; NF_LEVELS + 1]> = OnceLock::new();
    Z.get_or_init(|| {
        let mut z = [[0u8; 32]; NF_LEVELS + 1];
        for i in 1..=NF_LEVELS {
            z[i] = h64(&z[i - 1], &z[i - 1]);
        }
        z
    })
}

pub fn nf_root_of(node: &[u8; 32], index: u64, path: &[[u8; 32]]) -> [u8; 32] {
    let mut cur = *node;
    for (d, s) in path.iter().enumerate() {
        cur = if (index >> d) & 1 == 1 { h64(s, &cur) } else { h64(&cur, s) };
    }
    cur
}

/// The tree before any spend: the list's head record (0, 0) at index 0. The landing contract's `NF_GENESIS_ROOT`.
pub fn nf_genesis_root() -> [u8; 32] {
    nf_root_of(&nf_record(&[0u8; 32], &[0u8; 32]), 0, &nf_zeros()[..NF_LEVELS])
}

/// What marking one nullifier spent needs: the record just below it in value order, that record's path, and the path of the first
/// free slot once that record points at the new value.
#[derive(Clone, Debug, PartialEq)]
pub struct NfWitness {
    pub low_value: [u8; 32],
    pub low_next: [u8; 32],
    pub low_index: u64,
    pub low_path: Vec<[u8; 32]>,
    pub slot_path: Vec<[u8; 32]>,
}

impl NfWitness {
    pub fn to_bytes(&self) -> Vec<u8> {
        let mut b = Vec::with_capacity(NF_WITNESS_LEN);
        b.extend_from_slice(&self.low_value);
        b.extend_from_slice(&self.low_next);
        b.extend_from_slice(&self.low_index.to_be_bytes());
        for s in self.low_path.iter().chain(&self.slot_path) {
            b.extend_from_slice(s);
        }
        b
    }

    pub fn from_bytes(b: &[u8]) -> Option<NfWitness> {
        if b.len() != NF_WITNESS_LEN {
            return None;
        }
        let path = |at: usize| -> Vec<[u8; 32]> { b[at..at + 32 * NF_LEVELS].chunks(32).map(|c| c.try_into().unwrap()).collect() };
        Some(NfWitness {
            low_value: b[..32].try_into().ok()?,
            low_next: b[32..64].try_into().ok()?,
            low_index: u64::from_be_bytes(b[64..72].try_into().ok()?),
            low_path: path(72),
            slot_path: path(72 + 32 * NF_LEVELS),
        })
    }
}

/// Marks `v` spent in the tree with root `root` and `size` records: the record below `v` must point past it, so `v` is not in the
/// list. That record then points at `v`, and `v`'s own record takes slot `size`.
pub fn nf_insert(root: &[u8; 32], size: u64, v: &[u8; 32], w: &NfWitness) -> Result<[u8; 32], &'static str> {
    if *v == [0u8; 32] {
        return Err("zero nullifier");
    }
    if size >= 1u64 << NF_LEVELS {
        return Err("nullifier tree full");
    }
    if w.low_path.len() != NF_LEVELS || w.slot_path.len() != NF_LEVELS {
        return Err("nullifier path length");
    }
    if w.low_index >= size || nf_root_of(&nf_record(&w.low_value, &w.low_next), w.low_index, &w.low_path) != *root {
        return Err("the record below the nullifier is not in the tree");
    }
    if !(w.low_value < *v && (w.low_next == [0u8; 32] || *v < w.low_next)) {
        return Err("nullifier already spent");
    }
    let pointed = nf_root_of(&nf_record(&w.low_value, v), w.low_index, &w.low_path);
    if nf_root_of(&[0u8; 32], size, &w.slot_path) != pointed {
        return Err("the free slot's path is not the tree's");
    }
    Ok(nf_root_of(&nf_record(v, &w.low_next), size, &w.slot_path))
}

/// That a value is already in the nullifier tree: its own record's next value, index and path.
#[derive(Clone, Debug, PartialEq)]
pub struct NfMember {
    pub next: [u8; 32],
    pub index: u64,
    pub path: Vec<[u8; 32]>,
}

impl NfMember {
    pub fn to_bytes(&self) -> Vec<u8> {
        let mut b = Vec::with_capacity(NF_MEMBER_LEN);
        b.extend_from_slice(&self.next);
        b.extend_from_slice(&self.index.to_be_bytes());
        for s in &self.path {
            b.extend_from_slice(s);
        }
        b
    }

    pub fn from_bytes(b: &[u8]) -> Option<NfMember> {
        if b.len() != NF_MEMBER_LEN {
            return None;
        }
        Some(NfMember { next: b[..32].try_into().ok()?, index: u64::from_be_bytes(b[32..40].try_into().ok()?), path: b[40..].chunks(32).map(|c| c.try_into().unwrap()).collect() })
    }
}

/// Whether `v` is one of the values of the tree with root `root` and `size` records.
pub fn nf_member(root: &[u8; 32], size: u64, v: &[u8; 32], w: &NfMember) -> bool {
    *v != [0u8; 32] && w.index < size && w.path.len() == NF_LEVELS && nf_root_of(&nf_record(v, &w.next), w.index, &w.path) == *root
}

// ──────────────────── spends ────────────────────

/// One spend proof's public values, in this order: the note root its inputs are proven against (zero for a spend of no notes), its
/// body hash, its asset (one of `ASSETS`), two nullifiers, two output leaves, and its deposit, exit and fee values (u64 words). An
/// empty input slot has nullifier 0 and an empty output slot leaf 0. Values count shares of the asset's pool.
#[derive(Clone, Debug, PartialEq)]
pub struct Spend {
    pub root: [u8; 32],
    pub body: [u8; 32],
    pub asset: [u8; 32],
    pub nf: [[u8; 32]; 2],
    pub out: [[u8; 32]; 2],
    pub dep: u64,
    pub exit: u64,
    pub fee: u64,
}

impl Spend {
    /// The spend these words state, when its root, nullifiers and leaves are the relation's canonical values, its body hash is one
    /// (`body_hash`), its asset is one of the chain's, and its values are u64 words.
    pub fn from_publics<R: Relation>(p: &[[u8; 32]; PUBLICS]) -> Option<Spend> {
        if [0, 3, 4, 5, 6].iter().any(|&i| !R::canonical(&p[i])) || !is_body_hash(&p[1]) || asset_index(&p[2]).is_none() {
            return None;
        }
        Some(Spend { root: p[0], body: p[1], asset: p[2], nf: [p[3], p[4]], out: [p[5], p[6]], dep: word_value(&p[7])?, exit: word_value(&p[8])?, fee: word_value(&p[9])? })
    }

    pub fn publics(&self) -> [[u8; 32]; PUBLICS] {
        [self.root, self.body, self.asset, self.nf[0], self.nf[1], self.out[0], self.out[1], word(self.dep), word(self.exit), word(self.fee)]
    }

    pub fn live_nullifiers(&self) -> Vec<[u8; 32]> {
        self.nf.iter().copied().filter(|x| *x != [0u8; 32]).collect()
    }

    /// What the spend uses up for good, each entering the nullifier tree: its notes' nullifiers and, for a spend that takes a deposit
    /// in, the deposit's (`deposit_nullifier`), so no spend takes a deposit twice (nor a block holding it twice, as its own and as a
    /// queued entry).
    pub fn spent_keys(&self) -> Vec<[u8; 32]> {
        let mut k = self.live_nullifiers();
        if self.dep > 0 {
            k.push(deposit_nullifier(&self.body));
        }
        k
    }
}

/// A deposit's nullifier: SHA-256("tacit-v2-deposit-nf" ‖ the body hash of the one spend the deposit was made for).
pub fn deposit_nullifier(body: &[u8; 32]) -> [u8; 32] {
    sha256(&[DEPOSIT_NF_DOMAIN, body])
}

/// Where a spend's exit goes: nowhere, an address on Ethereum (credited by the landing contract; `withdraw` pays it), or a successor
/// chain at `to`, as a move that makes `note` there (the successor's own format: 32 bytes this chain never reads). A move is paid as
/// an exit is, less the same exit fee, but published only as its item (`migration_item`, which hides the note and the value) and in
/// its successor's total for the asset, which the landing contract credits to the successor and records by height for it.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub enum Dest {
    #[default]
    None,
    Address([u8; 20]),
    Move { to: [u8; 20], note: [u8; 32] },
}

impl Dest {
    pub fn to_bytes(&self) -> Vec<u8> {
        match self {
            Dest::None => vec![0],
            Dest::Address(a) => [&[1u8][..], a].concat(),
            Dest::Move { to, note } => [&[2u8][..], to, note].concat(),
        }
    }

    /// The destination `to_bytes` wrote at the start of `b`, and how many bytes it took.
    pub fn from_prefix(b: &[u8]) -> Option<(Dest, usize)> {
        match *b.first()? {
            0 => Some((Dest::None, 1)),
            1 => Some((Dest::Address(b.get(1..21)?.try_into().ok()?), 21)),
            2 => Some((Dest::Move { to: b.get(1..21)?.try_into().ok()?, note: b.get(21..53)?.try_into().ok()? }, 53)),
            _ => None,
        }
    }
}

/// What a block takes about a spend besides its proof: the rest of its body. A wallet derives the salt from its own secret and the
/// spend, so the spend is found again from the keys alone.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct SpendData {
    /// Each output's memo hash (`memo_hash`), zero for an empty output.
    pub memo_hashes: [[u8; 32]; 2],
    pub dest: Dest,
    /// What crosses the chain's edge, in the asset's value units: [paid in by the deposit, paid out by the exit], against the shares
    /// the deposit and exit values count.
    pub amounts: [u64; 2],
    pub salt: [u8; 32],
}

impl SpendData {
    pub fn to_bytes(&self) -> Vec<u8> {
        let mut b = self.memo_hashes.concat();
        b.extend(self.dest.to_bytes());
        b.extend_from_slice(&self.amounts[0].to_be_bytes());
        b.extend_from_slice(&self.amounts[1].to_be_bytes());
        b.extend_from_slice(&self.salt);
        b
    }

    pub fn from_bytes(b: &[u8]) -> Option<SpendData> {
        let mut d = SpendData::default();
        for (i, m) in d.memo_hashes.iter_mut().enumerate() {
            m.copy_from_slice(b.get(32 * i..32 * i + 32)?);
        }
        let (dest, n) = Dest::from_prefix(b.get(64..)?)?;
        let at = 64 + n;
        if b.len() != at + 16 + 32 {
            return None;
        }
        d.dest = dest;
        d.amounts = [u64::from_be_bytes(b[at..at + 8].try_into().ok()?), u64::from_be_bytes(b[at + 8..at + 16].try_into().ok()?)];
        d.salt.copy_from_slice(&b[at + 16..]);
        Some(d)
    }
}

/// A spend's body, which its proof binds by its hash (public word 1): the chain's binding, the spend's asset, output leaves and
/// deposit, exit and fee values, each output's memo hash, where the exit goes, the amounts that cross the chain's edge, and the
/// spender's salt. A deposit names its spend's body hash, so it names this whole spend and no other.
pub fn body_bytes(chain: &[u8; 32], s: &Spend, d: &SpendData) -> Vec<u8> {
    let mut b = BODY_DOMAIN.to_vec();
    b.extend_from_slice(chain);
    b.extend_from_slice(&s.asset);
    for o in &s.out {
        b.extend_from_slice(o);
    }
    for v in [s.dep, s.exit, s.fee] {
        b.extend_from_slice(&v.to_be_bytes());
    }
    for m in &d.memo_hashes {
        b.extend_from_slice(m);
    }
    b.extend(d.dest.to_bytes());
    b.extend_from_slice(&d.amounts[0].to_be_bytes());
    b.extend_from_slice(&d.amounts[1].to_be_bytes());
    b.extend_from_slice(&d.salt);
    b
}

/// A body's hash as the relation takes it: SHA-256 with the top two bits of each 4-byte word cleared, so each is one value of a
/// 31-bit field (240 bits in all).
pub fn body_hash(body: &[u8]) -> [u8; 32] {
    let mut h = sha256(&[body]);
    for i in 0..8 {
        h[4 * i] &= 0x3f;
    }
    h
}

fn is_body_hash(w: &[u8; 32]) -> bool {
    (0..8).all(|i| w[4 * i] & 0xc0 == 0)
}

/// The binding a deployment's spends carry: SHA-256("tacit-v2-chain" ‖ chain id (32-byte BE) ‖ the landing contract), which the
/// contract derives for itself, so no two deployments share one.
pub fn chain_binding(chain_id: u64, lander: &[u8; 20]) -> [u8; 32] {
    sha256(&[CHAIN_DOMAIN, &word(chain_id), lander])
}

/// The hash a body carries for an output's memo.
pub fn memo_hash(memo: &[u8]) -> [u8; 32] {
    sha256(&[MEMO_DOMAIN, memo])
}

/// The deposit record a block publishes and the landing contract looks up by its keccak256: asset ‖ shares ‖ body hash ‖ amount.
pub fn deposit_record(asset: &[u8; 32], shares: u64, body: &[u8; 32], amount: u64) -> [u8; DEPOSIT_LEN] {
    [&asset[..], &word(shares), body, &word(amount)].concat().try_into().unwrap()
}

/// The exit record a block publishes: asset ‖ amount ‖ address (left-padded).
pub fn exit_record(asset: &[u8; 32], amount: u64, to: &[u8; 20]) -> [u8; EXIT_LEN] {
    [&asset[..], &word(amount), &address_word(to)].concat().try_into().unwrap()
}

/// What a move publishes besides its successor: SHA-256("tacit-v2-migrate" ‖ to ‖ asset ‖ note ‖ amount (u64 BE)). It binds the
/// note the successor makes and the value units it is worth, and shows neither: a successor makes the note from it once shown the
/// note and the amount, each item once, and its totals bound what it makes from a block.
pub fn migration_item(to: &[u8; 20], asset: &[u8; 32], note: &[u8; 32], amount: u64) -> [u8; 32] {
    sha256(&[MIGRATE_DOMAIN, to, asset, note, &amount.to_be_bytes()])
}

/// A move as a block publishes it: its successor ‖ its item.
pub fn migration_record(to: &[u8; 20], asset: &[u8; 32], note: &[u8; 32], amount: u64) -> [u8; MIGRATION_LEN] {
    [&to[..], &migration_item(to, asset, note, amount)].concat().try_into().unwrap()
}

/// A successor's total in an asset for a block: its address (left-padded) ‖ asset ‖ amount.
pub fn migration_total(to: &[u8; 20], asset: &[u8; 32], amount: u64) -> [u8; MIGRATION_TOTAL_LEN] {
    [&address_word(to), &asset[..], &word(amount)].concat().try_into().unwrap()
}

// ──────────────────── the state ────────────────────

/// One asset's share pool: the value units behind all of its notes and the shares they count. Its pricing takes the asset's index
/// (its number less one), whose VIRTUAL the rate counts: the block program checks every spend with `covers`, `pays` and `tip`, and
/// `bought`, `paid_out` and `least_fee` give the most or the least those checks take, so a wallet builds with the same arithmetic.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Pool {
    pub pool: u64,
    pub shares: u64,
}

impl Pool {
    /// The rate as (pool, shares), each with the asset's VIRTUAL added. The pool is never below the shares (a share is worth at least
    /// a unit: deposits pay at least the rate, exits and tips take at most it), so this rate is at most the plain one, and every exit
    /// and tip it prices is paid from the pool.
    pub fn rate(&self, asset: usize) -> (u128, u128) {
        (self.pool as u128 + VIRTUAL[asset], self.shares as u128 + VIRTUAL[asset])
    }

    /// Whether `paid` units buy `shares`: paid / shares >= pool / shares there are.
    pub fn covers(&self, asset: usize, paid: u64, shares: u64) -> bool {
        let (p, s) = self.rate(asset);
        matches!((paid as u128).checked_mul(s).zip((shares as u128).checked_mul(p)), Some((a, b)) if a >= b)
    }

    /// Whether `shares` may pay out `paid` units: no more than their worth less EXIT_FEE_BPS of it, rounded up (all scaled by the
    /// shares count of the rate).
    pub fn pays(&self, asset: usize, paid: u64, shares: u64) -> bool {
        let (p, s) = self.rate(asset);
        let Some(worth) = (shares as u128).checked_mul(p) else { return false };
        matches!((paid as u128).checked_mul(s), Some(a) if a <= worth - exit_fee(worth))
    }

    /// The tip `fee` shares make, paid as an exit of what they are worth above `min` units at the rate: that worth less EXIT_FEE_BPS
    /// of it (rounded up), in whole units rounded down. The exit fee stays in the pool, so a fee tipped back to its own spender
    /// leaves the holders what an exit of the same value would. Err when the shares are worth less than `min`, or when their worth is
    /// past what the counts hold.
    pub fn tip(&self, asset: usize, fee: u64, min: u128) -> Result<u64, &'static str> {
        let (p, s) = self.rate(asset);
        let too_much = "a fee worth more than the counts hold";
        let worth = (fee as u128).checked_mul(p).ok_or(too_much)?;
        let above = worth.checked_sub(min.checked_mul(s).ok_or(too_much)?).ok_or("a spend of notes pays less than the least fee")?;
        u64::try_from((above - exit_fee(above)) / s).map_err(|_| too_much)
    }

    /// The fewest units `shares` cost (`covers`): their worth at the rate, rounded up. A deposit pays at least this, the pool takes in
    /// this much, and the rest of what was paid is the depositor's again (TacitBlocksV2 computes the same, from the pool counts of the
    /// block it lands on). None when it is past u64.
    pub fn cost(&self, asset: usize, shares: u64) -> Option<u64> {
        let (p, s) = self.rate(asset);
        u64::try_from((shares as u128).checked_mul(p)?.div_ceil(s)).ok()
    }

    /// The most shares `paid` units buy (`covers`), none when `paid` is past what the counts hold.
    pub fn bought(&self, asset: usize, paid: u64) -> u64 {
        let (p, s) = self.rate(asset);
        (paid as u128).checked_mul(s).map_or(0, |x| u64::try_from(x / p).unwrap_or(u64::MAX))
    }

    /// The most units an exit of `shares` pays out (`pays`), none when their worth is past what the counts hold.
    pub fn paid_out(&self, asset: usize, shares: u64) -> u64 {
        let (p, s) = self.rate(asset);
        (shares as u128).checked_mul(p).map_or(0, |worth| u64::try_from((worth - exit_fee(worth)) / s).unwrap_or(u64::MAX))
    }

    /// The fewest shares a spend of the asset's notes pays as its fee: worth its MIN_FEE (`tip`).
    pub fn least_fee(&self, asset: usize) -> u64 {
        let (p, s) = self.rate(asset);
        u64::try_from((MIN_FEE[asset] * s).div_ceil(p)).unwrap_or(u64::MAX)
    }
}

/// What an exit leaves in the pool of a worth scaled by the rate's shares count: EXIT_FEE_BPS of it, rounded up.
fn exit_fee(worth: u128) -> u128 {
    worth / 10_000 * EXIT_FEE_BPS + (worth % 10_000 * EXIT_FEE_BPS).div_ceil(10_000)
}

/// What a block moves: the note tree, the nullifier tree's root and record count, the last `RECENT` note roots, newest last (an
/// unused slot is zero, which no note root is), the chain's binding, which every spend's body carries so a spend made for one
/// deployment is void on another, the landing contract's queue as far as the chain has taken it, and every asset's pool.
#[derive(Clone, Debug, PartialEq)]
pub struct State {
    pub notes: Notes,
    pub nf_root: [u8; 32],
    pub nf_size: u64,
    pub recent: [[u8; 32]; RECENT],
    pub chain: [u8; 32],
    pub queue_len: u64,
    pub queue_hash: [u8; 32],
    /// In asset order.
    pub pools: [Pool; ASSETS],
}

impl State {
    /// The state before any block, for a chain bound to `chain`: the landing contract's genesis.
    pub fn genesis<R: Relation>(chain: [u8; 32]) -> State {
        let mut s = State { notes: Notes::empty::<R>(), nf_root: nf_genesis_root(), nf_size: 1, recent: [[0u8; 32]; RECENT], chain, queue_len: 0, queue_hash: [0u8; 32], pools: [Pool::default(); ASSETS] };
        s.remember(s.notes.root);
        s
    }

    /// Keeps `root` as the newest recent root, dropping the oldest (a root already newest is kept once).
    pub fn remember(&mut self, root: [u8; 32]) {
        if self.recent[RECENT - 1] != root {
            self.recent.rotate_left(1);
            self.recent[RECENT - 1] = root;
        }
    }

    pub fn knows(&self, root: &[u8; 32]) -> bool {
        *root != [0u8; 32] && self.recent.contains(root)
    }

    pub fn to_bytes(&self) -> Vec<u8> {
        let mut b = Vec::with_capacity(STATE_LEN);
        b.extend_from_slice(&self.notes.root);
        b.extend_from_slice(&self.notes.len.to_be_bytes());
        for f in &self.notes.filled {
            b.extend_from_slice(f);
        }
        b.extend_from_slice(&self.nf_root);
        b.extend_from_slice(&self.nf_size.to_be_bytes());
        for r in &self.recent {
            b.extend_from_slice(r);
        }
        b.extend_from_slice(&self.chain);
        b.extend_from_slice(&self.queue_len.to_be_bytes());
        b.extend_from_slice(&self.queue_hash);
        for p in &self.pools {
            b.extend_from_slice(&p.pool.to_be_bytes());
            b.extend_from_slice(&p.shares.to_be_bytes());
        }
        b
    }

    pub fn from_bytes(b: &[u8]) -> Option<State> {
        if b.len() != STATE_LEN {
            return None;
        }
        let w = |at: usize| -> [u8; 32] { b[at..at + 32].try_into().unwrap() };
        let u = |at: usize| -> u64 { u64::from_be_bytes(b[at..at + 8].try_into().unwrap()) };
        let mut filled = [[0u8; 32]; TREE_DEPTH];
        for (d, f) in filled.iter_mut().enumerate() {
            *f = w(40 + 32 * d);
        }
        let at = 40 + 32 * TREE_DEPTH;
        let mut recent = [[0u8; 32]; RECENT];
        for (i, r) in recent.iter_mut().enumerate() {
            *r = w(at + 40 + 32 * i);
        }
        let at = at + 40 + 32 * RECENT;
        Some(State {
            notes: Notes { filled, len: u(32), root: w(0) },
            nf_root: w(40 + 32 * TREE_DEPTH),
            nf_size: u(72 + 32 * TREE_DEPTH),
            recent,
            chain: w(at),
            queue_len: u(at + 32),
            queue_hash: w(at + 40),
            pools: core::array::from_fn(|a| Pool { pool: u(at + 72 + 16 * a), shares: u(at + 80 + 16 * a) }),
        })
    }

    pub fn digest(&self) -> [u8; 32] {
        sha256(&[STATE_DOMAIN, self.to_bytes().as_slice()])
    }
}

/// SHA-256("tacit-v2-list" ‖ tag ‖ count (u64 BE) ‖ items…).
pub fn list_hash<T: AsRef<[u8]>>(tag: u8, items: &[T]) -> [u8; 32] {
    let mut h = Sha256::new();
    h.update(LIST_DOMAIN);
    h.update([tag]);
    h.update((items.len() as u64).to_be_bytes());
    for x in items {
        h.update(x.as_ref());
    }
    h.finalize().into()
}


/// What a block proof commits, as eighteen 32-byte words (`encode`), in the landing contract's order. How many spends a block holds
/// is not among them, and each list's length is in its hash.
#[derive(Clone, Debug, PartialEq)]
pub struct BlockOut {
    /// State digests before and after.
    pub prev: [u8; 32],
    pub next: [u8; 32],
    /// Note roots before and after.
    pub prev_root: [u8; 32],
    pub next_root: [u8; 32],
    pub outputs_hash: [u8; 32],
    pub nullifiers_hash: [u8; 32],
    pub anchors_hash: [u8; 32],
    pub deposits_hash: [u8; 32],
    pub exits_hash: [u8; 32],
    /// The spend relation's id (`Relation::ID`).
    pub relation: [u8; 32],
    /// How far through the landing contract's queue the chain is after the block, and the queue's hash there: the contract checks the
    /// hash against its own and that nothing left in the queue is overdue.
    pub queue_len: u64,
    pub queue_hash: [u8; 32],
    /// How many of the entries the block reached it passed over unread, the first ones (word 12's first four bytes): the landing
    /// contract allows that only once the chain is stuck, and only of entries overdue by the block's time.
    pub skipped: u32,
    /// The time the block names (unix seconds): it lands only from it to an hour after, and the queue's overdue entries are those
    /// posted FORCE_DELAY before it.
    pub time: u64,
    /// Who the block's tips are paid to (word 12, beside the time), so a copy of the landing cannot take them; zero leaves them in
    /// the pools.
    pub fee_to: [u8; 20],
    /// Every asset's pool and shares after the block, in asset order (words 13 and 14): what each share is worth, for anyone to
    /// read. The landing contract holds each pool to what it keeps for that asset's notes.
    pub pools: [Pool; ASSETS],
    /// The hashes of the block's moves to successors (`BlockData::migrations`) and of their totals (`BlockData::migration_totals`),
    /// words 15 and 16.
    pub migrations_hash: [u8; 32],
    pub migration_totals_hash: [u8; 32],
    /// The caps the block took deposits in under (`BlockIn::caps`), word 17: the landing contract holds them to those in force at the
    /// block's time.
    pub caps: [u64; ASSETS],
}

pub const BLOCK_WORDS: usize = 18;

impl BlockOut {
    pub fn words(&self) -> [[u8; 32]; BLOCK_WORDS] {
        [
            self.prev,
            self.next,
            self.prev_root,
            self.next_root,
            self.outputs_hash,
            self.nullifiers_hash,
            self.anchors_hash,
            self.deposits_hash,
            self.exits_hash,
            self.relation,
            word(self.queue_len),
            self.queue_hash,
            time_word(self.skipped, &self.fee_to, self.time),
            pools_word(&self.pools[0], &self.pools[1]),
            pools_word(&self.pools[2], &self.pools[3]),
            self.migrations_hash,
            self.migration_totals_hash,
            caps_word(&self.caps),
        ]
    }

    pub fn encode(&self) -> Vec<u8> {
        self.words().concat()
    }

    /// The block whose words `b` is, when it is exactly eighteen words that `encode` could write.
    pub fn decode(b: &[u8]) -> Option<BlockOut> {
        if b.len() != 32 * BLOCK_WORDS {
            return None;
        }
        let w = |i: usize| -> [u8; 32] { b[32 * i..32 * i + 32].try_into().unwrap() };
        let u = |at: usize| -> u64 { u64::from_be_bytes(b[at..at + 8].try_into().unwrap()) };
        let t = w(12);
        Some(BlockOut {
            prev: w(0),
            next: w(1),
            prev_root: w(2),
            next_root: w(3),
            outputs_hash: w(4),
            nullifiers_hash: w(5),
            anchors_hash: w(6),
            deposits_hash: w(7),
            exits_hash: w(8),
            relation: w(9),
            queue_len: word_value(&w(10))?,
            queue_hash: w(11),
            skipped: u32::from_be_bytes(t[..4].try_into().unwrap()),
            time: u(32 * 12 + 24),
            fee_to: t[4..24].try_into().unwrap(),
            pools: core::array::from_fn(|a| Pool { pool: u(32 * 13 + 16 * a), shares: u(32 * 13 + 16 * a + 8) }),
            migrations_hash: w(15),
            migration_totals_hash: w(16),
            caps: core::array::from_fn(|a| u(32 * 17 + 8 * a)),
        })
    }
}

/// The lists a block's hashes commit, in committed order: what a lander publishes so anyone can rebuild the state (outputs join the
/// note tree in this order, nullifiers the nullifier tree in this order) and find their notes. Every list is sorted, so its order says
/// nothing of which spend an entry came from.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct BlockData {
    /// New notes in the order they join the tree: leaf ‖ the hash of its memo (the memo itself is published beside it).
    pub outputs: Vec<[u8; 64]>,
    pub nullifiers: Vec<[u8; 32]>,
    /// Distinct anchors older than the state's recent roots.
    pub anchors: Vec<[u8; 32]>,
    pub deposits: Vec<[u8; DEPOSIT_LEN]>,
    pub exits: Vec<[u8; EXIT_LEN]>,
    /// Moves to successors (`migration_record`), sorted, and each successor's total in each asset (`migration_total`), sorted.
    pub migrations: Vec<[u8; MIGRATION_LEN]>,
    pub migration_totals: Vec<[u8; MIGRATION_TOTAL_LEN]>,
}

// ──────────────────── the forced-spend queue ────────────────────

/// The queue's hash after one more posted spend: SHA-256("tacit-v2-queue" ‖ the hash before ‖ SHA-256(what was posted)), as the
/// landing contract chains it.
pub fn queue_step(before: &[u8; 32], payload_hash: &[u8; 32]) -> [u8; 32] {
    sha256(&[QUEUE_DOMAIN, before, payload_hash])
}

/// SHA-256 of what was posted to the queue.
pub fn payload_hash(p: &[u8]) -> [u8; 32] {
    sha256(&[p])
}

/// A posted spend in parts: the header the landing contract checked before queueing it, then the spend's public values, its proof
/// (u32 BE length, then the bytes), a memo for each output slot (MEMO_LEN bytes; an empty output's is ignored) and the rest of its
/// data after the memo hashes, which the memos give. The memos ride along so that whoever lands the block can publish them.
#[derive(Clone, Debug)]
pub struct Forced<'a> {
    pub anchor: [u8; 32],
    pub asset: [u8; 32],
    pub flags: u8,
    /// For a deposit (flags bit 0): its shares, amount and body hash.
    pub deposit: Option<(u64, u64, [u8; 32])>,
    pub publics: [[u8; 32]; PUBLICS],
    /// Where the proof lies in the posted bytes.
    pub proof: (usize, usize),
    pub memos: [&'a [u8]; 2],
    pub data: SpendData,
}

/// The parts of posted bytes, when they are a spend's.
pub fn forced_parts(p: &[u8]) -> Option<Forced<'_>> {
    if p.len() < FORCED_HEADER || p.len() > MAX_FORCED_LEN {
        return None;
    }
    let flags = p[64];
    if flags & !3 != 0 {
        return None;
    }
    let mut at = FORCED_HEADER;
    let deposit = if flags & 1 != 0 {
        let d = p.get(at..at + FORCED_DEPOSIT)?;
        at += FORCED_DEPOSIT;
        Some((u64::from_be_bytes(d[..8].try_into().ok()?), u64::from_be_bytes(d[8..16].try_into().ok()?), d[16..].try_into().ok()?))
    } else {
        None
    };
    let mut publics = [[0u8; 32]; PUBLICS];
    for (i, w) in publics.iter_mut().enumerate() {
        w.copy_from_slice(p.get(at + 32 * i..at + 32 * i + 32)?);
    }
    at += 32 * PUBLICS;
    let n = u32::from_be_bytes(p.get(at..at + 4)?.try_into().ok()?) as usize;
    let end = (at + 4).checked_add(n).filter(|e| *e <= p.len())?;
    let proof = (at + 4, end);
    at = end;
    let memos: [&[u8]; 2] = [p.get(at..at + MEMO_LEN)?, p.get(at + MEMO_LEN..at + 2 * MEMO_LEN)?];
    at += 2 * MEMO_LEN;
    let mut rest = Vec::with_capacity(64 + p.len() - at);
    for (i, m) in memos.iter().enumerate() {
        rest.extend(if publics[5 + i] == [0u8; 32] { [0u8; 32] } else { memo_hash(m) });
    }
    rest.extend_from_slice(&p[at..]);
    let data = SpendData::from_bytes(&rest)?;
    Some(Forced { anchor: p[..32].try_into().ok()?, asset: p[32..64].try_into().ok()?, flags, deposit, publics, proof, memos, data })
}

impl Forced<'_> {
    /// Whether the header says what the spend does: its anchor (zero for a spend of no notes), its asset, whether it exits, and
    /// whether it takes a deposit in and which (the shares it buys, its amount and the spend's body hash).
    pub fn matches(&self, s: &Spend) -> bool {
        self.anchor == s.root
            && self.asset == s.asset
            && (self.flags & 2 != 0) == (s.exit > 0)
            && match self.deposit {
                None => s.dep == 0,
                Some((shares, amount, body)) => s.dep > 0 && shares == s.dep && amount == self.data.amounts[0] && body == s.body,
            }
    }
}

/// What posting a spend takes: its header for `s`, then everything `forced_parts` reads back. The memos' hashes must be the data's.
pub fn forced_payload(s: &Spend, proof: &[u8], memos: [&[u8]; 2], d: &SpendData) -> Vec<u8> {
    let mut b = [s.root, s.asset].concat();
    b.push((s.dep > 0) as u8 | ((s.exit > 0) as u8) << 1);
    if s.dep > 0 {
        b.extend_from_slice(&s.dep.to_be_bytes());
        b.extend_from_slice(&d.amounts[0].to_be_bytes());
        b.extend_from_slice(&s.body);
    }
    b.extend(s.publics().concat());
    b.extend_from_slice(&(proof.len() as u32).to_be_bytes());
    b.extend_from_slice(proof);
    for m in memos {
        b.extend_from_slice(m);
    }
    b.extend_from_slice(&d.to_bytes()[64..]);
    b
}

/// A spend from the landing contract's queue (`force`), as a block sees it before looking at its proof: the hash of what was posted,
/// and the spend, when the bytes are one, its header says what it does, none of its notes is spent, and its body checks out.
#[derive(Clone, Debug)]
pub struct Posted {
    pub payload_hash: [u8; 32],
    pub candidate: Option<Candidate>,
}

/// The spend posted bytes carry, when they are one whose header says what it does: a spend a block may take, whose keys the builder
/// answers for.
pub fn forced_spend<R: Relation>(payload: &[u8]) -> Option<(Spend, Forced<'_>)> {
    let f = forced_parts(payload)?;
    let s = Spend::from_publics::<R>(&f.publics)?;
    f.matches(&s).then_some((s, f))
}

/// A posted spend that only its proof and the spends before it in the block decide on.
#[derive(Clone, Debug)]
pub struct Candidate {
    pub publics: [[u8; 32]; PUBLICS],
    /// Where its proof lies in the posted bytes.
    pub proof: (usize, usize),
    effects: Effects,
}

/// What a block learns of posted bytes before the proof in them, the cheap checks first, so that bytes no block could take cost a
/// block next to nothing: that they are a spend whose header says what it does, that none of its notes is in the tree (`members`, the
/// builder's answers for its keys; none for anything else), and that its body checks out. Err: a wrong answer, which refuses the block.
pub fn posted<R: Relation>(prev: &State, payload: &[u8], members: &[Option<NfMember>]) -> Result<Posted, String> {
    let payload_hash = payload_hash(payload);
    let none = Posted { payload_hash, candidate: None };
    let Some((spend, f)) = forced_spend::<R>(payload) else {
        return if members.is_empty() { Ok(none) } else { Err("answers for bytes that are no spend a block takes".into()) };
    };
    let keys = spend.spent_keys();
    if members.len() != keys.len() {
        return Err(format!("{} answers for {} notes", members.len(), keys.len()));
    }
    let mut spent = false;
    for (k, m) in keys.iter().zip(members) {
        if let Some(m) = m {
            if !nf_member(&prev.nf_root, prev.nf_size, k, m) {
                return Err("a note said to be spent is not in the tree".into());
            }
            spent = true;
        }
    }
    if spent {
        return Ok(none);
    }
    Ok(match effects(prev, &spend, &f.data) {
        Ok(effects) => Posted { payload_hash, candidate: Some(Candidate { publics: f.publics, proof: f.proof, effects }) },
        Err(_) => none,
    })
}

/// Which posted spends a block takes, in queue order: a candidate none of whose keys a spend before it in the block uses (the block's
/// own come first) and whose proof verifies, which `verifies(j, candidate)` says and is asked only of those.
pub fn take(spends: &[Spend], posted: &[Posted], mut verifies: impl FnMut(usize, &Candidate) -> bool) -> Vec<bool> {
    let mut used: BTreeSet<[u8; 32]> = spends.iter().flat_map(|s| s.spent_keys()).collect();
    posted
        .iter()
        .enumerate()
        .map(|(j, p)| {
            let Some(c) = &p.candidate else { return false };
            if c.effects.nullifiers.iter().any(|x| used.contains(x)) || !verifies(j, c) {
                return false;
            }
            used.extend(c.effects.nullifiers.iter().copied());
            true
        })
        .collect()
}

// ──────────────────── what a spend does ────────────────────

/// What a spend does to a block once its body checks out: the anchor it lists (one older than the recent roots), its outputs (leaf,
/// memo hash), its deposit and exit records, and the keys it spends. The nullifier tree is not consulted here.
#[derive(Clone, Debug)]
struct Effects {
    anchor: Option<[u8; 32]>,
    outputs: Vec<([u8; 32], [u8; 32])>,
    deposit: Option<[u8; DEPOSIT_LEN]>,
    exit: Option<[u8; EXIT_LEN]>,
    /// A move's record and its successor's share of the totals (successor, amount).
    migration: Option<([u8; MIGRATION_LEN], [u8; 20], u64)>,
    nullifiers: Vec<[u8; 32]>,
    /// The spend's asset index, the shares it makes (a deposit's) and ends (an exit's, and its fee), the units that come in and go
    /// out with them, and its tip: what its fee is worth above the least, in whole units.
    asset: usize,
    shares_in: u64,
    shares_out: u64,
    paid_in: u64,
    paid_out: u64,
    tip: u64,
}

fn effects(prev: &State, s: &Spend, d: &SpendData) -> Result<Effects, &'static str> {
    // every key a spend uses up is a different one: one note in both input slots, or a note whose key is its own deposit's, would
    // enter one key twice and fail the block (a queued spend is passed over instead)
    let keys = s.spent_keys();
    if (1..keys.len()).any(|i| keys[..i].contains(&keys[i])) {
        return Err("one key spent twice by one spend");
    }
    let live = s.live_nullifiers();
    let asset = asset_index(&s.asset).ok_or("an asset the chain does not hold")?;
    let pool = prev.pools[asset];
    let mut e = Effects { anchor: None, outputs: Vec::with_capacity(2), deposit: None, exit: None, migration: None, nullifiers: keys, asset, shares_in: 0, shares_out: 0, paid_in: 0, paid_out: 0, tip: 0 };
    if live.is_empty() {
        if s.dep == 0 {
            return Err("no input and no deposit");
        }
        if s.root != [0u8; 32] {
            return Err("a spend of no notes names a root");
        }
    } else {
        if s.root == [0u8; 32] {
            return Err("a spend of notes names no root");
        }
        if s.root != prev.notes.root && !prev.knows(&s.root) {
            e.anchor = Some(s.root);
        }
    }
    e.tip = pool.tip(asset, s.fee, if live.is_empty() { 0 } else { MIN_FEE[asset] })?;
    if body_hash(&body_bytes(&prev.chain, s, d)) != s.body {
        return Err("the body is not this chain's, or not this spend's");
    }
    for (o, m) in s.out.iter().zip(&d.memo_hashes) {
        if *o == [0u8; 32] {
            if *m != [0u8; 32] {
                return Err("a memo for an empty output");
            }
        } else {
            e.outputs.push((*o, *m));
        }
    }
    // value comes in at the rate before the block (a deposit pays at least what its shares are worth) and leaves at it less the exit
    // fee. A deposit or exit of nothing could never be made or paid on Ethereum.
    let [paid_in, paid_out] = d.amounts;
    match (s.dep, paid_in) {
        (0, 0) => {}
        (v, a) if v > 0 && a > 0 && pool.covers(asset, a, v) => {
            // the record names what was paid (the depositor's pending deposit is keyed by it), the pool takes in only what the shares are
            // worth at the rate before the block (`Pool::cost`), and the landing contract credits the rest back to the depositor
            e.deposit = Some(deposit_record(&s.asset, v, &s.body, a));
            (e.shares_in, e.paid_in) = (v, pool.cost(asset, v).ok_or("the deposit's shares are worth more than the counts hold")?);
        }
        _ => return Err("the deposit's amount is missing, of nothing, or less than its value"),
    }
    match (s.exit, paid_out, &d.dest) {
        (0, 0, Dest::None) => {}
        (v, a, Dest::Address(to)) if v > 0 && a > 0 && *to != [0u8; 20] && pool.pays(asset, a, v) => {
            e.exit = Some(exit_record(&s.asset, a, to));
            (e.shares_out, e.paid_out) = (v, a);
        }
        (v, a, Dest::Move { to, note }) if v > 0 && a > 0 && *to != [0u8; 20] && pool.pays(asset, a, v) => {
            e.migration = Some((migration_record(to, &s.asset, note, a), *to, a));
            (e.shares_out, e.paid_out) = (v, a);
        }
        _ => return Err("the exit's amount or address is missing, of nothing, or more than its value allows"),
    }
    // the fee's shares end: what they are worth stays in the pool for the holders, less the tip where the block names whom to pay it
    e.shares_out = e.shares_out.checked_add(s.fee).ok_or("the shares a spend ends overflow")?;
    Ok(e)
}

// ──────────────────── a block ────────────────────

/// A spend of the block's own: its public values, its proof and the rest of its body.
#[derive(Clone, Debug, PartialEq)]
pub struct SpendIn {
    pub publics: [[u8; 32]; PUBLICS],
    pub proof: Vec<u8>,
    pub data: SpendData,
}

/// What a block takes before its trees move: every spend's effects (the block's own first, then the posted ones taken, in queue
/// order), which posted entries it takes, how many it passed over unread, and the queue after them all.
struct Chosen {
    effects: Vec<(usize, Effects)>,
    taken: Vec<bool>,
    skipped: u32,
    queue_len: u64,
    queue_hash: [u8; 32],
}

fn choose<R: Relation>(prev: &State, caps: &[u64; ASSETS], own: &[SpendIn], skipped: &[[u8; 32]], queued: &[Vec<u8>], members: &[Vec<Option<NfMember>>]) -> Result<Chosen, String> {
    if own.is_empty() && skipped.is_empty() && queued.is_empty() {
        return Err("an empty block".into());
    }
    let skip = u32::try_from(skipped.len()).map_err(|_| "more entries passed over than word 12 can count")?;
    if members.len() != queued.len() {
        return Err(format!("answers for {} of {} posted entries", members.len(), queued.len()));
    }
    let mut spends = Vec::with_capacity(own.len());
    let mut effects_all = Vec::with_capacity(own.len() + queued.len());
    for (i, s) in own.iter().enumerate() {
        let spend = Spend::from_publics::<R>(&s.publics).ok_or_else(|| format!("spend {i}: public values that are not the relation's"))?;
        let e = effects(prev, &spend, &s.data).map_err(|e| format!("spend {i}: {e}"))?;
        if !R::verify(&s.publics, &s.proof) {
            return Err(format!("spend {i}: the proof does not verify"));
        }
        effects_all.push((i, e));
        spends.push(spend);
    }
    let posted_all = queued
        .iter()
        .zip(members)
        .enumerate()
        .map(|(j, (p, m))| posted::<R>(prev, p, m).map_err(|e| format!("forced spend {j}: {e}")))
        .collect::<Result<Vec<_>, _>>()?;
    // what comes in to each asset's pool and shares, counted in the order spends are taken and exits aside: a deposit is taken in only
    // while its pool so counted stays within the asset's cap. The block's own deposits past it refuse the block (the builder's to keep
    // within bounds, as their shares past u64 are); a posted spend that would carry its pool past the cap, or its pool or shares past
    // u64, is passed over and its deposit stays pending, so no queued entry can make `apply` fail
    let mut held: [(u128, u128); ASSETS] = prev.pools.map(|p| (p.pool as u128, p.shares as u128));
    for (i, e) in &effects_all {
        held[e.asset].0 += e.paid_in as u128;
        held[e.asset].1 += e.shares_in as u128;
        if e.paid_in > 0 && held[e.asset].0 > caps[e.asset] as u128 {
            return Err(format!("spend {i}: a deposit that takes its pool past the asset's cap"));
        }
    }
    let taken = take(&spends, &posted_all, |j, c| {
        let e = &c.effects;
        let (p, s) = (held[e.asset].0 + e.paid_in as u128, held[e.asset].1 + e.shares_in as u128);
        let max = u64::MAX as u128;
        if (e.paid_in > 0 && p > caps[e.asset] as u128) || p > max || s > max || !R::verify(&c.publics, &queued[j][c.proof.0..c.proof.1]) {
            return false;
        }
        held[e.asset] = (p, s);
        true
    });
    // the queue moves first past the entries passed over, by the payload hashes the builder gives (the landing contract checks the
    // hash it reaches against its own, so they must be the hashes of what was posted, though the program never sees those bytes),
    // then past every entry read
    let (mut queue_len, mut queue_hash) = (prev.queue_len, prev.queue_hash);
    for h in skipped {
        queue_len += 1;
        queue_hash = queue_step(&queue_hash, h);
    }
    for (j, (p, t)) in posted_all.into_iter().zip(&taken).enumerate() {
        queue_len += 1;
        queue_hash = queue_step(&queue_hash, &p.payload_hash);
        if *t {
            effects_all.push((own.len() + j, p.candidate.expect("a taken entry is a candidate").effects));
        }
    }
    Ok(Chosen { effects: effects_all, taken, skipped: skip, queue_len, queue_hash })
}

/// Which posted entries a block takes and the keys it enters into the nullifier tree, smallest first: what whoever builds the block
/// needs to make the witnesses `apply` takes. It checks everything `apply` checks before the trees, and that no key comes twice.
/// `taken[j]` is for `queued[j]`: entries passed over have no say. `caps` are the caps the block takes deposits in under.
pub fn plan<R: Relation>(prev: &State, caps: &[u64; ASSETS], own: &[SpendIn], skipped: &[[u8; 32]], queued: &[Vec<u8>], members: &[Vec<Option<NfMember>>]) -> Result<(Vec<bool>, Vec<[u8; 32]>), String> {
    let c = choose::<R>(prev, caps, own, skipped, queued, members)?;
    let mut keys: Vec<[u8; 32]> = c.effects.iter().flat_map(|(_, e)| e.nullifiers.iter().copied()).collect();
    keys.sort();
    if keys.windows(2).any(|w| w[0] == w[1]) {
        return Err("one note spent twice".into());
    }
    Ok((c.taken, keys))
}

/// What a block moves in one asset, over all its spends: the units that come in and go out, the shares made and ended, and the tips.
#[derive(Clone, Copy, Default)]
struct Flow {
    paid_in: u128,
    paid_out: u128,
    shares_in: u128,
    shares_out: u128,
    tips: u128,
}

/// Applies a block to `prev`: its own spends, each proof checked (`Relation::verify`) and any that does not check out refusing the
/// block, then the landing contract's queue: first `skipped`, the payload hashes of the next entries, which the block passes over
/// unread, then the `queued.len()` entries after them, read in queue order, those `take` takes joining it (so that whoever builds the
/// block cannot keep a sound one out); the queue moves past every one. An entry passed over is never taken, whatever it holds, and
/// nothing in it can stop the program: word 12 carries the count, and the landing contract allows it only once the chain is stuck
/// (nothing landed for SKIP_AFTER while the first entry passed over stayed overdue) and only of entries overdue by the block's time.
/// `members[j]` are the builder's answers for `queued[j]` (`posted`). `nfw[k]` is the witness for the k-th smallest key of
/// every spend taken, against the tree as the smaller ones left it: keys enter in ascending order, so the tree is a function of the
/// published list alone. `fee_to` is who the block's tips are paid to: each asset's tips, every spend's rounded down, leave its pool as
/// one exit record to it; zero leaves them in the pools. `time` and `fee_to` are whoever proves the block's to choose: the program
/// reads neither (the landing contract bounds the time). `caps` are each asset's cap the block takes deposits in under (`NO_CAP`
/// for none), which the block names (word 17) and the landing contract holds to those in force at the block's time.
#[allow(clippy::too_many_arguments)]
pub fn apply<R: Relation>(
    prev: &State,
    own: &[SpendIn],
    skipped: &[[u8; 32]],
    queued: &[Vec<u8>],
    members: &[Vec<Option<NfMember>>],
    nfw: &[NfWitness],
    time: u64,
    fee_to: [u8; 20],
    caps: [u64; ASSETS],
) -> Result<(State, BlockOut, BlockData), String> {
    let n = own.len();
    let who = |i: usize| if i < n { format!("spend {i}") } else { format!("forced spend {}", i - n) };
    let c = choose::<R>(prev, &caps, own, skipped, queued, members)?;
    let mut outputs: Vec<([u8; 32], [u8; 32])> = vec![];
    let mut spent: Vec<(usize, [u8; 32])> = vec![];
    let mut lists = BlockData::default();
    // each asset's pool and shares move by what comes in and goes out of it (every spend was checked against its asset's rate before
    // the block, so the rate after is no lower: holders are never diluted)
    let mut flows = [Flow::default(); ASSETS];
    let mut moved: Vec<([u8; 20], usize, u64)> = vec![];
    for (i, e) in c.effects {
        let f = &mut flows[e.asset];
        f.paid_in += e.paid_in as u128;
        f.paid_out += e.paid_out as u128;
        f.shares_in += e.shares_in as u128;
        f.shares_out += e.shares_out as u128;
        f.tips += e.tip as u128;
        lists.anchors.extend(e.anchor);
        lists.deposits.extend(e.deposit);
        lists.exits.extend(e.exit);
        if let Some((record, to, amount)) = e.migration {
            lists.migrations.push(record);
            moved.push((to, e.asset, amount));
        }
        outputs.extend(e.outputs);
        spent.extend(e.nullifiers.into_iter().map(|x| (i, x)));
    }
    if spent.len() != nfw.len() {
        return Err(format!("{} nullifier witnesses for {} keys", nfw.len(), spent.len()));
    }

    spent.sort_by(|a, b| a.1.cmp(&b.1));
    if let Some(w) = spent.windows(2).find(|w| w[0].1 == w[1].1) {
        return Err(format!("{} and {}: one note spent twice", who(w[0].0), who(w[1].0)));
    }
    let (mut nf_root, mut nf_size) = (prev.nf_root, prev.nf_size);
    for ((i, key), w) in spent.iter().zip(nfw) {
        nf_root = nf_insert(&nf_root, nf_size, key, w).map_err(|e| format!("{}: {e}", who(*i)))?;
        nf_size += 1;
        lists.nullifiers.push(*key);
    }

    outputs.sort_by(|a, b| a.0.cmp(&b.0));
    let leaves: Vec<[u8; 32]> = outputs.iter().map(|(o, _)| *o).collect();
    let mut notes = prev.notes.clone();
    notes.append::<R>(&leaves)?;

    // each asset's tips leave its pool as one exit to whom the block names; with no one named they stay, and the holders keep the
    // whole of every fee
    let mut pools = prev.pools;
    for (a, (p, f)) in pools.iter_mut().zip(&mut flows).enumerate() {
        if fee_to != [0u8; 20] && f.tips > 0 {
            let tips = u64::try_from(f.tips).map_err(|_| "the tips overflow")?;
            lists.exits.push(exit_record(&asset_word(a as u8 + 1), tips, &fee_to));
            f.paid_out += f.tips;
        }
        *p = Pool {
            pool: u64::try_from((p.pool as u128 + f.paid_in).checked_sub(f.paid_out).ok_or("the block pays out more than the pool holds")?).map_err(|_| "the pool overflows")?,
            shares: u64::try_from((p.shares as u128 + f.shares_in).checked_sub(f.shares_out).ok_or("the block ends more shares than there are")?).map_err(|_| "the shares overflow")?,
        };
    }

    lists.outputs = outputs.iter().map(|(o, m)| [*o, *m].concat().try_into().unwrap()).collect();
    lists.anchors.sort();
    lists.anchors.dedup();
    lists.deposits.sort();
    lists.exits.sort();
    lists.migrations.sort();
    // each successor's total in each asset, one record for each (an asset's moves are paid from its pool, which the landing
    // contract keeps within u64, so their sum fits)
    moved.sort();
    for (to, a, amount) in moved {
        let asset = asset_word(a as u8 + 1);
        match lists.migration_totals.last_mut() {
            Some(t) if t[12..32] == to && t[32..64] == asset => {
                let sum = word_value(t[64..96].try_into().unwrap()).unwrap().checked_add(amount).ok_or("the moves to a successor overflow")?;
                t[64..96].copy_from_slice(&word(sum));
            }
            _ => lists.migration_totals.push(migration_total(&to, &asset, amount)),
        }
    }
    let mut next = State { notes, nf_root, nf_size, recent: prev.recent, chain: prev.chain, queue_len: c.queue_len, queue_hash: c.queue_hash, pools };
    next.remember(next.notes.root);
    let out = BlockOut {
        prev: prev.digest(),
        next: next.digest(),
        prev_root: prev.notes.root,
        next_root: next.notes.root,
        outputs_hash: list_hash(1, &lists.outputs),
        nullifiers_hash: list_hash(2, &lists.nullifiers),
        anchors_hash: list_hash(3, &lists.anchors),
        deposits_hash: list_hash(4, &lists.deposits),
        exits_hash: list_hash(5, &lists.exits),
        relation: R::ID,
        queue_len: c.queue_len,
        queue_hash: c.queue_hash,
        skipped: c.skipped,
        time,
        fee_to,
        pools,
        migrations_hash: list_hash(6, &lists.migrations),
        migration_totals_hash: list_hash(7, &lists.migration_totals),
        caps,
    };
    Ok((next, out, lists))
}

// ──────────────────── the block program's input ────────────────────

/// Everything `apply` takes, as whoever builds a block hands it to the block program (`to_bytes`), which runs it (`run`).
#[derive(Clone, Debug, PartialEq)]
pub struct BlockIn {
    pub prev: State,
    pub own: Vec<SpendIn>,
    /// The payload hashes of the queue entries the block passes over unread, the next ones from where `prev` stands.
    pub skipped: Vec<[u8; 32]>,
    /// The entries after those, which the block reads.
    pub queued: Vec<Vec<u8>>,
    pub members: Vec<Vec<Option<NfMember>>>,
    pub nfw: Vec<NfWitness>,
    pub time: u64,
    /// Who the block's tips are paid to (zero: no one, and they stay in the pools).
    pub fee_to: [u8; 20],
    /// Each asset's cap the block takes deposits in under, in asset order (`NO_CAP` for none).
    pub caps: [u64; ASSETS],
}

/// Reads `BlockIn` bytes front to back.
struct Reader<'a>(&'a [u8]);

impl<'a> Reader<'a> {
    fn take(&mut self, n: usize) -> Option<&'a [u8]> {
        let (a, rest) = (n <= self.0.len()).then(|| self.0.split_at(n))?;
        self.0 = rest;
        Some(a)
    }

    fn count(&mut self) -> Option<usize> {
        Some(u32::from_be_bytes(self.take(4)?.try_into().ok()?) as usize)
    }

    fn sized(&mut self) -> Option<&'a [u8]> {
        let n = self.count()?;
        self.take(n)
    }
}

impl BlockIn {
    /// The state, the time (u64 BE), who the tips are paid to (20 bytes), each asset's cap (u64 BE each), then each list as a u32 BE count and its items, in the
    /// order own, skipped, queued, members, nfw: a spend as its public values, then its proof and its data each with a u32 BE length;
    /// an entry passed over as its 32-byte payload hash; a posted entry with a u32 BE length; a posted entry's answers as a count,
    /// each a byte (0 none, 1 a member) and the member's bytes after a 1; a nullifier witness as its bytes.
    pub fn to_bytes(&self) -> Vec<u8> {
        fn count(b: &mut Vec<u8>, n: usize) {
            b.extend_from_slice(&u32::try_from(n).expect("a count that fits in 32 bits").to_be_bytes());
        }
        let mut b = self.prev.to_bytes();
        b.extend_from_slice(&self.time.to_be_bytes());
        b.extend_from_slice(&self.fee_to);
        for c in &self.caps {
            b.extend_from_slice(&c.to_be_bytes());
        }
        count(&mut b, self.own.len());
        for s in &self.own {
            b.extend(s.publics.concat());
            count(&mut b, s.proof.len());
            b.extend_from_slice(&s.proof);
            let d = s.data.to_bytes();
            count(&mut b, d.len());
            b.extend(d);
        }
        count(&mut b, self.skipped.len());
        for h in &self.skipped {
            b.extend_from_slice(h);
        }
        count(&mut b, self.queued.len());
        for p in &self.queued {
            count(&mut b, p.len());
            b.extend_from_slice(p);
        }
        count(&mut b, self.members.len());
        for answers in &self.members {
            count(&mut b, answers.len());
            for m in answers {
                match m {
                    None => b.push(0),
                    Some(m) => {
                        b.push(1);
                        b.extend(m.to_bytes());
                    }
                }
            }
        }
        count(&mut b, self.nfw.len());
        for w in &self.nfw {
            b.extend(w.to_bytes());
        }
        b
    }

    /// The input `to_bytes` wrote, when `b` is exactly one.
    pub fn from_bytes(b: &[u8]) -> Option<BlockIn> {
        let mut r = Reader(b);
        let prev = State::from_bytes(r.take(STATE_LEN)?)?;
        let time = u64::from_be_bytes(r.take(8)?.try_into().ok()?);
        let fee_to: [u8; 20] = r.take(20)?.try_into().ok()?;
        let mut caps = [0u64; ASSETS];
        for c in &mut caps {
            *c = u64::from_be_bytes(r.take(8)?.try_into().ok()?);
        }
        let mut own = vec![];
        for _ in 0..r.count()? {
            let p = r.take(32 * PUBLICS)?;
            let publics = core::array::from_fn(|i| p[32 * i..32 * i + 32].try_into().expect("32 bytes"));
            let proof = r.sized()?.to_vec();
            let data = SpendData::from_bytes(r.sized()?)?;
            own.push(SpendIn { publics, proof, data });
        }
        let mut skipped = vec![];
        for _ in 0..r.count()? {
            skipped.push(r.take(32)?.try_into().ok()?);
        }
        let mut queued = vec![];
        for _ in 0..r.count()? {
            queued.push(r.sized()?.to_vec());
        }
        let mut members = vec![];
        for _ in 0..r.count()? {
            let mut answers = vec![];
            for _ in 0..r.count()? {
                answers.push(match r.take(1)?[0] {
                    0 => None,
                    1 => Some(NfMember::from_bytes(r.take(NF_MEMBER_LEN)?)?),
                    _ => return None,
                });
            }
            members.push(answers);
        }
        let mut nfw = vec![];
        for _ in 0..r.count()? {
            nfw.push(NfWitness::from_bytes(r.take(NF_WITNESS_LEN)?)?);
        }
        r.0.is_empty().then_some(BlockIn { prev, own, skipped, queued, members, nfw, time, fee_to, caps })
    }
}

/// The block program: a block's input (`BlockIn::to_bytes`) to the eighteen words its proof commits (`BlockOut::encode`), or why
/// there is no block. A zkVM guest commits what this returns.
pub fn run<R: Relation>(input: &[u8]) -> Result<Vec<u8>, String> {
    let b = BlockIn::from_bytes(input).ok_or("input that is no block's")?;
    let (_, out, _) = apply::<R>(&b.prev, &b.own, &b.skipped, &b.queued, &b.members, &b.nfw, b.time, b.fee_to, b.caps)?;
    Ok(out.encode())
}

#[cfg(test)]
mod tests;
