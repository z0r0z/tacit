//! The forms of a matrix (Definition 5.1): M is a k x (l+1) matrix over R_q = F_q[Y]/(Y^{d_R} + 1), expanded from a seed
//! (H_seed, Section 5.2); with w_1..w_N packed d_R at a time as ring elements w^_j, the forms are phi_0(w) = w_0,
//! phi_e = 0 for 0 < e < d_R, and phi_{i d_R + s}(w) = the coefficient of Y^s in M_{i,0} w_0 + sum_j M_{i,j} w^_j, for i in [k].
//! So n = (k+1) d_R forms; a vector v with v_0 = 0 is in the kernel of all of them exactly when columns 1..l of M map
//! (v^_1, ..., v^_l) to zero: an MSIS instance, which is where Module-SIS enters.
use ark_ff::PrimeField;
use sha2::{Digest, Sha256};

/// H_seed(seed, i, j): one ring element, d_R coefficients, each from 64 bytes of SHA-256 output reduced mod q
pub fn h_seed<F: PrimeField>(seed: &[u8], i: usize, j: usize, d_r: usize) -> Vec<F> {
    (0..d_r).map(|s| {
        let mut bytes = Vec::with_capacity(64);
        for half in 0..2u8 {
            let mut h = Sha256::new();
            h.update(b"tacit-praxis/H_seed"); h.update(seed);
            h.update((i as u64).to_le_bytes()); h.update((j as u64).to_le_bytes()); h.update((s as u64).to_le_bytes()); h.update([half]);
            bytes.extend_from_slice(&h.finalize());
        }
        F::from_le_bytes_mod_order(&bytes)
    }).collect()
}

/// the matrix M (rows 1..k, columns 0..l), l = ceil(N / d_R)
pub fn matrix<F: PrimeField>(seed: &[u8], n_unknowns: usize, k: usize, d_r: usize) -> Vec<Vec<Vec<F>>> {
    let l = n_unknowns.div_ceil(d_r);
    // hashing only, so each row is split across the cores
    let threads = std::thread::available_parallelism().map_or(1, |t| t.get());
    let per = (l + 1).div_ceil(threads).max(1);
    (0..k).map(|i| std::thread::scope(|s| {
        let parts: Vec<_> = (0..=l).step_by(per)
            .map(|lo| s.spawn(move || (lo..(lo + per).min(l + 1)).map(|j| h_seed(seed, i, j, d_r)).collect::<Vec<Vec<F>>>()))
            .collect();
        parts.into_iter().flat_map(|p| p.join().unwrap()).collect()
    })).collect()
}

/// Forms(M): the coefficient vectors of phi_0..phi_{n-1} over F^{N+1}
pub fn forms_of<F: PrimeField>(m: &[Vec<Vec<F>>], n_unknowns: usize, d_r: usize) -> Vec<Vec<F>> {
    let k = m.len();
    let n1 = n_unknowns + 1;
    let mut out = vec![vec![F::zero(); n1]; (k + 1) * d_r];
    out[0][0] = F::one();
    for i in 0..k {
        for s in 0..d_r {
            let row = &mut out[(i + 1) * d_r + s];
            row[0] = m[i][0][s];                                     // M_{i,0} w_0
            for c in 1..n1 {                                         // w_c sits in w^_j at Y^t, j = (c-1)/d_R + 1, t = (c-1) % d_R
                let (j, t) = ((c - 1) / d_r + 1, (c - 1) % d_r);
                // coefficient of Y^s in M_{i,j} Y^t, modulo Y^{d_R} + 1
                row[c] = if s >= t { m[i][j][s - t] } else { -m[i][j][s + d_r - t] };
            }
        }
    }
    out
}

pub fn forms_from_seed<F: PrimeField>(seed: &[u8], n_unknowns: usize, k: usize, d_r: usize) -> Vec<Vec<F>> {
    forms_of(&matrix(seed, n_unknowns, k, d_r), n_unknowns, d_r)
}

/// the product of two ring elements modulo Y^{d_R} + 1 (for tests)
pub fn ring_mul<F: PrimeField>(a: &[F], b: &[F]) -> Vec<F> {
    let d = a.len();
    let mut o = vec![F::zero(); d];
    for i in 0..d { for j in 0..d { let p = a[i] * b[j]; if i + j < d { o[i + j] += p; } else { o[i + j - d] -= p; } } }
    o
}

