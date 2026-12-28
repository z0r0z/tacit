//! Unified V2 transition tests on the A2 harness: the authentic VOA long history (etch at 900,000), then complete,
//! authenticated blocks from START (900,259) with the real S1, X1, S2, X2, T, S3 fixtures.

#[path = "../../btc-pool-scan/tests/harness/mod.rs"]
mod harness;

/// Milestone 12.6D: live reflection bound to pinned reflection-ELF executions, on this module's world and settlement.
#[path = "pinned_exec_tests.rs"]
mod pinned_exec_tests;

use super::*;
use btc_pool_scan::{apply_with_policy, AggregatePolicy, DirectIssuance, EventWitness, InputWitness, Outcome, PositionedProducer, ScanError};
use crate::v2::{initialize_with_asset, V2Error, TEST_MAGIC, TEST_POOL_START};
use crate::{AnchorRecord, Generation, PredecessorView};
use cxfer_core::eth_reflection::{eth_consumed_leaf, EthConsumed};
use cxfer_core::burn_deposit::ProvenanceWitness;
use cxfer_core::{btc_note_leaf, commitment_hash, keccak_bytes, keccak_merkle_root, nullifier};
use harness::{common, h_of, outpoint_key, parse_tx, tac, tx_of, verifier, world, Prover, Step, World};
use harness::{agg_env, carrier, covered_world, proofless_x1};

struct TestGen;
impl Generation for TestGen {
    const BITCOIN_NETWORK: [u8; 4] = TEST_MAGIC;
    const ID: Hash = [1; 32];
}
/// The successor rule active from X1's height.
struct TestGenActive;
impl Generation for TestGenActive {
    const BITCOIN_NETWORK: [u8; 4] = TEST_MAGIC;
    const ID: Hash = [1; 32];
    const ACTIVATION: Option<u32> = Some(900_260);
}

const BASE: u32 = 900_000;
const CB: Hash = [7; 32];
const S1: u32 = 900_259;
const X1: u32 = 900_260;
const X2: u32 = 900_262;
const T_H: u32 = 900_263;
const S3: u32 = 900_264;

fn h(x: u8) -> Hash {
    [x; 32]
}

/// Records every live block it is given; mutates nothing.
#[derive(Default)]
struct Rec {
    heights: Vec<u32>,
}
impl LiveReflectionModel for Rec {
    fn reflect_block(&mut self, _scan: &mut ScanReflection, height: u32, _txs: &[Vec<u8>]) -> Result<(), &'static str> {
        self.heights.push(height);
        Ok(())
    }
}
/// A live reflection that tries to rewrite the consumed accumulator.
struct Rogue;
impl LiveReflectionModel for Rogue {
    fn reflect_block(&mut self, scan: &mut ScanReflection, _height: u32, _txs: &[Vec<u8>]) -> Result<(), &'static str> {
        scan.consumed_outpoints_root = [0x99; 32];
        Ok(())
    }
}

fn filler(hgt: u32) -> Vec<u8> {
    common::build_reveal_tx(&[0x22], &[9u8; 32], hgt)
}
/// The main history (S1..S3), plus filler blocks up to `last`.
fn main_world(last: u32) -> World {
    let mut list: Vec<(u32, Vec<Vec<u8>>)> = harness::MAIN.iter().map(|n| (h_of(n), vec![tx_of(n)])).collect();
    for x in S3 + 1..=last {
        list.push((x, vec![filler(x)]));
    }
    world(&list)
}
fn hdr(w: &World, x: u32) -> &[u8] {
    &w.headers[(x - BASE) as usize]
}
fn hash_at(w: &World, x: u32) -> Hash {
    cxfer_core::bitcoin::double_sha256(hdr(w, x))
}
/// Every header from the etch (900,000) to `to`.
fn chain_to(w: &World, to: u32) -> Vec<&[u8]> {
    (BASE..=to).map(|x| hdr(w, x)).collect()
}
fn live(w: &World, from: u32, to: u32) -> Vec<LiveBlock> {
    (from..=to).map(|x| LiveBlock { height: x, txs: w.body[&x].clone() }).collect()
}
fn pred(height: u32) -> ScanReflection {
    let mut s = ScanReflection::genesis();
    s.height = height as u64;
    s
}
fn retry_snapshot(s: &V2State) -> (Hash, Hash, Hash, u32, Hash) {
    (s.pool().voa.root, s.scan().consumed_outpoints_root, s.pool().tree.root, s.processed(), s.digest())
}
fn no_eth() -> AssumedEthView {
    AssumedEthView::assume([0; 32], 0)
}
fn input<'a>(eth: AssumedEthView, consumes: &'a [EthConsume], historical: &'a [Step], live: &'a [LiveBlock]) -> CycleInput<'a> {
    CycleInput { eth, consumes, historical, live, verifier: verifier(), budget: BatchBudget::default() }
}
fn pending<G: Generation>(w: &World, p: &ScanReflection, tip: u32, split: Option<usize>) -> PendingV2 {
    let all = chain_to(w, tip);
    let segs: Vec<&[&[u8]]> = match split {
        None => vec![&all],
        Some(k) => vec![&all[..k], &all[k..]],
    };
    let l = p.height as u32;
    initialize_with_asset::<G>(&tac(), p, p.consumed_count, p.folded_crossout_count, CB, hash_at(w, l), &segs, tip - l, &harness::chain().etch_witness()).unwrap()
}
fn view(p: &ScanReflection, tip: Hash) -> PredecessorView {
    let none = AnchorRecord { digest: [0; 32], consumed: 0, crossout: 0, tip: [0; 32] };
    PredecessorView { handoff: none, live: AnchorRecord { digest: p.digest(), consumed: p.consumed_count, crossout: p.folded_crossout_count, tip } }
}
fn relay(w: &World, x: u32) -> AssumedRelayTip {
    AssumedRelayTip::assume(x, hash_at(w, x))
}
fn next_cycle(w: &World, st: &V2State, tr: &SettledV2, tip: u32, inp: &CycleInput, r: &mut dyn LiveReflectionModel) -> Result<(V2Settlement, Report), TransitionError> {
    let all = chain_to(w, tip);
    cycle(st, tr, &[&all], tip - tr.tip_height(), inp, r)
}

// ───────────── overlapping range, cross-segment and current-batch checkpoints, settlement ─────────────

#[test]
fn overlapping_first_cycle_converges_and_settles_at_the_authenticated_tip() {
    let w = main_world(S3);
    let p0 = pred(S1 - 1);
    // Two segments joined inside the long history, so the first checkpoint's 256 hops span the junction.
    let pend = pending::<TestGen>(&w, &p0, S3, Some(100));
    let mut prover = Prover::new();
    let steps = harness::main_history(&w, &mut prover); // T's checkpoint follows X2's block: current batch
    let mut rec = Rec::default();
    let (s, rep) = complete_initialization(pend, &input(no_eth(), &[], &steps, &[]), &mut rec).unwrap();
    assert_eq!(rec.heights, (S1..=S3).collect::<Vec<_>>(), "each overlapping block is reflected once, in order");
    assert_eq!((rep.blocks, rep.checkpoints), (6, 3));
    let st = s.state();
    assert_eq!((st.live_height(), st.processed()), (S3 as u64, S3));
    assert!(st.is_level());
    assert_eq!(st.pool().recovery_height, Some(S3));
    assert_eq!(st.pool().voa, prover.voa.state());
    // One consumed accumulator: the reflection's equals the prover's, with every fresh shield input inserted.
    assert_eq!(st.scan().consumed_outpoints_root, provenance_voa::consumed_root(&Prover::acc(&prover.consumed)));
    assert_eq!(st.scan().consumed_outpoints_count, 1 + prover.consumed.len() as u64);
    // Settlement binds the recomputed digest, the rebase anchor and the relay-authenticated tip.
    let pv = s.public_values();
    assert!(pv.migration);
    assert_eq!((pv.new_digest, pv.tip_height, pv.tip_hash, pv.prev_hash), (st.digest(), S3, hash_at(&w, S3), hash_at(&w, S1 - 1)));
    let tr = settle_initialization(&view(&p0, hash_at(&w, S1 - 1)), &s, &relay(&w, S3)).unwrap();
    assert_eq!((tr.digest(), tr.tip_height(), tr.tip_hash()), (st.digest(), S3, hash_at(&w, S3)));
    assert_eq!(st.authorize_recovery(&tr.digest()), Err(V2Error::RecoveryDisabled));
}

#[test]
fn settlement_requires_the_relay_authenticated_tip_and_the_right_anchor() {
    let w = main_world(S1 + 2);
    let p0 = pred(S1 - 1);
    let pend = pending::<TestGen>(&w, &p0, S1 + 2, None);
    let lv = live(&w, S1, S1 + 2);
    let (s, _) = complete_initialization(pend, &input(no_eth(), &[], &[], &lv), &mut Rec::default()).unwrap();
    let v = view(&p0, hash_at(&w, S1 - 1));
    // Premature: the relay's block at L, or any hash other than T's, does not settle.
    assert_eq!(settle_initialization(&v, &s, &relay(&w, S1 - 1)), Err(SettleError::RelayTipMismatch));
    assert_eq!(settle_initialization(&v, &s, &AssumedRelayTip::assume(S1 + 2, h(0x42))), Err(SettleError::RelayTipMismatch));
    // A stale predecessor anchor, or a migration settled as a cycle.
    let stale = view(&pred(S1 - 2), hash_at(&w, S1 - 1));
    assert_eq!(settle_initialization(&stale, &s, &relay(&w, S1 + 2)), Err(SettleError::Legacy(crate::Error::StaleAnchor)));
    let tr = settle_initialization(&v, &s, &relay(&w, S1 + 2)).unwrap();
    assert_eq!(settle_cycle(&tr, &s, &relay(&w, S1 + 2)), Err(SettleError::Kind));
    // The trusted digest is the state's own; a different state cannot be passed off under it.
    assert_eq!(tr.digest(), s.state().digest());
}

// ───────────── live-only, disjoint, convergence, renewed lag, stale anchors ─────────────

