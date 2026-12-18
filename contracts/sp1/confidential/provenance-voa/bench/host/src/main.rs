//! VOA bench host: rebuilds the authentic 258-transfer chain (fixtures/voa_long_history.txt) with the crate's
//! own test helpers, feeds each scenario to bench/guest in SP1's executor, and prints cycles per phase and
//! witness bytes as JSON lines. Execution only: no proof is generated, so nothing here is a proving time.
//!
//!   VOA_BENCH_ELF=<guest elf> cargo run --release            (all scenarios)
//!   VOA_BENCH_ELF=<guest elf> cargo run --release -- full 64 (one scenario)
//!   cargo run --release -- calib <reflection-prover ELF> <reflection_input.json>
//!
//! Uses SP1's light node (`.mock()`): the same executor as `.cpu()` without the proving setup, which does not
//! fit in 8 GB. Cycle counts are the executor's, independent of the client.

#[path = "../../../tests/common/mod.rs"]
mod common;

use common::*;
use cxfer_core::burn_deposit::ProvenanceBlob;
use cxfer_core::ImtAccumulator;
use provenance_voa::*;
use sp1_sdk::{
    blocking::{Prover, ProverClient},
    Elf, SP1Stdin,
};
use std::time::Instant;

fn blob(ch: &Chain, a: usize, b: usize, with_etch: bool) -> Vec<u8> {
    let e = ch.etch_witness();
    ProvenanceBlob {
        etch_tx: if with_etch { e.tx } else { vec![] },
        etch_index: if with_etch { e.index } else { 0 },
        etch_siblings: if with_etch { e.siblings } else { vec![] },
        etch_wtxid_siblings: if with_etch { e.wtxid_siblings } else { vec![] },
        etch_coinbase: if with_etch { e.coinbase } else { vec![] },
        etch_cb_txid_siblings: if with_etch {
            e.coinbase_txid_siblings
        } else {
            vec![]
        },
        cmints: vec![],
        prov: if a == 0 { vec![] } else { ch.witnesses(a, b) },
        pool_memberships: vec![],
    }
    .serialize()
}

fn headers(ch: &Chain, a: usize, b: usize) -> Vec<u8> {
    ch.headers[a..=b].concat()
}

fn put_path(o: &mut Vec<u8>, p: &[[u8; 32]]) {
    o.extend_from_slice(&(p.len() as u32).to_le_bytes());
    for x in p {
        o.extend_from_slice(x);
    }
}

fn fold_bytes(lists: &[Vec<VoaFoldWitness>]) -> Vec<u8> {
    let mut o = (lists.len() as u32).to_le_bytes().to_vec();
    for l in lists {
        o.extend_from_slice(&(l.len() as u32).to_le_bytes());
        for w in l {
            match w {
                VoaFoldWitness::Insert {
                    low_key,
                    low_next,
                    low_value,
                    low_index,
                    low_path,
                    new_path,
                } => {
                    o.push(0);
                    o.extend_from_slice(low_key);
                    o.extend_from_slice(low_next);
                    o.extend_from_slice(low_value);
                    o.extend_from_slice(&low_index.to_le_bytes());
                    put_path(&mut o, low_path);
                    put_path(&mut o, new_path);
                }
                VoaFoldWitness::Present { next, index, path } => {
                    o.push(1);
                    o.extend_from_slice(next);
                    o.extend_from_slice(&index.to_le_bytes());
                    put_path(&mut o, path);
                }
            }
        }
    }
    o
}

