//! Praxis on the factored grid (Section 5.1, Figures 6 and 7; one chunk of powers, J = J' = 1): the 3n/2 weighted copies
//! of Section 5.1 share K1 left and 3K2 right factors (K1 K2 = n/2); cell (k1, leg) is the copy of exponent 2k1 + k_leg,
//! (U, k_c) on legs of kind E and O, (V, k_c/2) on legs of kind V, with gamma_c = pi_{k1} s_leg. The tie masks live in the
//! right factors' first coordinates; the cancellation column [zeta'' y_i]_1 with the tie and cross bases removes them on
//! stacks that satisfy the ties (the honest one among them), by the cancellation polynomials of Equation (6).
use zeroize::Zeroize;
use crate::ext::Ext;
use crate::forms::Forms;
use crate::group::Encoding;
use crate::opening::Qap;
use crate::pairing::Bilinear;
use crate::fastpoly::Poly;
use crate::opening::at_tau;
use ark_ff::PrimeField;
use ark_poly::DenseUVPolynomial;
use rand::Rng;
use sha2::{Digest, Sha256};

#[derive(Clone, Copy, Debug, PartialEq)] pub enum LegKind { E, O, V }
#[derive(Clone, Copy, Debug)] pub struct Leg { pub kind: LegKind, pub k2: usize, pub exp: usize }
#[derive(Clone, Copy, Debug, PartialEq)] pub enum CopyId { U(usize), V(usize) }

/// `jq` and `jr` are the numbers of chunks of the quotient and remainder powers (Section 5.2; 1 and 1 publish them whole)
pub struct Grid { pub n: usize, pub k1: usize, pub k2: usize, pub jq: usize, pub jr: usize }
impl Grid {
    pub fn new(n: usize, k1: usize, k2: usize) -> Self { assert_eq!(k1 * k2, n / 2, "K1 K2 = n/2"); Grid { n, k1, k2, jq: 1, jr: 1 } }
    pub fn chunks(mut self, jq: usize, jr: usize) -> Self { self.jq = jq; self.jr = jr; self }
    /// the chunk lengths: Delta with J Delta >= D, and Delta' = nu n_c / J' (J' must divide n_c)
    pub fn deltas<F: PrimeField>(&self, q: &Qap<F>) -> (usize, usize) {
        let nc = q.rem_pts.len() / q.nu;
        assert!(nc % self.jr == 0, "J' divides n_c");
        ((q.d() + self.jq - 1) / self.jq, q.rem_pts.len() / self.jr)
    }
    pub fn legs(&self) -> Vec<Leg> {
        let mut v = vec![];
        for kind in [LegKind::E, LegKind::O, LegKind::V] { for k2 in 0..self.k2 {
            let exp = 2 * self.k1 * k2 + if kind == LegKind::O { 1 } else { 0 };
            v.push(Leg { kind, k2, exp });
        } }
        v
    }
    /// the copy of cell (k1, leg) and its exponent
    pub fn cell(&self, k1: usize, leg: &Leg) -> (CopyId, usize) {
        let kc = 2 * k1 + leg.exp;
        (if leg.kind == LegKind::V { CopyId::V(kc / 2) } else { CopyId::U(kc) }, kc)
    }
}

pub struct Coins<F: PrimeField> {
    pub y: Vec<F>, pub r: Vec<u128>, pub tau: F, pub om12: F, pub om22: F, pub alpha: F, pub pi: F,
    pub s: [F; 3], pub ups: F, pub zeta: F, pub zeta1: F, pub zeta2: F, pub eta: [F; 3], pub eps: F,
}

/// the coins are the encryption's secret: whoever has them (and the file) has the plaintext, so they are overwritten
/// when they are dropped
impl<F: PrimeField> Drop for Coins<F> {
    fn drop(&mut self) {
        self.y.zeroize();
        self.r.zeroize();
        for f in [&mut self.tau, &mut self.om12, &mut self.om22, &mut self.alpha, &mut self.pi, &mut self.ups, &mut self.zeta, &mut self.zeta1, &mut self.zeta2, &mut self.eps] {
            f.zeroize();
        }
        self.s.iter_mut().chain(self.eta.iter_mut()).for_each(|f| f.zeroize());
    }
}

