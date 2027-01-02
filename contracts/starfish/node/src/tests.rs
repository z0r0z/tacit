use super::*;
use crate::serve::{fee_for_tip, Leader};
use serde_json::{json, Value};
use tacit_block_v2::testing::{sham_spend, Chain, Sham};
use tacit_block_v2::{
    body_hash, chain_binding, deposit_record, forced_parts, forced_payload, payload_hash, Dest, Notes, Pool, Spend, SpendData, ASSETS, DAI_ASSET, ETH_ASSET, MIN_FEE, NO_CAP,
    TAC_ASSET, WSTETH_ASSET,
};

const CHAIN_ID: u64 = 31337;
const LANDER: [u8; 20] = [0x7a; 20];
/// Whom the test leader's blocks name for their tips.
const TIPS: [u8; 20] = [0x7e; 20];
const BOB: [u8; 20] = [0xb0; 20];
/// The refund address of the test's deposits.
const REFUND: [u8; 20] = [0xee; 20];
const UNCAPPED: [u64; ASSETS] = [NO_CAP; ASSETS];
const T1: u64 = 1_800_000_000;
const DAY: u64 = 86_400;
const Z: [u8; 32] = [0u8; 32];
const FIXTURE: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../test/fixtures/tacit-blocks-v2.json");

fn chain() -> [u8; 32] {
    chain_binding(CHAIN_ID, &LANDER)
}

fn hx(b: &[u8]) -> String {
    format!("0x{}", hex::encode(b))
}

fn hexb(v: &Value) -> Vec<u8> {
    hex::decode(v.as_str().expect("hex").trim_start_matches("0x")).expect("hex")
}

/// A digest the stand-in relation takes as canonical.
fn canonical(seed: &[u8]) -> [u8; 32] {
    body_hash(seed)
}

fn leaf(n: u32) -> [u8; 32] {
    canonical(&[b"leaf".as_slice(), &n.to_be_bytes()].concat())
}

fn nfk(n: u32) -> [u8; 32] {
    canonical(&[b"nf".as_slice(), &n.to_be_bytes()].concat())
}

fn memo_of(l: &[u8; 32]) -> Vec<u8> {
    l.repeat(MEMO_LEN / 32)
}

/// A spend under `Sham`, and the bytes `force` takes for it (a wallet's one form).
#[derive(Clone)]
struct Made {
    s: Spend,
    si: SpendIn,
    payload: Vec<u8>,
}

impl Made {
    fn id(&self) -> String {
        hex::encode(payload_hash(&self.payload))
    }

    fn record(&self) -> [u8; DEPOSIT_LEN] {
        deposit_record(&self.s.asset, self.s.dep, &self.s.body, self.si.data.amounts[0])
    }
}

#[allow(clippy::too_many_arguments)]
fn make(asset: [u8; 32], root: [u8; 32], nf: [[u8; 32]; 2], out: [[u8; 32]; 2], vals: [u64; 3], dest: Dest, amounts: [u64; 2], salt: u8) -> Made {
    let s = Spend { root, body: Z, asset, nf, out, dep: vals[0], exit: vals[1], fee: vals[2] };
    let d = SpendData { memo_hashes: out.map(|o| if o == Z { Z } else { memo_hash(&memo_of(&o)) }), dest, amounts, salt: [salt; 32] };
    let (s, si) = sham_spend(&chain(), s, &d);
    let m = s.out.map(|o| if o == Z { vec![0u8; MEMO_LEN] } else { memo_of(&o) });
    let payload = forced_payload(&s, &si.proof, [&m[0], &m[1]], &si.data);
    Made { s, si, payload }
}

/// A deposit of `units` for as many shares (the rate before any block is one), into note `n`.
fn deposit(asset: [u8; 32], n: u32, units: u64, salt: u8) -> Made {
    make(asset, Z, [Z; 2], [leaf(n), Z], [units, 0, 0], Dest::None, [units, 0], salt)
}

/// A transfer of note `spent` (under `root`) into note `n`, paying `fee` shares.
fn send(asset: [u8; 32], root: [u8; 32], spent: u32, n: u32, fee: u64, salt: u8) -> Made {
    make(asset, root, [nfk(spent), Z], [leaf(n), Z], [0, 0, fee], Dest::None, [0, 0], salt)
}

/// The memo of each output of a built block (every memo in these tests is its leaf repeated).
fn memos(data: &BlockData) -> Vec<Vec<u8>> {
    data.outputs.iter().map(|o| memo_of(&o[..32].try_into().unwrap())).collect()
}

fn root_of<R: Relation>(leaf: &[u8; 32], index: u64, path: &[[u8; 32]]) -> [u8; 32] {
    let mut cur = *leaf;
    for (d, s) in path.iter().enumerate() {
        cur = if (index >> d) & 1 == 1 { R::node(s, &cur) } else { R::node(&cur, s) };
    }
    cur
}

// ──────────────────── the chain from what it publishes ────────────────────

fn fixture() -> Value {
    serde_json::from_str(&std::fs::read_to_string(FIXTURE).expect("the block crate's fixture")).expect("json")
}

fn words32(b: &[u8]) -> Vec<[u8; 32]> {
    b.chunks(32).map(|c| c.try_into().unwrap()).collect()
}

fn published(b: &Value) -> Published {
    Published::from_lists(&hexb(&b["publicValues"]), &hexb(&b["leaves"]), &hexb(&b["memos"]), words32(&hexb(&b["nullifiers"])), words32(&hexb(&b["anchors"])), &hexb(&b["deposits"]), &hexb(&b["exits"]), &hexb(&b["migrations"]), &hexb(&b["migrationTotals"])).unwrap()
}

fn fixture_chain(fx: &Value) -> [u8; 32] {
    chain_binding(fx["chainId"].as_u64().unwrap(), &hexb(&fx["lander"]).try_into().unwrap())
}

/// The caps the fixture's contract was deployed with, in value units.
fn fixture_caps(fx: &Value) -> [u64; ASSETS] {
    core::array::from_fn(|a| fx["caps"][a].as_u64().unwrap())
}

fn pools_of(b: &Value) -> Vec<u64> {
    b["pools"].as_array().unwrap().iter().map(|v| v.as_u64().unwrap()).collect()
}

#[test]
fn a_node_replays_the_block_programs_fixture_from_what_it_published() {
    let fx = fixture();
    let mut node = Node::<Sham>::genesis_capped(fixture_chain(&fx), fixture_caps(&fx));
    assert_eq!(node.state.digest().to_vec(), hexb(&fx["genesis"]), "the node's genesis is the contract's");
    assert_eq!(Node::<Sham>::genesis(fixture_chain(&fx)).state.digest().to_vec(), hexb(&fx["genesis"]), "whatever its caps: no cap is in the state");
    assert_eq!(node.notes.root().to_vec(), hexb(&fx["emptyRoot"]));
    for (i, b) in fx["blocks"].as_array().unwrap().iter().enumerate() {
        node.land(&published(b)).unwrap_or_else(|e| panic!("block {}: {e}", i + 1));
        assert_eq!(node.state.digest().to_vec(), hexb(&b["state"]), "block {}: the state its proof committed", i + 1);
        assert_eq!(node.notes.root().to_vec(), hexb(&b["noteRoot"]));
        let caps: Vec<u64> = b["caps"].as_array().unwrap().iter().map(|c| c.as_u64().unwrap()).collect();
        assert_eq!(node.caps.to_vec(), caps, "block {}: the caps it named are the node's next", i + 1);
        assert_eq!(node.state.pools.iter().flat_map(|p| [p.pool, p.shares]).collect::<Vec<_>>(), pools_of(b));
        assert_eq!(node.nf.root(), node.state.nf_root);
    }
    assert_eq!(node.height(), 4, "the fixture's four blocks, the third passing over two queue entries unread, the fourth moving notes");
    let moved = &node.blocks[3];
    assert_eq!((moved.migrations.len(), moved.migration_totals.len()), (4, 3), "the fourth block's moves and successors' totals, kept");
    assert_eq!(moved.migrations.concat(), hexb(&fx["blocks"][3]["migrations"]));
    assert_eq!(node.memos.len() as u64, node.notes.len());
    let second = published(&fx["blocks"][1]);
    assert!(second.nullifiers.iter().all(|n| node.spent(n)), "every nullifier the chain took is in the tree");
}

/// A relation with `Sham`'s tree and digests under another id.
struct Other;

impl Relation for Other {
    const ID: [u8; 32] = [0x0e; 32];

    fn canonical(w: &[u8; 32]) -> bool {
        Sham::canonical(w)
    }

    fn node(a: &[u8; 32], b: &[u8; 32]) -> [u8; 32] {
        Sham::node(a, b)
    }

    fn zeros() -> &'static [[u8; 32]; TREE_DEPTH + 1] {
        Sham::zeros()
    }

    fn verify(_: &[[u8; 32]; tacit_block_v2::PUBLICS], _: &[u8]) -> bool {
        false
    }
}

#[test]
fn a_block_whose_lists_are_not_the_committed_ones_is_refused_and_changes_nothing() {
    let fx = fixture();
    let blocks = fx["blocks"].as_array().unwrap();
    let mut node = Node::<Sham>::genesis_capped(fixture_chain(&fx), fixture_caps(&fx));
    let good = published(&blocks[1]);
    assert!(node.clone().land(&good).unwrap_err().contains("not on top"), "the second block before the first");
    assert!(Node::<Other>::genesis_capped(fixture_chain(&fx), fixture_caps(&fx)).land(&published(&blocks[0])).unwrap_err().contains("another spend relation"));
    node.land(&published(&blocks[0])).unwrap();
    let before = (node.state.digest(), node.height(), node.notes.len(), node.memos.len(), node.nf.records.len());
    let mut cases: Vec<(Published, &str)> = vec![];
    let mut p = good.clone();
    p.memos[0][5] ^= 1;
    cases.push((p, "leaves and memos"));
    let mut p = good.clone();
    p.memos[1] = vec![0u8; MEMO_LEN];
    cases.push((p, "leaves and memos"));
    let mut p = good.clone();
    p.leaves[0][31] ^= 1;
    cases.push((p, "leaves and memos"));
    let mut p = good.clone();
    p.nullifiers.pop();
    cases.push((p, "nullifiers"));
    let mut p = good.clone();
    p.nullifiers.swap(0, 1);
    cases.push((p, "nullifiers"));
    let mut p = good.clone();
    p.exits[0][63] ^= 1;
    cases.push((p, "exits"));
    let mut p = good.clone();
    p.migrations.push([7u8; tacit_block_v2::MIGRATION_LEN]);
    cases.push((p, "moves"));
    let mut p = good.clone();
    p.migration_totals.push([7u8; tacit_block_v2::MIGRATION_TOTAL_LEN]);
    cases.push((p, "successors' totals"));
    let mut p = good.clone();
    p.deposits.push([1u8; DEPOSIT_LEN]);
    cases.push((p, "deposits"));
    let mut p = good.clone();
    p.anchors.push(node.state.notes.root);
    cases.push((p, "anchors"));
    let mut p = good.clone();
    p.memos.pop();
    cases.push((p, "a memo for every leaf"));
    // words whose lists hold but whose state after the replay does not reach
    for w in [1usize, 3, 13, 14] {
        let mut p = good.clone();
        p.words[w][20] ^= 1;
        cases.push((p, "do not lead to the state"));
    }
    let mut p = good.clone();
    p.words.pop();
    cases.push((p, "public words"));
    for (p, why) in cases {
        let e = node.land(&p).unwrap_err();
        assert!(e.contains(why), "{why}: {e}");
        assert_eq!((node.state.digest(), node.height(), node.notes.len(), node.memos.len(), node.nf.records.len()), before, "a refused block changes nothing");
    }
    node.land(&good).unwrap();
    assert_eq!(node.state.digest().to_vec(), hexb(&blocks[1]["state"]));
    assert!(node.land(&good).unwrap_err().contains("not on top"), "nor does one land twice");
}

#[test]
fn the_full_note_tree_is_the_frontiers_and_every_path_reaches_its_root() {
    let mut t = NoteTree::<Sham>::default();
    let mut f = Notes::empty::<Sham>();
    assert_eq!(t.root(), f.root);
    let mut n = 0u32;
    for k in [1usize, 1, 2, 3, 5, 8, 13, 1, 30, 64, 7, 2] {
        let leaves: Vec<[u8; 32]> = (0..k)
            .map(|_| {
                n += 1;
                leaf(n)
            })
            .collect();
        t.append(&leaves);
        f.append::<Sham>(&leaves).unwrap();
        assert_eq!(t.root(), f.root, "after {} leaves", t.len());
        for i in [0, t.len() / 3, t.len() / 2, t.len() - 1] {
            assert_eq!(root_of::<Sham>(&t.leaves()[i as usize], i, &t.path(i).unwrap()), t.root(), "leaf {i} of {}", t.len());
        }
    }
    assert!(t.path(t.len()).is_none());
}

#[test]
fn a_block_the_node_builds_is_the_block_programs_and_a_follower_replays_it() {
    let mut leader = Node::<Sham>::genesis(chain());
    let mut follower = Node::<Sham>::genesis(chain());
    let mut model = Chain::new(chain());
    // block 1: a deposit in every asset, one more forced through the queue, and junk in the queue
    let ds = [deposit(ETH_ASSET, 1, 50_000_000, 1), deposit(TAC_ASSET, 2, 1_000_000_000, 2), deposit(DAI_ASSET, 3, 10_000_000_000, 3), deposit(WSTETH_ASSET, 4, 30_000_000, 4)];
    let forced = deposit(ETH_ASSET, 5, 70_000_000, 5);
    let junk = [Z.as_slice(), &ETH_ASSET, &[0u8]].concat();
    let own: Vec<SpendIn> = ds.iter().map(|m| m.si.clone()).collect();
    let queued = vec![forced.payload.clone(), junk];
    let b = leader.build_checked(&own, &[], &queued, T1, TIPS).unwrap();
    assert_eq!(b.taken, vec![true, false]);
    let m = model.block_to(&own, &queued, T1, TIPS).unwrap();
    assert_eq!((&b.out, &b.data, &b.taken), (&m.out, &m.data, &m.taken), "the node builds what the block crate's own leader does");
    assert_eq!(BlockIn::from_bytes(&b.input.to_bytes()).as_ref(), Some(&b.input));
    let p = Published::from_block(&b.out, &b.data, memos(&b.data));
    leader.land(&p).unwrap();
    follower.land(&p).unwrap();
    assert_eq!(leader.state, b.next);
    assert_eq!(follower.state, model.state);
    assert_eq!(follower.nf.root(), model.nfs.root());

    // block 2, its tips paid to TIPS: an exit and a transfer in ETH (one tipping), a TAC transfer, and a queued spend of a note the
    // block's own spends first (passed over)
    let r1 = leader.state.notes.root;
    let eth = leader.state.pools[0];
    let exit = make(ETH_ASSET, r1, [nfk(1), Z], [leaf(6), Z], [0, 10_000_000, MIN_FEE[0] as u64], Dest::Address(BOB), [0, eth.paid_out(0, 10_000_000)], 6);
    let tipping = send(ETH_ASSET, r1, 2, 7, fee_for_tip(&eth, 0, 3_000, true).unwrap(), 7);
    let tac = send(TAC_ASSET, r1, 3, 8, MIN_FEE[1] as u64, 8);
    let again = send(TAC_ASSET, r1, 3, 9, MIN_FEE[1] as u64, 9);
    let own = vec![exit.si.clone(), tipping.si.clone(), tac.si.clone()];
    let queued = vec![again.payload.clone()];
    let b = leader.build_checked(&own, &[], &queued, T1 + 600, TIPS).unwrap();
    let m = model.block_to(&own, &queued, T1 + 600, TIPS).unwrap();
    assert_eq!((&b.out, &b.data, &b.taken), (&m.out, &m.data, &vec![false]));
    assert!(b.data.exits.contains(&tacit_block_v2::exit_record(&ETH_ASSET, 3_000, &TIPS)), "the tip is an exit to whom the block names");
    let p = Published::from_block(&b.out, &b.data, memos(&b.data));
    leader.land(&p).unwrap();
    follower.land(&p).unwrap();
    assert_eq!(follower.state.digest(), model.state.digest());
    assert_eq!(follower.state.queue_len, 3);
    // a spend of a note the chain has spent is no block's
    assert!(leader.build(&[send(TAC_ASSET, leader.state.notes.root, 3, 10, MIN_FEE[1] as u64, 10).si], &[], &[], T1 + 1200, TIPS).unwrap_err().contains("spent"));

    // block 3: the queue's next entry passed over unread, by its payload hash alone (`land` allows it once the chain is stuck), and the
    // deposit after it read and taken in
    let poison = vec![0xffu8; 100];
    let forced2 = deposit(DAI_ASSET, 11, 5_000_000_000, 11);
    let skipped = [tacit_block_v2::payload_hash(&poison)];
    let queued = vec![forced2.payload.clone()];
    let b = leader.build_checked(&[], &skipped, &queued, T1 + 1800, TIPS).unwrap();
    let m = model.block_skipping(&skipped, &[], &queued, T1 + 1800, TIPS).unwrap();
    assert_eq!((&b.out, &b.data, &b.taken), (&m.out, &m.data, &m.taken), "the node passes over what the block crate's own leader does");
    assert_eq!((b.out.skipped, &b.taken), (1, &vec![true]));
    assert!(!b.input.to_bytes().windows(poison.len()).any(|w| w == poison.as_slice()), "the entry passed over is not in the input");
    let p = Published::from_block(&b.out, &b.data, memos(&b.data));
    leader.land(&p).unwrap();
    follower.land(&p).unwrap();
    assert_eq!(follower.state.digest(), model.state.digest());
    assert_eq!(follower.state.queue_len, 5);
}

