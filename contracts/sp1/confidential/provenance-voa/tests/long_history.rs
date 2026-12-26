//! The authentic long-history validation (docs/STUCK-TAC-VOA.md §8): 258 real conserving transfers from
//! `fixtures/voa_long_history.txt` (each with a real Pedersen commitment, Bulletproofs+ range proof and BIP340
//! kernel signature, from `tests/gen-voa-long-history.mjs`), rebuilt into blocks with BIP141 witness
//! commitments under a proof-of-work header chain. No verification is mocked: every check below runs
//! cxfer-core's own `verify_provenance_leaves`, `verify_etch_anchor` and `verify_header_chain`.

mod common;

use common::*;
use cxfer_core::bitcoin::double_sha256;
use cxfer_core::burn_deposit::{verify_provenance_leaves, ProvenanceBlob};
use provenance_voa::*;
use std::sync::OnceLock;

const HOPS: usize = 258;

fn chain() -> &'static Chain {
    static C: OnceLock<Chain> = OnceLock::new();
    C.get_or_init(long_history)
}

/// The VOA after checkpoint 1 (hops 1..=200 from C_0) and checkpoint 2 (hops 201..=256 from an anchor at hop
/// 200), applied as one batch, with the indexer mirror that built the witnesses.
fn checkpointed() -> &'static (VoaAccumulator, VoaState) {
    static C: OnceLock<(VoaAccumulator, VoaState)> = OnceLock::new();
    C.get_or_init(build_checkpointed)
}

fn build_checkpointed() -> (VoaAccumulator, VoaState) {
    let ch = chain();
    let roots = ch.roots();
    let base = BaseLeaves::from_etch(&ch.asset, &ch.etch_witness(), &roots).expect("C_0");
    let (c, cr) = empty_consumed();
    let mut acc = VoaAccumulator::new();
    let mut st = VoaState::genesis();
    // The indexer plans the batch: checkpoint 1's entries, then checkpoint 2's anchor against the VOA after them.
    let e1: Vec<VoaEntry> = (1..=200).map(|k| ch.entry(k)).collect();
    let w1 = acc.fold_witnesses(&e1);
    let a200 = acc.anchor_witness(&ch.entry(200), &c).unwrap();
    let e2: Vec<VoaEntry> = (201..=256).map(|k| ch.entry(k)).collect();
    let w2 = acc.fold_witnesses(&e2);
    let cp1 = Checkpoint {
        sink_txid: ch.hop(200).block.txid,
        sink_vout: 0,
        prov: ch.witnesses(1, 200),
        anchors: vec![],
    };
    let cp2 = Checkpoint {
        sink_txid: ch.hop(256).block.txid,
        sink_vout: 0,
        prov: ch.witnesses(201, 256),
        anchors: vec![a200],
    };
    // One batch: checkpoint 2 anchors at an entry checkpoint 1 creates, verified against the VOA as checkpoint 1
    // left it. The base leaf (C_0) is offered to both; checkpoint 2 simply has no input that reaches it.
    let n = apply_checkpoints(
        &mut st,
        &ch.asset,
        &base,
        &cr,
        &[cp1, cp2],
        &[w1, w2],
        &BatchBudget::default(),
        &roots,
    )
    .expect("checkpoints 1 and 2");
    assert_eq!(n, 256);
    assert_eq!(st, acc.state(), "witnessed VOA == indexer mirror");
    (acc, st)
}

#[test]
fn fixture_is_the_authentic_chain() {
    let ch = chain();
    assert_eq!(ch.hops.len(), HOPS);
    assert_eq!(ch.headers.len(), HOPS + 1);
    // C_0 verifies from the etch against the header chain; every hop is then verified, with real cryptography,
    // by the checkpoints (1..=256) and the anchored burn (257..=258) below.
    let roots = ch.roots();
    let base = BaseLeaves::from_etch(&ch.asset, &ch.etch_witness(), &roots).expect("C_0 verifies");
    assert_eq!(
        verify_provenance_leaves(
            &ch.asset,
            base.leaves(),
            &ch.hop(1).out_op(),
            &ch.witnesses(1, 1)
        ),
        Ok(ch.hop(1).out_ch())
    );
}

