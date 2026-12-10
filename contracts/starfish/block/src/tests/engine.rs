//! A seeded scenario engine for the block program, and the fixture `TacitBlocksV2Replay.t.sol` lands from it.
//!
//! Each run starts at genesis and builds random blocks as a leader would (`Chain`): deposits, sends and exits in all four assets, some
//! forced through the queue, some kept in the queue for the next block, junk and second spends of a note in the queue, tips paid or
//! kept, deposits that wait for a later block, go stale or are reclaimed, then blocks that exit every note that can pay its way out.
//! A model of the chain written apart from the program (its pricing, note tree, recent roots and queue, and the landing contract's
//! books) says what every block must do; after every block the program's lists, words and state must be the model's, and in every
//! asset the pool is at least the shares, the rate never falls, the pool is what came in less what went out and the shares are the
//! notes'. Some runs cap their pools, and governance sets the caps anew now and then: a queued deposit past its cap is passed over and stays pending, and
//! pending deposits count nothing against it. Deposits are kept by record and refund address, and a depositor may copy another's
//! record, its own deposit beside the first; each landing names whose deposit it takes in. Now and then the chain stalls with entries
//! waiting, for SKIP_AFTER or longer (entries posted meanwhile): the block that ends the stall may pass over the queue's next overdue
//! entries unread, as the landing contract allows only then (their deposits stay pending, and a depositor may queue its spend
//! again), and the fixture carries, beside it, its words naming a moment too early for that, which the contract must refuse. Every
//! run is reproducible from its seed:
//!
//!   TACIT_V2_SEEDS=n (runs, default 12), TACIT_V2_BLOCKS=n (random blocks a run, default 150), TACIT_V2_SEED=s (that seed alone).
//!
//! The fixture is the same runs, smaller: `random_fixture` writes it with TACIT_V2_WRITE_FIXTURE=1 and otherwise checks it is what
//! the program makes. TACIT_V2_REPLAY_OUT=path (under `test/fixtures`) with TACIT_V2_REPLAY_SEEDS and TACIT_V2_REPLAY_BLOCKS writes
//! a larger one there for `TACIT_V2_REPLAY=path forge test --match-contract Replay`.

use super::*;
use std::collections::{BTreeMap, BTreeSet, VecDeque};

const RECLAIM_AFTER: u64 = 7 * 24 * 60 * 60;
const TIME_WINDOW: u64 = 60 * 60;
/// The landing contract's FORCE_DELAY as the replay deploys it, and its SKIP_AFTER: how long the chain must have landed nothing,
/// and the first entry it passes over have waited overdue, before a block may pass entries over unread, on a first stall (each
/// further one of a run waits twice as long: a stall continues the run when its first entry fell overdue within EXODUS_AFTER of the
/// last such landing, and the run counts at most MAX_SKIP_RUN).
const FORCE_DELAY: u64 = 10 * 60;
const SKIP_AFTER: u64 = 7 * 24 * 60 * 60;
const EXODUS_AFTER: u64 = 30 * 24 * 60 * 60;
const MAX_SKIP_RUN: u32 = 3;
const START: u64 = 1_800_000_000;
const RANDOM_FIXTURE: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../test/fixtures/tacit-blocks-v2-random.dat");
/// The committed fixture's runs: these seeds, this many random blocks each.
const FIXTURE_SEEDS: [u64; 8] = [2, 3, 4, 5, 6, 7, 14, 15];
const FIXTURE_BLOCKS: usize = 18;

/// The fixture's address table: who posts queue entries that take no deposit in, three depositors (each the refund address of its
/// deposits and the only one who may queue their spends), and the payees of exits, the last the leader, who takes tips.
pub(super) const PEOPLE: [[u8; 20]; 9] = [addr(0xa2), addr(0xa11ce), addr(0xb0b0), addr(0xc0c0), BOB, CAROL, addr(0xd0d0), addr(0xe0e0), LEADER];
const ANYONE: usize = 0;
const DEPOSITORS: [usize; 3] = [1, 2, 3];
const PAYEES: [usize; 5] = [4, 5, 6, 7, 8];
/// Whom blocks name for their tips: the leader, a payee of exits and a depositor.
const TIPPED: [usize; 3] = [8, 5, 1];

fn env_or(name: &str, default: u64) -> u64 {
    std::env::var(name).ok().and_then(|v| v.parse().ok()).unwrap_or(default)
}

// ──────────────────── a seeded generator ────────────────────

/// splitmix64, so that any seed, a small one too, starts a good stream.
pub(super) struct Gen(pub(super) u64);

impl Gen {
    pub(super) fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        z ^ (z >> 31)
    }

    /// A value below `n` (zero for zero).
    pub(super) fn below(&mut self, n: u64) -> u64 {
        if n == 0 {
            0
        } else {
            self.next() % n
        }
    }

    /// A value from `lo` to `hi`, both included.
    pub(super) fn within(&mut self, lo: u64, hi: u64) -> u64 {
        match (hi - lo).checked_add(1) {
            Some(n) => lo + self.below(n),
            None => self.next(),
        }
    }

    /// True `n` times in a thousand.
    pub(super) fn odds(&mut self, n: u64) -> bool {
        self.below(1000) < n
    }

    /// A value from 1 to 10^digits, spread evenly over its number of digits.
    pub(super) fn magnitude(&mut self, digits: u32) -> u64 {
        let d = 1 + self.below(digits as u64) as u32;
        self.within(1, 10u64.checked_pow(d).unwrap_or(u64::MAX))
    }

    pub(super) fn pick<T: Copy>(&mut self, xs: &[T]) -> T {
        xs[self.below(xs.len() as u64) as usize]
    }

    pub(super) fn bytes(&mut self, n: usize) -> Vec<u8> {
        (0..n).map(|_| self.next() as u8).collect()
    }
}

// ──────────────────── the pricing, apart from the program's ────────────────────

const LO: u128 = u64::MAX as u128;

/// a·b exactly, as (high, low) halves.
pub(super) fn wide(a: u128, b: u128) -> (u128, u128) {
    let (a1, a0, b1, b0) = (a >> 64, a & LO, b >> 64, b & LO);
    let (p00, p01, p10, p11) = (a0 * b0, a0 * b1, a1 * b0, a1 * b1);
    let mid = (p00 >> 64) + (p01 & LO) + (p10 & LO);
    (p11 + (p01 >> 64) + (p10 >> 64) + (mid >> 64), (p00 & LO) | (mid << 64))
}

/// The pricing as the design states it: the rate is (pool + VIRTUAL) / (shares + VIRTUAL) before the block; a deposit buys at most
/// its amount's worth in shares; an exit pays at most its shares' worth less 10 bps of it, rounded up; a fee's tip is paid as an exit
/// of its worth above the least (less 10 bps, rounded up), rounded down. Products are exact (`wide`); where one passes 2^128 the program, which counts in u128, refuses, and so
/// does this.
#[derive(Clone, Copy, Debug)]
pub(super) struct Price {
    pub(super) p: u128,
    pub(super) s: u128,
}

impl Price {
    pub(super) fn of(pool: &Pool, a: usize) -> Price {
        Price { p: pool.pool as u128 + VIRTUAL[a], s: pool.shares as u128 + VIRTUAL[a] }
    }

    fn fits(x: (u128, u128)) -> Option<u128> {
        (x.0 == 0).then_some(x.1)
    }

    pub(super) fn covers(&self, paid: u64, shares: u64) -> bool {
        matches!((Self::fits(wide(paid as u128, self.s)), Self::fits(wide(shares as u128, self.p))), (Some(a), Some(b)) if a >= b)
    }

    /// What `shares` cost: their worth at the rate rounded up (the model's own division, apart from the block program's).
    pub(super) fn cost(&self, shares: u64) -> Option<u64> {
        Self::fits(wide(shares as u128, self.p)).map(|w| w.div_ceil(self.s)).and_then(|c| u64::try_from(c).ok())
    }

    pub(super) fn most_shares(&self, paid: u64) -> u64 {
        Self::fits(wide(paid as u128, self.s)).map_or(0, |x| (x / self.p).min(LO) as u64)
    }

    /// What `shares` are worth less the exit fee, scaled by the rate's shares count.
    fn net(&self, shares: u64) -> Option<u128> {
        Self::fits(wide(shares as u128, self.p)).map(|w| w - w.div_ceil(1000))
    }

    pub(super) fn pays(&self, paid: u64, shares: u64) -> bool {
        matches!((self.net(shares), Self::fits(wide(paid as u128, self.s))), (Some(n), Some(x)) if x <= n)
    }

    pub(super) fn most_paid(&self, shares: u64) -> u64 {
        self.net(shares).map_or(0, |n| (n / self.s).min(LO) as u64)
    }

    pub(super) fn least(&self, min: u128) -> u64 {
        (min * self.s).div_ceil(self.p).min(LO) as u64
    }

    /// What `fee` shares are worth above `min` units, scaled by the rate's shares count.
    fn above(&self, fee: u64, min: u128) -> Option<u128> {
        Self::fits(wide(fee as u128, self.p))?.checked_sub(min * self.s)
    }

    /// A tip is paid as an exit of that worth: less 10 bps of it, rounded up, then down to whole units.
    pub(super) fn tip(&self, fee: u64, min: u128) -> Option<u64> {
        let above = self.above(fee, min)?;
        u64::try_from((above - above.div_ceil(1000)) / self.s).ok()
    }

    /// Whether the rate `after` is no lower: (P' + V) / (S' + V) >= (P + V) / (S + V), exactly.
    pub(super) fn no_lower(&self, after: &Price) -> bool {
        wide(after.p, self.s) >= wide(self.p, after.s)
    }
}

// ──────────────────── the model ────────────────────

/// A note of the run: its asset, shares, leaf, the nullifier that spends it, and the height of the block that made it.
#[derive(Clone, Debug)]
struct Note {
    asset: usize,
    shares: u64,
    leaf: [u8; 32],
    nf: [u8; 32],
    height: usize,
}

/// A spend as built, with what it was built to do.
#[derive(Clone)]
struct Plan {
    spend: Spend,
    si: SpendIn,
    asset: usize,
    inputs: Vec<Note>,
    outputs: Vec<Note>,
    /// shares, units
    dep: Option<(u64, u64)>,
    /// shares, units, payee
    exit: Option<(u64, u64, usize)>,
    /// For an exit that is a move to a successor (the payee's address), the note it makes there.
    mv: Option<[u8; 32]>,
    fee: u64,
    min: u128,
    /// The depositor whose deposit the leader takes in for it, when it is the leader's own.
    refund: Option<usize>,
}

impl Plan {
    fn record(&self) -> Option<[u8; DEPOSIT_LEN]> {
        self.dep.map(|(sh, a)| deposit_record(&ALL[self.asset], sh, &self.spend.body, a))
    }
}

