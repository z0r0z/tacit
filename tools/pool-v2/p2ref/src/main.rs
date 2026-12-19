// Runs the HorizenLabs reference Poseidon2 (files copied verbatim) over inputs read from stdin.
// Each input line: "<t> <hex> <hex> ..." (big-endian hex, 0x-prefixed). Output: the same line's permutation.
#![allow(dead_code, unused_imports)]
mod fields;
mod merkle_tree;
mod poseidon2;
mod utils;

use ark_ff::{BigInteger, PrimeField};
use fields::{bls12::FpBLS12, utils::from_hex};
use poseidon2::poseidon2::Poseidon2;
use poseidon2::poseidon2_instance_bls12::*;
use std::io::BufRead;

fn main() {
    let p2 = Poseidon2::new(&POSEIDON2_BLS_2_PARAMS);
    let p3 = Poseidon2::new(&POSEIDON2_BLS_3_PARAMS);
    let p4 = Poseidon2::new(&POSEIDON2_BLS_4_PARAMS);
    for line in std::io::stdin().lock().lines() {
        let line = line.unwrap();
        let parts: Vec<&str> = line.split_whitespace().collect();
        if parts.is_empty() { continue; }
        let t: usize = parts[0].parse().unwrap();
        let input: Vec<FpBLS12> = parts[1..].iter().map(|h| from_hex(h)).collect();
        assert_eq!(input.len(), t);
        let out = match t { 2 => p2.permutation(&input), 3 => p3.permutation(&input), 4 => p4.permutation(&input), _ => panic!() };
        let hexes: Vec<String> = out.iter().map(|x| format!("0x{}", hex::encode(x.into_bigint().to_bytes_be()))).collect();
        println!("{} {}", t, hexes.join(" "));
    }
}
