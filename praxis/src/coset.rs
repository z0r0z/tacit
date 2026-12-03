//! The point sets of `Qap`, using their shape. The tests' points are n_c cosets d_t H of the subgroup H of order nu, so
//! Z_C(X) = Z_Y(X^nu) with Y running over the n_c values d_t^nu: evaluating or interpolating there is nu small jobs over
//! n_c points and n_c Fourier transforms of size nu, instead of one subproduct tree over n_c nu points. The other points
//! are few and are joined by f = Z_S I_C(v / Z_S) + Z_C I_S(v / Z_C).
use crate::fastpoly::{mul, Poly, Tree};
use ark_ff::{batch_inversion, FftField, Field};
use ark_poly::{EvaluationDomain, Radix2EvaluationDomain};
use std::sync::Arc;

/// what the scheme asks of a set of points
pub trait PointSet<F: FftField>: Send + Sync {
    /// the vanishing polynomial of the points
    fn root(&self) -> &Poly<F>;
    fn eval(&self, f: &Poly<F>) -> Vec<F>;
    /// the polynomial of degree below the number of points taking the given values
    fn interpolate(&self, vals: &[F]) -> Poly<F>;
    /// the Lagrange basis values at a point outside the set
    fn lagrange_at(&self, x: F) -> Vec<F>;
}

impl<F: FftField> PointSet<F> for Tree<F> {
    fn root(&self) -> &Poly<F> { Tree::root(self) }
    fn eval(&self, f: &Poly<F>) -> Vec<F> { Tree::eval(self, f) }
    fn interpolate(&self, vals: &[F]) -> Poly<F> { Tree::interpolate(self, vals) }
    fn lagrange_at(&self, x: F) -> Vec<F> { Tree::lagrange_at(self, x) }
}

/// f(0), ..., f(n-1), on every core
fn par_map<T: Send>(n: usize, f: impl Fn(usize) -> T + Sync) -> Vec<T> {
    let threads = std::thread::available_parallelism().map_or(1, |t| t.get());
    let per = n.div_ceil(threads).max(1);
    std::thread::scope(|s| {
        let hs: Vec<_> = (0..n).step_by(per).map(|lo| {
            let f = &f;
            s.spawn(move || (lo..(lo + per).min(n)).map(f).collect::<Vec<T>>())
        }).collect();
        hs.into_iter().flat_map(|h| h.join().unwrap()).collect()
    })
}

fn horner<F: Field>(c: &[F], x: F) -> F { c.iter().rev().fold(F::zero(), |a, k| a * x + k) }
fn poly<F: Field>(mut v: Vec<F>) -> Poly<F> {
    while v.last().is_some_and(|c| c.is_zero()) { v.pop(); }
    Poly { coeffs: v }
}

/// the points d_t w^e, in the order t nu + e
pub struct Cosets<F: FftField> {
    pub nu: usize,
    shifts: Vec<F>,
    pub pts: Vec<F>,
    domain: Radix2EvaluationDomain<F>,
    /// over y_t = d_t^nu
    y: Tree<F>,
    root: Poly<F>,
}

impl<F: FftField> Cosets<F> {
    pub fn new(nu: usize, shifts: &[F]) -> Self {
        assert!(nu.is_power_of_two() && !shifts.is_empty());
        let domain = Radix2EvaluationDomain::<F>::new(nu).expect("nu divides the order of the field's units");
        assert_eq!(Some(domain.group_gen), F::get_root_of_unity(nu as u64));
        let ys: Vec<F> = shifts.iter().map(|d| d.pow([nu as u64])).collect();
        let mut distinct = std::collections::HashSet::new();
        assert!(ys.iter().all(|v| !v.is_zero() && distinct.insert(*v)), "the cosets are distinct");
        let roots: Vec<F> = domain.elements().collect();
        let pts = shifts.iter().flat_map(|d| roots.iter().map(move |r| *d * r)).collect();
        let y = Tree::new(&ys);
        let mut root = vec![F::zero(); nu * shifts.len() + 1];
        for (k, c) in y.root().coeffs.iter().enumerate() { root[k * nu] = *c; }
        Cosets { nu, shifts: shifts.to_vec(), pts, domain, y, root: poly(root) }
    }
}

impl<F: FftField> PointSet<F> for Cosets<F> {
    fn root(&self) -> &Poly<F> { &self.root }

    fn eval(&self, f: &Poly<F>) -> Vec<F> {
        // f(X) = sum_j X^j f_j(X^nu): first every f_j at every y_t
        let at_y: Vec<Vec<F>> = par_map(self.nu, |j| self.y.eval(&poly(f.coeffs.iter().skip(j).step_by(self.nu).copied().collect())));
        par_map(self.shifts.len(), |t| {
            let mut power = F::one();
            let twisted: Vec<F> = at_y.iter().map(|fj| { let v = fj[t] * power; power *= self.shifts[t]; v }).collect();
            self.domain.fft(&twisted)
        }).concat()
    }

