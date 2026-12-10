//! Runs TacitBlocks v2's block program natively and in SP1's executor on blocks of real spends (`tacit_spend_v2::bench::blocks`: n ETH
//! deposits, then n spends of those notes), checks that both commit the same words, and prints what the zkVM spent. `--prove` also
//! proves the block of spends (compressed, CPU) and verifies the proof. `--groth16 <dir>` proves one block for Ethereum instead
//! (Groth16, the proof SP1's on-chain verifier takes) and writes `sp1-proof.bin` and `sp1-vkey.txt`: with `--lander <address>
//! --time <t>` the blocks are built for that landing contract (chain 31337) at that time, and `--block deposits` proves the first.
//!
//! Usage: `cargo run --release -- [sizes, default 1,4,16] [--prove] [--groth16 <dir> --lander 0x.. --time t --block deposits]`

use sp1_sdk::{include_elf, HashableKey, ProveRequest, Prover, ProverClient, ProvingKey, SP1Stdin};
use std::time::Instant;
use tacit_block_v2 as blk;
use tacit_spend_v2::relation::SpendRelation;

const ELF: sp1_sdk::Elf = include_elf!("tacit-block-v2-sp1");

fn arg<'a>(args: &'a [String], name: &str) -> Option<&'a String> {
    args.iter().position(|a| a == name).map(|i| &args[i + 1])
}

#[tokio::main]
async fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let prove_too = args.iter().any(|a| a == "--prove");
    let groth16 = arg(&args, "--groth16").map(std::path::PathBuf::from);
    let sizes: Vec<usize> = args
        .first()
        .filter(|a| a.chars().all(|c| c.is_ascii_digit() || c == ','))
        .map(|s| s.split(',').map(|n| n.parse().unwrap()).collect())
        .unwrap_or(vec![1, 4, 16]);
    let lander: [u8; 20] = arg(&args, "--lander")
        .map(|a| {
            let h = a.trim_start_matches("0x");
            core::array::from_fn(|i| u8::from_str_radix(&h[2 * i..2 * i + 2], 16).unwrap())
        })
        .unwrap_or([0x11; 20]);
    let time: u64 = arg(&args, "--time").map(|t| t.parse().unwrap()).unwrap_or(1);
    let first = arg(&args, "--block").is_some_and(|b| b == "deposits");
    let client = ProverClient::builder().cpu().build().await;
    for n in sizes {
        let t = Instant::now();
        let (deposits, spends) = tacit_spend_v2::bench::blocks_for(n, 31337, &lander, [time, time + 60]);
        println!("n = {n}: {} spend proofs made in {:.1} s", 2 * n, t.elapsed().as_secs_f64());
        for (name, b) in [("deposits", &deposits), ("spends", &spends)] {
            let bytes = b.to_bytes();
            let native = blk::run::<SpendRelation>(&bytes).unwrap();
            let mut stdin = SP1Stdin::new();
            stdin.write_vec(bytes.clone());
            let t = Instant::now();
            let (out, report) = client.execute(ELF, stdin).await.unwrap();
            assert_eq!(out.as_slice(), native.as_slice(), "SP1 commits what the block program does natively");
            let total = report.total_instruction_count();
            println!(
                "  block of {n} {name}: input {} KB, {} instructions ({:.1}M per spend), executed in {:.1} s",
                bytes.len() / 1024,
                total,
                total as f64 / n as f64 / 1e6,
                t.elapsed().as_secs_f64()
            );
        }
        if let Some(dir) = &groth16 {
            std::fs::create_dir_all(dir).unwrap();
            let pk = client.setup(ELF).await.unwrap();
            let mut stdin = SP1Stdin::new();
            stdin.write_vec(if first { &deposits } else { &spends }.to_bytes());
            let t = Instant::now();
            let proof = client.prove(&pk, stdin).groth16().await.unwrap();
            let secs = t.elapsed().as_secs_f64();
            // a proof made with another Groth16 key in SP1's files (`SP1_GROTH16_VK`, that key's `groth16_vk.bin`, e.g. the Tacit Praxis
            // ceremony's) is checked against that key; the SDK's own check knows only Succinct's
            match std::env::var("SP1_GROTH16_VK") {
                Ok(path) => sp1_verifier::Groth16Verifier::verify(
                    &proof.bytes(),
                    proof.public_values.as_slice(),
                    &pk.verifying_key().bytes32(),
                    &std::fs::read(path).unwrap(),
                )
                .unwrap(),
                Err(_) => client.verify(&proof, pk.verifying_key(), None).unwrap(),
            }
            std::fs::write(dir.join("sp1-proof.bin"), proof.bytes()).unwrap();
            std::fs::write(dir.join("sp1-vkey.txt"), pk.verifying_key().bytes32()).unwrap();
            std::fs::write(dir.join("sp1-public-values.bin"), proof.public_values.as_slice()).unwrap();
            println!("  proved the block of {n} {} (Groth16, CPU) in {secs:.0} s; program key {}", if first { "deposits" } else { "spends" }, pk.verifying_key().bytes32());
        }
        if prove_too {
            let pk = client.setup(ELF).await.unwrap();
            let mut stdin = SP1Stdin::new();
            stdin.write_vec(spends.to_bytes());
            let t = Instant::now();
            let proof = client.prove(&pk, stdin).compressed().await.unwrap();
            let secs = t.elapsed().as_secs_f64();
            client.verify(&proof, pk.verifying_key(), None).unwrap();
            println!("  proved the block of {n} spends (compressed, CPU) in {secs:.0} s; program key {}", pk.verifying_key().bytes32());
        }
    }
}
