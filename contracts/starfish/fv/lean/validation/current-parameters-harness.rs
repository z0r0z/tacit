
#![allow(dead_code)]
extern crate alloc;
mod p3_field {
 pub trait PrimeField64 { const ORDER_U64:u64; }
 pub trait TwoAdicField { const TWO_ADICITY:usize; }
}
pub struct Field;
impl p3_field::PrimeField64 for Field { const ORDER_U64:u64=2130706433; }
impl p3_field::TwoAdicField for Field { const TWO_ADICITY:usize=24; }
type InnerVal=Field;
mod air { pub const EXTENSION_DEGREE:usize=5; }

mod params {
pub fn env_usize(name: &str, default: usize) -> usize {
    #[cfg(any(test, feature = "zk-test-hooks"))]
    {
        std::env::var(name).ok().and_then(|v| v.parse().ok()).unwrap_or(default)
    }
    #[cfg(not(any(test, feature = "zk-test-hooks")))]
    {
        let _ = name;
        default
    }
}

pub fn env_opt_usize(name: &str, default: Option<usize>) -> Option<usize> {
    #[cfg(any(test, feature = "zk-test-hooks"))]
    {
        std::env::var(name).ok().and_then(|v| v.parse().ok()).or(default)
    }
    #[cfg(not(any(test, feature = "zk-test-hooks")))]
    {
        let _ = name;
        default
    }
}

pub fn env_f64(name: &str, default: f64) -> f64 {
    #[cfg(any(test, feature = "zk-test-hooks"))]
    {
        std::env::var(name).ok().and_then(|v| v.parse().ok()).unwrap_or(default)
    }
    #[cfg(not(any(test, feature = "zk-test-hooks")))]
    {
        let _ = name;
        default
    }
}
}

