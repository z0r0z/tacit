//! Track A1 spike: the pool fold over a real history (fixtures/a1_pool_fold.json, tests/gen-a1-pool-fold.mjs) on top of
//! the authentic VOA long history. Every proof is real: Halo2-KZG under the pinned key, boundaries (cross-curve sigma +
//! Bulletproofs+), BIP340 kernels, the transfers' range proofs; every block carries a BIP141 witness commitment under a
//! proof-of-work header chain. Nothing is mocked. The canonical JS replay accepted every envelope when the fixture was made.

#[path = "../../provenance-voa/tests/common/mod.rs"]
mod common;

use btc_pool_fold::envelope::{input_envelope, parse_shield, parse_spend, parse_tx};
use btc_pool_fold::*;
use common::{block, mine, roots_of, witness_in, Block, Chain};
#[allow(unused_imports)]
use common::build_reveal_tx;
use cxfer_core::bitcoin::{double_sha256, extract_taproot_envelope};
use cxfer_core::{commitment_hash_compressed, imt_leaf, outpoint_key, ImtAccumulator};
use provenance_voa::{merkle_path, AnchorWitness, BaseLeaves, BatchBudget, Checkpoint, ConfirmedRoots, VoaAccumulator, VoaEntry};
use serde_json::Value;
use std::sync::OnceLock;

fn fixture() -> &'static Value {
    static F: OnceLock<Value> = OnceLock::new();
    F.get_or_init(|| serde_json::from_str(include_str!("../../fixtures/a1_pool_fold.json")).unwrap())
}
fn older_root_fixture() -> &'static Value {
    static F: OnceLock<Value> = OnceLock::new();
    F.get_or_init(|| serde_json::from_str(include_str!("../../fixtures/a1_older_root.json")).unwrap())
}
fn chain() -> &'static Chain {
    static C: OnceLock<Chain> = OnceLock::new();
    C.get_or_init(common::long_history)
}
fn verifier() -> &'static PoolVerifier {
    static V: OnceLock<PoolVerifier> = OnceLock::new();
    V.get_or_init(|| PoolVerifier::from_pinned_artifacts(include_bytes!("../../btc-pool-halo2/artifacts/params-k13.bin"), include_bytes!("../../btc-pool-halo2/artifacts/vk.bin")).expect("pinned artifacts"))
}
fn h32(s: &str) -> [u8; 32] {
    hex::decode(s).unwrap().try_into().unwrap()
}
fn h33(s: &str) -> [u8; 33] {
    hex::decode(s).unwrap().try_into().unwrap()
}
fn blk(name: &str) -> &'static Value {
    if name == "Xearly" {
        return older_root_fixture();
    }
    fixture()["blocks"].as_array().unwrap().iter().find(|b| b["name"] == name).unwrap()
}
fn tx_of(name: &str) -> Vec<u8> {
    hex::decode(blk(name)["tx"].as_str().unwrap()).unwrap()
}
fn asset() -> [u8; 32] {
    h32(fixture()["asset"].as_str().unwrap())
}
const STATE_DOMAIN_LEN: usize = btc_pool_fold::fold::STATE_DOMAIN.len();
const POOL: [&str; 6] = ["S1", "X1", "S2", "X2", "T", "S3"];

/// The world: the long history's blocks, then one block per pool transaction at the given heights (fixture heights
/// unless overridden), all under one mined header chain.
struct World {
    blocks: ConfirmedBlocks,
    roots: ConfirmedRoots,
    base: BaseLeaves,
    pool: Vec<(String, u32, Block)>,
}

fn world(txs: &[(&str, u32, Vec<u8>)]) -> World {
    let ch = chain();
    let base_h = fixture()["baseHeight"].as_u64().unwrap() as u32;
    let mut headers = ch.headers.clone();
    let mut h = base_h + headers.len() as u32 - 1;
    let mut pool = vec![];
    for (i, (name, height, tx)) in txs.iter().enumerate() {
        assert!(*height > h, "heights increase");
        while h + 1 < *height {
            // empty blocks in between: a coinbase-only merkle root
            let b = block(common::build_reveal_tx(&[0x22], &[9u8; 32], h), 50_000 + h);
            headers.push(mine(headers.last().map(|x| x.as_slice()), &b.root, 50_000 + h));
            h += 1;
        }
        let b = block(tx.clone(), 9_000 + i as u32);
        headers.push(mine(headers.last().map(|x| x.as_slice()), &b.root, 9_000 + i as u32));
        h += 1;
        pool.push((name.to_string(), *height, b));
    }
    let refs: Vec<&[u8]> = headers.iter().map(|x| x.as_slice()).collect();
    let blocks = ConfirmedBlocks::from_header_chain(&refs, &double_sha256(headers.last().unwrap()), base_h).expect("header chain");
    let roots = roots_of(&headers);
    let base = BaseLeaves::from_etch(&ch.asset, &ch.etch_witness(), &roots).expect("C_0");
    World { blocks, roots, base, pool }
}
fn fixture_world() -> World {
    world(&POOL.iter().map(|n| (*n, blk(n)["height"].as_u64().unwrap() as u32, tx_of(n))).collect::<Vec<_>>())
}

fn carrier(w: &World, name: &str) -> Carrier {
    let (_, height, b) = w.pool.iter().find(|(n, _, _)| n == name).unwrap();
    Carrier { tx: b.tx.clone(), height: *height, tx_index: 1, merkle_siblings: vec![b.coinbase_txid], wtxid_siblings: vec![[0u8; 32]], coinbase: b.coinbase.clone(), coinbase_txid_siblings: vec![b.txid] }
}
fn txid_of(w: &World, name: &str) -> [u8; 32] {
    w.pool.iter().find(|(n, _, _)| n == name).unwrap().2.txid
}

/// The indexer's mirror: builds every witness from public data and tracks what the fold must reach.
struct Mirror {
    voa: VoaAccumulator,
    consumed: ImtAccumulator,
    nfs: ImtAccumulator,
}

/// An IMT's links are in insertion order (sentinel first), so re-inserting their values rebuilds it exactly.
fn imt_clone(a: &ImtAccumulator) -> ImtAccumulator {
    let mut c = ImtAccumulator::new();
    for (v, _) in &a.links()[1..] {
        c.insert(v);
    }
    c
}
impl Clone for Mirror {
    fn clone(&self) -> Self {
        Mirror { voa: self.voa.clone(), consumed: imt_clone(&self.consumed), nfs: imt_clone(&self.nfs) }
    }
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

impl Mirror {
    fn new() -> Self {
        Mirror { voa: VoaAccumulator::new(), consumed: ImtAccumulator::new(), nfs: ImtAccumulator::new() }
    }
    fn entry(op: [u8; 32], c: &[u8; 33]) -> VoaEntry {
        VoaEntry { outpoint: op, asset: asset(), commitment_hash: commitment_hash_compressed(c).unwrap() }
    }
    fn long_history_checkpoints(&mut self) -> Vec<Op> {
        let ch = chain();
        let e1: Vec<VoaEntry> = (1..=256).map(|k| ch.entry(k)).collect();
        let w1 = self.voa.fold_witnesses(&e1);
        let a256 = self.voa.anchor_witness(&ch.entry(256), &self.consumed).unwrap();
        let e2: Vec<VoaEntry> = (257..=258).map(|k| ch.entry(k)).collect();
        let w2 = self.voa.fold_witnesses(&e2);
        vec![
            Op::Checkpoint { cp: Checkpoint { sink_txid: ch.hop(256).block.txid, sink_vout: 0, prov: ch.witnesses(1, 256), anchors: vec![] }, fold: w1 },
            Op::Checkpoint { cp: Checkpoint { sink_txid: ch.hop(258).block.txid, sink_vout: 0, prov: ch.witnesses(257, 258), anchors: vec![a256] }, fold: w2 },
        ]
    }
    fn anchor(&self, op: [u8; 32], c: &[u8; 33]) -> AnchorWitness {
        self.voa.anchor_witness(&Self::entry(op, c), &self.consumed).expect("anchor: in the VOA and not consumed")
    }
    fn shield(&mut self, w: &World, name: &str) -> Op {
        let b = blk(name);
        let inputs = b["inputs"]
            .as_array()
            .unwrap()
            .iter()
            .map(|i| {
                let op = outpoint_key(&h32(i["txid"].as_str().unwrap()), i["vout"].as_u64().unwrap() as u32);
                let c = h33(i["commitment"].as_str().unwrap());
                let anchor = self.anchor(op, &c);
                ShieldInput { commitment: c, anchor, consume: imt_witness(&mut self.consumed, &op) }
            })
            .collect();
        Op::Shield(ShieldOp { carrier: carrier(w, name), inputs })
    }
    fn spend(&mut self, w: &World, name: &str) -> Op {
        let b = blk(name);
        let nullifiers = b["nullifiers"].as_array().unwrap().iter().map(|n| imt_witness(&mut self.nfs, &h32(n.as_str().unwrap()))).collect();
        let exit = b.get("exit").map(|x| {
            let e = Self::entry(outpoint_key(&txid_of(w, name), x["vout"].as_u64().unwrap() as u32), &h33(x["commitment"].as_str().unwrap()));
            let fw = self.voa.fold_witness(&e);
            self.voa.record(&e);
            fw
        });
        Op::Spend(SpendOp { carrier: carrier(w, name), vin: 0, nullifiers, exit })
    }
    /// The checkpoint of T: one real transfer, anchored at the exit E2 it spends.
    fn checkpoint_t(&mut self, w: &World) -> Op {
        let t = blk("T");
        let x2 = blk("X2");
        let e2 = Self::entry(outpoint_key(&txid_of(w, "X2"), x2["exit"]["vout"].as_u64().unwrap() as u32), &h33(t["inputCommitment"].as_str().unwrap()));
        let anchor = self.voa.anchor_witness(&e2, &self.consumed).expect("E2 in the VOA");
        let (_, _, b) = w.pool.iter().find(|(n, _, _)| n == "T").unwrap();
        let out = Self::entry(outpoint_key(&b.txid, 0), &h33(t["outCommitment"].as_str().unwrap()));
        let fold = self.voa.fold_witnesses(&[out]);
        Op::Checkpoint { cp: Checkpoint { sink_txid: b.txid, sink_vout: 0, prov: vec![witness_in(b, vec![h33(t["inputCommitment"].as_str().unwrap())])], anchors: vec![anchor] }, fold }
    }
}

fn genesis() -> PoolFoldState {
    let c = ImtAccumulator::new();
    PoolFoldState::genesis(fixture()["poolStartHeight"].as_u64().unwrap() as u32, provenance_voa::consumed_root(&c), 1)
}
fn ctx(w: &World) -> Context<'_> {
    Context { asset: asset(), base: &w.base, roots: &w.roots, blocks: &w.blocks, verifier: verifier(), budget: BatchBudget::default() }
}