#[test]
fn live_only_disjoint_convergent_and_lagging_cycles() {
    let w = main_world(S3 + 2);
    let p0 = pred(S1 - 1);
    let mut prover = Prover::new();

    // 1. Live-only (k = 0): L moves to S1 + 2, P stays below the start.
    let pend = pending::<TestGen>(&w, &p0, S1 + 2, None);
    let lv = live(&w, S1, S1 + 2);
    let mut rec = Rec::default();
    let (s1, _) = complete_initialization(pend, &input(no_eth(), &[], &[], &lv), &mut rec).unwrap();
    assert_eq!(rec.heights, vec![S1, S1 + 1, S1 + 2]);
    assert_eq!((s1.state().live_height(), s1.state().processed()), ((S1 + 2) as u64, S1 - 1));
    assert_eq!(s1.state().pool().recovery_height, None);
    let t1 = settle_initialization(&view(&p0, hash_at(&w, S1 - 1)), &s1, &relay(&w, S1 + 2)).unwrap();

    // 2. Disjoint: historical S1..X1 (below L), live S1+3..S1+4 above it.
    let mut hist = prover.long_history();
    hist.extend(prover.steps(&w, S1, X1, &[true, true]));
    let lv = live(&w, S1 + 3, S1 + 4);
    let mut rec = Rec::default();
    let (s2, rep) = next_cycle(&w, s1.state(), &t1, S1 + 4, &input(no_eth(), &[], &hist, &lv), &mut rec).unwrap();
    assert_eq!(rec.heights, vec![S1 + 3, S1 + 4], "historical-only blocks are not reflected again");
    assert_eq!(rep.blocks, 2);
    assert_eq!((s2.state().live_height(), s2.state().processed()), (T_H as u64, X1));
    let t2 = settle_cycle(&t1, &s2, &relay(&w, T_H)).unwrap();

    // 3. Convergence: historical S2..S3 with T's checkpoint, overlapping the one new live block S3.
    let mut hist = prover.steps(&w, X1 + 1, T_H, &[true, true]);
    hist.push(prover.checkpoint_t(&w));
    hist.extend(prover.steps(&w, S3, S3, &[true]));
    let mut rec = Rec::default();
    let (s3, _) = next_cycle(&w, s2.state(), &t2, S3, &input(no_eth(), &[], &hist, &[]), &mut rec).unwrap();
    assert_eq!(rec.heights, vec![S3]);
    assert!(s3.state().is_level());
    assert_eq!(s3.state().pool().recovery_height, Some(S3));
    assert_eq!(s3.state().pool().voa, prover.voa.state());
    let t3 = settle_cycle(&t2, &s3, &relay(&w, S3)).unwrap();

    // 4. Renewed lag: a live-only cycle after convergence; P stays, the audit marker stays, recovery stays off.
    let lv = live(&w, S3 + 1, S3 + 2);
    let (s4, _) = next_cycle(&w, s3.state(), &t3, S3 + 2, &input(no_eth(), &[], &[], &lv), &mut Rec::default()).unwrap();
    assert_eq!((s4.state().live_height(), s4.state().processed()), ((S3 + 2) as u64, S3));
    assert!(!s4.state().is_level());
    assert_eq!(s4.state().pool().recovery_height, Some(S3));
    assert_eq!(s4.state().authorize_recovery(&s4.state().digest()), Err(V2Error::RecoveryDisabled));

    // Stale anchors: a settlement against an older trusted state, and a cycle from a superseded prior.
    assert_eq!(settle_cycle(&t2, &s4, &relay(&w, S3 + 2)), Err(SettleError::StaleAnchor));
    let r = next_cycle(&w, s2.state(), &t3, S3 + 2, &input(no_eth(), &[], &[], &lv), &mut Rec::default());
    assert!(matches!(r.err(), Some(TransitionError::Prior(V2Error::Digest))));
}

// ───────────── unresolved aggregates and atomicity ─────────────

fn aggregate_world() -> World {
    let mut w_list = vec![(S1, vec![tx_of("S1")])];
    let (proofless, outs) = proofless_x1();
    let covered = carrier(&proofless, &[([0x78; 32], 0, Some(agg_env(1, 1, 260)))], &outs);
    w_list.push((X1, vec![covered]));
    w_list.push((X1 + 1, vec![tx_of("X1")]));
    w_list.push((X1 + 2, vec![filler(X1 + 2)]));
    let _ = covered_world; // same shape as the A2 harness's covered world, plus one filler block
    world(&w_list)
}

fn aggregate_halts<G: Generation>() {
    let w = aggregate_world();
    let p0 = pred(S1 - 1);
    let mut prover = Prover::new();
    let mut hist = prover.long_history();
    hist.extend(prover.steps(&w, S1, X1 + 1, &[true, false, true]));
    let pend = pending::<G>(&w, &p0, X1 + 2, None);
    let before = pend.state().digest();
    let lv = live(&w, X1 + 2, X1 + 2);
    let r = complete_initialization(pend, &input(no_eth(), &[], &hist, &lv), &mut Rec::default());
    match r.err() {
        Some(TransitionError::HistoricalHalt { height, reason }) => {
            assert_eq!(height, X1);
            assert!(reason.contains("aggregate"), "{reason}");
        }
        other => panic!("{other:?}"),
    }
    // The pending state is untouched (the transition is a pure function of it).
    assert_eq!(pending::<G>(&w, &p0, X1 + 2, None).state().digest(), before);
    // Stopping the historical prefix before the carrier lets live reflection advance through the halted height.
    let mut prover = Prover::new();
    let mut hist = prover.long_history();
    hist.extend(prover.steps(&w, S1, S1, &[true]));
    let lv = live(&w, X1, X1 + 2);
    let mut rec = Rec::default();
    let (s, _) = complete_initialization(pending::<G>(&w, &p0, X1 + 2, None), &input(no_eth(), &[], &hist, &lv), &mut rec).unwrap();
    assert_eq!((s.state().live_height(), s.state().processed()), ((X1 + 2) as u64, S1));
    assert_eq!(rec.heights, vec![S1, X1, X1 + 1, X1 + 2]);
}

#[test]
fn an_unresolved_aggregate_halts_historical_advancement() {
    aggregate_halts::<TestGen>();
}

#[test]
fn an_unresolved_aggregate_halts_even_after_successor_activation() {
    // V2 cannot activate the successor rule, so the transition's own A2 policy is checked directly on a state with an
    // activation height: HaltAlways halts where A2's default rule would refuse.
    let w = aggregate_world();
    let mut prover = Prover::new();
    let mut steps = prover.long_history();
    steps.extend(prover.steps(&w, S1, X1 + 1, &[true, false, true]));
    let mut st = harness::genesis();
    st.activation = Some(X1);
    let legacy = apply_with_policy(&mut st.clone(), &harness::ctx(&w), &steps, AggregatePolicy::SuccessorRefuses);
    assert!(legacy.is_ok(), "A2's default rule refuses the aggregate from activation and continues");
    let v2 = apply_with_policy(&mut st, &harness::ctx(&w), &steps, AggregatePolicy::HaltAlways);
    assert!(matches!(v2, Err(ScanError::Halt { height: X1, .. })), "{v2:?}");
    // And V2 initialization refuses an activated generation outright.
    let r = initialize_with_asset::<TestGenActive>(&tac(), &pred(S1 - 1), 0, 0, CB, hash_at(&w, S1 - 1), &[&chain_to(&w, X1)], 1, &harness::chain().etch_witness());
    assert_eq!(r.err(), Some(crate::v2::InitError::State(V2Error::Pool(crate::v2::SUCCESSOR_DISABLED))));
}

// ───────────── Tranche 7.6 A: same-block source, canonically accepted shield ─────────────

/// The main history with T (a transfer spending X2's exit) and S3 (a shield of T's output, canonically accepted) in one
/// block, T first, then a filler block.
fn same_block_world() -> World {
    let mut list: Vec<(u32, Vec<Vec<u8>>)> = ["S1", "X1", "S2", "X2"].iter().map(|n| (h_of(n), vec![tx_of(n)])).collect();
    list.push((T_H, vec![tx_of("T"), tx_of("S3")]));
    list.push((T_H + 1, vec![filler(T_H + 1)]));
    list.push((T_H + 2, vec![filler(T_H + 2)]));
    world(&list)
}

fn bitcoin_path(leaves: &[Hash], mut index: usize) -> Vec<Hash> {
    let mut level = leaves.to_vec();
    let mut path = Vec::new();
    while level.len() > 1 {
        if level.len() % 2 != 0 { level.push(*level.last().unwrap()); }
        path.push(level[index ^ 1]);
        level = level.chunks_exact(2).map(|pair| cxfer_core::bitcoin::double_sha256(&[pair[0], pair[1]].concat())).collect();
        index /= 2;
    }
    path
}

/// T's real transfer witness, now at index 1 of the complete [coinbase, T, S3] block. Its exit input is already in
/// the VOA after X2; the checkpoint cannot be folded until T's transaction position is reached.
fn same_block_producer(w: &World, p: &mut Prover, tx_index: usize) -> PositionedProducer {
    let txs = &w.body[&T_H];
    let t = harness::blk("T");
    let in_c = harness::h33(t["inputCommitment"].as_str().unwrap());
    let out_c = harness::h33(t["outCommitment"].as_str().unwrap());
    let x2 = cxfer_core::bitcoin::compute_txid(&tx_of("X2")).unwrap();
    let source = harness::VoaEntry { outpoint: outpoint_key(&x2, 0), asset: tac(), commitment_hash: harness::commitment_hash_compressed(&in_c).unwrap() };
    let anchor = p.voa.anchor_witness(&source, &Prover::acc(&p.consumed)).expect("X2 exit is credited");
    let t_txid = cxfer_core::bitcoin::compute_txid(&tx_of("T")).unwrap();
    let output = harness::VoaEntry { outpoint: outpoint_key(&t_txid, 0), asset: tac(), commitment_hash: harness::commitment_hash_compressed(&out_c).unwrap() };
    let fold = p.voa.fold_witnesses(&[output]);
    p.notes.insert(outpoint_key(&t_txid, 0), (tac(), out_c));
    let txids: Vec<Hash> = txs.iter().map(|raw| cxfer_core::bitcoin::compute_txid(raw).unwrap()).collect();
    let mut wtxids: Vec<Hash> = txs.iter().map(|raw| cxfer_core::bitcoin::double_sha256(raw)).collect();
    wtxids[0] = [0; 32];
    let hop = ProvenanceWitness {
        tx: tx_of("T"), input_commitments: vec![in_c], output_vouts: vec![0], burned_amount: 0, input_skip: 0,
        merkle_index: tx_index as u32, merkle_siblings: bitcoin_path(&txids, tx_index),
        confirmed_block_root: w.blocks.root_at(T_H).unwrap(),
        wtxid_siblings: bitcoin_path(&wtxids, tx_index), coinbase: txs[0].clone(),
        coinbase_txid_siblings: bitcoin_path(&txids, 0),
    };
    PositionedProducer { tx_index: tx_index as u32,
        cp: harness::Checkpoint { sink_txid: t_txid, sink_vout: 0, prov: vec![hop], anchors: vec![anchor] }, fold }
}

fn same_block_steps(w: &World, p: &mut Prover) -> Vec<Step> {
    let mut steps = p.long_history();
    steps.extend(p.steps(w, S1, X2, &[true, true, true, true]));
    let producer = same_block_producer(w, p, 1);
    let Step::Block(block) = p.steps(w, T_H, T_H, &[true]).pop().unwrap() else { unreachable!() };
    steps.push(Step::OrderedBlock { block, producer });
    steps
}