/// A deposit the landing contract holds and no block has taken in (kept by its record and refund address): when it was made, and
/// the queue entry (+1) its depositor posted to take it in (zero for none).
struct Pending {
    asset: usize,
    shares: u64,
    amount: u64,
    made: u64,
    forced: usize,
}

/// A queue entry: what was posted, who posted it (whose deposit a spend that takes one in takes), when, and, when it is a spend that
/// some block could take, the spend.
struct Entry {
    payload: Vec<u8>,
    plan: Option<Plan>,
    forcer: usize,
    at: u64,
}

/// What the model says a spend does in a block.
struct Effect {
    keys: Vec<[u8; 32]>,
    outputs: Vec<([u8; 32], [u8; 32])>,
    deposit: Option<[u8; DEPOSIT_LEN]>,
    exit: Option<[u8; EXIT_LEN]>,
    /// A move's record, its successor (index) and amount.
    migration: Option<([u8; MIGRATION_LEN], usize, u64)>,
    anchor: Option<[u8; 32]>,
    asset: usize,
    paid_in: u64,
    paid_out: u64,
    shares_in: u64,
    shares_out: u64,
    tip: u64,
}

/// What a run does on the landing contract before a block lands, in order (the fixture's operations).
enum Op {
    /// who deposits (the refund address too), the deposit record
    Make(usize, [u8; DEPOSIT_LEN]),
    /// who posts, the payload, what the contract must do (0 queue it, 1 NotDepositor, 2 DepositQueued)
    Force(usize, Vec<u8>, u8),
    /// the deposit record, its refund address, what the contract must do (0 pay it back, 1 TooSoon, 2 DepositQueued)
    Reclaim([u8; DEPOSIT_LEN], usize, u8),
    /// the asset's index, the payee
    Withdraw(usize, usize),
    /// the caps governance sets, in value units (`NO_CAP` for none)
    Caps([u64; ASSETS]),
}

/// A block as the fixture writes it: the block built, whose deposit each record is (`Lists.refunds`), and its words naming a moment
/// too early to pass its entries over, if it passes any.
type Landed<'a> = (&'a Built, &'a [usize], Option<&'a [u8]>);

/// How a run leans, from its seed.
struct Profile {
    /// the most digits a deposit's amount has
    digits: u32,
    /// deposits up to what the contract may answer for (u64 value units)
    extreme: bool,
    spends: u64,
    queue: u64,
    exit: u64,
    tip: u64,
    donate: u64,
    junk: u64,
    keep: u64,
    later: u64,
    never: u64,
    second: u64,
    long_gap: u64,
    /// whether most of its assets are capped near what its deposits reach
    capped: bool,
    /// how often a depositor copies another's deposit record
    copy: u64,
    /// how often the chain stalls while entries wait (the block ending the stall may pass them over)
    stall: u64,
}

impl Profile {
    fn of(seed: u64) -> Profile {
        let capped = (seed / 4) % 2 == 1;
        let base = Profile { digits: 13, extreme: false, spends: 6, queue: 250, exit: 300, tip: 400, donate: 40, junk: 200, keep: 150, later: 80, never: 50, second: 80, long_gap: 25, capped, copy: 60, stall: 100 };
        match seed % 4 {
            // dust: tiny amounts near the least fees and VIRTUAL
            1 => Profile { digits: 5, spends: 8, ..base },
            // the queue: most spends forced, much junk, entries kept for the next block, stalls
            2 => Profile { queue: 700, junk: 500, keep: 400, second: 200, stall: 300, ..base },
            // extremes: deposits up to u64 value units, large overpayments that move the rate far
            3 => Profile { digits: 19, extreme: true, donate: 150, tip: 600, ..base },
            _ => base,
        }
    }
}

/// What a run took, for the check that every path was taken.
#[derive(Default, Clone, Copy, Debug)]
pub(super) struct Stats {
    pub(super) blocks: usize,
    pub(super) spends: usize,
    pub(super) queued_taken: usize,
    pub(super) passed_over: usize,
    pub(super) kept: usize,
    pub(super) anchors: usize,
    pub(super) tips: usize,
    pub(super) exits: usize,
    pub(super) moves: usize,
    pub(super) reclaims: usize,
    pub(super) stale_reclaims: usize,
    pub(super) refusals: usize,
    pub(super) late: usize,
    pub(super) big: usize,
    pub(super) cap_passed: usize,
    pub(super) copies: usize,
    pub(super) stalls: usize,
    /// blocks that passed entries over unread, and how many entries
    pub(super) skips: usize,
    pub(super) skipped: usize,
    /// words naming a moment too early to pass those entries over, which the contract must refuse
    pub(super) early: usize,
    /// deposit spends passed over unread that their depositors queued again, and deposits of such spends sent back
    pub(super) reforced: usize,
    pub(super) skipped_reclaims: usize,
    /// caps governance set again, and deposits sent back early because they no longer fit the cap
    pub(super) recaps: usize,
    pub(super) cap_reclaims: usize,
}

impl Stats {
    fn add(&mut self, o: &Stats) {
        self.blocks += o.blocks;
        self.spends += o.spends;
        self.queued_taken += o.queued_taken;
        self.passed_over += o.passed_over;
        self.kept += o.kept;
        self.anchors += o.anchors;
        self.tips += o.tips;
        self.exits += o.exits;
        self.moves += o.moves;
        self.reclaims += o.reclaims;
        self.stale_reclaims += o.stale_reclaims;
        self.refusals += o.refusals;
        self.late += o.late;
        self.big += o.big;
        self.cap_passed += o.cap_passed;
        self.copies += o.copies;
        self.stalls += o.stalls;
        self.skips += o.skips;
        self.skipped += o.skipped;
        self.early += o.early;
        self.reforced += o.reforced;
        self.skipped_reclaims += o.skipped_reclaims;
        self.recaps += o.recaps;
        self.cap_reclaims += o.cap_reclaims;
    }
}

/// An incremental note tree, one leaf at a time (each level's last left node), kept apart from `Notes::append`.
struct Frontier {
    left: [[u8; 32]; TREE_DEPTH],
    len: u64,
    root: [u8; 32],
}

impl Frontier {
    fn new() -> Frontier {
        Frontier { left: [[0u8; 32]; TREE_DEPTH], len: 0, root: Sham::zeros()[TREE_DEPTH] }
    }

    fn push(&mut self, leaf: [u8; 32]) {
        let z = Sham::zeros();
        let (mut cur, mut i) = (leaf, self.len);
        for d in 0..TREE_DEPTH {
            if i & 1 == 0 {
                self.left[d] = cur;
                cur = Sham::node(&cur, &z[d]);
            } else {
                cur = Sham::node(&self.left[d], &cur);
            }
            i >>= 1;
        }
        self.root = cur;
        self.len += 1;
    }
}

/// Bytes the fixture is written in: big-endian counts, a u32 before each list.
#[derive(Default)]
pub(super) struct Out(pub(super) Vec<u8>);

impl Out {
    fn u8(&mut self, v: u8) {
        self.0.push(v);
    }
    fn u32(&mut self, v: usize) {
        self.0.extend_from_slice(&u32::try_from(v).unwrap().to_be_bytes());
    }
    fn u64(&mut self, v: u64) {
        self.0.extend_from_slice(&v.to_be_bytes());
    }
    fn raw(&mut self, b: &[u8]) {
        self.0.extend_from_slice(b);
    }
    fn list<T: AsRef<[u8]>>(&mut self, items: &[T]) {
        self.u32(items.len());
        for i in items {
            self.raw(i.as_ref());
        }
    }
}

/// The memos `post` writes for a spend's outputs: `memo_of` its leaf, or zeros for an empty slot.
fn standard_memo(leaf: &[u8]) -> Vec<u8> {
    if leaf == [0u8; 32] {
        vec![0u8; MEMO_LEN]
    } else {
        leaf.repeat(MEMO_LEN / 32)
    }
}

/// Posted bytes without their two memos, when the memos are the ones `post` writes (the fixture leaves them out and the forge test
/// puts them back: `expand`).
pub(super) fn elide(p: &[u8]) -> Option<Vec<u8>> {
    let h = FORCED_HEADER + if *p.get(64)? & 1 != 0 { FORCED_DEPOSIT } else { 0 };
    let n = u32::from_be_bytes(p.get(h + 320..h + 324)?.try_into().ok()?) as usize;
    let m = (h + 324).checked_add(n)?;
    let memos = p.get(m..m + 2 * MEMO_LEN)?;
    let want = [standard_memo(&p[h + 160..h + 192]), standard_memo(&p[h + 192..h + 224])].concat();
    (memos == want.as_slice()).then(|| [&p[..m], &p[m + 2 * MEMO_LEN..]].concat())
}

/// `elide` undone, as the forge test does it.
pub(super) fn expand(e: &[u8]) -> Vec<u8> {
    let h = FORCED_HEADER + if e[64] & 1 != 0 { FORCED_DEPOSIT } else { 0 };
    let n = u32::from_be_bytes(e[h + 320..h + 324].try_into().unwrap()) as usize;
    let m = h + 324 + n;
    [&e[..m], &standard_memo(&e[h + 160..h + 192]), &standard_memo(&e[h + 192..h + 224]), &e[m..]].concat()
}

struct Model {
    seed: u64,
    g: Gen,
    prof: Profile,
    chain: Chain,
    ch: [u8; 32],
    lander: [u8; 20],
    // the model's own view of the chain
    pools: [Pool; ASSETS],
    free: Vec<Note>,
    /// notes some spend not yet in a block would spend, and how many such spends
    reserved: BTreeMap<[u8; 32], (Note, usize)>,
    spent: BTreeSet<[u8; 32]>,
    frontier: Frontier,
    recent: VecDeque<[u8; 32]>,
    /// the note root after each block, by height - 1
    roots: Vec<[u8; 32]>,
    queue: Vec<Entry>,
    queue_hash: [u8; 32],
    done: usize,
    /// when the last block landed and the time it named (the contract's `lastLanded` and `lastTime`; the deployment for the first)
    last_landed: u64,
    last_time: u64,
    /// when the last block that passed entries over landed, and the run it ended (the contract's `lastSkipped` and `skipRun`)
    last_skipped: u64,
    skip_run: u32,
    /// a stall goes on: the next block lands only once it may pass over every entry waiting
    stuck: bool,
    /// deposit spends a block passed over, by who queued them: each may be queued again while its deposit is pending
    skipped_deposits: Vec<(usize, Plan)>,
    /// each asset's cap in value units (`NO_CAP` for none), as the contract holds it now (its governance sets it), and as it was
    /// deployed
    caps: [u64; ASSETS],
    caps0: [u64; ASSETS],
    /// the caps before the latest change and when it was made (`capsBefore`, `capsFrom`): blocks timed before it take deposits in
    /// under those, so a deposit past the new caps goes back at once only if it is past those too or TIME_WINDOW has passed
    caps_before: [u64; ASSETS],
    caps_from: u64,
    /// governance's own draws, apart from the run's, so that setting caps leaves the rest of the run as it was until then
    gov: Gen,
    genesis: [u8; 32],
    /// what the leader's own spends of the block being built take in, by asset
    own_in: [u128; ASSETS],
    // the landing contract's books: pending deposits by record and refund address
    pending: BTreeMap<([u8; DEPOSIT_LEN], usize), Pending>,
    pending_in: [u128; ASSETS],
    owed: BTreeMap<(usize, usize), u128>,
    came_in: [u128; ASSETS],
    went_out: [u128; ASSETS],
    /// deposit spends the leader takes in at a later height
    later: Vec<(usize, Plan)>,
    time: u64,
    height: usize,
    fresh: u64,
    stats: Stats,
    out: Out,
    blocks_out: usize,
}

