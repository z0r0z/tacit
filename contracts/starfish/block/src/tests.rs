use super::*;
use crate::testing::*;

const CHAIN_ID: u64 = 31337;
/// Where the fixture's landing contract is deployed (`TacitBlocksV2Fixture.t.sol`).
const LANDER: [u8; 20] = addr(0x7ac17b10c5);
const BOB: [u8; 20] = addr(0xb0b);
const CAROL: [u8; 20] = addr(0xca401);
const SUCC: [u8; 20] = addr(0x5ecc);
const T1: u64 = 1_800_000_000;
const T2: u64 = T1 + 1_000;
const Z: [u8; 32] = [0u8; 32];
const FIXTURE: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../test/fixtures/tacit-blocks-v2.json");

const fn addr(n: u64) -> [u8; 20] {
    let b = n.to_be_bytes();
    [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7]]
}

fn leaf(n: u8) -> [u8; 32] {
    fit(sha256(&[b"leaf", &[n]]))
}

fn nfk(n: u8) -> [u8; 32] {
    fit(sha256(&[b"nf", &[n]]))
}

fn memo_of(l: &[u8; 32]) -> Vec<u8> {
    l.repeat(MEMO_LEN / 32)
}

#[allow(clippy::too_many_arguments)]
fn spend(chain: &[u8; 32], asset: [u8; 32], root: [u8; 32], nf: [[u8; 32]; 3], out: [[u8; 32]; 3], vals: [u64; 3], dest: Dest, amounts: [u64; 2], salt: u8) -> (Spend, SpendIn) {
    let s = Spend { root, body: Z, asset, nf, out, dep: vals[0], exit: vals[1], fee: vals[2] };
    let d = SpendData { memo_hashes: out.map(|o| if o == Z { Z } else { memo_hash(&memo_of(&o)) }), dest, amounts, salt: [salt; 32] };
    sham_spend(chain, s, &d)
}

fn post(s: &Spend, si: &SpendIn) -> Vec<u8> {
    let m = s.out.map(|o| if o == Z { vec![0u8; MEMO_LEN] } else { memo_of(&o) });
    forced_payload(s, &si.proof, [&m[0], &m[1], &m[2]], &si.data)
}

/// A landed block of the scenario: its time, the deposits made for it, what was queued for it, and what it did.
struct Landed {
    time: u64,
    make: Vec<[u8; DEPOSIT_LEN]>,
    forced: Vec<Vec<u8>>,
    built: Built,
    state: [u8; 32],
    root: [u8; 32],
    pool: u64,
    shares: u64,
}

fn landed(c: &Chain, time: u64, make: Vec<[u8; DEPOSIT_LEN]>, forced: Vec<Vec<u8>>, built: Built) -> Landed {
    Landed { time, make, forced, built, state: c.state.digest(), root: c.state.notes.root, pool: c.state.pool, shares: c.state.shares }
}

/// Block 1: two TAC deposits of the block's own, an ETH deposit its depositor forces through the queue, and junk in the queue.
fn block_one(c: &mut Chain) -> Landed {
    let ch = c.state.chain;
    let (a, ai) = spend(&ch, TAC_ASSET, Z, [Z; 3], [leaf(1), leaf(2), leaf(3)], [1_000_000_000, 0, 0], Dest::None, [1_000_000_000, 0], 1);
    let (a2, a2i) = spend(&ch, TAC_ASSET, Z, [Z; 3], [leaf(10), Z, Z], [200_000_000, 0, 0], Dest::None, [200_000_000, 0], 6);
    let (b, bi) = spend(&ch, ETH_ASSET, Z, [Z; 3], [leaf(4), leaf(5), Z], [50_000_000, 0, 0], Dest::None, [50_000_000, 0], 2);
    let junk = [Z.as_slice(), &ETH_ASSET, &[0u8]].concat();
    let make = vec![
        deposit_record(&TAC_ASSET, a.dep, &a.body, 1_000_000_000),
        deposit_record(&TAC_ASSET, a2.dep, &a2.body, 200_000_000),
        deposit_record(&ETH_ASSET, 0, &b.body, 50_000_000),
    ];
    let forced = vec![post(&b, &bi), junk];
    let built = c.block(&[ai, a2i], &forced, T1).unwrap();
    assert_eq!(built.taken, vec![true, false]);
    landed(c, T1, make, forced, built)
}

