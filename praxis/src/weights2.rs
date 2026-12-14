//! Praxis's quadratic weights on the template (Section 5.1, before the factored grid): n forms phi_0..phi_{n-1} make
//! one form z(w) = sum_e phi_e(w) T^e with values in F_{q^n}; the weights are the coefficients of
//!   U(w) = z(w) sigma^{n/2-1}(z(w))   (copies (U,k), exponent k, k < n)   and   V(w) = z(w) sigma^{n/2}(z(w))   (copies (V,j), exponent 2j),
//! 3n/2 copies; the key copy is (U,0). The ties ask P(T) = T^n - c0 to divide the tie polynomials of Equation (5):
//!   t1 = W_U(T) z[-T] - W_V(T) z[-T/w],  t2 = W_U(T) z[-wT] - W_U(-wT) z[-T/w],  t3 = W_V(T) z[-wT] - W_U(-wT) z[-T],
//! enforced here as the template enforces tests: copy c gains Theta_c, its share of sum_{a,e} eta_{a,e}^T [t_a]_e.
use crate::ext::Ext;
use crate::system::{dot, unit, System};
use ark_ff::PrimeField;
use rand::Rng;

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Kind { U, V }

#[derive(Clone, Copy, Debug)]
pub struct Copy { pub kind: Kind, pub idx: usize, pub exp: usize }

pub fn copies(n: usize) -> Vec<Copy> {
    let mut v: Vec<Copy> = (0..n).map(|k| Copy { kind: Kind::U, idx: k, exp: k }).collect();
    v.extend((0..n / 2).map(|j| Copy { kind: Kind::V, idx: j, exp: 2 * j }));
    v
}

/// the forms: phi_0 = e_0 and n - 1 random vectors (the MSIS structure of Definition 5.1 is not needed for the algebra)
pub fn forms<F: PrimeField, R: Rng>(rng: &mut R, n1: usize, n: usize) -> Vec<Vec<F>> {
    let mut phi = vec![unit(n1, 0)];
    for _ in 1..n { phi.push((0..n1).map(|_| F::rand(rng)).collect()); }
    phi
}

/// z(w) in F_{q^n}
pub fn z_at<F: PrimeField>(phi: &[Vec<F>], w: &[F]) -> Vec<F> { phi.iter().map(|p| dot(p, w)).collect() }

/// the weights of every copy at w, in the order of `copies`
pub fn weights_at<F: PrimeField>(ext: &Ext<F>, phi: &[Vec<F>], w: &[F]) -> Vec<F> {
    let n = ext.n;
    let z = z_at(phi, w);
    let u = ext.mul(&z, &ext.sigma(&z, n / 2 - 1));
    let v = ext.mul(&z, &ext.sigma(&z, n / 2));
    copies(n).iter().map(|c| match c.kind { Kind::U => u[c.idx], Kind::V => v[2 * c.idx] }).collect()
}

/// the terms copy c contributes to tie a: (coefficient, x) for coef * T^{exp} * z[x T]
fn tie_terms<F: PrimeField>(ext: &Ext<F>, a: usize, c: &Copy) -> Vec<(F, F)> {
    let w = ext.omega;
    let winv = w.inverse().unwrap();
    let mw_k = |k: usize| (-w).pow([k as u64]);                   // (-omega)^k: W_U(-omega T) scales coefficient k
    match (a, c.kind) {
        (1, Kind::U) => vec![(F::one(), -F::one())],
        (1, Kind::V) => vec![(-F::one(), -winv)],
        (2, Kind::U) => vec![(F::one(), -w), (-mw_k(c.exp), -winv)],
        (3, Kind::V) => vec![(F::one(), -w)],
        (3, Kind::U) => vec![(-mw_k(c.exp), -F::one())],
        _ => vec![],
    }
}