pub fn sample<F: PrimeField, R: Rng>(rng: &mut R, q: &Qap<F>, ext: &Ext<F>, grid: &Grid, g: u64) -> Coins<F> {
    let nz = |rng: &mut R| loop { let v = F::rand(rng); if !v.is_zero() { break v; } };
    let tau = loop { let t = F::rand(rng); if !q.pts.contains(&t) { break t; } };
    let bad: Vec<F> = (0..grid.k1).map(|k| -ext.omega.pow([2 * k as u64]).inverse().unwrap()).collect();
    let eps = loop { let e = nz(rng); if !bad.contains(&e) { break e; } };
    Coins {
        y: (0..=q.n).map(|_| F::rand(rng)).collect(), r: centered_r(rng, q.n, g), tau,
        om12: F::rand(rng), om22: nz(rng), alpha: nz(rng), pi: nz(rng), s: [nz(rng), nz(rng), nz(rng)], ups: nz(rng),
        zeta: nz(rng), zeta1: nz(rng), zeta2: nz(rng), eta: [nz(rng), nz(rng), nz(rng)], eps,
    }
}

/// the centered sampler D_g (Definition 5.3): r_1..r_N and r* uniform on {2..g+1}, r_0 = ceil(N(g+1)/2) + r* - floor(sum r_i / 2)
/// (u128 throughout: at Table 4, N(g+1) is about 2^69.2)
pub fn centered_r<R: Rng>(rng: &mut R, n: usize, g: u64) -> Vec<u128> {
    let rest: Vec<u128> = (0..n).map(|_| rng.gen_range(2..=g + 1) as u128).collect();
    let star = rng.gen_range(2..=g + 1) as u128;
    let r0 = (n as u128 * (g as u128 + 1)).div_ceil(2) + star - rest.iter().sum::<u128>() / 2;
    std::iter::once(r0).chain(rest).collect()
}

/// Dec's center for D_g: floor(ceil(N(g+1)/2) + (g+3)/2 (1 + wt(w) - N/2)), computed exactly
pub fn centered_c(w: &[bool], g: u64) -> i128 {
    let n = w.len() as i128 - 1;
    let wt = w.iter().skip(1).filter(|&&b| b).count() as i128;
    let a = (n * (g as i128 + 1) + 1).div_euclid(2);                  // ceil(N(g+1)/2)
    (4 * a + (g as i128 + 3) * (2 + 2 * wt - n)).div_euclid(4)
}

pub struct Ciphertext<F: PrimeField, P: Bilinear<F>> {
    pub n: usize, pub g: u64,
    pub f: Vec<Vec<[P::G1; 2]>>,             // f[k1][i] = [F^{k1}_i Omega]_1
    pub quo: Vec<P::G1>, pub rem: Vec<(usize, P::G1)>, pub ycol: Vec<P::G1>,
    pub h: Vec<Vec<[P::G2; 2]>>, pub ah: Vec<Vec<[P::G2; 2]>>,    // per leg, per j
    pub s: Vec<P::G2>, pub as_: Vec<P::G2>,                         // per leg
    pub bquo: Vec<Vec<Vec<P::G2>>>, pub abquo: Vec<Vec<Vec<P::G2>>>,          // per k1, per leg, per chunk j
    pub brem: Vec<Vec<Vec<P::G2>>>, pub abrem: Vec<Vec<Vec<P::G2>>>,
    pub btie: Vec<(usize, i8, Vec<P::G2>)>, pub abtie: Vec<(usize, i8, Vec<P::G2>)>,   // (a, iota, bases over e)
    pub akappa: P::GT, pub masked: [u8; 32],
}

