use super::*;
use crate::testing::*;

mod engine;
mod escape;
mod liveness;

const CHAIN_ID: u64 = 31337;
/// Where the fixture's landing contract is deployed (`TacitBlocksV2Fixture.t.sol`).
const LANDER: [u8; 20] = addr(0x7ac17b10c5);
const BOB: [u8; 20] = addr(0xb0b);
const CAROL: [u8; 20] = addr(0xca401);
/// Who the fixture's second block pays its tips to (`TacitBlocksV2Fixture.t.sol`'s `leader`).
const LEADER: [u8; 20] = addr(0x1ead);
const T1: u64 = 1_800_000_000;
const T2: u64 = T1 + 1_000;
/// The fixture's third block: seven days (SKIP_AFTER) and ten minutes (the fixture contract's FORCE_DELAY) after the second, when the
/// entries it passes over were posted, the first moment the contract lets a block pass them over.
const T3: u64 = T2 + 7 * 24 * 3600 + 600;
const T4: u64 = T3 + 600;
/// Two successor chains the fourth block moves notes to.
const NEXT: [u8; 20] = addr(0x2e47);
const OTHER: [u8; 20] = addr(0x07e2);
const Z: [u8; 32] = [0u8; 32];
const ALL: [[u8; 32]; ASSETS] = [ETH_ASSET, TAC_ASSET, DAI_ASSET, WSTETH_ASSET];
const FIXTURE: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../test/fixtures/tacit-blocks-v2.json");
/// The fixture's caps, in value units and asset order (`TacitBlocksV2Fixture.t.sol` deploys the contract with them): DAI's pool holds
/// at most 150 DAI and wstETH's 0.5 wstETH; ETH and TAC have none.
const CAPS: [u64; ASSETS] = [NO_CAP, NO_CAP, 15_000_000_000, 50_000_000];
/// The caps the landing contract's governance sets before block 4: DAI's raised, wstETH's lifted.
const CAPS_FOUR: [u64; ASSETS] = [NO_CAP, NO_CAP, 20_000_000_000, NO_CAP];

const fn addr(n: u64) -> [u8; 20] {
    let b = n.to_be_bytes();
    [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7]]
}

/// A digest the stand-in relation takes as canonical.
fn canonical(seed: &[u8]) -> [u8; 32] {
    body_hash(seed)
}

fn leaf(n: u8) -> [u8; 32] {
    canonical(&[b"leaf".as_slice(), &[n]].concat())
}

fn nfk(n: u8) -> [u8; 32] {
    canonical(&[b"nf".as_slice(), &[n]].concat())
}

fn memo_of(l: &[u8; 32]) -> Vec<u8> {
    l.repeat(MEMO_LEN / 32)
}

#[allow(clippy::too_many_arguments)]
fn spend_salted(chain: &[u8; 32], asset: [u8; 32], root: [u8; 32], nf: [[u8; 32]; 2], out: [[u8; 32]; 2], vals: [u64; 3], dest: Dest, amounts: [u64; 2], salt: [u8; 32]) -> (Spend, SpendIn) {
    let s = Spend { root, body: Z, asset, nf, out, dep: vals[0], exit: vals[1], fee: vals[2] };
    let d = SpendData { memo_hashes: out.map(|o| if o == Z { Z } else { memo_hash(&memo_of(&o)) }), dest, amounts, salt };
    sham_spend(chain, s, &d)
}

#[allow(clippy::too_many_arguments)]
fn spend(chain: &[u8; 32], asset: [u8; 32], root: [u8; 32], nf: [[u8; 32]; 2], out: [[u8; 32]; 2], vals: [u64; 3], dest: Dest, amounts: [u64; 2], salt: u8) -> (Spend, SpendIn) {
    spend_salted(chain, asset, root, nf, out, vals, dest, amounts, [salt; 32])
}

fn post(s: &Spend, si: &SpendIn) -> Vec<u8> {
    let m = s.out.map(|o| if o == Z { vec![0u8; MEMO_LEN] } else { memo_of(&o) });
    forced_payload(s, &si.proof, [&m[0], &m[1]], &si.data)
}

fn pool(pool: u64, shares: u64) -> Pool {
    Pool { pool, shares }
}

/// A landed block of the scenario: its time, the deposits made for it and those of them it passed over, what was queued for it, and
/// what it did.
struct Landed {
    time: u64,
    make: Vec<[u8; DEPOSIT_LEN]>,
    passed: Vec<[u8; DEPOSIT_LEN]>,
    forced: Vec<Vec<u8>>,
    built: Built,
    state: [u8; 32],
    root: [u8; 32],
    pools: [Pool; ASSETS],
}

fn landed(c: &Chain, time: u64, make: Vec<[u8; DEPOSIT_LEN]>, passed: Vec<[u8; DEPOSIT_LEN]>, forced: Vec<Vec<u8>>, built: Built) -> Landed {
    Landed { time, make, passed, forced, built, state: c.state.digest(), root: c.state.notes.root, pools: c.state.pools }
}

/// The fixture's chain: bound to the fixture's landing contract, with its caps.
fn fixture_chain() -> Chain {
    Chain::capped(chain_binding(CHAIN_ID, &LANDER), CAPS)
}

/// Block 1: deposits in every asset, two TAC and one DAI of the block's own, an ETH and a wstETH deposit their depositors force
/// through the queue, junk in the queue, and a second DAI deposit its depositor forces that would carry DAI's pool past its cap
/// (passed over: it stays pending). Each buys its shares one for one, the rate before any block.
fn block_one(c: &mut Chain) -> Landed {
    let ch = c.state.chain;
    let (a, ai) = spend(&ch, TAC_ASSET, Z, [Z; 2], [leaf(1), leaf(2)], [1_000_000_000, 0, 0], Dest::None, [1_000_000_000, 0], 1);
    let (a2, a2i) = spend(&ch, TAC_ASSET, Z, [Z; 2], [leaf(3), Z], [200_000_000, 0, 0], Dest::None, [200_000_000, 0], 6);
    let (b, bi) = spend(&ch, ETH_ASSET, Z, [Z; 2], [leaf(4), leaf(5)], [50_000_000, 0, 0], Dest::None, [50_000_000, 0], 2);
    let (d, di) = spend(&ch, DAI_ASSET, Z, [Z; 2], [leaf(13), leaf(14)], [10_000_000_000, 0, 0], Dest::None, [10_000_000_000, 0], 16);
    let (w, wi) = spend(&ch, WSTETH_ASSET, Z, [Z; 2], [leaf(15), Z], [30_000_000, 0, 0], Dest::None, [30_000_000, 0], 17);
    let (o, oi) = spend(&ch, DAI_ASSET, Z, [Z; 2], [leaf(22), Z], [10_000_000_000, 0, 0], Dest::None, [10_000_000_000, 0], 22);
    let junk = [Z.as_slice(), &ETH_ASSET, &[0u8]].concat();
    let over = deposit_record(&DAI_ASSET, o.dep, &o.body, 10_000_000_000);
    let make = vec![
        deposit_record(&TAC_ASSET, a.dep, &a.body, 1_000_000_000),
        deposit_record(&TAC_ASSET, a2.dep, &a2.body, 200_000_000),
        deposit_record(&ETH_ASSET, b.dep, &b.body, 50_000_000),
        deposit_record(&DAI_ASSET, d.dep, &d.body, 10_000_000_000),
        deposit_record(&WSTETH_ASSET, w.dep, &w.body, 30_000_000),
        over,
    ];
    let forced = vec![post(&b, &bi), post(&w, &wi), junk, post(&o, &oi)];
    let built = c.block(&[ai, a2i, di], &forced, T1).unwrap();
    assert_eq!(built.taken, vec![true, true, false, false]);
    landed(c, T1, make, vec![over], forced, built)
}

/// Block 2, its tips paid to the leader: in TAC an exit paying the least fee and a transfer paying 0.018 TAC above it; in ETH an
/// exit paying the least and a transfer tipping 0.003 ETH; in DAI an exit and a transfer tipping 0.005 DAI; a wstETH exit forced
/// through the queue; and a queued spend of a note the block's own spends first (passed over).
fn block_two(c: &mut Chain) -> Landed {
    let ch = c.state.chain;
    let r1 = c.state.notes.root;
    let (_, ci) = spend(&ch, TAC_ASSET, r1, [nfk(1), Z], [leaf(6), Z], [0, 100_000_000, 1_000_000], Dest::Address(BOB), [0, 99_900_000], 3);
    let (_, di) = spend(&ch, ETH_ASSET, r1, [nfk(4), Z], [leaf(7), Z], [0, 20_000_000, 1_000], Dest::Address(CAROL), [0, 19_980_000], 4);
    let (_, ei) = spend(&ch, TAC_ASSET, r1, [nfk(2), nfk(3)], [leaf(8), leaf(9)], [0, 0, 2_800_000], Dest::None, [0, 0], 5);
    let (_, fi) = spend(&ch, ETH_ASSET, r1, [nfk(5), Z], [leaf(11), Z], [0, 0, 301_000], Dest::None, [0, 0], 8);
    let (_, hi) = spend(&ch, DAI_ASSET, r1, [nfk(13), Z], [leaf(16), Z], [0, 5_000_000_000, 2_000_000], Dest::Address(BOB), [0, 4_995_000_000], 18);
    let (_, ki) = spend(&ch, DAI_ASSET, r1, [nfk(14), Z], [leaf(17), leaf(18)], [0, 0, 2_500_000], Dest::None, [0, 0], 19);
    let (w, wi) = spend(&ch, WSTETH_ASSET, r1, [nfk(15), Z], [leaf(19), Z], [0, 10_000_000, 1_000], Dest::Address(CAROL), [0, 9_990_000], 20);
    let (g, gi) = spend(&ch, TAC_ASSET, r1, [nfk(1), Z], [leaf(12), Z], [0, 0, 1_000_000], Dest::None, [0, 0], 7);
    let forced = vec![post(&g, &gi), post(&w, &wi)];
    let built = c.block_to(&[ci, di, ei, fi, hi, ki], &forced, T2, LEADER).unwrap();
    assert_eq!(built.taken, vec![false, true]);
    landed(c, T2, vec![], vec![], forced, built)
}

