//! A2: the pool scan over complete, authenticated blocks. Real data: the A1 fixture and parity fixture (real Halo2-KZG
//! proofs, boundaries, kernels) on the authentic VOA long history. The prover's witnesses are built from public data
//! by `Prover`, which follows the canonical replay's recorded decisions to know which inserts land; the scan must
//! reach exactly those decisions from the blocks alone.

#[path = "../../provenance-voa/tests/common/mod.rs"]
mod common;

use btc_pool_fold::envelope::{input_envelope, parse_shield, parse_spend, parse_tx};
use btc_pool_fold::fold::ANCHOR_WINDOW;
use btc_pool_fold::{ConfirmedBlocks, ImtInsert, PoolVerifier};
use btc_pool_scan::*;
use common::{block, mine, roots_of, witness_in, Block, Chain};
use cxfer_core::bitcoin::{compute_merkle_root, compute_txid, double_sha256};
use cxfer_core::{commitment_hash_compressed, imt_leaf, outpoint_key, ImtAccumulator};
use provenance_voa::{merkle_path, BaseLeaves, BatchBudget, Checkpoint, ConfirmedRoots, VoaAccumulator, VoaEntry, VoaFoldWitness};
use serde_json::Value;
use std::collections::HashMap;
use std::sync::OnceLock;

// ───────────────────────────── fixtures ─────────────────────────────

fn fx() -> &'static Value {
    static F: OnceLock<Value> = OnceLock::new();
    F.get_or_init(|| serde_json::from_str(include_str!("../../fixtures/a1_pool_fold.json")).unwrap())
}
fn px() -> &'static Value {
    static P: OnceLock<Value> = OnceLock::new();
    P.get_or_init(|| serde_json::from_str(include_str!("../../fixtures/a1_parity.json")).unwrap())
}
fn chain() -> &'static Chain {
    static C: OnceLock<Chain> = OnceLock::new();
    C.get_or_init(common::long_history)
}
fn verifier() -> &'static PoolVerifier {
    static V: OnceLock<PoolVerifier> = OnceLock::new();
    V.get_or_init(|| PoolVerifier::from_pinned_artifacts(include_bytes!("../../btc-pool-halo2/artifacts/params-k13.bin"), include_bytes!("../../btc-pool-halo2/artifacts/vk.bin")).unwrap())
}
fn h32(s: &str) -> [u8; 32] {
    hex::decode(s).unwrap().try_into().unwrap()
}
fn h33(s: &str) -> [u8; 33] {
    hex::decode(s).unwrap().try_into().unwrap()
}
fn blk(n: &str) -> &'static Value {
    fx()["blocks"].as_array().unwrap().iter().find(|b| b["name"] == n).unwrap()
}
fn tx_of(n: &str) -> Vec<u8> {
    match px()["carriers"].get(n) {
        Some(c) => hex::decode(c["tx"].as_str().unwrap()).unwrap(),
        None => hex::decode(blk(n)["tx"].as_str().unwrap()).unwrap(),
    }
}
fn h_of(n: &str) -> u32 {
    blk(n)["height"].as_u64().unwrap() as u32
}
fn tac() -> [u8; 32] {
    h32(fx()["asset"].as_str().unwrap())
}
const START: u32 = 900_259;

// ───────────────────────────── blocks and chain ─────────────────────────────

/// A complete block: a coinbase committing to the witnesses of `txs`, then `txs` in order.
fn full_block(txs: &[Vec<u8>], tag: u32) -> ([u8; 32], Vec<Vec<u8>>) {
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

struct World {
    blocks: ConfirmedBlocks,
    roots: ConfirmedRoots,
    base: BaseLeaves,
    /// height → the block's transactions, coinbase first
    body: HashMap<u32, Vec<Vec<u8>>>,
    /// the T block, kept in the shape provenance witnesses expect
    t_block: Option<Block>,
    last: u32,
}

/// The long history, then one block per height from START to the last listed height; a listed height holds its
/// transactions, any other an unrelated (non-pool) transaction.
fn world(list: &[(u32, Vec<Vec<u8>>)]) -> World {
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
    World { blocks, roots, base, body, t_block, last }
}
fn named(list: &[(&str, u32)]) -> World {
    world(&list.iter().map(|(n, h)| (*h, vec![tx_of(n)])).collect::<Vec<_>>())
}
fn ctx<'a>(w: &'a World) -> Context<'a> {
    Context { blocks: &w.blocks, verifier: verifier(), checkpoint_asset: tac(), base: &w.base, roots: &w.roots, budget: BatchBudget::default() }
}

// ───────────────────────────── the prover (witnesses from public data) ─────────────────────────────

fn imt_absent_insert(acc: &ImtAccumulator, key: &[u8; 32]) -> ImtInsert {
    let (li, lv, ln) = acc.non_membership_low(key).expect("absent");
    let leaves: Vec<[u8; 32]> = acc.links().iter().map(|(a, b)| imt_leaf(a, b)).collect();
    let mut interm = leaves.clone();
    interm[li] = imt_leaf(&lv, key);
    ImtInsert { low_value: lv, low_next: ln, low_index: li as u64, low_path: merkle_path(&leaves, li as u64), new_path: merkle_path(&interm, leaves.len() as u64) }
}
fn imt_member(acc: &ImtAccumulator, key: &[u8; 32]) -> Option<([u8; 32], u64, Vec<[u8; 32]>)> {
    let links = acc.links();
    let i = links.iter().position(|(v, _)| v == key)?;
    let leaves: Vec<[u8; 32]> = links.iter().map(|(a, b)| imt_leaf(a, b)).collect();
    Some((links[i].1, i as u64, merkle_path(&leaves, i as u64)))
}
fn imt_copy(a: &ImtAccumulator) -> ImtAccumulator {
    let mut c = ImtAccumulator::new();
    for (v, _) in &a.links()[1..] {
        c.insert(v);
    }
    c
}