// batch encodings: flatten, encode with one fixed-base table, reshape
fn enc_pairs<F: PrimeField, E: Encoding<F>>(v: &[Vec<(F, F)>], s: F) -> Vec<Vec<[E; 2]>> {
    let flat: Vec<F> = v.iter().flat_map(|r| r.iter().flat_map(move |(x, y)| [s * x, s * y])).collect();
    let e = E::enc_many(&flat); let mut it = e.chunks(2);
    v.iter().map(|r| r.iter().map(|_| { let c = it.next().unwrap(); [c[0], c[1]] }).collect()).collect()
}
fn enc_cube<F: PrimeField, E: Encoding<F>>(m: &[Vec<Vec<F>>], s: F) -> Vec<Vec<Vec<E>>> {
    let flat: Vec<F> = m.iter().flat_map(|r| r.iter().flat_map(move |ch| ch.iter().map(move |x| s * x))).collect();
    let e = E::enc_many(&flat); let mut it = e.into_iter();
    m.iter().map(|r| r.iter().map(|ch| ch.iter().map(|_| it.next().unwrap()).collect()).collect()).collect()
}
fn scaled<F: PrimeField>(v: &[F], s: F) -> Vec<F> { v.iter().map(|x| s * x).collect() }

/// H_key: SHA-256 of a domain tag and the canonical (compressed) encoding of [kappa]_T
pub fn key_of<F: PrimeField, G: Encoding<F>>(e: &G) -> [u8; 32] {
    let mut h = Sha256::new(); h.update(b"tacit-praxis/grid/key/v1"); h.update(e.bytes()); h.finalize().into()
}

/// the index set I of (a, iota): ([3] x {-1, 0, 1}) minus (1, -1)
pub const I: [(usize, i8); 8] = [(1, 0), (1, 1), (2, -1), (2, 0), (2, 1), (3, -1), (3, 0), (3, 1)];

fn subst_vec<F: PrimeField>(phi: &(impl Forms<F> + ?Sized), x: F) -> Vec<F> { phi.subst(x) }     // z[x] = sum_e phi_e x^e

/// The lock's two large parts as scalars, a row at a time: the f rows (K1 of them, each N + 1 pairs) and the h legs (3 K2,
/// each N + 1 pairs; ah is h scaled by alpha). Encoding them a row at a time, straight into the file, keeps a lock's
/// points out of memory (`file::write_streamed`); `encrypt` encodes them whole, to the same points.
pub struct Big<F: PrimeField> {
    pik: Vec<F>,
    y: Vec<F>,
    a_t: Vec<F>,
    om12: F,
    om22: F,
    pub hv: Vec<Vec<(F, F)>>,
    pub alpha: F,
}

/// these exponents are made from the coins, and are as secret as they are
impl<F: PrimeField> Drop for Big<F> {
    fn drop(&mut self) {
        self.pik.zeroize();
        self.y.zeroize();
        self.a_t.zeroize();
        self.om12.zeroize();
        self.om22.zeroize();
        self.alpha.zeroize();
        for row in self.hv.iter_mut() {
            for (a, b) in row.iter_mut() {
                a.zeroize();
                b.zeroize();
            }
        }
    }
}

impl<F: PrimeField> Big<F> {
    pub fn rows(&self) -> usize { self.pik.len() }
    /// f row k1: the pairs (F_i, F'_i) of [F^{k1}_i Omega]_1
    pub fn f_row(&self, k1: usize) -> Vec<(F, F)> {
        let pk = self.pik[k1];
        self.y.iter().zip(&self.a_t).map(|(y, a)| { let (f0, f1) = (pk * y, pk * a); (f0, f0 * self.om12 + f1 * self.om22) }).collect()
    }
}

pub fn encrypt<F: PrimeField, P: Bilinear<F>>(q: &Qap<F>, ext: &Ext<F>, grid: &Grid, phi: &(impl Forms<F> + ?Sized), g: u64, c: &Coins<F>, msg: [u8; 32]) -> Ciphertext<F, P> {
    let (mut ct, big) = encrypt_split::<F, P>(q, ext, grid, phi, g, c, msg);
    let fv: Vec<Vec<(F, F)>> = (0..big.rows()).map(|k1| big.f_row(k1)).collect();
    ct.f = enc_pairs(&fv, F::one());
    ct.h = enc_pairs(&big.hv, F::one());
    ct.ah = enc_pairs(&big.hv, big.alpha);
    ct
}

