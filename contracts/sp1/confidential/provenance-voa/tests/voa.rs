//! Offline tests for the VOA, anchors, the wire format and the JS parity vector (docs/STUCK-TAC-VOA.md §8).
//! The authentic long-history validation is in `long_history.rs`.

mod common;

use common::*;
use cxfer_core::bitcoin::parse_cxfer_envelope_full;
use cxfer_core::{keccak_merkle_root, outpoint_key, utxo_leaf, ImtAccumulator, UtxoAccumulator};
use provenance_voa::*;

const ASSET: [u8; 32] = [0x5a; 32];

fn entry(n: u32) -> VoaEntry {
    VoaEntry {
        outpoint: h(n),
        asset: ASSET,
        commitment_hash: h(n + 7),
    }
}

/// Fold scan-verified entries (the guest's own scan hook), checking the witnessed state against the mirror.
fn fold_all(acc: &mut VoaAccumulator, st: &mut VoaState, entries: &[VoaEntry]) -> u64 {
    let mut n = 0;
    for e in entries {
        let w = acc.fold_witness(e);
        if fold_scan(st, e, 0, &w).expect("fold") {
            n += 1;
        }
        acc.record(e);
        assert_eq!(*st, acc.state(), "witnessed VOA state == indexer mirror");
    }
    n
}

// ───────────────────────────── accumulator ─────────────────────────────

#[test]
fn genesis_matches_an_empty_utxo_accumulator() {
    assert_eq!(VoaState::genesis(), VoaAccumulator::new().state());
    assert_eq!(VoaState::genesis().root, UtxoAccumulator::new().root());
    assert_eq!(VoaState::genesis().count, 1);
}

#[test]
fn witnessed_inserts_reach_the_indexer_root_in_any_key_order() {
    let mut acc = VoaAccumulator::new();
    let mut st = VoaState::genesis();
    let es: Vec<VoaEntry> = [0x42u32, 0xa1, 0x07, 0xff, 0x0100, 0x03]
        .iter()
        .map(|n| entry(*n))
        .collect();
    assert_eq!(fold_all(&mut acc, &mut st, &es), 6);
    assert_eq!(st.count, 7);
}

#[test]
fn present_entry_is_a_no_op_and_a_conflicting_value_is_refused() {
    let mut acc = VoaAccumulator::new();
    let mut st = VoaState::genesis();
    let e = entry(0x10);
    fold_all(&mut acc, &mut st, &[e]);
    let before = st;
    assert_eq!(fold_scan(&mut st, &e, 0, &acc.fold_witness(&e)), Ok(false));
    assert_eq!(st, before);
    // The same outpoint under another commitment can neither be proven present nor inserted.
    let forged = VoaEntry {
        commitment_hash: h(0x99),
        ..e
    };
    assert!(fold_scan(&mut st, &forged, 0, &acc.fold_witness(&e)).is_err());
    let leaves = UtxoAccumulator::new().leaves();
    let bogus = VoaFoldWitness::Insert {
        low_key: [0u8; 32],
        low_next: [0u8; 32],
        low_value: [0u8; 32],
        low_index: 0,
        low_path: merkle_path(&leaves, 0),
        new_path: merkle_path(&leaves, 1),
    };
    assert!(fold_scan(&mut st, &forged, 0, &bogus).is_err());
    assert_eq!(st, before);
}

#[test]
fn bound_notes_never_enter_the_voa() {
    let acc = VoaAccumulator::new();
    let mut st = VoaState::genesis();
    let e = entry(0x20);
    let w = acc.fold_witness(&e);
    assert!(fold_scan(&mut st, &e, 1, &w).is_err());
    assert!(fold_scan(&mut st, &e, 2, &w).is_err());
    assert_eq!(st, VoaState::genesis());
    assert_eq!(fold_scan(&mut st, &e, 0, &w), Ok(true));
}

