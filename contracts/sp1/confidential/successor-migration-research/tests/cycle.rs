//! Successor cycles over real data: the A1 fixture (fixtures/a1_pool_fold.json) on the authentic VOA long history,
//! folded through `cycle`, so every batch passes the mandatory authenticated resume and writes the pool fold's consumed
//! inserts back into the scan's consumed set.

#[path = "../../provenance-voa/tests/common/mod.rs"]
mod common;

use btc_pool_fold::{Carrier, ConfirmedBlocks, Context as FoldContext, ImtInsert, Op, PoolVerifier, ShieldInput, ShieldOp, SpendOp};
use common::{block, mine, roots_of, Block};
use cxfer_core::bitcoin::double_sha256;
use cxfer_core::{commitment_hash_compressed, imt_leaf, outpoint_key, ImtAccumulator, ScanReflection};
use provenance_voa::{merkle_path, BaseLeaves, BatchBudget, Checkpoint, ConfirmedRoots, VoaAccumulator, VoaEntry};
use serde_json::Value;
use successor_migration_research::*;

struct Gen1;
impl Generation for Gen1 {
    const BITCOIN_NETWORK: [u8; 4] = MAINNET_MAGIC;
    const ID: Hash = [1; 32];
}

fn fx() -> Value {
    serde_json::from_str(include_str!("../../fixtures/a1_pool_fold.json")).unwrap()
}
fn h32(s: &str) -> [u8; 32] {
    hex::decode(s).unwrap().try_into().unwrap()
}
fn h33(s: &str) -> [u8; 33] {
    hex::decode(s).unwrap().try_into().unwrap()
}

struct World {
    blocks: ConfirmedBlocks,
    roots: ConfirmedRoots,
    base: BaseLeaves,
    pool: Vec<(String, u32, Block)>,
    tip: Hash,
    asset: Hash,
}

fn world(f: &Value, names: &[&str]) -> World {
    let ch = common::long_history();
    let base_h = f["baseHeight"].as_u64().unwrap() as u32;
    let mut headers = ch.headers.clone();
    let mut pool = vec![];
    for (i, n) in names.iter().enumerate() {
        let b = f["blocks"].as_array().unwrap().iter().find(|b| b["name"] == *n).unwrap();
        let height = b["height"].as_u64().unwrap() as u32;
        assert_eq!(base_h + headers.len() as u32, height);
        let blk = block(hex::decode(b["tx"].as_str().unwrap()).unwrap(), 9_000 + i as u32);
        headers.push(mine(headers.last().map(|x| x.as_slice()), &blk.root, 9_000 + i as u32));
        pool.push((n.to_string(), height, blk));
    }
    let refs: Vec<&[u8]> = headers.iter().map(|x| x.as_slice()).collect();
    let tip = double_sha256(headers.last().unwrap());
    let roots = roots_of(&headers);
    World {
        blocks: ConfirmedBlocks::from_header_chain(&refs, &tip, base_h).unwrap(),
        base: BaseLeaves::from_etch(&ch.asset, &ch.etch_witness(), &roots).unwrap(),
        roots,
        pool,
        tip,
        asset: ch.asset,
    }
}

fn carrier(w: &World, n: &str) -> Carrier {
    let (_, height, b) = w.pool.iter().find(|(x, _, _)| x == n).unwrap();
    Carrier { tx: b.tx.clone(), height: *height, tx_index: 1, merkle_siblings: vec![b.coinbase_txid], wtxid_siblings: vec![[0u8; 32]], coinbase: b.coinbase.clone(), coinbase_txid_siblings: vec![b.txid] }
}

fn imt_witness(acc: &mut ImtAccumulator, key: &[u8; 32]) -> ImtInsert {
    let (li, lv, ln) = acc.non_membership_low(key).expect("absent");
    let leaves: Vec<[u8; 32]> = acc.links().iter().map(|(a, b)| imt_leaf(a, b)).collect();
    let low_path = merkle_path(&leaves, li as u64);
    let mut interm = leaves.clone();
    interm[li] = imt_leaf(&lv, key);
    let new_path = merkle_path(&interm, leaves.len() as u64);
    acc.insert(key);
    ImtInsert { low_value: lv, low_next: ln, low_index: li as u64, low_path, new_path }
}

