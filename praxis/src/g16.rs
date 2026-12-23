//! A Groth16 verifier on BN254 as equations modulo its base field (`enc`): there exist A, B, C with A, C on the
//! curve, B in G2 and e(A,B) e(C,-delta) F0 = 1, where F0 = e(alpha,-beta) e(L,-gamma) is fixed with the key and
//! the public inputs.
//!
//! No final exponentiation (Novakovic-Eagen, ePrint 2024/640): in Fp12*/Fp6*, a cyclic group of order p^6+1, the
//! Miller product F passes exactly when F = c^lambda for lambda = 6x+2+p-p^2+p^3, so the witness holds c and the
//! loop multiplies it in. Every factor in Fp6* may be dropped, so a line M is inverted by its conjugate and a step
//! reads f' conj(M) = f^2, which has degree two.
use crate::enc::{Builder, Lin};
use ark_bn254::{g1, g2, Bn254, Config, Fq, Fq12, Fq2, Fr, G1Affine, G2Affine};
use ark_ec::{bn::BnConfig, pairing::Pairing, short_weierstrass::SWCurveConfig, AffineRepr, CurveGroup};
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
        let e = Bn254::multi_pairing([p.a, self.alpha, self.l(public), p.c], [p.b, neg2(self.beta), neg2(self.gamma), neg2(self.delta)]);
        e.0 == Fq12::ONE
    }
}

