//! The leader's core, over HTTP: the chain a node replays, a mempool of spends checked on the way in (natively: the proof, the body
//! and the rate by a trial block), what Ethereum says waits for the chain (the forced queue's entries and the deposits made), and the
//! next block built from them. Chain I/O (following Ethereum, proving, landing) is the caller's: it tells this process what landed,
//! what was queued and what was deposited, and asks for the next block.
//!
//!   GET  /state                  height, state digest, note root, counts, queue position, chain binding, relation id, every asset's pool
//!   GET  /blocks?from=H&limit=N  the landed blocks from height H on, each with the lists its calldata published (what a wallet scans:
//!                                leaves, memos, nullifiers, anchors, deposit and exit records, the note root and state after it)
//!   GET  /notes?from=N&limit=M   leaves and their memos from leaf N on
//!   GET  /nullifiers?from=N&limit=M  the nullifiers in the order the chain took them
//!                                (nothing else is served about one note or leaf: a wallet takes whole lists and works out its paths and
//!                                spent marks itself, so no query says which notes are whose; `/exodus` alone answers about one)
//!   GET  /exodus                 exodus (`TacitBlocksV2.freeze`): the last state's bytes as `freeze` takes them, with its height,
//!                                digest, note root and count, nullifier root and record count, and every asset's pool; once the chain is
//!                                frozen no block lands after it, so this is the frozen state
//!   GET  /exodus?position=P&nullifier=N  the same, with the note at P (its leaf and 32 siblings, bottom up) and the nullifier N: whether
//!                                it is in the tree (spent), and if not, the witness `exit` takes that it is absent (the record just below
//!                                it, its index and its path), also packed as the wallet's `exodusExitCalls` takes it (N ‖ value ‖ next
//!                                ‖ index as 8 bytes ‖ path). Either may be asked alone. Asking names the note to this node, and to
//!                                whoever watches the asker: an exit names the same nullifier and position on Ethereum anyway, but asking
//!                                ahead ties them to the asker's address and the time. A wallet that keeps its own note tree (it does) and
//!                                builds the nullifier tree from `/nullifiers` needs neither.
//!   GET  /fee                    for each asset: the least fee in shares at the current rate, the tip the leader suggests (units), the
//!                                shares that pay both for a spend of notes and for a deposit, the least tip the leader takes, and the
//!                                asset's cap (the most value units its pool holds); `estimateSeconds` is the leader's current time
//!                                estimate for the next landing (`TACIT_NODE_BLOCK_ESTIMATE_SECS`, five minutes by default)
//!   GET  /queue                  the forced queue's entries the chain has not reached, as far as this node has been told of them, with who
//!                                posted each
//!   GET  /deposits               the deposits whose `Deposited` events are mined and that no block has taken in, each by its record and
//!                                refund address (the landing contract keeps them so)
//!   GET  /pending-notes          the new notes of the payments waiting (not deposits), one list sorted by leaf, as a block lists them
//!   GET  /receipt/ID             a submission: queued, landed in a block, or refused (with why). Landed and refused receipts outlive a
//!                                restart (TACIT_NODE_RECEIPTS); while the node is starting (below) an id it does not know yet is answered
//!                                503 `starting`, since it may be one the restore admits again
//!   GET  /mempool?safeUntil=T[&max=N]  the ids of what waits, how many a block that may land up to T could take, and `readyWorth`: what the
//!                                tips of the N (45) of those worth most are worth to the leader, in wei
//!   GET  /spends                 the spends waiting, { spends: [ { payload, announce? } ] }: to the leader and to a peer leader that holds TACIT_NODE_PEER_TOKEN,
//!                                to no one else (the grouping of a spend's keys and notes is the leader's to see)
//!   POST /spend   { payload, announce? } → { id, status }: a spend as the bytes `TacitBlocksV2.force` takes, the one form a wallet hands
//!                                over. `announce` { scheme? (1, or 3 for ERC-8441's post-quantum one), ephemeralPublicKey, viewTag }: for an
//!                                exit to a one-time (stealth) address, the ERC-5564 announcement the leader sends before paying it out
//!                                (only its shape is checked: 33 bytes, or 1,121 for scheme 3, starting 02 or 03, and a one-byte tag)
//!   POST /forced  { payload }    → { payload, hash, header }: the bytes `force` takes for a spend no leader takes, checked as /spend checks one
//!   POST /address { address }    → { short }: keeps a whole v2 address by its hash (addresses.rs), in TACIT_NODE_ADDRESSES if set
//!   GET  /address/SHORT          → { address, short }: the whole address for a short one; the asker checks it against the short form
//!   POST /register { registrant, signature, address } → { id, short, status }: a registration for the leader to send to the ERC-6538
//!                                registry (`registerKeysOnBehalf`, signed by the registrant: the hash stored, the address as extra calldata)
//!   GET  /register/REGISTRANT    what became of that registrant's last registration: waiting, sent (its transaction) or refused (why)
//!                                (posts to /address and /register: TACIT_NODE_ADDRESS_POSTS_PER_HOUR from one client address)
//!
//! The leader's own (`Authorization: Bearer $TACIT_NODE_ADMIN`; with no token set, no caller's, wherever it calls from: a proxy on the
//! same machine makes every caller a loopback one. `/landed`, `/queued` and `/deposited` take the caller's word for what Ethereum holds,
//! so the public must never reach these):
//!   POST /build       { time, feeTo?, caps?, take?, skip?, max?, maxBytes?, safeUntil?, exclude?, excludeDeposits?, only? } → the next
//!                     block: the program's input, the public values, the lists and their memos, the refund address of the pending
//!                     deposit the landing takes in for each deposit record (`lists.refunds`), and the announcements of its spends' exits
//!                     (`announces`: { asset, exitTo, announce }). `caps` are the four caps the landing
//!                     contract holds in force at `time` (`capsAt`, value units as strings), kept for the blocks after until given again
//!                     or a landed block names others (default: the node's). `take` is how many of the queue's next entries it
//!                     reaches, and `skip` (at most `take`) how many of the first of those it passes over unread, by their payload hashes
//!                     (`land` allows that only once the chain is stuck: nothing landed for SKIP_AFTER while the first waited overdue for
//!                     all of it); a spend that takes a deposit in is built only once a deposit for its record is known, cannot be reclaimed
//!                     before `safeUntil` and is not among `excludeDeposits` ({ record, refund }); the block's lists, the queue entries it
//!                     takes among them, stay within `maxBytes` of a landing's calldata; a deposit that would take its pool past the
//!                     asset's cap waits. A block the block program would stop on (a panic, which no prover can prove past) is not
//!                     built: the error names the first of the queue's entries it stops on (`the queue's entry N stops the block
//!                     program`), and a block that reads only the entries before it may be asked for.
//!   POST /landed      { publicValues, lists: { leaves, memos, nullifiers, anchors, deposits, exits }, txHash? } → replays a landed block; a
//!                     supplied Ethereum transaction hash is carried through to the affected spend receipts
//!   POST /queued      { entries: [{ index, payload, by }] }  the queue's entries and who posted each, from `Forced` events
//!   POST /deposited   { deposits: [{ record, refund, reclaimAt }] }  deposits whose `Deposited` events are mined, with when each may
//!                     be reclaimed
//!   POST /undeposited { deposits: [{ record, refund }], reason? }  deposits no longer pending on Ethereum: a spend left with no deposit
//!                     for its record is refused
//!   POST /drop        { ids, reason? }                        spends given up on; with a reason they are refused for good
//!   POST /fee         { feeTo, tips, floors, weights }        the leader's terms: who its blocks pay tips to, the tip it suggests and the
//!                                                             least it takes in each asset (units), and what a unit of each is worth to it
//!   POST /caps        { caps }                                the four caps the landing contract holds in force now (`capsAt`, value
//!                                                             units as strings), which spends are judged by and blocks take deposits in
//!                                                             under until given again (by this or /build) or a landed block names others
//!   POST /restore     what waited when the node last stopped (TACIT_NODE_MEMPOOL), admitted again once the chain is replayed; the
//!                     node is caught up from here on, and takes spends again (below)
//!   POST /reset       back to the chain's genesis, what waits kept to be admitted again (after Ethereum reorganised what was told); the
//!                     node is starting again until the next /restore
//!   GET  /registrations             the registrations waiting to be sent, oldest first, each with the whole address
//!   POST /registrations { done: [{ id, tx?, error? }] }  each sent (its transaction) or given up on (why)
//!
//! Every waiting spend stays one a block could take on its own: each is checked alone against the chain at admission, when a block is
//! built and after each block lands, and one that no longer passes leaves the mempool with its reason on its receipt. So no one entry
//! can stop blocks being built. A full mempool takes a spend only in place of the one worth least to the leader, and only when it is
//! worth more.
//!
//! Starting: a node started by `serve` holds the chain's genesis until the leader has replayed every landed block into it and restored what
//! waited, and a spend checked against a chain not replayed yet is checked against the wrong state (a deposit judged by a pool's rate or cap
//! of days before, refused for good once the replay passes that state). So until POST /restore (and again from POST /reset to the next
//! /restore) POST /spend and POST /forced, and GET /receipt of an id the node does not know, are answered 503 with
//! `{ "error": "starting", "retryAfter": RETRY_AFTER_SECS }` and a `Retry-After` header: send it again later, nothing was refused.
//! `/state` says `starting`. TACIT_NODE_START_GATE=0 starts the node taking spends at once (a node no leader replays into).
//!
//! What outlives a restart besides the chain the leader replays: what waits (TACIT_NODE_MEMPOOL), and the receipts that are final, landed
//! or refused, with which refusals are for good (TACIT_NODE_RECEIPTS; with none named, the mempool file's name with `.receipts.json`
//! added): at most MAX_SAVED_RECEIPTS of them, the newest, written whole and atomically at most every TACIT_NODE_RECEIPTS_SECS (2). A
//! refusal that can change with the chain (no longer takeable, a deposit not made in time, gone or reclaimable) is kept as its receipt
//! only, so a resend after a restart is checked again; one that cannot (bytes that are no spend, a proof that does not verify, a note
//! spent) or a leader's /drop with a reason is refused for good again.
//!
//! HTTP (`http.rs`): connections are bounded in all (TACIT_NODE_CONNECTIONS, 512) and from one address that connects directly
//! (TACIT_NODE_CONNECTIONS_PER_CLIENT, 32), and each request's head, body and answer is held to a deadline. Behind a proxy the client is
//! read from X-Forwarded-For (TACIT_NODE_TRUST_PROXY=1: the entry the proxy added, `http::ClientRule::Forwarded`) or from one header the
//! proxy always sets itself (TACIT_NODE_CLIENT_HEADER), and nothing else a client sends is taken for its address.

use crate::http::{self, ClientRule, Limits};
use crate::{relation::Remembered, Built, Node, Published};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::cmp::Reverse;
use std::collections::{BTreeMap, BTreeSet, HashMap, VecDeque};
use std::net::{IpAddr, TcpListener};
use std::panic::{catch_unwind, AssertUnwindSafe};
use tacit_block_v2::{self as blk, Dest, Pool, Relation, Spend, SpendIn, ASSETS, DEPOSIT_LEN, EXIT_LEN, MAX_FORCED_LEN, MEMO_LEN, MIN_FEE};

/// A pending deposit as the landing contract keeps it: its record and its refund address.
type Kept = ([u8; DEPOSIT_LEN], [u8; 20]);

