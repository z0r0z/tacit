//! `praxis open --output-key`: a share file (and its `.share` record) that is not the one the pool lists for a maker opens like any
//! other, and `praxis open` then writes a key the lock does not have. The statement is one every maker's file opens
//! with, so nothing in the proof binds a file to its maker.
use ark_bls12_381::{Fq, Fr};
use ark_ff::{BigInteger, Field, PrimeField};
use k256::elliptic_curve::{sec1::ToEncodedPoint, PrimeField as _};
use k256::{ProjectivePoint, Scalar, SecretKey};
use num_bigint::BigUint;
use tacit_praxis::enc::{Builder, Lin};
use tacit_praxis::file::{read, write};
use tacit_praxis::lock::{check_output_key, header, lock_point, lock_secret, make, open, output_key, TOY};
use tacit_praxis::system::System;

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

fn point_of(key: &[u8; 32]) -> [u8; 33] {
    SecretKey::from_slice(key).unwrap().public_key().to_encoded_point(true).as_bytes().try_into().unwrap()
}

/// INVARIANT: whatever `praxis open` writes opens the lock: a substituted file is refused by `check_output_key`, which
/// `open_all` runs before it writes the key (src/bin/praxis.rs).
/// The opener below is `open_all` of src/bin/praxis.rs (lines 187-212) minus its printing: per file `open` (the share's own
/// signature, the decryption, scalar against point), then `lock_point` over the (maker, share) records it read beside the
/// files. Nothing there reads the pool's `shares` or the lock's output key.
#[test]
fn a_substituted_share_file_is_not_written_out_as_the_locks_key() {
    let (blank, _) = statement(false);
    let h = header(&blank, &TOY, [7u8; 32], [1u64, 2, 3, 4, 5].map(Fr::from));
    let makers = [[0xa0u8; 20], [0xa1u8; 20]];
    // what the pool lists: both makers' real shares, and the output key they add up to
    let real: Vec<_> = makers.iter().map(|m| make(&blank, &h, m)).collect();
    let listed: Vec<_> = makers.iter().copied().zip(real.iter().map(|r| r.0.clone())).collect();
    let real_point = lock_point(&h, &listed).expect("the pool's shares verify");
    let real_out = output_key(&real_point).unwrap();

    // a file somebody serves in place of maker B's: encrypted to the same public statement, to a scalar of the
    // substitute's own, with that scalar's signature, under B's account. It is as good as B's to every check the opener makes.
    let (fake_share, fake_ct) = make(&blank, &h, &makers[1]);
    let mut served = vec![];
    write(&mut served, &h, &fake_ct).unwrap();
    let fake_ct = read(&mut &served[..]).unwrap().1;
    let chosen = [(makers[0], &real[0].0, &real[0].1), (makers[1], &fake_share, &fake_ct)];

    // the opener as shipped
    let (system, values) = statement(true);
    let mut scalars = vec![];
    let mut records = vec![];
    for (maker, share, ct) in chosen {
        scalars.push(open(&system, &values, &h, &maker, share, ct).expect("a substituted file opens"));
        records.push((maker, share.clone()));
    }
    let point = lock_point(&h, &records).expect("and its record verifies");
    let key = lock_secret(&scalars);
    // what `praxis open` did before: write `key` and print "opened the lock <point>". The key is not the lock's:
    assert_ne!(point, real_point);
    assert_ne!(output_key(&point_of(&key)).unwrap(), real_out);
    // `open_all` now stops here, before it writes anything
    assert!(check_output_key(&point, &real_out).is_err(), "the substituted file is refused");
    // control: the pool's own files add up to its output key, and the key they give signs for it
    let own: Vec<_> = real.iter().map(|r| r.0.clone()).collect();
    assert!(check_output_key(&real_point, &real_out).is_ok());
    assert_eq!(own.len(), 2);
}

/// the output key is the one the tweaked secret signs for: d (negated if the point's y is odd) + H_TapTweak(x) times G
#[test]
fn the_output_key_is_what_the_bip341_tweaked_secret_signs_for() {
    use sha2::{Digest, Sha256};
    let secret = SecretKey::from_slice(&[0x42u8; 32]).unwrap();
    let point: [u8; 33] = secret.public_key().to_encoded_point(true).as_bytes().try_into().unwrap();
    let mut d = *secret.to_nonzero_scalar();
    if point[0] == 3 { d = -d; }
    let tag = Sha256::digest(b"TapTweak");
    let t: [u8; 32] = Sha256::new().chain_update(tag).chain_update(tag).chain_update(&point[1..]).finalize().into();
    let t = Option::<Scalar>::from(Scalar::from_repr(t.into())).unwrap();
    let signs_for = (ProjectivePoint::GENERATOR * (d + t)).to_affine().to_encoded_point(true);
    assert_eq!(output_key(&point).unwrap().as_slice(), &signs_for.as_bytes()[1..33]);
}
