//! The admissibility conditions of the Praxis paper (ePrint 2026/2971, Section 5.4 and Lemma B.7), recomputed from the
//! values a full-size v2 lock header carries, so that a change of parameters, or an encoder that grows, cannot silently
//! leave the extraction theorem (Theorem 5.9) behind.
//!
//! - (P1) D <= J Delta <= D + n and n <= D.
//! - (P2) 3 (L + 3 2^(lambda+1) + 1) <= q, so N_free > 0.
//! - (P3) the inverse theorem's (I1)-(I6) on (q, N, g, theta, beta).
//! - (P4) 24 beta^4 < q^3, and 2 beta < q.
//! - (P5) E(2) <= 2^-lambda and E(2^(lambda+1)) - E(2) <= 1 - 2^-lambda (Definition B.1).
//!
//! Besides: n | q - 1 and T^n - c0 irreducible (Section 5.1), q = 1 mod 2 d_R (MSIS, Definition 3.3), K1 K2 = n/2,
//! K = n/d_R - 1, g the least integer with g^8 >= 2^(4 lambda + 5), g^-4 < theta < 2^-(2 lambda + 1), and 2B + 1 < q.
//!
//! What no condition here certifies is MSIS's hardness, the assumption the theorem reduces to. Lattice estimates (the
//! paper's MATZOV methodology, calibrated to its block size 242 for BN254) give block size about 264, about 2^109.8, at
//! k d_R = 4800 on BLS12-381, against about 2^94.8 at the earlier 4160 (n = 4224); `msis_rows` pins the row count.
//!
//! Floating point: every comparison below has bits of slack except (I5)'s Lambda_1 Gamma_1 < mu q, about half a bit,
//! far above an f64's rounding.

use ark_ff::PrimeField;
use num_bigint::BigUint;
use tacit_praxis::lock::{EXT_C0, TABLE4};

/// the paper's security target
const LAMBDA: i32 = 100;
/// labels are 255 bits on BLS12-381
const LLAB: i32 = 255;
/// the full-size v2 statement (praxis/STATEMENT-v2.md, examples/v2statement.rs): unknowns N and the remainder chunk
/// count J' its header carries (`file::write_header`)
const UNKNOWNS: u64 = 946_277;
const JR: u64 = 8;
/// the same encoding's remainder shape: nu points per remainder constraint and n_c such constraints, which give the QAP
/// degree D = nu n_c + N + 2 (paper, proof of Lemma B.4). They reproduce the measured lock of 2026-12-12
/// (praxis-notes run/bls12-port/full3.log): 366,351,642 G1 and 125,259,338 G2 elements at K1 = 192, K2 = 11.
const NU: u64 = 2048;
const NC: u64 = 4408;

fn q() -> BigUint {
    ark_bls12_381::Fr::MODULUS.into()
}

fn f(x: &BigUint) -> f64 {
    // exact enough: the top 64 bits and the scale
    let bits = x.bits();
    if bits <= 64 {
        return x.iter_u64_digits().next().unwrap_or(0) as f64;
    }
    let top: BigUint = x >> (bits - 64);
    (top.iter_u64_digits().next().unwrap() as f64) * 2f64.powi((bits - 64) as i32)
}

fn lg(x: f64) -> f64 {
    x.log2()
}

/// theta = (2^20 - 1) / 2^221 (Section 2.4: just below 2^-201)
fn theta() -> f64 {
    ((1u64 << 20) - 1) as f64 * 2f64.powi(-221)
}

struct Shape {
    n: u64,
    k1: u64,
    k2: u64,
    j: u64,
    d: u64,
    delta: u64,
}

impl Shape {
    fn of(n: u64, k1: u64, k2: u64, j: u64) -> Self {
        let d = NU * NC + UNKNOWNS + 2;
        Shape { n, k1, k2, j, d, delta: d.div_ceil(j) }
    }
    /// G1 elements of a lock: the f rows, the quotient chunks and the remainder chunks
    fn n1(&self) -> u64 {
        (2 * self.k1 + 1) * (UNKNOWNS + 1) + self.delta + (NU - 1) * NC / JR
    }
    /// G2 elements of a lock, halved: the h legs and their companions
    fn n2(&self) -> u64 {
        6 * self.k2 * (UNKNOWNS + 1) + 3 * self.k2 + (3 * self.n / 2) * (self.j + JR) + 13 * self.n - 8
    }
}