/// `encrypt` without its large parts: the ciphertext with `f`, `h` and `ah` empty, and those parts as scalars
pub fn encrypt_split<F: PrimeField, P: Bilinear<F>>(q: &Qap<F>, ext: &Ext<F>, grid: &Grid, phi: &(impl Forms<F> + ?Sized), g: u64, c: &Coins<F>, msg: [u8; 32]) -> (Ciphertext<F, P>, Big<F>) {
    let n1 = q.n + 1;
    let lag = q.tree.lagrange_at(c.tau);
    let (a_t, b_t) = (at_tau(&q.a, &lag, n1), at_tau(&q.b, &lag, n1));
    let rho_idx = q.d() - 1;
    let z_t: F = q.pts[..rho_idx].iter().map(|p| c.tau - p).product();        // Z(tau), over P minus rho
    let zp_t = z_t * (c.tau - q.rho);
    let z0_t: F = q.p0.iter().map(|p| c.tau - p).product();
    let w = ext.omega;
    let legs = grid.legs();
    let pik: Vec<F> = (0..grid.k1).map(|k1| c.pi * c.ups.pow([2 * k1 as u64]) * (F::one() + c.eps * w.pow([2 * k1 as u64]))).collect();
    let sx = |k: LegKind| match k { LegKind::E => c.s[0], LegKind::O => c.s[1], LegKind::V => c.s[2] };
    let sleg: Vec<F> = legs.iter().map(|l| sx(l.kind) * c.ups.pow([l.exp as u64])).collect();
    let gamma_key = pik[0] * sleg[0];
    let kappa = gamma_key * lag[rho_idx];
    let (zm, zo, zp) = (subst_vec(phi, -c.ups * w.inverse().unwrap()), subst_vec(phi, -c.ups), subst_vec(phi, -w * c.ups));
    let einv = c.eps.inverse().unwrap();
    let theta: Vec<Vec<F>> = legs.iter().map(|l| {
        let up = c.ups.pow([l.exp as u64]);
        (0..n1).map(|j| match l.kind {
            LegKind::E | LegKind::O => up * (c.eta[0] * zo[j] + c.eta[1] * zp[j]) - einv * (-w * c.ups).pow([l.exp as u64]) * (c.eta[1] * zm[j] + c.eta[2] * zo[j]),
            LegKind::V => up * (c.eta[2] * zp[j] - c.eta[0] * zm[j]),
        }).collect()
    }).collect();
    let inv22 = c.om22.inverse().unwrap();
    let hv: Vec<Vec<(F, F)>> = legs.iter().enumerate().map(|(li, _)| (0..n1).map(|j| {
        let (h0, h1) = (sleg[li] * (F::from(c.r[j]) + a_t[j]) + theta[li][j], sleg[li] * (b_t[j] - c.y[j]));
        (h0 - c.om12 * inv22 * h1, h1 * inv22)
    }).collect()).collect();
    let (dq, dr) = grid.deltas(q);
    let mut qs = vec![]; let mut pw = F::one();
    for _ in 0..dq { qs.push(c.zeta * pw); pw *= c.tau; }                                     // k < Delta (J Delta >= D: h_oth may reach degree D-1)
    let quo = P::G1::enc_many(&qs);
    let rk: Vec<usize> = (0..dr).filter(|k| q.allowed(*k)).collect();
    let re = P::G1::enc_many(&rk.iter().map(|k| c.zeta1 * c.tau.pow([*k as u64])).collect::<Vec<_>>());
    let rem = rk.into_iter().zip(re).collect();
    let ycol = P::G1::enc_many(&scaled(&c.y, c.zeta2));
    let (zi, zi1, zi2) = (c.zeta.inverse().unwrap(), c.zeta1.inverse().unwrap(), c.zeta2.inverse().unwrap());
    let gam = |k1: usize, li: usize| pik[k1] * sleg[li];
    let bq: Vec<Vec<Vec<F>>> = (0..grid.k1).map(|k1| (0..legs.len()).map(|li| {
        let key = k1 == 0 && li == 0;
        let b = gam(k1, li) * if key { zp_t } else { z_t } * zi;
        (0..grid.jq).map(|j| b * c.tau.pow([(j * dq) as u64])).collect()
    }).collect()).collect();
    let br: Vec<Vec<Vec<F>>> = (0..grid.k1).map(|k1| (0..legs.len()).map(|li| {
        let b = gam(k1, li) * z0_t * zi1;
        (0..grid.jr).map(|j| b * c.tau.pow([(j * dr) as u64])).collect()
    }).collect()).collect();
    let p_ups = c.ups.pow([ext.n as u64]) - ext.c0;
    let mut btie = vec![]; let mut abtie = vec![];
    for (a, iota) in I {
        let len = if iota == 0 { ext.n - 1 } else { 2 * ext.n - 1 };
        let base = c.pi * c.eta[a - 1] * if iota == 0 { p_ups } else if iota == 1 { c.eps } else { einv } * zi2;
        let vals: Vec<F> = (0..len).map(|e| base * c.ups.pow([e as u64])).collect();
        btie.push((a, iota, P::G2::enc_many(&vals)));
        abtie.push((a, iota, P::G2::enc_many(&scaled(&vals, c.alpha))));
    }
    let key = key_of::<F, P::GT>(&P::GT::enc(kappa));
    let mut masked = msg; for (m, k) in masked.iter_mut().zip(key) { *m ^= k; }
    let ct = Ciphertext {
        n: q.n, g, f: vec![], quo, rem, ycol, h: vec![], ah: vec![],
        s: P::G2::enc_many(&sleg), as_: P::G2::enc_many(&scaled(&sleg, c.alpha)),
        bquo: enc_cube(&bq, F::one()), abquo: enc_cube(&bq, c.alpha), brem: enc_cube(&br, F::one()), abrem: enc_cube(&br, c.alpha),
        btie, abtie, akappa: P::GT::enc(c.alpha * kappa), masked,
    };
    (ct, Big { pik, y: c.y.clone(), a_t, om12: c.om12, om22: c.om22, hv, alpha: c.alpha })
}

