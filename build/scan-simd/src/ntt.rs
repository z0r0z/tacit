//! Polynomials modulo 3329 for ML-KEM (FIPS 203), eight at a time: lane i of every vector belongs to memo i, and the eight memos go through the same steps. Written over a trait so that
//! the tests can also run it on the greatest value each lane can hold, which shows that no sum leaves 16 bits.
use crate::simd::*;

pub const Q: i16 = 3329;

/// A fixed factor modulo q: c, no more than about q/2 either way, and round(c 2^15 / q).
#[derive(Clone, Copy, Debug)]
pub struct Factor(pub i16, pub i16);
impl Factor {
    /// of c in 0..q, in time that does not depend on it
    pub const fn of(c: i32) -> Factor { let c = c - (Q as i32 & ((Q as i32 / 2 - c) >> 31)); Factor(c as i16, ((c * 161271 + (1 << 13)) >> 14) as i16) }
}
/// a times b modulo q, in 0..q, for any two in 0..q
pub const fn times(a: i32, b: i32) -> i32 { let p = a * b; let r = p - ((p as i64 * 1290167) >> 32) as i32 * Q as i32; let r = r - Q as i32; r + (Q as i32 & (r >> 31)) }

pub trait Shorts: Copy {
    fn zero() -> Self;
    fn add(self, b: Self) -> Self;
    fn sub(self, b: Self) -> Self;
    /// Times a fixed factor modulo q: the result is no more than q/2 either way, and a few hundredths of what went in.
    fn by(self, c: Factor) -> Self;
    /// The same number modulo q, no more than q/2 either way and a hundredth of what went in.
    #[inline(always)]
    fn small(self) -> Self { self.by(Factor(1, 10)) }
}

impl Shorts for v128 {
    #[inline(always)]
    fn zero() -> v128 { i16x8_splat(0) }
    #[inline(always)]
    fn add(self, b: v128) -> v128 { i16x8_add(self, b) }
    #[inline(always)]
    fn sub(self, b: v128) -> v128 { i16x8_sub(self, b) }
    #[inline(always)]
    fn by(self, c: Factor) -> v128 { i16x8_sub(i16x8_mul(self, i16x8_splat(c.0)), i16x8_mul(i16x8_q15mulr_sat(self, i16x8_splat(c.1)), i16x8_splat(Q))) }
}

pub type Poly<S> = [S; 256];

const fn power(mut e: u32) -> i32 { let (mut r, mut b) = (1, 17); while e > 0 { if e & 1 == 1 { r = times(r, b); } b = times(b, b); e >>= 1; } r }
const fn zetas() -> [Factor; 128] { let mut o = [Factor(0, 0); 128]; let mut i = 0; while i < 128 { o[i] = Factor::of(power((i as u8).reverse_bits() as u32 >> 1)); i += 1; } o }
const fn gammas() -> [i32; 128] { let mut o = [0; 128]; let mut i = 0; while i < 128 { o[i] = power(2 * ((i as u8).reverse_bits() as u32 >> 1) + 1); i += 1; } o }
static ZETA: [Factor; 128] = zetas();
/// 17^(2 BitRev7(i) + 1), in 0..q: what the pairs of a transformed polynomial are multiplied modulo.
pub static GAMMA: [i32; 128] = gammas();

/// FIPS 203, algorithm 9.
#[inline(never)]
pub fn ntt<S: Shorts>(f: &mut Poly<S>) {
    let mut at = 1;
    let mut len = 128;
    while len >= 2 {
        for part in f.chunks_exact_mut(2 * len) {
            let z = ZETA[at & 127];
            at += 1;
            let (a, b) = part.split_at_mut(len);
            for (x, y) in a.iter_mut().zip(b) { let t = y.by(z); *y = x.sub(t); *x = x.add(t); }
        }
        len /= 2;
    }
}

/// FIPS 203, algorithm 10, of sums of up to six products. What comes out is no more than q either way.
#[inline(never)]
pub fn inverse<S: Shorts>(f: &mut Poly<S>) {
    for x in f.iter_mut() { *x = x.small(); }
    let mut at = 127;
    let mut len = 2;
    while len <= 128 {
        for part in f.chunks_exact_mut(2 * len) {
            let z = ZETA[at & 127];
            at -= 1;
            let (a, b) = part.split_at_mut(len);
            // sums double in three layers what they may be: then they are made small
            if len == 8 || len == 64 { for (x, y) in a.iter_mut().zip(b) { let t = *x; *x = t.add(*y).small(); *y = y.sub(t).by(z); } }
            else { for (x, y) in a.iter_mut().zip(b) { let t = *x; *x = t.add(*y); *y = y.sub(t).by(z); } }
        }
        len *= 2;
    }
    for x in f.iter_mut() { *x = x.by(Factor::of(3303)); }
}

/// A polynomial of the key, as the factors of its products: for each pair b0 + b1 X, the factors b0, b1 and gamma b1.
#[derive(Clone)]
pub struct Fixed(pub [[Factor; 3]; 128]);
impl Fixed {
    pub const ZERO: Fixed = Fixed([[Factor(0, 0); 3]; 128]);
    /// of coefficients in 0..q
    pub fn of(c: &[i32; 256]) -> Fixed { Fixed(core::array::from_fn(|i| { let (b0, b1) = (c[2 * i], c[2 * i + 1]); [Factor::of(b0), Factor::of(b1), Factor::of(times(GAMMA[i], b1))] })) }
}

/// The sum of three products of transformed polynomials (FIPS 203, algorithms 11 and 12).
#[inline(never)]
pub fn dot<S: Shorts>(out: &mut Poly<S>, f: &[Poly<S>; 3], k: &[Fixed; 3]) {
    for i in 0..128 {
        let (mut c0, mut c1) = (S::zero(), S::zero());
        for j in 0..3 {
            let (a0, a1, [b0, b1, g]) = (f[j][2 * i], f[j][2 * i + 1], k[j].0[i]);
            c0 = c0.add(a0.by(b0)).add(a1.by(g));
            c1 = c1.add(a0.by(b1)).add(a1.by(b0));
        }
        out[2 * i] = c0;
        out[2 * i + 1] = c1;
    }
}
