use ark_bls12_381::{Fq, Fr};
use ark_ff::{BigInteger, Field, PrimeField, Zero};
use num_bigint::BigUint;
use rand::{rngs::StdRng, Rng, SeedableRng};
use tacit_praxis::enc::{Builder, Lin};
use tacit_praxis::system::System;

fn p() -> BigUint {
    BigUint::from_bytes_le(&Fq::MODULUS.to_bytes_le())
}
fn q() -> BigUint {
    BigUint::from_bytes_le(&Fr::MODULUS.to_bytes_le())
}
fn rand_fp(r: &mut StdRng) -> BigUint {
    let mut b = [0u8; 48];
    r.fill(&mut b[..]);
    BigUint::from_bytes_le(&b) % p()
}
fn holds(sys: &System<Fr>, w: &[Fr], t: usize) -> bool {
    sys.residual(t, w).is_zero()
}

/// every assignment of a toy system: it can be satisfied exactly for the words with x y = z (mod p)
#[test]
fn exhaustive_toy_modulus() {
    for modulus in [5u32, 7] {
        let mut b = Builder::<Fr>::new(BigUint::from(modulus), 2);
        let (x, y, z) = (b.alloc(&0u32.into()), b.alloc(&0u32.into()), b.alloc(&0u32.into()));
        let minus_z = Lin::default().add_scaled(&Lin::word(z), &BigUint::from(modulus - 1), &b.p.clone());
        b.enforce(&[(Lin::word(x), Lin::word(y))], &minus_z);
        let (sys, _) = b.finish();
        let data = 9; // three words of three bits
        let aux = sys.n - data;
        assert!(data + aux <= 20, "toy system too large to enumerate: {}", sys.n);
        let core = sys.core().len();
        for d in 0u32..1 << data {
            let (xv, yv, zv) = (d & 7, (d >> 3) & 7, (d >> 6) & 7);
            let sat = (0u32..1 << aux).any(|a| {
                let bits = d | (a << data);
                let mut w = vec![Fr::from(1u64)];
                w.extend((0..sys.n).map(|i| Fr::from(((bits >> i) & 1) as u64)));
                (0..core).all(|t| holds(&sys, &w, t))
            });
            assert_eq!(sat, (xv * yv) % modulus == zv % modulus, "p={modulus} x={xv} y={yv} z={zv}");
        }
    }
}

#[test]
fn bn254_base_field_multiplications() {
    let mut r = StdRng::seed_from_u64(1);
    for limb in [4usize, 8] {
        let mut b = Builder::<Fr>::new(p(), limb);
        for _ in 0..3 {
            let (a, c) = (rand_fp(&mut r), rand_fp(&mut r));
            let (x, y) = (b.alloc(&a), b.alloc(&c));
            let z = b.mul(&Lin::word(x), &Lin::word(y));
            let want = Fq::from_le_bytes_mod_order(&a.to_bytes_le()) * Fq::from_le_bytes_mod_order(&c.to_bytes_le());
            assert_eq!(b.int(z), BigUint::from_bytes_le(&want.into_bigint().to_bytes_le()));
        }
        let (sys, w) = b.finish();
        assert!(sys.is_witness(&w), "limb {limb}");
    }
}

/// linear combinations on both sides, several products, constants
#[test]
fn sums_of_products() {
    let mut r = StdRng::seed_from_u64(2);
    let mut b = Builder::<Fr>::new(p(), 8);
    let m = p();
    let words: Vec<_> = (0..4).map(|_| { let v = rand_fp(&mut r); b.alloc(&v) }).collect();
    let lin = |b: &Builder<Fr>, r: &mut StdRng| {
        words.iter().fold(Lin::constant(rand_fp(r)), |acc, w| acc.add_scaled(&Lin::word(*w), &rand_fp(r), &b.p))
    };
    let products: Vec<(Lin, Lin)> = (0..3).map(|_| (lin(&b, &mut r), lin(&b, &mut r))).collect();
    let value = products.iter().map(|(x, y)| b.eval(x) * b.eval(y)).sum::<BigUint>() % &m;
    let out = b.alloc(&value);
    let minus_out = Lin::default().add_scaled(&Lin::word(out), &(&m - 1u32), &m);
    b.enforce(&products, &minus_out);
    let (sys, w) = b.finish();
    assert!(sys.is_witness(&w));
}

#[test]
fn every_unknown_matters_and_a_wrong_product_fails() {
    let mut r = StdRng::seed_from_u64(3);
    let mut b = Builder::<Fr>::new(p(), 8);
    let (a, c) = (rand_fp(&mut r), rand_fp(&mut r));
    let (x, y) = (b.alloc(&a), b.alloc(&c));
    b.mul(&Lin::word(x), &Lin::word(y));
    let (sys, w) = b.finish();
    assert!(sys.is_witness(&w));
    let core = sys.core().len();
    for i in 1..=sys.n {
        let mut bad = w.clone();
        bad[i] = Fr::ONE - bad[i];
        assert!((0..core).any(|t| !holds(&sys, &bad, t)), "unknown {i} can be flipped");
    }
}

/// x y - z = q (mod p) makes the F_q equation pass on its own; the low check must catch it
#[test]
fn low_check_rejects_an_error_of_q() {
    let mut b = Builder::<Fr>::new(p(), 8);
    let v = BigUint::from(1u32) << 200u32;
    let one = BigUint::from(1u32);
    let (x, y) = (b.alloc(&one), b.alloc(&v));
    let wrong = (&v + p() - q()) % p();
    let z = b.alloc(&wrong);
    let minus_z = Lin::default().add_scaled(&Lin::word(z), &(p() - 1u32), &p());
    b.enforce(&[(Lin::word(x), Lin::word(y))], &minus_z);
    let (sys, w) = b.finish();
    assert_eq!(sys.core().len(), 2);
    assert!(!sys.is_witness(&w));
    // whatever quotient is claimed, the two constraints never both hold; try every neighbour of the honest one
    let start = 1 + 3 * 254;
    let core = sys.core().len();
    for i in start..=sys.n {
        let mut other = w.clone();
        other[i] = Fr::ONE - other[i];
        assert!((0..core).any(|t| !holds(&sys, &other, t)));
    }
}
