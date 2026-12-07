//! The hash leg's proof of one block, for the v2 leader's prover command (`../../e2e/prove-ziren-leg.sh`).
//!
//! `prove <input> <dir>` reads the block program's input (the `BlockIn` bytes the leader writes to `{input}`) and runs the block
//! program natively; with `--expect` (the block's public values, 0x hex) a block that commits other words is refused before anything is
//! proven. It executes the block in Ziren, which must commit the same words, proves it compressed, checks the proof against the
//! program's key (with `--vkey`, that key must be the pinned one, `programs/pins.json`'s `ziren.program_vkey`), and writes what the
//! compact shrink takes into `<dir>`: `proof.bin`, `program.elf` and `public_values.bin` (the committed bytes).
//!
//! `bench <n> <file>` writes the input of the host's bench block of n spends instead (`--block deposits` for its block of deposits,
//! `--lander` and `--time` as the host's own run takes them) and prints its public values, to try the prover without a leader.
//!
//! Usage: `cargo run --release --locked --bin prove_input -- prove <input> <dir> [--expect 0x..] [--vkey 0x..] [--shard-batch n
//! --shard-log l]`, or `... -- bench <n> <file> [--lander 0x.. --time t] [--block deposits]`. `ZKM_PROVER` picks the prover (CPU by
//! default, which sizes its shards from the machine's whole memory: under a container's lower limit, give the shard batch and size).
use std::path::PathBuf;
use std::time::Instant;
use tacit_block_v2 as blk;
use tacit_spend_v2::relation::SpendRelation;
use zkm_sdk::{include_elf, HashableKey, ProverClient, ZKMStdin};

const ELF: &[u8] = include_elf!("tacit-block-v2-ziren");

fn arg<'a>(args: &'a [String], name: &str) -> Option<&'a String> {
    args.iter().position(|a| a == name).and_then(|i| args.get(i + 1))
}

fn hex(b: &[u8]) -> String {
    let mut s = String::from("0x");
    for x in b {
        s.push_str(&format!("{x:02x}"));
    }
    s
}

fn unhex(s: &str) -> Vec<u8> {
    let h = s.trim().trim_start_matches("0x");
    assert!(h.len() % 2 == 0 && h.bytes().all(|c| c.is_ascii_hexdigit()), "not hex: {s}");
    (0..h.len()).step_by(2).map(|i| u8::from_str_radix(&h[i..i + 2], 16).unwrap()).collect()
}

fn fail(why: String) -> ! {
    eprintln!("prove_input: {why}");
    std::process::exit(1)
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    match args.first().map(String::as_str) {
        Some("prove") if args.len() >= 3 => prove(&args[1..]),
        Some("bench") if args.len() >= 3 => bench(&args[1..]),
        _ => {
            eprintln!("usage: prove_input prove <input> <dir> [--expect 0x..] [--vkey 0x..] [--shard-batch n --shard-log l]");
            eprintln!("       prove_input bench <n> <file> [--lander 0x.. --time t] [--block deposits]");
            std::process::exit(2)
        }
    }
}

fn bench(args: &[String]) {
    let n: usize = args[0].parse().unwrap_or_else(|_| fail(format!("{} is not a count of spends", args[0])));
    let lander: [u8; 20] = arg(args, "--lander").map_or([0x11; 20], |a| unhex(a).try_into().unwrap_or_else(|_| fail(format!("{a} is not an address"))));
    let time: u64 = arg(args, "--time").map_or(1, |t| t.parse().unwrap_or_else(|_| fail(format!("{t} is not a time"))));
    let (deposits, spends) = tacit_spend_v2::bench::blocks_for(n, 31337, &lander, [time, time + 60]);
    let bytes = if arg(args, "--block").is_some_and(|b| b == "deposits") { deposits } else { spends }.to_bytes();
    let words = blk::run::<SpendRelation>(&bytes).unwrap_or_else(|e| fail(format!("the block program refuses the bench block: {e}")));
    std::fs::write(&args[1], &bytes).unwrap_or_else(|e| fail(format!("{}: {e}", args[1])));
    println!("{}", hex(&words));
}

fn prove(args: &[String]) {
    let input = std::fs::read(&args[0]).unwrap_or_else(|e| fail(format!("{}: {e}", args[0])));
    let dir = PathBuf::from(&args[1]);
    let words = blk::run::<SpendRelation>(&input).unwrap_or_else(|e| fail(format!("the block program refuses this input: {e}")));
    if let Some(want) = arg(args, "--expect") {
        if unhex(want) != words {
            fail(format!("the input's block commits {}, not the block's public values", hex(&words)));
        }
    }
    let client = ProverClient::new();
    let (pk, vk) = client.setup(ELF);
    if let Some(pinned) = arg(args, "--vkey") {
        if vk.bytes32().to_lowercase() != pinned.to_lowercase() {
            fail(format!("this host's program key is {}, not the pinned {pinned}: another build of the block program", vk.bytes32()));
        }
    }
    let mut stdin = ZKMStdin::new();
    stdin.write_vec(input.clone());
    let t = Instant::now();
    let (out, report) = client.execute(ELF, &stdin).run().unwrap_or_else(|e| fail(format!("Ziren's executor: {e:?}")));
    if out.as_slice() != words.as_slice() {
        fail("Ziren commits other words than the block program does natively".into());
    }
    eprintln!("executed: {} cycles in {:.1} s", report.total_instruction_count(), t.elapsed().as_secs_f64());
    let mut stdin = ZKMStdin::new();
    stdin.write_vec(input);
    let t = Instant::now();
    let mut request = client.prove(&pk, stdin).compressed();
    if let Some(b) = arg(args, "--shard-batch") {
        request = request.shard_batch_size(b.parse().unwrap_or_else(|_| fail(format!("{b} is not a shard batch size"))));
    }
    if let Some(l) = arg(args, "--shard-log") {
        request = request.shard_size(1 << l.parse::<usize>().unwrap_or_else(|_| fail(format!("{l} is not a log shard size"))));
    }
    let proof = request.run().unwrap_or_else(|e| fail(format!("Ziren's prover: {e:?}")));
    client.verify(&proof, &vk).unwrap_or_else(|e| fail(format!("the proof does not verify: {e:?}")));
    if proof.public_values.as_slice() != words.as_slice() {
        fail("the proof commits other words than the block".into());
    }
    std::fs::create_dir_all(&dir).unwrap_or_else(|e| fail(format!("{}: {e}", dir.display())));
    proof.save(dir.join("proof.bin")).unwrap_or_else(|e| fail(format!("proof.bin: {e:?}")));
    std::fs::write(dir.join("public_values.bin"), proof.public_values.as_slice()).unwrap();
    std::fs::write(dir.join("program.elf"), ELF).unwrap();
    eprintln!("proved (compressed) in {:.0} s; program key {}", t.elapsed().as_secs_f64(), vk.bytes32());
}
