use tacit_scan_simd::field::below_p;

/// The same numbers on every run.
pub struct Dice(pub u64);
impl Dice {
    pub fn next(&mut self) -> u64 { self.0 = self.0.wrapping_add(0x9e3779b97f4a7c15); let mut z = self.0; z = (z ^ (z >> 30)).wrapping_mul(0xbf58476d1ce4e5b9); z = (z ^ (z >> 27)).wrapping_mul(0x94d049bb133111eb); z ^ (z >> 31) }
    /// a number below p, often one near an end of a limb or of the field
    pub fn field(&mut self) -> [u64; 4] {
        loop {
            let mut w: [u64; 4] = core::array::from_fn(|_| self.next());
            match self.next() % 8 { 0 => w = w.map(|x| x | !(u64::MAX >> (x % 64))), 1 => w = [self.next() % 9, 0, 0, 0], 2 => w = [0xffff_fffe_ffff_fc2e - self.next() % 9, u64::MAX, u64::MAX, u64::MAX], 3 => { for i in 0..4 { if self.next() % 2 == 0 { w[i] = if self.next() % 2 == 0 { 0 } else { u64::MAX }; } } } _ => {} }
            if below_p(&w) { return w; }
        }
    }
}