// ──────────────────── the mempool and the API ────────────────────

const CLIENT: Option<std::net::IpAddr> = Some(std::net::IpAddr::V4(std::net::Ipv4Addr::new(10, 0, 0, 7)));

fn admin(l: &mut Leader<Sham>, path: &str, body: Value) -> Result<Value, (u16, String)> {
    l.handle("POST", path, &body, T1, true, None)
}

fn get(l: &mut Leader<Sham>, path: &str) -> Value {
    l.handle("GET", path, &Value::Null, T1, false, CLIENT).unwrap_or_else(|e| panic!("{path}: {e:?}"))
}

/// The ids of the spends held: the leader's to read (admin), a client is told how many only.
fn held(l: &mut Leader<Sham>) -> Value {
    l.handle("GET", "/mempool", &Value::Null, T1, true, None).unwrap()["spends"].clone()
}

fn submit(l: &mut Leader<Sham>, m: &Made) -> Result<Value, String> {
    l.handle("POST", "/spend", &json!({ "payload": hx(&m.payload) }), T1, false, CLIENT).map_err(|(_, e)| e)
}

fn known(l: &mut Leader<Sham>, ds: &[&Made], reclaim_at: u64) {
    let deposits: Vec<Value> = ds.iter().map(|d| json!({ "record": hx(&d.record()), "refund": hx(&REFUND), "reclaimAt": reclaim_at })).collect();
    admin(l, "/deposited", json!({ "deposits": deposits })).unwrap();
}

/// Builds the next block and lands it as the contract would publish it.
fn build_and_land(l: &mut Leader<Sham>, body: Value) -> Value {
    let b = admin(l, "/build", body).unwrap();
    let input = BlockIn::from_bytes(&hexb(&b["input"])).expect("the program's input");
    assert_eq!(hx(&run::<Sham>(&input.to_bytes()).unwrap()), b["publicValues"], "the input runs to the block's words");
    admin(l, "/landed", json!({ "publicValues": b["publicValues"], "lists": b["lists"] })).unwrap();
    b
}

/// A leader whose chain holds one block of deposits: ETH, TAC, DAI and wstETH notes 1 to 4 (50, 10, 100 and 0.3 of each), at a rate of
/// one.
fn with_notes() -> (Leader<Sham>, [u8; 32]) {
    let mut l = Leader::<Sham>::with_mempool_file(chain(), UNCAPPED, None);
    let ds = [deposit(ETH_ASSET, 1, 5_000_000_000, 1), deposit(TAC_ASSET, 2, 1_000_000_000, 2), deposit(DAI_ASSET, 3, 10_000_000_000, 3), deposit(WSTETH_ASSET, 4, 30_000_000, 4)];
    for d in &ds {
        submit(&mut l, d).unwrap();
    }
    known(&mut l, &ds.iter().collect::<Vec<_>>(), T1 + 7 * DAY);
    let b = build_and_land(&mut l, json!({ "time": T1, "feeTo": hx(&TIPS) }));
    assert_eq!(b["includes"].as_array().unwrap().len(), 4);
    let root = l.node().state.notes.root;
    (l, root)
}

#[test]
fn a_deposit_is_built_only_once_its_deposit_is_known_and_cannot_be_reclaimed_before_the_landing() {
    let mut l = Leader::<Sham>::with_mempool_file(chain(), UNCAPPED, None);
    let d = deposit(ETH_ASSET, 1, 50_000_000, 1);
    assert_eq!(submit(&mut l, &d).unwrap()["status"], "queued");
    assert_eq!(get(&mut l, "/mempool")["ready"], 0, "its deposit is not known yet");
    assert!(admin(&mut l, "/build", json!({ "time": T1 })).unwrap_err().1.contains("an empty block"));
    known(&mut l, &[&d], T1 + 600);
    assert_eq!(get(&mut l, "/mempool")["ready"], 1);
    // the ids of the spends held are the leader's alone: a receipt is read by its id and says which keys and notes one spend carried
    assert!(get(&mut l, "/mempool").get("spends").is_none());
    assert_eq!(held(&mut l), json!([d.id()]));
    // a block that may land after the deposit can be reclaimed does not take it in
    assert!(admin(&mut l, "/build", json!({ "time": T1, "safeUntil": T1 + 900 })).unwrap_err().1.contains("an empty block"));
    let b = admin(&mut l, "/build", json!({ "time": T1, "safeUntil": T1 + 300 })).unwrap();
    assert_eq!(b["includes"], json!([d.id()]));
    assert_eq!(b["lists"]["deposits"], json!(hx(&d.record())));
    // once it may be reclaimed, the spend leaves the mempool with why
    assert!(admin(&mut l, "/build", json!({ "time": T1 + 600 })).is_err());
    let r = get(&mut l, &format!("/receipt/{}", d.id()));
    assert_eq!(r["status"], "refused");
    assert!(r["error"].as_str().unwrap().contains("may be reclaimed"));

    // a deposit Ethereum no longer holds: the spends that take it in are refused, with the leader's reason
    let d2 = deposit(TAC_ASSET, 2, 200_000_000, 2);
    submit(&mut l, &d2).unwrap();
    known(&mut l, &[&d2], T1 + 7 * DAY);
    let r = admin(&mut l, "/undeposited", json!({ "deposits": [{ "record": hx(&d2.record()), "refund": hx(&REFUND) }], "reason": "its deposit was reclaimed" })).unwrap();
    assert_eq!(r["refused"], 1);
    assert_eq!(get(&mut l, &format!("/receipt/{}", d2.id()))["error"], "its deposit was reclaimed");
    assert_eq!(get(&mut l, "/deposits")["deposits"], json!([]));
    assert_eq!(submit(&mut l, &d2).unwrap_err(), "its deposit was reclaimed", "a resend is answered from the receipt");

    // a deposit never seen on Ethereum is given up on in time
    let d3 = deposit(DAI_ASSET, 3, 900_000_000, 3);
    submit(&mut l, &d3).unwrap();
    l.handle("POST", "/build", &json!({ "time": T1 + 3_600 }), T1 + 3_600, true, None).unwrap_err();
    assert!(get(&mut l, &format!("/receipt/{}", d3.id()))["error"].as_str().unwrap().contains("not made on Ethereum in time"));
}

#[test]
fn spends_no_block_could_take_are_refused_with_their_reason() {
    let (mut l, r1) = with_notes();
    let eth = l.node().state.pools[0];
    let refused = |l: &mut Leader<Sham>, m: &Made, why: &str, for_good: bool| {
        let e = submit(l, m).unwrap_err();
        assert!(e.contains(why), "{why}: {e}");
        let r = l.handle("GET", &format!("/receipt/{}", m.id()), &Value::Null, T1, false, CLIENT);
        assert_eq!(r.is_ok(), for_good, "{why}: a receipt only for what is refused for good");
    };
    assert!(submit(&mut l, &Made { payload: vec![0], ..deposit(ETH_ASSET, 9, 1, 9) }).unwrap_err().contains("not a spend's bytes"));
    let mut bad = send(ETH_ASSET, r1, 1, 20, 1_000, 20);
    let at = forced_parts(&bad.payload).unwrap().proof.0;
    bad.payload[at] ^= 1;
    refused(&mut l, &bad, "does not verify", true);
    refused(&mut l, &send(ETH_ASSET, leaf(99), 1, 21, 1_000, 21), "a note root no block ended at", true);
    refused(&mut l, &send(ETH_ASSET, r1, 1, 22, 999, 22), "less than the least fee", false);
    let greedy = make(ETH_ASSET, r1, [nfk(1), Z], [leaf(23), Z], [0, 10_000_000, 1_000], Dest::Address(BOB), [0, eth.paid_out(0, 10_000_000) + 1], 23);
    refused(&mut l, &greedy, "more than its value allows", false);
    refused(&mut l, &make(TAC_ASSET, r1, [nfk(2), nfk(2)], [leaf(24), Z], [0, 0, 1_000_000], Dest::None, [0, 0], 24), "one key spent twice by one spend", false);
    // a note a waiting spend spends, and one the chain has spent
    let first = send(ETH_ASSET, r1, 1, 25, 1_000, 25);
    assert_eq!(submit(&mut l, &first).unwrap()["status"], "queued");
    assert_eq!(submit(&mut l, &first).unwrap()["status"], "queued", "a resend is answered from its receipt");
    refused(&mut l, &send(ETH_ASSET, r1, 1, 26, 2_000, 26), "already waiting", false);
    build_and_land(&mut l, json!({ "time": T1 + 60 }));
    assert_eq!(get(&mut l, &format!("/receipt/{}", first.id()))["status"], "landed");
    refused(&mut l, &send(ETH_ASSET, r1, 1, 27, 2_000, 27), "is spent", true);
    // the least tip the leader takes
    admin(&mut l, "/fee", json!({ "feeTo": hx(&TIPS), "floors": ["500", null, null, null] })).unwrap();
    // (a tip is paid as an exit of what the fee is worth above the least, less the 10 bps an exit leaves in the pool)
    let fee = fee_for_tip(&l.node().state.pools[0], 0, 500, true).unwrap();
    assert_eq!(fee, 1_501);
    refused(&mut l, &send(ETH_ASSET, r1, 5, 28, fee - 1, 28), "it tips 499 units of ETH, less than the 500 this leader takes", false);
    assert_eq!(submit(&mut l, &send(ETH_ASSET, r1, 5, 29, fee, 29)).unwrap()["status"], "queued");
}

#[test]
fn a_block_passes_over_the_queues_first_entries_unread_when_told_to() {
    let (mut l, r1) = with_notes();
    // a poison the program cannot read, then a spend posted to the queue
    let poison = vec![0xffu8; 100];
    let queued = send(TAC_ASSET, r1, 2, 33, 1_000_000, 33);
    submit(&mut l, &queued).unwrap();
    admin(&mut l, "/queued", json!({ "entries": [{ "index": 0, "payload": hx(&poison), "by": hx(&BOB) }, { "index": 1, "payload": hx(&queued.payload), "by": hx(&BOB) }] })).unwrap();
    assert!(admin(&mut l, "/build", json!({ "time": T1 + 60, "take": 1, "skip": 2 })).unwrap_err().1.contains("skip is more than take"));
    assert!(admin(&mut l, "/build", json!({ "time": T1 + 60, "take": 3, "skip": 1 })).unwrap_err().1.contains("queue entry 2 is not known"));
    let b = build_and_land(&mut l, json!({ "time": T1 + 60, "take": 2, "skip": 1, "only": [] }));
    assert_eq!((&b["skipped"], &b["queueTaken"], &b["taken"]), (&json!(1), &json!(2), &json!([true])), "taken counts the entries read");
    let input = BlockIn::from_bytes(&hexb(&b["input"])).unwrap();
    assert_eq!(input.skipped, vec![tacit_block_v2::payload_hash(&poison)]);
    assert_eq!(input.queued, vec![queued.payload.clone()]);
    assert_eq!(get(&mut l, &format!("/receipt/{}", queued.id())), json!({ "id": queued.id(), "status": "landed", "height": 2, "matched": "effects", "exact": true }));
    assert_eq!(get(&mut l, "/state")["queue"]["len"], 2);
    assert_eq!(get(&mut l, "/queue")["entries"], json!([]), "the entries passed over are let go too");
}

#[test]
fn every_waiting_spend_is_checked_again_after_each_landing() {
    let (mut l, r1) = with_notes();
    // a spend of TAC note 2 that its owner also posts to the queue, and a spend of note 3 whose rival is posted there
    let queued = send(TAC_ASSET, r1, 2, 30, 1_000_000, 30);
    let other = send(TAC_ASSET, r1, 3, 31, 1_000_000, 31);
    submit(&mut l, &queued).unwrap();
    submit(&mut l, &other).unwrap();
    let rival = send(TAC_ASSET, r1, 3, 32, 2_000_000, 32);
    admin(&mut l, "/queued", json!({ "entries": [{ "index": 0, "payload": hx(&queued.payload), "by": hx(&BOB) }, { "index": 1, "payload": hx(&rival.payload), "by": hx(&BOB) }] })).unwrap();
    assert_eq!(get(&mut l, "/queue")["entries"].as_array().unwrap().len(), 2);
    assert!(admin(&mut l, "/build", json!({ "time": T1 + 60, "take": 3 })).unwrap_err().1.contains("queue entry 2 is not known"));
    // a block of the queue's entries alone: the one posted lands through the queue, the other's note is spent by its rival
    let b = build_and_land(&mut l, json!({ "time": T1 + 60, "take": 2, "only": [] }));
    assert_eq!(b["taken"], json!([true, true]));
    assert_eq!(b["includes"], json!([]));
    assert_eq!(get(&mut l, &format!("/receipt/{}", queued.id())), json!({ "id": queued.id(), "status": "landed", "height": 2, "matched": "effects", "exact": true }));
    let r = get(&mut l, &format!("/receipt/{}", other.id()));
    assert_eq!(r["status"], "refused");
    assert!(r["error"].as_str().unwrap().contains("no longer takeable"));
    assert_eq!(held(&mut l), json!([]));
    assert_eq!(get(&mut l, "/mempool")["pending"], 0);
    assert_eq!(get(&mut l, "/queue")["entries"], json!([]), "the queue's entries the chain passed are let go");
    assert_eq!(get(&mut l, "/state")["queue"]["len"], 2);
}

#[test]
fn a_block_takes_the_tips_worth_most_first() {
    let (mut l, r1) = with_notes();
    let eth = l.node().state.pools[0];
    let tac = l.node().state.pools[1];
    let low = send(ETH_ASSET, r1, 1, 40, fee_for_tip(&eth, 0, 100, true).unwrap(), 40);
    let high = send(ETH_ASSET, r1, 9, 41, fee_for_tip(&eth, 0, 5_000, true).unwrap(), 41);
    let big_tac = send(TAC_ASSET, r1, 2, 42, fee_for_tip(&tac, 1, 1_000_000, true).unwrap(), 42);
    for m in [&low, &high, &big_tac] {
        submit(&mut l, m).unwrap();
    }
    // a unit of ETH is worth 1e10 wei to this leader and a unit of TAC 1e8: TAC's tip is worth 1e14, ETH's 5e13 and 1e12
    admin(&mut l, "/fee", json!({ "feeTo": hx(&TIPS), "weights": ["10000000000", "100000000", null, null] })).unwrap();
    let b = admin(&mut l, "/build", json!({ "time": T1 + 60, "max": 2 })).unwrap();
    assert_eq!(b["includes"], json!([big_tac.id(), high.id()]));
    assert_eq!(b["feeTo"], json!(hx(&TIPS)));
    // worth nothing to it, a tip still buys a place once the better ones are in
    admin(&mut l, "/fee", json!({ "feeTo": hx(&TIPS), "weights": [null, null, null, null] })).unwrap();
    let b = admin(&mut l, "/build", json!({ "time": T1 + 60 })).unwrap();
    assert_eq!(b["includes"].as_array().unwrap().len(), 3);
}

#[test]
fn the_fee_quote_is_the_block_programs_pricing_at_the_current_rate() {
    let fx = fixture();
    let mut l = Leader::<Sham>::with_mempool_file(fixture_chain(&fx), fixture_caps(&fx), None);
    for b in fx["blocks"].as_array().unwrap() {
        let lists = json!({ "leaves": b["leaves"], "memos": b["memos"], "nullifiers": words32(&hexb(&b["nullifiers"])).iter().map(|n| hx(n)).collect::<Vec<_>>(), "anchors": [], "deposits": b["deposits"], "exits": b["exits"], "migrations": b["migrations"], "migrationTotals": b["migrationTotals"] });
        admin(&mut l, "/landed", json!({ "publicValues": b["publicValues"], "lists": lists })).unwrap();
    }
    let tips = [5_000u64, 1_000_000, 0, 7];
    admin(&mut l, "/fee", json!({ "feeTo": hx(&TIPS), "tips": tips.map(|t| t.to_string()) })).unwrap();
    let q = get(&mut l, "/fee");
    assert_eq!(q["feeTo"], json!(hx(&TIPS)));
    let pools = l.node().state.pools;
    assert!(pools.iter().all(|p| p.pool > p.shares), "the fixture's fees raised every rate");
    for a in 0..ASSETS {
        let (p, s) = (pools[a], &q["assets"][a]);
        let n = |k: &str| s[k].as_str().unwrap().parse::<u64>().unwrap();
        assert_eq!(n("leastFee"), p.least_fee(a));
        assert!(p.tip(a, p.least_fee(a), MIN_FEE[a]).is_ok() && p.tip(a, p.least_fee(a) - 1, MIN_FEE[a]).is_err());
        for (k, of_notes) in [("fee", true), ("depositFee", false)] {
            let fee = n(k);
            let min = if of_notes { MIN_FEE[a] } else { 0 };
            assert!(p.tip(a, fee, min).unwrap() >= tips[a], "asset {a} {k}");
            assert!(fee == 0 || p.tip(a, fee - 1, min).map_or(true, |t| t < tips[a]), "asset {a} {k}: the fewest shares");
        }
    }
    assert_eq!(fee_for_tip(&Pool::default(), 0, u64::MAX, true), None, "no fee tips past what the counts hold");
}

