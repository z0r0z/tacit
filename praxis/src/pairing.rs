//! A bilinear group for the factored scheme: encodings in G1, G2 and GT and a pairing. `MockPairing` keeps
//! exponents (e(a, b) = ab) for algebra tests; `Bls12` is the real thing.
use crate::group::{Encoding, Mock};
use ark_ec::{pairing::{Pairing, PairingOutput}, scalar_mul::{variable_base::VariableBaseMSM, ScalarMul}, CurveGroup, PrimeGroup};
use ark_ff::{PrimeField, Zero};

pub trait Bilinear<F: PrimeField> {
    type G1: Encoding<F> + Send + Sync;
    type G2: Encoding<F> + Send + Sync;
    type GT: Encoding<F> + Send + Sync;
    fn pair(a: Self::G1, b: Self::G2) -> Self::GT;
    /// sum_i e(a_i, b_i) (a group overrides this with one shared final exponentiation)
    fn multi_pair(a: &[Self::G1], b: &[Self::G2]) -> Self::GT {
        assert_eq!(a.len(), b.len());
        a.iter().zip(b).fold(Self::GT::zero(), |t, (x, y)| t.add(Self::pair(*x, *y)))
    }
}

pub struct MockPairing;
impl<F: PrimeField> Bilinear<F> for MockPairing {
    type G1 = Mock<F>; type G2 = Mock<F>; type GT = Mock<F>;
    fn pair(a: Mock<F>, b: Mock<F>) -> Mock<F> { Mock(a.0 * b.0) }
}

// ── BLS12-381 ──
fn ser<T: ark_serialize::CanonicalSerialize>(t: &T) -> Vec<u8> { let mut v = vec![]; t.serialize_compressed(&mut v).unwrap(); v }
type Fr = ark_bls12_381::Fr;
#[derive(Clone, Copy, PartialEq, Eq, Debug)] pub struct G1(pub ark_bls12_381::G1Projective);
#[derive(Clone, Copy, PartialEq, Eq, Debug)] pub struct G2(pub ark_bls12_381::G2Projective);
#[derive(Clone, Copy, PartialEq, Eq, Debug)] pub struct GT(pub PairingOutput<ark_bls12_381::Bls12_381>);

impl Encoding<Fr> for G1 {
    fn enc(v: Fr) -> Self { G1(ark_bls12_381::G1Projective::generator() * v) }
    fn zero() -> Self { G1(ark_bls12_381::G1Projective::default()) }
    fn add(self, o: Self) -> Self { G1(self.0 + o.0) }
    fn sub(self, o: Self) -> Self { G1(self.0 - o.0) }
    fn mul(self, k: Fr) -> Self { G1(self.0 * k) }
    fn bytes(&self) -> Vec<u8> { ser(&ark_ec::CurveGroup::into_affine(self.0)) }
    fn enc_many(v: &[Fr]) -> Vec<Self> { ark_bls12_381::G1Projective::generator().batch_mul(v).into_iter().map(|a| G1(a.into())).collect() }
    fn msm(b: &[Self], k: &[Fr]) -> Self {
        let aff = ark_bls12_381::G1Projective::normalize_batch(&b.iter().map(|x| x.0).collect::<Vec<_>>());
        G1(ark_bls12_381::G1Projective::msm(&aff, k).expect("msm lengths"))
    }
}
impl Encoding<Fr> for G2 {
    fn enc(v: Fr) -> Self { G2(ark_bls12_381::G2Projective::generator() * v) }
    fn zero() -> Self { G2(ark_bls12_381::G2Projective::default()) }
    fn add(self, o: Self) -> Self { G2(self.0 + o.0) }
    fn sub(self, o: Self) -> Self { G2(self.0 - o.0) }
    fn mul(self, k: Fr) -> Self { G2(self.0 * k) }
    fn bytes(&self) -> Vec<u8> { ser(&ark_ec::CurveGroup::into_affine(self.0)) }
    fn enc_many(v: &[Fr]) -> Vec<Self> { ark_bls12_381::G2Projective::generator().batch_mul(v).into_iter().map(|a| G2(a.into())).collect() }
    fn msm(b: &[Self], k: &[Fr]) -> Self {
        let aff = ark_bls12_381::G2Projective::normalize_batch(&b.iter().map(|x| x.0).collect::<Vec<_>>());
        G2(ark_bls12_381::G2Projective::msm(&aff, k).expect("msm lengths"))
    }
}
impl Encoding<Fr> for GT {
    fn enc(v: Fr) -> Self { GT(PairingOutput::<ark_bls12_381::Bls12_381>::generator() * v) }
    fn zero() -> Self { GT(PairingOutput::<ark_bls12_381::Bls12_381>::default()) }
    fn add(self, o: Self) -> Self { GT(self.0 + o.0) }
    fn sub(self, o: Self) -> Self { GT(self.0 - o.0) }
    fn mul(self, k: Fr) -> Self { GT(self.0 * k) }
    fn bytes(&self) -> Vec<u8> { ser(&self.0 .0) }
    /// GT lies in the cyclotomic subgroup, where -V (the inverse) is the conjugate c0 - c1 w: c0 is the same for both signs,
    /// so two limbs of c0 (Montgomery form, the same for every element) fingerprint the class with no inversion
    fn class_fp(&self) -> u64 {
        let c = &self.0 .0.c0;
        c.c0.c0.0 .0[0] ^ c.c1.c0.0 .0[0].rotate_left(29) ^ c.c2.c1.0 .0[1].rotate_left(43)
    }
    fn msm(b: &[Self], k: &[Fr]) -> Self {
        GT(PairingOutput::<ark_bls12_381::Bls12_381>::msm(&b.iter().map(|x| x.0).collect::<Vec<_>>(), k).expect("msm lengths"))
    }
}
pub struct Bls12;
impl Bilinear<Fr> for Bls12 {
    type G1 = G1; type G2 = G2; type GT = GT;
    fn pair(a: G1, b: G2) -> GT { GT(ark_bls12_381::Bls12_381::pairing(a.0, b.0)) }
    fn multi_pair(a: &[G1], b: &[G2]) -> GT {
        let (pa, pb): (Vec<_>, Vec<_>) = a.iter().zip(b).filter(|(x, y)| !x.0.is_zero() && !y.0.is_zero()).map(|(x, y)| (x.0, y.0)).unzip();
        GT(ark_bls12_381::Bls12_381::multi_pairing(pa, pb))
    }
}
