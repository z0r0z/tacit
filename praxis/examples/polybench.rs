//! QAP setup and the decryptor's polynomial work at growing D (one thread): quasi-linear, extrapolated to Table 4.
use ark_ff::{One, UniformRand, Zero};
use rand::{rngs::StdRng, Rng, SeedableRng};
use std::time::Instant;
use tacit_praxis::opening::Qap;
use tacit_praxis::system::{dot, Constraint, System};
type Fr = ark_bls12_381::Fr;

fn main() {
    let mut rng = StdRng::seed_from_u64(3);
    let mut last = (0f64, 0f64);
    for n in [1usize << 12, 1 << 13, 1 << 14, 1 << 15] {
        let w: Vec<bool> = (0..=n).map(|i| i == 0 || rng.gen_bool(0.5)).collect();
        let wf: Vec<Fr> = w.iter().map(|&b| if b { Fr::one() } else { Fr::zero() }).collect();
        let sp = |rng: &mut StdRng| -> Vec<Fr> { (0..=n).map(|_| if rng.gen_bool(0.01) { Fr::rand(rng) } else { Fr::zero() }).collect() };
        let cons: Vec<Constraint<Fr>> = (0..16).map(|_| {
            let prods: Vec<(Vec<Fr>, Vec<Fr>)> = (0..3).map(|_| (sp(&mut rng), sp(&mut rng))).collect();
            let lhs: Fr = prods.iter().map(|(a, b)| dot(a, &wf) * dot(b, &wf)).sum();
            let mut c = sp(&mut rng); let cw = dot(&c, &wf); c[0] += lhs - cw;
            Constraint::dense(prods, c)
        }).collect();
        let s = System::with_booleanity(n, cons);
        let t = Instant::now(); let q = Qap::setup_cosets(&s); let ts = t.elapsed().as_secs_f64();
        let t = Instant::now();
        let (base, _r) = q.witness_base(&wf).expect("a witness");
        let (hoth, hkey) = q.quotients(&base).expect("exact");
        let tw = t.elapsed().as_secs_f64();
        let d = q.d() as f64;
        println!("N {n:>6}  D {:>7}  setup {ts:>7.3} s  witness polys {tw:>7.3} s  (deg h {} {})", q.d(), hoth.coeffs.len(), hkey.coeffs.len());
        last = (d, tw + ts);
    }
    let (d, t) = last;
    let full = 3_861_011f64;                                  // J Delta at Table 4 (11 x 351,001)
    let lg = |x: f64| x.log2();
    let ext = t * (full / d) * (lg(full) / lg(d)).powi(2);
    println!("extrapolated to D {full}: about {ext:.0} s one thread (setup + one decryptor's polynomials)");
}
