//! The coset method gives exactly what the general subproduct tree gives on the same points
use ark_ff::{FftField, Field, UniformRand, Zero};
use ark_poly::DenseUVPolynomial;
use rand::{rngs::StdRng, SeedableRng};
use tacit_praxis::coset::{consecutive_weights, Cosets, PointSet, Split};
use tacit_praxis::fastpoly::{derivative, Poly, Tree};
use std::sync::Arc;

type Fr = ark_bls12_381::Fr;

fn rand_poly(rng: &mut StdRng, n: usize) -> Poly<Fr> { Poly::from_coefficients_vec((0..n).map(|_| Fr::rand(rng)).collect()) }

fn same(rng: &mut StdRng, fast: &dyn PointSet<Fr>, pts: &[Fr], what: &str) {
    let slow = Tree::new(pts);
    let n = pts.len();
    assert_eq!(fast.root(), slow.root(), "root, {what}");
    for len in [0, 1, n / 2 + 1, n, 2 * n + 3] {
        let f = rand_poly(rng, len);
        assert_eq!(fast.eval(&f), slow.eval(&f), "eval of length {len}, {what}");
    }
    let vals: Vec<Fr> = (0..n).map(|_| Fr::rand(rng)).collect();
    assert_eq!(fast.interpolate(&vals), slow.interpolate(&vals), "interpolate, {what}");
    assert_eq!(fast.interpolate(&vec![Fr::zero(); n]), Poly::zero(), "interpolate zero, {what}");
    let x = Fr::rand(rng);
    assert_eq!(fast.lagrange_at(x), slow.lagrange_at(x), "lagrange, {what}");
}

fn cosets(nu: usize, nc: usize) -> Cosets<Fr> {
    Cosets::new(nu, &(0..nc).map(|t| Fr::GENERATOR.pow([t as u64 + 1])).collect::<Vec<_>>())
}

#[test]
fn cosets_match_the_tree() {
    let mut rng = StdRng::seed_from_u64(5);
    for (nu, nc) in [(2usize, 1usize), (4, 3), (4, 60), (8, 51), (64, 2)] {
        let c = cosets(nu, nc);
        let pts = c.pts.clone();
        same(&mut rng, &c, &pts, &format!("nu {nu}, nc {nc}"));
    }
}

#[test]
fn cosets_with_other_points_match_the_tree() {
    let mut rng = StdRng::seed_from_u64(6);
    for (nu, nc, extra) in [(2usize, 1usize, 1usize), (4, 3, 5), (8, 7, 130), (4, 60, 2), (16, 5, 200)] {
        // consecutive integers in a shuffled order, with the closed-form weights
        let order: Vec<usize> = (1..extra).chain([0]).collect();
        let others: Vec<Fr> = order.iter().map(|&j| Fr::from(1_000_003 + j as u64)).collect();
        let w = consecutive_weights::<Fr>(extra - 1);
        let tree = Tree::with_weights(&others, order.iter().map(|&j| w[j]).collect());
        let by_eval = Tree::new(&others);
        assert_eq!(tree.weights(), by_eval.weights(), "closed form, {extra} points");
        assert_eq!(by_eval.eval(&derivative(by_eval.root())).iter().zip(tree.weights()).map(|(d, w)| *d * w).collect::<Vec<_>>(), vec![Fr::ONE; extra]);
        let split = Split::new(Arc::new(cosets(nu, nc)), tree);
        let mut pts = split.c.pts.clone();
        pts.extend_from_slice(&others);
        same(&mut rng, &split, &pts, &format!("nu {nu}, nc {nc}, extra {extra}"));
    }
}

/// the tables `setup_cosets` builds agree with the general method on its own point list
#[test]
fn the_setup_matches_the_tree() {
    use ark_bls12_381::Fq;
    use ark_ff::{BigInteger, PrimeField};
    use num_bigint::BigUint;
    use tacit_praxis::enc::{Builder, Lin};
    use tacit_praxis::opening::Qap;

    let p = BigUint::from_bytes_le(&Fq::MODULUS.to_bytes_le());
    let big = |v: Fq| BigUint::from_bytes_le(&v.into_bigint().to_bytes_le());
    let x = Fq::from(987654321u64);
    let mut b = Builder::<Fr>::new(p.clone(), 8);
    let (xw, yw) = (b.alloc(&big(x)), b.alloc(&big(Fq::from(12345u64) * x.inverse().unwrap())));
    b.enforce(&[(Lin::word(xw), Lin::word(yw))], &Lin::constant(&p - 12345u32));
    let (system, _) = b.finish();
    let q = Qap::setup_cosets(&system);
    let mut rng = StdRng::seed_from_u64(7);
    same(&mut rng, q.tree.as_ref(), &q.pts, "all points of the setup");
    same(&mut rng, q.rem_tree.as_ref(), &q.rem_pts, "remainder points of the setup");
    let z0 = Tree::new(&q.p0).root().clone();
    assert_eq!(q.z0(), z0);
    for (p, inv) in q.rem_pts.iter().zip(&q.z0_rem_inv) {
        assert_eq!(ark_poly::Polynomial::evaluate(&z0, p) * inv, Fr::ONE);
    }
}
