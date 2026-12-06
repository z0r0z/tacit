//! Phase 7.6 research: the recovery eligibility predicate (Phase 7.2 architecture report, F).
//!
//! [`research_recovery_eligibility`] evaluates, inside the research model, whether a pool exit would be eligible for
//! recovery. It returns an inert [`ResearchEligibility`] that no API consumes, and **never authorizes recovery**:
//! [`crate::v2::V2State::authorize_recovery`] stays unconditionally disabled, because the live reflection, the
//! Ethereum view and the relay tip are still assumed in this crate ([`crate::transition`], research trust model).
//!
//! The predicate, all of which must hold:
//! 1. **Fresh.** The state is valid and its digest is the current attested V2 digest (the latest settled record), under
//!    the same context. A previously settled converged state is stale as soon as a later record exists.
//! 2. **Level.** `P == L` in that state.
//! 3. **Resolved prefix.** No unresolved historical event can invalidate the authenticated prefix: every block of
//!    `[S, L]` was processed by A2, which halts (and so leaves `P < L`) on any undecidable aggregate or shield input; the
//!    successor rule is off; the recovery marker sits at `L`.
//! 4. **Authenticated, credited, eligible exit.** The exit's outpoint is a member of the state's VOA with exactly its
//!    asset and commitment (A2 credits an exit there only while its asset was backed; a latched asset's later exits go
//!    to the unbacked set instead), its asset is the base asset, and it is proven absent from the consumed set.

use crate::transition::SettledV2;
use crate::v2::{V2Error, V2State};
use crate::Hash;
use cxfer_core::{imt_non_membership, outpoint_key, utxo_membership};
use provenance_voa::{voa_value, TREE_SLOTS};

/// A recovery claim for one pool exit, with its witnesses.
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

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Ineligible {
    InvalidState(V2Error),
    Context,
    /// The state's digest is not the current attested digest: stale or substituted.
    NotCurrent,
    /// `P < L`.
    Lagging,
    /// The prefix may hold an unresolved historical event.
    UnresolvedPrefix,
    /// Not a VOA member with this asset and commitment (unknown, unbacked, or a wrong claim).
    NotCredited,
    /// Not the base asset.
    Asset,
    /// Not proven absent from the consumed set.
    NotProvenUnconsumed,
}

/// Inert evidence that the predicate held. No function takes it; it authorizes nothing.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ResearchEligibility {
    outpoint: Hash,
    asset: Hash,
    level_height: u32,
    digest: Hash,
}

impl ResearchEligibility {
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

/// Condition 3: the prefix `[S, L]` is fully processed with nothing unresolved.
pub(crate) fn prefix_resolved(state: &V2State) -> bool {
    let p = state.pool();
    state.is_level() && p.successor_rule_height.is_none() && p.recovery_height.map(u64::from) == Some(state.live_height())
}

/// The research recovery eligibility predicate. See the module documentation; it never authorizes recovery.
pub fn research_recovery_eligibility(state: &V2State, current: &SettledV2, exit: &ExitClaim) -> Result<ResearchEligibility, Ineligible> {
    state.validate().map_err(Ineligible::InvalidState)?;
    if state.context() != current.context() {
        return Err(Ineligible::Context);
    }
    let digest = state.digest();
    if digest != current.digest() || state.live_height() != current.tip_height() as u64 {
        return Err(Ineligible::NotCurrent);
    }
    if !state.is_level() {
        return Err(Ineligible::Lagging);
    }
    if !prefix_resolved(state) {
        return Err(Ineligible::UnresolvedPrefix);
    }
    let key = outpoint_key(&exit.txid, exit.vout);
    let voa = &state.pool().voa;
    if exit.voa_index >= TREE_SLOTS || !utxo_membership(&voa.root, &key, &exit.voa_next, &voa_value(&exit.asset, &exit.commitment_hash), exit.voa_index, &exit.voa_path) {
        return Err(Ineligible::NotCredited);
    }
    if exit.asset != state.base().asset() {
        return Err(Ineligible::Asset);
    }
    let consumed = &state.scan().consumed_outpoints_root;
    if !imt_non_membership(consumed, &key, &exit.consumed_low_value, &exit.consumed_low_next, exit.consumed_low_index, &exit.consumed_low_path) {
        return Err(Ineligible::NotProvenUnconsumed);
    }
    Ok(ResearchEligibility { outpoint: key, asset: exit.asset, level_height: state.processed(), digest })
}
