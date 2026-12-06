//! Runs TacitBlocks v2's block program natively and in SP1's executor on blocks of real spends (`tacit_spend_v2::bench::blocks`: n ETH
//! deposits, then n spends of those notes), checks that both commit the same words, and prints what the zkVM spent. `--prove` also
//! proves the block of spends (compressed, CPU) and verifies the proof.
//!
//! Usage: `cargo run --release -- [sizes, default 1,4,16] [--prove]`

use sp1_sdk::{include_elf, HashableKey, ProveRequest, Prover, ProverClient, ProvingKey, SP1Stdin};
use std::time::Instant;
use tacit_block_v2 as blk;
use tacit_spend_v2::relation::SpendRelation;

const ELF: sp1_sdk::Elf = include_elf!("tacit-block-v2-sp1");

#[tokio::main]
async fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let prove_too = args.iter().any(|a| a == "--prove");
    let sizes: Vec<usize> = args.iter().find(|a| !a.starts_with("--")).map(|s| s.split(',').map(|n| n.parse().unwrap()).collect()).unwrap_or(vec![1, 4, 16]);
    let client = ProverClient::builder().cpu().build().await;
    for n in sizes {
        let t = Instant::now();
        let (deposits, spends) = tacit_spend_v2::bench::blocks(n);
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
