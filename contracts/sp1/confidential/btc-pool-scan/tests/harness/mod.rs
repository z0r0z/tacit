//! The A2 test harness, shared with the successor integration tests (successor-migration-research/tests): fixtures,
//! complete-block worlds on the authentic long history, and `Prover`, which builds witnesses from public data.
#![allow(dead_code, unused_imports)]

#[path = "../../../provenance-voa/tests/common/mod.rs"]
pub mod common;

pub use btc_pool_fold::envelope::{input_envelope, parse_shield, parse_spend, parse_tx};
pub use btc_pool_fold::fold::ANCHOR_WINDOW;
pub use btc_pool_fold::{ConfirmedBlocks, ImtInsert, PoolVerifier};
pub use btc_pool_scan::*;
pub use common::{block, mine, roots_of, witness_in, Block, Chain};
pub use cxfer_core::bitcoin::{compute_merkle_root, compute_txid, double_sha256};
pub use cxfer_core::{commitment_hash_compressed, imt_leaf, outpoint_key, ImtAccumulator};
pub use provenance_voa::{merkle_path, BaseLeaves, BatchBudget, Checkpoint, ConfirmedRoots, VoaAccumulator, VoaEntry, VoaFoldWitness};
pub use serde_json::Value;
pub use std::collections::HashMap;
pub use std::sync::OnceLock;

// ───────────────────────────── fixtures ─────────────────────────────

pub fn fx() -> &'static Value {
    static F: OnceLock<Value> = OnceLock::new();
    F.get_or_init(|| serde_json::from_str(include_str!("../../../fixtures/a1_pool_fold.json")).unwrap())
}
pub fn px() -> &'static Value {
    static P: OnceLock<Value> = OnceLock::new();
    P.get_or_init(|| serde_json::from_str(include_str!("../../../fixtures/a1_parity.json")).unwrap())
}
pub fn chain() -> &'static Chain {
    static C: OnceLock<Chain> = OnceLock::new();
    C.get_or_init(common::long_history)
}
pub fn verifier() -> &'static PoolVerifier {
    static V: OnceLock<PoolVerifier> = OnceLock::new();
    V.get_or_init(|| PoolVerifier::from_pinned_artifacts(include_bytes!("../../../btc-pool-halo2/artifacts/params-k13.bin"), include_bytes!("../../../btc-pool-halo2/artifacts/vk.bin")).unwrap())
}
pub fn h32(s: &str) -> [u8; 32] {
    hex::decode(s).unwrap().try_into().unwrap()
}
pub fn h33(s: &str) -> [u8; 33] {
    hex::decode(s).unwrap().try_into().unwrap()
}
pub fn blk(n: &str) -> &'static Value {
    fx()["blocks"].as_array().unwrap().iter().find(|b| b["name"] == n).unwrap()
}
pub fn tx_of(n: &str) -> Vec<u8> {
    match px()["carriers"].get(n) {
        Some(c) => hex::decode(c["tx"].as_str().unwrap()).unwrap(),
        None => hex::decode(blk(n)["tx"].as_str().unwrap()).unwrap(),
    }
}
pub fn h_of(n: &str) -> u32 {
    blk(n)["height"].as_u64().unwrap() as u32
}
pub fn tac() -> [u8; 32] {
    h32(fx()["asset"].as_str().unwrap())
}
pub const START: u32 = 900_259;

// ───────────────────────────── blocks and chain ─────────────────────────────

/// A complete block: a coinbase committing to the witnesses of `txs`, then `txs` in order.
pub fn full_block(txs: &[Vec<u8>], tag: u32) -> ([u8; 32], Vec<Vec<u8>>) {
    let mut reserved = [0u8; 32];
    reserved[..4].copy_from_slice(&tag.to_le_bytes());
    let mut w = vec![[0u8; 32]];
    w.extend(txs.iter().map(|t| double_sha256(t)));
    let mut pre = [0u8; 64];
    pre[..32].copy_from_slice(&compute_merkle_root(&w));
    pre[32..].copy_from_slice(&reserved);
    let coinbase = common::build_coinbase(&double_sha256(&pre), &reserved);
    let mut all = vec![coinbase];
    all.extend(txs.iter().cloned());
    let ids: Vec<[u8; 32]> = all.iter().map(|t| compute_txid(t).unwrap()).collect();
    (compute_merkle_root(&ids), all)
}

