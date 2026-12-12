//! Quasi-linear polynomial arithmetic over BN254's scalar field (or any FFT field): products by FFT, division by a
//! Newton inverse of the reversed divisor, and a subproduct tree for evaluation at and interpolation through
//! arbitrary points, O(D log^2 D) for D points. Full parameters put D near 3.9M, where the quadratic helpers of
//! `poly` would take days; these take seconds to minutes. Each routine is checked against the naive one in tests.
use ark_ff::{batch_inversion, FftField, Field, Zero};
use ark_poly::{univariate::DensePolynomial, DenseUVPolynomial};

pub type Poly<F> = DensePolynomial<F>;

const NAIVE: usize = 48;

fn trim<F: Field>(mut v: Vec<F>) -> Poly<F> { while v.last().map_or(false, |c| c.is_zero()) { v.pop(); } Poly { coeffs: v } }

/// a b (schoolbook below a small size, FFT above)
pub fn mul<F: FftField>(a: &Poly<F>, b: &Poly<F>) -> Poly<F> {
    if a.coeffs.is_empty() || b.coeffs.is_empty() { return Poly::zero(); }
    if a.coeffs.len().min(b.coeffs.len()) < NAIVE { return a.naive_mul(b); }
    a * b
}

/// a mod X^k
fn low<F: Field>(a: &Poly<F>, k: usize) -> Poly<F> { trim(a.coeffs.iter().take(k).copied().collect()) }

/// the inverse of f modulo X^k (f(0) != 0), by Newton: g <- g (2 - f g) mod X^{2i}
pub fn inv_mod_xk<F: FftField>(f: &Poly<F>, k: usize) -> Poly<F> {
    let c0 = f.coeffs[0].inverse().expect("f(0) != 0");
    let mut g = Poly::from_coefficients_vec(vec![c0]);
    let mut i = 1;
    while i < k {
        i = (2 * i).min(k);
        let fg = low(&mul(&low(f, i), &g), i);
        let mut two_minus = fg.coeffs.iter().map(|c| -*c).collect::<Vec<_>>();
        if two_minus.is_empty() { two_minus.push(F::zero()); }
        two_minus[0] += F::from(2u64);
        g = low(&mul(&g, &trim(two_minus)), i);
    }
    g
}

fn rev<F: Field>(a: &Poly<F>, len: usize) -> Poly<F> {
    let mut v = vec![F::zero(); len];
    for (i, c) in a.coeffs.iter().enumerate().take(len) { v[len - 1 - i] = *c; }
    trim(v)
}

/// (q, r) with a = q b + r, deg r < deg b
pub fn divmod<F: FftField>(a: &Poly<F>, b: &Poly<F>) -> (Poly<F>, Poly<F>) {
    let (la, lb) = (a.coeffs.len(), b.coeffs.len());
    assert!(lb > 0, "division by zero");
    if la < lb { return (Poly::zero(), a.clone()); }
    if lb < NAIVE || la - lb < NAIVE {
        let mut r = a.coeffs.clone();
        let lead = b.coeffs[lb - 1].inverse().unwrap();
        let mut q = vec![F::zero(); la - lb + 1];
        for k in (0..=la - lb).rev() {
            let t = r[k + lb - 1] * lead;
            q[k] = t;
            if !t.is_zero() { for (j, bj) in b.coeffs.iter().enumerate() { r[k + j] -= t * bj; } }
        }
        r.truncate(lb - 1);
        return (trim(q), trim(r));
    }
    let m = la - lb + 1;
    let qr = low(&mul(&rev(a, la), &inv_mod_xk(&rev(b, lb), m)), m);
    let q = rev(&qr, m);
    let r = a - &mul(&q, b);
    (q, trim(r.coeffs))
}

/// a / b when b divides a exactly, else None
pub fn exact_div<F: FftField>(a: &Poly<F>, b: &Poly<F>) -> Option<Poly<F>> {
    let (q, r) = divmod(a, b);
    if r.coeffs.iter().all(|c| c.is_zero()) { Some(q) } else { None }
}

fn horner<F: Field>(c: &[F], x: F) -> F { c.iter().rev().fold(F::zero(), |acc, k| acc * x + k) }

/// The subproduct tree of a point set: level 0 holds X - p_i, each level above the products of pairs.
pub struct Tree<F: FftField> { pub pts: Vec<F>, levels: Vec<Vec<Poly<F>>>, winv: Vec<F> }

impl<F: FftField> Tree<F> {
    pub fn new(pts: &[F]) -> Self {
        let mut t = Self::with_weights(pts, vec![]);
        let mut w = t.eval(&derivative(t.root()));               // the barycentric weights 1 / Z'(p), once
        batch_inversion(&mut w);
        t.winv = w;
        t
    }
    /// the tree of points whose weights 1 / Z'(p) are known (so nothing has to be evaluated)
    pub fn with_weights(pts: &[F], winv: Vec<F>) -> Self {
        assert!(!pts.is_empty());
        let mut levels = vec![pts.iter().map(|p| Poly::from_coefficients_vec(vec![-*p, F::one()])).collect::<Vec<_>>()];
        while levels.last().unwrap().len() > 1 {
            let prev = levels.last().unwrap();
            let next = prev.chunks(2).map(|c| if c.len() == 2 { mul(&c[0], &c[1]) } else { c[0].clone() }).collect();
            levels.push(next);
        }
        Tree { pts: pts.to_vec(), levels, winv }
    }
    pub fn weights(&self) -> &[F] { &self.winv }
    /// the vanishing polynomial of every point
    pub fn root(&self) -> &Poly<F> { &self.levels.last().unwrap()[0] }