/// v[e]: the vector with <eta, W v[e]> the part of [t_a]_e that copy c contributes (reduced modulo T^n - c0)
pub fn tie_vectors<F: PrimeField>(ext: &Ext<F>, phi: &[Vec<F>], a: usize, c: &Copy) -> Vec<Vec<F>> {
    let (n, n1) = (ext.n, phi[0].len());
    let mut v = vec![vec![F::zero(); n1]; n];
    for (coef, x) in tie_terms(ext, a, c) {
        let mut xp = F::one();
        for f in 0..n {
            let mut s = coef * xp;
            let mut e = c.exp + f;
            if e >= n { e -= n; s *= ext.c0; }
            for i in 0..n1 { v[e][i] += s * phi[f][i]; }
            xp *= x;
        }
    }
    v
}

/// the value of tie a's polynomial (as n vectors) on a stack, reduced mod P: zero on every stack of the form (xi_c(v) v v^T)_c
pub fn tie_value<F: PrimeField>(ext: &Ext<F>, phi: &[Vec<F>], a: usize, stack: &[Vec<Vec<F>>]) -> Vec<Vec<F>> {
    let (n, n1) = (ext.n, phi[0].len());
    let mut out = vec![vec![F::zero(); n1]; n];
    for (c, wm) in copies(n).iter().zip(stack) {
        let tv = tie_vectors(ext, phi, a, c);
        for e in 0..n { for i in 0..n1 { out[e][i] += (0..n1).map(|j| wm[i][j] * tv[e][j]).sum::<F>(); } }
    }
    out
}

pub struct Coins<F: PrimeField> {
    pub y: Vec<F>, pub r: Vec<u64>, pub kappa: F, pub alpha: F, pub gamma: Vec<F>,
    pub mu: Vec<Vec<F>>, pub eta: Vec<Vec<Vec<F>>>,     // eta[a-1][e] in F^{N+1}
}

pub fn sample<F: PrimeField, R: Rng>(rng: &mut R, s: &System<F>, g: u64, n: usize) -> Coins<F> {
    let n1 = s.n + 1;
    let nz = |rng: &mut R| loop { let v = F::rand(rng); if !v.is_zero() { break v; } };
    let nc = 3 * n / 2;
    Coins {
        y: (0..n1).map(|_| F::rand(rng)).collect(), r: (0..n1).map(|_| rng.gen_range(2..=g + 1)).collect(),
        kappa: F::rand(rng), alpha: nz(rng), gamma: (0..nc).map(|_| nz(rng)).collect(),
        mu: (0..nc).map(|_| (0..s.constraints.len()).map(|_| F::rand(rng)).collect()).collect(),
        eta: (0..3).map(|_| (0..n).map(|_| (0..n1).map(|_| F::rand(rng)).collect()).collect()).collect(),
    }
}

/// copy c's table: gamma_c 1/2 (y r^T + r y^T) + M_c + Theta_c (+ kappa e0 e0^T in the key copy)
pub fn tables<F: PrimeField>(ext: &Ext<F>, s: &System<F>, phi: &[Vec<F>], c: &Coins<F>) -> Vec<Vec<Vec<F>>> {
    let n1 = s.n + 1;
    let half = F::from(2u64).inverse().unwrap();
    let rf: Vec<F> = c.r.iter().map(|&x| F::from(x)).collect();
    let tests: Vec<Vec<Vec<F>>> = (0..s.constraints.len()).map(|t| s.test_matrix(t)).collect();
    copies(ext.n).iter().enumerate().map(|(k, cp)| {
        let mut t = vec![vec![F::zero(); n1]; n1];
        for i in 0..n1 { for j in 0..n1 { t[i][j] = c.gamma[k] * half * (c.y[i] * rf[j] + rf[i] * c.y[j]); } }
        for (ti, mu) in c.mu[k].iter().enumerate() { for i in 0..n1 { for j in 0..n1 { t[i][j] += *mu * tests[ti][i][j]; } } }
        for a in 1..=3 {
            let tv = tie_vectors(ext, phi, a, cp);
            for e in 0..ext.n {
                let (eta, v) = (&c.eta[a - 1][e], &tv[e]);
                for i in 0..n1 { for j in 0..n1 { t[i][j] += half * (eta[i] * v[j] + v[i] * eta[j]); } }
            }
        }
        if k == 0 { t[0][0] += c.kappa; }
        t
    }).collect()
}
