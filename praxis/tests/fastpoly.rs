use ark_ff::{UniformRand, Zero};
use ark_poly::{DenseUVPolynomial, Polynomial};
use rand::{rngs::StdRng, SeedableRng};
use tacit_praxis::fastpoly::{divmod, exact_div, inv_mod_xk, mul, Poly, Tree};
use tacit_praxis::poly;

type Fr = ark_bls12_381::Fr;

fn rand_poly(rng: &mut StdRng, n: usize) -> Poly<Fr> { Poly::from_coefficients_vec((0..n).map(|_| Fr::rand(rng)).collect()) }

#[test]
fn newton_inverse_and_division_match_schoolbook() {
    let mut rng = StdRng::seed_from_u64(1);
    for (la, lb) in [(10usize, 3usize), (200, 7), (300, 120), (1000, 400), (513, 513), (40, 90)] {
        let a = rand_poly(&mut rng, la); let b = rand_poly(&mut rng, lb);
        let (q, r) = divmod(&a, &b);
        assert!(r.coeffs.len() < b.coeffs.len());
        assert_eq!(&mul(&q, &b) + &r, a, "a = q b + r at ({la}, {lb})");
        assert_eq!(exact_div(&mul(&a, &b), &b), Some(a.clone()));
    }
    let f = rand_poly(&mut rng, 300);
    let g = inv_mod_xk(&f, 257);
    let fg = mul(&f, &g);
    assert!(fg.coeffs[0] == Fr::from(1u64) && fg.coeffs[1..257].iter().all(|c| c.is_zero()));
}

#[test]
fn tree_eval_interpolate_lagrange_match_naive() {
    let mut rng = StdRng::seed_from_u64(2);
    for n in [1usize, 2, 5, 49, 130, 257] {
        let pts: Vec<Fr> = (0..n).map(|_| Fr::rand(&mut rng)).collect();
        let t = Tree::new(&pts);
        assert_eq!(t.root(), &poly::vanishing(&pts));
        let f = rand_poly(&mut rng, 2 * n + 3);
        assert_eq!(t.eval(&f), pts.iter().map(|p| f.evaluate(p)).collect::<Vec<_>>(), "eval at {n}");
        let vals: Vec<Fr> = (0..n).map(|_| Fr::rand(&mut rng)).collect();
        let ip = t.interpolate(&vals);
        assert_eq!(ip, poly::interpolate(&pts, &vals), "interpolate at {n}");
        let x = Fr::rand(&mut rng);
        assert_eq!(t.lagrange_at(x), poly::lagrange_at(&pts, x), "lagrange at {n}");
    }
}
