//! Two makers, one lock: each share opens with the right values, and the two scalars add up to the lock's key
use ark_bls12_381::{Fq, Fr};
use ark_ff::{BigInteger, Field, PrimeField};
use k256::elliptic_curve::sec1::ToEncodedPoint;
use num_bigint::BigUint;
use tacit_praxis::enc::{Builder, Lin};
use tacit_praxis::file::{read, write};
use tacit_praxis::lock::{header, lock_point, lock_secret, make, make_seed, open, open_seed, seed_commitment, TOY};
use tacit_praxis::system::System;

/// the same system for makers (no solution known) and the opener
fn statement(solution: bool) -> (System<Fr>, Vec<Fr>) {
    let p = BigUint::from_bytes_le(&Fq::MODULUS.to_bytes_le());
    let x = if solution { Fq::from(987654321u64) } else { Fq::from(2u64) };
    let y = if solution { Fq::from(12345u64) * x.inverse().unwrap() } else { Fq::from(3u64) };
    let big = |v: Fq| BigUint::from_bytes_le(&v.into_bigint().to_bytes_le());
    let mut b = Builder::<Fr>::new(p.clone(), 8);
    let (xw, yw) = (b.alloc(&big(x)), b.alloc(&big(y)));
    b.enforce(&[(Lin::word(xw), Lin::word(yw))], &Lin::constant(&p - 12345u32));
    b.finish()
}

#[test]
fn two_makers_one_lock() {
    let (blank, _) = statement(false);
    let h = header(&blank, &TOY, [7u8; 32], [1u64, 2, 3, 4, 5].map(Fr::from));
    let makers = [[0xa0u8; 20], [0xa1u8; 20]];
    let made: Vec<_> = makers.iter().map(|maker| {
        let (share, ct) = make(&blank, &h, maker);
        let mut file = vec![];
        write(&mut file, &h, &ct).unwrap();
        (share, file)
    }).collect();
    let shares: Vec<_> = made.iter().map(|m| m.0.clone()).collect();
    let signed: Vec<_> = makers.iter().copied().zip(shares.iter().cloned()).collect();
    assert_ne!(shares[0].point, shares[1].point);
    let point = lock_point(&h, &signed).expect("both shares verify");

    let (system, values) = statement(true);
    let scalars: Vec<_> = made.iter().zip(makers.iter()).map(|((share, file), maker)| {
        let (h2, ct) = read(&mut &file[..]).unwrap();
        assert_eq!(h2, h);
        open(&system, &values, &h2, maker, share, &ct).expect("opens")
    }).collect();
    let secret = k256::SecretKey::from_slice(&lock_secret(&scalars)).unwrap();
    assert_eq!(secret.public_key().to_encoded_point(true).as_bytes(), point);

    // a share published against another maker's file is caught
    let (_, ct) = read(&mut &made[0].1[..]).unwrap();
    assert!(open(&system, &values, &h, &makers[1], &shares[1], &ct).is_err());
    // and a point nobody can sign for is refused
    let mut forged = shares[0].clone();
    forged.point = shares[1].point;
    assert!(!forged.verify(&h, &makers[0]));
    assert!(lock_point(&h, &[(makers[0], forged)]).is_none());
    // a proof is the maker's own: the same point and proof under another maker's name do not verify, and a lock
    // whose shares repeat an x is refused
    assert!(shares[0].verify(&h, &makers[0]) && !shares[0].verify(&h, &makers[1]));
    assert!(lock_point(&h, &[(makers[1], shares[0].clone())]).is_none());
    assert!(lock_point(&h, &[(makers[0], shares[0].clone()), (makers[0], shares[0].clone())]).is_none());
}

#[test]
fn a_seed_lock_opens_to_its_seed() {
    let (blank, _) = statement(false);
    let h = header(&blank, &TOY, [9u8; 32], [1u64, 2, 3, 4, 5].map(Fr::from));
    let (seed, commitment, ct) = make_seed(&blank, &h);
    assert_eq!(seed_commitment(&h, &seed), commitment);
    let mut file = vec![];
    write(&mut file, &h, &ct).unwrap();

    let (system, values) = statement(true);
    let (h2, ct) = read(&mut &file[..]).unwrap();
    assert_eq!(open_seed(&system, &values, &h2, &commitment, &ct).expect("opens"), seed);
    // another commitment is refused, and so are values that do not satisfy the statement
    assert!(open_seed(&system, &values, &h2, &[0u8; 32], &ct).is_err());
    let (_, wrong) = statement(false);
    assert!(open_seed(&system, &wrong, &h2, &commitment, &ct).is_err());
}
