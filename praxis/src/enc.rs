//! Equations modulo a foreign prime p as a Boolean quadratic system over F_q (the base for encoding a Groth16
//! verifier, whose field is not the one Praxis encrypts over).
//!
//! An element of F_p is a word of bitlen(p) Boolean unknowns; it need not be below p. An equation
//! sum_k X_k Y_k + L = 0 (mod p), X, Y, L linear over words, becomes an integer identity I = V - K p = 0, where V
//! splits one side of each product into limbs and reduces every constant into [0, p). I = 0 is enforced exactly by
//! two constraints: I = 0 in F_q, and the same expression with its constants reduced mod 2^s equal to 2^s * c for a
//! range-bounded c. Then I is divisible by q 2^s, and |I| < q 2^s, so I = 0. The builder computes both bounds from
//! the constants and refuses an equation they do not cover.
use crate::system::{Constraint, SVec, System};
use ark_ff::PrimeField;
use num_bigint::BigUint;
use std::collections::BTreeMap;

/// a word: `len` consecutive unknowns from `start`, least significant first
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub struct Word {
    pub start: usize,
    pub len: usize,
}

/// a linear form over words with constants in F_p: sum_w c_w w + k
#[derive(Clone, Debug, Default)]
pub struct Lin {
    pub terms: BTreeMap<Word, BigUint>,
    pub k: BigUint,
}

impl Lin {
    pub fn word(w: Word) -> Self {
        Lin { terms: BTreeMap::from([(w, BigUint::from(1u32))]), k: BigUint::default() }
    }
    pub fn constant(k: BigUint) -> Self {
        Lin { terms: BTreeMap::new(), k }
    }
    /// self + s * other, reduced mod p
    pub fn add_scaled(mut self, other: &Lin, s: &BigUint, p: &BigUint) -> Self {
        for (w, c) in &other.terms {
            let e = self.terms.entry(*w).or_default();
            *e = (&*e + c * s) % p;
        }
        self.k = (&self.k + &other.k * s) % p;
        self.terms.retain(|_, c| *c != BigUint::default());
        self
    }
}

pub struct Builder<F: PrimeField> {
    pub p: BigUint,
    /// bits of a word
    pub bits: usize,
    /// bits of a limb of the limb side
    pub limb: usize,
    /// the assignment so far, w_0 = 1 first
    pub values: Vec<bool>,
    pub constraints: Vec<Constraint<F>>,
    /// false: check each constraint against the assignment as it is made, count it and drop it
    pub keep: bool,
    pub stats: Stats,
}

#[derive(Clone, Debug, Default)]
pub struct Stats {
    pub equations: usize,
    pub constraints: usize,
    pub products_max: usize,
    pub nonzeros: u64,
    /// constraints the assignment does not satisfy (counted only when they are dropped)
    pub unsatisfied: usize,
}

/// a bit form with integer coefficients: (unknown, coefficient), unknown 0 being the constant
type IForm = Vec<(usize, BigUint)>;

impl<F: PrimeField> Builder<F> {
    pub fn new(p: BigUint, limb: usize) -> Self {
        let bits = p.bits() as usize;
        assert!(limb >= 1 && limb <= bits && limb < 64);
        Builder { p, bits, limb, values: vec![true], constraints: Vec::new(), keep: true, stats: Stats::default() }
    }

    pub fn unknowns(&self) -> usize {
        self.values.len() - 1
    }

    /// `len` new unknowns holding `v` (its low bits if it does not fit)
    pub fn alloc_bits(&mut self, v: &BigUint, len: usize) -> Word {
        let start = self.values.len();
        self.values.extend((0..len).map(|i| v.bit(i as u64)));
        Word { start, len }
    }

    /// a new element of F_p
    pub fn alloc(&mut self, v: &BigUint) -> Word {
        let b = self.bits;
        self.alloc_bits(v, b)
    }

    /// the integer a word holds
    pub fn int(&self, w: Word) -> BigUint {
        (0..w.len).rev().fold(BigUint::default(), |acc, i| (acc << 1u32) + BigUint::from(self.values[w.start + i] as u32))
    }

    pub fn eval(&self, l: &Lin) -> BigUint {
        l.terms.iter().fold(l.k.clone(), |acc, (w, c)| acc + c * self.int(*w)) % &self.p
    }