/// Block 3, after a week in which no block landed: it passes over the queue's first two entries unread, garbage and the spend alice
/// queued to take in her new ETH deposit (the deposit stays pending, hers to queue again or take back), and reads the third, a DAI
/// send paying the least fee, which it takes. It names no one for its tips.
fn block_three(c: &mut Chain) -> Landed {
    let ch = c.state.chain;
    let r2 = c.state.notes.root;
    let garbage = [Z.as_slice(), &ETH_ASSET, &[0u8], b"an entry no block should have to read"].concat();
    let paid = 1_000_000;
    let (d, di) = spend(&ch, ETH_ASSET, Z, [Z; 2], [leaf(23), Z], [buys(&c.state.pools[0], 0, paid), 0, 0], Dest::None, [paid, 0], 23);
    let fee = least(&c.state.pools[2], 2, MIN_FEE[2]);
    let (s, si) = spend(&ch, DAI_ASSET, r2, [nfk(17), Z], [leaf(24), Z], [0, 0, fee], Dest::None, [0, 0], 24);
    let alices = deposit_record(&ETH_ASSET, d.dep, &d.body, paid);
    let forced = vec![garbage, post(&d, &di), post(&s, &si)];
    let skipped: Vec<[u8; 32]> = forced[..2].iter().map(|p| payload_hash(p)).collect();
    let built = c.block_skipping(&skipped, &[], &forced[2..], T3, [0u8; 20]).unwrap();
    assert_eq!((built.taken.clone(), built.out.skipped), (vec![true], 2));
    landed(c, T3, vec![alices], vec![alices], forced, built)
}

/// Block 4: moves to successors. Two TAC moves of the block's own to NEXT, the second paying out less than its shares allow (the
/// rest stays with the holders), an ETH move to NEXT forced through the queue, and a DAI move of the block's own to OTHER. Each
/// pays the least fee, and the block names no one for tips.
fn block_four(c: &mut Chain) -> Landed {
    let ch = c.state.chain;
    let r = c.state.notes.root;
    let p = c.state.pools;
    let fee = |a: usize| least(&p[a], a, MIN_FEE[a]);
    let mv = |to: [u8; 20], n: u8| Dest::Move { to, note: canonical(&[b"there".as_slice(), &[n]].concat()) };
    let (_, ti) = spend(&ch, TAC_ASSET, r, [nfk(40), Z], [Z; 2], [0, 300_000_000, fee(1)], mv(NEXT, 1), [0, p[1].paid_out(1, 300_000_000)], 40);
    let (_, ui) = spend(&ch, TAC_ASSET, r, [nfk(41), Z], [leaf(41), Z], [0, 50_000_000, fee(1)], mv(NEXT, 2), [0, 40_000_000], 41);
    let (e, ei) = spend(&ch, ETH_ASSET, r, [nfk(42), Z], [Z; 2], [0, 5_000_000, fee(0)], mv(NEXT, 3), [0, p[0].paid_out(0, 5_000_000)], 42);
    let (_, di) = spend(&ch, DAI_ASSET, r, [nfk(43), Z], [Z; 2], [0, 1_000_000_000, fee(2)], mv(OTHER, 4), [0, p[2].paid_out(2, 1_000_000_000)], 43);
    let forced = vec![post(&e, &ei)];
    let built = c.block_to(&[ti, ui, di], &forced, T4, [0u8; 20]).unwrap();
    assert_eq!(built.taken, vec![true]);
    landed(c, T4, vec![], vec![], forced, built)
}

fn scenario() -> (Chain, Vec<Landed>) {
    let mut c = fixture_chain();
    let one = block_one(&mut c);
    let two = block_two(&mut c);
    let three = block_three(&mut c);
    c.caps = CAPS_FOUR;
    let four = block_four(&mut c);
    (c, vec![one, two, three, four])
}

fn after_one() -> Chain {
    let mut c = fixture_chain();
    block_one(&mut c);
    c
}

/// One more spend of the block's own on `c` must refuse the block, saying `why`.
fn refused(c: &Chain, own: SpendIn, why: &str) {
    match c.clone().block(&[own], &[], T2) {
        Err(e) => assert!(e.contains(why), "{e} (wanted: {why})"),
        Ok(_) => panic!("taken: {why}"),
    }
}

fn hex(b: &[u8]) -> String {
    let mut s = String::from("0x");
    for x in b {
        s.push_str(&format!("{x:02x}"));
    }
    s
}

// The pricing as the design states it, written out apart from the block program's, for the tests to hold it to: the rate before a
// block is (pool + VIRTUAL[a]) / (shares + VIRTUAL[a]) for asset a.

fn rate_of(p: &Pool, a: usize) -> (u128, u128) {
    (p.pool as u128 + VIRTUAL[a], p.shares as u128 + VIRTUAL[a])
}

/// The most shares `paid` units buy.
fn buys(p: &Pool, a: usize, paid: u64) -> u64 {
    let (pp, ss) = rate_of(p, a);
    (paid as u128 * ss / pp) as u64
}

/// The most units an exit of `shares` pays: their worth less 10 bps of it (rounded up), rounded down.
fn exit_pays(p: &Pool, a: usize, shares: u64) -> u64 {
    let (pp, ss) = rate_of(p, a);
    let worth = shares as u128 * pp;
    ((worth - (worth * 10).div_ceil(10_000)) / ss) as u64
}

/// The fewest shares worth `min` units.
fn least(p: &Pool, a: usize, min: u128) -> u64 {
    let (pp, ss) = rate_of(p, a);
    (min * ss).div_ceil(pp) as u64
}

/// What `fee` shares are worth above `min` units, less 10 bps of that (rounded up), rounded down: an exit of that value.
fn tip_of(p: &Pool, a: usize, fee: u64, min: u128) -> u64 {
    let (pp, ss) = rate_of(p, a);
    let above = fee as u128 * pp - min * ss;
    ((above - (above * 10).div_ceil(10_000)) / ss) as u64
}

/// Whether the rate from `before` to `after` did not fall: (P2 + V) / (S2 + V) >= (P1 + V) / (S1 + V).
fn no_lower(before: &Pool, after: &Pool, a: usize) -> bool {
    let ((p1, s1), (p2, s2)) = (rate_of(before, a), rate_of(after, a));
    p2 * s1 >= p1 * s2
}

#[test]
fn genesis_is_the_contracts() {
    let chain = chain_binding(CHAIN_ID, &LANDER);
    let empty = Sham::zeros()[TREE_DEPTH];
    // the landing contract's encoding of its genesis state
    let contracts = || {
        let mut b = empty.to_vec();
        b.extend(0u64.to_be_bytes());
        b.extend(vec![0u8; 32 * TREE_DEPTH]);
        b.extend(nf_genesis_root());
        b.extend(1u64.to_be_bytes());
        b.extend(vec![0u8; 32 * (RECENT - 1)]);
        b.extend(empty);
        b.extend(chain);
        b.extend(0u64.to_be_bytes());
        b.extend(Z);
        b.extend(vec![0u8; 16 * ASSETS]);
        b
    };
    // no cap is in the state (each block names the caps it takes deposits in under, word 17), so every deployment's genesis is this
    let s = State::genesis::<Sham>(chain);
    let b = contracts();
    assert_eq!(s.to_bytes(), b);
    assert_eq!(State::from_bytes(&b), Some(s.clone()));
    assert_eq!(s.digest(), sha256(&[b"tacit-v2-state", &b]));
    assert_eq!(hex(&nf_genesis_root()), "0xf17b0f821760732c27b2f8e967a3e18c976a57e176de5164378fdaf3e1796f0c", "the live chain's");
}

#[test]
fn notes_appended_in_parts_are_one_tree() {
    let leaves: Vec<[u8; 32]> = (1..=9).map(leaf).collect();
    let mut n = Notes::empty::<Sham>();
    n.append::<Sham>(&leaves[..5]).unwrap();
    n.append::<Sham>(&leaves[5..6]).unwrap();
    n.append::<Sham>(&leaves[6..]).unwrap();
    let mut level = leaves.clone();
    for d in 0..TREE_DEPTH {
        level = level.chunks(2).map(|p| Sham::node(&p[0], p.get(1).unwrap_or(&Sham::zeros()[d]))).collect();
    }
    assert_eq!((n.root, n.len), (level[0], 9));
}

#[test]
fn scenario_moves_every_pool_and_publishes_its_lists() {
    let (c, blocks) = scenario();
    let (one, two) = (&blocks[0].built, &blocks[1].built);
    assert_eq!(one.data.outputs.len(), 8);
    assert_eq!(one.data.nullifiers.len(), 5, "five deposits, each its own key");
    assert_eq!(one.data.deposits.len(), 5);
    assert!(one.data.deposits.windows(2).all(|w| w[0] < w[1]));
    assert!(one.data.exits.is_empty());
    assert_eq!(blocks[0].pools, [pool(50_000_000, 50_000_000), pool(1_200_000_000, 1_200_000_000), pool(10_000_000_000, 10_000_000_000), pool(30_000_000, 30_000_000)]);
    assert_eq!(one.out.queue_len, 4);
    assert!(!one.data.deposits.contains(&blocks[0].passed[0]), "the DAI deposit past the cap is not taken in");

    assert_eq!(two.data.outputs.len(), 9);
    assert_eq!(two.data.nullifiers.len(), 8);
    assert!(two.data.anchors.is_empty(), "the root before is recent");
    let mut exits = vec![
        exit_record(&TAC_ASSET, 99_900_000, &BOB),
        exit_record(&ETH_ASSET, 19_980_000, &CAROL),
        exit_record(&DAI_ASSET, 4_995_000_000, &BOB),
        exit_record(&WSTETH_ASSET, 9_990_000, &CAROL),
        // one tip record an asset that paid above its least: what its fees were worth above it less the exit fee on that (none in
        // wstETH)
        exit_record(&ETH_ASSET, 299_700, &LEADER),
        exit_record(&TAC_ASSET, 1_798_200, &LEADER),
        exit_record(&DAI_ASSET, 499_500, &LEADER),
    ];
    exits.sort();
    assert_eq!(two.data.exits, exits);
    // each pool lost its exits and tips; its shares lost the exits' and every fee's, so each rate rose from one for its holders
    let after_two = [pool(29_720_300, 29_698_000), pool(1_098_301_800, 1_096_200_000), pool(5_004_500_500, 4_995_500_000), pool(20_010_000, 19_999_000)];
    assert_eq!(blocks[1].pools, after_two);
    assert!(after_two.iter().all(|p| p.pool > p.shares));
    assert_eq!((two.out.pools, two.out.fee_to, two.out.skipped), (after_two, LEADER, 0));
    assert_eq!(two.out.queue_len, 6);
    assert_eq!(two.out.relation, Sham::ID);

    // the third passed over two entries and read one: the queue moved past all three, alice's ETH deposit was not taken in, and
    // the DAI send's least fee left the pool for its holders
    let three = &blocks[2].built;
    assert_eq!((three.out.skipped, three.out.queue_len, three.taken.clone()), (2, 9, vec![true]));
    assert!(three.data.deposits.is_empty() && three.data.exits.is_empty());
    assert!(!three.data.deposits.contains(&blocks[2].passed[0]));
    let fee = least(&after_two[2], 2, MIN_FEE[2]);
    let mut after_three = after_two;
    after_three[2].shares -= fee;
    assert_eq!((blocks[2].pools, three.out.fee_to), (after_three, [0u8; 20]));
    assert!(blocks[..3].iter().all(|b| b.built.out.caps == CAPS), "every block names the caps it took deposits in under");
    assert_eq!((blocks[3].built.out.caps, c.caps), (CAPS_FOUR, CAPS_FOUR), "and the caps in force when it was built");
    // the queue's hash chains every entry posted, taken, passed over or passed over unread
    let mut q = Z;
    for p in blocks.iter().flat_map(|b| &b.forced) {
        q = queue_step(&q, &payload_hash(p));
    }
    assert_eq!(c.state.queue_hash, q);
}

