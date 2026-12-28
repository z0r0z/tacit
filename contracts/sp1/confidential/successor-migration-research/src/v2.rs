//! Phase 7.3 research: the V2 successor state (moving frontier, docs: Phase 7.2 architecture report C/D).
//!
//! This module holds only the state representation, its domain-separated canonical encoding, its digest and its
//! structural validation. The combined live/historical transition, production migration, the aggregate verifier and
//! recovery authorization are not here, and nothing here links into a production guest, contract or verifying key.
//!
//! Invariants enforced by [`V2State::validate`]:
//! - **Two cursors, `P <= L`.** Live reflection progress `L` is `ScanReflection::height`; historical pool progress
//!   `P` is [`PoolStateV2::processed`] (the last block A2 has processed, `start - 1` before any). They are separate
//!   fields committed separately, and a state with `P > L` is refused.
//! - **One consumed accumulator.** The consumed-outpoint set lives only in `ScanReflection`
//!   (`consumed_outpoints_root`/`_count`). [`PoolStateV2`] has no copy, so its encoding cannot disagree with it.
//! - **Permanent typed etch base.** [`EtchBase`] commits asset, etch txid, `C_0` commitment hash and etch height. Its
//!   leaf is derived (`outpoint_key(etch_txid, 0)`, commitment hash), never stored separately.
//! - **Explicit V2 domains.** [`V2_DIGEST_DOMAIN`], [`POOL_STATE_V2_DOMAIN`], [`ETCH_BASE_V2_DOMAIN`]. The legacy
//!   `ScanReflection::digest()`, `ScanState::encode()`/`digest()` and the V1 successor digest are untouched.
//! - **Ancestry-bound etch height.** [`initialize`] derives the etch height from the etch block's authenticated header
//!   position in the initialization ancestry ([`Ancestry::etch_base`]), which must include that block.
//! - **Recovery disabled.** [`V2State::authorize_recovery`] always refuses ([`RECOVERY_ENABLED`] is `false`).

use crate::ancestry::{Ancestry, AncestryError};
use crate::{migrate, Context, Generation, Hash, Predecessor, MAINNET_MAGIC};
use btc_pool_fold::fold::MAX_ROOT_RECORDS;
use btc_pool_fold::tree::{Frontier, DEPTH};
use btc_pool_scan::ScanState;
use cxfer_core::{imt_empty_root, keccak_bytes, outpoint_key, ScanReflection};
use provenance_voa::{EtchWitness, VoaState, TREE_SLOTS};

pub const V2_DIGEST_DOMAIN: &[u8] = b"tacit-reflection-voa-v2";
pub const POOL_STATE_V2_DOMAIN: &[u8] = b"tacit-pool-scan-state-v2";
pub const ETCH_BASE_V2_DOMAIN: &[u8] = b"tacit-etch-base-v2";
/// Recovery stays disabled in this tranche. When enabled it must require digest equality against the current
/// attested V2 state and `P == L` in that state (report F).
pub const RECOVERY_ENABLED: bool = false;
/// Signet's default network magic.
pub const SIGNET_MAGIC: [u8; 4] = [0x0a, 0x03, 0xcf, 0x40];
/// The canonical pool start per network, from the existing activation configuration:
/// `worker-relay/render.yaml` `BTC_POOL_START_HEIGHT` of the mainnet and signet pool services (checked by a test).
pub const MAINNET_POOL_START: u32 = 969_026;
pub const SIGNET_POOL_START: u32 = 323_699;
/// Test-only network (regtest magic) at the A2 harness's start height. Not compiled outside `cfg(test)`.
#[cfg(test)]
pub const TEST_MAGIC: [u8; 4] = [0xfa, 0xbf, 0xb5, 0xda];
#[cfg(test)]
pub const TEST_POOL_START: u32 = 900_259;

/// Successor activation stays disabled in V2 until the successor rule's acceptance is shown equivalent to the canonical
/// pool's. Until then every V2 state applies the historical rule, under which an undecidable shield halts.
pub const SUCCESSOR_DISABLED: &str = "successor activation is disabled until acceptance equivalence is established";

/// The pool start a V2 state on `network` must carry. `None`: no V2 state exists for that network.
pub fn canonical_pool_start(network: [u8; 4]) -> Option<u32> {
    match network {
        MAINNET_MAGIC => Some(MAINNET_POOL_START),
        SIGNET_MAGIC => Some(SIGNET_POOL_START),
        #[cfg(test)]
        TEST_MAGIC => Some(TEST_POOL_START),
        _ => None,
    }
}

