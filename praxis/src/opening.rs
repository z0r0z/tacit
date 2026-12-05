//! The factored table of Section 2.3 ("the opening"), for R1CS systems (one product per constraint):
//!
//!   T = gamma (y (r + A(tau))^T + A(tau) (B(tau) - y)^T) = F H,  F = pi (y | A(tau)),  H = s (r + A(tau) ; B(tau) - y),
//!
//! with gamma = pi s. The QAP A(X), B(X) interpolates one pair per evaluation point: each test (constraint) has two
//! points +-delta_t carrying (Z0 a_t, b_t) and (Z0 e0, -c_t); the key point rho carries (e0, e0) and d0 carries (0, e0).
//! A matrix W passes exactly when the remainder of P_W - W00 L_rho modulo Z_P, divided by Z0, has odd exponents only
//! ("allowed"); the ciphertext publishes [zeta tau^k] for every k below D-1 (quotient) and [zeta' tau^k] for odd k only
//! (remainder), so only allowed remainders can be removed. The key is kappa = gamma L_rho(tau). Linear in N.
use crate::coset::{consecutive_weights, Cosets, PointSet, Split};
use crate::group::Encoding;
use crate::pairing::Bilinear;
use crate::fastpoly::{mul, vanishing, Divisor, Tree};
use crate::poly::{divide_by_linear, Poly};
use crate::system::{sdot, System};
use crate::template::centre;
use ark_ff::PrimeField;
use ark_poly::DenseUVPolynomial;
use rand::Rng;
use sha2::{Digest, Sha256};
use std::sync::Arc;

/// The public QAP: deterministic, no secret, from the system alone.
pub struct Qap<F: PrimeField> {
    pub n: usize,
    pub pts: Vec<F>,          // every evaluation point; rho is the last
    pub a: Vec<Vec<(usize, F)>>,  // the left vector at each point, sparse (already scaled by Z0 at the tests' points)
    pub b: Vec<Vec<(usize, F)>>,
    pub p0: Vec<F>,           // the roots of Z0: {d0, rho} (pairs of points) or {d0, ..., dN, rho} (cosets)
    pub rem_pts: Vec<F>,      // where the remainder R is interpolated: the tests' points
    pub nu: usize,            // an exponent k of R is allowed when k < rem_pts.len() and nu does not divide k
    pub rho: F,
    pub tree: Box<dyn PointSet<F>>,      // over pts (its root is Z_P)
    pub rem_tree: Arc<dyn PointSet<F>>,  // over rem_pts
    pub z0: Poly<F>,          // the vanishing polynomial of p0
    pub z0_rem_inv: Vec<F>,   // 1 / Z0 at each of rem_pts
    pub div_zp: Divisor<F>,   // exact division by Z_P
    pub div_oth: Divisor<F>,  // by Z_P / (X - rho)
    pub lrho: Poly<F>,        // L_rho(X)
}

/// the values at tau of every column: sum_p row_p[i] L_p(tau)
pub fn at_tau<F: PrimeField>(rows: &[Vec<(usize, F)>], lag: &[F], n1: usize) -> Vec<F> {
    let mut o = vec![F::zero(); n1];
    for (row, l) in rows.iter().zip(lag) { for (i, x) in row { o[*i] += *x * l; } }
    o
}

