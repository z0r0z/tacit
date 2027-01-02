//! Keccak-f[1600] on two states at once, and the hashes of it that are used here: SHA3-512 and SHAKE256 (FIPS 202), SHAKE128 for a public matrix, and Ethereum's keccak256.
use crate::simd::*;

pub type State = [v128; 25];

const ROUND: [u64; 24] = [
    0x0000000000000001, 0x0000000000008082, 0x800000000000808a, 0x8000000080008000, 0x000000000000808b, 0x0000000080000001, 0x8000000080008081, 0x8000000000008009, 0x000000000000008a, 0x0000000000000088, 0x0000000080008009, 0x000000008000000a,
    0x000000008000808b, 0x800000000000008b, 0x8000000000008089, 0x8000000000008003, 0x8000000000008002, 0x8000000000000080, 0x000000000000800a, 0x800000008000000a, 0x8000000080008081, 0x8000000000008080, 0x0000000080000001, 0x8000000080008008,
];

macro_rules! rot { ($x:expr, $n:literal) => { { let x = $x; v128_or(u64x2_shl(x, $n), u64x2_shr(x, 64 - $n)) } }; }
#[inline(always)]
fn x2(a: v128, b: v128) -> v128 { v128_xor(a, b) }
#[inline(always)]
fn x5(a: v128, b: v128, c: v128, d: v128, e: v128) -> v128 { x2(x2(x2(a, b), x2(c, d)), e) }
// a ^ (~b & c)
#[inline(always)]
fn chi(a: v128, b: v128, c: v128) -> v128 { v128_xor(a, v128_andnot(c, b)) }

#[inline(never)]
pub fn permute(s: &mut State) {
    let [mut a0, mut a1, mut a2, mut a3, mut a4, mut a5, mut a6, mut a7, mut a8, mut a9, mut a10, mut a11, mut a12, mut a13, mut a14, mut a15, mut a16, mut a17, mut a18, mut a19, mut a20, mut a21, mut a22, mut a23, mut a24] = *s;
    for rc in ROUND {
        let (c0, c1, c2, c3, c4) = (x5(a0, a5, a10, a15, a20), x5(a1, a6, a11, a16, a21), x5(a2, a7, a12, a17, a22), x5(a3, a8, a13, a18, a23), x5(a4, a9, a14, a19, a24));
        let (d0, d1, d2, d3, d4) = (x2(c4, rot!(c1, 1)), x2(c0, rot!(c2, 1)), x2(c1, rot!(c3, 1)), x2(c2, rot!(c4, 1)), x2(c3, rot!(c0, 1)));
        let (b0, b1, b2, b3, b4) = (x2(a0, d0), rot!(x2(a6, d1), 44), rot!(x2(a12, d2), 43), rot!(x2(a18, d3), 21), rot!(x2(a24, d4), 14));
        let (b5, b6, b7, b8, b9) = (rot!(x2(a3, d3), 28), rot!(x2(a9, d4), 20), rot!(x2(a10, d0), 3), rot!(x2(a16, d1), 45), rot!(x2(a22, d2), 61));
        let (b10, b11, b12, b13, b14) = (rot!(x2(a1, d1), 1), rot!(x2(a7, d2), 6), rot!(x2(a13, d3), 25), rot!(x2(a19, d4), 8), rot!(x2(a20, d0), 18));
        let (b15, b16, b17, b18, b19) = (rot!(x2(a4, d4), 27), rot!(x2(a5, d0), 36), rot!(x2(a11, d1), 10), rot!(x2(a17, d2), 15), rot!(x2(a23, d3), 56));
        let (b20, b21, b22, b23, b24) = (rot!(x2(a2, d2), 62), rot!(x2(a8, d3), 55), rot!(x2(a14, d4), 39), rot!(x2(a15, d0), 41), rot!(x2(a21, d1), 2));
        a0 = x2(chi(b0, b1, b2), i64x2_splat(rc as i64)); a1 = chi(b1, b2, b3); a2 = chi(b2, b3, b4); a3 = chi(b3, b4, b0); a4 = chi(b4, b0, b1);
        a5 = chi(b5, b6, b7); a6 = chi(b6, b7, b8); a7 = chi(b7, b8, b9); a8 = chi(b8, b9, b5); a9 = chi(b9, b5, b6);
        a10 = chi(b10, b11, b12); a11 = chi(b11, b12, b13); a12 = chi(b12, b13, b14); a13 = chi(b13, b14, b10); a14 = chi(b14, b10, b11);
        a15 = chi(b15, b16, b17); a16 = chi(b16, b17, b18); a17 = chi(b17, b18, b19); a18 = chi(b18, b19, b15); a19 = chi(b19, b15, b16);
        a20 = chi(b20, b21, b22); a21 = chi(b21, b22, b23); a22 = chi(b22, b23, b24); a23 = chi(b23, b24, b20); a24 = chi(b24, b20, b21);
    }
    *s = [a0, a1, a2, a3, a4, a5, a6, a7, a8, a9, a10, a11, a12, a13, a14, a15, a16, a17, a18, a19, a20, a21, a22, a23, a24];
}

pub fn zero() -> State { [u64x2(0, 0); 25] }
/// Puts a word into each state, and mixes a word into each.
#[inline(always)]
pub fn mix(s: &mut State, at: usize, a: u64, b: u64) { s[at] = x2(s[at], u64x2(a, b)); }
/// The end of an input of `words` whole words and the `rest` of up to 7 bytes: the hash's own suffix, and the last bit of the block.
#[inline(always)]
pub fn finish(s: &mut State, words: usize, rest: u64, bytes: u32, suffix: u64, rate: usize) { let w = rest | suffix << (8 * bytes); mix(s, words, w, w); mix(s, rate - 1, 1 << 63, 1 << 63); }

pub const SHA3: u64 = 0x06;
pub const SHAKE: u64 = 0x1f;
pub const ETHEREUM: u64 = 0x01;

#[inline(always)]
pub fn word(b: &[u8], at: usize) -> u64 { u64::from_le_bytes(b[at..at + 8].try_into().unwrap()) }
