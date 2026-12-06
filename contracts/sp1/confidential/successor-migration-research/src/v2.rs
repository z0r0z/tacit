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
//! - **Recovery disabled.** [`V2State::authorize_recovery`] always refuses ([`RECOVERY_ENABLED`] is `false`).

use crate::{Context, Hash};
use btc_pool_fold::fold::MAX_ROOT_RECORDS;
use btc_pool_fold::tree::{Frontier, DEPTH};
use btc_pool_scan::ScanState;
use cxfer_core::{imt_empty_root, keccak_bytes, outpoint_key, ScanReflection};
use provenance_voa::{BaseLeaves, ConfirmedRoots, EtchWitness, VoaState, TREE_SLOTS};

pub const V2_DIGEST_DOMAIN: &[u8] = b"tacit-reflection-voa-v2";
pub const POOL_STATE_V2_DOMAIN: &[u8] = b"tacit-pool-scan-state-v2";
pub const ETCH_BASE_V2_DOMAIN: &[u8] = b"tacit-etch-base-v2";
/// Recovery stays disabled in this tranche. When enabled it must require digest equality against the current
/// attested V2 state and `P == L` in that state (report F).
pub const RECOVERY_ENABLED: bool = false;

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
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct EtchBase {
    asset: Hash,
    etch_txid: Hash,
    commitment_hash: Hash,
    etch_height: u32,
}

impl EtchBase {
    /// Authenticates the etch with `BaseLeaves::from_etch` (asset id, `C_0` range, canonical block, BIP141 witness
    /// commitment) and types its single leaf. `etch_height` must be the height of the block whose root authenticated
    /// the etch; binding it to a header position is the ancestry's job in the transition (seam, not done here).
    pub fn authenticate(asset: &Hash, etch: &EtchWitness, roots: &ConfirmedRoots, etch_height: u32) -> Result<Self, V2Error> {
        let leaves = BaseLeaves::from_etch(asset, etch, roots).ok_or(V2Error::EtchBase("etch does not authenticate"))?;
        let txid = cxfer_core::bitcoin::compute_txid(&etch.tx).ok_or(V2Error::EtchBase("etch transaction does not parse"))?;
        let commitment_hash = match leaves.leaves() {
            [(key, ch)] if *key == outpoint_key(&txid, 0) => *ch,
            _ => return Err(V2Error::EtchBase("etch leaf is not the etch outpoint")),
        };
        let base = EtchBase { asset: *asset, etch_txid: txid, commitment_hash, etch_height };
        base.validate()?;
        Ok(base)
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

    #[cfg(test)]
    pub(crate) fn raw(asset: Hash, etch_txid: Hash, commitment_hash: Hash, etch_height: u32) -> Self {
        EtchBase { asset, etch_txid, commitment_hash, etch_height }
    }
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

    /// Always refused in this tranche. The future rule (report F): the state's digest equals the contract's current
    /// attested V2 digest, that state has `P == L`, and the exit's block is at or below `L`.
    pub fn authorize_recovery(&self, _current_attested: &Hash) -> Result<(), V2Error> {
        Err(V2Error::RecoveryDisabled)
    }
}

#[cfg(test)]
#[path = "v2_tests.rs"]
mod tests;