#[test]
fn the_whole_history_is_refused_under_the_existing_bound() {
    let ch = chain();
    let roots = ch.roots();
    let base = BaseLeaves::from_etch(&ch.asset, &ch.etch_witness(), &roots).unwrap();
    let burned = ch.hop(HOPS).out_op();
    // The guest's own door: a provenance blob of 258 transfers does not parse (`ncx > 256`).
    let all = ProvenanceBlob {
        etch_tx: ch.etch.tx.clone(),
        etch_index: 1,
        etch_siblings: vec![ch.etch.coinbase_txid],
        etch_wtxid_siblings: vec![[0u8; 32]],
        etch_coinbase: ch.etch.coinbase.clone(),
        etch_cb_txid_siblings: vec![ch.etch.txid],
        cmints: vec![],
        prov: ch.witnesses(1, HOPS),
        pool_memberships: vec![],
    };
    assert!(
        ProvenanceBlob::parse(&all.serialize()).is_none(),
        "258 transfers exceed the parser's cap"
    );
    // The same blob cut to 256 parses: the cap, not the data, is what refuses.
    let cut = ProvenanceBlob {
        prov: ch.witnesses(1, 256),
        ..all
    };
    assert!(ProvenanceBlob::parse(&cut.serialize()).is_some());
    // And this crate keeps the same bound.
    let (_c, cr) = empty_consumed();
    let st = VoaState::genesis();
    assert!(accept_burn_anchored(
        &ch.asset,
        &base,
        &st.root,
        &cr,
        &[],
        &burned,
        &ch.witnesses(1, HOPS),
        &roots
    )
    .is_err());
}

#[test]
fn checkpoints_then_a_two_transfer_anchored_burn() {
    let ch = chain();
    let (acc, st) = checkpointed();
    let st = *st;
    let (c, cr) = empty_consumed();
    let a256 = acc.anchor_witness(&ch.entry(256), &c).unwrap();
    let (got, entries) = accept_burn_anchored(
        &ch.asset,
        &BaseLeaves::none(),
        &st.root,
        &cr,
        &[a256],
        &ch.hop(HOPS).out_op(),
        &ch.witnesses(257, HOPS),
        &ch.roots(),
    )
    .expect("anchored burn of the 258th transfer's output");
    assert_eq!(got, ch.hop(HOPS).out_ch());
    assert_eq!(entries.entries(), &[ch.entry(257), ch.entry(258)]);
}

#[test]
fn checkpoint_two_needs_checkpoint_one() {
    let ch = chain();
    let roots = ch.roots();
    let (c, cr) = empty_consumed();
    // Hop 200's output is not in an empty VOA, so checkpoint 2 has no root.
    let acc = VoaAccumulator::new();
    assert!(acc.anchor_witness(&ch.entry(200), &c).is_none());
    let cp2 = Checkpoint {
        sink_txid: ch.hop(210).block.txid,
        sink_vout: 0,
        prov: ch.witnesses(201, 210),
        anchors: vec![],
    };
    let mut st = VoaState::genesis();
    let r = apply_checkpoints(
        &mut st,
        &ch.asset,
        &BaseLeaves::none(),
        &cr,
        &[cp2],
        &[vec![]],
        &BatchBudget::default(),
        &roots,
    );
    assert!(r.is_err());
    assert_eq!(st, VoaState::genesis());
}

