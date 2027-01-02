//! The operations on 128 bits that the rest of this crate is written in, behind one trait, so that the same code runs in three ways: on the browser's vectors (`Wasm`); on plain
//! numbers that stop at the first one that does not fit its lane (`Checked`); and on the least and the greatest value each lane can hold (`Range`), with which the tests show that
//! no lane can overflow whatever the input is.

pub trait Lanes: Copy {
    /// Four lanes of 32 bits.
    type Q: Copy;
    /// Two lanes of 64 bits.
    type D: Copy;

    fn q(x: [u32; 4]) -> Self::Q;
    fn d(x: u64) -> Self::D;
    /// The lanes as numbers, for what is done one at a time.
    fn get(a: Self::Q) -> [u32; 4];

    /// a0*b0, a1*b1
    fn mul_lo(a: Self::Q, b: Self::Q) -> Self::D;
    /// a2*b2, a3*b3
    fn mul_hi(a: Self::Q, b: Self::Q) -> Self::D;
    /// a2, a3, a0, a1
    fn swap(a: Self::Q) -> Self::Q;
    /// The low halves of lo's two lanes, then of hi's.
    fn pack(lo: Self::D, hi: Self::D) -> Self::Q;

    fn add(a: Self::D, b: Self::D) -> Self::D;
    fn and(a: Self::D, mask: u64) -> Self::D;
    fn shr<const N: u32>(a: Self::D) -> Self::D;
    fn shl<const N: u32>(a: Self::D) -> Self::D;
    fn times977(a: Self::D) -> Self::D;

    fn qadd(a: Self::Q, b: Self::Q) -> Self::Q;
    /// a - b, where no lane of b is greater than a's.
    fn qsub(a: Self::Q, b: Self::Q) -> Self::Q;
    /// Each lane times a small number.
    fn qtimes<const K: u32>(a: Self::Q) -> Self::Q;
    fn qor(a: Self::Q, b: Self::Q) -> Self::Q;
    /// a where the mask is all ones, b where it is zero.
    fn pick(mask: Self::Q, a: Self::Q, b: Self::Q) -> Self::Q;
    /// a constant the compiler is not to see through: a multiplication by one it knows is turned into a slower form
    fn held(x: &'static [u32; 4]) -> Self::Q;
}

#[cfg(target_arch = "wasm32")]
pub mod wasm {
    use super::Lanes;
    use core::arch::wasm32::*;

    #[derive(Clone, Copy)]
    pub struct Wasm;

    impl Lanes for Wasm {
        type Q = v128;
        type D = v128;
        #[inline(always)]
        fn q(x: [u32; 4]) -> v128 { u32x4(x[0], x[1], x[2], x[3]) }
        #[inline(always)]
        fn d(x: u64) -> v128 { u64x2_splat(x) }
        #[inline(always)]
        fn get(a: v128) -> [u32; 4] { [u32x4_extract_lane::<0>(a), u32x4_extract_lane::<1>(a), u32x4_extract_lane::<2>(a), u32x4_extract_lane::<3>(a)] }
        #[inline(always)]
        fn mul_lo(a: v128, b: v128) -> v128 { u64x2_extmul_low_u32x4(a, b) }
        #[inline(always)]
        fn mul_hi(a: v128, b: v128) -> v128 { u64x2_extmul_high_u32x4(a, b) }
        #[inline(always)]
        fn swap(a: v128) -> v128 { i64x2_shuffle::<1, 0>(a, a) }
        #[inline(always)]
        fn pack(lo: v128, hi: v128) -> v128 { i32x4_shuffle::<0, 2, 4, 6>(lo, hi) }
        #[inline(always)]
        fn add(a: v128, b: v128) -> v128 { i64x2_add(a, b) }
        #[inline(always)]
        fn and(a: v128, mask: u64) -> v128 { v128_and(a, u64x2_splat(mask)) }
        #[inline(always)]
        fn shr<const N: u32>(a: v128) -> v128 { u64x2_shr(a, N) }
        #[inline(always)]
        fn shl<const N: u32>(a: v128) -> v128 { i64x2_shl(a, N) }
        #[inline(always)]
        fn times977(a: v128) -> v128 { i64x2_add(i64x2_sub(i64x2_shl(a, 10), i64x2_add(i64x2_shl(a, 5), i64x2_shl(a, 4))), a) }
        #[inline(always)]
        fn qadd(a: v128, b: v128) -> v128 { i32x4_add(a, b) }
        #[inline(always)]
        fn qsub(a: v128, b: v128) -> v128 { i32x4_sub(a, b) }
        #[inline(always)]
        fn qtimes<const K: u32>(a: v128) -> v128 {
            match K { 2 => i32x4_shl(a, 1), 3 => i32x4_add(i32x4_shl(a, 1), a), 4 => i32x4_shl(a, 2), 8 => i32x4_shl(a, 3), _ => i32x4_mul(a, u32x4_splat(K)) }
        }
        #[inline(always)]
        fn qor(a: v128, b: v128) -> v128 { v128_or(a, b) }
        #[inline(always)]
        fn pick(mask: v128, a: v128, b: v128) -> v128 { v128_bitselect(a, b, mask) }
        #[inline(always)]
        fn held(x: &'static [u32; 4]) -> v128 { unsafe { core::ptr::read_volatile(x as *const [u32; 4] as *const v128) } }
    }
}

#[cfg(not(target_arch = "wasm32"))]
pub mod plain {
    use super::Lanes;

