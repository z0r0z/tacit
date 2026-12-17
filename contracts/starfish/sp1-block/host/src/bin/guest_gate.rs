//! Executes the SP1 leg's block program, without proving, from an ELF named at run time.
//!
//! `guest_gate exec <elf> <input> <out> [--max-cycles n]` is the leader's GUEST_EXEC_SP1 (../../starfish-leader/guest-gate.mjs): on exit 0
//! `<out>` holds the words the guest committed (0x hex). Exit 42: this input has no proof under this program (the block program refuses it
//! or panics, natively or in the executor, or it takes more than `--max-cycles`). Any other exit is no verdict.
//!
//! `guest_gate corpus <elf> <dir> [--max-cycles n]` runs every `<name>.in` of a fuzz run (spend/examples/fuzz_forced.rs) and compares what
//! the guest commits with `<name>.words`, where there is one, and with the native program otherwise. Exit 1 on any difference.
//!
//! GUEST_ELF_SHA256, when set, is the ELF's expected SHA-256 (hex): another file is no verdict, so a wrong path never reads as a refusal.
use sha2::{Digest, Sha256};
use std::panic::{catch_unwind, AssertUnwindSafe};
use tacit_block_v2 as blk;
use tacit_spend_v2::relation::SpendRelation;
use sp1_sdk::{Elf, Prover, ProverClient, SP1Stdin};

const REFUSED: i32 = 42;

fn usage() -> ! {
    eprintln!("usage: guest_gate exec <elf> <input> <out> [--max-cycles n] | corpus <elf> <dir> [--max-cycles n]");
    std::process::exit(2)
}

fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}

fn native(input: &[u8]) -> Result<Vec<u8>, String> {
    match catch_unwind(|| blk::run::<SpendRelation>(input)) {
        Ok(r) => r,
        Err(_) => Err("the block program panics natively".into()),
    }
}

/// What the guest commits on `input`, and its cycles; Err when it commits no block.
async fn guest<P>(client: &std::sync::Arc<P>, elf: &'static [u8], input: &[u8], max_cycles: u64) -> Result<(Vec<u8>, u64), String>
where
    P: Prover + Send + Sync + 'static,
{
    let mut stdin = SP1Stdin::new();
    stdin.write_vec(input.to_vec());
    let client = client.clone();
    // a task of its own, so an executor that panics on the input is caught
    let task = tokio::spawn(async move { client.execute(Elf::Static(elf), stdin).await.map(|(out, report)| (out.as_slice().to_vec(), report.total_instruction_count())).map_err(|e| format!("{e:?}")) });
    let (out, cycles) = task.await.map_err(|_| "the executor panicked on this input".to_string())??;
    if out.len() != 32 * blk::BLOCK_WORDS {
        return Err(format!("the guest committed {} bytes, not a block's words ({cycles} cycles)", out.len()));
    }
    if cycles > max_cycles {
        return Err(format!("{cycles} cycles, over the {max_cycles} allowed"));
    }
    Ok((out, cycles))
}

#[tokio::main]
async fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let max_cycles: u64 = args.iter().position(|a| a == "--max-cycles").map_or(u64::MAX, |i| args[i + 1].parse().expect("--max-cycles n"));
    if args.len() < 3 {
        usage();
    }
    let elf = std::fs::read(&args[1]).unwrap_or_else(|e| {
        eprintln!("{}: {e}", args[1]);
        std::process::exit(3)
    });
    if let Ok(want) = std::env::var("GUEST_ELF_SHA256") {
        let got = hex(&Sha256::digest(&elf));
        if got != want.trim().trim_start_matches("0x").to_lowercase() {
            eprintln!("{} has SHA-256 {got}, not GUEST_ELF_SHA256", args[1]);
            std::process::exit(3);
        }
    }
    let elf: &'static [u8] = Box::leak(elf.into_boxed_slice());
    let client = std::sync::Arc::new(ProverClient::builder().cpu().build().await);
    match args[0].as_str() {
        "exec" if args.len() >= 4 => {
            let input = std::fs::read(&args[2]).unwrap_or_else(|e| {
                eprintln!("{}: {e}", args[2]);
                std::process::exit(3)
            });
            if let Err(e) = native(&input) {
                eprintln!("refused: {e}");
                std::process::exit(REFUSED);
            }
            match guest(&client, elf, &input, max_cycles).await {
                Ok((out, cycles)) => {
                    std::fs::write(&args[3], format!("0x{}\n", hex(&out))).unwrap_or_else(|e| {
                        eprintln!("{}: {e}", args[3]);
                        std::process::exit(3)
                    });
                    eprintln!("ran: {cycles} cycles");
                }
                Err(e) => {
                    eprintln!("refused: {e}");
                    std::process::exit(REFUSED);
                }
            }
        }
        "corpus" => {
            let mut files: Vec<_> = std::fs::read_dir(&args[2]).expect("the corpus directory").map(|f| f.unwrap().path()).filter(|p| p.extension().is_some_and(|x| x == "in")).collect();
            files.sort();
            let (mut bad, mut most) = (0usize, 0u64);
            for f in &files {
                eprintln!("{}", f.display());
                let input = std::fs::read(f).unwrap();
                let want = std::fs::read(f.with_extension("words")).map_err(|e| e.to_string()).or_else(|_| native(&input));
                match (want, guest(&client, elf, &input, max_cycles).await) {
                    (Ok(w), Ok((g, c))) if w == g => most = most.max(c),
                    (Ok(_), Ok(_)) => {
                        bad += 1;
                        println!("DIVERGES {}: the guest commits other words", f.display());
                    }
                    (Ok(_), Err(e)) => {
                        bad += 1;
                        println!("GUEST-ONLY {}: {e}", f.display());
                    }
                    (Err(e), Ok(_)) => {
                        bad += 1;
                        println!("NATIVE-ONLY {}: {e}", f.display());
                    }
                    (Err(n), Err(g)) => {
                        bad += 1;
                        println!("BOTH-REFUSE {}: natively: {n}; in the guest: {g}", f.display());
                    }
                }
            }
            println!("{} inputs, {bad} findings, most cycles {most}", files.len());
            std::process::exit(if bad > 0 || files.is_empty() { 1 } else { 0 });
        }
        _ => usage(),
    }
}