#[test]
fn sentinel_key_is_never_written_or_anchored() {
    let mut st = VoaState::genesis();
    let e = VoaEntry {
        outpoint: [0u8; 32],
        asset: ASSET,
        commitment_hash: h(1),
    };
    assert!(fold_scan(
        &mut st,
        &e,
        0,
        &VoaFoldWitness::Present {
            next: [0u8; 32],
            index: 0,
            path: vec![]
        }
    )
    .is_err());
    let (_c, cr) = empty_consumed();
    let leaves = UtxoAccumulator::new().leaves();
    assert_eq!(leaves[0], utxo_leaf(&[0u8; 32], &[0u8; 32], &[0u8; 32]));
    let a = AnchorWitness {
        outpoint: [0u8; 32],
        commitment_hash: [0u8; 32],
        voa_next: [0u8; 32],
        voa_index: 0,
        voa_path: merkle_path(&leaves, 0),
        co_low_value: [0u8; 32],
        co_low_next: [0u8; 32],
        co_low_index: 0,
        co_low_path: merkle_path(&[cxfer_core::imt_leaf(&[0u8; 32], &[0u8; 32])], 0),
    };
    // The sentinel leaf is utxo_leaf(0, 0, 0); no commitment makes voa_value() zero, so no anchor matches it.
    assert!(verify_anchor(&ASSET, &st.root, &cr, &a).is_none());
}

#[test]
fn rebase_carries_the_voa_unchanged() {
    let mut acc = VoaAccumulator::new();
    let mut st = VoaState::genesis();
    fold_all(&mut acc, &mut st, &[entry(1), entry(2)]);
    let before = st;
    st.rebase();
    assert_eq!(st, before);
    let (root, count) = st.digest_fields();
    assert_eq!(root, st.root);
    assert_eq!(u64::from_be_bytes(count[24..].try_into().unwrap()), 3);
    assert!(count[..24].iter().all(|b| *b == 0));
}

#[test]
fn an_aliased_index_is_refused_in_every_witness() {
    // Regression: merkle_root_from reads only the low 32 bits of an index, so `i + 2^32` used to verify as a
    // second encoding of the same proof. Each witness now has exactly one encoding.
    let mut acc = VoaAccumulator::new();
    let mut st = VoaState::genesis();
    let e = entry(0x30);
    fold_all(&mut acc, &mut st, &[e]);
    let (c, cr) = empty_consumed();
    let a = acc.anchor_witness(&e, &c).unwrap();
    assert!(verify_anchor(&ASSET, &st.root, &cr, &a).is_some());
    let mut x = a.clone();
    x.voa_index += TREE_SLOTS;
    assert!(verify_anchor(&ASSET, &st.root, &cr, &x).is_none());
    let mut x = a.clone();
    x.co_low_index += TREE_SLOTS;
    assert!(verify_anchor(&ASSET, &st.root, &cr, &x).is_none());
    if let VoaFoldWitness::Present { next, index, path } = acc.fold_witness(&e) {
        let aliased = VoaFoldWitness::Present {
            next,
            index: index + TREE_SLOTS,
            path,
        };
        assert!(fold_scan(&mut st, &e, 0, &aliased).is_err());
    } else {
        panic!("present witness expected");
    }
    let f = entry(0x31);
    if let VoaFoldWitness::Insert {
        low_key,
        low_next,
        low_value,
        low_index,
        low_path,
        new_path,
    } = acc.fold_witness(&f)
    {
        let aliased = VoaFoldWitness::Insert {
            low_key,
            low_next,
            low_value,
            low_index: low_index + TREE_SLOTS,
            low_path,
            new_path,
        };
        assert!(fold_scan(&mut st, &f, 0, &aliased).is_err());
    } else {
        panic!("insert witness expected");
    }
}

// ───────────────────────────── anchors ─────────────────────────────

