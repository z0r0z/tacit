//! encode a Groth16 verifier, check the assignment constraint by constraint, report the size
//!   cargo run --release --example g16size [limb] [--bad]
use ark_bn254::{Fr, G1Affine, G2Affine};
use ark_ec::{AffineRepr, CurveGroup};
use ark_ff::{Field, UniformRand};
use rand::{rngs::StdRng, SeedableRng};
use std::time::Instant;
use tacit_praxis::enc::Builder;
use tacit_praxis::g16::{encode, p_big, Proof, Vk};

/// a key and a proof with known exponents: a b = alpha beta + l gamma + c delta
fn instance(seed: u64) -> (Vk, Vec<Fr>, Proof) {
    let mut r = StdRng::seed_from_u64(seed);
    let mut s = || Fr::rand(&mut r);
    let g1 = |x: Fr| (G1Affine::generator() * x).into_affine();
    let g2 = |x: Fr| (G2Affine::generator() * x).into_affine();
    let (alpha, beta, gamma, delta) = (s(), s(), s(), s());
    let ic: Vec<Fr> = (0..6).map(|_| s()).collect();
    let public: Vec<Fr> = (0..5).map(|_| s()).collect();
    let l = ic[0] + public.iter().zip(&ic[1..]).map(|(x, k)| *x * k).sum::<Fr>();
    let (a, b) = (s(), s());
    let c = (a * b - alpha * beta - l * gamma) * delta.inverse().unwrap();
    let vk = Vk { alpha: g1(alpha), beta: g2(beta), gamma: g2(gamma), delta: g2(delta), ic: ic.iter().map(|x| g1(*x)).collect() };
    (vk, public, Proof { a: g1(a), b: g2(b), c: g1(c) })
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let limb: usize = args.first().and_then(|x| x.parse().ok()).unwrap_or(8);
    let bad = args.iter().any(|x| x == "--bad");
    let (vk, public, mut proof) = instance(7);
    assert!(vk.verify(&public, &proof));
    if bad {
        proof.c = (proof.c + G1Affine::generator()).into_affine();
        assert!(!vk.verify(&public, &proof));
    }
    let started = Instant::now();
    let mut b = Builder::<Fr>::new(p_big(), limb);
    b.keep = false;
    encode(&mut b, &vk, &public, Some(&proof));
    let s = b.stats.clone();
    let ones = b.values.iter().skip(1).filter(|x| **x).count();
    println!("limb {limb}, proof {}", if bad { "WRONG" } else { "valid" });
    println!("unknowns      {}", b.unknowns());
    println!("equations     {}", s.equations);
    println!("constraints   {}", s.constraints);
    println!("products max  {}", s.products_max);
    println!("nonzeros      2^{:.2}", (s.nonzeros as f64).log2());
    println!("ones          {:.1}%", 100.0 * ones as f64 / b.unknowns() as f64);
    println!("unsatisfied   {}", s.unsatisfied);
    println!("seconds       {:.0}", started.elapsed().as_secs_f64());
}
