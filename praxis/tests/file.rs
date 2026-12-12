//! A lock written to bytes and read back opens with the right values, and a cut-off file is refused
use ark_bls12_381::{Fq, Fr};
use ark_ff::{BigInteger, Field, PrimeField};
use num_bigint::BigUint;
use rand::{rngs::StdRng, SeedableRng};
use tacit_praxis::enc::{Builder, Lin};
use tacit_praxis::ext::Ext;
use tacit_praxis::file::{read, write, write_streamed, Header};
use tacit_praxis::forms::RingForms;
use tacit_praxis::grid::{decrypt, encrypt, encrypt_split, sample};
use tacit_praxis::opening::Qap;
use tacit_praxis::pairing::Bls12;

#[test]
fn a_lock_survives_the_trip_through_a_file() {
    let p = BigUint::from_bytes_le(&Fq::MODULUS.to_bytes_le());
    let x = Fq::from(987654321u64);
    let y = Fq::from(12345u64) * x.inverse().unwrap();
    let big = |v: Fq| BigUint::from_bytes_le(&v.into_bigint().to_bytes_le());
    let mut b = Builder::<Fr>::new(p.clone(), 8);
    let (xw, yw) = (b.alloc(&big(x)), b.alloc(&big(y)));
    b.enforce(&[(Lin::word(xw), Lin::word(yw))], &Lin::constant(&p - 12345u32));
    let (system, values) = b.finish();
    let witness: Vec<bool> = values.iter().map(|v| *v == Fr::ONE).collect();

    let q = Qap::setup_cosets(&system);
    let h = Header {
        unknowns: q.n, n: 128, k1: 8, k2: 8, jq: 3, jr: 1, k: 1, d_r: 64, g: 64,
        seed: [7u8; 32], public: [1u64, 2, 3, 4, 5].map(Fr::from),
    };
    let (ext, grid) = (Ext::new(h.n, Fr::from(5u64)), h.grid());
    let phi = RingForms::<Fr>::from_seed(&h.seed, q.n, h.k, h.d_r);
    let mut rng = StdRng::seed_from_u64(9);
    let coins = sample(&mut rng, &q, &ext, &grid, h.g);
    let msg = [42u8; 32];
    let ct = encrypt::<Fr, Bls12>(&q, &ext, &grid, &phi, h.g, &coins, msg);

    let mut bytes = vec![];
    write(&mut bytes, &h, &ct).unwrap();
    let (h2, ct2) = read(&mut &bytes[..]).unwrap();
    assert_eq!(h, h2);
    let mut again = vec![];
    write(&mut again, &h2, &ct2).unwrap();
    assert_eq!(bytes, again);
    assert_eq!(decrypt(&q, &ext, &grid, &phi, &ct2, &witness).expect("the right values open it").0, msg);

    for cut in [4, 100, bytes.len() / 2, bytes.len() - 1] {
        assert!(read(&mut &bytes[..cut]).is_err(), "cut at {cut}");
    }

    // encrypted a row at a time and streamed: the same bytes
    let (rest, big) = encrypt_split::<Fr, Bls12>(&q, &ext, &grid, &phi, h.g, &coins, msg);
    let mut streamed = vec![];
    write_streamed(&mut streamed, &h, &rest, &big).unwrap();
    assert_eq!(bytes, streamed, "streamed bytes");
}
