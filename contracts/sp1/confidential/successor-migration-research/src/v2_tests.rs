use super::*;
use crate::{migrate, Generation, Predecessor, MAINNET_MAGIC, SUCCESSOR_DIGEST_DOMAIN};
use cxfer_core::ImtAccumulator;

#[path = "../../provenance-voa/tests/common/mod.rs"]
mod voa_chain;

struct Gen1;
impl Generation for Gen1 {
    const BITCOIN_NETWORK: [u8; 4] = MAINNET_MAGIC;
    const ID: Hash = [1; 32];
}

const START: u32 = 969_026;
const L: u64 = 978_941;
const ETCH_HEIGHT: u32 = 948_242;

fn h(x: u8) -> Hash {
    [x; 32]
}
fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}
fn ctx() -> Context {
    Context { bitcoin_network: MAINNET_MAGIC, generation: h(1), chain_binding: h(7) }
}
fn scan() -> ScanReflection {
    let mut s = ScanReflection::genesis();
    s.height = L;
    let mut c = ImtAccumulator::new();
    c.insert(&h(9));
    s.consumed_outpoints_root = provenance_voa::consumed_root(&c);
    s.consumed_outpoints_count = 2;
    s
}
fn base() -> EtchBase {
    EtchBase::raw(h(0x11), h(0x22), h(0x33), ETCH_HEIGHT)
}
fn pool() -> PoolStateV2 {
    PoolStateV2::genesis(START, Some(START)).unwrap()
}
fn state() -> V2State {
    V2State::new(ctx(), scan(), pool(), base()).unwrap()
}
fn with_pool(f: impl FnOnce(&mut PoolStateV2)) -> Result<V2State, V2Error> {
    let mut p = pool();
    f(&mut p);
    V2State::new(ctx(), scan(), p, base())
}
/// A pool at `processed` with a matching root window.
fn pool_at(processed: u32) -> PoolStateV2 {
    let mut p = pool();
    p.processed = processed;
    p
}

// ───────────── legacy encodings unchanged ─────────────

#[test]
fn legacy_digests_are_unchanged() {
    assert_eq!(hex(&ScanReflection::genesis().digest()), "76cd653a3e997bc0fc0c36f6f678ca61438819ca0e34ed3e3125329350239ce5");
    assert_eq!(btc_pool_scan::STATE_DOMAIN, b"tacit-pool-scan-state-v1");
    assert_eq!(SUCCESSOR_DIGEST_DOMAIN, b"tacit-reflection-voa-v1");
    let legacy_pool = ScanState::genesis(START, imt_empty_root(), 1, Some(START));
    assert_eq!(hex(&legacy_pool.digest()), LEGACY_POOL_GENESIS_DIGEST);
    let m = migrate::<Gen1>(Predecessor::Legacy(&scan()), 0, 0, h(7), START, h(5)).unwrap();
    assert_eq!(hex(&m.successor.digest()), LEGACY_V1_SUCCESSOR_DIGEST);
}
// Pinned from the baseline 21bbdf5b before this module existed.
const LEGACY_POOL_GENESIS_DIGEST: &str = "21860de08ca6081546b4abfe590638c18b0ced3c00541482f2ad1f0759b7940d";
const LEGACY_V1_SUCCESSOR_DIGEST: &str = "fb6d952e2c2d39327581f9f0a6e3c5014042efc71d232992dc7de91959b27ad4";

// ───────────── deterministic encoding ─────────────

#[test]
fn encoding_is_deterministic() {
    assert_eq!(pool().encode(), pool().encode());
    assert_eq!(state().digest(), state().digest());
    assert_eq!(base().encode(), base().encode());
    // Frontier slots at zero bits of the size never reach the encoding.
    let mut p = pool();
    p.tree.left[3] = h(0xee);
    assert_eq!(p.encode(), pool().encode());
}

#[test]
fn pool_encoding_layout_is_fixed() {
    let e = pool().encode();
    assert!(e.starts_with(POOL_STATE_V2_DOMAIN));
    // domain ‖ 2×(root, count) ‖ nf ‖ tree(size, root, len, DEPTH slots) ‖ start ‖ processed ‖ roots ‖ latched ‖ 2 options
    let expected = POOL_STATE_V2_DOMAIN.len() + 128 + 40 + (8 + 32 + 4 + 32 * DEPTH) + 8 + (4 + 36) + 4 + (1 + 4) + 1;
    assert_eq!(e.len(), expected);
    let b = base().encode();
    assert_eq!(b.len(), ETCH_BASE_V2_DOMAIN.len() + 32 * 3 + 4);
    assert_eq!(&b[b.len() - 4..], &ETCH_HEIGHT.to_be_bytes());
}