    fn to32(x: u128) -> u32 { u32::try_from(x).expect("does not fit 32 bits") }
    fn to64(x: u128) -> u64 { u64::try_from(x).expect("does not fit 64 bits") }

    /// Numbers, each checked against its lane.
    #[derive(Clone, Copy, Debug)]
    pub struct Checked;
    impl Lanes for Checked {
        type Q = [u32; 4];
        type D = [u64; 2];
        fn q(x: [u32; 4]) -> [u32; 4] { x }
        fn d(x: u64) -> [u64; 2] { [x; 2] }
        fn get(a: [u32; 4]) -> [u32; 4] { a }
        fn mul_lo(a: [u32; 4], b: [u32; 4]) -> [u64; 2] { [a[0] as u64 * b[0] as u64, a[1] as u64 * b[1] as u64] }
        fn mul_hi(a: [u32; 4], b: [u32; 4]) -> [u64; 2] { [a[2] as u64 * b[2] as u64, a[3] as u64 * b[3] as u64] }
        fn swap(a: [u32; 4]) -> [u32; 4] { [a[2], a[3], a[0], a[1]] }
        fn pack(lo: [u64; 2], hi: [u64; 2]) -> [u32; 4] { [to32(lo[0] as u128), to32(lo[1] as u128), to32(hi[0] as u128), to32(hi[1] as u128)] }
        fn add(a: [u64; 2], b: [u64; 2]) -> [u64; 2] { core::array::from_fn(|i| to64(a[i] as u128 + b[i] as u128)) }
        fn and(a: [u64; 2], mask: u64) -> [u64; 2] { a.map(|x| x & mask) }
        fn shr<const N: u32>(a: [u64; 2]) -> [u64; 2] { a.map(|x| x >> N) }
        fn shl<const N: u32>(a: [u64; 2]) -> [u64; 2] { a.map(|x| to64((x as u128) << N)) }
        fn times977(a: [u64; 2]) -> [u64; 2] { a.map(|x| to64(x as u128 * 977)) }
        fn qadd(a: [u32; 4], b: [u32; 4]) -> [u32; 4] { core::array::from_fn(|i| to32(a[i] as u128 + b[i] as u128)) }
        fn qsub(a: [u32; 4], b: [u32; 4]) -> [u32; 4] { core::array::from_fn(|i| a[i].checked_sub(b[i]).expect("below zero")) }
        fn qtimes<const K: u32>(a: [u32; 4]) -> [u32; 4] { a.map(|x| to32(x as u128 * K as u128)) }
        fn qor(a: [u32; 4], b: [u32; 4]) -> [u32; 4] { core::array::from_fn(|i| a[i] | b[i]) }
        fn pick(mask: [u32; 4], a: [u32; 4], b: [u32; 4]) -> [u32; 4] { core::array::from_fn(|i| match mask[i] { u32::MAX => a[i], 0 => b[i], _ => panic!("not a mask") }) }
        fn held(x: &'static [u32; 4]) -> [u32; 4] { *x }
    }