impl Model {
    fn new(seed: u64) -> Model {
        let lander = addr(0x7a2_0000_0000 + seed);
        let mut g = Gen(seed.wrapping_mul(0x2545_f491_4f6c_dd1d) ^ 0x7ac1_7b10_c5);
        let prof = Profile::of(seed);
        // a capped run caps most of its assets near what its deposits reach, so that deposits meet the cap
        let top = 10u128.pow(prof.digits);
        let caps: [u64; ASSETS] = core::array::from_fn(|_| if !prof.capped || g.odds(250) { NO_CAP } else { g.within((top / 2).min(LO) as u64, (3 * top).min(LO) as u64) });
        let chain = Chain::capped(chain_binding(CHAIN_ID, &lander), caps);
        let ch = chain.state.chain;
        let empty = chain.state.notes.root;
        let genesis = chain.state.digest();
        Model {
            seed,
            g,
            prof,
            caps,
            caps0: caps,
            caps_before: caps,
            caps_from: 0,
            gov: Gen(seed.wrapping_mul(0x9e37_79b9_7f4a_7c15) ^ 0x6c0f_ca95),
            genesis,
            own_in: [0; ASSETS],
            chain,
            ch,
            lander,
            pools: [Pool::default(); ASSETS],
            free: vec![],
            reserved: BTreeMap::new(),
            spent: BTreeSet::new(),
            frontier: Frontier::new(),
            recent: VecDeque::from(vec![empty]),
            roots: vec![],
            queue: vec![],
            queue_hash: [0u8; 32],
            done: 0,
            last_landed: START + seed % 1000,
            last_time: 0,
            last_skipped: 0,
            skip_run: 0,
            stuck: false,
            skipped_deposits: vec![],
            pending: BTreeMap::new(),
            pending_in: [0; ASSETS],
            owed: BTreeMap::new(),
            came_in: [0; ASSETS],
            went_out: [0; ASSETS],
            later: vec![],
            time: START + seed % 1000,
            height: 0,
            fresh: 0,
            stats: Stats::default(),
            out: Out::default(),
            blocks_out: 0,
        }
    }

    fn fresh(&mut self, tag: &[u8]) -> [u8; 32] {
        self.fresh += 1;
        canonical(&[tag, &self.seed.to_be_bytes(), &self.fresh.to_be_bytes()].concat())
    }

    fn at(&self, what: &str) -> String {
        format!("seed {}, block {}: {what}", self.seed, self.height + 1)
    }

    // ── notes ──

    fn reserve(&mut self, n: &Note) {
        if let Some(i) = self.free.iter().position(|f| f.nf == n.nf) {
            self.free.swap_remove(i);
        }
        self.reserved.entry(n.nf).or_insert((n.clone(), 0)).1 += 1;
    }

    /// A spend that will not be in a block lets its notes go, unless another spend still holds them or they were spent.
    fn release(&mut self, inputs: &[Note]) {
        for n in inputs {
            if let Some(r) = self.reserved.get_mut(&n.nf) {
                r.1 -= 1;
                if r.1 == 0 {
                    let (note, _) = self.reserved.remove(&n.nf).unwrap();
                    if !self.spent.contains(&note.nf) {
                        self.free.push(note);
                    }
                }
            }
        }
    }

    fn notes_shares(&self, a: usize) -> u128 {
        self.free.iter().chain(self.reserved.values().map(|(n, _)| n)).filter(|n| n.asset == a).map(|n| n.shares as u128).sum()
    }

    // ── building spends ──

    /// A spend of `inputs` in asset `a`, with a deposit when `deposit` (always for one of no notes), priced at the rate now.
    fn plan(&mut self, a: usize, inputs: Vec<Note>, deposit: bool) -> Option<Plan> {
        let price = Price::of(&self.pools[a], a);
        let prof_digits = self.prof.digits;
        let total_in: u64 = inputs.iter().map(|n| n.shares).sum();
        let mut dep = None;
        if deposit || inputs.is_empty() {
            let held = self.pools[a].pool as u128;
            let room = u64::try_from((LO - (held + self.pending_in[a]).min(LO)).min((self.caps[a] as u128).saturating_sub(held))).unwrap();
            let mut amount = self.g.magnitude(prof_digits).min(room);
            if self.prof.extreme && self.g.odds(120) && room > 0 {
                // up to all that is left below u64 value units
                amount = room - self.g.below(room.min(1_000_000) / 2 + 1);
                self.stats.big += 1;
            }
            let most = price.most_shares(amount);
            if amount > 0 && most > 0 {
                let shares = if self.g.odds(self.prof.donate) {
                    1 + self.g.below(most.div_ceil(1000))
                } else if self.g.odds(600) {
                    most
                } else {
                    most - self.g.below(most / 4 + 1)
                };
                dep = Some((shares.max(1), amount));
            }
        }
        if inputs.is_empty() && dep.is_none() {
            return None;
        }
        let total = total_in.checked_add(dep.map_or(0, |d| d.0))?;
        let min = if inputs.is_empty() { 0 } else { MIN_FEE[a] };
        let least = price.least(min);
        if total < least {
            return None;
        }
        let spare = total - least;
        let fee = least
            + if !self.g.odds(self.prof.tip) {
                0
            } else if self.g.odds(50) {
                spare
            } else {
                self.g.below(spare / 4 + 1)
            };
        price.tip(fee, min)?;
        let mut exit = None;
        if total > fee && self.g.odds(self.prof.exit) {
            let e = if self.g.odds(300) { total - fee } else { self.g.within(1, total - fee) };
            let most = price.most_paid(e);
            if most > 0 {
                let paid = if self.g.odds(600) { most } else { most - self.g.below(most / 50 + 1) };
                exit = Some((e, paid.max(1), self.g.pick(&PAYEES)));
            }
        }
        // a quarter of exits are moves to a successor: the payee's address, with a note there the chain never reads
        let mv = (exit.is_some() && self.g.odds(250)).then(|| self.fresh(b"there"));
        let rest = total - fee - exit.map_or(0, |e| e.0);
        let split = match rest {
            0 if self.g.odds(500) => vec![],
            0 => vec![0; 1 + self.g.below(2) as usize],
            _ if self.g.odds(300) => vec![rest],
            _ => {
                let x = self.g.within(0, rest);
                vec![x, rest - x]
            }
        };
        let mut out = [[0u8; 32]; 2];
        let mut outputs = vec![];
        for (j, v) in split.into_iter().enumerate() {
            let note = Note { asset: a, shares: v, leaf: self.fresh(b"leaf"), nf: self.fresh(b"nf"), height: 0 };
            out[j] = note.leaf;
            outputs.push(note);
        }
        // the anchor: a root every input is under, mostly the latest
        let root = match inputs.iter().map(|n| n.height).max() {
            None => [0u8; 32],
            Some(h) if self.g.odds(700) || h == self.height => self.roots[self.height - 1],
            Some(h) => self.roots[self.g.within(h as u64, self.height as u64) as usize - 1],
        };
        let mut nf = [[0u8; 32]; 2];
        for (j, n) in inputs.iter().enumerate() {
            nf[j] = n.nf;
        }
        let dest = match (exit, mv) {
            (None, _) => Dest::None,
            (Some(e), None) => Dest::Address(PEOPLE[e.2]),
            (Some(e), Some(note)) => Dest::Move { to: PEOPLE[e.2], note },
        };
        let salt = self.fresh(b"salt");
        let (spend, si) = spend_salted(&self.ch, ALL[a], root, nf, out, [dep.map_or(0, |d| d.0), exit.map_or(0, |e| e.0), fee], dest, [dep.map_or(0, |d| d.1), exit.map_or(0, |e| e.1)], salt);
        Some(Plan { spend, si, asset: a, inputs, outputs, dep, exit, mv, fee, min, refund: None })
    }

    /// Up to two free notes of asset `a`, reserved.
    fn take_notes(&mut self, a: usize, n: usize) -> Vec<Note> {
        let mut got: Vec<Note> = vec![];
        let mine: Vec<usize> = (0..self.free.len()).filter(|&i| self.free[i].asset == a).collect();
        let n = n.min(mine.len());
        while got.len() < n {
            let i = mine[self.g.below(mine.len() as u64) as usize];
            if !got.iter().any(|x| x.nf == self.free[i].nf) {
                got.push(self.free[i].clone());
            }
        }
        for x in &got {
            self.reserve(x);
        }
        got
    }