/// Lemma B.7 at b: the least log2 beta that (I6) allows, and the least margin, in bits, of (I5)'s conditions; None if
/// (I1) or (I2) fail
fn inverse_theorem(n_unknowns: f64, lq: f64, g: f64, b: i32) -> Option<(f64, f64)> {
    let r = 20.0f64;
    let eps = 1000.0 * (-99.0 * r * r / 200.0).exp();
    let mu = theta() - 100.0 * eps;
    let xi = (1.0 + 2.0 / g).powi(254);
    // (I1)
    if b < 7 || 2f64.powi(b) > g || lg(g) >= 254.0 {
        return None;
    }
    // (I2)
    if !(eps < mu && g.powi(3) * mu > xi / g) {
        return None;
    }
    let h3 = xi / (g.powi(3) * mu - xi / g);
    // (I3), at their bounds
    let lam1 = 2.0 * 3f64.sqrt() * r * n_unknowns.sqrt();
    let lam2 = 27.0 * (2.0 * std::f64::consts::PI).sqrt() * r * r * n_unknowns;
    let lam3 = 144.0 * (2.0 * std::f64::consts::PI).sqrt() * r.powi(3) * n_unknowns.powf(1.5);
    // (I4), at their bounds
    let g3 = xi * (1.0 + h3 / g);
    let a_inv = mu / (mu - eps);
    let root = |x: f64| x.powf(1.0 / (b - 1) as f64);
    let p2 = root((g.powi(-3) + eps) / mu);
    let p1 = root((g.powi(-2) + 2.0 * eps) / mu);
    let g2 = root(g.powi(-2) / mu).max(a_inv * lam1 * g3 * p2);
    let g1 = root(g.powi(-1) / mu).max(a_inv * (lam1 * g2).max(lam2 * g3) * p1);
    let h1 = g1 / (g * mu);
    let h2 = g2 / (g * g * mu);
    let t = r * g * n_unknowns.sqrt() / 3.0;
    // (I5), as margins in bits
    let margins = [
        lg(mu) + lq - lg(lam1) - lg(g1),
        lg(mu) + lq - lg(lam2) - lg(g2),
        lg(mu) + lq - lg(lam3) - lg(g3),
        lg(mu) + 4.0 * lg(g),
        lq - lg(h1) - lg(t),
        lq - 2.0 - lg(h2) - 2.0 * lg(t),
        lq - lg(54.0) - lg(h3) - 3.0 * lg(t),
    ];
    let least = margins.iter().cloned().fold(f64::INFINITY, f64::min);
    // (I6): H1 <= beta, 2 H2 q <= beta^2, 6 floor(H3) q^2 <= beta^3
    let beta = lg(h1).max((1.0 + lg(h2) + lq) / 2.0).max((lg(6.0 * h3.floor()) + 2.0 * lq) / 3.0);
    Some((beta, least))
}

/// the least beta over every b that meets (I1)-(I5), with that b and its (I5) margin
fn least_beta(n_unknowns: f64, lq: f64, g: f64) -> Option<(f64, i32, f64)> {
    (7..=lg(g) as i32)
        .filter_map(|b| inverse_theorem(n_unknowns, lq, g, b).map(|(beta, m)| (beta, b, m)))
        .filter(|(_, _, m)| *m > 0.0)
        .min_by(|a, b| a.0.partial_cmp(&b.0).unwrap())
}

/// Definition B.1's E(u), for L = L1 + L2 + LT labels
fn e_of(u: f64, l1: f64, l2: f64, lt: f64, epsf: f64, nfree: f64) -> f64 {
    let c2 = |x: f64| x * (x - 1.0) / 2.0;
    let l = l1 + l2 + lt;
    let ncmp = u * l + u * (u + 1.0) / 2.0;
    (c2(l1) + c2(l2) + c2(lt) + l) * epsf
        + ncmp * (theta() + epsf)
        + (c2(l + 3.0 * u) + l + 3.0 * u) * epsf
        + (8.0 * u + 8.0) * epsf
        + (2.0 * l + 4.0 * u + 2.0 * LAMBDA as f64 + 2.0) / nfree
        + 4.0 * u * 2f64.powi(-126)
        + 2f64.powi(-128)
}

#[test]
fn the_shape_reproduces_the_measured_lock() {
    // the 2026-12-12 full-size lock at n = 4224, K1 = 192, K2 = 11, J = 11
    let s = Shape::of(4224, 192, 11, 11);
    assert_eq!(s.d, 9_973_863);
    assert_eq!(s.n1(), 366_351_642, "G1 elements");
    assert_eq!(2 * s.n2(), 125_259_338, "G2 elements");
}

