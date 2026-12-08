//! VOA bench guest. Reads one scenario from stdin, runs it with cycle-tracker markers around each phase, and
//! commits its outputs so no phase can be optimised away. Scenario wire format: see bench/host.
//!
//! Research only. Every input it does not verify itself is committed as a public value, so a verifier (here, the
//! host's integration run) can check it against what it trusts: the prior VOA state, the consumed-outpoint root
//! and the header-chain anchor. A successor reflection guest would bind those through its chained digest instead.
#![no_main]
zkm_zkvm::entrypoint!(main);

use cxfer_core::burn_deposit::{self, ProvenanceBlob};
use provenance_voa::*;

fn rd() -> Vec<u8> {
    zkm_zkvm::io::read_vec()
}
fn a32(v: &[u8]) -> [u8; 32] {
    v.try_into().expect("32 bytes")
}
fn headers(b: &[u8]) -> Vec<Vec<u8>> {
    assert!(b.len() % 80 == 0);
    b.chunks(80).map(|c| c.to_vec()).collect()
}
fn path(b: &[u8], i: &mut usize) -> Vec<[u8; 32]> {
    let n = u32::from_le_bytes(b[*i..*i + 4].try_into().unwrap()) as usize;
    *i += 4;
    let v = (0..n)
        .map(|k| a32(&b[*i + 32 * k..*i + 32 * k + 32]))
        .collect();
    *i += 32 * n;
    v
}
fn take32(b: &[u8], i: &mut usize) -> [u8; 32] {
    let v = a32(&b[*i..*i + 32]);
    *i += 32;
    v
}
fn take64(b: &[u8], i: &mut usize) -> u64 {
    let v = u64::from_le_bytes(b[*i..*i + 8].try_into().unwrap());
    *i += 8;
    v
}
/// Fold witnesses: n(u32) ‖ (tag(u8) ‖ fields)×n; tag 0 = Insert, 1 = Present.
fn fold_witnesses(b: &[u8]) -> Vec<Vec<VoaFoldWitness>> {
    let mut i = 0;
    let lists = u32::from_le_bytes(b[0..4].try_into().unwrap()) as usize;
    i += 4;
    let mut out = Vec::new();
    for _ in 0..lists {
        let n = u32::from_le_bytes(b[i..i + 4].try_into().unwrap()) as usize;
        i += 4;
        let mut v = Vec::with_capacity(n);
        for _ in 0..n {
            let tag = b[i];
            i += 1;
            v.push(if tag == 0 {
                VoaFoldWitness::Insert {
                    low_key: take32(b, &mut i),
                    low_next: take32(b, &mut i),
                    low_value: take32(b, &mut i),
                    low_index: take64(b, &mut i),
                    low_path: path(b, &mut i),
                    new_path: path(b, &mut i),
                }
            } else {
                VoaFoldWitness::Present {
                    next: take32(b, &mut i),
                    index: take64(b, &mut i),
                    path: path(b, &mut i),
                }
            });
        }
        out.push(v);
    }
    assert_eq!(i, b.len());
    out
}
fn etch_of(pb: &ProvenanceBlob) -> EtchWitness {
    EtchWitness {
        tx: pb.etch_tx.clone(),
        index: pb.etch_index,
        siblings: pb.etch_siblings.clone(),
        wtxid_siblings: pb.etch_wtxid_siblings.clone(),
        coinbase: pb.etch_coinbase.clone(),
        coinbase_txid_siblings: pb.etch_cb_txid_siblings.clone(),
    }
}
fn roots_of(h: &[Vec<u8>]) -> ConfirmedRoots {
    let refs: Vec<&[u8]> = h.iter().map(|x| x.as_slice()).collect();
    ConfirmedRoots::from_header_chain(&refs, &anchor_of(h)).expect("header chain")
}
/// The chain's tip hash. Not authenticated here (a successor guest takes it from the relay-attested tip); it is
/// committed so the verifier can compare it with the tip it trusts.
fn anchor_of(h: &[Vec<u8>]) -> [u8; 32] {
    cxfer_core::bitcoin::double_sha256(h.last().unwrap())
}

