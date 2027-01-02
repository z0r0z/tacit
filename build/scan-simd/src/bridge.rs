//! The notes a bridge mint left without a memo, and the deposits a key could have made: for a blinding, every point of a grid of amounts plus that blinding times the generator, hashed
//! as a leaf or a deposit's id (dapp/confidential-bridge-walk.js, and walkWraps in dapp/confidential-recovery.js). Points go in pairs, and so do hashes.
use crate::{curve::{self, Bank, Key, V}, field::*, keccak::{self, finish, mix, permute, ETHEREUM}, lanes::Lanes, simd::to_u64};

/// The most points a grid can have.
pub const POINTS: usize = 8704;
type Words = [u64; 4];      // 32 bytes as they are hashed: the first eight in the first word, lowest first
fn words(b: &[u8]) -> Words { core::array::from_fn(|i| keccak::word(b, 8 * i)) }
fn hashed(w: &[u64; 4]) -> Words { [w[3].swap_bytes(), w[2].swap_bytes(), w[1].swap_bytes(), w[0].swap_bytes()] }

pub struct Grid<L: Lanes> { at: [[Fe<L>; 2]; POINTS / 2], n: usize, sums: [[Words; 2]; POINTS], worth: [u64; POINTS], worths: usize, dirty: bool }

// rows of the bank, beside its own
const D: usize = 12;      // x less the blinding's point's x
const PRE: usize = 13;    // the product of those before, which takes the rows from here on
const DEEP: usize = curve::ROWS - PRE;      // how many rows of points share an inversion

impl<L: Lanes> Grid<L> {
    /// An empty one, for a place that is all zeros until it is used.
    pub const fn empty(zero: L::Q) -> Self { Grid { at: [[Fe([zero; 5]); 2]; POINTS / 2], n: 0, sums: [[[0; 4]; 2]; POINTS], worth: [0; POINTS], worths: 0, dirty: false } }

    /// n points (x then y, 32 bytes each) after those already given, or in their place with `first`. How many there are now; 0 when one is out of the field or there are too many, and
    /// then there are none.
    pub fn put(&mut self, first: bool, b: &[u8]) -> usize {
        self.wipe();
        if first { self.n = 0; }
        // a pair shares a vector, so only the last part of a grid can be of an odd number
        let n = b.len() / 64;
        if self.n % 2 != 0 || self.n + n > POINTS { self.n = 0; return 0; }
        let limbs = |i: usize, c: usize| { let w = from_be(&b[(i.min(n - 1)) * 64 + c * 32..][..32]); below_p(&w).then(|| split(&w)) };
        for i in (0..n).step_by(2) {
            let (Some(x0), Some(x1), Some(y0), Some(y1)) = (limbs(i, 0), limbs(i + 1, 0), limbs(i, 1), limbs(i + 1, 1)) else { self.n = 0; return 0 };
            self.at[(self.n + i) / 2] = [Fe::of(&x0, &x1), Fe::of(&y0, &y1)];
        }
        self.n += n;
        self.n
    }
    /// What each point is worth, for `deposits`: 8 bytes each.
    pub fn worth(&mut self, b: &[u8]) -> usize {
        self.worths = b.len() / 8;
        for (w, b) in self.worth.iter_mut().zip(b.chunks_exact(8)) { *w = keccak::word(b, 0); }
        self.worths
    }

    /// Forgets the candidates of the last search; the grid stays.
    pub fn wipe(&mut self) { if self.dirty { self.sums[..self.n.next_multiple_of(2)].fill([[0; 4]; 2]); self.dirty = false; } }

