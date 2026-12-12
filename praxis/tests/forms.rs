use ark_ff::{One, UniformRand, Zero};
use rand::{rngs::StdRng, Rng, SeedableRng};
use tacit_praxis::ext::Ext;
use tacit_praxis::forms::*;
use tacit_praxis::grid::*;
use tacit_praxis::opening::Qap;
use tacit_praxis::pairing::MockPairing;
use tacit_praxis::system::{dot, Constraint, System};
type Fr = ark_bls12_381::Fr;

/// the forms agree with the ring computation they are defined by (Definition 5.1)
#[test]
fn forms_match_the_ring_computation() {
    let mut rng = StdRng::seed_from_u64(51);
    for (nu, k, d) in [(9usize, 1usize, 2usize), (13, 2, 4), (30, 3, 8)] {
        let m = matrix::<Fr>(b"seed", nu, k, d);
        let phi = forms_of(&m, nu, d);
        assert_eq!(phi.len(), (k + 1) * d, "n = (k+1) d_R forms");
        assert_eq!(phi[0], { let mut e = vec![Fr::zero(); nu + 1]; e[0] = Fr::one(); e }, "phi_0 = e_0");
        for e in 1..d { assert!(phi[e].iter().all(|x| x.is_zero()), "phi_e = 0 for 0 < e < d_R"); }
        let w: Vec<Fr> = (0..=nu).map(|i| if i == 0 { Fr::one() } else { Fr::rand(&mut rng) }).collect();
        let l = nu.div_ceil(d);
        for i in 0..k {
            let mut acc: Vec<Fr> = m[i][0].iter().map(|x| *x * w[0]).collect();
            for j in 1..=l {
                let what: Vec<Fr> = (0..d).map(|s| w.get((j - 1) * d + s + 1).copied().unwrap_or(Fr::zero())).collect();
                let p = ring_mul(&m[i][j], &what);
                for s in 0..d { acc[s] += p[s]; }
            }
            for s in 0..d { assert_eq!(dot(&phi[(i + 1) * d + s], &w), acc[s], "row {i}, coefficient {s}"); }
        }
    }
    assert_ne!(matrix::<Fr>(b"seed", 9, 1, 2), matrix::<Fr>(b"other", 9, 1, 2), "the seed fixes the matrix");
}

/// the grid decrypts with seed-derived forms (n = (k+1) d_R must divide q - 1)
#[test]
fn grid_with_seed_forms() {
    let mut rng = StdRng::seed_from_u64(52);
    for (k, d, k1, k2) in [(1usize, 2usize, 1usize, 2usize), (1, 4, 2, 2), (3, 2, 2, 2)] {
        let n = (k + 1) * d;
        let ext = Ext::new(n, Fr::from(5u64));
        let grid = Grid::new(n, k1, k2);
        let nu = 8;
        let w: Vec<bool> = (0..=nu).map(|i| i == 0 || rng.gen_bool(0.5)).collect();
        let wf: Vec<Fr> = w.iter().map(|&b| if b { Fr::one() } else { Fr::zero() }).collect();
        let (a, b) = ((0..=nu).map(|_| Fr::rand(&mut rng)).collect::<Vec<_>>(), (0..=nu).map(|_| Fr::rand(&mut rng)).collect::<Vec<_>>());
        let mut c: Vec<Fr> = vec![Fr::zero(); nu + 1]; c[0] = dot(&a, &wf) * dot(&b, &wf);
        let s = System::with_booleanity(nu, vec![Constraint::dense(vec![(a, b)], c)]);
        let q = Qap::setup_cosets(&s);
        let seed: [u8; 13] = rng.gen();
        let phi = forms_from_seed::<Fr>(&seed, nu, k, d);
        let coins = sample(&mut rng, &q, &ext, &grid, 256);
        let msg: [u8; 32] = rng.gen();
        let ct: Ciphertext<Fr, MockPairing> = encrypt(&q, &ext, &grid, &phi, 256, &coins, msg);
        match decrypt(&q, &ext, &grid, &phi, &ct, &w) {
            Some((m, _)) => assert_eq!(m, msg),
            None => { // only when xi_key(w) = U_0(w) = 0, which Dec reports as bottom
                let z: Vec<Fr> = phi.iter().map(|p| dot(p, &wf)).collect();
                let u = ext.mul(&z, &ext.sigma(&z, n / 2 - 1));
                assert!(u[0].is_zero(), "decryption failed with a nonzero key weight (k {k}, d {d})");
            }
        }
    }
}

