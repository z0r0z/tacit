use super::*;
use cxfer_core::ImtAccumulator;
use provenance_voa::{fold_scan, VoaAccumulator, VoaEntry};

pub struct Gen1;
impl Generation for Gen1 {
    const BITCOIN_NETWORK: [u8; 4] = MAINNET_MAGIC;
    const ID: Hash = [1; 32];
}
pub struct Gen2;
impl Generation for Gen2 {
    const BITCOIN_NETWORK: [u8; 4] = MAINNET_MAGIC;
    const ID: Hash = [2; 32];
}
struct Testnet1;
impl Generation for Testnet1 {
    const BITCOIN_NETWORK: [u8; 4] = [0x0b, 0x11, 0x09, 0x07];
    const ID: Hash = [1; 32];
}

fn h(x: u8) -> Hash {
    [x; 32]
}
const CB: Hash = [7; 32];
const START: u32 = 900_259;

fn legacy() -> ScanReflection {
    let mut s = ScanReflection::genesis();
    s.height = 978_728;
    s.consumed_count = 2;
    s.folded_crossout_count = 1;
    let mut c = ImtAccumulator::new();
    c.insert(&h(9));
    s.consumed_outpoints_root = provenance_voa::consumed_root(&c);
    s.consumed_outpoints_count = 2;
    s.eth_refl_digest = h(10);
    s
}
fn rec(digest: Hash, consumed: u64, crossout: u64, tip: Hash) -> AnchorRecord {
    AnchorRecord { digest, consumed, crossout, tip }
}
fn migrated() -> (GuestMigration, TrustedPrior) {
    let s = legacy();
    let m = migrate::<Gen1>(Predecessor::Legacy(&s), 2, 3, CB, START, h(11)).unwrap();
    let view = PredecessorView { handoff: rec([0; 32], 0, 0, [0; 32]), live: rec(s.digest(), 2, 3, h(11)) };
    let t = settle(&view, &m).unwrap();
    (m, t)
}

#[test]
fn exact_legacy_genesis_digest_matches_deployed_constant() {
    let hex: String = ScanReflection::genesis().digest().iter().map(|b| format!("{b:02x}")).collect();
    assert_eq!(hex, "76cd653a3e997bc0fc0c36f6f678ca61438819ca0e34ed3e3125329350239ce5", "ConfidentialPool.sol REFLECTION_GENESIS_DIGEST");
}

#[test]
fn rebase_anchor_matches_solidity_packed_digest_and_uint256_words() {
    let s = legacy();
    let mut bytes = s.digest().to_vec();
    let word = |n: u64| { let mut w = [0u8; 32]; w[24..].copy_from_slice(&n.to_be_bytes()); w };
    bytes.extend_from_slice(&word(2));
    bytes.extend_from_slice(&word(3));
    assert_eq!(keccak_bytes(&bytes), generational_rebase_anchor(&s.digest(), 2, 3));
}

#[test]
fn legacy_migration_seeds_the_pool_with_the_scans_consumed_set() {
    let s = legacy();
    let (m, _) = migrated();
    let n = &m.successor;
    assert_eq!(n.pool().consumed_root, s.consumed_outpoints_root);
    assert_eq!(n.pool().consumed_slots, s.consumed_outpoints_count);
    assert_eq!(*n.voa(), VoaState::genesis());
    assert_eq!(n.pool().start_height, START);
    assert_eq!((n.scan().consumed_count, n.scan().folded_crossout_count, n.scan().eth_refl_digest), (0, 0, [0; 32]));
    assert_eq!(n.scan().consumed_outpoints_root, s.consumed_outpoints_root, "the double-mint gate survives the rebase");
    assert_eq!(m.prior_digest, n.digest());
    assert_eq!(m.rebased_from_digest, generational_rebase_anchor(&s.digest(), 2, 3));
}

#[test]
fn migration_enforces_the_drain_rule() {
    let s = legacy();
    assert_eq!(migrate::<Gen1>(Predecessor::Legacy(&s), 3, 3, CB, START, h(11)).err(), Some(Error::ConsumedNotDrained), "an unfolded fast-lane consume");
    assert_eq!(migrate::<Gen1>(Predecessor::Legacy(&s), 2, 0, CB, START, h(11)).err(), Some(Error::CrossoutCount), "more cross-outs folded than recorded");
    assert!(migrate::<Gen1>(Predecessor::Legacy(&s), 2, 9, CB, START, h(11)).is_ok(), "pending cross-out mints may lag");
}