#[test]
fn anchor_binds_outpoint_asset_and_commitment() {
    let mut acc = VoaAccumulator::new();
    let mut st = VoaState::genesis();
    let e = entry(0x30);
    fold_all(&mut acc, &mut st, &[e, entry(0x40)]);
    let (c, cr) = empty_consumed();
    let a = acc.anchor_witness(&e, &c).expect("anchor");
    assert_eq!(
        verify_anchor(&ASSET, &st.root, &cr, &a),
        Some((e.outpoint, e.commitment_hash))
    );
    let mut f = a.clone();
    f.commitment_hash = h(0x9999);
    assert!(
        verify_anchor(&ASSET, &st.root, &cr, &f).is_none(),
        "forged commitment at a real outpoint"
    );
    assert!(
        verify_anchor(&[0x11; 32], &st.root, &cr, &a).is_none(),
        "the same note under another asset"
    );
    let mut g = a.clone();
    g.outpoint = h(0x3131);
    assert!(
        verify_anchor(&ASSET, &st.root, &cr, &g).is_none(),
        "the real commitment at another outpoint"
    );
    assert!(
        verify_anchor(&ASSET, &VoaState::genesis().root, &cr, &a).is_none(),
        "a stale root"
    );
    let mut i = a.clone();
    i.voa_index += 1;
    assert!(verify_anchor(&ASSET, &st.root, &cr, &i).is_none());
    let mut n = a.clone();
    n.voa_next = h(0x41);
    assert!(verify_anchor(&ASSET, &st.root, &cr, &n).is_none());
    assert!(acc
        .anchor_witness(
            &VoaEntry {
                commitment_hash: h(0x32),
                ..e
            },
            &c
        )
        .is_none());
}

#[test]
fn consumed_outpoint_is_never_an_anchor() {
    let mut acc = VoaAccumulator::new();
    let mut st = VoaState::genesis();
    let e = entry(0x50);
    fold_all(&mut acc, &mut st, &[e]);
    let (mut c, cr_before) = empty_consumed();
    let stale = acc
        .anchor_witness(&e, &c)
        .expect("anchor before consumption");
    assert!(verify_anchor(&ASSET, &st.root, &cr_before, &stale).is_some());
    c.insert(&e.outpoint);
    let cr_after = consumed_root(&c);
    assert!(
        acc.anchor_witness(&e, &c).is_none(),
        "no non-membership witness exists for a member"
    );
    assert!(
        verify_anchor(&ASSET, &st.root, &cr_after, &stale).is_none(),
        "a pre-consumption witness fails the new root"
    );
}

#[test]
fn anchors_are_capped_and_distinct() {
    let mut acc = VoaAccumulator::new();
    let mut st = VoaState::genesis();
    let es: Vec<VoaEntry> = (0..65).map(|i| entry(0x1000 + i * 16)).collect();
    fold_all(&mut acc, &mut st, &es);
    let (c, cr) = empty_consumed();
    let ws: Vec<AnchorWitness> = es
        .iter()
        .map(|e| acc.anchor_witness(e, &c).unwrap())
        .collect();
    assert_eq!(
        verify_anchors(&ASSET, &st.root, &cr, &ws[..64]).map(|v| v.len()),
        Ok(64)
    );
    assert!(verify_anchors(&ASSET, &st.root, &cr, &ws).is_err());
    assert!(verify_anchors(&ASSET, &st.root, &cr, &[ws[0].clone(), ws[0].clone()]).is_err());
}

// ───────────────────────────── one real transfer (conserving_m1) ─────────────────────────────