    /// What the program must do with `p` in the block about to be built: Err for a spend it must refuse or pass over.
    fn judge(&self, p: &Plan, used: &BTreeSet<[u8; 32]>) -> Result<Effect, &'static str> {
        let keys = p.spend.spent_keys();
        if (1..keys.len()).any(|i| keys[..i].contains(&keys[i])) {
            return Err("one key spent twice by one spend");
        }
        if keys.iter().any(|k| self.spent.contains(k) || used.contains(k)) {
            return Err("a key already spent");
        }
        let price = Price::of(&self.pools[p.asset], p.asset);
        let tip = price.tip(p.fee, p.min).ok_or("the fee")?;
        let (mut shares_in, mut paid_in, mut deposit) = (0, 0, None);
        if let Some((sh, a)) = p.dep {
            if !price.covers(a, sh) {
                return Err("a deposit the rate has passed");
            }
            (shares_in, paid_in, deposit) = (sh, price.cost(sh).ok_or("a deposit's shares past the counts")?, p.record());
        }
        let (mut shares_out, mut paid_out, mut exit, mut migration) = (p.fee, 0, None, None);
        if let Some((sh, a, to)) = p.exit {
            if !price.pays(a, sh) {
                return Err("an exit past its worth");
            }
            shares_out = shares_out.checked_add(sh).ok_or("the shares a spend ends")?;
            paid_out = a;
            match p.mv {
                None => exit = Some(exit_record(&ALL[p.asset], a, &PEOPLE[to])),
                Some(note) => migration = Some((migration_record(&PEOPLE[to], &ALL[p.asset], &note, a), to, a)),
            }
        }
        let anchor = (!p.inputs.is_empty() && !self.recent.contains(&p.spend.root)).then_some(p.spend.root);
        let outputs = p.outputs.iter().map(|n| (n.leaf, memo_hash(&memo_of(&n.leaf)))).collect();
        Ok(Effect { keys, outputs, deposit, exit, migration, anchor, asset: p.asset, paid_in, paid_out, shares_in, shares_out, tip })
    }

    // ── the landing contract's side ──

    fn make(&mut self, p: &Plan, refund: usize, ops: &mut Vec<Op>) -> [u8; DEPOSIT_LEN] {
        let (shares, amount) = p.dep.expect("a deposit spend");
        let record = p.record().unwrap();
        self.deposit(p.asset, shares, amount, record, refund, ops);
        record
    }

    /// A deposit of `record` made by `refund` (its refund address too), as the contract takes one: at a rate that buys its shares,
    /// within u64 value units with what is held and pending, and what is held within the cap (pending deposits count nothing).
    fn deposit(&mut self, asset: usize, shares: u64, amount: u64, record: [u8; DEPOSIT_LEN], refund: usize, ops: &mut Vec<Op>) {
        let held = self.pools[asset].pool as u128;
        assert!(Price::of(&self.pools[asset], asset).covers(amount, shares), "{}", self.at("a deposit stale when made"));
        assert!(held + self.pending_in[asset] + amount as u128 <= LO, "{}", self.at("past u64 value units"));
        assert!(held + amount as u128 <= self.caps[asset] as u128, "{}", self.at("past the cap when made"));
        assert!(!self.pending.contains_key(&(record, refund)));
        self.pending.insert((record, refund), Pending { asset, shares, amount, made: self.time, forced: 0 });
        self.pending_in[asset] += amount as u128;
        ops.push(Op::Make(refund, record));
    }

    /// Another depositor makes `p`'s deposit record with itself as refund address: its own deposit, kept beside the first.
    fn copy(&mut self, p: &Plan, ops: &mut Vec<Op>) -> Option<usize> {
        let (shares, amount) = p.dep?;
        let record = p.record()?;
        let held = self.pools[p.asset].pool as u128;
        let who = self.g.pick(&DEPOSITORS);
        if self.pending.contains_key(&(record, who)) || held + self.pending_in[p.asset] + amount as u128 > LO || held + amount as u128 > self.caps[p.asset] as u128 {
            return None;
        }
        self.deposit(p.asset, shares, amount, record, who, ops);
        self.stats.copies += 1;
        Some(who)
    }

    /// Posts `payload` as `who`; a deposit's refund address marks it queued.
    fn force(&mut self, who: usize, payload: Vec<u8>, plan: Option<Plan>, deposit: Option<[u8; DEPOSIT_LEN]>, ops: &mut Vec<Op>) {
        if let Some(r) = deposit {
            let p = self.pending.get_mut(&(r, who)).expect("a deposit of the poster's");
            assert!(p.forced <= self.done, "one entry at a time");
            p.forced = self.queue.len() + 1;
        }
        self.queue_hash = queue_step(&self.queue_hash, &payload_hash(&payload));
        ops.push(Op::Force(who, payload.clone(), 0));
        self.queue.push(Entry { payload, plan, forcer: who, at: self.time });
    }

    /// The run of blocks that passed entries over which the queue's first entry continues (`_skipRun`).
    fn skip_run_now(&self) -> u32 {
        let first = self.queue[self.done].at;
        if first + FORCE_DELAY < self.last_skipped + EXODUS_AFTER { self.skip_run } else { 0 }
    }

    /// The earliest time a block may name and pass over the queue's next `k` entries unread (k > 0), by the landing contract's rule:
    /// nothing has landed for the skip wait (`skipWait`), the first of them has waited overdue for as long, and the last of them is
    /// overdue.
    fn skip_from(&self, k: usize) -> u64 {
        let (first, last) = (self.queue[self.done].at, self.queue[self.done + k - 1].at);
        let wait = SKIP_AFTER << self.skip_run_now();
        (self.last_landed + wait).max(first + FORCE_DELAY + wait).max(last + FORCE_DELAY)
    }

    /// Whether the contract would send a deposit back now, and if not why (1 TooSoon, 2 DepositQueued, in the order it checks):
    /// stale at the rate the last block left (exactly, as its uint256 arithmetic does), past the cap now with what the pool holds
    /// (and past the caps before the latest change while a block timed before it may still land), or older than RECLAIM_AFTER, and no
    /// entry its depositor posted ahead of the chain. Also whether it is stale.
    fn reclaimable(&self, p: &Pending) -> (Result<(), u8>, bool) {
        let price = Price::of(&self.pools[p.asset], p.asset);
        let stale = wide(p.amount as u128, price.s) < wide(p.shares as u128, price.p);
        let held = self.pools[p.asset].pool as u128 + p.amount as u128;
        let over = held > self.caps[p.asset] as u128 && (self.time >= self.caps_from + TIME_WINDOW || held > self.caps_before[p.asset] as u128);
        let due = if !(stale || over || self.time >= p.made + RECLAIM_AFTER) {
            Err(1)
        } else if p.forced > self.done {
            Err(2)
        } else {
            Ok(())
        };
        (due, stale)
    }

    fn reclaim(&mut self, key: ([u8; DEPOSIT_LEN], usize), ops: &mut Vec<Op>) {
        let p = self.pending.remove(&key).unwrap();
        self.pending_in[p.asset] -= p.amount as u128;
        // a spend held for later goes once no deposit of its record is left for it
        if !self.pending.keys().any(|(r, _)| *r == key.0) {
            if let Some(i) = self.later.iter().position(|(_, l)| l.record() == Some(key.0)) {
                let (_, plan) = self.later.remove(i);
                self.release(&plan.inputs);
            }
        }
        ops.push(Op::Reclaim(key.0, key.1, 0));
    }

    /// Whether a deposit of `amount` units more of the leader's own fits the asset's cap in the block being built.
    fn own_fits(&self, a: usize, amount: u64) -> bool {
        self.pools[a].pool as u128 + self.own_in[a] + amount as u128 <= self.caps[a] as u128
    }

    /// Queue junk the contract takes: a known root or none, a header it reads, then anything.
    fn junk(&mut self) -> Vec<u8> {
        let anchor = if self.roots.is_empty() || self.g.odds(500) { [0u8; 32] } else { self.roots[self.g.below(self.roots.len() as u64) as usize] };
        let flags = self.g.pick(&[0u8, 2]);
        let asset = if flags == 2 || self.g.odds(500) { asset_word(1 + self.g.below(4) as u8) } else { self.fresh(b"odd asset") };
        let n = if self.g.odds(30) { 3_000 } else { self.g.pick(&[0usize, 1, 7, 48, 113, 320, 400]) };
        [&anchor[..], &asset, &[flags], &self.g.bytes(n)].concat()
    }

    /// A copy of a spend's payload that no block takes: a proof that does not verify, a body that does not check out, or a header
    /// that does not say what the spend does (one the contract still queues).
    fn spoil(&mut self, p: &Plan) -> Vec<u8> {
        let mut b = post(&p.spend, &p.si);
        let h = FORCED_HEADER + if p.dep.is_some() { FORCED_DEPOSIT } else { 0 };
        let proof = h + 324;
        match self.g.below(5) {
            0 => b[proof + self.g.below(32) as usize] ^= 1,
            1 => *b.last_mut().unwrap() ^= 1,
            2 => b[64] ^= 2,
            3 => b[h + 32 * 9 + 31] ^= 1,
            _ => {
                // another chain's spend
                let other = chain_binding(1, &self.lander);
                let mut s = p.spend.clone();
                s.body = [0u8; 32];
                let (s, si) = sham_spend(&other, s, &p.si.data);
                b = post(&s, &si);
                b[..FORCED_HEADER].copy_from_slice(&post(&p.spend, &p.si)[..FORCED_HEADER]);
                if p.dep.is_some() {
                    b[FORCED_HEADER..h].copy_from_slice(&post(&p.spend, &p.si)[FORCED_HEADER..h]);
                }
            }
        }
        b
    }

    // ── one step: what happens on the contract before a block, then the block ──

    fn step(&mut self, drain: bool) -> bool {
        let mut ops = vec![];
        let waiting = self.queue.len() - self.done;
        if self.stuck {
            // the stall ends: a block lands as soon as it may pass over every entry waiting
            self.stuck = false;
            self.time = self.skip_from(waiting).max(self.time) + self.g.below(1_800);
        } else if !drain && waiting > 0 && self.g.odds(self.prof.stall) {
            // the chain stalls with entries waiting: no block for SKIP_AFTER while they wait overdue
            self.stats.stalls += 1;
            if self.g.odds(500) {
                // and longer, with entries posted meanwhile, which a block may pass over too once they are overdue
                self.time = self.skip_from(waiting).max(self.time) + self.g.below(3 * 24 * 3600);
                for _ in 0..1 + self.g.below(2) {
                    let j = self.junk();
                    let who = self.g.pick(&[ANYONE, DEPOSITORS[0], PAYEES[0]]);
                    self.force(who, j, None, None, &mut ops);
                }
                self.stuck = true;
                self.write_ops(&ops, self.time, None);
                return true;
            }
            self.time = self.skip_from(waiting).max(self.time) + self.g.below(1_800);
        } else {
            self.time += if self.g.odds(self.prof.long_gap) { RECLAIM_AFTER + self.g.below(3 * 24 * 3600) } else { 1 + self.g.below(7_200) };
        }

        // a depositor whose spend a block passed over unread queues it again (its deposit is still pending, and no entry of its is
        // ahead), or leaves it to be sent back
        if !drain && !self.skipped_deposits.is_empty() && self.g.odds(500) {
            let i = self.g.below(self.skipped_deposits.len() as u64) as usize;
            let (who, p) = self.skipped_deposits.swap_remove(i);
            let record = p.record().expect("a deposit spend");
            if self.pending.get(&(record, who)).is_some_and(|d| d.forced <= self.done) {
                self.stats.reforced += 1;
                self.force(who, post(&p.spend, &p.si), Some(p), Some(record), &mut ops);
            }
        }
        // governance sets the caps again now and then (at most once in any TIME_WINDOW, as the contract allows): one asset's drawn
        // anew, below what its pool holds about as often as above, or lifted
        if !drain && self.time > self.caps_from + TIME_WINDOW && self.gov.odds(40) {
            self.caps_before = self.caps;
            self.caps_from = self.time;
            let a = self.gov.below(ASSETS as u64) as usize;
            let held = self.pools[a].pool;
            self.caps[a] = if self.gov.odds(150) {
                NO_CAP
            } else if self.gov.odds(500) {
                self.gov.within(held / 2, held)
            } else {
                self.gov.within(held, held.saturating_mul(2).max(10u64.saturating_pow(self.prof.digits)))
            };
            self.chain.caps = self.caps;
            self.stats.recaps += 1;
            ops.push(Op::Caps(self.caps));
        }
        // reclaims: of what the contract would send back, most; and now and then one it must refuse
        let keys: Vec<([u8; DEPOSIT_LEN], usize)> = self.pending.keys().copied().collect();
        for k in keys {
            let early = self.time < self.pending[&k].made + RECLAIM_AFTER;
            match self.reclaimable(&self.pending[&k]) {
                (Ok(()), stale) if drain || self.g.odds(600) => {
                    self.stats.reclaims += 1;
                    self.stats.stale_reclaims += stale as usize;
                    self.stats.cap_reclaims += (early && !stale) as usize;
                    if let Some(i) = self.skipped_deposits.iter().position(|(w, p)| (p.record(), *w) == (Some(k.0), k.1)) {
                        self.skipped_deposits.swap_remove(i);
                        self.stats.skipped_reclaims += 1;
                    }
                    self.reclaim(k, &mut ops);
                }
                (Err(why), _) if self.g.odds(60) => ops.push(Op::Reclaim(k.0, k.1, why)),
                _ => {}
            }
        }
        // withdrawals
        let owing: Vec<(usize, usize)> = self.owed.iter().filter(|(_, v)| **v > 0).map(|(k, _)| *k).collect();
        for k in owing {
            if drain || self.g.odds(250) {
                self.owed.insert(k, 0);
                ops.push(Op::Withdraw(k.0, k.1));
            }
        }

        let mut own: Vec<Plan> = vec![];
        self.own_in = [0; ASSETS];
        let posted_before = self.queue.len();
        if drain {
            self.drain_spends(&mut own);
        } else {
            // the leader's spends held for now, still good at this rate
            let due: Vec<Plan> = {
                let (now, rest): (Vec<_>, Vec<_>) = std::mem::take(&mut self.later).into_iter().partition(|(h, _)| *h <= self.height + 1);
                self.later = rest;
                now.into_iter().map(|(_, p)| p).collect()
            };
            for p in due {
                let record = p.record().unwrap();
                let amount = p.dep.unwrap().1;
                if self.judge(&p, &BTreeSet::new()).is_ok() && self.pending.keys().any(|(r, _)| *r == record) && self.own_fits(p.asset, amount) {
                    self.stats.late += 1;
                    self.own_in[p.asset] += amount as u128;
                    own.push(p);
                } else {
                    self.release(&p.inputs);
                }
            }
            let n = self.g.within(0, self.prof.spends);
            for _ in 0..n {
                self.new_spend(&mut own, &mut ops);
            }
            if self.g.odds(self.prof.junk) {
                for _ in 0..1 + self.g.below(3) {
                    let j = self.junk();
                    let who = self.g.pick(&[ANYONE, DEPOSITORS[0], PAYEES[0]]);
                    self.force(who, j, None, None, &mut ops);
                }
            }
        }
        // entries posted now may wait for the next block (they are not yet overdue); everything posted before must be taken now
        let mut kept = 0;
        if !drain && self.g.odds(self.prof.keep) {
            let tail = self.queue.len() - posted_before;
            kept = (self.g.below(3) as usize).min(tail);
        }
        if own.is_empty() && self.queue.len() - kept == self.done {
            kept = 0;
        }
        if own.is_empty() && self.queue.len() == self.done {
            // nothing to land: the contract's side moved only
            self.write_ops(&ops, self.time, None);
            return !ops.is_empty();
        }
        self.stats.kept += kept;
        let n = self.queue.len() - kept - self.done;
        self.land(own, n, ops, kept > 0);
        true
    }

    /// A random spend, routed: the leader's own now or later, the queue, or a deposit no spend will take in.
    fn new_spend(&mut self, own: &mut Vec<Plan>, ops: &mut Vec<Op>) {
        let a = self.g.below(ASSETS as u64) as usize;
        let k = self.g.below(3) as usize;
        let inputs = self.take_notes(a, k);
        let deposit = inputs.is_empty() || self.g.odds(250);
        let Some(p) = self.plan(a, inputs.clone(), deposit) else {
            self.release(&inputs);
            return;
        };
        self.stats.spends += 1;
        self.probe(&p);
        let refund = self.g.pick(&DEPOSITORS);
        let mut roll = self.g.below(1000);
        let (q, l, nv) = (self.prof.queue, self.prof.later, self.prof.never);
        // the leader's own deposits stay within the cap in the block (else the block is refused); one past it goes to the queue
        let to_own = roll >= q && !(p.inputs.is_empty() && roll < q + l + nv);
        if to_own && p.dep.is_some_and(|(_, a)| !self.own_fits(p.asset, a)) {
            roll = 0;
        }
        if roll < q {
            // the queue, its deposit made and queued by its refund address
            let record = p.dep.map(|_| self.make(&p, refund, ops));
            if let Some(r) = record {
                if self.g.odds(100) {
                    // someone else may not queue it
                    ops.push(Op::Force(self.g.pick(&[ANYONE, PAYEES[1]]), post(&p.spend, &p.si), 1));
                }
                let _ = r;
            }
            let payload = post(&p.spend, &p.si);
            let who = if p.dep.is_some() { refund } else { ANYONE };
            if record.is_some() && self.g.odds(100) {
                // nor queue it twice while it is ahead
                let spoiled = self.spoil(&p);
                self.force(who, payload.clone(), Some(p.clone()), record, ops);
                ops.push(Op::Force(who, spoiled, 2));
            } else {
                self.force(who, payload.clone(), Some(p.clone()), record, ops);
            }
            // a copy of its record, which its copier may queue too: whichever entry comes first takes its poster's deposit in
            if p.inputs.is_empty() && self.g.odds(self.prof.copy) {
                if let Some(copier) = self.copy(&p, ops) {
                    if self.g.odds(400) {
                        self.force(copier, payload, Some(p.clone()), record, ops);
                    }
                }
            }
            // a second spend of the same notes, before or after it in the queue or the leader's own
            if !p.inputs.is_empty() && self.g.odds(self.prof.second) {
                for n in &p.inputs {
                    self.reserve(n);
                }
                if let Some(twin) = self.plan(a, p.inputs.clone(), false) {
                    if self.g.odds(500) {
                        own.push(twin);
                    } else {
                        let b = post(&twin.spend, &twin.si);
                        self.force(ANYONE, b, Some(twin), None, ops);
                    }
                } else {
                    self.release(&p.inputs);
                }
            }
            // and now and then a spoiled copy, which every block passes over
            if self.g.odds(150) {
                let spoiled = self.spoil(&p);
                let deposit_header = spoiled[64] & 1 != 0;
                if !deposit_header {
                    self.force(ANYONE, spoiled, None, None, ops);
                }
            }
        } else if p.inputs.is_empty() && roll < q + l {
            self.make(&p, refund, ops);
            if self.g.odds(self.prof.copy) {
                self.copy(&p, ops);
            }
            let due = self.height + 2 + self.g.below(3) as usize;
            self.later.push((due, Plan { refund: Some(refund), ..p }));
        } else if p.inputs.is_empty() && roll < q + l + nv {
            // a deposit whose spend never comes, or comes spoiled through the queue
            let record = self.make(&p, refund, ops);
            if self.g.odds(400) {
                let spoiled = self.spoil(&p);
                if spoiled[64] & 1 != 0 {
                    self.force(refund, spoiled, None, Some(record), ops);
                }
            }
        } else {
            let mut p = p;
            if let Some((_, amount)) = p.dep {
                self.make(&p, refund, ops);
                self.own_in[p.asset] += amount as u128;
                p.refund = Some(refund);
                if self.g.odds(self.prof.copy) {
                    self.copy(&p, ops);
                }
            }
            own.push(p);
        }
    }

    /// The program's own refusals at the edge of what `p` may do, at the rate now: one share more than a deposit buys, one unit
    /// more than an exit pays, one share less than the least fee.
    fn probe(&mut self, p: &Plan) {
        if !self.g.odds(150) {
            return;
        }
        let price = Price::of(&self.pools[p.asset], p.asset);
        let pool = self.pools[p.asset];
        let refused = |m: &Model, s: Spend, d: &SpendData, why: &str| {
            let (_, si) = sham_spend(&m.ch, s, d);
            let e = plan::<Sham>(&m.chain.state, &m.chain.caps, &[si], &[], &[], &[]).err().unwrap_or_else(|| panic!("{}", m.at(&format!("taken: {why}"))));
            assert!(e.contains(why), "{} ({e})", m.at(why));
        };
        if let Some((sh, a)) = p.dep {
            let most = price.most_shares(a);
            assert_eq!(pool.bought(p.asset, a), most, "{}", self.at("bought is the most a deposit buys"));
            assert!(sh <= most, "{}", self.at("a deposit built past what it buys"));
            if let Some(over) = most.checked_add(1) {
                let mut s = p.spend.clone();
                s.dep = over;
                refused(self, s, &p.si.data, "the deposit's amount");
                self.stats.refusals += 1;
            }
        }
        if let Some((sh, a, _)) = p.exit {
            let most = price.most_paid(sh);
            assert_eq!(pool.paid_out(p.asset, sh), most, "{}", self.at("paid_out is the most an exit pays"));
            assert!(a <= most, "{}", self.at("an exit built past what it pays"));
            if let Some(over) = most.checked_add(1) {
                let mut d = p.si.data.clone();
                d.amounts[1] = over;
                refused(self, p.spend.clone(), &d, "more than its value allows");
                self.stats.refusals += 1;
            }
        }
        if p.min > 0 {
            let least = price.least(p.min);
            assert_eq!(pool.least_fee(p.asset), least, "{}", self.at("least_fee"));
            if least > 0 {
                let mut s = p.spend.clone();
                s.fee = least - 1;
                refused(self, s, &p.si.data, "less than the least fee");
                self.stats.refusals += 1;
            }
        }
    }

    /// Exits, whole, of up to eight free notes that can pay the least fee and an exit.
    fn drain_spends(&mut self, own: &mut Vec<Plan>) {
        for (_, p) in std::mem::take(&mut self.later) {
            self.release(&p.inputs);
        }
        let mut i = 0;
        while own.len() < 8 && i < self.free.len() {
            let n = self.free[i].clone();
            let price = Price::of(&self.pools[n.asset], n.asset);
            let fee = price.least(MIN_FEE[n.asset]);
            if n.shares <= fee || price.most_paid(n.shares - fee) == 0 {
                i += 1;
                continue;
            }
            // reserving it moves the last free note into its place
            self.reserve(&n);
            let (e, to, salt) = (n.shares - fee, self.g.pick(&PAYEES), self.fresh(b"salt"));
            let paid = price.most_paid(e);
            let root = self.roots[self.height - 1];
            let (spend, si) = spend_salted(&self.ch, ALL[n.asset], root, [n.nf, [0u8; 32]], [[0u8; 32]; 2], [0, e, fee], Dest::Address(PEOPLE[to]), [0, paid], salt);
            own.push(Plan { spend, si, asset: n.asset, inputs: vec![n.clone()], outputs: vec![], dep: None, exit: Some((e, paid, to)), mv: None, fee, min: MIN_FEE[n.asset], refund: None });
        }
    }

    // ── the block ──

    fn land(&mut self, own: Vec<Plan>, n: usize, ops: Vec<Op>, kept: bool) {
        let fee_to = if self.g.odds(500) { None } else { Some(self.g.pick(&TIPPED)) };
        let to = fee_to.map_or([0u8; 20], |i| PEOPLE[i]);
        let t = self.time;
        // entries are overdue by max(t, landing - OVERDUE_SLACK): with entries posted at t left for the next block, it lands before
        // they are (FORCE_DELAY + OVERDUE_SLACK after t)
        let land_at = t + if kept { self.g.below(1_200) } else if self.g.odds(100) { TIME_WINDOW } else { self.g.below(TIME_WINDOW) };
        let before = self.pools;
        let prev_state = self.chain.state.clone();
        // once the chain is stuck by the landing contract's rule (nothing landed for SKIP_AFTER while the first entry waiting stayed
        // overdue for as long), the block may pass over unread any run of the queue's next entries overdue by its time
        let overdue = (self.done..self.done + n).take_while(|&j| self.queue[j].at + FORCE_DELAY <= t).count();
        let k = if overdue > 0 && t >= self.skip_from(1) && self.g.odds(800) {
            if self.g.odds(500) {
                overdue
            } else {
                self.g.within(1, overdue as u64) as usize
            }
        } else {
            0
        };
        // the moment from which the block may pass them over
        let skip_at = (k > 0).then(|| self.skip_from(k));

        // what the model says the block does
        let mut used = BTreeSet::new();
        let mut effects = vec![];
        for p in &own {
            let e = self.judge(p, &used).unwrap_or_else(|why| panic!("{}", self.at(&format!("the leader's own spend: {why}"))));
            used.extend(e.keys.iter().copied());
            effects.push(e);
        }
        // what comes in, counted in order, exits aside: the leader's own deposits stay within the cap, a queued one past it is passed over
        let mut held: [(u128, u128); ASSETS] = before.map(|p| (p.pool as u128, p.shares as u128));
        for e in &effects {
            held[e.asset].0 += e.paid_in as u128;
            held[e.asset].1 += e.shares_in as u128;
            assert!(e.paid_in == 0 || held[e.asset].0 <= self.caps[e.asset] as u128, "{}", self.at("the leader's own deposits past the cap"));
        }
        let mut taken = vec![];
        let mut taken_plans = vec![];
        let mut passed_plans = vec![];
        for j in self.done + k..self.done + n {
            let mut capped = false;
            let verdict = match &self.queue[j].plan {
                None => None,
                Some(p) => match self.judge(p, &used) {
                    Ok(e) if e.paid_in > 0 && held[e.asset].0 + e.paid_in as u128 > self.caps[e.asset] as u128 => {
                        capped = true;
                        None
                    }
                    Ok(e) if held[e.asset].0 + e.paid_in as u128 <= LO && held[e.asset].1 + e.shares_in as u128 <= LO => Some(e),
                    _ => None,
                },
            };
            self.stats.cap_passed += capped as usize;
            match verdict {
                Some(e) => {
                    held[e.asset].0 += e.paid_in as u128;
                    held[e.asset].1 += e.shares_in as u128;
                    used.extend(e.keys.iter().copied());
                    effects.push(e);
                    taken.push(true);
                    taken_plans.push(j);
                }
                None => {
                    taken.push(false);
                    if self.queue[j].plan.is_some() {
                        passed_plans.push(j);
                    }
                }
            }
        }
        let mut want = BlockData::default();
        let mut tips = [0u128; ASSETS];
        let mut after = before;
        let mut flows = [(0u128, 0u128, 0u128, 0u128); ASSETS];
        let mut moved: std::collections::BTreeMap<([u8; 20], usize), u128> = Default::default();
        for e in &effects {
            if let Some((record, to, amount)) = e.migration {
                want.migrations.push(record);
                *moved.entry((PEOPLE[to], e.asset)).or_default() += amount as u128;
            }
            want.nullifiers.extend(e.keys.iter().copied());
            want.outputs.extend(e.outputs.iter().map(|(l, m)| <[u8; 64]>::try_from([*l, *m].concat()).unwrap()));
            want.deposits.extend(e.deposit);
            want.exits.extend(e.exit);
            want.anchors.extend(e.anchor);
            tips[e.asset] += e.tip as u128;
            let f = &mut flows[e.asset];
            (f.0, f.1, f.2, f.3) = (f.0 + e.paid_in as u128, f.1 + e.paid_out as u128, f.2 + e.shares_in as u128, f.3 + e.shares_out as u128);
        }
        for a in 0..ASSETS {
            let tipped = if fee_to.is_some() && tips[a] > 0 {
                want.exits.push(exit_record(&ALL[a], u64::try_from(tips[a]).unwrap(), &to));
                tips[a]
            } else {
                0
            };
            let f = flows[a];
            after[a] = Pool {
                pool: u64::try_from(before[a].pool as u128 + f.0 - f.1 - tipped).expect("the model's pool within u64"),
                shares: u64::try_from(before[a].shares as u128 + f.2 - f.3).expect("the model's shares within u64"),
            };
        }
        want.nullifiers.sort();
        want.outputs.sort_by(|x, y| x[..32].cmp(&y[..32]));
        want.deposits.sort();
        want.exits.sort();
        want.anchors.sort();
        want.anchors.dedup();
        want.migrations.sort();
        want.migration_totals = moved.iter().map(|((to, a), v)| migration_total(to, &ALL[*a], u64::try_from(*v).unwrap())).collect();
        want.migration_totals.sort();

        // the block the program builds: the entries it passes over by their payload hashes alone
        let own_in: Vec<SpendIn> = own.iter().map(|p| p.si.clone()).collect();
        let skipped: Vec<[u8; 32]> = self.queue[self.done..self.done + k].iter().map(|e| payload_hash(&e.payload)).collect();
        let queued: Vec<Vec<u8>> = self.queue[self.done + k..self.done + n].iter().map(|e| e.payload.clone()).collect();
        let built = self.chain.block_skipping(&skipped, &own_in, &queued, t, to).unwrap_or_else(|e| panic!("{}", self.at(&format!("the block: {e}"))));
        assert_eq!(built.out.caps, self.caps, "{}", self.at("the block names the caps in force"));
        let s = &self.chain.state;
        let d = &built.data;
        assert_eq!(built.taken, taken, "{}", self.at("the queue entries taken"));
        assert_eq!(built.out.skipped as usize, k, "{}", self.at("word 12's count of entries passed over"));
        assert_eq!(d.nullifiers, want.nullifiers, "{}", self.at("nullifiers"));
        assert_eq!(d.outputs, want.outputs, "{}", self.at("outputs"));
        assert_eq!(d.deposits, want.deposits, "{}", self.at("deposits"));
        assert_eq!(d.exits, want.exits, "{}", self.at("exits and tips"));
        assert_eq!(d.migrations, want.migrations, "{}", self.at("moves"));
        assert_eq!(d.migration_totals, want.migration_totals, "{}", self.at("each successor's totals"));
        assert_eq!((built.out.migrations_hash, built.out.migration_totals_hash), (list_hash(6, &want.migrations), list_hash(7, &want.migration_totals)));
        assert!(d.migration_totals.windows(2).all(|w| w[0][..64] < w[1][..64]), "{}", self.at("one total a successor and asset"));
        assert_eq!(d.anchors, want.anchors, "{}", self.at("anchors"));
        assert_eq!(s.pools, after, "{}", self.at("every pool"));
        assert_eq!(built.out.pools, after, "{}", self.at("words 13 and 14"));
        // every published list is sorted, with no key twice
        assert!(d.nullifiers.windows(2).all(|w| w[0] < w[1]), "{}", self.at("nullifiers sorted"));
        assert!(d.outputs.windows(2).all(|w| w[0][..32] <= w[1][..32]), "{}", self.at("outputs sorted"));
        assert!(d.anchors.windows(2).all(|w| w[0] < w[1]), "{}", self.at("anchors sorted"));
        assert!(d.deposits.windows(2).all(|w| w[0] < w[1]), "{}", self.at("deposits sorted"));
        assert!(d.exits.windows(2).all(|w| w[0] <= w[1]), "{}", self.at("exits sorted"));
        // the words, the state and the program's input read back
        assert_eq!(BlockOut::decode(&built.out.encode()).as_ref(), Some(&built.out), "{}", self.at("the words read back"));
        assert_eq!(State::from_bytes(&s.to_bytes()).as_ref(), Some(s), "{}", self.at("the state reads back"));
        assert_eq!((built.out.prev, built.out.next), (prev_state.digest(), s.digest()), "{}", self.at("the state digests"));
        assert_eq!((built.out.prev_root, built.out.next_root), (prev_state.notes.root, s.notes.root));
        assert_eq!((built.out.time, built.out.fee_to, built.out.relation), (t, to, Sham::ID));

        // the model moves
        for e in &effects {
            self.spent.extend(e.keys.iter().copied());
        }
        for leaf in want.outputs.iter().map(|o| <[u8; 32]>::try_from(&o[..32]).unwrap()) {
            self.frontier.push(leaf);
        }
        assert_eq!((s.notes.root, s.notes.len), (self.frontier.root, self.frontier.len), "{}", self.at("the note tree"));
        if self.recent.back() != Some(&s.notes.root) {
            self.recent.push_back(s.notes.root);
            if self.recent.len() > RECENT {
                self.recent.pop_front();
            }
        }
        let mut recent = vec![[0u8; 32]; RECENT - self.recent.len()];
        recent.extend(self.recent.iter().copied());
        assert_eq!(s.recent.to_vec(), recent, "{}", self.at("the recent roots"));
        assert_eq!(s.nf_size, 1 + self.spent.len() as u64, "{}", self.at("the nullifier tree's records"));
        let mut q = prev_state.queue_hash;
        for e in &self.queue[self.done..self.done + n] {
            q = queue_step(&q, &payload_hash(&e.payload));
        }
        assert_eq!((s.queue_len, s.queue_hash), ((self.done + n) as u64, q), "{}", self.at("the queue"));
        self.height += 1;
        self.roots.push(s.notes.root);
        self.pools = after;
        // a queued spend takes in its poster's deposit; the leader's own, its depositor's while pending, else a copy, its choice
        let mut whose: BTreeMap<[u8; DEPOSIT_LEN], usize> = BTreeMap::new();
        let posters: Vec<Option<usize>> = own.iter().map(|_| None).chain(taken_plans.iter().map(|&j| Some(self.queue[j].forcer))).collect();
        let taken_now: Vec<Plan> = own.into_iter().chain(taken_plans.iter().map(|&j| self.queue[j].plan.clone().unwrap())).collect();
        for (p, poster) in taken_now.iter().zip(&posters) {
            if let Some(r) = p.record() {
                let refund = match poster {
                    Some(f) => *f,
                    None => {
                        let mine: Vec<usize> = self.pending.keys().filter(|(x, _)| *x == r).map(|(_, w)| *w).collect();
                        match p.refund {
                            Some(w) if mine.contains(&w) && !self.g.odds(200) => w,
                            _ => *mine.get(self.g.below(mine.len() as u64) as usize).unwrap_or_else(|| panic!("{}", self.at("a deposit taken in that the contract does not hold"))),
                        }
                    }
                };
                let pd = self.pending.remove(&(r, refund)).unwrap_or_else(|| panic!("{}", self.at("a queued deposit whose poster's deposit is gone")));
                self.pending_in[pd.asset] -= pd.amount as u128;
                whose.insert(r, refund);
            }
        }
        let refunds: Vec<usize> = d.deposits.iter().map(|r| whose[r]).collect();
        for p in &taken_now {
            for n in &p.inputs {
                self.reserved.remove(&n.nf);
                if let Some(i) = self.free.iter().position(|f| f.nf == n.nf) {
                    self.free.swap_remove(i);
                }
            }
            for o in &p.outputs {
                self.free.push(Note { height: self.height, ..o.clone() });
            }
        }
        for &j in &passed_plans {
            let p = self.queue[j].plan.clone().unwrap();
            self.release(&p.inputs);
        }
        // what it passed over unread lets its notes go; a deposit it would have taken in stays pending, its spend its depositor's to
        // queue again
        for j in self.done..self.done + k {
            if let Some(p) = self.queue[j].plan.clone() {
                self.release(&p.inputs);
                if p.inputs.is_empty() && p.dep.is_some() {
                    self.skipped_deposits.push((self.queue[j].forcer, p));
                }
            }
        }
        if k > 0 {
            self.stats.skips += 1;
            self.stats.skipped += k;
        }
        self.stats.passed_over += taken.iter().filter(|t| !**t).count();
        self.stats.queued_taken += taken_plans.len();
        self.stats.anchors += d.anchors.len();
        self.stats.exits += d.exits.len();
        self.stats.moves += d.migrations.len();
        self.stats.tips += (0..ASSETS).filter(|&a| fee_to.is_some() && tips[a] > 0).count();
        self.stats.blocks += 1;
        if k > 0 {
            self.skip_run = (self.skip_run_now() + 1).min(MAX_SKIP_RUN);
            self.last_skipped = land_at;
        }
        self.done += n;
        for r in &d.deposits {
            // the pool takes in what the shares cost at the rate before the block; the rest of what was paid is credited to the refund
            // address, as an exit's payout is
            let a = asset_index(r[..32].try_into().unwrap()).unwrap();
            let cost = Price::of(&before[a], a).cost(u64::from_be_bytes(r[56..64].try_into().unwrap())).unwrap() as u128;
            self.came_in[a] += cost;
            let paid = u64::from_be_bytes(r[120..128].try_into().unwrap()) as u128;
            assert!(cost <= paid, "{}", self.at("a deposit taken in for under its cost"));
            *self.owed.entry((a, whose[r])).or_default() += paid - cost;
        }
        for x in &d.exits {
            let a = asset_index(x[..32].try_into().unwrap()).unwrap();
            let amount = u64::from_be_bytes(x[56..64].try_into().unwrap()) as u128;
            self.went_out[a] += amount;
            let who = PEOPLE.iter().position(|p| p[..] == x[76..]).expect("a payee of the table");
            *self.owed.entry((a, who)).or_default() += amount;
        }
        // a successor's total is credited to it as an exit's amount is
        for t in &d.migration_totals {
            let a = asset_index(t[32..64].try_into().unwrap()).unwrap();
            let amount = u64::from_be_bytes(t[88..96].try_into().unwrap()) as u128;
            self.went_out[a] += amount;
            let who = PEOPLE.iter().position(|p| p[..] == t[12..32]).expect("a successor of the table");
            *self.owed.entry((a, who)).or_default() += amount;
        }

        // the chain as a whole, in every asset
        for a in 0..ASSETS {
            let (b, p) = (Price::of(&before[a], a), Price::of(&after[a], a));
            assert!(after[a].pool >= after[a].shares, "{}", self.at(&format!("asset {a}: a share is worth at least a unit")));
            assert!(b.no_lower(&p), "{}", self.at(&format!("asset {a}: the rate fell")));
            assert_eq!(after[a].pool as u128, self.came_in[a] - self.went_out[a], "{}", self.at(&format!("asset {a}: the pool is what came in less what went out")));
            assert_eq!(after[a].shares as u128, self.notes_shares(a), "{}", self.at(&format!("asset {a}: the shares are the notes'")));
        }
        // no exit and no tip pays more than its worth at the rate before the block
        for (e, p) in effects.iter().zip(taken_now.iter()) {
            let price = Price::of(&before[e.asset], e.asset);
            if let Some((sh, paid, _)) = p.exit {
                let worth = wide(sh as u128, price.p);
                assert!(worth.0 == 0 && wide(paid as u128, price.s) <= (0, worth.1 - worth.1.div_ceil(1000)), "{}", self.at("an exit paid past its worth"));
            }
            // a tip pays no more than an exit of what its fee is worth above the least would
            let above = price.above(p.fee, p.min).expect("a fee the program took");
            assert!(wide(e.tip as u128, price.s) <= (0, above - above.div_ceil(1000)), "{}", self.at("a tip past its worth less the exit fee"));
        }
        // the same block naming the moment before it may pass those entries over, when that can land where this record's operations
        // leave the clock: the program commits it (the time is no input it reads), and the contract must refuse it
        let early = skip_at.map(|at| at - 1).filter(|&e| t - e <= TIME_WINDOW).map(|e| {
            assert!(e >= self.last_time, "{}", self.at("a block time before the last"));
            let mut input = BlockIn::from_bytes(&built.input).expect("the block's input");
            input.time = e;
            let words = crate::run::<Sham>(&input.to_bytes()).unwrap_or_else(|why| panic!("{}", self.at(&format!("the early block: {why}"))));
            assert_eq!(words, BlockOut { time: e, ..built.out.clone() }.encode(), "{}", self.at("the early words differ in the time alone"));
            words
        });
        self.stats.early += early.is_some() as usize;
        self.write_ops(&ops, land_at, Some((&built, &refunds, early.as_deref())));
        self.last_landed = land_at;
        self.last_time = t;
        self.time = land_at;
    }

    // ── the fixture ──

    fn write_ops(&mut self, ops: &[Op], land_at: u64, built: Option<Landed>) {
        let o = &mut self.out;
        o.u64(self.time);
        o.u64(land_at);
        o.u32(ops.len());
        for op in ops {
            match op {
                Op::Make(who, r) => {
                    o.u8(1);
                    o.u8(*who as u8);
                    o.raw(r);
                }
                Op::Force(who, p, expect) => {
                    o.u8(2);
                    o.u8(*who as u8);
                    o.u8(*expect);
                    match elide(p) {
                        Some(e) => {
                            assert_eq!(&expand(&e), p);
                            o.u8(1);
                            o.u32(e.len());
                            o.raw(&e);
                        }
                        None => {
                            o.u8(0);
                            o.u32(p.len());
                            o.raw(p);
                        }
                    }
                }
                Op::Reclaim(r, refund, expect) => {
                    o.u8(3);
                    o.u8(*expect);
                    o.u8(*refund as u8);
                    o.raw(r);
                }
                Op::Withdraw(a, who) => {
                    o.u8(4);
                    o.u8(*a as u8 + 1);
                    o.u8(*who as u8);
                }
                Op::Caps(caps) => {
                    o.u8(5);
                    for c in caps {
                        o.u64(*c);
                    }
                }
            }
        }
        match built {
            None => o.u8(0),
            Some((b, refunds, early)) => {
                o.u8(1);
                o.raw(&b.out.encode());
                let leaves: Vec<[u8; 32]> = b.data.outputs.iter().map(|x| x[..32].try_into().unwrap()).collect();
                o.list(&leaves);
                o.list(&b.data.nullifiers);
                o.list(&b.data.anchors);
                o.list(&b.data.deposits);
                o.list(&b.data.exits);
                o.list(&b.data.migrations);
                o.list(&b.data.migration_totals);
                // whose deposit each record is, in the deposits' order (`Lists.refunds`)
                o.u32(refunds.len());
                for r in refunds {
                    o.u8(*r as u8);
                }
                // words of the same block naming too early a time to pass its entries over, which the contract must refuse
                match early {
                    None => o.u8(0),
                    Some(w) => {
                        o.u8(1);
                        o.raw(w);
                    }
                }
            }
        }
        let s = &self.chain.state;
        o.raw(&s.digest());
        o.raw(&s.notes.root);
        for p in &s.pools {
            o.u64(p.pool);
            o.u64(p.shares);
        }
        for v in self.pending_in {
            o.u64(v as u64);
        }
        o.u64(self.queue.len() as u64);
        o.u64(self.done as u64);
        o.u64(self.height as u64);
        self.blocks_out += 1;
    }
}