pub struct World {
    pub blocks: ConfirmedBlocks,
    pub roots: ConfirmedRoots,
    pub base: BaseLeaves,
    /// height → the block's transactions, coinbase first
    pub body: HashMap<u32, Vec<Vec<u8>>>,
    /// the T block, kept in the shape provenance witnesses expect
    pub t_block: Option<Block>,
    pub last: u32,
    /// The raw headers, from the long history's first.
    pub headers: Vec<Vec<u8>>,
}

/// The long history, then one block per height from START to the last listed height; a listed height holds its
/// transactions, any other an unrelated (non-pool) transaction.
pub fn world(list: &[(u32, Vec<Vec<u8>>)]) -> World {
    let ch = chain();
    let mut headers = ch.headers.clone();
    let last = list.iter().map(|x| x.0).max().unwrap_or(START);
    let mut body = HashMap::new();
    let mut t_block = None;
    let t_tx = tx_of("T");
    for h in START..=last {
        let txs: Vec<Vec<u8>> = list.iter().find(|x| x.0 == h).map(|x| x.1.clone()).unwrap_or_else(|| vec![common::build_reveal_tx(&[0x22], &[9u8; 32], h)]);
        let (root, all) = if txs.len() == 1 && txs[0] == t_tx {
            let b = block(t_tx.clone(), 7_000 + h);
            let r = (b.root, vec![b.coinbase.clone(), b.tx.clone()]);
            t_block = Some(b);
            r
        } else {
            full_block(&txs, 7_000 + h)
        };
        headers.push(mine(headers.last().map(|x| x.as_slice()), &root, 7_000 + h));
        body.insert(h, all);
    }
    let refs: Vec<&[u8]> = headers.iter().map(|x| x.as_slice()).collect();
    let blocks = ConfirmedBlocks::from_header_chain(&refs, &double_sha256(headers.last().unwrap()), 900_000).unwrap();
    let roots = roots_of(&headers);
    let base = BaseLeaves::from_etch(&ch.asset, &ch.etch_witness(), &roots).unwrap();
    World { blocks, roots, base, body, t_block, last, headers }
}
pub fn named(list: &[(&str, u32)]) -> World {
    world(&list.iter().map(|(n, h)| (*h, vec![tx_of(n)])).collect::<Vec<_>>())
}
pub fn ctx<'a>(w: &'a World) -> Context<'a> {
    Context { blocks: &w.blocks, verifier: verifier(), checkpoint_asset: tac(), base: &w.base, roots: &w.roots, budget: BatchBudget::default() }
}

// ───────────────────────────── the prover (witnesses from public data) ─────────────────────────────

pub fn imt_absent_insert(acc: &ImtAccumulator, key: &[u8; 32]) -> ImtInsert {
    let (li, lv, ln) = acc.non_membership_low(key).expect("absent");
    let leaves: Vec<[u8; 32]> = acc.links().iter().map(|(a, b)| imt_leaf(a, b)).collect();
    let mut interm = leaves.clone();
    interm[li] = imt_leaf(&lv, key);
    ImtInsert { low_value: lv, low_next: ln, low_index: li as u64, low_path: merkle_path(&leaves, li as u64), new_path: merkle_path(&interm, leaves.len() as u64) }
}
pub fn imt_member(acc: &ImtAccumulator, key: &[u8; 32]) -> Option<([u8; 32], u64, Vec<[u8; 32]>)> {
    let links = acc.links();
    let i = links.iter().position(|(v, _)| v == key)?;
    let leaves: Vec<[u8; 32]> = links.iter().map(|(a, b)| imt_leaf(a, b)).collect();
    Some((links[i].1, i as u64, merkle_path(&leaves, i as u64)))
}
pub fn imt_copy(a: &ImtAccumulator) -> ImtAccumulator {
    let mut c = ImtAccumulator::new();
    for (v, _) in &a.links()[1..] {
        c.insert(v);
    }
    c
}

