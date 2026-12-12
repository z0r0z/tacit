//! The encoding [v] of a field element. The template needs only a group of prime order q in which the
//! encoding is linear; `Mock` stores the exponent itself, which is the right tool for testing the algebra
//! (every identity of the scheme is an identity of exponents) and is, of course, not hiding.
use ark_ff::PrimeField;

pub trait Encoding<F: PrimeField>: Copy + PartialEq + core::fmt::Debug {
    fn enc(v: F) -> Self;
    fn zero() -> Self;
    fn add(self, o: Self) -> Self;
    fn sub(self, o: Self) -> Self;
    fn mul(self, k: F) -> Self;
    /// a canonical byte string (for search tables and the key oracle)
    fn bytes(&self) -> Vec<u8>;
    /// [v_0], [v_1], ... (a group overrides this with a shared fixed-base table)
    fn enc_many(v: &[F]) -> Vec<Self> { v.iter().map(|x| Self::enc(*x)).collect() }
    /// a 64-bit fingerprint of the sign class {V, -V} (the search's "name"); a group overrides this with something cheaper
    fn class_fp(&self) -> u64 {
        use std::hash::{Hash, Hasher};
        let (x, y) = (self.bytes(), Self::zero().sub(*self).bytes());
        let mut h = std::collections::hash_map::DefaultHasher::new();
        (if x <= y { x } else { y }).hash(&mut h);
        h.finish()
    }
    /// sum_i k_i [b_i] (a group overrides this with a multi-scalar multiplication)
    fn msm(bases: &[Self], k: &[F]) -> Self {
        assert_eq!(bases.len(), k.len());
        bases.iter().zip(k).fold(Self::zero(), |a, (b, c)| if c.is_zero() { a } else { a.add(b.mul(*c)) })
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub struct Mock<F: PrimeField>(pub F);

impl<F: PrimeField> Encoding<F> for Mock<F> {
    fn enc(v: F) -> Self { Mock(v) }
    fn zero() -> Self { Mock(F::zero()) }
    fn add(self, o: Self) -> Self { Mock(self.0 + o.0) }
    fn sub(self, o: Self) -> Self { Mock(self.0 - o.0) }
    fn mul(self, k: F) -> Self { Mock(self.0 * k) }
    fn bytes(&self) -> Vec<u8> { let mut v = vec![]; ark_serialize::CanonicalSerialize::serialize_compressed(&self.0, &mut v).unwrap(); v }
}
