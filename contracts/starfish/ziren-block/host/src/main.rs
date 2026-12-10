//! Runs TacitBlocks v2's block program natively and in Ziren's executor on blocks of real spends (`tacit_spend_v2::bench::blocks`: n
//! ETH deposits, then n spends of those notes), checks that both commit the same words, and prints the cycles. `--prove <dir>` also
//! proves the block of spends (compressed) and writes what OPSuccinct's `export_fixture shrink` takes: `proof.bin`, `program.elf`
//! and `public_values.bin`.
//!
//! For landing a proven block on a contract: `--lander <address>` and `--time <unix seconds>` build the blocks for the landing contract
//! at that address (chain 31337) at that time (the block of spends a minute later), `--block deposits` proves the first block
//! rather than the second, and `--prove` then also writes `block.json`, what `script/LandBlock.s.sol` lands the block with.
//!
//! Usage: `cargo run --release -- [sizes, default 1,4,16] [--prove <dir>] [--lander 0x.. --time t] [--block deposits]
//! [--shard-batch n --shard-log l]` (`ZKM_PROVER` picks the prover; CPU by default, which sizes its shards from the machine's whole
//! memory: under a container's lower limit, give the shard batch and size for that limit, e.g. 1 and 21 for 64 GB).

use std::collections::HashMap;
use std::path::PathBuf;
use std::time::Instant;
use tacit_block_v2::{self as blk, BlockIn, Relation};
use tacit_spend_v2::relation::SpendRelation;
use zkm_sdk::{include_elf, HashableKey, ProverClient, ZKMStdin};

fn hex(b: &[u8]) -> String {
    let mut s = String::from("0x");
    for x in b {
        s.push_str(&format!("{x:02x}"));
    }
    s
}

fn arg<'a>(args: &'a [String], name: &str) -> Option<&'a String> {
    args.iter().position(|a| a == name).map(|i| &args[i + 1])
}

/// What landing `b` on its contract takes: the contract's genesis and empty note root, the relation, the block's words and lists in
/// committed order, and the memos behind its outputs' memo hashes.
fn block_json(b: &BlockIn, n: usize) -> String {
    let (next, out, data) = blk::apply::<SpendRelation>(&b.prev, &b.own, &b.skipped, &b.queued, &b.members, &b.nfw, b.time, b.fee_to, b.caps).unwrap();
    let memos: HashMap<[u8; 32], Vec<u8>> = tacit_spend_v2::bench::memos(n).into_iter().map(|m| (blk::memo_hash(&m), m)).collect();
    let leaves: Vec<u8> = data.outputs.iter().flat_map(|o| o[..32].to_vec()).collect();
    let memo_bytes: Vec<u8> = data.outputs.iter().flat_map(|o| memos[&<[u8; 32]>::try_from(&o[32..]).unwrap()].clone()).collect();
    format!(
        "{{\n  \"relation\": \"{}\",\n  \"emptyRoot\": \"{}\",\n  \"prev\": \"{}\",\n  \"time\": {},\n  \"publicValues\": \"{}\",\n  \"leaves\": \"{}\",\n  \"memos\": \"{}\",\n  \"nullifiers\": \"{}\",\n  \"anchors\": \"{}\",\n  \"deposits\": \"{}\",\n  \"exits\": \"{}\",\n  \"migrations\": \"{}\",\n  \"migrationTotals\": \"{}\",\n  \"next\": \"{}\"\n}}\n",
        hex(&SpendRelation::ID),
        hex(&SpendRelation::zeros()[blk::TREE_DEPTH]),
        hex(&b.prev.digest()),
        b.time,
        hex(&out.encode()),
        hex(&leaves),
        hex(&memo_bytes),
        hex(&data.nullifiers.concat()),
        hex(&data.anchors.concat()),
        hex(&data.deposits.concat()),
        hex(&data.exits.concat()),
        hex(&data.migrations.concat()),
        hex(&data.migration_totals.concat()),
        hex(&next.digest())
    )
}

const ELF: &[u8] = include_elf!("tacit-block-v2-ziren");

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let dir = args.iter().position(|a| a == "--prove").map(|i| PathBuf::from(&args[i + 1]));
    let sizes: Vec<usize> = args
        .first()
        .filter(|a| a.chars().all(|c| c.is_ascii_digit() || c == ','))
        .map(|s| s.split(',').map(|n| n.parse().unwrap()).collect())
        .unwrap_or(vec![1, 4, 16]);
    let lander: [u8; 20] = arg(&args, "--lander").map(|a| {
        let h = a.trim_start_matches("0x");
        core::array::from_fn(|i| u8::from_str_radix(&h[2 * i..2 * i + 2], 16).unwrap())
    }).unwrap_or([0x11; 20]);
    let time: u64 = arg(&args, "--time").map(|t| t.parse().unwrap()).unwrap_or(1);
    let first = arg(&args, "--block").is_some_and(|b| b == "deposits");
    let client = ProverClient::new();
    for n in sizes {
        let t = Instant::now();
        let (deposits, spends) = tacit_spend_v2::bench::blocks_for(n, 31337, &lander, [time, time + 60]);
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
            let proven = if first { &deposits } else { &spends };
            let mut stdin = ZKMStdin::new();
            stdin.write_vec(proven.to_bytes());
            std::fs::write(dir.join("block.json"), block_json(proven, n)).unwrap();
            let t = Instant::now();
            // the CPU prover sizes itself from the machine's whole memory; under a container's smaller limit set these
            let mut request = client.prove(&pk, stdin).compressed();
            if let Some(b) = arg(&args, "--shard-batch") {
                request = request.shard_batch_size(b.parse().unwrap());
            }
            if let Some(l) = arg(&args, "--shard-log") {
                request = request.shard_size(1 << l.parse::<usize>().unwrap());
            }
            let proof = request.run().unwrap();
            let secs = t.elapsed().as_secs_f64();
            client.verify(&proof, &vk).unwrap();
            proof.save(dir.join("proof.bin")).unwrap();
            std::fs::write(dir.join("public_values.bin"), proof.public_values.as_slice()).unwrap();
            std::fs::write(dir.join("program.elf"), ELF).unwrap();
            println!("  proved the block of {n} {} (compressed) in {secs:.0} s; program key {}", if first { "deposits" } else { "spends" }, vk.bytes32());
        }
    }
}