#[test]
fn table4_is_algebraically_admissible() {
    let q = q();
    let p = TABLE4;
    let (n, k1, k2, k, d_r) = (p.n as u64, p.k1 as u64, p.k2 as u64, p.k as u64, p.d_r as u64);
    assert_eq!(k1 * k2, n / 2, "K1 K2 = n/2");
    assert_eq!(k + 1, n / d_r, "K = n/d_R - 1");
    assert_eq!(n % d_r, 0);
    let one = BigUint::from(1u32);
    let qm1 = &q - &one;
    assert_eq!(&qm1 % BigUint::from(n), BigUint::from(0u32), "n | q - 1");
    assert_eq!(&q % BigUint::from(2 * d_r), one, "q = 1 mod 2 d_R");
    // T^n - c0 is irreducible (Lidl-Niederreiter 3.75): for every prime r | n, r | q - 1 and c0 is no r-th power;
    // and q = 1 mod 4 as 4 | n
    let c0 = BigUint::from(EXT_C0);
    let mut m = n;
    let mut r = 2;
    while m > 1 {
        if m % r == 0 {
            assert_eq!(&qm1 % BigUint::from(r), BigUint::from(0u32));
            assert_ne!(c0.modpow(&(&qm1 / BigUint::from(r)), &q), one, "c0 is an {r}-th power");
            while m % r == 0 {
                m /= r;
            }
        }
        r += 1;
    }
    if n % 4 == 0 {
        assert_eq!(&q % BigUint::from(4u32), one);
    }
    // g: the least integer with g^8 >= 2^(4 lambda + 5) (Section 2.4), and g^-4 < theta < 2^-(2 lambda + 1)
    let g = BigUint::from(p.g);
    let target = &one << (4 * LAMBDA as u32 + 5);
    assert!(g.pow(8) >= target && (&g - &one).pow(8) < target, "g is the least with g^8 >= 2^405");
    let gf = p.g as f64;
    assert!(gf.powi(-4) < theta() && theta() < 2f64.powi(-(2 * LAMBDA + 1)));
    // the search's bound: 2B + 1 < q with B = (N + 1)(g + 1)
    let b = BigUint::from(UNKNOWNS + 1) * BigUint::from(p.g + 1);
    assert!(&b * 2u32 + &one < q);
}

#[test]
fn table4_meets_p1_to_p5() {
    let q = q();
    let lq = lg(f(&q));
    let p = TABLE4;
    let s = Shape::of(p.n as u64, p.k1 as u64, p.k2 as u64, p.jq as u64);

    // (P1)
    assert!(s.d <= s.j * s.delta && s.j * s.delta <= s.d + s.n, "D <= J Delta <= D + n");
    assert!(s.n <= s.d, "n <= D");
    assert_eq!(NC % JR, 0, "J' divides n_c");

    // (P2)
    let (l1, l2, lt) = ((s.n1() + 1) as f64, (2 * s.n2() + 1) as f64, 2.0);
    let l = l1 + l2 + lt;
    let big = BigUint::from(3u32) * (BigUint::from(l as u64) + BigUint::from(3u32) * (BigUint::from(1u32) << (LAMBDA as u32 + 1)) + 1u32);
    assert!(big <= q, "(P2)");
    let nfree = 2f64.powi(LLAB) - l - 3.0 * 2f64.powi(LAMBDA + 1) - 1.0;
    assert!(nfree > 0.0);

    // (P3): Lemma B.7 holds for some b, and gives beta
    let n_unknowns = UNKNOWNS as f64;
    let (beta, b, margin) = least_beta(n_unknowns, lq, p.g as f64).expect("(I1)-(I5) hold for some b");
    println!("beta = 2^{beta:.3} at b = {b}; least (I5) margin {margin:.3} bits");
    assert!(margin > 0.25, "(I5) has some slack");
    assert!((187.4..188.0).contains(&beta), "beta near 2^187.6, as re-derived for BLS12-381");
    // (I5) caps the unknowns: some 1.23 million at this q; a lock past that leaves the theorem
    assert!(least_beta(1_300_000.0, lq, p.g as f64).is_none(), "(I5) fails for N = 1.3 million");

    // (P4) and (I6)'s 2 beta < q
    assert!(lg(24.0) + 4.0 * beta < 3.0 * lq, "24 beta^4 < q^3");
    assert!(1.0 + beta < lq, "2 beta < q");

    // (P5)
    let d = s.d as f64;
    let epsf = (3.0 * d + 2.0 * s.n as f64 + 2.0 * s.k1 as f64 + 67.0) / (f(&q) - d);
    let e2 = e_of(2.0, l1, l2, lt, epsf, nfree);
    let diff = e_of(2f64.powi(LAMBDA + 1), l1, l2, lt, epsf, nfree) - e2;
    println!("E(2) = 2^{:.2}, 1 - (E(2^101) - E(2)) = 2^{:.2}", lg(e2), lg(1.0 - diff));
    assert!(lg(e2) <= -(LAMBDA as f64), "E(2) <= 2^-100");
    assert!(diff <= 1.0 - 2f64.powi(-LAMBDA), "E(2^101) - E(2) <= 1 - 2^-100");
}

/// MSIS's row count, which the lattice estimate above rests on: k d_R = 4800 rows (k = 75), not the 4160 of n = 4224
#[test]
fn msis_rows() {
    assert!(TABLE4.k * TABLE4.d_r >= 4800, "k d_R >= 4800");
}
