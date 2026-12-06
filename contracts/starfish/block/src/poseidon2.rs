//! The note tree's hash for a relation written in Noir: Poseidon2 over BN254's scalar field, exactly as Noir's
//! `std::hash::poseidon2_permutation` computes it, and its sponge (`std::hash::Poseidon2Hasher`: rate 3, the input count times
//! 2^64 in the capacity, one closing permutation). Only the field is BN254's: no curve is used, so nothing here rests on BN254's
//! discrete log.
//!
//! A node of the tree is the sponge over its two children: perm([a, b, 0, 2 * 2^64])[0]. A circuit computes the same with one
//! `poseidon2_permutation` call. Field elements are 32-byte big-endian words below r, as public values carry them.

use crate::poseidon2_constants::{INTERNAL_DIAGONAL, ROUND_CONSTANTS};
use crate::TREE_DEPTH;
use std::sync::OnceLock;

/// r, little-endian limbs.
const P: [u64; 4] = [0x43e1f593f0000001, 0x2833e84879b97091, 0xb85045b68181585d, 0x30644e72e131a029];
/// -r^-1 mod 2^64.
const INV: u64 = 0xc2e1f593efffffff;
/// 2^512 mod r: multiplying by it takes a value into Montgomery form.
const R2: [u64; 4] = [0x1bb8e645ae216da7, 0x53fe3ab1e35c59e3, 0x8c49833d53bb8085, 0x0216d0b17f4e44a5];

/// A field element in Montgomery form (x * 2^256 mod r), below r.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Fe([u64; 4]);

fn below_p(x: &[u64; 4]) -> bool {
    for i in (0..4).rev() {
        if x[i] != P[i] {
            return x[i] < P[i];
        }
    }
    false
}

fn sub_p(x: &[u64; 4]) -> [u64; 4] {
    let mut d = [0u64; 4];
    let mut borrow = 0u64;
    for i in 0..4 {
        let (a, b1) = x[i].overflowing_sub(P[i]);
        let (b, b2) = a.overflowing_sub(borrow);
        d[i] = b;
        borrow = (b1 | b2) as u64;
    }
    d
}

/// Montgomery product a * b / 2^256 mod r (CIOS), for a, b below r.
fn mont(a: &[u64; 4], b: &[u64; 4]) -> [u64; 4] {
    let mut t = [0u64; 6];
    for &bi in b {
        let mut c = 0u64;
        for j in 0..4 {
            let uv = t[j] as u128 + a[j] as u128 * bi as u128 + c as u128;
            t[j] = uv as u64;
            c = (uv >> 64) as u64;
        }
        let uv = t[4] as u128 + c as u128;
        t[4] = uv as u64;
        t[5] = (uv >> 64) as u64;
        let m = t[0].wrapping_mul(INV);
        let uv = t[0] as u128 + m as u128 * P[0] as u128;
        let mut c = (uv >> 64) as u64;
        for j in 1..4 {
            let uv = t[j] as u128 + m as u128 * P[j] as u128 + c as u128;
            t[j - 1] = uv as u64;
            c = (uv >> 64) as u64;
        }
        let uv = t[4] as u128 + c as u128;
        t[3] = uv as u64;
        t[4] = t[5] + (uv >> 64) as u64;
    }
    let r = [t[0], t[1], t[2], t[3]];
    if t[4] != 0 || !below_p(&r) {
        sub_p(&r)
    } else {
        r
    }
}

impl Fe {
    pub const ZERO: Fe = Fe([0; 4]);

    /// The element a canonical 32-byte big-endian word holds; None for one of r or more.
    pub fn from_be(b: &[u8; 32]) -> Option<Fe> {
        let mut x = [0u64; 4];
        for (k, l) in x.iter_mut().enumerate() {
            *l = u64::from_be_bytes(b[24 - 8 * k..32 - 8 * k].try_into().unwrap());
        }
        below_p(&x).then(|| Fe(mont(&x, &R2)))
    }

    pub fn to_be(&self) -> [u8; 32] {
        let x = mont(&self.0, &[1, 0, 0, 0]);
        let mut b = [0u8; 32];
        for k in 0..4 {
            b[24 - 8 * k..32 - 8 * k].copy_from_slice(&x[k].to_be_bytes());
        }
        b
    }

    pub fn from_u128(v: u128) -> Fe {
        Fe(mont(&[v as u64, (v >> 64) as u64, 0, 0], &R2))
    }

    pub fn add(&self, o: &Fe) -> Fe {
        let mut s = [0u64; 4];
        let mut carry = 0u64;
        for i in 0..4 {
            let (a, c1) = self.0[i].overflowing_add(o.0[i]);
            let (b, c2) = a.overflowing_add(carry);
            s[i] = b;
            carry = (c1 | c2) as u64;
        }
        // both below r < 2^254: the sum fits, and r comes off at most once
        Fe(if below_p(&s) { s } else { sub_p(&s) })
    }

    pub fn mul(&self, o: &Fe) -> Fe {
        Fe(mont(&self.0, &o.0))
    }

    fn pow5(&self) -> Fe {
        let s = self.mul(self);
        s.mul(&s).mul(self)
    }
}