struct Run {
    name: String,
    parts: Vec<(&'static str, Vec<u8>)>,
}

/// Execute a run; Ok(public values) on a clean exit, Err on a guest panic (no proof would exist).
fn try_exec(client: &impl Prover, elf: &'static [u8], r: &Run) -> Result<Vec<u8>, String> {
    let mut s = SP1Stdin::new();
    for (_, v) in &r.parts {
        s.write_vec(v.clone());
    }
    match client.execute(Elf::Static(elf), s).run() {
        Ok((pv, rep)) if rep.exit_code == 0 => Ok(pv.as_slice().to_vec()),
        Ok((_, rep)) => Err(format!("exit code {}", rep.exit_code)),
        Err(e) => Err(e.to_string()),
    }
}

fn exec(client: &impl Prover, elf: &'static [u8], r: Run) {
    let mut s = SP1Stdin::new();
    let mut sizes = serde_json::Map::new();
    let mut total = 0usize;
    for (k, v) in &r.parts {
        total += v.len();
        sizes.insert(k.to_string(), v.len().into());
        s.write_vec(v.clone());
    }
    let t = Instant::now();
    let (_pv, rep) = client
        .execute(Elf::Static(elf), s)
        .run()
        .expect("execute failed");
    let ms = t.elapsed().as_millis();
    let mut tr: Vec<_> = rep
        .cycle_tracker
        .iter()
        .map(|(k, v)| (k.clone(), *v))
        .collect();
    tr.sort();
    let tracker: serde_json::Map<_, _> = tr.into_iter().map(|(k, v)| (k, v.into())).collect();
    println!(
        "{}",
        serde_json::json!({
            "scenario": r.name, "total_cycles": rep.total_instruction_count(),
            "syscalls": rep.total_syscall_count(), "phases": tracker,
            "stdin_bytes": total, "bytes": sizes, "host_exec_ms": ms
        })
    );
}

fn full(ch: &Chain, n: usize) -> Run {
    Run {
        name: format!("full_dag_{n}"),
        parts: vec![
            ("mode", vec![0]),
            ("asset", ch.asset.to_vec()),
            ("headers", headers(ch, 0, n)),
            ("blob", blob(ch, 1, n, true)),
            ("burned", ch.hop(n).out_op().to_vec()),
        ],
    }
}

/// Burn of hop `k + m`'s output, walking hops k+1..=k+m from an anchor at hop k's output (VOA holds 1..=k).
fn anchored(ch: &Chain, k: usize, m: usize) -> Run {
    let (c, cr) = empty_consumed();
    let mut acc = VoaAccumulator::new();
    let es: Vec<VoaEntry> = (1..=k).map(|i| ch.entry(i)).collect();
    acc.fold_witnesses(&es);
    let a = acc.anchor_witness(&ch.entry(k), &c).expect("anchor");
    Run {
        name: format!("anchored_walk_{m}"),
        parts: vec![
            ("mode", vec![1]),
            ("asset", ch.asset.to_vec()),
            ("headers", headers(ch, k + 1, k + m)),
            ("voa_root", acc.state().root.to_vec()),
            ("consumed_root", cr.to_vec()),
            ("anchors", serialize_anchors(&[a])),
            ("blob", blob(ch, k + 1, k + m, false)),
            ("burned", ch.hop(k + m).out_op().to_vec()),
        ],
    }
}

/// One batch of checkpoints over hops 1..=last, split at `cuts` (each chunk after the first anchors at the
/// previous chunk's last output). `pre` > 0 starts from a VOA already holding 1..=pre and anchors chunk one there.
fn checkpoints(ch: &Chain, pre: usize, chunks: &[usize], name: &str) -> Run {
    let (c, cr) = empty_consumed();
    let mut acc = VoaAccumulator::new();
    let pre_es: Vec<VoaEntry> = (1..=pre).map(|i| ch.entry(i)).collect();
    acc.fold_witnesses(&pre_es);
    let start = acc.state();
    let mut cps = Vec::new();
    let mut fws = Vec::new();
    let mut lo = pre + 1;
    for &len in chunks {
        let hi = lo + len - 1;
        let anchors = if lo == 1 {
            vec![]
        } else {
            vec![acc.anchor_witness(&ch.entry(lo - 1), &c).unwrap()]
        };
        let es: Vec<VoaEntry> = (lo..=hi).map(|i| ch.entry(i)).collect();
        fws.push(acc.fold_witnesses(&es));
        cps.push(Checkpoint {
            sink_txid: ch.hop(hi).block.txid,
            sink_vout: 0,
            prov: ch.witnesses(lo, hi),
            anchors,
        });
        lo = hi + 1;
    }
    let last = lo - 1;
    let with_etch = pre == 0;
    Run {
        name: name.to_string(),
        parts: vec![
            ("mode", vec![2]),
            ("asset", ch.asset.to_vec()),
            (
                "headers",
                headers(ch, if with_etch { 0 } else { pre + 1 }, last),
            ),
            (
                "etch_blob",
                if with_etch {
                    blob(ch, 0, 0, true)
                } else {
                    vec![]
                },
            ),
            ("voa_root", start.root.to_vec()),
            ("voa_count", start.count.to_le_bytes().to_vec()),
            ("consumed_root", cr.to_vec()),
            ("checkpoints", serialize_checkpoints(&cps)),
            ("fold_witnesses", fold_bytes(&fws)),
        ],
    }
}

/// A checkpoint batch from an explicit starting state (the previous batch's committed output).
fn cp_batch(
    ch: &Chain,
    start: VoaState,
    acc: &mut VoaAccumulator,
    consumed: &ImtAccumulator,
    lo: usize,
    hi: usize,
    anchor_at: Option<usize>,
) -> Run {
    let cr = consumed_root(consumed);
    let anchors = anchor_at
        .map(|k| vec![acc.anchor_witness(&ch.entry(k), consumed).expect("anchor")])
        .unwrap_or_default();
    let es: Vec<VoaEntry> = (lo..=hi).map(|i| ch.entry(i)).collect();
    let fws = vec![acc.fold_witnesses(&es)];
    let cps = vec![Checkpoint {
        sink_txid: ch.hop(hi).block.txid,
        sink_vout: 0,
        prov: ch.witnesses(lo, hi),
        anchors,
    }];
    let with_etch = anchor_at.is_none();
    Run {
        name: format!("cp_{lo}_{hi}"),
        parts: vec![
            ("mode", vec![2]),
            ("asset", ch.asset.to_vec()),
            ("headers", headers(ch, if with_etch { 0 } else { lo }, hi)),
            (
                "etch_blob",
                if with_etch {
                    blob(ch, 0, 0, true)
                } else {
                    vec![]
                },
            ),
            ("voa_root", start.root.to_vec()),
            ("voa_count", start.count.to_le_bytes().to_vec()),
            ("consumed_root", cr.to_vec()),
            ("checkpoints", serialize_checkpoints(&cps)),
            ("fold_witnesses", fold_bytes(&fws)),
        ],
    }
}

fn burn_run(
    ch: &Chain,
    root: [u8; 32],
    cr: [u8; 32],
    a: AnchorWitness,
    lo: usize,
    hi: usize,
) -> Run {
    Run {
        name: format!("burn_{lo}_{hi}"),
        parts: vec![
            ("mode", vec![1]),
            ("asset", ch.asset.to_vec()),
            ("headers", headers(ch, lo, hi)),
            ("voa_root", root.to_vec()),
            ("consumed_root", cr.to_vec()),
            ("anchors", serialize_anchors(&[a])),
            ("blob", blob(ch, lo, hi, false)),
            ("burned", ch.hop(hi).out_op().to_vec()),
        ],
    }
}

/// A checkpoint batch's public values: prior state, consumed root, header anchor, new state.
struct BatchPv {
    prior: VoaState,
    consumed: [u8; 32],
    anchor: [u8; 32],
    new: VoaState,
}

fn batch_pv(pv: &[u8]) -> BatchPv {
    assert_eq!(pv.len(), 144, "checkpoint public values");
    let st = |o: usize| VoaState {
        root: pv[o..o + 32].try_into().unwrap(),
        count: u64::from_le_bytes(pv[o + 32..o + 40].try_into().unwrap()),
    };
    BatchPv {
        prior: st(0),
        consumed: pv[40..72].try_into().unwrap(),
        anchor: pv[72..104].try_into().unwrap(),
        new: st(104),
    }
}

fn tip(ch: &Chain, k: usize) -> [u8; 32] {
    cxfer_core::bitcoin::double_sha256(&ch.headers[k])
}

/// Successor-generation flow in the zkVM, every acceptance by the real verifiers. The guest authenticates
/// nothing it is handed as prior state, consumed root or header anchor; it commits them. This function plays the
/// verifier that a successor's chained digest would be: every check below reads the guest's public values only,
/// and compares them with what the verifier already trusts (genesis, the previous batch's committed output, the
/// current consumed root, the attested tip). The indexer mirror is compared separately, as agreement, not trust.
fn integration(client: &impl Prover, elf: &'static [u8], ch: &Chain) {
    let report = |name: &str, ok: bool, detail: String| {
        println!(
            "{}",
            serde_json::json!({ "integration": name, "pass": ok, "detail": detail })
        );
        assert!(ok, "integration check failed: {name}");
    };
    let (c_empty, cr_empty) = empty_consumed();
    let mut acc = VoaAccumulator::new();

    // Batch A: checkpoint 1..=200 from C_0 at genesis.
    let ra = cp_batch(ch, VoaState::genesis(), &mut acc, &c_empty, 1, 200, None);
    let a = batch_pv(&try_exec(client, elf, &ra).expect("batch A"));
    report(
        "batch_A_prior_is_genesis",
        a.prior == VoaState::genesis(),
        String::new(),
    );
    report(
        "batch_A_consumed_root_is_current",
        a.consumed == cr_empty,
        String::new(),
    );
    report(
        "batch_A_anchor_is_attested_tip",
        a.anchor == tip(ch, 200),
        String::new(),
    );
    report(
        "batch_A_state_matches_indexer",
        a.new == acc.state(),
        format!("count={}", a.new.count),
    );
    let acc_a = acc.clone();

    // A failed batch B (one fold witness corrupted): the guest panics, so no proof and no state change.
    let mut bad = acc.clone();
    let mut rb_bad = cp_batch(ch, a.new, &mut bad, &c_empty, 201, 256, Some(200));
    let fw = rb_bad
        .parts
        .iter_mut()
        .find(|(k, _)| *k == "fold_witnesses")
        .unwrap();
    let n = fw.1.len();
    fw.1[n - 1] ^= 1;
    let r = try_exec(client, elf, &rb_bad);
    report(
        "failed_batch_rejected",
        r.is_err(),
        r.err().unwrap_or_default().chars().take(80).collect(),
    );

    // A batch B presented from a forged prior state is executed by the guest (it does not authenticate prior
    // state) but its committed prior does not match A's committed output, so the verifier refuses it.
    // The forged prior: a VOA missing entry 1, otherwise consistent, so batch B verifies against it.
    let mut alt = VoaAccumulator::new();
    let es3: Vec<VoaEntry> = (2..=200).map(|i| ch.entry(i)).collect();
    alt.fold_witnesses(&es3);
    let alt_state = alt.state();
    let rb_forged = cp_batch(ch, alt_state, &mut alt, &c_empty, 201, 256, Some(200));
    match try_exec(client, elf, &rb_forged) {
        Ok(pv) => {
            let f = batch_pv(&pv);
            report(
                "forged_prior_executes_but_is_refused_by_continuity",
                f.prior != a.new,
                "guest commits the forged prior; verifier compares with A".into(),
            );
        }
        Err(e) => report(
            "forged_prior_executes_but_is_refused_by_continuity",
            true,
            format!("guest refused: {e}"),
        ),
    }

    // Burn before its checkpoint exists: anchor at 256 is not in the VOA after batch A only.
    let mut ahead = acc_a.clone();
    let e: Vec<VoaEntry> = (201..=256).map(|i| ch.entry(i)).collect();
    ahead.fold_witnesses(&e);
    let a256_future = ahead.anchor_witness(&ch.entry(256), &c_empty).unwrap();
    let r = try_exec(
        client,
        elf,
        &burn_run(ch, a.new.root, cr_empty, a256_future, 257, 258),
    );
    report("burn_before_checkpoint_rejected", r.is_err(), String::new());

    // Batch B from A's committed state (the failed attempt left A intact): 201..=256 anchored at 200.
    let rb = cp_batch(ch, a.new, &mut acc, &c_empty, 201, 256, Some(200));
    let b = batch_pv(&try_exec(client, elf, &rb).expect("batch B"));
    report("batch_B_prior_is_A_output", b.prior == a.new, String::new());
    report(
        "batch_B_anchor_is_attested_tip",
        b.anchor == tip(ch, 256),
        String::new(),
    );
    report(
        "batch_B_state_matches_indexer",
        b.new == acc.state(),
        format!("count={}", b.new.count),
    );

    // Anchored burn of 258 after B: walks 257..=258 from 256.
    let a256 = acc.anchor_witness(&ch.entry(256), &c_empty).unwrap();
    let pv = try_exec(
        client,
        elf,
        &burn_run(ch, b.new.root, cr_empty, a256.clone(), 257, 258),
    )
    .expect("burn");
    report(
        "burn_voa_root_is_B_output",
        pv[0..32] == b.new.root,
        String::new(),
    );
    report(
        "burn_consumed_root_is_current",
        pv[32..64] == cr_empty,
        String::new(),
    );
    report(
        "burn_anchor_is_attested_tip",
        pv[64..96] == tip(ch, 258),
        String::new(),
    );
    report(
        "anchored_burn_accepted",
        pv[96..128] == ch.hop(258).out_ch(),
        "commitment hash = hop 258 output".into(),
    );

    // Consumed set: the fast lane has consumed hop 256's outpoint. The indexer cannot build a non-membership
    // witness, and the stale one (against the empty set) fails against the current consumed root.
    let mut c_used = ImtAccumulator::new();
    c_used.insert(&ch.hop(256).out_op());
    let none = acc.anchor_witness(&ch.entry(256), &c_used);
    report("consumed_anchor_unbuildable", none.is_none(), String::new());
    let r = try_exec(
        client,
        elf,
        &burn_run(
            ch,
            b.new.root,
            consumed_root(&c_used),
            a256.clone(),
            257,
            258,
        ),
    );
    report(
        "consumed_anchor_rejected_in_guest",
        r.is_err(),
        String::new(),
    );
    // And a burn that presents the stale (empty) consumed root executes, but commits that root, which the
    // verifier compares with the current one and refuses.
    let pv = try_exec(
        client,
        elf,
        &burn_run(ch, b.new.root, cr_empty, a256, 257, 258),
    )
    .expect("stale root executes");
    report(
        "stale_consumed_root_refused_by_verifier",
        pv[32..64] != consumed_root(&c_used),
        "committed root != current".into(),
    );

    // Generation carry-over is host-native here: rebase is a no-op on (root, count). Not exercised in the guest.
    let mut b2 = b.new;
    b2.rebase();
    report(
        "rebase_preserves_state_host_native",
        b2 == b.new,
        String::new(),
    );
}

fn calib(client: &impl Prover, elf_path: &str, input: &str) {
    let f: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(input).unwrap()).unwrap();
    let elf: &'static [u8] = Box::leak(std::fs::read(elf_path).unwrap().into_boxed_slice());
    let t = Instant::now();
    let (pv, rep) = client
        .execute(Elf::Static(elf), reflect_stdin::write_stdin(&f))
        .run()
        .expect("execute failed");
    let raw = pv.as_slice();
    let body = if raw.len() >= 32 && raw[..31].iter().all(|&b| b == 0) && raw[31] == 0x20 {
        &raw[32..]
    } else {
        raw
    };
    let new_digest = format!("0x{}", hex::encode(&body[5 * 32..6 * 32]));
    let expected = f["newDigest"].as_str().unwrap_or("").to_lowercase();
    println!(
        "{}",
        serde_json::json!({ "scenario": format!("calib:{input}"), "total_cycles": rep.total_instruction_count(),
            "digest_match": new_digest == expected, "host_exec_ms": t.elapsed().as_millis() as u64 })
    );
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.first().map(|s| s.as_str()) == Some("calib") {
        let client = ProverClient::builder().mock().build();
        for input in &args[2..] {
            calib(&client, &args[1], input);
        }
        return;
    }
    let elf_path = std::env::var("VOA_BENCH_ELF").expect("VOA_BENCH_ELF");
    let elf: &'static [u8] = Box::leak(std::fs::read(&elf_path).unwrap().into_boxed_slice());
    let ch = long_history();
    let client = ProverClient::builder().mock().build();
    if args.first().map(|s| s.as_str()) == Some("integration") {
        integration(&client, elf, &ch);
        return;
    }
    let mut runs: Vec<Run> = Vec::new();
    let want = |k: &str| args.is_empty() || args[0] == k;
    let ns: Vec<usize> = if args.len() > 1 {
        vec![args[1].parse().unwrap()]
    } else {
        vec![]
    };
    if want("full") {
        for n in if ns.is_empty() {
            vec![1, 16, 64, 128, 256]
        } else {
            ns.clone()
        } {
            runs.push(full(&ch, n));
        }
    }
    if want("anchored") {
        for m in if ns.is_empty() {
            vec![1, 2, 16, 64, 128, 256]
        } else {
            ns.clone()
        } {
            runs.push(anchored(&ch, 258 - m, m));
        }
    }
    if want("probe") {
        let mut r = anchored(&ch, 257, 1);
        r.name = "probe_cold_warm_1hop".into();
        r.parts[0].1 = vec![3];
        runs.push(r);
        runs.push(Run {
            name: "probe_etch_cold_warm".into(),
            parts: vec![
                ("mode", vec![4]),
                ("asset", ch.asset.to_vec()),
                ("headers", headers(&ch, 0, 0)),
                ("blob", blob(&ch, 0, 0, true)),
            ],
        });
    }
    if want("checkpoint") {
        runs.push(checkpoints(&ch, 0, &[64], "checkpoint_c0_64"));
        runs.push(checkpoints(&ch, 0, &[128], "checkpoint_c0_128"));
        runs.push(checkpoints(&ch, 0, &[256], "checkpoint_c0_256"));
        runs.push(checkpoints(&ch, 128, &[128], "checkpoint_anchored_128"));
        runs.push(checkpoints(&ch, 0, &[200, 56], "checkpoint_batch_200_56"));
        runs.push(checkpoints(
            &ch,
            0,
            &[64, 64, 64, 64],
            "checkpoint_batch_4x64",
        ));
    }
    // VOA_FILTER=<substring>: run only scenarios whose name contains it (to split long runs).
    let filter = std::env::var("VOA_FILTER").unwrap_or_default();
    for r in runs.into_iter().filter(|r| r.name.contains(&filter)) {
        exec(&client, elf, r);
    }
}
