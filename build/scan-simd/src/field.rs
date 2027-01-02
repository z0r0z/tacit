//! Arithmetic modulo p = 2^256 - 2^32 - 977, the field of secp256k1, on two numbers at once. A number is ten limbs of 26 bits (the last of 22), kept loosely: limbs may be a few
//! times greater than that and the value is taken modulo p. How much greater is held by the tests at the end, which run everything here and in curve.rs on the least and the greatest
//! value each limb can have. Limb k and limb k + 5 of both numbers share one vector: [k of the first, k of the second, k + 5 of the first, k + 5 of the second].
use crate::lanes::Lanes;

const M26: u64 = (1 << 26) - 1;
const M22: u64 = (1 << 22) - 1;
pub const P: [u32; 10] = [0x3fffc2f, 0x3ffffbf, 0x3ffffff, 0x3ffffff, 0x3ffffff, 0x3ffffff, 0x3ffffff, 0x3ffffff, 0x3ffffff, 0x3fffff];

pub struct Fe<L: Lanes>(pub [L::Q; 5]);
impl<L: Lanes> Clone for Fe<L> { #[inline(always)] fn clone(&self) -> Self { *self } }
impl<L: Lanes> Copy for Fe<L> {}

/// The 19 columns of a product, each the sum of the limb products of one weight.
pub type Cols<L> = [<L as Lanes>::D; 19];

impl<L: Lanes> Fe<L> {
    #[inline(always)]
    pub fn of(a: &[u32; 10], b: &[u32; 10]) -> Self { Fe(core::array::from_fn(|k| L::q([a[k], b[k], a[k + 5], b[k + 5]]))) }
    #[inline(always)]
    pub fn both(a: &[u32; 10]) -> Self { Self::of(a, a) }
    /// The limbs of the first number (0) or the second (1).
    #[inline(always)]
    pub fn limbs(&self, which: usize) -> [u32; 10] { let v: [[u32; 4]; 5] = core::array::from_fn(|k| L::get(self.0[k])); core::array::from_fn(|k| v[k % 5][which + k / 5 * 2]) }

    #[inline(always)]
    pub fn add(&self, b: &Self) -> Self { Fe(core::array::from_fn(|k| L::qadd(self.0[k], b.0[k]))) }
    /// self + K p - b: K is chosen so that no limb can fall below zero.
    #[inline(always)]
    pub fn sub<const K: u32>(&self, b: &Self) -> Self { Fe(core::array::from_fn(|k| L::qsub(L::qadd(self.0[k], L::q([K * P[k], K * P[k], K * P[k + 5], K * P[k + 5]])), b.0[k]))) }
    /// K p - self
    #[inline(always)]
    pub fn neg<const K: u32>(&self) -> Self { Fe(core::array::from_fn(|k| L::qsub(L::q([K * P[k], K * P[k], K * P[k + 5], K * P[k + 5]]), self.0[k]))) }
    #[inline(always)]
    pub fn times<const K: u32>(&self) -> Self { Fe(core::array::from_fn(|k| L::qtimes::<K>(self.0[k]))) }
    #[inline(always)]
    pub fn pick(mask: L::Q, a: &Self, b: &Self) -> Self { Fe(core::array::from_fn(|k| L::pick(mask, a.0[k], b.0[k]))) }