    /// f at every point (remainders down the tree; Horner once a node is small)
    pub fn eval(&self, f: &Poly<F>) -> Vec<F> {
        let top = self.levels.len() - 1;
        let mut out = vec![F::zero(); self.pts.len()];
        let r = divmod(f, self.root()).1;
        self.eval_rec(&r, top, 0, &mut out);
        out
    }
    fn eval_rec(&self, r: &Poly<F>, lvl: usize, idx: usize, out: &mut [F]) {
        let width = 1usize << lvl;                      // the leaves under node (lvl, idx)
        let first = idx * width;
        let last = (first + width).min(self.pts.len());
        if last - first <= NAIVE || lvl == 0 {
            for i in first..last { out[i] = horner(&r.coeffs, self.pts[i]); }
            return;
        }
        let kids = &self.levels[lvl - 1];
        let (l, rr) = (2 * idx, 2 * idx + 1);
        self.eval_rec(&divmod(r, &kids[l]).1, lvl - 1, l, out);
        if rr < kids.len() { self.eval_rec(&divmod(r, &kids[rr]).1, lvl - 1, rr, out); }
    }

    /// the polynomial of degree below the number of points taking the given values
    pub fn interpolate(&self, vals: &[F]) -> Poly<F> {
        assert_eq!(vals.len(), self.pts.len());
        let mut cur: Vec<Poly<F>> = vals.iter().zip(&self.winv).map(|(v, wi)| Poly::from_coefficients_vec(vec![*v * wi])).collect();
        for lvl in 0..self.levels.len() - 1 {
            let z = &self.levels[lvl];
            cur = cur.chunks(2).enumerate().map(|(k, c)| {
                if c.len() == 2 { &mul(&c[0], &z[2 * k + 1]) + &mul(&c[1], &z[2 * k]) } else { c[0].clone() }
            }).collect();
        }
        trim(cur.pop().unwrap().coeffs)
    }

    /// the Lagrange basis values L_p(x) at a point x outside the set: Z(x) / ((x - p) Z'(p))
    pub fn lagrange_at(&self, x: F) -> Vec<F> {
        let zx = horner(&self.root().coeffs, x);
        let mut d: Vec<F> = self.pts.iter().map(|p| x - p).collect();
        batch_inversion(&mut d);
        d.iter().zip(&self.winv).map(|(v, w)| *v * w * zx).collect()
    }
}

/// the vanishing polynomial of a point set by pairwise products (no tree kept)
pub fn vanishing<F: FftField>(pts: &[F]) -> Poly<F> {
    let mut cur: Vec<Poly<F>> = pts.iter().map(|p| Poly::from_coefficients_vec(vec![-*p, F::one()])).collect();
    if cur.is_empty() { return Poly::from_coefficients_vec(vec![F::one()]); }
    while cur.len() > 1 { cur = cur.chunks(2).map(|c| if c.len() == 2 { mul(&c[0], &c[1]) } else { c[0].clone() }).collect(); }
    cur.pop().unwrap()
}

pub fn derivative<F: Field>(f: &Poly<F>) -> Poly<F> {
    trim(f.coeffs.iter().enumerate().skip(1).map(|(i, c)| *c * F::from(i as u64)).collect())
}

/// division by a fixed polynomial b, with the Newton inverse of its reversal kept for quotients of up to m terms
pub struct Divisor<F: FftField> { pub b: Poly<F>, inv: Poly<F>, m: usize }
impl<F: FftField> Divisor<F> {
    pub fn new(b: Poly<F>, m: usize) -> Self { let inv = inv_mod_xk(&rev(&b, b.coeffs.len()), m); Divisor { b, inv, m } }
    pub fn divmod(&self, a: &Poly<F>) -> (Poly<F>, Poly<F>) {
        let (la, lb) = (a.coeffs.len(), self.b.coeffs.len());
        if la < lb { return (Poly::zero(), a.clone()); }
        let m = la - lb + 1;
        if m > self.m || m < NAIVE { return divmod(a, &self.b); }
        let qr = low(&mul(&rev(a, la), &low(&self.inv, m)), m);
        let q = rev(&qr, m);
        let r = a - &mul(&q, &self.b);
        (q, trim(r.coeffs))
    }
    pub fn exact_div(&self, a: &Poly<F>) -> Option<Poly<F>> {
        let (q, r) = self.divmod(a);
        if r.coeffs.iter().all(|c| c.is_zero()) { Some(q) } else { None }
    }
}
