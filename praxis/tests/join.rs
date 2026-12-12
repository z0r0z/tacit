//! the encoder joined to the encryptor: lock a message to an equation over the BN254 base field and open it with the
//! values that satisfy it (toy parameters)
use ark_bls12_381::{Fq, Fr};
use ark_ff::{BigInteger, Field, PrimeField};
use num_bigint::BigUint;
use rand::{rngs::StdRng, Rng, SeedableRng};
use tacit_praxis::enc::{Builder, Lin};
use tacit_praxis::ext::Ext;
use tacit_praxis::grid::*;
use tacit_praxis::opening::Qap;
use tacit_praxis::pairing::Bls12;
use tacit_praxis::weights2::forms;

fn big<T: PrimeField>(x: T) -> BigUint {
    BigUint::from_bytes_le(&x.into_bigint().to_bytes_le())
}

/// "I know x and y with x y = 12345 in F_p"
fn system(x: Fq, y: Fq) -> (tacit_praxis::system::System<Fr>, Vec<bool>) {
    let p = BigUint::from_bytes_le(&Fq::MODULUS.to_bytes_le());
    let mut b = Builder::<Fr>::new(p.clone(), 8);
    let (xw, yw) = (b.alloc(&big(x)), b.alloc(&big(y)));
    b.enforce(&[(Lin::word(xw), Lin::word(yw))], &Lin::constant(&p - 12345u32));
    let (s, w) = b.finish();
    let bits = w.iter().map(|v| *v == Fr::ONE).collect();
    (s, bits)
}

#[test]
fn lock_to_an_encoded_equation_and_open_it() {
    let mut rng = StdRng::seed_from_u64(5);
    let x = Fq::from(987654321u64);
    let (s, w) = system(x, Fq::from(12345u64) * x.inverse().unwrap());
    let (s2, wrong) = system(x, Fq::from(7u64));
    assert_eq!(s.n, s2.n, "the shape does not depend on the values");

    let ext = Ext::new(4, Fr::from(5u64));
    let grid = Grid::new(4, 1, 2);
    let q = Qap::setup_cosets(&s);
    let phi = forms::<Fr, _>(&mut rng, s.n + 1, 4);
    let c = sample(&mut rng, &q, &ext, &grid, 64);
    let msg: [u8; 32] = rng.gen();
    let ct: Ciphertext<Fr, Bls12> = encrypt(&q, &ext, &grid, &phi, 64, &c, msg);

    assert_eq!(decrypt(&q, &ext, &grid, &phi, &ct, &w).expect("the values open it").0, msg);
    assert!(decrypt(&q, &ext, &grid, &phi, &ct, &wrong).is_none(), "wrong values must not");
}
