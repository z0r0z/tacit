//! The rank template (Section 2.2): a symmetric table T = 1/2 (y r^T + r y^T) + M + kappa e0 e0^T under the test
//! mask M = sum_t mu_t C_t, published entry by entry with an alpha-copy; decryption combines it along w w^T and
//! removes the search term with a bounded search for the integer r(w). Quadratic in N; the QAP and pairings of
//! Section 2.3 make it linear. Here it is the reference the later layers are checked against.
use crate::group::Encoding;
use crate::system::{dot, System};
use ark_ff::PrimeField;
use rand::Rng;
use sha2::{Digest, Sha256};

/// The encryptor's secrets. `r` holds the secret integers r_0..r_N, each in {2, ..., g+1}.
#[derive(Clone, Debug)]
pub struct Coins<F: PrimeField> {
    pub y: Vec<F>,
    pub r: Vec<u64>,
    pub kappa: F,
    pub alpha: F,
    pub mu: Vec<F>,
}

impl<F: PrimeField> Coins<F> {
    pub fn sample<R: Rng>(rng: &mut R, s: &System<F>, g: u64) -> Self {
        let n1 = s.n + 1;
        let nz = |rng: &mut R| loop { let v = F::rand(rng); if !v.is_zero() { break v; } };
        Coins {
            y: (0..n1).map(|_| F::rand(rng)).collect(),
            r: (0..n1).map(|_| rng.gen_range(2..=g + 1)).collect(),
            kappa: F::rand(rng),
            alpha: nz(rng),
            mu: (0..s.constraints.len()).map(|_| F::rand(rng)).collect(),
        }
    }
}

#[derive(Clone, Debug)]
pub struct Ciphertext<G> {
    pub n: usize,
    pub g: u64,
    /// [T_ij] and [alpha T_ij] for i <= j, row-major over the upper triangle
    pub t: Vec<G>,
    pub at: Vec<G>,
    pub y: Vec<G>,
    pub ay: Vec<G>,
    pub akappa: G,
    pub masked: [u8; 32],
}

/// the key a message is masked with: H_key([kappa]) (a random oracle in the paper; SHA-256 of the encoding here)
pub fn key_of<F: PrimeField, G: Encoding<F>>(e: &G) -> [u8; 32] {
    let mut h = Sha256::new();
    h.update(b"tacit-praxis/template/key");
    h.update(format!("{:?}", e).as_bytes());
    h.finalize().into()
}

fn tri(n1: usize, i: usize, j: usize) -> usize { i * n1 - i * (i + 1) / 2 + j }   // index of (i, j), i <= j

/// the table T (dense, symmetric)
pub fn table<F: PrimeField>(s: &System<F>, c: &Coins<F>) -> Vec<Vec<F>> {
    let n1 = s.n + 1;
    let half = F::from(2u64).inverse().unwrap();
    let rf: Vec<F> = c.r.iter().map(|&x| F::from(x)).collect();
    let mut t = vec![vec![F::zero(); n1]; n1];
    for i in 0..n1 { for j in 0..n1 { t[i][j] = half * (c.y[i] * rf[j] + rf[i] * c.y[j]); } }
    for (k, mu) in c.mu.iter().enumerate() {
        if mu.is_zero() { continue; }
        let ct = s.test_matrix(k);
        for i in 0..n1 { for j in 0..n1 { t[i][j] += *mu * ct[i][j]; } }
    }
    t[0][0] += c.kappa;
    t
}

pub fn encrypt<F: PrimeField, G: Encoding<F>>(s: &System<F>, g: u64, c: &Coins<F>, msg: [u8; 32]) -> Ciphertext<G> {
    let n1 = s.n + 1;
    let t = table(s, c);
    let mut te = Vec::with_capacity(n1 * (n1 + 1) / 2);
    let mut ate = Vec::with_capacity(te.capacity());
    for i in 0..n1 { for j in i..n1 { te.push(G::enc(t[i][j])); ate.push(G::enc(c.alpha * t[i][j])); } }
    let key = key_of::<F, G>(&G::enc(c.kappa));
    let mut masked = msg;
    for (m, k) in masked.iter_mut().zip(key) { *m ^= k; }
    Ciphertext {
        n: s.n, g, t: te, at: ate,
        y: c.y.iter().map(|&v| G::enc(v)).collect(),
        ay: c.y.iter().map(|&v| G::enc(c.alpha * v)).collect(),
        akappa: G::enc(c.alpha * c.kappa),
        masked,
    }
}