/// The fourth block's moves: each published only as its successor and its item, which binds the note there, the asset and the
/// amount; one total for each successor and asset, the sum of its moves; each pool lost its moves' amounts and its shares their
/// shares and fees, as exits would; and no exit record, so nothing says what one move was worth.
#[test]
fn scenario_moves_notes_to_successors() {
    let (c, blocks) = scenario();
    let (before, four) = (blocks[2].pools, &blocks[3].built);
    let note = |n: u8| canonical(&[b"there".as_slice(), &[n]].concat());
    let (tac, eth, dai) = (before[1].paid_out(1, 300_000_000), before[0].paid_out(0, 5_000_000), before[2].paid_out(2, 1_000_000_000));
    let mut moves = vec![
        migration_record(&NEXT, &TAC_ASSET, &note(1), tac),
        migration_record(&NEXT, &TAC_ASSET, &note(2), 40_000_000),
        migration_record(&NEXT, &ETH_ASSET, &note(3), eth),
        migration_record(&OTHER, &DAI_ASSET, &note(4), dai),
    ];
    moves.sort();
    assert_eq!(four.data.migrations, moves);
    assert_eq!(&moves[0][..20], &OTHER[..], "sorted by successor, then item");
    let mut totals = vec![migration_total(&NEXT, &ETH_ASSET, eth), migration_total(&NEXT, &TAC_ASSET, tac + 40_000_000), migration_total(&OTHER, &DAI_ASSET, dai)];
    totals.sort();
    assert_eq!(four.data.migration_totals, totals);
    assert!(four.data.exits.is_empty() && four.data.deposits.is_empty());
    assert_eq!(four.data.outputs.len(), 1, "the second TAC move kept change");
    assert_eq!((four.out.migrations_hash, four.out.migration_totals_hash), (list_hash(6, &moves), list_hash(7, &totals)));
    let fee = |a: usize| least(&before[a], a, MIN_FEE[a]);
    let mut after = before;
    after[1] = pool(before[1].pool - tac - 40_000_000, before[1].shares - 350_000_000 - 2 * fee(1));
    after[0] = pool(before[0].pool - eth, before[0].shares - 5_000_000 - fee(0));
    after[2] = pool(before[2].pool - dai, before[2].shares - 1_000_000_000 - fee(2));
    assert_eq!((c.state.pools, four.out.pools), (after, after));
    // no earlier block moved anything
    for b in &blocks[..3] {
        assert!(b.built.data.migrations.is_empty() && b.built.data.migration_totals.is_empty());
        assert_eq!((b.built.out.migrations_hash, b.built.out.migration_totals_hash), (list_hash::<[u8; 52]>(6, &[]), list_hash::<[u8; 96]>(7, &[])));
    }
}

/// A move is held to an exit's rules: a successor, a value and an amount its shares pay, all bound by the body, so whoever proves
/// the block can change neither where it goes nor the note it makes there.
#[test]
fn a_move_is_held_to_an_exits_rules() {
    let c = after_one();
    let ch = c.state.chain;
    let r = c.state.notes.root;
    let mv = Dest::Move { to: NEXT, note: [7u8; 32] };
    let tac = |vals: [u64; 3], dest: Dest, amounts: [u64; 2]| spend(&ch, TAC_ASSET, r, [nfk(60), Z], [Z; 2], vals, dest, amounts, 60).1;
    refused(&c, tac([0, 1_000_000, 1_000_000], Dest::Move { to: [0u8; 20], note: [7u8; 32] }, [0, 999_000]), "the exit's amount or address");
    refused(&c, tac([0, 0, 1_000_000], mv, [0, 0]), "the exit's amount or address");
    refused(&c, tac([0, 1_000_000, 1_000_000], mv, [0, 0]), "the exit's amount or address");
    refused(&c, tac([0, 1_000_000, 1_000_000], mv, [0, 1_000_000]), "more than its value allows");
    let good = tac([0, 1_000_000, 1_000_000], mv, [0, 999_000]);
    assert!(c.clone().block(&[good.clone()], &[], T2).is_ok());
    // the body binds the successor, the note and the amount: any of them changed, the body hash is not the spend's
    for d in [Dest::Move { to: OTHER, note: [7u8; 32] }, Dest::Move { to: NEXT, note: [8u8; 32] }, Dest::Address(NEXT)] {
        let mut changed = good.clone();
        changed.data.dest = d;
        refused(&c, changed, "the body is not this chain's");
    }
    let mut changed = good;
    changed.data.amounts = [0, 998_000];
    refused(&c, changed, "the body is not this chain's");
    // the destination's bytes read back as written, and nothing else does
    let b = mv.to_bytes();
    assert_eq!((b.len(), Dest::from_prefix(&b)), (53, Some((mv, 53))));
    assert_eq!(Dest::from_prefix(&b[..52]), None);
    assert_eq!(Dest::from_prefix(&[3u8; 60]), None);
}

/// The fixture `TacitBlocksV2Fixture.t.sol` lands on the contract: the scenario's four blocks as this program commits and publishes
/// them. Set TACIT_V2_WRITE_FIXTURE=1 to write it after a change; otherwise it must be what the program makes.
#[test]
fn fixture() {
    let (_, blocks) = scenario();
    let chain = chain_binding(CHAIN_ID, &LANDER);
    let mut j = format!(
        "{{\n  \"chainId\": {CHAIN_ID},\n  \"lander\": \"{}\",\n  \"relation\": \"{}\",\n  \"emptyRoot\": \"{}\",\n  \"nfGenesisRoot\": \"{}\",\n  \"caps\": [{}],\n  \"genesis\": \"{}\",\n  \"count\": {},\n  \"blocks\": [",
        hex(&LANDER),
        hex(&Sham::ID),
        hex(&Sham::zeros()[TREE_DEPTH]),
        hex(&nf_genesis_root()),
        CAPS.map(|c| c.to_string()).join(", "),
        hex(&State::genesis::<Sham>(chain).digest()),
        blocks.len()
    );
    for (i, b) in blocks.iter().enumerate() {
        let d = &b.built.data;
        let leaves: Vec<u8> = d.outputs.iter().flat_map(|o| o[..32].to_vec()).collect();
        let memos: Vec<u8> = d.outputs.iter().flat_map(|o| memo_of(&o[..32].try_into().unwrap())).collect();
        let forced: Vec<String> = b.forced.iter().map(|p| format!("\"{}\"", hex(p))).collect();
        let pools: Vec<String> = b.pools.iter().flat_map(|p| [p.pool.to_string(), p.shares.to_string()]).collect();
        let caps: Vec<String> = b.built.out.caps.iter().map(|c| c.to_string()).collect();
        j.push_str(&format!(
            "{}\n    {{\n      \"time\": {},\n      \"make\": \"{}\",\n      \"passed\": \"{}\",\n      \"forced\": [{}],\n      \"caps\": [{}],\n      \"skipped\": {},\n      \"publicValues\": \"{}\",\n      \"leaves\": \"{}\",\n      \"memos\": \"{}\",\n      \"nullifiers\": \"{}\",\n      \"anchors\": \"{}\",\n      \"deposits\": \"{}\",\n      \"exits\": \"{}\",\n      \"migrations\": \"{}\",\n      \"migrationTotals\": \"{}\",\n      \"state\": \"{}\",\n      \"noteRoot\": \"{}\",\n      \"pools\": [{}]\n    }}",
            if i == 0 { "" } else { "," },
            b.time,
            hex(&b.make.concat()),
            hex(&b.passed.concat()),
            forced.join(", "),
            caps.join(", "),
            b.built.out.skipped,
            hex(&b.built.out.encode()),
            hex(&leaves),
            hex(&memos),
            hex(&d.nullifiers.concat()),
            hex(&d.anchors.concat()),
            hex(&d.deposits.concat()),
            hex(&d.exits.concat()),
            hex(&d.migrations.concat()),
            hex(&d.migration_totals.concat()),
            hex(&b.state),
            hex(&b.root),
            pools.join(", ")
        ));
    }
    // the most shares a million units buy in each asset at the rate the last block leaves, by this pricing: the contract's
    // staleness check takes exactly these and refuses one share more, so its VIRTUAL is the program's
    let last = blocks.last().expect("the scenario lands blocks").pools;
    let most: Vec<String> = (0..ASSETS).map(|a| buys(&last[a], a, 1_000_000).to_string()).collect();
    j.push_str(&format!("\n  ],\n  \"buys\": [{}]\n}}\n", most.join(", ")));
    if std::env::var("TACIT_V2_WRITE_FIXTURE").as_deref() == Ok("1") {
        std::fs::write(FIXTURE, &j).unwrap();
    }
    assert_eq!(std::fs::read_to_string(FIXTURE).expect("the fixture (TACIT_V2_WRITE_FIXTURE=1 writes it)"), j, "the fixture is stale");
}