pub fn main() {
    let mode = rd()[0];
    let asset = a32(&rd());
    let hdr = headers(&rd());
    match mode {
        // Full DAG from C_0: today's verify_provenance_leaves, then the same walk through accept_burn_anchored.
        0 => {
            let blob = rd();
            let burned = a32(&rd());
            println!("cycle-tracker-report-start: parse");
            let pb = ProvenanceBlob::parse(&blob).expect("blob");
            println!("cycle-tracker-report-end: parse");
            println!("cycle-tracker-report-start: headers");
            let roots = roots_of(&hdr);
            println!("cycle-tracker-report-end: headers");
            println!("cycle-tracker-report-start: etch");
            let base = BaseLeaves::from_etch(&asset, &etch_of(&pb), &roots).expect("C_0");
            println!("cycle-tracker-report-end: etch");
            println!("cycle-tracker-report-start: dag_today");
            let ch =
                burn_deposit::verify_provenance_leaves(&asset, base.leaves(), &burned, &pb.prov)
                    .expect("dag");
            println!("cycle-tracker-report-end: dag_today");
            println!("cycle-tracker-report-start: dag_voa");
            let (ch2, ents) = accept_burn_anchored(
                &asset,
                &base,
                &[0u8; 32],
                &[0u8; 32],
                &[],
                &burned,
                &pb.prov,
                &roots,
            )
            .expect("accept");
            println!("cycle-tracker-report-end: dag_voa");
            assert_eq!(ch, ch2);
            zkm_zkvm::io::commit_slice(&ch);
            zkm_zkvm::io::commit_slice(&(ents.entries().len() as u32).to_le_bytes());
            zkm_zkvm::io::commit_slice(&anchor_of(&hdr));
        }
        // Anchored burn: the walk from VOA anchors only.
        1 => {
            let voa_root = a32(&rd());
            let consumed = a32(&rd());
            let anchors_b = rd();
            let blob = rd();
            let burned = a32(&rd());
            println!("cycle-tracker-report-start: parse");
            let anchors = parse_anchors(&anchors_b).expect("anchors");
            let pb = ProvenanceBlob::parse(&blob).expect("blob");
            println!("cycle-tracker-report-end: parse");
            println!("cycle-tracker-report-start: headers");
            let roots = roots_of(&hdr);
            println!("cycle-tracker-report-end: headers");
            println!("cycle-tracker-report-start: anchors_only");
            let leaves = verify_anchors(&asset, &voa_root, &consumed, &anchors).expect("anchors");
            println!("cycle-tracker-report-end: anchors_only");
            assert_eq!(leaves.len(), anchors.len());
            println!("cycle-tracker-report-start: accept");
            let (ch, _) = accept_burn_anchored(
                &asset,
                &BaseLeaves::none(),
                &voa_root,
                &consumed,
                &anchors,
                &burned,
                &pb.prov,
                &roots,
            )
            .expect("accept");
            println!("cycle-tracker-report-end: accept");
            // Public values: voa_root ‖ consumed_root ‖ header anchor ‖ burned commitment hash.
            zkm_zkvm::io::commit_slice(&voa_root);
            zkm_zkvm::io::commit_slice(&consumed);
            zkm_zkvm::io::commit_slice(&anchor_of(&hdr));
            zkm_zkvm::io::commit_slice(&ch);
        }
        // Checkpoint batch: verify + fold into the VOA, all or nothing.
        2 => {
            let etch_blob = rd();
            let root = a32(&rd());
            let count = u64::from_le_bytes(rd()[..8].try_into().unwrap());
            let consumed = a32(&rd());
            let cps_b = rd();
            let fws_b = rd();
            println!("cycle-tracker-report-start: parse");
            let cps = parse_checkpoints(&cps_b).expect("checkpoints");
            let fws = fold_witnesses(&fws_b);
            println!("cycle-tracker-report-end: parse");
            println!("cycle-tracker-report-start: headers");
            let roots = roots_of(&hdr);
            println!("cycle-tracker-report-end: headers");
            println!("cycle-tracker-report-start: etch");
            let base = if etch_blob.is_empty() {
                BaseLeaves::none()
            } else {
                BaseLeaves::from_etch(
                    &asset,
                    &etch_of(&ProvenanceBlob::parse(&etch_blob).expect("etch")),
                    &roots,
                )
                .expect("C_0")
            };
            println!("cycle-tracker-report-end: etch");
            let start = VoaState { root, count };
            // Split view (each checkpoint verified, then folded), on a copy.
            let mut s = start;
            println!("cycle-tracker-report-start: cp_verify");
            let mut verified = Vec::new();
            {
                // verify against the state each prior checkpoint left: fold between verifies, but count only verify here
                let mut probe = start;
                for (cp, ws) in cps.iter().zip(&fws) {
                    let v = verify_checkpoint(&asset, &base, &probe.root, &consumed, cp, &roots)
                        .expect("verify");
                    fold_verified(&mut probe, &v, ws).expect("probe fold");
                    verified.push(v);
                }
            }
            println!("cycle-tracker-report-end: cp_verify");
            println!("cycle-tracker-report-start: voa_fold");
            for (v, ws) in verified.iter().zip(&fws) {
                fold_verified(&mut s, v, ws).expect("fold");
            }
            println!("cycle-tracker-report-end: voa_fold");
            // The production entry point, end to end.
            let mut t = start;
            println!("cycle-tracker-report-start: apply_checkpoints");
            apply_checkpoints(
                &mut t,
                &asset,
                &base,
                &consumed,
                &cps,
                &fws,
                &BatchBudget::default(),
                &roots,
            )
            .expect("apply");
            println!("cycle-tracker-report-end: apply_checkpoints");
            assert_eq!(s, t);
            // Public values: prior root ‖ prior count ‖ consumed_root ‖ header anchor ‖ new root ‖ new count.
            zkm_zkvm::io::commit_slice(&start.root);
            zkm_zkvm::io::commit_slice(&start.count.to_le_bytes());
            zkm_zkvm::io::commit_slice(&consumed);
            zkm_zkvm::io::commit_slice(&anchor_of(&hdr));
            zkm_zkvm::io::commit_slice(&t.root);
            zkm_zkvm::io::commit_slice(&t.count.to_le_bytes());
        }
        // Cold/warm probe: the same 1-hop anchored burn verified twice in one execution. The difference is the
        // one-time memoised setup (BP+ generator table, NUMS H) that the first crypto call in any guest pays.
        3 => {
            let voa_root = a32(&rd());
            let consumed = a32(&rd());
            let anchors = parse_anchors(&rd()).expect("anchors");
            let pb = ProvenanceBlob::parse(&rd()).expect("blob");
            let burned = a32(&rd());
            let roots = roots_of(&hdr);
            println!("cycle-tracker-report-start: cold");
            let (a, _) = accept_burn_anchored(
                &asset,
                &BaseLeaves::none(),
                &voa_root,
                &consumed,
                &anchors,
                &burned,
                &pb.prov,
                &roots,
            )
            .expect("cold");
            println!("cycle-tracker-report-end: cold");
            println!("cycle-tracker-report-start: warm");
            let (b, _) = accept_burn_anchored(
                &asset,
                &BaseLeaves::none(),
                &voa_root,
                &consumed,
                &anchors,
                &burned,
                &pb.prov,
                &roots,
            )
            .expect("warm");
            println!("cycle-tracker-report-end: warm");
            assert_eq!(a, b);
            zkm_zkvm::io::commit_slice(&a);
        }
        // Etch probe: C_0 verified twice; the second is the etch's own cost with the setup already paid.
        4 => {
            let pb = ProvenanceBlob::parse(&rd()).expect("etch");
            let roots = roots_of(&hdr);
            println!("cycle-tracker-report-start: etch_cold");
            let x = BaseLeaves::from_etch(&asset, &etch_of(&pb), &roots).expect("C_0");
            println!("cycle-tracker-report-end: etch_cold");
            println!("cycle-tracker-report-start: etch_warm");
            let y = BaseLeaves::from_etch(&asset, &etch_of(&pb), &roots).expect("C_0");
            println!("cycle-tracker-report-end: etch_warm");
            assert_eq!(x, y);
            zkm_zkvm::io::commit_slice(&x.leaves()[0].1);
        }
        _ => panic!("mode"),
    }
}
