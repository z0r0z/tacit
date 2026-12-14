//! The extension field F_{q^n} = F_q[T]/(T^n - c0) (Section 5.1), with sigma^j(a)(T) = a(omega^j T), omega = c0^((q-1)/n).
//! Elements are coefficient vectors of length n. Schoolbook products: this layer is a reference, not the fast path.
use ark_ff::PrimeField;

#[derive(Clone, Debug)]
pub struct Ext<F: PrimeField> { pub n: usize, pub c0: F, pub omega: F }

impl<F: PrimeField> Ext<F> {
    pub fn new(n: usize, c0: F) -> Self {
        let qm1 = F::MODULUS_BIT_SIZE; let _ = qm1;
        // omega = c0^((q-1)/n); requires n | q-1
        let mut e = F::MODULUS; let one = <F::BigInt as From<u64>>::from(1u64);
        use ark_ff::BigInteger;
        e.sub_with_borrow(&one);
        let (qd, rem) = div_small(e, n as u64);
        assert_eq!(rem, 0, "n must divide q - 1");
        let omega = c0.pow(qd);
        assert!(omega.pow([n as u64]).is_one());
        // T^n - c0 is irreducible (Lemma B.5 needs a field) iff c0 is no p-th power for each prime p | n and, when 4 | n,
        // c0 is not in -4 F_q^4 (Lang, Algebra VI.9.1); the first also makes omega of order exactly n (no omega^(n/p) = 1)
        let (mut m, mut p) = (n, 2usize);
        while m > 1 {
            if m % p == 0 {
                let (ep, r) = div_small(e, p as u64);
                assert_eq!(r, 0);
                assert!(!c0.pow(ep).is_one(), "c0 is a {p}-th power: T^n - c0 is reducible");
                assert!(!omega.pow([(n / p) as u64]).is_one(), "omega has order n");
                while m % p == 0 { m /= p; }
            }
            p += 1;
        }
        if n % 4 == 0 {
            let (e4, _) = div_small(e, 4);
            let x = -c0 * F::from(4u64).inverse().unwrap();
            assert!(!x.pow(e4).is_one(), "c0 is in -4 F_q^4: T^n - c0 is reducible");
        }
        Ext { n, c0, omega }
    }
    pub fn mul(&self, a: &[F], b: &[F]) -> Vec<F> {
        let n = self.n;
        let mut out = vec![F::zero(); n];
        for i in 0..n { if a[i].is_zero() { continue; } for j in 0..n {
            let p = a[i] * b[j];
            if i + j < n { out[i + j] += p; } else { out[i + j - n] += self.c0 * p; }
        } }
        out
    }
    /// a(x T): coefficient e scaled by x^e
    pub fn subst(&self, a: &[F], x: F) -> Vec<F> { let mut p = F::one(); a.iter().map(|c| { let v = *c * p; p *= x; v }).collect() }
    pub fn sigma(&self, a: &[F], j: usize) -> Vec<F> { self.subst(a, self.omega.pow([j as u64])) }
}

fn div_small<B: ark_ff::BigInteger>(x: B, d: u64) -> ([u64; 8], u64) {
    // long division of a little-endian limb array by a small divisor; returns up to 8 limbs (enough for 512-bit)
    let limbs = x.as_ref();
    let mut out = [0u64; 8];
    let mut rem: u128 = 0;
    for i in (0..limbs.len()).rev() {
        let cur = (rem << 64) | limbs[i] as u128;
        out[i] = (cur / d as u128) as u64;
        rem = cur % d as u128;
    }
    (out, rem as u64)
}
