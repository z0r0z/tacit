
fn record_parity(run: &Run, output: &[u8]) {
    let Some(dir) = std::env::var_os("VOA_PARITY_DIR") else {
        return;
    };
    let dir = std::path::PathBuf::from(dir);
    let mut input = Vec::new();

    for (_, part) in &run.parts {
        input.extend(u32::try_from(part.len()).unwrap().to_le_bytes());
        input.extend(part);
    }

    std::fs::write(dir.join(format!("{}.input", run.name)), input).unwrap();
    std::fs::write(dir.join(format!("{}.ziren", run.name)), output).unwrap();
}

use cxfer_core::ImtAccumulator;

#[path = "../../../../../tests/common/mod.rs"]
mod common;

use common::*;
use cxfer_core::burn_deposit::ProvenanceBlob;
use provenance_voa::*;
use zkm_sdk::{include_elf, ProverClient, ZKMStdin};

struct Run {
    name: String,
    parts: Vec<(&'static str, Vec<u8>)>,
}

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


fn checkpoint_smoke(corrupt: bool) {
    let ch = long_history();
    let (c, cr) = empty_consumed();
    let mut acc = VoaAccumulator::new();

    let entries: Vec<VoaEntry> =
        (1..=256).map(|i| ch.entry(i)).collect();

    acc.fold_witnesses(&entries);
    let prior = acc.state();

    let mut run = cp_batch(
        &ch, prior, &mut acc, &c,
        257, 257, Some(256)
    );

    let next = acc.state();

    let mut expected = prior.root.to_vec();
    expected.extend(prior.count.to_le_bytes());
    expected.extend(cr);
    expected.extend(
        cxfer_core::bitcoin::double_sha256(
            &ch.headers[257]
        )
    );
    expected.extend(next.root);
    expected.extend(next.count.to_le_bytes());


    if corrupt {
        let witness = run.parts.iter_mut()
            .find(|(key, _)| *key == "fold_witnesses")
            .unwrap();
        *witness.1.last_mut().unwrap() ^= 1;
        println!("Corrupted final fold witness byte");
    }

    let mut stdin = ZKMStdin::new();
    for (_, bytes) in &run.parts {
        stdin.write_vec(bytes.clone());
    }

    println!("Executing {}", run.name);

    let client = ProverClient::new();
    let start = std::time::Instant::now();


    if corrupt {
        match client.execute(ELF, &stdin).run() {
            Err(e) => println!("Executor rejection: {e:?}"),
            Ok((out, _)) => {
                assert!(out.as_slice().is_empty(),
                    "Invalid witness produced public values");
                println!("No public values committed");
            }
        }
        return;
    }

    let (out, report) =
        client.execute(ELF, &stdin).run().unwrap();

    assert_eq!(out.as_slice(), expected.as_slice());
    assert_eq!(out.as_slice().len(), 144);

    assert_eq!(
        hex::encode(next.root),
        "20157fcefbd5ea2f3bf8494dd4c5d49e45a678e1e566d1f6371f4ccd6bb5ba1e"
    );

    record_parity(&run, out.as_slice());
    println!("Public values: {}", hex::encode(out.as_slice()));
    println!("Instructions: {}", report.total_instruction_count());
    println!("Execution seconds: {:.2}", start.elapsed().as_secs_f64());

    println!("PASS: Ziren checkpoint execution");
    println!("PASS: expected checkpoint state matches");
    println!("PASS: checkpoint root matches prior Ziren burn input");
}

const ELF: &[u8] = include_elf!("voa-ziren-guest");

fn main() {
    if std::env::args().nth(1).as_deref() == Some("corrupt") {
        checkpoint_smoke(true);
        return;
    }

    if std::env::args().nth(1).as_deref() == Some("checkpoint") {
        checkpoint_smoke(false);
        return;
    }

    let ch = long_history();
    let run = anchored(&ch, 257, 1);

    let part = |name: &str| {
        run.parts.iter()
            .find(|(key, _)| *key == name)
            .unwrap().1.clone()
    };

    let mut expected = part("voa_root");
    expected.extend(part("consumed_root"));
    expected.extend(
        cxfer_core::bitcoin::double_sha256(&ch.headers[258])
    );
    expected.extend(ch.hop(258).out_ch());

    let mut stdin = ZKMStdin::new();
    for (_, bytes) in &run.parts {
        stdin.write_vec(bytes.clone());
    }

    println!("Executing {}", run.name);

    let client = ProverClient::new();
    let (out, report) = client.execute(ELF, &stdin).run().unwrap();

    assert_eq!(out.as_slice(), expected.as_slice());
    assert_eq!(out.as_slice().len(), 128);

    record_parity(&run, out.as_slice());
    println!("Public values: {}", hex::encode(out.as_slice()));
    println!("Instructions: {}", report.total_instruction_count());
    println!("PASS: Ziren anchored-burn execution");
    println!("PASS: native expected public values match");
}