#[derive(Clone)]
pub struct Prover {
    pub voa: VoaAccumulator,
    pub exits: VoaAccumulator,
    pub notes: HashMap<[u8; 32], ([u8; 32], [u8; 33])>, // outpoint key → (asset, commitment), every VOA / unbacked-exit note
    pub latched: Vec<[u8; 32]>,
    pub consumed: Vec<[u8; 32]>,
    pub nfs: Vec<[u8; 32]>,
}
impl Prover {
    pub fn new() -> Self {
        Prover { voa: VoaAccumulator::new(), exits: VoaAccumulator::new(), notes: HashMap::new(), latched: vec![], consumed: vec![], nfs: vec![] }
    }
    pub fn acc(keys: &[[u8; 32]]) -> ImtAccumulator {
        let mut a = ImtAccumulator::new();
        for k in keys {
            a.insert(k);
        }
        a
    }
    pub fn record_voa(&mut self, op: [u8; 32], asset: [u8; 32], c: [u8; 33]) -> VoaFoldWitness {
        let e = VoaEntry { outpoint: op, asset, commitment_hash: commitment_hash_compressed(&c).unwrap() };
        let w = self.voa.fold_witness(&e);
        self.voa.record(&e);
        self.notes.insert(op, (asset, c));
        w
    }
    pub fn absence(acc: &VoaAccumulator, key: &[u8; 32]) -> Absence {
        let probe = VoaEntry { outpoint: *key, asset: [0; 32], commitment_hash: [0; 32] };
        match acc.fold_witness(&probe) {
            VoaFoldWitness::Insert { low_key, low_next, low_value, low_index, low_path, .. } => Absence { low_key, low_next, low_value, low_index, low_path },
            _ => panic!("present"),
        }
    }
    pub fn member(acc: &VoaAccumulator, key: &[u8; 32], asset: [u8; 32], c: [u8; 33]) -> Option<Member> {
        let e = VoaEntry { outpoint: *key, asset, commitment_hash: commitment_hash_compressed(&c).unwrap() };
        match acc.fold_witness(&e) {
            VoaFoldWitness::Present { next, index, path } => Some(Member { asset, commitment: c, next, index, path }),
            _ => None,
        }
    }
    pub fn in_set(acc: &VoaAccumulator, key: &[u8; 32]) -> bool {
        !matches!(acc.fold_witness(&VoaEntry { outpoint: *key, asset: [0; 32], commitment_hash: [0; 32] }), VoaFoldWitness::Insert { .. })
    }
    /// The checkpoints of the long history (1..=256 from C_0, 257..=258 anchored at 256).
    pub fn long_history(&mut self) -> Vec<Step> {
        let ch = chain();
        let consumed = Self::acc(&self.consumed);
        let e1: Vec<VoaEntry> = (1..=256).map(|k| ch.entry(k)).collect();
        let w1 = self.voa.fold_witnesses(&e1);
        let a256 = self.voa.anchor_witness(&ch.entry(256), &consumed).unwrap();
        let e2: Vec<VoaEntry> = (257..=258).map(|k| ch.entry(k)).collect();
        let w2 = self.voa.fold_witnesses(&e2);
        let last = ch.hop(258);
        let s1c = h33(blk("S1")["inputs"][0]["commitment"].as_str().unwrap());
        self.notes.insert(outpoint_key(&last.block.txid, 0), (tac(), s1c));
        vec![
            Step::Checkpoint { cp: Checkpoint { sink_txid: ch.hop(256).block.txid, sink_vout: 0, prov: ch.witnesses(1, 256), anchors: vec![] }, fold: w1 },
            Step::Checkpoint { cp: Checkpoint { sink_txid: last.block.txid, sink_vout: 0, prov: ch.witnesses(257, 258), anchors: vec![a256] }, fold: w2 },
        ]
    }
    /// The checkpoint of T (one real transfer spending the exit E2), anchored at E2.
    pub fn checkpoint_t(&mut self, w: &World) -> Step {
        let t = blk("T");
        let b = w.t_block.as_ref().unwrap();
        let in_c = h33(t["inputCommitment"].as_str().unwrap());
        let x2 = compute_txid(&tx_of("X2")).unwrap();
        let e2 = VoaEntry { outpoint: outpoint_key(&x2, 0), asset: tac(), commitment_hash: commitment_hash_compressed(&in_c).unwrap() };
        let anchor = self.voa.anchor_witness(&e2, &Self::acc(&self.consumed)).expect("E2 credited");
        let out_c = h33(t["outCommitment"].as_str().unwrap());
        let out = VoaEntry { outpoint: outpoint_key(&b.txid, 0), asset: tac(), commitment_hash: commitment_hash_compressed(&out_c).unwrap() };
        let fold = self.voa.fold_witnesses(&[out]);
        self.notes.insert(outpoint_key(&b.txid, 0), (tac(), out_c));
        Step::Checkpoint { cp: Checkpoint { sink_txid: b.txid, sink_vout: 0, prov: vec![witness_in(b, vec![in_c])], anchors: vec![anchor] }, fold }
    }
    pub fn input(&self, key: &[u8; 32]) -> InputWitness {
        match self.notes.get(key) {
            Some((asset, c)) if Self::in_set(&self.voa, key) => {
                let member = Self::member(&self.voa, key, *asset, *c).unwrap();
                let consumed = match imt_member(&Self::acc(&self.consumed), key) {
                    Some((next, index, path)) => Consumed::Yes { next, index, path },
                    None => Consumed::Fresh(imt_absent_insert(&Self::acc(&self.consumed), key)),
                };
                InputWitness::Voa { member, consumed }
            }
            Some((asset, c)) if Self::in_set(&self.exits, key) => InputWitness::UnbackedExit { voa_absent: Self::absence(&self.voa, key), member: Self::member(&self.exits, key, *asset, *c).unwrap() },
            _ => InputWitness::Unknown { voa_absent: Self::absence(&self.voa, key), exits_absent: Self::absence(&self.exits, key) },
        }
    }
    /// Witnesses for one block, given the decision (accepted or not) the canonical replay reached for each readable
    /// shield / spend in order. Applies the accepted ones to the prover's own state.
    pub fn block_witnesses(&mut self, txs: &[Vec<u8>], accept: &mut impl Iterator<Item = bool>) -> Vec<EventWitness> {
        let mut out = vec![];
        for raw in &txs[1..] {
            let Some(tx) = parse_tx(raw) else { continue };
            let (_, items) = carrier_pool_envelopes(&tx);
            let txid = compute_txid(raw).unwrap();
            for (vin, env) in items {
                if env[0] == 0x6c && vin == 0 {
                    let Some(sh) = parse_shield(&env) else { continue };
                    let keys: Vec<[u8; 32]> = (1..=sh.n_in).filter_map(|k| tx.inputs.get(k)).map(|(t, v, _)| outpoint_key(t, *v)).collect();
                    let inputs: Vec<InputWitness> = keys.iter().map(|k| self.input(k)).collect();
                    let ok = accept.next().expect("a decision per envelope");
                    if ok {
                        let mut backed = true;
                        for (k, iw) in keys.iter().zip(&inputs) {
                            match iw {
                                InputWitness::Voa { consumed: Consumed::Fresh(_), .. } => self.consumed.push(*k),
                                _ => backed = false,
                            }
                        }
                        if !backed && !self.latched.contains(&sh.asset) {
                            self.latched.push(sh.asset);
                        }
                    }
                    out.push(EventWitness::Shield { inputs });
                } else if env[0] == 0x6d {
                    let Some(sp) = parse_spend(&env) else { continue };
                    let nfs = Self::acc(&self.nfs);
                    let nullifiers = sp.nullifiers.iter().map(|nf| match imt_member(&nfs, nf) {
                        Some((next, index, path)) => NfWitness::Spent { next, index, path },
                        None => NfWitness::Fresh(imt_absent_insert(&nfs, nf)),
                    }).collect::<Vec<_>>();
                    // A Fresh witness for a second nullifier must be against the set after the first insert.
                    let nullifiers = if sp.nullifiers.len() > 1 {
                        let mut a = imt_copy(&nfs);
                        sp.nullifiers.iter().zip(nullifiers).map(|(nf, w)| match w {
                            NfWitness::Fresh(_) => { let i = imt_absent_insert(&a, nf); a.insert(nf); NfWitness::Fresh(i) }
                            s => s,
                        }).collect()
                    } else { nullifiers };
                    let ok = accept.next().expect("a decision per envelope");
                    let exit = sp.exit.as_ref().map(|x| {
                        let bd = btc_pool_zk_core::boundary::parse(&x.boundary).unwrap();
                        let e = VoaEntry { outpoint: outpoint_key(&txid, x.vout), asset: sp.asset, commitment_hash: commitment_hash_compressed(&bd.c_secp).unwrap() };
                        let latched = self.latched.contains(&sp.asset);
                        let set = if latched { &mut self.exits } else { &mut self.voa };
                        let fw = set.fold_witness(&e);
                        if ok {
                            set.record(&e);
                            self.notes.insert(e.outpoint, (sp.asset, bd.c_secp));
                        }
                        ExitInsert(fw)
                    });
                    if ok {
                        self.nfs.extend(sp.nullifiers.iter().copied());
                    }
                    out.push(EventWitness::Spend { nullifiers, exit });
                }
            }
        }
        out
    }
    pub fn steps(&mut self, w: &World, from: u32, to: u32, accept: &[bool]) -> Vec<Step> {
        let mut it = accept.iter().copied();
        let mut steps = vec![];
        for h in from..=to {
            let txs = w.body[&h].clone();
            let witnesses = self.block_witnesses(&txs, &mut it);
            steps.push(Step::Block(ScanBlock { height: h, txs, witnesses }));
        }
        assert!(it.next().is_none(), "unused decisions");
        steps
    }
}