#[test]
fn both_predecessor_anchor_paths() {
    let s = legacy();
    let d = s.digest();
    // Handoff record set: a proof bound to it continues from the handoff tip, however the live state moved on.
    let view = PredecessorView { handoff: rec(d, 2, 3, h(20)), live: rec(h(99), 5, 6, h(21)) };
    let m = migrate::<Gen1>(Predecessor::Legacy(&s), 2, 3, CB, START, h(20)).unwrap();
    assert_eq!(contract_settle_migration(&view, &m.rebased_from_digest), Ok(h(20)));
    assert!(settle(&view, &m).is_ok());
    let wrong_tip = migrate::<Gen1>(Predecessor::Legacy(&s), 2, 3, CB, START, h(21)).unwrap();
    assert_eq!(settle(&view, &wrong_tip).err(), Some(Error::ContinuationTip), "the handoff matched, so its tip is the one to extend");
    // Live state: retired predecessors' cross-outs can still advance the live counters; a proof bound to them uses the
    // live tip. The handoff is set but does not match this binding.
    let view = PredecessorView { handoff: rec(d, 2, 3, h(20)), live: rec(d, 2, 4, h(22)) };
    let m = migrate::<Gen1>(Predecessor::Legacy(&s), 2, 4, CB, START, h(22)).unwrap();
    assert_eq!(contract_settle_migration(&view, &m.rebased_from_digest), Ok(h(22)));
    assert!(settle(&view, &m).is_ok());
    // No handoff yet (zero digest): only the live path exists, and a zero handoff never matches.
    let view = PredecessorView { handoff: rec([0; 32], 2, 3, h(20)), live: rec(d, 2, 3, h(23)) };
    let m = migrate::<Gen1>(Predecessor::Legacy(&s), 2, 3, CB, START, h(23)).unwrap();
    assert_eq!(contract_settle_migration(&view, &m.rebased_from_digest), Ok(h(23)));
    // Neither: stale.
    let view = PredecessorView { handoff: rec(d, 2, 3, h(20)), live: rec(d, 2, 3, h(23)) };
    let stale = migrate::<Gen1>(Predecessor::Legacy(&s), 2, 5, CB, START, h(23)).unwrap();
    assert_eq!(contract_settle_migration(&view, &stale.rebased_from_digest), Err(Error::StaleAnchor));
    let mut forged = s.clone();
    forged.spent_count += 1;
    let f = migrate::<Gen1>(Predecessor::Legacy(&forged), 2, 3, CB, START, h(20)).unwrap();
    assert_eq!(contract_settle_migration(&view, &f.rebased_from_digest), Err(Error::StaleAnchor), "another predecessor state");
}

#[test]
fn an_unset_handoff_cannot_supply_a_migration_anchor() {
    let s = legacy();
    let handoff = rec([0; 32], 0, 0, [0; 32]);
    let view = PredecessorView { handoff, live: rec(s.digest(), 2, 3, h(23)) };
    let claimed_anchor = generational_rebase_anchor(&handoff.digest, handoff.consumed, handoff.crossout);
    assert_eq!(contract_settle_migration(&view, &claimed_anchor), Err(Error::StaleAnchor));
}

#[test]
fn identity_is_pinned_by_the_guest_build() {
    let (m, t) = migrated();
    let n = &m.successor;
    assert_eq!(n.context(), Context::pinned::<Gen1>(CB));
    assert_eq!(authenticate_prior::<Gen1>(n, &t, &t.header_tip), Ok(()));
    assert_eq!(authenticate_prior::<Gen2>(n, &t, &t.header_tip), Err(Error::Context), "another generation's guest refuses it");
    assert_eq!(authenticate_prior::<Testnet1>(n, &t, &t.header_tip), Err(Error::Context), "another network's guest refuses it");
    let mut other = t;
    other.context.chain_binding = h(8);
    assert_eq!(authenticate_prior::<Gen1>(n, &other, &t.header_tip), Err(Error::Context), "another deployment");
    // A state claiming Gen1 under another network, with a matching trusted record, still fails the pin.
    let mut forged = n.clone();
    forged.context.bitcoin_network = [0, 0, 0, 1];
    let tf = TrustedPrior { digest: forged.digest(), context: forged.context, ..t };
    assert_eq!(authenticate_prior::<Gen1>(&forged, &tf, &t.header_tip), Err(Error::Context));
}

