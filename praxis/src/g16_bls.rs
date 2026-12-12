//! A Groth16 verifier on BLS12-381 as equations modulo its base field (`enc`): there exist A, B, C with A, C on
//! the curve, B in G2 and e(A,B) e(C,-delta) F0 = 1, where F0 = e(alpha,-beta) e(L,-gamma) is fixed with the key and
//! the public inputs.
//!
//! No final exponentiation (Novakovic-Eagen, ePrint 2024/640): in Fp12*/Fp6*, a cyclic group of order p^6+1, the
//! Miller product F passes exactly when F = c^lambda for lambda = p + |x| (r divides it, as p = x mod r), so the
//! witness holds c and the loop multiplies it in. The loop runs over |x| and the curve's x is negative, so the true
//! Miller value is the conjugate of the product of lines, which is its inverse modulo Fp6*. Every factor in Fp6*
//! may be dropped, so a line M is inverted by its conjugate and a step reads f' conj(M) = f^2, of degree two.
//!
//! The twist is an M-twist (b' = 4 xi, xi = 1 + u), untwisted by (x, y) -> (x w^-2, y w^-3). B in G2 is decided at
//! the end of the loop: [|x|]B = -psi(B) exactly when B is in G2 (ePrint 2021/1130, section 4).
//!
//! A and C are only checked to lie on the curve, not in the order-r subgroup. The reduced pairing in its first
//! argument is a power of the Tate pairing, which is trivial on the part of E(Fp) of order prime to r; so A + T
//! passes exactly when A does, and a passing (A, B, C) gives a passing proof inside the subgroups. That is
//! malleability, which a lock does not care about (`tests/g16_bls.rs` checks it).
use crate::enc::{Builder, Lin};
use ark_bls12_381::{g1, g2, Bls12_381, Config, Fq, Fq12, Fq2, Fq6, Fr, G1Affine, G2Affine};
use ark_ec::{bls12::Bls12Config, pairing::Pairing, short_weierstrass::SWCurveConfig, AffineRepr, CurveGroup};
use ark_ff::{AdditiveGroup, BigInteger, Field, PrimeField, Zero};
use num_bigint::BigUint;

pub struct Vk {
    pub alpha: G1Affine,
    pub beta: G2Affine,
    pub gamma: G2Affine,
    pub delta: G2Affine,
    pub ic: Vec<G1Affine>,
}

#[derive(Clone, Copy)]
pub struct Proof {
    pub a: G1Affine,
    pub b: G2Affine,
    pub c: G1Affine,
}

impl Vk {
    pub fn l(&self, public: &[Fr]) -> G1Affine {
        assert_eq!(public.len() + 1, self.ic.len());
        public.iter().zip(&self.ic[1..]).fold(self.ic[0].into_group(), |acc, (x, p)| acc + *p * *x).into_affine()
    }
    pub fn verify(&self, public: &[Fr], p: &Proof) -> bool {
        let e = Bls12_381::multi_pairing([p.a, self.alpha, self.l(public), p.c], [p.b, neg2(self.beta), neg2(self.gamma), neg2(self.delta)]);
        e.0 == Fq12::ONE
    }
}

pub fn neg2(q: G2Affine) -> G2Affine {
    G2Affine::new_unchecked(q.x, -q.y)
}

// ---- native values ----

pub fn p_big() -> BigUint {
    BigUint::from_bytes_le(&Fq::MODULUS.to_bytes_le())
}
fn big(x: Fq) -> BigUint {
    BigUint::from_bytes_le(&x.into_bigint().to_bytes_le())
}
fn fq(x: &BigUint) -> Fq {
    Fq::from_le_bytes_mod_order(&x.to_bytes_le())
}

