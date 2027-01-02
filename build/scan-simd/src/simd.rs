//! The browser's 128-bit operations by their own names; anywhere else, the same results in plain Rust, for the tests.

#[cfg(target_arch = "wasm32")]
pub use core::arch::wasm32::{
    i16x8_add, i16x8_mul, i16x8_q15mulr_sat, i16x8_shr, i16x8_splat, i16x8_sub, i32x4_add, i32x4_dot_i16x8, i32x4_shuffle, i32x4_splat, i32x4_sub, i64x2_add, i64x2_splat, i64x2_sub, i8x16_shuffle, u16x8_lt, u32x4,
    u32x4_gt, u32x4_shl, u32x4_shr, u64x2, u64x2_shl, u64x2_shr, v128, v128_and, v128_andnot, v128_or, v128_xor, i16x8_shuffle, i16x8_shl,
};

#[cfg(not(target_arch = "wasm32"))]
#[allow(non_camel_case_types)]
mod plain {
    #[derive(Clone, Copy, Debug, PartialEq, Eq)]
    pub struct v128(pub [u8; 16]);

    macro_rules! shape {
        ($to:ident, $of:ident, $t:ty, $n:literal, $w:literal) => {
            fn $to(a: v128) -> [$t; $n] { core::array::from_fn(|i| <$t>::from_le_bytes(a.0[i * $w..i * $w + $w].try_into().unwrap())) }
            fn $of(a: [$t; $n]) -> v128 { let mut o = [0; 16]; for i in 0..$n { o[i * $w..i * $w + $w].copy_from_slice(&a[i].to_le_bytes()); } v128(o) }
        };
    }
    shape!(h, of_h, i16, 8, 2);
    shape!(uh, of_uh, u16, 8, 2);
    shape!(w, of_w, i32, 4, 4);
    shape!(uw, of_uw, u32, 4, 4);
    shape!(d, of_d, u64, 2, 8);
    fn zip<T: Copy, U: Copy, const N: usize>(a: [T; N], b: [T; N], f: impl Fn(T, T) -> U) -> [U; N] { core::array::from_fn(|i| f(a[i], b[i])) }