#[test]
fn the_successor_digest_separates_bitcoin_networks() {
    let s = legacy();
    let mainnet = migrate::<Gen1>(Predecessor::Legacy(&s), 2, 3, CB, START, h(11)).unwrap().successor;
    let testnet = migrate::<Testnet1>(Predecessor::Legacy(&s), 2, 3, CB, START, h(11)).unwrap().successor;
    assert_eq!(mainnet.context().generation, testnet.context().generation);
    assert_eq!(mainnet.context().chain_binding, testnet.context().chain_binding);
    assert_ne!(mainnet.context().bitcoin_network, testnet.context().bitcoin_network);
    assert_ne!(mainnet.digest(), testnet.digest());
}

#[test]
fn the_successor_digest_commits_every_pool_field() {
    let (m, _) = migrated();
    let n = &m.successor;
    let d = n.digest();
    let mut x = n.clone();
    x.pool.nf_root[0] ^= 1;
    assert_ne!(x.digest(), d);
    let mut x = n.clone();
    x.pool.tree.size += 1;
    assert_ne!(x.digest(), d);
    let mut x = n.clone();
    x.pool.voa.count += 1;
    assert_ne!(x.digest(), d);
    let mut x = n.clone();
    x.pool.start_height += 1;
    assert_ne!(x.digest(), d);
    let mut x = n.clone();
    x.scan.spent_count += 1;
    assert_ne!(x.digest(), d);
    // The A2 policy and backing fields, and the header position.
    let mut x = n.clone();
    x.pool.activation = Some(START);
    assert_ne!(x.digest(), d);
    let mut x = n.clone();
    x.pool.latched.push(h(60));
    assert_ne!(x.digest(), d);
    let mut x = n.clone();
    x.pool.unbacked_exits.count += 1;
    assert_ne!(x.digest(), d);
    let mut x = n.clone();
    x.tip = Some(n.header_tip());
    assert_ne!(x.digest(), d, "an authenticated tip differs from the predecessor's even when the hash is the same");
    let mut x = n.clone();
    x.continues.0 += 1;
    assert_ne!(x.digest(), d);
    let mut x = n.clone();
    x.continues.1[0] ^= 1;
    assert_ne!(x.digest(), d);
}

#[test]
fn the_consumed_set_is_one_set() {
    let (m, t) = migrated();
    let n = &m.successor;
    // Pool and scan copies differ: refused on resume and on migration, even with a matching trusted digest.
    let mut split = n.clone();
    let mut c = ImtAccumulator::new();
    c.insert(&h(9));
    c.insert(&h(10));
    split.pool.consumed_root = provenance_voa::consumed_root(&c);
    split.pool.consumed_slots = 3;
    let ts = TrustedPrior { digest: split.digest(), ..t };
    assert_eq!(authenticate_prior::<Gen1>(&split, &ts, &t.header_tip), Err(Error::SharedCommitment));
    assert_eq!(migrate::<Gen2>(Predecessor::VoaV1(&split), 0, 0, CB, START, h(11)).err(), Some(Error::SharedCommitment));
    // Same root, different next index: also refused.
    let mut idx = n.clone();
    idx.pool.consumed_slots += 1;
    let ti = TrustedPrior { digest: idx.digest(), ..t };
    assert_eq!(authenticate_prior::<Gen1>(&idx, &ti, &t.header_tip), Err(Error::SharedCommitment));
}

#[test]
fn a_later_generation_carries_the_pool_state() {
    let (m, _) = migrated();
    let mut prior = m.successor;
    let mut mirror = VoaAccumulator::new();
    let e = VoaEntry { outpoint: h(40), asset: h(41), commitment_hash: h(42) };
    let w = mirror.fold_witness(&e);
    fold_scan(&mut prior.pool.voa, &e, 0, &w).unwrap();
    mirror.record(&e);
    let d = prior.digest();
    let next = migrate::<Gen2>(Predecessor::VoaV1(&prior), 0, 0, h(70), START, prior.header_tip()).unwrap();
    assert_eq!(next.successor.pool(), prior.pool(), "VOA, nullifiers, tree, roots and position carry over");
    assert_eq!(*next.successor.voa(), mirror.state());
    assert_eq!(next.rebased_from_digest, generational_rebase_anchor(&d, 0, 0));
    assert_eq!(next.successor.context(), Context::pinned::<Gen2>(h(70)));
    // A malformed carried pool state is refused before the rebase.
    let mut bad = prior.clone();
    bad.pool.tree.left.pop();
    assert!(matches!(migrate::<Gen2>(Predecessor::VoaV1(&bad), 0, 0, h(70), START, bad.header_tip()), Err(Error::PoolState(_))));
}

