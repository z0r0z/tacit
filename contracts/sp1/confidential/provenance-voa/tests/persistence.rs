//! Cross-batch persistence on the authentic 258-transfer chain (docs/STUCK-TAC-VOA.md §6.1, §8).
//!
//! Between batches the reflection keeps only what its digest commits: `VoaState { root, count }`. Each batch
//! below starts from that pair alone, with witnesses built by an indexer mirror that is itself rebuilt from its
//! persisted log, as a restarted indexer would be. A generational rebase sits between two batches, and the
//! fast lane's consumed set grows between them.

mod common;

use common::*;
use cxfer_core::ImtAccumulator;
use provenance_voa::*;
use std::sync::OnceLock;

fn chain() -> &'static Chain {
    static C: OnceLock<Chain> = OnceLock::new();
    C.get_or_init(long_history)
}

fn entries(a: usize, b: usize) -> Vec<VoaEntry> {
    (a..=b).map(|k| chain().entry(k)).collect()
}

/// The committed pair is all a batch resumes from: serialize it the way a digest field would carry it.
fn persist(st: &VoaState) -> ([u8; 32], [u8; 32]) {
    st.digest_fields()
}
fn resume(f: ([u8; 32], [u8; 32])) -> VoaState {
    VoaState {
        root: f.0,
        count: u64::from_be_bytes(f.1[24..].try_into().unwrap()),
    }
}

/// One checkpoint batch, planned on a clone of the mirror; the clone replaces the mirror only on success.
fn batch(
    mirror: &mut VoaAccumulator,
    st: &mut VoaState,
    base: &BaseLeaves,
    consumed: &ImtAccumulator,
    a: usize,
    b: usize,
    anchor_at: Option<usize>,
) -> Result<u64, &'static str> {
    let ch = chain();
    let anchors = match anchor_at {
        Some(k) => vec![mirror
            .anchor_witness(&ch.entry(k), consumed)
            .ok_or("no anchor witness")?],
        None => vec![],
    };
    let mut plan = mirror.clone();
    let ws = plan.fold_witnesses(&entries(a, b));
    let cp = Checkpoint {
        sink_txid: ch.hop(b).block.txid,
        sink_vout: 0,
        prov: ch.witnesses(a, b),
        anchors,
    };
    let n = apply_checkpoints(
        st,
        &ch.asset,
        base,
        &consumed_root(consumed),
        &[cp],
        &[ws],
        &BatchBudget::default(),
        &ch.roots(),
    )?;
    *mirror = plan;
    Ok(n)
}

#[test]
fn checkpoints_persist_across_batches_restarts_and_a_rebase() {
    let ch = chain();
    let roots = ch.roots();
    let base = BaseLeaves::from_etch(&ch.asset, &ch.etch_witness(), &roots).unwrap();
    let mut consumed = ImtAccumulator::new();

    // Batch 1: transfers 1..=128 from C_0. Only (root, count) survives it; the indexer persists its log.
    let mut mirror = VoaAccumulator::new();
    let mut st = VoaState::genesis();
    assert_eq!(
        batch(&mut mirror, &mut st, &base, &consumed, 1, 128, None),
        Ok(128)
    );
    let committed = persist(&st);
    let log: Vec<VoaEntry> = mirror.log().to_vec();
    let stale_a128 = mirror.anchor_witness(&ch.entry(128), &consumed).unwrap();
    drop(mirror);

    // Between batches: a generational rebase, and an unrelated outpoint consumed on the fast lane.
    let mut st = resume(committed);
    st.rebase();
    assert_eq!(
        persist(&st),
        committed,
        "the rebase carries the VOA unchanged"
    );
    consumed.insert(&h(0xC0_5E));

    // Batch 2: a restarted indexer rebuilds its mirror from the log, and it matches the committed pair exactly.
    let mut mirror = VoaAccumulator::from_log(&log);
    assert_eq!(mirror.state(), st);
    // The anchor witness built in batch 1 does not verify against batch 2's consumed root (the set grew), so
    // witnesses are rebuilt each batch; the rebuilt one does.
    assert!(verify_anchor(&ch.asset, &st.root, &consumed_root(&consumed), &stale_a128).is_none());
    assert!(mirror.anchor_witness(&ch.entry(128), &consumed).is_some());
    assert_eq!(
        batch(
            &mut mirror,
            &mut st,
            &BaseLeaves::none(),
            &consumed,
            129,
            256,
            Some(128)
        ),
        Ok(128)
    );
    assert_eq!(mirror.state(), st);
    let committed2 = persist(&st);

    // An anchor witness from before batch 2's inserts no longer verifies against the advanced root.
    let old_tree_a128 = VoaAccumulator::from_log(&log)
        .anchor_witness(&ch.entry(128), &consumed)
        .unwrap();
    assert!(verify_anchor(
        &ch.asset,
        &st.root,
        &consumed_root(&consumed),
        &old_tree_a128
    )
    .is_none());

    // Batch 3: the burn of transfer 258, anchored at 256, from the committed pair alone.
    let st = resume(committed2);
    let mirror = VoaAccumulator::from_log(mirror.log());
    assert_eq!(mirror.state(), st);
    let a256 = mirror.anchor_witness(&ch.entry(256), &consumed).unwrap();
    let (got, v) = accept_burn_anchored(
        &ch.asset,
        &BaseLeaves::none(),
        &st.root,
        &consumed_root(&consumed),
        &[a256],
        &ch.hop(258).out_op(),
        &ch.witnesses(257, 258),
        &roots,
    )
    .expect("burn three batches later");
    assert_eq!(got, ch.hop(258).out_ch());
    assert_eq!(v.entries().len(), 2);
}