/// The etch asset V2 initializes from: the guest's existing TAC constant (`cxfer_core::LEGACY_BRIDGE_ASSETS`).
pub const TAC_ASSET: Hash = cxfer_core::LEGACY_BRIDGE_ASSETS[0];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum V2Error {
    /// `P > L`.
    FrontierOrder,
    Pool(&'static str),
    Consumed(&'static str),
    EtchBase(&'static str),
    /// The state's digest is not the attested one.
    Digest,
    RecoveryDisabled,
}

// ───────────────────────────── etch base ─────────────────────────────

/// The permanent typed TAC etch base: authenticated once at V2 initialization, then committed in every digest.
///
/// It also carries the `BaseLeaves` that `BaseLeaves::from_etch` returned when it was authenticated, and that object
/// is the only supply base A2's checkpoints ever see. `provenance-voa` has no other public constructor for a non-empty
/// base, and this type has no public constructor at all, so an invented base cannot reach provenance: the boundary is
/// the type system, not a convention.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct EtchBase {
    asset: Hash,
    etch_txid: Hash,
    commitment_hash: Hash,
    etch_height: u32,
    leaves: provenance_voa::BaseLeaves,
}

impl EtchBase {
    /// Typed only by [`crate::ancestry::Ancestry::etch_base`], which derives the height from the authenticated header
    /// position of the etch block and passes the `BaseLeaves` `from_etch` just returned. No public constructor.
    pub(crate) fn from_parts(asset: Hash, etch_txid: Hash, commitment_hash: Hash, etch_height: u32, leaves: provenance_voa::BaseLeaves) -> Self {
        EtchBase { asset, etch_txid, commitment_hash, etch_height, leaves }
    }

    pub fn asset(&self) -> Hash {
        self.asset
    }
    pub fn etch_txid(&self) -> Hash {
        self.etch_txid
    }
    pub fn commitment_hash(&self) -> Hash {
        self.commitment_hash
    }
    pub fn etch_height(&self) -> u32 {
        self.etch_height
    }
    /// The DAG leaf this base admits: `(outpoint_key(etch_txid, 0), commitment_hash)`, as `from_etch` returns it.
    pub fn leaf(&self) -> (Hash, Hash) {
        (outpoint_key(&self.etch_txid, 0), self.commitment_hash)
    }

    /// The checkpoint base for A2: the `BaseLeaves` object `from_etch` produced, never rebuilt from the four fields.
    pub(crate) fn base_leaves(&self) -> &provenance_voa::BaseLeaves {
        &self.leaves
    }

    pub fn validate(&self) -> Result<(), V2Error> {
        if self.asset == [0; 32] || self.etch_txid == [0; 32] || self.commitment_hash == [0; 32] {
            return Err(V2Error::EtchBase("etch base field is zero"));
        }
        if self.etch_height == 0 {
            return Err(V2Error::EtchBase("etch height is zero"));
        }
        Ok(())
    }

    /// The four preimage fields in commitment order: asset ‖ etch_txid ‖ commitment_hash ‖ etch_height (u32 BE).
    fn fields(&self, b: &mut Vec<u8>) {
        b.extend_from_slice(&self.asset);
        b.extend_from_slice(&self.etch_txid);
        b.extend_from_slice(&self.commitment_hash);
        b.extend_from_slice(&self.etch_height.to_be_bytes());
    }
    pub fn encode(&self) -> Vec<u8> {
        let mut b = ETCH_BASE_V2_DOMAIN.to_vec();
        self.fields(&mut b);
        b
    }
    pub fn digest(&self) -> Hash {
        keccak_bytes(&self.encode())
    }

    /// Test-only base with invented fields. It carries `BaseLeaves::none()`: an invented base can be committed to a
    /// digest in a test, but it can never root a provenance lineage.
    #[cfg(test)]
    pub(crate) fn raw(asset: Hash, etch_txid: Hash, commitment_hash: Hash, etch_height: u32) -> Self {
        EtchBase { asset, etch_txid, commitment_hash, etch_height, leaves: provenance_voa::BaseLeaves::none() }
    }
}

/// The four committed etch fields as plain data, for a persisted state. Carries no authority: it never becomes an
/// [`EtchBase`] except through [`crate::transition::reconstruct`], which re-authenticates the etch against them.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct CommittedEtchBase {
    pub asset: Hash,
    pub etch_txid: Hash,
    pub commitment_hash: Hash,
    pub etch_height: u32,
}

impl EtchBase {
    pub fn committed(&self) -> CommittedEtchBase {
        CommittedEtchBase { asset: self.asset, etch_txid: self.etch_txid, commitment_hash: self.commitment_hash, etch_height: self.etch_height }
    }
}

/// A V2 state as it crosses a process boundary: plain data only. It is resumed only through
/// [`crate::transition::reconstruct`].
#[derive(Clone)]
pub struct PersistedV2 {
    pub context: Context,
    pub scan: ScanReflection,
    pub pool: PoolStateV2,
    pub base: CommittedEtchBase,
}

// ───────────────────────────── pool state ─────────────────────────────

/// A2's pool state without a consumed-set copy. `processed` is `P`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PoolStateV2 {
    pub voa: VoaState,
    pub nf_root: Hash,
    pub nf_slots: u64,
    pub unbacked_exits: VoaState,
    pub tree: Frontier,
    pub roots: Vec<(u32, Hash)>,
    pub start_height: u32,
    /// `P`: the last block A2 has processed; `start_height - 1` before any.
    pub processed: u32,
    /// Assets whose pool backing failed, strictly sorted. Sticky.
    pub latched: Vec<Hash>,
    pub successor_rule_height: Option<u32>,
    /// Audit marker only: the last live height at which a cycle ended with `P == L`. Never authorizes recovery.
    pub recovery_height: Option<u32>,
}