#[derive(Clone)]
struct Prover {
    voa: VoaAccumulator,
    exits: VoaAccumulator,
    notes: HashMap<[u8; 32], ([u8; 32], [u8; 33])>, // outpoint key → (asset, commitment), every VOA / unbacked-exit note
    latched: Vec<[u8; 32]>,
    consumed: Vec<[u8; 32]>,
    nfs: Vec<[u8; 32]>,
}
impl Prover {
    fn new() -> Self {
        Prover { voa: VoaAccumulator::new(), exits: VoaAccumulator::new(), notes: HashMap::new(), latched: vec![], consumed: vec![], nfs: vec![] }
    }
    fn acc(keys: &[[u8; 32]]) -> ImtAccumulator {
        let mut a = ImtAccumulator::new();
        for k in keys {
            a.insert(k);
        }
        a
    }
    fn record_voa(&mut self, op: [u8; 32], asset: [u8; 32], c: [u8; 33]) -> VoaFoldWitness {
        let e = VoaEntry { outpoint: op, asset, commitment_hash: commitment_hash_compressed(&c).unwrap() };
        let w = self.voa.fold_witness(&e);
        self.voa.record(&e);
        self.notes.insert(op, (asset, c));
        w
    }
    fn absence(acc: &VoaAccumulator, key: &[u8; 32]) -> Absence {
        let probe = VoaEntry { outpoint: *key, asset: [0; 32], commitment_hash: [0; 32] };
        match acc.fold_witness(&probe) {
            VoaFoldWitness::Insert { low_key, low_next, low_value, low_index, low_path, .. } => Absence { low_key, low_next, low_value, low_index, low_path },
            _ => panic!("present"),
        }
    }
    fn member(acc: &VoaAccumulator, key: &[u8; 32], asset: [u8; 32], c: [u8; 33]) -> Option<Member> {
        let e = VoaEntry { outpoint: *key, asset, commitment_hash: commitment_hash_compressed(&c).unwrap() };
        match acc.fold_witness(&e) {
            VoaFoldWitness::Present { next, index, path } => Some(Member { asset, commitment: c, next, index, path }),
            _ => None,
        }
    }
    fn in_set(acc: &VoaAccumulator, key: &[u8; 32]) -> bool {
        !matches!(acc.fold_witness(&VoaEntry { outpoint: *key, asset: [0; 32], commitment_hash: [0; 32] }), VoaFoldWitness::Insert { .. })
    }
    /// The checkpoints of the long history (1..=256 from C_0, 257..=258 anchored at 256).
    fn long_history(&mut self) -> Vec<Step> {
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
    fn checkpoint_t(&mut self, w: &World) -> Step {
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
    fn input(&self, key: &[u8; 32]) -> InputWitness {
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
    fn block_witnesses(&mut self, txs: &[Vec<u8>], accept: &mut impl Iterator<Item = bool>) -> Vec<EventWitness> {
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
    fn steps(&mut self, w: &World, from: u32, to: u32, accept: &[bool]) -> Vec<Step> {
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

fn genesis() -> ScanState {
    ScanState::genesis(START, provenance_voa::consumed_root(&ImtAccumulator::new()), 1, None)
}
fn accepted(r: &Report) -> Vec<bool> {
    r.decisions.iter().map(|d| d.outcome == Outcome::Accepted).collect()
}
fn refused(state: &ScanState, w: &World, steps: &[Step]) -> ScanError {
    let mut s = state.clone();
    let before = s.digest();
    let e = apply(&mut s, &ctx(w), steps).expect_err("must be refused");
    assert_eq!(s.digest(), before, "a refused batch leaves the state unchanged");
    e
}
fn invalid_with(e: ScanError, want: &str) {
    match e {
        ScanError::Invalid(m) => assert!(m.contains(want), "expected `{want}`, got `{m}`"),
        other => panic!("expected Invalid({want}), got {other:?}"),
    }
}

const MAIN: [&str; 6] = ["S1", "X1", "S2", "X2", "T", "S3"];

/// The whole main history: checkpoints, then every block from START, with T's checkpoint after X2's block.
fn main_history(w: &World, p: &mut Prover) -> Vec<Step> {
    let mut steps = p.long_history();
    steps.extend(p.steps(w, START, h_of("T"), &[true, true, true, true]));
    steps.push(p.checkpoint_t(w));
    steps.extend(p.steps(w, h_of("S3"), h_of("S3"), &[true]));
    steps
}

// ───────────────────────────── the real history ─────────────────────────────

#[test]
fn the_whole_history_from_complete_blocks() {
    let w = named(&MAIN.map(|n| (n, h_of(n))));
    let mut p = Prover::new();
    let steps = main_history(&w, &mut p);
    let mut s = genesis();
    let r = apply(&mut s, &ctx(&w), &steps).expect("the real history scans");
    assert_eq!(r.blocks, 6);
    assert_eq!(accepted(&r), vec![true; 5], "S1, X1, S2, X2, S3: every decision the canonical replay made");
    assert!(r.decisions.iter().filter(|d| d.opcode == 0x6c).all(|d| d.backed == Some(true)));
    assert_eq!((r.credited_exits, r.unbacked_exits), (2, 0));
    assert_eq!(hex::encode(s.tree.root), blk("S3")["rootAfter"].as_str().unwrap(), "note-tree root == the replay's");
    assert_eq!(s.voa, p.voa.state());
    assert_eq!(s.consumed_root, provenance_voa::consumed_root(&Prover::acc(&p.consumed)));
    assert!(s.latched.is_empty());
    assert_eq!(s.next_height, h_of("S3") + 1);
}

// ───────────────────────────── completeness ─────────────────────────────

#[test]
fn an_envelope_cannot_be_left_out_or_a_refused_one_put_in_its_place() {
    // X1alt spends alice's note again; the replay refused it. In complete blocks after X1 it is refused here too, with
    // the nullifier's membership as the forced witness.
    let mut list: Vec<(&str, u32)> = MAIN.map(|n| (n, h_of(n))).to_vec();
    list.push(("X1alt", blk("X1alt")["height"].as_u64().unwrap() as u32));
    let w = named(&list);
    let mut p = Prover::new();
    let mut steps = main_history(&w, &mut p);
    steps.extend(p.steps(&w, h_of("S3") + 1, w.last, &[false]));
    let mut s = genesis();
    let r = apply(&mut s, &ctx(&w), &steps).unwrap();
    let last = r.decisions.last().unwrap();
    assert_eq!(last.outcome, Outcome::Rejected("nullifier already spent"));
    assert_eq!(r.credited_exits, 2, "X1alt's exit is not credited");
    // The prover cannot claim the nullifier is fresh instead.
    let mut p2 = Prover::new();
    let mut steps2 = main_history(&w, &mut p2);
    let mut lie = p2.clone();
    lie.nfs.clear();
    steps2.extend(lie.steps(&w, h_of("S3") + 1, w.last, &[true]));
    let mut s = genesis();
    let e = apply(&mut s, &ctx(&w), &steps2).expect_err("a fresh witness for a spent nullifier");
    invalid_with(e, "insert witness invalid");
    // Leaving X1 out of its block: the block is incomplete, whatever else the batch holds.
    let w = named(&MAIN.map(|n| (n, h_of(n))));
    let mut p = Prover::new();
    let mut steps = p.long_history();
    steps.extend(p.steps(&w, START, START, &[true]));
    let x1h = h_of("X1");
    let mut b = w.body[&x1h].clone();
    b.remove(1);
    steps.push(Step::Block(ScanBlock { height: x1h, txs: b, witnesses: vec![] }));
    invalid_with(refused(&genesis(), &w, &steps), "not the complete block");
    // Skipping X1's block: blocks are contiguous.
    let mut p = Prover::new();
    let mut steps = p.long_history();
    steps.extend(p.steps(&w, START, START, &[true]));
    steps.extend(p.steps(&w, h_of("S2"), h_of("S2"), &[true]));
    invalid_with(refused(&genesis(), &w, &steps), "not the next height");
}

#[test]
fn incomplete_or_altered_blocks_are_refused() {
    let w = named(&[("S1", START)]);
    let base = |f: &dyn Fn(&mut Vec<Vec<u8>>)| {
        let mut p = Prover::new();
        let mut steps = p.long_history();
        let mut sb = p.steps(&w, START, START, &[true]);
        if let Step::Block(b) = &mut sb[0] {
            f(&mut b.txs);
        }
        steps.extend(sb);
        refused(&genesis(), &w, &steps)
    };
    invalid_with(base(&|t| t.push(common::build_reveal_tx(&[0x22], &[5; 32], 1))), "not the complete block");
    invalid_with(base(&|t| t.swap(0, 1)), "not the complete block");
    // The carrier's witness changed (the txid ignores it): the coinbase's BIP141 commitment no longer matches.
    invalid_with(base(&|t| { let n = t[1].len(); t[1][n - 60] ^= 1; }), "witness commitment mismatch");
    // A block above the header chain's tip.
    let mut p = Prover::new();
    let mut steps = p.long_history();
    steps.extend(p.steps(&w, START, START, &[true]));
    steps.push(Step::Block(ScanBlock { height: START + 1, txs: w.body[&START].clone(), witnesses: vec![] }));
    invalid_with(refused(&genesis(), &w, &steps), "outside the header chain");
    // One witness too many or too few.
    let mut p = Prover::new();
    let mut steps = p.long_history();
    let mut sb = p.steps(&w, START, START, &[true]);
    if let Step::Block(b) = &mut sb[0] {
        let extra = b.witnesses[0].clone();
        b.witnesses.push(extra);
    }
    steps.extend(sb);
    invalid_with(refused(&genesis(), &w, &steps), "more witnesses than envelopes");
    let mut p = Prover::new();
    let mut steps = p.long_history();
    let mut sb = p.steps(&w, START, START, &[true]);
    if let Step::Block(b) = &mut sb[0] {
        b.witnesses.clear();
    }
    steps.extend(sb);
    invalid_with(refused(&genesis(), &w, &steps), "a shield witness expected");
}

// ───────────────────────────── backing ─────────────────────────────

#[test]
fn a_prover_cannot_forge_a_backing_failure() {
    let w = named(&[("S1", START)]);
    let mut p = Prover::new();
    let _ = p.long_history();
    let key = {
        let tx = parse_tx(&tx_of("S1")).unwrap();
        outpoint_key(&tx.inputs[1].0, tx.inputs[1].1)
    };
    let (asset, c) = p.notes[&key];
    let honest = p.input(&key);
    let InputWitness::Voa { member, .. } = honest.clone() else { panic!() };
    // Absent from the VOA (to make the shield undecidable or the input unbacked): the absence does not verify.
    let lies = vec![
        ("unknown", InputWitness::Unknown { voa_absent: fake_absence(&key), exits_absent: Prover::absence(&p.exits, &key) }),
        ("consumed", InputWitness::Voa { member: member.clone(), consumed: Consumed::Yes { next: [0; 32], index: 1, path: vec![[0; 32]; 32] } }),
        ("an unbacked exit", InputWitness::UnbackedExit { voa_absent: fake_absence(&key), member: Member { asset, commitment: c, next: [0; 32], index: 1, path: vec![[0; 32]; 32] } }),
        ("another asset", InputWitness::Voa { member: Member { asset: [0xbb; 32], ..member.clone() }, consumed: Consumed::Fresh(imt_absent_insert(&ImtAccumulator::new(), &key)) }),
    ];
    for (what, lie) in lies {
        let mut steps: Vec<Step> = Prover::new().long_history();
        steps.push(Step::Block(ScanBlock { height: START, txs: w.body[&START].clone(), witnesses: vec![EventWitness::Shield { inputs: vec![lie] }] }));
        let e = refused(&genesis(), &w, &steps);
        assert!(matches!(e, ScanError::Invalid(_)), "{what}: {e:?}");
    }
    // The honest witness decides it: accepted and backed.
    let mut steps: Vec<Step> = Prover::new().long_history();
    steps.push(Step::Block(ScanBlock { height: START, txs: w.body[&START].clone(), witnesses: vec![EventWitness::Shield { inputs: vec![honest] }] }));
    let mut s = genesis();
    let r = apply(&mut s, &ctx(&w), &steps).unwrap();
    assert_eq!(r.decisions[0].backed, Some(true));
    assert!(s.latched.is_empty());
}
/// An absence of the note from a VOA that lacks it (every long-history entry but the last): valid for that VOA, not
/// for the real one.
fn fake_absence(key: &[u8; 32]) -> Absence {
    let mut v = VoaAccumulator::new();
    let ch = chain();
    for k in 1..=257 {
        v.record(&ch.entry(k));
    }
    Prover::absence(&v, key)
}

#[test]
fn a_fast_lane_consumed_input_latches_its_asset_and_exits_stop_being_credited() {
    // The fast lane retired S1's input before the shield (its Bitcoin output stayed spendable). The pool accepted the
    // shield (its validator does not see Ethereum): an accepted, authenticated, unbacked input. TAC latches.
    let w = named(&[("S1", h_of("S1")), ("X1", h_of("X1")), ("S2", h_of("S2"))]);
    let key = {
        let tx = parse_tx(&tx_of("S1")).unwrap();
        outpoint_key(&tx.inputs[1].0, tx.inputs[1].1)
    };
    let mut p = Prover::new();
    p.consumed.push(key);
    let mut s = ScanState::genesis(START, provenance_voa::consumed_root(&Prover::acc(&p.consumed)), 2, None);
    let mut steps = p.long_history();
    steps.extend(p.steps(&w, START, h_of("S2"), &[true, true, true]));
    let r = apply(&mut s, &ctx(&w), &steps).unwrap();
    assert_eq!(accepted(&r), vec![true, true, true], "protocol acceptance is unchanged");
    assert_eq!(r.decisions[0].backed, Some(false));
    assert_eq!(s.latched, vec![tac()]);
    assert_eq!((r.credited_exits, r.unbacked_exits), (0, 1), "X1's exit is recorded, never credited");
    // S2 reshields that exit: accepted (the pool knows its exits), from the unbacked set, nothing consumed.
    assert_eq!(r.decisions[2].backed, Some(false));
    let x1 = compute_txid(&tx_of("X1")).unwrap();
    assert!(!Prover::in_set(&p.voa, &outpoint_key(&x1, 1)) && Prover::in_set(&p.exits, &outpoint_key(&x1, 1)));
    assert_eq!(s.voa, p.voa.state());
    // The latch is committed and sticky: a resumed state without it is refused.
    let d = s.digest();
    let mut cleared = s.clone();
    cleared.latched.clear();
    assert!(cleared.resume(&d).is_err());
}

#[test]
fn the_successor_rule_refuses_ineligible_inputs_from_its_activation_height() {
    // Same blocks as the latch test: S1's input was retired on the fast lane, X1 exits S1's note, S2 reshields X1's exit.
    let w = named(&[("S1", h_of("S1")), ("X1", h_of("X1")), ("S2", h_of("S2"))]);
    let key = {
        let tx = parse_tx(&tx_of("S1")).unwrap();
        outpoint_key(&tx.inputs[1].0, tx.inputs[1].1)
    };
    let run = |activation: Option<u32>, expect: &[bool]| {
        let mut p = Prover::new();
        p.consumed.push(key);
        let mut s = ScanState::genesis(START, provenance_voa::consumed_root(&Prover::acc(&p.consumed)), 2, activation);
        let mut steps = p.long_history();
        steps.extend(p.steps(&w, START, h_of("S2"), expect));
        let r = apply(&mut s, &ctx(&w), &steps).unwrap();
        assert_eq!(s.voa, p.voa.state());
        (s, r)
    };
    const INELIGIBLE: Outcome = Outcome::Rejected("input is not reflection-eligible (successor rule)");

    // Historical semantics are preserved below the activation height: all three accepted, TAC latched.
    let (s, r) = run(Some(h_of("S2") + 1), &[true, true, true]);
    assert_eq!(accepted(&r), vec![true, true, true]);
    assert_eq!(s.latched, vec![tac()]);
    let (s_none, _) = run(None, &[true, true, true]);
    assert_eq!((s_none.tree.clone(), s_none.latched.clone(), s_none.consumed_root), (s.tree.clone(), s.latched.clone(), s.consumed_root));

    // Activation at S2: S1 and X1 keep their historical outcome; S2's input is an unbacked exit, refused.
    let (s, r) = run(Some(h_of("S2")), &[true, true, false]);
    assert_eq!(r.decisions[2].outcome, INELIGIBLE);
    assert_eq!(r.decisions[2].backed, None);
    assert_eq!(s.latched, vec![tac()], "the pre-activation latch is sticky");

    // Activation at S1: the fast-lane-consumed note is refused through the shared consumed set. Nothing is appended, so
    // X1's proof (anchored at a root with S1's notes) fails and S2's input is unknown, refused too. No latch trips.
    let (s, r) = run(Some(h_of("S1")), &[false, false, false]);
    assert_eq!(r.decisions[0].outcome, INELIGIBLE);
    assert_eq!(r.decisions[2].outcome, INELIGIBLE);
    assert!(s.latched.is_empty(), "under the successor rule a shield can never trip a latch");
    assert_eq!(s.tree.size, 0);
    assert_eq!(s.consumed_slots, 2, "a refused shield consumes nothing");
}

#[test]
fn a_fresh_witness_cannot_hide_a_fast_lane_consume() {
    // Under the successor rule the consumed set decides eligibility, so the prover would like to present a consumed
    // note as fresh. Take the honest batch (S1's input consumed) and swap in the fresh insert that would be valid if the
    // fast lane had not consumed it: it does not verify against the shared root, and the batch aborts.
    let w = named(&[("S1", h_of("S1"))]);
    let tx = parse_tx(&tx_of("S1")).unwrap();
    let key = outpoint_key(&tx.inputs[1].0, tx.inputs[1].1);
    let mut honest = Prover::new();
    honest.consumed.push(key);
    let mut steps = honest.long_history();
    steps.extend(honest.steps(&w, START, START, &[false]));
    let mut unaware = Prover::new();
    let _ = unaware.long_history();
    let forged = unaware.steps(&w, START, START, &[true]);
    let (Some(Step::Block(f)), Some(Step::Block(h))) = (forged.into_iter().last(), steps.last_mut()) else { panic!() };
    assert!(matches!(&f.witnesses[0], EventWitness::Shield { inputs } if matches!(&inputs[0], InputWitness::Voa { consumed: Consumed::Fresh(_), .. })));
    h.witnesses = f.witnesses;
    let s = ScanState::genesis(START, provenance_voa::consumed_root(&Prover::acc(&[key])), 2, Some(START));
    // The honest batch is accepted as a refusal; the forged one aborts.
    let mut ok = s.clone();
    let mut honest_steps = Prover::new();
    honest_steps.consumed.push(key);
    let mut hs = honest_steps.long_history();
    hs.extend(honest_steps.steps(&w, START, START, &[false]));
    let r = apply(&mut ok, &ctx(&w), &hs).unwrap();
    assert_eq!(r.decisions[0].outcome, Outcome::Rejected("input is not reflection-eligible (successor rule)"));
    match refused(&s, &w, &steps) {
        ScanError::Invalid(m) => assert!(m.contains("insert witness invalid"), "{m}"),
        e => panic!("{e:?}"),
    }
}

#[test]
fn the_activation_height_is_committed() {
    let a = ScanState::genesis(START, provenance_voa::consumed_root(&ImtAccumulator::new()), 1, Some(START + 10));
    for other in [None, Some(START + 9), Some(START + 11)] {
        let mut b = a.clone();
        b.activation = other;
        assert_ne!(b.digest(), a.digest());
        assert!(b.resume(&a.digest()).is_err(), "a batch cannot resume under another rule");
    }
    let mut none = a.clone();
    none.activation = None;
    let mut zero = a.clone();
    zero.activation = Some(0);
    assert_ne!(none.digest(), zero.digest(), "absent and height 0 are distinct");
}

#[test]
fn latches_are_per_asset() {
    // The fast lane retired T's output before S3 shielded it: TAC latches at S3 (its earlier exits stay credited). Asset
    // B's shield and exit, later, are backed and credited: one asset's failure does not touch another's.
    let (hsb, hxb) = (px()["heights"]["SB"].as_u64().unwrap() as u32, px()["heights"]["XB"].as_u64().unwrap() as u32);
    let mut list: Vec<(&str, u32)> = MAIN.map(|n| (n, h_of(n))).to_vec();
    list.push(("SB", hsb));
    list.push(("XB", hxb));
    let w = named(&list);
    let t_out = outpoint_key(&compute_txid(&tx_of("T")).unwrap(), 0);
    let mut p = Prover::new();
    p.consumed.push(t_out);
    let mut s = ScanState::genesis(START, provenance_voa::consumed_root(&Prover::acc(&p.consumed)), 2, None);
    // B's note is a reflection-tracked note (the scan hook, doc §6.2).
    let ob = outpoint_key(&h32(px()["ob"]["txid"].as_str().unwrap()), 0);
    let b_asset = h32(px()["assetB"].as_str().unwrap());
    let c = h33(px()["ob"]["commitment"].as_str().unwrap());
    let fw = p.record_voa(ob, b_asset, c);
    provenance_voa::fold_scan(&mut s.voa, &VoaEntry { outpoint: ob, asset: b_asset, commitment_hash: commitment_hash_compressed(&c).unwrap() }, 0, &fw).unwrap();
    let mut steps = main_history(&w, &mut p);
    steps.extend(p.steps(&w, h_of("S3") + 1, hxb, &[true, true]));
    let r = apply(&mut s, &ctx(&w), &steps).unwrap();
    assert_eq!(accepted(&r), vec![true; 7]);
    let s3 = r.decisions.iter().find(|d| d.height == h_of("S3")).unwrap();
    assert_eq!(s3.backed, Some(false), "S3's input was consumed on the fast lane");
    assert_eq!(s.latched, vec![tac()]);
    let sb = r.decisions.iter().find(|d| d.height == hsb).unwrap();
    assert_eq!(sb.backed, Some(true));
    assert_eq!((r.credited_exits, r.unbacked_exits), (3, 0), "E1 and E2 (before the latch) and B's exit");
    let xb = compute_txid(&tx_of("XB")).unwrap();
    assert!(Prover::in_set(&p.voa, &outpoint_key(&xb, 0)), "B's exit is credited");
    assert_eq!(s.voa, p.voa.state());
}

#[test]
fn an_unknown_input_halts_unless_the_shield_is_refused_anyway() {
    // No checkpoints: S1's input is outside the reflection's knowledge.
    let w = named(&[("S1", START)]);
    let mut p = Prover::new();
    let steps = p.steps(&w, START, START, &[true]);
    match refused(&genesis(), &w, &steps) {
        ScanError::Halt { height, reason, .. } => {
            assert_eq!(height, START);
            assert!(reason.contains("undecidable"));
        }
        e => panic!("{e:?}"),
    }
    // Under the successor rule the same shield is refused (no leaves), not undecidable.
    let mut s = genesis();
    s.activation = Some(START);
    let r = apply(&mut s, &ctx(&w), &Prover::new().steps(&w, START, START, &[false])).unwrap();
    assert_eq!(r.decisions[0].outcome, Outcome::Rejected("input is not reflection-eligible (successor rule)"));
    assert_eq!(s.tree.size, 0);
    // A proof that does not verify decides it: refused, whatever the input.
    let mut bad = tx_of("S1");
    let sh = parse_shield(&input_envelope(&parse_tx(&bad).unwrap(), 0).unwrap()).unwrap();
    let o = bad.windows(8).position(|x| x == &sh.proof[900..908]).unwrap();
    bad[o] ^= 1;
    let w = world(&[(START, vec![bad])]);
    let mut p = Prover::new();
    let steps = p.steps(&w, START, START, &[false]);
    let mut s = genesis();
    let r = apply(&mut s, &ctx(&w), &steps).unwrap();
    assert_eq!(r.decisions[0].outcome, Outcome::Rejected("proof does not verify"));
    assert_eq!(s.tree.size, 0);
}

// ───────────────────────────── parity with the canonical replay ─────────────────────────────

#[test]
fn every_parity_world_reaches_the_replays_decisions() {
    for (name, needs_b) in [("bindWant", false), ("wantThenExit", false), ("exitThenWant", false), ("vin0Transparent", false), ("shieldCarrier", false), ("crossAsset", false), ("secondAsset", true)] {
        let wv = &px()["worlds"][name];
        let list: Vec<(String, u32)> = wv["blocks"].as_array().unwrap().iter().map(|b| (b[0].as_str().unwrap().to_string(), b[1].as_u64().unwrap() as u32)).collect();
        let w = world(&list.iter().map(|(n, h)| (*h, vec![tx_of(n)])).collect::<Vec<_>>());
        let want: Vec<bool> = wv["decisions"].as_array().unwrap().iter().map(|d| d["accepted"].as_bool().unwrap()).collect();
        let mut p = Prover::new();
        let mut s = genesis();
        if needs_b {
            let ob = outpoint_key(&h32(px()["ob"]["txid"].as_str().unwrap()), 0);
            let b_asset = h32(px()["assetB"].as_str().unwrap());
            let c = h33(px()["ob"]["commitment"].as_str().unwrap());
            let fw = p.record_voa(ob, b_asset, c);
            provenance_voa::fold_scan(&mut s.voa, &VoaEntry { outpoint: ob, asset: b_asset, commitment_hash: commitment_hash_compressed(&c).unwrap() }, 0, &fw).unwrap();
        }
        let mut steps = p.long_history();
        let t_h = list.iter().find(|(n, _)| n == "T").map(|x| x.1);
        match t_h {
            Some(th) => {
                // the main history's four decisions up to T, then T's checkpoint, then the rest
                steps.extend(p.steps(&w, START, th, &want[..4]));
                steps.push(p.checkpoint_t(&w));
                steps.extend(p.steps(&w, th + 1, w.last, &want[4..]));
            }
            None => steps.extend(p.steps(&w, START, w.last, &want)),
        }
        let r = apply(&mut s, &ctx(&w), &steps).unwrap_or_else(|e| panic!("{name}: {e:?}"));
        assert_eq!(accepted(&r), want, "{name}: decisions differ from the canonical replay");
        assert_eq!(hex::encode(s.tree.root), wv["rootAfter"].as_str().unwrap(), "{name}: note-tree root");
    }
}

// ───────────────────────────── aggregates ─────────────────────────────

/// A carrier like the generators': vin 0 reveals `env0`; each later input may reveal an envelope.
fn carrier(env0: &[u8], others: &[([u8; 32], u32, Option<Vec<u8>>)], outs: &[(u64, Vec<u8>)]) -> Vec<u8> {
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
fn proofless_x1() -> (Vec<u8>, Vec<(u64, Vec<u8>)>) {
    let env = input_envelope(&parse_tx(&tx_of("X1")).unwrap(), 0).unwrap();
    let sp = parse_spend(&env).unwrap();
    let mut proofless = env[..env.len() - 2 - sp.proof.len()].to_vec();
    proofless.extend_from_slice(&[0, 0]);
    (proofless, parse_tx(&tx_of("X1")).unwrap().outputs)
}
fn agg_env(wrap: u8, n: u8, proof_len: usize) -> Vec<u8> {
    let mut e = vec![0x6e, wrap, n];
    e.extend_from_slice(&(proof_len as u16).to_le_bytes());
    e.extend(std::iter::repeat(0xab).take(proof_len));
    e
}
/// S1, then at X1's height a carrier of the proofless X1 spend with `aggs` on vin 1.., then the real X1 one block later.
fn covered_world(aggs: &[Vec<u8>]) -> World {
    let (proofless, outs) = proofless_x1();
    let others: Vec<([u8; 32], u32, Option<Vec<u8>>)> = aggs.iter().enumerate().map(|(i, a)| ([0x78 + i as u8; 32], 0, Some(a.clone()))).collect();
    let covered = carrier(&proofless, &others, &outs);
    world(&[(h_of("S1"), vec![tx_of("S1")]), (h_of("X1"), vec![covered]), (h_of("X1") + 1, vec![tx_of("X1")])])
}
fn covered_run(aggs: &[Vec<u8>], activation: Option<u32>) -> (Result<Report, ScanError>, ScanState, Prover) {
    let w = covered_world(aggs);
    let mut p = Prover::new();
    let mut steps = p.long_history();
    steps.extend(p.steps(&w, START, h_of("X1") + 1, &[true, false, true]));
    let mut s = genesis();
    s.activation = activation;
    let r = apply(&mut s, &ctx(&w), &steps);
    (r, s, p)
}

#[test]
fn aggregate_syntax_is_the_replays() {
    assert_eq!(parse_aggregate(&agg_env(1, 1, 1)).map(|a| (a.wrap, a.n, a.proof.len())), Some((1, 1, 1)));
    assert!(parse_aggregate(&agg_env(2, 255, AGG_PROOF_MAX)).is_some());
    let mut trailing = agg_env(1, 1, 8);
    trailing.push(0);
    let mut short = agg_env(1, 1, 8);
    short.pop();
    for (name, e) in [
        ("zero-length proof", agg_env(1, 1, 0)),
        ("wrap 0", agg_env(0, 1, 8)),
        ("wrap 3", agg_env(3, 1, 8)),
        ("n 0", agg_env(1, 0, 8)),
        ("proof longer than AGG_PROOF_MAX", agg_env(1, 1, AGG_PROOF_MAX + 1)),
        ("trailing byte", trailing),
        ("truncated proof", short),
        ("header only", vec![0x6e, 1, 1, 1]),
        ("another opcode", { let mut e = agg_env(1, 1, 8); e[0] = 0x6d; e }),
    ] {
        assert!(parse_aggregate(&e).is_none(), "{name}");
    }
}

#[test]
fn a_malformed_aggregate_is_refused_and_later_blocks_replay() {
    // The finding: a zero-length aggregate halted the scan; the replay does not read it as an aggregate at all.
    for (name, agg) in [("zero-length proof", agg_env(1, 1, 0)), ("wrap 0", agg_env(0, 1, 8)), ("n 0", agg_env(1, 0, 8)), ("too long", agg_env(1, 1, AGG_PROOF_MAX + 1))] {
        let (r, s, p) = covered_run(&[agg], None);
        let r = r.unwrap_or_else(|e| panic!("{name}: {e:?}"));
        let out: Vec<Outcome> = r.decisions.iter().map(|d| d.outcome.clone()).collect();
        assert_eq!(out, vec![Outcome::Accepted, Outcome::Rejected("proofless spend without an aggregate"), Outcome::Rejected("non-canonical envelope"), Outcome::Accepted], "{name}");
        assert_eq!(r.credited_exits, 1, "{name}: only the real X1's exit");
        assert_eq!(s.next_height, h_of("X1") + 2, "{name}");
        assert_eq!(s.voa, p.voa.state(), "{name}");
    }
}

#[test]
fn carrier_level_aggregate_refusals_need_no_verifier() {
    let n2 = covered_run(&[agg_env(1, 2, 8)], None).0.unwrap();
    assert_eq!(n2.decisions[1].outcome, Outcome::Rejected("aggregate n differs from the proofless spends"));
    assert_eq!(n2.decisions[2].outcome, Outcome::Rejected("aggregate n differs from the proofless spends"));
    let two = covered_run(&[agg_env(1, 1, 8), agg_env(2, 1, 8)], None).0.unwrap();
    assert_eq!(two.decisions[1].outcome, Outcome::Rejected("more than one aggregate in the carrier"));
    assert_eq!((&two.decisions[2].outcome, &two.decisions[3].outcome), (&Outcome::Rejected("more than one aggregate in the carrier"), &Outcome::Rejected("more than one aggregate in the carrier")));
    assert_eq!(two.decisions[4].outcome, Outcome::Accepted);
    // A covered spend anchored outside the window: its publics are not derivable, so the aggregate is refused too.
    let (proofless, outs) = proofless_x1();
    let late = h_of("S1") + ANCHOR_WINDOW + 1;
    let covered = carrier(&proofless, &[([0x78; 32], 0, Some(agg_env(1, 1, 8)))], &outs);
    let w = world(&[(h_of("S1"), vec![tx_of("S1")]), (late, vec![covered])]);
    let mut p = Prover::new();
    let mut steps = p.long_history();
    steps.extend(p.steps(&w, START, late, &[true, false]));
    let r = apply(&mut genesis(), &ctx(&w), &steps).unwrap();
    assert_eq!(r.decisions[1].outcome, Outcome::Rejected("h_anchor outside window"));
    assert_eq!(r.decisions[2].outcome, Outcome::Rejected("a covered spend has no derivable public inputs"));
}

#[test]
fn a_potentially_valid_aggregate_halts_the_historical_scan_atomically() {
    // One canonical aggregate whose n and publics fit: the live pool decides it by verifying the wrapped proof, which
    // this scan cannot do. Nothing of the batch is kept, including the blocks before the carrier.
    let (r, s, _) = covered_run(&[agg_env(1, 1, 260)], None);
    match r {
        Err(ScanError::Halt { height, vin, reason, .. }) => {
            assert_eq!((height, vin), (h_of("X1"), 1));
            assert!(reason.contains("aggregate"), "{reason}");
        }
        other => panic!("{other:?}"),
    }
    assert_eq!(s.digest(), genesis().digest(), "the batch is atomic");
}

#[test]
fn from_the_successor_activation_height_an_unresolved_aggregate_is_refused() {
    // Synchronized rule: from the activation height the successor pool refuses aggregate-covered spends, and so does
    // the scan. Its spend creates no exit, credited or not, and later blocks replay.
    let (r, s, p) = covered_run(&[agg_env(1, 1, 260)], Some(h_of("X1")));
    let r = r.unwrap();
    let out: Vec<Outcome> = r.decisions.iter().map(|d| d.outcome.clone()).collect();
    assert_eq!(out, vec![Outcome::Accepted, Outcome::Rejected(AGG_SUCCESSOR_REFUSAL), Outcome::Rejected(AGG_SUCCESSOR_REFUSAL), Outcome::Accepted]);
    assert_eq!((r.credited_exits, r.unbacked_exits), (1, 0));
    assert_eq!(s.voa, p.voa.state());
    // One block below the activation height the historical rule still applies: the same carrier halts.
    assert!(matches!(covered_run(&[agg_env(1, 1, 260)], Some(h_of("X1") + 1)).0, Err(ScanError::Halt { .. })));
}

#[test]
fn a_proofless_spend_without_an_aggregate_is_refused() {
    let (proofless, outs) = proofless_x1();
    let w = world(&[(h_of("S1"), vec![tx_of("S1")]), (h_of("X1"), vec![carrier(&proofless, &[], &outs)])]);
    let mut p = Prover::new();
    let mut steps = p.long_history();
    steps.extend(p.steps(&w, START, h_of("X1"), &[true, false]));
    let r = apply(&mut genesis(), &ctx(&w), &steps).unwrap();
    assert_eq!(r.decisions[1].outcome, Outcome::Rejected("proofless spend without an aggregate"));
}

// ───────────────────────────── state across batches ─────────────────────────────

#[test]
fn state_substitution_across_batches_is_refused() {
    let w = named(&MAIN.map(|n| (n, h_of(n))));
    let mut p = Prover::new();
    let steps = main_history(&w, &mut p);
    let mut s = genesis();
    apply(&mut s, &ctx(&w), &steps[..4]).unwrap(); // checkpoints, S1, X1
    let mid = s.clone();
    let d = s.digest();
    s.resume(&d).unwrap();
    apply(&mut s, &ctx(&w), &steps[4..]).unwrap();
    let d2 = s.digest();
    type M = (&'static str, fn(&mut ScanState, &ScanState));
    let cases: Vec<M> = vec![
        ("nullifiers rolled back", |x, a| { x.nf_root = a.nf_root; x.nf_slots = a.nf_slots; }),
        ("consumed set rolled back", |x, a| { x.consumed_root = a.consumed_root; x.consumed_slots = a.consumed_slots; }),
        ("VOA rolled back", |x, a| x.voa = a.voa),
        ("position rewound", |x, a| x.next_height = a.next_height),
        ("latch added", |x, _| x.latched = vec![[1; 32]]),
        ("unbacked exits changed", |x, _| x.unbacked_exits.count += 1),
        ("start height", |x, _| x.start_height += 1),
        ("tree size", |x, _| x.tree.size += 1),
    ];
    for (what, f) in cases {
        let mut x = s.clone();
        f(&mut x, &mid);
        assert_ne!(x.digest(), d2, "{what}");
        assert!(x.resume(&d2).is_err(), "{what}");
    }
    // A structurally impossible state is refused before any block is read.
    let mut bad = s.clone();
    bad.latched = vec![[2; 32], [1; 32]];
    invalid_with(refused(&bad, &w, &[]), "latch set not strictly sorted");
}

#[test]
fn the_header_chain_is_the_relay_anchored_one() {
    // A block whose transactions are complete for a different (re-mined) header is not this chain's block.
    let w = named(&[("S1", START)]);
    let other = named(&[("X1", START)]);
    let mut p = Prover::new();
    let mut steps = p.long_history();
    let txs = other.body[&START].clone();
    steps.push(Step::Block(ScanBlock { height: START, txs, witnesses: vec![] }));
    invalid_with(refused(&genesis(), &w, &steps), "not the complete block");
}
