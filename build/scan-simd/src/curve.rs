//! One secret scalar times many points of secp256k1, in time that does not depend on the scalar. Every point goes through the same steps, so they go side by side: two in each vector
//! (field.rs), and several vectors through each step before the next, which keeps the processor busy with products that do not wait for each other.
//!
//! The scalar is split with the curve's endomorphism into two halves of 129 bits, both made odd, and each half is written in 33 digits out of ±1, ±3, … ±15. A point's multiples by those
//! digits are kept with one common z, which makes the additions mixed ones. The formulas are the short ones, which do not hold where a sum meets its own operand or its
//! opposite. Whether that happens depends on the scalar alone, never on the point, and it leaves z at zero for good: then there is no answer here, and the script works it out.
use crate::field::{below_p, cols, from_be, plus, reduce, split, square_cols, to_be, whole, Fe};
use crate::lanes::Lanes;
use core::hint::black_box;

pub const MAX: usize = 64;
/// Vectors that go through a step together, two points in each.
pub const V: usize = 8;
const DIGITS: usize = 33;
const ODD: usize = 8;

// ---- the scalar ----

const N: [u64; 4] = [0xbfd25e8cd0364141, 0xbaaedce6af48a03b, 0xfffffffffffffffe, 0xffffffffffffffff];
// (A1, -B1) and (A2, A1) are short vectors of the lattice of pairs (u, v) with u + v lambda = 0 modulo n; G1 and G2 are 2^384 times A1 and B1, over n
const A1: [u64; 3] = [0xe86c90e49284eb15, 0x3086d221a7d46bcd, 0];
const B1: [u64; 3] = [0x6f547fa90abfe4c3, 0xe4437ed6010e8828, 0];
const A2: [u64; 3] = [0x57c1108d9d44cfd8, 0x14ca50f7a8e2f3f6, 1];
const G1: [u64; 4] = [0xe893209a45dbb031, 0x3daa8a1471e8ca7f, 0xe86c90e49284eb15, 0x3086d221a7d46bcd];
const G2: [u64; 4] = [0x1571b4ae8ac47f71, 0x221208ac9df506c6, 0x6f547fa90abfe4c4, 0xe4437ed6010e8828];

type Half = [u64; 3];      // 192 bits, two's complement
fn sum(a: &Half, b: &Half) -> Half { let mut c = 0u128; core::array::from_fn(|i| { c += a[i] as u128 + b[i] as u128; let x = c as u64; c >>= 64; x }) }
fn minus(a: &Half) -> Half { sum(&a.map(|x| !x), &[1, 0, 0]) }
fn masked(a: &Half, mask: u64) -> Half { a.map(|x| x & mask) }
fn product(a: &[u64; 2], b: &Half) -> Half {
    let mut o = [0u64; 3];
    for i in 0..2 { let mut c = 0u128; for j in 0..3 - i { c += a[i] as u128 * b[j] as u128 + o[i + j] as u128; o[i + j] = c as u64; c >>= 64; } }
    o
}
/// The upper 128 bits of a times b, rounded.
fn top(a: &[u64; 4], b: &[u64; 4]) -> [u64; 2] {
    let mut o = [0u64; 8];
    for i in 0..4 { let mut c = 0u128; for j in 0..4 { c += a[i] as u128 * b[j] as u128 + o[i + j] as u128; o[i + j] = c as u64; c >>= 64; } o[i + 4] = c as u64; }
    let c = o[6] as u128 + (o[5] >> 63) as u128;
    [c as u64, o[7].wrapping_add((c >> 64) as u64)]
}

/// A scalar, as the digits of its two halves: digit i is 2 d - 15 for the d kept here.
#[derive(Clone)]
pub struct Key([[u8; DIGITS]; 2]);