impl PoolStateV2 {
    pub fn genesis(start_height: u32, successor_rule_height: Option<u32>) -> Result<Self, V2Error> {
        let processed = start_height.checked_sub(1).ok_or(V2Error::Pool("start height is zero"))?;
        let tree = Frontier::new();
        Ok(PoolStateV2 {
            voa: VoaState::genesis(),
            nf_root: imt_empty_root(),
            nf_slots: 1,
            unbacked_exits: VoaState::genesis(),
            roots: vec![(processed, tree.root)],
            tree,
            start_height,
            processed,
            latched: vec![],
            successor_rule_height,
            recovery_height: None,
        })
    }

    /// Research seam: re-represents a legacy A2 `ScanState` whose consumed copy equals the reflection's, dropping the
    /// copy. Not a production migration.
    pub fn from_scan_state(s: &ScanState, scan: &ScanReflection) -> Result<Self, V2Error> {
        if s.consumed_root != scan.consumed_outpoints_root || s.consumed_slots != scan.consumed_outpoints_count {
            return Err(V2Error::Consumed("pool copy disagrees with the reflection's consumed set"));
        }
        let processed = s.next_height.checked_sub(1).ok_or(V2Error::Pool("next height is zero"))?;
        let p = PoolStateV2 {
            voa: s.voa.clone(),
            nf_root: s.nf_root,
            nf_slots: s.nf_slots,
            unbacked_exits: s.unbacked_exits.clone(),
            tree: s.tree.clone(),
            roots: s.roots.clone(),
            start_height: s.start_height,
            processed,
            latched: s.latched.clone(),
            successor_rule_height: s.activation,
            recovery_height: None,
        };
        p.validate()?;
        Ok(p)
    }

    pub fn validate(&self) -> Result<(), V2Error> {
        if self.tree.left.len() != DEPTH || self.tree.size > 1u64 << DEPTH {
            return Err(V2Error::Pool("malformed note-tree frontier"));
        }
        for s in [self.nf_slots, self.voa.count, self.unbacked_exits.count] {
            if s == 0 || s > TREE_SLOTS {
                return Err(V2Error::Pool("malformed set counters"));
            }
        }
        let floor = self.start_height.checked_sub(1).ok_or(V2Error::Pool("start height is zero"))?;
        if self.processed < floor {
            return Err(V2Error::Pool("processed below start"));
        }
        if self.roots.is_empty() || self.roots.len() > MAX_ROOT_RECORDS || self.roots.windows(2).any(|w| w[0].0 >= w[1].0) {
            return Err(V2Error::Pool("malformed root window"));
        }
        let last = self.roots[self.roots.len() - 1];
        if self.roots[0].0 < floor || last.1 != self.tree.root {
            return Err(V2Error::Pool("root window disagrees with the tree"));
        }
        if last.0 > self.processed {
            return Err(V2Error::Pool("root window ahead of processed"));
        }
        if self.latched.windows(2).any(|w| w[0] >= w[1]) {
            return Err(V2Error::Pool("latch set not strictly sorted"));
        }
        if let Some(r) = self.recovery_height {
            if r < floor || r > self.processed {
                return Err(V2Error::Pool("recovery height outside [start - 1, processed]"));
            }
        }
        Ok(())
    }

