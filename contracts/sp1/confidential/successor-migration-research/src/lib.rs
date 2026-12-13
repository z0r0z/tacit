//! Research-only model of a legacy reflection -> VOA successor handoff (Track B).
//!
//! The predecessor digest is always `ScanReflection::digest()` from cxfer-core. The successor digest is a new,
//! explicitly versioned wrapper over that digest, the A2 pool scan's (btc-pool-scan) state digest and the header
//! position the pool scan has authenticated. This
//! crate does not change the deployed guest, Solidity ABI, or any verifying key. See README.md for the trusted
//! inputs and the integration work that remains.
//!
//! Three rules shape the API:
//! - **Pinned identity.** The Bitcoin network and the generation are compile-time constants of a successor guest
//!   ([`Generation`]); only the deployment binding (`chain_binding`) is a run-time input, and the contract checks it.
//! - **One VOA and one consumed set.** The VOA lives only in the pool state. The consumed-outpoint set is the scan's
//!   (`ScanReflection::consumed_outpoints_*`, the fast lane's double-mint gate); the pool fold's copy must equal it,
//!   every cycle writes the fold's inserts back, and a state where the two differ is refused.
//! - **Authenticated resume is mandatory.** A [`SuccessorState`] is only created by [`migrate`] and only advanced by
//!   [`cycle`], which authenticates the prior state (digest, context, consumed root, tip, structural validity) first.
//! - **Complete blocks, derived tip.** A cycle's pool transition is A2's: every transaction of every block of a header
//!   chain that continues the committed tip (or, on the first cycle, passes through the predecessor's tip). The new tip
//!   is the hash of that chain's last header, and A2 must have processed every block of it; no caller-chosen carrier
//!   or tip enters the state.

use btc_pool_fold::{ConfirmedBlocks, PoolVerifier};
use btc_pool_scan::{apply, Context as ScanContext, Report, ScanError, ScanState, Step};
use cxfer_core::bitcoin::double_sha256;
use cxfer_core::{generational_rebase_anchor, keccak_bytes, ScanReflection};
use provenance_voa::{BaseLeaves, BatchBudget, ConfirmedRoots, VoaState};

pub type Hash = [u8; 32];
pub const SUCCESSOR_DIGEST_DOMAIN: &[u8] = b"tacit-reflection-voa-v1";
pub const BURN_BINDING_DOMAIN: &[u8] = b"tacit-voa-burn-v1";
pub const MAINNET_MAGIC: [u8; 4] = [0xf9, 0xbe, 0xb4, 0xd9];