#[test]
fn real_transfer_bottoms_out_at_a_voa_anchor() {
    let (r, w) = real();
    let mut acc = VoaAccumulator::new();
    let mut st = VoaState::genesis();
    let input = VoaEntry {
        outpoint: r.in_op,
        asset: r.asset,
        commitment_hash: r.in_ch,
    };
    fold_all(&mut acc, &mut st, &[input]);
    let (c, cr) = empty_consumed();
    let a = acc.anchor_witness(&input, &c).unwrap();
    let none = BaseLeaves::none();
    let (ch, v) = accept_burn_anchored(
        &r.asset,
        &none,
        &st.root,
        &cr,
        std::slice::from_ref(&a),
        &r.out_op,
        &[copy_witness(&w)],
        &r.roots,
    )
    .expect("accepted");
    assert_eq!(ch, r.out_ch);
    assert_eq!(
        v.entries(),
        &[VoaEntry {
            outpoint: r.out_op,
            asset: r.asset,
            commitment_hash: r.out_ch
        }]
    );
    assert!(
        accept_burn_anchored(
            &r.asset,
            &none,
            &st.root,
            &cr,
            &[],
            &r.out_op,
            &[copy_witness(&w)],
            &r.roots
        )
        .is_err(),
        "dangling input"
    );
    assert!(
        accept_burn_anchored(
            &r.asset,
            &none,
            &st.root,
            &cr,
            std::slice::from_ref(&a),
            &r.in_op,
            &[copy_witness(&w)],
            &r.roots
        )
        .is_err(),
        "an anchor alone is never burned"
    );
}

#[test]
fn real_transfer_refuses_a_block_on_no_header_chain() {
    // Regression for the caller-supplied canonicality predicate: the hop's block root is a witness field, and
    // the only canonical roots are those on a header chain proven to end at the batch anchor.
    let (r, w) = real();
    let mut acc = VoaAccumulator::new();
    let mut st = VoaState::genesis();
    let input = VoaEntry {
        outpoint: r.in_op,
        asset: r.asset,
        commitment_hash: r.in_ch,
    };
    fold_all(&mut acc, &mut st, &[input]);
    let (c, cr) = empty_consumed();
    let a = acc.anchor_witness(&input, &c).unwrap();
    let elsewhere = vec![mine(None, &h(0xE1), 3)];
    assert_eq!(
        accept_burn_anchored(
            &r.asset,
            &BaseLeaves::none(),
            &st.root,
            &cr,
            &[a],
            &r.out_op,
            &[w],
            &roots_of(&elsewhere)
        )
        .map(|x| x.0),
        Err("voa: provenance hop not in a canonical block")
    );
    // A header chain must actually end at the anchor it is checked against, and must not be empty or oversized.
    let refs: Vec<&[u8]> = r.headers.iter().map(|x| x.as_slice()).collect();
    assert!(ConfirmedRoots::from_header_chain(&refs, &h(1)).is_none());
    assert!(ConfirmedRoots::from_header_chain(&[], &h(1)).is_none());
    let short: Vec<u8> = r.headers[0][..79].to_vec();
    assert!(ConfirmedRoots::from_header_chain(&[&short], &h(1)).is_none());
}

#[test]
fn real_transfer_refuses_a_dust_outpoint_dressed_as_the_note() {
    let (r, w) = real();
    let mut acc = VoaAccumulator::new();
    let mut st = VoaState::genesis();
    let dust = VoaEntry {
        outpoint: h(0xD057),
        asset: r.asset,
        commitment_hash: r.in_ch,
    };
    fold_all(&mut acc, &mut st, &[dust]);
    let (c, cr) = empty_consumed();
    let a = acc.anchor_witness(&dust, &c).unwrap();
    assert!(accept_burn_anchored(
        &r.asset,
        &BaseLeaves::none(),
        &st.root,
        &cr,
        &[a],
        &r.out_op,
        &[w],
        &r.roots
    )
    .is_err());
}