#[test]
fn authenticated_same_block_producer_replays_the_canonical_pool_state() {
    let w = same_block_world();
    let p0 = pred(S1 - 1);
    let mut p = Prover::new();
    let steps = same_block_steps(&w, &mut p);
    let (settlement, report) = complete_initialization(pending::<TestGen>(&w, &p0, T_H, None),
        &input(no_eth(), &[], &steps, &[]), &mut Rec::default()).unwrap();
    assert_eq!(report.decisions.iter().map(|d| d.outcome.clone()).collect::<Vec<_>>(), vec![Outcome::Accepted; 5]);
    assert!(report.decisions.iter().filter(|d| d.opcode == 0x6c).all(|d| d.backed == Some(true)));
    assert_eq!(report.decisions.last().map(|d| (d.height, d.tx_index, d.vin)), Some((T_H, 2, 0)));
    assert_eq!(report.credited_exits, 2);
    let state = settlement.state();
    assert_eq!(state.processed(), T_H);
    assert_eq!(state.pool().tree.size, 5);
    assert_eq!(hex::encode(state.pool().tree.root), "1c8f1fc4b9962535c5c40c202e03e2be6e9048646839dff99722858d5dde7f41");
    assert_eq!(state.pool().nf_slots, 3, "two spent nullifiers plus the IMT sentinel");
    assert_eq!(state.pool().voa, p.voa.state());
    assert_eq!(state.scan().consumed_outpoints_root, provenance_voa::consumed_root(&Prover::acc(&p.consumed)));
    assert!(state.pool().latched.is_empty());
    assert_eq!(state.authorize_recovery(&state.digest()), Err(V2Error::RecoveryDisabled));
}

#[test]
fn consumed_membership_cannot_be_credited_as_same_block_backing() {
    let w = same_block_world();
    let t_txid = cxfer_core::bitcoin::compute_txid(&tx_of("T")).unwrap();
    let consumed = outpoint_key(&t_txid, 0);
    let mut p = Prover::new();
    p.consumed.push(consumed);
    let mut prior = pred(S1 - 1);
    // Adversarial assumed predecessor root: this isolates the shared-set gate, not Ethereum chronology or an
    // authenticated Ethereum consume. The normal same-block case above uses the empty prior consumed set.
    prior.consumed_outpoints_root = provenance_voa::consumed_root(&Prover::acc(&p.consumed));
    prior.consumed_outpoints_count = 2;
    let steps = same_block_steps(&w, &mut p);
    let (settlement, report) = complete_initialization(pending::<TestGen>(&w, &prior, T_H, None),
        &input(no_eth(), &[], &steps, &[]), &mut Rec::default()).unwrap();
    assert_eq!(report.decisions.last().map(|d| (&d.outcome, d.backed)), Some((&Outcome::Accepted, Some(false))));
    assert_eq!(settlement.state().pool().latched, vec![tac()]);
    assert_eq!(settlement.state().scan().consumed_outpoints_root,
        provenance_voa::consumed_root(&Prover::acc(&p.consumed)));
}

#[test]
fn same_block_producer_substitution_commitment_and_witness_fail_atomically() {
    for defect in ["substitute", "position", "coinbase", "zero-hop", "pool-carrier", "commitment", "witness"] {
        let w = same_block_world();
        let p0 = pred(S1 - 1);
        let mut p = Prover::new();
        let mut steps = same_block_steps(&w, &mut p);
        let Some(Step::OrderedBlock { block, producer }) = steps.last_mut() else { unreachable!() };
        match defect {
            "substitute" => producer.cp.prov[0].tx = tx_of("S1"),
            "position" => producer.tx_index = 2,
            "coinbase" => producer.tx_index = 0,
            "zero-hop" => producer.cp.prov.clear(),
            "pool-carrier" => {
                producer.tx_index = 2;
                producer.cp.prov[0].merkle_index = 2;
                producer.cp.prov[0].tx = block.txs[2].clone();
                producer.cp.sink_txid = cxfer_core::bitcoin::compute_txid(&block.txs[2]).unwrap();
            }
            "commitment" => {
                let EventWitness::Shield { inputs } = &mut block.witnesses[0] else { unreachable!() };
                let InputWitness::Voa { member, .. } = &mut inputs[0] else { unreachable!() };
                member.commitment = harness::h33(harness::blk("T")["inputCommitment"].as_str().unwrap());
            }
            "witness" => producer.cp.prov[0].wtxid_siblings[0][0] ^= 1,
            _ => unreachable!(),
        }
        let expected = match defect {
            "substitute" => "producer: witness does not name the exact block transaction",
            "position" => "producer: witness does not name the exact block transaction",
            "coinbase" | "zero-hop" => "producer: expected one witnessed transfer at a non-coinbase index",
            "pool-carrier" => "producer: pool carrier in same transaction is unsupported",
            "commitment" => "witness: VOA membership invalid",
            "witness" => "burn-deposit: provenance witness not committed",
            _ => unreachable!(),
        };
        let mut scan = harness::genesis();
        let before = scan.digest();
        assert!(matches!(apply_with_policy(&mut scan, &harness::ctx(&w), &steps, AggregatePolicy::HaltAlways), Err(ScanError::Invalid(m)) if m == expected), "{defect}");
        assert_eq!(scan.digest(), before, "{defect}: complete A2 rollback");
        let r = complete_initialization(pending::<TestGen>(&w, &p0, T_H, None), &input(no_eth(), &[], &steps, &[]), &mut Rec::default());
        assert!(matches!(r, Err(TransitionError::Pool(m)) if m == expected), "{defect}");
    }
}

#[test]
fn a_later_same_block_producer_cannot_authorize_an_earlier_shield() {
    let mut list: Vec<(u32, Vec<Vec<u8>>)> = ["S1", "X1", "S2", "X2"].iter().map(|n| (h_of(n), vec![tx_of(n)])).collect();
    list.push((T_H, vec![tx_of("S3"), tx_of("T")]));
    let w = world(&list);
    let mut p = Prover::new();
    let mut steps = p.long_history();
    steps.extend(p.steps(&w, S1, X2, &[true, true, true, true]));
    // The shield is encountered before T can enter the VOA. Give it the honest absence witness.
    let Step::Block(block) = p.steps(&w, T_H, T_H, &[true]).pop().unwrap() else { unreachable!() };
    let producer = same_block_producer(&w, &mut p, 2);
    steps.push(Step::OrderedBlock { block, producer });
    let r = complete_initialization(pending::<TestGen>(&w, &pred(S1 - 1), T_H, None),
        &input(no_eth(), &[], &steps, &[]), &mut Rec::default());
    assert!(matches!(r, Err(TransitionError::HistoricalHalt { height: T_H, reason }) if reason.contains("undecidable")));
}

#[test]
fn a_duplicate_same_block_spend_cannot_enter_either_lane() {
    let mut list: Vec<(u32, Vec<Vec<u8>>)> = ["S1", "X1", "S2", "X2"].iter().map(|n| (h_of(n), vec![tx_of(n)])).collect();
    let mut second = tx_of("S3");
    second[0] = 3; // different txid, same spent T:0; avoids a duplicate-tail Merkle mutation
    list.push((T_H, vec![tx_of("T"), tx_of("S3"), second]));
    let w = world(&list);
    let mut p = Prover::new();
    let mut steps = p.long_history();
    steps.extend(p.steps(&w, S1, X2, &[true, true, true, true]));
    let producer = same_block_producer(&w, &mut p, 1);
    steps.push(Step::OrderedBlock { block: btc_pool_scan::ScanBlock { height: T_H, txs: w.body[&T_H].clone(), witnesses: vec![] }, producer });
    let r = complete_initialization(pending::<TestGen>(&w, &pred(S1 - 1), T_H, None),
        &input(no_eth(), &[], &steps, &[]), &mut Rec::default());
    assert!(matches!(r, Err(TransitionError::DuplicateSpend(T_H))));
}

#[test]
fn a_failed_ordered_cycle_rolls_back_and_a_valid_retry_is_deterministic() {
    let w = same_block_world();
    let p0 = pred(S1 - 1);
    let mut p = Prover::new();
    let mut prefix = p.long_history();
    prefix.extend(p.steps(&w, S1, X2, &[true, true, true, true]));
    let (prior, _) = complete_initialization(pending::<TestGen>(&w, &p0, X2, None),
        &input(no_eth(), &[], &prefix, &[]), &mut Rec::default()).unwrap();
    let trusted = settle_initialization(&view(&p0, hash_at(&w, S1 - 1)), &prior, &relay(&w, X2)).unwrap();
    let before = prior.state().digest();
    let mut bad_p = p.clone();
    let mut bad_producer = same_block_producer(&w, &mut bad_p, 1);
    bad_producer.cp.prov[0].wtxid_siblings[0][0] ^= 1;
    let Step::Block(bad_block) = bad_p.steps(&w, T_H, T_H, &[true]).pop().unwrap() else { unreachable!() };
    let bad = [Step::OrderedBlock { block: bad_block, producer: bad_producer }];
    let failed = next_cycle(&w, prior.state(), &trusted, T_H,
        &input(no_eth(), &[], &bad, &[]), &mut Rec::default());
    assert!(matches!(failed, Err(TransitionError::Pool(_))));
    assert_eq!(prior.state().digest(), before);
    assert_eq!(prior.state().processed(), X2);

    let producer = same_block_producer(&w, &mut p, 1);
    let Step::Block(block) = p.steps(&w, T_H, T_H, &[true]).pop().unwrap() else { unreachable!() };
    let good = [Step::OrderedBlock { block, producer }];
    let (first, report) = next_cycle(&w, prior.state(), &trusted, T_H,
        &input(no_eth(), &[], &good, &[]), &mut Rec::default()).unwrap();
    let (second, _) = next_cycle(&w, prior.state(), &trusted, T_H,
        &input(no_eth(), &[], &good, &[]), &mut Rec::default()).unwrap();
    assert_eq!(first.state().digest(), second.state().digest());
    assert_eq!(first.state().processed(), T_H);
    assert_eq!(report.decisions.last().map(|d| (&d.outcome, d.backed)), Some((&Outcome::Accepted, Some(true))));
    assert_eq!(prior.state().digest(), before);
}

#[test]
fn a_shield_of_a_same_block_source_halts_instead_of_being_refused() {
    // S3's input is T's output, created earlier in the same block. No checkpoint can credit it before S3 (evidence
    // ends at the previous block) and transaction position is not authenticated, so its acceptance is undecidable:
    // the transition halts there rather than classify S3, which the canonical replay accepts, as rejected.
    let w = same_block_world();
    let p0 = pred(S1 - 1);
    let mut prover = Prover::new();
    let mut hist = prover.long_history();
    hist.extend(prover.steps(&w, S1, T_H, &[true, true, true, true, true]));
    let r = complete_initialization(pending::<TestGen>(&w, &p0, T_H, None), &input(no_eth(), &[], &hist, &[]), &mut Rec::default());
    match r.err() {
        Some(TransitionError::HistoricalHalt { height, reason }) => {
            assert_eq!(height, T_H);
            assert!(reason.contains("undecidable"), "{reason}");
        }
        other => panic!("{other:?}"),
    }
    // A2's default rule under an activated successor rule would classify S3 as refused; HaltAlways halts.
    let mut st = harness::genesis();
    st.activation = Some(S1);
    let mut p2 = Prover::new();
    let mut steps = p2.long_history();
    steps.extend(p2.steps(&w, S1, T_H, &[true, true, true, true, false]));
    let rep = apply_with_policy(&mut st.clone(), &harness::ctx(&w), &steps, AggregatePolicy::SuccessorRefuses).unwrap();
    assert_eq!(rep.decisions.last().unwrap().outcome, btc_pool_scan::Outcome::Rejected("input is not reflection-eligible (successor rule)"));
    assert!(matches!(apply_with_policy(&mut st, &harness::ctx(&w), &steps, AggregatePolicy::HaltAlways), Err(ScanError::Halt { height: T_H, .. })));
}