#[test]
fn refused_spends() {
    let c = after_one();
    let ch = c.state.chain;
    let r1 = c.state.notes.root;
    let tac = |nf: [[u8; 32]; 2], out: [[u8; 32]; 2], vals: [u64; 3], dest: Dest, amounts: [u64; 2]| spend(&ch, TAC_ASSET, r1, nf, out, vals, dest, amounts, 9).1;
    let eth = |nf: [[u8; 32]; 2], out: [[u8; 32]; 2], vals: [u64; 3], dest: Dest, amounts: [u64; 2]| spend(&ch, ETH_ASSET, r1, nf, out, vals, dest, amounts, 9).1;

    refused(&c, spend(&ch, TAC_ASSET, Z, [Z; 2], [leaf(20), Z], [0, 0, 0], Dest::None, [0, 0], 9).1, "no input and no deposit");
    refused(&c, spend(&ch, TAC_ASSET, r1, [Z; 2], [leaf(20), Z], [5, 0, 0], Dest::None, [5, 0], 9).1, "a spend of no notes names a root");
    refused(&c, spend(&ch, TAC_ASSET, Z, [nfk(1), Z], [leaf(20), Z], [0, 0, 1_000_000], Dest::None, [0, 0], 9).1, "names no root");
    refused(&c, tac([nfk(1), nfk(1)], [leaf(20), Z], [0, 0, 1_000_000], Dest::None, [0, 0]), "one key spent twice by one spend");
    // at a rate of one, 200,000 TAC shares and 1,000 ETH shares are worth those assets' least fees exactly; nothing less moves notes
    refused(&c, tac([nfk(1), Z], [leaf(20), Z], [0, 0, 199_999], Dest::None, [0, 0]), "less than the least fee");
    assert!(c.clone().block(&[tac([nfk(1), Z], [leaf(20), Z], [0, 0, 1_000_000], Dest::None, [0, 0])], &[], T2).is_ok());
    refused(&c, eth([nfk(4), Z], [leaf(20), Z], [0, 0, 0], Dest::None, [0, 0]), "less than the least fee");
    refused(&c, eth([nfk(4), Z], [leaf(20), Z], [0, 0, 999], Dest::None, [0, 0]), "less than the least fee");
    assert!(c.clone().block(&[eth([nfk(4), Z], [leaf(20), Z], [0, 0, 1_000], Dest::None, [0, 0])], &[], T2).is_ok());

    let mut wrong = tac([nfk(1), Z], [leaf(20), Z], [0, 0, 1_000_000], Dest::None, [0, 0]);
    wrong.data.salt[0] ^= 1;
    refused(&c, wrong, "the body is not this chain's");
    let mut memo = tac([nfk(1), Z], [leaf(20), Z], [0, 0, 1_000_000], Dest::None, [0, 0]);
    memo.data.memo_hashes[1] = [7; 32];
    let s = Spend { root: r1, body: Z, asset: TAC_ASSET, nf: [nfk(1), Z], out: [leaf(20), Z], dep: 0, exit: 0, fee: 1_000_000 };
    refused(&c, sham_spend(&ch, s, &memo.data).1, "a memo for an empty output");

    for (a, asset) in ALL.iter().enumerate() {
        // a deposit buys its shares at the rate (one unit a share here); paying more is the depositor's again (the landing credits it back)
        refused(&c, spend(&ch, *asset, Z, [Z; 2], [leaf(20), Z], [1_000, 0, 0], Dest::None, [999, 0], 9).1, "the deposit's amount");
        refused(&c, spend(&ch, *asset, Z, [Z; 2], [leaf(20), Z], [1_000, 0, 0], Dest::None, [0, 0], 9).1, "the deposit's amount");
        let (s, more) = spend(&ch, *asset, Z, [Z; 2], [leaf(20), Z], [1_000, 0, 0], Dest::None, [1_001, 0], 9);
        let mut d = c.clone();
        assert_eq!(d.block(&[more], &[], T2).unwrap().data.deposits, vec![deposit_record(asset, 1_000, &s.body, 1_001)]);
        // the pool takes in the shares' cost, 1_000 units here; the unit paid above it goes back to the depositor
        assert_eq!(d.state.pools[a], pool(c.state.pools[a].pool + 1_000, c.state.pools[a].shares + 1_000));
        // an exit pays out at most its shares' worth less 10 bps
        let exit = |paid: u64| spend(&ch, *asset, r1, [nfk(30), Z], [Z; 2], [0, 1_000_000, MIN_FEE[a] as u64], Dest::Address(BOB), [0, paid], 9).1;
        refused(&c, exit(999_001), "more than its value allows");
        assert!(c.clone().block(&[exit(999_000)], &[], T2).is_ok());
    }
    refused(&c, eth([nfk(4), Z], [Z; 2], [0, 1_000, 1_000], Dest::Address([0u8; 20]), [0, 999]), "the exit's amount or address");
    refused(&c, eth([nfk(4), Z], [Z; 2], [0, 1_000, 1_000], Dest::None, [0, 999]), "the exit's amount or address");
    refused(&c, eth([nfk(4), Z], [Z; 2], [0, 0, 1_000], Dest::Address(BOB), [0, 0]), "the exit's amount or address");
    refused(&c, eth([nfk(4), Z], [Z; 2], [0, 1, 1_000], Dest::Address(BOB), [0, 1]), "more than its value allows");

    // the proof and the public values: a nullifier word at or past KoalaBear's modulus, a leaf word likewise, a body hash with a top
    // bit set, an asset that is none of the chain's, a value word with a high byte set
    let mut bad = tac([nfk(1), Z], [leaf(20), Z], [0, 0, 1_000_000], Dest::None, [0, 0]);
    bad.proof[0] ^= 1;
    refused(&c, bad, "the proof does not verify");
    for (word, byte) in [(3usize, 0x7fu8), (5, 0x80), (1, 0x40), (2, 0), (2, 5), (2, 1), (9, 1)] {
        let mut odd = tac([nfk(1), Z], [leaf(20), Z], [0, 0, 1_000_000], Dest::None, [0, 0]);
        match (word, byte) {
            (2, 1) => odd.publics[2][0] = 1,
            (2, n) => odd.publics[2] = asset_word(n),
            _ => {
                odd.publics[word][0] = byte;
                odd.publics[word][1] = 0xff;
            }
        }
        refused(&c, odd, "not the relation's");
    }
}

/// Deposits, sends and exits in every asset, within one block and across blocks: each asset's pool moves by its own spends alone,
/// at its own rate.
#[test]
fn every_asset_moves_alone_within_a_block_and_across_blocks() {
    let mut c = Chain::new(chain_binding(CHAIN_ID, &LANDER));
    let ch = c.state.chain;
    let sizes = [40_000_000u64, 2_000_000_000, 50_000_000_000, 70_000_000];
    let own: Vec<SpendIn> = (0..ASSETS).map(|a| spend(&ch, ALL[a], Z, [Z; 2], [leaf(60 + a as u8), Z], [sizes[a], 0, 0], Dest::None, [sizes[a], 0], 60 + a as u8).1).collect();
    c.block(&own, &[], T1).unwrap();
    assert_eq!(c.state.pools, sizes.map(|v| pool(v, v)));

    // a send paying the least fee and an exit of a quarter of the shares, in each asset: each rate rises by its own fees
    let r = c.state.notes.root;
    let mut own = vec![];
    let mut want = c.state.pools;
    for a in 0..ASSETS {
        let (q, min) = (sizes[a] / 4, MIN_FEE[a] as u64);
        let paid = exit_pays(&c.state.pools[a], a, q);
        assert_eq!(paid, q - q / 1_000, "at a rate of one, the shares less 10 bps");
        own.push(spend(&ch, ALL[a], r, [nfk(60 + a as u8), Z], [leaf(70 + a as u8), Z], [0, 0, min], Dest::None, [0, 0], 70 + a as u8).1);
        own.push(spend(&ch, ALL[a], r, [nfk(80 + a as u8), Z], [leaf(80 + a as u8), Z], [0, q, min], Dest::Address(BOB), [0, paid], 80 + a as u8).1);
        want[a] = pool(sizes[a] - paid, sizes[a] - q - 2 * min);
    }
    let built = c.clone().block_to(&own, &[], T2, LEADER).unwrap();
    assert_eq!(built.data.exits.len(), ASSETS, "the least fee leaves no tip");
    c.block(&own, &[], T2).unwrap();
    assert_eq!(c.state.pools, want);

    // at those raised rates, a DAI deposit and a wstETH exit move DAI's pool and wstETH's, and no other
    let before = c.state.pools;
    let r = c.state.notes.root;
    let bought = buys(&before[2], 2, 1_000_000_000);
    assert!(bought < 1_000_000_000, "a share is worth more than a unit");
    let deposit = |shares: u64| spend(&ch, DAI_ASSET, Z, [Z; 2], [leaf(90), Z], [shares, 0, 0], Dest::None, [1_000_000_000, 0], 90).1;
    refused(&c, deposit(bought + 1), "the deposit's amount");
    let (e, fee) = (5_000_000, least(&before[3], 3, MIN_FEE[3]));
    let out = exit_pays(&before[3], 3, e);
    let exit = |paid: u64| spend(&ch, WSTETH_ASSET, r, [nfk(91), Z], [Z; 2], [0, e, fee], Dest::Address(CAROL), [0, paid], 91).1;
    refused(&c, exit(out + 1), "more than its value allows");
    let built = c.block(&[deposit(bought), exit(out)], &[], T2 + 1).unwrap();
    assert_eq!(built.data.exits, vec![exit_record(&WSTETH_ASSET, out, &CAROL)]);
    assert_eq!(c.state.pools, [before[0], before[1], pool(before[2].pool + 1_000_000_000, before[2].shares + bought), pool(before[3].pool - out, before[3].shares - e - fee)]);
    assert!((0..ASSETS).all(|a| no_lower(&before[a], &c.state.pools[a], a)));
}

