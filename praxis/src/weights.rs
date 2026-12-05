//! Weights and ties on the template (Section 2.4, the warm-up): n copies of the table, copy c weighted by a public
//! linear form phi_c (phi_0 = e_0, the key copy), each with its own hidden scalar gamma_c and test mask; the copies are
//! tied by antisymmetric coins: copy c gains Theta_c = 1/2 sum_{c' != c} (eta_{cc'} phi_{c'}^T + phi_{c'} eta_{cc'}^T)
//! with eta_{c'c} = -eta_{cc'}, so the sum over copies of <Theta_c, W_c> is sum_{c<c'} eta_{cc'}^T (W_c phi_{c'} - W_{c'} phi_c):
//! zero on every stack that satisfies the ties (the honest stack of any vector among them), a uniform mask otherwise.
//! The honest decryptor combines copy c along phi_c(w) w w^T and gets xi_key(w) kappa + psi r(w), with
//! psi = y(w) sum_c gamma_c phi_c(w). Quadratic in N, like the template; it is the reference for the factored grid.
use crate::group::Encoding;
use crate::system::{dot, unit, System};
use crate::template::centre;
use ark_ff::PrimeField;
use rand::Rng;
use sha2::{Digest, Sha256};

pub struct Coins<F: PrimeField> {
    pub y: Vec<F>, pub r: Vec<u64>, pub kappa: F, pub alpha: F,
    pub phi: Vec<Vec<F>>,          // the public forms (phi_0 = e_0)
    pub gamma: Vec<F>,             // a hidden scalar per copy
    pub mu: Vec<Vec<F>>,           // per copy, a coefficient per test
    pub eta: Vec<Vec<Vec<F>>>,     // eta[c][c'] in F^{N+1}, antisymmetric
}

impl<F: PrimeField> Coins<F> {
    pub fn sample<R: Rng>(rng: &mut R, s: &System<F>, g: u64, n: usize) -> Self {
        let n1 = s.n + 1;
        let nz = |rng: &mut R| loop { let v = F::rand(rng); if !v.is_zero() { break v; } };
        let mut phi = vec![unit(n1, 0)];
        for _ in 1..n { phi.push((0..n1).map(|_| F::rand(rng)).collect()); }
        let mut eta = vec![vec![vec![F::zero(); n1]; n]; n];
        for c in 0..n { for c2 in c + 1..n {
            let v: Vec<F> = (0..n1).map(|_| F::rand(rng)).collect();
            eta[c2][c] = v.iter().map(|x| -*x).collect();
            eta[c][c2] = v;
        } }
        Coins {
            y: (0..n1).map(|_| F::rand(rng)).collect(), r: (0..n1).map(|_| rng.gen_range(2..=g + 1)).collect(),
            kappa: F::rand(rng), alpha: nz(rng), phi, gamma: (0..n).map(|_| nz(rng)).collect(),
            mu: (0..n).map(|_| (0..s.constraints.len()).map(|_| F::rand(rng)).collect()).collect(), eta,
        }
    }
    pub fn n(&self) -> usize { self.gamma.len() }
}

/// copy c's table: gamma_c 1/2 (y r^T + r y^T) + M_c + Theta_c (+ kappa e0 e0^T in the key copy)
pub fn copy_table<F: PrimeField>(s: &System<F>, c: &Coins<F>, k: usize) -> Vec<Vec<F>> {
    let n1 = s.n + 1;
    let half = F::from(2u64).inverse().unwrap();
    let rf: Vec<F> = c.r.iter().map(|&x| F::from(x)).collect();
    let mut t = vec![vec![F::zero(); n1]; n1];
    for i in 0..n1 { for j in 0..n1 { t[i][j] = c.gamma[k] * half * (c.y[i] * rf[j] + rf[i] * c.y[j]); } }
    for (tt, mu) in c.mu[k].iter().enumerate() {
        let ct = s.test_matrix(tt);
        for i in 0..n1 { for j in 0..n1 { t[i][j] += *mu * ct[i][j]; } }
    }
    for k2 in 0..c.n() {
        if k2 == k { continue; }
        let (e, p) = (&c.eta[k][k2], &c.phi[k2]);
        for i in 0..n1 { for j in 0..n1 { t[i][j] += half * (e[i] * p[j] + p[i] * e[j]); } }
    }
    if k == 0 { t[0][0] += c.kappa; }
    t
}

pub struct Ciphertext<G> {
    pub n: usize, pub g: u64,
    pub t: Vec<Vec<G>>, pub at: Vec<Vec<G>>,      // per copy, the upper triangle, and alpha-copies
    pub gy: Vec<Vec<G>>, pub agy: Vec<Vec<G>>,    // per copy, [gamma_c y_i] and alpha-copies
    pub phi: Vec<Vec<ark_std::vec::Vec<u8>>>,     // unused placeholder for a serialized form list (kept public in `forms`)
    pub akappa: G, pub masked: [u8; 32],
}

fn tri(n1: usize, i: usize, j: usize) -> usize { i * n1 - i * (i + 1) / 2 + j }

pub fn key_of<T: core::fmt::Debug>(e: &T) -> [u8; 32] {
    let mut h = Sha256::new(); h.update(b"tacit-praxis/weights/key"); h.update(format!("{:?}", e).as_bytes()); h.finalize().into()
}

pub fn encrypt<F: PrimeField, G: Encoding<F>>(s: &System<F>, g: u64, c: &Coins<F>, msg: [u8; 32]) -> Ciphertext<G> {
    let tables: Vec<Vec<Vec<F>>> = (0..c.n()).map(|k| copy_table(s, c, k)).collect();
    encrypt_tables(s.n, g, &tables, &c.y, &c.gamma, c.alpha, c.kappa, msg)
}