/// The whole history in canonical dependency order, with the mirror that built it.
fn history(w: &World) -> (Vec<Op>, Mirror) {
    let mut m = Mirror::new();
    let mut ops = m.long_history_checkpoints();
    ops.push(m.shield(w, "S1"));
    ops.push(m.spend(w, "X1"));
    ops.push(m.shield(w, "S2"));
    ops.push(m.spend(w, "X2"));
    ops.push(m.checkpoint_t(w));
    ops.push(m.shield(w, "S3"));
    (ops, m)
}

fn assert_refused(state: &PoolFoldState, w: &World, ops: &[Op], want: &str) {
    let mut s = state.clone();
    let before = s.digest();
    let e = apply_batch(&mut s, &ctx(w), ops).expect_err("must be refused");
    assert!(e.contains(want), "expected `{want}`, got `{e}`");
    assert_eq!(s.digest(), before, "a refused batch leaves the state unchanged");
}

// ───────────────────────────── the real history ─────────────────────────────

#[test]
fn pinned_artifacts_are_the_dapp_pin() {
    let f = fixture();
    assert_eq!(f["vkSha256"].as_str().unwrap(), btc_pool_fold::fold::PINNED_VK_SHA256);
    assert_eq!(f["paramsSha256"].as_str().unwrap(), btc_pool_fold::fold::PINNED_PARAMS_SHA256);
    assert_eq!(&include_bytes!("../../btc-pool-halo2/artifacts/vk.bin")[..], &include_bytes!("../../../../../dapp/btc-pool/vk.bin")[..]);
    assert_eq!(&include_bytes!("../../btc-pool-halo2/artifacts/params-k13.bin")[..], &include_bytes!("../../../../../dapp/btc-pool/params-k13.bin")[..]);
    let mut vk = include_bytes!("../../btc-pool-halo2/artifacts/vk.bin").to_vec();
    vk[100] ^= 1;
    assert!(PoolVerifier::from_pinned_artifacts(include_bytes!("../../btc-pool-halo2/artifacts/params-k13.bin"), &vk).is_err(), "another key is refused");
}

#[test]
fn whole_history_folds_in_one_atomic_batch() {
    let w = fixture_world();
    let (ops, m) = history(&w);
    let mut s = genesis();
    let r = apply_batch(&mut s, &ctx(&w), &ops).expect("the real history folds");
    assert_eq!(r, Report { checkpoints: 3, voa_from_checkpoints: 259, shields: 3, inputs_consumed: 3, spends: 2, nullifiers: 2, exits: 2, leaves: 5 });
    assert_eq!(s.voa, m.voa.state(), "VOA == the indexer mirror");
    assert_eq!(s.consumed_root, provenance_voa::consumed_root(&m.consumed));
    assert_eq!(s.nf_root, m.nfs.root());
    assert_eq!(hex::encode(s.tree.root), blk("S3")["rootAfter"].as_str().unwrap(), "note-tree root == the canonical replay's");
    assert_eq!(s.tree.size, 5);
}

#[test]
fn each_step_reaches_the_replays_root() {
    let w = fixture_world();
    let (ops, _) = history(&w);
    let mut s = genesis();
    apply_batch(&mut s, &ctx(&w), &ops[..2]).unwrap();
    assert_eq!(hex::encode(s.tree.root), fixture()["emptyRoot"].as_str().unwrap());
    let names = ["S1", "X1", "S2", "X2", "T", "S3"];
    for (op, name) in ops[2..].iter().zip(names) {
        apply_batch(&mut s, &ctx(&w), std::slice::from_ref(op)).unwrap_or_else(|e| panic!("{name}: {e}"));
        assert_eq!(hex::encode(s.tree.root), blk(name)["rootAfter"].as_str().unwrap(), "{name}");
    }
}

#[test]
fn publics_match_the_dapp_for_every_envelope() {
    let w = fixture_world();
    let (ops, _) = history(&w);
    let mut s = genesis();
    apply_batch(&mut s, &ctx(&w), &ops[..2]).unwrap();
    let mut roots = std::collections::HashMap::new();
    for (op, name) in ops[2..].iter().zip(["S1", "X1", "S2", "X2", "T", "S3"]) {
        if name != "T" {
            let tx = parse_tx(&tx_of(name)).unwrap();
            let env = input_envelope(&tx, 0).unwrap();
            assert_eq!(extract_taproot_envelope(&tx_of(name)).unwrap(), env, "{name}: same envelope as cxfer-core's reader");
            let want: Vec<String> = blk(name)["publics"].as_array().unwrap().iter().map(|x| x.as_str().unwrap().to_string()).collect();
            let got = if name.starts_with('S') {
                let sh = parse_shield(&env).unwrap();
                envelope_publics(&[0u8; 32], &sh.body, &sh.asset, &[], &sh.outputs, None, Some(btc_pool_zk_core::boundary::verify_bytes(&sh.boundary).unwrap()))
            } else {
                let sp = parse_spend(&env).unwrap();
                let root: &[u8; 32] = roots.get(&sp.h_anchor).unwrap();
                let exit_c = sp.exit.as_ref().map(|x| btc_pool_zk_core::boundary::verify_bytes(&x.boundary).unwrap());
                envelope_publics(root, &sp.body, &sp.asset, &sp.nullifiers, &sp.outputs, exit_c, None)
            };
            assert_eq!(got, want, "{name}: publics differ from btc-shielded-pool.js payloadPublics");
        }
        apply_batch(&mut s, &ctx(&w), std::slice::from_ref(op)).unwrap();
        roots.insert(blk(name)["height"].as_u64().unwrap() as u32, s.tree.root);
    }
}

// ───────────────────────────── canonical dependency order ─────────────────────────────

#[test]
fn checkpoints_interleave_only_after_what_they_anchor_on() {
    let w = fixture_world();
    let (ops, _) = history(&w);
    let mut ops: Vec<Op> = ops;
    // The checkpoint of T anchors at E2, which X2 creates: moved before X2 it has no anchor.
    let t = ops.remove(6);
    ops.insert(5, t);
    assert_refused(&genesis(), &w, &ops, "anchor not proven");
}

#[test]
fn envelopes_keep_canonical_order() {
    // S2 (the reshield of X1's exit) ahead of X1 in the batch: its input has no backing yet.
    let w = fixture_world();
    let mut m = Mirror::new();
    let mut ops = m.long_history_checkpoints();
    ops.push(m.shield(&w, "S1"));
    let x1 = m.spend(&w, "X1");
    let s2 = m.shield(&w, "S2");
    ops.push(s2);
    ops.push(x1);
    assert_refused(&genesis(), &w, &ops, "not backed");
    // The same envelope twice, or a batch rewinding past what an earlier batch folded: refused on order alone.
    let (ops, _) = history(&w);
    let mut s = genesis();
    apply_batch(&mut s, &ctx(&w), &ops[..4]).unwrap(); // through X1
    let mut m2 = Mirror::new();
    let _ = m2.long_history_checkpoints();
    let again = m2.shield(&w, "S1");
    assert_refused(&s, &w, &[again], "canonical order");
}