    /// the bit form of `l` scaled by 2^shift, every coefficient reduced into [0, p)
    fn bit_form(&self, l: &Lin, shift: usize) -> IForm {
        let mut out = IForm::new();
        let k = (&l.k << shift) % &self.p;
        if k != BigUint::default() {
            out.push((0, k));
        }
        for (w, c) in &l.terms {
            let mut v = (c << shift) % &self.p;
            for i in 0..w.len {
                if v != BigUint::default() {
                    out.push((w.start + i, v.clone()));
                }
                v <<= 1u32;
                if v >= self.p {
                    v -= &self.p;
                }
            }
        }
        out
    }

    fn emit(&mut self, k: Constraint<F>) {
        self.stats.constraints += 1;
        self.stats.products_max = self.stats.products_max.max(k.products.len());
        self.stats.nonzeros += (k.c.len() + k.products.iter().map(|(a, b)| a.len() + b.len()).sum::<usize>()) as u64;
        if self.keep {
            self.constraints.push(k);
            return;
        }
        let at = |v: &[(usize, F)]| v.iter().filter(|(i, _)| self.values[*i]).map(|(_, x)| *x).sum::<F>();
        if k.products.iter().map(|(a, b)| at(a) * at(b)).sum::<F>() != at(&k.c) {
            self.stats.unsatisfied += 1;
        }
    }

    fn form_value(&self, f: &IForm) -> BigUint {
        f.iter().filter(|(i, _)| self.values[*i]).map(|(_, c)| c).sum()
    }