#[test]
fn a_failed_batch_leaves_both_the_state_and_the_planned_mirror_unchanged() {
    let ch = chain();
    let roots = ch.roots();
    let base = BaseLeaves::from_etch(&ch.asset, &ch.etch_witness(), &roots).unwrap();
    let consumed = ImtAccumulator::new();
    let mut mirror = VoaAccumulator::new();
    let mut st = VoaState::genesis();
    assert_eq!(
        batch(&mut mirror, &mut st, &base, &consumed, 1, 20, None),
        Ok(20)
    );
    let (before_st, before_log) = (st, mirror.log().to_vec());
    // Transfers 21..=40 with no anchor and no C_0 reach: the batch fails.
    assert!(batch(
        &mut mirror,
        &mut st,
        &BaseLeaves::none(),
        &consumed,
        21,
        40,
        None
    )
    .is_err());
    assert_eq!(st, before_st);
    assert_eq!(mirror.log(), &before_log[..]);
    assert_eq!(
        mirror.state(),
        st,
        "mirror and committed state still agree, so the next batch can be planned"
    );
    assert_eq!(
        batch(
            &mut mirror,
            &mut st,
            &BaseLeaves::none(),
            &consumed,
            21,
            40,
            Some(20)
        ),
        Ok(20)
    );
}

#[test]
fn a_burn_rebuilds_its_anchors_from_whatever_the_voa_holds_in_each_batch() {
    // A pending burn-deposit (fold_burn_deposit) is completed in a later batch with witnesses rebuilt against
    // that batch's VOA. The same burn of transfer 258 walks 58 transfers before transfers 201..=256 are
    // checkpointed, and 2 after.
    let ch = chain();
    let roots = ch.roots();
    let base = BaseLeaves::from_etch(&ch.asset, &ch.etch_witness(), &roots).unwrap();
    let consumed = ImtAccumulator::new();
    let cr = consumed_root(&consumed);
    let mut mirror = VoaAccumulator::new();
    let mut st = VoaState::genesis();
    assert_eq!(
        batch(&mut mirror, &mut st, &base, &consumed, 1, 200, None),
        Ok(200)
    );
    // Batch k: transfer 256's output is not in the VOA yet, so no anchor exists and the walk from 200 is too far.
    assert!(mirror.anchor_witness(&ch.entry(256), &consumed).is_none());
    let a200 = mirror.anchor_witness(&ch.entry(200), &consumed).unwrap();
    assert!(
        accept_burn_anchored(
            &ch.asset,
            &BaseLeaves::none(),
            &st.root,
            &cr,
            &[a200],
            &ch.hop(258).out_op(),
            &ch.witnesses(201, 258),
            &roots
        )
        .is_ok(),
        "58 transfers from 200 fit the cap: this burn completes even now"
    );
    // Batch k+1: after transfers 201..=256 are checkpointed, the same burn needs only two transfers.
    assert_eq!(
        batch(
            &mut mirror,
            &mut st,
            &BaseLeaves::none(),
            &consumed,
            201,
            256,
            Some(200)
        ),
        Ok(56)
    );
    let a256 = mirror.anchor_witness(&ch.entry(256), &consumed).unwrap();
    assert!(accept_burn_anchored(
        &ch.asset,
        &BaseLeaves::none(),
        &st.root,
        &cr,
        &[a256],
        &ch.hop(258).out_op(),
        &ch.witnesses(257, 258),
        &roots
    )
    .is_ok());
}

#[test]
fn the_root_depends_on_insertion_order_so_the_log_must_keep_it() {
    let es = entries(1, 30);
    let forward = VoaAccumulator::from_log(&es).state();
    let mut rev = es.clone();
    rev.reverse();
    let backward = VoaAccumulator::from_log(&rev).state();
    assert_eq!(forward.count, backward.count);
    assert_ne!(
        forward.root, backward.root,
        "same set, different order, different root"
    );
    // A log with a repeat rebuilds the same state as without it.
    let mut dup = es.clone();
    dup.insert(10, es[3]);
    assert_eq!(VoaAccumulator::from_log(&dup).state(), forward);
}