#[test]
fn the_exact_same_envelope_position_is_not_replayed() {
    let w = fixture_world();
    let (ops, _) = history(&w);
    let mut s = genesis();
    apply_batch(&mut s, &ctx(&w), &ops[..3]).unwrap(); // checkpoints, then S1
    apply_batch(&mut s, &ctx(&w), &ops[3..4]).unwrap(); // X1 at its canonical position
    // The nullifier and exit would also reject a replay, but this checks the strict position guard itself.
    assert_refused(&s, &w, &ops[3..4], "canonical order");
}

// ───────────────────────────── shield inputs ─────────────────────────────

#[test]
fn a_shield_input_must_be_a_voa_note() {
    let w = fixture_world();
    let mut m = Mirror::new();
    let _ = m.long_history_checkpoints(); // the mirror plans them; the batch leaves them out
    let s1 = m.shield(&w, "S1");
    assert_refused(&genesis(), &w, &[s1], "not backed");
}

#[test]
fn a_shield_input_is_consumed_once_across_lanes() {
    let w = fixture_world();
    let (ops, _) = history(&w);
    // The fast lane retired S1's input after the checkpoints and before the shield: the shared consumed set refuses
    // the shield (its anchor proves non-membership against a set that no longer lacks the outpoint).
    let mut s = genesis();
    apply_batch(&mut s, &ctx(&w), &ops[..2]).unwrap();
    let input = outpoint_key(&h32(blk("S1")["inputs"][0]["txid"].as_str().unwrap()), 0);
    let mut c = ImtAccumulator::new();
    c.insert(&input);
    s.consumed_root = provenance_voa::consumed_root(&c);
    s.consumed_slots = 2;
    assert_refused(&s, &w, &ops[2..3], "not backed");
    // After the history, every shield input is consumed: none can anchor a burn or a second shield.
    let mut s = genesis();
    let (ops, m) = history(&w);
    apply_batch(&mut s, &ctx(&w), &ops).unwrap();
    for name in ["S1", "S2", "S3"] {
        let i = &blk(name)["inputs"][0];
        let e = Mirror::entry(outpoint_key(&h32(i["txid"].as_str().unwrap()), i["vout"].as_u64().unwrap() as u32), &h33(i["commitment"].as_str().unwrap()));
        assert!(m.voa.anchor_witness(&e, &m.consumed).is_none(), "{name}: consumed, so no anchor");
        let mut c2 = ImtAccumulator::new();
        c2.insert(&[1u8; 32]);
        let fake = m.voa.anchor_witness(&e, &c2).unwrap(); // proven against a set that lacks it
        assert!(provenance_voa::verify_anchor(&asset(), &s.voa.root, &s.consumed_root, &fake).is_none(), "{name}: the fold's consumed root refuses it");
    }
}

#[test]
fn a_shield_input_commitment_is_the_anchored_one() {
    let w = fixture_world();
    let (mut ops, _) = history(&w);
    if let Op::Shield(sh) = &mut ops[2] {
        sh.inputs[0].commitment = h33(blk("S3")["inputs"][0]["commitment"].as_str().unwrap());
    }
    assert_refused(&genesis(), &w, &ops, "not the anchored note's");
}

#[test]
fn an_anchor_for_another_outpoint_is_refused() {
    let w = fixture_world();
    let (mut ops, m) = history(&w);
    // S2 presents E1 at the right txid but vout 0 (a sats output of X1): no VOA note there.
    let x1 = txid_of(&w, "X1");
    let c = h33(blk("S2")["inputs"][0]["commitment"].as_str().unwrap());
    if let Op::Shield(sh) = &mut ops[4] {
        let mut a = m.voa.anchor_witness(&Mirror::entry(outpoint_key(&x1, 1), &c), &ImtAccumulator::new()).unwrap();
        a.outpoint = outpoint_key(&x1, 0);
        sh.inputs[0].anchor = a;
    }
    assert_refused(&genesis(), &w, &ops, "not the carrier's input");
}

// ───────────────────────────── carriers, proofs, kernels, boundaries ─────────────────────────────

fn tampered_world(name: &str, f: impl Fn(&mut Vec<u8>)) -> World {
    world(&POOL.iter().map(|n| {
        let mut tx = tx_of(n);
        if *n == name {
            f(&mut tx);
        }
        (*n, blk(n)["height"].as_u64().unwrap() as u32, tx)
    }).collect::<Vec<_>>())
}
/// The byte offset of `needle` inside the carrier (the envelope sits in vin 0's witness).
fn find(tx: &[u8], needle: &[u8]) -> usize {
    tx.windows(needle.len()).position(|w| w == needle).expect("present")
}
/// Flip one byte of the carrier inside `field` (a slice of the envelope), at a spot that a 520-byte push boundary
/// does not split.
fn flip_in(tx: &mut [u8], field: &[u8], from: usize) {
    for off in (from..field.len().saturating_sub(8)).step_by(9) {
        if let Some(p) = tx.windows(8).position(|w| w == &field[off..off + 8]) {
            tx[p] ^= 1;
            return;
        }
    }
    panic!("field not found contiguously");
}
fn shield_of(tx: &[u8]) -> btc_pool_fold::envelope::Shield {
    parse_shield(&input_envelope(&parse_tx(tx).unwrap(), 0).unwrap()).unwrap()
}
fn spend_of(tx: &[u8]) -> btc_pool_fold::envelope::Spend {
    parse_spend(&input_envelope(&parse_tx(tx).unwrap(), 0).unwrap()).unwrap()
}

#[test]
fn every_check_fails_closed_on_real_envelopes() {
    // Mutations of the real carriers, each rebuilt into a valid block: what remains is the pool's own checks.
    let cases: Vec<(&str, Box<dyn Fn(&mut Vec<u8>)>, &str)> = vec![
        ("S1", Box::new(|tx: &mut Vec<u8>| { let f = shield_of(tx).proof; flip_in(tx, &f, 900); }), "shield proof does not verify"),
        ("S1", Box::new(|tx: &mut Vec<u8>| { let f = shield_of(tx).kernel_sig; flip_in(tx, &f, 40); }), "kernel signature does not verify"),
        // the boundary and the outputs are in the body, which the kernel signs
        ("S1", Box::new(|tx: &mut Vec<u8>| { let f = shield_of(tx).boundary; flip_in(tx, &f, 70); }), "kernel signature does not verify"),
        ("S1", Box::new(|tx: &mut Vec<u8>| { let f = shield_of(tx).outputs[0].ct_note; flip_in(tx, &f, 0); }), "kernel signature does not verify"),
        ("X1", Box::new(|tx: &mut Vec<u8>| { let f = spend_of(tx).proof; flip_in(tx, &f, 900); }), "spend proof does not verify"),
        ("X1", Box::new(|tx: &mut Vec<u8>| { let f = spend_of(tx).outputs[0].ct_note; flip_in(tx, &f, 0); }), "spend proof does not verify"),
        ("X1", Box::new(|tx: &mut Vec<u8>| { let f = spend_of(tx).exit.unwrap().boundary; flip_in(tx, &f, 100); }), "exit boundary does not verify"),
        // the exit output pays another script: dest_spk_hash no longer matches
        ("X1", Box::new(|tx: &mut Vec<u8>| { let spk = parse_tx(tx).unwrap().outputs[1].1.clone(); let o = find(tx, &spk); tx[o + 5] ^= 1; }), "dest_spk_hash"),
    ];
    for (name, f, want) in cases {
        let w = tampered_world(name, f);
        let mut m = Mirror::new();
        let mut ops = m.long_history_checkpoints();
        ops.push(m.shield(&w, "S1"));
        if name == "X1" {
            ops.push(m.spend(&w, "X1"));
        }
        assert_refused(&genesis(), &w, &ops, want);
    }
}

#[test]
fn a_future_or_wrapped_anchor_is_refused_before_any_root_is_read() {
    // X1's envelope with its h_anchor field rewritten (the carrier rebuilt into a valid block). Before the fix,
    // u32::MAX passed the window check (h_anchor + 1 wrapped to 0) and root_at returned the newest root, so the spend
    // reached proof verification; now the window refuses it first. The tampered proof no longer matches its body, so
    // this shows where the guard stands, not that a validly proven future-anchor spend would have been accepted.
    let h = blk("X1")["height"].as_u64().unwrap() as u32;
    let field = |tx: &[u8]| { let sp = spend_of(tx); [&sp.asset[..], &sp.h_anchor.to_le_bytes()].concat() };
    for anchor in [u32::MAX, u32::MAX - 1, h + 1, h, h - ANCHOR_WINDOW - 1] {
        let w = tampered_world("X1", move |tx| {
            let f = field(tx);
            let p = find(tx, &f) + 32;
            tx[p..p + 4].copy_from_slice(&anchor.to_le_bytes());
        });
        let mut m = Mirror::new();
        let mut ops = m.long_history_checkpoints();
        ops.push(m.shield(&w, "S1"));
        ops.push(m.spend(&w, "X1"));
        assert_refused(&genesis(), &w, &ops, "outside the window");
    }
}

