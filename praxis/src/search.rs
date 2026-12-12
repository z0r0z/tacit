//! The search of decryption (Section 5.2): find the integer t with |t| <= B and t * base = target, by baby-step giant-step
//! on sign classes. The name of an element V is the smaller of the byte strings of V and -V, so one table of the names of
//! j * base for 0 <= j < m serves both signs; giant steps go outward from 0 in strides of 2m - 1, and a name that matches
//! gives two candidates, +j and -j, checked in full. O(sqrt(B)) group operations and a table of m entries.
use crate::group::Encoding;
use ark_ff::PrimeField;
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};

pub fn name<F: PrimeField, G: Encoding<F>>(v: &G) -> Vec<u8> {
    let (a, b) = (v.bytes(), G::zero().sub(*v).bytes());
    if a <= b { a } else { b }
}

/// the integer t of least absolute value with |t| <= bound and t * base == target, or None. `m` is the baby-step count
/// (about sqrt(bound) minimises the work); `steps` counts the group operations, for tests and benchmarks.
pub fn bsgs<F: PrimeField, G: Encoding<F>>(base: G, target: G, bound: u64, m: Option<u64>, steps: &mut u64) -> Option<i64> {
    let fx = |t: i64| if t >= 0 { F::from(t as u64) } else { -F::from((-t) as u64) };
    if base == G::zero() { return if target == G::zero() { Some(0) } else { None }; }
    let m = m.unwrap_or_else(|| ((bound as f64).sqrt() as u64).max(1) + 1);
    let mut table: HashMap<Vec<u8>, u64> = HashMap::with_capacity(m as usize);
    let mut cur = G::zero();
    for j in 0..m { table.entry(name::<F, G>(&cur)).or_insert(j); cur = cur.add(base); *steps += 1; }
    let stride = 2 * m - 1;
    let giant = base.mul(F::from(stride));
    let mut best: Option<i64> = None;
    let (mut up, mut down) = (target, target);                     // target - i * stride * base, for i >= 0 and i <= 0
    let rounds = bound / stride + 2;
    for i in 0..=rounds as i64 {
        for (sgn, x) in [(1i64, up), (-1i64, down)] {
            if i == 0 && sgn == -1 { continue; }
            if let Some(&j) = table.get(&name::<F, G>(&x)) {
                for cand in [i * sgn * stride as i64 + j as i64, i * sgn * stride as i64 - j as i64] {
                    if cand.unsigned_abs() <= bound && base.mul(fx(cand)) == target {
                        if best.map_or(true, |b: i64| cand.unsigned_abs() < b.unsigned_abs()) { best = Some(cand); }
                    }
                }
            }
        }
        if let Some(b) = best { if (b.unsigned_abs() as i64) < (i - 1) * stride as i64 { break; } }
        up = up.sub(giant); down = down.add(giant); *steps += 2;
        if (i as u64) * stride > bound + stride { break; }
    }
    best
}

/// The baby-step count for Dec's search: t = r(w) - c_w has standard deviation about sigma = (g+1) sqrt(N/48) whatever the
/// witness (each unknown adds +-r_i/2 about its mean, which c_w removes), and giant steps go outward, so about sqrt(sigma)
/// baby steps minimise the expected work (at Table 4, 2^28.6 baby steps and about 2^29.4 steps in all, as in Section 6.3).
pub fn baby_steps(n: usize, g: u64) -> u64 {
    let sigma = (g as f64 + 1.0) * (n as f64 / 48.0).sqrt();
    (sigma.sqrt().ceil() as u64).clamp(1, u32::MAX as u64)
}

/// one table entry: a class fingerprint and its baby step, 12 bytes (Section 6.3's memory count)
#[derive(Clone, Copy)]
#[repr(C, packed)]
struct Entry { fp: u64, j: u32 }

/// Sorted runs into one table sorted by fingerprint, merged in parallel: thread t takes the fingerprints in the t-th slice
/// of the u64 range from every run and sorts them, and the slices are laid end to end. Also an index of where each value
/// of the top `bits` bits starts (about one entry a bucket, at most 2^24 buckets: 64 MB at Table 4), so a lookup searches
/// a bucket and not the whole table. Returns the table, the index (one more than the buckets) and the shift to a bucket.
fn merge_runs(runs: Vec<Vec<Entry>>, threads: usize, m: u64) -> (Vec<Entry>, Vec<u32>, u32) {
    let bound = |t: usize| -> Option<u64> { if t >= threads { None } else { Some(((t as u128) << 64).div_euclid(threads as u128) as u64) } };
    let cut = |r: &[Entry], b: Option<u64>| b.map_or(r.len(), |b| r.partition_point(|e| { let f = e.fp; f < b }));
    let runs = &runs;
    let slices: Vec<Vec<Entry>> = std::thread::scope(|sc| {
        let hs: Vec<_> = (0..threads).map(|t| sc.spawn(move || {
            let mut v: Vec<Entry> = Vec::new();
            for r in runs { v.extend_from_slice(&r[cut(r, bound(t))..cut(r, bound(t + 1))]); }
            v.sort_unstable_by_key(|e| { let fp = e.fp; fp });
            v
        })).collect();
        hs.into_iter().map(|h| h.join().unwrap()).collect()
    });
    let total: usize = slices.iter().map(Vec::len).sum();
    let mut table = Vec::with_capacity(total);
    for v in slices { table.extend_from_slice(&v); }
    let bits = (63 - m.max(2).leading_zeros()).clamp(1, 24);
    let shift = 64 - bits;
    let buckets = 1usize << bits;
    let per = buckets.div_ceil(threads);
    let t = &table;
    let mut index: Vec<u32> = std::thread::scope(|sc| {
        let hs: Vec<_> = (0..threads).map(|k| sc.spawn(move || {
            ((k * per).min(buckets)..((k + 1) * per).min(buckets))
                .map(|b| t.partition_point(|e| { let f = e.fp; (f >> shift) < b as u64 }) as u32).collect::<Vec<u32>>()
        })).collect();
        hs.into_iter().flat_map(|h| h.join().unwrap()).collect()
    });
    index.push(total as u32);
    (table, index, shift)
}