/// The identity a successor guest is built with. Implemented by a zero-sized type per guest build, so the values are
/// compile-time constants inside the ELF (and therefore bound by its verifying key), never prover input.
pub trait Generation {
    const BITCOIN_NETWORK: [u8; 4];
    const ID: Hash;
    /// The pool scan's successor-rule activation height (btc-pool-scan `ScanState::activation`), if any.
    const ACTIVATION: Option<u32> = None;
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Context {
    pub bitcoin_network: [u8; 4],
    pub generation: Hash,
    /// keccak(chainid ‖ pool address): read at run time and committed in the public values, where the contract's
    /// attest gate requires it to equal its own (`ReflectionLib.attest`, `r.chainBinding != cfg.chainBinding`).
    pub chain_binding: Hash,
}

impl Context {
    pub fn pinned<G: Generation>(chain_binding: Hash) -> Self {
        Context { bitcoin_network: G::BITCOIN_NETWORK, generation: G::ID, chain_binding }
    }
}

#[derive(Clone)]
pub struct SuccessorState {
    scan: ScanReflection,
    pool: ScanState,
    context: Context,
    /// Hash of block `pool.next_height - 1`, once a cycle has authenticated it.
    tip: Option<Hash>,
    /// The predecessor's tip (height, hash) that the first cycle's header chain must pass through.
    continues: (u32, Hash),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Error {
    PredecessorDigest,
    ConsumedNotDrained,
    CrossoutCount,
    StaleAnchor,
    ContinuationTip,
    HeaderChain,
    IncompleteBatch,
    Activation,
    PoolHalt(u32, &'static str),
    ConsumedRoot,
    HeaderTip,
    PriorDigest,
    Context,
    SharedCommitment,
    PoolState(&'static str),
    BurnFacts,
    ProvenanceBinding,
    OperationDomain,
    PublicBinding,
}

impl SuccessorState {
    pub fn scan(&self) -> &ScanReflection {
        &self.scan
    }
    pub fn pool(&self) -> &ScanState {
        &self.pool
    }
    pub fn voa(&self) -> &VoaState {
        &self.pool.voa
    }
    pub fn context(&self) -> Context {
        self.context
    }
    /// The block the next cycle continues from: the last authenticated block, or the predecessor's tip before any.
    pub fn header_tip(&self) -> Hash {
        self.tip.unwrap_or(self.continues.1)
    }

    /// The pool fold's consumed set is the scan's: same root, same next index.
    fn shared_ok(&self) -> bool {
        self.pool.consumed_root == self.scan.consumed_outpoints_root && self.pool.consumed_slots == self.scan.consumed_outpoints_count
    }

    /// V1 digest: domain ‖ network[4] ‖ generation ‖ chain_binding ‖ exact legacy-format `ScanReflection::digest()` ‖
    /// `ScanState::digest()` (the VOA, the shared consumed set, nullifiers, unbacked exits, note tree, anchor roots,
    /// heights, backing latches and activation height) ‖ continues height (u32 BE) ‖ continues hash ‖ tip flag ‖ tip. A
    /// NEW successor format; it never substitutes for the predecessor's attested legacy digest during migration.
    pub fn digest(&self) -> Hash {
        let mut b = Vec::with_capacity(SUCCESSOR_DIGEST_DOMAIN.len() + 4 + 32 * 7 + 5);
        b.extend_from_slice(SUCCESSOR_DIGEST_DOMAIN);
        b.extend_from_slice(&self.context.bitcoin_network);
        b.extend_from_slice(&self.context.generation);
        b.extend_from_slice(&self.context.chain_binding);
        b.extend_from_slice(&self.scan.digest());
        b.extend_from_slice(&self.pool.digest());
        b.extend_from_slice(&self.continues.0.to_be_bytes());
        b.extend_from_slice(&self.continues.1);
        match self.tip {
            None => b.push(0),
            Some(t) => {
                b.push(1);
                b.extend_from_slice(&t);
            }
        }
        keccak_bytes(&b)
    }
}

// ───────────────────────────── migration ─────────────────────────────

/// What the predecessor's digest format is.
pub enum Predecessor<'a> {
    Legacy(&'a ScanReflection),
    VoaV1(&'a SuccessorState),
}

/// The guest's side of a generational migration, as `reflect.rs` does it on a rebase cycle: it authenticates nothing
/// itself (the contract does, through `rebased_from_digest`), drain-gates the witnessed on-chain counters, rebases, and
/// commits the anchor. `continues_from` is the block its header chain extends; the contract checks it against the tip
/// of whichever predecessor anchor matched.
pub struct GuestMigration {
    pub successor: SuccessorState,
    pub rebased_from_digest: Hash,
    pub prior_digest: Hash,
    pub continues_from: Hash,
}

/// `rebase_drain_check` in reflect.rs.
pub fn rebase_drain_check(folded_consumed: u64, onchain_consumed: u64, folded_crossout: u64, onchain_crossout: u64) -> Result<(), Error> {
    if folded_consumed != onchain_consumed {
        return Err(Error::ConsumedNotDrained);
    }
    if folded_crossout > onchain_crossout {
        return Err(Error::CrossoutCount);
    }
    Ok(())
}

/// Rebase a predecessor into generation `G`. A legacy predecessor gets a fresh pool scan seeded with the scan's
/// consumed set, starting at `pool_start_height`, whose first cycle must pass through the predecessor's tip (height
/// `scan.height`, hash `continues_from`). A V1 predecessor carries its whole pool scan and header position across; its
/// successor continues from the predecessor's committed tip. The activation height may only move forward of blocks
/// already processed.
pub fn migrate<G: Generation>(
    predecessor: Predecessor<'_>,
    oc_consumed: u64,
    oc_crossout: u64,
    chain_binding: Hash,
    pool_start_height: u32,
    continues_from: Hash,
) -> Result<GuestMigration, Error> {
    let (pred_digest, mut scan, mut pool, tip, continues) = match predecessor {
        Predecessor::Legacy(scan) => {
            let pool = ScanState::genesis(pool_start_height, scan.consumed_outpoints_root, scan.consumed_outpoints_count, G::ACTIVATION);
            let height = u32::try_from(scan.height).map_err(|_| Error::ContinuationTip)?;
            (scan.digest(), scan.clone(), pool, None, (height, continues_from))
        }
        Predecessor::VoaV1(s) => {
            if !s.shared_ok() {
                return Err(Error::SharedCommitment);
            }
            s.pool.validate().map_err(Error::PoolState)?;
            if continues_from != s.header_tip() {
                return Err(Error::ContinuationTip);
            }
            (s.digest(), s.scan.clone(), s.pool.clone(), s.tip, s.continues)
        }
    };
    if pool.activation != G::ACTIVATION {
        let done = pool.next_height;
        if pool.activation.is_some_and(|a| a < done) || G::ACTIVATION.is_some_and(|a| a < done) {
            return Err(Error::Activation);
        }
        pool.activation = G::ACTIVATION;
    }
    rebase_drain_check(scan.consumed_count, oc_consumed, scan.folded_crossout_count, oc_crossout)?;
    scan.rebase();
    let successor = SuccessorState { scan, pool, context: Context::pinned::<G>(chain_binding), tip, continues };
    let prior_digest = successor.digest();
    Ok(GuestMigration { successor, rebased_from_digest: generational_rebase_anchor(&pred_digest, oc_consumed, oc_crossout), prior_digest, continues_from })
}

/// One of the predecessor's getter sets: `handoffReflectionDigest/handoffCounts/handoffReflectionTip`, or
/// `attestedReflectionDigest/attestedBitcoinConsumedCount/attestedCrossOutCount/attestedReflectionTip`.
#[derive(Clone, Copy, Debug)]
pub struct AnchorRecord {
    pub digest: Hash,
    pub consumed: u64,
    pub crossout: u64,
    pub tip: Hash,
}

/// What the successor contract reads from the predecessor on the migration cycle.
#[derive(Clone, Copy, Debug)]
pub struct PredecessorView {
    /// Zero digest until the predecessor retires.
    pub handoff: AnchorRecord,
    pub live: AnchorRecord,
}

fn anchor_of(r: &AnchorRecord) -> Hash {
    generational_rebase_anchor(&r.digest, r.consumed, r.crossout)
}

/// `ReflectionLib.attest`'s migration branch: the handoff record first (when set), then the live attested state; any
/// other binding is stale. Returns the predecessor tip the successor's header chain must continue from.
pub fn contract_settle_migration(view: &PredecessorView, rebased_from_digest: &Hash) -> Result<Hash, Error> {
    if view.handoff.digest != [0u8; 32] && *rebased_from_digest == anchor_of(&view.handoff) {
        Ok(view.handoff.tip)
    } else if *rebased_from_digest == anchor_of(&view.live) {
        Ok(view.live.tip)
    } else {
        Err(Error::StaleAnchor)
    }
}

/// Settle a guest migration against the contract's view: the anchor must match one getter set and the guest's header
/// chain must continue from that set's tip. On success the successor's first known digest is `prior_digest` (the
/// contract does not pin a successor genesis: a generational deploy must leave `reflectionResumeDigest_` zero).
pub fn settle(view: &PredecessorView, m: &GuestMigration) -> Result<TrustedPrior, Error> {
    let tip = contract_settle_migration(view, &m.rebased_from_digest)?;
    if tip != m.continues_from {
        return Err(Error::ContinuationTip);
    }
    Ok(TrustedPrior { digest: m.prior_digest, consumed_outpoints_root: m.successor.scan.consumed_outpoints_root, header_tip: tip, context: m.successor.context })
}

// ───────────────────────────── ordinary cycles ─────────────────────────────

/// What the contract and relay authenticate for an ordinary cycle: the last attested digest and tip, the deployment's
/// chain binding, and the consumed root (also inside the digest; compared explicitly as a gate).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct TrustedPrior {
    pub digest: Hash,
    pub consumed_outpoints_root: Hash,
    pub header_tip: Hash,
    pub context: Context,
}

/// Authenticate a prior state handed to generation `G`'s guest. Every check is mandatory in [`cycle`].
pub fn authenticate_prior<G: Generation>(state: &SuccessorState, trusted: &TrustedPrior, claimed_tip: &Hash) -> Result<(), Error> {
    if state.context.bitcoin_network != G::BITCOIN_NETWORK || state.context.generation != G::ID || state.context != trusted.context {
        return Err(Error::Context);
    }
    if !state.shared_ok() {
        return Err(Error::SharedCommitment);
    }
    state.pool.validate().map_err(Error::PoolState)?;
    if state.pool.activation != G::ACTIVATION {
        return Err(Error::Activation);
    }
    if state.digest() != trusted.digest {
        return Err(Error::PriorDigest);
    }
    if state.scan.consumed_outpoints_root != trusted.consumed_outpoints_root {
        return Err(Error::ConsumedRoot);
    }
    if claimed_tip != &trusted.header_tip || state.header_tip() != trusted.header_tip {
        return Err(Error::HeaderTip);
    }
    Ok(())
}

/// What a cycle commits: the digests it moved between and the tip it reached.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct CycleOutput {
    pub prior_digest: Hash,
    pub new_digest: Hash,
    pub new_tip: Hash,
}

/// One cycle's pool input: the header chain from the committed position, A2's steps over its complete blocks, and the
/// checkpoint context (the same trusted inputs A2 takes).
pub struct PoolBatch<'a> {
    pub headers: &'a [&'a [u8]],
    pub steps: &'a [Step],
    pub verifier: &'a PoolVerifier,
    pub checkpoint_asset: Hash,
    pub base: &'a BaseLeaves,
    pub roots: &'a ConfirmedRoots,
    pub budget: BatchBudget,
}

fn prev_hash(header: &[u8]) -> Option<Hash> {
    (header.len() == 80).then(|| header[4..36].try_into().unwrap())
}

/// One successor cycle: authenticate the prior state, check that the header chain continues the committed position,
/// run A2 over every block of it against the shared consumed set, require that every block was processed, write the
/// pool's consumed inserts back to the scan, and commit the chain's last header as the new tip. All or nothing: any
/// error leaves `prior` as it was.
pub fn cycle<G: Generation>(prior: &SuccessorState, trusted: &TrustedPrior, batch: &PoolBatch) -> Result<(SuccessorState, CycleOutput, Report), Error> {
    authenticate_prior::<G>(prior, trusted, &prior.header_tip())?;
    let (h, base) = (batch.headers, prior.pool.next_height);
    let n = u32::try_from(h.len()).map_err(|_| Error::HeaderChain)?;
    let first_prev = h.first().and_then(|x| prev_hash(x)).ok_or(Error::HeaderChain)?;
    let connected = match prior.tip {
        Some(t) => first_prev == t,
        None => {
            let (a, x) = prior.continues;
            if a.checked_add(1) == Some(base) {
                first_prev == x
            } else {
                a >= base && a - base < n && double_sha256(h[(a - base) as usize]) == x
            }
        }
    };
    if !connected {
        return Err(if prior.tip.is_some() { Error::HeaderTip } else { Error::ContinuationTip });
    }
    let new_tip = double_sha256(h[h.len() - 1]);
    let blocks = ConfirmedBlocks::from_header_chain(h, &new_tip, base).ok_or(Error::HeaderChain)?;
    let ctx = ScanContext { blocks: &blocks, verifier: batch.verifier, checkpoint_asset: batch.checkpoint_asset, base: batch.base, roots: batch.roots, budget: batch.budget };
    let mut next = prior.clone();
    let report = apply(&mut next.pool, &ctx, batch.steps).map_err(|e| match e {
        ScanError::Invalid(r) => Error::PoolState(r),
        ScanError::Halt { height, reason, .. } => Error::PoolHalt(height, reason),
    })?;
    if Some(next.pool.next_height) != base.checked_add(n) {
        return Err(Error::IncompleteBatch);
    }
    next.tip = Some(new_tip);
    next.scan.consumed_outpoints_root = next.pool.consumed_root;
    next.scan.consumed_outpoints_count = next.pool.consumed_slots;
    debug_assert!(next.shared_ok());
    let out = CycleOutput { prior_digest: trusted.digest, new_digest: next.digest(), new_tip };
    Ok((next, out, report))
}

/// The contract's view after a cycle verifies: the next prior.
pub fn advance(trusted: &TrustedPrior, out: &CycleOutput, next: &SuccessorState) -> TrustedPrior {
    TrustedPrior { digest: out.new_digest, consumed_outpoints_root: next.scan.consumed_outpoints_root, header_tip: out.new_tip, context: trusted.context }
}

// ───────────────────────────── burn binding (unchanged model) ─────────────────────────────

/// Parsed from the authenticated canonical burn transaction and its fold, not from a prover's unauthenticated claim.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct BurnFacts {
    pub asset: Hash,
    pub burned_outpoint: Hash,
    pub nullifier: Hash,
    pub destination: Hash,
    pub target: Hash,
}