#[test]
fn the_api_serves_what_a_wallet_scans_and_the_leader_needs() {
    let (mut l, r1) = with_notes();
    let s = get(&mut l, "/state");
    assert_eq!((s["height"].as_u64(), s["leaves"].as_u64(), s["relation"].clone()), (Some(1), Some(4), json!(hx(&Sham::ID))));
    assert_eq!(s["pools"][0], json!({ "asset": 1, "name": "ETH", "pool": "5000000000", "shares": "5000000000", "cap": u64::MAX.to_string() }));
    // each block's lists as its calldata published them: they hash to the words the contract checks
    let b = &get(&mut l, "/blocks?from=1&limit=5")["blocks"][0];
    assert_eq!(b["height"], 1);
    let leaves: Vec<[u8; 32]> = b["leaves"].as_array().unwrap().iter().map(|x| hexb(x).try_into().unwrap()).collect();
    let outs: Vec<Vec<u8>> = leaves.iter().zip(b["memos"].as_array().unwrap()).map(|(l, m)| [&l[..], &memo_hash(&hexb(m))].concat()).collect();
    assert_eq!(list_hash(1, &outs), l.node().blocks[0].out.outputs_hash);
    assert_eq!(b["deposits"].as_array().unwrap().len(), 4);
    assert_eq!(get(&mut l, "/blocks?from=2")["blocks"], json!([]));
    // nothing is served about one leaf or note: a wallet takes every leaf and nullifier and works out its paths and spent marks
    for path in [format!("/path/0"), format!("/leaf/{}", hx(&leaf(3))), format!("/spent/{}", hx(&nfk(1)))] {
        assert_eq!(l.handle("GET", &path, &Value::Null, T1, false, CLIENT).unwrap_err().0, 404, "{path}");
    }
    let all = get(&mut l, "/notes?from=0");
    let leaves: Vec<[u8; 32]> = all["leaves"].as_array().unwrap().iter().map(|x| hexb(x).try_into().unwrap()).collect();
    let mut tree = NoteTree::<Sham>::default();
    tree.append(&leaves);
    let i = leaves.iter().position(|l| *l == leaf(3)).unwrap() as u64;
    assert_eq!(root_of::<Sham>(&leaf(3), i, &tree.path(i).unwrap()), r1, "a path from the published leaves reaches the chain's root");
    let dn = tacit_block_v2::deposit_nullifier(&deposit(DAI_ASSET, 3, 10_000_000_000, 3).s.body);
    assert!(get(&mut l, "/nullifiers")["nullifiers"].as_array().unwrap().contains(&json!(hx(&dn))));
    // the bytes `force` takes, read back and checked
    let m = send(ETH_ASSET, r1, 1, 50, 1_000, 50);
    let f = l.handle("POST", "/forced", &json!({ "payload": hx(&m.payload) }), T1, false, CLIENT).unwrap();
    assert_eq!(f["payload"], json!(hx(&m.payload)));
    assert_eq!(f["header"]["anchor"], json!(hx(&r1)));
    assert_eq!(f["header"]["deposit"], Value::Null);
    let d = deposit(TAC_ASSET, 51, 77, 51);
    let f = l.handle("POST", "/forced", &json!({ "payload": hx(&d.payload) }), T1, false, CLIENT).unwrap();
    assert_eq!(f["header"]["deposit"]["body"], json!(hx(&d.s.body)));
    // what waits is not listed, however much of it there is
    submit(&mut l, &m).unwrap();
    submit(&mut l, &send(TAC_ASSET, r1, 2, 52, 1_000_000, 52)).unwrap();
    assert_eq!(get(&mut l, "/pending-notes"), json!({ "leaves": [], "memos": [] }));
    let mempool = get(&mut l, "/mempool?safeUntil=0");
    assert_eq!((&mempool["pending"], &mempool["ready"]), (&json!(2), &json!(2)));
    // the leader's own routes are refused to the public
    for path in ["/build", "/landed", "/queued", "/deposited", "/undeposited", "/drop", "/fee", "/restore", "/reset"] {
        assert_eq!(l.handle("POST", path, &json!({}), T1, false, CLIENT).unwrap_err().0, 403, "{path}");
    }
    // a client address is held to so many submissions an hour (SUBMITS_PER_HOUR)
    let other = Some(std::net::IpAddr::V4(std::net::Ipv4Addr::new(10, 9, 9, 9)));
    let answered = (0..130).take_while(|_| !matches!(l.handle("POST", "/spend", &json!({ "payload": "0x00" }), T1 + 1, false, other), Err((429, _)))).count();
    assert_eq!(answered, 120);
    assert!(l.handle("POST", "/spend", &json!({ "payload": "0x00" }), T1 + 3_601, false, other).is_err_and(|(c, _)| c == 400), "and again the next hour");
}

#[test]
fn what_waits_is_written_down_and_admitted_again() {
    let file = std::env::temp_dir().join(format!("tacit-node-v2-mempool-{}.json", std::process::id()));
    let _ = std::fs::remove_file(&file);
    let path = Some(file.to_string_lossy().to_string());
    let mut l = Leader::<Sham>::with_mempool_file(chain(), UNCAPPED, path.clone());
    let ds = [deposit(ETH_ASSET, 1, 5_000_000_000, 1), deposit(TAC_ASSET, 2, 1_000_000_000, 2)];
    for d in &ds {
        submit(&mut l, d).unwrap();
    }
    let written: Vec<String> = serde_json::from_slice(&std::fs::read(&file).unwrap()).unwrap();
    assert_eq!(written, ds.iter().map(|d| hx(&d.payload)).collect::<Vec<_>>());
    // a node started again admits what waited once its chain is replayed
    let mut again = Leader::<Sham>::with_mempool_file(chain(), UNCAPPED, path);
    assert_eq!(admin(&mut again, "/restore", json!({})).unwrap(), json!({ "restored": 2, "refused": [] }));
    assert_eq!(held(&mut again), json!(ds.iter().map(Made::id).collect::<Vec<_>>()));
    // after a reset (Ethereum reorganised what the node was told) the chain is replayed from genesis and what waited admitted again
    known(&mut again, &[&ds[0], &ds[1]], T1 + 7 * DAY);
    let b = build_and_land(&mut again, json!({ "time": T1 }));
    let genesis = Node::<Sham>::genesis(chain()).state.digest();
    let one = again.node().state.digest();
    let landed = json!({ "publicValues": b["publicValues"], "lists": b["lists"] });
    let second = send(ETH_ASSET, again.node().state.notes.root, 1, 60, 1_000, 60);
    submit(&mut again, &second).unwrap();
    assert_eq!(admin(&mut again, "/reset", json!({})).unwrap()["state"], json!(hx(&genesis)));
    assert_eq!(held(&mut again), json!([]));
    admin(&mut again, "/landed", landed).unwrap();
    assert_eq!(again.node().state.digest(), one);
    assert_eq!(admin(&mut again, "/restore", json!({})).unwrap()["restored"], 1);
    assert_eq!(held(&mut again), json!([second.id()]));
    let _ = std::fs::remove_file(&file);
}

#[test]
fn a_proof_is_remembered_only_once_it_verifies() {
    let m = send(ETH_ASSET, leaf(1), 1, 2, 1_000, 70);
    let mut wrong = m.si.proof.clone();
    wrong[0] ^= 1;
    assert!(!Remembered::<Sham>::verify(&m.si.publics, &wrong));
    assert!(Remembered::<Sham>::verify(&m.si.publics, &m.si.proof));
    assert!(Remembered::<Sham>::verify(&m.si.publics, &m.si.proof));
    assert!(!Remembered::<Sham>::verify(&m.si.publics, &wrong));
    assert!(!Remembered::<Other>::verify(&m.si.publics, &m.si.proof), "nor for another relation");
}

#[test]
fn a_block_keeps_its_own_spends_and_the_queues_within_one_mempool_transaction() {
    let (mut l, r1) = with_notes();
    let spends: Vec<Made> = (0..3).map(|k| send(DAI_ASSET, r1, 100 + k, 80 + k, 2_000_000, 80 + k as u8)).collect();
    for m in &spends {
        submit(&mut l, m).unwrap();
    }
    // a spend of one note into one: a leaf and its memo, a nullifier and room for an anchor
    let each = 32 + MEMO_LEN + 32 + 32;
    let fixed = crate::serve::FIXED_BYTES;
    let b = admin(&mut l, "/build", json!({ "time": T1 + 60, "maxBytes": fixed + 2 * each })).unwrap();
    assert_eq!(b["includes"].as_array().unwrap().len(), 2);
    let b = admin(&mut l, "/build", json!({ "time": T1 + 60, "maxBytes": fixed + 2 * each - 1 })).unwrap();
    assert_eq!(b["includes"].as_array().unwrap().len(), 1);
    // a queue entry the block takes counts as what its spend adds, junk as nothing
    let entry = make(ETH_ASSET, r1, [nfk(1), Z], [leaf(90), leaf(91)], [0, 0, 1_000], Dest::None, [0, 0], 90);
    let junk = [Z.as_slice(), &ETH_ASSET, &[0u8]].concat();
    admin(&mut l, "/queued", json!({ "entries": [{ "index": 0, "payload": hx(&entry.payload), "by": hx(&BOB) }, { "index": 1, "payload": hx(&junk), "by": hx(&BOB) }] })).unwrap();
    let with_entry = 2 * (32 + MEMO_LEN) + 32 + 32;
    let b = admin(&mut l, "/build", json!({ "time": T1 + 60, "take": 2, "maxBytes": fixed + with_entry + 2 * each })).unwrap();
    assert_eq!((b["includes"].as_array().unwrap().len(), b["taken"].clone()), (2, json!([true, false])));
    let b = admin(&mut l, "/build", json!({ "time": T1 + 60, "take": 2, "maxBytes": fixed + with_entry + 2 * each - 1 })).unwrap();
    assert_eq!(b["includes"].as_array().unwrap().len(), 1);
    // by default a landing's calldata stays within the public mempool's 131,072-byte transaction, about 45 spends of two notes
    let b = admin(&mut l, "/build", json!({ "time": T1 + 60, "take": 2 })).unwrap();
    let lists = &b["lists"];
    let cd = landing_bytes(lists);
    assert!(cd < 120_000, "{cd}");
    let two = 2 * (32 + MEMO_LEN) + 2 * 32 + 32;
    assert!((120_000 - fixed) / two >= 45);
}

/// The calldata a landing of these lists takes with empty proofs, as the contract's ABI lays it out.
fn landing_bytes(l: &Value) -> usize {
    let len = |k: &str| hexb(&l[k]).len().div_ceil(32) * 32 + 32;
    let words = |k: &str| 32 * l[k].as_array().unwrap().len() + 32;
    4 + 3 * 32 + (32 + 480) + (32 + 2 * 32 + 2 * 32) + 6 * 32 + len("leaves") + len("memos") + words("nullifiers") + words("anchors") + len("deposits") + len("exits")
}

#[test]
fn a_deposit_already_on_ethereum_is_not_refused_for_its_tip_and_one_unread_is_left_out() {
    let mut l = Leader::<Sham>::with_mempool_file(chain(), UNCAPPED, None);
    admin(&mut l, "/fee", json!({ "feeTo": hx(&TIPS), "floors": ["700", null, null, null] })).unwrap();
    let (on_chain, not_yet) = (deposit(ETH_ASSET, 1, 50_000_000, 1), deposit(ETH_ASSET, 2, 60_000_000, 2));
    known(&mut l, &[&on_chain], T1 + 7 * DAY);
    assert_eq!(submit(&mut l, &on_chain).unwrap()["status"], "queued", "its deposit has left its depositor's hands");
    assert!(submit(&mut l, &not_yet).unwrap_err().contains("less than the 700 this leader takes"));
    let tac = deposit(TAC_ASSET, 3, 200_000_000, 3);
    known(&mut l, &[&tac], T1 + 7 * DAY);
    submit(&mut l, &tac).unwrap();
    // a deposit the leader could not read now waits for the next block; the rest is built
    let b = admin(&mut l, "/build", json!({ "time": T1, "excludeDeposits": [{ "record": hx(&on_chain.record()), "refund": hx(&REFUND) }] })).unwrap();
    assert_eq!(b["includes"], json!([tac.id()]));
    assert_eq!(held(&mut l).as_array().unwrap().len(), 2, "and is not refused");
}

#[test]
fn a_capped_asset_takes_deposits_in_only_within_its_cap_and_passes_a_queued_one_over() {
    // DAI's pool holds at most 1,500 units: two deposits of 1,000 fit each alone, not together
    let caps = [NO_CAP, NO_CAP, 1_500, NO_CAP];
    let mut l = Leader::<Sham>::with_mempool_file(chain(), caps, None);
    let (a, b) = (deposit(DAI_ASSET, 1, 1_000, 1), deposit(DAI_ASSET, 2, 1_000, 2));
    known(&mut l, &[&a, &b], T1 + 7 * DAY);
    submit(&mut l, &a).unwrap();
    submit(&mut l, &b).unwrap();
    let built = build_and_land(&mut l, json!({ "time": T1 }));
    assert_eq!(built["includes"].as_array().unwrap().len(), 1, "the block's own deposits stay within the cap");
    // the other, past the cap on its own now, leaves the mempool with why; its deposit stays pending, for its refund address to reclaim
    let other = if built["includes"][0] == json!(a.id()) { &b } else { &a };
    let r = get(&mut l, &format!("/receipt/{}", other.id()));
    assert_eq!(r["status"], "refused");
    assert!(r["error"].as_str().unwrap().contains("past the asset's cap"), "{r}");
    assert_eq!(get(&mut l, "/state")["pools"][2], json!({ "asset": 3, "name": "DAI", "pool": "1000", "shares": "1000", "cap": "1500" }));
    // a queued deposit past the cap is passed over: the queue moves past it and its deposit stays pending
    let c = deposit(DAI_ASSET, 3, 600, 3);
    known(&mut l, &[&c], T1 + 7 * DAY);
    admin(&mut l, "/queued", json!({ "entries": [{ "index": 0, "payload": hx(&c.payload), "by": hx(&REFUND) }] })).unwrap();
    let q = build_and_land(&mut l, json!({ "time": T1 + 60, "take": 1 }));
    assert_eq!(q["taken"], json!([false]));
    assert_eq!(get(&mut l, "/state")["queue"]["len"], 1);
    assert!(get(&mut l, "/deposits")["deposits"].as_array().unwrap().iter().any(|d| d["record"] == json!(hx(&c.record()))));
    assert_eq!(get(&mut l, "/fee")["assets"][2]["cap"], "1500");
    // governance raises the cap: the leader's /build names the caps in force, the block takes a deposit in past the old one and names
    // the new caps (word 17), and the node keeps them
    let d = deposit(DAI_ASSET, 4, 600, 4);
    known(&mut l, &[&d], T1 + 7 * DAY);
    assert!(submit(&mut l, &d).unwrap_err().contains("past the asset's cap"), "judged by the caps in force");
    let none = NO_CAP.to_string();
    let caps = json!({ "caps": [none, none, "2000", none] });
    assert_eq!(l.handle("POST", "/caps", &caps, T1, false, CLIENT).unwrap_err().0, 403, "the leader's own");
    assert_eq!(admin(&mut l, "/caps", caps.clone()).unwrap()["caps"][2], "2000");
    submit(&mut l, &d).unwrap();
    let raised = build_and_land(&mut l, json!({ "time": T1 + 120, "caps": caps["caps"] }));
    assert_eq!(raised["includes"], json!([d.id()]));
    let words = hexb(&raised["publicValues"]);
    assert_eq!(&words[32 * 17 + 16..32 * 17 + 24], &2_000u64.to_be_bytes(), "word 17 names DAI's cap");
    assert_eq!(get(&mut l, "/state")["pools"][2]["cap"], "2000");
}

#[test]
fn a_built_block_names_the_refund_address_of_each_deposit_it_takes_in() {
    let mut l = Leader::<Sham>::with_mempool_file(chain(), UNCAPPED, None);
    let (own, queued) = (deposit(ETH_ASSET, 1, 50_000_000, 1), deposit(TAC_ASSET, 2, 70_000_000, 2));
    // two deposits kept for one record, each with its own refund address: the block takes in the one reclaimable last
    let (early, late, poster) = ([0xe1; 20], [0xe2; 20], [0xb7; 20]);
    let kept = |refund: [u8; 20], at: u64| json!({ "record": hx(&own.record()), "refund": hx(&refund), "reclaimAt": at });
    admin(&mut l, "/deposited", json!({ "deposits": [kept(early, T1 + 1_000), kept(late, T1 + 2_000)] })).unwrap();
    submit(&mut l, &own).unwrap();
    admin(&mut l, "/queued", json!({ "entries": [{ "index": 0, "payload": hx(&queued.payload), "by": hx(&poster) }] })).unwrap();
    let b = admin(&mut l, "/build", json!({ "time": T1, "safeUntil": T1, "take": 1 })).unwrap();
    // refunds follow the deposits list's order: a queued spend's deposit is the one its poster keeps
    let records: Vec<[u8; DEPOSIT_LEN]> = hexb(&b["lists"]["deposits"]).chunks(DEPOSIT_LEN).map(|c| c.try_into().unwrap()).collect();
    let want: Vec<String> = records.iter().map(|r| hx(if *r == own.record() { &late } else { &poster })).collect();
    assert_eq!((records.len(), b["lists"]["refunds"].clone()), (2, json!(want)));
    // the one reclaimable last left out (its read failed): the other is named
    let b = admin(&mut l, "/build", json!({ "time": T1, "safeUntil": T1, "take": 1, "excludeDeposits": [{ "record": hx(&own.record()), "refund": hx(&late) }] })).unwrap();
    assert!(b["lists"]["refunds"].as_array().unwrap().contains(&json!(hx(&early))));
    // one gone leaves the spend to the other; with both gone it is refused with why
    admin(&mut l, "/undeposited", json!({ "deposits": [{ "record": hx(&own.record()), "refund": hx(&late) }] })).unwrap();
    assert_eq!(held(&mut l), json!([own.id()]));
    admin(&mut l, "/undeposited", json!({ "deposits": [{ "record": hx(&own.record()), "refund": hx(&early) }], "reason": "reclaimed" })).unwrap();
    assert_eq!(get(&mut l, &format!("/receipt/{}", own.id()))["error"], "reclaimed");
}

