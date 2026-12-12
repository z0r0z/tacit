use ark_ff::UniformRand;
use ark_poly::DenseUVPolynomial;
use rand::{rngs::StdRng, SeedableRng};
use std::time::Instant;
use tacit_praxis::fastpoly::{mul, Poly, Tree, Divisor};
type Fr = ark_bls12_381::Fr;
fn main() {
    let mut rng = StdRng::seed_from_u64(4);
    for n in [1usize << 12, 1 << 13, 1 << 14] {
        let pts: Vec<Fr> = (0..n).map(|_| Fr::rand(&mut rng)).collect();
        let vals: Vec<Fr> = (0..n).map(|_| Fr::rand(&mut rng)).collect();
        let a = Poly::from_coefficients_vec(vals.clone());
        let t = Instant::now(); for _ in 0..8 { std::hint::black_box(mul(&a, &a)); } let tm = t.elapsed().as_secs_f64() / 8.0;
        let t = Instant::now(); let tr = Tree::new(&pts); let tn = t.elapsed().as_secs_f64();
        let t = Instant::now(); let p = tr.interpolate(&vals); let ti = t.elapsed().as_secs_f64();
        let t = Instant::now(); let _ = tr.eval(&p); let te = t.elapsed().as_secs_f64();
        let t = Instant::now(); let dv = Divisor::new(tr.root().clone(), n + 1); let td = t.elapsed().as_secs_f64();
        let big = mul(&p, tr.root());
        let t = Instant::now(); let _ = dv.exact_div(&big).unwrap(); let tx = t.elapsed().as_secs_f64();
        println!("n {n:>6}: mul {:.4}  tree {tn:.3}  interp {ti:.3}  eval {te:.3}  divisor {td:.3}  div {tx:.4}", tm);
    }
}