/// A request body's limit: a spend is at most MAX_FORCED_LEN bytes, twice that as hex.
const MAX_BODY: usize = 1 << 20;
const MAX_PENDING: usize = 512;
/// Spends that take in a deposit no `Deposited` event has shown yet: at most this many, so spends of notes always find room.
const MAX_UNFUNDED: usize = 256;
/// How many of those one client address may have waiting: TACIT_NODE_UNFUNDED_PER_CLIENT.
const UNFUNDED_PER_CLIENT: usize = 16;
/// How many spends of any kind one client address may have waiting: TACIT_NODE_PENDING_PER_CLIENT. Each one that waits can start a block the
/// leader pays for, so one address cannot hold the mempool and keep a block coming.
const PENDING_PER_CLIENT: usize = 16;
/// How long such a spend waits for its deposit before it is refused: TACIT_NODE_UNFUNDED_SECS.
const UNFUNDED_SECS: u64 = 3600;
/// What such a spend is refused with.
const UNFUNDED_LATE: &str = "its deposit was not made on Ethereum in time";
/// How many request bodies are read at once (each connection on its own thread, so a slow sender holds up only itself).
const MAX_READERS: usize = 64;
/// How many bodies one client address may have being read at once: TACIT_NODE_READERS_PER_CLIENT.
const READERS_PER_CLIENT: usize = 4;
/// Spends and requests for a spend's bytes a client address may send in an hour (each is checked, proof and all, before it can be
/// refused): TACIT_NODE_SUBMITS_PER_HOUR.
const SUBMITS_PER_HOUR: u32 = 120;
/// Addresses and registrations a client address may post in an hour: TACIT_NODE_ADDRESS_POSTS_PER_HOUR.
const ADDRESS_POSTS_PER_HOUR: u32 = 30;
/// Spends refused for good, remembered so a resend costs nothing: at most this many.
const MAX_REFUSED: usize = 4096;
/// Final receipts (landed, refused) written to TACIT_NODE_RECEIPTS: at most this many, the newest.
const MAX_SAVED_RECEIPTS: usize = MAX_REFUSED;
/// How often, at most, the receipts are written (seconds): TACIT_NODE_RECEIPTS_SECS. A receipt not written yet when the node stops is
/// a 404 after it, which a wallet answers by sending the spend again: what waits is written after every change all the same.
const RECEIPTS_SECS: u64 = 2;
/// What a node that is starting answers a spend with.
pub const STARTING: &str = "starting";
/// How long a caller told `starting` waits before it asks again (seconds), in the answer's body and its Retry-After header.
pub const RETRY_AFTER_SECS: u64 = crate::http::RETRY_AFTER_SECS;
/// The one refusal of a spend's bytes that can change with the chain: a root a block this node has not replayed yet ended at.
const ROOT_UNKNOWN: &str = "the spend names a note root no block ended at";
/// Receipts kept: at most this many, the oldest of those not waiting let go first.
const MAX_RECEIPTS: usize = 32_768;
/// Whether a spend could be taken on its own, remembered for the chain's state it was checked on: at most this many.
const MAX_CHECKED: usize = 4096;
/// Deposits and queue entries kept ahead of the chain: at most this many of each.
const MAX_DEPOSITS: usize = 100_000;
const MAX_QUEUE_AHEAD: usize = 100_000;
/// A block's own spends when the leader names no limit.
const MAX_SPENDS: usize = 45;
/// The nullifier keys a landing takes (the landing contract's MAX_SPENDS counts keys, and a spend has one to three), when the leader names
/// no other limit.
const MAX_KEYS: usize = 45;
/// How far past a block's time it may land when the leader does not say (the landing contract's TIME_WINDOW): a deposit that may be
/// reclaimed before then is left out.
const LANDING_SECS: u64 = 3600;
/// Queue entries and deposits one answer lists at most.
const QUEUE_PAGE: usize = 256;
const DEPOSITS_PAGE: usize = 5_000;
/// The calldata a landing may take when the leader names no limit: a landing is one transaction of the public mempool, which takes at most
/// 131,072 bytes.
const MAX_BYTES: usize = 120_000;
/// The rest of a landing's calldata: the selector, the public values, the proofs' and the lists' heads and lengths, and a tip exit per
/// asset.
pub const FIXED_BYTES: usize = 4 + 32 * 15 + 32 * 16 + ASSETS * EXIT_LEN + 1024;

/// What a spend adds to a landing's lists at most: its new notes (leaf and memo each), the keys it enters, its deposit and exit records,
/// and an anchor.
fn list_bytes(s: &Spend) -> usize {
    let outputs = s.out.iter().filter(|o| **o != [0u8; 32]).count();
    outputs * (32 + MEMO_LEN) + 32 * s.spent_keys().len() + if s.dep > 0 { DEPOSIT_LEN } else { 0 } + if s.exit > 0 { EXIT_LEN } else { 0 } + 32
}
const NAMES: [&str; ASSETS] = ["ETH", "TAC", "DAI", "wstETH"];

fn hexv(v: &Value) -> Result<Vec<u8>, String> {
    let s = v.as_str().ok_or("a hex string")?;
    hex::decode(s.trim_start_matches("0x")).map_err(|_| "bad hex".to_string())
}

fn hx(b: &[u8]) -> String {
    format!("0x{}", hex::encode(b))
}

fn fixed<const N: usize>(v: &Value) -> Result<[u8; N], String> {
    hexv(v)?.try_into().map_err(|_| format!("a {N}-byte value"))
}

fn words(v: &Value) -> Result<Vec<[u8; 32]>, String> {
    v.as_array().ok_or("a list of words")?.iter().map(fixed::<32>).collect()
}

fn ids_of(v: &Value) -> Vec<String> {
    v.as_array().map(|a| a.iter().filter_map(|v| v.as_str().map(String::from)).collect()).unwrap_or_default()
}

/// A number given as a JSON number or a string of digits.
fn number(v: &Value) -> Option<u128> {
    match v {
        Value::Number(n) => n.as_u64().map(u128::from),
        Value::String(s) if !s.is_empty() && s.len() <= 39 && s.bytes().all(|c| c.is_ascii_digit()) => s.parse().ok(),
        _ => None,
    }
}

fn env_or<T: std::str::FromStr>(name: &str, default: T) -> T {
    std::env::var(name).ok().and_then(|v| v.parse().ok()).unwrap_or(default)
}

/// The fewest shares a fee must be for `pool.tip` to reach `tip` units, for a spend of notes or a deposit alone (the wallet's
/// `Terms::fee_for_tip`): the tip only grows with the fee, up to where it would leave u64 or the fee's worth u128.
pub fn fee_for_tip(pool: &Pool, asset: usize, tip: u64, of_notes: bool) -> Option<u64> {
    let min = if of_notes { MIN_FEE[asset] } else { 0 };
    let holds = |fee: u64| pool.tip(asset, fee, min).is_ok_and(|t| t >= tip);
    let (p, s) = pool.rate(asset);
    let top = (u64::MAX as u128).checked_mul(s).map_or(u128::MAX, |x| x / p).min(u128::MAX / p).min(u64::MAX as u128) as u64;
    if !holds(top) {
        return None;
    }
    let (mut lo, mut hi) = (0u64, top);
    while hi - lo > 1 {
        let mid = lo + (hi - lo) / 2;
        if holds(mid) {
            hi = mid;
        } else {
            lo = mid;
        }
    }
    Some(if holds(lo) { lo } else { hi })
}

/// A spend waiting for a block.
#[derive(Clone)]
struct Entry {
    id: String,
    /// The bytes as handed over (what `force` takes), kept so a restart admits it again.
    payload: Vec<u8>,
    spend: SpendIn,
    s: Spend,
    /// What taking it enters the nullifier tree: its notes' nullifiers and its deposit's.
    keys: Vec<[u8; 32]>,
    /// Each new note's leaf and memo, in slot order.
    outputs: Vec<([u8; 32], Vec<u8>)>,
    /// The deposit record it takes in, when it takes one.
    deposit: Option<[u8; DEPOSIT_LEN]>,
    /// When it was admitted (unix seconds), and the client address it came from (none for one admitted again after a restart).
    at: u64,
    from: Option<IpAddr>,
    /// The ERC-5564 announcement of its exit to a one-time address, when its sender handed one over (`clean_announce`'s form).
    announce: Option<Value>,
}

/// A waiting spend as TACIT_NODE_MEMPOOL keeps it: its bytes in hex, or { payload, announce } when it carries an announcement.
fn saved_form(e: &Entry) -> Value {
    match &e.announce {
        Some(a) => json!({ "payload": hx(&e.payload), "announce": a }),
        None => Value::String(hx(&e.payload)),
    }
}

/// An announcement as POST /spend takes one, in its one form, or why not: { scheme (1, or 3 for ERC-8441's post-quantum one, whose key is a
/// secp256k1 key and an ML-KEM-768 ciphertext), ephemeralPublicKey (33 or 1,121 bytes, starting 02 or 03), viewTag (one byte) }.
fn clean_announce(a: &Value) -> Result<Value, String> {
    let scheme = match &a["scheme"] {
        Value::Null => 1,
        v => v.as_u64().ok_or("announce.scheme: 1 or 3")?,
    };
    let key = hexv(&a["ephemeralPublicKey"]).map_err(|e| format!("announce.ephemeralPublicKey: {e}"))?;
    let tag = hexv(&a["viewTag"]).map_err(|e| format!("announce.viewTag: {e}"))?;
    let len = match scheme {
        1 => 33,
        3 => 33 + 1088,
        _ => return Err("announce.scheme: 1 or 3".into()),
    };
    if key.len() != len || !matches!(key[0], 2 | 3) {
        return Err(format!("announce.ephemeralPublicKey: {len} bytes starting 02 or 03 for scheme {scheme}"));
    }
    if tag.len() != 1 {
        return Err("announce.viewTag: one byte".into());
    }
    Ok(json!({ "scheme": scheme, "ephemeralPublicKey": hx(&key), "viewTag": hx(&tag) }))
}

impl Entry {
    fn asset(&self) -> usize {
        blk::asset_index(&self.s.asset).expect("a spend's asset is one of the chain's")
    }

    fn list_bytes(&self) -> usize {
        list_bytes(&self.s)
    }
}

/// The leader's terms, as it posted them (POST /fee).
#[derive(Clone, Default)]
struct Terms {
    fee_to: [u8; 20],
    /// The tip it suggests in each asset, in units (none: it suggests none).
    tips: [Option<u64>; ASSETS],
    /// The least tip it takes in each asset, in units: a spend that tips less is refused.
    floors: [u64; ASSETS],
    /// What a unit of each asset is worth to it (wei per unit): a block takes the spends whose tips are worth most first.
    weights: [u128; ASSETS],
}

/// What a trial block of one spend depends on: the chain's state digest, the caps and whom tips are paid to (the block program reads
/// neither the time nor anything else).
type Basis = ([u8; 32], [u64; ASSETS], [u8; 20]);

/// The block last built: its spends' ids, and its public words (by which its landing is known).
struct LastBuilt {
    ids: Vec<String>,
    words: Vec<[u8; 32]>,
}