/// The n forms phi_0..phi_{n-1} over F^{N+1}, as the scheme uses them: their values at an assignment (z(w)), and the vector
/// sum_e phi_e x^e (Enc's z[x]). A dense list of rows is one representation; `RingForms` keeps only the seeded matrix.
pub trait Forms<F: PrimeField> {
    fn n(&self) -> usize;
    fn n1(&self) -> usize;
    /// (phi_0(w), ..., phi_{n-1}(w))
    fn apply(&self, w: &[F]) -> Vec<F>;
    /// sum_e x^e phi_e, a vector of F^{N+1}
    fn subst(&self, x: F) -> Vec<F>;
}

impl<F: PrimeField> Forms<F> for Vec<Vec<F>> {
    fn n(&self) -> usize { self.len() }
    fn n1(&self) -> usize { self[0].len() }
    fn apply(&self, w: &[F]) -> Vec<F> { self.iter().map(|p| p.iter().zip(w).map(|(a, b)| *a * b).sum()).collect() }
    fn subst(&self, x: F) -> Vec<F> {
        let mut out = vec![F::zero(); self.n1()]; let mut p = F::one();
        for f in self { for (o, v) in out.iter_mut().zip(f) { *o += p * v; } p *= x; }
        out
    }
}

/// Forms(M) of Definition 5.1 without expanding them: k (l+1) d_R field elements instead of (k+1) d_R (N+1). At Table 4
/// that is about 0.9 GB against about 58 GB.
pub struct RingForms<F: PrimeField> { pub m: Vec<Vec<Vec<F>>>, pub n_unknowns: usize, pub d_r: usize }

impl<F: PrimeField> RingForms<F> {
    pub fn from_seed(seed: &[u8], n_unknowns: usize, k: usize, d_r: usize) -> Self { RingForms { m: matrix(seed, n_unknowns, k, d_r), n_unknowns, d_r } }
}

impl<F: PrimeField> Forms<F> for RingForms<F> {
    fn n(&self) -> usize { (self.m.len() + 1) * self.d_r }
    fn n1(&self) -> usize { self.n_unknowns + 1 }
    fn apply(&self, w: &[F]) -> Vec<F> {
        let (d, l) = (self.d_r, self.n_unknowns.div_ceil(self.d_r));
        let mut z = vec![F::zero(); self.n()];
        z[0] = w[0];
        for (i, row) in self.m.iter().enumerate() {
            let mut acc: Vec<F> = row[0].iter().map(|x| *x * w[0]).collect();
            for j in 1..=l {
                for t in 0..d {                                         // + M_{i,j} * w_c Y^t, c = (j-1) d + t + 1
                    let c = (j - 1) * d + t + 1;
                    if c > self.n_unknowns || w[c].is_zero() { continue; }
                    let wc = w[c];
                    let one = wc.is_one();
                    for (u, mu) in row[j].iter().enumerate() {
                        let v = if one { *mu } else { *mu * wc };
                        if u + t < d { acc[u + t] += v } else { acc[u + t - d] -= v }
                    }
                }
            }
            z[(i + 1) * d..(i + 2) * d].copy_from_slice(&acc);
        }
        z
    }
    fn subst(&self, x: F) -> Vec<F> {
        let (d, l, n1) = (self.d_r, self.n_unknowns.div_ceil(self.d_r), self.n1());
        let mut out = vec![F::zero(); n1];
        out[0] = F::one();                                             // phi_0 = e_0
        if x.is_zero() { return out; }
        let xp: Vec<F> = (0..=d).map(|e| x.pow([e as u64])).collect();
        let xinv_d = xp[d].inverse().unwrap();
        let mut big = xp[d];                                           // X_i = x^{(i+1) d}
        for row in &self.m {
            for s in 0..d { out[0] += big * xp[s] * row[0][s]; }
            for j in 1..=l {
                // prefix sums P(r) = sum_{u<r} x^u M_{i,j}[u]
                let mut pre = vec![F::zero(); d + 1];
                for u in 0..d { pre[u + 1] = pre[u] + xp[u] * row[j][u]; }
                for t in 0..d {
                    let c = (j - 1) * d + t + 1;
                    if c >= n1 { break; }
                    // sum_s x^s coef(s, t) = x^t P(d - t) - x^{t - d} (P(d) - P(d - t))
                    out[c] += big * xp[t] * (pre[d - t] - xinv_d * (pre[d] - pre[d - t]));
                }
            }
            big *= xp[d];
        }
        out
    }
}
