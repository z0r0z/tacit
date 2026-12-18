// A written transcription of the spend AIR's value constraints (contracts/starfish/spend/src/lib.rs, `SpendAir::eval`), over
// KoalaBear, as plain integer arithmetic modulo P. Shared, by `include!`, between the Kani harnesses (fv/kani/src/lib.rs) and the
// test that checks the transcription against the AIR's own `eval` (fv/s1/air_mutation.rs).

/// KoalaBear's modulus.
pub const P: u64 = 0x7f00_0001;

pub fn md(x: i128) -> u64 {
    x.rem_euclid(P as i128) as u64
}

/// The carry a last-row triple of carry cells names: c0 + 2 c1 + 4 c2 - 3 (each cell a field element; a bit when the bool
/// constraint holds).
pub fn carry(cb: &[u64; 9], i: usize) -> u64 {
    md(cb[3 * i] as i128 + 2 * cb[3 * i + 1] as i128 + 4 * cb[3 * i + 2] as i128 - 3)
}

/// The four last-row balance residues: with d_k = acc_k + dep_k - exit_k - fee_k,
///   d0 - c0 2^16,  d1 + c0 - c1 2^16,  d2 + c1 - c2 2^16,  d3 + c2   (mod P).
/// `acc` is the running sum of the signed value limbs on the last row (inputs +, outputs -), the public limbs are dep, exit, fee.
pub fn balance_residues(acc: &[u64; 4], dep: &[u64; 4], exit: &[u64; 4], fee: &[u64; 4], cb: &[u64; 9]) -> [u64; 4] {
    let d = |k: usize| acc[k] as i128 + dep[k] as i128 - exit[k] as i128 - fee[k] as i128;
    let c = |i: usize| carry(cb, i) as i128;
    let s = 1i128 << 16;
    [md(d(0) - c(0) * s), md(d(1) + c(0) - c(1) * s), md(d(2) + c(1) - c(2) * s), md(d(3) + c(2))]
}

/// A limb's range constraints: each of its 16 bit cells is a bit (b (1 - b) = 0) and the limb is their weighted sum (mod P).
pub fn limb_residues(limb: u64, bits: &[u64; 16]) -> ([u64; 16], u64) {
    let mut sum = 0i128;
    let mut bools = [0u64; 16];
    for i in 0..16 {
        let b = bits[i] as i128;
        bools[i] = md(b * (1 - b));
        sum += b << i;
    }
    (bools, md(limb as i128 - sum))
}

/// A u64's four 16-bit limbs, least significant first (`spend::limbs`).
pub fn limbs_of(v: u64) -> [u64; 4] {
    [v & 0xffff, (v >> 16) & 0xffff, (v >> 32) & 0xffff, v >> 48]
}