/// One run from genesis: `blocks` random blocks, then exits of every note that can pay its way out, then every deposit left goes back
/// and every credit is withdrawn. Returns what it took and the run as the fixture writes it.
pub(super) fn run(seed: u64, blocks: usize) -> (Stats, Vec<u8>) {
    let mut m = Model::new(seed);
    let start = m.time;
    for _ in 0..blocks {
        m.step(false);
    }
    // the last entries kept in the queue are taken; then every note that can pays its way out
    while m.step(true) && m.stats.blocks < blocks + 10_000 {
        if m.free.iter().all(|n| {
            let price = Price::of(&m.pools[n.asset], n.asset);
            let fee = price.least(MIN_FEE[n.asset]);
            n.shares <= fee || price.most_paid(n.shares - fee) == 0
        }) && m.done == m.queue.len()
            && m.pending.is_empty()
            && m.owed.values().all(|v| *v == 0)
        {
            break;
        }
    }
    // a week on: every deposit left goes back, every credit is withdrawn
    m.time += RECLAIM_AFTER;
    let mut ops = vec![];
    let keys: Vec<_> = m.pending.keys().copied().collect();
    for k in keys {
        assert_eq!(m.reclaimable(&m.pending[&k]).0, Ok(()), "{}", m.at("a deposit that cannot go back"));
        m.reclaim(k, &mut ops);
    }
    for (k, v) in m.owed.iter_mut() {
        if *v > 0 {
            *v = 0;
            ops.push(Op::Withdraw(k.0, k.1));
        }
    }
    m.write_ops(&ops, m.time, None);
    // what is left is notes too small to pay their way out, and each pool holds at least what they are worth
    for a in 0..ASSETS {
        let p = m.pools[a];
        assert!(p.pool >= p.shares && m.pending_in[a] == 0);
        assert_eq!(m.chain.state.pools[a], p);
    }
    let mut head = Out::default();
    head.u64(seed);
    head.u64(start);
    head.raw(&m.lander);
    head.raw(&m.genesis);
    assert_eq!(m.genesis, State::genesis::<Sham>(m.ch).digest());
    for c in m.caps0 {
        head.u64(c);
    }
    head.u32(m.blocks_out);
    head.raw(&m.out.0);
    (m.stats, head.0)
}