#[test]
fn real_checkpoint_enters_the_voa_and_anchors_the_next_walk() {
    let (r, w) = real();
    let mut acc = VoaAccumulator::new();
    let mut st = VoaState::genesis();
    let input = VoaEntry {
        outpoint: r.in_op,
        asset: r.asset,
        commitment_hash: r.in_ch,
    };
    fold_all(&mut acc, &mut st, &[input]);
    let (c, cr) = empty_consumed();
    let cp = Checkpoint {
        sink_txid: r.out_txid,
        sink_vout: 0,
        prov: vec![w],
        anchors: vec![acc.anchor_witness(&input, &c).unwrap()],
    };
    let out = VoaEntry {
        outpoint: r.out_op,
        asset: r.asset,
        commitment_hash: r.out_ch,
    };
    let ws = vec![vec![acc.fold_witness(&out)]];
    let n = apply_checkpoints(
        &mut st,
        &r.asset,
        &BaseLeaves::none(),
        &cr,
        &[cp],
        &ws,
        &BatchBudget::default(),
        &r.roots,
    )
    .expect("checkpoint");
    assert_eq!(n, 1);
    acc.record(&out);
    assert_eq!(st, acc.state());
    let a = acc.anchor_witness(&out, &c).expect("output anchored");
    assert_eq!(
        verify_anchor(&r.asset, &st.root, &cr, &a),
        Some((r.out_op, r.out_ch))
    );
}

#[test]
fn verified_entries_fold_all_or_nothing() {
    let (r, w) = real();
    let mut acc = VoaAccumulator::new();
    let mut st = VoaState::genesis();
    let input = VoaEntry {
        outpoint: r.in_op,
        asset: r.asset,
        commitment_hash: r.in_ch,
    };
    fold_all(&mut acc, &mut st, &[input]);
    let (c, cr) = empty_consumed();
    let a = acc.anchor_witness(&input, &c).unwrap();
    let (_, v) = accept_burn_anchored(
        &r.asset,
        &BaseLeaves::none(),
        &st.root,
        &cr,
        &[a],
        &r.out_op,
        &[w],
        &r.roots,
    )
    .unwrap();
    let before = st;
    assert!(fold_verified(&mut st, &v, &[]).is_err(), "witness count");
    let mut bad = acc.fold_witness(&v.entries()[0]);
    if let VoaFoldWitness::Insert { low_path, .. } = &mut bad {
        low_path[0][0] ^= 1;
    }
    assert!(fold_verified(&mut st, &v, &[bad]).is_err());
    assert_eq!(st, before);
    assert_eq!(
        fold_verified(&mut st, &v, &[acc.fold_witness(&v.entries()[0])]),
        Ok(1)
    );
}

#[test]
fn bound_transfer_envelopes_are_never_parsed_into_a_dag() {
    // The invariant that keeps DAG-internal notes off the fast lane: the provenance parser reads only
    // 0x22/0x23/0x26/0x3C, all unbound. If that parser ever widens to 0x39, this test fails.
    let (r, _) = real();
    assert!(parse_cxfer_envelope_full(&r.env).is_some());
    let mut bound = r.env.clone();
    bound[0] = 0x39;
    assert!(parse_cxfer_envelope_full(&bound).is_none());
}

// ───────────────────────────── budget and wire format ─────────────────────────────

#[test]
fn batch_budget_bounds_hops_and_count() {
    let b = BatchBudget::default();
    assert!(check_budget(&[256, 256], &b).is_ok());
    assert!(check_budget(&[256, 257], &b).is_err());
    assert!(check_budget(&[1; 8], &b).is_ok());
    assert!(check_budget(&[1; 9], &b).is_err());
}

fn sample_checkpoint() -> (Checkpoint, Vec<u8>) {
    let (r, w) = real();
    let mut acc = VoaAccumulator::new();
    let mut st = VoaState::genesis();
    let input = VoaEntry {
        outpoint: r.in_op,
        asset: r.asset,
        commitment_hash: r.in_ch,
    };
    fold_all(&mut acc, &mut st, &[input]);
    let (c, _) = empty_consumed();
    let cp = Checkpoint {
        sink_txid: r.out_txid,
        sink_vout: 0,
        prov: vec![w],
        anchors: vec![acc.anchor_witness(&input, &c).unwrap()],
    };
    let bytes = serialize_checkpoints(std::slice::from_ref(&cp));
    (cp, bytes)
}

