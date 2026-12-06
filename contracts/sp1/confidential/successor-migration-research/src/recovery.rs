//! Phase 7.6 research: a recovery **precheck** for a claimed pool exit (Phase 7.2 architecture report, F).
//!
//! [`research_recovery_precheck`] runs preliminary membership and freshness checks inside the research model. It is
//! **not** an exit-eligibility decision, returns an inert [`RecoveryPrecheck`] that no API consumes, and **never
//! authorizes recovery**: [`crate::v2::V2State::authorize_recovery`] stays unconditionally disabled.
//!
//! What a passing precheck establishes, and only this:
//! 1. **Digest equality against the supplied attestation.** The state is valid and its digest, context and `L` equal
//!    the supplied [`SettledV2`] record. That record comes through an assumed authentication boundary (the relay tip
//!    and Ethereum view are assumed in this crate, [`crate::transition`]); the precheck does not authenticate it.
//! 2. **Frontier convergence and modeled prefix resolution.** `P == L`, the successor rule is off and the recovery
//!    marker sits at `L`. In the model, every block of `[S, L]` was processed by A2, which halts on any undecidable
//!    event; that is a property of the modeled transition, not an independent check.
//! 3. **VOA membership.** The outpoint is a member of the state's VOA with exactly the claimed asset and commitment,
//!    and the asset is the base asset.
//! 4. **Shared consumed-set non-membership.** The outpoint is proven absent from the consumed set the reflection and
//!    A2 share.
//!
//! What it does **not** establish:
//! - **Accepted pool-exit origin.** VOA membership also covers notes credited by checkpoints and other provenance, not
//!   only exits A2 accepted; the precheck does not show that the outpoint is an accepted pool exit.
//! - **Bitcoin UTXO spend status.** The VOA and the consumed set do not track Bitcoin spends. An outpoint already spent
//!   on Bitcoin (for example X2's exit, spent by the transfer T in the tests) can pass.

use crate::transition::SettledV2;
use crate::v2::{V2Error, V2State};
use crate::Hash;
use cxfer_core::{imt_non_membership, outpoint_key, utxo_membership};
use provenance_voa::{voa_value, TREE_SLOTS};

/// A recovery claim for one outpoint, with its witnesses.
#[derive(Clone, Debug)]
pub struct ExitClaim {
    pub txid: Hash,
    pub vout: u32,
    pub asset: Hash,
    pub commitment_hash: Hash,
    /// VOA membership of `outpoint_key(txid, vout) -> voa_value(asset, commitment_hash)`.
    pub voa_next: Hash,
    pub voa_index: u64,
    pub voa_path: Vec<Hash>,
    /// Consumed-set non-membership: the straddling low leaf.
    pub consumed_low_value: Hash,
    pub consumed_low_next: Hash,
    pub consumed_low_index: u64,
    pub consumed_low_path: Vec<Hash>,
}

/// Why the precheck did not pass.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PrecheckRefusal {
    InvalidState(V2Error),
    Context,
    /// The state's digest or `L` is not the supplied attestation's: stale or substituted.
    NotCurrent,
    /// `P < L`.
    Lagging,
    /// The modeled prefix may hold an unresolved historical event.
    UnresolvedPrefix,
    /// Not a VOA member with this asset and commitment.
    NotVoaMember,
    /// Not the base asset.
    Asset,
    /// Not proven absent from the shared consumed set.
    NotProvenUnconsumed,
}

/// Inert record that the precheck passed. No function takes it; it authorizes nothing and is not an eligibility
/// decision.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct RecoveryPrecheck {
    outpoint: Hash,
    asset: Hash,
    level_height: u32,
    digest: Hash,
}

impl RecoveryPrecheck {
    pub fn outpoint(&self) -> Hash {
        self.outpoint
    }
    pub fn asset(&self) -> Hash {
        self.asset
    }
    pub fn level_height(&self) -> u32 {
        self.level_height
    }
    pub fn digest(&self) -> Hash {
        self.digest
    }
}

/// Condition 2: convergence and modeled resolution of the prefix `[S, L]`.
pub(crate) fn prefix_resolved(state: &V2State) -> bool {
    let p = state.pool();
    state.is_level() && p.successor_rule_height.is_none() && p.recovery_height.map(u64::from) == Some(state.live_height())
}

/// Preliminary membership and freshness checks for a recovery claim. See the module documentation for what a pass
/// does and does not establish. Never authorizes recovery.
pub fn research_recovery_precheck(state: &V2State, attested: &SettledV2, exit: &ExitClaim) -> Result<RecoveryPrecheck, PrecheckRefusal> {
    state.validate().map_err(PrecheckRefusal::InvalidState)?;
    if state.context() != attested.context() {
        return Err(PrecheckRefusal::Context);
    }
    let digest = state.digest();
    if digest != attested.digest() || state.live_height() != attested.tip_height() as u64 {
        return Err(PrecheckRefusal::NotCurrent);
    }
    if !state.is_level() {
        return Err(PrecheckRefusal::Lagging);
    }
    if !prefix_resolved(state) {
        return Err(PrecheckRefusal::UnresolvedPrefix);
    }
    let key = outpoint_key(&exit.txid, exit.vout);
    let voa = &state.pool().voa;
    if exit.voa_index >= TREE_SLOTS || !utxo_membership(&voa.root, &key, &exit.voa_next, &voa_value(&exit.asset, &exit.commitment_hash), exit.voa_index, &exit.voa_path) {
        return Err(PrecheckRefusal::NotVoaMember);
    }
    if exit.asset != state.base().asset() {
        return Err(PrecheckRefusal::Asset);
    }
    let consumed = &state.scan().consumed_outpoints_root;
    if !imt_non_membership(consumed, &key, &exit.consumed_low_value, &exit.consumed_low_next, exit.consumed_low_index, &exit.consumed_low_path) {
        return Err(PrecheckRefusal::NotProvenUnconsumed);
    }
    Ok(RecoveryPrecheck { outpoint: key, asset: exit.asset, level_height: state.processed(), digest })
}