#[test]
fn root_lookup_never_reaches_the_spending_block_or_beyond() {
    let w = fixture_world();
    let (ops, _) = history(&w);
    let mut s = genesis();
    apply_batch(&mut s, &ctx(&w), &ops).unwrap();
    let (newest, root) = *s.roots.last().unwrap();
    assert_eq!(root, s.tree.root);
    assert_eq!(s.root_at(newest, newest + 1), Some(root), "the previous block");
    assert_eq!(s.root_at(newest, newest + 1 + ANCHOR_WINDOW - 1), Some(root), "the window's oldest height");
    assert_eq!(s.root_at(newest, newest + 1 + ANCHOR_WINDOW), None, "one past the window");
    assert_eq!(s.root_at(newest + 5, newest + 6), Some(root), "a height with no pool envelope keeps the last root");
    for (hq, height) in [(newest, newest), (newest + 1, newest + 1), (newest + 1, newest), (u32::MAX, newest + 1), (u32::MAX, u32::MAX), (u32::MAX - 1, 0)] {
        assert_eq!(s.root_at(hq, height), None, "R[{hq}] from block {height}");
    }
    assert_eq!(s.root_at(s.start_height - 1, s.start_height), None, "below the replayed range");
}

#[test]
fn a_carrier_must_be_in_its_block_with_its_witness() {
    let w = fixture_world();
    let (mut ops, _) = history(&w);
    if let Op::Shield(sh) = &mut ops[2] {
        sh.carrier.merkle_siblings = vec![[7u8; 32]];
    }
    assert_refused(&genesis(), &w, &ops, "not proven in a canonical block");
    // Same txid, other witness: the envelope of S3 in S1's carrier. The txid ignores witness data; BIP141 does not.
    let (mut ops, _) = history(&w);
    if let Op::Shield(sh) = &mut ops[2] {
        let s1 = parse_tx(&sh.carrier.tx).unwrap();
        let mut tx = tx_of("S1");
        let a = find(&tx, &s1.inputs[0].2[1]);
        let s3w = parse_tx(&tx_of("S3")).unwrap().inputs[0].2[1].clone();
        if s3w.len() == s1.inputs[0].2[1].len() {
            tx[a..a + s3w.len()].copy_from_slice(&s3w);
            assert_eq!(cxfer_core::bitcoin::compute_txid(&tx), cxfer_core::bitcoin::compute_txid(&sh.carrier.tx));
            sh.carrier.tx = tx;
        } else {
            sh.carrier.tx[a + 50] ^= 1;
        }
    }
    assert_refused(&genesis(), &w, &ops, "not proven in a canonical block");
}

#[test]
fn carrier_witness_signature_is_authenticated_by_bip141() {
    let w = fixture_world();
    let (mut ops, _) = history(&w);
    if let Op::Shield(sh) = &mut ops[2] {
        let original = sh.carrier.tx.clone();
        let parsed = parse_tx(&original).unwrap();
        let sig = &parsed.inputs[0].2[0];
        let mut forged = original.clone();
        forged[find(&original, sig)] ^= 1; // witness item 0, outside the signed pool envelope
        assert_eq!(cxfer_core::bitcoin::compute_txid(&forged), cxfer_core::bitcoin::compute_txid(&original));
        assert_eq!(input_envelope(&parse_tx(&forged).unwrap(), 0), input_envelope(&parsed, 0));
        sh.carrier.tx = forged;
    }
    // Without the coinbase's witness commitment check, every other fold check still sees the authentic envelope.
    assert_refused(&genesis(), &w, &ops, "not proven in a canonical block");
}

// ───────────────────────────── spends ─────────────────────────────

#[test]
fn a_nullifier_is_spent_once() {
    // X1's carrier again in a later block (inside the anchor window): its nullifier is already in the set.
    let mut txs: Vec<(&str, u32, Vec<u8>)> = POOL.iter().map(|n| (*n, blk(n)["height"].as_u64().unwrap() as u32, tx_of(n))).collect();
    let mut again = tx_of("X1");
    let o = find(&again, &parse_tx(&again).unwrap().outputs[0].1.clone());
    again[o - 3] ^= 1; // the change output's value: another txid, same envelope
    txs.push(("X1b", 900_270, again));
    let w = world(&txs);
    let (mut ops, mut m) = history(&w);
    let x1b = m.clone();
    let nfs = blk("X1")["nullifiers"].as_array().unwrap();
    let mut fresh = ImtAccumulator::new();
    let ws: Vec<ImtInsert> = nfs.iter().map(|n| imt_witness(&mut fresh, &h32(n.as_str().unwrap()))).collect();
    let e = Mirror::entry(outpoint_key(&txid_of(&w, "X1b"), 1), &h33(blk("X1")["exit"]["commitment"].as_str().unwrap()));
    let fw = x1b.voa.fold_witness(&e);
    ops.push(Op::Spend(SpendOp { carrier: carrier(&w, "X1b"), vin: 0, nullifiers: ws, exit: Some(fw) }));
    assert_refused(&genesis(), &w, &ops, "nullifier already spent");
    let _ = &mut m;
}

#[test]
fn a_spend_anchors_only_inside_the_window_and_on_the_folds_own_root() {
    // X1 placed 145 blocks after its anchor.
    let w = world(&[("S1", 900_259, tx_of("S1")), ("X1", 900_259 + 145, tx_of("X1"))]);
    let mut m = Mirror::new();
    let mut ops = m.long_history_checkpoints();
    ops.push(m.shield(&w, "S1"));
    ops.push(m.spend(&w, "X1"));
    assert_refused(&genesis(), &w, &ops, "outside the window");
    // At the edge of the window it folds.
    let w = world(&[("S1", 900_259, tx_of("S1")), ("X1", 900_259 + 144, tx_of("X1"))]);
    let mut m = Mirror::new();
    let mut ops = m.long_history_checkpoints();
    ops.push(m.shield(&w, "S1"));
    ops.push(m.spend(&w, "X1"));
    apply_batch(&mut genesis(), &ctx(&w), &ops).expect("144 blocks back is inside the window");
    // S1 left out of the fold: X1's proof was made against a root the fold never reached.
    let w = fixture_world();
    let mut m = Mirror::new();
    let ops = vec![m.spend(&w, "X1")];
    assert_refused(&genesis(), &w, &ops, "spend proof does not verify");
}

#[test]
fn a_spend_can_use_an_older_admissible_root() {
    // Xearly spends Bob's S1 note and adds a pool output. Alice's existing X1 proof still names
    // S1's root two pool envelopes back, so checking it against the current root must fail.
    let w = world(&[("S1", 900_259, tx_of("S1")), ("Xearly", 900_260, tx_of("Xearly")), ("X1", 900_261, tx_of("X1"))]);
    let mut m = Mirror::new();
    let mut ops = m.long_history_checkpoints();
    ops.push(m.shield(&w, "S1"));
    ops.push(m.spend(&w, "Xearly"));
    ops.push(m.spend(&w, "X1"));
    let mut s = genesis();
    apply_batch(&mut s, &ctx(&w), &ops[..4]).expect("S1 and the independent spend are valid");
    assert_eq!(s.root_at(900_259, 900_260), Some(h32(blk("S1")["rootAfter"].as_str().unwrap())));
    assert_ne!(s.root_at(900_259, 900_260), Some(s.tree.root), "a later spend changed the current root");
    let r = apply_batch(&mut s, &ctx(&w), &ops[4..]).expect("X1's older root remains admissible");
    assert_eq!(r.spends, 1);
}

#[test]
fn carrier_claims_must_be_committed_across_batch_resume() {
    let w = fixture_world();
    let (ops, _) = history(&w);
    let mut s = genesis();
    apply_batch(&mut s, &ctx(&w), &ops[..4]).unwrap(); // through X1, which claims its exit vout
    assert_eq!(s.carrier_claims.as_ref().unwrap().1, vec![1]);
    let mut altered = s.clone();
    altered.carrier_claims.as_mut().unwrap().1.clear();
    assert_ne!(s, altered, "the next input of this carrier sees a different claimed set");
    assert_ne!(s.digest(), altered.digest(), "a resume digest must commit every acceptance-relevant field");
}