// ── decryption ──
fn pmul<F: PrimeField>(a: &[F], b: &[F]) -> Vec<F> {
    let mut o = vec![F::zero(); a.len() + b.len() - 1];
    for (i, x) in a.iter().enumerate() { if x.is_zero() { continue; } for (j, y) in b.iter().enumerate() { o[i + j] += *x * y; } }
    o
}
fn psub<F: PrimeField>(a: &[F], b: &[F]) -> Vec<F> {
    let mut o = vec![F::zero(); a.len().max(b.len())];
    for (i, x) in a.iter().enumerate() { o[i] += x; } for (i, x) in b.iter().enumerate() { o[i] -= x; }
    o
}
/// exact division by P(T) = T^n - c0; None if not exact
fn div_p<F: PrimeField>(a: &[F], n: usize, c0: F) -> Option<Vec<F>> {
    let mut r = a.to_vec();
    if r.len() <= n { return if r.iter().all(|x| x.is_zero()) { Some(vec![F::zero()]) } else { None }; }
    let mut qd = vec![F::zero(); r.len() - n];
    for k in (n..r.len()).rev() { let t = r[k]; qd[k - n] = t; r[k] = F::zero(); r[k - n] += t * c0; }
    if r.iter().all(|x| x.is_zero()) { Some(qd) } else { None }
}
fn scale_pow<F: PrimeField>(a: &[F], x: F) -> Vec<F> { let mut p = F::one(); a.iter().map(|c| { let v = *c * p; p *= x; v }).collect() }