mod zk_budget {
use crate::{p3_field,whir::{config::WhirConfig,zk::{zk_stages_unchecked,ZK_MASK_COORDS}}};
const FOLD_MESSAGE_FREE: usize = 2;pub fn effective_grind_bits(bits: usize) -> f64 {
    if bits == 0 {
        return 0.0;
    }
    let p = <crate::InnerVal as p3_field::PrimeField64>::ORDER_U64;
    let accepted = (p - 1) / (1u64 << bits) + 1;
    (p as f64 / accepted as f64).log2()
}

fn structural_counts(
    check: &mut impl FnMut(bool, String),
    s: usize,
    (queries, seeds): (usize, usize),
    (mask_revealed, mask_coefficients): (usize, usize),
    ood_pad: Option<(usize, usize)>,
) {
    check(
        queries < seeds,
        alloc::format!("stage {s} row seeds: {queries} queries, {seeds} seeds"),
    );
    check(
        mask_revealed <= mask_coefficients,
        alloc::format!("stage {s} mask: {mask_revealed} revealed, {mask_coefficients} coefficients"),
    );
    if let Some((pad, samples)) = ood_pad {
        check(samples <= pad, alloc::format!("stage {s} ood pad: {samples} > {pad}"));
    }
}
pub struct ZkBudget; impl ZkBudget {
    pub fn stage_violations(config: &WhirConfig, lsh: usize) -> Vec<String> {
        let mut out = Vec::new();
        let mut check = |ok: bool, what: String| {
            if !ok {
                out.push(what);
            }
        };
        // The shape the folds read, checked explicitly: a short `pow_bits`
        // is a violation, not a panic.
        for (s, rp) in config.round_parameters.iter().enumerate() {
            check(
                rp.pow_bits.len() == rp.folding_factor,
                alloc::format!(
                    "stage {s} folding grind: {} entries for {} folds",
                    rp.pow_bits.len(),
                    rp.folding_factor
                ),
            );
        }
        // The counts come from the geometry alone, not from the numerical
        // fold calculation.
        let stages = zk_stages_unchecked(config, lsh);
        for (s, st) in stages.iter().enumerate() {
            let k = st.width.trailing_zeros() as usize;
            let pad = (s > 0).then(|| {
                (st.pad_cells(), config.round_parameters[s - 1].ood_samples)
            });
            structural_counts(
                &mut check,
                s,
                (st.queries, st.seeds),
                (1 + FOLD_MESSAGE_FREE * k, ZK_MASK_COORDS * (k + 1)),
                pad,
            );
        }
        out
    }
}
}
mod whir {
pub mod config {
#[derive(Clone, Debug)]
pub struct RoundConfig {
    /// Variables folded this round.
    pub folding_factor: usize,
    /// log2 of this round's evaluation-domain size.
    pub evaluation_domain_log_size: usize,
    /// PoW bits gating the query phase of this round.
    pub queries_pow_bits: usize,
    /// PoW bits per folding step this round (one per folded variable).
    pub pow_bits: Vec<usize>,
    /// In-domain Merkle queries this round.
    pub num_queries: usize,
    /// OOD sample points drawn this round.
    pub ood_samples: usize,
    /// log2 of the inverse RS rate this round.
    pub log_inv_rate: usize,
}
#[derive(Clone, Debug)]
pub struct WhirConfig {
    /// OOD samples drawn at the initial commitment.
    pub starting_ood_samples: usize,
    /// log2 inverse rate of the initial RS code.
    pub starting_log_inv_rate: usize,
    /// Initial interleaved (folded) log height.
    pub starting_interleaved_log_height: usize,
    /// log2 of the initial evaluation domain.
    pub starting_domain_log_size: usize,
    /// PoW bits per folding step of the first fold.
    pub starting_folding_pow_bits: Vec<usize>,
    /// Per-round parameters.
    pub round_parameters: Vec<RoundConfig>,
    /// log2 degree of the final polynomial (degree `2^k - 1`).
    pub final_poly_log_degree: usize,
    /// Queries in the last round.
    pub final_queries: usize,
    /// PoW bits for the final queries.
    pub final_pow_bits: usize,
    /// PoW bits per final folding step.
    pub final_folding_pow_bits: Vec<usize>,
    /// PoW bits ground after the stripe claims are absorbed and before the
    /// batching challenge is drawn.  The grind leaves the batching error as
    /// it is: it makes each attempt at another challenge cost an expected
    /// `2^bits` hashes.  The error is the proximity-gap error of the first
    /// code over the batched stripes, which the schedule that sets this field
    /// states ([`crate::whir::jagged::whir_batch_grinding_bits`],
    /// [`crate::whir::jagged::compress_batch_grinding_bits`]).
    pub batch_pow_bits: usize,
}
impl WhirConfig {
    /// The `default_whir_config` shape upstream ships, field-independent (the
    /// two-adic domain generator is derived by the prover from
    /// `starting_domain_log_size`, so it is not stored here).
    pub fn default_whir_config() -> Self {
        let folding_factor = 4;
        Self {
            starting_ood_samples: 1,
            starting_log_inv_rate: 1,
            starting_interleaved_log_height: 12,
            starting_domain_log_size: 13,
            starting_folding_pow_bits: vec![10; folding_factor],
            round_parameters: vec![
                RoundConfig {
                    folding_factor,
                    evaluation_domain_log_size: 12,
                    queries_pow_bits: 10,
                    pow_bits: vec![10; folding_factor],
                    num_queries: 90,
                    ood_samples: 1,
                    log_inv_rate: 4,
                },
                RoundConfig {
                    folding_factor,
                    evaluation_domain_log_size: 11,
                    queries_pow_bits: 10,
                    pow_bits: vec![10; folding_factor],
                    num_queries: 15,
                    ood_samples: 1,
                    log_inv_rate: 7,
                },
            ],
            final_poly_log_degree: 4,
            final_queries: 10,
            final_pow_bits: 10,
            final_folding_pow_bits: vec![10; 8],
            batch_pow_bits: 0,
        }
    }
}
}
pub mod jagged {
use super::config::{WhirConfig,RoundConfig}; use crate::{Field as JaggedVal,p3_field};
const DEFAULT_PER_COMPONENT_TARGET_BITS: f64 = 128.0;
pub const DEFAULT_ZERO_CREDIT_FLOOR_BITS: f64 = 112.0;
pub static COMPRESS_LOG_INV_RATES: [usize; 4] = [5, 9, 10, 12];
pub const CORE_MAX_STRIPES: usize = 688;
pub const COMPRESS_MAX_STRIPES: usize = 128;
pub const WRAP_MAX_STRIPES: usize = 24;
pub const BCHKS_MIN_M: usize = 3;
pub const BATCHING_TARGET_BITS: f64 = 128.0;
pub fn whir_config_for_fold_schedule(lsh: usize, folds: &[usize], final_log: usize) -> WhirConfig {
    assert!(!folds.is_empty() && folds.iter().all(|&f| f > 0));
    assert_eq!(
        folds.iter().sum::<usize>() + final_log,
        lsh,
        "fold schedule must consume lsh exactly"
    );
    let mut config = WhirConfig::default_whir_config();
    config.starting_ood_samples = 0;
    config.starting_log_inv_rate = 1;
    config.round_parameters = folds
        .iter()
        .enumerate()
        .map(|(r, &ff)| RoundConfig {
            folding_factor: ff,
            evaluation_domain_log_size: 0,
            queries_pow_bits: 0,
            pow_bits: alloc::vec![0usize; ff],
            num_queries: 4,
            ood_samples: 1,
            log_inv_rate: 1 + 3 * (r + 1),
        })
        .collect();
    config.final_poly_log_degree = final_log;
    config.final_queries = 4;
    config.final_pow_bits = 0;
    config
}

pub fn core_whir_config(lsh: usize) -> WhirConfig {
    core_schedule(lsh, start_log_inv_rate(), Some(zero_credit_floor_bits()))
}

fn core_schedule(lsh: usize, start: usize, raw_floor: Option<f64>) -> WhirConfig {
    let mut config = core_whir_config_without_batch_grind(lsh, start, raw_floor);
    config.batch_pow_bits = whir_batch_grinding_bits();
    let batching =
        batching_credit_bits(start, lsh, 3, 0, CORE_MAX_STRIPES, config.batch_pow_bits);
    assert!(
        batching >= BATCHING_TARGET_BITS,
        "core schedule: the batching term at {CORE_MAX_STRIPES} stripes is {batching} bits < {BATCHING_TARGET_BITS}"
    );
    config
}

pub fn zero_credit_floor_bits() -> f64 {
    crate::params::env_f64("ZIREN_ZERO_CREDIT_FLOOR_BITS", DEFAULT_ZERO_CREDIT_FLOOR_BITS)
}

fn queries_with_floor(
    log_inv_rate: usize,
    pow: usize,
    m: usize,
    target: f64,
    raw_floor: Option<f64>,
) -> usize {
    let credited = min_queries_johnson_for_target(log_inv_rate, pow, m, target);
    match raw_floor {
        Some(floor) => credited.max(min_queries_johnson_for_target(log_inv_rate, 0, m, floor)),
        None => credited,
    }
}

pub fn per_component_target_bits() -> f64 {
    crate::params::env_f64("ZIREN_SOUNDNESS_TARGET_BITS", DEFAULT_PER_COMPONENT_TARGET_BITS)
}

pub fn query_grinding_bits() -> usize {
    crate::params::env_usize("ZIREN_WHIR_QUERY_GRINDING_BITS", 22)
}

pub fn whir_batch_grinding_bits() -> usize {
    crate::params::env_usize("ZIREN_WHIR_BATCH_GRINDING_BITS", 14)
}

fn start_log_inv_rate() -> usize {
    crate::params::env_usize("ZIREN_WHIR_START_LOG_INV_RATE", 1)
}

pub fn later_round_johnson_m() -> usize {
    crate::params::env_usize("ZIREN_WHIR_LATER_JOHNSON_M", 3)
}

fn core_whir_config_without_batch_grind(
    lsh: usize,
    start: usize,
    raw_floor: Option<f64>,
) -> WhirConfig {
    const ROUND0_FF: usize = 3;
    let mut rem =
        lsh.checked_sub(ROUND0_FF).expect("stacking height must exceed the round-0 folding factor");
    let mut folds = alloc::vec![ROUND0_FF];
    while rem > 6 {
        folds.push(6);
        rem -= 6;
    }
    let mut config = whir_config_for_fold_schedule(lsh, &folds, rem);
    config.starting_log_inv_rate = start;
    for (r, rp) in config.round_parameters.iter_mut().enumerate() {
        rp.log_inv_rate = start + 3 * (r + 1);
    }
    let num_rounds = config.round_parameters.len();
    let pow = query_grinding_bits();
    let mut log_dim = lsh;
    for (r, rp) in config.round_parameters.iter_mut().enumerate() {
        let rate = queried_log_inv_rate(start, r);
        let m = core_round_johnson_m(r);
        rp.num_queries =
            queries_with_floor(rate, pow, m, per_component_target_bits(), raw_floor);
        rp.queries_pow_bits = pow;
        rp.ood_samples = 2;
        rp.pow_bits =
            (1..=rp.folding_factor).map(|s| fold_grinding_bits(rate, log_dim - s, m)).collect();
        log_dim -= rp.folding_factor;
    }
    config.final_queries = queries_with_floor(
        queried_log_inv_rate(start, num_rounds - 1),
        pow,
        core_round_johnson_m(num_rounds - 1),
        per_component_target_bits(),
        raw_floor,
    );
    config.final_pow_bits = pow;
    config
}

pub fn core_round_johnson_m(r: usize) -> usize {
    if r == 0 {
        0
    } else {
        later_round_johnson_m()
    }
}

pub fn bits_per_query(log_inv_rate: usize) -> f64 {
    -((1.0 + 2f64.powi(-(log_inv_rate as i32))) / 2.0).log2()
}

fn queried_log_inv_rate(start: usize, r: usize) -> usize {
    start + 3 * r
}

pub fn compress_log_inv_rate() -> usize {
    crate::params::env_usize("ZIREN_COMPRESS_LOG_INV_RATE", 5)
}

pub fn compress_round0_folding() -> usize {
    crate::params::env_usize("ZIREN_COMPRESS_ROUND0_FOLDING", 2)
}

pub fn compress_later_folding() -> usize {
    crate::params::env_usize("ZIREN_COMPRESS_LATER_FOLDING", 4)
}

pub fn compress_johnson_m() -> usize {
    crate::params::env_usize("ZIREN_COMPRESS_JOHNSON_M", 1)
}

pub fn compress_query_grinding_bits() -> usize {
    crate::params::env_usize("ZIREN_COMPRESS_QUERY_GRINDING_BITS", 26)
}

pub fn compress_fold_grinding_bits() -> Option<usize> {
    crate::params::env_opt_usize("ZIREN_COMPRESS_FOLD_GRINDING_BITS", None)
}

pub fn compress_batch_grinding_bits() -> usize {
    crate::params::env_usize("ZIREN_COMPRESS_BATCH_GRINDING_BITS", 27)
}

pub fn bits_per_query_johnson(log_inv_rate: usize, m: usize) -> f64 {
    let sqrt_rho = 2f64.powi(-(log_inv_rate as i32)).sqrt();
    -(sqrt_rho * (1.0 + 1.0 / (2.0 * m as f64))).log2()
}

fn min_queries_johnson_for_target(log_inv_rate: usize, pow: usize, m: usize, target: f64) -> usize {
    let bits =
        if m == 0 { bits_per_query(log_inv_rate) } else { bits_per_query_johnson(log_inv_rate, m) };
    ((target - pow as f64) / bits).ceil() as usize
}

pub fn fold_soundness_bits(log_inv_rate: usize, log_dim: usize, m: usize) -> f64 {
    let rho = 2f64.powi(-(log_inv_rate as i32));
    let sqrt_rho = rho.sqrt();
    let n = 2f64.powi(log_dim as i32) / rho;
    let (list, prox_gap) = if m == 0 {
        (1.0, (1.0 - rho) / 2.0 * n + 1.0)
    } else {
        // Two valid theorems bound the exceptional challenges, so the smaller
        // bound is charged: DKT26 Theorem 4.4 (exact, `K = 2^log_dim`
        // coefficients over `n = K / rho` points) and BCHKS25 Theorem 1.5 at the
        // multiplicity `max(m, 3)`, `((2t^5 + 3 t gamma rho) n / (3 rho^(3/2)) +
        // t / sqrt(rho))` with `t = max(m, 3) + 1/2`.
        let (dkt_gap, dkt_list) =
            dkt_bounds(2f64.powi(log_dim as i32), n, DktRadius::Multiplicity(m), 1.0);
        let t = theorem_m(m) as f64 + 0.5;
        let gamma = 1.0 - sqrt_rho - sqrt_rho / (2.0 * m as f64);
        let bchks_gap = (2.0 * t.powi(5) + 3.0 * t * gamma * rho) * n / (3.0 * rho * sqrt_rho)
            + t / sqrt_rho;
        let bchks_list = t / sqrt_rho;
        if 3.0 * dkt_list + dkt_gap <= 3.0 * bchks_list + bchks_gap {
            (dkt_list, dkt_gap)
        } else {
            (bchks_list, bchks_gap)
        }
    };
    let log_field = crate::air::EXTENSION_DEGREE as f64
        * (<JaggedVal as p3_field::PrimeField64>::ORDER_U64 as f64).log2();
    log_field - (3.0 * list + prox_gap).log2()
}

pub fn fold_grinding_bits(log_inv_rate: usize, log_dim: usize, m: usize) -> usize {
    fold_grinding_bits_for_target(log_inv_rate, log_dim, m, per_component_target_bits())
}

fn fold_grinding_bits_for_target(
    log_inv_rate: usize,
    log_dim: usize,
    m: usize,
    target: f64,
) -> usize {
    // The grind of a folding step is sized by the earlier, weaker accounting
    // (BCIKS20/BCHKS25 form, `m' = m + 1/2`) and stays as the schedules shipped it:
    // the grinds are part of the transcript, so the profile digest and every key
    // built on it pin them.  The step is CHECKED with the DKT26 accounting
    // ([`fold_soundness_bits`]), which is tighter, by the schedule tests and the
    // resolvers: the shipped grind never falls below what DKT26 needs.
    let bits = fold_soundness_bits_sizing(log_inv_rate, log_dim, m).floor();
    (target - bits).ceil().max(0.0) as usize
}

fn fold_soundness_bits_sizing(log_inv_rate: usize, log_dim: usize, m: usize) -> f64 {
    let rho = 2f64.powi(-(log_inv_rate as i32));
    let sqrt_rho = rho.sqrt();
    let n = 2f64.powi(log_dim as i32) / rho;
    let (list, prox_gap) = if m == 0 {
        (1.0, (1.0 - rho) / 2.0 * n + 1.0)
    } else {
        let mp = m as f64 + 0.5;
        let gamma = 1.0 - sqrt_rho - sqrt_rho / (2.0 * m as f64);
        let gap = (2.0 * mp.powi(5) + 3.0 * mp * gamma * rho) * n / (3.0 * rho * sqrt_rho)
            + mp / sqrt_rho;
        (mp / sqrt_rho, gap)
    };
    let log_field = crate::air::EXTENSION_DEGREE as f64
        * (<JaggedVal as p3_field::PrimeField64>::ORDER_U64 as f64).log2();
    log_field - (3.0 * list + prox_gap).log2()
}

fn dkt_psi(d: f64, b: f64) -> f64 {
    1.0 + (2.0 * d - 1.0) * (2.0 * b - 1.0) + 2.0 * (b - 2.0 * d - 1.0).max(0.0)
}

fn dkt_finite_certificate(coefficients: f64, n: f64, agree: f64, curve: f64) -> Option<f64> {
    let k = coefficients as i128;
    let d = k - 1;
    let n_i = n as i128;
    let a = agree as i128;
    let ell = curve as i128;
    let m: i128 = 3;
    let c = m * a;
    let mut best: Option<f64> = None;
    for b in 1..=((c - 1) / d) {
        let local_b = (m - 1).min(b);
        let kk: i128 = (0..=b).map(|j| c - d * j).sum();
        let w: i128 = (0..=b).map(|j| j * (c - d * j)).sum();
        let r: i128 = n_i * (0..=local_b).map(|j| m - j).sum::<i128>();
        let v: i128 = n_i * (0..=local_b).map(|j| j * (m - j)).sum::<i128>();
        if kk <= r {
            continue;
        }
        let h = (ell * b).max(ell * (w - v) / (kk - r)).max(0);
        let nvar: i128 = (0..=b).map(|j| (c - d * j) * (h + 1 - ell * j)).sum();
        let neq: i128 = n_i * (0..=local_b).map(|j| (m - j) * (h + 1 - ell * j)).sum::<i128>();
        if nvar <= neq {
            continue;
        }
        let (bf, hf, df) = (b as f64, h as f64, d as f64);
        let psi = dkt_psi(df, bf);
        let bound = (2.0 * bf - 1.0) * hf
            + curve * (n - df - 1.0) * bf
            + (n - df) / (agree - df) * (curve * bf + hf * psi);
        best = Some(best.map_or(bound, |x: f64| x.min(bound)));
    }
    best
}

pub fn dkt_bounds(coefficients: f64, n: f64, radius: DktRadius, curve: f64) -> (f64, f64) {
    let d = coefficients - 1.0;
    let rho_minus = d / n;
    let sqrt_rm = rho_minus.sqrt();
    let eta0 = match radius {
        DktRadius::Multiplicity(m) => sqrt_rm / (2.0 * m as f64),
        DktRadius::Gap(g) => g,
    };
    let a = sqrt_rm + eta0;
    assert!(a <= 1.0, "DKT26: the agreement threshold exceeds one");
    let agree = (a * n).ceil();
    let m = ((sqrt_rm / (2.0 * eta0) - 1e-12).ceil()).max(BCHKS_MIN_M as f64);
    let t = m + 0.5;
    let b_jet = (t / sqrt_rm).ceil() - 1.0;
    let b_z = (t * t / (3.0 * rho_minus)).ceil() - 1.0;
    let l = d + 1.0;
    let e_ord = |h: f64, b: f64| {
        (2.0 * b - 1.0) * h
            + (n - l + 1.0) / (agree - l + 1.0) * (curve * b + h * dkt_psi(d, b))
            + curve * (n - l) * b
    };
    // A curve of degree `curve > 1` needs the challenge degree of the curve
    // (DKT26 Remark 6.1, Equation (18)): `ceil(curve * t^2 / (3 rho_-)) - 1`,
    // not the line's.  The finite interpolation certificate below is a second
    // sufficient bound; the smaller of the two is charged.  Lines (`curve = 1`,
    // every fold) keep the line value, so no schedule value moves.
    let bcf = if curve > 1.0 {
        let h_curve = (curve * t * t / (3.0 * rho_minus)).ceil() - 1.0;
        let corrected = e_ord(h_curve, b_jet);
        match dkt_finite_certificate(coefficients, n, agree, curve) {
            Some(finite) => corrected.min(finite),
            None => corrected,
        }
    } else {
        e_ord(b_z, b_jet)
    };
    let list = if agree * agree > n * d {
        b_jet.min((n * (agree - d) / (agree * agree - n * d)).floor())
    } else {
        b_jet
    };
    (bcf, list)
}

pub fn theorem_m(m: usize) -> usize {
    m.max(BCHKS_MIN_M)
}

pub fn curve_theorem_m(m0: usize) -> usize {
    (2 * m0).max(BCHKS_MIN_M)
}

pub fn grind_credit_bits(grind: usize) -> f64 {
    if grind == 0 {
        return 0.0;
    }
    let p = <JaggedVal as p3_field::PrimeField64>::ORDER_U64;
    let accepted = (p - 1) / (1u64 << grind) + 1;
    (p as f64 / accepted as f64).log2()
}

pub fn batching_soundness_bits(log_inv_rate: f64, log_n: usize, m0: usize, stripes: usize) -> f64 {
    let n = 2f64.powi(log_n as i32);
    let radius = if m0 == 0 {
        let rho = 2f64.powf(-log_inv_rate);
        DktRadius::Gap((1.0 + rho) / 2.0 - (n * rho - 1.0).sqrt() / n.sqrt())
    } else {
        DktRadius::Multiplicity(m0)
    };
    let curve = stripes.saturating_sub(1).max(1) as f64;
    let coefficients = n * 2f64.powf(-log_inv_rate);
    let (mut bcf, _) = dkt_bounds(coefficients, n, radius, curve);
    if m0 == 0 {
        // Unique decoding also admits the plain curve bound `ell ((n - k)/2 + 1)`.
        bcf = bcf.min(curve * ((n - coefficients) / 2.0 + 1.0));
    }
    let log_field = crate::air::EXTENSION_DEGREE as f64
        * (<JaggedVal as p3_field::PrimeField64>::ORDER_U64 as f64).log2();
    log_field - bcf.log2()
}

pub fn batching_credit_bits(
    log_inv_rate: usize,
    lsh: usize,
    first_fold: usize,
    m: usize,
    stripes: usize,
    grind: usize,
) -> f64 {
    // The stripes batch over the row code of the first oracle, `2^(lsh - k0 + rate)`
    // points (DKT26 Corollary 6.6).
    let raw = batching_soundness_bits(
        log_inv_rate as f64,
        lsh - first_fold + log_inv_rate,
        m,
        stripes,
    );
    raw.floor() + grind_credit_bits(grind)
}

pub fn compress_whir_config(lsh: usize) -> WhirConfig {
    size_tuned_whir_config(lsh, SizeTunedParams::compress())
}

pub fn wrap_whir_config(lsh: usize) -> WhirConfig {
    size_tuned_whir_config(lsh, SizeTunedParams::wrap())
}

pub fn size_tuned_whir_config(lsh: usize, params: SizeTunedParams) -> WhirConfig {
    size_tuned_whir_config_for_target(lsh, params, per_component_target_bits())
}

fn size_tuned_whir_config_for_target(
    lsh: usize,
    params: SizeTunedParams,
    target: f64,
) -> WhirConfig {
    let rate = params.log_inv_rate;
    let k0 = params.round0_folding;
    assert!(
        lsh + rate <= k0 + <JaggedVal as p3_field::TwoAdicField>::TWO_ADICITY,
        "size-tuned schedule: the first oracle at stacking height {lsh}, folding factor {k0} \
         and rate 2^-{rate} exceeds the field's two-adic subgroup",
    );
    let mut rem =
        lsh.checked_sub(k0).expect("stacking height must exceed the round-0 folding factor");
    let mut folds = alloc::vec![k0];
    while rem > 7 {
        folds.push(params.later_folding);
        rem -= params.later_folding;
    }
    let mut config = whir_config_for_fold_schedule(lsh, &folds, rem);
    config.starting_log_inv_rate = rate;
    let num_rounds = config.round_parameters.len();
    let rates = params.queried_rates(num_rounds);
    let pow = params.query_pow;
    let m = params.johnson_m;
    let mut log_dim = lsh;
    for (r, rp) in config.round_parameters.iter_mut().enumerate() {
        // The oracle round `r` commits is the one phase `r + 1` opens; the last
        // round commits nothing and keeps the next rate of the progression.
        rp.log_inv_rate = rates.get(r + 1).copied().unwrap_or(rates[r] + 3);
        rp.num_queries = queries_with_floor(rates[r], pow, m, target, params.raw_floor);
        rp.queries_pow_bits = pow;
        rp.ood_samples = 2;
        rp.pow_bits = (1..=rp.folding_factor)
            .map(|s| {
                params.fold_pow.unwrap_or_else(|| {
                    fold_grinding_bits_for_target(rates[r], log_dim - s, m, target)
                })
            })
            .collect();
        log_dim -= rp.folding_factor;
    }
    config.final_queries =
        queries_with_floor(rates[num_rounds - 1], pow, m, target, params.raw_floor);
    config.final_pow_bits = pow;
    config.batch_pow_bits = params.batch_pow;
    let batching =
        batching_credit_bits(rates[0], lsh, k0, m, params.max_stripes, params.batch_pow);
    assert!(
        batching >= BATCHING_TARGET_BITS,
        "size-tuned schedule: the batching term at {} stripes is {batching} bits < {}",
        params.max_stripes,
        BATCHING_TARGET_BITS,
    );
    config
}
#[derive(Clone, Copy, Debug)]
pub struct SizeTunedParams {
    /// `log2(1/rho)` of the first committed oracle.
    pub log_inv_rate: usize,
    /// The first folding factor.
    pub round0_folding: usize,
    /// The folding factor of every later round.
    pub later_folding: usize,
    /// The Johnson-bound multiplicity the queries are counted with; 0 is
    /// unique decoding.
    pub johnson_m: usize,
    /// Grinding on every query phase, in bits.
    pub query_pow: usize,
    /// Grinding on every folding challenge, in bits; `None` grinds each step
    /// what its own folding error needs ([`fold_grinding_bits`]).
    pub fold_pow: Option<usize>,
    /// Grinding on the stripe batching, in bits.
    pub batch_pow: usize,
    /// Explicit `log2(1/rho)` of the oracle each query phase opens, phase 0
    /// being `log_inv_rate`; `None` is the progression `log_inv_rate + 3r`.
    /// Nondecreasing.  A schedule with more rounds than entries continues the
    /// progression by three, one with fewer drops the tail.
    pub log_inv_rates: Option<&'static [usize]>,
    /// Zero-credit floor in bits: each query count is raised to the least
    /// count worth this many raw bits with no grind ([`zero_credit_floor_bits`]).
    pub raw_floor: Option<f64>,
    /// The most stripes a proof of this schedule batches under its one
    /// batching challenge; the schedule is checked at this count
    /// ([`batching_credit_bits`]).
    pub max_stripes: usize,
}
impl SizeTunedParams {
    pub fn queried_rates(&self, num_rounds: usize) -> Vec<usize> {
        let mut rates: Vec<usize> = match self.log_inv_rates {
            Some(list) => list.iter().copied().take(num_rounds).collect(),
            None => Vec::new(),
        };
        if rates.is_empty() {
            rates.push(self.log_inv_rate);
        }
        while rates.len() < num_rounds {
            let last = *rates.last().unwrap();
            rates.push(last + 3);
        }
        assert!(rates.windows(2).all(|w| w[0] <= w[1]), "queried rates must be nondecreasing");
        assert_eq!(rates[0], self.log_inv_rate, "first queried rate is the starting rate");
        rates
    }