/// what a combination along w w^T gives, before the search: (Lambda, psi, alpha*Lambda, alpha*psi)
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Combined<G> { pub lambda: G, pub psi: G, pub alambda: G, pub apsi: G }

pub fn combine<F: PrimeField, G: Encoding<F>>(ct: &Ciphertext<G>, w: &[bool]) -> Combined<G> {
    let n1 = ct.n + 1;
    let two = F::from(2u64);
    let (mut l, mut al, mut p, mut ap) = (G::zero(), G::zero(), G::zero(), G::zero());
    for i in 0..n1 {
        if !w[i] { continue; }
        p = p.add(ct.y[i]); ap = ap.add(ct.ay[i]);
        for j in i..n1 {
            if !w[j] { continue; }
            let k = tri(n1, i, j);
            if i == j { l = l.add(ct.t[k]); al = al.add(ct.at[k]); }
            else { l = l.add(ct.t[k].mul(two)); al = al.add(ct.at[k].mul(two)); }
        }
    }
    Combined { lambda: l, psi: p, alambda: al, apsi: ap }
}

/// the centre the search starts from: floor((wt(w) + 1)(g + 3) / 2), the mean of r(w) rounded down (w_0 = 1 counts)
pub fn centre(w: &[bool], g: u64) -> i64 {
    let wt = w.iter().skip(1).filter(|&&b| b).count() as i64;
    ((wt + 1) * (g as i64 + 3)) / 2
}

/// Decrypt with an assignment w (w[0] must be true). Returns the message and the integer the search found, or None
/// when no integer within (N+1)(g+1) of the centre removes the search term (a w that is not a witness, but for a chance hit).
pub fn decrypt<F: PrimeField, G: Encoding<F>>(ct: &Ciphertext<G>, w: &[bool]) -> Option<([u8; 32], i64)> {
    assert!(w.len() == ct.n + 1 && w[0], "an assignment has N+1 entries and w_0 = 1");
    let cm = combine::<F, G>(ct, w);
    let target = cm.alambda.sub(ct.akappa);                     // r(w) * [alpha psi] when w passes
    let c = centre(w, ct.g);
    let bound = (ct.n as i64 + 1) * (ct.g as i64 + 1);
    let at = |x: i64| -> G { if x >= 0 { cm.apsi.mul(F::from(x as u64)) } else { cm.apsi.mul(-F::from((-x) as u64)) } };
    // outward from the centre: c, c+1, c-1, c+2, ... (a linear scan; the real search is baby-step giant-step)
    for d in 0..=bound {
        for x in if d == 0 { vec![c] } else { vec![c + d, c - d] } {
            if at(x) == target {
                let rf = if x >= 0 { F::from(x as u64) } else { -F::from((-x) as u64) };
                let k = cm.lambda.sub(cm.psi.mul(rf));
                let key = key_of::<F, G>(&k);
                let mut m = ct.masked;
                for (b, kb) in m.iter_mut().zip(key) { *b ^= kb; }
                return Some((m, x));
            }
        }
    }
    None
}

/// r(w) = sum of r_i with w_i = 1 (for tests)
pub fn r_of<F: PrimeField>(c: &Coins<F>, w: &[bool]) -> u64 { c.r.iter().zip(w).filter(|(_, &b)| b).map(|(r, _)| *r).sum() }
/// y(w) (for tests)
pub fn y_of<F: PrimeField>(c: &Coins<F>, w: &[bool]) -> F { let wf: Vec<F> = w.iter().map(|&b| if b { F::one() } else { F::zero() }).collect(); dot(&c.y, &wf) }