fn seeds_from_env(seeds: &str, first: u64, default: u64) -> Vec<u64> {
    match std::env::var("TACIT_V2_SEED").ok().and_then(|v| v.parse().ok()) {
        Some(s) => vec![s],
        None => (first..first + env_or(seeds, default)).collect(),
    }
}

/// Thousands of random blocks over many seeds, each checked against the model, in every asset, after every block.
#[test]
fn random_runs_keep_every_pool_whole() {
    let seeds = seeds_from_env("TACIT_V2_SEEDS", 100, 12);
    let blocks = env_or("TACIT_V2_BLOCKS", 150) as usize;
    let mut total = Stats::default();
    for &seed in &seeds {
        total.add(&run(seed, blocks).0);
    }
    eprintln!("{} runs: {total:?}", seeds.len());
    if seeds.len() >= 4 && blocks >= 50 {
        let s = total;
        let every = [s.anchors, s.tips, s.passed_over, s.queued_taken, s.kept, s.reclaims, s.stale_reclaims, s.refusals, s.late, s.big, s.exits, s.moves, s.cap_passed, s.copies, s.stalls, s.skips, s.early, s.reforced, s.skipped_reclaims, s.recaps, s.cap_reclaims];
        assert!(every.iter().all(|v| *v > 0), "every path was taken: {s:?}");
        assert!(s.skipped > s.skips, "some block passed over more than one entry: {s:?}");
    }
}

