//! ML-KEM-768 decapsulation (FIPS 203) of eight ciphertexts at once with one key, in time that does not depend on the key or on what the ciphertexts hold. What only depends on the key,
//! its matrix among it, is worked out once. The re-encrypted ciphertext is not packed: each coefficient is compared with the one that came, by whether it would round to it.
use crate::keccak::{self, finish, mix, permute, word, State, SHA3, SHAKE};
use crate::ntt::*;
use crate::simd::*;

pub const CT: usize = 1088;
pub const DK: usize = 2400;
const EK: usize = 1184;

pub struct Kem { s: [Fixed; 3], t: [Fixed; 3], a: [[Fixed; 3]; 3], h: [u64; 4], z: [u64; 4] }
impl Kem {
    pub const NONE: Kem = { const F: Fixed = Fixed::ZERO; const R: [Fixed; 3] = [F; 3]; Kem { s: R, t: R, a: [R; 3], h: [0; 4], z: [0; 4] } };

    /// The decapsulation key as FIPS 203 writes it. false when it is not one.
    pub fn set(&mut self, dk: &[u8]) -> bool {
        if dk.len() != DK { return false; }
        let mut over = 0;
        let mut polys = |b: &[u8], to: &mut [Fixed; 3]| for (f, b) in to.iter_mut().zip(b.chunks_exact(384)) {
            let mut c = [0i32; 256];
            for i in 0..128 { let x = b[3 * i] as i32 | (b[3 * i + 1] as i32) << 8 | (b[3 * i + 2] as i32) << 16; c[2 * i] = x & 4095; c[2 * i + 1] = x >> 12; }
            for x in c.iter() { over |= (Q as i32 - 1 - x) >> 31; }
            *f = Fixed::of(&c);
        };
        let (secret, rest) = dk.split_at(EK - 32);
        polys(secret, &mut self.s);
        polys(&rest[..EK - 32], &mut self.t);
        if over != 0 { return false; }
        let (rho, rest) = (&rest[EK - 32..EK], &rest[EK..]);
        self.h = core::array::from_fn(|i| word(rest, 8 * i));
        self.z = core::array::from_fn(|i| word(rest, 32 + 8 * i));
        for at in (0..9).step_by(2) {
            let two = [at, (at + 1) % 9];
            let c = uniform(rho, two.map(|x| (x / 3, x % 3)));
            for (x, c) in two.into_iter().zip(&c) { self.a[x / 3][x % 3] = Fixed::of(c); }
        }
        true
    }
}

// Two entries (i, j) of the transposed matrix (FIPS 203, algorithm 7). Nothing in it is secret.
fn uniform(rho: &[u8], at: [(usize, usize); 2]) -> [[i32; 256]; 2] {
    let mut s = keccak::zero();
    for i in 0..4 { let w = word(rho, 8 * i); mix(&mut s, i, w, w); }
    let [a, b] = at.map(|(i, j)| (i | j << 8 | (SHAKE as usize) << 16) as u64);
    mix(&mut s, 4, a, b);
    mix(&mut s, 20, 1 << 63, 1 << 63);
    let (mut out, mut have) = ([[0i32; 256]; 2], [0usize; 2]);
    while have[0] < 256 || have[1] < 256 {
        permute(&mut s);
        let w: [[u64; 2]; 21] = core::array::from_fn(|i| to_u64(s[i]));
        for l in 0..2 {
            for k in 0..56 {
                let (word, by) = (3 * k / 8, 8 * (3 * k % 8));
                let mut x = w[word][l] >> by;
                if by > 40 { x |= w[word + 1][l] << (64 - by); }
                for d in [(x & 4095) as i32, (x >> 12 & 4095) as i32] { if d < Q as i32 && have[l] < 256 { out[l][have[l]] = d; have[l] += 1; } }
            }
        }
    }
    out
}