/// Tips: what each spend's fee is worth above the least, rounded down, summed into one exit record an asset to whom the block names;
/// a block that names no one leaves them in the pools, and the fee's shares end either way.
#[test]
fn tips_leave_each_pool_as_one_exit_to_whom_the_block_names() {
    let mut c = after_one();
    let ch = c.state.chain;
    let r1 = c.state.notes.root;
    // a rate of 3/2 in every asset (its VIRTUAL counted), so a fee of an odd number of shares is worth half a unit more than its tip
    c.state.pools = std::array::from_fn(|a| pool((300_000_000 - VIRTUAL[a]) as u64, (200_000_000 - VIRTUAL[a]) as u64));
    let mut own = vec![];
    let mut tips = [0u64; ASSETS];
    for a in 0..ASSETS {
        let fee = (least(&c.state.pools[a], a, MIN_FEE[a]) + 100) | 1;
        assert_eq!((3 * fee as u128 - 2 * MIN_FEE[a]) % 2, 1, "half a unit rounded off");
        tips[a] = 2 * tip_of(&c.state.pools[a], a, fee, MIN_FEE[a]);
        for k in 0..2 {
            let n = 40 + 2 * a as u8 + k;
            own.push(spend(&ch, ALL[a], r1, [nfk(n), Z], [leaf(n), Z], [0, 0, fee], Dest::None, [0, 0], n).1);
        }
    }
    let mut named = c.clone();
    let built = named.block_to(&own, &[], T2, LEADER).unwrap();
    let mut want: Vec<[u8; EXIT_LEN]> = (0..ASSETS).map(|a| exit_record(&ALL[a], tips[a], &LEADER)).collect();
    want.sort();
    assert_eq!(built.data.exits, want, "one record an asset, each spend's tip rounded down on its own");
    assert_eq!(&built.out.words()[12][4..24], &LEADER);
    let mut kept = c.clone();
    let k = kept.block(&own, &[], T2).unwrap();
    assert!(k.data.exits.is_empty());
    assert_eq!(&k.out.words()[12][4..24], &[0u8; 20]);
    for a in 0..ASSETS {
        assert_eq!(kept.state.pools[a].pool, named.state.pools[a].pool + tips[a], "kept in the pool");
        assert_eq!(kept.state.pools[a].shares, named.state.pools[a].shares);
        assert_eq!(named.state.pools[a].pool, (300_000_000 - VIRTUAL[a]) as u64 - tips[a]);
        assert!(no_lower(&c.state.pools[a], &named.state.pools[a], a) && no_lower(&c.state.pools[a], &kept.state.pools[a], a));
    }
    // at a rate of one, a block whose fees are all the least has no tips to pay
    let mut one = after_one();
    let least_only: Vec<SpendIn> = (0..ASSETS).map(|a| spend(&ch, ALL[a], r1, [nfk(50 + a as u8), Z], [leaf(50 + a as u8), Z], [0, 0, MIN_FEE[a] as u64], Dest::None, [0, 0], 50).1).collect();
    assert!(one.block_to(&least_only, &[], T2, LEADER).unwrap().data.exits.is_empty());
}

/// Each asset's least fee, at a rate other than one: the fewest shares worth it move the notes, one share fewer does not.
#[test]
fn each_assets_least_fee_holds_to_the_share() {
    let mut c = after_one();
    let ch = c.state.chain;
    let r1 = c.state.notes.root;
    c.state.pools = [pool(1_234_567_891, 987_654_321), pool(5_555_555_555, 4_444_444_444), pool(77_777_777_777, 66_666_666_666), pool(300_000_001, 199_999_999)];
    for a in 0..ASSETS {
        let p = c.state.pools[a];
        let fee = least(&p, a, MIN_FEE[a]);
        let (pp, ss) = rate_of(&p, a);
        assert!(fee as u128 * pp >= MIN_FEE[a] * ss && (fee as u128 - 1) * pp < MIN_FEE[a] * ss);
        let paying = |fee: u64| spend(&ch, ALL[a], r1, [nfk(70), Z], [leaf(70), Z], [0, 0, fee], Dest::None, [0, 0], 70).1;
        refused(&c, paying(fee - 1), "less than the least fee");
        let built = c.clone().block_to(&[paying(fee)], &[], T2, LEADER).unwrap();
        let tip = tip_of(&p, a, fee, MIN_FEE[a]);
        assert_eq!(built.data.exits, if tip == 0 { vec![] } else { vec![exit_record(&ALL[a], tip, &LEADER)] });
        assert_eq!(built.out.pools[a], pool(p.pool - tip, p.shares - fee));
    }
}

/// A spend of no notes, a deposit alone, has no least fee: whatever fee it pays is all tip.
#[test]
fn a_deposit_alone_pays_no_least_and_its_fee_is_all_tip() {
    let c = after_one();
    let ch = c.state.chain;
    for a in 0..ASSETS {
        let (s, si) = spend(&ch, ALL[a], Z, [Z; 2], [leaf(90 + a as u8), Z], [1_000_000, 0, 5], Dest::None, [1_000_000, 0], 90);
        let p = c.state.pools[a];
        let mut named = c.clone();
        let built = named.block_to(&[si.clone()], &[], T2, LEADER).unwrap();
        assert_eq!(built.data.deposits, vec![deposit_record(&ALL[a], 1_000_000, &s.body, 1_000_000)]);
        let tip = tip_of(&p, a, 5, 0);
        assert_eq!(tip, 4, "five shares at a rate of one, less the exit fee on them, rounded down");
        assert_eq!(built.data.exits, vec![exit_record(&ALL[a], tip, &LEADER)]);
        assert_eq!(named.state.pools[a], pool(p.pool + 1_000_000 - tip, p.shares + 1_000_000 - 5));
        let mut kept = c.clone();
        kept.block(&[si], &[], T2).unwrap();
        assert_eq!(kept.state.pools[a], pool(p.pool + 1_000_000, p.shares + 1_000_000 - 5));
    }
}

#[test]
fn no_note_spends_twice() {
    let c = after_one();
    let ch = c.state.chain;
    let r1 = c.state.notes.root;
    let one = |salt: u8| spend(&ch, TAC_ASSET, r1, [nfk(1), Z], [leaf(30 + salt), Z], [0, 0, 1_000_000], Dest::None, [0, 0], salt).1;
    assert!(c.clone().block(&[one(1), one(2)], &[], T2).unwrap_err().contains("one note spent twice"));
    let mut later = c.clone();
    later.block(&[one(1)], &[], T2).unwrap();
    // the tree refuses it, whatever witness the builder makes
    assert!(later.block(&[one(2)], &[], T2 + 1).unwrap_err().contains("nullifier already spent"));
    assert!(c.clone().block(&[], &[], T2).unwrap_err().contains("an empty block"));
}

#[test]
fn queued_spends() {
    let c = after_one();
    let ch = c.state.chain;
    let r1 = c.state.notes.root;
    let (s, si) = spend(&ch, TAC_ASSET, r1, [nfk(2), Z], [leaf(40), Z], [0, 0, 1_000_000], Dest::None, [0, 0], 11);
    let good = post(&s, &si);

    // taken from the queue alone, and passed over once its note is spent (the builder's answer shows it)
    let mut a = c.clone();
    assert_eq!(a.block(&[], &[good.clone()], T2).unwrap().taken, vec![true]);
    let ans = a.answers(&good);
    assert!(ans[0].is_some());
    assert_eq!(a.block(&[], &[good.clone()], T2 + 1).unwrap().taken, vec![false]);

    // a builder that says a note is spent when it is not refuses its own block
    let (_, k) = plan::<Sham>(&c.state, &c.caps, &[], &[], &[good.clone()], &[vec![None]]).unwrap();
    assert_eq!(k, vec![nfk(2)]);
    assert!(plan::<Sham>(&c.state, &c.caps, &[], &[], &[good.clone()], &[ans.clone()]).unwrap_err().contains("not in the tree"));
    // and answers for what is no spend, or the wrong number of them, refuse it too
    let junk = vec![1u8; 70];
    assert!(plan::<Sham>(&c.state, &c.caps, &[], &[], &[junk], &[vec![None]]).unwrap_err().contains("no spend"));
    assert!(plan::<Sham>(&c.state, &c.caps, &[], &[], &[good.clone()], &[vec![]]).unwrap_err().contains("0 answers for 1 notes"));

    // a bad proof, a header that does not say what the spend does, or a body that does not check out: passed over
    let mut bad_proof = si.clone();
    bad_proof.proof[3] ^= 1;
    let mut flags = good.clone();
    flags[64] |= 2;
    let (s2, mut si2) = spend(&ch, TAC_ASSET, r1, [nfk(3), Z], [leaf(41), Z], [0, 0, 1_000_000], Dest::None, [0, 0], 12);
    si2.data.salt[0] ^= 1;
    let built = c.clone().block(&[], &[post(&s, &bad_proof), flags, post(&s2, &si2)], T2).unwrap();
    assert_eq!(built.taken, vec![false, false, false]);
    assert_eq!(built.out.queue_len, c.state.queue_len + 3);

    // a deposit's header names the shares it buys, in every asset
    let (d, di) = spend(&ch, DAI_ASSET, Z, [Z; 2], [leaf(43), Z], [7_000, 0, 0], Dest::None, [7_000, 0], 14);
    let mut zero_shares = post(&d, &di);
    zero_shares[FORCED_HEADER..FORCED_HEADER + 8].copy_from_slice(&0u64.to_be_bytes());
    assert_eq!(c.clone().block(&[], &[zero_shares, post(&d, &di)], T2).unwrap().taken, vec![false, true]);

    // the block's own spend of the same note comes first
    let (_, own) = spend(&ch, TAC_ASSET, r1, [nfk(2), Z], [leaf(42), Z], [0, 0, 1_000_000], Dest::None, [0, 0], 13);
    assert_eq!(c.clone().block(&[own], &[good], T2).unwrap().taken, vec![false]);
}