fn hex32(h: &str) -> [u8; 32] {
    let mut b = [0u8; 32];
    for (i, x) in b.iter_mut().enumerate() {
        *x = u8::from_str_radix(&h[2 * i..2 * i + 2], 16).expect("hex");
    }
    b
}

struct Consts {
    rc: [[Fe; 4]; 64],
    diag: [Fe; 4],
}

fn consts() -> &'static Consts {
    static C: OnceLock<Consts> = OnceLock::new();
    C.get_or_init(|| {
        let fe = |h: &str| Fe::from_be(&hex32(h)).expect("a constant below r");
        Consts { rc: ROUND_CONSTANTS.map(|r| r.map(fe)), diag: INTERNAL_DIAGONAL.map(fe) }
    })
}

/// The external linear layer (Barretenberg's 4x4 matrix, as Noir applies it).
fn external(s: &mut [Fe; 4]) {
    let t0 = s[0].add(&s[1]);
    let t1 = s[2].add(&s[3]);
    let t2 = s[1].add(&s[1]).add(&t1);
    let t3 = s[3].add(&s[3]).add(&t0);
    let t4 = t1.add(&t1);
    let t4 = t4.add(&t4).add(&t3);
    let t5 = t0.add(&t0);
    let t5 = t5.add(&t5).add(&t2);
    let t6 = t3.add(&t5);
    let t7 = t2.add(&t4);
    *s = [t6, t5, t7, t4];
}

fn internal(s: &mut [Fe; 4], diag: &[Fe; 4]) {
    let sum = s[0].add(&s[1]).add(&s[2]).add(&s[3]);
    for (x, d) in s.iter_mut().zip(diag) {
        *x = x.mul(d).add(&sum);
    }
}

/// Noir's `poseidon2_permutation` for a state of four.
pub fn permutation(mut s: [Fe; 4]) -> [Fe; 4] {
    let c = consts();
    external(&mut s);
    for r in 0..4 {
        for (x, k) in s.iter_mut().zip(&c.rc[r]) {
            *x = x.add(k).pow5();
        }
        external(&mut s);
    }
    for r in 4..60 {
        s[0] = s[0].add(&c.rc[r][0]).pow5();
        internal(&mut s, &c.diag);
    }
    for r in 60..64 {
        for (x, k) in s.iter_mut().zip(&c.rc[r]) {
            *x = x.add(k).pow5();
        }
        external(&mut s);
    }
    s
}

/// Noir's `Poseidon2Hasher` over `inputs`.
pub fn hash(inputs: &[Fe]) -> Fe {
    let mut s = [Fe::ZERO, Fe::ZERO, Fe::ZERO, Fe::from_u128((inputs.len() as u128) << 64)];
    let full = inputs.len() / 3 * 3;
    for chunk in inputs[..full].chunks(3) {
        for (x, v) in s.iter_mut().zip(chunk) {
            *x = x.add(v);
        }
        s = permutation(s);
    }
    for (x, v) in s.iter_mut().zip(&inputs[full..]) {
        *x = x.add(v);
    }
    permutation(s)[0]
}

/// Whether a word is a canonical field element (below r).
pub fn canonical(w: &[u8; 32]) -> bool {
    Fe::from_be(w).is_some()
}

/// The note tree's node over two canonical children.
pub fn node(a: &[u8; 32], b: &[u8; 32]) -> [u8; 32] {
    let (a, b) = (Fe::from_be(a).expect("a canonical child"), Fe::from_be(b).expect("a canonical child"));
    hash(&[a, b]).to_be()
}