// for what is no more than q either way: the same number modulo q, in 0..q
#[inline(always)]
fn positive(x: v128) -> v128 { i16x8_add(x, v128_and(i16x8_shr(x, 15), i16x8_splat(Q))) }

/// Whether x, in 0..q, is NOT rounded to y by Compress_d: all ones in the lanes of the first four memos, and of the last four. That is round(2^d x / q) = y modulo 2^d, or
/// 2^d x - q y within q/2 of 0 or of 2^d q.
#[inline(always)]
pub fn differs<const D: u32>(x: v128, y: v128) -> [v128; 2] {
    let by = i32x4_splat((1 << D) | ((-Q) as i32) << 16);
    [i16x8_shuffle::<0, 8, 1, 9, 2, 10, 3, 11>(x, y), i16x8_shuffle::<4, 12, 5, 13, 6, 14, 7, 15>(x, y)].map(|p| {
        let near = i32x4_add(i32x4_dot_i16x8(p, by), i32x4_splat(Q as i32 / 2));
        let round = i32x4_sub(near, i32x4_splat((Q as i32) << D));
        v128_and(u32x4_gt(near, i32x4_splat(Q as i32 - 1)), u32x4_gt(round, i32x4_splat(Q as i32 - 1)))
    })
}
/// Decompress_d: round(q y / 2^d)
#[inline(always)]
pub fn decompress<const D: u32>(y: v128) -> v128 { i16x8_q15mulr_sat(i16x8_shl(y, 15 - D), i16x8_splat(Q)) }
/// Compress_1 of x in 0..q: all ones where it is 1.
#[inline(always)]
pub fn bit(x: v128) -> v128 { u16x8_lt(i16x8_sub(x, i16x8_splat(833)), i16x8_splat(1664)) }

type Lanes = [[i16; 8]; 256];