    /// For each lane, the least and the greatest value it can hold.
    #[derive(Clone, Copy, Debug)]
    pub struct Range;
    pub type Ends = (u128, u128);
    fn fit(x: Ends, bits: u32) -> Ends { assert!(x.0 <= x.1 && x.1 >> bits == 0, "{x:?} does not fit {bits} bits"); x }
    impl Lanes for Range {
        type Q = [Ends; 4];
        type D = [Ends; 2];
        fn q(x: [u32; 4]) -> [Ends; 4] { x.map(|v| (v as u128, v as u128)) }
        fn d(x: u64) -> [Ends; 2] { [(x as u128, x as u128); 2] }
        fn get(_: [Ends; 4]) -> [u32; 4] { panic!("a range is not a number") }
        fn mul_lo(a: [Ends; 4], b: [Ends; 4]) -> [Ends; 2] { [0, 1].map(|i| fit((a[i].0 * b[i].0, a[i].1 * b[i].1), 64)) }
        fn mul_hi(a: [Ends; 4], b: [Ends; 4]) -> [Ends; 2] { [2, 3].map(|i| fit((a[i].0 * b[i].0, a[i].1 * b[i].1), 64)) }
        fn swap(a: [Ends; 4]) -> [Ends; 4] { [a[2], a[3], a[0], a[1]] }
        fn pack(lo: [Ends; 2], hi: [Ends; 2]) -> [Ends; 4] { [lo[0], lo[1], hi[0], hi[1]].map(|x| fit(x, 32)) }
        fn add(a: [Ends; 2], b: [Ends; 2]) -> [Ends; 2] { [0, 1].map(|i| fit((a[i].0 + b[i].0, a[i].1 + b[i].1), 64)) }
        fn and(a: [Ends; 2], mask: u64) -> [Ends; 2] { a.map(|x| if x.1 <= mask as u128 && (mask as u128 + 1).is_power_of_two() { x } else { (0, x.1.min(mask as u128)) }) }
        fn shr<const N: u32>(a: [Ends; 2]) -> [Ends; 2] { a.map(|x| (x.0 >> N, x.1 >> N)) }
        fn shl<const N: u32>(a: [Ends; 2]) -> [Ends; 2] { a.map(|x| fit((x.0 << N, x.1 << N), 64)) }
        fn times977(a: [Ends; 2]) -> [Ends; 2] { a.map(|x| fit((x.0 * 977, x.1 * 977), 64)) }
        fn qadd(a: [Ends; 4], b: [Ends; 4]) -> [Ends; 4] { core::array::from_fn(|i| fit((a[i].0 + b[i].0, a[i].1 + b[i].1), 32)) }
        fn qsub(a: [Ends; 4], b: [Ends; 4]) -> [Ends; 4] { core::array::from_fn(|i| { assert!(a[i].0 >= b[i].1, "{:?} - {:?} can be below zero", a[i], b[i]); (a[i].0 - b[i].1, a[i].1 - b[i].0) }) }
        fn qtimes<const K: u32>(a: [Ends; 4]) -> [Ends; 4] { a.map(|x| fit((x.0 * K as u128, x.1 * K as u128), 32)) }
        fn qor(a: [Ends; 4], b: [Ends; 4]) -> [Ends; 4] { core::array::from_fn(|i| (a[i].0.min(b[i].0), a[i].1.max(b[i].1))) }      // used only where one of the two is zero or both are equal
        fn pick(_: [Ends; 4], a: [Ends; 4], b: [Ends; 4]) -> [Ends; 4] { core::array::from_fn(|i| (a[i].0.min(b[i].0), a[i].1.max(b[i].1))) }
        fn held(x: &'static [u32; 4]) -> [Ends; 4] { Self::q(*x) }
    }
}