pub struct Leader<R> {
    node: Node<R>,
    pending: Vec<Entry>,
    receipts: BTreeMap<String, Value>,
    /// The receipts' ids in the order they were first given one, for letting the oldest go (MAX_RECEIPTS).
    receipt_order: VecDeque<String>,
    refused: BTreeMap<String, String>,
    /// Whether each spend checked could be taken on its own, and on what (`takeable`): a spend checked again on the same is not built again.
    checked: HashMap<String, (Basis, Result<(), String>)>,
    built: Option<LastBuilt>,
    /// The queue's entries from the chain's position on, by index, with who posted each (`Forced` events).
    queue: BTreeMap<u64, (Vec<u8>, [u8; 20])>,
    /// Deposits made on Ethereum that no block has taken in (`Deposited` events, mined), by record and refund address, with when each
    /// may be reclaimed.
    deposits: BTreeMap<Kept, u64>,
    terms: Terms,
    /// Submissions by client address: when its hour began and how many.
    submits: BTreeMap<IpAddr, (u64, u32)>,
    /// Whole v2 addresses by hash, and registrations for the leader to send (TACIT_NODE_ADDRESSES, TACIT_NODE_ADDRESS_CAP).
    book: crate::addresses::Book,
    /// Posts to /address and /register by client address: when its hour began and how many.
    address_posts: BTreeMap<IpAddr, (u64, u32)>,
    /// Where what waits is written after every change (TACIT_NODE_MEMPOOL), and what was there at start (or before a reset), admitted
    /// again on POST /restore.
    mempool_file: Option<String>,
    /// Each as written: the spend's bytes in hex, or { payload, announce } for one that carried an announcement.
    saved: Vec<Value>,
    written: Option<Vec<String>>,
    /// Whether the chain is still being replayed into the node (until POST /restore): spends are answered 503 `starting` meanwhile.
    starting: bool,
    /// Whether this node starts so (and starts so again on POST /reset).
    gated: bool,
    /// The ids of `refused` whose refusal no change of the chain undoes: the ones refused again after a restart.
    lasting: BTreeSet<String>,
    /// Where the final receipts and the lasting refusals are written (TACIT_NODE_RECEIPTS), whether they changed since, and when last.
    receipts_file: Option<String>,
    receipts_dirty: bool,
    receipts_written_at: Option<u64>,
    /// When each pending deposit was first told to this node, and its height then (for the leader's alert on a deposit no spend takes).
    deposit_seen: HashMap<[u8; DEPOSIT_LEN], (u64, u64)>,
    /// How many pending deposits are kept at most: MAX_DEPOSITS.
    pub(crate) max_deposits: usize,
}

impl<R: Relation> Leader<R> {
    /// The leader of the chain bound to `chain` whose pools hold at most `caps`, what waits written to TACIT_NODE_MEMPOOL.
    pub fn new(chain: [u8; 32], caps: [u64; ASSETS]) -> Leader<R> {
        let env = |k: &str| std::env::var(k).ok().filter(|f| !f.is_empty());
        let mempool = env("TACIT_NODE_MEMPOOL");
        let receipts = env("TACIT_NODE_RECEIPTS").or_else(|| mempool.as_ref().map(|m| format!("{m}.receipts.json")));
        Leader::with_files(chain, caps, mempool, receipts, std::env::var("TACIT_NODE_START_GATE").map_or(true, |v| v != "0"))
    }

    /// The leader of the chain bound to `chain` whose pools hold at most `caps`, what waits written to `mempool_file` (and what is there
    /// now admitted on POST /restore), taking spends at once and keeping no receipts on disk.
    pub fn with_mempool_file(chain: [u8; 32], caps: [u64; ASSETS], mempool_file: Option<String>) -> Leader<R> {
        Leader::with_files(chain, caps, mempool_file, None, false)
    }

    /// The leader of the chain bound to `chain` whose pools hold at most `caps`: what waits written to `mempool_file` (and what is there
    /// now admitted on POST /restore), the final receipts to `receipts_file` (and those there now answered again), and, `gated`, taking
    /// no spend until POST /restore.
    pub fn with_files(chain: [u8; 32], caps: [u64; ASSETS], mempool_file: Option<String>, receipts_file: Option<String>, gated: bool) -> Leader<R> {
        let saved = mempool_file.as_ref().and_then(|f| std::fs::read(f).ok()).and_then(|b| serde_json::from_slice::<Vec<Value>>(&b).ok()).unwrap_or_default();
        let mut l = Leader {
            node: Node::genesis_capped(chain, caps),
            pending: vec![],
            receipts: BTreeMap::new(),
            receipt_order: VecDeque::new(),
            refused: BTreeMap::new(),
            checked: HashMap::new(),
            built: None,
            queue: BTreeMap::new(),
            deposits: BTreeMap::new(),
            terms: Terms::default(),
            submits: BTreeMap::new(),
            book: crate::addresses::Book::open(
                std::env::var("TACIT_NODE_ADDRESSES").ok().filter(|f| !f.is_empty()),
                env_or("TACIT_NODE_ADDRESS_CAP", crate::addresses::ADDRESS_CAP),
            ),
            address_posts: BTreeMap::new(),
            mempool_file,
            saved,
            written: Some(vec![]),
            starting: gated,
            gated,
            lasting: BTreeSet::new(),
            receipts_file,
            receipts_dirty: false,
            receipts_written_at: None,
            deposit_seen: HashMap::new(),
            max_deposits: MAX_DEPOSITS,
        };
        l.load_receipts();
        l
    }

    /// Takes up the receipts written before a restart: the final ones (a waiting spend's is made again when the restore admits it), and the
    /// lasting refusals. A file that does not read is said and left for the next write to replace.
    fn load_receipts(&mut self) {
        let Some(f) = self.receipts_file.clone() else { return };
        let Ok(bytes) = std::fs::read(&f) else { return };
        let Ok(v) = serde_json::from_slice::<Value>(&bytes) else {
            eprintln!("tacit-node-v2: {f} does not read as receipts: left out");
            return;
        };
        for r in v["receipts"].as_array().into_iter().flatten().take(MAX_SAVED_RECEIPTS) {
            if let (Some(id), Some("landed" | "refused")) = (r["id"].as_str(), r["status"].as_str()) {
                if self.receipts.insert(id.to_string(), r.clone()).is_none() {
                    self.receipt_order.push_back(id.to_string());
                }
            }
        }
        for p in v["refused"].as_array().into_iter().flatten().take(MAX_REFUSED) {
            if let (Some(id), Some(why)) = (p[0].as_str(), p[1].as_str()) {
                self.refused.insert(id.to_string(), why.to_string());
                self.lasting.insert(id.to_string());
            }
        }
    }

    /// Writes the final receipts (the newest MAX_SAVED_RECEIPTS) and the lasting refusals to TACIT_NODE_RECEIPTS, whole and atomically,
    /// when they changed and at most every TACIT_NODE_RECEIPTS_SECS (`force`: now); a write that fails is said and tried again.
    fn persist_receipts(&mut self, now: u64, force: bool) {
        let Some(f) = self.receipts_file.clone() else { return };
        if !self.receipts_dirty {
            return;
        }
        if !force && self.receipts_written_at.is_some_and(|t| now < t.saturating_add(env_or("TACIT_NODE_RECEIPTS_SECS", RECEIPTS_SECS))) {
            return;
        }
        let mut seen = BTreeSet::new();
        let mut out: Vec<&Value> = vec![];
        for id in self.receipt_order.iter().rev() {
            if out.len() >= MAX_SAVED_RECEIPTS {
                break;
            }
            if let Some(r) = self.receipts.get(id).filter(|r| matches!(r["status"].as_str(), Some("landed" | "refused"))) {
                if seen.insert(id) {
                    out.push(r);
                }
            }
        }
        out.reverse();
        let refused: Vec<Value> = self.lasting.iter().filter_map(|id| self.refused.get(id).map(|why| json!([id, why]))).collect();
        let body = serde_json::to_vec(&json!({ "receipts": out, "refused": refused })).unwrap_or_default();
        let tmp = format!("{f}.tmp");
        match std::fs::write(&tmp, body).and_then(|_| std::fs::rename(&tmp, &f)) {
            Ok(()) => {
                self.receipts_dirty = false;
                self.receipts_written_at = Some(now);
            }
            Err(e) => eprintln!("tacit-node-v2: could not write {f}: {e}"),
        }
    }

    /// Writes what has not been written of the receipts now (a test's restart, or before the node stops).
    pub fn flush(&mut self, now: u64) {
        self.persist_receipts(now, true);
    }

    /// Whether the node is still being caught up (until POST /restore), and takes no spend meanwhile.
    pub fn starting(&self) -> bool {
        self.starting
    }

    pub fn node(&self) -> &Node<R> {
        &self.node
    }

    /// Writes what waits (each spend's bytes) to TACIT_NODE_MEMPOOL, whole and atomically; a write that fails is said and the node
    /// goes on.
    fn persist(&mut self) {
        let Some(f) = self.mempool_file.clone() else { return };
        // what was read at start is not admitted again yet (POST /restore does that once the chain is replayed): writing now would erase it
        if !self.saved.is_empty() {
            return;
        }
        let ids: Vec<String> = self.pending.iter().map(|e| e.id.clone()).collect();
        if self.written.as_ref() == Some(&ids) {
            return;
        }
        let all: Vec<Value> = self.pending.iter().map(saved_form).collect();
        let tmp = format!("{f}.tmp");
        match std::fs::write(&tmp, serde_json::to_vec(&all).unwrap_or_default()).and_then(|_| std::fs::rename(&tmp, &f)) {
            Ok(()) => self.written = Some(ids),
            Err(e) => eprintln!("tacit-node-v2: could not write {f}: {e}"),
        }
    }

    /// A peer or the queue may have landed the effects. Published lists are sorted
    /// separately and do not commit a payload id. Never infer an exact id from them.
    fn matched_effects(&self, e: &Entry) -> Option<Value> {
        let pos = *self.node.nf.by_value.get(e.keys.first()?)?;
        let height = self.node.blocks.partition_point(|b| b.first_nf <= pos);
        let b = self.node.blocks.get(height.checked_sub(1)?)?;
        if !e.keys.iter().all(|k| b.nullifiers.binary_search(k).is_ok()) {
            return None;
        }
        let s = &e.s;
        // Only older roots are listed as anchors. Reconstruct the recent distinct
        // roots from the pre-block roots, skipping blocks that appended no notes.
        if s.live_nullifiers().is_empty() {
            if s.root != [0; 32] { return None; }
        } else if !b.anchors.contains(&s.root) && b.out.prev_root != s.root &&
            !self.node.blocks[..height-1].iter().rev().filter(|p| p.leaves > 0)
                .take(blk::RECENT - 1).any(|p| p.out.prev_root == s.root) {
            return None;
        }
        if e.deposit.is_some_and(|d| !b.deposits.contains(&d)) {
            return None;
        }
        let range = b.first_leaf as usize..(b.first_leaf + b.leaves) as usize;
        if !e.outputs.iter().all(|(leaf, memo)| range.clone().any(|j|
            self.node.notes.leaves()[j] == *leaf && self.node.memos[j] == *memo)) {
            return None;
        }
        let d = &e.spend.data;
        let amount = d.amounts[1];
        let matched = match &d.dest {
            Dest::None => s.exit == 0 && amount == 0 && (!e.outputs.is_empty() || e.deposit.is_some()),
            Dest::Address(to) => s.exit > 0 && amount > 0 && b.exits.contains(&blk::exit_record(&s.asset, amount, to)),
            Dest::Move { to, note } => s.exit > 0 && amount > 0 && b.migrations.contains(&blk::migration_record(to, &s.asset, note, amount)),
        };
        if !matched || blk::body_hash(&blk::body_bytes(&self.node.state.chain, s, d)) != s.body {
            return None;
        }
        self.verified(e).ok()?;
        // (a block lists its exits apart from the keys: with another spend in it, the exit may be that one's, and this spend's notes may have gone
        // in one that pays elsewhere. `exact` says whether the block holds this spend alone, so that what it did can only be this)
        let alone = b.nullifiers.len() == e.keys.len();
        Some(json!({ "id": e.id, "status": "landed", "height": height, "matched": "effects", "exact": alone || matches!(d.dest, Dest::None) }))
    }