// ──────────────────── exodus ────────────────────

const EXODUS_FIXTURE: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../test/fixtures/tacit-blocks-v2-exodus.json");

/// The wallet crate's test relation (its `Checked`): the spend relation's note tree and digests, under the id its exodus fixture's
/// blocks name.
struct WalletChecked;

impl Relation for WalletChecked {
    const ID: [u8; 32] = *b"wallet tests: real tree, no zk!!";

    fn canonical(w: &[u8; 32]) -> bool {
        <tacit_spend_v2::relation::SpendRelation as Relation>::canonical(w)
    }

    fn node(a: &[u8; 32], b: &[u8; 32]) -> [u8; 32] {
        <tacit_spend_v2::relation::SpendRelation as Relation>::node(a, b)
    }

    fn zeros() -> &'static [[u8; 32]; TREE_DEPTH + 1] {
        <tacit_spend_v2::relation::SpendRelation as Relation>::zeros()
    }

    fn verify(_: &[[u8; 32]; tacit_block_v2::PUBLICS], _: &[u8]) -> bool {
        false
    }
}

/// `GET /exodus` on a node that replayed the wallet crate's exodus fixture (four blocks, three wallets, every asset): the state bytes
/// are those `freeze` took in `TacitBlocksV2ExodusE2E.t.sol`, each note's path is its wallet's, each unspent note's nullifier has a
/// witness and each spent one is marked spent with none; and the witnesses the node serves make exactly the exit calls that test
/// paid out.
#[test]
fn the_exodus_endpoint_serves_what_the_exits_need() {
    let fx: Value = serde_json::from_str(&std::fs::read_to_string(EXODUS_FIXTURE).expect("the wallet crate's exodus fixture")).unwrap();
    let ch = chain_binding(31337, &hexb(&fx["lander"]).try_into().unwrap());
    let mut l = Leader::<WalletChecked>::with_mempool_file(ch, UNCAPPED, None);
    let blocks = fx["blocks"].as_array().unwrap();
    for b in blocks {
        let words = |k: &str| words32(&hexb(&b[k])).iter().map(|w| hx(w)).collect::<Vec<_>>();
        // the exodus world moves nothing to a successor: its blocks' move lists are empty
        let none = json!("0x");
        let lists = json!({ "leaves": b["leaves"], "memos": b["memos"], "nullifiers": words("nullifiers"), "anchors": words("anchors"), "deposits": b["deposits"], "exits": b["exits"], "migrations": b.get("migrations").unwrap_or(&none), "migrationTotals": b.get("migrationTotals").unwrap_or(&none) });
        l.handle("POST", "/landed", &json!({ "publicValues": b["publicValues"], "lists": lists }), T1, true, None).unwrap();
    }
    let get = |l: &mut Leader<WalletChecked>, path: &str| l.handle("GET", path, &Value::Null, T1, false, CLIENT);
    let e = get(&mut l, "/exodus").unwrap();
    assert_eq!(e["stateBytes"], fx["stateBytes"], "the bytes `freeze` takes");
    assert_eq!((&e["state"], &e["noteRoot"], &e["nfRoot"]), (&fx["state"], &fx["noteRoot"], &fx["nfRoot"]));
    assert_eq!(e["height"], blocks.len());
    assert!(e.get("note").is_none() && e.get("nullifier").is_none());
    assert_eq!(get(&mut l, "/exodus?position=x").unwrap_err().0, 400);
    assert_eq!(get(&mut l, &format!("/exodus?position={}", e["notes"])).unwrap_err().0, 404);
    assert_eq!(get(&mut l, "/exodus?nullifier=0x1234").unwrap_err().0, 400);

    let frozen = tacit_wallet_v2::exodus::Frozen::from_state(&hexb(&e["stateBytes"])).unwrap();
    let (mut spent, mut unspent) = (0, 0);
    for (o, seed) in [[1u8; 32], [2; 32], [3; 32]].iter().enumerate() {
        let mut w = tacit_wallet_v2::Wallet::new(seed, ch);
        for b in blocks {
            let nfs = words32(&hexb(&b["nullifiers"]));
            let root = BlockOut::decode(&hexb(&b["publicValues"])).unwrap().next_root;
            let p = tacit_wallet_v2::Published::from_lists(&hexb(&b["leaves"]), &hexb(&b["memos"]), &nfs, &hexb(&b["deposits"]), Some(root)).unwrap();
            w.scan(&p).unwrap();
        }
        let mut witnesses = vec![];
        for n in w.notes() {
            let r = get(&mut l, &format!("/exodus?position={}&nullifier={}", n.position, hx(&n.nullifier))).unwrap();
            assert_eq!(r["note"]["leaf"], hx(&n.leaf));
            let path: Vec<String> = n.path().iter().map(|d| hx(&tacit_spend_v2::relation::word_of(d))).collect();
            assert_eq!(r["note"]["path"], json!(path), "the wallet's own path");
            assert_eq!(r["nullifier"]["spent"], n.spent.is_some());
            if n.spent.is_some() {
                spent += 1;
                assert!(r["nullifier"]["witness"].is_null() && r["nullifier"]["low"].is_null());
            } else {
                unspent += 1;
                let low = l.node().nf.absent(&n.nullifier).unwrap();
                assert_eq!(hexb(&r["nullifier"]["witness"]), tacit_wallet_v2::exodus::witness_to_bytes(&n.nullifier, &low), "packed as the wallet takes it");
                assert_eq!(r["nullifier"]["low"]["index"], low.index);
                witnesses.extend(hexb(&r["nullifier"]["witness"]));
            }
        }
        // the wallet's exits from the node's witnesses, as the browser binding would take them, are the calls the contract paid
        let by_nf: std::collections::HashMap<[u8; 32], _> = witnesses.chunks(tacit_wallet_v2::exodus::WITNESS_LEN).filter_map(tacit_wallet_v2::exodus::witness_from_bytes).collect();
        let exits = w.exodus_exits(&frozen, |nf| by_nf.get(nf).cloned()).unwrap();
        let to: [u8; 20] = hexb(&fx["owners"][o]["to"]).try_into().unwrap();
        let calls: Vec<String> = w.exodus_exit_calls(&exits, to, to).unwrap().iter().map(|c| hx(c)).collect();
        assert_eq!(json!(calls), fx["owners"][o]["exitCalls"]);
    }
    assert_eq!(spent, fx["spent"].as_array().unwrap().len());
    assert!(unspent > spent);
}

// ──────────────────── the address book ────────────────────

#[test]
fn the_address_book_serves_whole_addresses_by_the_wallets_short_form_and_queues_registrations() {
    let file = std::env::temp_dir().join(format!("tacit-node-v2-addresses-{}.txt", std::process::id()));
    let _ = std::fs::remove_file(&file);
    let path = Some(file.to_string_lossy().into_owned());
    std::env::remove_var("TACIT_NODE_ADDRESSES");
    let mut l = Leader::<Sham>::with_mempool_file(chain(), UNCAPPED, None);
    let alice = tacit_wallet_v2::Keys::from_seed(&[1u8; 32]);
    let bob = tacit_wallet_v2::Keys::from_seed(&[2u8; 32]);
    let (whole, short) = (alice.address().encode(), alice.address().encode_short());
    let post = |l: &mut Leader<Sham>, path: &str, body: Value, ip: u8| l.handle("POST", path, &body, T1, false, Some(std::net::IpAddr::V4(std::net::Ipv4Addr::new(10, 0, 1, ip))));

    // the node's hash is the wallet's short form; the lookup gives the whole address back, in either case and with the colon escaped
    assert_eq!(post(&mut l, "/address", json!({ "address": whole }), 1).unwrap()["short"], short);
    assert_eq!(get(&mut l, &format!("/address/{short}"))["address"], whole);
    assert_eq!(get(&mut l, &format!("/address/{}", short.to_uppercase().replace("TACIT2:", "tacit2%3A")))["address"], whole);
    assert_eq!(get(&mut l, &format!("/address/0x{}", &short[7..]))["address"], whole);
    assert_eq!(l.handle("GET", &format!("/address/{}", bob.address().encode_short()), &Value::Null, T1, false, CLIENT).unwrap_err().0, 404);
    // only an address whose length, version and checksum hold is kept
    let mut bad = alice.address().to_bytes();
    bad[40] ^= 1;
    assert_eq!(post(&mut l, "/address", json!({ "address": format!("tacit2:{}", hex::encode(&bad)) }), 1).unwrap_err().0, 400);
    assert_eq!(post(&mut l, "/address", json!({ "address": short }), 1).unwrap_err().0, 400, "a short address is not a whole one");
    // a deployment's own address (version 2) is kept by the same hash; a version the node does not know is not
    let there = tacit_wallet_v2::Keys::at(&[1u8; 32], 31337, &[0x11; 20]);
    assert_eq!(post(&mut l, "/address", json!({ "address": there.address().encode() }), 1).unwrap()["short"], there.address().encode_short());
    let mut unknown = there.address().to_bytes();
    unknown[0] = 3;
    assert_eq!(post(&mut l, "/address", json!({ "address": format!("tacit2:{}", hex::encode(&unknown)) }), 1).unwrap_err().0, 400);
    assert_eq!(post(&mut l, "/address", json!({ "address": "tacit2:zz" }), 1).unwrap_err().0, 400);

    // kept in its file, read back (and hashed afresh) at start, and held to its cap
    let mut book = crate::addresses::Book::open(path.clone(), 1);
    assert!(book.post(&whole).is_ok());
    assert_eq!(crate::addresses::Book::open(path.clone(), 10).get(&short).unwrap()["address"], whole);
    // a full book drops its oldest address nothing holds, so throwaway addresses do not shut real ones out
    assert!(book.post(&bob.address().encode()).is_ok());
    assert_eq!(book.get(&short).unwrap_err().0, 404, "the oldest went");
    assert!(book.get(&bob.address().encode_short()).is_ok());
    // one a registration waits with is held: a full book of held addresses refuses
    book.register(&json!({ "registrant": format!("0x{}", "cd".repeat(20)), "signature": format!("0x{}", "11".repeat(65)), "address": bob.address().encode() }), T1, None).unwrap();
    assert_eq!(book.post(&whole).unwrap_err().0, 507);
    let mut book = crate::addresses::Book::open(path.clone(), 1);
    assert_eq!(book.post(&whole).unwrap(), tacit_wallet_v2::Address::decode_short(&short).unwrap(), "one already kept is not refused");

    // a registration: its shape checked, the address kept, sent by the leader alone, its result read by the registrant's address
    let registrant = format!("0x{}", "ab".repeat(20));
    let sig = format!("0x{}", "11".repeat(65));
    assert_eq!(post(&mut l, "/register", json!({ "registrant": registrant, "signature": "0x1111", "address": whole }), 2).unwrap_err().0, 400);
    assert_eq!(post(&mut l, "/register", json!({ "registrant": "0x00", "signature": sig, "address": whole }), 2).unwrap_err().0, 400);
    let r = post(&mut l, "/register", json!({ "registrant": registrant, "signature": sig, "address": bob.address().encode() }), 2).unwrap();
    assert_eq!((r["status"].as_str(), r["short"].as_str()), (Some("waiting"), Some(bob.address().encode_short().as_str())));
    assert_eq!(get(&mut l, &format!("/address/{}", bob.address().encode_short()))["address"], bob.address().encode());
    assert_eq!(get(&mut l, &format!("/register/{registrant}"))["status"], "waiting");
    assert_eq!(l.handle("GET", "/registrations", &Value::Null, T1, false, CLIENT).unwrap_err().0, 403, "the queue is the leader's");
    assert_eq!(post(&mut l, "/registrations", json!({ "done": [] }), 2).unwrap_err().0, 403);
    // a later registration from the same registrant never takes an earlier one's place (an unsigned post could otherwise keep the real one from the
    // leader): both wait, up to four, and the same one again is the one waiting
    let r2 = post(&mut l, "/register", json!({ "registrant": registrant, "signature": sig, "address": whole }), 2).unwrap();
    assert_ne!(r2["id"], r["id"]);
    assert_eq!(post(&mut l, "/register", json!({ "registrant": registrant, "signature": sig, "address": whole }), 2).unwrap()["id"], r2["id"]);
    let waiting = l.handle("GET", "/registrations", &Value::Null, T1, true, None).unwrap();
    let list = waiting["registrations"].as_array().unwrap();
    assert_eq!(list.len(), 2);
    assert_eq!((list[1]["id"].clone(), list[1]["address"].as_str().unwrap()), (r2["id"].clone(), format!("0x{}", hex::encode(alice.address().to_bytes())).as_str()));
    assert_eq!(list[1]["hash"], format!("0x{}", &short[7..]));
    for k in 0..2 {
        let other = format!("0x{}", format!("{:02x}", 0x20 + k).repeat(65));
        post(&mut l, "/register", json!({ "registrant": registrant, "signature": other, "address": whole }), 2).unwrap();
    }
    let full = post(&mut l, "/register", json!({ "registrant": registrant, "signature": format!("0x{}", "33".repeat(65)), "address": whole }), 2).unwrap_err();
    assert_eq!(full.0, 503, "four waiting from one registrant");
    let ids: Vec<Value> = l.handle("GET", "/registrations", &Value::Null, T1, true, None).unwrap()["registrations"].as_array().unwrap().iter().map(|x| x["id"].clone()).collect();
    assert_eq!(ids.len(), 4);
    admin(&mut l, "/registrations", json!({ "done": [{ "id": r["id"], "tx": "0x01" }, { "id": r2["id"], "tx": "0xfeed" }, { "id": ids[2], "error": "refused" }, { "id": ids[3], "error": "refused" }] })).unwrap();
    let st = get(&mut l, &format!("/register/{registrant}"));
    assert_eq!(st["status"].as_str(), Some("refused"), "the last one the leader reported");
    assert!(l.handle("GET", "/registrations", &Value::Null, T1, true, None).unwrap()["registrations"].as_array().unwrap().is_empty());

    // a client address posts so many an hour; the leader is not held to it
    for i in 0..30 {
        let r = post(&mut l, "/address", json!({ "address": whole }), 3);
        assert!(r.is_ok(), "post {i}: {r:?}");
    }
    assert_eq!(post(&mut l, "/address", json!({ "address": whole }), 3).unwrap_err().0, 429);
    assert!(l.handle("POST", "/address", &json!({ "address": whole }), T1, true, None).is_ok());
    let _ = std::fs::remove_file(&file);
}

