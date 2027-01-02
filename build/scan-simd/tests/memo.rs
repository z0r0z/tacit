//! Whole memos against the same steps taken one at a time with the usual crates.
use k256::{elliptic_curve::{ops::Reduce, sec1::ToEncodedPoint}, ProjectivePoint, Scalar, U256};
use ml_kem::{EncapsulateDeterministic, EncodedSizeUser, KemCore, MlKem768, B32};
use sha2::{Digest, Sha256};
use sha3::Keccak256;
use tacit_scan_simd::{curve::Key, field::*, kem::Kem, lanes::plain::Checked, memo::*};

mod dice { include!("dice.rs"); }
use dice::Dice;

fn bytes<const N: usize>(d: &mut Dice) -> [u8; N] { core::array::from_fn(|_| d.next() as u8) }
fn scalar(b: &[u8; 32]) -> Scalar { <Scalar as Reduce<U256>>::reduce(U256::from_be_slice(b)) }
fn compressed(p: &ProjectivePoint) -> [u8; 33] { p.to_affine().to_encoded_point(true).as_bytes().try_into().unwrap() }
fn sha(parts: &[&[u8]]) -> [u8; 32] { let mut h = Sha256::new(); for p in parts { h.update(p); } h.finalize().into() }
fn hmac(key: &[u8; 32], m: &[&[u8]]) -> [u8; 32] {
    let pad = |x: u8| -> [u8; 64] { core::array::from_fn(|i| if i < 32 { key[i] ^ x } else { x }) };
    let inner = sha(&[&[&pad(0x36)[..]], m].concat());
    sha(&[&pad(0x5c), &inner])
}

#[test]
fn chain_memos() {
    let mut d = Dice(11);
    let scan = scalar(&bytes(&mut d));
    let key = Key::new(&from_be(&scan.to_bytes())).unwrap();
    let (dk, ek) = MlKem768::generate_deterministic(&B32::from(bytes::<32>(&mut d)), &B32::from(bytes::<32>(&mut d)));
    let mut kem = Kem::NONE;
    assert!(kem.set(&dk.as_bytes()));
    let me = ProjectivePoint::GENERATOR * scan;
    for n in [1, 2, 4, 5, 9, 64] {
        let (mut io, mut want) = (vec![0u8; MAX * CHAIN], vec![]);
        for i in 0..n {
            let e = scalar(&bytes(&mut d));
            let (ct, kss) = ek.encapsulate_deterministic(&B32::from(bytes::<32>(&mut d))).unwrap();
            let (epk, rest) = (compressed(&(ProjectivePoint::GENERATOR * e)), bytes::<31>(&mut d));
            let memo = [&ct[..], &epk, &rest].concat();
            let s = sha(&[b"tacit-chain-s-v1", &compressed(&(me * e)), &kss, &ct, &epk]);
            let k = sha(&[b"tacit-chain-memo-key-v1", &[2], &s]);
            let tag = hmac(&k, &[b"tag", &epk, &ct, &rest[..8]]);
            want.push([&[1u8][..], &tag[..16], &s].concat());
            io[i * CHAIN..(i + 1) * CHAIN].copy_from_slice(&memo);
        }
        if n == 9 { io[4 * CHAIN + 1088] = 7; }
        assert!(chain::<Checked>(&key, &kem, &mut io, n));
        for i in 0..n { if n == 9 && i == 4 { assert_eq!(io[i * CHAIN_OUT], 0); } else { assert_eq!(io[i * CHAIN_OUT..(i + 1) * CHAIN_OUT], want[i], "{i} of {n}"); } }
    }
}

#[test]
fn pool_memos() {
    let mut d = Dice(12);
    let scan = scalar(&bytes(&mut d));
    let key = Key::new(&from_be(&scan.to_bytes())).unwrap();
    let me = ProjectivePoint::GENERATOR * scan;
    for n in [1, 2, 3, 4, 7, 33, 64] {
        let (mut io, mut want) = (vec![0u8; MAX * POOL], vec![]);
        for i in 0..n {
            let (e, plain) = (scalar(&bytes(&mut d)), bytes::<136>(&mut d));
            let ss = sha(&[&compressed(&(me * e))]);
            let sealed: Vec<u8> = plain.chunks(32).enumerate().flat_map(|(c, p)| { let k = sha(&[&ss, &[c as u8]]); p.iter().zip(k).map(|(a, b)| a ^ b).collect::<Vec<_>>() }).collect();
            let owner = Keccak256::new().chain_update(&plain[40..72]).chain_update(b"tacit-native-owner-v1").finalize();
            want.push([&[1u8][..], &plain, &owner].concat());
            io[i * POOL..(i + 1) * POOL].copy_from_slice(&[&compressed(&(ProjectivePoint::GENERATOR * e))[..], &sealed].concat());
        }
        if n == 7 { io[5 * POOL] = 9; }
        assert!(pool::<Checked>(&key, &mut io, n));
        for i in 0..n { if n == 7 && i == 5 { assert_eq!(io[i * POOL], 0); } else { assert_eq!(io[i * POOL..(i + 1) * POOL], want[i], "{i} of {n}"); } }
    }
}