#[test]
fn an_exit_enters_the_voa_once_at_its_exact_outpoint() {
    let w = fixture_world();
    let (ops, m) = history(&w);
    let mut s = genesis();
    apply_batch(&mut s, &ctx(&w), &ops[..4]).unwrap(); // up to X1
    let x1 = txid_of(&w, "X1");
    let c = h33(blk("X1")["exit"]["commitment"].as_str().unwrap());
    let ok = m.voa.anchor_witness(&Mirror::entry(outpoint_key(&x1, 1), &c), &ImtAccumulator::new());
    assert!(ok.is_some(), "E1 at (X1, exit_vout)");
    // The VOA write of the exit refuses a witness for another entry.
    let (mut ops, _) = history(&w);
    if let Op::Spend(sp) = &mut ops[3] {
        let mut other = Mirror::new();
        sp.exit = Some(other.voa.fold_witness(&Mirror::entry(outpoint_key(&x1, 0), &c)));
    }
    assert_refused(&genesis(), &w, &ops, "voa:");
}

// ───────────────────────────── context ─────────────────────────────

#[test]
fn another_asset_or_an_oversized_batch_is_refused() {
    let w = fixture_world();
    let (ops, _) = history(&w);
    let mut c = ctx(&w);
    c.asset[0] ^= 1;
    let mut s = genesis();
    assert!(apply_batch(&mut s, &c, &ops).is_err());
    let mut c = ctx(&w);
    c.budget = BatchBudget { max_hops: 258, max_checkpoints: 8 };
    let e = apply_batch(&mut genesis(), &c, &ops).unwrap_err();
    assert!(e.contains("budget"), "{e}");
}

#[test]
fn the_fold_sees_no_opening() {
    // Everything the fold was given is in the fixture or rebuilt from public chain data; the fixture holds no opening.
    fn keys(v: &Value, out: &mut Vec<String>) {
        match v {
            Value::Object(m) => {
                for (k, x) in m {
                    out.push(k.clone());
                    keys(x, out);
                }
            }
            Value::Array(a) => a.iter().for_each(|x| keys(x, out)),
            _ => {}
        }
    }
    let mut k = vec![];
    keys(fixture(), &mut k);
    for bad in ["blinding", "value", "seed", "sk", "nk", "rho", "skNote", "nkNote", "rBjj", "rPool", "opening"] {
        assert!(!k.iter().any(|x| x == bad), "fixture key `{bad}`");
    }
}

// ───────────────────────────── completeness (a blocker, shown) ─────────────────────────────

#[test]
fn completeness_carrier_proofs_cannot_see_a_left_out_envelope() {
    // X1alt spends alice's note a second time (same nullifier) and exits all of it elsewhere; the canonical replay refused
    // it. With X1 folded, the fold refuses it too.
    assert!(blk("X1alt")["refusedBy"].as_str().unwrap().contains("nullifier already spent"));
    let mut txs: Vec<(&str, u32, Vec<u8>)> = POOL.iter().map(|n| (*n, blk(n)["height"].as_u64().unwrap() as u32, tx_of(n))).collect();
    txs.push(("X1alt", blk("X1alt")["height"].as_u64().unwrap() as u32, tx_of("X1alt")));
    let w = world(&txs);
    let (mut ops, mut m) = history(&w);
    let x1alt = |m: &mut Mirror, w: &World| {
        let mut fresh = ImtAccumulator::new();
        let b = blk("X1alt");
        let ws: Vec<ImtInsert> = b["nullifiers"].as_array().unwrap().iter().map(|n| imt_witness(&mut fresh, &h32(n.as_str().unwrap()))).collect();
        let e = Mirror::entry(outpoint_key(&txid_of(w, "X1alt"), 0), &h33(b["exit"]["commitment"].as_str().unwrap()));
        let fw = m.voa.fold_witness(&e);
        Op::Spend(SpendOp { carrier: carrier(w, "X1alt"), vin: 0, nullifiers: ws, exit: Some(fw) })
    };
    ops.push(x1alt(&mut m, &w));
    assert_refused(&genesis(), &w, &ops, "nullifier already spent");
    // A prover that leaves X1 (and everything after it) out folds X1alt: its exit enters the VOA, and the exit the pool
    // really accepted never does. No value is created (one spend of the note either way), but it lands on the wrong
    // outpoint. Per-carrier inclusion proofs cannot see the omission: the fold must read every pool envelope of every
    // block, from the reflection's own block scan (docs/research/A1-pool-fold-spike.md, blocker B1).
    let w = world(&[("S1", 900_259, tx_of("S1")), ("X1alt", blk("X1alt")["height"].as_u64().unwrap() as u32, tx_of("X1alt"))]);
    let mut m = Mirror::new();
    let mut ops = m.long_history_checkpoints();
    ops.push(m.shield(&w, "S1"));
    ops.push(x1alt(&mut m, &w));
    let mut s = genesis();
    let r = apply_batch(&mut s, &ctx(&w), &ops).expect("folds: the omission is invisible to carrier proofs");
    assert_eq!(r.exits, 1);
}

// ───────────────────────────── state commitment across batch boundaries ─────────────────────────────

/// A state with every persistent field non-trivial: through X1 (VOA entries and an exit, a consumed input, a nullifier,
/// leaves, two recorded roots, a position, a claimed exit output).
fn mid_state(w: &World) -> PoolFoldState {
    let (ops, _) = history(w);
    let mut s = genesis();
    apply_batch(&mut s, &ctx(w), &ops[..4]).unwrap();
    s
}

