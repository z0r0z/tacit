//! Proves one hash-only pool spend (DESIGN-btc-pool-pq.md) with the btc-pool-pq-prover ELF.
//!
//! stdin: {"body","root","inputs":[{"value","blinding","pub_seed","nk","leaf_index","path":[32],"sig",
//!         "joint"?:{"slot","preimage","other_auth","other_lock"}}], "outputs":[{"value","blinding"}]}
//!         (sig is the 67×32-byte W-OTS signature, concatenated; joint only for a kind-2 note)
//! PROVE_MODE=execute (default): {"public_values","cycles","gas"}
//! PROVE_MODE=compressed: the hash-based STARK form (no BN254) on the Succinct network, verified locally with
//!   sp1-verifier's compressed verifier; prints {"proof_bytes","public_values","vkey"} (proof itself is not printed).
//! PROVE_MODE=network: Groth16 on the Succinct network, {"proof","public_values","vkey"}, checked locally first.

use serde_json::{json, Value};
use sp1_sdk::blocking::{ProveRequest, Prover, ProverClient};
use sp1_sdk::{Elf, HashableKey, ProvingKey, SP1Stdin};
use std::io::Read;
use std::process::exit;

const ELF: &[u8] = include_bytes!(concat!(env!("CARGO_MANIFEST_DIR"), "/../btc-pool-pq/elf/btc-pool-pq-prover"));
const DEFAULT_RPC: &str = "https://rpc.mainnet.succinct.xyz";
const TREE_DEPTH: usize = 32;
const SIG_LEN: usize = 67 * 32;

fn fail(msg: &str) -> ! {
    eprintln!("btc-pool-pq-prove: {msg}");
    exit(2)
}

fn bytes(v: &Value, field: &str, len: Option<usize>) -> Vec<u8> {
    let s = v.get(field).and_then(Value::as_str).unwrap_or_else(|| fail(&format!("missing hex field {field}")));
    let b = hex::decode(s.strip_prefix("0x").unwrap_or(s)).unwrap_or_else(|_| fail(&format!("{field} is not hex")));
    if let Some(n) = len {
        if b.len() != n {
            fail(&format!("{field} must be {n} bytes, got {}", b.len()));
        }
    }
    b
}

fn u64_dec(v: &Value, field: &str) -> u64 {
    match v.get(field) {
        Some(Value::String(s)) => s.parse().unwrap_or_else(|_| fail(&format!("{field} is not a u64 decimal"))),
        Some(Value::Number(n)) => n.as_u64().unwrap_or_else(|| fail(&format!("{field} is not a u64"))),
        _ => fail(&format!("missing {field}")),
    }
}

fn array<'a>(v: &'a Value, field: &str) -> &'a Vec<Value> {
    v.get(field).and_then(Value::as_array).unwrap_or_else(|| fail(&format!("missing array {field}")))
}

fn build_stdin(w: &Value) -> SP1Stdin {
    let mut stdin = SP1Stdin::new();
    stdin.write(&bytes(w, "body", None));
    stdin.write(&bytes(w, "root", Some(32)));
    let inputs = array(w, "inputs");
    stdin.write(&(inputs.len() as u32));
    for i in inputs {
        stdin.write(&u64_dec(i, "value"));
        stdin.write(&bytes(i, "blinding", Some(32)));
        stdin.write(&bytes(i, "pub_seed", Some(32)));
        stdin.write(&bytes(i, "nk", Some(32)));
        stdin.write(&u64_dec(i, "leaf_index"));
        let path = array(i, "path");
        if path.len() != TREE_DEPTH {
            fail(&format!("path must have {TREE_DEPTH} entries, got {}", path.len()));
        }
        for (k, p) in path.iter().enumerate() {
            let s = p.as_str().unwrap_or_else(|| fail(&format!("path[{k}] is not a string")));
            let b = hex::decode(s.strip_prefix("0x").unwrap_or(s)).unwrap_or_else(|_| fail(&format!("path[{k}] is not hex")));
            if b.len() != 32 {
                fail(&format!("path[{k}] must be 32 bytes"));
            }
            stdin.write(&b);
        }
        stdin.write(&bytes(i, "sig", Some(SIG_LEN)));
        match i.get("joint") {
            None | Some(Value::Null) => stdin.write(&0u8),
            Some(j) => {
                let slot = j.get("slot").and_then(Value::as_u64).filter(|&s| s <= 1).unwrap_or_else(|| fail("joint.slot is 0 or 1"));
                stdin.write(&1u8);
                stdin.write(&(slot as u8));
                stdin.write(&bytes(j, "preimage", Some(32)));
                stdin.write(&bytes(j, "other_auth", Some(32)));
                stdin.write(&bytes(j, "other_lock", Some(32)));
            }
        }
    }
    let outputs = array(w, "outputs");
    stdin.write(&(outputs.len() as u32));
    for o in outputs {
        stdin.write(&u64_dec(o, "value"));
        stdin.write(&bytes(o, "blinding", Some(32)));
    }
    stdin
}