/// The runs `TacitBlocksV2Replay.t.sol` lands on the contract, as the program commits and publishes them. TACIT_V2_WRITE_FIXTURE=1
/// writes the committed file after a change; otherwise it must be what the program makes. TACIT_V2_REPLAY_OUT writes a larger set
/// (TACIT_V2_REPLAY_SEEDS runs from seed 1000, TACIT_V2_REPLAY_BLOCKS random blocks each) there instead.
#[test]
fn random_fixture() {
    let big = std::env::var("TACIT_V2_REPLAY_OUT").ok();
    let (seeds, blocks): (Vec<u64>, usize) = match &big {
        Some(_) => ((1000..1000 + env_or("TACIT_V2_REPLAY_SEEDS", 40)).collect(), env_or("TACIT_V2_REPLAY_BLOCKS", 60) as usize),
        None => (FIXTURE_SEEDS.to_vec(), FIXTURE_BLOCKS),
    };
    let mut f = Out::default();
    f.raw(b"TV2R");
    f.u8(4);
    f.u8(PEOPLE.len() as u8);
    for p in PEOPLE {
        f.raw(&p);
    }
    f.raw(&Sham::ID);
    f.raw(&Sham::zeros()[TREE_DEPTH]);
    f.u32(seeds.len());
    let mut total = Stats::default();
    for s in seeds {
        let (stats, r) = run(s, blocks);
        total.add(&stats);
        f.u32(r.len());
        f.raw(&r);
    }
    eprintln!("the fixture's runs: {total:?}");
    if big.is_none() {
        // what the contract replays: queued spends taken and passed over, deposits past their cap passed over, copied records,
        // reclaims and refusals, tips and exits, entries passed over unread after a stall and words too early for that
        let s = total;
        let every = [s.queued_taken, s.passed_over, s.cap_passed, s.copies, s.reclaims, s.stale_reclaims, s.refusals, s.tips, s.exits, s.moves, s.kept, s.skips, s.early, s.recaps, s.cap_reclaims];
        assert!(every.iter().all(|v| *v > 0), "the fixture takes every path the contract checks: {s:?}");
    }
    if let Some(path) = big {
        std::fs::write(&path, &f.0).unwrap();
        eprintln!("wrote {} bytes to {path}", f.0.len());
        return;
    }
    if std::env::var("TACIT_V2_WRITE_FIXTURE").as_deref() == Ok("1") {
        std::fs::write(RANDOM_FIXTURE, &f.0).unwrap();
    }
    assert!(std::fs::read(RANDOM_FIXTURE).expect("the fixture (TACIT_V2_WRITE_FIXTURE=1 writes it)") == f.0, "the random fixture is stale");
}

