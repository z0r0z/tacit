//! Whole memos, up to 64 at a time: everything from a memo's bytes to what shows whether it is the key's own. The script that seals them is the definition (dapp/tacit-chain-memo.js and
//! dapp/confidential-memo-probe.js); it reads the answers and decides.
use crate::{curve::{self, Key}, kem::{self, Kem}, keccak, lanes::Lanes, sha256, simd::*};

pub const MAX: usize = curve::MAX;
/// A memo of the Tacit chain: ML-KEM ciphertext, ephemeral key (33), value (8), tag (16) and 7 random bytes.
pub const CHAIN: usize = 1152;
/// What is given back for it: 1 where the ephemeral key is a point, the tag the key makes for it (16) and the shared secret behind its first byte (32).
pub const CHAIN_OUT: usize = 49;
/// A memo of the pool: ephemeral key (33) and the sealed opening (136). Given back: 1 where the key is a point, the opening as this key reads it, and the owner its secret would make (32).
pub const POOL: usize = 169;

fn shared<L: Lanes>(key: &Key, io: &[u8], n: usize, size: usize, at: usize) -> Option<[[u8; 33]; MAX]> {
    let mut points = [[0u8; 33]; MAX];
    for (i, p) in points[..n].iter_mut().enumerate() { p.copy_from_slice(&io[i * size + at..][..33]); }
    curve::shared::<L>(key, points.as_flattened_mut(), n).then_some(points)
}

// Hashes four messages made by `write`, which puts message i into a buffer and says how long it is: the same for all.
fn four<const N: usize>(from: &mut sha256::Hash, before: usize, write: impl Fn(usize, &mut [u8]) -> usize) {
    let mut m = [[0u8; N]; 4];
    let mut end = 0;
    for (i, m) in m.iter_mut().enumerate() { let len = write(i, m); end = sha256::pad(m, len, before); }
    sha256::blocks(from, [&m[0], &m[1], &m[2], &m[3]], end);
}
struct Writer<'a>(&'a mut [u8], usize);
impl Writer<'_> { fn put(&mut self, b: &[u8]) { self.0[self.1..self.1 + b.len()].copy_from_slice(b); self.1 += b.len(); } }

/// n memos of the chain in, n answers out from the start. false when there is no answer here.
pub fn chain<L: Lanes>(key: &Key, kem: &Kem, io: &mut [u8], n: usize) -> bool {
    if n == 0 || n > MAX || io.len() < n * CHAIN { return false; }
    let Some(points) = shared::<L>(key, io, n, CHAIN, kem::CT) else { return false };
    let mut secrets = [[0u8; 32]; MAX];
    for from in (0..n).step_by(8) {
        let cts: [&[u8]; 8] = core::array::from_fn(|i| &io[(from + i).min(n - 1) * CHAIN..][..kem::CT]);
        for (i, k) in kem::decapsulate(kem, &cts).iter().enumerate().take(n - from) { for w in 0..4 { secrets[from + i][8 * w..8 * w + 8].copy_from_slice(&k[w].to_le_bytes()); } }
    }
    for from in (0..n).step_by(4) {
        let at: [usize; 4] = core::array::from_fn(|i| (from + i).min(n - 1));
        let memo = |i: usize| -> &[u8] { &io[at[i] * CHAIN..][..CHAIN] };
        // s = SHA-256("tacit-chain-s-v1", shared point, shared secret, ciphertext, ephemeral key)
        let mut h = sha256::start();
        four::<1216>(&mut h, 0, |i, m| { let (c, mut w) = (memo(i), Writer(m, 0)); w.put(b"tacit-chain-s-v1"); w.put(&points[at[i]]); w.put(&secrets[at[i]]); w.put(&c[..kem::CT + 33]); w.1 });
        let s: [[u8; 32]; 4] = core::array::from_fn(|i| sha256::digest(&h, i));
        // key = SHA-256("tacit-chain-memo-key-v1", 2, s)
        let mut h = sha256::start();
        four::<128>(&mut h, 0, |i, m| { let mut w = Writer(m, 0); w.put(b"tacit-chain-memo-key-v1"); w.put(&[2]); w.put(&s[i]); w.1 });
        let k: [[u8; 32]; 4] = core::array::from_fn(|i| sha256::digest(&h, i));
        // tag = HMAC-SHA-256(key, "tag", ephemeral key, ciphertext, value)
        let pads = |x: u8| -> [[u8; 64]; 4] { core::array::from_fn(|i| core::array::from_fn(|j| if j < 32 { k[i][j] ^ x } else { x })) };
        let keyed = |p: [[u8; 64]; 4]| { let mut h = sha256::start(); sha256::blocks(&mut h, [&p[0], &p[1], &p[2], &p[3]], 64); h };
        let mut h = keyed(pads(0x36));
        four::<1152>(&mut h, 64, |i, m| { let (c, mut w) = (memo(i), Writer(m, 0)); w.put(b"tag"); w.put(&c[kem::CT..kem::CT + 33]); w.put(&c[..kem::CT]); w.put(&c[kem::CT + 33..kem::CT + 41]); w.1 });
        let inner: [[u8; 32]; 4] = core::array::from_fn(|i| sha256::digest(&h, i));
        let mut h = keyed(pads(0x5c));
        four::<64>(&mut h, 64, |i, m| { let mut w = Writer(m, 0); w.put(&inner[i]); w.1 });
        for i in 0..4.min(n - from) {      // into the memos already read: an answer is shorter than a memo
            let out = &mut io[(from + i) * CHAIN_OUT..][..CHAIN_OUT];
            let on = (points[from + i][0] != 0) as u8;
            out[0] = on;
            out[1..17].copy_from_slice(&sha256::digest(&h, i)[..16]);
            out[17..].copy_from_slice(&s[i]);
        }
    }
    true
}