/// coefficient i = 2k + j of u^j w^k, with w^2 = v, v^3 = xi = 1 + u
pub fn coeffs12(f: Fq12) -> [Fq; 12] {
    let w = [f.c0.c0, f.c1.c0, f.c0.c1, f.c1.c1, f.c0.c2, f.c1.c2];
    std::array::from_fn(|i| if i % 2 == 0 { w[i / 2].c0 } else { w[i / 2].c1 })
}
pub fn from12(c: [Fq; 12]) -> Fq12 {
    let w: [Fq2; 6] = std::array::from_fn(|k| Fq2::new(c[2 * k], c[2 * k + 1]));
    Fq12::new(Fq6::new(w[0], w[2], w[4]), Fq6::new(w[1], w[3], w[5]))
}
fn basis(i: usize) -> Fq12 {
    from12(std::array::from_fn(|j| if i == j { Fq::ONE } else { Fq::ZERO }))
}
fn xi() -> Fq2 {
    Fq2::new(Fq::ONE, Fq::ONE)
}
/// |x|, the loop count
pub fn loop_count() -> u64 {
    assert!(Config::X_IS_NEGATIVE && Config::X.len() == 1);
    Config::X[0]
}

/// w^k (1 - p), which lies in Fp2: psi multiplies the conjugated coordinates by it (k = 2 for x, 3 for y)
fn psi_coeff(k: usize) -> Fq2 {
    let w = basis(2);
    let mut wp = w;
    wp.frobenius_map_in_place(1);
    let v = w.pow([k as u64]) * wp.pow([k as u64]).inverse().unwrap();
    let c = coeffs12(v);
    assert!(c[2..].iter().all(|x| x.is_zero()), "psi coefficient outside Fp2");
    Fq2::new(c[0], c[1])
}

/// untwist, Frobenius, twist
pub fn psi(q: G2Affine) -> G2Affine {
    let (mut x, mut y) = (q.x, q.y);
    x.frobenius_map_in_place(1);
    y.frobenius_map_in_place(1);
    G2Affine::new_unchecked(x * psi_coeff(2), y * psi_coeff(3))
}

// ---- linear forms of the extension fields ----

pub type L2 = [Lin; 2];
pub type L12 = [Lin; 12];
type Prods = Vec<(Lin, Lin)>;

fn zero12() -> L12 {
    std::array::from_fn(|_| Lin::default())
}
fn k1(x: Fq) -> Lin {
    Lin::constant(big(x))
}
fn k2(x: Fq2) -> L2 {
    [k1(x.c0), k1(x.c1)]
}

struct Gadget<'a> {
    b: &'a mut Builder<Fr>,
    /// mul[i][j] = coefficients of e_i e_j
    mul: Vec<Vec<[Fq; 12]>>,
}