    fn restore(&mut self, now: u64) -> Value {
        let (mut restored, mut refused) = (0u32, vec![]);
        for p in std::mem::take(&mut self.saved) {
            let (payload, announce) = match &p {
                Value::Object(_) => (&p["payload"], clean_announce(&p["announce"]).ok()),
                _ => (&p, None),
            };
            match hexv(payload).and_then(|b| self.spend(&b, now, None, announce)) {
                Ok(r) if r["status"] == "landed" => self.written = None,
                Ok(_) => restored += 1,
                Err(why) => refused.push(why),
            }
        }
        // the chain is replayed and what waited is back: spends are taken from here on
        self.starting = false;
        json!({ "restored": restored, "refused": refused })
    }

    fn reset(&mut self) -> Value {
        let chain = self.node.state.chain;
        let kept: Vec<Value> = self.pending.drain(..).map(|e| saved_form(&e)).collect();
        self.saved.extend(kept);
        self.node = Node::genesis_capped(chain, self.node.caps);
        self.queue.clear();
        self.deposits.clear();
        self.built = None;
        self.receipts.clear();
        self.receipt_order.clear();
        self.refused.clear();
        self.lasting.clear();
        self.receipts_dirty = true;
        self.checked.clear();
        self.deposit_seen.clear();
        // (the chain is replayed again from genesis: no spend is checked against it before the next /restore)
        self.starting = self.gated;
        json!({ "height": 0, "state": hx(&self.node.state.digest()), "saved": self.saved.len() })
    }

    fn state(&self) -> Value {
        let s = &self.node.state;
        let last = self.node.blocks.last();
        json!({
            "height": self.node.height(), "state": hx(&s.digest()), "noteRoot": hx(&s.notes.root), "leaves": s.notes.len,
            "nullifiers": s.nf_size - 1, "queue": { "len": s.queue_len, "hash": hx(&s.queue_hash), "known": self.queue.len() },
            "chain": hx(&s.chain), "relation": hx(&R::ID), "time": last.map(|b| b.out.time), "feeTo": hx(&self.terms.fee_to),
            "pools": (0..ASSETS).map(|a| json!({ "asset": a + 1, "name": NAMES[a], "pool": s.pools[a].pool.to_string(), "shares": s.pools[a].shares.to_string(), "cap": self.node.caps[a].to_string() })).collect::<Vec<_>>(),
            "pending": self.pending.len(), "deposits": self.deposits.len(), "starting": self.starting,
        })
    }

    /// `GET /exodus`: the last state's bytes and what an exit is checked against, and, asked for, a note's path and a nullifier's
    /// absence witness.
    fn exodus(&self, position: Option<String>, nullifier: Option<String>) -> Result<Value, (u16, String)> {
        let (s, ws) = (&self.node.state, |v: &[[u8; 32]]| v.iter().map(|x| hx(x)).collect::<Vec<_>>());
        let mut r = json!({
            "height": self.node.height(), "state": hx(&s.digest()), "stateBytes": hx(&s.to_bytes()), "noteRoot": hx(&s.notes.root),
            "notes": s.notes.len, "nfRoot": hx(&s.nf_root), "nfSize": s.nf_size,
            "pools": (0..ASSETS).map(|a| json!({ "asset": a + 1, "pool": s.pools[a].pool.to_string(), "shares": s.pools[a].shares.to_string() })).collect::<Vec<_>>(),
        });
        if let Some(p) = position {
            let i = p.parse::<u64>().map_err(|_| (400, "a position".to_string()))?;
            let path = self.node.notes.path(i).ok_or((404, "no note at that position".to_string()))?;
            r["note"] = json!({ "position": i, "leaf": hx(&self.node.notes.leaves()[i as usize]), "path": ws(&path) });
        }
        if let Some(n) = nullifier {
            let n: [u8; 32] = hex::decode(n.trim_start_matches("0x")).ok().and_then(|b| b.try_into().ok()).ok_or((400, "a 32-byte nullifier".to_string()))?;
            let low = self.node.nf.absent(&n);
            r["nullifier"] = json!({
                "value": hx(&n), "spent": self.node.spent(&n),
                "low": low.as_ref().map(|w| json!({ "value": hx(&w.value), "next": hx(&w.next), "index": w.index, "path": ws(&w.path) })),
                "witness": low.as_ref().map(|w| hx(&[n.as_slice(), &w.value, &w.next, &w.index.to_be_bytes(), &w.path.concat()].concat())),
            });
        }
        Ok(r)
    }

    /// The receipt of a spend taken into the mempool: what the node checked (its proof, its notes unspent on its state, a trial block of it) and
    /// what it is bound to, the spend's bytes (`id`), its keys, its new notes, the root it names and the state it was checked on, for the
    /// block after the chain's height. It is the node's word that a block it builds may take the spend, not a block: only `landed` is final.
    fn accepted(&self, e: &Entry, now: u64) -> Value {
        json!({
            "id": e.id, "status": "queued", "acceptedAt": now, "expectedHeight": self.node.height() + 1,
            "checkedOnState": hx(&self.node.state.digest()), "anchor": hx(&e.s.root),
            "nullifiers": e.keys.iter().map(|k| hx(k)).collect::<Vec<_>>(), "outputs": e.outputs.iter().map(|(l, _)| hx(l)).collect::<Vec<_>>(),
        })
    }

    /// The spends of the block last built, still waiting, read as only accepted again (that block was not landed).
    fn requeue_building(&mut self) {
        let Some(b) = self.built.take() else { return };
        for id in b.ids {
            let Some(e) = self.pending.iter().find(|e| e.id == id) else { continue };
            if self.receipts.get(&id).is_some_and(|r| r["status"] == "building") {
                let r = self.accepted(e, self.receipts[&id]["acceptedAt"].as_u64().unwrap_or(0));
                self.receipt(&id, r);
            }
        }
    }

    /// The pending deposits no waiting spend takes in, nor a queue entry this node knows of, with when this node was first told of each
    /// (unix seconds) and its height then: the leader says so of one that waits too long, since the spend that takes it in is the only
    /// way its value enters the chain and a wallet's copy may be all that is left of it. (The leader's alone: which deposits have their
    /// spend waiting groups a deposit with a spend.)
    fn orphans(&mut self) -> Vec<Value> {
        let deposits = &self.deposits;
        self.deposit_seen.retain(|record, _| deposits.range((*record, [0u8; 20])..=(*record, [0xffu8; 20])).next().is_some());
        let mut taken: BTreeSet<[u8; DEPOSIT_LEN]> = self.pending.iter().filter_map(|e| e.deposit).collect();
        for (p, _) in self.queue.values() {
            if let Some((s, f)) = blk::forced_spend::<R>(p).filter(|(s, _)| s.dep > 0) {
                taken.insert(blk::deposit_record(&s.asset, s.dep, &s.body, f.data.amounts[0]));
            }
        }
        self.deposits
            .iter()
            .filter(|((record, _), _)| !taken.contains(record))
            .map(|((record, refund), at)| {
                let (seen_at, seen_height) = self.deposit_seen.get(record).copied().unwrap_or((0, 0));
                json!({ "record": hx(record), "refund": hx(refund), "reclaimAt": at, "seenAt": seen_at, "seenHeight": seen_height })
            })
            .collect()
    }

    fn fee_quote(&self) -> Value {
        let s = &self.node.state;
        let assets: Vec<Value> = (0..ASSETS)
            .map(|a| {
                let p = s.pools[a];
                let tip = self.terms.tips[a];
                let shares = |of_notes: bool| tip.and_then(|t| fee_for_tip(&p, a, t, of_notes)).map(|f| f.to_string());
                json!({
                    "asset": a + 1, "name": NAMES[a], "least": MIN_FEE[a].to_string(), "leastFee": p.least_fee(a).to_string(),
                    "tip": tip.map(|t| t.to_string()), "fee": shares(true), "depositFee": shares(false), "floor": self.terms.floors[a].to_string(),
                    "pool": p.pool.to_string(), "shares": p.shares.to_string(), "cap": self.node.caps[a].to_string(),
                })
            })
            .collect();
        json!({ "feeTo": hx(&self.terms.fee_to), "height": self.node.height(), "estimateSeconds": env_or("TACIT_NODE_BLOCK_ESTIMATE_SECS", 300u64), "assets": assets })
    }

    /// Refuses a spend for good with `why`: `lasting` when no change of the chain undoes it (so a restart refuses it again).
    fn refuse(&mut self, id: &str, why: String, lasting: bool) {
        if self.refused.len() >= MAX_REFUSED {
            self.refused.clear();
            self.lasting.clear();
        }
        self.refused.insert(id.to_string(), why.clone());
        if lasting {
            self.lasting.insert(id.to_string());
        } else {
            self.lasting.remove(id);
        }
        self.receipt(id, json!({ "id": id, "status": "refused", "error": why }));
    }

    /// Sets a submission's receipt. At most MAX_RECEIPTS are kept: past that the oldest let go first, a waiting spend's never.
    fn receipt(&mut self, id: &str, r: Value) {
        self.receipts_dirty = true;
        if self.receipts.insert(id.to_string(), r).is_none() {
            self.receipt_order.push_back(id.to_string());
        }
        let mut turns = self.receipt_order.len();
        while self.receipts.len() > MAX_RECEIPTS && turns > 0 {
            turns -= 1;
            let Some(old) = self.receipt_order.pop_front() else { break };
            if self.pending.iter().any(|e| e.id == old) {
                self.receipt_order.push_back(old);
            } else {
                self.receipts.remove(&old);
            }
        }
        // (ids whose receipts went another way, by /drop or /reset, are let go of here too)
        if self.receipt_order.len() > 2 * MAX_RECEIPTS {
            let mut seen = BTreeSet::new();
            let receipts = &self.receipts;
            self.receipt_order.retain(|id| receipts.contains_key(id) && seen.insert(id.clone()));
        }
    }

    /// What the spend's tip is worth to the leader (wei): a block takes the spends worth most first.
    fn worth(&self, e: &Entry) -> u128 {
        self.tip(e) as u128 * self.terms.weights[e.asset()]
    }

    /// What the spend tips whoever its block names, in units at the current rate.
    fn tip(&self, e: &Entry) -> u64 {
        let a = e.asset();
        self.node.state.pools[a].tip(a, e.s.fee, if e.s.live_nullifiers().is_empty() { 0 } else { MIN_FEE[a] }).unwrap_or(0)
    }

    /// Whether a block of this spend alone could be built at `time`, remembered for the state, caps and payee it was checked on (a trial
    /// block copies the whole nullifier tree, and every waiting spend is checked at every build). A spend the block program stops on (a
    /// panic) is not takeable: no prover can prove a block of it.
    fn takeable(&mut self, e: &Entry, time: u64) -> Result<(), String> {
        let basis: Basis = (self.node.state.digest(), self.node.caps, self.terms.fee_to);
        if let Some((b, r)) = self.checked.get(&e.id) {
            if *b == basis {
                return r.clone();
            }
        }
        let r = catch_unwind(AssertUnwindSafe(|| self.node.build(std::slice::from_ref(&e.spend), &[], &[], time, self.terms.fee_to).map(|_| ())))
            .unwrap_or_else(|_| Err("the block program stops on it".into()));
        if self.checked.len() >= MAX_CHECKED {
            self.checked.clear();
        }
        self.checked.insert(e.id.clone(), (basis, r.clone()));
        r
    }

