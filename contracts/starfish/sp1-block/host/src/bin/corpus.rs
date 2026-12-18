//! Runs the malformed-proof corpus (`tacit_spend_v2`'s test `write_the_malformed_corpus`: `entries.bin` and `verdicts.bin`) through the
//! spend verifier in SP1's executor (`../verify`), in batches: mode 0 as the block program checks a proof, mode 1 Plonky3's verifier
//! alone on whatever decodes. Every verdict must be the one the native run wrote, and no execution may fail; a batch that fails is
//! run again an entry at a time to name the entry. Then the cost of single entries in the executor: the honest proof, the same proof
//! against another statement, nothing, and the first mutants refused by their shape and of the one shape.
//!
//! Usage: `cargo run --release --locked --bin corpus -- <dir> [batch, default 16]`
use sp1_sdk::{include_elf, Prover, ProverClient, SP1Stdin};
use std::time::Instant;

const VERIFY: sp1_sdk::Elf = include_elf!("tacit-spend-v2-verify-sp1");

/// The corpus's entries, each with its bytes as the guest reads them.
fn entries(b: &[u8]) -> Vec<&[u8]> {
    let mut out = vec![];
    let mut at = 0;
    while at < b.len() {
        let n = u32::from_be_bytes(b[at + 320..at + 324].try_into().unwrap()) as usize;
        out.push(&b[at..at + 324 + n]);
        at += 324 + n;
    }
    out
}

/// The guest's verdicts on `batch` in `mode` and the instructions it took, or the execution's error.
async fn run(client: &impl Prover, mode: u8, batch: &[&[u8]]) -> Result<(Vec<u8>, u64), String> {
    let mut input = vec![mode];
    for e in batch {
        input.extend_from_slice(e);
    }
    let mut stdin = SP1Stdin::new();
    stdin.write_vec(input);
    let (out, report) = client.execute(VERIFY, stdin).await.map_err(|e| format!("{e:?}"))?;
    Ok((out.as_slice().to_vec(), report.total_instruction_count()))
}

#[tokio::main]
async fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let dir = std::path::PathBuf::from(&args[0]);
    let size: usize = args.get(1).map_or(16, |b| b.parse().unwrap());
    let bytes = std::fs::read(dir.join("entries.bin")).unwrap();
    let want = std::fs::read(dir.join("verdicts.bin")).unwrap();
    let all = entries(&bytes);
    assert_eq!(all.len(), want.len());
    let client = ProverClient::builder().cpu().build().await;
    for mode in [0u8, 1] {
        let t = Instant::now();
        let (mut accepted, mut mismatched, mut failed, mut instructions) = (0, vec![], vec![], 0u64);
        for (k, batch) in all.chunks(size).enumerate() {
            let first = k * size;
            match run(&client, mode, batch).await {
                Ok((verdicts, n)) => {
                    instructions += n;
                    for (i, v) in verdicts.iter().enumerate() {
                        accepted += *v as usize;
                        if *v != (want[first + i] >> mode) & 1 || verdicts.len() != batch.len() {
                            mismatched.push(first + i);
                        }
                    }
                }
                Err(_) => {
                    for (i, e) in batch.iter().enumerate() {
                        match run(&client, mode, &[e]).await {
                            Ok((v, n)) => {
                                instructions += n;
                                accepted += v[0] as usize;
                                if v[0] != (want[first + i] >> mode) & 1 {
                                    mismatched.push(first + i);
                                }
                            }
                            Err(err) => failed.push(format!("entry {}: {err}", first + i)),
                        }
                    }
                }
            }
        }
        println!(
            "SP1 mode {mode} ({}): {} entries, {accepted} accepted, {} verdicts unlike the native run {:?}, {} executions failed, {instructions} instructions, {:.0} s",
            if mode == 0 { "the block program's check" } else { "Plonky3's verifier alone" },
            all.len(),
            mismatched.len(),
            mismatched,
            failed.len(),
            t.elapsed().as_secs_f64()
        );
        for f in &failed {
            println!("  failed: {f}");
        }
    }
    // the cost of one entry in the block program's check, past the guest's own reading of it (an empty run)
    let (_, base) = run(&client, 0, &[]).await.unwrap();
    let shaped = |want_shaped: bool| (4..all.len()).find(|&i| tacit_spend_v2::read(&all[i][324..]).is_some() == want_shaped);
    for (name, i) in [("the honest proof", Some(0)), ("it against another statement", Some(1)), ("nothing", Some(2)), ("a long varint", Some(3)), ("refused by its shape", shaped(false)), ("of the one shape", shaped(true))] {
        let Some(i) = i else { continue };
        let (v, n) = run(&client, 0, &[all[i]]).await.unwrap();
        println!("  SP1 cost: {name} (entry {i}, verdict {}): {} instructions", v[0], n - base);
    }
}