#[test]
fn live_reflection_advances_through_a_historical_stall() {
    let w = same_block_world();
    let p0 = pred(S1 - 1);
    let mut prover = Prover::new();
    let mut hist = prover.long_history();
    hist.extend(prover.steps(&w, S1, X2, &[true, true, true, true]));
    let lv = live(&w, T_H, T_H + 1);
    let mut rec = Rec::default();
    let (s, _) = complete_initialization(pending::<TestGen>(&w, &p0, T_H + 1, None), &input(no_eth(), &[], &hist, &lv), &mut rec).unwrap();
    assert_eq!((s.state().live_height(), s.state().processed()), ((T_H + 1) as u64, X2));
    assert_eq!(rec.heights, (S1..=T_H + 1).collect::<Vec<_>>());
    // The next cycle cannot pass the stalled block either, and a live-only cycle keeps going.
    let tr = settle_initialization(&view(&p0, hash_at(&w, S1 - 1)), &s, &relay(&w, T_H + 1)).unwrap();
    let prior_snapshot = retry_snapshot(s.state());
    let stalled = prover.steps(&w, T_H, T_H, &[true]);
    let r = next_cycle(&w, s.state(), &tr, T_H + 2, &input(no_eth(), &[], &stalled, &live(&w, T_H + 2, T_H + 2)), &mut Rec::default());
    assert!(matches!(r.err(), Some(TransitionError::HistoricalHalt { height: T_H, .. })));
    assert_eq!(retry_snapshot(s.state()), prior_snapshot);
    let (s2, _) = next_cycle(&w, s.state(), &tr, T_H + 2, &input(no_eth(), &[], &[], &live(&w, T_H + 2, T_H + 2)), &mut Rec::default()).unwrap();
    assert_eq!((s2.state().live_height(), s2.state().processed()), ((T_H + 2) as u64, X2));
    assert_eq!(s2.state().pool().voa.root, prior_snapshot.0);
    assert_eq!(s2.state().pool().tree.root, prior_snapshot.2);

    let mut retry_prover = Prover::new();
    let mut prefix = retry_prover.long_history();
    prefix.extend(retry_prover.steps(&w, S1, X2, &[true, true, true, true]));
    let producer = same_block_producer(&w, &mut retry_prover, 1);
    let Step::Block(block) = retry_prover.steps(&w, T_H, T_H, &[true]).pop().unwrap() else { unreachable!() };
    let ordered = Step::OrderedBlock { block, producer };
    let (retry, rep) = next_cycle(&w, s.state(), &tr, T_H + 2,
        &input(no_eth(), &[], std::slice::from_ref(&ordered), &live(&w, T_H + 2, T_H + 2)), &mut Rec::default()).unwrap();
    assert_eq!(rep.decisions.last().map(|d| (&d.outcome, d.backed)), Some((&Outcome::Accepted, Some(true))));
    prefix.push(ordered);
    let (uninterrupted, _) = complete_initialization(pending::<TestGen>(&w, &p0, T_H + 2, None),
        &input(no_eth(), &[], &prefix, &live(&w, T_H + 1, T_H + 2)), &mut Rec::default()).unwrap();
    assert_eq!(retry.state().digest(), uninterrupted.state().digest());
    assert_eq!(retry_snapshot(s.state()), prior_snapshot);
}

// ───────────── authenticated zero-hop TAC issuance ─────────────

fn direct_fixture() -> serde_json::Value {
    serde_json::from_str(include_str!("../../fixtures/m15_direct_issuance.json")).unwrap()
}

/// This chain contains the real fixture etch, then only unrelated transactions until the direct
/// shield. It deliberately omits the long-history transfer that would spend CETCH:0.
fn direct_world_to(last: u32) -> World {
    let ch = harness::chain();
    let f = direct_fixture();
    let tx = hex::decode(f["shieldTx"].as_str().unwrap()).unwrap();
    assert_eq!(hex::decode(f["etchTx"].as_str().unwrap()).unwrap(), ch.etch.tx);
    let mut headers = vec![ch.headers[0].clone()];
    let mut body = std::collections::HashMap::new();
    for height in BASE + 1..=last {
        let txs = if height == S1 { vec![tx.clone()] } else { vec![filler(height)] };
        let (root, all) = harness::full_block(&txs, 7_000 + height);
        headers.push(common::mine(headers.last().map(Vec::as_slice), &root, 7_000 + height));
        if height >= S1 { body.insert(height, all); }
    }
    let refs: Vec<&[u8]> = headers.iter().map(Vec::as_slice).collect();
    let anchor = cxfer_core::bitcoin::double_sha256(headers.last().unwrap());
    let blocks = harness::ConfirmedBlocks::from_header_chain(&refs, &anchor, BASE).unwrap();
    let roots = common::roots_of(&headers);
    let base = harness::BaseLeaves::from_etch(&ch.asset, &ch.etch_witness(), &roots).unwrap();
    World { blocks, roots, base, body, t_block: None, last, headers }
}

fn direct_world() -> World { direct_world_to(S1) }

fn direct_issuance(p: &mut Prover) -> Step {
    let ch = harness::chain();
    let key = outpoint_key(&ch.etch.txid, 0);
    let commitment_hash = harness::commitment_hash_compressed(&ch.c0).unwrap();
    let acc = Prover::acc(&p.consumed);
    let consumed = match harness::imt_member(&acc, &key) {
        Some((next, index, path)) => btc_pool_scan::Consumed::Yes { next, index, path },
        None => btc_pool_scan::Consumed::Fresh(harness::imt_absent_insert(&acc, &key)),
    };
    let fold = p.record_voa(key, ch.asset, ch.c0);
    Step::Issuance(DirectIssuance { etch: ch.etch_witness(), output_vout: 0, commitment_hash, consumed, fold })
}

fn direct_steps(w: &World, p: &mut Prover) -> Vec<Step> {
    let issuance = direct_issuance(p);
    let block = p.steps(w, S1, S1, &[true]).pop().unwrap();
    vec![issuance, block]
}

#[test]
fn direct_issuance_halts_without_provenance_and_replays_with_authenticated_etch() {
    let w = direct_world_to(S1 + 2);
    let f = direct_fixture();
    let p0 = pred(S1 - 1);
    let mut unknown = Prover::new();
    let block_only = unknown.steps(&w, S1, S1, &[true]);
    let mut scan = harness::genesis();
    let before = scan.digest();
    let err = apply_with_policy(&mut scan, &harness::ctx(&w), &block_only, AggregatePolicy::HaltAlways).unwrap_err();
    assert!(matches!(err, ScanError::Halt { height: S1, reason, .. } if reason.contains("undecidable")), "{err:?}");
    assert_eq!(scan.digest(), before);
    let halted = complete_initialization(pending::<TestGen>(&w, &p0, S1, None),
        &input(no_eth(), &[], &block_only, &[]), &mut Rec::default());
    assert!(matches!(halted, Err(TransitionError::HistoricalHalt { height: S1, .. })));

    let mut p = Prover::new();
    let steps = direct_steps(&w, &mut p);
    let (settlement, report) = complete_initialization(pending::<TestGen>(&w, &p0, S1, None),
        &input(no_eth(), &[], &steps, &[]), &mut Rec::default()).unwrap();
    assert_eq!(report.blocks, 1);
    assert_eq!(report.decisions.len(), 1);
    assert_eq!(report.decisions[0].outcome, Outcome::Accepted);
    assert_eq!(report.decisions[0].backed, Some(true));
    let state = settlement.state();
    assert_eq!(state.processed(), S1);
    assert_eq!(hex::encode(state.pool().tree.root), f["canonical"]["root"].as_str().unwrap());
    assert_eq!(state.pool().tree.size, f["canonical"]["leaves"].as_u64().unwrap());
    assert_eq!(state.pool().nf_slots, 1);
    assert!(state.pool().latched.is_empty());
    assert_eq!(state.pool().voa, p.voa.state());
    assert_eq!(state.scan().consumed_outpoints_root, provenance_voa::consumed_root(&Prover::acc(&p.consumed)));
    assert_eq!(state.authorize_recovery(&state.digest()), Err(V2Error::RecoveryDisabled));

    // The live frontier can move while this historical block is unresolved. Retry the same
    // historical prefix against that settled state, first with no evidence, then a bad etch.
    let (lagged, _) = complete_initialization(pending::<TestGen>(&w, &p0, S1 + 1, None),
        &input(no_eth(), &[], &[], &live(&w, S1, S1 + 1)), &mut Rec::default()).unwrap();
    let trusted = settle_initialization(&view(&p0, hash_at(&w, S1 - 1)), &lagged, &relay(&w, S1 + 1)).unwrap();
    let snapshot = retry_snapshot(lagged.state());
    let stalled = next_cycle(&w, lagged.state(), &trusted, S1 + 2,
        &input(no_eth(), &[], &block_only, &live(&w, S1 + 2, S1 + 2)), &mut Rec::default());
    assert!(matches!(stalled, Err(TransitionError::HistoricalHalt { height: S1, .. })));
    assert_eq!(retry_snapshot(lagged.state()), snapshot);
    let mut bad_prover = Prover::new();
    let mut bad = direct_steps(&w, &mut bad_prover);
    let Step::Issuance(i) = &mut bad[0] else { unreachable!() };
    i.etch.wtxid_siblings[0][0] ^= 1;
    let rejected = next_cycle(&w, lagged.state(), &trusted, S1 + 2,
        &input(no_eth(), &[], &bad, &live(&w, S1 + 2, S1 + 2)), &mut Rec::default());
    assert!(matches!(rejected, Err(TransitionError::Pool(_))));
    assert_eq!(retry_snapshot(lagged.state()), snapshot);
    let (retry, rep) = next_cycle(&w, lagged.state(), &trusted, S1 + 2,
        &input(no_eth(), &[], &steps, &live(&w, S1 + 2, S1 + 2)), &mut Rec::default()).unwrap();
    assert_eq!(rep.decisions[0].backed, Some(true));
    let (uninterrupted, _) = complete_initialization(pending::<TestGen>(&w, &p0, S1 + 2, None),
        &input(no_eth(), &[], &steps, &live(&w, S1 + 1, S1 + 2)), &mut Rec::default()).unwrap();
    assert_eq!(retry.state().digest(), uninterrupted.state().digest());
    assert_eq!(retry_snapshot(lagged.state()), snapshot);
}

