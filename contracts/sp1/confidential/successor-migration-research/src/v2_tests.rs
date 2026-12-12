use super::*;
use crate::ancestry::*;
use crate::{contract_settle_migration, migrate, AnchorRecord, Generation, Predecessor, PredecessorView, MAINNET_MAGIC, SUCCESSOR_DIGEST_DOMAIN};
use cxfer_core::bitcoin::double_sha256;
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
    PoolStateV2::genesis(START, None).unwrap()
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
    let expected = POOL_STATE_V2_DOMAIN.len() + 128 + 40 + (8 + 32 + 4 + 32 * DEPTH) + 8 + (4 + 36) + 4 + 1 + 1;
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
    let mut legacy = ScanState::genesis(START, s.consumed_outpoints_root, s.consumed_outpoints_count, None);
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
        assert_ne!(b.digest(), base().digest());
        let s = V2State::new(ctx(), scan(), pool(), b).unwrap();
        assert_eq!(s.resume(&attested), Err(V2Error::Digest));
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

// ───────────── Phase 7.3 review: populated conversion and per-field digest coverage ─────────────

/// A structurally valid legacy A2 state with every set, the tree, the root window and the latches populated.
fn populated_legacy(s: &ScanReflection) -> ScanState {
    let mut p = ScanState::genesis(START, s.consumed_outpoints_root, s.consumed_outpoints_count, None);
    p.voa = VoaState { root: h(0x41), count: 17 };
    p.unbacked_exits = VoaState { root: h(0x42), count: 3 };
    p.nf_root = h(0x43);
    p.nf_slots = 9;
    p.tree.size = 5; // bits 0 and 2 are live
    p.tree.left[0] = h(0x44);
    p.tree.left[2] = h(0x45);
    p.tree.root = h(0x46);
    p.next_height = START + 41;
    p.roots = vec![(START - 1, h(0x47)), (START + 12, h(0x48)), (START + 40, h(0x46))];
    p.latched = vec![h(0x01), h(0x02)];
    p.validate().unwrap();
    p
}

#[test]
fn populated_legacy_state_converts_field_for_field() {
    let s = scan();
    let legacy = populated_legacy(&s);
    let p = PoolStateV2::from_scan_state(&legacy, &s).unwrap();
    assert_eq!((p.voa.clone(), p.unbacked_exits.clone()), (legacy.voa.clone(), legacy.unbacked_exits.clone()));
    assert_eq!((p.nf_root, p.nf_slots), (legacy.nf_root, legacy.nf_slots));
    assert_eq!(p.tree, legacy.tree);
    assert_eq!(p.roots, legacy.roots);
    assert_eq!(p.latched, legacy.latched);
    assert_eq!((p.start_height, p.processed), (START, START + 40));
    assert_eq!((p.successor_rule_height, p.recovery_height), (None, None));
    let st = V2State::new(ctx(), s, p.clone(), base()).unwrap();
    st.resume(&st.digest()).unwrap();
    // The legacy encoding carries the consumed copy; the V2 encoding does not, so V2 is shorter by exactly root + count.
    let legacy_body = legacy.encode().len() - btc_pool_scan::STATE_DOMAIN.len();
    let v2_body = p.encode().len() - POOL_STATE_V2_DOMAIN.len();
    assert_eq!(legacy_body - 40 + 1, v2_body, "minus consumed root+slots, plus the unset recovery-height flag");
}