fn neg2(q: G2Affine) -> G2Affine {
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

/// coefficient i = 2k + j of u^j w^k, with w^6 = xi = 9 + u
pub fn coeffs12(f: Fq12) -> [Fq; 12] {
    let w = [f.c0.c0, f.c1.c0, f.c0.c1, f.c1.c1, f.c0.c2, f.c1.c2];
    std::array::from_fn(|i| if i % 2 == 0 { w[i / 2].c0 } else { w[i / 2].c1 })
}
pub fn from12(c: [Fq; 12]) -> Fq12 {
    let w: [Fq2; 6] = std::array::from_fn(|k| Fq2::new(c[2 * k], c[2 * k + 1]));
    Fq12::new(ark_bn254::Fq6::new(w[0], w[2], w[4]), ark_bn254::Fq6::new(w[1], w[3], w[5]))
}
fn basis(i: usize) -> Fq12 {
    from12(std::array::from_fn(|j| if i == j { Fq::ONE } else { Fq::ZERO }))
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
    fn scale2(&self, a: &L2, s: Fq) -> L2 {
        [self.add(Lin::default(), &a[0], s), self.add(Lin::default(), &a[1], s)]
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
    fn alloc12(&mut self, v: Fq12) -> L12 {
        let c = coeffs12(v);
        std::array::from_fn(|i| self.alloc(c[i]))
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
        std::array::from_fn(|i| if (i / 2) % 2 == 0 { a[i].clone() } else { self.add(Lin::default(), &a[i], -Fq::ONE) })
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
        let out = self.alloc12(value);
        let mut rows: Vec<Prods> = vec![Vec::new(); 12];
        self.prod12(&mut rows, &out, x, Fq::ONE);
        self.prod12(&mut rows, y, z, -Fq::ONE);
        for row in rows {
            self.b.enforce(&row, &Lin::default());
        }
        out
    }

    /// y^2 = x^3 + b on G1
    fn on_g1(&mut self, p: &(Lin, Lin)) {
        let x = self.val(&p.0);
        let xx = self.alloc(x * x);
        let l = self.sub(&Lin::default(), &xx);
        self.b.enforce(&[(p.0.clone(), p.0.clone())], &l);
        let minus_x = self.add(Lin::default(), &p.0, -Fq::ONE);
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

    /// the line through T and Q and T + Q; `out` fixes the result instead of naming a new point
    fn add_points(&mut self, t: &(L2, L2), q: &(L2, L2), out: Option<&(L2, L2)>) -> (L2, (L2, L2)) {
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
        let x3 = match out {
            Some(o) => {
                let l = self.sub2(&minus_sum, &o.0);
                self.eq2(rows, &l);
                o.0.clone()
            }
            None => self.def2(rows, &minus_sum, x3v),
        };
        let mut rows = [Vec::new(), Vec::new()];
        let d = self.sub2(&t.0, &x3);
        self.prod2(&mut rows, &s, &d, Fq::ONE);
        let l = self.scale2(&t.1, -Fq::ONE);
        let y3 = match out {
            Some(o) => {
                let l = self.sub2(&l, &o.1);
                self.eq2(rows, &l);
                o.1.clone()
            }
            None => {
                let v = slope * (x1 - self.val2(&x3)) - y1;
                self.def2(rows, &l, v)
            }
        };
        (s, (x3, y3))
    }

    /// M = l_A l_C for the lines yA - s xA w + (s xT - yT) w^3 through T (slope s) at A, and the constant
    /// line (sd, md) of -delta at C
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

        let xi = Fq2::new(Fq::from(9u64), Fq::ONE);
        let (nuv, muv) = (self.val2(&nu), self.val2(&mu));
        let (ya, xc, yc) = (self.val(&a.1), self.val(&c.0), self.val(&c.1));
        let sdx: L2 = [self.add(Lin::default(), &c.0, sd.c0), self.add(Lin::default(), &c.0, sd.c1)]; // sd xC
        let sdxv = Fq2::new(sd.c0 * xc, sd.c1 * xc);
        let scalar = |x: &Lin| -> L2 { [x.clone(), Lin::default()] };
        let (ya2, yc2) = (scalar(&a.1), scalar(&c.1));
        let md2 = k2(md);

        // w^0: yA yC + xi mu md
        let rows = [vec![(a.1.clone(), c.1.clone())], Vec::new()];
        let l = self.cmul2(xi * md, &mu);
        let m0 = self.def2(rows, &l, Fq2::new(ya * yc, Fq::ZERO) + xi * muv * md);
        // w^1: -(yA sd xC) - nu yC
        let mut rows = [Vec::new(), Vec::new()];
        self.prod2(&mut rows, &ya2, &sdx, -Fq::ONE);
        self.prod2(&mut rows, &yc2, &nu, -Fq::ONE);
        let m1 = self.def2(rows, &k2(Fq2::zero()), -(sdxv * Fq2::new(ya, Fq::ZERO)) - nuv * Fq2::new(yc, Fq::ZERO));
        // w^2: nu sd xC
        let mut rows = [Vec::new(), Vec::new()];
        self.prod2(&mut rows, &nu, &sdx, Fq::ONE);
        let m2 = self.def2(rows, &k2(Fq2::zero()), nuv * sdxv);
        // w^3: yA md + mu yC
        let mut rows = [Vec::new(), Vec::new()];
        self.prod2(&mut rows, &ya2, &md2, Fq::ONE);
        self.prod2(&mut rows, &yc2, &mu, Fq::ONE);
        let m3 = self.def2(rows, &k2(Fq2::zero()), md * Fq2::new(ya, Fq::ZERO) + muv * Fq2::new(yc, Fq::ZERO));
        // w^4: -(nu md) - mu sd xC
        let mut rows = [Vec::new(), Vec::new()];
        self.prod2(&mut rows, &mu, &sdx, -Fq::ONE);
        let l = self.cmul2(-md, &nu);
        let m4 = self.def2(rows, &l, -(nuv * md) - muv * sdxv);

        let mut m = zero12();
        for (k, c) in [m0, m1, m2, m3, m4].into_iter().enumerate() {
            let [c0, c1] = c;
            m[2 * k] = c0;
            m[2 * k + 1] = c1;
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

/// the untwist-Frobenius-twist endomorphism on a constant point
fn psi(q: G2Affine) -> G2Affine {
    let mut x = q.x;
    let mut y = q.y;
    x.frobenius_map_in_place(1);
    y.frobenius_map_in_place(1);
    G2Affine::new_unchecked(x * Config::TWIST_MUL_BY_Q_X, y * Config::TWIST_MUL_BY_Q_Y)
}

fn psi_lin(g: &Gadget, q: &(L2, L2)) -> (L2, L2) {
    let conj = |a: &L2| -> L2 { [a[0].clone(), g.add(Lin::default(), &a[1], -Fq::ONE)] };
    (g.cmul2(Config::TWIST_MUL_BY_Q_X, &conj(&q.0)), g.cmul2(Config::TWIST_MUL_BY_Q_Y, &conj(&q.1)))
}

/// c with c^lambda = f in Fp12*/Fp6*, normalised to c0 + w; None when f does not pass
fn residue(f: Fq12) -> Option<Fq12> {
    let p = p_big();
    let x = BigUint::from(Config::X[0]);
    let r = BigUint::from_bytes_le(&Fr::MODULUS.to_bytes_le());
    let p2 = &p * &p;
    let lambda = &x * 6u32 + 2u32 + &p + &p2 * &p - &p2;
    let order = &p2 * &p2 * &p2 + 1u32;
    let n = &order / &r;
    let d = lambda.modinv(&n)?;
    let c = f.pow(d.to_u64_digits());
    // c = a + b w with a, b in Fp6; modulo Fp6* it is a/b + w
    let b = c.c1.inverse()?;
    let out = Fq12::new(c.c0 * b, ark_bn254::Fq6::ONE);
    let in_fp6 = |y: Fq12| y.c1.is_zero();
    let check = out.pow(lambda.to_u64_digits()) * f.inverse()?;
    in_fp6(check).then_some(out)
}

/// the Miller product of the fixed pairs, e(alpha,-beta) e(L,-gamma)
fn fixed_miller(vk: &Vk, public: &[Fr]) -> Fq12 {
    Bn254::multi_miller_loop([vk.alpha, vk.l(public)], [neg2(vk.beta), neg2(vk.gamma)]).0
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
    let full = Bn254::multi_miller_loop([pr.a, pr.c], [pr.b, neg2(vk.delta)]).0 * f0;
    let cv = residue(full).unwrap_or_else(|| Fq12::new(ark_bn254::Fq6::ONE, ark_bn254::Fq6::ONE));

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
    let res_conj = g.conj12(&res);

    let delta = neg2(vk.delta);
    let mut d = delta;
    let neg_q = (q.0.clone(), g.scale2(&q.1, -Fq::ONE));
    let mut t = q.clone();
    let mut f = res_conj.clone();
    let digits = Config::ATE_LOOP_COUNT;
    assert_eq!(digits[digits.len() - 1], 1);
    for i in (0..digits.len() - 1).rev() {
        let (s, t2) = g.double(&t);
        let (sd, md, d2) = const_line(d, d);
        let m = g.lines(&s, &t, &a, &c, sd, md);
        let conj_m = g.conj12(&m);
        f = g.step(&conj_m, &f.clone(), &f);
        t = t2;
        d = d2;
        if digits[i] != 0 {
            let (other, dq, factor) =
                if digits[i] == 1 { (q.clone(), delta, res_conj.clone()) } else { (neg_q.clone(), neg2(delta), res.clone()) };
            let (s, t2) = g.add_points(&t, &other, None);
            let (sd, md, d2) = const_line(d, dq);
            let m = g.lines(&s, &t, &a, &c, sd, md);
            let conj_m = g.conj12(&m);
            f = g.step(&conj_m, &f, &factor);
            t = t2;
            d = d2;
        }
    }

    // the two Frobenius steps; the second must land on -psi^3(B), which holds exactly when B is in G2
    let q1 = psi_lin(&g, &q);
    let q2 = psi_lin(&g, &q1);
    let q3 = psi_lin(&g, &q2);
    let minus_q2 = (q2.0.clone(), g.scale2(&q2.1, -Fq::ONE));
    let minus_q3 = (q3.0.clone(), g.scale2(&q3.1, -Fq::ONE));
    let d1 = psi(delta);
    let d2n = neg2(psi(d1));

    let (s, t2) = g.add_points(&t, &q1, None);
    let (sd, md, dn) = const_line(d, d1);
    let m = g.lines(&s, &t, &a, &c, sd, md);
    let conj_m = g.conj12(&m);
    let factor = g.frob12(&res_conj, 1);
    f = g.step(&conj_m, &f, &factor);
    t = t2;
    d = dn;

    let (s, _) = g.add_points(&t, &minus_q2, Some(&minus_q3));
    let (sd, md, _) = const_line(d, d2n);
    let m = g.lines(&s, &t, &a, &c, sd, md);
    let conj_m = g.conj12(&m);
    let factor = g.frob12(&res_conj, 3);
    f = g.step(&conj_m, &f, &factor);

    // f frob^2(c) F0 lies in Fp6: its odd powers of w vanish
    let c2 = g.frob12(&res, 2);
    let f0c = coeffs12(f0);
    let f0l: L12 = std::array::from_fn(|i| k1(f0c[i]));
    let mut inner: Vec<Prods> = vec![Vec::new(); 12];
    g.prod12(&mut inner, &c2, &f0l, Fq::ONE);
    // frob^2(c) F0 is linear in c: fold the constant side in
    let rhs: L12 = std::array::from_fn(|k| {
        inner[k].iter().fold(Lin::default(), |acc, (x, y)| acc.add_scaled(x, &y.k, &g.b.p))
    });
    let mut rows: Vec<Prods> = vec![Vec::new(); 12];
    g.prod12(&mut rows, &f, &rhs, Fq::ONE);
    for (k, row) in rows.into_iter().enumerate() {
        if (k / 2) % 2 == 1 {
            g.b.enforce(&row, &Lin::default());
        }
    }
}