#[test]
fn direct_issuance_rejects_substitutions_consumption_and_uncommitted_supply_atomically() {
    let w = direct_world();
    let ch = harness::chain();
    let key = outpoint_key(&ch.etch.txid, 0);
    for case in 0..7 {
        let mut p = Prover::new();
        let mut steps = direct_steps(&w, &mut p);
        let Step::Issuance(i) = &mut steps[0] else { unreachable!() };
        match case {
            0 => i.output_vout = 1,
            1 => i.commitment_hash[0] ^= 1,
            2 => i.etch.tx[80] ^= 1,
            3 => i.etch.siblings[0][0] ^= 1,
            4 => {
                let btc_pool_scan::Consumed::Fresh(w) = &mut i.consumed else { unreachable!() };
                w.low_value[0] ^= 1;
            }
            5 => i.etch.wtxid_siblings[0][0] ^= 1,
            6 => i.fold = harness::VoaFoldWitness::Present { next: [0; 32], index: 0, path: vec![] },
            _ => unreachable!(),
        }
        let mut st = harness::genesis();
        let before = st.digest();
        assert!(apply_with_policy(&mut st, &harness::ctx(&w), &steps, AggregatePolicy::HaltAlways).is_err(), "case {case}");
        assert_eq!(st.digest(), before, "case {case}");
    }
    let mut p = Prover::new();
    let steps = direct_steps(&w, &mut p);
    let mut consumed = Prover::acc(&[]);
    consumed.insert(&key);
    let mut st = btc_pool_scan::ScanState::genesis(S1, provenance_voa::consumed_root(&consumed), 2, None);
    let before = st.digest();
    assert!(apply_with_policy(&mut st, &harness::ctx(&w), &steps, AggregatePolicy::HaltAlways).is_err());
    assert_eq!(st.digest(), before);

    let absent_base = harness::BaseLeaves::none();
    let mut ctx = harness::ctx(&w);
    ctx.base = &absent_base;
    let mut st = harness::genesis();
    let before = st.digest();
    assert!(apply_with_policy(&mut st, &ctx, &steps, AggregatePolicy::HaltAlways).is_err());
    assert_eq!(st.digest(), before);
    assert!(provenance_voa::verify_direct_issuance(&[0x99; 32], &w.base, &ch.etch_witness(), &w.roots, 0,
        &harness::commitment_hash_compressed(&ch.c0).unwrap()).is_err());
    let fork = common::mine(None, &[0x42; 32], 11);
    let fork_roots = common::roots_of(&[fork]);
    assert!(provenance_voa::verify_direct_issuance(&ch.asset, &w.base, &ch.etch_witness(), &fork_roots, 0,
        &harness::commitment_hash_compressed(&ch.c0).unwrap()).is_err());
    // A valid anchored suffix that no longer includes the etch models the evidence available
    // after the bounded header window has moved past it. The committed base alone cannot insert.
    let suffix: Vec<&[u8]> = w.headers[1..].iter().map(Vec::as_slice).collect();
    let suffix_roots = provenance_voa::ConfirmedRoots::from_header_chain(&suffix, &hash_at(&w, S1)).unwrap();
    let mut suffix_ctx = harness::ctx(&w);
    suffix_ctx.roots = &suffix_roots;
    let mut st = harness::genesis();
    let before = st.digest();
    assert!(matches!(apply_with_policy(&mut st, &suffix_ctx, &steps, AggregatePolicy::HaltAlways),
        Err(ScanError::Invalid("voa: issuance etch is not authenticated"))));
    assert_eq!(st.digest(), before);
    let mut wrong_asset = harness::ctx(&w);
    wrong_asset.checkpoint_asset = [0x99; 32];
    let mut st = harness::genesis();
    let before = st.digest();
    assert!(apply_with_policy(&mut st, &wrong_asset, &steps, AggregatePolicy::HaltAlways).is_err());
    assert_eq!(st.digest(), before);
}

#[test]
fn direct_issuance_retry_observes_new_ethereum_consumption_without_backing_credit() {
    let w = direct_world_to(S1 + 3);
    let ch = harness::chain();
    let key = outpoint_key(&ch.etch.txid, 0);
    let mut blind = [0u8; 32];
    blind[30..].copy_from_slice(&0x5151u16.to_be_bytes());
    let (cx, cy) = cxfer_core::pedersen_commit_xy(1000, &blind);
    assert_eq!(cxfer_core::compress(&cxfer_core::from_affine_xy(&cx, &cy).unwrap()), ch.c0);
    let mut p0 = pred(S1 - 1);
    let (consume, eth) = eth_consume_note(&mut p0, &[], ch.etch.txid, 0, ch.asset, cx, cy, h(0x63));

    let mut unknown = Prover::new();
    let block_only = unknown.steps(&w, S1, S1, &[true]);
    let first = complete_initialization(pending::<TestGen>(&w, &p0, S1, None),
        &input(no_eth(), &[], &block_only, &[]), &mut Rec::default());
    assert!(matches!(first, Err(TransitionError::HistoricalHalt { height: S1, .. })));
    let (lagged, _) = complete_initialization(pending::<TestGen>(&w, &p0, S1 + 1, None),
        &input(no_eth(), &[], &[], &live(&w, S1, S1 + 1)), &mut Rec::default()).unwrap();
    let trusted = settle_initialization(&view(&p0, hash_at(&w, S1 - 1)), &lagged, &relay(&w, S1 + 1)).unwrap();
    let (consumed, _) = next_cycle(&w, lagged.state(), &trusted, S1 + 2,
        &input(eth, std::slice::from_ref(&consume), &[], &live(&w, S1 + 2, S1 + 2)), &mut Rec::default()).unwrap();
    let trusted_consumed = settle_cycle(&trusted, &consumed, &relay(&w, S1 + 2)).unwrap();
    assert_eq!(consumed.state().scan().consumed_count, 1);
    assert_eq!(consumed.state().scan().consumed_outpoints_root,
        provenance_voa::consumed_root(&Prover::acc(&[key])));
    let before = retry_snapshot(consumed.state());

    // Evidence for the old empty consumed set must not be replayed after Ethereum consumed CETCH:0.
    let mut stale_prover = Prover::new();
    let stale = direct_steps(&w, &mut stale_prover);
    let rejected = next_cycle(&w, consumed.state(), &trusted_consumed, S1 + 3,
        &input(eth, &[], &stale, &live(&w, S1 + 3, S1 + 3)), &mut Rec::default());
    assert!(matches!(rejected, Err(TransitionError::Pool(_))));
    assert_eq!(retry_snapshot(consumed.state()), before);

    let mut bad_prover = Prover::new();
    bad_prover.consumed.push(key);
    let mut bad_issuance = direct_steps(&w, &mut bad_prover);
    let Step::Issuance(i) = &mut bad_issuance[0] else { unreachable!() };
    let btc_pool_scan::Consumed::Yes { index, .. } = &mut i.consumed else { unreachable!() };
    *index = 0;
    let rejected = next_cycle(&w, consumed.state(), &trusted_consumed, S1 + 3,
        &input(eth, &[], &bad_issuance, &live(&w, S1 + 3, S1 + 3)), &mut Rec::default());
    assert!(matches!(rejected, Err(TransitionError::Pool("issuance: consumed membership invalid"))));
    assert_eq!(retry_snapshot(consumed.state()), before);

    let mut bad_prover = Prover::new();
    bad_prover.consumed.push(key);
    let mut bad_input = direct_steps(&w, &mut bad_prover);
    let Step::Block(b) = &mut bad_input[1] else { unreachable!() };
    let EventWitness::Shield { inputs } = &mut b.witnesses[0] else { unreachable!() };
    let InputWitness::Voa { consumed: btc_pool_scan::Consumed::Yes { index, .. }, .. } = &mut inputs[0] else { unreachable!() };
    *index = 0;
    let rejected = next_cycle(&w, consumed.state(), &trusted_consumed, S1 + 3,
        &input(eth, &[], &bad_input, &live(&w, S1 + 3, S1 + 3)), &mut Rec::default());
    assert!(matches!(rejected, Err(TransitionError::Pool("witness: consumed membership invalid"))));
    assert_eq!(retry_snapshot(consumed.state()), before);

    // Authenticated consumed membership still identifies the commitment for canonical acceptance.
    // The shield is accepted but cannot contribute backing, so TAC latches instead of being credited.
    let mut prover = Prover::new();
    prover.consumed.push(key);
    let steps = direct_steps(&w, &mut prover);
    let (retry, report) = next_cycle(&w, consumed.state(), &trusted_consumed, S1 + 3,
        &input(eth, &[], &steps, &live(&w, S1 + 3, S1 + 3)), &mut Rec::default()).unwrap();
    assert_eq!(report.decisions[0].outcome, Outcome::Accepted);
    assert_eq!(report.decisions[0].backed, Some(false));
    assert_eq!(retry.state().pool().latched, vec![tac()]);
    assert_eq!(retry.state().scan().consumed_outpoints_root, before.1);
    assert_eq!(retry.state().pool().tree.root, harness::h32(direct_fixture()["canonical"]["root"].as_str().unwrap()));
    assert_eq!(retry.state().authorize_recovery(&retry.state().digest()), Err(V2Error::RecoveryDisabled));
    let (uninterrupted, _) = complete_initialization(pending::<TestGen>(&w, &p0, S1 + 3, None),
        &input(eth, std::slice::from_ref(&consume), &steps, &live(&w, S1 + 1, S1 + 3)), &mut Rec::default()).unwrap();
    assert_eq!(retry.state().digest(), uninterrupted.state().digest());
    assert_eq!(retry_snapshot(consumed.state()), before);
}

// ───────────── conflicting inputs and Ethereum consumption first ─────────────

/// An Ethereum consume of `(txid, vout)`, folded against `p`'s live and spent sets and its consumed accumulator `acc`.
fn eth_consume(p: &mut ScanReflection, acc_keys: &[Hash], txid: Hash, vout: u32) -> (EthConsume, AssumedEthView) {
    eth_consume_note(p, acc_keys, txid, vout, tac(), h(0x61), h(0x62), h(0x63))
}

#[allow(clippy::too_many_arguments)]
fn eth_consume_note(p: &mut ScanReflection, acc_keys: &[Hash], txid: Hash, vout: u32,
    asset: Hash, cx: Hash, cy: Hash, auth: Hash) -> (EthConsume, AssumedEthView) {
    let op = outpoint_key(&txid, vout);
    p.live.insert(&op, &commitment_hash(&cx, &cy), &asset, &auth);
    let leaf = btc_note_leaf(&asset, &cx, &cy, &auth);
    let nu = nullifier(&leaf);
    let spend_root = h(0x64);
    let consumed_val = keccak_bytes(&[spend_root, leaf].concat());
    let set_leaf = eth_consumed_leaf(&EthConsumed { nullifier: nu, spend_root: consumed_val });
    let set_root = keccak_merkle_root(&[set_leaf]);
    let set_path = harness::merkle_path(&[set_leaf], 0);
    let spent = cxfer_core::ImtAccumulator::new();
    assert_eq!(spent.root(), p.spent_root);
    let s = harness::imt_absent_insert(&spent, &nu);
    let o = harness::imt_absent_insert(&Prover::acc(acc_keys), &op);
    let c = EthConsume {
        nu,
        consumed_val,
        btc_spend_root: spend_root,
        cx,
        cy,
        source_txid: txid,
        source_vout: vout,
        set_path,
        s_low_value: s.low_value,
        s_low_next: s.low_next,
        s_low_index: s.low_index,
        s_low_path: s.low_path,
        s_new_path: s.new_path,
        o_low_value: o.low_value,
        o_low_next: o.low_next,
        o_low_index: o.low_index,
        o_low_path: o.low_path,
        o_new_path: o.new_path,
    };
    (c, AssumedEthView::assume(set_root, 1))
}