#[test]
fn every_pool_and_context_field_is_committed() {
    let s = scan();
    let p0 = PoolStateV2::from_scan_state(&populated_legacy(&s), &s).unwrap();
    let digest = |c: Context, s: ScanReflection, p: PoolStateV2| V2State::new(c, s, p, base()).unwrap().digest();
    let d0 = digest(ctx(), s.clone(), p0.clone());
    let mut seen = vec![d0];
    let mut check = |name: &str, d: Hash| {
        assert!(!seen.contains(&d), "{name} is not committed");
        seen.push(d);
    };
    let pool_case = |f: &dyn Fn(&mut PoolStateV2)| {
        let mut p = p0.clone();
        f(&mut p);
        digest(ctx(), s.clone(), p)
    };
    check("voa root", pool_case(&|p| p.voa.root = h(0x51)));
    check("voa count", pool_case(&|p| p.voa.count += 1));
    check("unbacked root", pool_case(&|p| p.unbacked_exits.root = h(0x52)));
    check("unbacked count", pool_case(&|p| p.unbacked_exits.count += 1));
    check("nullifier root", pool_case(&|p| p.nf_root = h(0x53)));
    check("nullifier slots", pool_case(&|p| p.nf_slots += 1));
    check("tree size", pool_case(&|p| p.tree.size = 4));
    check("tree live slot", pool_case(&|p| p.tree.left[2] = h(0x54)));
    check("tree root", pool_case(&|p| {
        p.tree.root = h(0x55);
        let n = p.roots.len();
        p.roots[n - 1].1 = h(0x55);
    }));
    check("root window entry", pool_case(&|p| p.roots[1].1 = h(0x56)));
    check("root window height", pool_case(&|p| p.roots[1].0 += 1));
    let unchecked = |c: Context, p: PoolStateV2| V2State::new_unchecked(c, s.clone(), p, base()).digest();
    let mut p_start = p0.clone();
    p_start.start_height -= 1;
    check("start height", unchecked(ctx(), p_start));
    let mut p_rule = p0.clone();
    p_rule.successor_rule_height = Some(START + 5);
    check("successor rule height", unchecked(ctx(), p_rule));
    let mut s2 = s.clone();
    let mut c = ImtAccumulator::new();
    c.insert(&h(0x57));
    s2.consumed_outpoints_root = provenance_voa::consumed_root(&c);
    check("consumed root", digest(ctx(), s2, p0.clone()));
    let mut s3 = scan();
    let mut c = ImtAccumulator::new();
    c.insert(&h(9));
    c.insert(&h(0x58));
    s3.consumed_outpoints_root = provenance_voa::consumed_root(&c);
    s3.consumed_outpoints_count = 3;
    check("consumed count", digest(ctx(), s3, p0.clone()));
    let mut c1 = ctx();
    c1.bitcoin_network = SIGNET_MAGIC;
    check("network", unchecked(c1, p0.clone()));
    let mut c2 = ctx();
    c2.generation = h(2);
    check("generation", digest(c2, s.clone(), p0.clone()));
}

// ───────────── Phase 7.4: shared ancestry and initialization ─────────────

/// The long-history fixture's headers (etch block first) placed so the chain ends at `T = L + live`.
struct Fx {
    ch: voa_chain::Chain,
    live: u32,
}
impl Fx {
    fn new(live: u32) -> Self {
        Fx { ch: voa_chain::long_history(), live }
    }
    fn n(&self) -> usize {
        self.ch.headers.len()
    }
    fn tip(&self) -> u32 {
        L as u32 + self.live
    }
    fn low(&self) -> u32 {
        self.tip() - (self.n() as u32 - 1)
    }
    fn refs(&self) -> Vec<&[u8]> {
        self.ch.headers.iter().map(|x| x.as_slice()).collect()
    }
    /// Hash of block L inside the chain.
    fn prev_live(&self) -> Hash {
        double_sha256(&self.ch.headers[(L as u32 - self.low()) as usize])
    }
    fn init(&self, segs: &[&[&[u8]]], live: u32, cont: Hash) -> Result<PendingV2, InitError> {
        initialize_with_asset::<Gen1>(&self.ch.asset, &scan(), 0, 0, h(7), cont, segs, live, &self.ch.etch_witness())
    }
}

#[test]
fn valid_single_segment_initializes() {
    let fx = Fx::new(5);
    let refs = fx.refs();
    let init = fx.init(&[&refs], 5, fx.prev_live()).unwrap();
    let a = init.ancestry();
    assert_eq!((a.live_height(), a.tip_height(), a.low()), (L as u32, fx.tip(), fx.low()));
    assert_eq!(a.tip_hash(), double_sha256(fx.ch.headers.last().unwrap()));
    assert_eq!(a.prev_live(), fx.prev_live());
    let b = init.state().base();
    assert_eq!((b.asset(), b.etch_txid(), b.etch_height()), (fx.ch.asset, fx.ch.etch.txid, fx.low()));
    assert_eq!(b.commitment_hash(), cxfer_core::commitment_hash_compressed(&fx.ch.c0).unwrap());
    let leaves = provenance_voa::BaseLeaves::from_etch(&fx.ch.asset, &fx.ch.etch_witness(), &a.roots_through(fx.low()).unwrap()).unwrap();
    assert_eq!(leaves.leaves(), &[b.leaf()]);
    assert_eq!((init.state().live_height(), init.state().processed()), (L, START - 1));
    init.state().verify_base(a, &fx.ch.etch_witness()).unwrap();
    assert_eq!(init.state().authorize_recovery(&init.state().digest()), Err(V2Error::RecoveryDisabled));
}