#[test]
fn forced_payload_reads_back() {
    let c = after_one();
    let ch = c.state.chain;
    for asset in ALL {
        let (s, si) = spend(&ch, asset, Z, [Z; 2], [leaf(50), leaf(51)], [7_000, 0, 0], Dest::None, [7_001, 0], 14);
        let p = post(&s, &si);
        let (back, f) = forced_spend::<Sham>(&p).unwrap();
        assert_eq!(back, s);
        assert_eq!(f.data, si.data);
        assert_eq!(f.deposit, Some((7_000, 7_001, s.body)));
        assert_eq!(&p[f.proof.0..f.proof.1], &si.proof[..]);
    }
    let (s, si) = spend(&ch, TAC_ASSET, Z, [Z; 2], [leaf(50), leaf(51)], [7_000, 0, 0], Dest::None, [7_000, 0], 14);
    let p = post(&s, &si);
    // a proof length past the end, or bytes after the data, are no spend
    let mut long = p.clone();
    let at = FORCED_HEADER + FORCED_DEPOSIT + 32 * PUBLICS;
    long[at..at + 4].copy_from_slice(&u32::MAX.to_be_bytes());
    assert!(forced_parts(&long).is_none());
    let mut extra = p.clone();
    extra.push(0);
    assert!(forced_parts(&extra).is_none());
}

#[test]
fn old_anchors_are_listed() {
    let mut c = after_one();
    let ch = c.state.chain;
    let r1 = c.state.notes.root;
    let (_, d) = spend(&ch, ETH_ASSET, Z, [Z; 2], [leaf(61), Z], [10, 0, 0], Dest::None, [10, 0], 17);
    c.block(&[d], &[], T2).unwrap();
    // the root is neither the latest nor among the recent ones
    c.state.recent = [[9u8; 32]; RECENT];
    let (_, si) = spend(&ch, TAC_ASSET, r1, [nfk(1), Z], [leaf(60), Z], [0, 0, 1_000_000], Dest::None, [0, 0], 15);
    let built = c.block(&[si], &[], T2 + 1).unwrap();
    assert_eq!(built.data.anchors, vec![r1]);
}

/// A deposit spend (no inputs) of `shares` shares of `asset` paying `paid` units, posted to the queue as its depositor would.
fn forced_deposit(chain: &[u8; 32], asset: [u8; 32], shares: u64, paid: u64, salt: u8) -> Vec<u8> {
    let (s, si) = spend(chain, asset, Z, [Z; 2], [leaf(100 + salt), Z], [shares, 0, 0], Dest::None, [paid, 0], salt);
    post(&s, &si)
}

/// A queued deposit that would carry its asset's pool past u64 is passed over, so no entry can make a block fail (taking it would
/// refuse every block that reached it, and an overdue entry would make that permanent). Each asset is counted alone.
#[test]
fn an_entry_that_would_overflow_its_pool_is_passed_over() {
    for a in 0..ASSETS {
        let mut c = Chain::new(chain_binding(CHAIN_ID, &LANDER));
        let ch = c.state.chain;
        assert_eq!(c.block(&[], &[forced_deposit(&ch, ALL[a], 100_000_000, 100_000_000, 1)], T1).unwrap().taken, vec![true]);
        assert_eq!(c.state.pools[a].pool, 100_000_000);
        // u64::MAX shares: its proof and header are fine, its shares count is not (a deposit pays what its shares cost, so many units for one share is no poison: the rest goes back)
        let poison = forced_deposit(&ch, ALL[a], u64::MAX, u64::MAX, 2);
        let built = c.block(&[], &[poison.clone()], T2).unwrap();
        assert_eq!(built.taken, vec![false], "passed over");
        assert_eq!((c.state.pools[a].pool, c.state.queue_len), (100_000_000, 2), "the queue moves past it");
        // beside a spend of the builder's own as well
        let own = spend(&ch, ALL[a], Z, [Z; 2], [leaf(30), Z], [5, 0, 0], Dest::None, [5, 0], 9).1;
        assert_eq!(c.block(&[own], &[poison], T2 + 1).unwrap().taken, vec![false]);
        assert_eq!(c.state.pools[a].pool, 100_000_005);
    }
    // one asset's pool near the top keeps no other asset's deposits out
    let mut c = Chain::new(chain_binding(CHAIN_ID, &LANDER));
    let ch = c.state.chain;
    let top = u64::MAX - 1_000_000_000;
    let queue = [
        forced_deposit(&ch, ETH_ASSET, top, top, 3),
        forced_deposit(&ch, DAI_ASSET, top, top, 4),
        forced_deposit(&ch, ETH_ASSET, 2_000_000_000, 2_000_000_000, 5),
        forced_deposit(&ch, WSTETH_ASSET, 1, 1, 6),
    ];
    assert_eq!(c.block(&[], &queue, T1).unwrap().taken, vec![true, true, false, true]);
    assert_eq!(c.state.pools, [pool(top, top), pool(0, 0), pool(top, top), pool(1, 1)]);
}

/// Each asset's cap bounds its pool, counting what comes in to it in the block (exits aside): the block's own deposits up to the cap
/// are taken and one past it refuses the block; a queued deposit past it is passed over (on the contract it stays pending,
/// reclaimable) and one that fills the pool to it is taken; a queued spend that deposits nothing is never passed over for it, and
/// another asset's cap keeps nothing out. The caps are the block's to name, as the landing contract's governance sets them: lowered
/// below a pool, they keep deposits out and no exit in; raised, they let deposits in again.
#[test]
fn a_deposit_takes_its_pool_no_further_than_its_assets_cap() {
    const CAP: u64 = 10_000_000_000;
    let caps = [NO_CAP, NO_CAP, CAP, NO_CAP];
    let mut c = Chain::capped(chain_binding(CHAIN_ID, &LANDER), caps);
    let ch = c.state.chain;
    let dai = |shares: u64, paid: u64, n: u8| spend(&ch, DAI_ASSET, Z, [Z; 2], [leaf(n), Z], [shares, 0, 0], Dest::None, [paid, 0], n);
    let (_, a) = dai(6_000_000_000, 6_000_000_000, 1);
    let (_, over) = dai(4_000_000_001, 4_000_000_001, 2);
    let e = c.clone().block(&[a.clone(), over], &[], T1).unwrap_err();
    assert!(e.contains("spend 1: a deposit that takes its pool past the asset's cap"), "{e}");
    let (_, b) = dai(4_000_000_000, 4_000_000_000, 3);
    c.block(&[a, b], &[], T1).unwrap();
    assert_eq!(c.state.pools[2], pool(CAP, CAP), "filled to the cap");

    // at the cap: a queued exit is taken, a queued DAI deposit after it is passed over though the exit leaves room (what comes in is
    // what counts), an ETH deposit is taken
    let r = c.state.notes.root;
    let (s, si) = spend(&ch, DAI_ASSET, r, [nfk(1), Z], [leaf(4), Z], [0, 1_000_000_000, 2_000_000], Dest::Address(BOB), [0, 999_000_000], 4);
    let (d, di) = dai(1, 2, 5);
    let (e, ei) = spend(&ch, ETH_ASSET, Z, [Z; 2], [leaf(6), Z], [1_000, 0, 0], Dest::None, [1_000, 0], 6);
    let built = c.block(&[], &[post(&s, &si), post(&d, &di), post(&e, &ei)], T2).unwrap();
    assert_eq!(built.taken, vec![true, false, true]);
    assert_eq!(c.state.pools[2].pool, CAP - 999_000_000);

    // with room again: a queued deposit one unit past it is passed over, one that fills it exactly is taken, and then one more is not
    let room = CAP - c.state.pools[2].pool;
    let shares = |paid: u64| buys(&c.state.pools[2], 2, paid);
    let (o, oi) = dai(shares(room + 1), room + 1, 7);
    let (f, fi) = dai(shares(room), room, 8);
    let (m, mi) = dai(shares(2), 2, 9);
    let built = c.block(&[], &[post(&o, &oi), post(&f, &fi), post(&m, &mi)], T2 + 1).unwrap();
    assert_eq!(built.taken, vec![false, true, false]);
    assert_eq!(c.state.pools[2].pool, CAP);
    assert_eq!(built.data.deposits.len(), 1);
    assert_eq!(built.out.caps, caps, "the block names the caps it took deposits in under");

    // lowered below the pool: the block's own deposit refuses it and a queued one is passed over, while a queued exit is taken (no
    // cap keeps a note in)
    c.caps[2] = CAP / 2;
    let r = c.state.notes.root;
    let (x, xi) = spend(&ch, DAI_ASSET, r, [nfk(3), Z], [leaf(10), Z], [0, 1_000_000_000, 2_000_000], Dest::Address(BOB), [0, 999_000_000], 10);
    let two = buys(&c.state.pools[2], 2, 2);
    let (q, qi) = dai(two, 2, 11);
    let e = c.clone().block(&[dai(two, 2, 12).1], &[], T2 + 2).unwrap_err();
    assert!(e.contains("spend 0: a deposit that takes its pool past the asset's cap"), "{e}");
    let built = c.block(&[], &[post(&x, &xi), post(&q, &qi)], T2 + 2).unwrap();
    assert_eq!((built.taken, built.out.caps[2]), (vec![true, false], CAP / 2));
    assert_eq!(c.state.pools[2].pool, CAP - 999_000_000);
    // raised past it: deposits come in again, up to the new cap
    c.caps[2] = 2 * CAP;
    let room = 2 * CAP - c.state.pools[2].pool;
    let shares = |paid: u64| buys(&c.state.pools[2], 2, paid);
    let (o, oi) = dai(shares(room + 1), room + 1, 13);
    let (f, fi) = dai(shares(room), room, 14);
    let built = c.block(&[], &[post(&o, &oi), post(&f, &fi)], T2 + 3).unwrap();
    assert_eq!((built.taken, built.out.caps[2]), (vec![false, true], 2 * CAP));
    assert_eq!(c.state.pools[2].pool, 2 * CAP);
}

