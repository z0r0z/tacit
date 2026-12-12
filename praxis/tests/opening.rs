use ark_ff::{One, UniformRand, Zero};
use rand::{rngs::StdRng, Rng, SeedableRng};
use tacit_praxis::group::Mock;
use tacit_praxis::opening::*;
use tacit_praxis::pairing::{Bls12, MockPairing};
use tacit_praxis::system::{dot, Constraint, System};

type Fr = ark_bls12_381::Fr;

fn planted(rng: &mut StdRng, n: usize, m: usize) -> (System<Fr>, Vec<bool>) {
    let w: Vec<bool> = (0..=n).map(|i| i == 0 || rng.gen_bool(0.5)).collect();
    let wf: Vec<Fr> = w.iter().map(|&b| if b { Fr::one() } else { Fr::zero() }).collect();
    let sparse = |rng: &mut StdRng| -> Vec<Fr> { (0..=n).map(|_| if rng.gen_bool(0.3) { Fr::rand(rng) } else { Fr::zero() }).collect() };
    let mut cons = Vec::new();
    for _ in 0..m {
        let (a, b) = (sparse(rng), sparse(rng));
        let mut c = sparse(rng);
        let cw = dot(&c, &wf);
        c[0] += dot(&a, &wf) * dot(&b, &wf) - cw;
        cons.push(Constraint::dense(vec![(a, b)], c));
    }
    (System::with_booleanity(n, cons), w)
}

fn non_witnesses(s: &System<Fr>, w: &[bool]) -> Vec<Vec<bool>> {
    (1..w.len()).filter_map(|i| {
        let mut w2 = w.to_vec(); w2[i] = !w2[i];
        let wf: Vec<Fr> = w2.iter().map(|&b| if b { Fr::one() } else { Fr::zero() }).collect();
        if s.is_witness(&wf) { None } else { Some(w2) }
    }).collect()
}

#[test]
fn qap_criterion_holds_exactly_for_witnesses() {
    let mut rng = StdRng::seed_from_u64(1);
    for _ in 0..5 {
        let (s, w) = planted(&mut rng, 6, 3);
        let q = Qap::setup(&s);
        assert!(witness_polys(&q, &w).is_some(), "a witness has an allowed remainder and an exact quotient");
        for w2 in non_witnesses(&s, &w) { assert!(witness_polys(&q, &w2).is_none(), "a non-witness has no allowed remainder"); }
    }
}

#[test]
fn mock_pairing_decrypts_and_matches_the_algebra() {
    let mut rng = StdRng::seed_from_u64(2);
    for round in 0..5 {
        let (s, w) = planted(&mut rng, 6 + round, 2 + round);
        let q = Qap::setup(&s);
        let g = 1u64 << 8;
        let c = Coins::sample(&mut rng, &q, g);
        let msg: [u8; 32] = rng.gen();
        let ct: Ciphertext<Fr, MockPairing> = encrypt(&q, g, &c, msg);
        let (m, x) = decrypt(&q, &ct, &w).expect("a witness decrypts");
        assert_eq!(m, msg);
        let rw: u64 = w.iter().zip(&c.r).filter(|(b, _)| **b).map(|(_, r)| *r).sum();
        assert_eq!(x as u64, rw);
        let _ = expected(&q, &c, &w);
        let _: Mock<Fr> = Mock(Fr::one());
        for w2 in non_witnesses(&s, &w) { assert!(decrypt(&q, &ct, &w2).is_none()); }
    }
}

#[test]
fn real_bn254_pairings_decrypt() {
    let mut rng = StdRng::seed_from_u64(3);
    let (s, w) = planted(&mut rng, 5, 2);
    let q = Qap::setup(&s);
    let g = 1u64 << 6;
    let c = Coins::sample(&mut rng, &q, g);
    let msg: [u8; 32] = rng.gen();
    let ct: Ciphertext<Fr, Bls12> = encrypt(&q, g, &c, msg);
    let (m, _) = decrypt(&q, &ct, &w).expect("a witness decrypts over BN254");
    assert_eq!(m, msg);
    let w2 = non_witnesses(&s, &w).into_iter().next().unwrap();
    assert!(decrypt(&q, &ct, &w2).is_none());
}

// ── the coset QAP (Definition 4.6): sums of products in one constraint ──
fn planted_sums(rng: &mut StdRng, n: usize, m: usize, fmax: usize) -> (System<Fr>, Vec<bool>) {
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

#[test]
fn coset_qap_criterion_with_sums_of_products() {
    let mut rng = StdRng::seed_from_u64(4);
    for _ in 0..5 {
        let (s, w) = planted_sums(&mut rng, 7, 3, 6);
        let q = Qap::setup_cosets(&s);
        assert!(q.nu > s.f_max() && q.nu.is_power_of_two());
        assert_eq!(q.d(), s.n + 2 + q.nu * s.core().len(), "D = N + 2 + nu n_c");
        assert!(witness_polys(&q, &w).is_some());
        for w2 in non_witnesses(&s, &w) { assert!(witness_polys(&q, &w2).is_none()); }
    }
}

#[test]
fn coset_layer_decrypts_mock_and_bn254() {
    let mut rng = StdRng::seed_from_u64(5);
    for round in 0..4 {
        let (s, w) = planted_sums(&mut rng, 6 + round, 2 + round, 7);
        let q = Qap::setup_cosets(&s);
        let g = 1u64 << 8;
        let c = Coins::sample(&mut rng, &q, g);
        let msg: [u8; 32] = rng.gen();
        let ct: Ciphertext<Fr, MockPairing> = encrypt(&q, g, &c, msg);
        assert_eq!(decrypt(&q, &ct, &w).expect("a witness decrypts").0, msg);
        for w2 in non_witnesses(&s, &w) { assert!(decrypt(&q, &ct, &w2).is_none()); }
    }
    let (s, w) = planted_sums(&mut rng, 5, 2, 5);
    let q = Qap::setup_cosets(&s);
    let c = Coins::sample(&mut rng, &q, 64);
    let msg: [u8; 32] = rng.gen();
    let ct: Ciphertext<Fr, Bls12> = encrypt(&q, 64, &c, msg);
    assert_eq!(decrypt(&q, &ct, &w).expect("over BN254").0, msg);
}
