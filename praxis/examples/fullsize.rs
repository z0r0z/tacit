//! Encrypt a message to the statement of an SP1 proof at the paper's parameters and open it with that proof, in one
//! process, timing each stage. At full size this needs a machine with about 256 GB of memory.
//!   cargo run --release --features parallel --example fullsize -- Groth16Verifier.sol sample-proof.json
//!   cargo run --release --example fullsize -- --toy          (a small equation and toy parameters, seconds)
use ark_bn254::{Fq, Fr};
use ark_ff::{BigInteger, Field, PrimeField};
use num_bigint::BigUint;
use rand::{rngs::StdRng, Rng, SeedableRng};
use std::time::Instant;
use tacit_praxis::enc::{Builder, Lin};
use tacit_praxis::ext::Ext;
use tacit_praxis::forms::RingForms;
use tacit_praxis::g16::{encode, p_big};
use tacit_praxis::grid::{decrypt, encrypt, sample, Ciphertext, Grid};
use tacit_praxis::opening::Qap;
use tacit_praxis::pairing::Bn254;
use tacit_praxis::sp1::{proof_from_json, vk_from_solidity};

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

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let toy = args.iter().any(|a| a == "--toy");
    let mut b = Builder::<Fr>::new(p_big(), 8);
    // the paper's Table 4, chosen for its own system size and not re-derived for this one
    let p = if toy {
        let p = BigUint::from_bytes_le(&Fq::MODULUS.to_bytes_le());
        let x = Fq::from(987654321u64);
        let y = Fq::from(12345u64) * x.inverse().unwrap();
        let big = |v: Fq| BigUint::from_bytes_le(&v.into_bigint().to_bytes_le());
        let (xw, yw) = (b.alloc(&big(x)), b.alloc(&big(y)));
        b.enforce(&[(Lin::word(xw), Lin::word(yw))], &Lin::constant(&p - 12345u32));
        Params { n: 128, k1: 8, k2: 8, k: 1, d_r: 64, g: 64, jq: 3, jr: 1 }
    } else {
        assert_eq!(args.len(), 2, "usage: fullsize Groth16Verifier.sol sample-proof.json | --toy");
        let vk = vk_from_solidity(&std::fs::read_to_string(&args[0]).unwrap());
        let (public, proof) = proof_from_json(&std::fs::read_to_string(&args[1]).unwrap());
        assert!(vk.verify(&public, &proof), "the proof does not verify");
        stage("encode", || encode(&mut b, &vk, &public, Some(&proof)));
        Params { n: 4608, k1: 192, k2: 12, k: 71, d_r: 64, g: 1_736_375_024_658_487, jq: 11, jr: 1 }
    };
    let (system, values) = b.finish();
    let witness: Vec<bool> = values.iter().map(|v| *v == Fr::ONE).collect();
    println!("unknowns {}, constraints {} + {} Boolean", system.n, system.core().len(), system.n_bool);
    // the largest divisor of the constraint count up to 12 keeps the remainder in chunks
    let jr = if toy { p.jr } else { (1..=12).rev().find(|j| system.core().len() % j == 0).unwrap() };

    let ext = Ext::new(p.n, Fr::from(5u64));
    let grid = Grid::new(p.n, p.k1, p.k2).chunks(p.jq, jr);
    let q = stage("quadratic arithmetic program", || Qap::setup_cosets(&system));
    drop(system);
    // from the operating system: whoever can guess the coins can open the lock
    let mut rng = StdRng::from_entropy();
    let seed: [u8; 32] = rng.gen();
    let phi = stage("forms", || RingForms::<Fr>::from_seed(&seed, q.n, p.k, p.d_r));
    let coins = stage("coins", || sample(&mut rng, &q, &ext, &grid, p.g));
    let msg: [u8; 32] = rng.gen();
    let ct: Ciphertext<Fr, Bn254> = stage("encrypt", || encrypt(&q, &ext, &grid, &phi, p.g, &coins, msg));
    drop(coins);

    let g1 = 2 * ct.f.iter().map(Vec::len).sum::<usize>() + ct.quo.len() + ct.rem.len() + ct.ycol.len();
    let pairs = 2 * ct.h.iter().chain(&ct.ah).map(Vec::len).sum::<usize>();
    let cube = |c: &Vec<Vec<Vec<_>>>| c.iter().flatten().map(Vec::len).sum::<usize>();
    let g2 = pairs + ct.s.len() + ct.as_.len() + cube(&ct.bquo) + cube(&ct.abquo) + cube(&ct.brem) + cube(&ct.abrem)
        + ct.btie.iter().chain(&ct.abtie).map(|t| t.2.len()).sum::<usize>();
    println!("ciphertext: {g1} G1 and {g2} G2 elements, {:.2} GiB compressed", (32 * g1 + 64 * g2) as f64 / (1u64 << 30) as f64);

    let opened = stage("decrypt", || decrypt(&q, &ext, &grid, &phi, &ct, &witness));
    assert_eq!(opened.expect("the proof opens it").0, msg);
    println!("opened: the message came back");
}