/// Result of the existing `accept_burn_anchored` verifier; this model checks its asset and outpoint only.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ProvenanceResult {
    pub asset: Hash,
    pub burned_outpoint: Hash,
    pub commitment_hash: Hash,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum OperationDomain {
    BurnDeposit = 1,
    Checkpoint = 2,
}

#[derive(Clone, Copy)]
pub struct SubmittedBurn {
    pub operation: OperationDomain,
    pub observed_tip: Hash,
    pub facts: BurnFacts,
    pub provenance: ProvenanceResult,
}

#[derive(Clone, Copy)]
pub struct BoundBurn {
    pub operation: OperationDomain,
    pub context: Context,
    pub prior_digest: Hash,
    pub consumed_outpoints_root: Hash,
    pub header_tip: Hash,
    pub facts: BurnFacts,
    pub commitment_hash: Hash,
    pub binding_digest: Hash,
}

fn burn_binding_digest(b: &BoundBurn) -> Hash {
    let mut bytes = Vec::with_capacity(BURN_BINDING_DOMAIN.len() + 5 + 32 * 11);
    bytes.extend_from_slice(BURN_BINDING_DOMAIN);
    bytes.push(b.operation as u8);
    bytes.extend_from_slice(&b.context.bitcoin_network);
    bytes.extend_from_slice(&b.context.generation);
    bytes.extend_from_slice(&b.context.chain_binding);
    bytes.extend_from_slice(&b.prior_digest);
    bytes.extend_from_slice(&b.consumed_outpoints_root);
    bytes.extend_from_slice(&b.header_tip);
    bytes.extend_from_slice(&b.facts.asset);
    bytes.extend_from_slice(&b.facts.burned_outpoint);
    bytes.extend_from_slice(&b.facts.nullifier);
    bytes.extend_from_slice(&b.facts.destination);
    bytes.extend_from_slice(&b.facts.target);
    bytes.extend_from_slice(&b.commitment_hash);
    keccak_bytes(&bytes)
}