/// A fee whose worth is past what u128 holds refuses its spend rather than wrapping: here one share is worth about 2^64 units.
#[test]
fn a_fee_worth_past_the_counts_is_refused() {
    let mut c = after_one();
    let ch = c.state.chain;
    let r1 = c.state.notes.root;
    c.state.pools[0] = pool(u64::MAX, 0);
    let paying = |fee: u64| spend(&ch, ETH_ASSET, r1, [nfk(4), Z], [leaf(20), Z], [0, 0, fee], Dest::None, [0, 0], 9).1;
    refused(&c, paying(u64::MAX), "a fee worth more than the counts hold");
    refused(&c, paying(1 << 40), "a fee worth more than the counts hold");
}

/// The block program commits who its tips are paid to beside its time (word 12, after the count of entries passed over unread: none
/// here), from its input, and every asset's pool and shares (words 13 and 14).
#[test]
fn the_tip_recipient_and_every_pool_are_committed() {
    let c = after_one();
    let ch = c.state.chain;
    let r1 = c.state.notes.root;
    let own = spend(&ch, ETH_ASSET, r1, [nfk(4), Z], [leaf(20), Z], [0, 0, 1_007], Dest::None, [0, 0], 9).1;
    let (_, keys) = plan::<Sham>(&c.state, &c.caps, &[own.clone()], &[], &[], &[]).unwrap();
    let mut t = c.nfs.clone();
    let nfw: Vec<NfWitness> = keys.iter().map(|k| t.insert(k)).collect();
    let input = BlockIn { prev: c.state.clone(), own: vec![own], skipped: vec![], queued: vec![], members: vec![], nfw, time: T2, fee_to: BOB, caps: c.caps };
    let bytes = input.to_bytes();
    assert_eq!(BlockIn::from_bytes(&bytes).as_ref(), Some(&input));
    let words = run::<Sham>(&bytes).unwrap();
    assert_eq!(words.len(), 32 * BLOCK_WORDS);
    let w12 = &words[32 * 12..32 * 13];
    assert_eq!((&w12[..4], &w12[4..24], &w12[24..]), (&[0u8; 4][..], &BOB[..], &T2.to_be_bytes()[..]));
    // ETH's pool and shares, TAC's, DAI's, wstETH's: ETH paid its tip out (seven units above the least, less the exit fee on them),
    // the others did not move
    let u = |at: usize| u64::from_be_bytes(words[at..at + 8].try_into().unwrap());
    let p = c.state.pools;
    let mut want = p;
    assert_eq!(tip_of(&p[0], 0, 1_007, MIN_FEE[0]), 6);
    want[0] = pool(p[0].pool - 6, p[0].shares - 1_007);
    for a in 0..ASSETS {
        assert_eq!(pool(u(32 * 13 + 16 * a), u(32 * 13 + 16 * a + 8)), want[a]);
    }
}

/// The state, the block program's input and the words it commits each read back from their bytes, and nothing else does.
#[test]
fn state_input_and_words_read_back() {
    let (c, blocks) = scenario();
    let mut s = c.state.clone();
    s.pools = core::array::from_fn(|a| pool(0x0101_0101_0101_0101 * (2 * a as u64 + 1), 0x0101_0101_0101_0101 * (2 * a as u64 + 2)));
    let b = s.to_bytes();
    assert_eq!(b.len(), STATE_LEN);
    assert_eq!(State::from_bytes(&b), Some(s.clone()));
    // the pools close the state, in asset order
    for a in 0..ASSETS {
        let at = STATE_LEN - 16 * (ASSETS - a);
        assert_eq!((&b[at..at + 8], &b[at + 8..at + 16]), (&s.pools[a].pool.to_be_bytes()[..], &s.pools[a].shares.to_be_bytes()[..]));
    }
    assert!(State::from_bytes(&b[1..]).is_none() && State::from_bytes(&[b.as_slice(), &[0]].concat()).is_none());

    for l in &blocks {
        let words = l.built.out.words();
        assert_eq!(BlockOut::decode(&l.built.out.encode()).as_ref(), Some(&l.built.out));
        assert_eq!((words[13], words[14]), (pools_word(&l.pools[0], &l.pools[1]), pools_word(&l.pools[2], &l.pools[3])));
    }
    let e = blocks[1].built.out.encode();
    assert!(BlockOut::decode(&e[1..]).is_none());
    let mut odd = e.clone();
    odd[32 * 10] = 1; // a queue position past u64
    assert!(BlockOut::decode(&odd).is_none());
    // word 12's first four bytes are the count of entries passed over unread, any u32
    for k in [1u32, 0x0100_0000, u32::MAX] {
        let mut out = blocks[1].built.out.clone();
        out.skipped = k;
        let w = out.encode();
        assert_eq!(&w[32 * 12..32 * 12 + 4], &k.to_be_bytes());
        assert_eq!(BlockOut::decode(&w), Some(out));
    }

    // an input naming whom to pay, passing over an entry, with a queued entry after it and an answer that its note is spent
    let mut a = after_one();
    let (q, qi) = spend(&a.state.chain, TAC_ASSET, a.state.notes.root, [nfk(2), Z], [leaf(40), Z], [0, 0, 1_000_000], Dest::None, [0, 0], 11);
    let posted = post(&q, &qi);
    a.block(&[], &[posted.clone()], T2).unwrap();
    let input = BlockIn { prev: a.state.clone(), own: vec![], skipped: vec![[7u8; 32]], queued: vec![posted.clone()], members: vec![a.answers(&posted)], nfw: vec![], time: T2 + 1, fee_to: LEADER, caps: [1, 2, 3, NO_CAP] };
    assert!(input.members[0][0].is_some());
    let bytes = input.to_bytes();
    assert_eq!(BlockIn::from_bytes(&bytes), Some(input.clone()));
    let out = run::<Sham>(&bytes).map(|w| BlockOut::decode(&w).unwrap()).unwrap();
    assert_eq!((out.fee_to, out.skipped, out.queue_len), (LEADER, 1, a.state.queue_len + 2));
    assert!(BlockIn::from_bytes(&bytes[..bytes.len() - 1]).is_none() && BlockIn::from_bytes(&[bytes.as_slice(), &[0]].concat()).is_none());
}

/// A small fixed-seed generator (xorshift64), so the randomized test below is the same on every run.
struct Rng(u64);

impl Rng {
    fn next(&mut self) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0
    }

    /// A value below `n`.
    fn below(&mut self, n: u64) -> u64 {
        self.next() % n.max(1)
    }

    /// An amount from 1 up to 10^digits, spread evenly over its number of digits.
    fn amount(&mut self, digits: u64) -> u64 {
        let d = 1 + self.below(digits) as u32;
        1 + self.below(10u64.pow(d))
    }
}


