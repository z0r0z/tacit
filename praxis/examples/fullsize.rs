//! Encrypt a message to the statement of an SP1 proof at the paper's parameters and open it with that proof, in one
//! process, timing each stage. At full size this needs a machine with about 256 GB of memory.
//!   cargo run --release --features parallel --example fullsize -- Groth16Verifier.sol sample-proof.json
//!   cargo run --release --example fullsize -- --toy          (a small equation and toy parameters, seconds)
use ark_bls12_381::{Fq, Fr};
use ark_ff::{BigInteger, Field, PrimeField};
use num_bigint::BigUint;
use rand::{rngs::StdRng, Rng, SeedableRng};
use std::time::Instant;
use tacit_praxis::enc::{Builder, Lin};
use tacit_praxis::ext::Ext;
use tacit_praxis::forms::RingForms;
use tacit_praxis::g16_bls::{encode, p_big};
use tacit_praxis::grid::{decrypt, encrypt, sample, Ciphertext, Grid};
use tacit_praxis::opening::Qap;
use tacit_praxis::pairing::Bls12;
use ark_bls12_381::{G1Affine, G2Affine};
use tacit_praxis::sp1::{proof_from_export, public_from_json, vk_from_export};
use ark_ec::{AffineRepr, CurveGroup};
use ark_ff::UniformRand;
use tacit_praxis::g16_bls::{Proof as G16Proof, Vk as G16Vk};

struct Params {
    n: usize,
    k1: usize,
    k2: usize,
    k: usize,
    d_r: usize,
    g: u64,
    jq: usize,
    jr: usize,
}

fn stage<T>(name: &str, f: impl FnOnce() -> T) -> T {
    let t = Instant::now();
    let out = f();
    println!("{name}: {:.1} s", t.elapsed().as_secs_f64());
    out
}

fn synthetic() -> (G16Vk, Vec<Fr>, G16Proof) {
    let mut r = StdRng::seed_from_u64(7);
    let mut s = || Fr::rand(&mut r);
    let g1 = |x: Fr| (G1Affine::generator() * x).into_affine();
    let g2 = |x: Fr| (G2Affine::generator() * x).into_affine();
    let (alpha, beta, gamma, delta) = (s(), s(), s(), s());
    let ic: Vec<Fr> = (0..6).map(|_| s()).collect();
    let public: Vec<Fr> = (0..5).map(|_| s()).collect();
    let l = ic[0] + public.iter().zip(&ic[1..]).map(|(x, k)| *x * k).sum::<Fr>();
    let (a, b) = (s(), s());
    let c = (a * b - alpha * beta - l * gamma) * delta.inverse().unwrap();
    let vk = G16Vk { alpha: g1(alpha), beta: g2(beta), gamma: g2(gamma), delta: g2(delta), ic: ic.iter().map(|x| g1(*x)).collect() };
    (vk, public, G16Proof { a: g1(a), b: g2(b), c: g1(c) })
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let mid = args.iter().any(|a| a == "--mid");
    let toy = mid || args.iter().any(|a| a == "--toy");
    let mut b = Builder::<Fr>::new(p_big(), 8);
    // the paper's Table 4 as re-derived for BLS12-381 (lock::TABLE4; tests/params.rs checks it)
    let p = if toy {
        let p = BigUint::from_bytes_le(&Fq::MODULUS.to_bytes_le());
        let x = Fq::from(987654321u64);
        let y = Fq::from(12345u64) * x.inverse().unwrap();
        let big = |v: Fq| BigUint::from_bytes_le(&v.into_bigint().to_bytes_le());
        let (xw, yw) = (b.alloc(&big(x)), b.alloc(&big(y)));
        b.enforce(&[(Lin::word(xw), Lin::word(yw))], &Lin::constant(&p - 12345u32));
        if mid { let e = |k: &str, d: u64| std::env::var(k).ok().and_then(|v| v.parse::<u64>().ok()).unwrap_or(d); Params { n: e("N", 4864) as usize, k1: e("K1", 152) as usize, k2: e("K2", 16) as usize, k: e("K", 75) as usize, d_r: e("DR", 64) as usize, g: e("G", 1_736_375_024_658_487), jq: e("JQ", 11) as usize, jr: 1 } } else { Params { n: 128, k1: 8, k2: 8, k: 1, d_r: 64, g: 64, jq: 3, jr: 1 } }
    } else {
        // no gnark BLS12-381 file reader yet: a key and a proof with known exponents, the same shape as a real one
        let (vk, public, proof) = if args.len() == 2 && !args[0].starts_with("--") {
            let text = std::fs::read_to_string(&args[0]).unwrap();
            (vk_from_export(&text), public_from_json(&std::fs::read_to_string(&args[1]).unwrap()), proof_from_export(&text))
        } else {
            synthetic()
        };
        assert!(vk.verify(&public, &proof), "the proof does not verify");
        stage("encode", || encode(&mut b, &vk, &public, Some(&proof)));
        { let t = tacit_praxis::lock::TABLE4; Params { n: t.n, k1: t.k1, k2: t.k2, k: t.k, d_r: t.d_r, g: t.g, jq: t.jq, jr: 1 } }
    };
    let (system, values) = b.finish();
    let witness: Vec<bool> = values.iter().map(|v| *v == Fr::ONE).collect();
    println!("unknowns {}, constraints {} + {} Boolean", system.n, system.core().len(), system.n_bool);
    // the largest divisor of the constraint count up to 12 keeps the remainder in chunks
    let jr = if toy { p.jr } else { (1..=12).rev().find(|j| system.core().len() % j == 0).unwrap() };

    let ext = Ext::new(p.n, Fr::from(std::env::var("C0").ok().and_then(|v| v.parse::<u64>().ok()).unwrap_or(tacit_praxis::lock::EXT_C0)));
    let grid = Grid::new(p.n, p.k1, p.k2).chunks(p.jq, jr);
    let q = stage("quadratic arithmetic program", || Qap::setup_cosets(&system));
    drop(system);
    // from the operating system: whoever can guess the coins can open the lock
    let mut rng = StdRng::from_entropy();
    let seed: [u8; 32] = rng.gen();
    let phi = stage("forms", || RingForms::<Fr>::from_seed(&seed, q.n, p.k, p.d_r));
    let coins = stage("coins", || sample(&mut rng, &q, &ext, &grid, p.g));
    let msg: [u8; 32] = rng.gen();
    let ct: Ciphertext<Fr, Bls12> = stage("encrypt", || encrypt(&q, &ext, &grid, &phi, p.g, &coins, msg));
    drop(coins);

    let g1 = 2 * ct.f.iter().map(Vec::len).sum::<usize>() + ct.quo.len() + ct.rem.len() + ct.ycol.len();
    let pairs = 2 * ct.h.iter().chain(&ct.ah).map(Vec::len).sum::<usize>();
    let cube = |c: &Vec<Vec<Vec<_>>>| c.iter().flatten().map(Vec::len).sum::<usize>();
    let g2 = pairs + ct.s.len() + ct.as_.len() + cube(&ct.bquo) + cube(&ct.abquo) + cube(&ct.brem) + cube(&ct.abrem)
        + ct.btie.iter().chain(&ct.abtie).map(|t| t.2.len()).sum::<usize>();
    println!("ciphertext: {g1} G1 and {g2} G2 elements, {:.2} GiB compressed", (48 * g1 + 96 * g2) as f64 / (1u64 << 30) as f64);

    let opened = stage("decrypt", || decrypt(&q, &ext, &grid, &phi, &ct, &witness));
    assert_eq!(opened.expect("the proof opens it").0, msg);
    println!("opened: the message came back");
}