#[test]
fn legacy_handoff_authentication_is_preserved() {
    let fx = Fx::new(5);
    let refs = fx.refs();
    let init = fx.init(&[&refs], 5, fx.prev_live()).unwrap();
    let legacy = migrate::<Gen1>(Predecessor::Legacy(&scan()), 0, 0, h(7), START, fx.prev_live()).unwrap();
    assert_eq!(init.rebased_from_digest(), legacy.rebased_from_digest);
    // The legacy settlement still matches the anchor to the predecessor and returns the tip the ancestry passes through.
    let live = AnchorRecord { digest: scan().digest(), consumed: 0, crossout: 0, tip: fx.prev_live() };
    let none = AnchorRecord { digest: [0; 32], consumed: 0, crossout: 0, tip: [0; 32] };
    assert_eq!(contract_settle_migration(&PredecessorView { handoff: none, live }, &init.rebased_from_digest()), Ok(init.continues_from()));
    assert_eq!(init.ancestry().prev_live(), init.continues_from());
    let stale = AnchorRecord { digest: h(0x99), ..live };
    assert_eq!(contract_settle_migration(&PredecessorView { handoff: none, live: stale }, &init.rebased_from_digest()), Err(crate::Error::StaleAnchor));
    // An undrained predecessor is refused by the legacy drain check before any ancestry work.
    let r = initialize_with_asset::<Gen1>(&fx.ch.asset, &scan(), 1, 0, h(7), fx.prev_live(), &[&refs], 5, &fx.ch.etch_witness());
    assert_eq!(r.err(), Some(InitError::Legacy(crate::Error::ConsumedNotDrained)));
}

#[test]
fn two_linked_segments_match_one() {
    let fx = Fx::new(5);
    let refs = fx.refs();
    let k = refs.len() / 2;
    let one = fx.init(&[&refs], 5, fx.prev_live()).unwrap();
    let two = fx.init(&[&refs[..k], &refs[k..]], 5, fx.prev_live()).unwrap();
    assert_eq!(one.state().digest(), two.state().digest());
    assert_eq!((one.ancestry().tip_hash(), one.ancestry().low()), (two.ancestry().tip_hash(), two.ancestry().low()));
    assert_eq!(two.ancestry().root_at(fx.low() + k as u32), one.ancestry().root_at(fx.low() + k as u32));
}

#[test]
fn broken_segment_junctions_are_refused() {
    let fx = Fx::new(5);
    let refs = fx.refs();
    let k = refs.len() / 2;
    // A dropped header at the junction: both segments are valid chains on their own.
    let r = Ancestry::verify(&[&refs[..k], &refs[k + 1..]], L, 5, &[0; 32]);
    assert_eq!(r.err(), Some(AncestryError::Junction(1)));
    // Segments out of order.
    let r = Ancestry::verify(&[&refs[k..], &refs[..k]], L, 5, &[0; 32]);
    assert_eq!(r.err(), Some(AncestryError::Junction(1)));
    // A header from another chain at the junction.
    let other = voa_chain::mine(None, &h(0x77), 9);
    let mut tail = vec![other.as_slice()];
    tail.extend_from_slice(&refs[k + 1..]);
    assert!(matches!(Ancestry::verify(&[&refs[..k], &tail], L, 5, &[0; 32]), Err(AncestryError::Junction(1)) | Err(AncestryError::Segment(1))));
    // A broken link inside one segment.
    let mut gap = refs.clone();
    gap.remove(3);
    assert_eq!(Ancestry::verify(&[&gap], L, 5, &[0; 32]).err(), Some(AncestryError::Segment(0)));
}