pub fn genesis() -> ScanState {
    ScanState::genesis(START, provenance_voa::consumed_root(&ImtAccumulator::new()), 1, None)
}
pub fn accepted(r: &Report) -> Vec<bool> {
    r.decisions.iter().map(|d| d.outcome == Outcome::Accepted).collect()
}
pub fn refused(state: &ScanState, w: &World, steps: &[Step]) -> ScanError {
    let mut s = state.clone();
    let before = s.digest();
    let e = apply(&mut s, &ctx(w), steps).expect_err("must be refused");
    assert_eq!(s.digest(), before, "a refused batch leaves the state unchanged");
    e
}
pub fn invalid_with(e: ScanError, want: &str) {
    match e {
        ScanError::Invalid(m) => assert!(m.contains(want), "expected `{want}`, got `{m}`"),
        other => panic!("expected Invalid({want}), got {other:?}"),
    }
}

pub const MAIN: [&str; 6] = ["S1", "X1", "S2", "X2", "T", "S3"];

/// The whole main history: checkpoints, then every block from START, with T's checkpoint after X2's block.
pub fn main_history(w: &World, p: &mut Prover) -> Vec<Step> {
    let mut steps = p.long_history();
    steps.extend(p.steps(w, START, h_of("T"), &[true, true, true, true]));
    steps.push(p.checkpoint_t(w));
    steps.extend(p.steps(w, h_of("S3"), h_of("S3"), &[true]));
    steps
}