#[test]
fn an_exits_announcement_goes_with_its_spend_through_a_restart_and_into_its_block() {
    let file = std::env::temp_dir().join(format!("tacit-node-v2-announce-{}.json", std::process::id()));
    let _ = std::fs::remove_file(&file);
    let path = Some(file.to_string_lossy().to_string());
    let mut l = Leader::<Sham>::with_mempool_file(chain(), UNCAPPED, path.clone());
    let d = deposit(ETH_ASSET, 1, 5_000_000_000, 1);
    submit(&mut l, &d).unwrap();
    known(&mut l, &[&d], T1 + 7 * DAY);
    let first = build_and_land(&mut l, json!({ "time": T1, "feeTo": hx(&TIPS) }));
    assert_eq!(first["announces"], json!([]));
    let (r1, eth) = (l.node().state.notes.root, l.node().state.pools[0]);
    let one_time = [0x5au8; 20];
    let exit = make(ETH_ASSET, r1, [nfk(1), Z], [leaf(6), Z], [0, 10_000_000, MIN_FEE[0] as u64], Dest::Address(one_time), [0, eth.paid_out(0, 10_000_000)], 6);
    let key = format!("0x02{}", "11".repeat(32));
    let post = |l: &mut Leader<Sham>, m: &Made, a: Value| l.handle("POST", "/spend", &json!({ "payload": hx(&m.payload), "announce": a }), T1, false, CLIENT);

    // only an announcement of its one form is taken, and only with an exit to an address
    for bad in [
        json!({ "ephemeralPublicKey": format!("0x04{}", "11".repeat(32)), "viewTag": "0x7f" }),
        json!({ "ephemeralPublicKey": key, "viewTag": "0x7f7f" }),
        json!({ "ephemeralPublicKey": key, "viewTag": "0x7f", "scheme": 2 }),
        json!({ "ephemeralPublicKey": key, "viewTag": "0x7f", "scheme": 3 }),
        json!({ "viewTag": "0x7f" }),
    ] {
        assert_eq!(post(&mut l, &exit, bad.clone()).unwrap_err().0, 400, "{bad}");
    }
    let transfer = send(ETH_ASSET, r1, 1, 7, MIN_FEE[0] as u64, 7);
    assert!(post(&mut l, &transfer, json!({ "ephemeralPublicKey": key, "viewTag": "0x7f" })).unwrap_err().1.contains("an exit to an address"));
    assert!(held(&mut l).as_array().unwrap().is_empty(), "nothing was admitted, and nothing refused for good");
    assert_eq!(submit(&mut l, &transfer).unwrap()["status"], "queued", "the same spend without it is taken");
    admin(&mut l, "/drop", json!({ "ids": [transfer.id()] })).unwrap();
    let pq_key = format!("0x03{}", "22".repeat(32 + 1088));
    assert!(post(&mut l, &exit, json!({ "ephemeralPublicKey": pq_key, "viewTag": "0x01", "scheme": 3 })).is_ok(), "ERC-8441's post-quantum form");
    admin(&mut l, "/drop", json!({ "ids": [exit.id()] })).unwrap();
    assert_eq!(post(&mut l, &exit, json!({ "ephemeralPublicKey": key, "viewTag": "0x7f" })).unwrap()["status"], "queued");

    // it is written down with its spend, and admitted again with it after a restart
    let written: Vec<Value> = serde_json::from_slice(&std::fs::read(&file).unwrap()).unwrap();
    assert_eq!(written, vec![json!({ "payload": hx(&exit.payload), "announce": { "scheme": 1, "ephemeralPublicKey": key, "viewTag": "0x7f" } })]);
    let mut again = Leader::<Sham>::with_mempool_file(chain(), UNCAPPED, path);
    admin(&mut again, "/landed", json!({ "publicValues": first["publicValues"], "lists": first["lists"] })).unwrap();
    assert_eq!(admin(&mut again, "/restore", json!({})).unwrap(), json!({ "restored": 1, "refused": [] }));

    // the block that takes the spend names the announcement with its exit's asset and address
    let b = build_and_land(&mut again, json!({ "time": T1 + 60, "feeTo": hx(&TIPS) }));
    assert_eq!(b["includes"], json!([exit.id()]));
    assert_eq!(b["announces"], json!([{ "asset": hx(&ETH_ASSET), "exitTo": hx(&one_time), "announce": { "scheme": 1, "ephemeralPublicKey": key, "viewTag": "0x7f" } }]));
    let _ = std::fs::remove_file(&file);
}

// ──────────────────── a verifier that panics, a full mempool, receipts kept ────────────────────

/// `Sham` under another id, whose verifier panics on a proof one byte longer than Sham's: what no prover can prove past.
struct Touchy;

impl Relation for Touchy {
    const ID: [u8; 32] = [0x70; 32];

    fn canonical(w: &[u8; 32]) -> bool {
        Sham::canonical(w)
    }

    fn node(a: &[u8; 32], b: &[u8; 32]) -> [u8; 32] {
        Sham::node(a, b)
    }

    fn zeros() -> &'static [[u8; 32]; TREE_DEPTH + 1] {
        Sham::zeros()
    }

    fn verify(publics: &[[u8; 32]; tacit_block_v2::PUBLICS], proof: &[u8]) -> bool {
        assert!(proof.len() != 33, "a verifier that stops");
        Sham::verify(publics, proof)
    }
}

/// `m`'s bytes with a proof `Touchy`'s verifier panics on.
fn touchy(m: &Made) -> Vec<u8> {
    let memos = m.s.out.map(|o| if o == Z { vec![0u8; MEMO_LEN] } else { memo_of(&o) });
    forced_payload(&m.s, &[m.si.proof.as_slice(), &[0]].concat(), [&memos[0], &memos[1]], &m.si.data)
}

#[test]
fn a_spend_whose_check_panics_is_refused_at_admission_and_never_built_past() {
    let mut l = Leader::<Touchy>::with_mempool_file(chain(), UNCAPPED, None);
    let call = |l: &mut Leader<Touchy>, path: &str, body: Value, admin: bool| l.handle("POST", path, &body, T1, admin, if admin { None } else { CLIENT });
    let ds = [deposit(ETH_ASSET, 1, 5_000_000_000, 1), deposit(TAC_ASSET, 2, 1_000_000_000, 2)];
    for d in &ds {
        call(&mut l, "/spend", json!({ "payload": hx(&d.payload) }), false).unwrap();
    }
    let kept: Vec<Value> = ds.iter().map(|d| json!({ "record": hx(&d.record()), "refund": hx(&REFUND), "reclaimAt": T1 + 7 * DAY })).collect();
    call(&mut l, "/deposited", json!({ "deposits": kept }), true).unwrap();
    let b = call(&mut l, "/build", json!({ "time": T1, "feeTo": hx(&TIPS) }), true).unwrap();
    call(&mut l, "/landed", json!({ "publicValues": b["publicValues"], "lists": b["lists"] }), true).unwrap();
    let r1 = l.node().state.notes.root;

    // the node's own check panics as the block program's does
    let bad = send(ETH_ASSET, r1, 1, 20, 1_000, 20);
    let poisoned = touchy(&bad);
    let parts = forced_parts(&poisoned).unwrap();
    let proof = poisoned[parts.proof.0..parts.proof.1].to_vec();
    assert_eq!(proof.len(), 33);
    assert!(std::panic::catch_unwind(|| Remembered::<Touchy>::verify(&parts.publics, &proof)).is_err(), "not taken for a refusal");
    // admission refuses it for good, as a proof that does not verify
    let e = call(&mut l, "/spend", json!({ "payload": hx(&touchy(&bad)) }), false).unwrap_err();
    assert!(e.1.contains("does not verify"), "{e:?}");
    let id = hex::encode(payload_hash(&touchy(&bad)));
    assert_eq!(l.handle("GET", &format!("/receipt/{id}"), &Value::Null, T1, false, CLIENT).unwrap()["status"], "refused");

    // posted to the queue, it is not passed over as though refused: the block that reads it is not built, and the error names it
    let good = send(ETH_ASSET, r1, 1, 21, 1_000, 21);
    call(&mut l, "/spend", json!({ "payload": hx(&good.payload) }), false).unwrap();
    let poison = touchy(&send(TAC_ASSET, r1, 2, 22, 1_000_000, 22));
    call(&mut l, "/queued", json!({ "entries": [{ "index": 0, "payload": hx(&poison), "by": hx(&BOB) }] }), true).unwrap();
    let e = call(&mut l, "/build", json!({ "time": T1 + 60, "take": 1 }), true).unwrap_err();
    assert!(e.1.contains("the queue's entry 0 stops the block program"), "{e:?}");
    // the spend waiting is kept, and a block that reads none of the queue takes it
    let b = call(&mut l, "/build", json!({ "time": T1 + 60, "take": 0 }), true).unwrap();
    assert_eq!(b["includes"], json!([good.id()]));
    assert_eq!(BlockIn::from_bytes(&hexb(&b["input"])).map(|i| run::<Touchy>(&i.to_bytes()).is_ok()), Some(true));
}

#[test]
fn a_full_mempool_takes_a_spend_only_in_place_of_one_worth_less() {
    let (mut l, r1) = with_notes();
    admin(&mut l, "/fee", json!({ "feeTo": hx(&TIPS), "weights": ["10000000000", null, null, null] })).unwrap();
    // 512 deposits already on Ethereum, which tip nothing
    let ds: Vec<Made> = (0..512u32).map(|i| deposit(ETH_ASSET, 1000 + i, 1_000_000, (i % 250) as u8)).collect();
    known(&mut l, &ds.iter().collect::<Vec<_>>(), T1 + 7 * DAY);
    for d in &ds {
        assert_eq!(admin(&mut l, "/spend", json!({ "payload": hx(&d.payload) })).unwrap()["status"], "queued");
    }
    let more = deposit(ETH_ASSET, 2000, 1_000_000, 1);
    known(&mut l, &[&more], T1 + 7 * DAY);
    assert!(admin(&mut l, "/spend", json!({ "payload": hx(&more.payload) })).unwrap_err().1.contains("the mempool is full"), "worth no more than the least");
    // one that tips takes the place of the last of those worth least
    let eth = l.node().state.pools[0];
    let tips = send(ETH_ASSET, r1, 1, 2001, fee_for_tip(&eth, 0, 100, true).unwrap(), 9);
    assert_eq!(submit(&mut l, &tips).unwrap()["status"], "queued");
    let out = &ds[511];
    let r = get(&mut l, &format!("/receipt/{}", out.id()));
    assert_eq!(r["status"], "refused");
    assert!(r["error"].as_str().unwrap().contains("took its place"));
    let waiting = held(&mut l).as_array().unwrap().clone();
    assert_eq!(waiting.len(), 512);
    assert!(waiting.contains(&json!(tips.id())) && !waiting.contains(&json!(out.id())) && waiting.contains(&json!(ds[0].id())));
    // not refused for good: once there is room it is taken again
    admin(&mut l, "/drop", json!({ "ids": [ds[0].id()] })).unwrap();
    assert_eq!(admin(&mut l, "/spend", json!({ "payload": hx(&out.payload) })).unwrap()["status"], "queued");
}

#[test]
fn receipts_are_bounded_and_a_waiting_spends_is_kept() {
    let (mut l, r1) = with_notes();
    let waiting = send(ETH_ASSET, r1, 1, 30, 1_000, 30);
    submit(&mut l, &waiting).unwrap();
    let junk = |i: u32| [b"junk".as_slice(), &i.to_be_bytes()].concat();
    for i in 0..33_000u32 {
        assert!(admin(&mut l, "/spend", json!({ "payload": hx(&junk(i)) })).is_err());
    }
    let receipt = |l: &mut Leader<Sham>, p: &[u8]| l.handle("GET", &format!("/receipt/{}", hex::encode(payload_hash(p))), &Value::Null, T1, false, CLIENT);
    assert_eq!(receipt(&mut l, &junk(0)).unwrap_err().0, 404, "the oldest let go");
    assert_eq!(receipt(&mut l, &junk(32_999)).unwrap()["status"], "refused");
    assert_eq!(receipt(&mut l, &waiting.payload).unwrap()["status"], "queued", "the waiting spend's kept, though older");
}

// ──────────────────── the HTTP side ────────────────────

use crate::http::{client_of, ClientRule, Limits};
use crate::serve::{holds_token, serve_on, Settings};
use std::io::{Read as _, Write as _};
use std::net::{IpAddr, SocketAddr, TcpListener, TcpStream};
use std::time::{Duration, Instant};

/// A leader served on a port of its own, from a thread that runs until the tests end.
fn served(token: Option<&str>, limits: Limits) -> SocketAddr {
    served_for_peers(token, None, limits)
}

fn served_for_peers(token: Option<&str>, peer_token: Option<&str>, limits: Limits) -> SocketAddr {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = listener.local_addr().unwrap();
    let leader = Leader::<Sham>::with_mempool_file(chain(), UNCAPPED, None);
    let settings = Settings { token: token.map(String::from), peer_token: peer_token.map(String::from), limits };
    std::thread::spawn(move || serve_on(listener, leader, settings));
    addr
}

/// What comes back on `s` until it closes or `wait` passes.
fn read_all(s: &mut TcpStream, wait: Duration) -> String {
    let until = Instant::now() + wait;
    let mut got = vec![];
    let mut buf = [0u8; 4096];
    while Instant::now() < until {
        s.set_read_timeout(Some(until.saturating_duration_since(Instant::now()).max(Duration::from_millis(1)))).unwrap();
        match s.read(&mut buf) {
            Ok(0) | Err(_) => break,
            Ok(n) => got.extend_from_slice(&buf[..n]),
        }
    }
    String::from_utf8_lossy(&got).into_owned()
}

/// Sends `raw` on a new connection: → what came back by the time it closed (or `wait` passed).
fn exchange(addr: SocketAddr, raw: &[u8], wait: Duration) -> String {
    let mut s = TcpStream::connect(addr).unwrap();
    s.write_all(raw).unwrap();
    read_all(&mut s, wait)
}

fn status(resp: &str) -> u16 {
    resp.split(' ').nth(1).and_then(|c| c.parse().ok()).unwrap_or(0)
}

const SECOND: Duration = Duration::from_secs(1);

#[test]
fn the_leaders_routes_need_its_token_and_none_set_means_no_one() {
    let reset = |auth: &str| format!("POST /reset HTTP/1.1\r\nHost: n\r\n{auth}Content-Length: 2\r\nConnection: close\r\n\r\n{{}}");
    let open = served(None, Limits::default());
    assert_eq!(status(&exchange(open, reset("").as_bytes(), 5 * SECOND)), 403, "a loopback caller is no one's admin");
    assert_eq!(status(&exchange(open, reset("Authorization: Bearer \r\n").as_bytes(), 5 * SECOND)), 403);
    assert_eq!(status(&exchange(open, b"GET /state HTTP/1.1\r\nConnection: close\r\n\r\n", 5 * SECOND)), 200, "what anyone may ask, answered");
    let kept = served(Some("tok-en"), Limits::default());
    assert_eq!(status(&exchange(kept, reset("").as_bytes(), 5 * SECOND)), 403);
    assert_eq!(status(&exchange(kept, reset("Authorization: Bearer tok-eN\r\n").as_bytes(), 5 * SECOND)), 403);
    assert_eq!(status(&exchange(kept, reset("Authorization: Bearer tok-en\r\n").as_bytes(), 5 * SECOND)), 200);
    assert!(holds_token(Some("Bearer t"), "t") && !holds_token(Some("Bearer t "), "t") && !holds_token(Some("t"), "t") && !holds_token(None, "t"));
}

#[test]
fn a_body_that_is_not_json_is_refused_as_that() {
    let addr = served(Some("tok"), Limits::default());
    let r = exchange(addr, b"POST /spend HTTP/1.1\r\nHost: n\r\nContent-Length: 3\r\nConnection: close\r\n\r\n{{{", 5 * SECOND);
    assert_eq!(status(&r), 400);
    assert!(r.contains("the body is not JSON") && r.contains("X-Content-Type-Options: nosniff\r\n"), "{r}");
}

#[test]
fn the_waiting_spends_go_to_the_leader_and_to_a_peer_that_holds_its_token_and_no_one_else() {
    let get = |auth: &str| format!("GET /spends HTTP/1.1\r\nHost: n\r\n{auth}Connection: close\r\n\r\n");
    let none = served_for_peers(Some("lead"), None, Limits::default());
    assert_eq!(status(&exchange(none, get("").as_bytes(), 5 * SECOND)), 404, "no token, no caller");
    assert_eq!(status(&exchange(none, get("Authorization: Bearer peer\r\n").as_bytes(), 5 * SECOND)), 404, "no peer token is set");
    assert_eq!(status(&exchange(none, get("Authorization: Bearer lead\r\n").as_bytes(), 5 * SECOND)), 200, "the leader's own token reads them");
    let kept = served_for_peers(Some("lead"), Some("peer-tok"), Limits::default());
    assert_eq!(status(&exchange(kept, get("").as_bytes(), 5 * SECOND)), 404);
    assert_eq!(status(&exchange(kept, get("Authorization: Bearer peer-toK\r\n").as_bytes(), 5 * SECOND)), 404);
    let ok = exchange(kept, get("Authorization: Bearer peer-tok\r\n").as_bytes(), 5 * SECOND);
    assert_eq!(status(&ok), 200);
    assert!(ok.contains("\"spends\":[]"), "an empty mempool lists none: {ok}");
    // the peer token is no leader's token: it builds nothing
    let reset = "POST /reset HTTP/1.1\r\nHost: n\r\nAuthorization: Bearer peer-tok\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}";
    assert_eq!(status(&exchange(kept, reset.as_bytes(), 5 * SECOND)), 403);
}

#[test]
fn a_slow_or_oversized_request_holds_up_only_its_own_connection() {
    let limits = Limits { head_time: Duration::from_millis(400), idle_time: Duration::from_millis(600), body_time: Duration::from_millis(400), body_bytes: 1000, ..Limits::default() };
    let addr = served(None, limits);
    // a head that never ends, and a connection that never sends: neither stops another being answered, and each is closed in time
    let mut slow = TcpStream::connect(addr).unwrap();
    slow.write_all(b"GET /state HTTP/1.1\r\nX-Slow: ").unwrap();
    let mut idle = TcpStream::connect(addr).unwrap();
    let t0 = Instant::now();
    assert_eq!(status(&exchange(addr, b"GET /state HTTP/1.1\r\nConnection: close\r\n\r\n", 5 * SECOND)), 200);
    assert!(t0.elapsed() < Duration::from_millis(350), "answered while the others wait");
    assert_eq!(status(&read_all(&mut slow, 5 * SECOND)), 408);
    assert_eq!(read_all(&mut idle, 5 * SECOND), "", "an idle connection is closed with nothing said");
    // a body that never comes whole
    let mut stalled = TcpStream::connect(addr).unwrap();
    stalled.write_all(b"POST /spend HTTP/1.1\r\nContent-Length: 100\r\n\r\n{\"pay").unwrap();
    assert_eq!(status(&read_all(&mut stalled, 5 * SECOND)), 408);
    // a header past the head's bound, a body past the body's, and both ways of sending a body at once
    let long = format!("GET /state HTTP/1.1\r\nX-Long: {}\r\n\r\n", "a".repeat(20 << 10));
    assert_eq!(status(&exchange(addr, long.as_bytes(), 5 * SECOND)), 431);
    assert_eq!(status(&exchange(addr, b"POST /spend HTTP/1.1\r\nContent-Length: 1001\r\n\r\n", 5 * SECOND)), 413);
    assert_eq!(status(&exchange(addr, b"POST /spend HTTP/1.1\r\nContent-Length: 3\r\nTransfer-Encoding: chunked\r\n\r\n0\r\n\r\n", 5 * SECOND)), 400);
    assert_eq!(status(&exchange(addr, b"GET /state HTTP/2.0\r\n\r\n", 5 * SECOND)), 505);
}