impl<F: PrimeField> Qap<F> {
    pub fn setup(s: &System<F>) -> Self {
        for k in &s.constraints { assert_eq!(k.products.len(), 1, "this layer takes R1CS: one product per constraint"); }
        let (d0, rho) = (F::from(1_000_003u64), F::from(1_000_033u64));
        let z0 = |x: F| (x - d0) * (x - rho);
        let (mut pts, mut a, mut b) = (vec![], vec![], vec![]);
        for (t, k) in s.constraints.iter().enumerate() {
            let delta = F::from(t as u64 + 1);
            let (at, bt) = &k.products[0];
            pts.push(delta); a.push(at.iter().map(|(i, v)| (*i, *v * z0(delta))).collect::<Vec<_>>()); b.push(bt.clone());
            pts.push(-delta); a.push(vec![(0, z0(-delta))]); b.push(k.c.iter().map(|(i, v)| (*i, -*v)).collect());
        }
        let rem_pts = pts.clone();
        pts.push(d0); a.push(vec![]); b.push(vec![(0, F::one())]);
        pts.push(rho); a.push(vec![(0, F::one())]); b.push(vec![(0, F::one())]);
        let (p0, rem_tree) = (vec![d0, rho], Arc::new(Tree::new(&rem_pts)));
        let z0 = vanishing(&p0);
        let (z0_rem, tree) = (rem_tree.eval(&z0), Box::new(Tree::new(&pts)));
        Self::finish(s.n, pts, a, b, p0, rem_pts, tree, rem_tree, z0, z0_rem, 2, rho)
    }

    /// The QAP of Definition 4.6 (p26): each constraint's pairs on its own coset of the subgroup of order nu
    /// (the least power of two above F_max), Booleanity at the points d_1..d_N, d_0 and the key point rho apart.
    pub fn setup_cosets(s: &System<F>) -> Self {
        let n1 = s.n + 1;
        let core = s.core();
        let nu = (s.f_max() + 1).next_power_of_two();
        let gen = F::GENERATOR;
        let deltas: Vec<F> = (0..core.len()).map(|t| gen.pow([t as u64 + 1])).collect();
        let coset_keys: std::collections::HashSet<F> = deltas.iter().map(|d| d.pow([nu as u64])).collect();
        let in_a_coset = |x: F| coset_keys.contains(&x.pow([nu as u64]));
        // d_0..d_N and rho: small integers outside every coset
        let mut p0 = vec![];
        let mut k = 1_000_003u64;
        while p0.len() < n1 + 1 { let x = F::from(k); if !in_a_coset(x) { p0.push(x); } k += 1; }
        let rho = p0[n1];
        let cosets = Arc::new(Cosets::new(nu, &deltas));
        let rem_pts = cosets.pts.clone();
        let mut pts = rem_pts.clone();
        // then d_1..d_N, d_0 and rho: the points of Z0, whose weights have a closed form while they are consecutive
        let order: Vec<usize> = (1..n1).chain([0, n1]).collect();
        let others: Vec<F> = order.iter().map(|&j| p0[j]).collect();
        let other_tree = if p0[n1] - p0[0] == F::from(n1 as u64) {
            let w = consecutive_weights::<F>(n1);
            Tree::with_weights(&others, order.iter().map(|&j| w[j]).collect())
        } else {
            Tree::new(&others)
        };
        let z0 = other_tree.root().clone();
        let split = Split::new(cosets.clone(), other_tree);
        let z0v = split.s_on_c.clone();
        let (mut a, mut b) = (vec![], vec![]);
        for (t, kk) in core.iter().enumerate() {
            for e in 0..nu {
                let zp = z0v[t * nu + e];
                if e < kk.products.len() {
                    let (at, bt) = &kk.products[e];
                    a.push(at.iter().map(|(i, v)| (*i, *v * zp)).collect()); b.push(bt.clone());
                } else if e == kk.products.len() {
                    a.push(vec![(0, zp)]); b.push(kk.c.iter().map(|(i, v)| (*i, -*v)).collect());
                } else { a.push(vec![]); b.push(vec![]); }
            }
        }
        pts.extend_from_slice(&others);
        for j in 1..n1 {                                      // Booleanity of w_j at d_j: (e_j - e_0, e_j)
            a.push(vec![(0, -F::one()), (j, F::one())]); b.push(vec![(j, F::one())]);
        }
        a.push(vec![]); b.push(vec![(0, F::one())]);                   // d_0
        a.push(vec![(0, F::one())]); b.push(vec![(0, F::one())]);     // rho
        Self::finish(s.n, pts, a, b, p0, rem_pts, Box::new(split), cosets, z0, z0v, nu, rho)
    }
    #[allow(clippy::too_many_arguments)]
    fn finish(n: usize, pts: Vec<F>, a: Vec<Vec<(usize, F)>>, b: Vec<Vec<(usize, F)>>, p0: Vec<F>, rem_pts: Vec<F>, tree: Box<dyn PointSet<F>>, rem_tree: Arc<dyn PointSet<F>>, z0: Poly<F>, z0_rem: Vec<F>, nu: usize, rho: F) -> Self {
        let mut z0_rem_inv = z0_rem;
        ark_ff::batch_inversion(&mut z0_rem_inv);
        let zp = tree.root().clone();
        let zr = divide_by_linear(&zp, rho);
        let at: F = zr.coeffs.iter().rev().fold(F::zero(), |acc, c| acc * rho + c);
        let lrho = &zr * at.inverse().unwrap();
        let d = pts.len();
        let (div_zp, div_oth) = (Divisor::new(zp, d + 1), Divisor::new(zr, d + 1));
        Qap { n, pts, a, b, p0, rem_pts, nu, rho, tree, rem_tree, z0, z0_rem_inv, div_zp, div_oth, lrho }
    }
    pub fn d(&self) -> usize { self.pts.len() }
    pub fn z0(&self) -> Poly<F> { self.z0.clone() }
    pub fn allowed(&self, k: usize) -> bool { k < self.rem_pts.len() && k % self.nu != 0 }
    /// the decryptor's quotients for the base: h_oth = base / (Z_P / (X - rho)) and h_key = (base - L_rho) / Z_P
    pub fn quotients(&self, base: &Poly<F>) -> Option<(Poly<F>, Poly<F>)> {
        Some((self.div_oth.exact_div(base)?, self.div_zp.exact_div(&(base - &self.lrho))?))
    }
    /// the decryptor's polynomials for an assignment w (as field elements): A_w B_w, the remainder R (None if a
    /// coefficient it is not allowed to have is nonzero), and the base P_w - Z0 R
    pub fn witness_base(&self, wf: &[F]) -> Option<(Poly<F>, Poly<F>)> {
        let aw = self.tree.interpolate(&self.a.iter().map(|r| sdot(r, wf)).collect::<Vec<_>>());
        let bw = self.tree.interpolate(&self.b.iter().map(|r| sdot(r, wf)).collect::<Vec<_>>());
        let pw = mul(&aw, &bw);
        let rvals: Vec<F> = self.rem_tree.eval(&pw).iter().zip(&self.z0_rem_inv).map(|(p, z)| *p * z).collect();
        let r = self.rem_tree.interpolate(&rvals);
        if r.coeffs.iter().enumerate().any(|(k, c)| !self.allowed(k) && !c.is_zero()) { return None; }
        let base = &pw - &mul(&self.z0, &r);
        Some((base, r))
    }
}