#[test]
fn replaying_a_checkpoint_changes_nothing() {
    let ch = chain();
    let (acc, st) = checkpointed();
    let mut st = *st;
    let (c, cr) = empty_consumed();
    let before = st;
    let a200 = acc.anchor_witness(&ch.entry(200), &c).unwrap();
    let cp2 = Checkpoint {
        sink_txid: ch.hop(256).block.txid,
        sink_vout: 0,
        prov: ch.witnesses(201, 256),
        anchors: vec![a200],
    };
    let present: Vec<VoaFoldWitness> = (201..=256)
        .map(|k| acc.fold_witness(&ch.entry(k)))
        .collect();
    assert!(present
        .iter()
        .all(|w| matches!(w, VoaFoldWitness::Present { .. })));
    let n = apply_checkpoints(
        &mut st,
        &ch.asset,
        &BaseLeaves::none(),
        &cr,
        &[cp2],
        &[present],
        &BatchBudget::default(),
        &ch.roots(),
    )
    .unwrap();
    assert_eq!(n, 0);
    assert_eq!(st, before);
}

// ───────────────────────────── corruption: each is refused, and nothing folds ─────────────────────────────

/// A burn of hop 258 anchored at hop 256, with the given witnesses, roots and anchor.
fn burn(
    st: &VoaState,
    cr: &[u8; 32],
    anchor: AnchorWitness,
    prov: &[cxfer_core::burn_deposit::ProvenanceWitness],
    roots: &ConfirmedRoots,
) -> Result<[u8; 32], &'static str> {
    accept_burn_anchored(
        &chain().asset,
        &BaseLeaves::none(),
        &st.root,
        cr,
        &[anchor],
        &chain().hop(HOPS).out_op(),
        prov,
        roots,
    )
    .map(|x| x.0)
}

#[test]
fn a_corrupted_intermediate_commitment_is_refused() {
    let ch = chain();
    let (acc, st) = checkpointed();
    let st = *st;
    let (c, cr) = empty_consumed();
    let a = acc.anchor_witness(&ch.entry(256), &c).unwrap();
    // Hop 258 claims its input carries hop 100's commitment instead of hop 257's (a real point, a value seam).
    let mut prov = ch.witnesses(257, HOPS);
    prov[1].input_commitments[0] = ch.hop(100).out_c;
    assert_eq!(
        burn(&st, &cr, a.clone(), &prov, &ch.roots()),
        Err("burn-deposit: provenance step does not conserve value/asset")
    );
    // The same seam inside a checkpoint chunk.
    let roots = ch.roots();
    let base = BaseLeaves::from_etch(&ch.asset, &ch.etch_witness(), &roots).unwrap();
    let mut chunk = ch.witnesses(1, 12);
    chunk[5].input_commitments[0] = ch.hop(2).out_c;
    let cp = Checkpoint {
        sink_txid: ch.hop(12).block.txid,
        sink_vout: 0,
        prov: chunk,
        anchors: vec![],
    };
    assert_eq!(
        verify_checkpoint(
            &ch.asset,
            &base,
            &VoaState::genesis().root,
            &cr,
            &cp,
            &roots
        ),
        Err("burn-deposit: provenance step does not conserve value/asset")
    );
    // An output commitment changed in the transaction itself, with its block, coinbase and headers rebuilt so
    // the transaction IS confirmed: the range proof and kernel no longer match it.
    let (etch, mut raw) = long_history_raw();
    raw[7].out_c = raw[2].out_c;
    let bad = build_chain(&etch, &raw[..8]);
    let broots = bad.roots();
    let bbase = BaseLeaves::from_etch(&bad.asset, &bad.etch_witness(), &broots).unwrap();
    let cp = Checkpoint {
        sink_txid: bad.hop(8).block.txid,
        sink_vout: 0,
        prov: bad.witnesses(1, 8),
        anchors: vec![],
    };
    assert_eq!(
        verify_checkpoint(
            &bad.asset,
            &bbase,
            &VoaState::genesis().root,
            &cr,
            &cp,
            &broots
        ),
        Err("burn-deposit: provenance step does not conserve value/asset")
    );
}