    /// Canonical encoding: fixed widths, explicit lengths, frontier slots at zero bits of the size encoded as zero,
    /// optional heights as flag ‖ u32. No consumed-set field.
    pub fn encode(&self) -> Vec<u8> {
        let mut b = POOL_STATE_V2_DOMAIN.to_vec();
        for (r, c) in [self.voa.digest_fields(), self.unbacked_exits.digest_fields()] {
            b.extend_from_slice(&r);
            b.extend_from_slice(&c);
        }
        b.extend_from_slice(&self.nf_root);
        b.extend_from_slice(&self.nf_slots.to_be_bytes());
        b.extend_from_slice(&self.tree.size.to_be_bytes());
        b.extend_from_slice(&self.tree.root);
        b.extend_from_slice(&(self.tree.left.len() as u32).to_be_bytes());
        for (i, l) in self.tree.left.iter().enumerate() {
            b.extend_from_slice(if i < 64 && (self.tree.size >> i) & 1 == 1 { l } else { &[0u8; 32] });
        }
        b.extend_from_slice(&self.start_height.to_be_bytes());
        b.extend_from_slice(&self.processed.to_be_bytes());
        b.extend_from_slice(&(self.roots.len() as u32).to_be_bytes());
        for (h, r) in &self.roots {
            b.extend_from_slice(&h.to_be_bytes());
            b.extend_from_slice(r);
        }
        b.extend_from_slice(&(self.latched.len() as u32).to_be_bytes());
        for a in &self.latched {
            b.extend_from_slice(a);
        }
        for o in [self.successor_rule_height, self.recovery_height] {
            match o {
                None => b.push(0),
                Some(h) => {
                    b.push(1);
                    b.extend_from_slice(&h.to_be_bytes());
                }
            }
        }
        b
    }
    pub fn digest(&self) -> Hash {
        keccak_bytes(&self.encode())
    }

    /// The transient A2 view of this pool: the reflection's consumed set (the only accumulator) lent for one batch.
    pub(crate) fn lend(&self, consumed_root: Hash, consumed_slots: u64) -> Result<ScanState, V2Error> {
        Ok(ScanState {
            voa: self.voa.clone(),
            consumed_root,
            consumed_slots,
            nf_root: self.nf_root,
            nf_slots: self.nf_slots,
            unbacked_exits: self.unbacked_exits.clone(),
            tree: self.tree.clone(),
            roots: self.roots.clone(),
            start_height: self.start_height,
            next_height: self.processed.checked_add(1).ok_or(V2Error::Pool("processed overflows"))?,
            latched: self.latched.clone(),
            activation: self.successor_rule_height,
        })
    }
}

// ───────────────────────────── V2 state ─────────────────────────────

/// The V2 successor state. Built only through [`V2State::new`], which validates it.
#[derive(Clone)]
pub struct V2State {
    context: Context,
    scan: ScanReflection,
    pool: PoolStateV2,
    base: EtchBase,
}

impl V2State {
    pub fn new(context: Context, scan: ScanReflection, pool: PoolStateV2, base: EtchBase) -> Result<Self, V2Error> {
        let s = V2State { context, scan, pool, base };
        s.validate()?;
        Ok(s)
    }

    /// Test-only: a state that skips validation, to show that each field reaches the digest.
    #[cfg(test)]
    pub(crate) fn new_unchecked(context: Context, scan: ScanReflection, pool: PoolStateV2, base: EtchBase) -> Self {
        V2State { context, scan, pool, base }
    }

    pub fn context(&self) -> Context {
        self.context
    }
    pub fn scan(&self) -> &ScanReflection {
        &self.scan
    }
    pub fn pool(&self) -> &PoolStateV2 {
        &self.pool
    }
    pub fn base(&self) -> &EtchBase {
        &self.base
    }
    /// The state as plain data for persistence.
    pub fn persist(&self) -> PersistedV2 {
        PersistedV2 { context: self.context, scan: self.scan.clone(), pool: self.pool.clone(), base: self.base.committed() }
    }
    /// `L`.
    pub fn live_height(&self) -> u64 {
        self.scan.height
    }
    /// `P`.
    pub fn processed(&self) -> u32 {
        self.pool.processed
    }
    pub fn is_level(&self) -> bool {
        self.pool.processed as u64 == self.scan.height
    }