    /// The pending deposits kept for `record`, by refund address, with when each may be reclaimed.
    fn kept(&self, record: &[u8; DEPOSIT_LEN]) -> impl Iterator<Item = ([u8; 20], u64)> + '_ {
        self.deposits.range((*record, [0u8; 20])..=(*record, [0xffu8; 20])).map(|((_, refund), at)| (*refund, *at))
    }

    /// Whether the spend takes in a deposit for which no mined `Deposited` event has shown one.
    fn unfunded(&self, e: &Entry) -> bool {
        e.deposit.is_some_and(|d| self.kept(&d).next().is_none())
    }

    /// The refund address of the pending deposit a block that may land up to `safe_until` takes in for `record`: of those kept for it
    /// and not in `skip`, the one reclaimable last, when it cannot be reclaimed before then.
    fn refund_for(&self, record: &[u8; DEPOSIT_LEN], safe_until: u64, skip: &[Kept]) -> Option<[u8; 20]> {
        self.kept(record).filter(|(refund, at)| *at > safe_until && !skip.contains(&(*record, *refund))).max_by_key(|(_, at)| *at).map(|(refund, _)| refund)
    }

    /// Posted bytes read as a spend, with what can be checked of them cheaply and for good: a spend whose header says what it does, of
    /// a root a block ended at. Callers check spent keys and the proof separately.
    fn parse(&self, payload: &[u8], now: u64, from: Option<IpAddr>) -> Result<Entry, String> {
        if payload.len() > MAX_FORCED_LEN {
            return Err("more bytes than the landing contract queues".into());
        }
        let (s, f) = blk::forced_spend::<R>(payload).ok_or("not a spend's bytes, or a header that does not say what the spend does")?;
        if !s.live_nullifiers().is_empty() && !self.node.knows_root(&s.root) {
            return Err(ROOT_UNKNOWN.into());
        }
        let keys = s.spent_keys();
        let outputs = (0..2).filter(|&i| s.out[i] != [0u8; 32]).map(|i| (s.out[i], f.memos[i].to_vec())).collect();
        let deposit = (s.dep > 0).then(|| blk::deposit_record(&s.asset, s.dep, &s.body, f.data.amounts[0]));
        let spend = SpendIn { publics: f.publics, proof: payload[f.proof.0..f.proof.1].to_vec(), data: f.data.clone() };
        Ok(Entry { id: hex::encode(blk::payload_hash(payload)), payload: payload.to_vec(), spend, s, keys, outputs, deposit, at: now, from, announce: None })
    }

    /// The spend's proof checked: one whose check panics is refused as one that does not verify (only here: a block program that reads it
    /// stops, `build`).
    fn verified(&self, e: &Entry) -> Result<(), String> {
        if catch_unwind(AssertUnwindSafe(|| Remembered::<R>::verify(&e.spend.publics, &e.spend.proof))).unwrap_or(false) {
            Ok(())
        } else {
            Err("the spend's proof does not verify".into())
        }
    }

    /// A spend handed in: read and checked on its own (its proof last, the one check that costs), against what waits, and alone against
    /// the chain by a trial block.
    fn spend(&mut self, payload: &[u8], now: u64, from: Option<IpAddr>, announce: Option<Value>) -> Result<Value, String> {
        let id = hex::encode(blk::payload_hash(payload));
        if let Some(why) = self.refused.get(&id) {
            return Err(why.clone());
        }
        // (a resend is answered from its receipt, unless that says it was refused not for good: then it is checked again)
        if let Some(r) = self.receipts.get(&id).filter(|r| r["status"] != "refused") {
            return Ok(r.clone());
        }
        let mut e = match self.parse(payload, now, from) {
            Ok(e) => e,
            Err(why) => {
                let lasting = why != ROOT_UNKNOWN;
                self.refuse(&id, why.clone(), lasting);
                return Err(why);
            }
        };
        // (refused as asked, not for good: the same spend may come again without it)
        if announce.is_some() && !matches!(e.spend.data.dest, Dest::Address(_)) {
            return Err("an announcement goes with an exit to an address".into());
        }
        if e.keys.iter().any(|k| self.node.spent(k)) {
            if let Some(r) = self.matched_effects(&e) {
                self.receipt(&id, r.clone());
                return Ok(r);
            }
            let why = "a note it spends, or its deposit, is spent".to_string();
            self.refuse(&id, why.clone(), true);
            return Err(why);
        }
        e.announce = announce;
        if self.pending.iter().any(|p| p.keys.iter().any(|k| e.keys.contains(k))) {
            return Err("a note it spends is being spent by a spend already waiting".into());
        }
        if self.unfunded(&e) {
            self.expire_unfunded(now);
            if self.pending.iter().filter(|p| self.unfunded(p)).count() >= MAX_UNFUNDED {
                return Err("too many spends wait on deposits not yet made".into());
            }
            let cap = env_or("TACIT_NODE_UNFUNDED_PER_CLIENT", UNFUNDED_PER_CLIENT);
            if let Some(ip) = from {
                if self.pending.iter().filter(|p| p.from == Some(ip) && self.unfunded(p)).count() >= cap {
                    return Err("this address already has as many spends waiting on deposits not yet made as it may".into());
                }
            }
        }
        if let Some(ip) = from {
            let cap = env_or("TACIT_NODE_PENDING_PER_CLIENT", PENDING_PER_CLIENT);
            if self.pending.iter().filter(|p| p.from == Some(ip)).count() >= cap {
                return Err("this address already has as many spends waiting as it may".into());
            }
        }
        // (a deposit already on Ethereum has left its depositor's hands: a spend that only takes it in is not refused for what it tips;
        // one that also spends notes tips like any other, or a deposit would carry a free spend)
        let a = e.asset();
        let tip = self.tip(&e);
        let tip_free = e.deposit.is_some() && e.s.live_nullifiers().is_empty() && !self.unfunded(&e);
        if tip < self.terms.floors[a] && !tip_free {
            return Err(format!("it tips {tip} units of {}, less than the {} this leader takes", NAMES[a], self.terms.floors[a]));
        }
        // a full mempool takes a spend only in place of the one worth least (of those, the one that came last: the mempool keeps the order
        // spends came in), and only when it is worth more: so spends that tip nothing cannot keep out those that tip (weighed before the
        // proof is checked, which costs)
        let evict = if self.pending.len() >= MAX_PENDING {
            // (a spend whose deposit no one has made yet can go in no block, whatever it says it tips: it ranks below every one that can)
            let rank = |p: &Entry| (!self.unfunded(p), self.worth(p));
            let worth = rank(&e);
            match self.pending.iter().enumerate().map(|(i, p)| (rank(p), Reverse(i), p.id.clone())).min() {
                Some((least, _, id)) if worth > least => Some(id),
                _ => return Err("the mempool is full".into()),
            }
        } else {
            None
        };
        if let Err(why) = self.verified(&e) {
            self.refuse(&id, why.clone(), true);
            return Err(why);
        }
        self.takeable(&e, now).map_err(|why| format!("not takeable now: {why}"))?;
        if let Some(old) = evict {
            self.pending.retain(|p| p.id != old);
            // (not refused for good: it may be sent again, tipping more or once there is room)
            self.receipt(&old, json!({ "id": old, "status": "refused", "error": "the mempool is full, and a spend worth more to the leader took its place" }));
        }
        let r = self.accepted(&e, now);
        self.pending.push(e);
        self.receipt(&id, r.clone());
        Ok(r)
    }

    /// Refuses the spends that have waited past their time for a deposit that was never made, without waiting for the next build: on an
    /// idle chain they would keep their places.
    fn expire_unfunded(&mut self, now: u64) {
        let secs = env_or("TACIT_NODE_UNFUNDED_SECS", UNFUNDED_SECS);
        let late: Vec<String> = self.pending.iter().filter(|p| now >= p.at.saturating_add(secs) && self.unfunded(p)).map(|p| p.id.clone()).collect();
        self.pending.retain(|p| !late.contains(&p.id));
        for id in late {
            self.refuse(&id, UNFUNDED_LATE.to_string(), false);
        }
    }

    /// The bytes `force` takes for a spend, checked as a submitted spend is on its own.
    fn forced(&self, payload: &[u8], now: u64) -> Result<Value, String> {
        let e = self.parse(payload, now, None)?;
        if e.keys.iter().any(|k| self.node.spent(k)) {
            return Err("a note it spends, or its deposit, is spent".into());
        }
        self.verified(&e)?;
        let deposit = (e.s.dep > 0).then(|| json!({ "shares": e.s.dep.to_string(), "amount": e.spend.data.amounts[0].to_string(), "body": hx(&e.s.body) }));
        Ok(json!({
            "payload": hx(payload), "hash": hx(&blk::payload_hash(payload)),
            "header": { "anchor": hx(&e.s.root), "asset": e.asset() + 1, "flags": payload[64], "deposit": deposit },
        }))
    }

    /// Takes out of the mempool every spend no block could take at `time` (Ethereum's clock) on its own, every spend whose deposit may be
    /// reclaimed by then, and every spend that has waited past its time (`now`, this node's clock) for a deposit that was never made, each
    /// refused with its reason unless the published effects match.
    fn prune(&mut self, time: u64, now: u64) {
        let unfunded_secs = env_or("TACIT_NODE_UNFUNDED_SECS", UNFUNDED_SECS);
        // (receipts are set once every spend left is back in the mempool, so none of theirs is let go meanwhile)
        let (mut went, mut refused) = (vec![], vec![]);
        for e in std::mem::take(&mut self.pending) {
            let why = if self.unfunded(&e) && now >= e.at.saturating_add(unfunded_secs) {
                Some(UNFUNDED_LATE.to_string())
            } else if !self.unfunded(&e) && e.deposit.is_some_and(|d| self.kept(&d).all(|(_, reclaim_at)| reclaim_at <= time)) {
                Some("its deposit may be reclaimed now, so no block takes it in; its refund address may post the spend to the queue, which holds the deposit".to_string())
            } else {
                self.takeable(&e, time).err().map(|w| format!("no longer takeable: {w}"))
            };
            match why {
                None => self.pending.push(e),
                Some(why) => match self.matched_effects(&e) {
                    Some(r) => went.push((e.id, r)),
                    None => refused.push((e.id, why)),
                },
            }
        }
        for (id, r) in went {
            self.receipt(&id, r);
        }
        for (id, why) in refused {
            self.refuse(&id, why, false);
        }
        // a deposit that may be reclaimed is never taken in by a block of this leader's again
        self.deposits.retain(|_, reclaim_at| *reclaim_at > time);
    }

    /// Of these spends (best first, none spending what an earlier one spends), the ones a block with the queue's entries takes: all of
    /// them when they build together, else each in turn that still lets the block build.
    fn select(&self, spends: Vec<Entry>, skipped: &[[u8; 32]], queued: &[Vec<u8>], time: u64, fee_to: [u8; 20]) -> Vec<Entry> {
        let builds = |sp: &[Entry]| {
            let own: Vec<SpendIn> = sp.iter().map(|e| e.spend.clone()).collect();
            catch_unwind(AssertUnwindSafe(|| self.node.build(&own, skipped, queued, time, fee_to).is_ok())).unwrap_or(false)
        };
        if builds(&spends) {
            return spends;
        }
        let mut out = vec![];
        for e in spends {
            out.push(e);
            if !builds(&out) {
                out.pop();
            }
        }
        out
    }

    /// Whether a waiting spend could go in a block that may land up to `safe_until`: a deposit it takes in is known and cannot be
    /// reclaimed before then.
    fn ready(&self, e: &Entry, safe_until: u64, skip: &[Kept]) -> bool {
        e.deposit.is_none_or(|d| self.refund_for(&d, safe_until, skip).is_some())
    }

    /// `Node::build_checked`, or why not. A block program that stops (panics) on a block stops in every prover too, which cannot catch it:
    /// then the first of the queue's entries it stops on is named (`first` is the index of the first of `queued`), which no block that reads
    /// it can be proven with, so the leader reads only the entries before it until the chain is stuck and it may be passed over unread.
    fn built_or_why(&self, own: &[SpendIn], skipped: &[[u8; 32]], queued: &[Vec<u8>], time: u64, fee_to: [u8; 20], first: u64) -> Result<Built, String> {
        if let Ok(b) = catch_unwind(AssertUnwindSafe(|| self.node.build_checked(own, skipped, queued, time, fee_to))) {
            return b;
        }
        for k in 0..queued.len() {
            if catch_unwind(AssertUnwindSafe(|| self.node.build_checked(&[], skipped, &queued[..=k], time, fee_to))).is_err() {
                return Err(format!("the queue's entry {} stops the block program (a panic): no block that reads it can be proven", first + k as u64));
            }
        }
        Err("the block program stops on these spends (a panic)".into())
    }

    /// Sets the caps the next block takes deposits in under, and spends are judged by: four value units, as strings or numbers.
    fn set_caps(&mut self, c: &Value) -> Result<[u64; ASSETS], String> {
        let caps: Vec<u64> = c.as_array().ok_or("caps")?.iter().map(|v| v.as_str().and_then(|s| s.parse().ok()).or(v.as_u64())).collect::<Option<_>>().ok_or("caps are four numbers")?;
        self.node.caps = caps.try_into().map_err(|_| "caps are four numbers")?;
        Ok(self.node.caps)
    }

    /// The next block: the waiting spends worth most to the leader that are ready, and the queue's next `take` entries, the first `skip`
    /// of them passed over unread.
    fn build(&mut self, b: &Value, now: u64) -> Result<Value, String> {
        let time = b["time"].as_u64().ok_or("time")?;
        let fee_to = match b.get("feeTo").filter(|v| !v.is_null()) {
            Some(v) => fixed::<20>(v)?,
            None => self.terms.fee_to,
        };
        let take = b["take"].as_u64().unwrap_or(0);
        let pass = b["skip"].as_u64().unwrap_or(0);
        if pass > take {
            return Err("skip is more than take".into());
        }
        let max = b["max"].as_u64().map_or(MAX_SPENDS, |m| m as usize);
        let max_keys = b["maxKeys"].as_u64().map_or(MAX_KEYS, |m| m as usize);
        let max_bytes = b["maxBytes"].as_u64().map_or(MAX_BYTES, |m| m as usize);
        let safe_until = b["safeUntil"].as_u64().unwrap_or(time.saturating_add(LANDING_SECS));
        let exclude = ids_of(&b["exclude"]);
        let skip: Vec<Kept> = b["excludeDeposits"].as_array().map(|a| a.iter().filter_map(|v| Some((fixed::<DEPOSIT_LEN>(&v["record"]).ok()?, fixed::<20>(&v["refund"]).ok()?))).collect()).unwrap_or_default();
        let only = b.get("only").filter(|v| v.is_array()).map(ids_of);
        // the caps the landing contract holds in force at the block's time (`capsAt`), which the block must name
        if let Some(c) = b.get("caps").filter(|v| !v.is_null()) {
            self.set_caps(c)?;
        }
        self.prune(time, now);
        let first = self.node.state.queue_len;
        let known = |i: u64| self.queue.get(&i).cloned().ok_or(format!("queue entry {i} is not known"));
        let skipped: Vec<[u8; 32]> = (first..first + pass).map(|i| known(i).map(|(p, _)| blk::payload_hash(&p))).collect::<Result<_, _>>()?;
        let entries: Vec<(Vec<u8>, [u8; 20])> = (first + pass..first + take).map(known).collect::<Result<_, _>>()?;
        let queued: Vec<Vec<u8>> = entries.iter().map(|(p, _)| p.clone()).collect();
        let worth = |e: &Entry| self.tip(e) as u128 * self.terms.weights[e.asset()];
        let mut ready: Vec<&Entry> = self
            .pending
            .iter()
            .filter(|e| !exclude.contains(&e.id) && only.as_ref().is_none_or(|o| o.contains(&e.id)) && self.ready(e, safe_until, &skip))
            .collect();
        ready.sort_by_key(|e| (Reverse(worth(e)), e.at, e.id.clone()));
        // its own spends fill what a landing's calldata may hold beside the queue's entries it takes (each as much as its spend adds, should it
        // be taken)
        let queued_bytes: usize = queued.iter().map(|p| blk::forced_spend::<R>(p).map_or(0, |(s, _)| list_bytes(&s))).sum();
        let mut room = max_bytes.saturating_sub(FIXED_BYTES + queued_bytes);
        // (and the keys a landing takes, the entries' counted as taken)
        let mut keys_left = max_keys.saturating_sub(queued.iter().map(|p| blk::forced_spend::<R>(p).map_or(0, |(s, _)| s.spent_keys().len())).sum());
        let mut used = BTreeSet::new();
        let mut chosen = vec![];
        for e in ready {
            if chosen.len() >= max {
                break;
            }
            if e.keys.iter().any(|k| used.contains(k)) || e.list_bytes() > room || e.keys.len() > keys_left {
                continue;
            }
            room -= e.list_bytes();
            keys_left -= e.keys.len();
            used.extend(e.keys.iter().copied());
            chosen.push(e.clone());
        }
        let chosen = self.select(chosen, &skipped, &queued, time, fee_to);
        let own: Vec<SpendIn> = chosen.iter().map(|e| e.spend.clone()).collect();
        let built = self.built_or_why(&own, &skipped, &queued, time, fee_to, first + pass)?;
        let mut by_hash: HashMap<[u8; 32], Vec<u8>> = HashMap::new();
        for (_, m) in chosen.iter().flat_map(|e| e.outputs.iter()) {
            by_hash.insert(blk::memo_hash(m), m.clone());
        }
        for p in &queued {
            if let Some(f) = blk::forced_parts(p) {
                for m in f.memos {
                    by_hash.insert(blk::memo_hash(m), m.to_vec());
                }
            }
        }
        let memos: Vec<Vec<u8>> = built.data.outputs.iter().map(|o| by_hash.get(&o[32..]).cloned().ok_or("a new note without its memo")).collect::<Result<_, _>>()?;
        // whose pending deposit the landing takes in for each record: for its own spends, one kept for the record; for a queued spend, the
        // deposit its poster keeps (only a deposit's refund address may queue the spend that takes it in)
        let mut refund_of: HashMap<[u8; DEPOSIT_LEN], [u8; 20]> = HashMap::new();
        for e in &chosen {
            if let Some(d) = e.deposit {
                refund_of.insert(d, self.refund_for(&d, safe_until, &skip).ok_or("a deposit no longer kept")?);
            }
        }
        for ((p, by), taken) in entries.iter().zip(&built.taken) {
            if let Some((s, f)) = blk::forced_spend::<R>(p).filter(|(s, _)| *taken && s.dep > 0) {
                refund_of.insert(blk::deposit_record(&s.asset, s.dep, &s.body, f.data.amounts[0]), *by);
            }
        }
        let refunds: Vec<String> = built.data.deposits.iter().map(|d| refund_of.get(d).map(|r| hx(r)).ok_or("a deposit with no refund address")).collect::<Result<_, _>>()?;
        let ids: Vec<String> = chosen.iter().map(|e| e.id.clone()).collect();
        let announces: Vec<Value> = chosen
            .iter()
            .filter_map(|e| match (&e.announce, &e.spend.data.dest) {
                (Some(a), Dest::Address(to)) => Some(json!({ "asset": hx(&e.s.asset), "exitTo": hx(to), "announce": a })),
                _ => None,
            })
            .collect();
        let leaves: Vec<[u8; 32]> = built.data.outputs.iter().map(|o| o[..32].try_into().expect("a leaf")).collect();
        let result = json!({
            "input": hx(&built.input.to_bytes()),
            "publicValues": hx(&built.out.encode()),
            "height": self.node.height() + 1,
            "time": time,
            "feeTo": hx(&fee_to),
            "includes": ids,
            "announces": announces,
            "queueTaken": take,
            "skipped": pass,
            "taken": built.taken,
            "state": hx(&built.out.next),
            "noteRoot": hx(&built.out.next_root),
            "lists": {
                "leaves": hx(&leaves.concat()),
                "memos": hx(&memos.concat()),
                "nullifiers": built.data.nullifiers.iter().map(|n| hx(n)).collect::<Vec<_>>(),
                "anchors": built.data.anchors.iter().map(|n| hx(n)).collect::<Vec<_>>(),
                "deposits": hx(&built.data.deposits.concat()),
                "exits": hx(&built.data.exits.concat()),
                "refunds": refunds,
                "migrations": hx(&built.data.migrations.concat()),
                "migrationTotals": hx(&built.data.migration_totals.concat()),
            },
        });
        // (a block built again in place of one not landed: the spends of the first it no longer holds wait again)
        self.requeue_building();
        for id in &ids {
            if let Some(e) = self.pending.iter().find(|e| &e.id == id) {
                let mut r = self.accepted(e, self.receipts.get(id).and_then(|r| r["acceptedAt"].as_u64()).unwrap_or(now));
                r["status"] = json!("building");
                r["expectedHeight"] = result["height"].clone();
                r["blockState"] = result["state"].clone();
                r["blockNoteRoot"] = result["noteRoot"].clone();
                r["builtAt"] = json!(now);
                self.receipt(id, r);
            }
        }
        self.built = Some(LastBuilt { ids, words: built.out.words().to_vec() });
        Ok(result)
    }

    /// A block that landed on Ethereum: replayed from what it published, which must reach the state its proof committed. What it took
    /// leaves the mempool, its deposits and the queue's entries it passed are let go, and every spend left is checked again.
    fn landed(&mut self, b: &Value, now: u64) -> Result<Value, String> {
        let l = &b["lists"];
        let tx_hash = b["txHash"].as_str().filter(|h| !h.is_empty()).map(str::to_string);
        let published = Published::from_lists(&hexv(&b["publicValues"])?, &hexv(&l["leaves"])?, &hexv(&l["memos"])?, words(&l["nullifiers"])?, words(&l["anchors"])?, &hexv(&l["deposits"])?, &hexv(&l["exits"])?, &hexv(&l["migrations"])?, &hexv(&l["migrationTotals"])?)?;
        self.node.land(&published)?;
        let height = self.node.height();
        // (the block built here, if that is the one that landed, word for word: its words commit every list, the exits with the rest. Another's
        // landing must not mark this one's spends landed: what it took of them is read from its effects, in `prune`)
        let ours = self.built.as_ref().is_some_and(|bt| bt.words == published.words);
        let included = if ours { self.built.take().map(|bt| bt.ids).unwrap_or_default() } else { vec![] };
        self.built = None;
        for id in &included {
            let mut receipt = json!({ "id": id, "status": "landed", "height": height });
            if let Some(hash) = &tx_hash { receipt["txHash"] = json!(hash); }
            self.receipt(id, receipt);
        }
        self.pending.retain(|e| !included.contains(&e.id));
        // (every deposit kept for a record taken in is one spend's, which no block takes again)
        self.deposits.retain(|(record, _), _| !published.deposits.contains(record));
        self.queue = self.queue.split_off(&self.node.state.queue_len);
        let time = self.node.blocks.last().map_or(now, |b| b.out.time);
        self.prune(time, now);
        Ok(self.state())
    }

    fn queued(&mut self, b: &Value) -> Result<Value, String> {
        for e in b["entries"].as_array().ok_or("entries")? {
            let index = e["index"].as_u64().ok_or("an entry's index")?;
            let payload = hexv(&e["payload"])?;
            if payload.len() > MAX_FORCED_LEN {
                return Err("an entry larger than the landing contract queues".into());
            }
            if index < self.node.state.queue_len {
                continue;
            }
            let by = fixed::<20>(&e["by"])?;
            if self.queue.len() >= MAX_QUEUE_AHEAD && !self.queue.contains_key(&index) {
                return Err("too many queue entries ahead of the chain".into());
            }
            self.queue.insert(index, (payload, by));
        }
        Ok(json!({ "from": self.node.state.queue_len, "known": self.queue.len() }))
    }

    fn deposited(&mut self, b: &Value, now: u64) -> Result<Value, String> {
        let (mut added, mut cleared, mut left) = (0, false, vec![]);
        for d in b["deposits"].as_array().ok_or("deposits")? {
            let record = fixed::<DEPOSIT_LEN>(&d["record"])?;
            let refund = fixed::<20>(&d["refund"])?;
            let reclaim_at = d["reclaimAt"].as_u64().ok_or("when the deposit may be reclaimed")?;
            let body: [u8; 32] = record[64..96].try_into().expect("32 bytes");
            // one a block has taken in already is not pending
            if blk::asset_index(&record[..32].try_into().expect("32 bytes")).is_none() || self.node.spent(&blk::deposit_nullifier(&body)) {
                continue;
            }
            if self.deposits.len() >= self.max_deposits && !self.deposits.contains_key(&(record, refund)) {
                // those that may be reclaimed by now go first (no block of this leader's takes them); past that the rest are left out and named,
                // for the leader to tell again: a full book holds up neither the ones it has nor the next build
                if !cleared {
                    self.deposits.retain(|_, at| *at > now);
                    cleared = true;
                }
                if self.deposits.len() >= self.max_deposits {
                    left.push(json!({ "record": hx(&record), "refund": hx(&refund) }));
                    continue;
                }
            }
            added += usize::from(self.deposits.insert((record, refund), reclaim_at).is_none());
            let height = self.node.height();
            self.deposit_seen.entry(record).or_insert((now, height));
            if self.deposit_seen.len() > MAX_DEPOSITS {
                let deposits = &self.deposits;
                self.deposit_seen.retain(|r, _| deposits.range((*r, [0u8; 20])..=(*r, [0xffu8; 20])).next().is_some());
            }
        }
        Ok(json!({ "added": added, "known": self.deposits.len(), "left": left }))
    }

    fn undeposited(&mut self, b: &Value) -> Result<Value, String> {
        let gone: Vec<Kept> = b["deposits"].as_array().ok_or("deposits")?.iter().map(|v| Ok((fixed::<DEPOSIT_LEN>(&v["record"])?, fixed::<20>(&v["refund"])?))).collect::<Result<_, String>>()?;
        let reason = b["reason"].as_str().filter(|r| !r.is_empty()).map_or("its deposit is no longer pending on Ethereum".to_string(), |r| r.chars().take(200).collect());
        for k in &gone {
            self.deposits.remove(k);
        }
        let mut refused = vec![];
        for e in std::mem::take(&mut self.pending) {
            if e.deposit.is_some_and(|d| gone.iter().any(|(r, _)| *r == d)) && self.unfunded(&e) {
                refused.push(e.id);
            } else {
                self.pending.push(e);
            }
        }
        for id in &refused {
            self.refuse(id, reason.clone(), false);
        }
        Ok(json!({ "refused": refused.len(), "known": self.deposits.len() }))
    }

    fn set_terms(&mut self, b: &Value) -> Result<Value, String> {
        let list = |k: &str| -> Result<Vec<Option<u128>>, String> {
            match b.get(k) {
                None | Some(Value::Null) => Ok(vec![None; ASSETS]),
                Some(Value::Array(a)) if a.len() == ASSETS => a.iter().map(|v| if v.is_null() { Ok(None) } else { number(v).map(Some).ok_or(format!("{k}: numbers or null")) }).collect(),
                _ => Err(format!("{k}: one for each of the {ASSETS} assets")),
            }
        };
        let fee_to = match b.get("feeTo").filter(|v| !v.is_null()) {
            Some(v) => fixed::<20>(v)?,
            None => self.terms.fee_to,
        };
        let u64s = |v: Vec<Option<u128>>| -> Result<Vec<Option<u64>>, String> { v.into_iter().map(|x| x.map(|n| u64::try_from(n).map_err(|_| "a tip past u64".to_string())).transpose()).collect() };
        let tips = u64s(list("tips")?)?;
        let floors = u64s(list("floors")?)?;
        let weights = list("weights")?;
        self.terms = Terms {
            fee_to,
            tips: core::array::from_fn(|a| tips[a]),
            floors: core::array::from_fn(|a| floors[a].unwrap_or(0)),
            weights: core::array::from_fn(|a| weights[a].unwrap_or(0)),
        };
        Ok(self.fee_quote())
    }

    fn block_json(&self, height: u64) -> Value {
        let b = &self.node.blocks[height as usize - 1];
        let r = b.first_leaf as usize..(b.first_leaf + b.leaves) as usize;
        let s = |v: &[[u8; 32]]| v.iter().map(|x| hx(x)).collect::<Vec<_>>();
        json!({
            "height": height, "state": hx(&b.out.next), "noteRoot": hx(&b.out.next_root), "time": b.out.time, "feeTo": hx(&b.out.fee_to),
            "queue": b.out.queue_len, "firstLeaf": b.first_leaf,
            "leaves": s(&self.node.notes.leaves()[r.clone()]),
            "memos": self.node.memos[r].iter().map(|m| hx(m)).collect::<Vec<_>>(),
            "nullifiers": s(&b.nullifiers), "anchors": s(&b.anchors),
            "deposits": b.deposits.iter().map(|d| hx(d)).collect::<Vec<_>>(),
            "exits": b.exits.iter().map(|x| hx(x)).collect::<Vec<_>>(),
            "migrations": b.migrations.iter().map(|x| hx(x)).collect::<Vec<_>>(),
            "migrationTotals": b.migration_totals.iter().map(|x| hx(x)).collect::<Vec<_>>(),
            "pools": b.out.pools.iter().map(|p| json!({ "pool": p.pool.to_string(), "shares": p.shares.to_string() })).collect::<Vec<_>>(),
        })
    }

    fn route(&mut self, method: &str, url: &str, body: &Value, now: u64, admin: bool, ip: Option<IpAddr>) -> Result<Value, (u16, String)> {
        let (path, query) = url.split_once('?').unwrap_or((url, ""));
        if (method == "POST" && matches!(path, "/build" | "/landed" | "/queued" | "/deposited" | "/undeposited" | "/drop" | "/fee" | "/caps" | "/restore" | "/reset") || path == "/registrations") && !admin {
            return Err((403, "the leader's own".into()));
        }
        let q = |k: &str| query.split('&').find_map(|kv| kv.split_once('=').filter(|(a, _)| *a == k).map(|(_, v)| v.to_string()));
        let bad = |e: String| (400u16, e);
        // a node not caught up yet checks a spend against a chain that is not the contract's: it takes none (nor counts it against its
        // sender), and an id it does not know yet may be one the restore admits again
        if self.starting {
            let unknown_receipt = method == "GET" && path.strip_prefix("/receipt/").is_some_and(|id| !self.receipts.contains_key(id));
            if (method == "POST" && matches!(path, "/spend" | "/forced")) || unknown_receipt {
                return Err((503, STARTING.into()));
            }
        }
        // a spend is checked in full before it can be refused, so a client address is held to so many an hour, whatever they carry
        if method == "POST" && matches!(path, "/spend" | "/forced") {
            if let Some(ip) = ip.filter(|_| !admin) {
                let cap = env_or("TACIT_NODE_SUBMITS_PER_HOUR", SUBMITS_PER_HOUR);
                let w = self.submits.entry(ip).or_insert((now, 0));
                if now >= w.0 + 3600 {
                    *w = (now, 0);
                }
                if w.1 >= cap {
                    return Err((429, "too many submissions from here this hour".into()));
                }
                w.1 += 1;
                if self.submits.len() > 100_000 {
                    self.submits.retain(|_, w| now < w.0 + 3600);
                }
            }
        }
        // an address is kept for good and a registration costs the leader gas once sent, so a client address may post only so many an hour
        if method == "POST" && matches!(path, "/address" | "/register") {
            if let Some(ip) = ip.filter(|_| !admin) {
                let cap = env_or("TACIT_NODE_ADDRESS_POSTS_PER_HOUR", ADDRESS_POSTS_PER_HOUR);
                let w = self.address_posts.entry(ip).or_insert((now, 0));
                if now >= w.0 + 3600 {
                    *w = (now, 0);
                }
                if w.1 >= cap {
                    return Err((429, "too many addresses from here this hour".into()));
                }
                w.1 += 1;
                if self.address_posts.len() > 100_000 {
                    self.address_posts.retain(|_, w| now < w.0 + 3600);
                }
            }
        }
        let height = self.node.height();
        let page_from = q("from").and_then(|v| v.parse::<u64>().ok()).unwrap_or(0);
        let page_limit = |most: usize| q("limit").and_then(|v| v.parse::<usize>().ok()).unwrap_or(most).clamp(1, most);
        match (method, path) {
            ("GET", "/state") => Ok(self.state()),
            ("GET", "/blocks") => {
                let from = q("from").and_then(|v| v.parse::<u64>().ok()).unwrap_or(1).max(1);
                let limit = q("limit").and_then(|v| v.parse::<usize>().ok()).unwrap_or(20).clamp(1, 100);
                let mut out = vec![];
                let mut leaves = 0;
                for h in from..=height {
                    if out.len() >= limit || (leaves >= 512 && !out.is_empty()) {
                        break;
                    }
                    leaves += self.node.blocks[h as usize - 1].leaves;
                    out.push(self.block_json(h));
                }
                Ok(json!({ "from": from, "height": height, "blocks": out }))
            }
            ("GET", "/notes") => {
                let n = self.node.memos.len();
                let from = q("from").and_then(|v| v.parse::<usize>().ok()).unwrap_or(0).min(n);
                let to = (from + q("limit").and_then(|v| v.parse::<usize>().ok()).unwrap_or(200).min(500)).min(n);
                Ok(json!({
                    "from": from, "next": to, "total": n,
                    "leaves": self.node.notes.leaves()[from..to].iter().map(|l| hx(l)).collect::<Vec<_>>(),
                    "memos": self.node.memos[from..to].iter().map(|m| hx(m)).collect::<Vec<_>>(),
                }))
            }
            // the record at 0 is the tree's own head, not a spend
            ("GET", "/nullifiers") => {
                let total = self.node.nf.records.len().saturating_sub(1);
                let from = q("from").and_then(|v| v.parse::<usize>().ok()).unwrap_or(0).min(total);
                let to = (from + q("limit").and_then(|v| v.parse::<usize>().ok()).unwrap_or(1000).min(2000)).min(total);
                Ok(json!({ "from": from, "next": to, "total": total, "nullifiers": self.node.nf.records[1 + from..1 + to].iter().map(|(v, _)| hx(v)).collect::<Vec<_>>() }))
            }
            ("GET", "/exodus") => self.exodus(q("position"), q("nullifier")),
            ("GET", "/fee") => Ok(self.fee_quote()),
            // (a page at a time, `next` the place to ask from for the rest, null at the end: each entry listed is hashed and read)
            ("GET", "/queue") => Ok(json!({
                "from": self.node.state.queue_len, "total": self.queue.len(),
                "next": self.queue.range(page_from..).nth(page_limit(QUEUE_PAGE)).map(|(i, _)| i),
                "entries": self.queue.range(page_from..).take(page_limit(QUEUE_PAGE)).map(|(i, (p, by))| json!({
                    "index": i, "hash": hx(&blk::payload_hash(p)), "bytes": p.len(), "spend": blk::forced_spend::<R>(p).is_some(), "by": hx(by),
                })).collect::<Vec<_>>(),
            })),
            ("GET", "/deposits") => Ok(json!({ "total": self.deposits.len(),
                "next": Some(page_from.saturating_add(page_limit(DEPOSITS_PAGE) as u64)).filter(|n| *n < self.deposits.len() as u64),
                "deposits": self.deposits.iter().skip(page_from as usize).take(page_limit(DEPOSITS_PAGE)).map(|((r, refund), t)| json!({ "record": hx(r), "refund": hx(refund), "reclaimAt": t })).collect::<Vec<_>>() })),
            ("GET", "/pending-notes") => {
                // the new notes of the payments held (deposits are their depositor's own), sorted by leaf as a block lists them, so it says no
                // more of which spend made which than the block will
                let mut out: Vec<&([u8; 32], Vec<u8>)> = self.pending.iter().filter(|e| e.deposit.is_none()).flat_map(|e| e.outputs.iter()).collect();
                out.sort_by(|a, b| a.0.cmp(&b.0));
                Ok(json!({ "leaves": out.iter().map(|(l, _)| hx(l)).collect::<Vec<_>>(), "memos": out.iter().map(|(_, m)| hx(m)).collect::<Vec<_>>() }))
            }
            ("GET", p) if p.starts_with("/receipt/") => self.receipts.get(&p[9..]).cloned().ok_or((404, "no such submission".to_string())),
            ("GET", "/mempool") => {
                let safe_until = q("safeUntil").and_then(|v| v.parse::<u64>().ok()).unwrap_or(0);
                // what the tips of the `max` (default 45) ready spends worth most are worth to the leader, in wei: a block that
                // does not pay for itself is the leader's to weigh (the leader's gate)
                let max = q("max").and_then(|v| v.parse::<usize>().ok()).unwrap_or(45);
                let mut w: Vec<u128> = self.pending.iter().filter(|e| self.ready(e, safe_until, &[])).map(|e| self.worth(e)).collect();
                w.sort_unstable_by(|a, b| b.cmp(a));
                let ready_worth = w.iter().take(max).fold(0u128, |a, b| a.saturating_add(*b)).to_string();
                // the ids of the spends held go to the leader alone: a receipt is read by its id, and holds which keys and which new notes one
                // spend carried, so a list of ids to anyone would hand out the very grouping a block's sorted lists keep back
                let mut r = json!({
                    "pending": self.pending.len(),
                    "ready": self.pending.iter().filter(|e| self.ready(e, safe_until, &[])).count(),
                    "readyWorth": ready_worth,
                });
                if admin {
                    r["spends"] = json!(self.pending.iter().map(|e| e.id.clone()).collect::<Vec<_>>());
                    if q("orphans").is_some_and(|v| v == "1") {
                        r["orphans"] = json!(self.orphans());
                    }
                }
                Ok(r)
            }
            ("POST", "/spend") => {
                let p = hexv(&body["payload"]).map_err(bad)?;
                let announce = match &body["announce"] {
                    Value::Null => None,
                    a => Some(clean_announce(a).map_err(bad)?),
                };
                self.spend(&p, now, ip.filter(|_| !admin), announce).map_err(bad)
            }
            ("POST", "/forced") => {
                let p = hexv(&body["payload"]).map_err(bad)?;
                self.forced(&p, now).map_err(bad)
            }
            ("POST", "/build") => self.build(body, now).map_err(bad),
            ("POST", "/caps") => self.set_caps(&body["caps"]).map(|c| json!({ "caps": c.map(|c| c.to_string()) })).map_err(bad),
            ("POST", "/landed") => self.landed(body, now).map_err(bad),
            ("POST", "/queued") => self.queued(body).map_err(bad),
            ("POST", "/deposited") => self.deposited(body, now).map_err(bad),
            ("POST", "/undeposited") => self.undeposited(body).map_err(bad),
            ("POST", "/drop") => {
                let ids = ids_of(&body["ids"]);
                let reason = body["reason"].as_str().filter(|r| !r.is_empty()).map(|r| r.chars().take(200).collect::<String>());
                let before = self.pending.len();
                self.pending.retain(|e| !ids.contains(&e.id));
                for id in &ids {
                    match &reason {
                        Some(r) => self.refuse(id, r.clone(), true),
                        None => {
                            self.receipts_dirty |= self.receipts.remove(id).is_some();
                        }
                    }
                }
                Ok(json!({ "dropped": before - self.pending.len() }))
            }
            ("POST", "/fee") => self.set_terms(body).map_err(bad),
            ("POST", "/address") => {
                let a = body["address"].as_str().ok_or((400u16, "address: a string".to_string()))?;
                self.book.post(a).map(|h| json!({ "short": format!("{}{}", crate::addresses::PREFIX, hex::encode(h)) }))
            }
            ("GET", p) if p.starts_with("/address/") => self.book.get(&p[9..]),
            ("POST", "/register") => self.book.register(body, now, ip.filter(|_| !admin)),
            ("GET", p) if p.starts_with("/register/") => {
                self.book.expire(now);
                self.book.status(&p[10..])
            }
            ("GET", "/registrations") => {
                self.book.expire(now);
                Ok(self.book.waiting())
            }
            ("POST", "/registrations") => self.book.done(body),
            ("POST", "/restore") => Ok(self.restore(now)),
            ("POST", "/reset") => Ok(self.reset()),
            _ => Err((404, "not found".into())),
        }
    }

    /// `route`, with what waits written down after anything that can change it.
    /// The spends waiting, as POST /spend takes them: { spends: [ { payload, announce? } ] } (what TACIT_NODE_MEMPOOL keeps, in one form).
    pub fn waiting_spends(&self) -> Value {
        let rows: Vec<Value> = self.pending.iter().map(|e| match saved_form(e) { Value::String(p) => json!({ "payload": p }), other => other }).collect();
        json!({ "spends": rows })
    }

    pub fn handle(&mut self, method: &str, url: &str, body: &Value, now: u64, admin: bool, ip: Option<IpAddr>) -> Result<Value, (u16, String)> {
        let r = self.route(method, url, body, now, admin, ip);
        if method == "POST" {
            self.persist();
        }
        self.persist_receipts(now, false);
        r
    }
}