/// the cancellation polynomials x^iota_a of Equation (6), for (a, iota) in I, from the weights at w
pub fn cancellation<F: PrimeField>(ext: &Ext<F>, grid: &Grid, phi: &(impl Forms<F> + ?Sized), w: &[F], u: &[F], v: &[F]) -> Option<Vec<Vec<F>>> {
    let n = ext.n; let om = ext.omega;
    let z: Vec<F> = phi.apply(w);
    let (zm, zo, zp) = (scale_pow(&z, -om.inverse().unwrap()), scale_pow(&z, -F::one()), scale_pow(&z, -om));
    let (mut uw, mut vw, mut u1, mut v1, mut u2) = (vec![F::zero(); n], vec![F::zero(); n], vec![F::zero(); n], vec![F::zero(); n], vec![F::zero(); n]);
    for leg in grid.legs() { for k1 in 0..grid.k1 {
        let (id, kc) = grid.cell(k1, &leg);
        let w2 = om.pow([2 * k1 as u64]);
        match id {
            CopyId::U(k) => { uw[kc] += u[k]; u1[kc] += u[k] * w2; u2[kc] += u[k] * (-om).pow([leg.exp as u64]); }
            CopyId::V(j) => { vw[kc] += v[2 * j]; v1[kc] += v[2 * j] * w2; }
        }
    } }
    let uwm = scale_pow(&uw, -om);                                     // U_w(-omega T)
    let x01 = div_p(&psub(&pmul(&uw, &zo), &pmul(&vw, &zm)), n, ext.c0)?;
    let x02 = div_p(&psub(&pmul(&uw, &zp), &pmul(&uwm, &zm)), n, ext.c0)?;
    let x03 = div_p(&psub(&pmul(&vw, &zp), &pmul(&uwm, &zo)), n, ext.c0)?;
    let x11 = psub(&pmul(&u1, &zo), &pmul(&v1, &zm));
    let x21 = pmul(&u1, &zp);
    let x2m = pmul(&u2, &zm).iter().map(|x| -*x).collect();
    let x31 = pmul(&v1, &zp);
    let x3m = pmul(&u2, &zo).iter().map(|x| -*x).collect();
    // in the order of I: (1,0) (1,1) (2,-1) (2,0) (2,1) (3,-1) (3,0) (3,1)
    Some(vec![x01, x11, x2m, x02, x21, x3m, x03, x31])
}

pub struct Combined<F: PrimeField, P: Bilinear<F>> { pub lam: P::GT, pub psi: P::GT, pub alam: P::GT, pub apsi: P::GT, pub xi_key: F }

pub fn decrypt<F: PrimeField, P: Bilinear<F>>(q: &Qap<F>, ext: &Ext<F>, grid: &Grid, phi: &(impl Forms<F> + ?Sized), ct: &Ciphertext<F, P>, w: &[bool]) -> Option<([u8; 32], i128)> {
    let cb = combine(q, ext, grid, phi, ct, w)?;
    let (lam, psi, alam, apsi, xi_key) = (cb.lam, cb.psi, cb.alam, cb.apsi, cb.xi_key);
    let cw = centered_c(w, ct.g);
    let fx = |t: i128| if t >= 0 { F::from(t as u128) } else { -F::from((-t) as u128) };
    let lp = alam.sub(ct.akappa.mul(xi_key)).sub(apsi.mul(fx(cw)));      // Lambda' = t * Psi^alpha
    let bound = (ct.n as u128 + 1) * (ct.g as u128 + 1);
    let threads = std::thread::available_parallelism().map_or(1, |n| n.get());
    let steps = std::sync::atomic::AtomicU64::new(0);
    let m = crate::search::baby_steps(ct.n, ct.g);
    let t = crate::search::bsgs_par::<F, P::GT>(apsi, lp, bound, Some(m), threads, &steps)?;
    let k = lam.sub(psi.mul(fx(cw + t))).mul(xi_key.inverse().unwrap());
    let key = key_of::<F, P::GT>(&k);
    let mut m = ct.masked; for (b, kk) in m.iter_mut().zip(key) { *b ^= kk; }
    Some((m, cw + t))
}