pub fn bind_burn<G: Generation>(state: &SuccessorState, trusted_prior: &TrustedPrior, canonical_burn: &BurnFacts, submitted: &SubmittedBurn) -> Result<BoundBurn, Error> {
    authenticate_prior::<G>(state, trusted_prior, &submitted.observed_tip)?;
    if submitted.operation != OperationDomain::BurnDeposit {
        return Err(Error::OperationDomain);
    }
    if submitted.facts != *canonical_burn {
        return Err(Error::BurnFacts);
    }
    if submitted.provenance.asset != canonical_burn.asset || submitted.provenance.burned_outpoint != canonical_burn.burned_outpoint {
        return Err(Error::ProvenanceBinding);
    }
    let mut out = BoundBurn {
        operation: submitted.operation,
        context: state.context,
        prior_digest: trusted_prior.digest,
        consumed_outpoints_root: trusted_prior.consumed_outpoints_root,
        header_tip: trusted_prior.header_tip,
        facts: *canonical_burn,
        commitment_hash: submitted.provenance.commitment_hash,
        binding_digest: [0u8; 32],
    };
    out.binding_digest = burn_binding_digest(&out);
    Ok(out)
}

/// Host-side comparison of guest public values to the authenticated burn and context (after proof verification).
pub fn host_accept_burn<G: Generation>(
    state: &SuccessorState,
    trusted_prior: &TrustedPrior,
    canonical_burn: &BurnFacts,
    expected_commitment_hash: &Hash,
    output: &BoundBurn,
) -> Result<(), Error> {
    authenticate_prior::<G>(state, trusted_prior, &output.header_tip)?;
    if output.operation != OperationDomain::BurnDeposit
        || output.context != trusted_prior.context
        || output.prior_digest != trusted_prior.digest
        || output.consumed_outpoints_root != trusted_prior.consumed_outpoints_root
        || output.facts != *canonical_burn
        || &output.commitment_hash != expected_commitment_hash
        || output.binding_digest != burn_binding_digest(output)
    {
        return Err(Error::PublicBinding);
    }
    Ok(())
}

pub mod ancestry;
pub mod pinned_exec;
pub mod recovery;
pub mod transition;
pub mod v2;

#[cfg(test)]
mod tests;