/// The long history's checkpoints, a shield of its last note, and the spend with an exit.
fn ops(f: &Value, w: &World, voa: &mut VoaAccumulator, consumed: &mut ImtAccumulator, nfs: &mut ImtAccumulator) -> Vec<Op> {
    let ch = common::long_history();
    let e1: Vec<VoaEntry> = (1..=256).map(|k| ch.entry(k)).collect();
    let w1 = voa.fold_witnesses(&e1);
    let a256 = voa.anchor_witness(&ch.entry(256), consumed).unwrap();
    let e2: Vec<VoaEntry> = (257..=258).map(|k| ch.entry(k)).collect();
    let w2 = voa.fold_witnesses(&e2);
    let mut ops = vec![
        Op::Checkpoint { cp: Checkpoint { sink_txid: ch.hop(256).block.txid, sink_vout: 0, prov: ch.witnesses(1, 256), anchors: vec![] }, fold: w1 },
        Op::Checkpoint { cp: Checkpoint { sink_txid: ch.hop(258).block.txid, sink_vout: 0, prov: ch.witnesses(257, 258), anchors: vec![a256] }, fold: w2 },
    ];
    let s1 = f["blocks"].as_array().unwrap().iter().find(|b| b["name"] == "S1").unwrap();
    let op = outpoint_key(&h32(s1["inputs"][0]["txid"].as_str().unwrap()), 0);
    let c = h33(s1["inputs"][0]["commitment"].as_str().unwrap());
    let entry = VoaEntry { outpoint: op, asset: w.asset, commitment_hash: commitment_hash_compressed(&c).unwrap() };
    // When the input is already consumed no honest witness exists; the prover tries one built against an empty set.
    let (anchor, consume) = match voa.anchor_witness(&entry, consumed) {
        Some(a) => (a, imt_witness(consumed, &op)),
        None => (voa.anchor_witness(&entry, &ImtAccumulator::new()).unwrap(), imt_witness(&mut ImtAccumulator::new(), &op)),
    };
    ops.push(Op::Shield(ShieldOp { carrier: carrier(w, "S1"), inputs: vec![ShieldInput { commitment: c, anchor, consume }] }));
    if w.pool.iter().any(|(n, _, _)| n == "X1") {
        let x1 = f["blocks"].as_array().unwrap().iter().find(|b| b["name"] == "X1").unwrap();
        let nullifiers = x1["nullifiers"].as_array().unwrap().iter().map(|n| imt_witness(nfs, &h32(n.as_str().unwrap()))).collect();
        let txid = w.pool.iter().find(|(n, _, _)| n == "X1").unwrap().2.txid;
        let e = VoaEntry { outpoint: outpoint_key(&txid, 1), asset: w.asset, commitment_hash: commitment_hash_compressed(&h33(x1["exit"]["commitment"].as_str().unwrap())).unwrap() };
        let fw = voa.fold_witness(&e);
        voa.record(&e);
        ops.push(Op::Spend(SpendOp { carrier: carrier(w, "X1"), vin: 0, nullifiers, exit: Some(fw) }));
    }
    ops
}

fn verifier() -> PoolVerifier {
    PoolVerifier::from_pinned_artifacts(include_bytes!("../../btc-pool-halo2/artifacts/params-k13.bin"), include_bytes!("../../btc-pool-halo2/artifacts/vk.bin")).unwrap()
}

/// A legacy predecessor (genesis scan with an empty consumed set), migrated on the live path to Gen1.
fn start(f: &Value, pred: &ScanReflection) -> (SuccessorState, TrustedPrior) {
    let m = migrate::<Gen1>(Predecessor::Legacy(pred), pred.consumed_count, pred.folded_crossout_count, [7; 32], f["poolStartHeight"].as_u64().unwrap() as u32, [3; 32]).unwrap();
    let view = PredecessorView { handoff: AnchorRecord { digest: [0; 32], consumed: 0, crossout: 0, tip: [0; 32] }, live: AnchorRecord { digest: pred.digest(), consumed: pred.consumed_count, crossout: pred.folded_crossout_count, tip: [3; 32] } };
    let t = settle(&view, &m).unwrap();
    (m.successor, t)
}