#[test]
fn requests_are_kept_alive_read_chunked_and_bounded_by_connection() {
    let addr = served(None, Limits { connections: 3, local_connections: 0, ..Limits::default() });
    // two requests on one connection, the first's body chunked and after a 100 Continue, the second closing it
    let mut s = TcpStream::connect(addr).unwrap();
    s.write_all(b"POST /spend HTTP/1.1\r\nExpect: 100-continue\r\nTransfer-Encoding: chunked\r\n\r\n").unwrap();
    let mut first = [0u8; 25];
    s.read_exact(&mut first).unwrap();
    assert_eq!(&first, b"HTTP/1.1 100 Continue\r\n\r\n");
    s.write_all(b"e\r\n{\"payload\":\"0x\r\n3\r\n00\"\r\n1\r\n}\r\n0\r\n\r\nGET /state HTTP/1.1\r\nConnection: close\r\n\r\n").unwrap();
    let both = read_all(&mut s, 5 * SECOND);
    let answers: Vec<&str> = both.split("HTTP/1.1 ").skip(1).collect();
    assert_eq!(answers.len(), 2, "{both}");
    assert!(answers[0].starts_with("400") && answers[0].contains("not a spend's bytes"), "the body was read whole: {}", answers[0]);
    assert!(answers[1].starts_with("200") && answers[1].contains("\"height\":0"));
    // with three open, a fourth is turned away, and taken once one closes
    drop(s);
    std::thread::sleep(Duration::from_millis(200));
    let held: Vec<TcpStream> = (0..3).map(|_| TcpStream::connect(addr).unwrap()).collect();
    std::thread::sleep(Duration::from_millis(200));
    let mut fourth = TcpStream::connect(addr).unwrap();
    assert_eq!(status(&read_all(&mut fourth, 5 * SECOND)), 503);
    drop(held);
    std::thread::sleep(Duration::from_millis(200));
    assert_eq!(status(&exchange(addr, b"GET /state HTTP/1.1\r\nConnection: close\r\n\r\n", 5 * SECOND)), 200);
}

#[test]
fn a_client_is_read_from_the_proxys_own_entry_only() {
    let peer: IpAddr = "10.1.2.3".parse().unwrap();
    let h = |pairs: &[(&str, &str)]| pairs.iter().map(|(n, v)| (n.to_string(), v.to_string())).collect::<Vec<_>>();
    let ip = |s: &str| s.parse::<IpAddr>().unwrap();
    let forged = h(&[("True-Client-IP", "1.1.1.1"), ("X-Forwarded-For", "9.9.9.9, 8.8.8.8")]);
    assert_eq!(client_of(&forged, peer, &ClientRule::Direct, None), peer, "no header is read unless the node is told it is behind a proxy");
    assert_eq!(client_of(&forged, peer, &ClientRule::Forwarded, None), ip("8.8.8.8"), "the entry the proxy added, never True-Client-IP");
    // on Render: Cloudflare adds the client, Render the Cloudflare address it came from
    assert_eq!(client_of(&h(&[("X-Forwarded-For", "9.9.9.9, 8.8.8.8, 162.158.1.1")]), peer, &ClientRule::Forwarded, None), ip("8.8.8.8"));
    assert_eq!(client_of(&h(&[("X-Forwarded-For", "9.9.9.9"), ("x-forwarded-for", "8.8.4.4")]), peer, &ClientRule::Forwarded, None), ip("8.8.4.4"));
    assert_eq!(client_of(&h(&[("X-Forwarded-For", "not an address")]), peer, &ClientRule::Forwarded, None), peer);
    assert_eq!(client_of(&h(&[]), peer, &ClientRule::Forwarded, None), peer);
    let one = ClientRule::Header("CF-Connecting-IP".into());
    assert_eq!(client_of(&h(&[("cf-connecting-ip", "8.8.8.8"), ("X-Forwarded-For", "1.1.1.1")]), peer, &one, None), ip("8.8.8.8"));
    assert_eq!(client_of(&h(&[("cf-connecting-ip", "8.8.8.8"), ("cf-connecting-ip", "7.7.7.7")]), peer, &one, None), peer, "one header, once");
    // with a secret named, the header is read only from a request that holds it: any other caller is its own address
    assert_eq!(client_of(&h(&[("cf-connecting-ip", "8.8.8.8")]), peer, &one, Some("s3cret")), peer, "no secret, no identity from the header");
    assert_eq!(client_of(&h(&[("cf-connecting-ip", "8.8.8.8"), ("x-tacit-proxy", "wrong")]), peer, &one, Some("s3cret")), peer);
    assert_eq!(client_of(&h(&[("cf-connecting-ip", "8.8.8.8"), ("X-Tacit-Proxy", "s3cret")]), peer, &one, Some("s3cret")), ip("8.8.8.8"));
    // an IPv6 client is its /64; an IPv4 one mapped into IPv6 is itself
    assert_eq!(client_of(&h(&[("X-Forwarded-For", "2001:db8:1:2:3:4:5:6")]), peer, &ClientRule::Forwarded, None), ip("2001:db8:1:2::"));
    assert_eq!(client_of(&[], ip("::ffff:10.1.2.3"), &ClientRule::Direct, None), peer);
}

#[test]
fn a_receipt_binds_the_spend_and_says_building_only_while_its_block_is_built() {
    let (mut l, r1) = with_notes();
    let m = send(ETH_ASSET, r1, 1, 40, 1_000, 40);
    let q = submit(&mut l, &m).unwrap();
    assert_eq!(q["status"], "queued");
    assert_eq!(q["id"], m.id());
    assert_eq!(q["expectedHeight"], l.node().height() + 1);
    assert_eq!(q["anchor"], hx(&r1));
    assert_eq!(q["nullifiers"], json!([hx(&nfk(1))]));
    assert_eq!(q["outputs"], json!([hx(&leaf(40))]));
    assert_eq!(q["checkedOnState"], hx(&l.node().state.digest()));
    let built = l.handle("POST", "/build", &json!({ "time": T1 + 60 }), T1 + 60, true, None).unwrap();
    let b = get(&mut l, &format!("/receipt/{}", m.id()));
    assert_eq!(b["status"], "building");
    assert_eq!(b["blockState"], built["state"]);
    assert_eq!(b["expectedHeight"], built["height"]);
    assert_eq!(b["acceptedAt"], q["acceptedAt"]);
    // a resend is answered from the receipt, and a block built again without the spend (excluded) puts it back to queued
    assert_eq!(submit(&mut l, &m).unwrap()["status"], "building");
    l.handle("POST", "/build", &json!({ "time": T1 + 120, "exclude": [m.id()] }), T1 + 120, true, None).ok();
    let again = get(&mut l, &format!("/receipt/{}", m.id()));
    assert!(again["status"] == "queued" || again["status"] == "building");
}


#[test]
fn a_deposit_that_also_spends_a_note_tips_like_any_other_spend() {
    let (mut l, r1) = with_notes();
    admin(&mut l, "/fee", json!({ "feeTo": hx(&TIPS), "floors": ["700", null, null, null] })).unwrap();
    // a deposit already on Ethereum that also spends note 1, tipping nothing: the free pass is for a deposit alone
    let both = make(ETH_ASSET, r1, [nfk(1), Z], [leaf(60), Z], [1_000_000, 0, 0], Dest::None, [1_000_000, 0], 60);
    known(&mut l, &[&both], T1 + 7 * DAY);
    let e = submit(&mut l, &both).unwrap_err();
    assert!(e.contains("less than the 700 this leader takes"), "{e}");
    let alone = deposit(ETH_ASSET, 61, 1_000_000, 61);
    known(&mut l, &[&alone], T1 + 7 * DAY);
    assert_eq!(submit(&mut l, &alone).unwrap()["status"], "queued", "a deposit alone is still tip-free");
}

#[test]
fn one_client_address_holds_only_so_many_places_in_the_mempool() {
    let (mut l, _r1) = with_notes();
    let ds: Vec<Made> = (0..17u32).map(|i| deposit(ETH_ASSET, 3000 + i, 1_000_000, i as u8)).collect();
    known(&mut l, &ds.iter().collect::<Vec<_>>(), T1 + 7 * DAY);
    for d in &ds[..16] {
        assert_eq!(submit(&mut l, d).unwrap()["status"], "queued");
    }
    let e = submit(&mut l, &ds[16]).unwrap_err();
    assert!(e.contains("as many spends waiting as it may"), "{e}");
    // the leader's own (no client address) is not held to it
    assert_eq!(admin(&mut l, "/spend", json!({ "payload": hx(&ds[16].payload) })).unwrap()["status"], "queued");
}

#[test]
fn the_mempool_says_what_its_ready_tips_are_worth_to_the_leader() {
    let (mut l, r1) = with_notes();
    let eth = l.node().state.pools[0];
    admin(&mut l, "/fee", json!({ "feeTo": hx(&TIPS), "weights": ["10000000000", null, null, null] })).unwrap();
    assert_eq!(get(&mut l, "/mempool?safeUntil=0")["readyWorth"], "0");
    let low = send(ETH_ASSET, r1, 1, 70, fee_for_tip(&eth, 0, 100, true).unwrap(), 70);
    let high = send(ETH_ASSET, r1, 9, 71, fee_for_tip(&eth, 0, 5_000, true).unwrap(), 71);
    submit(&mut l, &low).unwrap();
    submit(&mut l, &high).unwrap();
    // 5,000 units and 100 units of ETH at 1e10 wei each
    assert_eq!(get(&mut l, "/mempool?safeUntil=0")["readyWorth"], "51000000000000");
    assert_eq!(get(&mut l, "/mempool?safeUntil=0&max=1")["readyWorth"], "50000000000000");
}

#[test]
fn the_address_file_is_held_to_the_cap_as_the_book_is() {
    use sha2::{Digest, Sha256};
    let path = std::env::temp_dir().join(format!("tacit-node-v2-addresses-cap-{}.txt", std::process::id()));
    let _ = std::fs::remove_file(&path);
    let path = Some(path.to_string_lossy().to_string());
    let whole = |n: u32| {
        let mut b = vec![0u8; crate::addresses::ADDRESS_LEN];
        b[0] = 1;
        b[1..5].copy_from_slice(&n.to_be_bytes());
        let sum = Sha256::new().chain_update(b"tacit-v2-address").chain_update(&b[..b.len() - 4]).finalize();
        let at = b.len() - 4;
        b[at..].copy_from_slice(&sum[..4]);
        format!("tacit2:{}", hex::encode(b))
    };
    let lines = |p: &Option<String>| std::fs::read_to_string(p.as_ref().unwrap()).unwrap().lines().count();
    let mut book = crate::addresses::Book::open(path.clone(), 3);
    for n in 0..40 {
        book.post(&whole(n)).unwrap();
        assert!(lines(&path) <= 6, "the file passed twice the cap: {} lines", lines(&path));
    }
    assert_eq!(book.len(), 3);
    // a start reads the live addresses alone, the newest, and writes the file down to them
    let again = crate::addresses::Book::open(path.clone(), 3);
    assert_eq!(again.len(), 3);
    assert!(again.get(&format!("tacit2:{}", hex::encode(crate::addresses::fingerprint(&crate::addresses::parse(&whole(39)).unwrap()).unwrap()))).is_ok());
    // history longer than the cap, and a line no address could fill, are read past and written away
    let mut text = String::new();
    for n in 100..130 {
        text += &whole(n);
        text += "\n";
    }
    text += &"z".repeat(100_000);
    text += "\n";
    std::fs::write(path.as_ref().unwrap(), text).unwrap();
    let shrunk = crate::addresses::Book::open(path.clone(), 3);
    assert_eq!(shrunk.len(), 3);
    assert_eq!(lines(&path), 3, "the file is written again with the live addresses alone");
    // an address the node cannot keep is refused, not taken
    let mut broken = crate::addresses::Book::open(Some("/nonexistent-dir/addresses.txt".into()), 3);
    assert_eq!(broken.post(&whole(1)).unwrap_err().0, 503);
    let _ = std::fs::remove_file(path.unwrap());
}

#[test]
fn restore_distinguishes_a_peer_landing_from_a_conflicting_spend() {
    let mut peer = Leader::<Sham>::with_mempool_file(chain(), UNCAPPED, None);
    let d = deposit(ETH_ASSET, 1, 5_000_000_000, 1);
    known(&mut peer, &[&d], T1 + 7 * DAY);
    submit(&mut peer, &d).unwrap();
    let first = build_and_land(&mut peer, json!({ "time": T1 }));
    let root = peer.node().state.notes.root;
    let paid = send(ETH_ASSET, root, 1, 60, 1_000, 60);
    let conflict = send(ETH_ASSET, root, 1, 61, 1_000, 61);
    let partial = make(ETH_ASSET, root, [nfk(1), Z], [leaf(60), leaf(62)], [0, 0, 1_000], Dest::None, [0, 0], 62);
    submit(&mut peer, &paid).unwrap();
    let second = build_and_land(&mut peer, json!({ "time": T1 + 60 }));
    let later = deposit(TAC_ASSET, 3, 1_000_000_000, 3);
    known(&mut peer, &[&later], T1 + 7 * DAY);
    submit(&mut peer, &later).unwrap();
    let third = build_and_land(&mut peer, json!({ "time": T1 + 120 }));

    let (start, end) = forced_parts(&paid.payload).unwrap().proof;
    let mut bad_proof = paid.clone();
    bad_proof.payload[start] ^= 1;
    let mut bad_memo = paid.clone();
    bad_memo.payload[end] ^= 1;
    for (saved, expected) in [
        (&paid, Some(2)), (&conflict, None), (&partial, None),
        (&bad_proof, None), (&bad_memo, None), (&d, Some(1)),
    ] {
        let file = std::env::temp_dir().join(format!("tacit-peer-{}-{}.json", std::process::id(), saved.id()));
        std::fs::write(&file, json!([hx(&saved.payload)]).to_string()).unwrap();
        let mut a = Leader::<Sham>::with_mempool_file(chain(), UNCAPPED, Some(file.to_string_lossy().into_owned()));
        for b in [&first, &second, &third] {
            admin(&mut a, "/landed", json!({ "publicValues": b["publicValues"], "lists": b["lists"] })).unwrap();
        }
        let result = admin(&mut a, "/restore", json!({})).unwrap();
        let disk: Value = serde_json::from_slice(&std::fs::read(&file).unwrap()).unwrap();
        let receipt = get(&mut a, &format!("/receipt/{}", saved.id()));
        assert_eq!(held(&mut a), json!([]));
        if let Some(height) = expected {
            assert_eq!(receipt, json!({"id": saved.id(), "status": "landed", "height": height, "matched": "effects", "exact": true}));
            assert_eq!(result, json!({"restored": 0, "refused": []}));
            assert_eq!(submit(&mut a, saved).unwrap(), receipt);
            assert_eq!(disk, json!([]));
            // After another restart there is neither a receipt nor a saved copy.
            let mut empty = Leader::<Sham>::with_mempool_file(chain(), UNCAPPED, Some(file.to_string_lossy().into_owned()));
            for block in [&first, &second, &third] {
                admin(&mut empty, "/landed", json!({ "publicValues": block["publicValues"], "lists": block["lists"] })).unwrap();
            }
            admin(&mut empty, "/restore", json!({})).unwrap();
            let url = format!("/receipt/{}", saved.id());
            assert_eq!(empty.handle("GET", &url, &Value::Null, T1, false, CLIENT).unwrap_err().0, 404);
            assert_eq!(submit(&mut empty, saved).unwrap(), receipt);
            assert_eq!(get(&mut empty, &url), receipt);
            assert_eq!(held(&mut empty), json!([]));
            // Reset invalidates the match. After replaying only the deposit the send is eligible again.
            if height == 2 {
                admin(&mut empty, "/reset", json!({})).unwrap();
                admin(&mut empty, "/landed", json!({"publicValues":first["publicValues"],"lists":first["lists"]})).unwrap();
                assert_eq!(submit(&mut empty, saved).unwrap()["status"], "queued");
            }
        } else {
            assert_eq!(receipt["status"], "refused");
            assert_eq!(result["refused"].as_array().unwrap().len(), 1);
        }
        std::fs::remove_file(&file).unwrap();
    }
}

#[test]
fn a_peer_receipt_only_describes_effects_and_requires_every_output() {
    let (mut peer, root) = with_notes();
    let both = make(ETH_ASSET, root, [nfk(1), Z], [leaf(60), leaf(62)], [0, 0, 1_000], Dest::None, [0, 0], 62);
    let subset = send(ETH_ASSET, root, 1, 60, 1_000, 60);
    let salt = send(ETH_ASSET, root, 1, 60, 1_000, 61);
    let mut online = with_notes().0;
    submit(&mut online, &both).unwrap();
    submit(&mut peer, &subset).unwrap();
    let b = build_and_land(&mut peer, json!({"time": T1+60}));
    assert!(!peer.node().blocks[1].anchors.contains(&root));
    admin(&mut online, "/landed", json!({"publicValues": b["publicValues"], "lists": b["lists"]})).unwrap();
    assert_eq!(get(&mut online, &format!("/receipt/{}", both.id()))["status"], "refused");
    assert_eq!(submit(&mut online, &salt).unwrap()["matched"], "effects");
    assert_ne!(salt.id(), subset.id());
    assert!(submit(&mut peer, &subset).unwrap().get("matched").is_none());

    let (mut other, _) = with_notes();
    submit(&mut other, &both).unwrap();
    build_and_land(&mut other, json!({"time": T1+60}));
    // Independently sorted output lists cannot prove that a particular payload landed.
    assert_eq!(submit(&mut other, &subset).unwrap()["matched"], "effects");
    let future = send(ETH_ASSET, other.node().state.notes.root, 1, 60, 1_000, 65);
    assert!(submit(&mut other, &future).is_err(), "an anchor first seen after this spend is invalid");
}