#[test]
fn a_corrupted_signature_in_a_confirmed_transaction_is_refused() {
    // Hop 6's kernel signature flipped, its block and every later header re-mined: inclusion and witness
    // commitment pass, the kernel does not.
    let ch = chain();
    let (etch, mut raw) = long_history_raw();
    raw[5].sig[40] ^= 0x01;
    let bad = build_chain(&etch, &raw[..6]);
    let roots = bad.roots();
    let base = BaseLeaves::from_etch(&bad.asset, &bad.etch_witness(), &roots).unwrap();
    let (_c, cr) = empty_consumed();
    let cp = Checkpoint {
        sink_txid: bad.hop(6).block.txid,
        sink_vout: 0,
        prov: bad.witnesses(1, 6),
        anchors: vec![],
    };
    let e: Vec<VoaEntry> = (1..=6).map(|k| bad.entry(k)).collect();
    let ws = VoaAccumulator::new().fold_witnesses(&e);
    let mut st = VoaState::genesis();
    let r = apply_checkpoints(
        &mut st,
        &bad.asset,
        &base,
        &cr,
        &[cp],
        &[ws],
        &BatchBudget::default(),
        &roots,
    );
    assert_eq!(
        r,
        Err("burn-deposit: provenance step does not conserve value/asset")
    );
    assert_eq!(st, VoaState::genesis(), "nothing folds");
    let _ = ch;
}

#[test]
fn a_corrupted_transaction_or_a_block_off_the_chain_is_refused() {
    let ch = chain();
    let (acc, st) = checkpointed();
    let st = *st;
    let (c, cr) = empty_consumed();
    let a = acc.anchor_witness(&ch.entry(256), &c).unwrap();
    let roots = ch.roots();
    // One byte of hop 257's transaction body changed after the fact (inside its output's value): it is no
    // longer the transaction in its block.
    let mut prov = ch.witnesses(257, HOPS);
    prov[0].tx[50] ^= 0x01;
    assert_eq!(
        burn(&st, &cr, a.clone(), &prov, &roots),
        Err("burn-deposit: provenance cxfer not in the confirmed block")
    );
    // One byte of its witness changed (the txid does not cover the witness, so inclusion still passes): the
    // block's BIP141 witness commitment catches it.
    let mut prov = ch.witnesses(257, HOPS);
    let near_end = prov[0].tx.len() - 10;
    prov[0].tx[near_end] ^= 0x01;
    assert_eq!(
        burn(&st, &cr, a.clone(), &prov, &roots),
        Err("burn-deposit: provenance witness not committed")
    );
    // A header chain that stops before hop 257's block: its block is not canonical for this batch.
    let short = roots_of(&ch.headers[..257]);
    assert_eq!(
        burn(&st, &cr, a.clone(), &ch.witnesses(257, HOPS), &short),
        Err("voa: provenance hop not in a canonical block")
    );
    // A tampered header breaks the chain itself, and a chain not ending at the anchor is refused.
    let mut hs: Vec<Vec<u8>> = ch.headers.clone();
    hs[150][40] ^= 0x01;
    let refs: Vec<&[u8]> = hs.iter().map(|x| x.as_slice()).collect();
    assert!(ConfirmedRoots::from_header_chain(&refs, &double_sha256(hs.last().unwrap())).is_none());
    let refs: Vec<&[u8]> = ch.headers.iter().map(|x| x.as_slice()).collect();
    assert!(ConfirmedRoots::from_header_chain(&refs, &double_sha256(&ch.headers[100])).is_none());
    // The etch under another asset id roots nothing.
    assert!(BaseLeaves::from_etch(&[0x11; 32], &ch.etch_witness(), &roots).is_none());
}

