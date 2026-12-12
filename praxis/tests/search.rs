use ark_ff::UniformRand;
use rand::{rngs::StdRng, Rng, SeedableRng};
use tacit_praxis::group::{Encoding, Mock};
use tacit_praxis::pairing::GT;
use tacit_praxis::search::bsgs;
type Fr = ark_bls12_381::Fr;

fn fx128(t: i128) -> Fr { if t >= 0 { Fr::from(t as u128) } else { -Fr::from((-t) as u128) } }
fn fx(t: i64) -> Fr { if t >= 0 { Fr::from(t as u64) } else { -Fr::from((-t) as u64) } }

#[test]
fn bsgs_finds_every_t_in_range_and_nothing_outside() {
    let mut rng = StdRng::seed_from_u64(5);
    for bound in [1u64, 10, 1000, 100_000] {
        let base = Mock(Fr::rand(&mut rng));
        for _ in 0..30 {
            let t = rng.gen_range(-(bound as i64)..=bound as i64);
            let mut steps = 0;
            assert_eq!(bsgs(base, base.mul(fx(t)), bound, None, &mut steps), Some(t), "bound {bound}");
            assert!(steps <= 6 * ((bound as f64).sqrt() as u64 + 2), "about sqrt(B) steps ({steps} for B = {bound})");
        }
        let mut s = 0;
        assert_eq!(bsgs(base, base.mul(fx(bound as i64 + 7)), bound, None, &mut s), None, "outside the range: nothing");
        assert_eq!(bsgs(base, Mock(Fr::rand(&mut rng)), bound, None, &mut s), None, "a random target: nothing");
    }
}

#[test]
fn bsgs_over_bn254_gt() {
    let mut rng = StdRng::seed_from_u64(6);
    let base = GT::enc(Fr::rand(&mut rng));
    for t in [-3000i64, -1, 0, 17, 2999] {
        let mut s = 0;
        assert_eq!(bsgs(base, base.mul(fx(t)), 3000, None, &mut s), Some(t));
    }
}

#[test]
fn parallel_search_matches_the_reference() {
    use std::sync::atomic::AtomicU64;
    use tacit_praxis::search::bsgs_par;
    let mut rng = StdRng::seed_from_u64(7);
    for bound in [1u128, 10, 1000, 100_000, 3_000_000] {
        let base = Mock(Fr::rand(&mut rng));
        for _ in 0..12 {
            let t = rng.gen_range(-(bound as i64)..=bound as i64) as i128;
            for threads in [1usize, 3, 8] {
                let st = AtomicU64::new(0);
                assert_eq!(bsgs_par(base, base.mul(fx128(t)), bound, None, threads, &st), Some(t), "bound {bound}, {threads} threads");
            }
        }
        let st = AtomicU64::new(0);
        assert_eq!(bsgs_par(base, base.mul(fx128(bound as i128 + 7)), bound, None, 4, &st), None, "outside the range: nothing");
        assert_eq!(bsgs_par(base, Mock(Fr::rand(&mut rng)), bound, None, 4, &st), None, "a random target: nothing");
        // a small table (m below sqrt(B)) still finds t, with more giant steps
        let t = bound as i128 / 3;
        assert_eq!(bsgs_par(base, base.mul(fx128(-t)), bound, Some(3), 2, &st), Some(-t));
    }
}

#[test]
fn parallel_search_over_bn254_gt_uses_the_conjugate_class() {
    use std::sync::atomic::AtomicU64;
    use tacit_praxis::search::bsgs_par;
    let mut rng = StdRng::seed_from_u64(8);
    let base = GT::enc(Fr::rand(&mut rng));
    let v = base.mul(fx(12345));
    assert_eq!(v.class_fp(), GT::zero().sub(v).class_fp(), "V and -V share a fingerprint");
    for t in [-40_000i128, -1, 0, 1, 777, 39_999] {
        let st = AtomicU64::new(0);
        assert_eq!(bsgs_par(base, base.mul(fx128(t)), 40_000, None, 4, &st), Some(t));
    }
}

/// Table 4's sizes: the sampler, Dec's center and the search bound run past 2^64 (N(g+1) is about 2^69.2), and the search
/// is sized by the spread of t (about 2^28.6 baby steps), not by the bound.
#[test]
fn full_parameter_integers() {
    use std::sync::atomic::AtomicU64;
    use tacit_praxis::grid::{centered_c, centered_r};
    use tacit_praxis::search::{baby_steps, bsgs_par};
    let (n, g) = (391_693usize, 1_736_375_024_658_487u64);
    let mut rng = StdRng::seed_from_u64(9);
    let r = centered_r(&mut rng, n, g);
    assert!(r[0] > u64::MAX as u128, "r_0 needs more than 64 bits at Table 4");
    let mut w = vec![true];
    w.extend((0..n).map(|_| rng.gen::<bool>()));
    let rw: u128 = w.iter().zip(&r).filter(|(b, _)| **b).map(|(_, x)| *x).sum();
    let t = rw as i128 - centered_c(&w, g);
    let sigma = (g as f64 + 1.0) * (n as f64 / 48.0).sqrt();
    assert!((t.unsigned_abs() as f64) < 8.0 * sigma, "t sits within a few sigma of the center: {t}");
    let m = baby_steps(n, g);
    assert!((28.3..28.9).contains(&(m as f64).log2()), "about 2^28.6 baby steps, got 2^{:.2}", (m as f64).log2());
    // the 128-bit search: a bound past 2^64 and a small t, with a small table
    let base = Mock(Fr::rand(&mut rng));
    let bound = (n as u128 + 1) * (g as u128 + 1);
    let st = AtomicU64::new(0);
    for t in [-123_456_789i128, 0, 987_654_321] {
        assert_eq!(bsgs_par(base, base.mul(fx128(t)), bound, Some(1 << 12), 4, &st), Some(t));
    }
}