#[test]
fn authenticated_resume_is_mandatory() {
    let (m, t) = migrated();
    let n = &m.successor;
    let mut wrong = t;
    wrong.digest = h(70);
    assert_eq!(authenticate_prior::<Gen1>(n, &wrong, &t.header_tip), Err(Error::PriorDigest));
    wrong = t;
    wrong.consumed_outpoints_root = h(71);
    assert_eq!(authenticate_prior::<Gen1>(n, &wrong, &t.header_tip), Err(Error::ConsumedRoot));
    assert_eq!(authenticate_prior::<Gen1>(n, &t, &h(74)), Err(Error::HeaderTip));
    // A structurally impossible pool state is refused even when its digest is the attested one.
    let mut malformed = n.clone();
    malformed.pool.roots.clear();
    let tm = TrustedPrior { digest: malformed.digest(), ..t };
    assert!(matches!(authenticate_prior::<Gen1>(&malformed, &tm, &t.header_tip), Err(Error::PoolState(_))));
}

// ── burn binding (Codex's model, now under the pinned identity) ──

fn burn() -> BurnFacts {
    BurnFacts { asset: h(20), burned_outpoint: h(21), nullifier: h(22), destination: h(23), target: h(24) }
}
fn submission(tip: Hash) -> SubmittedBurn {
    SubmittedBurn { operation: OperationDomain::BurnDeposit, observed_tip: tip, facts: burn(), provenance: ProvenanceResult { asset: burn().asset, burned_outpoint: burn().burned_outpoint, commitment_hash: h(25) } }
}

#[test]
fn burn_binds_every_canonical_envelope_field_and_provenance_target() {
    let (m, t) = migrated();
    let s = &m.successor;
    let expected = burn();
    let good = submission(t.header_tip);
    let out = bind_burn::<Gen1>(s, &t, &expected, &good).unwrap();
    assert_eq!(host_accept_burn::<Gen1>(s, &t, &expected, &good.provenance.commitment_hash, &out), Ok(()));
    for field in 0..5 {
        let mut bad = good;
        match field {
            0 => bad.facts.asset = h(80),
            1 => bad.facts.burned_outpoint = h(81),
            2 => bad.facts.nullifier = h(82),
            3 => bad.facts.destination = h(83),
            _ => bad.facts.target = h(84),
        }
        assert_eq!(bind_burn::<Gen1>(s, &t, &expected, &bad).err(), Some(Error::BurnFacts));
    }
    let mut bad = good;
    bad.provenance.asset = h(85);
    assert_eq!(bind_burn::<Gen1>(s, &t, &expected, &bad).err(), Some(Error::ProvenanceBinding));
    bad = good;
    bad.operation = OperationDomain::Checkpoint;
    assert_eq!(bind_burn::<Gen1>(s, &t, &expected, &bad).err(), Some(Error::OperationDomain));
    bad = good;
    bad.observed_tip = h(87);
    assert_eq!(bind_burn::<Gen1>(s, &t, &expected, &bad).err(), Some(Error::HeaderTip));
    assert_eq!(bind_burn::<Gen2>(s, &t, &expected, &good).err(), Some(Error::Context));
}

#[test]
fn host_refuses_public_value_and_commitment_substitution() {
    let (m, t) = migrated();
    let s = &m.successor;
    let expected = burn();
    let good = submission(t.header_tip);
    let out = bind_burn::<Gen1>(s, &t, &expected, &good).unwrap();
    let c = good.provenance.commitment_hash;
    let mut bad = out;
    bad.facts.nullifier = h(100);
    assert!(host_accept_burn::<Gen1>(s, &t, &expected, &c, &bad).is_err());
    bad = out;
    bad.commitment_hash = h(102);
    assert!(host_accept_burn::<Gen1>(s, &t, &expected, &c, &bad).is_err());
    bad = out;
    bad.binding_digest = h(104);
    assert!(host_accept_burn::<Gen1>(s, &t, &expected, &c, &bad).is_err());
    let mut t2 = t;
    t2.context.generation = h(105);
    assert!(host_accept_burn::<Gen1>(s, &t2, &expected, &c, &out).is_err());
}