    fn interpolate(&self, vals: &[F]) -> Poly<F> {
        assert_eq!(vals.len(), self.pts.len());
        // on coset t the values are those of sum_j (d_t^j f_j(y_t)) w^{ej}
        let at_y: Vec<Vec<F>> = par_map(self.shifts.len(), |t| {
            let c = self.domain.ifft(&vals[t * self.nu..(t + 1) * self.nu]);
            let inv = self.shifts[t].inverse().unwrap();
            let mut power = F::one();
            c.into_iter().map(|x| { let v = x * power; power *= inv; v }).collect()
        });
        let slices: Vec<Poly<F>> = par_map(self.nu, |j| self.y.interpolate(&at_y.iter().map(|row| row[j]).collect::<Vec<_>>()));
        let mut out = vec![F::zero(); self.pts.len()];
        for (j, fj) in slices.iter().enumerate() {
            for (k, c) in fj.coeffs.iter().enumerate() { out[k * self.nu + j] = *c; }
        }
        poly(out)
    }

    fn lagrange_at(&self, x: F) -> Vec<F> {
        let z = horner(&self.y.root().coeffs, x.pow([self.nu as u64]));
        let mut d: Vec<F> = self.pts.iter().map(|p| x - p).collect();
        batch_inversion(&mut d);
        // 1 / Z_C'(p) = p / (nu y_t Z_Y'(y_t))
        let mut scale: Vec<F> = self.shifts.iter().map(|s| s.pow([self.nu as u64]) * F::from(self.nu as u64)).collect();
        batch_inversion(&mut scale);
        d.iter().enumerate().map(|(i, v)| {
            let t = i / self.nu;
            *v * z * self.pts[i] * scale[t] * self.y.weights()[t]
        }).collect()
    }
}

/// cosets C followed by other points S, none of them in C
pub struct Split<F: FftField> {
    pub c: Arc<Cosets<F>>,
    pub s: Tree<F>,
    /// Z_S at the points of C, and the inverses
    pub s_on_c: Vec<F>,
    s_on_c_inv: Vec<F>,
    c_on_s_inv: Vec<F>,
    root: Poly<F>,
}

impl<F: FftField> Split<F> {
    pub fn new(c: Arc<Cosets<F>>, s: Tree<F>) -> Self {
        let s_on_c = c.eval(s.root());
        let mut s_on_c_inv = s_on_c.clone();
        batch_inversion(&mut s_on_c_inv);
        let nu = c.nu as u64;
        let mut c_on_s_inv = par_map(s.pts.len(), |i| horner(&c.y.root().coeffs, s.pts[i].pow([nu])));
        assert!(c_on_s_inv.iter().all(|v| !v.is_zero()), "no other point lies in a coset");
        batch_inversion(&mut c_on_s_inv);
        let root = mul(&c.root, s.root());
        Split { c, s, s_on_c, s_on_c_inv, c_on_s_inv, root }
    }
}

impl<F: FftField> PointSet<F> for Split<F> {
    fn root(&self) -> &Poly<F> { &self.root }

    fn eval(&self, f: &Poly<F>) -> Vec<F> {
        let mut out = self.c.eval(f);
        out.extend(self.s.eval(f));
        out
    }

    fn interpolate(&self, vals: &[F]) -> Poly<F> {
        let m = self.c.pts.len();
        assert_eq!(vals.len(), m + self.s.pts.len());
        let on_c: Vec<F> = vals[..m].iter().zip(&self.s_on_c_inv).map(|(v, w)| *v * w).collect();
        let on_s: Vec<F> = vals[m..].iter().zip(&self.c_on_s_inv).map(|(v, w)| *v * w).collect();
        let a = mul(self.s.root(), &self.c.interpolate(&on_c));
        let b = mul(&self.c.root, &self.s.interpolate(&on_s));
        &a + &b
    }

    fn lagrange_at(&self, x: F) -> Vec<F> {
        let zs = horner(&self.s.root().coeffs, x);
        let zc = horner(&self.c.y.root().coeffs, x.pow([self.c.nu as u64]));
        // L_p(x) = L_{C,p}(x) Z_S(x) / Z_S(p) on C, and likewise on S
        let mut out: Vec<F> = self.c.lagrange_at(x).iter().zip(&self.s_on_c_inv).map(|(l, w)| *l * zs * w).collect();
        out.extend(self.s.lagrange_at(x).iter().zip(&self.c_on_s_inv).map(|(l, w)| *l * zc * w));
        out
    }
}

/// 1 / Z'(p) for the integers a, a+1, ..., a+m, indexed by p - a: Z'(a+i) = (-1)^{m-i} i! (m-i)!
pub fn consecutive_weights<F: FftField>(m: usize) -> Vec<F> {
    let mut fact = vec![F::one(); m + 1];
    let mut k = F::zero();
    for i in 1..=m { k += F::one(); fact[i] = fact[i - 1] * k; }
    batch_inversion(&mut fact);
    (0..=m).map(|i| { let v = fact[i] * fact[m - i]; if (m - i) % 2 == 0 { v } else { -v } }).collect()
}
