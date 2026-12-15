//! read an SP1 Groth16 proof on BLS12-381: the key and the proof as `export` (gnark's tool, in sp1's gnark-ffi) prints
//! them, and the five public inputs from the proof's JSON
use crate::g16_bls::{Proof, Vk};
use ark_bls12_381::{Fq, Fq2, Fr, G1Affine, G2Affine};
use ark_ff::PrimeField;
use std::str::FromStr;

fn fq(s: &str) -> Fq {
    Fq::from_str(s).ok().unwrap_or_else(|| panic!("not a field element: {s}"))
}

/// the decimal numbers of the first line starting with `name`, the `n`-th such line
fn numbers<'a>(text: &'a str, name: &str, n: usize) -> Vec<&'a str> {
    let line = text
        .lines()
        .filter(|l| l.split_whitespace().next() == Some(name))
        .nth(n)
        .unwrap_or_else(|| panic!("no {name} line {n}"));
    line.split_whitespace().skip(1).collect()
}

/// on the curve and in the right subgroup, or a panic
fn g1(v: &[&str]) -> G1Affine {
    assert_eq!(v.len(), 2, "a G1 point has two coordinates");
    let p = G1Affine::new(fq(v[0]), fq(v[1]));
    assert!(p.is_in_correct_subgroup_assuming_on_curve(), "G1 point outside its subgroup");
    p
}
fn g2(v: &[&str]) -> G2Affine {
    assert_eq!(v.len(), 4, "a G2 point has four coordinates");
    let p = G2Affine::new(Fq2::new(fq(v[0]), fq(v[1])), Fq2::new(fq(v[2]), fq(v[3])));
    assert!(p.is_in_correct_subgroup_assuming_on_curve(), "G2 point outside its subgroup");
    p
}

/// the key: five public inputs, so six `ic` points
pub fn vk_from_export(text: &str) -> Vk {
    let ic: Vec<G1Affine> = (0..).map_while(|i| text.lines().filter(|l| l.split_whitespace().next() == Some("ic")).nth(i)).map(|l| g1(&l.split_whitespace().skip(1).collect::<Vec<_>>())).collect();
    assert_eq!(ic.len(), 6, "SP1's verifier has five public inputs");
    Vk {
        alpha: g1(&numbers(text, "alpha", 0)),
        beta: g2(&numbers(text, "beta", 0)),
        gamma: g2(&numbers(text, "gamma", 0)),
        delta: g2(&numbers(text, "delta", 0)),
        ic,
    }
}

pub fn proof_from_export(text: &str) -> Proof {
    Proof { a: g1(&numbers(text, "a", 0)), b: g2(&numbers(text, "b", 0)), c: g1(&numbers(text, "c", 0)) }
}

/// the five public inputs, which fix what a lock encrypts to: the `public_inputs` member of the proof's JSON, which
/// must be an array of exactly five decimal strings. Anything else is a panic, not a shorter or shifted list: the
/// inputs are what a lock is encrypted to, so a misread one makes a lock nobody can open.
pub fn public_from_json(json: &str) -> Vec<Fr> {
    let key = "\"public_inputs\"";
    let after = &json[json.find(key).expect("no public_inputs") + key.len()..];
    let after = after.trim_start().strip_prefix(':').expect("public_inputs is not followed by ':'").trim_start();
    let list = after.strip_prefix('[').expect("public_inputs is not an array");
    let list = &list[..list.find(']').expect("public_inputs array is not closed")];
    let inputs: Vec<Fr> = list
        .split(',')
        .map(|x| {
            let x = x.trim().trim_matches('"');
            assert!(!x.is_empty() && x.bytes().all(|b| b.is_ascii_digit()), "public input is not a decimal number: {x:?}");
            let f = Fr::from_str(x).unwrap_or_else(|_| panic!("public input is not a field element: {x}"));
            assert!(f.into_bigint().to_string() == x, "public input is not canonical: {x}");
            f
        })
        .collect();
    assert_eq!(inputs.len(), 5, "SP1's verifier has five public inputs");
    inputs
}

#[cfg(test)]
mod tests {
    use super::public_from_json;
    const R: &str = "52435875175126190479447740508185965837690552500527637822603658699938581184513";

    fn json(first: &str) -> String {
        format!("{{\"public_inputs\": [\"{first}\", \"1\", \"2\", \"3\", \"4\"]}}")
    }

    #[test]
    fn a_canonical_input_is_read() {
        assert_eq!(public_from_json(&json("25")).len(), 5);
        assert_eq!(public_from_json(&json("0")).len(), 5);
    }

    #[test]
    #[should_panic]
    fn input_case_one() {
        public_from_json(&json(R));
    }

    #[test]
    #[should_panic]
    fn input_case_two() {
        public_from_json(&json("52435875175126190479447740508185965837690552500527637822603658699938581184538"));
    }
}