    pub fn validate(&self) -> Result<(), V2Error> {
        self.pool.validate()?;
        self.base.validate()?;
        if canonical_pool_start(self.context.bitcoin_network) != Some(self.pool.start_height) {
            return Err(V2Error::Pool("pool start is not the network's canonical start"));
        }
        if self.pool.successor_rule_height.is_some() {
            return Err(V2Error::Pool(SUCCESSOR_DISABLED));
        }
        let (root, count) = (self.scan.consumed_outpoints_root, self.scan.consumed_outpoints_count);
        if count == 0 || count > TREE_SLOTS {
            return Err(V2Error::Consumed("consumed slot count outside [1, TREE_SLOTS]"));
        }
        if (count == 1) != (root == imt_empty_root()) {
            return Err(V2Error::Consumed("consumed root disagrees with its slot count"));
        }
        if self.pool.processed as u64 > self.scan.height {
            return Err(V2Error::FrontierOrder);
        }
        if self.base.etch_height as u64 > self.scan.height {
            return Err(V2Error::EtchBase("etch above the live frontier"));
        }
        Ok(())
    }

    /// keccak256(V2_DIGEST_DOMAIN ‖ network[4] ‖ generation ‖ chain_binding ‖ ScanReflection::digest() ‖
    /// PoolStateV2::digest() ‖ asset ‖ etch_txid ‖ commitment_hash ‖ etch_height[4]).
    pub fn digest(&self) -> Hash {
        let mut b = Vec::with_capacity(V2_DIGEST_DOMAIN.len() + 4 + 32 * 7 + 4);
        b.extend_from_slice(V2_DIGEST_DOMAIN);
        b.extend_from_slice(&self.context.bitcoin_network);
        b.extend_from_slice(&self.context.generation);
        b.extend_from_slice(&self.context.chain_binding);
        b.extend_from_slice(&self.scan.digest());
        b.extend_from_slice(&self.pool.digest());
        self.base.fields(&mut b);
        keccak_bytes(&b)
    }

    /// Authenticated resume: structurally valid and exactly the attested digest.
    pub fn resume(&self, attested: &Hash) -> Result<(), V2Error> {
        self.validate()?;
        if self.digest() != *attested {
            return Err(V2Error::Digest);
        }
        Ok(())
    }

    /// The committed etch base is exactly the one `etch` authenticates in `ancestry`, at its header position.
    pub fn verify_base(&self, ancestry: &Ancestry, etch: &EtchWitness) -> Result<(), V2Error> {
        if ancestry.etch_base(&self.base.asset, etch)? != self.base {
            return Err(V2Error::EtchBase("committed etch base disagrees with its authenticated position"));
        }
        Ok(())
    }

    /// Always refused in this tranche. The future rule (report F): the state's digest equals the contract's current
    /// attested V2 digest, that state has `P == L`, and the exit's block is at or below `L`.
    pub fn authorize_recovery(&self, _current_attested: &Hash) -> Result<(), V2Error> {
        Err(V2Error::RecoveryDisabled)
    }
}

// ───────────────────────────── initialization ─────────────────────────────

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum InitError {
    /// The legacy handoff (drain check, rebase, anchor) refused.
    Legacy(crate::Error),
    Ancestry(AncestryError),
    State(V2Error),
}

/// A V2 initialization that has not run its first cycle. It is **pending only**: it carries no trusted digest and
/// there is no settlement for it. Its fields are private and read-only, so nothing a caller holds can stand in for
/// the digest the contract will trust. The first cycle advances it to the authenticated tip `T`, and only that
/// result is settled, with its digest recomputed from the post-transition state and `T` authenticated by the relay.
pub struct PendingV2 {
    state: V2State,
    rebased_from_digest: Hash,
    continues_from: Hash,
    ancestry: Ancestry,
}

impl PendingV2 {
    /// The rebased predecessor at `L` with a genesis pool and the authenticated etch base.
    pub fn state(&self) -> &V2State {
        &self.state
    }
    /// `generational_rebase_anchor(predecessor digest, consumed, crossouts)`, as the legacy handoff commits it.
    pub fn rebased_from_digest(&self) -> Hash {
        self.rebased_from_digest
    }
    /// The predecessor tip the ancestry passes through.
    pub fn continues_from(&self) -> Hash {
        self.continues_from
    }
    pub fn ancestry(&self) -> &Ancestry {
        &self.ancestry
    }
    pub(crate) fn into_parts(self) -> (V2State, Hash, Hash, Ancestry) {
        (self.state, self.rebased_from_digest, self.continues_from, self.ancestry)
    }
}