/// Block 2: a TAC exit, an ETH exit and an ETH move to a successor (each paying its fee from a TAC note), a TAC move, and a queued
/// spend of a note the block's own spends first (passed over).
fn block_two(c: &mut Chain) -> Landed {
    let ch = c.state.chain;
    let r1 = c.state.notes.root;
    let (_, ci) = spend(&ch, TAC_ASSET, r1, [nfk(1), Z, Z], [leaf(6), Z, Z], [0, 100_000_000, 1_000_000], Dest::Address(BOB), [0, 99_900_000], 3);
    let (_, di) = spend(&ch, ETH_ASSET, r1, [nfk(4), Z, nfk(2)], [leaf(7), Z, leaf(8)], [0, 20_000_000, 1_000_000], Dest::Address(CAROL), [0, 20_000_000], 4);
    let (_, ei) = spend(&ch, ETH_ASSET, r1, [nfk(5), Z, nfk(3)], [Z, Z, leaf(9)], [0, 30_000_000, 2_000_000], Dest::Migrate { to: SUCC, note: [0x42; 32] }, [0, 30_000_000], 5);
    let (_, fi) = spend(&ch, TAC_ASSET, r1, [nfk(10), Z, Z], [leaf(11), Z, Z], [0, 50_000_000, 1_000_000], Dest::Migrate { to: SUCC, note: [0x43; 32] }, [0, 49_950_000], 8);
    let (g, gi) = spend(&ch, TAC_ASSET, r1, [nfk(1), Z, Z], [leaf(12), Z, Z], [0, 0, 1_000_000], Dest::None, [0, 0], 7);
    let forced = vec![post(&g, &gi)];
    let built = c.block(&[ci, di, ei, fi], &forced, T2).unwrap();
    assert_eq!(built.taken, vec![false]);
    landed(c, T2, vec![], forced, built)
}

fn scenario() -> (Chain, Vec<Landed>) {
    let mut c = Chain::new(chain_binding(CHAIN_ID, &LANDER));
    let one = block_one(&mut c);
    let two = block_two(&mut c);
    (c, vec![one, two])
}