pub struct Coins<F: PrimeField> {
    pub y: Vec<F>, pub r: Vec<u64>, pub tau: F, pub pi: F, pub s: F, pub om12: F, pub om22: F,
    pub alpha: F, pub zeta: F, pub zeta2: F,
}

impl<F: PrimeField> Coins<F> {
    pub fn sample<R: Rng>(rng: &mut R, q: &Qap<F>, g: u64) -> Self {
        let nz = |rng: &mut R| loop { let v = F::rand(rng); if !v.is_zero() { break v; } };
        let tau = loop { let t = F::rand(rng); if !q.pts.contains(&t) { break t; } };
        Coins {
            y: (0..=q.n).map(|_| F::rand(rng)).collect(), r: (0..=q.n).map(|_| rng.gen_range(2..=g + 1)).collect(), tau,
            pi: nz(rng), s: nz(rng), om12: F::rand(rng), om22: nz(rng), alpha: nz(rng), zeta: nz(rng), zeta2: nz(rng),
        }
    }
}

pub struct Ciphertext<F: PrimeField, P: Bilinear<F>> {
    pub n: usize, pub g: u64,
    pub f: Vec<[P::G1; 2]>,          // [F_i Omega]_1
    pub h: Vec<[P::G2; 2]>,          // [Omega^-1 H_j]_2
    pub ah: Vec<[P::G2; 2]>,         // alpha-copies
    pub quo: Vec<P::G1>,             // [zeta tau^k]_1, k < D-1
    pub quo_base: P::G2, pub aquo_base: P::G2,
    pub rem: Vec<(usize, P::G1)>,    // [zeta' tau^k]_1, odd k < 2 tests
    pub rem_base: P::G2, pub arem_base: P::G2,
    pub s: P::G2, pub as_: P::G2,
    pub akappa: P::GT,
    pub masked: [u8; 32],
}

