use ark_ff::{Field, Fp64, MontBackend, MontConfig, One, UniformRand, Zero};
use rand::{rngs::StdRng, Rng, SeedableRng};
use tacit_praxis::group::{Encoding, Mock};
use tacit_praxis::system::{dot, unit, Constraint, System};
use tacit_praxis::template::*;

#[derive(MontConfig)]
#[modulus = "101"]
#[generator = "2"]
pub struct F101Config;
type F = Fp64<MontBackend<F101Config, 1>>;
type G = Mock<F>;

fn f(x: i64) -> F { if x >= 0 { F::from(x as u64) } else { -F::from((-x) as u64) } }
fn v(xs: &[i64]) -> Vec<F> { xs.iter().map(|&x| f(x)).collect() }

/// Example 2.1: w1 w3 = 1 and w2 (w1 + w3) = rhs, with the Booleanity of w1, w2, w3
fn toy(rhs: i64) -> System<F> {
    System::with_booleanity(3, vec![
        Constraint::dense(vec![(unit(4, 1), unit(4, 3))], unit(4, 0)),
        Constraint::dense(vec![(unit(4, 2), v(&[0, 1, 0, 1]))], v(&[rhs, 0, 0, 0])),
    ])
}

fn kat_coins(mu: Vec<F>) -> Coins<F> { Coins { y: v(&[22, 2, 16, 46]), r: vec![8, 9, 3, 4], kappa: f(13), alpha: f(7), mu } }

#[test]
fn example_2_1_systems() {
    let w = v(&[1, 1, 0, 1]);
    assert!(toy(0).is_witness(&w), "the true system has the witness (1,1,0,1)");
    let mut witnesses = 0;
    for bits in 0..8u32 {
        let w = vec![F::one(), f((bits & 1) as i64), f(((bits >> 1) & 1) as i64), f(((bits >> 2) & 1) as i64)];
        if toy(0).is_witness(&w) { witnesses += 1; }
        assert!(!toy(1).is_witness(&w), "the false system has no witness");
    }
    assert_eq!(witnesses, 1, "and only that one");
}

/// Example 2.3 (pp12-13), whatever test mask is drawn: 69, psi 70, r(w) 21, [89] over the base [86], centre 16, key 13
#[test]
fn example_2_3_known_answers() {
    let s = toy(0);
    let w = [true, true, false, true];
    for mu in [v(&[0, 0, 0, 0, 0]), v(&[5, 77, 3, 60, 18]), v(&[100, 1, 42, 9, 31])] {
        let c = kat_coins(mu);
        let ct: Ciphertext<G> = encrypt(&s, 8, &c, [7u8; 32]);
        let cm = combine::<F, G>(&ct, &w);
        assert_eq!(cm.lambda, Mock(f(69)), "kappa + psi r(w)");
        assert_eq!(cm.psi, Mock(f(70)), "psi = y(w)");
        assert_eq!(r_of(&c, &w), 21);
        assert_eq!(cm.alambda.sub(ct.akappa), Mock(f(89)), "[alpha psi r(w)]");
        assert_eq!(cm.apsi, Mock(f(86)), "the base [alpha psi]");
        assert_eq!(centre(&w, 8), 16);
        assert_eq!(cm.lambda.sub(cm.psi.mul(f(21))), Mock(f(13)), "69 - 21 * 70 = 13, the key scalar");
        let (m, x) = decrypt::<F, G>(&ct, &w).expect("the witness decrypts");
        assert_eq!(x, 21);
        assert_eq!(m, [7u8; 32]);
    }
}

/// Example 2.3, the false system: the cheat 1/2 (u u^T + u' u'^T) gives 63, behind r(u) = 21 and r(u') = 24
#[test]
fn example_2_3_cheat() {
    let s = toy(1);
    let (u, u2) = (v(&[1, 1, 0, 1]), v(&[1, 1, 1, 1]));
    for t in 0..s.constraints.len() {
        let res = s.residual(t, &u) + s.residual(t, &u2);
        assert!(res.is_zero(), "the residuals cancel with weights 1/2, 1/2, so the mixture passes every test");
    }
    let half = F::from(2u64).inverse().unwrap();
    for mu in [v(&[0, 0, 0, 0, 0]), v(&[11, 22, 33, 44, 55])] {
        let c = kat_coins(mu);
        let t = table(&s, &c);
        let mut sum = F::zero();
        for i in 0..4 { for j in 0..4 { sum += half * (u[i] * u[j] + u2[i] * u2[j]) * t[i][j]; } }
        assert_eq!(sum, f(63), "the test mask cancels on the passing cheat; 63 whatever mu");
        assert_eq!(half * dot(&c.y, &u), f(35));
        assert_eq!(half * dot(&c.y, &u2), f(43));
    }
}

// ── random systems with a planted witness, over the BN254 scalar field ──
type Fr = ark_bls12_381::Fr;
type Gr = Mock<Fr>;

fn planted(rng: &mut StdRng, n: usize, m: usize, products: usize) -> (System<Fr>, Vec<bool>) {
    let w: Vec<bool> = (0..=n).map(|i| i == 0 || rng.gen_bool(0.5)).collect();
    let wf: Vec<Fr> = w.iter().map(|&b| if b { Fr::one() } else { Fr::zero() }).collect();
    let sparse = |rng: &mut StdRng| -> Vec<Fr> { (0..=n).map(|_| if rng.gen_bool(0.3) { Fr::rand(rng) } else { Fr::zero() }).collect() };
    let mut cons = Vec::new();
    for _ in 0..m {
        let prods: Vec<(Vec<Fr>, Vec<Fr>)> = (0..products).map(|_| (sparse(rng), sparse(rng))).collect();
        let lhs: Fr = prods.iter().map(|(a, b)| dot(a, &wf) * dot(b, &wf)).sum();
        let mut c = sparse(rng);
        let cw = dot(&c, &wf);
        c[0] += lhs - cw;                                  // so that c(w) = sum a(w) b(w): w satisfies it
        cons.push(Constraint::dense(prods, c));
    }
    let s = System::with_booleanity(n, cons);
    assert!(s.is_witness(&wf));
    (s, w)
}

#[test]
fn planted_witness_decrypts_and_others_do_not() {
    let mut rng = StdRng::seed_from_u64(2971);
    for round in 0..6 {
        let (n, g) = (8 + round * 2, 1u64 << 8);
        let (s, w) = planted(&mut rng, n, 3 + round, 1 + round % 3);
        let c = Coins::sample(&mut rng, &s, g);
        let msg: [u8; 32] = rng.gen();
        let ct: Ciphertext<Gr> = encrypt(&s, g, &c, msg);
        let (m, x) = decrypt::<Fr, Gr>(&ct, &w).expect("a witness decrypts");
        assert_eq!(m, msg);
        assert_eq!(x as u64, r_of(&c, &w), "the search finds r(w)");
        // every other Boolean assignment that is not a witness finds nothing (the test mask makes the target uniform)
        for flip in 1..=n {
            let mut w2 = w.clone();
            w2[flip] = !w2[flip];
            let wf: Vec<Fr> = w2.iter().map(|&b| if b { Fr::one() } else { Fr::zero() }).collect();
            if s.is_witness(&wf) { continue; }
            assert!(decrypt::<Fr, Gr>(&ct, &w2).is_none(), "a non-witness does not decrypt (round {round}, flip {flip})");
        }
    }
}