/// n memos of the pool in, n answers out, in place.
pub fn pool<L: Lanes>(key: &Key, io: &mut [u8], n: usize) -> bool {
    if n == 0 || n > MAX || io.len() < n * POOL { return false; }
    let Some(points) = shared::<L>(key, io, n, POOL, 0) else { return false };
    for from in (0..n).step_by(4) {
        let at: [usize; 4] = core::array::from_fn(|i| (from + i).min(n - 1));
        let mut h = sha256::start();
        four::<64>(&mut h, 0, |i, m| { let mut w = Writer(m, 0); w.put(&points[at[i]]); w.1 });
        let ss: [[u8; 32]; 4] = core::array::from_fn(|i| sha256::digest(&h, i));
        for c in 0..5 {      // the stream the opening is sealed with: SHA-256(ss, c)
            let mut h = sha256::start();
            four::<64>(&mut h, 0, |i, m| { let mut w = Writer(m, 0); w.put(&ss[i]); w.put(&[c as u8]); w.1 });
            for i in 0..4.min(n - from) { for (x, y) in io[(from + i) * POOL + 33 + 32 * c..(from + i + 1) * POOL].iter_mut().zip(sha256::digest(&h, i)) { *x ^= y; } }
        }
    }
    for from in (0..n).step_by(2) {
        // the owner of a secret: keccak256(secret, "tacit-native-owner-v1")
        let pair = [from, (from + 1).min(n - 1)];
        let mut s = keccak::zero();
        let b: [[u8; 56]; 2] = core::array::from_fn(|i| { let mut b = [0; 56]; b[..32].copy_from_slice(&io[pair[i] * POOL + 73..][..32]); b[32..53].copy_from_slice(b"tacit-native-owner-v1"); b[53] = keccak::ETHEREUM as u8; b });
        for w in 0..7 { keccak::mix(&mut s, w, keccak::word(&b[0], 8 * w), keccak::word(&b[1], 8 * w)); }
        keccak::mix(&mut s, 16, 1 << 63, 1 << 63);
        keccak::permute(&mut s);
        for l in 0..2.min(n - from) {
            let out = &mut io[(from + l) * POOL..][..POOL];
            out.copy_within(33.., 1);
            out[0] = (points[from + l][0] != 0) as u8;
            for w in 0..4 { out[137 + 8 * w..145 + 8 * w].copy_from_slice(&to_u64(s[w])[l].to_le_bytes()); }
        }
    }
    true
}