fn after_one() -> Chain {
    let mut c = Chain::new(chain_binding(CHAIN_ID, &LANDER));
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

#[test]
fn asset_ids() {
    assert_eq!(TAC_ASSET, fit(sha256(&[b"tacit-v2-asset", b"TAC"])));
    assert_eq!(ETH_ASSET, asset_of(&[0u8; 20]));
}

#[test]
fn genesis_is_the_contracts() {
    let chain = chain_binding(CHAIN_ID, &LANDER);
    let s = State::genesis::<Sham>(chain);
    let empty = Sham::zeros()[TREE_DEPTH];
    // the landing contract's encoding of its genesis state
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
    b.extend(0u64.to_be_bytes());
    b.extend(0u64.to_be_bytes());
    assert_eq!(s.to_bytes(), b);
    assert_eq!(State::from_bytes(&b), Some(s.clone()));
    assert_eq!(s.digest(), sha256(&[b"tacit-v2-state", &b]));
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
fn scenario_moves_the_pool_and_publishes_its_lists() {
    let (c, blocks) = scenario();
    let (one, two) = (&blocks[0].built, &blocks[1].built);
    assert_eq!(one.data.outputs.len(), 6);
    assert_eq!(one.data.nullifiers.len(), 3, "three deposits, each its own key");
    assert_eq!(one.data.deposits.len(), 3);
    assert!(one.data.deposits.windows(2).all(|w| w[0] < w[1]));
    assert_eq!((blocks[0].pool, blocks[0].shares), (1_200_000_000, 1_200_000_000));
    assert_eq!(one.out.queue_len, 2);

    assert_eq!(two.data.outputs.len(), 5);
    assert_eq!(two.data.nullifiers.len(), 6);
    assert!(two.data.anchors.is_empty(), "the root before is recent");
    assert_eq!(two.data.exits, {
        let mut e = vec![exit_record(&TAC_ASSET, 99_900_000, &BOB), exit_record(&ETH_ASSET, 20_000_000, &CAROL)];
        e.sort();
        e
    });
    // one total per successor and asset, ETH's id below TAC's
    let totals: Vec<[u8; MIGRATION_TOTAL_LEN]> = vec![
        [address_word(&SUCC), ETH_ASSET, word(30_000_000)].concat().try_into().unwrap(),
        [address_word(&SUCC), TAC_ASSET, word(49_950_000)].concat().try_into().unwrap(),
    ];
    assert_eq!(two.data.migration_totals, totals);
    // TAC left by the exit and the move less their fees; the shares ended include every spend's fee
    assert_eq!(c.state.pool, 1_200_000_000 - 99_900_000 - 49_950_000);
    assert_eq!(c.state.shares, 1_200_000_000 - 101_000_000 - 1_000_000 - 2_000_000 - 51_000_000);
    assert!(c.state.pool > c.state.shares, "the fees raised the rate from one");
    assert_eq!(two.out.queue_len, 3);
    assert_eq!(two.out.words()[12], Z);
    assert_eq!(two.out.words()[13], Z);
    assert_eq!(two.out.relation, Sham::ID);
    // the queue's hash chains every entry posted, taken or not
    let mut q = Z;
    for p in blocks.iter().flat_map(|b| &b.forced) {
        q = queue_step(&q, &payload_hash(p));
    }
    assert_eq!(c.state.queue_hash, q);
}

/// The fixture `TacitBlocksV2Fixture.t.sol` lands on the contract: the scenario's two blocks as this program commits and publishes
/// them. Set TACIT_V2_WRITE_FIXTURE=1 to write it after a change; otherwise it must be what the program makes.
#[test]
fn fixture() {
    let (_, blocks) = scenario();
    let chain = chain_binding(CHAIN_ID, &LANDER);
    let mut j = format!(
        "{{\n  \"chainId\": {CHAIN_ID},\n  \"lander\": \"{}\",\n  \"relation\": \"{}\",\n  \"emptyRoot\": \"{}\",\n  \"nfGenesisRoot\": \"{}\",\n  \"genesis\": \"{}\",\n  \"tacAsset\": \"{}\",\n  \"ethAsset\": \"{}\",\n  \"count\": {},\n  \"blocks\": [",
        hex(&LANDER),
        hex(&Sham::ID),
        hex(&Sham::zeros()[TREE_DEPTH]),
        hex(&nf_genesis_root()),
        hex(&State::genesis::<Sham>(chain).digest()),
        hex(&TAC_ASSET),
        hex(&ETH_ASSET),
        blocks.len()
    );
    for (i, b) in blocks.iter().enumerate() {
        let d = &b.built.data;
        let leaves: Vec<u8> = d.outputs.iter().flat_map(|o| o[..32].to_vec()).collect();
        let memos: Vec<u8> = d.outputs.iter().flat_map(|o| memo_of(&o[..32].try_into().unwrap())).collect();
        let forced: Vec<String> = b.forced.iter().map(|p| format!("\"{}\"", hex(p))).collect();
        j.push_str(&format!(
            "{}\n    {{\n      \"time\": {},\n      \"make\": \"{}\",\n      \"forced\": [{}],\n      \"publicValues\": \"{}\",\n      \"leaves\": \"{}\",\n      \"memos\": \"{}\",\n      \"nullifiers\": \"{}\",\n      \"anchors\": \"{}\",\n      \"deposits\": \"{}\",\n      \"exits\": \"{}\",\n      \"migrations\": \"{}\",\n      \"migrationTotals\": \"{}\",\n      \"state\": \"{}\",\n      \"noteRoot\": \"{}\",\n      \"pool\": {},\n      \"shares\": {}\n    }}",
            if i == 0 { "" } else { "," },
            b.time,
            hex(&b.make.concat()),
            forced.join(", "),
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
            b.pool,
            b.shares
        ));
    }
    j.push_str("\n  ]\n}\n");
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
    let tac = |nf: [[u8; 32]; 3], out: [[u8; 32]; 3], vals: [u64; 3], dest: Dest, amounts: [u64; 2]| spend(&ch, TAC_ASSET, r1, nf, out, vals, dest, amounts, 9).1;
    let eth = |nf: [[u8; 32]; 3], out: [[u8; 32]; 3], vals: [u64; 3], dest: Dest, amounts: [u64; 2]| spend(&ch, ETH_ASSET, r1, nf, out, vals, dest, amounts, 9).1;

    refused(&c, spend(&ch, TAC_ASSET, Z, [Z; 3], [leaf(20), Z, Z], [0, 0, 0], Dest::None, [0, 0], 9).1, "no input and no deposit");
    refused(&c, spend(&ch, TAC_ASSET, r1, [Z; 3], [leaf(20), Z, Z], [5, 0, 0], Dest::None, [5, 0], 9).1, "a spend of no notes names a root");
    refused(&c, spend(&ch, TAC_ASSET, Z, [nfk(1), Z, Z], [leaf(20), Z, Z], [0, 0, 1_000_000], Dest::None, [0, 0], 9).1, "names no root");
    refused(&c, tac([nfk(1), nfk(1), Z], [leaf(20), Z, Z], [0, 0, 1_000_000], Dest::None, [0, 0]), "one note in two input slots");
    refused(&c, tac([nfk(1), Z, Z], [leaf(20), Z, Z], [0, 0, 199_999], Dest::None, [0, 0]), "less than the least fee");
    // at a rate of one, 200,000 shares are worth the least fee exactly
    assert!(c.clone().block(&[tac([nfk(1), Z, Z], [leaf(20), Z, Z], [0, 0, 200_000], Dest::None, [0, 0])], &[], T2).is_ok());

    let mut wrong = tac([nfk(1), Z, Z], [leaf(20), Z, Z], [0, 0, 1_000_000], Dest::None, [0, 0]);
    wrong.data.salt[0] ^= 1;
    refused(&c, wrong, "the body is not this chain's");
    let mut memo = tac([nfk(1), Z, Z], [leaf(20), Z, Z], [0, 0, 1_000_000], Dest::None, [0, 0]);
    memo.data.memo_hashes[1] = [7; 32];
    // a memo for an empty output also changes the body, so build the spend with it
    let s = Spend { root: r1, body: Z, asset: TAC_ASSET, nf: [nfk(1), Z, Z], out: [leaf(20), Z, Z], dep: 0, exit: 0, fee: 1_000_000 };
    refused(&c, sham_spend(&ch, s, &memo.data).1, "a memo for an empty output");

    // deposits: TAC buys shares at the rate (one unit a share here), any other asset its value
    refused(&c, spend(&ch, TAC_ASSET, Z, [Z; 3], [leaf(20), Z, Z], [1_000, 0, 0], Dest::None, [999, 0], 9).1, "the deposit's amount");
    refused(&c, spend(&ch, ETH_ASSET, Z, [Z; 3], [leaf(20), Z, Z], [1_000, 0, 0], Dest::None, [1_001, 0], 9).1, "the deposit's amount");
    refused(&c, spend(&ch, ETH_ASSET, Z, [Z; 3], [leaf(20), Z, Z], [1_000, 0, 0], Dest::None, [0, 0], 9).1, "the deposit's amount");

    // exits: TAC pays out its worth less 10 bps, any other asset its value
    let tac_exit = |paid: u64| tac([nfk(1), Z, Z], [Z; 3], [0, 100_000_000, 1_000_000], Dest::Address(BOB), [0, paid]);
    refused(&c, tac_exit(99_900_001), "more than its value allows");
    assert!(c.clone().block(&[tac_exit(99_900_000)], &[], T2).is_ok());
    refused(&c, eth([nfk(4), Z, nfk(2)], [Z; 3], [0, 1_000, 1_000_000], Dest::Address(BOB), [0, 999]), "more than its value allows");
    refused(&c, eth([nfk(4), Z, nfk(2)], [Z; 3], [0, 1_000, 1_000_000], Dest::Address([0u8; 20]), [0, 1_000]), "no address and no successor");
    refused(&c, eth([nfk(4), Z, nfk(2)], [Z; 3], [0, 1_000, 1_000_000], Dest::None, [0, 1_000]), "no address and no successor");
    refused(&c, eth([nfk(4), Z, nfk(2)], [Z; 3], [0, 1_000, 1_000_000], Dest::Migrate { to: [0u8; 20], note: [1; 32] }, [0, 1_000]), "no address and no successor");
    refused(&c, eth([nfk(4), Z, nfk(2)], [Z; 3], [0, 0, 1_000_000], Dest::Address(BOB), [0, 0]), "the exit's amount or destination");

    // the proof and the public values
    let mut bad = tac([nfk(1), Z, Z], [leaf(20), Z, Z], [0, 0, 1_000_000], Dest::None, [0, 0]);
    bad.proof[0] ^= 1;
    refused(&c, bad, "the proof does not verify");
    let mut odd = tac([nfk(1), Z, Z], [leaf(20), Z, Z], [0, 0, 1_000_000], Dest::None, [0, 0]);
    odd.publics[3][0] = 1;
    refused(&c, odd, "not the relation's");
    let mut big = tac([nfk(1), Z, Z], [leaf(20), Z, Z], [0, 0, 1_000_000], Dest::None, [0, 0]);
    big.publics[11][0] = 1;
    refused(&c, big, "not the relation's");
}

#[test]
fn no_note_spends_twice() {
    let c = after_one();
    let ch = c.state.chain;
    let r1 = c.state.notes.root;
    let one = |salt: u8| spend(&ch, TAC_ASSET, r1, [nfk(1), Z, Z], [leaf(30 + salt), Z, Z], [0, 0, 1_000_000], Dest::None, [0, 0], salt).1;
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
    let (s, si) = spend(&ch, TAC_ASSET, r1, [nfk(2), Z, Z], [leaf(40), Z, Z], [0, 0, 1_000_000], Dest::None, [0, 0], 11);
    let good = post(&s, &si);

    // taken from the queue alone, and passed over once its note is spent (the builder's answer shows it)
    let mut a = c.clone();
    assert_eq!(a.block(&[], &[good.clone()], T2).unwrap().taken, vec![true]);
    let ans = a.answers(&good);
    assert!(ans[0].is_some());
    assert_eq!(a.block(&[], &[good.clone()], T2 + 1).unwrap().taken, vec![false]);

    // a builder that says a note is spent when it is not refuses its own block
    let (_, k) = plan::<Sham>(&c.state, &[], &[good.clone()], &[vec![None]]).unwrap();
    assert_eq!(k, vec![nfk(2)]);
    assert!(plan::<Sham>(&c.state, &[], &[good.clone()], &[ans.clone()]).unwrap_err().contains("not in the tree"));
    // and answers for what is no spend, or the wrong number of them, refuse it too
    let junk = vec![1u8; 70];
    assert!(plan::<Sham>(&c.state, &[], &[junk], &[vec![None]]).unwrap_err().contains("no spend"));
    assert!(plan::<Sham>(&c.state, &[], &[good.clone()], &[vec![]]).unwrap_err().contains("0 answers for 1 notes"));

    // a bad proof, a header that does not say what the spend does, or a body that does not check out: passed over
    let mut bad_proof = si.clone();
    bad_proof.proof[3] ^= 1;
    let mut flags = good.clone();
    flags[64] |= 2;
    let (s2, mut si2) = spend(&ch, TAC_ASSET, r1, [nfk(3), Z, Z], [leaf(41), Z, Z], [0, 0, 1_000_000], Dest::None, [0, 0], 12);
    si2.data.salt[0] ^= 1;
    let built = c.clone().block(&[], &[post(&s, &bad_proof), flags, post(&s2, &si2)], T2).unwrap();
    assert_eq!(built.taken, vec![false, false, false]);
    assert_eq!(built.out.queue_len, c.state.queue_len + 3);

    // the block's own spend of the same note comes first
    let (_, own) = spend(&ch, TAC_ASSET, r1, [nfk(2), Z, Z], [leaf(42), Z, Z], [0, 0, 1_000_000], Dest::None, [0, 0], 13);
    assert_eq!(c.clone().block(&[own], &[good], T2).unwrap().taken, vec![false]);
}

#[test]
fn forced_payload_reads_back() {
    let c = after_one();
    let ch = c.state.chain;
    let (s, si) = spend(&ch, TAC_ASSET, Z, [Z; 3], [leaf(50), leaf(51), Z], [7_000, 0, 0], Dest::None, [7_000, 0], 14);
    let p = post(&s, &si);
    let (back, f) = forced_spend::<Sham>(&p).unwrap();
    assert_eq!(back, s);
    assert_eq!(f.data, si.data);
    assert_eq!(f.deposit, Some((7_000, 7_000, s.body)));
    assert_eq!(&p[f.proof.0..f.proof.1], &si.proof[..]);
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
    let (_, d) = spend(&ch, ETH_ASSET, Z, [Z; 3], [leaf(61), Z, Z], [10, 0, 0], Dest::None, [10, 0], 17);
    c.block(&[d], &[], T2).unwrap();
    // the root is neither the latest nor among the recent ones
    c.state.recent = [[9u8; 32]; RECENT];
    let (_, si) = spend(&ch, TAC_ASSET, r1, [nfk(1), Z, Z], [leaf(60), Z, Z], [0, 0, 1_000_000], Dest::None, [0, 0], 15);
    let built = c.block(&[si], &[], T2 + 1).unwrap();
    assert_eq!(built.data.anchors, vec![r1]);
}

#[test]
fn blob_block() {
    let c = after_one();
    let ch = c.state.chain;
    let r1 = c.state.notes.root;
    let (_, si) = spend(&ch, TAC_ASSET, r1, [nfk(1), Z, Z], [leaf(70), leaf(71), Z], [0, 0, 1_000_000], Dest::None, [0, 0], 16);
    let own = [si];
    let (_, keys) = plan::<Sham>(&c.state, &own, &[], &[]).unwrap();
    let mut nfs = c.nfs.clone();
    let nfw: Vec<NfWitness> = keys.iter().map(|k| nfs.insert(k)).collect();
    let mut sorted = [leaf(70), leaf(71)];
    sorted.sort();
    let mut blobs = 1u32.to_be_bytes().to_vec();
    blobs.extend([0xc0u8; 48]);
    for l in &sorted {
        blobs.extend(memo_of(l));
    }
    let (_, out, data) = apply::<Sham>(&c.state, &own, &[], &[], &nfw, T2, &blobs).unwrap();
    let stream = blob::stream(&sorted.iter().map(|l| (*l, memo_of(l))).collect::<Vec<_>>(), &data.nullifiers);
    assert_eq!(out.blobs_hash, blob::claims(&stream, &[[0xc0u8; 48]]).unwrap().1);
    assert_eq!(blob::parse(&blob::unblob(&[blob::blob(&stream, 0)]), MEMO_LEN).unwrap().1, data.nullifiers);
    // a memo that is not the one its note commits refuses the block
    let last = blobs.len() - 1;
    blobs[last] ^= 1;
    assert!(apply::<Sham>(&c.state, &own, &[], &[], &nfw, T2, &blobs).unwrap_err().contains("not the one its note commits"));
}