    // Every point of the grid plus `blinding` times the generator. The additions share their inversions; a point with the blinding's own x would need another formula and has no inverse here:
    // then there is no answer, and the script works it out.
    fn add(&mut self, blinding: &[u8]) -> bool {
        let Some(key) = Key::new(&from_be(blinding)) else { return false };      // at or above the order: left to the script too
        let Some(q) = curve::generator::<L>(&key) else { return false };
        self.dirty = true;
        let (nx, ny) = (q.0.neg::<2>(), q.1.neg::<2>());
        let mut k = Bank::<L>::new();
        let pairs = self.n.div_ceil(2);
        for from in (0..pairs).step_by(DEEP * V) {
            let part = &self.at[from..pairs.min(from + DEEP * V)];
            let rows = part.len().div_ceil(V);
            let one = Fe::both(&[1, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
            k.n = V;
            k.r[PRE] = [one; V];
            for (r, row) in part.chunks(V).enumerate() {
                k.n = row.len();      // a last row that is not full leaves the rest of the product as it was
                for (i, p) in row.iter().enumerate() { k.r[D][i] = p[0].add(&nx); }
                if r + 1 < rows { k.mul(PRE + r + 1, PRE + r, D); } else { k.r[curve::Z] = k.r[PRE + r]; k.mul(curve::Z, PRE + r, D); }
            }
            k.n = V;
            if !k.invert_row() { return false; }      // from Z into S
            for (r, row) in part.chunks(V).enumerate().rev() {
                k.n = row.len();
                for (i, p) in row.iter().enumerate() { k.r[D][i] = p[0].add(&nx); k.r[curve::E][i] = p[1].add(&ny); }
                k.mul(curve::F, curve::S, PRE + r);
                k.mul(curve::S, curve::S, D);
                k.mul(curve::E, curve::E, curve::F);      // the slope
                k.sqr(curve::X, curve::E);
                for (i, p) in row.iter().enumerate() { let x = k.r[curve::X][i].sub::<2>(&p[0]).add(&nx); k.r[curve::X][i] = x; k.r[curve::Y][i] = q.0.sub::<6>(&x); }
                k.mul(curve::Y, curve::Y, curve::E);
                for i in 0..row.len() {
                    let (x, y) = (k.r[curve::X][i], k.r[curve::Y][i].add(&ny));
                    for lane in 0..2 { self.sums[2 * (from + r * V + i) + lane] = [hashed(&whole(&x.limbs(lane))), hashed(&whole(&y.limbs(lane)))]; }
                }
            }
        }
        true
    }

    /// Which of the notes a blinding could have made are among `want`: `found` gets (pair, point) of each, in that order. For every pair (asset id, owner) and every point the leaf is
    /// keccak256(asset id, x, y, owner). false when this cannot be worked out here.
    pub fn walk(&mut self, blinding: &[u8], pairs: &[u8], want: &[u8], mut found: impl FnMut(usize, usize) -> bool) -> bool {
        if self.n == 0 || !self.add(blinding) { return false; }
        for (i, p) in pairs.chunks_exact(64).enumerate() {
            let (asset, owner) = (words(&p[..32]), words(&p[32..]));
            for from in (0..self.n).step_by(2) {
                let (a, b) = (&self.sums[from], &self.sums[from + 1]);      // past the last of an odd grid is that point again
                let mut s = keccak::zero();
                for w in 0..4 { mix(&mut s, w, asset[w], asset[w]); mix(&mut s, 4 + w, a[0][w], b[0][w]); mix(&mut s, 8 + w, a[1][w], b[1][w]); mix(&mut s, 12 + w, owner[w], owner[w]); }
                finish(&mut s, 16, 0, 0, ETHEREUM, 17);
                permute(&mut s);
                let h: [[u64; 2]; 4] = core::array::from_fn(|w| to_u64(s[w]));
                for l in 0..2.min(self.n - from) {
                    if want.chunks_exact(32).any(|x| (0..4).all(|w| keccak::word(x, 8 * w) == h[w][l])) && !found(i, from + l) { return false; }
                }
            }
        }
        true
    }

    /// The first 8 bytes of the id of each deposit a blinding could have made, one for each point: keccak256(asset id, worth, keccak256(x, y, owner)). None when this cannot be
    /// worked out here.
    pub fn deposits(&mut self, blinding: &[u8], owner: &[u8], asset: &[u8], out: &mut [u8]) -> Option<usize> {
        if self.n == 0 || self.n != self.worths || self.n * 8 > out.len() || !self.add(blinding) { return None; }
        let (owner, asset) = (words(owner), words(asset));
        for from in (0..self.n).step_by(2) {
            let to = (from + 1).min(self.n - 1);
            let (a, b) = (&self.sums[from], &self.sums[from + 1]);
            let mut s = keccak::zero();
            for w in 0..4 { mix(&mut s, w, a[0][w], b[0][w]); mix(&mut s, 4 + w, a[1][w], b[1][w]); mix(&mut s, 8 + w, owner[w], owner[w]); }
            finish(&mut s, 12, 0, 0, ETHEREUM, 17);
            permute(&mut s);
            let mut t = keccak::zero();
            for w in 0..4 { mix(&mut t, w, asset[w], asset[w]); }
            mix(&mut t, 7, self.worth[from], self.worth[to]);
            t[8..12].copy_from_slice(&s[..4]);
            finish(&mut t, 12, 0, 0, ETHEREUM, 17);
            permute(&mut t);
            let id = to_u64(t[0]);
            out[8 * from..8 * from + 8].copy_from_slice(&id[0].to_le_bytes());
            out[8 * to..8 * to + 8].copy_from_slice(&id[to - from].to_le_bytes());
        }
        Some(self.n)
    }
}