/// What `serve` reads from the environment: the token the leader's routes take, and the HTTP limits.
pub struct Settings {
    /// TACIT_NODE_ADMIN: with none (or an empty one), no caller may use the leader's routes.
    pub token: Option<String>,
    /// TACIT_NODE_PEER_TOKEN: the bearer token another leader polls GET /spends with (none: the route answers no one). It is not the leader's own token,
    /// which also builds and drops blocks.
    pub peer_token: Option<String>,
    pub limits: Limits,
}

impl Settings {
    pub fn from_env() -> Settings {
        let header = std::env::var("TACIT_NODE_CLIENT_HEADER").ok().map(|h| h.trim().to_string()).filter(|h| !h.is_empty());
        let client = match header {
            Some(h) => ClientRule::Header(h),
            None if std::env::var("TACIT_NODE_TRUST_PROXY").is_ok_and(|v| v == "1") => ClientRule::Forwarded,
            None => ClientRule::Direct,
        };
        let d = Limits::default();
        Settings {
            token: std::env::var("TACIT_NODE_ADMIN").ok().filter(|t| !t.is_empty()),
            peer_token: std::env::var("TACIT_NODE_PEER_TOKEN").ok().filter(|t| !t.is_empty()),
            limits: Limits {
                client,
                proxy_secret: std::env::var("TACIT_NODE_PROXY_SECRET").ok().filter(|t| !t.is_empty()),
                body_bytes: MAX_BODY,
                connections: env_or("TACIT_NODE_CONNECTIONS", d.connections).max(1),
                connections_per_peer: env_or("TACIT_NODE_CONNECTIONS_PER_CLIENT", d.connections_per_peer).max(1),
                readers: MAX_READERS,
                readers_per_client: env_or("TACIT_NODE_READERS_PER_CLIENT", READERS_PER_CLIENT),
                ..d
            },
        }
    }
}

