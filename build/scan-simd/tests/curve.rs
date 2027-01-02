//! The shared points against k256's, and the bounds of every step of the way.
use k256::elliptic_curve::{ops::Reduce, sec1::ToEncodedPoint, PrimeField};
use k256::{FieldBytes, ProjectivePoint, Scalar, U256};
use tacit_scan_simd::{curve::*, field::*, lanes::plain::{Checked, Range}};

mod dice { include!("dice.rs"); }
use dice::Dice;

fn scalar(w: &[u64; 4]) -> Scalar { <Scalar as Reduce<U256>>::reduce(U256::from_be_slice(&to_be(w))) }
fn words(s: &Scalar) -> [u64; 4] { from_be(&s.to_bytes()) }
fn compressed(p: &ProjectivePoint) -> [u8; 33] { p.to_affine().to_encoded_point(true).as_bytes().try_into().unwrap() }

fn lambda() -> Scalar { Scalar::from_repr(FieldBytes::from(<[u8; 32]>::try_from(hex("5363ad4cc05c30e0a5261c028812645a122e22ea20816678df02967c1b23bd72")).unwrap())).unwrap() }
fn hex(s: &str) -> Vec<u8> { (0..s.len() / 2).map(|i| u8::from_str_radix(&s[2 * i..2 * i + 2], 16).unwrap()).collect() }

fn keys(d: &mut Dice) -> Vec<Scalar> {
    let (one, l) = (Scalar::ONE, lambda());
    let mut k: Vec<Scalar> = (1..40u64).map(Scalar::from).collect();
    k.extend((1..40u64).map(|i| -Scalar::from(i)));
    k.extend([l, l + one, l - one, -l, l + l, l * l, l * l + one, Scalar::from(2u64).invert().unwrap(), Scalar::from(3u64).invert().unwrap()]);
    for i in [64, 127, 128, 129, 130, 192, 255] { let mut w = [0u64; 4]; w[i / 64] = 1 << (i % 64); let s = scalar(&w); k.extend([s, s - one, s + one, -s]); }
    for _ in 0..60 { k.push(scalar(&core::array::from_fn(|_| d.next()))); }
    k
}

#[test]
fn a_scalar_is_its_two_halves() {
    let mut d = Dice(3);
    let mut all = keys(&mut d);
    for _ in 0..3000 { all.push(scalar(&core::array::from_fn(|_| d.next()))); }
    for k in all {
        let of = |h: &[u64; 3]| {      // a number of 192 bits in two's complement
            assert_eq!(h[0] & 1, 1, "odd");
            let below = h[2] >> 63 == 1;
            let mut c = 1u128;
            let m: [u64; 3] = if below { core::array::from_fn(|i| { c += !h[i] as u128; let x = c as u64; c >>= 64; x }) } else { *h };
            assert!(m[2] < 4, "below 2^130");
            let s = scalar(&[m[0], m[1], m[2], 0]);
            if below { -s } else { s }
        };
        let [u, v] = Key::halves(&words(&k));
        assert_eq!(of(&u) + of(&v) * lambda(), k);
    }
    assert!(Key::new(&[0; 4]).is_none());
    assert!(Key::new(&[0xbfd25e8cd0364141, 0xbaaedce6af48a03b, 0xfffffffffffffffe, 0xffffffffffffffff]).is_none(), "n");
    assert!(Key::new(&[0xbfd25e8cd0364142, 0xbaaedce6af48a03b, 0xfffffffffffffffe, 0xffffffffffffffff]).is_none(), "n + 1");
    assert!(Key::new(&[u64::MAX; 4]).is_none());
    assert!(Key::new(&[0xbfd25e8cd0364140, 0xbaaedce6af48a03b, 0xfffffffffffffffe, 0xffffffffffffffff]).is_some(), "n - 1");
}

#[test]
fn shared_points_are_k256s() {
    let mut d = Dice(4);
    let mut none = 0;
    for (at, k) in keys(&mut d).into_iter().enumerate() {
        let key = Key::new(&words(&k)).unwrap();
        let n = [1, 2, 3, 15, 16, 17, 33, 64][at % 8];
        let points: Vec<ProjectivePoint> = (0..n).map(|i| match (at + i) % 9 { 0 => ProjectivePoint::GENERATOR, 1 => -ProjectivePoint::GENERATOR, 2 => ProjectivePoint::GENERATOR * lambda(), _ => ProjectivePoint::GENERATOR * scalar(&core::array::from_fn(|_| d.next())) }).collect();
        let mut io: Vec<u8> = points.iter().flat_map(compressed).collect();
        if !shared::<Checked>(&key, &mut io, n) { none += 1; continue; }
        for i in 0..n { assert_eq!(io[i * 33..i * 33 + 33], compressed(&(points[i] * k)), "key {at}, point {i}"); }
    }
    println!("{none} keys have no answer here");
    assert_eq!(none, 0);
}

#[test]
fn what_is_not_a_point_gives_zeros_and_spoils_nothing() {
    let mut d = Dice(5);
    let k = scalar(&core::array::from_fn(|_| d.next()));
    let key = Key::new(&words(&k)).unwrap();
    let good = ProjectivePoint::GENERATOR * scalar(&core::array::from_fn(|_| d.next()));
    let mut off = compressed(&good); off[1..].copy_from_slice(&to_be(&[5, 0, 0, 0]));                               // x = 5 is not on the curve
    let mut high = off; high[1..].copy_from_slice(&to_be(&[0xffff_fffe_ffff_fc2f + 1, u64::MAX, u64::MAX, u64::MAX]));      // x = p + 1, and 1 is on it
    let mut kind = compressed(&good); kind[0] = 4;
    let cases = [off, compressed(&good), high, kind, [0; 33], [255; 33], compressed(&-good)];
    for from in 0..cases.len() {
        let mine: Vec<[u8; 33]> = (0..cases.len()).map(|i| cases[(i + from) % cases.len()]).collect();
        let mut io = mine.concat();
        assert!(shared::<Checked>(&key, &mut io, mine.len()));
        for (i, c) in mine.iter().enumerate() {
            let want = if *c == cases[1] { compressed(&(good * k)) } else if *c == cases[6] { compressed(&(-good * k)) } else { [0; 33] };
            assert_eq!(io[i * 33..i * 33 + 33], want, "{from} {i}");
        }
    }
}

#[test]
fn nothing_can_overflow() {
    // every limb of the two inputs anywhere in its range, every digit any digit
    let any = Fe::<Range>(core::array::from_fn(|k| core::array::from_fn(|i| (0u128, if k == 4 && i >= 2 { (1 << 22) - 1 } else { (1 << 26) - 1 }))));
    let mut b = Bank::<Range>::new();
    b.n = 1;
    b.r[0][0] = any;
    b.lift();
    let _ = b.r[4][0].sub::<2>(&b.r[5][0]);
    let _ = b.r[1][0].neg::<2>();
    b.r[0][0] = any;
    b.r[1][0] = any;
    b.table();
    b.ladder(&Key::new(&[12345, 6789, 1, 2]).unwrap());
    let (x, y, z) = (b.r[0][0], b.r[1][0], b.r[2][0]);
    let mut all = Fe::both(&[1, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    for _ in 0..40 { all = all.mul(&z); }
    b.r[0][0] = all;
    b.invert(0);
    let mut inv = b.r[1][0];
    for _ in 0..40 { let zi = inv.mul(&all); inv = inv.mul(&z); let z2 = zi.sqr(); let _ = (x.mul(&z2), y.mul(&z2.mul(&zi))); }
}