fn hex0x(b: &[u8]) -> String {
    format!("0x{}", hex::encode(b))
}

fn main() {
    let mut raw = String::new();
    std::io::stdin().read_to_string(&mut raw).unwrap_or_else(|e| fail(&format!("read stdin: {e}")));
    let w: Value = serde_json::from_str(&raw).unwrap_or_else(|e| fail(&format!("witness json: {e}")));
    let stdin = build_stdin(&w);
    match std::env::var("PROVE_MODE").unwrap_or_else(|_| "execute".into()).as_str() {
        "execute" => {
            let client = ProverClient::builder().cpu().build();
            let (pv, report) = client
                .execute(Elf::Static(ELF), stdin)
                .calculate_gas(true)
                .run()
                .unwrap_or_else(|e| fail(&format!("guest rejected the witness: {e}")));
            if report.exit_code != 0 {
                fail(&format!("guest rejected the witness (exit code {})", report.exit_code));
            }
            println!(
                "{}",
                json!({ "public_values": hex0x(pv.as_slice()), "cycles": report.total_instruction_count(), "gas": report.gas() })
            );
        }
        "compressed" => {
            use sp1_primitives::SP1Field;
            let rpc = std::env::var("NETWORK_RPC_URL").unwrap_or_else(|_| DEFAULT_RPC.into());
            let client = ProverClient::builder().network().rpc_url(&rpc).build();
            let (_, report) = client
                .execute(Elf::Static(ELF), stdin.clone())
                .run()
                .unwrap_or_else(|e| fail(&format!("guest rejected the witness: {e}")));
            if report.exit_code != 0 {
                fail(&format!("guest rejected the witness (exit code {})", report.exit_code));
            }
            let pk = client.setup(Elf::Static(ELF)).unwrap_or_else(|e| fail(&format!("setup: {e}")));
            let vk = pk.verifying_key();
            let proof = client.prove(&pk, stdin).compressed().run().unwrap_or_else(|e| fail(&format!("compressed proof: {e}")));
            let inner = bincode::serialize(&proof.proof).unwrap_or_else(|e| fail(&format!("serialize proof: {e}")));
            let vk_hash: [SP1Field; 8] = vk.hash_koalabear();
            let vk_bytes = bincode::serialize(&vk_hash).unwrap_or_else(|e| fail(&format!("serialize vkey hash: {e}")));
            let pv = proof.public_values.as_slice();
            if let Err(e) = sp1_verifier::compressed::SP1CompressedVerifierRaw::verify_with_public_values(&inner, pv, &vk_bytes) {
                fail(&format!("compressed proof failed local verification: {e}"));
            }
            println!("{}", json!({ "proof_bytes": inner.len(), "public_values": hex0x(pv), "vkey": vk.bytes32(), "proof": hex0x(&inner) }));
        }
        "network" => {
            let rpc = std::env::var("NETWORK_RPC_URL").unwrap_or_else(|_| DEFAULT_RPC.into());
            let client = ProverClient::builder().network().rpc_url(&rpc).build();
            let (_, report) = client
                .execute(Elf::Static(ELF), stdin.clone())
                .run()
                .unwrap_or_else(|e| fail(&format!("guest rejected the witness: {e}")));
            if report.exit_code != 0 {
                fail(&format!("guest rejected the witness (exit code {})", report.exit_code));
            }
            let pk = client.setup(Elf::Static(ELF)).unwrap_or_else(|e| fail(&format!("setup: {e}")));
            let vkey = pk.verifying_key().bytes32();
            let proof = client.prove(&pk, stdin).groth16().run().unwrap_or_else(|e| fail(&format!("groth16 proof: {e}")));
            let proof_bytes = proof.bytes();
            let pv = proof.public_values.as_slice();
            if let Err(e) = sp1_verifier::Groth16Verifier::verify(&proof_bytes, pv, &vkey, &sp1_verifier::GROTH16_VK_BYTES) {
                fail(&format!("network proof failed local verification: {e}"));
            }
            println!("{}", json!({ "proof": hex0x(&proof_bytes), "public_values": hex0x(pv), "vkey": vkey }));
        }
        other => fail(&format!("unknown PROVE_MODE {other}")),
    }
}