/// Whether an Authorization header carries `token` as a bearer token: compared in a time that does not depend on where they differ.
pub fn holds_token(authorization: Option<&str>, token: &str) -> bool {
    let given = authorization.and_then(|a| a.strip_prefix("Bearer ")).unwrap_or("");
    let (a, b): ([u8; 32], [u8; 32]) = (Sha256::digest(given.as_bytes()).into(), Sha256::digest(token.as_bytes()).into());
    a.iter().zip(&b).fold(0u8, |d, (x, y)| d | (x ^ y)) == 0
}

/// Serves the leader on `addr` until the process ends.
pub fn serve<R: Relation>(addr: &str, leader: Leader<R>) -> Result<(), String> {
    let listener = TcpListener::bind(addr).map_err(|e| format!("listen on {addr}: {e}"))?;
    eprintln!("tacit-node-v2: serving on {addr}");
    let settings = Settings::from_env();
    if settings.limits.client == ClientRule::Direct && !listener.local_addr().is_ok_and(|a| a.ip().is_loopback()) {
        eprintln!("tacit-node-v2: clients are told apart by the address that connects. Behind a proxy that is the proxy's, and every caller shares one allowance: set TACIT_NODE_TRUST_PROXY=1 or TACIT_NODE_CLIENT_HEADER");
    }
    if settings.token.is_none() {
        eprintln!("tacit-node-v2: no TACIT_NODE_ADMIN: the leader's routes answer no caller");
    }
    serve_on(listener, leader, settings);
    Ok(())
}