#[test]
fn incorrect_tip_derivation_is_refused() {
    let fx = Fx::new(5);
    let refs = fx.refs();
    // A live count that disagrees with the chain moves L's position off the committed tip.
    assert_eq!(fx.init(&[&refs], 4, fx.prev_live()).err(), Some(InitError::Ancestry(AncestryError::PrevLive)));
    assert_eq!(fx.init(&[&refs], 6, fx.prev_live()).err(), Some(InitError::Ancestry(AncestryError::PrevLive)));
    // A chain that does not pass through the predecessor tip.
    assert_eq!(fx.init(&[&refs], 5, h(0x55)).err(), Some(InitError::Ancestry(AncestryError::PrevLive)));
    // Zero live headers, or more than the proposed guest bound.
    assert_eq!(Ancestry::verify(&[&refs], L, 0, &fx.prev_live()).err(), Some(AncestryError::LiveCount));
    assert_eq!(Ancestry::verify(&[&refs], L, MAX_LIVE_BLOCKS + 1, &fx.prev_live()).err(), Some(AncestryError::LiveCount));
    // A chain shorter than its live range.
    assert_eq!(Ancestry::verify(&[&refs[..3]], L, 5, &fx.prev_live()).err(), Some(AncestryError::ShortOfLive));
    // When the chain starts at L + 1, the first header's prev must be block L.
    let fx1 = Fx::new(fx.n() as u32);
    assert_eq!(fx1.low(), L as u32 + 1);
    assert_eq!(Ancestry::verify(&[&refs], L, fx.n() as u32, &h(0x55)).err(), Some(AncestryError::PrevLive));
    let a = Ancestry::verify(&[&refs], L, fx.n() as u32, &refs[0][4..36].try_into().unwrap()).unwrap();
    assert_eq!(a.prev_live(), [0; 32], "the fixture's first header has a zero prev");
}

#[test]
fn height_overflow_is_refused() {
    let fx = Fx::new(5);
    let refs = fx.refs();
    assert_eq!(Ancestry::verify(&[&refs], u32::MAX as u64 + 1, 1, &[0; 32]).err(), Some(AncestryError::HeightOverflow));
    assert_eq!(Ancestry::verify(&[&refs], u32::MAX as u64, 1, &[0; 32]).err(), Some(AncestryError::HeightOverflow));
    assert_eq!(Ancestry::verify(&[&refs], (u32::MAX - 4) as u64, 5, &[0; 32]).err(), Some(AncestryError::HeightOverflow), "L + live = u32::MAX + 1");
    assert_eq!(Ancestry::verify(&[&refs], (u32::MAX - 5) as u64, 5, &[0; 32]).err().map(|e| e != AncestryError::HeightOverflow), Some(true), "T = u32::MAX itself is representable");
    // A chain longer than T + 1 would start below height 0.
    assert_eq!(Ancestry::verify(&[&refs], 3, 5, &[0; 32]).err(), Some(AncestryError::HeightOverflow));
}

#[test]
fn global_bounds_are_enforced() {
    let seg = MAX_HEADER_CHAIN_FOR_TEST;
    assert_eq!(check_bounds(&[(seg, seg * 80), (seg, seg * 80)]), Ok((MAX_ANCESTRY_HEADERS, MAX_ANCESTRY_HEADER_BYTES)));
    assert_eq!(check_bounds(&[]), Err(AncestryError::NoSegments));
    assert_eq!(check_bounds(&[(1, 80), (1, 80), (1, 80)]), Err(AncestryError::TooManySegments));
    assert_eq!(check_bounds(&[(1, 80), (0, 0)]), Err(AncestryError::EmptySegment(1)));
    assert_eq!(check_bounds(&[(seg + 1, (seg + 1) * 80)]), Err(AncestryError::SegmentTooLong(0)));
    assert_eq!(check_bounds(&[(seg, seg * 80), (seg, seg * 80 + 1)]), Err(AncestryError::TooManyBytes));
    assert_eq!(check_bounds(&[(1, usize::MAX), (1, 1)]), Err(AncestryError::TooManyBytes));
    // Through verify: oversized headers fail the byte bound before any hashing.
    let big = vec![0u8; 6 * 1024 * 1024];
    let segs: [&[&[u8]]; 2] = [&[big.as_slice()], &[big.as_slice()]];
    assert_eq!(Ancestry::verify(&segs, L, 1, &[0; 32]).err(), Some(AncestryError::TooManyBytes));
    let fx = Fx::new(5);
    let refs = fx.refs();
    assert_eq!(Ancestry::verify(&[&refs[..1], &refs[1..2], &refs[2..]], L, 5, &[0; 32]).err(), Some(AncestryError::TooManySegments));
}
const MAX_HEADER_CHAIN_FOR_TEST: usize = provenance_voa::MAX_HEADER_CHAIN;

#[test]
fn missing_etch_block_is_refused() {
    let fx = Fx::new(5);
    let refs = fx.refs();
    // The same chain without the etch block (it starts one block higher).
    let r = fx.init(&[&refs[1..]], 5, fx.prev_live());
    assert_eq!(r.err(), Some(InitError::State(V2Error::EtchBase("etch block is not in the ancestry"))));
}