/// `Pool`'s methods are the pricing the design states, at random pools from empty to u64 in every asset: the most a deposit buys,
/// the most an exit pays and the least fee are each the edge of what `covers`, `pays` and `tip` take.
#[test]
fn the_pool_methods_are_the_designs_pricing() {
    let mut g = Gen(env_or("TACIT_V2_SEED", 77));
    let n = env_or("TACIT_V2_POOLS", 20_000);
    let edge = |g: &mut Gen| -> u64 {
        match g.below(6) {
            0 => g.below(1_000),
            1 => u64::MAX - g.below(1_000),
            2 => 1u64 << g.below(64),
            3 => g.magnitude(19),
            _ => g.next(),
        }
    };
    for i in 0..n {
        let a = (i % ASSETS as u64) as usize;
        let (x, y) = (edge(&mut g), edge(&mut g));
        // a reachable pool: never below its shares
        let pool = Pool { pool: x.max(y), shares: x.min(y) };
        let (price, amount, shares) = (Price::of(&pool, a), edge(&mut g), edge(&mut g));
        let at = format!("pool {pool:?}, asset {a}, amount {amount}, shares {shares}");
        assert_eq!(pool.covers(a, amount, shares), price.covers(amount, shares), "covers: {at}");
        assert_eq!(pool.pays(a, amount, shares), price.pays(amount, shares), "pays: {at}");
        assert_eq!(pool.bought(a, amount), price.most_shares(amount), "bought: {at}");
        assert_eq!(pool.paid_out(a, shares), price.most_paid(shares), "paid_out: {at}");
        assert_eq!(pool.least_fee(a), price.least(MIN_FEE[a]), "least_fee: {at}");
        for min in [0, MIN_FEE[a]] {
            assert_eq!(pool.tip(a, shares, min).ok(), price.tip(shares, min), "tip: {at}, min {min}");
        }
        // the most is taken and one more is not
        let most = pool.bought(a, amount);
        if most > 0 {
            assert!(pool.covers(a, amount, most), "{at}");
        }
        if most < u64::MAX {
            assert!(!pool.covers(a, amount, most + 1), "{at}");
        }
        let paid = pool.paid_out(a, shares);
        if paid > 0 {
            assert!(pool.pays(a, paid, shares), "{at}");
        }
        if paid < u64::MAX && pool.pays(a, 0, shares) {
            assert!(!pool.pays(a, paid + 1, shares), "{at}");
        }
        let least = pool.least_fee(a);
        assert!(pool.tip(a, least, MIN_FEE[a]).is_ok(), "{at}");
        if least > 0 {
            assert!(pool.tip(a, least - 1, MIN_FEE[a]).is_err(), "{at}");
        }
    }
}

/// A spender who lands its own block, or has a leader who will, can make a note's whole value its fee and name itself for the tip.
/// That must never pay out more than exiting the note: what it is worth less the least fee, less 10 bps. Here both are built from the
/// same state, in every asset at random rates (raised by overpaying deposits), and the self-tip is credited at most what the exit is,
/// give or take the exit's least fee being whole shares (under one share's worth and a unit).
#[test]
fn tipping_a_whole_note_to_oneself_pays_no_more_than_exiting_it() {
    let mut g = Gen(env_or("TACIT_V2_SEED", 5));
    let me = addr(0x5e1f);
    for i in 0..env_or("TACIT_V2_SELF_TIPS", 200) {
        let a = (i % ASSETS as u64) as usize;
        let mut c = Chain::new(chain_binding(CHAIN_ID, &LANDER));
        let ch = c.state.chain;
        // a note of v shares, and a rate moved by a deposit that overpays
        let v = g.within(MIN_FEE[a] as u64 * 2, 1 << 50);
        let (_, d) = spend(&ch, ALL[a], Z, [Z; 2], [leaf(1), Z], [v, 0, 0], Dest::None, [v, 0], 1);
        let paid = g.within(1, 1 << 52);
        let (_, raise) = spend(&ch, ALL[a], Z, [Z; 2], [leaf(2), Z], [1, 0, 0], Dest::None, [paid.max(1), 0], 2);
        c.block(&[d, raise], &[], T1).unwrap();
        let p = c.state.pools[a];
        let root = c.state.notes.root;
        let least = p.least_fee(a);
        // (A) exit all but the least fee, to oneself
        let e = v - least;
        let out = p.paid_out(a, e);
        let exit = spend(&ch, ALL[a], root, [nfk(1), Z], [Z; 2], [0, e, least], Dest::Address(me), [0, out], 3).1;
        let a_out = c.clone().block_to(&[exit], &[], T2, me).unwrap().data.exits;
        let credit = |x: &[[u8; EXIT_LEN]]| x.iter().filter(|r| r[76..] == me).map(|r| u64::from_be_bytes(r[56..64].try_into().unwrap()) as u128).sum::<u128>();
        // (B) the whole note as the fee, the tip to oneself
        let all = spend(&ch, ALL[a], root, [nfk(1), Z], [Z; 2], [0, 0, v], Dest::None, [0, 0], 4).1;
        let b_out = c.clone().block_to(&[all], &[], T2, me).unwrap().data.exits;
        let (pp, ss) = (p.pool as u128 + VIRTUAL[a], p.shares as u128 + VIRTUAL[a]);
        assert!(credit(&b_out) <= credit(&a_out) + pp.div_ceil(ss) + 1, "asset {a}, note {v}, pool {p:?}: tipping the whole note pays {} against an exit's {}", credit(&b_out), credit(&a_out));
    }
}