/// Many random blocks (a fixed seed): deposits, sends and exits in every asset, some forced through the queue, tips paid or kept;
/// then blocks that exit, whole, every note that can pay the least fee and an exit, until none is left that can. After every block,
/// in every asset: the pool is never below the shares, the rate never falls, the shares are the notes', the pool is what came in
/// less what went out, the block paid out no more than the pool held and took in, and the tips left as one record to whom the block
/// named.
#[test]
fn random_blocks_keep_every_pool_whole() {
    struct Held {
        asset: usize,
        shares: u64,
        nf: [u8; 32],
    }
    const BLOCKS: usize = 300;
    let mut rng = Rng(0x2545_f491_4f6c_dd1d);
    let mut c = Chain::new(chain_binding(CHAIN_ID, &LANDER));
    let ch = c.state.chain;
    let mut held: Vec<Held> = vec![];
    let (mut came_in, mut went_out) = ([0u128; ASSETS], [0u128; ASSETS]);
    let mut n = 0u64;
    let mut fresh = |tag: &[u8]| -> [u8; 32] {
        n += 1;
        canonical(&[tag, &n.to_be_bytes()].concat())
    };
    let (mut tips_paid, mut drained) = (0, 0);
    for b in 0.. {
        let drain = b >= BLOCKS;
        let prev = c.state.pools;
        let root = c.state.notes.root;
        let fee_to = if rng.below(2) == 0 { LEADER } else { [0u8; 20] };
        let mut spends: Vec<(Spend, SpendIn)> = vec![];
        let mut tips = [0u64; ASSETS];
        let mut made: Vec<Held> = vec![];
        let mut used = vec![false; held.len()];
        if drain {
            // every note that can pay the least fee and an exit leaves whole, eight a block
            for (i, h) in held.iter().enumerate() {
                let (p, min) = (&prev[h.asset], MIN_FEE[h.asset]);
                let fee = least(p, h.asset, min);
                if spends.len() == 8 || h.shares <= fee || exit_pays(p, h.asset, h.shares - fee) == 0 {
                    continue;
                }
                let exit = h.shares - fee;
                spends.push(spend_salted(&ch, ALL[h.asset], root, [h.nf, Z], [Z; 2], [0, exit, fee], Dest::Address(BOB), [0, exit_pays(p, h.asset, exit)], fresh(b"salt")));
                used[i] = true;
                tips[h.asset] += tip_of(p, h.asset, fee, min);
            }
            if spends.is_empty() {
                break;
            }
            drained += spends.len();
        }
        for _ in 0..if drain { 0 } else { 1 + rng.below(6) } {
            let a = rng.below(ASSETS as u64) as usize;
            let p = &prev[a];
            // up to two of the asset's notes not yet spent in this block
            let mine: Vec<usize> = (0..held.len()).filter(|&i| held[i].asset == a && !used[i]).collect();
            let k = (rng.below(3) as usize).min(mine.len());
            let mut picked: Vec<usize> = vec![];
            while picked.len() < k {
                let i = mine[rng.below(mine.len() as u64) as usize];
                if !picked.contains(&i) {
                    picked.push(i);
                }
            }
            // a deposit: always for a spend of no notes, sometimes beside notes; it buys at most what its amount covers
            let (mut dep, mut paid_in) = (0, 0);
            if k == 0 || rng.below(4) == 0 {
                let paid = rng.amount(13);
                let most = buys(p, a, paid);
                let shares = most - rng.below(most / 4 + 1);
                if shares > 0 {
                    (dep, paid_in) = (shares, paid);
                }
            }
            if k == 0 && dep == 0 {
                continue;
            }
            let total = picked.iter().map(|&i| held[i].shares).sum::<u64>() + dep;
            let min = if k == 0 { 0 } else { MIN_FEE[a] };
            let floor = least(p, a, min);
            if total < floor {
                continue;
            }
            let fee = floor + if rng.below(2) == 0 { 0 } else { rng.below((total - floor) / 8 + 1) };
            // an exit, sometimes, of part or all of what is left: at most what its shares are worth less the exit fee
            let (mut exit, mut paid_out) = (0, 0);
            if total > fee && rng.below(3) == 0 {
                let e = if rng.below(3) == 0 { total - fee } else { 1 + rng.below(total - fee) };
                let most = exit_pays(p, a, e);
                if most > 0 {
                    (exit, paid_out) = (e, most - rng.below(most / 50 + 1));
                }
            }
            let rest = total - fee - exit;
            let split = rng.below(rest + 1);
            let mut out = [Z; 2];
            for (j, v) in [split, rest - split].into_iter().enumerate() {
                if v > 0 {
                    out[j] = fresh(b"leaf");
                    made.push(Held { asset: a, shares: v, nf: fresh(b"nf") });
                }
            }
            let nf = core::array::from_fn(|j| picked.get(j).map_or(Z, |&i| held[i].nf));
            let dest = if exit > 0 { Dest::Address(if rng.below(2) == 0 { BOB } else { CAROL }) } else { Dest::None };
            spends.push(spend_salted(&ch, ALL[a], if k == 0 { Z } else { root }, nf, out, [dep, exit, fee], dest, [paid_in, paid_out], fresh(b"salt")));
            for &i in &picked {
                used[i] = true;
            }
            tips[a] += tip_of(p, a, fee, min);
        }
        if spends.is_empty() {
            continue;
        }
        // about one in four goes through the queue
        let (mut own, mut queued) = (vec![], vec![]);
        for (s, si) in spends {
            if rng.below(4) == 0 {
                queued.push(post(&s, &si));
            } else {
                own.push(si);
            }
        }
        let built = c.block_to(&own, &queued, T1 + 100 * b as u64, fee_to).unwrap_or_else(|e| panic!("block {b}: {e}"));
        assert!(built.taken.iter().all(|t| *t), "block {b}: every queued spend is taken");
        let mut kept = vec![];
        for (h, u) in held.into_iter().zip(&used) {
            if !u {
                kept.push(h);
            }
        }
        held = kept;
        held.extend(made);
        // what crossed the chain's edge, as the contract sees it: the published deposit and exit records
        let (mut ins, mut outs, mut tipped) = ([0u128; ASSETS], [0u128; ASSETS], [vec![], vec![], vec![], vec![]]);
        for d in &built.data.deposits {
            let a = asset_index(d[..32].try_into().unwrap()).unwrap();
            // (the pool takes in the shares' cost at the rate before the block; the rest of the amount paid goes back to the depositor)
            ins[a] += prev[a].cost(a, u64::from_be_bytes(d[56..64].try_into().unwrap())).unwrap() as u128;
        }
        for x in &built.data.exits {
            let a = asset_index(x[..32].try_into().unwrap()).unwrap();
            let amount = u64::from_be_bytes(x[56..64].try_into().unwrap());
            outs[a] += amount as u128;
            if x[76..] == LEADER {
                tipped[a].push(amount);
            }
        }
        for a in 0..ASSETS {
            let want = if fee_to != [0u8; 20] && tips[a] > 0 { vec![tips[a]] } else { vec![] };
            assert_eq!(tipped[a], want, "block {b}, asset {a}: one tip record, each spend's tip rounded down");
            tips_paid += tipped[a].len();
            came_in[a] += ins[a];
            went_out[a] += outs[a];
            let (before, after) = (prev[a], c.state.pools[a]);
            assert!(after.pool >= after.shares, "block {b}, asset {a}: a share is worth at least a unit");
            assert!(no_lower(&before, &after, a), "block {b}, asset {a}: the rate fell");
            assert!(outs[a] <= before.pool as u128 + ins[a], "block {b}, asset {a}: paid out more than the pool held");
            assert_eq!(after.pool as u128, came_in[a] - went_out[a], "block {b}, asset {a}: the pool is what came in less what went out");
            assert_eq!(after.shares, held.iter().filter(|h| h.asset == a).map(|h| h.shares).sum::<u64>(), "block {b}, asset {a}: the notes' shares");
        }
    }
    assert!(tips_paid > 0 && drained > 0 && came_in.iter().all(|v| *v > 0) && went_out.iter().all(|v| *v > 0), "every path was taken");
    // what is left is notes too small to pay the least fee and an exit, and the pools hold at least what those are worth
    for a in 0..ASSETS {
        let p = &c.state.pools[a];
        let fee = least(p, a, MIN_FEE[a]);
        assert!(held.iter().filter(|h| h.asset == a).all(|h| h.shares <= fee || exit_pays(p, h.asset, h.shares - fee) == 0));
        assert!(p.pool >= p.shares);
    }
}

/// A chain after one block of deposits in every asset, and the notes it made: per asset, (shares, nullifier) of two notes.
fn chain_with_notes() -> (Chain, Vec<[(u64, [u8; 32]); 2]>) {
    let mut c = Chain::new(chain_binding(CHAIN_ID, &LANDER));
    let ch = c.state.chain;
    let mut own = vec![];
    let mut notes = vec![];
    for a in 0..ASSETS {
        let v = 1_000_000_000u64;
        let (n0, n1) = (100 + 2 * a as u8, 101 + 2 * a as u8);
        own.push(spend(&ch, ALL[a], Z, [Z; 2], [leaf(n0), leaf(n1)], [2 * v, 0, 0], Dest::None, [2 * v, 0], n0).1);
        notes.push([(v, nfk(n0)), (v, nfk(n1))]);
    }
    c.block(&own, &[], T1).unwrap();
    (c, notes)
}

/// A queued spend that takes a deposit in and names that deposit's own key as its note's is passed over, as one naming a note twice
/// is: else every block that reaches it fails ("one note spent twice"), and once it is overdue the chain stops. It needs a relation
/// that lets the spender choose a nullifier (a Poseidon2 preimage of a SHA-256 output under the real one), so this is defence in
/// depth. From the test suite's `liveness.rs`.
#[test]
fn a_queued_spend_naming_its_own_deposits_key_is_passed_over() {
    let (mut c, notes) = chain_with_notes();
    let ch = c.state.chain;
    let r1 = c.state.notes.root;
    // a body whose deposit key is a canonical digest, so it can stand as a nullifier
    let mut salt = 0u64;
    let (s, si) = loop {
        salt += 1;
        let d = SpendData { memo_hashes: [memo_hash(&memo_of(&leaf(9))), Z], dest: Dest::None, amounts: [5_000, 0], salt: canonical(&salt.to_be_bytes()) };
        let s = Spend { root: r1, body: Z, asset: ETH_ASSET, nf: [Z; 2], out: [leaf(9), Z], dep: 5_000, exit: 0, fee: 1_000 };
        let body = body_hash(&body_bytes(&ch, &s, &d));
        let key = deposit_nullifier(&body);
        if Sham::canonical(&key) {
            let (s, si) = sham_spend(&ch, Spend { nf: [key, Z], ..s }, &d);
            assert_eq!(s.body, body, "the body does not bind the nullifiers");
            break (s, si);
        }
    };
    assert_eq!(s.spent_keys(), vec![s.nf[0], s.nf[0]], "its two keys are one");
    let p = post(&s, &si);
    let own = spend(&ch, TAC_ASSET, r1, [notes[1][0].1, Z], [leaf(10), Z], [0, 0, 1_000_000], Dest::None, [0, 0], 10).1;
    let (len, before) = (c.state.queue_len, c.state.pools);
    let built = c.block_to(&[own], &[p], T2, LEADER).unwrap_or_else(|e| panic!("the block fails: {e}"));
    assert_eq!(built.taken, vec![false], "passed over");
    assert_eq!(c.state.queue_len, len + 1, "the queue moves past it");
    assert!((0..ASSETS).all(|a| no_lower(&before[a], &c.state.pools[a], a)));
}

/// Exodus: the record below a value that never entered shows it absent against the root, and nothing shows a value that entered
/// absent (not its own record, not the record below it, which points at it, not a record past it).
#[test]
fn an_absent_nullifier_is_shown_absent_and_a_spent_one_never_is() {
    use crate::nf_tree::{nf_absent, NfLow};
    let mut t = NfTree::default();
    let genesis = t.root();
    // before any spend the head record (0, 0) shows every value absent
    let v = canonical(b"first");
    let w = t.absent(&v).unwrap();
    assert_eq!((w.value, w.next, w.index), (Z, Z, 0));
    assert!(nf_absent(&genesis, 1, &v, &w));
    let spent: Vec<[u8; 32]> = (0u8..40).map(|i| canonical(&[b"spent".as_slice(), &[i]].concat())).collect();
    for s in &spent {
        t.insert(s);
    }
    let (root, size) = (t.root(), t.records.len() as u64);
    for i in 0u8..40 {
        let v = canonical(&[b"never".as_slice(), &[i]].concat());
        let w = t.absent(&v).unwrap();
        assert!(nf_absent(&root, size, &v, &w), "absent {i}");
        // the same witness at another index, against another root or with the record changed, shows nothing
        assert!(!nf_absent(&root, size, &v, &NfLow { index: w.index ^ 1, ..w.clone() }));
        assert!(!nf_absent(&genesis, size, &v, &w));
        assert!(!nf_absent(&root, size, &v, &NfLow { next: Z, ..w.clone() }) || w.next == Z);
        assert!(!nf_absent(&root, w.index, &v, &w), "an index past the record count");
    }
    for s in &spent {
        assert!(t.absent(s).is_none());
        let m = t.member(s).unwrap();
        let own = NfLow { value: *s, next: m.next, index: m.index, path: m.path };
        assert!(!nf_absent(&root, size, s, &own), "a value's own record");
        let (&below, &bi) = t.by_value.range(..*s).next_back().unwrap();
        let low = NfLow { value: below, next: t.records[bi as usize].1, index: bi, path: t.path(bi) };
        assert_eq!(low.next, *s, "the record below a value points at it");
        assert!(!nf_absent(&root, size, s, &low), "the record below it");
    }
    assert!(t.absent(&Z).is_none() && !nf_absent(&root, size, &Z, &t.absent(&canonical(b"x")).unwrap()));
}