    /// enforce sum_k X_k Y_k + l = 0 (mod p)
    pub fn enforce(&mut self, products: &[(Lin, Lin)], l: &Lin) {
        self.stats.equations += 1;
        let zero = BigUint::default();
        let one = BigUint::from(1u32);
        // gather by limb-side word: sum_w w * F_w + rest
        let mut by_word: BTreeMap<Word, Lin> = BTreeMap::new();
        let mut rest = l.clone();
        for (x, y) in products {
            for (w, c) in &x.terms {
                let f = std::mem::take(by_word.entry(*w).or_default());
                by_word.insert(*w, f.add_scaled(y, c, &self.p));
            }
            rest = rest.add_scaled(y, &x.k, &self.p);
        }
        // the products: (limb j of w, the form 2^{limb j} F_w)
        let mut prods: Vec<(Vec<(usize, u64)>, IForm)> = Vec::new();
        for (w, f) in &by_word {
            for lo in (0..w.len).step_by(self.limb) {
                let a: Vec<(usize, u64)> = (lo..w.len.min(lo + self.limb)).map(|i| (w.start + i, 1u64 << (i - lo))).collect();
                let b = self.bit_form(f, lo);
                if !b.is_empty() {
                    prods.push((a, b));
                }
            }
        }
        let lin = self.bit_form(&rest, 0);
        let amax = |a: &[(usize, u64)]| BigUint::from(a.iter().map(|(_, c)| c).sum::<u64>());
        let total = |f: &IForm| f.iter().map(|(_, c)| c).sum::<BigUint>();

        // the quotient: V is in [0, max_v]
        let max_v: BigUint = prods.iter().map(|(a, b)| amax(a) * total(b)).sum::<BigUint>() + total(&lin);
        let v: BigUint = prods
            .iter()
            .map(|(a, b)| BigUint::from(a.iter().filter(|(i, _)| self.values[*i]).map(|(_, c)| c).sum::<u64>()) * self.form_value(b))
            .sum::<BigUint>()
            + self.form_value(&lin);
        let k_bits = (&max_v / &self.p).bits() as usize;
        let quotient = &v / &self.p;
        let k = self.alloc_bits(&quotient, k_bits);

        // the least s with q 2^s above |I|
        let q = BigUint::from_bytes_le(&{
            use ark_ff::BigInteger;
            F::MODULUS.to_bytes_le()
        });
        let k_max = (&one << k_bits) - &one;
        let max_abs = max_v.clone().max(&k_max * &self.p);
        let mut s = 0usize;
        while (&q << s) <= max_abs {
            s += 1;
        }
        let mask = (&one << s) - &one;
        let low = |f: &IForm| -> IForm { f.iter().map(|(i, c)| (*i, c & &mask)).filter(|(_, c)| *c != zero).collect() };

        let to_f = |c: &BigUint| F::from_le_bytes_mod_order(&c.to_bytes_le());
        let sparse = |f: &IForm| -> SVec<F> { f.iter().map(|(i, c)| (*i, to_f(c))).collect() };
        let a_sparse = |a: &[(usize, u64)]| -> SVec<F> { a.iter().map(|(i, c)| (*i, F::from(*c))).collect() };
        // sum of products = w_0 (m K - lin + extra)
        let rhs = |m: &BigUint, lin: &IForm, extra: Vec<(usize, F)>| -> SVec<F> {
            let mut c: BTreeMap<usize, F> = BTreeMap::new();
            for i in 0..k.len {
                *c.entry(k.start + i).or_insert(F::zero()) += to_f(&(m << i));
            }
            for (i, v) in lin {
                *c.entry(*i).or_insert(F::zero()) -= to_f(v);
            }
            for (i, v) in extra {
                *c.entry(i).or_insert(F::zero()) += v;
            }
            c.into_iter().filter(|(_, v)| !v.is_zero()).collect()
        };
        let row = |parts: Vec<(SVec<F>, SVec<F>)>, c: SVec<F>| Constraint {
            products: if parts.is_empty() { vec![(Vec::new(), Vec::new())] } else { parts },
            c,
        };

        let main = row(prods.iter().map(|(a, b)| (a_sparse(a), sparse(b))).collect(), rhs(&self.p, &lin, Vec::new()));
        self.emit(main);
        if s == 0 {
            return; // |I| < q: the F_q equation is already exact
        }

        let low_prods: Vec<(Vec<(usize, u64)>, IForm)> = prods.iter().map(|(a, b)| (a.clone(), low(b))).filter(|(_, b)| !b.is_empty()).collect();
        let low_lin = low(&lin);
        let p_low = &self.p & &mask;
        let u_low: BigUint = low_prods.iter().map(|(a, b)| amax(a) * total(b)).sum::<BigUint>() + total(&low_lin);
        let neg = &k_max * &p_low;
        let offset = (&neg + &mask) >> s;
        let c_max = &offset + (&u_low >> s);
        let c_bits = c_max.bits() as usize;
        // low check exact over Z: both ends of I_low - 2^s c lie inside (-q, q)
        let c_top = (&one << c_bits) - &one;
        assert!(&u_low + (&offset << s) < q, "low check wraps q (positive end): use a smaller limb");
        assert!(&neg + ((&c_top - &offset) << s) < q, "low check wraps q (negative end): use a smaller limb");

        let i_low_pos: BigUint = low_prods
            .iter()
            .map(|(a, b)| BigUint::from(a.iter().filter(|(i, _)| self.values[*i]).map(|(_, c)| c).sum::<u64>()) * self.form_value(b))
            .sum::<BigUint>()
            + self.form_value(&low_lin);
        let k_val = self.int(k);
        let shifted = &i_low_pos + (&offset << s);
        let sub = &k_val * &p_low;
        let carry = if shifted >= sub { (shifted - sub) >> s } else { BigUint::default() };
        let c = self.alloc_bits(&carry, c_bits);
        let mut extra: Vec<(usize, F)> = (0..c.len).map(|i| (c.start + i, to_f(&(&one << (s + i))))).collect();
        extra.push((0, -to_f(&(&offset << s))));
        let row_low = row(low_prods.iter().map(|(a, b)| (a_sparse(a), sparse(b))).collect(), rhs(&p_low, &low_lin, extra));
        self.emit(row_low);
    }

    /// a new word z = x y mod p
    pub fn mul(&mut self, x: &Lin, y: &Lin) -> Word {
        let v = self.eval(x) * self.eval(y) % &self.p;
        let z = self.alloc(&v);
        let minus_one = &self.p - 1u32;
        let l = Lin::default().add_scaled(&Lin::word(z), &minus_one, &self.p);
        self.enforce(&[(x.clone(), y.clone())], &l);
        z
    }

    /// the system (with Booleanity) and the assignment
    pub fn finish(self) -> (System<F>, Vec<F>) {
        let w = self.values.iter().map(|b| if *b { F::one() } else { F::zero() }).collect();
        (System::with_booleanity(self.values.len() - 1, self.constraints), w)
    }
}