pub fn carrier(env0: &[u8], others: &[([u8; 32], u32, Option<Vec<u8>>)], outs: &[(u64, Vec<u8>)]) -> Vec<u8> {
    let script = |p: &[u8]| {
        let mut s = vec![0x20];
        s.extend_from_slice(&[1u8; 32]);
        s.extend_from_slice(&[0xac, 0x00, 0x63, 0x05]);
        s.extend_from_slice(b"TACIT");
        s.extend_from_slice(&[0x01, 0x01]);
        for c in p.chunks(520) {
            s.push(0x4d);
            s.extend_from_slice(&(c.len() as u16).to_le_bytes());
            s.extend_from_slice(c);
        }
        s.push(0x68);
        s
    };
    let vi = |n: usize| -> Vec<u8> { if n < 0xfd { vec![n as u8] } else { let mut v = vec![0xfd]; v.extend_from_slice(&(n as u16).to_le_bytes()); v } };
    let wit = |e: &Option<Vec<u8>>| -> Vec<u8> {
        match e {
            Some(p) => { let s = script(p); let mut w = vec![3, 0x40]; w.extend_from_slice(&[2u8; 64]); w.extend(vi(s.len())); w.extend(s); w.push(0x21); w.extend_from_slice(&[0xc0; 33]); w }
            None => { let mut w = vec![1, 0x40]; w.extend_from_slice(&[3u8; 64]); w }
        }
    };
    let mut ins: Vec<([u8; 32], u32, Option<Vec<u8>>)> = vec![([0x77; 32], 0, Some(env0.to_vec()))];
    ins.extend(others.iter().cloned());
    let mut t = vec![2, 0, 0, 0, 0, 1];
    t.extend(vi(ins.len()));
    for (txid, v, _) in &ins {
        t.extend_from_slice(txid);
        t.extend_from_slice(&v.to_le_bytes());
        t.extend_from_slice(&[0, 0xfd, 0xff, 0xff, 0xff]);
    }
    t.extend(vi(outs.len()));
    for (v, s) in outs {
        t.extend_from_slice(&v.to_le_bytes());
        t.extend(vi(s.len()));
        t.extend_from_slice(s);
    }
    for (_, _, e) in &ins {
        t.extend(wit(e));
    }
    t.extend_from_slice(&[0; 4]);
    t
}