impl Gadget<'_> {
    fn val(&self, l: &Lin) -> Fq {
        fq(&self.b.eval(l))
    }
    fn val2(&self, l: &L2) -> Fq2 {
        Fq2::new(self.val(&l[0]), self.val(&l[1]))
    }
    fn val12(&self, l: &L12) -> Fq12 {
        from12(std::array::from_fn(|i| self.val(&l[i])))
    }
    /// acc + s * l
    fn add(&self, acc: Lin, l: &Lin, s: Fq) -> Lin {
        acc.add_scaled(l, &big(s), &self.b.p)
    }
    fn sub(&self, a: &Lin, b: &Lin) -> Lin {
        self.add(a.clone(), b, -Fq::ONE)
    }
    fn sub2(&self, a: &L2, b: &L2) -> L2 {
        [self.sub(&a[0], &b[0]), self.sub(&a[1], &b[1])]
    }
    fn scale(&self, a: &Lin, s: Fq) -> Lin {
        self.add(Lin::default(), a, s)
    }
    fn scale2(&self, a: &L2, s: Fq) -> L2 {
        [self.scale(&a[0], s), self.scale(&a[1], s)]
    }
    /// (constant in Fp2) * a, linear
    fn cmul2(&self, k: Fq2, a: &L2) -> L2 {
        // u^2 = -1
        [self.add(self.add(Lin::default(), &a[0], k.c0), &a[1], -k.c1), self.add(self.add(Lin::default(), &a[0], k.c1), &a[1], k.c0)]
    }
    fn alloc(&mut self, v: Fq) -> Lin {
        Lin::word(self.b.alloc(&big(v)))
    }
    fn alloc2(&mut self, v: Fq2) -> L2 {
        [self.alloc(v.c0), self.alloc(v.c1)]
    }

    /// the two rows of s * a b as products (the limb side is a)
    fn prod2(&self, rows: &mut [Prods; 2], a: &L2, b: &L2, s: Fq) {
        let t = |l: &Lin, s: Fq| self.add(Lin::default(), l, s);
        rows[0].push((a[0].clone(), t(&b[0], s)));
        rows[0].push((a[1].clone(), t(&b[1], -s)));
        rows[1].push((a[0].clone(), t(&b[1], s)));
        rows[1].push((a[1].clone(), t(&b[0], s)));
    }
    /// enforce sum of the Fp2 products + l = 0
    fn eq2(&mut self, rows: [Prods; 2], l: &L2) {
        let [r0, r1] = rows;
        self.b.enforce(&r0, &l[0]);
        self.b.enforce(&r1, &l[1]);
    }
    /// a new Fp2 element equal to sum of the products + l
    fn def2(&mut self, mut rows: [Prods; 2], l: &L2, value: Fq2) -> L2 {
        let out = self.alloc2(value);
        let l = self.sub2(l, &out);
        rows[0].retain(|(a, b)| !is_zero(a) && !is_zero(b));
        rows[1].retain(|(a, b)| !is_zero(a) && !is_zero(b));
        self.eq2(rows, &l);
        out
    }
    /// a linear form is zero
    fn eq0(&mut self, l: &Lin) {
        self.b.enforce(&[], l);
    }

    /// the twelve rows of s * a b
    fn prod12(&self, rows: &mut [Prods], a: &L12, b: &L12, s: Fq) {
        for (k, row) in rows.iter_mut().enumerate() {
            for i in 0..12 {
                if is_zero(&a[i]) {
                    continue;
                }
                let mut f = Lin::default();
                for j in 0..12 {
                    let t = self.mul[i][j][k];
                    if !t.is_zero() {
                        f = self.add(f, &b[j], t * s);
                    }
                }
                if !is_zero(&f) {
                    row.push((a[i].clone(), f));
                }
            }
        }
    }
    fn conj12(&self, a: &L12) -> L12 {
        std::array::from_fn(|i| if (i / 2) % 2 == 0 { a[i].clone() } else { self.scale(&a[i], -Fq::ONE) })
    }
    /// x -> x^(p^n), linear over Fp
    fn frob12(&self, a: &L12, n: usize) -> L12 {
        let mut out = zero12();
        for i in 0..12 {
            let mut e = basis(i);
            e.frobenius_map_in_place(n);
            let c = coeffs12(e);
            for k in 0..12 {
                if !c[k].is_zero() {
                    out[k] = self.add(std::mem::take(&mut out[k]), &a[i], c[k]);
                }
            }
        }
        out
    }

    /// a new f' with f' x = y z (both sides of degree two)
    fn step(&mut self, x: &L12, y: &L12, z: &L12) -> L12 {
        let xv = self.val12(x);
        let value = self.val12(y) * self.val12(z) * xv.inverse().unwrap_or(Fq12::ZERO);
        let c = coeffs12(value);
        let out: L12 = std::array::from_fn(|i| Lin::word(self.b.alloc(&big(c[i]))));
        let mut rows: Vec<Prods> = vec![Vec::new(); 12];
        self.prod12(&mut rows, &out, x, Fq::ONE);
        self.prod12(&mut rows, y, z, -Fq::ONE);
        for row in rows {
            self.b.enforce(&row, &Lin::default());
        }
        out
    }

    /// y^2 = x^3 + b on G1's curve
    fn on_g1(&mut self, p: &(Lin, Lin)) {
        let x = self.val(&p.0);
        let xx = self.alloc(x * x);
        let l = self.sub(&Lin::default(), &xx);
        self.b.enforce(&[(p.0.clone(), p.0.clone())], &l);
        let minus_x = self.scale(&p.0, -Fq::ONE);
        self.b.enforce(&[(p.1.clone(), p.1.clone()), (xx, minus_x)], &k1(-g1::Config::COEFF_B));
    }
    /// y^2 = x^3 + b' on the twist
    fn on_g2(&mut self, q: &(L2, L2)) {
        let x = self.val2(&q.0);
        let mut rows = [Vec::new(), Vec::new()];
        self.prod2(&mut rows, &q.0, &q.0, Fq::ONE);
        let xx = self.def2(rows, &k2(Fq2::zero()), x * x);
        let mut rows = [Vec::new(), Vec::new()];
        self.prod2(&mut rows, &q.1, &q.1, Fq::ONE);
        self.prod2(&mut rows, &xx, &q.0, -Fq::ONE);
        self.eq2(rows, &k2(-g2::Config::COEFF_B));
    }

    /// the tangent at T and 2T. (y = 0 leaves no slope: the twist has odd order.)
    fn double(&mut self, t: &(L2, L2)) -> (L2, (L2, L2)) {
        let (x, y) = (self.val2(&t.0), self.val2(&t.1));
        let slope = x * x * Fq2::from(3u64) * y.double().inverse().unwrap_or(Fq2::zero());
        let s = self.alloc2(slope);
        let mut rows = [Vec::new(), Vec::new()];
        let two_y = self.scale2(&t.1, Fq::from(2u64));
        self.prod2(&mut rows, &s, &two_y, Fq::ONE);
        self.prod2(&mut rows, &t.0, &t.0, -Fq::from(3u64));
        self.eq2(rows, &k2(Fq2::zero()));
        let x3v = slope * slope - x.double();
        let mut rows = [Vec::new(), Vec::new()];
        self.prod2(&mut rows, &s, &s, Fq::ONE);
        let l = self.scale2(&t.0, -Fq::from(2u64));
        let x3 = self.def2(rows, &l, x3v);
        let mut rows = [Vec::new(), Vec::new()];
        let d = self.sub2(&t.0, &x3);
        self.prod2(&mut rows, &s, &d, Fq::ONE);
        let l = self.scale2(&t.1, -Fq::ONE);
        let y3 = self.def2(rows, &l, slope * (x - x3v) - y);
        (s, (x3, y3))
    }

    /// the line through T and Q and T + Q
    fn add_points(&mut self, t: &(L2, L2), q: &(L2, L2)) -> (L2, (L2, L2)) {
        let (x1, y1, x2, y2) = (self.val2(&t.0), self.val2(&t.1), self.val2(&q.0), self.val2(&q.1));
        // x1 != x2, so the slope is not free
        let dx = self.sub2(&q.0, &t.0);
        let inv = (x2 - x1).inverse().unwrap_or(Fq2::zero());
        let i = self.alloc2(inv);
        let mut rows = [Vec::new(), Vec::new()];
        self.prod2(&mut rows, &i, &dx, Fq::ONE);
        self.eq2(rows, &k2(-Fq2::ONE));
        let slope = (y2 - y1) * inv;
        let s = self.alloc2(slope);
        let mut rows = [Vec::new(), Vec::new()];
        self.prod2(&mut rows, &s, &dx, Fq::ONE);
        let l = self.sub2(&t.1, &q.1);
        self.eq2(rows, &l);
        let x3v = slope * slope - x1 - x2;
        let sum = [self.add(t.0[0].clone(), &q.0[0], Fq::ONE), self.add(t.0[1].clone(), &q.0[1], Fq::ONE)];
        let minus_sum = self.scale2(&sum, -Fq::ONE);
        let mut rows = [Vec::new(), Vec::new()];
        self.prod2(&mut rows, &s, &s, Fq::ONE);
        let x3 = self.def2(rows, &minus_sum, x3v);
        let mut rows = [Vec::new(), Vec::new()];
        let d = self.sub2(&t.0, &x3);
        self.prod2(&mut rows, &s, &d, Fq::ONE);
        let l = self.scale2(&t.1, -Fq::ONE);
        let y3 = self.def2(rows, &l, slope * (x1 - x3v) - y1);
        (s, (x3, y3))
    }

    /// M = l_A l_C. On the M-twist the line through T (slope s) evaluated at P is, times xi,
    /// xi yP + (s xT - yT) w^3 - s xP w^5; at C the line of -delta is the constant (sd, md) one.
    fn lines(&mut self, s: &L2, t: &(L2, L2), a: &(Lin, Lin), c: &(Lin, Lin), sd: Fq2, md: Fq2) -> L12 {
        let (sv, xa) = (self.val2(s), self.val(&a.0));
        // nu = s xA
        let mut rows = [Vec::new(), Vec::new()];
        rows[0].push((a.0.clone(), s[0].clone()));
        rows[1].push((a.0.clone(), s[1].clone()));
        let nu = self.def2(rows, &k2(Fq2::zero()), Fq2::new(sv.c0 * xa, sv.c1 * xa));
        // mu = s xT - yT
        let mut rows = [Vec::new(), Vec::new()];
        self.prod2(&mut rows, s, &t.0, Fq::ONE);
        let minus_y = self.scale2(&t.1, -Fq::ONE);
        let muv = sv * self.val2(&t.0) - self.val2(&t.1);
        let mu = self.def2(rows, &minus_y, muv);

        // xi = 1 + u, so xi y = y + y u
        let mut la = zero12();
        la[0] = a.1.clone();
        la[1] = a.1.clone();
        la[6] = mu[0].clone();
        la[7] = mu[1].clone();
        la[10] = self.scale(&nu[0], -Fq::ONE);
        la[11] = self.scale(&nu[1], -Fq::ONE);
        let mut lc = zero12();
        lc[0] = c.1.clone();
        lc[1] = c.1.clone();
        lc[6] = k1(md.c0);
        lc[7] = k1(md.c1);
        lc[10] = self.scale(&c.0, -sd.c0);
        lc[11] = self.scale(&c.0, -sd.c1);

        let value = coeffs12(self.val12(&la) * self.val12(&lc));
        let mut rows: Vec<Prods> = vec![Vec::new(); 12];
        self.prod12(&mut rows, &la, &lc, Fq::ONE);
        let mut m = zero12();
        for (k, row) in rows.into_iter().enumerate() {
            if row.is_empty() {
                assert!(value[k].is_zero());
                continue;
            }
            m[k] = self.alloc(value[k]);
            let l = self.scale(&m[k], -Fq::ONE);
            self.b.enforce(&row, &l);
        }
        m
    }
}