impl Key {
    /// None unless the scalar is in 1..n.
    pub fn new(k: &[u64; 4]) -> Option<Key> {
        // what is left to borrow when n is taken from it, in bits alone: a comparison would be chosen on
        let mut borrow = 0u64;
        for i in 0..4 { let d = k[i].wrapping_sub(N[i]).wrapping_sub(borrow); borrow = ((!k[i] & N[i]) | ((!k[i] | N[i]) & d)) >> 63; }
        if borrow == 0 || k.iter().fold(0, |a, x| a | x) == 0 { return None; }
        Some(Key(Self::halves(k).map(|half| {
            // half = the sum of (2 d_i - 15) 16^i, so half + 16^33 - 1 = 2 times the sum of d_i 16^i
            let t = sum(&half, &[u64::MAX, u64::MAX, 15]);
            core::array::from_fn(|i| { let (at, by) = ((i * 4 + 1) / 64, (i * 4 + 1) % 64); let next = if at < 2 { t[at + 1] } else { 0 }; ((t[at] >> by | (next << 1) << (63 - by)) & 15) as u8 })
        })))
    }
    /// u and v, both odd and below 2^130 either way, with u + v lambda = k modulo n.
    pub fn halves(k: &[u64; 4]) -> [Half; 2] {
        let (c1, c2) = (top(k, &G1), top(k, &G2));
        let low = [k[0], k[1], k[2]];
        let mut u = sum(&low, &minus(&sum(&product(&c1, &A1), &product(&c2, &A2))));
        let mut v = sum(&product(&c1, &B1), &minus(&product(&c2, &A1)));
        let even = (u[0] & 1).wrapping_sub(1);      // all ones when u is even: (A1, -B1) changes both
        u = sum(&u, &masked(&A1, even));
        v = sum(&v, &masked(&minus(&B1), even));
        let even = (v[0] & 1).wrapping_sub(1);      // (A2, A1) changes v alone
        u = sum(&u, &masked(&A2, even));
        v = sum(&v, &masked(&A1, even));
        [u, v]
    }
    pub const NONE: Key = Key([[0; DIGITS]; 2]);
}

// ---- the points ----

// What each row holds. X, Y, Z: the sums so far, in Jacobian coordinates. QX, QY: the multiple to be added. TX, TY, TB: the odd multiples, and the x of their images under the endomorphism.
// DX: the factors by which their z grew. ZG: the z they share. The rest is for steps on the way.
pub const X: usize = 0;
pub const Y: usize = 1;
pub const Z: usize = 2;
pub const A: usize = 3;
pub const B: usize = 4;
pub const S: usize = 5;
pub const E: usize = 6;
pub const F: usize = 7;
const QX: usize = 8;
const QY: usize = 9;
const ZG: usize = 10;
const TX: usize = 11;
const TY: usize = TX + ODD;
const TB: usize = TY + ODD;
const DX: usize = TB + ODD;
pub const ROWS: usize = DX + ODD;

const BETA: [u64; 4] = [0xc1396c28719501ee, 0x9cf0497512f58995, 0x6e64479eac3434e9, 0x7ae96a2b657c0710];
const GX: [u64; 4] = [0x59f2815b16f81798, 0x029bfcdb2dce28d9, 0x55a06295ce870b07, 0x79be667ef9dcbbac];
const GY: [u64; 4] = [0x9c47d08ffb10d4b8, 0xfd17b448a6855419, 0x5da4fbfc0e1108a8, 0x483ada7726a3c465];

pub struct Bank<L: Lanes> { pub r: [[Fe<L>; V]; ROWS], pub n: usize }