#[test]
fn wire_format_round_trips_exactly() {
    let (cp, bytes) = sample_checkpoint();
    let back = parse_checkpoints(&bytes).expect("parse");
    assert_eq!(back.len(), 1);
    assert_eq!(back[0].sink_txid, cp.sink_txid);
    assert_eq!(back[0].anchors, cp.anchors);
    assert_eq!(back[0].prov[0].tx, cp.prov[0].tx);
    assert_eq!(serialize_checkpoints(&back), bytes);
    let a = serialize_anchors(&cp.anchors);
    assert_eq!(parse_anchors(&a), Some(cp.anchors.clone()));
    let mut t = bytes.clone();
    t.push(0);
    assert!(parse_checkpoints(&t).is_none());
    for n in 0..bytes.len() {
        assert!(parse_checkpoints(&bytes[..n]).is_none());
    }
    let mut ta = a.clone();
    ta.push(0);
    assert!(parse_anchors(&ta).is_none());
}

#[test]
fn wire_format_refuses_etch_carrying_or_oversized_sections() {
    let mut b = 9u32.to_le_bytes().to_vec();
    b.extend_from_slice(&[0u8; 64]);
    assert!(parse_checkpoints(&b).is_none());
    let mut a = 65u32.to_le_bytes().to_vec();
    a.extend_from_slice(&[0u8; 64]);
    assert!(parse_anchors(&a).is_none());
    let (cp, _) = sample_checkpoint();
    let mut anchors = serialize_anchors(&cp.anchors);
    let path_len_at = 4 + 32 + 32 + 32 + 8;
    anchors[path_len_at..path_len_at + 4].copy_from_slice(&31u32.to_le_bytes());
    assert!(parse_anchors(&anchors).is_none());
    let blob = cxfer_core::burn_deposit::ProvenanceBlob {
        etch_tx: vec![1, 2, 3],
        etch_index: 0,
        etch_siblings: vec![],
        etch_wtxid_siblings: vec![],
        etch_coinbase: vec![],
        etch_cb_txid_siblings: vec![],
        cmints: vec![],
        prov: cp.prov.iter().map(copy_witness).collect(),
        pool_memberships: vec![],
    }
    .serialize();
    let mut e = 1u32.to_le_bytes().to_vec();
    e.extend_from_slice(&cp.sink_txid);
    e.extend_from_slice(&0u32.to_le_bytes());
    e.extend_from_slice(&(blob.len() as u32).to_le_bytes());
    e.extend_from_slice(&blob);
    e.extend_from_slice(&serialize_anchors(&cp.anchors));
    assert!(parse_checkpoints(&e).is_none());
}

#[test]
fn parsers_are_panic_free_on_a_hostile_corpus() {
    let (_, bytes) = sample_checkpoint();
    let mut st: u64 = 0x9E37_79B9_7F4A_7C15;
    let mut next = || {
        st = st
            .wrapping_mul(6364136223846793005)
            .wrapping_add(1442695040888963407);
        st
    };
    for _ in 0..6000 {
        let len = (next() % 1500) as usize;
        let buf: Vec<u8> = (0..len).map(|_| (next() >> 33) as u8).collect();
        let _ = parse_checkpoints(&buf);
        let _ = parse_anchors(&buf);
    }
    for i in (0..bytes.len()).step_by(7) {
        let mut m = bytes.clone();
        m[i] ^= 0x5a;
        let _ = parse_checkpoints(&m);
    }
    for pre in [0xffff_ffffu32, 0x7fff_ffff, 0x0001_0000, 8, 9, 64, 65] {
        let mut b = pre.to_le_bytes().to_vec();
        b.extend_from_slice(&[0xCD; 200]);
        let _ = parse_checkpoints(&b);
        let _ = parse_anchors(&b);
    }
}

#[test]
fn consumed_root_helper_matches_the_spent_set_shape() {
    let mut c = ImtAccumulator::new();
    assert_eq!(consumed_root(&c), cxfer_core::imt_empty_root());
    c.insert(&h(5));
    let leaves: Vec<[u8; 32]> = c
        .links()
        .iter()
        .map(|(a, b)| cxfer_core::imt_leaf(a, b))
        .collect();
    assert_eq!(consumed_root(&c), keccak_merkle_root(&leaves));
    assert_eq!(consumed_root(&c), c.root());
}