#[test]
fn a_corrupted_or_consumed_anchor_is_refused() {
    let ch = chain();
    let (acc, st) = checkpointed();
    let st = *st;
    let (mut c, cr) = empty_consumed();
    let a = acc.anchor_witness(&ch.entry(256), &c).unwrap();
    let roots = ch.roots();
    let prov = || ch.witnesses(257, HOPS);
    assert!(burn(&st, &cr, a.clone(), &prov(), &roots).is_ok());
    let mut x = a.clone();
    x.commitment_hash = ch.hop(255).out_ch();
    assert_eq!(
        burn(&st, &cr, x, &prov(), &roots),
        Err("voa: anchor not proven")
    );
    let mut x = a.clone();
    x.outpoint = ch.hop(255).out_op();
    assert_eq!(
        burn(&st, &cr, x, &prov(), &roots),
        Err("voa: anchor not proven")
    );
    let mut x = a.clone();
    x.voa_path[3][0] ^= 0x01;
    assert_eq!(
        burn(&st, &cr, x, &prov(), &roots),
        Err("voa: anchor not proven")
    );
    let mut x = a.clone();
    x.voa_index += 1;
    assert_eq!(
        burn(&st, &cr, x, &prov(), &roots),
        Err("voa: anchor not proven")
    );
    // An anchor at a real VOA note that is not the one the burn's first hop spends leaves that input dangling.
    let wrong = acc.anchor_witness(&ch.entry(255), &c).unwrap();
    assert_eq!(
        burn(&st, &cr, wrong, &prov(), &roots),
        Err("burn-deposit: burned note does not descend from a valid supply leaf")
    );
    // Hop 256's output retired on the fast lane: the old witness fails the new consumed root, and no new one exists.
    c.insert(&ch.hop(256).out_op());
    let cr2 = consumed_root(&c);
    assert_eq!(
        burn(&st, &cr2, a, &prov(), &roots),
        Err("voa: anchor not proven")
    );
    assert!(acc.anchor_witness(&ch.entry(256), &c).is_none());
}

#[test]
fn a_failed_batch_leaves_the_voa_untouched() {
    // Regression for the non-atomic apply_checkpoints: a valid checkpoint followed by an invalid one used to
    // leave the first one's inserts behind.
    let ch = chain();
    let roots = ch.roots();
    let base = BaseLeaves::from_etch(&ch.asset, &ch.etch_witness(), &roots).unwrap();
    let (_c, cr) = empty_consumed();
    let mut acc = VoaAccumulator::new();
    let e1: Vec<VoaEntry> = (1..=10).map(|k| ch.entry(k)).collect();
    let w1 = acc.fold_witnesses(&e1);
    let good = Checkpoint {
        sink_txid: ch.hop(10).block.txid,
        sink_vout: 0,
        prov: ch.witnesses(1, 10),
        anchors: vec![],
    };
    let mut tampered = ch.witnesses(11, 14);
    tampered[1].input_commitments[0] = ch.hop(3).out_c;
    let bad = Checkpoint {
        sink_txid: ch.hop(14).block.txid,
        sink_vout: 0,
        prov: tampered,
        anchors: vec![],
    };
    let mut st = VoaState::genesis();
    let r = apply_checkpoints(
        &mut st,
        &ch.asset,
        &base,
        &cr,
        &[good, bad],
        &[w1, vec![]],
        &BatchBudget::default(),
        &roots,
    );
    assert!(r.is_err());
    assert_eq!(st, VoaState::genesis(), "the failed batch folded nothing");
    // And a single bad fold witness after valid ones folds nothing either.
    let good = Checkpoint {
        sink_txid: ch.hop(10).block.txid,
        sink_vout: 0,
        prov: ch.witnesses(1, 10),
        anchors: vec![],
    };
    let mut acc2 = VoaAccumulator::new();
    let mut ws = acc2.fold_witnesses(&e1);
    if let VoaFoldWitness::Insert { new_path, .. } = &mut ws[9] {
        new_path[0][0] ^= 1;
    }
    let r = apply_checkpoints(
        &mut st,
        &ch.asset,
        &base,
        &cr,
        &[good],
        &[ws],
        &BatchBudget::default(),
        &roots,
    );
    assert_eq!(r, Err("voa: insert witness invalid"));
    assert_eq!(st, VoaState::genesis());
    let _ = acc;
}

