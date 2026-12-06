//! Runs TacitBlocks v2's block program natively and in Ziren's executor on blocks of real spends (`tacit_spend_v2::bench::blocks`: n
//! ETH deposits, then n spends of those notes), checks that both commit the same words, and prints the cycles. `--prove <dir>` also
//! proves the block of spends (compressed) and writes what OPSuccinct's `export_fixture shrink` takes: `proof.bin`, `program.elf`
//! and `public_values.bin`.
//!
//! Usage: `cargo run --release -- [sizes, default 1,4,16] [--prove <dir>]` (`ZKM_PROVER` picks the prover; CPU by default).

use std::path::PathBuf;
use std::time::Instant;
use tacit_block_v2 as blk;
use tacit_spend_v2::relation::SpendRelation;
use zkm_sdk::{include_elf, HashableKey, ProverClient, ZKMStdin};

const ELF: &[u8] = include_elf!("tacit-block-v2-ziren");

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let dir = args.iter().position(|a| a == "--prove").map(|i| PathBuf::from(&args[i + 1]));
    let sizes: Vec<usize> = args
        .first()
        .filter(|a| a.chars().all(|c| c.is_ascii_digit() || c == ','))
        .map(|s| s.split(',').map(|n| n.parse().unwrap()).collect())
        .unwrap_or(vec![1, 4, 16]);
    let client = ProverClient::new();
    for n in sizes {
        let t = Instant::now();
        let (deposits, spends) = tacit_spend_v2::bench::blocks(n);
        println!("n = {n}: {} spend proofs made in {:.1} s", 2 * n, t.elapsed().as_secs_f64());
        for (name, b) in [("deposits", &deposits), ("spends", &spends)] {
            let bytes = b.to_bytes();
            let native = blk::run::<SpendRelation>(&bytes).unwrap();
            let mut stdin = ZKMStdin::new();
            stdin.write_vec(bytes.clone());
            let t = Instant::now();
            let (out, report) = client.execute(ELF, &stdin).run().unwrap();
            assert_eq!(out.as_slice(), native.as_slice(), "Ziren commits what the block program does natively");
            let total = report.total_instruction_count();
            println!(
                "  block of {n} {name}: input {} KB, {} cycles ({:.1}M per spend), executed in {:.1} s",
                bytes.len() / 1024,
                total,
                total as f64 / n as f64 / 1e6,
                t.elapsed().as_secs_f64()
            );
        }
        if let Some(dir) = &dir {
            std::fs::create_dir_all(dir).unwrap();
            let (pk, vk) = client.setup(ELF);
            let mut stdin = ZKMStdin::new();
            stdin.write_vec(spends.to_bytes());
            let t = Instant::now();
            let proof = client.prove(&pk, stdin).compressed().run().unwrap();
            let secs = t.elapsed().as_secs_f64();
            client.verify(&proof, &vk).unwrap();
            proof.save(dir.join("proof.bin")).unwrap();
            std::fs::write(dir.join("public_values.bin"), proof.public_values.as_slice()).unwrap();
            std::fs::write(dir.join("program.elf"), ELF).unwrap();
            println!("  proved the block of {n} spends (compressed) in {secs:.0} s; program key {}", vk.bytes32());
        }
    }
}