pub fn key_of<T: core::fmt::Debug>(e: &T) -> [u8; 32] {
    let mut h = Sha256::new(); h.update(b"tacit-praxis/opening/key"); h.update(format!("{:?}", e).as_bytes()); h.finalize().into()
}

pub fn encrypt<F: PrimeField, P: Bilinear<F>>(q: &Qap<F>, g: u64, c: &Coins<F>, msg: [u8; 32]) -> Ciphertext<F, P> {
    let n1 = q.n + 1;
    let lag = q.tree.lagrange_at(c.tau);
    let (a_t, b_t) = (at_tau(&q.a, &lag, n1), at_tau(&q.b, &lag, n1));
    let rho_idx = q.d() - 1;
    let gamma = c.pi * c.s;
    let kappa = gamma * lag[rho_idx];
    let zp_t: F = q.pts.iter().map(|p| c.tau - p).product();
    let z0_t: F = q.p0.iter().map(|p| c.tau - p).product();
    let inv22 = c.om22.inverse().unwrap();
    let f = (0..n1).map(|i| {
        let (f0, f1) = (c.pi * c.y[i], c.pi * a_t[i]);
        [P::G1::enc(f0), P::G1::enc(f0 * c.om12 + f1 * c.om22)]
    }).collect();
    let hv: Vec<(F, F)> = (0..n1).map(|j| {
        let (h0, h1) = (c.s * (F::from(c.r[j]) + a_t[j]), c.s * (b_t[j] - c.y[j]));
        (h0 - c.om12 * inv22 * h1, h1 * inv22)
    }).collect();
    let h = hv.iter().map(|(x, y)| [P::G2::enc(*x), P::G2::enc(*y)]).collect();
    let ah = hv.iter().map(|(x, y)| [P::G2::enc(c.alpha * x), P::G2::enc(c.alpha * y)]).collect();
    let mut pw = F::one();
    let mut quo = vec![];
    for _ in 0..q.d() - 1 { quo.push(P::G1::enc(c.zeta * pw)); pw *= c.tau; }
    let mut rem = vec![];
    for k in (0..q.rem_pts.len()).filter(|k| q.allowed(*k)) { rem.push((k, P::G1::enc(c.zeta2 * c.tau.pow([k as u64])))); }
    let qb = gamma * zp_t * c.zeta.inverse().unwrap();
    let rb = gamma * z0_t * c.zeta2.inverse().unwrap();
    let key = key_of(&P::GT::enc(kappa));
    let mut masked = msg; for (m, k) in masked.iter_mut().zip(key) { *m ^= k; }
    Ciphertext {
        n: q.n, g, f, h, ah, quo, quo_base: P::G2::enc(qb), aquo_base: P::G2::enc(c.alpha * qb),
        rem, rem_base: P::G2::enc(rb), arem_base: P::G2::enc(c.alpha * rb),
        s: P::G2::enc(c.s), as_: P::G2::enc(c.alpha * c.s), akappa: P::GT::enc(c.alpha * kappa), masked,
    }
}