/// The shared secrets of eight ciphertexts.
#[inline(never)]
pub fn decapsulate(k: &Kem, ct: &[&[u8]; 8]) -> [[u64; 4]; 8] {
    // the ciphertexts' coefficients: of u in 10 bits, of v in 4
    let mut raw = [[[0i16; 8]; 256]; 4];
    for (l, ct) in ct.iter().enumerate() {
        let ct: &[u8; CT] = (*ct).try_into().unwrap();
        for i in 0..3 { for j in 0..64 {
            let b = &ct[320 * i + 5 * j..][..5];
            let x = u32::from_le_bytes([b[0], b[1], b[2], b[3]]);
            raw[i][4 * j][l] = (x & 1023) as i16;
            raw[i][4 * j + 1][l] = (x >> 10 & 1023) as i16;
            raw[i][4 * j + 2][l] = (x >> 20 & 1023) as i16;
            raw[i][4 * j + 3][l] = (x >> 30 | (b[4] as u32) << 2) as i16;
        } }
        for j in 0..128 { raw[3][2 * j][l] = (ct[960 + j] & 15) as i16; raw[3][2 * j + 1][l] = (ct[960 + j] >> 4) as i16; }
    }

    // decrypt: one mask for each bit of each message
    let zero = i16x8_splat(0);
    let mut f = [[zero; 256]; 3];
    for i in 0..3 { for j in 0..256 { f[i][j] = decompress::<10>(from_i16(raw[i][j])); } ntt(&mut f[i]); }
    let mut bits = [zero; 256];
    dot(&mut bits, &f, &k.s);
    inverse(&mut bits);
    for j in 0..256 { bits[j] = bit(positive(i16x8_sub(decompress::<4>(from_i16(raw[3][j])), bits[j]).small())); }
    let mut m = [[0u64; 4]; 8];
    for i in 0..32 {
        let mut byte = zero;
        for j in 0..8 { byte = v128_or(byte, v128_and(bits[8 * i + j], i16x8_splat(1 << j))); }
        for (m, b) in m.iter_mut().zip(to_i16(byte)) { m[i / 8] |= (b as u64) << (8 * (i % 8)); }
    }

    // (K, r) = G(m, h), and from r the noise of the encryption: y, e1 and e2
    let mut key = [[0u64; 4]; 8];
    let mut noise = [[[0i16; 8]; 256]; 7];
    for p in 0..4 {
        let (a, b) = (2 * p, 2 * p + 1);
        let mut g = keccak::zero();
        for i in 0..4 { mix(&mut g, i, m[a][i], m[b][i]); mix(&mut g, 4 + i, k.h[i], k.h[i]); }
        finish(&mut g, 8, 0, 0, SHA3, 9);
        permute(&mut g);
        for i in 0..4 { [key[a][i], key[b][i]] = to_u64(g[i]); }
        for (n, to) in noise.iter_mut().enumerate() {
            let mut s: State = keccak::zero();
            s[..4].copy_from_slice(&g[4..8]);
            finish(&mut s, 4, n as u64, 1, SHAKE, 17);
            permute(&mut s);
            binomial(&s, a, to);
        }
    }
    for i in 0..3 { for j in 0..256 { f[i][j] = from_i16(noise[i][j]); } ntt(&mut f[i]); }

    // encrypt again, and compare as it comes
    let none = i32x4_splat(0);
    let mut off = [none; 2];
    let mut c = [zero; 256];
    for i in 0..3 {
        dot(&mut c, &f, &k.a[i]);
        inverse(&mut c);
        for j in 0..256 { let d = differs::<10>(positive(i16x8_add(c[j], from_i16(noise[3 + i][j])).small()), from_i16(raw[i][j])); off = [v128_or(off[0], d[0]), v128_or(off[1], d[1])]; }
    }
    dot(&mut c, &f, &k.t);
    inverse(&mut c);
    for j in 0..256 {
        let x = i16x8_add(i16x8_add(c[j], from_i16(noise[6][j])), v128_and(bits[j], i16x8_splat(1665)));
        let d = differs::<4>(positive(x.small()), from_i16(raw[3][j]));
        off = [v128_or(off[0], d[0]), v128_or(off[1], d[1])];
    }

    // and the key a ciphertext gives that is not what its message encrypts to: J(z, c)
    let off = [to_u32(off[0]), to_u32(off[1])];
    for p in 0..4 {
        let (a, b) = (2 * p, 2 * p + 1);
        let mut s = keccak::zero();
        for i in 0..4 { mix(&mut s, i, k.z[i], k.z[i]); }
        let mut at = 4;
        for w in 0..CT / 8 { mix(&mut s, at, word(ct[a], 8 * w), word(ct[b], 8 * w)); at += 1; if at == 17 { permute(&mut s); at = 0; } }
        finish(&mut s, at, 0, 0, SHAKE, 17);
        permute(&mut s);
        for i in 0..4 {
            let other = to_u64(s[i]);
            for (l, o) in [(a, other[0]), (b, other[1])] { let wrong = off[l / 4][l % 4] as i32 as i64 as u64; key[l][i] = (key[l][i] & !wrong) | (o & wrong); }
        }
    }
    key
}

// FIPS 203, algorithm 8 with eta = 2, for the two memos at `a`: coefficient i is the sum of bits 4i and 4i + 1 less that of the next two.
#[inline(always)]
fn binomial(s: &State, a: usize, to: &mut Lanes) {
    let (fives, threes) = (i64x2_splat(0x5555555555555555), i64x2_splat(0x3333333333333333));
    for w in 0..16 {
        let t = i64x2_add(v128_and(s[w], fives), v128_and(u64x2_shr(s[w], 1), fives));
        let t = i64x2_sub(i64x2_add(v128_and(t, threes), i64x2_splat(0x2222222222222222)), v128_and(u64x2_shr(t, 2), threes));
        let [x, y] = to_u64(t);
        for j in 0..16 { let c = &mut to[16 * w + j]; c[a] = (x >> (4 * j) & 15) as i16 - 2; c[a + 1] = (y >> (4 * j) & 15) as i16 - 2; }
    }
}