#[test]
fn ethereum_consumption_is_folded_before_bitcoin_and_latches_a_conflicting_shield() {
    let w = main_world(S3);
    let s1_tx = parse_tx(&tx_of("S1")).unwrap();
    let (txid, vout) = (s1_tx.inputs[1].0, s1_tx.inputs[1].1);
    let key = outpoint_key(&txid, vout);
    let mut p0 = pred(S1 - 1);
    let (c, eth) = eth_consume(&mut p0, &[], txid, vout);
    // The prover knows the fast lane retired S1's input, so its witness proves membership.
    let mut prover = Prover::new();
    prover.consumed.push(key);
    let mut hist = prover.long_history();
    hist.extend(prover.steps(&w, S1, X1, &[true, true]));
    let pend = pending::<TestGen>(&w, &p0, X1, None);
    let (s, rep) = complete_initialization(pend, &input(eth, std::slice::from_ref(&c), &hist, &[]), &mut Rec::default()).unwrap();
    let st = s.state();
    assert_eq!(st.scan().consumed_count, 1);
    assert_eq!(rep.decisions[0].backed, Some(false), "the shield's input was consumed on Ethereum first");
    assert_eq!(st.pool().latched, vec![tac()]);
    assert_eq!((rep.credited_exits, rep.unbacked_exits), (0, 1));
    assert_eq!(st.scan().consumed_outpoints_root, provenance_voa::consumed_root(&Prover::acc(&prover.consumed)));
    // Without the consume, the same shield's input is fresh: the witness built for "consumed" no longer verifies.
    let pend = pending::<TestGen>(&w, &pred(S1 - 1), X1, None);
    assert!(matches!(complete_initialization(pend, &input(no_eth(), &[], &hist, &[]), &mut Rec::default()).err(), Some(TransitionError::Pool(_))));
}

#[test]
fn undrained_ethereum_consumes_and_failed_history_change_nothing() {
    let w = main_world(S3);
    let s1_tx = parse_tx(&tx_of("S1")).unwrap();
    let (txid, vout) = (s1_tx.inputs[1].0, s1_tx.inputs[1].1);
    let mut p0 = pred(S1 - 1);
    let (c, eth) = eth_consume(&mut p0, &[], txid, vout);
    // The authenticated count says one consume exists; folding none is refused.
    let pend = pending::<TestGen>(&w, &p0, S1, None);
    let lv = live(&w, S1, S1);
    assert_eq!(complete_initialization(pend, &input(eth, &[], &[], &lv), &mut Rec::default()).err(), Some(TransitionError::EthNotDrained));
    // Consume folded, then the historical batch fails (a witness built for a fresh input): nothing is kept.
    let pend = pending::<TestGen>(&w, &p0, X1, None);
    let before = (pend.state().digest(), pend.state().scan().consumed_outpoints_root, pend.state().scan().consumed_count);
    let mut prover = Prover::new();
    let mut hist = prover.long_history();
    hist.extend(prover.steps(&w, S1, X1, &[true, true]));
    let r = complete_initialization(pend, &input(eth, std::slice::from_ref(&c), &hist, &[]), &mut Rec::default());
    assert!(matches!(r.err(), Some(TransitionError::Pool(_))));
    let again = pending::<TestGen>(&w, &p0, X1, None);
    assert_eq!((again.state().digest(), again.state().scan().consumed_outpoints_root, again.state().scan().consumed_count), before);
}

#[test]
fn live_reflection_cannot_touch_the_consumed_accumulator() {
    let w = main_world(S1 + 1);
    let p0 = pred(S1 - 1);
    let lv = live(&w, S1, S1 + 1);
    let r = complete_initialization(pending::<TestGen>(&w, &p0, S1 + 1, None), &input(no_eth(), &[], &[], &lv), &mut Rogue);
    assert_eq!(r.err(), Some(TransitionError::LiveTouchedConsumed(S1)));
}

// ───────────── checkpoint chronology ─────────────

#[test]
fn checkpoint_evidence_ends_at_the_previous_block() {
    // T sits two filler blocks above X2 and one filler follows it. T's checkpoint credits T's output; its evidence is
    // T's own transaction.
    let mut list: Vec<(u32, Vec<Vec<u8>>)> = ["S1", "X1", "S2", "X2"].iter().map(|n| (h_of(n), vec![tx_of(n)])).collect();
    list.push((X2 + 1, vec![filler(X2 + 1)]));
    list.push((X2 + 2, vec![filler(X2 + 2)]));
    list.push((X2 + 3, vec![tx_of("T")]));
    list.push((X2 + 4, vec![filler(X2 + 4)]));
    let w = world(&list);
    let p0 = pred(S1 - 1);
    let tip = X2 + 4;
    // `at`: the height of the block the checkpoint is placed before (None: after the last block).
    let build = |at: Option<u32>| {
        let mut p = Prover::new();
        let mut steps = p.long_history();
        steps.extend(p.steps(&w, S1, X2, &[true, true, true, true]));
        match at {
            Some(x) => {
                steps.extend(p.steps(&w, X2 + 1, x - 1, &[]));
                steps.push(p.checkpoint_t(&w));
                steps.extend(p.steps(&w, x, tip, &[]));
            }
            None => {
                steps.extend(p.steps(&w, X2 + 1, tip, &[]));
                steps.push(p.checkpoint_t(&w));
            }
        }
        steps
    };
    let run_at = |at: Option<u32>| complete_initialization(pending::<TestGen>(&w, &p0, tip, None), &input(no_eth(), &[], &build(at), &[]), &mut Rec::default());
    // Before X2+1 or X2+2: T's block is in the future. Before X2+3 (T's own block): same-block evidence, which could
    // include transactions after a shield in that block. All are refused because T's root is not in scope.
    for at in [X2 + 1, X2 + 2, X2 + 3] {
        let e = run_at(Some(at)).err();
        assert!(matches!(e, Some(TransitionError::Pool(m)) if m.contains("root") || m.contains("confirmed") || m.contains("canonical")), "at {at}: {e:?}");
    }
    // After T's block, before the next one: earlier-block evidence, accepted.
    let (s, rep) = run_at(Some(X2 + 4)).unwrap();
    assert_eq!((rep.checkpoints, s.state().processed()), (3, tip));
    // As the batch's last step it is refused (trailing).
    assert_eq!(run_at(None).err(), Some(TransitionError::HistoricalRange));
}

#[test]
fn cross_segment_checkpoint_evidence_is_accepted_from_earlier_blocks() {
    // The first long-history checkpoint (hops 1..256) spans a junction placed at every tenth header of the history;
    // its evidence all lies below S1, the first block A2 scans after it.
    let w = main_world(X1);
    for split in [10, 128, 250] {
        let mut prover = Prover::new();
        let mut hist = prover.long_history();
        hist.extend(prover.steps(&w, S1, X1, &[true, true]));
        let pend = pending::<TestGen>(&w, &pred(S1 - 1), X1, Some(split));
        let (s, rep) = complete_initialization(pend, &input(no_eth(), &[], &hist, &[]), &mut Rec::default()).unwrap();
        assert_eq!((rep.checkpoints, s.state().processed()), (2, X1), "split {split}");
    }
}

// ───────────── range and body checks ─────────────

#[test]
fn historical_and_live_ranges_are_exact() {
    let w = main_world(S3);
    let p0 = pred(S1 - 1);
    let mut prover = Prover::new();
    let mut hist = prover.long_history();
    hist.extend(prover.steps(&w, S1, S2_H, &[true, true, true]));
    // P + k beyond T.
    let r = complete_initialization(pending::<TestGen>(&w, &p0, X1, None), &input(no_eth(), &[], &hist, &[]), &mut Rec::default());
    assert_eq!(r.err(), Some(TransitionError::HistoricalRange));
    // A missing live body, an extra one, and a tampered one.
    let lv = live(&w, S1, S1 + 1);
    let r = complete_initialization(pending::<TestGen>(&w, &p0, S1 + 2, None), &input(no_eth(), &[], &[], &lv), &mut Rec::default());
    assert_eq!(r.err(), Some(TransitionError::LiveBlocks));
    let lv = live(&w, S1, S1 + 2);
    let r = complete_initialization(pending::<TestGen>(&w, &p0, S1 + 1, None), &input(no_eth(), &[], &[], &lv), &mut Rec::default());
    assert_eq!(r.err(), Some(TransitionError::LiveBlocks));
    let mut lv = live(&w, S1, S1 + 1);
    lv[1].txs[1][10] ^= 1;
    let r = complete_initialization(pending::<TestGen>(&w, &p0, S1 + 1, None), &input(no_eth(), &[], &[], &lv), &mut Rec::default());
    assert_eq!(r.err(), Some(TransitionError::LiveBody(S1 + 1)));
    // Checkpoints without a block.
    let only_cps = prover.long_history();
    let r = complete_initialization(pending::<TestGen>(&w, &p0, S1, None), &input(no_eth(), &[], &only_cps, &live(&w, S1, S1)), &mut Rec::default());
    assert_eq!(r.err(), Some(TransitionError::HistoricalRange));
    assert_eq!(TEST_POOL_START, S1);
}
const S2_H: u32 = 900_261;

// ───────────── P1: an invented supply base cannot authorize provenance ─────────────

#[test]
fn an_invented_supply_base_cannot_root_a_checkpoint() {
    let w = main_world(X1);
    let p0 = pred(S1 - 1);
    let pend = pending::<TestGen>(&w, &p0, X1, None);
    let real = pend.state().clone();
    let b = real.base();
    // The same four committed fields, so the same digest, but no authenticated BaseLeaves behind them.
    let invented = crate::v2::EtchBase::raw(b.asset(), b.etch_txid(), b.commitment_hash(), b.etch_height());
    let forged = V2State::new(real.context(), real.scan().clone(), real.pool().clone(), invented).unwrap();
    assert_eq!(forged.digest(), real.digest(), "the digest alone carries no supply authority");
    let mut prover = Prover::new();
    let mut hist = prover.long_history();
    hist.extend(prover.steps(&w, S1, X1, &[true, true]));
    let inp = input(no_eth(), &[], &hist, &[]);
    let e = run(&forged, pend.ancestry(), &inp, &mut Rec::default()).err();
    assert!(matches!(e, Some(TransitionError::Pool(_))), "{e:?}");
    // The authenticated base, on the same ancestry and steps, roots the same checkpoint.
    let (next, rep) = run(&real, pend.ancestry(), &inp, &mut Rec::default()).unwrap();
    assert_eq!((rep.checkpoints, next.processed()), (2, X1));
}