/// X1's spend with its proof removed (proof_len 0), and X1's outputs.
pub fn proofless_x1() -> (Vec<u8>, Vec<(u64, Vec<u8>)>) {
    let env = input_envelope(&parse_tx(&tx_of("X1")).unwrap(), 0).unwrap();
    let sp = parse_spend(&env).unwrap();
    let mut proofless = env[..env.len() - 2 - sp.proof.len()].to_vec();
    proofless.extend_from_slice(&[0, 0]);
    (proofless, parse_tx(&tx_of("X1")).unwrap().outputs)
}
pub fn agg_env(wrap: u8, n: u8, proof_len: usize) -> Vec<u8> {
    let mut e = vec![0x6e, wrap, n];
    e.extend_from_slice(&(proof_len as u16).to_le_bytes());
    e.extend(std::iter::repeat(0xab).take(proof_len));
    e
}
/// S1, then at X1's height a carrier of the proofless X1 spend with `aggs` on vin 1.., then the real X1 one block later.
pub fn covered_world(aggs: &[Vec<u8>]) -> World {
    let (proofless, outs) = proofless_x1();
    let others: Vec<([u8; 32], u32, Option<Vec<u8>>)> = aggs.iter().enumerate().map(|(i, a)| ([0x78 + i as u8; 32], 0, Some(a.clone()))).collect();
    let covered = carrier(&proofless, &others, &outs);
    world(&[(h_of("S1"), vec![tx_of("S1")]), (h_of("X1"), vec![covered]), (h_of("X1") + 1, vec![tx_of("X1")])])
}