// ───────────────────────────── JS parity vector ─────────────────────────────

fn hx(b: &[u8]) -> String {
    hex::encode(b)
}

fn anchor_json(a: &AnchorWitness) -> serde_json::Value {
    serde_json::json!({
        "outpoint": hx(&a.outpoint),
        "commitmentHash": hx(&a.commitment_hash),
        "voaNext": hx(&a.voa_next),
        "voaIndex": a.voa_index,
        "voaPath": a.voa_path.iter().map(|p| hx(p)).collect::<Vec<_>>(),
        "coLowValue": hx(&a.co_low_value),
        "coLowNext": hx(&a.co_low_next),
        "coLowIndex": a.co_low_index,
        "coLowPath": a.co_low_path.iter().map(|p| hx(p)).collect::<Vec<_>>(),
    })
}

/// The vector `tests/burn-deposit-voa.test.mjs` replays: a VOA of three notes, a consumed set, and anchor
/// cases with their expected verdicts. Built deterministically, so the pinned file must equal it byte for byte.
fn parity_vector() -> serde_json::Value {
    let mut acc = VoaAccumulator::new();
    let mut st = VoaState::genesis();
    let es: Vec<VoaEntry> = [0x31u32, 0x12, 0x55]
        .iter()
        .map(|n| VoaEntry {
            outpoint: outpoint_key(&h(*n), 1),
            asset: ASSET,
            commitment_hash: h(n + 0x100),
        })
        .collect();
    fold_all(&mut acc, &mut st, &es);
    let mut c = ImtAccumulator::new();
    let stale = acc.anchor_witness(&es[2], &c).unwrap(); // built before es[2] is consumed
    c.insert(&es[2].outpoint);
    let cr = consumed_root(&c);
    let good = acc.anchor_witness(&es[0], &c).unwrap(); // built against the current consumed set
    let mut forged = good.clone();
    forged.commitment_hash = h(0xBAD);
    let mut aliased = good.clone();
    aliased.voa_index += TREE_SLOTS;
    let other_asset = [0x11u8; 32];
    let case = |name: &str, asset: &[u8; 32], a: &AnchorWitness| {
        let ok = verify_anchor(asset, &st.root, &cr, a).is_some();
        serde_json::json!({ "name": name, "asset": hx(asset), "anchor": anchor_json(a), "ok": ok })
    };
    serde_json::json!({
        "voaDomain": String::from_utf8(VOA_DOMAIN.to_vec()).unwrap(),
        "voaValues": es.iter().map(|e| serde_json::json!({
            "asset": hx(&e.asset), "commitmentHash": hx(&e.commitment_hash), "value": hx(&e.value())
        })).collect::<Vec<_>>(),
        "voaRoot": hx(&st.root),
        "voaCount": st.count,
        "consumedRoot": hx(&cr),
        "cases": [
            case("member", &ASSET, &good),
            case("forged-commitment", &ASSET, &forged),
            case("other-asset", &other_asset, &good),
            case("consumed", &ASSET, &stale),
            case("aliased-index", &ASSET, &aliased),
        ],
    })
}

#[test]
fn js_parity_vector_is_pinned() {
    let want = parity_vector();
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../fixtures/voa_anchor_vector.json"
    );
    if std::env::var("VOA_WRITE_VECTOR").is_ok() {
        std::fs::write(path, serde_json::to_string_pretty(&want).unwrap() + "\n").unwrap();
    }
    let got: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(path).expect("pinned vector")).unwrap();
    assert_eq!(
        got, want,
        "regenerate with VOA_WRITE_VECTOR=1 only on an intended format change"
    );
    let oks: Vec<bool> = want["cases"]
        .as_array()
        .unwrap()
        .iter()
        .map(|c| c["ok"].as_bool().unwrap())
        .collect();
    assert_eq!(oks, vec![true, false, false, false, false]);
}
