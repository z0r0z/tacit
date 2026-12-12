use ark_bls12_381::{Fq, Fq2, Fr, G1Affine, G1Projective, G2Affine, G2Projective};
use ark_ec::{AffineRepr, CurveGroup};
use ark_ff::{BigInteger, Field, PrimeField, UniformRand};
use rand::{rngs::StdRng, SeedableRng};
use tacit_praxis::enc::Builder;
use tacit_praxis::g16_bls::{encode, loop_count, p_big, psi, residue, Proof, Vk};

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

fn unsatisfied(vk: &Vk, public: &[Fr], proof: &Proof) -> (usize, usize) {
    let mut b = Builder::<Fr>::new(p_big(), 8);
    b.keep = false;
    encode(&mut b, vk, public, Some(proof));
    (b.stats.unsatisfied, b.unknowns())
}

/// a point of E(Fp) outside G1 with no G1 part: killed by r
fn outside_g1(r: &mut StdRng) -> G1Affine {
    loop {
        if let Some(p) = G1Affine::get_point_from_x_unchecked(Fq::rand(r), false) {
            let t = p.mul_bigint(Fr::MODULUS).into_affine();
            if !t.is_zero() {
                return t;
            }
        }
    }
}

#[test]
fn psi_ends_the_loop_exactly_on_g2() {
    let x = [loop_count()];
    let passes = |b: G2Affine| b.mul_bigint(x).into_affine() == -psi(b);
    let mut r = StdRng::seed_from_u64(11);
    let mut outside = 0;
    for _ in 0..40 {
        assert!(passes(G2Projective::rand(&mut r).into_affine()));
        let p = loop {
            if let Some(p) = G2Affine::get_point_from_x_unchecked(Fq2::rand(&mut r), false) {
                break p;
            }
        };
        if !p.is_in_correct_subgroup_assuming_on_curve() {
            outside += 1;
            assert!(!passes(p));
            let h = p.mul_bigint(Fr::MODULUS).into_affine();
            if !h.is_zero() {
                assert!(!passes(h));
            }
        }
    }
    assert!(outside > 30, "only {outside} points outside G2");
}

#[test]
fn lambda_is_a_multiple_of_r_and_the_residue_exists() {
    let r = num_bigint::BigUint::from_bytes_le(&Fr::MODULUS.to_bytes_le());
    assert_eq!(tacit_praxis::g16_bls::lambda() % &r, 0u32.into());
    let (vk, public, proof) = instance(3);
    assert!(vk.verify(&public, &proof));
    use ark_ec::pairing::Pairing;
    let neg = tacit_praxis::g16_bls::neg2;
    let f = ark_bls12_381::Bls12_381::multi_miller_loop([proof.a, vk.alpha, vk.l(&public), proof.c], [proof.b, neg(vk.beta), neg(vk.gamma), neg(vk.delta)]).0;
    assert!(residue(f).is_some());
    // a wrong product has none
    let g = ark_bls12_381::Bls12_381::multi_miller_loop([proof.a], [proof.b]).0;
    assert!(residue(g).is_none());
}

#[test]
fn valid_proof_satisfies_every_constraint() {
    let (vk, public, proof) = instance(7);
    assert!(vk.verify(&public, &proof));
    let (bad, n) = unsatisfied(&vk, &public, &proof);
    eprintln!("unknowns {n}");
    assert_eq!(bad, 0);
}

#[test]
fn wrong_proof_fails_somewhere() {
    let (vk, public, mut proof) = instance(7);
    proof.c = (proof.c + G1Affine::generator()).into_affine();
    assert!(!vk.verify(&public, &proof));
    assert!(unsatisfied(&vk, &public, &proof).0 > 0);
    let (vk, public, mut proof) = instance(8);
    proof.b = (proof.b + G2Affine::generator()).into_affine();
    assert!(!vk.verify(&public, &proof));
    assert!(unsatisfied(&vk, &public, &proof).0 > 0);
}

/// A and C off the subgroup by a part of order prime to r: the pairing does not see it, nor does the encoding
#[test]
fn g1_parts_outside_the_subgroup_do_not_matter() {
    let mut r = StdRng::seed_from_u64(5);
    let (vk, public, mut proof) = instance(9);
    let t = outside_g1(&mut r);
    let a: G1Projective = proof.a.into_group() + t;
    proof.a = a.into_affine();
    assert!(!proof.a.is_in_correct_subgroup_assuming_on_curve());
    assert!(vk.verify(&public, &proof));
    assert_eq!(unsatisfied(&vk, &public, &proof).0, 0);
}