/// Serves the leader on `listener`: the requests are answered one at a time, in the order they were read whole.
pub fn serve_on<R: Relation>(listener: TcpListener, mut leader: Leader<R>, settings: Settings) {
    for (req, reply) in http::start(listener, settings.limits) {
        let body: Value = if req.body.is_empty() { Value::Null } else { serde_json::from_slice(&req.body).unwrap_or(Value::Null) };
        let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
        let admin = settings.token.as_deref().is_some_and(|t| holds_token(req.header("Authorization"), t));
        // GET /spends: the spends waiting, to another leader that holds the peer token (and to the leader's own); to no one else
        if req.method == "GET" && req.url.split('?').next() == Some("/spends") {
            let peer = settings.peer_token.as_deref().is_some_and(|t| holds_token(req.header("Authorization"), t));
            let (code, payload) = if admin || peer { (200, leader.waiting_spends()) } else { (404, json!({ "error": "not found" })) };
            let _ = reply.send((code, payload.to_string().into_bytes()));
            continue;
        }
        // a request that panics is answered and the node goes on
        let (code, payload) = match catch_unwind(AssertUnwindSafe(|| leader.handle(&req.method, &req.url, &body, now, admin, Some(req.client)))) {
            Ok(Ok(v)) => (200, v),
            Ok(Err((c, e))) if c == 503 => (c, json!({ "error": e, "retryAfter": RETRY_AFTER_SECS })),
            Ok(Err((c, e))) => (c, json!({ "error": e })),
            Err(_) => (500, json!({ "error": "the node could not answer that" })),
        };
        let _ = reply.send((code, payload.to_string().into_bytes()));
    }
}