/// publish one table per copy (each already holding its masks, and the key in the key copy), with [gamma_c y_i]
pub fn encrypt_tables<F: PrimeField, G: Encoding<F>>(n: usize, g: u64, tables: &[Vec<Vec<F>>], y: &[F], gamma: &[F], alpha: F, kappa: F, msg: [u8; 32]) -> Ciphertext<G> {
    let n1 = n + 1;
    let (mut t, mut at, mut gy, mut agy) = (vec![], vec![], vec![], vec![]);
    for (k, tb) in tables.iter().enumerate() {
        let (mut a, mut b) = (vec![], vec![]);
        for i in 0..n1 { for j in i..n1 { a.push(G::enc(tb[i][j])); b.push(G::enc(alpha * tb[i][j])); } }
        t.push(a); at.push(b);
        gy.push(y.iter().map(|v| G::enc(gamma[k] * v)).collect());
        agy.push(y.iter().map(|v| G::enc(alpha * gamma[k] * v)).collect());
    }
    let key = key_of(&G::enc(kappa));
    let mut masked = msg; for (m, kk) in masked.iter_mut().zip(key) { *m ^= kk; }
    Ciphertext { n, g, t, at, gy, agy, phi: vec![], akappa: G::enc(alpha * kappa), masked }
}

/// Combine every copy c along xi_c W_c-style weights given as a stack (one symmetric matrix per copy); returns
/// (sum_c <T_c, W_c>, sum_c <alpha T_c, W_c>) as encodings. The honest stack is W_c = phi_c(w) w w^T.
pub fn combine_stack<F: PrimeField, G: Encoding<F>>(ct: &Ciphertext<G>, stack: &[Vec<Vec<F>>]) -> (G, G) {
    let n1 = ct.n + 1;
    let two = F::from(2u64);
    let (mut l, mut al) = (G::zero(), G::zero());
    for (k, w) in stack.iter().enumerate() {
        for i in 0..n1 { for j in i..n1 {
            let coef = if i == j { w[i][i] } else { w[i][j] + w[j][i] };     // symmetric combination of the published triangle
            if coef.is_zero() { continue; }
            let idx = tri(n1, i, j);
            l = l.add(ct.t[k][idx].mul(coef)); al = al.add(ct.at[k][idx].mul(coef));
        } }
        let _ = two;
    }
    (l, al)
}

pub fn honest_stack<F: PrimeField>(phi: &[Vec<F>], w: &[bool]) -> Vec<Vec<Vec<F>>> {
    let wf: Vec<F> = w.iter().map(|&b| if b { F::one() } else { F::zero() }).collect();
    phi.iter().map(|p| {
        let xi = dot(p, &wf);
        wf.iter().map(|a| wf.iter().map(|b| xi * a * b).collect()).collect()
    }).collect()
}

pub fn decrypt<F: PrimeField, G: Encoding<F>>(ct: &Ciphertext<G>, phi: &[Vec<F>], w: &[bool]) -> Option<([u8; 32], i64)> {
    let wf: Vec<F> = w.iter().map(|&b| if b { F::one() } else { F::zero() }).collect();
    let xis: Vec<F> = phi.iter().map(|p| dot(p, &wf)).collect();
    decrypt_xi(ct, &xis, w)
}

/// the stack xi_c w w^T for given weights at w
pub fn stack_of<F: PrimeField>(xis: &[F], w: &[bool]) -> Vec<Vec<Vec<F>>> {
    let wf: Vec<F> = w.iter().map(|&b| if b { F::one() } else { F::zero() }).collect();
    xis.iter().map(|xi| wf.iter().map(|a| wf.iter().map(|b| *xi * a * b).collect()).collect()).collect()
}

/// decrypt with the copies' weights at w given (the key copy is copy 0)
pub fn decrypt_xi<F: PrimeField, G: Encoding<F>>(ct: &Ciphertext<G>, xis: &[F], w: &[bool]) -> Option<([u8; 32], i64)> {
    let wf: Vec<F> = w.iter().map(|&b| if b { F::one() } else { F::zero() }).collect();
    let (lambda, alambda) = combine_stack::<F, G>(ct, &stack_of(xis, w));
    // psi = y(w) sum_c gamma_c xi_c(w): its encoding from the published [gamma_c y_i]
    let (mut psi, mut apsi) = (G::zero(), G::zero());
    for k in 0..xis.len() { for i in 0..wf.len() { if w[i] { psi = psi.add(ct.gy[k][i].mul(xis[k])); apsi = apsi.add(ct.agy[k][i].mul(xis[k])); } } }
    let xkey = xis[0];
    if xkey.is_zero() { return None; }
    let target = alambda.sub(ct.akappa.mul(xkey));
    let c = centre(w, ct.g);
    let bound = (ct.n as i64 + 1) * (ct.g as i64 + 1);
    let fx = |x: i64| if x >= 0 { F::from(x as u64) } else { -F::from((-x) as u64) };
    let start = apsi.mul(fx(c));
    let (mut up, mut down) = (start, start);
    for d in 0..=bound {
        if d > 0 { up = up.add(apsi); down = down.sub(apsi); }
        for (x, v) in [(c + d, up), (c - d, down)] {
            if v == target {
                let kk = lambda.sub(psi.mul(fx(x))).mul(xkey.inverse().unwrap());
                let key = key_of(&kk);
                let mut m = ct.masked; for (b, k2) in m.iter_mut().zip(key) { *b ^= k2; }
                return Some((m, x));
            }
            if d == 0 { break; }
        }
    }
    None
}