#[test]
fn every_persistent_field_is_committed() {
    let w = fixture_world();
    let s = mid_state(&w);
    s.validate().unwrap();
    let d = s.digest();
    type Mutation = (&'static str, fn(&mut PoolFoldState));
    let cases: Vec<Mutation> = vec![
        ("voa root", |x| x.voa.root[0] ^= 1),
        ("voa count", |x| x.voa.count += 1),
        ("consumed root", |x| x.consumed_root[0] ^= 1),
        ("consumed slots", |x| x.consumed_slots += 1),
        ("nullifier root", |x| x.nf_root[0] ^= 1),
        ("nullifier slots", |x| x.nf_slots += 1),
        ("tree size", |x| x.tree.size += 1),
        ("tree root", |x| x.tree.root[0] ^= 1),
        ("live frontier slot", |x| { let i = x.tree.size.trailing_zeros() as usize; x.tree.left[i][0] ^= 1; }),
        ("start height", |x| x.start_height += 1),
        ("root record height", |x| x.roots[0].0 += 1),
        ("root record value", |x| x.roots[0].1[0] ^= 1),
        ("extra root record", |x| { let r = x.roots[0]; x.roots.insert(0, (r.0 - 1, r.1)); }),
        ("dropped root record", |x| { x.roots.remove(0); }),
        ("position height", |x| x.last.as_mut().unwrap().0 += 1),
        ("position tx index", |x| x.last.as_mut().unwrap().1 += 1),
        ("position vin", |x| x.last.as_mut().unwrap().2 += 1),
        ("no position", |x| x.last = None),
        ("claims carrier", |x| x.carrier_claims.as_mut().unwrap().0[0] ^= 1),
        ("claims cleared", |x| x.carrier_claims.as_mut().unwrap().1.clear()),
        ("claim added", |x| x.carrier_claims.as_mut().unwrap().1.push(7)),
        ("no claims", |x| x.carrier_claims = None),
    ];
    for (name, f) in cases {
        let mut x = s.clone();
        f(&mut x);
        assert_ne!(x.digest(), d, "{name} is not committed");
        assert!(x.resume(&d).is_err(), "{name}: resume must refuse it");
    }
    // Absent and present-but-empty are distinct.
    let mut a = s.clone();
    a.carrier_claims.as_mut().unwrap().1.clear();
    let mut b = a.clone();
    b.carrier_claims = None;
    assert_ne!(a.digest(), b.digest());
}

#[test]
fn the_commitment_is_canonical() {
    let w = fixture_world();
    let s = mid_state(&w);
    // A claimed set in another order is the same set.
    let mut a = s.clone();
    a.carrier_claims.as_mut().unwrap().1 = vec![5, 1];
    let mut b = s.clone();
    b.carrier_claims.as_mut().unwrap().1 = vec![1, 5];
    assert_eq!(a.digest(), b.digest());
    // Frontier slots at zero bits of the size are never read before they are overwritten: neither the digest nor any
    // later acceptance depends on them.
    let (ops, _) = history(&w);
    let mut stale = s.clone();
    for i in 0..stale.tree.left.len() {
        if (stale.tree.size >> i) & 1 == 0 {
            stale.tree.left[i] = [0x5a; 32];
        }
    }
    assert_eq!(stale.digest(), s.digest());
    let (mut x, mut y) = (s.clone(), stale);
    apply_batch(&mut x, &ctx(&w), &ops[4..]).unwrap();
    apply_batch(&mut y, &ctx(&w), &ops[4..]).unwrap();
    assert_eq!(x.tree.root, y.tree.root);
    assert_eq!(x.tree.root, h32(blk("S3")["rootAfter"].as_str().unwrap()));
}

#[test]
fn variable_length_fields_cannot_shift_into_each_other() {
    // Under a concatenation without lengths (as in the spike's first digest), a shorter frontier and forged root records
    // can spell the same bytes as the honest state. The canonical encoding prefixes both lengths, and validate() refuses
    // a frontier of the wrong depth.
    let w = fixture_world();
    let s = mid_state(&w);
    let mut forged = s.clone();
    // Move the slots as the encoding writes them (zero at unset bits of the size), so the shift is exact for it too.
    for i in 0..forged.tree.left.len() {
        if (forged.tree.size >> i) & 1 == 0 {
            forged.tree.left[i] = [0u8; 32];
        }
    }
    let s = { let mut c = s.clone(); c.tree.left = forged.tree.left.clone(); c };
    // The encoding is … left[32] ‖ start_height ‖ roots …: 9 slots (288 bytes) plus the 4-byte start height become the
    // forged start height and 8 forged root records (4 + 8 × 36 = 292 bytes). Without both length prefixes these
    // encodings would be byte-identical.
    let moved: Vec<[u8; 32]> = forged.tree.left.drain(23..).collect();
    let mut flat: Vec<u8> = moved.concat();
    flat.extend_from_slice(&s.start_height.to_be_bytes());
    forged.start_height = u32::from_be_bytes(flat[..4].try_into().unwrap());
    let fake: Vec<(u32, [u8; 32])> = flat[4..].chunks(36).map(|c| (u32::from_be_bytes(c[..4].try_into().unwrap()), c[4..].try_into().unwrap())).collect();
    assert_eq!(fake.len(), 8);
    let mut roots = fake;
    roots.extend(forged.roots.iter().copied());
    forged.roots = roots;
    let unprefixed = |x: &PoolFoldState| {
        let e = x.encode();
        // drop the two length words from the canonical encoding: 4 bytes before the frontier, 4 before the roots
        let d = STATE_DOMAIN_LEN + 32 * 4 + 8 * 3 + 32;
        let mut v = e[..d].to_vec();
        let left_end = d + 4 + 32 * x.tree.left.len();
        v.extend_from_slice(&e[d + 4..left_end]);
        v.extend_from_slice(&e[left_end..left_end + 4]);
        v.extend_from_slice(&e[left_end + 8..]);
        v
    };
    assert_ne!(forged.digest(), s.digest(), "length prefixes keep the shifted state's digest apart");
    assert_eq!(unprefixed(&forged), unprefixed(&s), "the shift collides once the length prefixes are gone");
    assert!(forged.validate().is_err());
    assert!(forged.resume(&s.digest()).is_err());
}

#[test]
fn malformed_states_are_refused_before_any_envelope() {
    let w = fixture_world();
    let s = mid_state(&w);
    let (ops, _) = history(&w);
    type Mutation = (&'static str, fn(&mut PoolFoldState));
    let cases: Vec<Mutation> = vec![
        ("short frontier", |x| { x.tree.left.pop(); }),
        ("roots out of order", |x| x.roots.reverse()),
        ("roots window overflow", |x| { let r = x.roots[0]; for k in 1..=200 { x.roots.insert(0, (r.0 - k, r.1)); } }),
        ("newest root not the tree's", |x| { let n = x.roots.len() - 1; x.roots[n].1[0] ^= 1; }),
        ("output claimed twice", |x| x.carrier_claims.as_mut().unwrap().1 = vec![1, 1]),
        ("position without claims", |x| x.carrier_claims = None),
        ("claims without position", |x| x.last = None),
        ("zero consumed slots", |x| x.consumed_slots = 0),
        ("position below start", |x| x.start_height = x.last.unwrap().0 + 1),
    ];
    for (name, f) in cases {
        let mut x = s.clone();
        f(&mut x);
        assert!(x.validate().is_err(), "{name}");
        let before = x.clone();
        assert!(apply_batch(&mut x, &ctx(&w), &ops[4..]).is_err(), "{name}: apply_batch refuses it");
        assert_eq!(x, before, "{name}: unchanged");
    }
}

#[test]
fn state_substitution_at_a_batch_boundary() {
    // X1's envelope again in another carrier, later in the window (as in a_nullifier_is_spent_once).
    let mut txs: Vec<(&str, u32, Vec<u8>)> = POOL.iter().map(|n| (*n, blk(n)["height"].as_u64().unwrap() as u32, tx_of(n))).collect();
    let mut again = tx_of("X1");
    let o = find(&again, &parse_tx(&again).unwrap().outputs[0].1.clone());
    again[o - 3] ^= 1;
    txs.push(("X1b", 900_270, again));
    let w = world(&txs);
    let (ops, m) = history(&w);
    // Batch 1: through S1. Batch 2: the rest. Each boundary is attested by digest.
    let mut s = genesis();
    apply_batch(&mut s, &ctx(&w), &ops[..3]).unwrap();
    let after_s1 = s.clone();
    let d1 = s.digest();
    s.resume(&d1).unwrap();
    apply_batch(&mut s, &ctx(&w), &ops[3..]).unwrap();
    let d2 = s.digest();
    s.resume(&d2).unwrap();
    // A prover hands back the state with the nullifier set rolled back to before X1.
    let mut rolled = s.clone();
    rolled.nf_root = after_s1.nf_root;
    rolled.nf_slots = after_s1.nf_slots;
    rolled.validate().expect("structurally well formed: only the digest can catch it");
    assert!(rolled.resume(&d2).is_err(), "the attested digest refuses the substituted state");
    // What the check prevents: on the rolled-back state, X1's note is spendable again and its second exit enters the VOA.
    let mut fresh = ImtAccumulator::new();
    let ws: Vec<ImtInsert> = blk("X1")["nullifiers"].as_array().unwrap().iter().map(|n| imt_witness(&mut fresh, &h32(n.as_str().unwrap()))).collect();
    let mut m2 = m.clone();
    let e = Mirror::entry(outpoint_key(&txid_of(&w, "X1b"), 1), &h33(blk("X1")["exit"]["commitment"].as_str().unwrap()));
    let fw = m2.voa.fold_witness(&e);
    let replay = Op::Spend(SpendOp { carrier: carrier(&w, "X1b"), vin: 0, nullifiers: ws, exit: Some(fw) });
    let mut exploited = rolled.clone();
    let r = apply_batch(&mut exploited, &ctx(&w), std::slice::from_ref(&replay)).expect("without resume, the spent note exits twice");
    assert_eq!(r.exits, 1);
    // On the attested state the same envelope is refused.
    assert_refused(&s, &w, std::slice::from_ref(&replay), "nullifier already spent");
    // Likewise a rolled-back consumed set (re-shield an input) and a rolled-back VOA (forget an exit) are refused.
    for f in [
        (|x: &mut PoolFoldState, a: &PoolFoldState| { x.consumed_root = a.consumed_root; x.consumed_slots = a.consumed_slots; }) as fn(&mut PoolFoldState, &PoolFoldState),
        |x, a| x.voa = a.voa,
        |x, a| { x.last = a.last; x.carrier_claims = a.carrier_claims.clone(); },
    ] {
        let mut x = s.clone();
        f(&mut x, &after_s1);
        assert!(x.resume(&d2).is_err());
    }
}

// ───────────────────────────── same-block anchor ─────────────────────────────

/// One block holding the coinbase and two pool carriers, in that order; each carrier proven by its own paths.
fn two_tx_block(a: &[u8], b: &[u8], tag: u32) -> ([u8; 32], Carrier, Carrier, Vec<u8>) {
    use cxfer_core::bitcoin::{compute_merkle_root, compute_txid};
    let (wa, wb) = (double_sha256(a), double_sha256(b));
    let mut reserved = [0u8; 32];
    reserved[..4].copy_from_slice(&tag.to_le_bytes());
    let witness_root = compute_merkle_root(&[[0u8; 32], wa, wb]);
    let mut pre = [0u8; 64];
    pre[..32].copy_from_slice(&witness_root);
    pre[32..].copy_from_slice(&reserved);
    let coinbase = common::build_coinbase(&double_sha256(&pre), &reserved);
    let (tc, ta, tb) = (compute_txid(&coinbase).unwrap(), compute_txid(a).unwrap(), compute_txid(b).unwrap());
    let root = compute_merkle_root(&[tc, ta, tb]);
    let h2 = |x: &[u8; 32], y: &[u8; 32]| { let mut c = x.to_vec(); c.extend_from_slice(y); double_sha256(&c) };
    // An odd level duplicates its last node (Bitcoin's rule): b's sibling is itself.
    let carrier = |tx: &[u8], idx: u32, sib0: [u8; 32], sib1: [u8; 32], wsib0: [u8; 32], wsib1: [u8; 32]| Carrier {
        tx: tx.to_vec(), height: 0, tx_index: idx, merkle_siblings: vec![sib0, sib1], wtxid_siblings: vec![wsib0, wsib1],
        coinbase: coinbase.clone(), coinbase_txid_siblings: vec![ta, h2(&tb, &tb)],
    };
    let ca = carrier(a, 1, tc, h2(&tb, &tb), [0u8; 32], h2(&wb, &wb));
    let cb = carrier(b, 2, tb, h2(&tc, &ta), wb, h2(&[0u8; 32], &wa));
    (root, ca, cb, coinbase.clone())
}

#[test]
fn a_spend_cannot_anchor_at_its_own_block() {
    // S1 and X1 in the same block at height H, X1 after S1. X1's proof names R[H_S1]; with both at H it would anchor at
    // its own height. The replay records R[H] only when block H ends, so it refuses; so must the fold.
    let ch = chain();
    let base_h = fixture()["baseHeight"].as_u64().unwrap() as u32;
    let h = blk("S1")["height"].as_u64().unwrap() as u32;
    let (root, mut c1, mut c2, _) = two_tx_block(&tx_of("S1"), &tx_of("X1"), 77);
    let mut headers = ch.headers.clone();
    assert_eq!(base_h + headers.len() as u32, h, "the pair's block follows the long history directly");
    headers.push(mine(headers.last().map(|x| x.as_slice()), &root, 77));
    c1.height = h;
    c2.height = h;
    let refs: Vec<&[u8]> = headers.iter().map(|x| x.as_slice()).collect();
    let blocks = ConfirmedBlocks::from_header_chain(&refs, &double_sha256(headers.last().unwrap()), base_h).unwrap();
    let roots = roots_of(&headers);
    let base = BaseLeaves::from_etch(&ch.asset, &ch.etch_witness(), &roots).unwrap();
    let w = World { blocks, roots, base, pool: vec![] };
    let x1_txid = cxfer_core::bitcoin::compute_txid(&c2.tx).unwrap();
    let mut m = Mirror::new();
    let mut ops = m.long_history_checkpoints();
    // S1 at index 1
    let i = &blk("S1")["inputs"][0];
    let op = outpoint_key(&h32(i["txid"].as_str().unwrap()), 0);
    let c = h33(i["commitment"].as_str().unwrap());
    let anchor = m.anchor(op, &c);
    ops.push(Op::Shield(ShieldOp { carrier: c1, inputs: vec![ShieldInput { commitment: c, anchor, consume: imt_witness(&mut m.consumed, &op) }] }));
    let mut s = genesis();
    apply_batch(&mut s, &ctx(&w), &ops).expect("S1 at index 1 of the shared block");
    assert_eq!(s.root_at(h, h + 1), Some(h32(blk("S1")["rootAfter"].as_str().unwrap())));
    // X1 at index 2: everything else holds (its proof's root is R after S1), only the anchor height is its own.
    let nullifiers = blk("X1")["nullifiers"].as_array().unwrap().iter().map(|n| imt_witness(&mut m.nfs, &h32(n.as_str().unwrap()))).collect();
    let e = Mirror::entry(outpoint_key(&x1_txid, 1), &h33(blk("X1")["exit"]["commitment"].as_str().unwrap()));
    let fw = m.voa.fold_witness(&e);
    let x1 = Op::Spend(SpendOp { carrier: c2, vin: 0, nullifiers, exit: Some(fw) });
    assert_refused(&s, &w, &[x1], "outside the window");
}

// ───────────────────────────── parity vectors (fixtures/a1_parity.json, tests/gen-a1-parity.mjs) ─────────────────────────────

fn parity() -> &'static Value {
    static P: OnceLock<Value> = OnceLock::new();
    P.get_or_init(|| serde_json::from_str(include_str!("../../fixtures/a1_parity.json")).unwrap())
}
fn ptx(name: &str) -> Vec<u8> {
    match parity()["carriers"].get(name) {
        Some(c) => hex::decode(c["tx"].as_str().unwrap()).unwrap(),
        None => tx_of(name),
    }
}
/// A world from (name, height) pairs naming main-fixture or parity carriers.
fn pworld(list: &[(&str, u32)]) -> World {
    world(&list.iter().map(|(n, h)| (*n, *h, ptx(n))).collect::<Vec<_>>())
}
fn h_of(n: &str) -> u32 {
    blk(n)["height"].as_u64().unwrap() as u32
}
/// A spend op for envelope `env` (its nullifiers and exit from either fixture) riding `vin` of carrier `name`.
fn spend_at(m: &mut Mirror, w: &World, name: &str, vin: u32, env: &str, asset_of_exit: [u8; 32]) -> Op {
    let e = parity()["envelopes"].get(env).cloned().unwrap_or_else(|| blk(env).clone());
    let nullifiers = e["nullifiers"].as_array().unwrap().iter().map(|n| imt_witness(&mut m.nfs, &h32(n.as_str().unwrap()))).collect();
    let exit = e.get("exit").map(|x| {
        let entry = VoaEntry { outpoint: outpoint_key(&txid_of(w, name), x["vout"].as_u64().unwrap() as u32), asset: asset_of_exit, commitment_hash: commitment_hash_compressed(&h33(x["commitment"].as_str().unwrap())).unwrap() };
        let fw = m.voa.fold_witness(&entry);
        m.voa.record(&entry);
        fw
    });
    Op::Spend(SpendOp { carrier: carrier(w, name), vin, nullifiers, exit })
}
/// The canonical replay's decision for (carrier, vin) in a parity world.
fn replay_accepted(world_name: &str, c: &str, vin: u64) -> bool {
    parity()["worlds"][world_name]["decisions"].as_array().unwrap().iter().find(|d| d["carrier"] == c && d["vin"].as_u64() == Some(vin)).unwrap()["accepted"].as_bool().unwrap()
}

#[test]
fn the_header_chain_must_end_at_the_anchor() {
    // verify_header_chain checks each header's work against its OWN bits, so anyone can mine a valid-looking chain at
    // easy difficulty: only the relay anchor makes a chain canonical.
    let ch = chain();
    let refs: Vec<&[u8]> = ch.headers.iter().map(|x| x.as_slice()).collect();
    let tip = double_sha256(ch.headers.last().unwrap());
    assert!(ConfirmedBlocks::from_header_chain(&refs, &tip, 900_000).is_some());
    let earlier = double_sha256(&ch.headers[ch.headers.len() - 2]);
    assert!(ConfirmedBlocks::from_header_chain(&refs, &earlier, 900_000).is_none(), "anchor of a shorter chain");
    let mut forged = ch.headers.clone();
    let n = forged.len();
    forged[n - 1] = mine(Some(&forged[n - 2]), &[0x42; 32], 4242); // a different last block, valid work
    let frefs: Vec<&[u8]> = forged.iter().map(|x| x.as_slice()).collect();
    assert!(ConfirmedBlocks::from_header_chain(&frefs, &tip, 900_000).is_none(), "a re-mined tip under the real anchor");
    assert!(ConfirmedBlocks::from_header_chain(&frefs, &double_sha256(&forged[n - 1]), 900_000).is_some(), "only the anchor tells them apart");
}

#[test]
fn a_shield_naming_another_asset_is_refused() {
    // SCROSS spends the long history's last note (a TAC note, a valid anchor) but names another asset. Its kernel and
    // proof verify: only the asset check stops TAC value entering the pool as another asset. The replay refused it.
    assert!(!replay_accepted("crossAsset", "SCROSS", 0));
    let w = pworld(&[("SCROSS", h_of("S1"))]);
    let mut m = Mirror::new();
    let mut ops = m.long_history_checkpoints();
    let i = &parity()["envelopes"]["SCROSS"]["inputs"][0];
    let op = outpoint_key(&h32(i["txid"].as_str().unwrap()), 0);
    let c = h33(i["commitment"].as_str().unwrap());
    let anchor = m.anchor(op, &c);
    ops.push(Op::Shield(ShieldOp { carrier: carrier(&w, "SCROSS"), inputs: vec![ShieldInput { commitment: c, anchor, consume: imt_witness(&mut m.consumed, &op) }] }));
    assert_refused(&genesis(), &w, &ops, "shield of another asset");
}

#[test]
fn a_spend_of_another_asset_is_refused() {
    // The fold is single-asset (A2 tracks every asset): an asset-B spend must not credit its exit as a TAC VOA entry.
    // SB is asset B with a B input; its leaves are put into the state directly, as if the shield had been folded.
    assert!(replay_accepted("secondAsset", "XB", 0));
    let (hsb, hxb) = (parity()["heights"]["SB"].as_u64().unwrap() as u32, parity()["heights"]["XB"].as_u64().unwrap() as u32);
    let mut list: Vec<(&str, u32)> = POOL.iter().map(|n| (*n, h_of(n))).collect();
    list.push(("SB", hsb));
    list.push(("XB", hxb));
    let w = pworld(&list);
    let (ops, mut m) = history(&w);
    let mut s = genesis();
    apply_batch(&mut s, &ctx(&w), &ops).unwrap();
    for l in parity()["envelopes"]["SB"]["leaves"].as_array().unwrap() {
        s.tree.append(&h32(l.as_str().unwrap())).unwrap();
    }
    s.roots.push((hsb, s.tree.root));
    s.last = Some((hsb, 1, 0));
    s.carrier_claims = Some((txid_of(&w, "SB"), vec![]));
    s.validate().unwrap();
    let xb = spend_at(&mut m, &w, "XB", 0, "XB", asset());
    assert_refused(&s, &w, &[xb], "spend of another asset");
}

/// The bind/want world: S1, X1, S2, then a carrier at X2's height.
fn bw_world(c: &str, tx: Vec<u8>) -> World {
    world(&[("S1", h_of("S1"), tx_of("S1")), ("X1", h_of("X1"), tx_of("X1")), ("S2", h_of("S2"), tx_of("S2")), (c, h_of("X2"), tx)])
}
fn bw_prefix(w: &World) -> (Vec<Op>, Mirror) {
    let mut m = Mirror::new();
    let mut ops = m.long_history_checkpoints();
    ops.push(m.shield(w, "S1"));
    ops.push(m.spend(w, "X1"));
    ops.push(m.shield(w, "S2"));
    (ops, m)
}

#[test]
fn bind_and_want_are_enforced() {
    assert!(replay_accepted("bindWant", "XBW", 0));
    let w = bw_world("XBW", ptx("XBW"));
    let (mut ops, mut m) = bw_prefix(&w);
    ops.push(spend_at(&mut m, &w, "XBW", 0, "XBW", asset()));
    let r = apply_batch(&mut genesis(), &ctx(&w), &ops).expect("XBW: bind, want and exit all hold");
    assert_eq!(r.exits, 2);
    let b0 = h32(parity()["b0"]["txid"].as_str().unwrap());
    let cases: Vec<(&str, Box<dyn Fn(&mut Vec<u8>)>, &str)> = vec![
        ("the carrier no longer spends the bound outpoint", Box::new(move |tx: &mut Vec<u8>| { let o = find(tx, &b0); tx[o] ^= 1; }), "bound outpoint"),
        ("the want output pays one sat less", Box::new(|tx: &mut Vec<u8>| { let o = find(tx, &parse_tx(tx).unwrap().outputs[0].1.clone()); tx[o - 9] = 0x21; }), "want output does not pay as named"),
        ("the want output pays another script", Box::new(|tx: &mut Vec<u8>| { let o = find(tx, &parse_tx(tx).unwrap().outputs[0].1.clone()); tx[o + 5] ^= 1; }), "want output does not pay as named"),
    ];
    for (what, f, want) in cases {
        let mut t = ptx("XBW");
        f(&mut t);
        if what.contains("one sat") {
            assert_eq!(parse_tx(&t).unwrap().outputs[0].0, 545, "{what}");
        }
        let w = bw_world("XBW", t);
        let (mut ops, mut m) = bw_prefix(&w);
        ops.push(spend_at(&mut m, &w, "XBW", 0, "XBW", asset()));
        assert_refused(&genesis(), &w, &ops, want);
    }
}

#[test]
fn multi_envelope_carriers_follow_the_replay() {
    // M1: vin 0 XBW claims vout 0 by its want; vin 1 X2's exit names vout 0. The replay accepts XBW and refuses X2.
    assert!(replay_accepted("wantThenExit", "M1", 0) && !replay_accepted("wantThenExit", "M1", 1));
    let w = bw_world("M1", ptx("M1"));
    let (mut ops, mut m) = bw_prefix(&w);
    ops.push(spend_at(&mut m, &w, "M1", 0, "XBW", asset()));
    let mut s = genesis();
    apply_batch(&mut s, &ctx(&w), &ops).unwrap();
    let x2 = spend_at(&mut m.clone(), &w, "M1", 1, "X2", asset());
    assert_refused(&s, &w, &[x2], "exit_vout already claimed");
    // M5: the other order. X2 (vin 0) claims vout 0 by its exit; XBW's want (vin 1) names it.
    assert!(replay_accepted("exitThenWant", "M5", 0) && !replay_accepted("exitThenWant", "M5", 1));
    let w = bw_world("M5", ptx("M5"));
    let (mut ops, mut m) = bw_prefix(&w);
    ops.push(spend_at(&mut m, &w, "M5", 0, "X2", asset()));
    let mut s = genesis();
    apply_batch(&mut s, &ctx(&w), &ops).unwrap();
    let xbw = spend_at(&mut m.clone(), &w, "M5", 1, "XBW", asset());
    assert_refused(&s, &w, &[xbw], "want vout already claimed");
    // M2: vin 0 holds a transparent 0x22 envelope; X2 on vin 1 exits. Refused.
    assert!(!replay_accepted("vin0Transparent", "M2", 1));
    let w = bw_world("M2", ptx("M2"));
    let (mut ops, mut m) = bw_prefix(&w);
    ops.push(spend_at(&mut m, &w, "M2", 1, "X2", asset()));
    assert_refused(&genesis(), &w, &ops, "transparent Tacit op");
    // M3: vin 0 is S2's shield; X2's envelope on vin 1 is not read (the replay never sees it).
    assert!(replay_accepted("shieldCarrier", "M3", 0));
    let w = world(&[("S1", h_of("S1"), tx_of("S1")), ("X1", h_of("X1"), tx_of("X1")), ("M3", h_of("S2"), ptx("M3"))]);
    let mut m = Mirror::new();
    let mut ops = m.long_history_checkpoints();
    ops.push(m.shield(&w, "S1"));
    ops.push(m.spend(&w, "X1"));
    let i = &blk("S2")["inputs"][0];
    let op = outpoint_key(&h32(i["txid"].as_str().unwrap()), 1);
    let c = h33(i["commitment"].as_str().unwrap());
    let anchor = m.anchor(op, &c);
    ops.push(Op::Shield(ShieldOp { carrier: carrier(&w, "M3"), inputs: vec![ShieldInput { commitment: c, anchor, consume: imt_witness(&mut m.consumed, &op) }] }));
    let mut s = genesis();
    apply_batch(&mut s, &ctx(&w), &ops).expect("M3's shield");
    let x2 = spend_at(&mut m.clone(), &w, "M3", 1, "X2", asset());
    assert_refused(&s, &w, &[x2], "a shield carrier holds no spend");
}

#[test]
fn a_kernel_excess_at_infinity_is_refused_by_name() {
    // C_pool replaced by the input's own commitment: E = C_pool − C_in is the point at infinity. The signature check
    // would also refuse it (infinity has no x-only key; cxfer-core compresses it to zeros), so this guard only names
    // the reason; see the redundancy notes in docs.
    let c_in = h33(blk("S1")["inputs"][0]["commitment"].as_str().unwrap());
    let w = tampered_world("S1", move |tx: &mut Vec<u8>| { let b = shield_of(tx).boundary; let o = find(tx, &b[..33]); tx[o..o + 33].copy_from_slice(&c_in); });
    let mut m = Mirror::new();
    let mut ops = m.long_history_checkpoints();
    ops.push(m.shield(&w, "S1"));
    assert_refused(&genesis(), &w, &ops, "kernel excess is infinity");
}

#[test]
fn a_spend_without_its_own_proof_is_unsupported_not_invalid() {
    // A proofless spend is covered by a carrier aggregate (0x6E) the live pool may ACCEPT. Treating it as an invalid
    // proof would diverge from the pool; the fold refuses it as unsupported (A2 halts on it).
    let env = input_envelope(&parse_tx(&tx_of("X1")).unwrap(), 0).unwrap();
    let sp = parse_spend(&env).unwrap();
    let mut proofless = env[..env.len() - 2 - sp.proof.len()].to_vec();
    proofless.extend_from_slice(&[0, 0]);
    let tx = common::build_reveal_tx(&proofless, &[0x33; 32], 0);
    let w = world(&[("S1", h_of("S1"), tx_of("S1")), ("X1", h_of("X1"), tx)]);
    let mut m = Mirror::new();
    let mut ops = m.long_history_checkpoints();
    ops.push(m.shield(&w, "S1"));
    ops.push(m.spend(&w, "X1"));
    assert_refused(&genesis(), &w, &ops, "aggregate-covered spend");
}