/// The decryptor's polynomials for an assignment: the quotient h and the remainder R of A_w B_w - L_rho = h Z_P + Z0 R.
/// None when R is not allowed (w fails a test) or the division is not exact.
pub fn witness_polys<F: PrimeField>(q: &Qap<F>, w: &[bool]) -> Option<(Poly<F>, Poly<F>)> {
    let wf: Vec<F> = w.iter().map(|&b| if b { F::one() } else { F::zero() }).collect();
    let (base, r) = q.witness_base(&wf)?;
    let (_, h) = q.quotients(&base)?;
    Some((h, r))
}

pub fn decrypt<F: PrimeField, P: Bilinear<F>>(q: &Qap<F>, ct: &Ciphertext<F, P>, w: &[bool]) -> Option<([u8; 32], i64)> {
    assert!(w.len() == ct.n + 1 && w[0]);
    let (hq, rr) = witness_polys(q, w)?;
    let sum1 = |v: &[[P::G1; 2]], k: usize| w.iter().zip(v).filter(|(b, _)| **b).fold(P::G1::zero(), |a, (_, x)| a.add(x[k]));
    let sum2 = |v: &[[P::G2; 2]], k: usize| w.iter().zip(v).filter(|(b, _)| **b).fold(P::G2::zero(), |a, (_, x)| a.add(x[k]));
    let (f0, f1) = (sum1(&ct.f, 0), sum1(&ct.f, 1));
    let qmsm = hq.coeffs.iter().zip(&ct.quo).fold(P::G1::zero(), |a, (c, e)| a.add(e.mul(*c)));
    let rmsm = ct.rem.iter().fold(P::G1::zero(), |a, (k, e)| a.add(e.mul(rr.coeffs.get(*k).copied().unwrap_or(F::zero()))));
    let side = |h: &[[P::G2; 2]], qb: P::G2, rb: P::G2| -> P::GT {
        P::pair(f0, sum2(h, 0)).add(P::pair(f1, sum2(h, 1))).sub(P::pair(qmsm, qb)).sub(P::pair(rmsm, rb))
    };
    let lambda = side(&ct.h, ct.quo_base, ct.rem_base);                 // [kappa + psi r(w)]
    let alambda = side(&ct.ah, ct.aquo_base, ct.arem_base);
    let psi = P::pair(f0, ct.s);                                         // [gamma y(w)]
    let apsi = P::pair(f0, ct.as_);
    let target = alambda.sub(ct.akappa);
    let c = centre(w, ct.g);
    let bound = (ct.n as i64 + 1) * (ct.g as i64 + 1);
    let fx = |x: i64| if x >= 0 { F::from(x as u64) } else { -F::from((-x) as u64) };
    // outward from the centre, stepping by adding and subtracting the base
    let start = apsi.mul(fx(c));
    let (mut up, mut down) = (start, start);
    for d in 0..=bound {
        if d > 0 { up = up.add(apsi); down = down.sub(apsi); }
        for (x, v) in [(c + d, up), (c - d, down)] {
            if v == target {
                let kk = lambda.sub(psi.mul(fx(x)));
                let key = key_of(&kk);
                let mut m = ct.masked; for (b, k) in m.iter_mut().zip(key) { *b ^= k; }
                return Some((m, x));
            }
            if d == 0 { break; }
        }
    }
    None
}

/// for tests: the scalar a decryptor's combination along w carries, from the coins (kappa + psi r(w))
pub fn expected<F: PrimeField>(q: &Qap<F>, c: &Coins<F>, w: &[bool]) -> (F, F) {
    let lag = q.tree.lagrange_at(c.tau);
    let gamma = c.pi * c.s;
    let yw: F = w.iter().zip(&c.y).filter(|(b, _)| **b).map(|(_, y)| *y).sum();
    let rw: u64 = w.iter().zip(&c.r).filter(|(b, _)| **b).map(|(_, r)| *r).sum();
    (gamma * lag[q.d() - 1] + gamma * yw * F::from(rw), gamma * yw)
}
#[allow(unused)]
fn _poly_used<F: PrimeField>(p: &Poly<F>) -> usize { p.coeffs().len() }