// ───────────── P2: overlapping reflection runs before A2, and the block spends no outpoint twice ─────────────

/// Records the consumed-set root the reflection sees at each block.
#[derive(Default)]
struct Snap {
    seen: Vec<(u32, Hash)>,
}
impl LiveReflectionModel for Snap {
    fn reflect_block(&mut self, scan: &mut ScanReflection, height: u32, _txs: &[Vec<u8>]) -> Result<(), &'static str> {
        self.seen.push((height, scan.consumed_outpoints_root));
        Ok(())
    }
}

#[test]
fn overlapping_reflection_sees_the_consumed_set_before_that_blocks_a2_inserts() {
    let w = main_world(X1);
    let s1_tx = parse_tx(&tx_of("S1")).unwrap();
    let key = outpoint_key(&s1_tx.inputs[1].0, s1_tx.inputs[1].1);
    let mut prover = Prover::new();
    let mut hist = prover.long_history();
    hist.extend(prover.steps(&w, S1, X1, &[true, true]));
    let pend = pending::<TestGen>(&w, &pred(S1 - 1), X1, None);
    let empty = pend.state().scan().consumed_outpoints_root;
    let mut snap = Snap::default();
    let (s, _) = complete_initialization(pend, &input(no_eth(), &[], &hist, &[]), &mut snap).unwrap();
    let after_s1 = provenance_voa::consumed_root(&Prover::acc(&[key]));
    // S1's shield inserts its input in its own block: the reflection of S1 still sees the set without it (reflection,
    // then A2), and the reflection of X1 sees it.
    assert_eq!(snap.seen, vec![(S1, empty), (X1, after_s1)]);
    assert_eq!(s.state().scan().consumed_outpoints_root, after_s1);
}

#[test]
fn an_overlapping_block_spending_an_outpoint_twice_is_refused() {
    let s1_tx = parse_tx(&tx_of("S1")).unwrap();
    let (txid, vout) = (s1_tx.inputs[1].0, s1_tx.inputs[1].1);
    // Another transaction whose first input (what a burn-deposit reads) is the outpoint S1's shield consumes (what A2
    // inserts): the only way the two lanes' order could matter.
    let burn_like = common::build_reveal_tx(&[0x22], &txid, vout);
    let w = world(&[(S1, vec![tx_of("S1"), burn_like.clone()]), (X1, vec![filler(X1)])]);
    let mut prover = Prover::new();
    let mut hist = prover.long_history();
    hist.extend(prover.steps(&w, S1, S1, &[true]));
    let pend = pending::<TestGen>(&w, &pred(S1 - 1), X1, None);
    let lv = live(&w, X1, X1);
    let r = complete_initialization(pend, &input(no_eth(), &[], &hist, &lv), &mut Rec::default());
    assert_eq!(r.err(), Some(TransitionError::DuplicateSpend(S1)));
    // In the opposite order inside the block, too.
    let w = world(&[(S1, vec![burn_like, tx_of("S1")]), (X1, vec![filler(X1)])]);
    let mut prover = Prover::new();
    let mut hist = prover.long_history();
    hist.extend(prover.steps(&w, S1, S1, &[true]));
    let r = complete_initialization(pending::<TestGen>(&w, &pred(S1 - 1), X1, None), &input(no_eth(), &[], &hist, &live(&w, X1, X1)), &mut Rec::default());
    assert_eq!(r.err(), Some(TransitionError::DuplicateSpend(S1)));
    // One transaction listing the same outpoint twice.
    let twice = carrier(&[0x22], &[([0x77; 32], 0, None)], &[(1, vec![0x51])]);
    let w = world(&[(S1, vec![tx_of("S1")]), (X1, vec![twice])]);
    let mut prover = Prover::new();
    let mut hist = prover.long_history();
    hist.extend(prover.steps(&w, S1, X1, &[true]));
    let r = complete_initialization(pending::<TestGen>(&w, &pred(S1 - 1), X1, None), &input(no_eth(), &[], &hist, &[]), &mut Rec::default());
    assert_eq!(r.err(), Some(TransitionError::DuplicateSpend(X1)));
}

#[test]
fn settled_records_come_only_from_settlement() {
    // SettledV2 has no public constructor or public fields, and the stand-ins are built only by `assume`.
    let w = main_world(S1 + 1);
    let p0 = pred(S1 - 1);
    let lv = live(&w, S1, S1 + 1);
    let (s, _) = complete_initialization(pending::<TestGen>(&w, &p0, S1 + 1, None), &input(no_eth(), &[], &[], &lv), &mut Rec::default()).unwrap();
    let tr = settle_initialization(&view(&p0, hash_at(&w, S1 - 1)), &s, &relay(&w, S1 + 1)).unwrap();
    assert_eq!((tr.digest(), tr.tip_height(), tr.tip_hash(), tr.context()), (s.state().digest(), S1 + 1, hash_at(&w, S1 + 1), s.state().context()));
    let e = AssumedEthView::assume(h(1), 3);
    assert_eq!((e.consumed_set_root(), e.consumed_count()), (h(1), 3));
}

// ───────────── Tranche 7.6 B: persisted-state reconstruction ─────────────

/// A live-only first cycle to S1 + 2, settled: (state, settled record, world).
fn settled_live_only() -> (V2State, SettledV2, World) {
    let w = main_world(S3);
    let p0 = pred(S1 - 1);
    let lv = live(&w, S1, S1 + 2);
    let (s, _) = complete_initialization(pending::<TestGen>(&w, &p0, S1 + 2, None), &input(no_eth(), &[], &[], &lv), &mut Rec::default()).unwrap();
    let tr = settle_initialization(&view(&p0, hash_at(&w, S1 - 1)), &s, &relay(&w, S1 + 2)).unwrap();
    (s.state().clone(), tr, w)
}
fn etch() -> provenance_voa::EtchWitness {
    harness::chain().etch_witness()
}

#[test]
fn a_persisted_state_reconstructs_and_its_base_roots_provenance() {
    let (st, tr, w) = settled_live_only();
    let persisted = st.persist();
    let chain = chain_to(&w, S1 + 2);
    // Two segments across the history, too.
    for segs in [vec![&chain[..]], vec![&chain[..100], &chain[100..]]] {
        let back = reconstruct_any_asset(&persisted, &tr, &etch(), &segs).unwrap();
        assert_eq!(back.digest(), st.digest());
        assert_eq!(back.base(), st.base(), "the same authenticated base object, rebuilt");
    }
    // The reconstructed state's base roots the long-history checkpoint in the next cycle.
    let back = reconstruct_any_asset(&persisted, &tr, &etch(), &[&chain]).unwrap();
    let mut prover = Prover::new();
    let mut hist = prover.long_history();
    hist.extend(prover.steps(&w, S1, X1, &[true, true]));
    let lv = live(&w, S1 + 3, S1 + 3);
    let (s2, rep) = next_cycle(&w, &back, &tr, S1 + 3, &input(no_eth(), &[], &hist, &lv), &mut Rec::default()).unwrap();
    assert_eq!((rep.checkpoints, s2.state().processed()), (2, X1));
}

#[test]
fn mismatched_committed_fields_are_refused() {
    let (st, tr, w) = settled_live_only();
    let chain = chain_to(&w, S1 + 2);
    let segs = [&chain[..]];
    let with = |f: &dyn Fn(&mut crate::v2::CommittedEtchBase)| {
        let mut p = st.persist();
        f(&mut p.base);
        reconstruct_any_asset(&p, &tr, &etch(), &segs).err()
    };
    assert!(matches!(with(&|b| b.asset[0] ^= 1), Some(ReconstructError::Etch(_))), "the etch is not this asset's");
    assert_eq!(with(&|b| b.etch_txid[0] ^= 1), Some(ReconstructError::TxidMismatch));
    assert_eq!(with(&|b| b.commitment_hash[0] ^= 1), Some(ReconstructError::CommitmentMismatch));
    assert_eq!(with(&|b| b.etch_height += 1), Some(ReconstructError::HeightMismatch));
    assert_eq!(with(&|b| b.etch_height -= 1), Some(ReconstructError::HeightMismatch));
    // The public path pins TAC; the synthetic etch is not TAC.
    assert_eq!(reconstruct(&st.persist(), &tr, &etch(), &segs).err(), Some(ReconstructError::AssetMismatch));
}

#[test]
fn forged_base_objects_and_tampered_states_are_refused() {
    let (st, tr, w) = settled_live_only();
    let chain = chain_to(&w, S1 + 2);
    let segs = [&chain[..]];
    // A forged etch witness: the transaction no longer proves into the chain.
    let mut forged = etch();
    let n = forged.tx.len() - 5;
    forged.tx[n] ^= 1;
    assert!(matches!(reconstruct_any_asset(&st.persist(), &tr, &forged, &segs), Err(ReconstructError::Etch(_))));
    // A correct base cannot carry a tampered state: the rebuilt digest is not the settled one.
    let mut p = st.persist();
    p.pool.nf_slots += 1;
    assert_eq!(reconstruct_any_asset(&p, &tr, &etch(), &segs).err(), Some(ReconstructError::State(V2Error::Digest)));
    let mut p = st.persist();
    p.scan.note_count += 1;
    assert_eq!(reconstruct_any_asset(&p, &tr, &etch(), &segs).err(), Some(ReconstructError::State(V2Error::Digest)));
    // A persisted state at another height, or under another context, is not the settled one.
    let mut p = st.persist();
    p.scan.height -= 1;
    assert_eq!(reconstruct_any_asset(&p, &tr, &etch(), &segs).err(), Some(ReconstructError::Settled));
    let mut p = st.persist();
    p.context.chain_binding = h(0x31);
    assert_eq!(reconstruct_any_asset(&p, &tr, &etch(), &segs).err(), Some(ReconstructError::Settled));
}

#[test]
fn invalid_reauthentication_ancestry_is_refused() {
    let (st, tr, w) = settled_live_only();
    let p = st.persist();
    // A chain that stops one block below the settled tip.
    let short = chain_to(&w, S1 + 1);
    assert_eq!(reconstruct_any_asset(&p, &tr, &etch(), &[&short]).err(), Some(ReconstructError::Ancestry(crate::ancestry::AncestryError::PrevLive)));
    // A chain to the tip that starts above the etch block.
    let chain = chain_to(&w, S1 + 2);
    assert!(matches!(reconstruct_any_asset(&p, &tr, &etch(), &[&chain[1..]]), Err(ReconstructError::Etch(_))));
    // A broken junction.
    let r = reconstruct_any_asset(&p, &tr, &etch(), &[&chain[..100], &chain[101..]]);
    assert_eq!(r.err(), Some(ReconstructError::Ancestry(crate::ancestry::AncestryError::Junction(1))));
    // A chain ending at another block of the same height range (the tip of a different settled record).
    let other = chain_to(&w, S1 + 3);
    assert!(matches!(reconstruct_any_asset(&p, &tr, &etch(), &[&other]), Err(ReconstructError::Ancestry(_))));
}