fn is_zero(l: &Lin) -> bool {
    l.terms.is_empty() && l.k == BigUint::default()
}

/// the slope and offset of the line through two constant points, and their sum
fn const_line(t: G2Affine, q: G2Affine) -> (Fq2, Fq2, G2Affine) {
    let s = if t == q { (t.x * t.x * Fq2::from(3u64)) * t.y.double().inverse().unwrap() } else { (q.y - t.y) * (q.x - t.x).inverse().unwrap() };
    (s, s * t.x - t.y, (t.into_group() + q).into_affine())
}

fn psi_lin(g: &Gadget, q: &(L2, L2)) -> (L2, L2) {
    let conj = |a: &L2| -> L2 { [a[0].clone(), g.scale(&a[1], -Fq::ONE)] };
    (g.cmul2(psi_coeff(2), &conj(&q.0)), g.cmul2(psi_coeff(3), &conj(&q.1)))
}

/// lambda = p + |x|
pub fn lambda() -> BigUint {
    p_big() + BigUint::from(loop_count())
}

/// c with c^lambda = f in Fp12*/Fp6*, normalised to c0 + w; None when f does not pass
pub fn residue(f: Fq12) -> Option<Fq12> {
    let p = p_big();
    let r = BigUint::from_bytes_le(&Fr::MODULUS.to_bytes_le());
    let lambda = lambda();
    let p2 = &p * &p;
    let order = &p2 * &p2 * &p2 + 1u32;
    let n = &order / &r;
    let d = lambda.modinv(&n)?;
    let c = f.pow(d.to_u64_digits());
    // c = a + b w with a, b in Fp6; modulo Fp6* it is a/b + w
    let b = c.c1.inverse()?;
    let out = Fq12::new(c.c0 * b, Fq6::ONE);
    let in_fp6 = |y: Fq12| y.c1.is_zero();
    let check = out.pow(lambda.to_u64_digits()) * f.inverse()?;
    in_fp6(check).then_some(out)
}