// One step for every vector of the bank. Each is a function of its own, so its products are in the module once.
macro_rules! step {
    ($(#[$m:meta])* $name:ident($($arg:ident),*) |$s:ident, $i:ident| $body:block) => {
        $(#[$m])* #[inline(never)]
        pub fn $name(&mut self, $($arg: usize),*) { $(assert!($arg < ROWS);)* let n = self.n.min(V); let $s = &mut self.r; for $i in 0..n $body }
    };
}

impl<L: Lanes> Bank<L> {
    pub fn new() -> Self { Bank { r: [[Fe::both(&[0; 10]); V]; ROWS], n: 0 } }

    step!(mul(d, a, b) |r, i| { r[d][i] = r[a][i].mul(&r[b][i]); });
    step!(sqr(d, a) |r, i| { r[d][i] = r[a][i].sqr(); });
    fn copy(&mut self, d: usize, a: usize) { self.r[d] = self.r[a]; }
    fn sqrs(&mut self, d: usize, a: usize, times: usize) { self.sqr(d, a); for _ in 1..times { self.sqr(d, d); } }

    // E = 3 A, F = E²
    step!(tangent() |r, i| { let e = r[A][i].times::<3>(); r[E][i] = e; r[F][i] = e.sqr(); });
    // X = F - 8 S, Y = E (F - 12 S) + 8 B², Z = 2 Z
    step!(doubled() |r, i| {
        let (f, s) = (r[F][i], r[S][i].times::<4>());
        let s2 = s.times::<2>();
        r[X][i] = f.sub::<9>(&s2);
        r[Y][i] = reduce::<L>(plus::<L>(cols(&r[E][i], &f.sub::<13>(&s2.add(&s))), square_cols::<L, 8>(&r[B][i])));
        r[Z][i] = r[Z][i].times::<2>();
    });
    /// (X, Y, Z) becomes MINUS twice itself: the sign saves a subtraction, and an even number of these has none.
    fn double(&mut self) {
        self.sqr(A, X);
        self.sqr(B, Y);
        self.mul(Z, Y, Z);
        self.mul(S, X, B);
        self.tangent();
        self.doubled();
    }

    // F = S - X, A = F²
    step!(apart() |r, i| { let h = r[S][i].sub::<11>(&r[X][i]); r[F][i] = h; r[A][i] = h.sqr(); });
    // E = E - Y, QX = E²
    step!(slope() |r, i| { let h = r[E][i].sub::<5>(&r[Y][i]); r[E][i] = h; r[QX][i] = h.sqr(); });
    // X = QX - B - 2 S, Y = E (S - X) - Y B
    step!(added() |r, i| {
        let (s, b) = (r[S][i], r[B][i]);
        let x = r[QX][i].sub::<4>(&b.add(&s.times::<2>()));
        r[X][i] = x;
        r[Y][i] = reduce::<L>(plus::<L>(cols(&r[E][i], &s.sub::<6>(&x)), cols(&r[Y][i], &b.neg::<2>())));
    });
    /// (X, Y, Z) + (QX, QY)
    fn add(&mut self) {
        self.sqr(A, Z);
        self.mul(B, Z, A);
        self.mul(S, QX, A);
        self.mul(E, QY, B);
        self.apart();
        self.mul(Z, Z, F);
        self.mul(B, F, A);
        self.mul(S, X, A);
        self.slope();
        self.added();
    }

    // The multiple for a digit: every one is read, whichever it is.
    #[inline(never)]
    fn choose(&mut self, digit: u8, xs: usize) {
        assert!(xs + ODD <= ROWS);
        let d = digit as i32;
        let below = black_box((d - 8) >> 31);      // all ones for a digit below zero
        // (kept from the compiler, which knows a number up to 7 is 7 only when it is above 6, and would choose on it: some browsers jump to choose)
        let want = black_box((d ^ below) & 7);
        let sign = L::q([below as u32; 4]);
        let masks: [L::Q; ODD] = core::array::from_fn(|e| L::q([(((want ^ e as i32) - 1) >> 31) as u32; 4]));
        for i in 0..self.n.min(V) {
            let (mut x, mut y) = (self.r[xs][i], self.r[TY][i]);
            for e in 1..ODD { x = Fe::pick(masks[e], &self.r[xs + e][i], &x); y = Fe::pick(masks[e], &self.r[TY + e][i], &y); }
            self.r[QX][i] = x;
            self.r[QY][i] = Fe::pick(sign, &y.neg::<4>(), &y);
        }
    }

    // X (the x of a point) gives Y, the square root of x³ + 7 (kept in S) where it has one.
    pub fn lift(&mut self) {
        self.sqr(A, X);
        self.mul(S, A, X);
        let seven = Fe::both(&[7, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
        for s in self.r[S].iter_mut() { *s = s.add(&seven); }
        self.power(S);
        self.sqrs(Y, Y, 6);
        self.mul(Y, Y, A);
        self.sqrs(Y, Y, 2);
        self.sqr(B, Y);
    }
    // S to the power 2^246 - 2^22 - 1, which the square root and the inverse both begin with, into Y; its square times itself into A. Uses E, F, QX, QY, ZG.
    fn power(&mut self, a: usize) {
        self.sqr(A, a); self.mul(A, A, a);                            // A: 2^2 - 1
        self.sqr(B, A); self.mul(B, B, a);                            // B: 2^3 - 1
        self.sqrs(E, B, 3); self.mul(E, E, B);                        // 2^6 - 1
        self.sqrs(E, E, 3); self.mul(E, E, B);                        // 2^9 - 1
        self.sqrs(E, E, 2); self.mul(E, E, A);                        // 2^11 - 1
        self.sqrs(F, E, 11); self.mul(F, F, E);                       // F: 2^22 - 1
        self.sqrs(QX, F, 22); self.mul(QX, QX, F);                    // QX: 2^44 - 1
        self.sqrs(QY, QX, 44); self.mul(QY, QY, QX);                  // 2^88 - 1
        self.sqrs(ZG, QY, 88); self.mul(ZG, ZG, QY);                  // 2^176 - 1
        self.sqrs(ZG, ZG, 44); self.mul(ZG, ZG, QX);                  // 2^220 - 1
        self.sqrs(ZG, ZG, 3); self.mul(ZG, ZG, B);                    // 2^223 - 1
        self.sqrs(Y, ZG, 23); self.mul(Y, Y, F);                      // 2^246 - 2^22 - 1
    }

    // The point itself goes first in the table, x = 4 S and y = 8 B; twice the point, over the same z, is what the multiples are spaced by: X = F - 8 S, and Y = E (4 S - X) - 8 B, of which
    // the factor 4 S - X is left in A and the product to the next two steps.
    step!(twice() |r, i| {
        let s = r[S][i].times::<4>();
        let x = r[F][i].sub::<9>(&s.times::<2>());
        r[X][i] = x;
        r[A][i] = s.sub::<11>(&x);
        r[TX][i] = s;
        r[TY][i] = r[B][i].times::<8>();
    });
    // a - b, for a b of up to eight times a product, and for a b that is one
    step!(less(d, a, b) |r, i| { r[d][i] = r[a][i].sub::<9>(&r[b][i]); });
    step!(less_one(d, a, b) |r, i| { r[d][i] = r[a][i].sub::<2>(&r[b][i]); });
    // The next multiple's x, and what its y and the spacing's are products of. S: the spacing's x times F; A: the last multiple's x times F
    step!(next(x) |r, i| {
        let (s, a) = (r[S][i], r[A][i]);
        let to = r[B][i].sub::<4>(&s.add(&a));
        r[x][i] = to;
        r[X][i] = s;
        r[A][i] = s.sub::<2>(&a);
        r[B][i] = s.sub::<6>(&to);
    });

    /// The odd multiples 1, 3, … 15 of the point (X, Y), over one z.
    pub fn table(&mut self) {
        self.copy(ZG, Y);
        self.sqr(A, X);
        self.sqr(E, Y);
        self.mul(S, X, E);
        self.sqr(B, E);
        self.tangent();
        self.twice();
        self.mul(Y, E, A);
        self.less(Y, Y, TY);
        for m in 1..ODD {
            // the spacing less the last multiple, over one z: in x, which is how much z grows, and in y
            self.less(DX + m, X, TX + m - 1);
            self.less(E, Y, TY + m - 1);
            self.sqr(F, DX + m);
            self.sqr(B, E);
            self.mul(S, X, F);
            self.mul(A, TX + m - 1, F);
            self.next(TX + m);
            self.mul(Y, Y, A);
            self.mul(TY + m, E, B);
            self.less_one(TY + m, TY + m, Y);
        }
        // back down: each multiple over the z of the last, which has grown by the factors that came after it
        self.copy(A, DX + ODD - 1);
        for m in (0..ODD - 1).rev() {
            self.sqr(B, A);
            self.mul(TX + m, TX + m, B);
            self.mul(B, B, A);
            self.mul(TY + m, TY + m, B);
            if m > 0 { self.mul(A, A, DX + m); }
        }
        for z in self.r[ZG].iter_mut() { *z = z.times::<2>(); }
        self.mul(ZG, ZG, A);
        self.r[A] = [Fe::both(&split(&BETA)); V];
        for m in 0..ODD { self.mul(TB + m, TX + m, A); }
    }

    /// The key times the point the table was made of, into (X, Y, Z).
    pub fn ladder(&mut self, key: &Key) {
        self.choose(key.0[0][DIGITS - 1], TX);
        self.copy(X, QX);
        self.copy(Y, QY);
        self.r[Z] = [Fe::both(&[1, 0, 0, 0, 0, 0, 0, 0, 0, 0]); V];
        for i in (0..DIGITS).rev() {
            if i < DIGITS - 1 {
                for _ in 0..4 { self.double(); }
                self.choose(key.0[0][i], TX);
                self.add();
            }
            self.choose(key.0[1][i], TB);
            self.add();
        }
        self.mul(Z, Z, ZG);
    }

    /// One over what row a holds, into Y.
    pub fn invert(&mut self, a: usize) {
        self.power(a);
        self.sqrs(Y, Y, 5); self.mul(Y, Y, a);
        self.sqrs(Y, Y, 3); self.mul(Y, Y, A);
        self.sqrs(Y, Y, 2); self.mul(Y, Y, a);
    }
}

impl<L: Lanes> Bank<L> {
    /// One over each of the numbers in the row Z, into S. false when one of them is zero.
    pub fn invert_row(&mut self) -> bool {
        let (n, z) = (self.n, self.r[Z]);
        let mut before = [z[0]; V];
        self.n = 1;
        self.r[X][0] = Fe::both(&[1, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
        for i in 0..n { before[i] = self.r[X][0]; self.r[Z][0] = z[i]; self.mul(X, X, Z); }
        let all = self.r[X][0];
        self.invert(X);
        let one = self.r[Y][0].mul(&all);
        if whole(&one.limbs(0)) != [1, 0, 0, 0] || whole(&one.limbs(1)) != [1, 0, 0, 0] { return false; }
        for i in (0..n).rev() {
            self.r[A][0] = before[i];
            self.r[Z][0] = z[i];
            self.mul(A, Y, A);
            self.mul(Y, Y, Z);
            self.r[S][i] = self.r[A][0];
        }
        self.n = n;
        true
    }
}

/// The key times the generator: x and y, each twice. None when there is no answer here.
pub fn generator<L: Lanes>(key: &Key) -> Option<(Fe<L>, Fe<L>)> {
    let mut k = Bank::<L>::new();
    k.n = 1;
    k.r[X][0] = Fe::both(&split(&GX));
    k.r[Y][0] = Fe::both(&split(&GY));
    k.table();
    k.ladder(key);
    let (x, y) = (k.r[X][0], k.r[Y][0]);
    if !k.invert_row() { return None; }
    let z = k.r[S][0];
    let z2 = z.sqr();
    Some((x.mul(&z2), y.mul(&z2.mul(&z))))
}

/// `n` compressed points of 33 bytes in, the key times each out, in place; a point that is not on the curve gives zeros. false when there is no answer here.
pub fn shared<L: Lanes>(key: &Key, io: &mut [u8], n: usize) -> bool {
    if n == 0 || n > MAX || io.len() < n * 33 { return false; }
    let mut k = Bank::<L>::new();
    let mut ok = [false; MAX];
    let zero = Fe::both(&[0; 10]);
    let mut out = [[zero; 3]; MAX / 2];
    for from in (0..n).step_by(2 * V) {
        let m = (n - from).min(2 * V);
        k.n = m.div_ceil(2);
        let g = (split(&GX), split(&GY));
        let mut x = [g.0; 2 * V];
        for i in 0..m {
            let b = &io[(from + i) * 33..][..33];
            let w = from_be(&b[1..]);
            ok[from + i] = (b[0] == 2 || b[0] == 3) && below_p(&w);
            if ok[from + i] { x[i] = split(&w); }
        }
        for i in 0..V { k.r[X][i] = Fe::of(&x[2 * i], &x[2 * i + 1]); }
        k.lift();
        let mut y = [g.1; 2 * V];
        for i in 0..m {
            let (row, lane) = (i / 2, i % 2);
            let odd = io[(from + i) * 33] & 1;
            if ok[from + i] && whole(&k.r[B][row].sub::<2>(&k.r[S][row]).limbs(lane)) != [0; 4] { ok[from + i] = false; }
            if !ok[from + i] { x[i] = g.0; continue; }
            let w = whole(&k.r[Y][row].limbs(lane));
            y[i] = if (w[0] & 1) as u8 == odd { split(&w) } else { split(&whole(&k.r[Y][row].neg::<2>().limbs(lane))) };
        }
        for i in 0..V { k.r[X][i] = Fe::of(&x[2 * i], &x[2 * i + 1]); k.r[Y][i] = Fe::of(&y[2 * i], &y[2 * i + 1]); }
        k.table();
        k.ladder(key);
        for i in 0..k.n { out[from / 2 + i] = [k.r[X][i], k.r[Y][i], k.r[Z][i]]; }
    }
    // one inversion for all the z: products of each with those before it, and back
    let v = n.div_ceil(2);
    let mut before = [zero; MAX / 2];
    k.n = 1;
    k.r[X][0] = Fe::both(&[1, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    for i in 0..v { before[i] = k.r[X][0]; k.r[Z][0] = out[i][2]; k.mul(X, X, Z); }
    k.invert(X);
    k.mul(Z, X, Y);
    let one = k.r[Z][0];
    if whole(&one.limbs(0)) != [1, 0, 0, 0] || whole(&one.limbs(1)) != [1, 0, 0, 0] { return false; }
    k.copy(S, Y);
    for i in (0..v).rev() {
        [k.r[X][0], k.r[Y][0], k.r[Z][0]] = out[i];
        k.r[A][0] = before[i];
        k.mul(A, S, A);
        k.mul(S, S, Z);
        k.sqr(B, A);
        k.mul(X, X, B);
        k.mul(B, B, A);
        k.mul(Y, Y, B);
        let (x, y) = (k.r[X][0], k.r[Y][0]);
        for lane in 0..2 {
            let at = 2 * i + lane;
            if at >= n { continue; }
            let to = &mut io[at * 33..][..33];
            if !ok[at] { to.fill(0); continue; }
            to[0] = 2 + (whole(&y.limbs(lane))[0] & 1) as u8;
            to[1..].copy_from_slice(&to_be(&whole(&x.limbs(lane))));
        }
    }
    true
}