#[test]
fn a_peer_exit_or_move_needs_the_right_destination_and_amount() {
    for dest in [Dest::Address(BOB), Dest::Move { to: BOB, note: leaf(50) }] {
        let (mut peer, root) = with_notes();
        let paid = peer.node().state.pools[0].paid_out(0, 10_000_000);
        let withdrawal = |to, amount| make(ETH_ASSET, root, [nfk(1), Z], [Z; 2],
            [0, 10_000_000, MIN_FEE[0] as u64], to, [0, amount], 6);
        let m = withdrawal(dest.clone(), paid);
        submit(&mut peer, &m).unwrap();
        let b = build_and_land(&mut peer, json!({"time": T1+60}));
        for waiting in [true, false] {
            let (mut a, _) = with_notes();
            if waiting { submit(&mut a, &m).unwrap(); }
            admin(&mut a, "/landed", json!({"publicValues": b["publicValues"], "lists": b["lists"]})).unwrap();
            let r = submit(&mut a, &m).unwrap();
            assert_eq!(r, json!({"id": m.id(), "status": "landed", "height": 2, "matched": "effects", "exact": true}));
            assert!(submit(&mut a, &withdrawal(Dest::Address([7;20]), paid)).is_err());
            assert!(submit(&mut a, &withdrawal(dest.clone(), paid-1)).is_err());
            assert!(submit(&mut a, &withdrawal(Dest::Move { to: BOB, note: leaf(51) }, paid)).is_err());
            assert_eq!(held(&mut a), json!([]));
        }
    }
}

// ──────────────────── a restart: the start gate and receipts on disk ────────────────────

/// Files of this test's own in the temp folder, gone first.
fn temp_files(name: &str) -> (String, String) {
    let base = std::env::temp_dir().join(format!("tacit-node-v2-{name}-{}", std::process::id()));
    let (m, r) = (format!("{}.mempool.json", base.display()), format!("{}.receipts.json", base.display()));
    let _ = std::fs::remove_file(&m);
    let _ = std::fs::remove_file(&r);
    (m, r)
}

fn receipt_of(l: &mut Leader<Sham>, id: &str) -> Result<Value, (u16, String)> {
    l.handle("GET", &format!("/receipt/{id}"), &Value::Null, T1, false, CLIENT)
}

/// The bytes of `m` with its proof changed: a spend no relation takes.
fn wrong_proof(m: &Made) -> Vec<u8> {
    let mut proof = m.si.proof.clone();
    proof[0] ^= 1;
    let memos = m.s.out.map(|o| if o == Z { vec![0u8; MEMO_LEN] } else { memo_of(&o) });
    forced_payload(&m.s, &proof, [&memos[0], &memos[1]], &m.si.data)
}

#[test]
fn a_node_starting_takes_no_spend_until_the_chain_is_replayed_and_what_waited_restored() {
    let mut l = Leader::<Sham>::with_files(chain(), UNCAPPED, None, None, true);
    let d = deposit(ETH_ASSET, 1, 50_000_000, 1);
    assert!(l.starting());
    assert_eq!(get(&mut l, "/state")["starting"], true);
    // a spend, a forced spend's bytes, and a receipt the node does not know yet: retryable, nothing refused
    assert_eq!(submit_raw(&mut l, &d), Err((503, "starting".to_string())));
    assert_eq!(l.handle("POST", "/forced", &json!({ "payload": hx(&d.payload) }), T1, false, CLIENT), Err((503, "starting".to_string())));
    assert_eq!(receipt_of(&mut l, &d.id()), Err((503, "starting".to_string())));
    assert_eq!(admin(&mut l, "/spend", json!({ "payload": hx(&d.payload) })), Err((503, "starting".to_string())), "the leader's own too");
    // what is read of the chain is answered all the same
    get(&mut l, "/fee");
    get(&mut l, "/blocks?from=1");
    // (a 503 does not count against the sender's hour)
    for _ in 0..200 {
        assert_eq!(submit_raw(&mut l, &d).unwrap_err().0, 503);
    }
    assert_eq!(admin(&mut l, "/restore", json!({})).unwrap(), json!({ "restored": 0, "refused": [] }));
    assert!(!l.starting());
    assert_eq!(get(&mut l, "/state")["starting"], false);
    assert_eq!(submit(&mut l, &d).unwrap()["status"], "queued", "the resend is taken");
    // a reset replays the chain again from genesis: starting again until the next /restore, which admits what waited
    admin(&mut l, "/reset", json!({})).unwrap();
    assert!(l.starting());
    assert_eq!(receipt_of(&mut l, &d.id()), Err((503, "starting".to_string())), "kept to be admitted again: not a 404");
    let e = deposit(TAC_ASSET, 2, 10_000_000, 2);
    assert_eq!(submit_raw(&mut l, &e).unwrap_err().0, 503);
    assert_eq!(admin(&mut l, "/restore", json!({})).unwrap()["restored"], 1);
    assert_eq!(receipt_of(&mut l, &d.id()).unwrap()["status"], "queued");
    assert_eq!(submit(&mut l, &e).unwrap()["status"], "queued");
    // a node made to take spends at once (no leader replays into it) does
    let mut open = Leader::<Sham>::with_files(chain(), UNCAPPED, None, None, false);
    assert!(!open.starting());
    assert_eq!(submit(&mut open, &d).unwrap()["status"], "queued");
}

fn submit_raw(l: &mut Leader<Sham>, m: &Made) -> Result<Value, (u16, String)> {
    l.handle("POST", "/spend", &json!({ "payload": hx(&m.payload) }), T1, false, CLIENT)
}

/// The live chain of the 12-20 restart, in small: DAI capped at 1,500 for block 1 (which fills it to 1,000), raised to 5,000 for block 2
/// (to 2,000). → the two landings as the leader replays them from its archive, and the caps in force now.
fn capped_then_raised() -> (Vec<Value>, Value) {
    let mut live = Leader::<Sham>::with_mempool_file(chain(), [NO_CAP, NO_CAP, 1_500, NO_CAP], None);
    let (a, b) = (deposit(DAI_ASSET, 1, 1_000, 1), deposit(DAI_ASSET, 2, 1_000, 2));
    known(&mut live, &[&a, &b], T1 + 7 * DAY);
    submit(&mut live, &a).unwrap();
    let one = build_and_land(&mut live, json!({ "time": T1 }));
    let none = NO_CAP.to_string();
    let caps = json!([none, none, "5000", none]);
    admin(&mut live, "/caps", json!({ "caps": caps })).unwrap();
    submit(&mut live, &b).unwrap();
    let two = build_and_land(&mut live, json!({ "time": T1 + 60, "caps": caps }));
    assert_eq!(two["includes"], json!([b.id()]));
    let landed = [one, two].iter().map(|b| json!({ "publicValues": b["publicValues"], "lists": b["lists"] })).collect();
    (landed, caps)
}

#[test]
fn the_12_20_restart_a_deposit_posted_before_the_replay_ends_is_answered_starting_and_its_resend_lands() {
    let (landed, caps) = capped_then_raised();
    let now_caps = [NO_CAP, NO_CAP, 5_000, NO_CAP];
    // the user's deposit: 1,000 DAI, within today's cap (2,000 + 1,000 of 5,000), past block 1's (1,000 + 1,000 of 1,500)
    let user = deposit(DAI_ASSET, 3, 1_000, 3);

    // before this change: the node took the spend against the genesis it had not replayed yet, and the replay of block 1 refused it for
    // good (block 1's cap), so a resend was refused too, and a restart after made its receipt a 404
    let mut was = Leader::<Sham>::with_mempool_file(chain(), now_caps, None);
    assert_eq!(submit(&mut was, &user).unwrap()["status"], "queued", "taken while the chain was not replayed");
    admin(&mut was, "/landed", landed[0].clone()).unwrap();
    let r = get(&mut was, &format!("/receipt/{}", user.id()));
    assert_eq!(r["status"], "refused");
    assert!(r["error"].as_str().unwrap().contains("past the asset's cap"), "{r}");
    admin(&mut was, "/landed", landed[1].clone()).unwrap();
    known(&mut was, &[&user], T1 + 7 * DAY);
    assert!(submit(&mut was, &user).unwrap_err().contains("past the asset's cap"), "refused for good, though it fits the chain as it is");

    // now: serving, a spend that waited before the restart in the mempool file, the user's spend posted before the replay ends
    let (mempool, receipts) = temp_files("restart-12-20");
    let waited = deposit(DAI_ASSET, 4, 500, 4);
    std::fs::write(&mempool, serde_json::to_vec(&json!([hx(&waited.payload)])).unwrap()).unwrap();
    let mut l = Leader::<Sham>::with_files(chain(), now_caps, Some(mempool.clone()), Some(receipts.clone()), true);
    assert_eq!(submit_raw(&mut l, &user), Err((503, "starting".to_string())), "the node is not caught up: send it again later");
    assert_eq!(receipt_of(&mut l, &user.id()), Err((503, "starting".to_string())), "and its receipt is not a 404 meanwhile");
    // the replay (its deposit mined meanwhile and told to the node), then the restore
    admin(&mut l, "/landed", landed[0].clone()).unwrap();
    assert_eq!(submit_raw(&mut l, &user).unwrap_err().0, 503, "still replaying");
    admin(&mut l, "/landed", landed[1].clone()).unwrap();
    known(&mut l, &[&user, &waited], T1 + 7 * DAY);
    assert_eq!(admin(&mut l, "/restore", json!({})).unwrap(), json!({ "restored": 1, "refused": [] }));
    // the page's resend is taken and waits, and the next block takes it in
    assert_eq!(submit(&mut l, &user).unwrap()["status"], "queued");
    assert_eq!(held(&mut l), json!([waited.id(), user.id()]));
    let b = build_and_land(&mut l, json!({ "time": T1 + 120, "caps": caps }));
    let mut includes: Vec<String> = b["includes"].as_array().unwrap().iter().map(|v| v.as_str().unwrap().to_string()).collect();
    includes.sort();
    let mut want = vec![user.id(), waited.id()];
    want.sort();
    assert_eq!(includes, want);
    assert_eq!(get(&mut l, &format!("/receipt/{}", user.id()))["status"], "landed");
    assert_eq!(get(&mut l, "/state")["pools"][2]["pool"], "3500");
    // and a restart after keeps its receipt: landed, not a 404
    l.flush(T1);
    let mut again = Leader::<Sham>::with_files(chain(), now_caps, Some(mempool.clone()), Some(receipts.clone()), true);
    assert_eq!(receipt_of(&mut again, &user.id()).unwrap()["status"], "landed", "answered while starting too");
    let _ = std::fs::remove_file(&mempool);
    let _ = std::fs::remove_file(&receipts);
}

#[test]
fn final_receipts_and_permanent_refusals_outlive_a_restart_and_the_rest_is_checked_again() {
    let (mempool, receipts) = temp_files("receipts-restart");
    let caps = [NO_CAP, NO_CAP, 1_500, NO_CAP];
    let mut l = Leader::<Sham>::with_files(chain(), caps, Some(mempool.clone()), Some(receipts.clone()), true);
    admin(&mut l, "/restore", json!({})).unwrap();
    // two deposits that fit the cap alone, not together: one lands, the other is refused when the block lands (a refusal the chain may undo)
    let (a, b) = (deposit(DAI_ASSET, 1, 1_000, 1), deposit(DAI_ASSET, 2, 1_000, 2));
    known(&mut l, &[&a, &b], T1 + 7 * DAY);
    submit(&mut l, &a).unwrap();
    submit(&mut l, &b).unwrap();
    let block = build_and_land(&mut l, json!({ "time": T1 }));
    let (went, left) = if block["includes"] == json!([a.id()]) { (&a, &b) } else { (&b, &a) };
    assert_eq!(get(&mut l, &format!("/receipt/{}", left.id()))["status"], "refused");
    // a spend whose proof does not verify (refused for good, whatever the chain does), and one that waits
    let bad = wrong_proof(&deposit(ETH_ASSET, 3, 1_000_000, 3));
    let bad_id = hex::encode(payload_hash(&bad));
    let why = admin(&mut l, "/spend", json!({ "payload": hx(&bad) })).unwrap_err().1;
    assert!(why.contains("does not verify"), "{why}");
    let waiting = deposit(TAC_ASSET, 4, 10_000_000, 4);
    assert_eq!(submit(&mut l, &waiting).unwrap()["status"], "queued");
    l.flush(T1);
    let file: Value = serde_json::from_slice(&std::fs::read(&receipts).unwrap()).unwrap();
    assert!(file["receipts"].as_array().unwrap().iter().all(|r| r["status"] == "landed" || r["status"] == "refused"), "a waiting spend's is made again by the restore");
    assert_eq!(file["refused"], json!([[bad_id, why]]), "only the permanent refusal is for good after a restart");

    // the restart: what was final is answered at once, while the node is still starting
    let mut l = Leader::<Sham>::with_files(chain(), caps, Some(mempool.clone()), Some(receipts.clone()), true);
    assert_eq!(receipt_of(&mut l, &went.id()).unwrap()["status"], "landed");
    let r = receipt_of(&mut l, &left.id()).unwrap();
    assert_eq!(r["status"], "refused");
    assert!(r["error"].as_str().unwrap().contains("no longer takeable"), "{r}");
    assert_eq!(receipt_of(&mut l, &bad_id).unwrap()["error"], why);
    assert_eq!(receipt_of(&mut l, &waiting.id()), Err((503, "starting".to_string())), "the restore may admit it again");
    admin(&mut l, "/landed", json!({ "publicValues": block["publicValues"], "lists": block["lists"] })).unwrap();
    known(&mut l, &[&left], T1 + 7 * DAY);
    assert_eq!(admin(&mut l, "/restore", json!({})).unwrap()["restored"], 1);
    assert_eq!(receipt_of(&mut l, &waiting.id()).unwrap()["status"], "queued");
    assert!(receipt_of(&mut l, &hex::encode(payload_hash(b"never sent"))).is_err_and(|(c, _)| c == 404), "an id never seen is a 404 once caught up");
    // the permanent refusal is answered from what was kept; the other is checked again on the chain as it is now, and taken once it fits
    assert_eq!(admin(&mut l, "/spend", json!({ "payload": hx(&bad) })).unwrap_err().1, why);
    let again = submit(&mut l, left).unwrap_err();
    assert!(again.starts_with("not takeable now") && again.contains("past the asset's cap"), "checked again: {again}");
    let none = NO_CAP.to_string();
    admin(&mut l, "/caps", json!({ "caps": [none, none, "2000", none] })).unwrap();
    assert_eq!(submit(&mut l, left).unwrap()["status"], "queued");
    let _ = std::fs::remove_file(&mempool);
    let _ = std::fs::remove_file(&receipts);
}

#[test]
fn the_receipts_kept_on_disk_are_bounded_and_written_at_most_so_often() {
    let (mempool, receipts) = temp_files("receipts-bound");
    let mut l = Leader::<Sham>::with_files(chain(), UNCAPPED, Some(mempool.clone()), Some(receipts.clone()), false);
    let junk = |i: u32| [b"junk".as_slice(), &i.to_be_bytes()].concat();
    let n = 4_200u32;
    for i in 0..n {
        assert!(l.handle("POST", "/spend", &json!({ "payload": hx(&junk(i)) }), T1, true, None).is_err());
    }
    // written once at the first change, and not again within TACIT_NODE_RECEIPTS_SECS
    let first: Value = serde_json::from_slice(&std::fs::read(&receipts).unwrap()).unwrap();
    assert_eq!(first["receipts"].as_array().unwrap().len(), 1);
    l.handle("GET", "/state", &Value::Null, T1 + 2, false, CLIENT).unwrap();
    let file: Value = serde_json::from_slice(&std::fs::read(&receipts).unwrap()).unwrap();
    assert_eq!(file["receipts"].as_array().unwrap().len(), 4_096, "the newest MAX_SAVED_RECEIPTS");
    assert!(file["refused"].as_array().unwrap().len() <= 4_096);
    let mut l = Leader::<Sham>::with_files(chain(), UNCAPPED, Some(mempool.clone()), Some(receipts.clone()), false);
    let id = |i: u32| hex::encode(payload_hash(&junk(i)));
    assert_eq!(receipt_of(&mut l, &id(n - 1)).unwrap()["status"], "refused");
    assert_eq!(receipt_of(&mut l, &id(0)).unwrap_err().0, 404, "the oldest let go");
    let _ = std::fs::remove_file(&mempool);
    let _ = std::fs::remove_file(&receipts);
}