/// RingForms (the seeded matrix, never expanded) gives the same values and substitutions as the expanded rows
#[test]
fn ring_forms_match_the_expanded_rows() {
    let mut rng = StdRng::seed_from_u64(53);
    for (nu, k, d) in [(1usize, 1usize, 2usize), (9, 1, 2), (13, 2, 4), (30, 3, 8), (64, 2, 8), (100, 4, 16)] {
        let rf = RingForms::<Fr>::from_seed(b"ring", nu, k, d);
        let dense = forms_from_seed::<Fr>(b"ring", nu, k, d);
        assert_eq!((rf.n(), rf.n1()), (dense.n(), dense.n1()));
        let wb: Vec<Fr> = (0..=nu).map(|i| if i == 0 || rng.gen_bool(0.5) { Fr::one() } else { Fr::zero() }).collect();
        let wr: Vec<Fr> = (0..=nu).map(|i| if i == 0 { Fr::one() } else { Fr::rand(&mut rng) }).collect();
        for w in [&wb, &wr] { assert_eq!(rf.apply(w), dense.apply(w), "apply at ({nu}, {k}, {d})"); }
        for x in [Fr::zero(), Fr::one(), -Fr::one(), Fr::rand(&mut rng)] { assert_eq!(rf.subst(x), dense.subst(x), "subst at ({nu}, {k}, {d})"); }
    }
}

/// the grid decrypts with RingForms exactly as with the expanded forms
#[test]
fn grid_with_ring_forms() {
    let mut rng = StdRng::seed_from_u64(54);
    let (k, d, k1, k2) = (1usize, 4usize, 2usize, 2usize);
    let n = (k + 1) * d;
    let ext = Ext::new(n, Fr::from(5u64));
    let grid = Grid::new(n, k1, k2);
    let nu = 8;
    let mut done = 0;
    while done < 2 {
        let w: Vec<bool> = (0..=nu).map(|i| i == 0 || rng.gen_bool(0.5)).collect();
        let wf: Vec<Fr> = w.iter().map(|&b| if b { Fr::one() } else { Fr::zero() }).collect();
        let (a, b) = ((0..=nu).map(|_| Fr::rand(&mut rng)).collect::<Vec<_>>(), (0..=nu).map(|_| Fr::rand(&mut rng)).collect::<Vec<_>>());
        let mut c: Vec<Fr> = vec![Fr::zero(); nu + 1]; c[0] = dot(&a, &wf) * dot(&b, &wf);
        let s = System::with_booleanity(nu, vec![Constraint::dense(vec![(a, b)], c)]);
        let q = Qap::setup_cosets(&s);
        let seed: [u8; 13] = rng.gen();
        let rf = RingForms::<Fr>::from_seed(&seed, nu, k, d);
        let z = rf.apply(&wf);
        if ext.mul(&z, &ext.sigma(&z, n / 2 - 1))[0].is_zero() { continue; }          // a zero key weight is Dec's bottom
        let coins = sample(&mut rng, &q, &ext, &grid, 256);
        let msg: [u8; 32] = rng.gen();
        let ct: Ciphertext<Fr, MockPairing> = encrypt(&q, &ext, &grid, &rf, 256, &coins, msg);
        assert_eq!(decrypt(&q, &ext, &grid, &rf, &ct, &w).expect("decrypts with ring forms").0, msg);
        let dense = forms_from_seed::<Fr>(&seed, nu, k, d);
        let ct2: Ciphertext<Fr, MockPairing> = encrypt(&q, &ext, &grid, &dense, 256, &coins, msg);
        assert_eq!(ct2.masked, ct.masked, "the same coins give the same ciphertext key");
        done += 1;
    }
}

/// splitting the hashing across cores keeps every entry where it was
#[test]
fn the_matrix_is_in_order() {
    for (n_unknowns, k, d_r) in [(1usize, 1usize, 4usize), (200, 3, 4), (4097, 2, 8)] {
        let m = tacit_praxis::forms::matrix::<ark_bls12_381::Fr>(b"order", n_unknowns, k, d_r);
        let want: Vec<Vec<Vec<ark_bls12_381::Fr>>> = (0..k)
            .map(|i| (0..=n_unknowns.div_ceil(d_r)).map(|j| tacit_praxis::forms::h_seed(b"order", i, j, d_r)).collect())
            .collect();
        assert_eq!(m, want);
    }
}