    pub fn i16x8_splat(x: i16) -> v128 { of_h([x; 8]) }
    pub fn i32x4_splat(x: i32) -> v128 { of_w([x; 4]) }
    pub fn i64x2_splat(x: i64) -> v128 { of_d([x as u64; 2]) }
    pub fn u32x4(a: u32, b: u32, c: u32, e: u32) -> v128 { of_uw([a, b, c, e]) }
    pub fn u64x2(a: u64, b: u64) -> v128 { of_d([a, b]) }
    pub fn i16x8_add(a: v128, b: v128) -> v128 { of_h(zip(h(a), h(b), i16::wrapping_add)) }
    pub fn i16x8_sub(a: v128, b: v128) -> v128 { of_h(zip(h(a), h(b), i16::wrapping_sub)) }
    pub fn i16x8_mul(a: v128, b: v128) -> v128 { of_h(zip(h(a), h(b), i16::wrapping_mul)) }
    pub fn i16x8_q15mulr_sat(a: v128, b: v128) -> v128 { of_h(zip(h(a), h(b), |x, y| ((x as i32 * y as i32 + 0x4000) >> 15).min(32767) as i16)) }
    pub fn i16x8_shr(a: v128, n: u32) -> v128 { of_h(h(a).map(|x| x >> n)) }
    pub fn i16x8_shl(a: v128, n: u32) -> v128 { of_h(h(a).map(|x| x << n)) }
    pub fn u16x8_lt(a: v128, b: v128) -> v128 { of_uh(zip(uh(a), uh(b), |x, y| if x < y { u16::MAX } else { 0 })) }
    pub fn i32x4_add(a: v128, b: v128) -> v128 { of_w(zip(w(a), w(b), i32::wrapping_add)) }
    pub fn i32x4_sub(a: v128, b: v128) -> v128 { of_w(zip(w(a), w(b), i32::wrapping_sub)) }
    pub fn i32x4_dot_i16x8(a: v128, b: v128) -> v128 { let (a, b) = (h(a), h(b)); of_w(core::array::from_fn(|i| (a[2 * i] as i32 * b[2 * i] as i32).wrapping_add(a[2 * i + 1] as i32 * b[2 * i + 1] as i32))) }
    pub fn i64x2_add(a: v128, b: v128) -> v128 { of_d(zip(d(a), d(b), u64::wrapping_add)) }
    pub fn i64x2_sub(a: v128, b: v128) -> v128 { of_d(zip(d(a), d(b), u64::wrapping_sub)) }
    pub fn u32x4_gt(a: v128, b: v128) -> v128 { of_uw(zip(uw(a), uw(b), |x, y| if x > y { u32::MAX } else { 0 })) }
    pub fn u32x4_shl(a: v128, n: u32) -> v128 { of_uw(uw(a).map(|x| x << n)) }
    pub fn u32x4_shr(a: v128, n: u32) -> v128 { of_uw(uw(a).map(|x| x >> n)) }
    pub fn u64x2_shl(a: v128, n: u32) -> v128 { of_d(d(a).map(|x| x << n)) }
    pub fn u64x2_shr(a: v128, n: u32) -> v128 { of_d(d(a).map(|x| x >> n)) }
    pub fn v128_and(a: v128, b: v128) -> v128 { v128(zip(a.0, b.0, |x, y| x & y)) }
    pub fn v128_andnot(a: v128, b: v128) -> v128 { v128(zip(a.0, b.0, |x, y| x & !y)) }
    pub fn v128_or(a: v128, b: v128) -> v128 { v128(zip(a.0, b.0, |x, y| x | y)) }
    pub fn v128_xor(a: v128, b: v128) -> v128 { v128(zip(a.0, b.0, |x, y| x ^ y)) }
    pub fn i32x4_shuffle<const A: usize, const B: usize, const C: usize, const D: usize>(a: v128, b: v128) -> v128 { let (a, b) = (uw(a), uw(b)); of_uw([A, B, C, D].map(|i| if i < 4 { a[i] } else { b[i - 4] })) }
    pub fn i16x8_shuffle<const A: usize, const B: usize, const C: usize, const D: usize, const E: usize, const F: usize, const G: usize, const H: usize>(a: v128, b: v128) -> v128 {
        let (a, b) = (uh(a), uh(b));
        of_uh([A, B, C, D, E, F, G, H].map(|i| if i < 8 { a[i] } else { b[i - 8] }))
    }
    #[allow(clippy::too_many_arguments)]
    pub fn i8x16_shuffle<const A: usize, const B: usize, const C: usize, const D: usize, const E: usize, const F: usize, const G: usize, const H: usize, const I: usize, const J: usize, const K: usize, const L: usize, const M: usize, const N: usize, const O: usize, const P: usize>(a: v128, b: v128) -> v128 {
        v128([A, B, C, D, E, F, G, H, I, J, K, L, M, N, O, P].map(|i| if i < 16 { a.0[i] } else { b.0[i - 16] }))
    }
}
#[cfg(not(target_arch = "wasm32"))]
pub use plain::*;

// Vectors and arrays of numbers are the same 16 bytes, lowest lane first.
macro_rules! forms { ($($of:ident, $to:ident, $t:ty;)*) => { $(
    #[inline(always)] pub fn $of(a: $t) -> v128 { unsafe { core::mem::transmute::<$t, v128>(a) } }
    #[inline(always)] pub fn $to(a: v128) -> $t { unsafe { core::mem::transmute::<v128, $t>(a) } }
)* } }
forms! { from_i16, to_i16, [i16; 8]; from_u32, to_u32, [u32; 4]; from_u64, to_u64, [u64; 2]; from_bytes, to_bytes, [u8; 16]; }
