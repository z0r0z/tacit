//! SHA-256 (FIPS 180-4) of four messages of one length at once.
use crate::simd::*;

const K: [u32; 64] = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];
const START: [u32; 8] = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];

pub type Hash = [v128; 8];
pub fn start() -> Hash { START.map(|x| i32x4_splat(x as i32)) }

macro_rules! rot { ($x:expr, $n:literal) => { v128_or(u32x4_shr($x, $n), u32x4_shl($x, 32 - $n)) }; }
#[inline(always)]
fn x3(a: v128, b: v128, c: v128) -> v128 { v128_xor(v128_xor(a, b), c) }

// Sixteen bytes of each of four messages, as four words of each, highest byte first: word i of all four in vector i.
#[inline(always)]
fn words(m: [&[u8]; 4], at: usize) -> [v128; 4] {
    let r = m.map(|b| { let x = from_bytes(b[at..at + 16].try_into().unwrap()); i8x16_shuffle::<3, 2, 1, 0, 7, 6, 5, 4, 11, 10, 9, 8, 15, 14, 13, 12>(x, x) });
    let (a, b) = (i32x4_shuffle::<0, 4, 1, 5>(r[0], r[1]), i32x4_shuffle::<0, 4, 1, 5>(r[2], r[3]));
    let (c, d) = (i32x4_shuffle::<2, 6, 3, 7>(r[0], r[1]), i32x4_shuffle::<2, 6, 3, 7>(r[2], r[3]));
    [i32x4_shuffle::<0, 1, 4, 5>(a, b), i32x4_shuffle::<2, 3, 6, 7>(a, b), i32x4_shuffle::<0, 1, 4, 5>(c, d), i32x4_shuffle::<2, 3, 6, 7>(c, d)]
}

#[inline(never)]
fn block(h: &mut Hash, mut w: [v128; 16]) {
    let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut k] = *h;
    for t in 0..64 {
        let x = if t < 16 { w[t] } else {
            let (p, q) = (w[(t + 1) & 15], w[(t + 14) & 15]);
            let s0 = x3(rot!(p, 7), rot!(p, 18), u32x4_shr(p, 3));
            let s1 = x3(rot!(q, 17), rot!(q, 19), u32x4_shr(q, 10));
            let n = i32x4_add(i32x4_add(w[t & 15], s0), i32x4_add(w[(t + 9) & 15], s1));
            w[t & 15] = n;
            n
        };
        let choose = v128_xor(g, v128_and(e, v128_xor(f, g)));
        let t1 = i32x4_add(i32x4_add(i32x4_add(k, x3(rot!(e, 6), rot!(e, 11), rot!(e, 25))), i32x4_add(choose, i32x4_splat(K[t] as i32))), x);
        let most = v128_or(v128_and(a, b), v128_and(c, v128_or(a, b)));
        let t2 = i32x4_add(x3(rot!(a, 2), rot!(a, 13), rot!(a, 22)), most);
        (k, g, f, e, d, c, b, a) = (g, f, e, i32x4_add(d, t1), c, b, a, i32x4_add(t1, t2));
    }
    for (x, y) in h.iter_mut().zip([a, b, c, d, e, f, g, k]) { *x = i32x4_add(*x, y); }
}

/// Goes on from `h` with whole blocks of each message.
pub fn blocks(h: &mut Hash, m: [&[u8]; 4], bytes: usize) {
    for at in (0..bytes).step_by(64) {
        let (a, b, c, d) = (words(m, at), words(m, at + 16), words(m, at + 32), words(m, at + 48));
        block(h, [a[0], a[1], a[2], a[3], b[0], b[1], b[2], b[3], c[0], c[1], c[2], c[3], d[0], d[1], d[2], d[3]]);
    }
}
/// Writes the end of a message of `len` bytes after them (and `before` bytes hashed ahead of them): where its last block ends.
pub fn pad(m: &mut [u8], len: usize, before: usize) -> usize {
    let end = (len + 9).div_ceil(64) * 64;
    m[len..end].fill(0);
    m[len] = 0x80;
    m[end - 8..end].copy_from_slice(&(((before + len) * 8) as u64).to_be_bytes());
    end
}
/// The hash of message i.
pub fn digest(h: &Hash, i: usize) -> [u8; 32] { let mut o = [0; 32]; for k in 0..8 { o[k * 4..k * 4 + 4].copy_from_slice(&to_u32(h[k])[i].to_be_bytes()); } o }