    pub fn compress() -> Self {
        Self {
            log_inv_rate: compress_log_inv_rate(),
            round0_folding: compress_round0_folding(),
            later_folding: compress_later_folding(),
            johnson_m: compress_johnson_m(),
            query_pow: compress_query_grinding_bits(),
            fold_pow: compress_fold_grinding_bits(),
            batch_pow: compress_batch_grinding_bits(),
            // An explicit first rate (`ZIREN_COMPRESS_LOG_INV_RATE`) selects the
            // plain +3 progression again.
            log_inv_rates: if crate::params::env_opt_usize("ZIREN_COMPRESS_LOG_INV_RATE", None)
                .is_some()
            {
                None
            } else {
                Some(&COMPRESS_LOG_INV_RATES)
            },
            raw_floor: Some(zero_credit_floor_bits()),
            max_stripes: COMPRESS_MAX_STRIPES,
        }
    }

    pub const fn wrap_defaults() -> Self {
        Self {
            log_inv_rate: 3,
            round0_folding: 2,
            later_folding: 4,
            johnson_m: 3,
            query_pow: 24,
            fold_pow: None,
            batch_pow: 24,
            log_inv_rates: None,
            raw_floor: None,
            max_stripes: WRAP_MAX_STRIPES,
        }
    }

    pub fn wrap() -> Self {
        let env = crate::params::env_usize;
        let defaults = Self::wrap_defaults();
        Self {
            log_inv_rate: env("ZIREN_WRAP_LOG_INV_RATE", defaults.log_inv_rate),
            round0_folding: env("ZIREN_WRAP_ROUND0_FOLDING", defaults.round0_folding),
            later_folding: env("ZIREN_WRAP_LATER_FOLDING", defaults.later_folding),
            johnson_m: env("ZIREN_WRAP_JOHNSON_M", defaults.johnson_m),
            query_pow: env("ZIREN_WRAP_WHIR_QUERY_GRINDING_BITS", defaults.query_pow),
            fold_pow: crate::params::env_opt_usize(
                "ZIREN_WRAP_FOLD_GRINDING_BITS",
                defaults.fold_pow,
            ),
            batch_pow: env("ZIREN_WRAP_BATCH_GRINDING_BITS", defaults.batch_pow),
            log_inv_rates: None,
            raw_floor: None,
            max_stripes: WRAP_MAX_STRIPES,
        }
    }
}
#[derive(Clone, Copy, Debug)]
pub enum DktRadius {
    /// `eta0 = sqrt(rho_-) / (2m)`; the theorem's multiplicity is `max(m, 3)`.
    Multiplicity(usize),
    /// An explicit gap `eta0` to the Johnson radius (unique decoding).
    Gap(f64),
}
}
pub mod compact_params {
use super::config::WhirConfig; use super::jagged::{bits_per_query_johnson,fold_soundness_bits,whir_config_for_fold_schedule};
#[derive(Clone, Debug)]
pub struct CompactWhirParameters {
    pub folds: Vec<usize>,
    /// Rates of the oracles actually queried, including the final query phase.
    pub queried_log_inv_rates: Vec<usize>,
    pub johnson_m: usize,
    /// Target of every query round and every folding step, in bits.
    pub component_target_bits: f64,
    pub query_grinding_bits: usize,
    pub folding_grinding_bits: usize,
    pub batching_grinding_bits: usize,
    pub ood_samples: usize,
}impl Default for CompactWhirParameters {
    fn default() -> Self {
        Self {
            folds: vec![3, 4, 4, 3, 3],
            queried_log_inv_rates: vec![6, 7, 9, 10, 11],
            johnson_m: 1,
            component_target_bits: 145.0,
            query_grinding_bits: 28,
            folding_grinding_bits: 28,
            batching_grinding_bits: 28,
            ood_samples: 2,
        }
    }
}impl CompactWhirParameters {
    /// The batching term of these parameters at [`COMPACT_MAX_STRIPES`] stripes
    /// with the batching grind credited (DKT26 curve form over the first oracle's
    /// row code); an error if it falls below the batching target.
    pub fn check_batching(&self, lsh: usize) -> Result<(), String> {
        let batching = super::jagged::batching_credit_bits(
            self.queried_log_inv_rates[0],
            lsh,
            self.folds[0],
            self.johnson_m,
            COMPACT_MAX_STRIPES,
            self.batching_grinding_bits,
        );
        if batching < super::jagged::BATCHING_TARGET_BITS {
            return Err(format!("the batching term is {batching} bits at {COMPACT_MAX_STRIPES} stripes"));
        }
        Ok(())
    }

    /// Validate geometry, solve query counts for the target and check that the
    /// folding grind lifts every folding step to it. Batching and OOD sampling
    /// are not checked here (see the Solidity package parameter model).
    pub fn resolve(&self, lsh: usize) -> Result<WhirConfig, String> {
        let fail = |message: &str| Err(message.to_owned());
        if self.folds.is_empty() || self.folds.len() != self.queried_log_inv_rates.len() {
            return fail("one queried rate is required for each fold, including final queries");
        }
        if self.folds.iter().any(|&f| f == 0 || f > 8) || self.folds.iter().sum::<usize>() >= lsh {
            return fail("folds must be 1..=8 and leave at least one final variable");
        }
        if self.johnson_m == 0 || self.johnson_m > 64 || self.ood_samples < 2 {
            return fail("Johnson m must be 1..=64; retain at least two OOD samples");
        }
        if !self.component_target_bits.is_finite() || self.component_target_bits < 128.0 {
            return fail("compact component target must not be reduced below 128 bits");
        }
        if [self.query_grinding_bits, self.folding_grinding_bits, self.batching_grinding_bits]
            .into_iter()
            .any(|g| g > 28)
        {
            return fail("base-field grinding witness search is capped at 28 bits");
        }
        let mut remaining = lsh;
        let mut previous_rate = 0;
        for (&fold, &rate) in self.folds.iter().zip(&self.queried_log_inv_rates) {
            if rate == 0 || rate > 24 || rate < previous_rate {
                return fail("queried rates must be positive, nondecreasing and at most 24");
            }
            // DFT batch height is 2^(remaining + rate - fold), not the
            // interleaved matrix's total number of cells 2^(remaining+rate).
            if remaining + rate - fold > 24 {
                return fail("interleaved DFT height exceeds KoalaBear's two-adicity");
            }
            remaining -= fold;
            previous_rate = rate;
        }
        let mut cfg = whir_config_for_fold_schedule(lsh, &self.folds, remaining);
        cfg.starting_log_inv_rate = self.queried_log_inv_rates[0];
        cfg.batch_pow_bits = self.batching_grinding_bits;
        let mut log_dim = lsh;
        for (i, round) in cfg.round_parameters.iter_mut().enumerate() {
            let queried_rate = self.queried_log_inv_rates[i];
            let bits = bits_per_query_johnson(queried_rate, self.johnson_m);
            if !bits.is_finite() || bits <= 0.0 {
                return fail("Johnson agreement bound must be strictly below one");
            }
            for step in 1..=round.folding_factor {
                let step_bits = fold_soundness_bits(queried_rate, log_dim - step, self.johnson_m);
                if step_bits.floor() + (self.folding_grinding_bits as f64)
                    < self.component_target_bits
                {
                    return fail("folding grind leaves a folding step below the target");
                }
            }
            log_dim -= round.folding_factor;
            round.num_queries = ((self.component_target_bits - self.query_grinding_bits as f64)
                / bits)
                .ceil() as usize;
            // A non-final fold commits the code queried by the next round.
            // The last fold never commits; repeat its consumed rate there.
            round.log_inv_rate =
                self.queried_log_inv_rates.get(i + 1).copied().unwrap_or(queried_rate);
            round.queries_pow_bits = self.query_grinding_bits;
            round.pow_bits = vec![self.folding_grinding_bits; round.folding_factor];
            round.ood_samples = if i + 1 == self.folds.len() { 0 } else { self.ood_samples };
        }
        cfg.final_queries = cfg.round_parameters.last().unwrap().num_queries;
        cfg.final_pow_bits = self.query_grinding_bits;
        // These shape-template fields are not consumed by stacked WHIR; keep
        // their values consistent with the actual first/last folding grinds.
        cfg.starting_folding_pow_bits = cfg.round_parameters[0].pow_bits.clone();
        cfg.final_folding_pow_bits = cfg.round_parameters.last().unwrap().pow_bits.clone();
        Ok(cfg)
    }
}pub const COMPACT_MAX_STRIPES: usize = 544;pub fn compact_whir_config(lsh: usize) -> WhirConfig {
    let params = CompactWhirParameters::default();
    params.check_batching(lsh).expect("compact batching term");
    params.resolve(lsh).expect("valid compact WHIR parameters")
}
}
pub mod zk {
use super::config::WhirConfig; use crate::{Field as F,p3_field}; const EF_DIM:usize=5;
pub const ZK_MASK_CELLS: usize = 1 << 14;
pub const ZK_MASK_COORDS: usize = 2;
pub const INPUT_MASK_ROWS: usize = ZK_MASK_COORDS * EF_DIM;
pub const ZK_MAX_STRIPES: usize = 544;
pub const ZK_FINAL_MIX_POW_BITS: usize = 14;
#[derive(Clone, Copy, Debug)]
pub struct ZkStage {
    pub width: usize,
    pub seeds: usize,
    pub main: usize,
    pub aux: usize,
    /// Entries of the previous stage's fold this oracle carries in its
    /// auxiliary block: the folded auxiliary block, then the folded seeds.
    pub carried: usize,
    pub domain_log: usize,
    pub queries: usize,
}impl ZkStage {
    /// Uniform pad cells of this stage's auxiliary block after the row
    /// rounding (`aux` rows of `width`, less the mask coordinates and the
    /// carried entries): the cells that absorb the previous round's OOD
    /// answers.  Meaningless for the input stage (`carried == 0`).
    pub fn pad_cells(&self) -> usize {
        (self.aux * self.width).saturating_sub(ZK_MASK_COORDS * self.width + self.carried)
    }

    pub fn coefficients(&self) -> usize {
        self.seeds + self.main + self.aux
    }

    pub fn len(&self) -> usize {
        self.coefficients() * self.width
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    fn main_offset(&self) -> usize {
        self.seeds * self.width
    }

    fn aux_offset(&self) -> usize {
        (self.seeds + self.main) * self.width
    }

    fn main_len(&self) -> usize {
        self.main * self.width
    }

    fn aux_len(&self) -> usize {
        self.aux * self.width
    }

    fn main_vars(&self) -> usize {
        self.main_len().trailing_zeros() as usize
    }

    fn aux_vars(&self) -> usize {
        ceil_log2(self.aux_len())
    }

    /// Where the carried entries start in the auxiliary block of a folded
    /// oracle, after its own mask rows.
    fn carried_offset(&self) -> usize {
        ZK_MASK_COORDS * self.width
    }

    /// `log2` of the oracle's rate: `coefficients / 2^domain_log`.
    pub fn log_inv_rate(&self) -> f64 {
        self.domain_log as f64 - (self.coefficients() as f64).log2()
    }
}pub fn region_cells(lsh: usize) -> usize {
    ZK_MASK_CELLS.min(1usize << (lsh - 1))
}

pub fn zk_seeds(queries: usize) -> usize {
    queries + 1
}

fn ceil_log2(n: usize) -> usize {
    n.next_power_of_two().trailing_zeros() as usize
}

pub fn zk_stages(config: &WhirConfig, lsh: usize) -> Vec<ZkStage> {
    let stages = zk_stages_unchecked(config, lsh);
    // The hiding budgets, enforced wherever a schedule is used: the prover,
    // the verifier and the circuit all derive their stages here.
    let violations = crate::zk_budget::ZkBudget::stage_violations(config, lsh);
    assert!(
        violations.is_empty(),
        "zk opening: the schedule breaks a hiding budget: {violations:?}"
    );
    stages
}

pub(crate) fn zk_stages_unchecked(config: &WhirConfig, lsh: usize) -> Vec<ZkStage> {
    let n = config.round_parameters.len();
    assert!(n >= 2, "zk opening: the schedule commits no folded oracle");
    let mut stages: Vec<ZkStage> = Vec::with_capacity(n);
    let mut rem = lsh;
    for s in 0..n {
        let k = config.round_parameters[s].folding_factor;
        assert!(rem >= k, "zk opening: the schedule folds more variables than a stripe has");
        let width = 1usize << k;
        let queries =
            if s + 1 < n { config.round_parameters[s].num_queries } else { config.final_queries };
        let (aux, carried, rate) = match stages.last() {
            None => {
                assert!(
                    region_cells(lsh).is_multiple_of(width),
                    "zk opening: the mask region does not split into the input rows"
                );
                (INPUT_MASK_ROWS + region_cells(lsh) / width, 0, config.starting_log_inv_rate)
            }
            Some(prev) => {
                let carried = prev.aux + prev.seeds;
                let pad = config.round_parameters[s - 1].ood_samples.max(1);
                let mut aux = ZK_MASK_COORDS + (carried + pad).div_ceil(width);
                // ZK-OOD-SEEDS.md F1: an auxiliary block of `2^v` entries sums
                // (under `eq`) to one, like the main block, so the OOD answer
                // could not tell `(main + c, aux - c)` from `(main, aux)`.
                // One more row of uniform pad breaks the power of two.
                if (aux * width).is_power_of_two() {
                    aux += 1;
                }
                (aux, carried, config.round_parameters[s - 1].log_inv_rate)
            }
        };
        let stage = ZkStage {
            width,
            seeds: zk_seeds(queries),
            main: (1usize << rem) / width,
            aux,
            carried,
            domain_log: rem - k + rate,
            queries,
        };
        assert!(
            stage.coefficients() <= 1usize << stage.domain_log,
            "zk opening: stage {s} rows of {} coefficients exceed their 2^{} points",
            stage.coefficients(),
            stage.domain_log
        );
        stages.push(stage);
        rem -= k;
    }
    stages
}

pub fn final_mix_pow_bits(config: &WhirConfig) -> usize {
    config.final_pow_bits.min(ZK_FINAL_MIX_POW_BITS)
}

pub fn final_mix_bits(last: &ZkStage, m: usize) -> f64 {
    // Maximum-degree convention: a row polynomial of `coefficients` entries has
    // degree `coefficients - 1`, and the BCHKS25 interpolant is charged with
    // that degree.  The rate rho = (coefficients - 1) / 2^domain_log is used for
    // everything the bound reads: the interpolation degree, the list size and
    // the proximity radius gamma = 1 - sqrt(rho) - sqrt(rho)/(2m) (the radius
    // moves with rho, it is NOT kept at the coefficient-count radius).
    let log_inv_rate = last.domain_log as f64 - ((last.coefficients() - 1) as f64).log2();
    fold_soundness_bits_at(log_inv_rate, last.domain_log, m)
}

pub fn terminal_mix_credit(config: &WhirConfig, lsh: usize) -> f64 {
    let last = *zk_stages(config, lsh).last().expect("a stage");
    final_mix_bits(&last, zk_compact_parameters().johnson_m).floor()
        + crate::zk_budget::effective_grind_bits(final_mix_pow_bits(config))
}

pub fn bits_per_query_johnson_at(log_inv_rate: f64, m: usize) -> f64 {
    log_inv_rate / 2.0 - (1.0 + 1.0 / (2.0 * m as f64)).log2()
}

pub fn fold_soundness_bits_at(log_inv_rate: f64, log_len: usize, m: usize) -> f64 {
    let rho = 2f64.powf(-log_inv_rate);
    let sqrt_rho = rho.sqrt();
    let n = 2f64.powi(log_len as i32);
    // The smaller of two valid bounds is charged (see `jagged::fold_soundness_bits`):
    // DKT26 Theorem 4.4 (exact) and BCHKS25 Theorem 1.5 at max(m, 3).
    let (dkt_gap, dkt_list) = super::jagged::dkt_bounds(
        n * rho,
        n,
        super::jagged::DktRadius::Multiplicity(m),
        1.0,
    );
    let t = super::jagged::theorem_m(m) as f64 + 0.5;
    let gamma = 1.0 - sqrt_rho - sqrt_rho / (2.0 * m as f64);
    let bchks_gap =
        (2.0 * t.powi(5) + 3.0 * t * gamma * rho) * n / (3.0 * rho * sqrt_rho) + t / sqrt_rho;
    let bchks_list = t / sqrt_rho;
    let (list, gap) = if 3.0 * dkt_list + dkt_gap <= 3.0 * bchks_list + bchks_gap {
        (dkt_list, dkt_gap)
    } else {
        (bchks_list, bchks_gap)
    };
    let log_field = EF_DIM as f64 * (<F as p3_field::PrimeField64>::ORDER_U64 as f64).log2();
    log_field - (3.0 * list + gap).log2()
}

pub fn zk_batching_bits(config: &WhirConfig, lsh: usize, m: usize, stripes: usize) -> f64 {
    let first = zk_stages_unchecked(config, lsh)[0];
    // The stripes are a curve of degree stripes - 1 over the first oracle's row code
    // of 2^domain_log points (DKT26 Corollary 6.6).
    super::jagged::batching_soundness_bits(first.log_inv_rate(), first.domain_log, m, stripes)
}

pub fn zk_compact_parameters() -> super::compact_params::CompactWhirParameters {
    super::compact_params::CompactWhirParameters {
        folds: alloc::vec![4, 4, 4, 4],
        queried_log_inv_rates: alloc::vec![6, 9, 11, 13],
        johnson_m: 1,
        component_target_bits: 129.5,
        query_grinding_bits: 27,
        folding_grinding_bits: 27,
        batching_grinding_bits: 27,
        ood_samples: 2,
    }
}

pub fn zk_compact_whir_config(lsh: usize) -> WhirConfig {
    let params = zk_compact_parameters();
    let mut cfg = params.resolve(lsh).expect("valid zk compact WHIR parameters");
    let target = params.component_target_bits;
    let m = params.johnson_m;
    let floor = super::jagged::zero_credit_floor_bits();
    let n = cfg.round_parameters.len();
    loop {
        let stages = zk_stages(&cfg, lsh);
        let mut changed = false;
        for (s, stage) in stages.iter().enumerate() {
            let pow = if s + 1 < n {
                cfg.round_parameters[s].queries_pow_bits
            } else {
                cfg.final_pow_bits
            };
            let bits = bits_per_query_johnson_at(stage.log_inv_rate(), m);
            // The credited count, raised to the count worth the zero-credit
            // floor with no grind.
            let credited = ((target - pow as f64) / bits).ceil() as usize;
            let queries = credited.max((floor / bits).ceil() as usize);
            let slot = if s + 1 < n {
                &mut cfg.round_parameters[s].num_queries
            } else {
                &mut cfg.final_queries
            };
            if *slot != queries {
                *slot = queries;
                changed = true;
            }
        }
        if !changed {
            break;
        }
    }
    // The last round's queries are the final queries.
    cfg.round_parameters[n - 1].num_queries = cfg.final_queries;
    for (s, stage) in zk_stages(&cfg, lsh).iter().enumerate() {
        let rp = &cfg.round_parameters[s];
        for step in 1..=rp.folding_factor {
            let log_len = stage.domain_log + rp.folding_factor - step;
            let bits = fold_soundness_bits_at(stage.log_inv_rate(), log_len, m).floor()
                + crate::zk_budget::effective_grind_bits(rp.pow_bits[step - 1]);
            assert!(
                bits >= target,
                "zk compact schedule: stage {s} folding step {step} at {bits} bits < {target}"
            );
            let raw = fold_soundness_bits_at(stage.log_inv_rate(), log_len, m);
            assert!(
                raw >= floor,
                "zk compact schedule: stage {s} folding step {step} at {raw} raw bits < {floor}"
            );
        }
    }
    // The batching challenge at the most stripes an opening may carry.
    let batch = zk_batching_bits(&cfg, lsh, m, ZK_MAX_STRIPES).floor()
        + crate::zk_budget::effective_grind_bits(cfg.batch_pow_bits);
    assert!(
        batch >= target,
        "zk compact schedule: the batching term at {ZK_MAX_STRIPES} stripes is {batch} bits < {target}"
    );
    // Defense in depth: the terminal mix γ⋆ meets the target with its grind.
    let mix = terminal_mix_credit(&cfg, lsh);
    assert!(mix >= target, "zk compact schedule: the final mix at {mix} bits < {target}");
    // Test-only: every grind at the hooks' bits, the queries unchanged.
    #[cfg(any(test, feature = "zk-test-hooks"))]
    if let Some(g) = crate::zk_test_hooks::grinding_bits() {
        cfg.batch_pow_bits = g;
        cfg.final_pow_bits = g;
        cfg.starting_folding_pow_bits.iter_mut().for_each(|b| *b = g);
        cfg.final_folding_pow_bits.iter_mut().for_each(|b| *b = g);
        for rp in &mut cfg.round_parameters {
            rp.queries_pow_bits = g;
            rp.pow_bits.iter_mut().for_each(|b| *b = g);
        }
    }
    cfg
}
}
}

fn main() {
 std::panic::set_hook(Box::new(|_| {}));
 for profile in ["core","compress","q6","private","wrap"] {
  for lsh in [21usize] {
   let attempt=std::panic::catch_unwind(|| {
    let cfg=match profile {
     "core"=>whir::jagged::core_whir_config(lsh),
     "compress"=>whir::jagged::compress_whir_config(lsh),
     "q6"=>whir::compact_params::compact_whir_config(lsh),
     "wrap"=>whir::jagged::wrap_whir_config(lsh),
     _=>whir::zk::zk_compact_whir_config(lsh),
    };
    let mut output=String::new();
    output+=&format!("S {profile} {lsh} {} {} {}\n",cfg.final_poly_log_degree,cfg.batch_pow_bits,cfg.final_pow_bits);
    let stages=if profile=="private" { Some(whir::zk::zk_stages(&cfg,lsh)) } else { None };
    let mut rem=lsh;
    // The wrap schedule is read for its batching term; its queries and folds are not swept.
    if profile!="wrap" {
    for (i,rp) in cfg.round_parameters.iter().enumerate() {
     let m=if profile=="core" {if i==0 {0} else {3}} else {1};
     let rate=if i==0 {cfg.starting_log_inv_rate} else {cfg.round_parameters[i-1].log_inv_rate};
     let (c,d)=if let Some(st)=&stages {(st[i].coefficients(),1usize<<st[i].domain_log)} else {(1,1usize<<rate)};
     let queries=if i+1==cfg.round_parameters.len() {cfg.final_queries} else {rp.num_queries};
     let target=if profile=="q6" {117} else {112};
     output+=&format!("Q {profile}/{lsh}/{i} {c} {d} {m} {queries} {target}\n");
     for step in 1..=rp.folding_factor {
      let (log_len,bits)=if let Some(st)=&stages {
       let log_len=st[i].domain_log+rp.folding_factor-step;
       (log_len,whir::zk::fold_soundness_bits_at(st[i].log_inv_rate(),log_len,m))
      } else {(rem-step+rate,whir::jagged::fold_soundness_bits(rate,rem-step,m))};
      output+=&format!("F {profile}/{lsh}/{i}/{step} {c} {d} {} {m} {} {bits:.15}\n",1usize<<log_len,bits.floor() as usize);
     }
     if let Some(st)=&stages {
      let st=&st[i];
      output+=&format!("G {profile}/{lsh}/{i} {} {} {} {} {} {}\n",st.width,st.seeds,st.main,st.aux,st.carried,st.domain_log);
     }
     rem-=rp.folding_factor;
    }
    }
    // The batching term as each profile's schedule check calls it.
    let (log_inv_rate,log_n,m,stripes,first_fold,k)=match profile {
     "private"=>{
      let first=whir::zk::zk_stages_unchecked(&cfg,lsh)[0];
      (first.log_inv_rate(),first.domain_log,whir::zk::zk_compact_parameters().johnson_m,whir::zk::ZK_MAX_STRIPES,cfg.round_parameters[0].folding_factor,first.coefficients())
     }
     _=>{
      let rate=cfg.starting_log_inv_rate;
      let fold=cfg.round_parameters[0].folding_factor;
      let (m,stripes)=match profile {
       "core"=>(0usize,whir::jagged::CORE_MAX_STRIPES),
       "compress"=>(whir::jagged::SizeTunedParams::compress().johnson_m,whir::jagged::COMPRESS_MAX_STRIPES),
       "wrap"=>(whir::jagged::SizeTunedParams::wrap().johnson_m,whir::jagged::WRAP_MAX_STRIPES),
       _=>(whir::compact_params::CompactWhirParameters::default().johnson_m,whir::compact_params::COMPACT_MAX_STRIPES),
      };
      (rate as f64,lsh-fold+rate,m,stripes,fold,1usize<<(lsh-fold))
     }
    };
    let bits=whir::jagged::batching_soundness_bits(log_inv_rate,log_n,m,stripes);
    output+=&format!("B {profile}/{lsh} {k} {} {m} {stripes} {} {bits:.15} {log_inv_rate:?} {first_fold}\n",1usize<<log_n,bits.floor() as usize);
    // The same inputs through dkt_bounds: the curve bound and the line bound.
    let n=2f64.powi(log_n as i32);
    let coefficients=n*2f64.powf(-log_inv_rate);
    let radius=if m==0 {
     let rho=2f64.powf(-log_inv_rate);
     whir::jagged::DktRadius::Gap((1.0+rho)/2.0-(n*rho-1.0).sqrt()/n.sqrt())
    } else { whir::jagged::DktRadius::Multiplicity(m) };
    let curve=stripes.saturating_sub(1).max(1) as f64;
    let (curve_bound,_)=whir::jagged::dkt_bounds(coefficients,n,radius,curve);
    let (line_bound,_)=whir::jagged::dkt_bounds(coefficients,n,radius,1.0);
    output+=&format!("D {profile}/{lsh} {coefficients:?} {} {curve_bound:?} {line_bound:?}\n",coefficients as i128);
    if let Some(st)=&stages {
      let last=st.last().unwrap();
      let bits=whir::zk::final_mix_bits(last,1);
      output+=&format!("M private/{lsh} {} {} 1 {} {bits:.15}\n",last.coefficients()-1,1usize<<last.domain_log,bits.floor() as usize);
    }
    output
   });
   match attempt {
    Ok(output)=>print!("{output}"),
    Err(error)=>{
     let reason=error.downcast_ref::<String>().cloned().or_else(||error.downcast_ref::<&str>().map(|s|s.to_string())).unwrap_or("non-string panic".into());
     println!("R {profile} {lsh} {}",reason.replace('\n'," "));
    }
   }
  }
 }
}
