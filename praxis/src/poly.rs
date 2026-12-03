//! Small polynomial helpers over a prime field: naive interpolation and vanishing polynomials. Quadratic in the
//! number of points, which is what the reference layers need; the full scheme uses FFTs over a subgroup.
use ark_ff::PrimeField;
use ark_poly::{univariate::DensePolynomial, DenseUVPolynomial, Polynomial};

pub type Poly<F> = DensePolynomial<F>;

pub fn vanishing<F: PrimeField>(pts: &[F]) -> Poly<F> {
    let mut z = Poly::from_coefficients_vec(vec![F::one()]);
    for p in pts { z = &z * &Poly::from_coefficients_vec(vec![-*p, F::one()]); }
    z
}

/// the polynomial of degree below pts.len() with the given values
pub fn interpolate<F: PrimeField>(pts: &[F], vals: &[F]) -> Poly<F> {
    let z = vanishing(pts);
    let mut acc = Poly::from_coefficients_vec(vec![]);
    for (k, p) in pts.iter().enumerate() {
        if vals[k].is_zero() { continue; }
        let num = divide_by_linear(&z, *p);                 // z / (X - p)
        let denom = num.evaluate(p);
        let scaled = &num * (vals[k] * denom.inverse().unwrap());
        acc = &acc + &scaled;
    }
    acc
}

/// z / (X - p) for z vanishing at p (synthetic division)
pub fn divide_by_linear<F: PrimeField>(z: &Poly<F>, p: F) -> Poly<F> {
    let c = &z.coeffs;
    if c.is_empty() { return Poly::from_coefficients_vec(vec![]); }
    let mut out = vec![F::zero(); c.len() - 1];
    let mut carry = F::zero();
    for i in (1..c.len()).rev() { carry = c[i] + carry * p; out[i - 1] = carry; }
    Poly::from_coefficients_vec(out)
}

/// Lagrange basis values L_p(x) for every p, at a point x outside pts (barycentric)
pub fn lagrange_at<F: PrimeField>(pts: &[F], x: F) -> Vec<F> {
    let zx: F = pts.iter().map(|p| x - p).product();
    pts.iter().enumerate().map(|(k, p)| {
        let w: F = pts.iter().enumerate().filter(|(j, _)| *j != k).map(|(_, q)| *p - q).product();
        zx * ((x - p) * w).inverse().unwrap()
    }).collect()
}