// ───────────── Tranche 7.6 C: research recovery precheck (membership and freshness only) ─────────────

use crate::recovery::{prefix_resolved, research_recovery_precheck, ExitClaim, PrecheckRefusal};

struct Seq {
    w: World,
    prover: Prover,
    s3: V2State,
    t3: SettledV2,
    s4: V2State,
    t4: SettledV2,
}

/// The live-only, disjoint, convergent and lagging sequence: s3 is level at S3 (settled t3), s4 lags at S3 + 2 (t4).
fn converged_then_lagging() -> Seq {
    let w = main_world(S3 + 2);
    let p0 = pred(S1 - 1);
    let mut prover = Prover::new();
    let (s1, _) = complete_initialization(pending::<TestGen>(&w, &p0, S1 + 2, None), &input(no_eth(), &[], &[], &live(&w, S1, S1 + 2)), &mut Rec::default()).unwrap();
    let t1 = settle_initialization(&view(&p0, hash_at(&w, S1 - 1)), &s1, &relay(&w, S1 + 2)).unwrap();
    let mut hist = prover.long_history();
    hist.extend(prover.steps(&w, S1, X1, &[true, true]));
    let (s2, _) = next_cycle(&w, s1.state(), &t1, T_H, &input(no_eth(), &[], &hist, &live(&w, S1 + 3, T_H)), &mut Rec::default()).unwrap();
    let t2 = settle_cycle(&t1, &s2, &relay(&w, T_H)).unwrap();
    let mut hist = prover.steps(&w, X1 + 1, T_H, &[true, true]);
    hist.push(prover.checkpoint_t(&w));
    hist.extend(prover.steps(&w, S3, S3, &[true]));
    let (s3, _) = next_cycle(&w, s2.state(), &t2, S3, &input(no_eth(), &[], &hist, &[]), &mut Rec::default()).unwrap();
    let t3 = settle_cycle(&t2, &s3, &relay(&w, S3)).unwrap();
    let (s4, _) = next_cycle(&w, s3.state(), &t3, S3 + 2, &input(no_eth(), &[], &[], &live(&w, S3 + 1, S3 + 2)), &mut Rec::default()).unwrap();
    let t4 = settle_cycle(&t3, &s4, &relay(&w, S3 + 2)).unwrap();
    Seq { w, prover, s3: s3.state().clone(), t3, s4: s4.state().clone(), t4 }
}

/// A claim for `(txid, vout)` with the prover's witnesses; where the prover has no witness, a well-formed wrong one.
fn claim(p: &Prover, txid: Hash, vout: u32) -> ExitClaim {
    let key = outpoint_key(&txid, vout);
    let (asset, ch, voa_next, voa_index, voa_path) = match p.notes.get(&key).copied() {
        Some((asset, c)) => {
            let ch = cxfer_core::commitment_hash_compressed(&c).unwrap();
            match Prover::member(&p.voa, &key, asset, c) {
                Some(m) => (asset, ch, m.next, m.index, m.path),
                None => (asset, ch, [0; 32], 0, vec![[0; 32]; 32]),
            }
        }
        None => (tac(), [0x11; 32], [0; 32], 0, vec![[0; 32]; 32]),
    };
    let acc = Prover::acc(&p.consumed);
    let probe = if p.consumed.contains(&key) { h(0xfe) } else { key };
    let low = harness::imt_absent_insert(&acc, &probe);
    ExitClaim {
        txid,
        vout,
        asset,
        commitment_hash: ch,
        voa_next,
        voa_index,
        voa_path,
        consumed_low_value: low.low_value,
        consumed_low_next: low.low_next,
        consumed_low_index: low.low_index,
        consumed_low_path: low.low_path,
    }
}
fn txid_of(n: &str) -> Hash {
    harness::compute_txid(&tx_of(n)).unwrap()
}

#[test]
fn a_voa_member_passes_the_precheck_even_when_spent_on_bitcoin_and_recovery_stays_disabled() {
    let q = converged_then_lagging();
    let e2 = claim(&q.prover, txid_of("X2"), 0);
    // E2 is X2's exit. It is a VOA member and absent from the shared consumed set (T is a transfer, not a shield), but
    // T already spent it on Bitcoin. The precheck passes anyway: it checks membership and freshness only, not Bitcoin
    // spend status or accepted pool-exit origin. That is why it is a precheck and why recovery stays disabled.
    assert!(!q.prover.consumed.contains(&outpoint_key(&e2.txid, 0)));
    let t_spends_e2 = parse_tx(&tx_of("T")).unwrap().inputs.iter().any(|(id, v, _)| outpoint_key(id, *v) == outpoint_key(&e2.txid, 0));
    assert!(t_spends_e2, "the fixture's T spends E2 on Bitcoin");
    let ok = research_recovery_precheck(&q.s3, &q.t3, &e2).unwrap();
    assert_eq!((ok.outpoint(), ok.asset(), ok.level_height(), ok.digest()), (outpoint_key(&e2.txid, 0), tac(), S3, q.t3.digest()));
    assert_eq!(q.s3.authorize_recovery(&q.t3.digest()), Err(V2Error::RecoveryDisabled));
    assert!(!crate::v2::RECOVERY_ENABLED);
}

#[test]
fn a_stale_converged_state_and_renewed_lag_fail_the_precheck() {
    let q = converged_then_lagging();
    let e2 = claim(&q.prover, txid_of("X2"), 0);
    // The converged state is no longer the current one once a later cycle settled.
    assert_eq!(research_recovery_precheck(&q.s3, &q.t4, &e2), Err(PrecheckRefusal::NotCurrent));
    // The current state lags: P < L.
    assert_eq!(research_recovery_precheck(&q.s4, &q.t4, &e2), Err(PrecheckRefusal::Lagging));
    // An older settled record does not make the current state's digest current either.
    assert_eq!(research_recovery_precheck(&q.s4, &q.t3, &e2), Err(PrecheckRefusal::NotCurrent));
}

#[test]
fn a_substituted_state_fails_the_precheck() {
    let q = converged_then_lagging();
    let e2 = claim(&q.prover, txid_of("X2"), 0);
    let mut scan = q.s3.scan().clone();
    scan.note_count += 1;
    let forged = V2State::new(q.s3.context(), scan, q.s3.pool().clone(), q.s3.base().clone()).unwrap();
    assert!(forged.is_level());
    assert_eq!(research_recovery_precheck(&forged, &q.t3, &e2), Err(PrecheckRefusal::NotCurrent));
    let mut pool = q.s3.pool().clone();
    pool.nf_slots += 1;
    let forged = V2State::new(q.s3.context(), q.s3.scan().clone(), pool, q.s3.base().clone()).unwrap();
    assert_eq!(research_recovery_precheck(&forged, &q.t3, &e2), Err(PrecheckRefusal::NotCurrent));
}

#[test]
fn non_members_and_consumed_outpoints_fail_the_precheck() {
    let q = converged_then_lagging();
    // X1's exit was reshielded by S2: in the consumed set.
    let x1 = claim(&q.prover, txid_of("X1"), 1);
    assert!(q.prover.consumed.contains(&outpoint_key(&x1.txid, 1)));
    assert_eq!(research_recovery_precheck(&q.s3, &q.t3, &x1), Err(PrecheckRefusal::NotProvenUnconsumed));
    // An outpoint that is not a VOA member.
    let unknown = claim(&q.prover, h(0x5a), 0);
    assert_eq!(research_recovery_precheck(&q.s3, &q.t3, &unknown), Err(PrecheckRefusal::NotVoaMember));
    // E2 claimed under another asset or commitment: its membership no longer verifies.
    let mut wrong = claim(&q.prover, txid_of("X2"), 0);
    wrong.asset = h(0x22);
    assert_eq!(research_recovery_precheck(&q.s3, &q.t3, &wrong), Err(PrecheckRefusal::NotVoaMember));
    let mut wrong = claim(&q.prover, txid_of("X2"), 0);
    wrong.commitment_hash[0] ^= 1;
    assert_eq!(research_recovery_precheck(&q.s3, &q.t3, &wrong), Err(PrecheckRefusal::NotVoaMember));
    // E2 with a consumed-set witness that does not straddle it.
    let mut bad = claim(&q.prover, txid_of("X2"), 0);
    bad.consumed_low_index += 1;
    assert_eq!(research_recovery_precheck(&q.s3, &q.t3, &bad), Err(PrecheckRefusal::NotProvenUnconsumed));
    let _ = &q.w;
}

#[test]
fn unresolved_backing_fails_the_precheck() {
    // A latched asset: S1's input was consumed on Ethereum first, so X1's exit is recorded unbacked, not in the VOA.
    let w = main_world(S3);
    let s1_tx = parse_tx(&tx_of("S1")).unwrap();
    let (txid, vout) = (s1_tx.inputs[1].0, s1_tx.inputs[1].1);
    let mut p0 = pred(S1 - 1);
    let (c, eth) = eth_consume(&mut p0, &[], txid, vout);
    let mut prover = Prover::new();
    prover.consumed.push(outpoint_key(&txid, vout));
    let mut hist = prover.long_history();
    hist.extend(prover.steps(&w, S1, X1, &[true, true]));
    let (s, _) = complete_initialization(pending::<TestGen>(&w, &p0, X1, None), &input(eth, std::slice::from_ref(&c), &hist, &[]), &mut Rec::default()).unwrap();
    let tr = settle_initialization(&view(&p0, hash_at(&w, S1 - 1)), &s, &relay(&w, X1)).unwrap();
    assert!(s.state().is_level());
    assert_eq!(s.state().pool().latched, vec![tac()]);
    let x1 = claim(&prover, txid_of("X1"), 1);
    assert_eq!(research_recovery_precheck(s.state(), &tr, &x1), Err(PrecheckRefusal::NotVoaMember));
    // A historical stall (the same-block source): the state lags behind its unresolved block.
    let w = same_block_world();
    let mut prover = Prover::new();
    let mut hist = prover.long_history();
    hist.extend(prover.steps(&w, S1, X2, &[true, true, true, true]));
    let (s, _) = complete_initialization(pending::<TestGen>(&w, &pred(S1 - 1), T_H + 1, None), &input(no_eth(), &[], &hist, &live(&w, T_H, T_H + 1)), &mut Rec::default()).unwrap();
    let tr = settle_initialization(&view(&pred(S1 - 1), hash_at(&w, S1 - 1)), &s, &relay(&w, T_H + 1)).unwrap();
    let e2 = claim(&prover, txid_of("X2"), 0);
    assert_eq!(research_recovery_precheck(s.state(), &tr, &e2), Err(PrecheckRefusal::Lagging));
    // A level state that never ran a cycle has no recovery marker at L: its prefix is not resolved.
    let p = pending::<TestGen>(&w, &pred(S1 - 1), S1, None);
    assert!(p.state().is_level());
    assert!(!prefix_resolved(p.state()));
}