/// the combination along the honest stack of w: (Lambda, Psi) and their alpha-copies (Figure 7, Comb)
pub fn combine<F: PrimeField, P: Bilinear<F>>(q: &Qap<F>, ext: &Ext<F>, grid: &Grid, phi: &(impl Forms<F> + ?Sized), ct: &Ciphertext<F, P>, w: &[bool]) -> Option<Combined<F, P>> {
    let wf: Vec<F> = w.iter().map(|&b| if b { F::one() } else { F::zero() }).collect();
    let n = ext.n;
    let z: Vec<F> = phi.apply(&wf);
    let u = ext.mul(&z, &ext.sigma(&z, n / 2 - 1));
    let v = ext.mul(&z, &ext.sigma(&z, n / 2));
    let xi_key = u[0];
    if xi_key.is_zero() { return None; }
    // quotients and remainder (Equation (4))
    let (base, r) = q.witness_base(&wf)?;
    let (hoth, hkey) = q.quotients(&base)?;
    let x = cancellation(ext, grid, phi, &wf, &u, &v)?;
    let legs = grid.legs();
    let xi_cell = |k1: usize, leg: &Leg| match grid.cell(k1, leg).0 { CopyId::U(k) => u[k], CopyId::V(j) => v[2 * j] };
    // sums in G1, a row to a thread
    let fk: Vec<[P::G1; 2]> = par_map(&ct.f, |row| subset_sum(row, w));
    let (fk0, fk1): (Vec<P::G1>, Vec<P::G1>) = fk.iter().map(|e| (e[0], e[1])).unzip();
    let fleg: Vec<[P::G1; 2]> = legs.iter().map(|l| {
        let xi: Vec<F> = (0..grid.k1).map(|k1| xi_cell(k1, l)).collect();
        [P::G1::msm(&fk0, &xi), P::G1::msm(&fk1, &xi)]
    }).collect();
    let per = ct.ycol.len().div_ceil(threads()).max(1);
    let parts: Vec<(usize, &[P::G1])> = ct.ycol.chunks(per).enumerate().collect();
    let yw = par_map(&parts, |&(c, part)| {
        part.iter().enumerate().filter(|(i, _)| w[c * per + i]).fold(P::G1::zero(), |a, (_, e)| a.add(*e))
    }).into_iter().fold(P::G1::zero(), |a, e| a.add(e));
    let (dq, dr) = grid.deltas(q);
    // chunk j of a polynomial: its coefficients of X^{j Delta} to X^{(j+1) Delta - 1}, summed against the powers k < Delta
    let chunk_msm = |coeffs: &[F], j: usize| {
        let k: Vec<F> = (0..dq).map(|k| coeffs.get(j * dq + k).copied().unwrap_or(F::zero())).collect();
        P::G1::msm(&ct.quo, &k)
    };
    if hkey.coeffs.len() > grid.jq * dq || hoth.coeffs.len() > grid.jq * dq { return None; }
    let pkey: Vec<P::G1> = (0..grid.jq).map(|j| chunk_msm(&hkey.coeffs, j)).collect();
    let poth: Vec<P::G1> = (0..grid.jq).map(|j| chunk_msm(&hoth.coeffs, j)).collect();
    let rbases: Vec<P::G1> = ct.rem.iter().map(|(_, e)| *e).collect();
    let prem: Vec<P::G1> = (0..grid.jr).map(|j| {
        let k: Vec<F> = ct.rem.iter().map(|(k, _)| r.coeffs.get(j * dr + *k).copied().unwrap_or(F::zero())).collect();
        P::G1::msm(&rbases, &k)
    }).collect();
    let neg = |a: P::G1| P::G1::zero().sub(a);
    // the cells (k1, leg) and their weights, the key cell first
    let cells: Vec<(usize, usize, F)> = (0..grid.k1).flat_map(|k1| legs.iter().enumerate().map(move |(li, l)| (k1, li, l))).map(|(k1, li, l)| (k1, li, xi_cell(k1, l))).collect();
    let comb = |h: &Vec<Vec<[P::G2; 2]>>, bquo: &Vec<Vec<Vec<P::G2>>>, brem: &Vec<Vec<Vec<P::G2>>>, btie: &Vec<(usize, i8, Vec<P::G2>)>, s: &Vec<P::G2>| -> (P::GT, P::GT) {
        let (mut pa, mut pb): (Vec<P::G1>, Vec<P::G2>) = (vec![], vec![]);
        // a leg to a thread
        let hws: Vec<[P::G2; 2]> = par_map(&h[..legs.len()], |row| subset_sum(row, w));
        for (li, hw) in hws.into_iter().enumerate() {
            pa.push(fleg[li][0]); pb.push(hw[0]); pa.push(fleg[li][1]); pb.push(hw[1]);
        }
        let oth: Vec<P::G2> = (0..grid.jq).map(|j| {
            let (b, k): (Vec<P::G2>, Vec<F>) = cells.iter().filter(|(k1, li, _)| !(*k1 == 0 && *li == 0)).map(|(k1, li, xi)| (bquo[*k1][*li][j], *xi)).unzip();
            P::G2::msm(&b, &k)
        }).collect();
        let remb: Vec<P::G2> = (0..grid.jr).map(|j| {
            let (b, k): (Vec<P::G2>, Vec<F>) = cells.iter().map(|(k1, li, xi)| (brem[*k1][*li][j], *xi)).unzip();
            P::G2::msm(&b, &k)
        }).collect();
        let x = &x;
        let (tb, tk): (Vec<P::G2>, Vec<F>) = btie.iter().enumerate()
            .flat_map(|(idx, (_, _, bases))| bases.iter().enumerate().map(move |(e, b)| (*b, x[idx].get(e).copied().unwrap_or(F::zero())))).unzip();
        let bw = P::G2::msm(&tb, &tk);
        for j in 0..grid.jq { pa.push(neg(pkey[j].mul(xi_key))); pb.push(bquo[0][0][j]); pa.push(neg(poth[j])); pb.push(oth[j]); }
        for j in 0..grid.jr { pa.push(neg(prem[j])); pb.push(remb[j]); }
        pa.push(neg(yw)); pb.push(bw);
        let lam = P::multi_pair(&pa, &pb);
        let psi = P::multi_pair(&fleg.iter().map(|f| f[0]).collect::<Vec<_>>(), s);
        (lam, psi)
    };
    let (lam, psi) = comb(&ct.h, &ct.bquo, &ct.brem, &ct.btie, &ct.s);
    let (alam, apsi) = comb(&ct.ah, &ct.abquo, &ct.abrem, &ct.abtie, &ct.as_);
    Some(Combined { lam, psi, alam, apsi, xi_key })
}
#[allow(unused)] fn _u<F: PrimeField>(p: &Poly<F>) -> usize { p.coeffs().len() }

fn threads() -> usize {
    std::thread::available_parallelism().map_or(1, |n| n.get())
}

/// `f` over `items` on every core, in order
fn par_map<T: Sync, R: Send>(items: &[T], f: impl Fn(&T) -> R + Sync) -> Vec<R> {
    if items.is_empty() { return Vec::new(); }
    let per = items.len().div_ceil(threads());
    let f = &f;
    std::thread::scope(|s| {
        let hs: Vec<_> = items.chunks(per).map(|c| s.spawn(move || c.iter().map(f).collect::<Vec<R>>())).collect();
        hs.into_iter().flat_map(|h| h.join().unwrap()).collect()
    })
}

/// the sums of a row's pairs over the unknowns the witness sets
fn subset_sum<F: PrimeField, G: Encoding<F>>(row: &[[G; 2]], w: &[bool]) -> [G; 2] {
    let mut acc = [G::zero(), G::zero()];
    for (i, e) in row.iter().enumerate() { if w[i] { acc[0] = acc[0].add(e[0]); acc[1] = acc[1].add(e[1]); } }
    acc
}