#[test]
fn etch_height_comes_from_the_header_position() {
    // The same etch under a different tip lands at a different, derived height.
    let fx = Fx::new(5);
    let refs = fx.refs();
    let a = fx.init(&[&refs], 5, fx.prev_live()).unwrap();
    let mut s2 = scan();
    s2.height = L - 7;
    let cont = double_sha256(&fx.ch.headers[(L as u32 - 7 - (fx.tip() - 7 - (fx.n() as u32 - 1))) as usize]);
    let b = initialize_with_asset::<Gen1>(&fx.ch.asset, &s2, 0, 0, h(7), cont, &[&refs], 5, &fx.ch.etch_witness()).unwrap();
    assert_eq!(b.state().base().etch_height() + 7, a.state().base().etch_height());
    // A state committing any other height for the same etch is refused against its ancestry.
    let st = a.state();
    let wrong = EtchBase::raw(st.base().asset(), st.base().etch_txid(), st.base().commitment_hash(), st.base().etch_height() + 1);
    let bad = V2State::new(st.context(), st.scan().clone(), st.pool().clone(), wrong).unwrap();
    assert!(matches!(bad.verify_base(a.ancestry(), &fx.ch.etch_witness()), Err(V2Error::EtchBase(_))));
}

#[test]
fn incorrect_asset_is_refused() {
    let fx = Fx::new(5);
    let refs = fx.refs();
    assert_ne!(fx.ch.asset, TAC_ASSET);
    assert_eq!(TAC_ASSET, cxfer_core::LEGACY_BRIDGE_ASSETS[0]);
    // The public path pins TAC: a non-TAC etch does not authenticate.
    let r = initialize::<Gen1>(&scan(), 0, 0, h(7), fx.prev_live(), &[&refs], 5, &fx.ch.etch_witness());
    assert_eq!(r.err(), Some(InitError::State(V2Error::EtchBase("etch does not authenticate"))));
    let r = initialize_with_asset::<Gen1>(&h(0x11), &scan(), 0, 0, h(7), fx.prev_live(), &[&refs], 5, &fx.ch.etch_witness());
    assert!(matches!(r.err(), Some(InitError::State(V2Error::EtchBase(_)))));
    // A tampered etch transaction no longer proves into the ancestry.
    let mut w = fx.ch.etch_witness();
    let last = w.tx.len() - 5;
    w.tx[last] ^= 1;
    let r = initialize_with_asset::<Gen1>(&fx.ch.asset, &scan(), 0, 0, h(7), fx.prev_live(), &[&refs], 5, &w);
    assert!(matches!(r.err(), Some(InitError::State(V2Error::EtchBase(_)))));
}

// ───────────── Phase 7.5 A: trust-boundary corrections ─────────────

#[test]
fn pending_initialization_carries_no_trusted_digest_and_sits_below_its_tip() {
    let fx = Fx::new(5);
    let refs = fx.refs();
    let p = fx.init(&[&refs], 5, fx.prev_live()).unwrap();
    // Premature: the pending state is still at L; its ancestry already reaches T, which only the first cycle applies.
    assert_eq!(p.state().live_height(), L);
    assert_eq!(p.ancestry().tip_height(), L as u32 + 5);
    // The only digest a pending exposes is recomputed from its state; there is no field to overwrite.
    assert_eq!(p.state().digest(), p.state().clone().digest());
    // Mutating a copy of the state changes the copy's digest, never the pending's.
    let mut s2 = p.state().scan().clone();
    s2.note_count += 1;
    let forged = V2State::new(p.state().context(), s2, p.state().pool().clone(), p.state().base().clone()).unwrap();
    assert_ne!(forged.digest(), p.state().digest());
}

