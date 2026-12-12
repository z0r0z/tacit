//! The five public inputs a v2 lock (`praxis/STATEMENT-v2.md`, kind 1) fixes for a pool, a seed and a gate program, as
//! `PraxisPool.header(seed)` builds them, for a lock made off chain (`praxis share` takes the JSON this prints).
//!
//! cargo run --release --example v2statement -- <export.txt> <gate vkey, 0x + 64 hex> <chain id> <pool> <seed> <out.json>
//!
//! The ciphertext id hashes the encoder's words, one of which is the unknown count of the statement's encoding, and the
//! nonce is one of the encoded inputs: the inputs are encoded until the words stop changing.
use ark_bls12_381::Fr;
use ark_ff::{BigInteger, PrimeField};
use sha2::{Digest, Sha256};
use tacit_praxis::enc::Builder;
use tacit_praxis::file::{ciphertext_id, proof_nonce, proof_nonce_input};
use tacit_praxis::g16_bls::{encode, p_big};
use tacit_praxis::lock::{header, TABLE4};
use tacit_praxis::sp1::vk_from_export;

const VK_ROOT: &str = "002f850ee998974d6cc00e50cd0814b098c05bfade466d28573240d057f25352";

fn unhex(s: &str) -> Vec<u8> {
    let s = s.trim().trim_start_matches("0x");
    (0..s.len()).step_by(2).map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap()).collect()
}
fn dec(x: &Fr) -> String {
    num_bigint::BigUint::from_bytes_be(&x.into_bigint().to_bytes_be()).to_string()
}

fn main() {
    let a: Vec<String> = std::env::args().skip(1).collect();
    let [export, gate, chain, pool, seed, out] = &a[..] else { panic!("six arguments, see the top of the file") };
    let vk = vk_from_export(&std::fs::read_to_string(export).unwrap());
    let chain: u64 = chain.parse().unwrap();
    let (pool, seed): (Vec<u8>, [u8; 32]) = (unhex(pool), unhex(seed).try_into().unwrap());
    assert_eq!(pool.len(), 20);

    // S as `PraxisPool.gateValues(seed)` and `praxis_gate_core::statement` build it
    let mut s = b"tacit-praxis-statement-v2".to_vec();
    s.extend_from_slice(&1u32.to_le_bytes());
    s.extend_from_slice(&60u32.to_le_bytes());
    s.extend_from_slice(&chain.to_le_bytes());
    s.extend_from_slice(&pool);
    s.extend_from_slice(&seed);
    let mut d: [u8; 32] = Sha256::digest(&s).into();
    d[0] &= 0x1f;

    let mut public = [
        Fr::from_be_bytes_mod_order(&unhex(gate)),
        Fr::from_be_bytes_mod_order(&d),
        Fr::from(0u64),
        Fr::from_be_bytes_mod_order(&unhex(VK_ROOT)),
        Fr::from(0u64),
    ];
    let mut last = None;
    loop {
        let mut b = Builder::<Fr>::new(p_big(), 8);
        encode(&mut b, &vk, &public, None);
        let (system, _) = b.finish();
        let h = header(&system, &TABLE4, seed, public);
        let id = ciphertext_id(&h);
        println!("unknowns {} id {}", system.n, id.iter().map(|x| format!("{x:02x}")).collect::<String>());
        let words = proof_nonce(&h);
        public[4] = proof_nonce_input(words);
        if last == Some(id) {
            println!("NONCE {},{},{},{}", words[0], words[1], words[2], words[3]);
            break;
        }
        last = Some(id);
    }
    let json = format!("{{\"public_inputs\":[{}]}}\n", public.iter().map(|x| format!("\"{}\"", dec(x))).collect::<Vec<_>>().join(","));
    std::fs::write(out, &json).unwrap();
    print!("{json}");
}