    #[inline(always)]
    pub fn mul(&self, b: &Self) -> Self { reduce::<L>(cols(self, b)) }
    #[inline(always)]
    pub fn sqr(&self) -> Self { reduce::<L>(square_cols::<L, 1>(self)) }
}

/// The columns of a times b. Written out, because a loop here is not unrolled and runs at a fifth of the speed.
#[inline(always)]
pub fn cols<L: Lanes>(a: &Fe<L>, b: &Fe<L>) -> Cols<L> {
    let (a, b) = (&a.0, &b.0);
    let s = [L::swap(b[0]), L::swap(b[1]), L::swap(b[2]), L::swap(b[3]), L::swap(b[4])];
    macro_rules! sum { ($x:expr) => { $x }; ($x:expr, $($r:expr),+) => { L::add($x, sum!($($r),+)) }; }
    // lo(i, j): limb i of a times limb j of b; hi: limbs i + 5 and j + 5; los and his: limb i of a times limb j + 5 of b, and limb i + 5 of a times limb j of b
    macro_rules! lo { ($i:literal, $j:literal) => { L::mul_lo(a[$i], b[$j]) }; }
    macro_rules! hi { ($i:literal, $j:literal) => { L::mul_hi(a[$i], b[$j]) }; }
    macro_rules! x { ($i:literal, $j:literal) => { L::add(L::mul_lo(a[$i], s[$j]), L::mul_hi(a[$i], s[$j])) }; }
    [
        lo!(0, 0),
        sum!(lo!(0, 1), lo!(1, 0)),
        sum!(lo!(0, 2), lo!(1, 1), lo!(2, 0)),
        sum!(lo!(0, 3), lo!(1, 2), lo!(2, 1), lo!(3, 0)),
        sum!(lo!(0, 4), lo!(1, 3), lo!(2, 2), lo!(3, 1), lo!(4, 0)),
        sum!(x!(0, 0), lo!(1, 4), lo!(2, 3), lo!(3, 2), lo!(4, 1)),
        sum!(x!(0, 1), x!(1, 0), lo!(2, 4), lo!(3, 3), lo!(4, 2)),
        sum!(x!(0, 2), x!(1, 1), x!(2, 0), lo!(3, 4), lo!(4, 3)),
        sum!(x!(0, 3), x!(1, 2), x!(2, 1), x!(3, 0), lo!(4, 4)),
        sum!(x!(0, 4), x!(1, 3), x!(2, 2), x!(3, 1), x!(4, 0)),
        sum!(hi!(0, 0), x!(1, 4), x!(2, 3), x!(3, 2), x!(4, 1)),
        sum!(hi!(0, 1), hi!(1, 0), x!(2, 4), x!(3, 3), x!(4, 2)),
        sum!(hi!(0, 2), hi!(1, 1), hi!(2, 0), x!(3, 4), x!(4, 3)),
        sum!(hi!(0, 3), hi!(1, 2), hi!(2, 1), hi!(3, 0), x!(4, 4)),
        sum!(hi!(0, 4), hi!(1, 3), hi!(2, 2), hi!(3, 1), hi!(4, 0)),
        sum!(hi!(1, 4), hi!(2, 3), hi!(3, 2), hi!(4, 1)),
        sum!(hi!(2, 4), hi!(3, 3), hi!(4, 2)),
        sum!(hi!(3, 4), hi!(4, 3)),
        hi!(4, 4),
    ]
}

/// The columns of K times a squared.
#[inline(always)]
pub fn square_cols<L: Lanes, const K: u32>(a: &Fe<L>) -> Cols<L> {
    let once = a.times::<K>();
    let (a, once) = (&a.0, &once.0);
    let twice = [L::qadd(once[0], once[0]), L::qadd(once[1], once[1]), L::qadd(once[2], once[2]), L::qadd(once[3], once[3]), L::qadd(once[4], once[4])];
    let s = [L::swap(a[0]), L::swap(a[1]), L::swap(a[2]), L::swap(a[3]), L::swap(a[4])];
    macro_rules! sum { ($x:expr) => { $x }; ($x:expr, $($r:expr),+) => { L::add($x, sum!($($r),+)) }; }
    macro_rules! lo { ($i:literal, $j:literal) => { L::mul_lo(twice[$i], a[$j]) }; ($i:literal) => { L::mul_lo(once[$i], a[$i]) }; }
    macro_rules! hi { ($i:literal, $j:literal) => { L::mul_hi(twice[$i], a[$j]) }; ($i:literal) => { L::mul_hi(once[$i], a[$i]) }; }
    macro_rules! x { ($i:literal, $j:literal) => { L::mul_lo(twice[$i], s[$j]) }; }
    [
        lo!(0),
        lo!(0, 1),
        sum!(lo!(0, 2), lo!(1)),
        sum!(lo!(0, 3), lo!(1, 2)),
        sum!(lo!(0, 4), lo!(1, 3), lo!(2)),
        sum!(x!(0, 0), lo!(1, 4), lo!(2, 3)),
        sum!(x!(0, 1), x!(1, 0), lo!(2, 4), lo!(3)),
        sum!(x!(0, 2), x!(1, 1), x!(2, 0), lo!(3, 4)),
        sum!(x!(0, 3), x!(1, 2), x!(2, 1), x!(3, 0), lo!(4)),
        sum!(x!(0, 4), x!(1, 3), x!(2, 2), x!(3, 1), x!(4, 0)),
        sum!(hi!(0), x!(1, 4), x!(2, 3), x!(3, 2), x!(4, 1)),
        sum!(hi!(0, 1), x!(2, 4), x!(3, 3), x!(4, 2)),
        sum!(hi!(0, 2), hi!(1), x!(3, 4), x!(4, 3)),
        sum!(hi!(0, 3), hi!(1, 2), x!(4, 4)),
        sum!(hi!(0, 4), hi!(1, 3), hi!(2)),
        sum!(hi!(1, 4), hi!(2, 3)),
        sum!(hi!(2, 4), hi!(3)),
        hi!(3, 4),
        hi!(4),
    ]
}

/// The sum of two products, to be reduced once.
#[inline(always)]
pub fn plus<L: Lanes>(a: Cols<L>, b: Cols<L>) -> Cols<L> {
    [
        L::add(a[0], b[0]), L::add(a[1], b[1]), L::add(a[2], b[2]), L::add(a[3], b[3]), L::add(a[4], b[4]), L::add(a[5], b[5]), L::add(a[6], b[6]), L::add(a[7], b[7]), L::add(a[8], b[8]), L::add(a[9], b[9]),
        L::add(a[10], b[10]), L::add(a[11], b[11]), L::add(a[12], b[12]), L::add(a[13], b[13]), L::add(a[14], b[14]), L::add(a[15], b[15]), L::add(a[16], b[16]), L::add(a[17], b[17]), L::add(a[18], b[18]),
    ]
}

// 2^260 is 2^36 + 15632 modulo p: a limb of weight 2^(260 + 26k) goes back in as 15632 times itself at k and 2^10 times itself at k + 1
static FOLD: [u32; 4] = [15632; 4];
static FOLD_LAST: [u32; 4] = [15632 << 10; 4];

/// The number the columns stand for, in limbs of 26 bits again.
#[inline(always)]
pub fn reduce<L: Lanes>(t: Cols<L>) -> Fe<L> {
    macro_rules! carry { ($t:expr, $c:ident => $n:ident) => { let w = L::add($t, $c); let $n = L::and(w, M26); let $c = L::shr::<26>(w); }; }
    let h0 = L::and(t[10], M26);
    let c = L::shr::<26>(t[10]);
    carry!(t[11], c => h1); carry!(t[12], c => h2); carry!(t[13], c => h3); carry!(t[14], c => h4); carry!(t[15], c => h5); carry!(t[16], c => h6); carry!(t[17], c => h7); carry!(t[18], c => h8);
    let h9 = c;
    let fold = L::held(&FOLD);
    let (p0, p1, p2, p3, p4) = (L::pack(h0, h5), L::pack(h1, h6), L::pack(h2, h7), L::pack(h3, h8), L::pack(h4, h9));
    let t0 = L::add(L::add(t[0], L::mul_lo(p0, fold)), L::mul_lo(L::pack(h9, h9), L::held(&FOLD_LAST)));
    let t1 = L::add(L::add(L::add(t[1], L::mul_lo(p1, fold)), L::shl::<10>(h0)), L::shl::<20>(h9));
    let t2 = L::add(L::add(t[2], L::mul_lo(p2, fold)), L::shl::<10>(h1));
    let t3 = L::add(L::add(t[3], L::mul_lo(p3, fold)), L::shl::<10>(h2));
    let t4 = L::add(L::add(t[4], L::mul_lo(p4, fold)), L::shl::<10>(h3));
    let t5 = L::add(L::add(t[5], L::mul_hi(p0, fold)), L::shl::<10>(h4));
    let t6 = L::add(L::add(t[6], L::mul_hi(p1, fold)), L::shl::<10>(h5));
    let t7 = L::add(L::add(t[7], L::mul_hi(p2, fold)), L::shl::<10>(h6));
    let t8 = L::add(L::add(t[8], L::mul_hi(p3, fold)), L::shl::<10>(h7));
    let t9 = L::add(L::add(t[9], L::mul_hi(p4, fold)), L::shl::<10>(h8));
    let n0 = L::and(t0, M26);
    let c = L::shr::<26>(t0);
    carry!(t1, c => n1); carry!(t2, c => n2); carry!(t3, c => n3); carry!(t4, c => n4); carry!(t5, c => n5); carry!(t6, c => n6); carry!(t7, c => n7); carry!(t8, c => n8);
    let w = L::add(t9, c);
    let n9 = L::and(w, M22);
    let c = L::shr::<22>(w);
    // and 2^256 is 2^32 + 977
    let w = L::add(n0, L::times977(c));
    let n0 = L::and(w, M26);
    let w = L::add(L::add(n1, L::shl::<6>(c)), L::shr::<26>(w));
    let n1 = L::and(w, M26);
    let n2 = L::add(n2, L::shr::<26>(w));
    Fe([L::pack(n0, n5), L::pack(n1, n6), L::pack(n2, n7), L::pack(n3, n8), L::pack(n4, n9)])
}

/// A number below 2^256, low word first, as limbs.
pub fn split(w: &[u64; 4]) -> [u32; 10] {
    core::array::from_fn(|k| {
        let (at, by) = (k * 26 / 64, k * 26 % 64);
        let mut v = w[at] >> by;
        if by > 38 && at < 3 { v |= w[at + 1] << (64 - by); }
        (v & M26) as u32
    })
}

/// The one value below p that loosely kept limbs stand for, low word first.
#[inline(never)]
pub fn whole(limbs: &[u32; 10]) -> [u64; 4] {
    // carries all the way up; what is over 2^256 comes back as 2^32 + 977 times itself
    fn carry(n: &mut [u64; 10]) -> u64 { let mut c = 0; for x in &mut n[..9] { c += *x; *x = c & M26; c >>= 26; } c += n[9]; n[9] = c & M22; c >> 22 }
    let mut n = limbs.map(|x| x as u64);
    for _ in 0..2 { let c = carry(&mut n); n[0] += c * 977; n[1] += c << 6; }
    carry(&mut n);
    // below 2^256 now: take p away if it goes, which is when adding 2^256 - p carries out
    let mut less = n;
    less[0] += 977;
    less[1] += 1 << 6;
    let goes = carry(&mut less).wrapping_neg();
    let n: [u64; 10] = core::array::from_fn(|k| (less[k] & goes) | (n[k] & !goes));
    [n[0] | n[1] << 26 | n[2] << 52, n[2] >> 12 | n[3] << 14 | n[4] << 40, n[4] >> 24 | n[5] << 2 | n[6] << 28 | n[7] << 54, n[7] >> 10 | n[8] << 16 | n[9] << 42]
}

pub fn from_be(b: &[u8]) -> [u64; 4] { core::array::from_fn(|i| u64::from_be_bytes(b[24 - i * 8..32 - i * 8].try_into().unwrap())) }
pub fn to_be(w: &[u64; 4]) -> [u8; 32] { let mut o = [0; 32]; for i in 0..4 { o[24 - i * 8..32 - i * 8].copy_from_slice(&w[i].to_be_bytes()); } o }
/// Whether a number below 2^256 is below p.
pub fn below_p(w: &[u64; 4]) -> bool { !(w[3] & w[2] & w[1] == u64::MAX && w[0] >= 0xffff_fffe_ffff_fc2f) }
