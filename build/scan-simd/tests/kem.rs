//! ML-KEM-768 against the crate the other module is made of, and the bounds of its arithmetic.
use ml_kem::{kem::{Decapsulate, EncapsulationKey}, EncapsulateDeterministic, EncodedSizeUser, KemCore, MlKem768, MlKem768Params, B32, Ciphertext};
use tacit_scan_simd::{kem::*, ntt::*, simd::*};

mod dice { include!("dice.rs"); }
use dice::Dice;

fn b32(d: &mut Dice) -> B32 { let b: [u8; 32] = core::array::from_fn(|_| d.next() as u8); B32::from(b) }

#[test]
fn secrets_are_the_crates() {
    let mut d = Dice(9);
    for _ in 0..12 {
        let (dk, ek) = MlKem768::generate_deterministic(&b32(&mut d), &b32(&mut d));
        let (_, other) = MlKem768::generate_deterministic(&b32(&mut d), &b32(&mut d));
        let mut k = Kem::NONE;
        assert!(k.set(&dk.as_bytes()));
        for _ in 0..6 {
            let to = |ek: &EncapsulationKey<MlKem768Params>, d: &mut Dice| -> Vec<u8> { ek.encapsulate_deterministic(&b32(d)).unwrap().0.to_vec() };
            let mut cts: Vec<Vec<u8>> = (0..8).map(|i| match i {
                0 | 1 => to(&ek, &mut d),
                2 => to(&other, &mut d),
                3 => { let mut c = to(&ek, &mut d); let at = d.next() as usize % CT; c[at] ^= 1 << (d.next() % 8); c }      // one bit off in either part
                4 => { let mut c = to(&ek, &mut d); let at = 960 + d.next() as usize % 128; c[at] ^= 1 << (d.next() % 8); c }
                5 => (0..CT).map(|_| d.next() as u8).collect(),
                6 => vec![0; CT],
                _ => vec![255; CT],
            }).collect();
            let turn = d.next() as usize % 8;
            cts.rotate_left(turn);
            let refs: [&[u8]; 8] = core::array::from_fn(|i| &cts[i][..]);
            let got = decapsulate(&k, &refs);
            for i in 0..8 {
                let want = dk.decapsulate(&Ciphertext::<MlKem768>::try_from(&cts[i][..]).unwrap()).unwrap();
                let mine: Vec<u8> = got[i].iter().flat_map(|w| w.to_le_bytes()).collect();
                assert_eq!(mine[..], want[..], "ciphertext {}", (i + turn) % 8);
            }
        }
        let mut bad = dk.as_bytes().to_vec(); bad[1] = 255; bad[0] = 255;
        assert!(!k.set(&bad) && !k.set(&bad[1..]));
    }
}

#[test]
fn rounding_is_the_standards_for_every_value() {
    let q = Q as i32;
    let compress = |x: i32, d: u32| ((x << d) + q / 2) / q & ((1 << d) - 1);
    for x in 0..q {
        let v = i16x8_splat(x as i16);
        assert_eq!(to_i16(bit(v)), [-(compress(x, 1) as i16); 8]);
        for d in [4u32, 10] {
            for y in 0..1 << d {
                let lanes = from_i16([y as i16; 8]);
                let off = if d == 4 { differs::<4>(v, lanes) } else { differs::<10>(v, lanes) };
                let want = if compress(x, d) == y { 0 } else { u32::MAX };
                assert_eq!([to_u32(off[0]), to_u32(off[1])], [[want; 4]; 2], "{x} {y} {d}");
            }
        }
    }
    for y in 0..1024 { assert_eq!(to_i16(decompress::<10>(i16x8_splat(y)))[3] as i32, (y as i32 * q + 512) >> 10); }
    for y in 0..16 { assert_eq!(to_i16(decompress::<4>(i16x8_splat(y)))[3] as i32, (y as i32 * q + 8) >> 4); }
}

#[test]
fn factors_are_right() {
    for a in 0..Q as i32 {
        let f = Factor::of(a);
        assert!((f.0 as i32).rem_euclid(Q as i32) == a && (f.0 as i32).abs() <= Q as i32 / 2);
        assert!((f.0 as i32 * 32768 - Q as i32 * f.1 as i32).abs() <= Q as i32 / 2 + 20, "{a}");
        for b in [0, 1, 2, 17, 1664, 1665, 3302, 3303, 3327, 3328] { assert_eq!(times(a, b), a * b % Q as i32); }
    }
}

/// The greatest a lane can be either way. `by` gives the bound that follows from rounding: q/2, and what went in times how far the factor's twin is from exact.
#[derive(Clone, Copy, Debug)]
struct Most(i32);
fn fits(x: i32) -> Most { assert!(x <= 32767, "{x} does not fit 16 bits"); Most(x) }
impl Shorts for Most {
    fn zero() -> Most { Most(0) }
    fn add(self, b: Most) -> Most { fits(self.0 + b.0) }
    fn sub(self, b: Most) -> Most { fits(self.0 + b.0) }
    fn by(self, c: Factor) -> Most { let q = Q as i64; let off = (c.0 as i64 * 32768 - q * c.1 as i64).abs(); fits(((q * 16384 + self.0 as i64 * off) / 32768) as i32 + 1) }
}

#[test]
fn no_sum_leaves_sixteen_bits() {
    let worst = Fixed([[Factor(1664, 16379), Factor(1664, 16379), Factor(1664, 16379)]; 128]);
    let far = |f: Factor| (f.0 as i32 * 32768 - Q as i32 * f.1 as i32).abs();
    let most = (0..Q as i32).map(Factor::of).max_by_key(|f| far(*f)).unwrap();      // the factor whose twin is furthest from exact
    for key in [worst, Fixed([[most; 3]; 128])] {
        let keys = [key.clone(), key.clone(), key];
        // a ciphertext's coefficients, then the noise
        for start in [Q as i32, 2] {
            let mut f = [[Most(start); 256]; 3];
            for p in f.iter_mut() { ntt(p); }
            let mut c = [Most(0); 256];
            dot(&mut c, &f, &keys);
            inverse(&mut c);
            for x in c {
                let small = x.add(Most(2)).add(Most(1665)).small();      // e2 and the message
                assert!(small.0 < Q as i32);
                assert!(Most(3121).sub(x).small().0 < Q as i32);          // v less the product
            }
        }
    }
    assert!(std::panic::catch_unwind(|| { let mut f = [Most(30000); 256]; ntt(&mut f); }).is_err(), "the test sees an overflow when there is one");
}