#[test]
fn pool_start_is_pinned_by_network() {
    assert_eq!(canonical_pool_start(MAINNET_MAGIC), Some(969_026));
    assert_eq!(canonical_pool_start(SIGNET_MAGIC), Some(323_699));
    assert_eq!(canonical_pool_start([0x0b, 0x11, 0x09, 0x07]), None, "testnet3 has no V2 pool");
    // The existing activation configuration: the pool services' BTC_POOL_START_HEIGHT.
    let cfg = include_str!("../../../../../worker-relay/render.yaml");
    let starts: Vec<&str> = cfg.lines().collect::<Vec<_>>().windows(2).filter(|w| w[0].contains("key: BTC_POOL_START_HEIGHT")).map(|w| w[1].trim().trim_start_matches("value:").trim().trim_matches('"')).collect();
    assert!(starts.contains(&"969026") && starts.contains(&"323699"), "{starts:?}");
    assert!(starts.iter().all(|v| *v == "969026" || *v == "323699"), "{starts:?}");
    // A caller-selected start is refused, on either side of the canonical one.
    for start in [START - 1, START + 1] {
        let p = PoolStateV2::genesis(start, None).unwrap();
        assert_eq!(V2State::new(ctx(), scan(), p, base()).err(), Some(V2Error::Pool("pool start is not the network's canonical start")));
    }
    // A network with no canonical start cannot initialize.
    struct Testnet;
    impl Generation for Testnet {
        const BITCOIN_NETWORK: [u8; 4] = [0x0b, 0x11, 0x09, 0x07];
        const ID: Hash = [1; 32];
    }
    let fx = Fx::new(5);
    let refs = fx.refs();
    let r = initialize_with_asset::<Testnet>(&fx.ch.asset, &scan(), 0, 0, h(7), fx.prev_live(), &[&refs], 5, &fx.ch.etch_witness());
    assert_eq!(r.err(), Some(InitError::State(V2Error::Pool("no canonical pool start for this network"))));
}

#[test]
fn provenance_roots_span_junctions_but_never_the_future() {
    let fx = Fx::new(5);
    let refs = fx.refs();
    let k = refs.len() / 2;
    let a = Ancestry::verify(&[&refs[..k], &refs[k..]], L, 5, &fx.prev_live()).unwrap();
    let through = fx.low() + k as u32 + 3; // three blocks into the second segment
    let r = a.roots_through(through).unwrap();
    for x in [fx.low(), fx.low() + k as u32 - 1, fx.low() + k as u32, through] {
        assert!(r.contains(&a.root_at(x).unwrap()), "height {x} is in the window across the junction");
    }
    for x in [through + 1, a.tip_height()] {
        assert!(!r.contains(&a.root_at(x).unwrap()), "height {x} is after the evidence height");
    }
    assert_eq!(a.window_low(through), Some(fx.low()));
    assert!(a.roots_through(a.tip_height() + 1).is_err());
    assert!(a.roots_through(fx.low() - 1).is_err());
}

#[test]
fn future_evidence_is_rejected() {
    // The etch proves into its own block's root; against roots that stop one block earlier it is future evidence.
    let fx = Fx::new(5);
    let refs = fx.refs();
    let a = Ancestry::verify(&[&fx.refs()], L, 5, &fx.prev_live()).unwrap();
    let ch = &fx.ch;
    assert!(provenance_voa::BaseLeaves::from_etch(&ch.asset, &ch.etch_witness(), &a.roots_through(fx.low()).unwrap()).is_some());
    // Prepend nothing: build a chain whose window for the etch's height minus one excludes it.
    let b = Ancestry::verify(&[&refs[1..]], L, 5, &fx.prev_live()).unwrap();
    assert!(provenance_voa::BaseLeaves::from_etch(&ch.asset, &ch.etch_witness(), &b.roots_through(b.low()).unwrap()).is_none());
    // A later hop's block proves into its own root only from its own height on.
    let hop = ch.hop(5);
    let hop_height = fx.low() + 5;
    let root = cxfer_core::bitcoin::verify_merkle_path(&hop.block.txid, &[hop.block.coinbase_txid], 1);
    assert_eq!(Some(root), a.root_at(hop_height));
    assert!(a.roots_through(hop_height).unwrap().contains(&root));
    assert!(!a.roots_through(hop_height - 1).unwrap().contains(&root));
}

#[test]
fn successor_activation_is_disabled_in_v2() {
    let p = PoolStateV2::genesis(START, Some(START)).unwrap();
    assert_eq!(V2State::new(ctx(), scan(), p, base()).err(), Some(V2Error::Pool(SUCCESSOR_DISABLED)));
    struct Active;
    impl Generation for Active {
        const BITCOIN_NETWORK: [u8; 4] = MAINNET_MAGIC;
        const ID: Hash = [1; 32];
        const ACTIVATION: Option<u32> = Some(START);
    }
    let fx = Fx::new(5);
    let refs = fx.refs();
    let r = initialize_with_asset::<Active>(&fx.ch.asset, &scan(), 0, 0, h(7), fx.prev_live(), &[&refs], 5, &fx.ch.etch_witness());
    assert_eq!(r.err(), Some(InitError::State(V2Error::Pool(SUCCESSOR_DISABLED))));
}