#[test]
fn every_committed_field_moves_the_digest() {
    let d = state().digest();
    let mut seen = vec![d];
    let mut push = |s: Result<V2State, V2Error>| {
        let x = s.unwrap().digest();
        assert!(!seen.contains(&x));
        seen.push(x);
    };
    push(with_pool(|p| p.processed += 1));
    push(with_pool(|p| p.successor_rule_height = None));
    push(with_pool(|p| p.recovery_height = Some(START - 1)));
    push(with_pool(|p| p.nf_slots = 2));
    push(with_pool(|p| p.latched = vec![h(4)]));
    let mut s = scan();
    s.height += 1;
    push(V2State::new(ctx(), s, pool(), base()));
    let mut c = ctx();
    c.chain_binding = h(8);
    push(V2State::new(c, scan(), pool(), base()));
}

// ───────────── domain separation ─────────────

#[test]
fn v2_domains_are_distinct_from_each_other_and_from_v1() {
    let all: [&[u8]; 5] = [V2_DIGEST_DOMAIN, POOL_STATE_V2_DOMAIN, ETCH_BASE_V2_DOMAIN, SUCCESSOR_DIGEST_DOMAIN, btc_pool_scan::STATE_DOMAIN];
    for i in 0..all.len() {
        for j in 0..all.len() {
            if i != j {
                assert!(!all[i].starts_with(all[j]), "{:?} is prefixed by {:?}", all[i], all[j]);
            }
        }
    }
}

#[test]
fn same_fields_under_another_domain_give_another_digest() {
    let p = pool();
    let body = &p.encode()[POOL_STATE_V2_DOMAIN.len()..];
    let mut v1 = btc_pool_scan::STATE_DOMAIN.to_vec();
    v1.extend_from_slice(body);
    assert_ne!(keccak_bytes(&v1), p.digest());
    // The V2 state digest is not the V1 successor digest over comparable inputs.
    let m = migrate::<Gen1>(Predecessor::Legacy(&scan()), 0, 0, h(7), START, h(5)).unwrap();
    assert_ne!(m.successor.digest(), state().digest());
    // The etch base's standalone digest is domain-separated from the V2 state's.
    assert_ne!(base().digest(), state().digest());
}

// ───────────── frontier ordering ─────────────

#[test]
fn processed_above_live_is_refused() {
    let p = pool_at(L as u32 + 1);
    assert_eq!(V2State::new(ctx(), scan(), p, base()).err(), Some(V2Error::FrontierOrder));
}

#[test]
fn level_and_lagging_frontiers_are_valid_and_distinct() {
    let level = V2State::new(ctx(), scan(), pool_at(L as u32), base()).unwrap();
    assert!(level.is_level());
    let lag = V2State::new(ctx(), scan(), pool_at(L as u32 - 1), base()).unwrap();
    assert!(!lag.is_level());
    assert_eq!((lag.live_height(), lag.processed()), (L, L as u32 - 1));
    assert_ne!(level.digest(), lag.digest(), "P and L are committed separately");
}

#[test]
fn processed_below_start_and_window_ahead_are_refused() {
    assert!(matches!(with_pool(|p| p.processed = START - 2), Err(V2Error::Pool(_))));
    assert!(matches!(with_pool(|p| p.roots = vec![(START + 5, p.tree.root)]), Err(V2Error::Pool(_))));
    assert!(PoolStateV2::genesis(0, None).is_err());
}

#[test]
fn recovery_height_cannot_exceed_processed() {
    assert!(matches!(with_pool(|p| p.recovery_height = Some(p.processed + 1)), Err(V2Error::Pool(_))));
    assert!(with_pool(|p| p.recovery_height = Some(p.processed)).is_ok());
}

// ───────────── consumed-state consistency ─────────────

#[test]
fn pool_state_carries_no_consumed_copy() {
    let mut s1 = scan();
    let mut c = ImtAccumulator::new();
    c.insert(&h(9));
    c.insert(&h(10));
    s1.consumed_outpoints_root = provenance_voa::consumed_root(&c);
    s1.consumed_outpoints_count = 3;
    let a = state();
    let b = V2State::new(ctx(), s1, pool(), base()).unwrap();
    assert_eq!(a.pool().encode(), b.pool().encode(), "the pool encoding has no consumed field");
    assert_ne!(a.digest(), b.digest(), "the single accumulator is committed through the reflection");
}