/// the Miller product of the fixed pairs, e(alpha,-beta) e(L,-gamma)
fn fixed_miller(vk: &Vk, public: &[Fr]) -> Fq12 {
    Bls12_381::multi_miller_loop([vk.alpha, vk.l(public)], [neg2(vk.beta), neg2(vk.gamma)]).0
}

/// Add the verifier of `vk` at `public` to `b`. The constraints depend on `vk` and `public` only; `proof` fills the
/// assignment (without one, or with one that does not verify, the assignment fails somewhere).
pub fn encode(b: &mut Builder<Fr>, vk: &Vk, public: &[Fr], proof: Option<&Proof>) {
    assert_eq!(b.p, p_big());
    let mul = (0..12).map(|i| (0..12).map(|j| coeffs12(basis(i) * basis(j))).collect()).collect();
    let mut g = Gadget { b, mul };
    let f0 = fixed_miller(vk, public);
    let stand_in = Proof { a: G1Affine::generator(), b: G2Affine::generator(), c: G1Affine::generator() };
    let pr = proof.copied().unwrap_or(stand_in);
    let full = Bls12_381::multi_miller_loop([pr.a, pr.c], [pr.b, neg2(vk.delta)]).0 * f0;
    let cv = residue(full).unwrap_or_else(|| Fq12::new(Fq6::ONE, Fq6::ONE));

    let a = (g.alloc(pr.a.x), g.alloc(pr.a.y));
    let q = (g.alloc2(pr.b.x), g.alloc2(pr.b.y));
    let c = (g.alloc(pr.c.x), g.alloc(pr.c.y));
    g.on_g1(&a);
    g.on_g1(&c);
    g.on_g2(&q);

    // the residue witness c = c0 + w, c0 in Fp6 (the even powers of w)
    let cc = coeffs12(cv);
    let mut res = zero12();
    for i in 0..12 {
        if (i / 2) % 2 == 0 {
            res[i] = g.alloc(cc[i]);
        }
    }
    res[2] = k1(Fq::ONE);

    // f runs through (product of lines) c^k for the prefix k of |x|
    let x = loop_count();
    let top = 63 - x.leading_zeros() as usize;
    let delta = neg2(vk.delta);
    let mut d = delta;
    let mut t = q.clone();
    let mut f = res.clone();
    for i in (0..top).rev() {
        let (s, t2) = g.double(&t);
        let (sd, md, d2) = const_line(d, d);
        let m = g.lines(&s, &t, &a, &c, sd, md);
        let conj_m = g.conj12(&m);
        f = g.step(&conj_m, &f.clone(), &f);
        t = t2;
        d = d2;
        if (x >> i) & 1 == 1 {
            let (s, t2) = g.add_points(&t, &q);
            let (sd, md, d2) = const_line(d, delta);
            let m = g.lines(&s, &t, &a, &c, sd, md);
            let conj_m = g.conj12(&m);
            f = g.step(&conj_m, &f, &res);
            t = t2;
            d = d2;
        }
    }

    // T = [|x|]B must be -psi(B): B is in G2
    let pq = psi_lin(&g, &q);
    for j in 0..2 {
        let lx = g.sub(&t.0[j], &pq.0[j]);
        g.eq0(&lx);
        let ly = g.add(t.1[j].clone(), &pq.1[j], Fq::ONE);
        g.eq0(&ly);
    }

    // conj(lines) F0 = c^(p + |x|) modulo Fp6*, i.e. f frob(c) conj(F0) lies in Fp6: its odd powers of w vanish
    let c1 = g.frob12(&res, 1);
    let mut f0n = f0;
    f0n.conjugate_in_place();
    let f0c = coeffs12(f0n);
    let f0l: L12 = std::array::from_fn(|i| k1(f0c[i]));
    let mut inner: Vec<Prods> = vec![Vec::new(); 12];
    g.prod12(&mut inner, &c1, &f0l, Fq::ONE);
    // frob(c) conj(F0) is linear in c: fold the constant side in
    let rhs: L12 = std::array::from_fn(|k| inner[k].iter().fold(Lin::default(), |acc, (x, y)| acc.add_scaled(x, &y.k, &g.b.p)));
    let mut rows: Vec<Prods> = vec![Vec::new(); 12];
    g.prod12(&mut rows, &f, &rhs, Fq::ONE);
    for (k, row) in rows.into_iter().enumerate() {
        if (k / 2) % 2 == 1 {
            g.b.enforce(&row, &Lin::default());
        }
    }
}