#[test]
fn a_cycle_writes_the_pools_consumes_into_the_scans_set() {
    let f = fx();
    let w = world(&f, &["S1", "X1"]);
    let v = verifier();
    let fold = FoldContext { asset: w.asset, base: &w.base, roots: &w.roots, blocks: &w.blocks, verifier: &v, budget: BatchBudget::default() };
    let (s0, t0) = start(&f, &ScanReflection::genesis());
    let (mut voa, mut consumed, mut nfs) = (VoaAccumulator::new(), ImtAccumulator::new(), ImtAccumulator::new());
    let all = ops(&f, &w, &mut voa, &mut consumed, &mut nfs);
    // Cycle 1: the checkpoints. Cycle 2: the shield and the spend. Each resumes from the attested digest.
    let (s1, o1, _) = cycle::<Gen1>(&s0, &t0, &t0.header_tip, &fold, &all[..2], w.tip).unwrap();
    let t1 = advance(&t0, &o1, &s1);
    let (s2, o2, r2) = cycle::<Gen1>(&s1, &t1, &t1.header_tip, &fold, &all[2..], w.tip).unwrap();
    assert_eq!((r2.shields, r2.spends, r2.exits), (1, 1, 1));
    assert_eq!(s2.scan().consumed_outpoints_root, provenance_voa::consumed_root(&consumed), "the shield input is in the scan's double-mint gate");
    assert_eq!(s2.scan().consumed_outpoints_count, 2);
    assert_eq!(s2.pool().consumed_root, s2.scan().consumed_outpoints_root);
    assert_eq!(*s2.voa(), voa.state());
    let t2 = advance(&t1, &o2, &s2);
    assert_eq!(authenticate_prior::<Gen1>(&s2, &t2, &w.tip), Ok(()));
    // State substitution across the boundary: handing cycle 3 the cycle-1 state (before the shield consumed its input
    // and the spend recorded its nullifier) is refused.
    assert_eq!(cycle::<Gen1>(&s1, &t2, &t2.header_tip, &fold, &[], w.tip).err(), Some(Error::PriorDigest));
}

#[test]
fn a_fast_lane_consume_blocks_the_shield_and_a_shield_blocks_the_fast_lane() {
    let f = fx();
    let w = world(&f, &["S1"]);
    let v = verifier();
    let fold = FoldContext { asset: w.asset, base: &w.base, roots: &w.roots, blocks: &w.blocks, verifier: &v, budget: BatchBudget::default() };
    // The predecessor's fast lane retired S1's input (its consumed set holds the outpoint): the migrated pool shares it.
    let s1 = f["blocks"].as_array().unwrap().iter().find(|b| b["name"] == "S1").unwrap();
    let input = outpoint_key(&h32(s1["inputs"][0]["txid"].as_str().unwrap()), 0);
    let mut pred = ScanReflection::genesis();
    let mut gate = ImtAccumulator::new();
    gate.insert(&input);
    pred.consumed_outpoints_root = provenance_voa::consumed_root(&gate);
    pred.consumed_outpoints_count = 2;
    let (s0, t0) = start(&f, &pred);
    let (mut voa, mut consumed, mut nfs) = (VoaAccumulator::new(), gate, ImtAccumulator::new());
    let all = ops(&f, &w, &mut voa, &mut consumed, &mut nfs);
    let (s1s, o1, _) = cycle::<Gen1>(&s0, &t0, &t0.header_tip, &fold, &all[..2], w.tip).unwrap();
    let t1 = advance(&t0, &o1, &s1s);
    // The shield's anchor proves non-membership against an empty set; the shared gate holds the outpoint.
    assert!(matches!(cycle::<Gen1>(&s1s, &t1, &t1.header_tip, &fold, &all[2..], w.tip), Err(Error::PoolState(e)) if e.contains("not backed")));
    // And the other way: after a shield consumed it, the outpoint is a member of the scan's gate, which the fast lane's
    // burn-deposit path checks (no anchor can prove it absent).
    let (s_ok, t_ok) = start(&f, &ScanReflection::genesis());
    let (mut voa, mut consumed, mut nfs) = (VoaAccumulator::new(), ImtAccumulator::new(), ImtAccumulator::new());
    let all = ops(&f, &w, &mut voa, &mut consumed, &mut nfs);
    let (s2, _, _) = cycle::<Gen1>(&s_ok, &t_ok, &t_ok.header_tip, &fold, &all, w.tip).unwrap();
    let c = h33(s1["inputs"][0]["commitment"].as_str().unwrap());
    let e = VoaEntry { outpoint: input, asset: w.asset, commitment_hash: commitment_hash_compressed(&c).unwrap() };
    let stale = voa.anchor_witness(&e, &ImtAccumulator::new()).unwrap();
    assert!(provenance_voa::verify_anchor(&w.asset, &s2.voa().root, &s2.scan().consumed_outpoints_root, &stale).is_none());
}