#[test]
fn malformed_consumed_accumulator_is_refused() {
    let mut s = scan();
    s.consumed_outpoints_count = 0;
    assert!(matches!(V2State::new(ctx(), s, pool(), base()), Err(V2Error::Consumed(_))));
    let mut s = scan();
    s.consumed_outpoints_root = imt_empty_root();
    assert!(matches!(V2State::new(ctx(), s, pool(), base()), Err(V2Error::Consumed(_))), "count 2 with the empty root");
    let mut s = scan();
    s.consumed_outpoints_count = 1;
    assert!(matches!(V2State::new(ctx(), s, pool(), base()), Err(V2Error::Consumed(_))), "count 1 with a non-empty root");
    let mut s = scan();
    s.consumed_outpoints_count = TREE_SLOTS + 1;
    assert!(matches!(V2State::new(ctx(), s, pool(), base()), Err(V2Error::Consumed(_))));
}

#[test]
fn legacy_pool_copy_must_equal_the_reflection_set() {
    let s = scan();
    let mut legacy = ScanState::genesis(START, s.consumed_outpoints_root, s.consumed_outpoints_count, Some(START));
    let p = PoolStateV2::from_scan_state(&legacy, &s).unwrap();
    assert_eq!(p, pool());
    legacy.consumed_slots += 1;
    assert!(matches!(PoolStateV2::from_scan_state(&legacy, &s), Err(V2Error::Consumed(_))));
    legacy.consumed_slots -= 1;
    legacy.consumed_root = imt_empty_root();
    assert!(matches!(PoolStateV2::from_scan_state(&legacy, &s), Err(V2Error::Consumed(_))));
}

// ───────────── etch-base commitment ─────────────

#[test]
fn etch_base_authenticates_from_a_real_etch() {
    let ch = voa_chain::long_history();
    let roots = ch.roots();
    let b = EtchBase::authenticate(&ch.asset, &ch.etch_witness(), &roots, 1).unwrap();
    let leaves = BaseLeaves::from_etch(&ch.asset, &ch.etch_witness(), &roots).unwrap();
    assert_eq!(leaves.leaves(), &[b.leaf()]);
    assert_eq!((b.asset(), b.etch_txid(), b.etch_height()), (ch.asset, ch.etch.txid, 1));
    assert_eq!(b.commitment_hash(), cxfer_core::commitment_hash_compressed(&ch.c0).unwrap());
}

#[test]
fn etch_base_refuses_wrong_asset_tampered_etch_and_zero_height() {
    let ch = voa_chain::long_history();
    let roots = ch.roots();
    assert!(EtchBase::authenticate(&h(0x11), &ch.etch_witness(), &roots, 1).is_err());
    let mut w = ch.etch_witness();
    let last = w.tx.len() - 5;
    w.tx[last] ^= 1;
    assert!(EtchBase::authenticate(&ch.asset, &w, &roots, 1).is_err());
    assert!(EtchBase::authenticate(&ch.asset, &ch.etch_witness(), &roots, 0).is_err());
}

#[test]
fn every_etch_field_is_committed_and_tamper_breaks_resume() {
    let good = state();
    let attested = good.digest();
    good.resume(&attested).unwrap();
    for b in [
        EtchBase::raw(h(0x12), h(0x22), h(0x33), ETCH_HEIGHT),
        EtchBase::raw(h(0x11), h(0x23), h(0x33), ETCH_HEIGHT),
        EtchBase::raw(h(0x11), h(0x22), h(0x34), ETCH_HEIGHT),
        EtchBase::raw(h(0x11), h(0x22), h(0x33), ETCH_HEIGHT + 1),
    ] {
        let s = V2State::new(ctx(), scan(), pool(), b).unwrap();
        assert_eq!(s.resume(&attested), Err(V2Error::Digest));
        assert_ne!(b.digest(), base().digest());
    }
}

#[test]
fn malformed_etch_base_is_refused() {
    for b in [
        EtchBase::raw([0; 32], h(0x22), h(0x33), ETCH_HEIGHT),
        EtchBase::raw(h(0x11), [0; 32], h(0x33), ETCH_HEIGHT),
        EtchBase::raw(h(0x11), h(0x22), [0; 32], ETCH_HEIGHT),
        EtchBase::raw(h(0x11), h(0x22), h(0x33), 0),
        EtchBase::raw(h(0x11), h(0x22), h(0x33), L as u32 + 1),
    ] {
        assert!(matches!(V2State::new(ctx(), scan(), pool(), b), Err(V2Error::EtchBase(_))));
    }
}

// ───────────── recovery disabled ─────────────

#[test]
fn recovery_is_disabled_even_when_level_and_attested() {
    assert!(!RECOVERY_ENABLED);
    let s = V2State::new(ctx(), scan(), pool_at(L as u32), base()).unwrap();
    assert!(s.is_level());
    assert_eq!(s.authorize_recovery(&s.digest()), Err(V2Error::RecoveryDisabled));
}