/// Research V2 initialization from a legacy predecessor: the existing legacy handoff ([`migrate`]: drain check,
/// `ScanReflection::rebase`, rebase anchor) at the network's canonical pool start, then one bounded ancestry ending at
/// `T = L + live_count` that passes through the predecessor tip and contains the TAC etch block, whose base is
/// authenticated at its header position. The result is pending; it is settled only after its first cycle.
#[allow(clippy::too_many_arguments)]
pub fn initialize<G: Generation>(
    predecessor: &ScanReflection,
    oc_consumed: u64,
    oc_crossout: u64,
    chain_binding: Hash,
    continues_from: Hash,
    segments: &[&[&[u8]]],
    live_count: u32,
    etch: &EtchWitness,
) -> Result<PendingV2, InitError> {
    initialize_with_asset::<G>(&TAC_ASSET, predecessor, oc_consumed, oc_crossout, chain_binding, continues_from, segments, live_count, etch)
}

/// [`initialize`] with the asset as a parameter, so tests can use synthetic etches (no TAC etch transaction is in the
/// repository). Private: the public path pins [`TAC_ASSET`]. The pool start is never a parameter.
#[allow(clippy::too_many_arguments)]
pub(crate) fn initialize_with_asset<G: Generation>(
    asset: &Hash,
    predecessor: &ScanReflection,
    oc_consumed: u64,
    oc_crossout: u64,
    chain_binding: Hash,
    continues_from: Hash,
    segments: &[&[&[u8]]],
    live_count: u32,
    etch: &EtchWitness,
) -> Result<PendingV2, InitError> {
    let start = canonical_pool_start(G::BITCOIN_NETWORK).ok_or(InitError::State(V2Error::Pool("no canonical pool start for this network")))?;
    if G::ACTIVATION.is_some() {
        return Err(InitError::State(V2Error::Pool(SUCCESSOR_DISABLED)));
    }
    let m = migrate::<G>(Predecessor::Legacy(predecessor), oc_consumed, oc_crossout, chain_binding, start, continues_from).map_err(InitError::Legacy)?;
    let scan = m.successor.scan().clone();
    let ancestry = Ancestry::verify(segments, scan.height, live_count, &continues_from).map_err(InitError::Ancestry)?;
    let base = ancestry.etch_base(asset, etch).map_err(InitError::State)?;
    let pool = PoolStateV2::from_scan_state(m.successor.pool(), &scan).map_err(InitError::State)?;
    let state = V2State::new(m.successor.context(), scan, pool, base).map_err(InitError::State)?;
    Ok(PendingV2 { state, rebased_from_digest: m.rebased_from_digest, continues_from, ancestry })
}

/// There is no settlement of a pending initialization: settling at `L` would let a state that never ran its first
/// cycle, against an unauthenticated tip, become trusted.
///
/// ```compile_fail
/// use successor_migration_research::v2::PendingV2;
/// fn settle_early(p: &PendingV2) -> [u8; 32] { p.prior_digest }
/// ```
///
/// ```compile_fail
/// use successor_migration_research::v2::settle_v2;
/// ```
pub const NO_PENDING_SETTLEMENT: () = ();

/// The supply base is sealed: `provenance-voa` offers no constructor from a bare leaf, and an `EtchBase` cannot be
/// assembled outside this crate.
///
/// ```compile_fail
/// let _ = provenance_voa::BaseLeaves::from_committed_leaf(([1u8; 32], [2u8; 32]));
/// ```
///
/// A settled record cannot be invented either:
///
/// ```compile_fail
/// use successor_migration_research::transition::SettledV2;
/// let _ = SettledV2 { digest: [0; 32], tip_height: 0, tip_hash: [0; 32], context: todo!() };
/// ```
///
/// ```compile_fail
/// let _ = successor_migration_research::v2::EtchBase::from_parts([1; 32], [2; 32], [3; 32], 4, provenance_voa::BaseLeaves::none());
/// ```
pub const SEALED_SUPPLY_BASE: () = ();

#[cfg(test)]
#[path = "v2_tests.rs"]
mod tests;