#[test]
fn the_leader_is_told_of_a_pending_deposit_no_waiting_spend_takes_in() {
    let mut l = Leader::<Sham>::with_mempool_file(chain(), UNCAPPED, None);
    let orphans = |l: &mut Leader<Sham>| l.handle("GET", "/mempool?orphans=1", &Value::Null, T1, true, None).unwrap()["orphans"].clone();
    let (d, q) = (deposit(ETH_ASSET, 1, 50_000_000, 1), deposit(TAC_ASSET, 2, 10_000_000, 2));
    l.handle("POST", "/deposited", &json!({ "deposits": [{ "record": hx(&d.record()), "refund": hx(&REFUND), "reclaimAt": T1 + DAY }] }), T1 - 60, true, None).unwrap();
    known(&mut l, &[&q], T1 + DAY);
    let o = orphans(&mut l);
    assert_eq!(o.as_array().unwrap().len(), 2, "{o}");
    assert!(o.as_array().unwrap().iter().any(|x| x["record"] == json!(hx(&d.record())) && x["seenAt"] == T1 - 60 && x["seenHeight"] == 0 && x["refund"] == json!(hx(&REFUND))));
    // a client is not told which deposits have their spend waiting
    assert!(get(&mut l, "/mempool?orphans=1").get("orphans").is_none());
    // its spend arrives: not an orphan; a queued entry that takes the other in: not one either
    submit(&mut l, &d).unwrap();
    admin(&mut l, "/queued", json!({ "entries": [{ "index": 0, "payload": hx(&q.payload), "by": hx(&REFUND) }] })).unwrap();
    assert_eq!(orphans(&mut l), json!([]));
}

#[test]
fn a_starting_node_answers_503_with_retry_after_over_http() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = listener.local_addr().unwrap();
    let leader = Leader::<Sham>::with_files(chain(), UNCAPPED, None, None, true);
    let settings = Settings { token: Some("lead".into()), peer_token: None, limits: Limits::default() };
    std::thread::spawn(move || serve_on(listener, leader, settings));
    let body = format!("{{\"payload\":\"{}\"}}", hx(&deposit(ETH_ASSET, 1, 50_000_000, 1).payload));
    let post = |path: &str, auth: &str| format!("POST {path} HTTP/1.1\r\nHost: n\r\n{auth}Content-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
    let r = exchange(addr, post("/spend", "").as_bytes(), 5 * SECOND);
    assert_eq!(status(&r), 503, "{r}");
    assert!(r.contains("\r\nRetry-After: 10\r\n"), "{r}");
    assert!(r.ends_with("{\"error\":\"starting\",\"retryAfter\":10}"), "{r}");
    assert_eq!(status(&exchange(addr, post("/forced", "").as_bytes(), 5 * SECOND)), 503);
    let receipt = exchange(addr, b"GET /receipt/00 HTTP/1.1\r\nConnection: close\r\n\r\n", 5 * SECOND);
    assert_eq!(status(&receipt), 503);
    let restore = "POST /restore HTTP/1.1\r\nHost: n\r\nAuthorization: Bearer lead\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}";
    assert_eq!(status(&exchange(addr, restore.as_bytes(), 5 * SECOND)), 200);
    let r = exchange(addr, post("/spend", "").as_bytes(), 5 * SECOND);
    assert_eq!(status(&r), 200, "{r}");
    assert!(!r.contains("Retry-After"));
    assert_eq!(status(&exchange(addr, b"GET /receipt/00 HTTP/1.1\r\nConnection: close\r\n\r\n", 5 * SECOND)), 404);
}

// ──────────────────── places nobody may hold for others ────────────────────

/// A spend handed in by client `ip` at `now`.
fn submit_at(l: &mut Leader<Sham>, m: &Made, ip: u8, now: u64) -> Result<Value, String> {
    let from = Some(std::net::IpAddr::V4(std::net::Ipv4Addr::new(10, 9, 0, ip)));
    l.handle("POST", "/spend", &json!({ "payload": hx(&m.payload) }), now, false, from).map_err(|(_, e)| e)
}

#[test]
fn a_block_that_pays_another_address_does_not_mark_the_block_built_here_landed() {
    // two payments of one note with one change note, to two addresses: the blocks' new notes and keys are the same and their exits are not
    let (mut ours, root) = with_notes();
    let (mut theirs, _) = with_notes();
    let paid = ours.node().state.pools[0].paid_out(0, 10_000_000);
    let to = |who| make(ETH_ASSET, root, [nfk(1), Z], [leaf(70), Z], [0, 10_000_000, MIN_FEE[0] as u64], Dest::Address(who), [0, paid], 7);
    let (bob, other) = (to(BOB), to([7; 20]));
    submit(&mut ours, &bob).unwrap();
    admin(&mut ours, "/build", json!({ "time": T1 + 60 })).unwrap();
    submit(&mut theirs, &other).unwrap();
    let b = build_and_land(&mut theirs, json!({ "time": T1 + 60 }));
    admin(&mut ours, "/landed", json!({ "publicValues": b["publicValues"], "lists": b["lists"] })).unwrap();
    assert_eq!(get(&mut ours, &format!("/receipt/{}", bob.id()))["status"], "refused");
    assert_eq!(get(&mut theirs, &format!("/receipt/{}", other.id()))["status"], "landed");
}

#[test]
fn an_exit_read_from_a_shared_blocks_effects_says_it_is_not_exact() {
    // the block pays BOB with a TAC-free ETH note of another spend, and the spend asked about paid elsewhere: the lists cannot tell them apart
    let (mut peer, root) = with_notes();
    let paid = peer.node().state.pools[0].paid_out(0, 10_000_000);
    let exit = make(ETH_ASSET, root, [nfk(1), Z], [Z; 2], [0, 10_000_000, MIN_FEE[0] as u64], Dest::Address(BOB), [0, paid], 7);
    let beside = send(TAC_ASSET, root, 2, 71, MIN_FEE[1] as u64, 8);
    submit(&mut peer, &exit).unwrap();
    submit(&mut peer, &beside).unwrap();
    let b = build_and_land(&mut peer, json!({ "time": T1 + 60 }));
    assert_eq!(b["includes"].as_array().unwrap().len(), 2);
    let (mut a, _) = with_notes();
    admin(&mut a, "/landed", json!({ "publicValues": b["publicValues"], "lists": b["lists"] })).unwrap();
    let r = submit(&mut a, &exit).unwrap();
    assert_eq!((r["status"].clone(), r["matched"].clone(), r["exact"].clone()), (json!("landed"), json!("effects"), json!(false)));
    assert_eq!(submit(&mut a, &beside).unwrap()["exact"], true, "its new note names it");
}

#[test]
fn a_spend_of_a_deposit_not_made_takes_no_ready_ones_place_whatever_it_tips() {
    let (mut l, r1) = with_notes();
    admin(&mut l, "/fee", json!({ "feeTo": hx(&TIPS), "weights": ["10000000000", null, null, null] })).unwrap();
    let ds: Vec<Made> = (0..511u32).map(|i| deposit(ETH_ASSET, 1000 + i, 1_000_000, (i % 250) as u8)).collect();
    known(&mut l, &ds.iter().collect::<Vec<_>>(), T1 + 7 * DAY);
    for d in &ds {
        admin(&mut l, "/spend", json!({ "payload": hx(&d.payload) })).unwrap();
    }
    let rich = |n: u32| make(ETH_ASSET, Z, [Z; 2], [leaf(n), Z], [50_000_000, 0, 1_000_000], Dest::None, [50_000_000, 0], 9);
    assert_eq!(submit(&mut l, &rich(3000)).unwrap()["status"], "queued", "there is room");
    assert!(submit(&mut l, &rich(3001)).unwrap_err().contains("the mempool is full"), "no better than the one already waiting, and below every ready one");
    assert_eq!(held(&mut l).as_array().unwrap().len(), 512);
    // one that can go in a block takes the unfunded one's place, not a ready one's
    let eth = l.node().state.pools[0];
    let tips = send(ETH_ASSET, r1, 1, 3002, fee_for_tip(&eth, 0, 1, true).unwrap(), 9);
    submit(&mut l, &tips).unwrap();
    assert_eq!(get(&mut l, &format!("/receipt/{}", rich(3000).id()))["status"], "refused");
    assert!(ds.iter().all(|d| held(&mut l).as_array().unwrap().contains(&json!(d.id()))));
}

#[test]
fn spends_that_waited_past_their_time_for_a_deposit_leave_without_a_build() {
    let mut l = Leader::<Sham>::with_mempool_file(chain(), UNCAPPED, None);
    for i in 0..256u32 {
        submit_at(&mut l, &deposit(ETH_ASSET, 100 + i, 50_000_000, 1), (i / 16) as u8, T1).unwrap();
    }
    let late = deposit(ETH_ASSET, 900, 50_000_000, 1);
    assert!(submit_at(&mut l, &late, 99, T1 + 3_599).unwrap_err().contains("too many spends wait on deposits"));
    assert_eq!(submit_at(&mut l, &late, 99, T1 + 3_600).unwrap()["status"], "queued", "no build, no landing in between");
    assert_eq!(held(&mut l), json!([late.id()]));
}

#[test]
fn a_full_deposit_book_lets_go_of_the_reclaimable_and_names_what_it_left_out() {
    let mut l = Leader::<Sham>::with_mempool_file(chain(), UNCAPPED, None);
    l.max_deposits = 3;
    let ds: Vec<Made> = (0..5u32).map(|i| deposit(ETH_ASSET, 100 + i, 50_000_000, 1)).collect();
    let tell = |l: &mut Leader<Sham>, ds: &[Made], at: u64, now: u64| {
        let list: Vec<Value> = ds.iter().map(|d| json!({ "record": hx(&d.record()), "refund": hx(&REFUND), "reclaimAt": at })).collect();
        l.handle("POST", "/deposited", &json!({ "deposits": list }), now, true, None).unwrap()
    };
    let r = tell(&mut l, &ds[..4], T1 + 600, T1);
    assert_eq!((r["added"].clone(), r["known"].clone()), (json!(3), json!(3)));
    assert_eq!(r["left"], json!([{ "record": hx(&ds[3].record()), "refund": hx(&REFUND) }]), "named, and no error that stops the leader");
    // (one it holds already is told again at no cost)
    assert_eq!(tell(&mut l, &ds[..1], T1 + 600, T1)["left"], json!([]));
    // once the old ones may be reclaimed they make room, and the spend of a later deposit is ready
    let r = tell(&mut l, &ds[3..], T1 + 7 * DAY, T1 + 600);
    assert_eq!((r["known"].clone(), r["left"].clone()), (json!(2), json!([])));
    submit(&mut l, &ds[4]).unwrap();
    assert_eq!(get(&mut l, "/mempool")["ready"], 1);
}

#[test]
fn registrations_expire_and_one_client_cannot_fill_the_queue() {
    std::env::remove_var("TACIT_NODE_ADDRESSES");
    let mut l = Leader::<Sham>::with_mempool_file(chain(), UNCAPPED, None);
    let whole = tacit_wallet_v2::Keys::from_seed(&[1u8; 32]).address().encode();
    let post = |l: &mut Leader<Sham>, n: u32, ip: u32, now: u64| {
        let from = Some(std::net::IpAddr::V4(std::net::Ipv4Addr::from(0x0a000000 + ip)));
        l.handle("POST", "/register", &json!({ "registrant": format!("0x{:040x}", n + 1), "signature": format!("0x{}", "11".repeat(65)), "address": whole }), now, false, from)
    };
    for n in 0..8 {
        post(&mut l, n, 1, T1).unwrap();
    }
    assert_eq!(post(&mut l, 8, 1, T1).unwrap_err().0, 503, "eight waiting from one client");
    for n in 8..1000 {
        post(&mut l, n, 2 + n / 8, T1).unwrap();
    }
    assert_eq!(post(&mut l, 5000, 9999, T1 + 86_399).unwrap_err().0, 503, "full");
    post(&mut l, 5000, 9999, T1 + 86_400).unwrap();
    let waiting = l.handle("GET", "/registrations", &Value::Null, T1 + 86_400, true, None).unwrap();
    assert_eq!(waiting["registrations"].as_array().unwrap().len(), 1, "the old ones were let go");
    assert_eq!(get(&mut l, &format!("/register/0x{:040x}", 1))["status"], "refused");
}

#[test]
fn a_default_build_stays_within_the_keys_a_landing_takes() {
    let mut l = Leader::<Sham>::with_mempool_file(chain(), UNCAPPED, None);
    let ds: Vec<Made> = (0..50u32).map(|i| deposit(ETH_ASSET, 1 + i, 1_000_000_000, 1)).collect();
    known(&mut l, &ds.iter().collect::<Vec<_>>(), T1 + 7 * DAY);
    for d in &ds {
        admin(&mut l, "/spend", json!({ "payload": hx(&d.payload) })).unwrap();
    }
    build_and_land(&mut l, json!({ "time": T1 }));
    build_and_land(&mut l, json!({ "time": T1 + 1 }));
    let root = l.node().state.notes.root;
    for i in 0..25u32 {
        let two = make(ETH_ASSET, root, [nfk(1 + 2 * i), nfk(2 + 2 * i)], [leaf(500 + i), Z], [0, 0, MIN_FEE[0] as u64], Dest::None, [0, 0], 1);
        admin(&mut l, "/spend", json!({ "payload": hx(&two.payload) })).unwrap();
    }
    let b = admin(&mut l, "/build", json!({ "time": T1 + 60 })).unwrap();
    assert_eq!(b["lists"]["nullifiers"].as_array().unwrap().len(), 44, "22 spends of two notes: a 23rd would make 46 keys");
    let b = admin(&mut l, "/build", json!({ "time": T1 + 60, "maxKeys": 6 })).unwrap();
    assert_eq!(b["includes"].as_array().unwrap().len(), 3);
}

#[test]
fn the_queue_and_the_deposits_are_served_a_page_at_a_time() {
    let mut l = Leader::<Sham>::with_mempool_file(chain(), UNCAPPED, None);
    let ds: Vec<Made> = (0..300u32).map(|i| deposit(ETH_ASSET, 1 + i, 50_000_000, 1)).collect();
    known(&mut l, &ds.iter().collect::<Vec<_>>(), T1 + 7 * DAY);
    let entries: Vec<Value> = ds.iter().enumerate().map(|(i, d)| json!({ "index": i, "payload": hx(&d.payload), "by": hx(&REFUND) })).collect();
    admin(&mut l, "/queued", json!({ "entries": entries })).unwrap();
    for (path, list, page) in [("/queue", "entries", 256), ("/deposits", "deposits", 300)] {
        let all = get(&mut l, path);
        assert_eq!((all[list].as_array().unwrap().len(), all["total"].as_u64()), (page, Some(300)), "{path}");
        let (mut from, mut got) = (0, vec![]);
        loop {
            let p = get(&mut l, &format!("{path}?from={from}&limit=70"));
            got.extend(p[list].as_array().unwrap().clone());
            match p["next"].as_u64() {
                Some(n) => from = n,
                None => break,
            }
        }
        assert_eq!(got.len(), 300, "{path}: every one once");
        assert_eq!(got[..page], all[list].as_array().unwrap()[..]);
    }
}

#[test]
fn senders_refused_for_too_many_bodies_take_no_shared_place() {
    let addr = served(None, Limits { client: ClientRule::Header("x-who".into()), readers_per_client: 1, ..Limits::default() });
    let open = |who: &str| {
        let mut s = TcpStream::connect(addr).unwrap();
        s.write_all(format!("POST /spend HTTP/1.1\r\nX-Who: {who}\r\nContent-Length: 100\r\n\r\n{{").as_bytes()).unwrap();
        s
    };
    let _held: Vec<TcpStream> = (0..24).map(|_| open("10.1.1.1")).collect();
    std::thread::sleep(Duration::from_millis(300));
    let other = exchange(addr, b"POST /spend HTTP/1.1\r\nX-Who: 10.2.2.2\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}", SECOND);
    assert_eq!(status(&other), 400, "read and answered, not busy: {other}");
}

#[test]
fn a_crowded_node_answers_once_and_closes_and_keeps_places_for_its_leader() {
    let addr = served(None, Limits { connections: 4, local_connections: 0, ..Limits::default() });
    let _held: Vec<TcpStream> = (0..2).map(|_| TcpStream::connect(addr).unwrap()).collect();
    std::thread::sleep(Duration::from_millis(200));
    assert!(exchange(addr, b"GET /state HTTP/1.1\r\n\r\n", 2 * SECOND).contains("Connection: close"), "three of four open");
    let addr = served(None, Limits { connections: 1, local_connections: 2, ..Limits::default() });
    let _held: Vec<TcpStream> = (0..2).map(|_| TcpStream::connect(addr).unwrap()).collect();
    std::thread::sleep(Duration::from_millis(200));
    assert!(exchange(addr, b"GET /state HTTP/1.1\r\n\r\n", SECOND).contains("Connection: keep-alive"), "loopback has its own");
}

#[test]
fn the_overlay_gives_the_witnesses_a_copy_of_the_tree_gives() {
    let mut tree = NfTree::default();
    for n in 0..200 {
        tree.insert(&nfk(n));
    }
    let before = tree.root();
    for round in 0..20u32 {
        let mut keys: Vec<[u8; 32]> = (0..1 + round).map(|i| nfk(1_000 + 50 * round + i)).collect();
        keys.sort();
        let (mut copy, mut over) = (tree.clone(), NfOverlay::new(&tree));
        for k in &keys {
            let (a, b) = (copy.insert(k), over.insert(k));
            assert_eq!(format!("{a:?}"), format!("{b:?}"));
        }
        assert_eq!(tree.root(), before, "the tree is as it was");
    }
}
