//! Print what a gate proof must carry to open a lock: the nonce words to prove with (SP1's `with_proof_nonce`) and the
//! five public inputs the lock's header names, in the order SP1's Groth16 takes them.
//!
//! cargo run --release --example poolnonce -- <the header PraxisPool.header(seed) returns, hex>
use ark_ff::{BigInteger, PrimeField};
use tacit_praxis::file::{proof_nonce, read_header};

fn main() {
    let arg = std::env::args().nth(1).expect("the pool header, hex");
    let s = arg.trim().trim_start_matches("0x");
    let bytes: Vec<u8> = (0..s.len()).step_by(2).map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap()).collect();
    let h = read_header(&mut &bytes[..]).expect("a pool header");
    let w = proof_nonce(&h);
    println!("NONCE {},{},{},{}", w[0], w[1], w[2], w[3]);
    for (i, x) in h.public.iter().enumerate() {
        let n = num_bigint::BigUint::from_bytes_be(&x.into_bigint().to_bytes_be());
        println!("PUBLIC{i} {n}");
    }
}
