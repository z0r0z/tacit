//! read a gnark Solidity verifier and an SP1 proof file into the encoder's types
use crate::g16::{Proof, Vk};
use ark_bn254::{Fq, Fq2, Fr, G1Affine, G2Affine};
use num_bigint::BigUint;
use std::str::FromStr;

pub fn vk_from_solidity(sol: &str) -> Vk {
    let constant = |name: &str| -> Fq {
        let tag = format!("uint256 constant {name} = ");
        let rest = &sol[sol.find(&tag).unwrap_or_else(|| panic!("no {name}")) + tag.len()..];
        Fq::from_str(rest.split(';').next().unwrap()).ok().unwrap()
    };
    let g1 = |n: &str| G1Affine::new(constant(&format!("{n}_X")), constant(&format!("{n}_Y")));
    let g2 = |n: &str| {
        let f = |a: &str| Fq2::new(constant(&format!("{n}_{a}_0")), constant(&format!("{n}_{a}_1")));
        G2Affine::new(f("X"), f("Y"))
    };
    // the contract stores -beta, -gamma, -delta
    Vk {
        alpha: g1("ALPHA"),
        beta: -g2("BETA_NEG"),
        gamma: -g2("GAMMA_NEG"),
        delta: -g2("DELTA_NEG"),
        ic: std::iter::once(g1("CONSTANT")).chain((0..5).map(|i| g1(&format!("PUB_{i}")))).collect(),
    }
}

/// the five public inputs, which fix what a lock encrypts to
pub fn public_from_json(json: &str) -> Vec<Fr> {
    let list = &json[json.find("\"public_inputs\"").expect("no public_inputs")..];
    list[list.find('[').unwrap() + 1..list.find(']').unwrap()]
        .split(',')
        .map(|x| Fr::from_str(x.trim().trim_matches('"')).ok().unwrap())
        .collect()
}

/// the five public inputs and the proof
pub fn proof_from_json(json: &str) -> (Vec<Fr>, Proof) {
    let after = |key: &str| &json[json.find(&format!("\"{key}\"")).unwrap_or_else(|| panic!("no {key}")) + key.len() + 2..];
    let public = public_from_json(json);
    let enc = after("encoded_proof").split('"').nth(1).unwrap();
    // 32-byte words: exit code, vk root, nonce, then A, B (imaginary part first), C
    let word = |i: usize| -> Fq { Fq::from(BigUint::parse_bytes(enc[64 * (3 + i)..64 * (4 + i)].as_bytes(), 16).unwrap()) };
    let proof = Proof {
        a: G1Affine::new(word(0), word(1)),
        b: G2Affine::new(Fq2::new(word(3), word(2)), Fq2::new(word(5), word(4))),
        c: G1Affine::new(word(6), word(7)),
    };
    (public, proof)
}