#[test]
fn the_batch_budget_applies_to_real_chunks() {
    let ch = chain();
    let roots = ch.roots();
    let base = BaseLeaves::from_etch(&ch.asset, &ch.etch_witness(), &roots).unwrap();
    let (_c, cr) = empty_consumed();
    let cp = Checkpoint {
        sink_txid: ch.hop(200).block.txid,
        sink_vout: 0,
        prov: ch.witnesses(1, 200),
        anchors: vec![],
    };
    let mut st = VoaState::genesis();
    let tight = BatchBudget {
        max_hops: 199,
        max_checkpoints: 8,
    };
    assert_eq!(
        apply_checkpoints(
            &mut st,
            &ch.asset,
            &base,
            &cr,
            &[cp],
            &[vec![]],
            &tight,
            &roots
        ),
        Err("voa: checkpoint hop budget exceeded")
    );
    assert_eq!(st, VoaState::genesis());
}

#[test]
fn checkpoints_round_trip_the_wire_format_with_real_hops() {
    let ch = chain();
    let (acc, _st) = checkpointed();
    let (c, _cr) = empty_consumed();
    let cp = Checkpoint {
        sink_txid: ch.hop(256).block.txid,
        sink_vout: 0,
        prov: ch.witnesses(201, 256),
        anchors: vec![acc.anchor_witness(&ch.entry(200), &c).unwrap()],
    };
    let bytes = serialize_checkpoints(std::slice::from_ref(&cp));
    let back = parse_checkpoints(&bytes).expect("parse");
    assert_eq!(serialize_checkpoints(&back), bytes);
    assert_eq!(back[0].prov.len(), 56);
    // A 257-transfer chunk does not parse.
    let over = Checkpoint {
        sink_txid: ch.hop(257).block.txid,
        sink_vout: 0,
        prov: ch.witnesses(1, 257),
        anchors: vec![],
    };
    assert!(parse_checkpoints(&serialize_checkpoints(&[over])).is_none());
}

#[test]
fn an_etch_in_a_block_off_the_chain_roots_nothing() {
    // C_0 is admitted only if the etch's block is on the batch's header chain: a chain that starts after it
    // (hop headers only) does not contain the etch block.
    let ch = chain();
    let after = roots_of(&ch.headers[1..]);
    assert!(BaseLeaves::from_etch(&ch.asset, &ch.etch_witness(), &after).is_none());
    assert!(BaseLeaves::from_etch(&ch.asset, &ch.etch_witness(), &ch.roots()).is_some());
    // The etch's witness (where the CETCH lives) must be the committed one.
    let mut w = ch.etch_witness();
    let n = w.tx.len() - 10;
    w.tx[n] ^= 1;
    assert!(BaseLeaves::from_etch(&ch.asset, &w, &ch.roots()).is_none());
}

#[test]
fn verified_entries_fold_all_or_nothing_across_many() {
    // Regression for a non-atomic fold_verified: entries 1..=4 fold, entry 5's witness is bad; nothing stays.
    let ch = chain();
    let roots = ch.roots();
    let base = BaseLeaves::from_etch(&ch.asset, &ch.etch_witness(), &roots).unwrap();
    let (_c, cr) = empty_consumed();
    let cp = Checkpoint {
        sink_txid: ch.hop(5).block.txid,
        sink_vout: 0,
        prov: ch.witnesses(1, 5),
        anchors: vec![],
    };
    let v = verify_checkpoint(
        &ch.asset,
        &base,
        &VoaState::genesis().root,
        &cr,
        &cp,
        &roots,
    )
    .unwrap();
    assert_eq!(v.entries().len(), 5);
    let mut ws = VoaAccumulator::new().fold_witnesses(v.entries());
    if let VoaFoldWitness::Insert { low_path, .. } = &mut ws[4] {
        low_path[1][0] ^= 1;
    }
    let mut st = VoaState::genesis();
    assert_eq!(
        fold_verified(&mut st, &v, &ws),
        Err("voa: insert witness invalid")
    );
    assert_eq!(st, VoaState::genesis());
}
