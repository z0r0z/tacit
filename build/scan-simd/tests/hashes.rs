//! The hashes against the crates everyone uses.
use sha2::{Digest, Sha256};
use sha3::{digest::{ExtendableOutput, Update, XofReader}, Keccak256, Sha3_512, Shake256};
use tacit_scan_simd::{keccak::*, sha256, simd::to_u64};

mod dice { include!("dice.rs"); }
use dice::Dice;

fn bytes(d: &mut Dice, n: usize) -> Vec<u8> { (0..n).map(|_| d.next() as u8).collect() }

#[test]
fn sha256_of_four() {
    let mut d = Dice(7);
    for len in [0, 1, 31, 33, 55, 56, 63, 64, 65, 119, 120, 1202, 1196] {
        let m: [Vec<u8>; 4] = core::array::from_fn(|_| bytes(&mut d, len));
        let mut b = m.clone().map(|mut x| { x.resize(len + 80, 0); x });
        let mut end = 0;
        for x in b.iter_mut() { end = sha256::pad(x, len, 0); }
        let mut h = sha256::start();
        sha256::blocks(&mut h, [&b[0], &b[1], &b[2], &b[3]], end);
        for i in 0..4 { assert_eq!(sha256::digest(&h, i)[..], Sha256::digest(&m[i])[..], "{len} bytes"); }
    }
}

#[test]
fn keccak_of_two() {
    let mut d = Dice(8);
    for words in [0, 4, 8, 12, 16] {
        let m = [bytes(&mut d, words * 8), bytes(&mut d, words * 8)];
        let run = |suffix, rate: usize| { let mut s = zero(); for i in 0..words { mix(&mut s, i, word(&m[0], i * 8), word(&m[1], i * 8)); } finish(&mut s, words, 0, 0, suffix, rate); permute(&mut s); s };
        let out = |s: &State, i: usize, n: usize| -> Vec<u8> { s[..n].iter().flat_map(|x| to_u64(*x)[i].to_le_bytes()).collect() };
        for i in 0..2 {
            assert_eq!(out(&run(ETHEREUM, 17), i, 4)[..], Keccak256::digest(&m[i])[..]);
            let mut want = [0; 136]; let mut h = Shake256::default(); h.update(&m[i]); h.finalize_xof().read(&mut want);
            assert_eq!(out(&run(SHAKE, 17), i, 17)[..], want[..]);
            if words < 9 { assert_eq!(out(&run(SHA3, 9), i, 8)[..], Sha3_512::digest(&m[i])[..]); }
        }
    }
}
