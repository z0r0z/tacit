//! The field against k256's, on checked lanes: every number must fit where it is put.
use k256::elliptic_curve::bigint::U256;
use k256::{FieldBytes, FieldElement};
use tacit_scan_simd::{field::*, lanes::plain::{Checked, Range}};

type F = Fe<Checked>;
mod dice { include!("dice.rs"); }
use dice::Dice;
fn k(w: &[u64; 4]) -> FieldElement { FieldElement::from_bytes(&FieldBytes::from(to_be(w))).unwrap() }
fn w(f: &FieldElement) -> [u64; 4] { from_be(&f.normalize().to_bytes()) }

#[test]
fn limbs_go_there_and_back() {
    let mut d = Dice(1);
    for _ in 0..2000 { let a = d.field(); assert_eq!(whole(&split(&a)), a); assert_eq!(from_be(&to_be(&a)), a); }
    let p = [0xffff_fffe_ffff_fc2f, u64::MAX, u64::MAX, u64::MAX];
    assert_eq!(whole(&P), [0; 4]);
    assert!(!below_p(&p) && !below_p(&[u64::MAX; 4]) && below_p(&[p[0] - 1, p[1], p[2], p[3]]));
    assert_eq!(whole(&split(&[u64::MAX; 4])), [0x1_0000_03d0, 0, 0, 0]);
    for most in [u32::MAX, u32::MAX - 1, 1 << 31] {      // limbs as great as a lane holds
        let all = [most; 10];
        let mut sum = FieldElement::ZERO; let mut at = FieldElement::ONE; let by = k(&[1 << 26, 0, 0, 0]);
        for _ in 0..10 { sum = (sum + &(at * &k(&[most as u64, 0, 0, 0]))).normalize(); at = at * &by; }
        assert_eq!(whole(&all), w(&sum));
    }
}

#[test]
fn products_sums_and_differences() {
    let mut d = Dice(2);
    for _ in 0..4000 {
        let (a, b, c, e) = (d.field(), d.field(), d.field(), d.field());
        let (x, y) = (F::of(&split(&a), &split(&b)), F::of(&split(&c), &split(&e)));
        let is = |f: &F, want: [FieldElement; 2]| { assert_eq!(whole(&f.limbs(0)), w(&want[0])); assert_eq!(whole(&f.limbs(1)), w(&want[1])); };
        is(&x.mul(&y), [k(&a) * &k(&c), k(&b) * &k(&e)]);
        is(&x.sqr(), [k(&a).square(), k(&b).square()]);
        is(&reduce(square_cols::<Checked, 8>(&x)), [k(&a).square().mul_single(8), k(&b).square().mul_single(8)]);
        is(&reduce(plus::<Checked>(cols(&x, &y), square_cols::<Checked, 8>(&y))), [k(&a) * &k(&c) + &k(&c).square().mul_single(8), k(&b) * &k(&e) + &k(&e).square().mul_single(8)]);
        is(&x.add(&y), [k(&a) + &k(&c), k(&b) + &k(&e)]);
        is(&x.sub::<2>(&y), [k(&a) + &k(&c).negate(1), k(&b) + &k(&e).negate(1)]);
        is(&x.neg::<2>(), [k(&a).negate(1), k(&b).negate(1)]);
        is(&x.times::<3>(), [k(&a).mul_single(3), k(&b).mul_single(3)]);
        // and with what has gone through several of them unreduced
        let (p, q) = (x.sub::<2>(&y).times::<4>(), y.add(&x).times::<8>());
        let (kp, kq) = ([(k(&a) + &k(&c).negate(1)).normalize().mul_single(4).normalize(), (k(&b) + &k(&e).negate(1)).normalize().mul_single(4).normalize()], [(k(&a) + &k(&c)).normalize().mul_single(8).normalize(), (k(&b) + &k(&e)).normalize().mul_single(8).normalize()]);
        is(&p.mul(&q), [kp[0] * &kq[0], kp[1] * &kq[1]]);
        is(&p.sqr(), [kp[0].square(), kp[1].square()]);
    }
    let _ = U256::ZERO;
}

/// What a product can be when its factors' limbs go up to `a` and `b` times 2^26: the greatest limb, in units of 2^26 and of 2^22 for the last.
fn reach(a: u32, b: u32) -> [u128; 10] {
    let most = |m: u32| Fe::<Range>(core::array::from_fn(|k| core::array::from_fn(|i| (0u128, if k == 4 && i >= 2 { (m as u128) << 22 } else { (m as u128) << 26 }))));
    let r = most(a).mul(&most(b));
    core::array::from_fn(|k| r.0[k % 5][k / 5 * 2].1)
}

#[test]
fn a_product_of_loose_factors_fits() {
    for (a, b) in [(1, 1), (12, 12), (20, 15), (60, 6), (1, 63)] {
        let r = reach(a, b);
        for k in 0..9 { assert!(r[k] < (1 << 26) + (1 << 22), "{a} x {b}: limb {k} up to {}", r[k]); }
        assert!(r[9] < 1 << 22);
    }
    assert!(std::panic::catch_unwind(|| reach(63, 63)).is_err(), "the test sees an overflow when there is one");
}
