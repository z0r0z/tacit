//! The SP1 leg's proof of one block, for the v2 leader's prover command (`../../e2e/prove-sp1-leg.sh`).
//!
//! `prove <input> <out>` reads the block program's input (the `BlockIn` bytes the leader writes to `{input}`) and runs the block program
//! natively; with `--expect` (the block's public values, 0x hex) a block that commits other words is refused before anything is
//! proven. It executes the block in SP1, which must commit the same words, and proves it for Ethereum: Groth16, under the key in SP1's
//! circuit files (`SP1_GROTH16_CIRCUIT_PATH` names the Tacit Praxis ceremony's, as the chain's SP1 verifier takes them). The proof is
//! checked against `SP1_GROTH16_VK` (that key's `groth16_vk.bin`, required, and the circuit files' own) and must name it; with `--vkey` the
//! program's key must be the pinned one (`programs/pins.json`'s `sp1.vkey`). `<out>` gets the leader's answer: the proof as SP1's
//! verifier takes it (the key's 4-byte hash, then the proof), 0x hex, on the first line, and the public values it commits on the second.
//!
//! `bench <n> <file>` writes the input of the host's bench block of n spends instead (`--block deposits` for its block of deposits,
//! `--lander` and `--time` as the host's own run takes them) and prints its public values, to try the prover without a leader.
//!
//! `SP1_PROVER=cuda` proves on the GPU (build with `--features cuda`); unset or `cpu` proves on the CPU.
//!
//! Usage: `cargo run --release --locked --bin prove_input -- prove <input> <out> [--expect 0x..] [--vkey 0x..]`, or
//! `... -- bench <n> <file> [--lander 0x.. --time t] [--block deposits]`.
use sp1_sdk::{include_elf, HashableKey, ProveRequest, Prover, ProverClient, ProvingKey, SP1Stdin};
use std::time::Instant;
use tacit_block_v2 as blk;
use tacit_spend_v2::relation::SpendRelation;

const ELF: sp1_sdk::Elf = include_elf!("tacit-block-v2-sp1");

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

#[tokio::main]
async fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    match args.first().map(String::as_str) {
        Some("prove") if args.len() >= 3 => prove(&args[1..]).await,
        Some("bench") if args.len() >= 3 => bench(&args[1..]),
        _ => {
            eprintln!("usage: prove_input prove <input> <out> [--expect 0x..] [--vkey 0x..]");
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

async fn prove(args: &[String]) {
    let input = std::fs::read(&args[0]).unwrap_or_else(|e| fail(format!("{}: {e}", args[0])));
    let out_file = &args[1];
    let words = blk::run::<SpendRelation>(&input).unwrap_or_else(|e| fail(format!("the block program refuses this input: {e}")));
    if let Some(want) = arg(args, "--expect") {
        if unhex(want) != words {
            fail(format!("the input's block commits {}, not the block's public values", hex(&words)));
        }
    }
    // `SP1_PROVER=cuda` (a host built with `--features cuda`) proves on the GPU: a 16-spend block in 85 s on one 24 GB card against
    // 1148 s (and 118 GiB) on 64 CPU cores; unset or `cpu` proves on the CPU. Nothing else is taken: never a mock or network prover.
    match std::env::var("SP1_PROVER").as_deref() {
        Err(_) | Ok("cpu") => {}
        Ok("cuda") if cfg!(feature = "cuda") => {}
        Ok("cuda") => fail("SP1_PROVER=cuda, but this host was built without the cuda feature".into()),
        Ok(other) => fail(format!("SP1_PROVER={other}: only cpu or cuda prove the leg")),
    }
    // Only ever the Praxis key: SP1_GROTH16_CIRCUIT_PATH must hold v6.1.0/ whose groth16_vk.bin is SP1_GROTH16_VK, so SP1 never
    // downloads Succinct's circuit, and the proof is checked against that key and must name it (selector = sha256(vk)[..4]).
    let vk_path = std::env::var("SP1_GROTH16_VK").unwrap_or_else(|_| fail("SP1_GROTH16_VK (the Praxis groth16_vk.bin) is not set".into()));
    let praxis_vk = std::fs::read(&vk_path).unwrap_or_else(|e| fail(format!("{vk_path}: {e}")));
    let dir = std::env::var("SP1_GROTH16_CIRCUIT_PATH").unwrap_or_else(|_| fail("SP1_GROTH16_CIRCUIT_PATH (the Praxis circuit files) is not set".into()));
    let files = std::path::Path::new(&dir).join("v6.1.0");
    for f in ["groth16_pk.bin", "groth16_circuit.bin", "constraints.json"] {
        if !files.join(f).is_file() {
            fail(format!("{} has no {f}: SP1 would fetch Succinct's circuit", files.display()));
        }
    }
    if std::fs::read(files.join("groth16_vk.bin")).ok().as_deref() != Some(praxis_vk.as_slice()) {
        fail(format!("{}/groth16_vk.bin is not {vk_path}: not the Praxis key", files.display()));
    }
    let selector = {
        use sha2::Digest;
        sha2::Sha256::digest(&praxis_vk)[..4].to_vec()
    };
    let client = ProverClient::from_env().await;
    let pk = client.setup(ELF).await.unwrap_or_else(|e| fail(format!("SP1's setup: {e:?}")));
    let key = pk.verifying_key().bytes32();
    if let Some(pinned) = arg(args, "--vkey") {
        if key.to_lowercase() != pinned.to_lowercase() {
            fail(format!("this host's program key is {key}, not the pinned {pinned}: another build of the block program"));
        }
    }
    let mut stdin = SP1Stdin::new();
    stdin.write_vec(input.clone());
    let t = Instant::now();
    let (out, report) = client.execute(ELF, stdin).await.unwrap_or_else(|e| fail(format!("SP1's executor: {e:?}")));
    if out.as_slice() != words.as_slice() {
        fail("SP1 commits other words than the block program does natively".into());
    }
    eprintln!("executed: {} instructions in {:.1} s", report.total_instruction_count(), t.elapsed().as_secs_f64());
    let mut stdin = SP1Stdin::new();
    stdin.write_vec(input);
    let t = Instant::now();
    let proof = client.prove(&pk, stdin).groth16().await.unwrap_or_else(|e| fail(format!("SP1's prover: {e:?}")));
    // checked against the Praxis key itself (the SDK's own check knows only Succinct's)
    sp1_verifier::Groth16Verifier::verify(&proof.bytes(), proof.public_values.as_slice(), &key, &praxis_vk)
        .unwrap_or_else(|e| fail(format!("the proof does not verify under {vk_path}: {e:?}")));
    if proof.bytes()[..4] != selector[..] {
        fail(format!("the proof names key {}, not the Praxis key {}", hex(&proof.bytes()[..4]), hex(&selector)));
    }
    if proof.public_values.as_slice() != words.as_slice() {
        fail("the proof commits other words than the block".into());
    }
    let answer = format!("{}\n{}\n", hex(&proof.bytes()), hex(proof.public_values.as_slice()));
    // written whole or not at all: the leader reads the file once the command exits 0
    let partial = format!("{out_file}.partial");
    std::fs::write(&partial, answer).unwrap_or_else(|e| fail(format!("{partial}: {e}")));
    std::fs::rename(&partial, out_file).unwrap_or_else(|e| fail(format!("{out_file}: {e}")));
    eprintln!("proved (Groth16, {}) in {:.0} s; program key {key}; proof begins {}", std::env::var("SP1_PROVER").unwrap_or("cpu".into()), t.elapsed().as_secs_f64(), hex(&proof.bytes()[..4]));
}