/// The scalable search: a sorted table of (class fingerprint, j) for j < m (12 bytes an entry), and giant steps in blocks of
/// growing |i| split across `threads`; each thread reaches its first point with one scalar multiplication and then steps by
/// adding. A fingerprint match yields the candidates +-j, each confirmed in full, so a false match costs one check.
/// Returns the t of least |t| in the first block that holds one (the solution is unique in practice: |t| <= bound << q).
/// `bound` and the result are 128-bit: at Table 4, (N+1)(g+1) is about 2^69.2.
pub fn bsgs_par<F: PrimeField, G: Encoding<F> + Send + Sync>(base: G, target: G, bound: u128, m: Option<u64>, threads: usize, steps: &AtomicU64) -> Option<i128> {
    let fx = |t: i128| if t >= 0 { F::from(t as u128) } else { -F::from((-t) as u128) };
    if base == G::zero() { return if target == G::zero() { Some(0) } else { None }; }
    let threads = threads.max(1);
    let m = m.unwrap_or_else(|| ((bound as f64).sqrt() as u64).max(1) + 1).min(u32::MAX as u64);
    let m = (m as u128).min(bound + 1) as u64;
    // baby steps j * base, j < m, built and sorted in parallel slices
    let per = m.div_ceil(threads as u64);
    let runs: Vec<Vec<Entry>> = std::thread::scope(|sc| {
        let hs: Vec<_> = (0..threads as u64).map(|k| sc.spawn(move || {
            let (lo, hi) = (k * per, ((k + 1) * per).min(m));
            let mut v = Vec::with_capacity(hi.saturating_sub(lo) as usize);
            if lo >= hi { return v; }
            let mut cur = base.mul(F::from(lo));
            for j in lo..hi { v.push(Entry { fp: cur.class_fp(), j: j as u32 }); cur = cur.add(base); }
            steps.fetch_add(hi - lo, Ordering::Relaxed);
            v.sort_unstable_by_key(|e| { let fp = e.fp; fp });
            v
        })).collect();
        hs.into_iter().map(|h| h.join().unwrap()).collect()
    });
    let (table, index, shift) = merge_runs(runs, threads, m);
    let (table, index) = (&table, &index);
    let stride = 2 * m - 1;
    let giant = base.mul(F::from(stride));
    let imax = (bound / stride as u128 + 1).min(u64::MAX as u128 - 1) as u64;
    let check = |t: i128| t.unsigned_abs() <= bound && base.mul(fx(t)) == target;
    // the entries of one fingerprint: its bucket by the top bits, then a search within it
    let lookup = |fp: u64| -> &[Entry] {
        let k = (fp >> shift) as usize;
        let s = &table[index[k] as usize..index[k + 1] as usize];
        let a = s.partition_point(|e| { let f = e.fp; f < fp });
        let b = a + s[a..].partition_point(|e| { let f = e.fp; f == fp });
        &s[a..b]
    };
    let mut lo = 0u64;
    let mut block = (threads as u64) * 4096;
    while lo <= imax {
        let hi = (lo + block).min(imax + 1);
        let per = (hi - lo).div_ceil(threads as u64);
        let found: Vec<i128> = std::thread::scope(|sc| {
            let hs: Vec<_> = (0..threads as u64).map(|k| sc.spawn(move || {
                let (a, b) = (lo + k * per, (lo + (k + 1) * per).min(hi));
                let mut out = vec![];
                if a >= b { return out; }
                let off = giant.mul(F::from(a));
                let (mut up, mut down) = (target.sub(off), target.add(off));      // target -+ i * stride * base
                for i in a..b {
                    let is = i as i128 * stride as i128;
                    for e in lookup(up.class_fp()) { let j = e.j as i128; for t in [is + j, is - j] { if check(t) { out.push(t); } } }
                    if i > 0 { for e in lookup(down.class_fp()) { let j = e.j as i128; for t in [-is + j, -is - j] { if check(t) { out.push(t); } } } }
                    up = up.sub(giant); down = down.add(giant);
                }
                steps.fetch_add(2 * (b - a), Ordering::Relaxed);
                out
            })).collect();
            hs.into_iter().flat_map(|h| h.join().unwrap()).collect()
        });
        if let Some(t) = found.into_iter().min_by_key(|t| t.unsigned_abs()) { return Some(t); }
        lo = hi; block *= 2;
    }
    None
}
