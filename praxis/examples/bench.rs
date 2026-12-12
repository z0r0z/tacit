//! Cost per group operation on BN254 (one thread), and an end-to-end grid run, to extrapolate full-parameter Enc.
//! cargo run --release --offline --example bench
use ark_ff::{One, UniformRand, Zero};
use rand::{rngs::StdRng, Rng, SeedableRng};
use std::time::Instant;
use tacit_praxis::ext::Ext;
use tacit_praxis::grid::*;
use tacit_praxis::group::Encoding;
use tacit_praxis::opening::Qap;
use tacit_praxis::pairing::{Bilinear, Bls12, G1, G2};
use tacit_praxis::system::{dot, Constraint, System};
use tacit_praxis::weights2::forms;

type Fr = ark_bls12_381::Fr;

fn per<T>(label: &str, n: usize, f: impl FnOnce() -> T) -> f64 {
    let t = Instant::now(); let _ = std::hint::black_box(f()); let s = t.elapsed().as_secs_f64();
    println!("{label:<34} {n:>7} ops  {:>9.2} us/op", s * 1e6 / n as f64);
    s / n as f64
}

fn planted(rng: &mut StdRng, n: usize, m: usize, fmax: usize) -> (System<Fr>, Vec<bool>) {
    let w: Vec<bool> = (0..=n).map(|i| i == 0 || rng.gen_bool(0.5)).collect();
    let wf: Vec<Fr> = w.iter().map(|&b| if b { Fr::one() } else { Fr::zero() }).collect();
    let sparse = |rng: &mut StdRng| -> Vec<Fr> { (0..=n).map(|_| if rng.gen_bool(0.3) { Fr::rand(rng) } else { Fr::zero() }).collect() };
    let mut cons = Vec::new();
    for _ in 0..m {
        let f = rng.gen_range(1..=fmax);
        let prods: Vec<(Vec<Fr>, Vec<Fr>)> = (0..f).map(|_| (sparse(rng), sparse(rng))).collect();
        let lhs: Fr = prods.iter().map(|(a, b)| dot(a, &wf) * dot(b, &wf)).sum();
        let mut c = sparse(rng);
        let cw = dot(&c, &wf);
        c[0] += lhs - cw;
        cons.push(Constraint::dense(prods, c));
    }
    (System::with_booleanity(n, cons), w)
}

fn main() {
    let mut rng = StdRng::seed_from_u64(7);
    let m = 1 << 14;
    let v: Vec<Fr> = (0..m).map(|_| Fr::rand(&mut rng)).collect();
    println!("-- group operations (one thread)");
    let g1_one = per("G1 enc, one at a time", 1024, || v[..1024].iter().map(|x| G1::enc(*x)).collect::<Vec<_>>());
    let g1_b = per("G1 enc_many (fixed-base table)", m, || G1::enc_many(&v));
    let g2_one = per("G2 enc, one at a time", 512, || v[..512].iter().map(|x| G2::enc(*x)).collect::<Vec<_>>());
    let g2_b = per("G2 enc_many (fixed-base table)", m, || G2::enc_many(&v));
    let b1 = G1::enc_many(&v); let b2 = G2::enc_many(&v);
    let msm1 = per("G1 msm, per base", m, || G1::msm(&b1, &v));
    let msm2 = per("G2 msm, per base", m, || G2::msm(&b2, &v));
    let pr = per("pairing, one at a time", 32, || (0..32).map(|i| Bls12::pair(b1[i], b2[i])).collect::<Vec<_>>());
    let mp = per("multi_pair, per pair", 256, || Bls12::multi_pair(&b1[..256], &b2[..256]));
    println!("speedups: G1 enc x{:.1}, G2 enc x{:.1}, pairing x{:.1}", g1_one / g1_b, g2_one / g2_b, pr / mp);

    // full parameters (Table 4, Prop 5.7): 151,468,429 G1 and 56.83M G2 (both alpha copies) in the ciphertext
    let (n1, n2) = (151_468_429f64, 56_830_000f64);
    let enc_s = n1 * g1_b + n2 * g2_b;
    println!("-- full-parameter Enc (group part), extrapolated from this machine");
    println!("one thread: {:.0} s ({:.1} h); 32 threads at 80% scaling: {:.0} s", enc_s, enc_s / 3600.0, enc_s / (32.0 * 0.8));
    // Dec: the sums over the honest stack are additions; the MSMs are about K1*3K2 cells x (J + J') chunks plus Delta, Delta' powers
    let dec_msm = (351_001f64 + 315_392f64) * 11.0 * msm1 + (192.0 * 36.0 * 22.0) * msm2;
    println!("Dec MSMs: about {:.0} s one thread (the BSGS search is separate: ~2^29.4 steps)", dec_msm);

    println!("-- end-to-end grid over BN254 (n 16, K1 4, K2 2)");
    for nvars in [31usize, 63] {
        let (n, k1, k2) = (16usize, 4usize, 2usize);
        let ext = Ext::new(n, Fr::from(5u64));
        let grid = Grid::new(n, k1, k2);
        let (s, w) = planted(&mut rng, nvars, nvars / 4, 4);
        let q = Qap::setup_cosets(&s);
        let phi = forms::<Fr, _>(&mut rng, s.n + 1, n);
        let c = sample(&mut rng, &q, &ext, &grid, 1 << 16);
        let msg: [u8; 32] = rng.gen();
        let t = Instant::now();
        let ct: Ciphertext<Fr, Bls12> = encrypt(&q, &ext, &grid, &phi, 1 << 16, &c, msg);
        let te = t.elapsed().as_secs_f64();
        let g1n = ct.f.iter().map(|r| 2 * r.len()).sum::<usize>() + ct.quo.len() + ct.rem.len() + ct.ycol.len();
        let g2n = 2 * (ct.h.iter().map(|r| 2 * r.len()).sum::<usize>() + ct.s.len()
            + ct.bquo.iter().flatten().map(|x| x.len()).sum::<usize>() + ct.brem.iter().flatten().map(|x| x.len()).sum::<usize>()
            + ct.btie.iter().map(|x| x.2.len()).sum::<usize>());
        let t = Instant::now();
        let out = decrypt(&q, &ext, &grid, &phi, &ct, &w).expect("decrypts");
        let td = t.elapsed().as_secs_f64();
        assert_eq!(out.0, msg);
        println!("N {nvars:>3}: {g1n:>6} G1 + {g2n:>6} G2, Enc {te:.3} s (model {:.3} s), Dec {td:.3} s", g1n as f64 * g1_b + g2n as f64 * g2_b);
    }
}