/// The note tree's empty subtree roots: the empty leaf (zero), then each level's node over two of the level below.
pub fn zeros() -> &'static [[u8; 32]; TREE_DEPTH + 1] {
    static Z: OnceLock<[[u8; 32]; TREE_DEPTH + 1]> = OnceLock::new();
    Z.get_or_init(|| {
        let mut z = [[0u8; 32]; TREE_DEPTH + 1];
        for i in 1..=TREE_DEPTH {
            z[i] = node(&z[i - 1], &z[i - 1]);
        }
        z
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use num_bigint::BigUint;

    fn fe(h: &str) -> Fe {
        Fe::from_be(&hex32(&format!("{h:0>64}").to_lowercase())).unwrap()
    }

    fn big(x: &[u64; 4]) -> BigUint {
        x.iter().rev().fold(BigUint::from(0u8), |a, l| (a << 64u32) | BigUint::from(*l))
    }

    #[test]
    fn montgomery_constants() {
        let p = big(&P);
        assert_eq!(big(&R2), (BigUint::from(1u8) << 512u32) % &p);
        assert_eq!(P[0].wrapping_mul(INV), u64::MAX, "INV is -r^-1 mod 2^64");
        // products agree with plain modular arithmetic
        let (a, b) = (fe("123456789abcdef00fedcba987654321123456789abcdef00fedcba987654321"), fe("2718281828459045235360287471352662497757247093699959574966967627"));
        let want = (BigUint::from_bytes_be(&a.to_be()) * BigUint::from_bytes_be(&b.to_be())) % &p;
        assert_eq!(BigUint::from_bytes_be(&a.mul(&b).to_be()), want);
        let want = (BigUint::from_bytes_be(&a.to_be()) + BigUint::from_bytes_be(&b.to_be())) % &p;
        assert_eq!(BigUint::from_bytes_be(&a.add(&b).to_be()), want);
        // r itself is not canonical, r - 1 is
        let mut r = [0u8; 32];
        r.copy_from_slice(&p.to_bytes_be());
        assert!(!canonical(&r));
        r[31] -= 1;
        assert!(canonical(&r));
    }

    /// Noir's own test vectors for the permutation (`bn254_blackbox_solver`, checked there against HorizenLabs' zkhash).
    #[test]
    fn matches_noir() {
        let cases: [([&str; 4], [&str; 4]); 5] = [
            (["0", "0", "0", "0"], ["18DFB8DC9B82229CFF974EFEFC8DF78B1CE96D9D844236B496785C698BC6732E", "095C230D1D37A246E8D2D5A63B165FE0FADE040D442F61E25F0590E5FB76F839", "0BB9545846E1AFA4FA3C97414A60A20FC4949F537A68CCECA34C5CE71E28AA59", "18A4F34C9C6F99335FF7638B82AEED9018026618358873C982BBDDE265B2ED6D"]),
            (["0", "1", "2", "3"], ["01BD538C2EE014ED5141B29E9AE240BF8DB3FE5B9A38629A9647CF8D76C01737", "239B62E7DB98AA3A2A8F6A0D2FA1709E7A35959AA6C7034814D9DAA90CBAC662", "04CBB44C61D928ED06808456BF758CBF0C18D1E15A7B6DBC8245FA7515D5E3CB", "2E11C5CFF2A22C64D01304B778D78F6998EFF1AB73163A35603F54794C30847A"]),
            (
                ["ffffffffffffffffffffffffffffffff", "ffffffffffffffffffffffffffffffff", "ffffffffffffffffffffffffffffffff", "ffffffffffffffffffffffffffffffff"],
                ["1452D1D69A606FB2F6AFF10FA4C73EA7486AC4BD59B3557B52311EFFB283A261", "2433004A0EDE6798EF76B637F9E2A0EAB454D70B7433A9AB18512D5A980890A9", "05A2ECD90756DD7DBD1840B0F252E490A73594CD103B56F6A3B1ADD8F38449BE", "1D5B91141464C8B36F830F33B7BA06BEA37D309A7A5E63A91100BB23C55168F1"],
            ),
            (
                ["30644E72E131A029B85045B68181585D2833E84879B9709143E1F593F0000000", "30644E72E131A029B85045B68181585D2833E84879B9709143E1F593F0000000", "30644E72E131A029B85045B68181585D2833E84879B9709143E1F593F0000000", "30644E72E131A029B85045B68181585D2833E84879B9709143E1F593F0000000"],
                ["1B18E6CA21A1E9B15D65F0B5861EDE5FF20DB8FA3722531823D0C817D69D945D", "0AFB50EA6867B1CB2D9D1EAC935AF746BC7A780E181A1E6AE9B768C9CBA68878", "0A521A22CA614E65B877D0676652FB60E90A11B462F9846A08E811D95272A9D8", "2369F077784E0AEA99EE3DC6B7B01612AF7F80D7F08B755F9F116E2885EE367F"],
            ),
            (
                ["123456789ABCDEF00FEDCBA987654321123456789ABCDEF00FEDCBA987654321", "2718281828459045235360287471352662497757247093699959574966967627", "1414213562373095048801688724209698078569671875376948073176679737", "0B172182839274F8E5D4C3B2A1908070605040302010FFEEDDCCBBAA99887766"],
                ["1C68B20A2080BCC11A2B6F38A46F8270C3CE1DCD40CF8A16626E1CC936E90D56", "22FDAD6F2E2AED646BE444EFB2AE2EAACD49F0440C846F4882F8B013C01C792C", "1726C0B52C59E7008DBB710A8D3046214257D997A6E7870F46E7DFE5C6729378", "03B4A4B3B3694B4EFAF50186E75062F30D3FF4B73D95CAB554763B7E19DE8BA0"],
            ),
        ];
        for (input, want) in cases {
            assert_eq!(permutation(input.map(fe)), want.map(fe), "{input:?}");
        }
    }

    /// Noir's own digest test for the sponge (`noir_stdlib/src/hash/poseidon2.nr`, `finish_ref_matches_known_digest`).
    #[test]
    fn sponge_matches_noir() {
        let five: Vec<Fe> = (1..=5u128).map(Fe::from_u128).collect();
        assert_eq!(hash(&five), fe("2247be7014a54d17342a7ef677f58d28877780d203860396967f5d0a18d259db"));
        // a node is one permutation of (a, b, 0, 2^65)
        let (a, b) = (Fe::from_u128(7), Fe::from_u128(9));
        assert_eq!(hash(&[a, b]), permutation([a, b, Fe::ZERO, Fe::from_u128(2 << 64)])[0]);
        assert_eq!(zeros()[1], node(&[0u8; 32], &[0u8; 32]));
    }
}
