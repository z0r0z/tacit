//! GT search throughput: build a table of m = 2^k, search a t near the bound; extrapolate Table 4 (~2^29.4 steps).
use ark_ff::UniformRand;
use rand::{rngs::StdRng, SeedableRng};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Instant;
use tacit_praxis::group::Encoding;
use tacit_praxis::pairing::GT;
use tacit_praxis::search::bsgs_par;
type Fr = ark_bls12_381::Fr;
fn main() {
    let threads: usize = std::env::var("THREADS").ok().and_then(|s| s.parse().ok()).unwrap_or(4);
    let k: u32 = std::env::var("K").ok().and_then(|s| s.parse().ok()).unwrap_or(16);
    let mut rng = StdRng::seed_from_u64(9);
    let base = GT::enc(Fr::rand(&mut rng));
    let m = 1u64 << k;
    let bound = (2 * m - 1) * m;                     // about m giant steps each way at most
    let t = -((bound as i64) * 9 / 10);
    let target = base.mul(Fr::from(t.unsigned_abs()));
    let target = GT::zero().sub(target);
    let st = AtomicU64::new(0);
    let t0 = Instant::now();
    let got = bsgs_par(base, target, bound as u128, Some(m), threads, &st);
    let s = t0.elapsed().as_secs_f64();
    assert_eq!(got, Some(t as i128));
    let steps = st.load(Ordering::Relaxed) as f64;
    let per = s / steps;
    println!("threads {threads}, m 2^{k}: {steps:.0} steps in {s:.2} s = {:.2} us/step (wall), {:.2} us/step/thread", per * 1e6, per * 1e6 * threads as f64);
    let full = 2f64.powf(29.4);
    println!("Table 4 search (~2^29.4 steps): about {:.0} s wall at this thread count; table 2^28.7 x 12 B = {:.2} GB", full * per, 2f64.powf(28.7) * 12.0 / 1e9);
}
