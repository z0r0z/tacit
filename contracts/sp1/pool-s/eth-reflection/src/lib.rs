//! The light-client half of the eth-reflection guest, fork-agnostic, and testable natively (the guest's `main` only adds
//! the SP1 I/O and the storage / fold half).
//!
//! # One build for before and after the `gloas` fork
//!
//! helios reads the fork schedule in three places, and the `gloas` epoch matters in each (re-read in helios 0.12.1):
//!   * `utils::calculate_fork_version`: the sync-committee signing domain uses the version of the epoch of
//!     `signature_slot - 1`;
//!   * `proof::{is_finality_proof_valid, is_next_committee_proof_valid, is_current_committee_proof_valid}`: the Merkle
//!     depth/index of the finality and committee branches is selected by the epoch of the ATTESTED header (the state the
//!     branch is proven in);
//!   * `consensus_core::is_valid_header` / `proof::is_execution_block_hash_proof_valid`: a header's own epoch decides
//!     whether it must be the `gloas` variant (block-hash proof) or an earlier one (payload-header proof).
//!
//! The activation epoch is not known today, and pinning a guess would mean rebuilding (and re-pinning every key above it)
//! once it is announced. So the guest pins NO epoch. It holds two fixed schedules built from constants, [`Era::Pre`]
//! (`gloas` never reached) and [`Era::Post`] (`gloas` from the epoch after `fulu`), verifies every update under `Pre` and,
//! if that fails, under `Post`, and accepts only if one verifies. The prover's `forks` never reaches any verification.
//!
//! Why this is sound: under either schedule the only thing that verifies is a REAL sync-committee aggregate over the
//! attested header under a real `(fork version, genesis_validators_root)` domain, plus Merkle branches against that
//! header's state root. The schedule only picks which version / branch shape / header variant to try; it cannot make a
//! signature valid. No honest committee signs a pre-fork header under `0x07`, or a post-fork slot under `0x06`, and a wrong
//! era's header check, branch shape or version fails before (or at) the signature. See `docs`/the design note for the
//! straddle and the ~two epochs after the fork in which the lane cannot advance.
//!
//! Once a `Post` update has been accepted, `Pre` is refused for the rest of the run ([`EraVerifier`]): the chain does not go
//! back, and a pre-fork-era update after a post-fork one cannot be relevant (helios would call it `NotRelevant` anyway);
//! refusing it costs nothing and removes any mixed-era argument.

use alloy_primitives::{FixedBytes, B256};
use cxfer_core::gate_reflection::{
    check_finalized_head, gloas_epoch_post, GLOAS_EPOCH_PRE, GLOAS_FORK_VERSION, MAINNET_FORK_SCHEDULE,
};
use helios_consensus_core::consensus_spec::MainnetConsensusSpec;
use helios_consensus_core::types::{FinalityUpdate, Fork, Forks, LightClientHeader, LightClientStore, Update};
use helios_consensus_core::{apply_finality_update, apply_update, verify_finality_update, verify_update};
use sp1_helios_primitives::types::{ContractStorage, ProofInputs};
use tree_hash::TreeHash;

/// Every Ethereum network the guest could be pointed at shares the mainnet consensus PRESET (32 slots per epoch, 512-key
/// sync committees); only the fork schedule and the genesis root differ.
pub type Spec = MainnetConsensusSpec;

/// A base fork schedule `(activation epoch, fork version)`: genesis, altair, bellatrix, capella, deneb, electra, fulu.
pub type BaseSchedule = [(u64, [u8; 4]); 7];

/// The chain the guest is bound to: everything the prover must NOT choose.
#[derive(Clone, Debug)]
pub struct ChainPins {
    pub genesis_validators_root: [u8; 32],
    pub base: BaseSchedule,
    /// The version `gloas` signs under (`0x07000000` on mainnet).
    pub gloas_version: [u8; 4],
}

/// Ethereum mainnet. `genesis_validators_root` is the chain-genesis constant (never changes with a re-pin):
/// `0x4b363db9...bfe95`, in lockstep with `ETH_GENESIS_SYNC_COMMITTEE` on the Bitcoin side.
pub const MAINNET_PINS: ChainPins = ChainPins {
    genesis_validators_root: [
        0x4b, 0x36, 0x3d, 0xb9, 0x4e, 0x28, 0x61, 0x20, 0xd7, 0x6e, 0xb9, 0x05, 0x34, 0x0f, 0xdd, 0x4e, 0x54, 0xbf, 0xe9, 0xf0, 0x6b, 0xf3, 0x3f,
        0xf6, 0xcf, 0x5a, 0xd2, 0x7f, 0x51, 0x1b, 0xfe, 0x95,
    ],
    base: MAINNET_FORK_SCHEDULE,
    gloas_version: GLOAS_FORK_VERSION,
};

/// Which of the two fixed schedules an update verified under.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Era {
    /// `gloas` is never reached: every slot reads under the pre-`gloas` rules.
    Pre,
    /// `gloas` from the epoch after `fulu`: every slot from there reads under the `gloas` rules.
    Post,
}

fn forks_for(base: &BaseSchedule, gloas_epoch: u64, gloas_version: [u8; 4]) -> Forks {
    let fork = |i: usize| Fork { epoch: base[i].0, fork_version: FixedBytes::<4>::from(base[i].1) };
    Forks {
        genesis: fork(0),
        altair: fork(1),
        bellatrix: fork(2),
        capella: fork(3),
        deneb: fork(4),
        electra: fork(5),
        fulu: fork(6),
        gloas: Fork { epoch: gloas_epoch, fork_version: FixedBytes::<4>::from(gloas_version) },
    }
}

/// The two fixed schedules for a chain.
#[derive(Clone, Debug)]
pub struct ForkEras {
    pub pre: Forks,
    pub post: Forks,
}

impl ForkEras {
    pub fn new(pins: &ChainPins) -> Self {
        Self {
            pre: forks_for(&pins.base, GLOAS_EPOCH_PRE, pins.gloas_version),
            post: forks_for(&pins.base, gloas_epoch_post(pins.base[6].0), pins.gloas_version),
        }
    }
    pub fn get(&self, era: Era) -> &Forks {
        match era {
            Era::Pre => &self.pre,
            Era::Post => &self.post,
        }
    }
}

/// Verifies updates under `Pre`, then `Post`, and latches `Post` once one is accepted.
pub struct EraVerifier {
    eras: ForkEras,
    latched_post: bool,
}

impl EraVerifier {
    pub fn new(pins: &ChainPins) -> Self {
        Self { eras: ForkEras::new(pins), latched_post: false }
    }

    /// The eras to try for the next update, in order.
    fn candidates(&self) -> &'static [Era] {
        if self.latched_post {
            &[Era::Post]
        } else {
            &[Era::Pre, Era::Post]
        }
    }

    fn settle(&mut self, what: &str, tried: Vec<(Era, String)>, ok: Option<Era>) -> Result<Era, String> {
        match ok {
            Some(era) => {
                if era == Era::Post {
                    self.latched_post = true;
                }
                Ok(era)
            }
            None => Err(format!("{what} verifies under no fork schedule: {tried:?}")),
        }
    }

    pub fn verify_update(
        &mut self,
        update: &Update<Spec>,
        expected_current_slot: u64,
        store: &LightClientStore<Spec>,
        genesis_root: B256,
    ) -> Result<Era, String> {
        let mut tried = Vec::new();
        let mut ok = None;
        for era in self.candidates() {
            match verify_update(update, expected_current_slot, store, genesis_root, self.eras.get(*era)) {
                Ok(()) => {
                    ok = Some(*era);
                    break;
                }
                Err(e) => tried.push((*era, e.to_string())),
            }
        }
        self.settle("update", tried, ok)
    }

    pub fn verify_finality_update(
        &mut self,
        update: &FinalityUpdate<Spec>,
        expected_current_slot: u64,
        store: &LightClientStore<Spec>,
        genesis_root: B256,
    ) -> Result<Era, String> {
        let mut tried = Vec::new();
        let mut ok = None;
        for era in self.candidates() {
            match verify_finality_update(update, expected_current_slot, store, genesis_root, self.eras.get(*era)) {
                Ok(()) => {
                    ok = Some(*era);
                    break;
                }
                Err(e) => tried.push((*era, e.to_string())),
            }
        }
        self.settle("finality update", tried, ok)
    }
}

/// What the light-client half hands the rest of the guest.
#[derive(Debug)]
pub struct LcStep {
    pub store: LightClientStore<Spec>,
    /// The finalized slot of the resumed store, and of the store after the updates.
    pub prev_head: u64,
    pub head: u64,
    /// Tree-hash root of the committee the cycle started from / ended on.
    pub prev_sync_committee_hash: B256,
    pub sync_committee_hash: B256,
    /// The era the finality update verified under.
    pub finality_era: Era,
}

/// The whole light-client half: the chain binding on the witnessed store, the (fork-agnostic) verification of every update
/// and the finality update, and the strict head advance. `proof.forks` is DELIBERATELY not read: the schedules come from
/// `pins`. Returns the proof's contract storage untouched for the caller's storage half.
///
/// The chain binding on the witnessed `store` (raw CBOR from the prover): without it a store bootstrapped on a DIFFERENT
/// chain (free testnet cross-outs satisfying a mainnet gate), or one with a pre-loaded `next_sync_committee` (an
/// attacker-chosen committee signing a forged period+1 chain past the genesis committee), would be admitted. The resumed
/// store's CURRENT committee is not pinned here: its root (`prev_sync_committee_hash`) is surfaced and chained by the
/// Bitcoin guest to the committee its last cycle ended on, which starts at the genesis committee and only advances.
///
/// The head advance is STRICT, and it is a safety gate rather than a freshness one. The bootstrap store's finalized
/// header is raw CBOR: its SLOT is pinned through the chain, but nothing proves its execution payload. With `>=`, a prover
/// could supply an attacker-chosen execution root in the bootstrap header and then a genuine finality update that verifies
/// but does not advance the finalized slot (helios replaces `finalized_header` only on a strictly greater slot); every
/// storage proof would then be checked against the attacker's root. Requiring `>` forces `finalized_header` to have been
/// REPLACED by a header the finality update authenticated against the resumed committee. The cost is a liveness one only:
/// a run that lands on an already-finalized slot must retry with a fresher finality update.
///
/// NEVER CALL THIS WITHOUT [`exec_state_root`] ON THE RETURNED `store.finalized_header`. During the two or so epochs around the
/// `gloas` activation this function alone is not enough to say the finalized header is the one the committee signed over:
/// a `gloas`-shaped finality update may verify against a header of the earlier (`fulu`) shape. What closes that is
/// `exec_state_root`: for a `gloas` header it requires the supplied execution header to hash to the committed
/// `execution_block_hash` before it yields a state root. A caller that read the state root any other way would not have
/// that check.
pub fn advance_light_client(pins: &ChainPins, proof: ProofInputs) -> Result<(LcStep, Vec<ContractStorage>), String> {
    let ProofInputs { updates, finality_update, expected_current_slot, store, genesis_root, forks: _prover_forks, contract_storage } = proof;
    if genesis_root.0 != pins.genesis_validators_root {
        return Err("eth-reflection: wrong genesis_validators_root (chain pin)".into());
    }
    if store.next_sync_committee.is_some() {
        return Err("eth-reflection: resumed store must be a next=None bootstrap (a pre-set next_sync_committee admits a forged period+1 chain)".into());
    }
    // Rebuild the store from the only two fields the verification rests on and zero every other one, exactly as helios's own
    // `apply_bootstrap` initialises it. The rest of what the prover sent (`optimistic_header`, both max-participant counters,
    // `best_valid_update`) is state a later helios release could start to read (a force update, a participation-based
    // safety threshold); a prover must not get to choose it. `finalized_header` is kept as sent: its slot picks the signing
    // period the updates verify in, and it is replaced by a header the finality update authenticated (strict advance below).
    let LightClientStore { finalized_header, current_sync_committee, .. } = store;
    let mut store = LightClientStore {
        optimistic_header: finalized_header.clone(),
        finalized_header,
        current_sync_committee,
        next_sync_committee: None,
        previous_max_active_participants: 0,
        current_max_active_participants: 0,
        best_valid_update: None,
    };
    let prev_head = store.finalized_header.beacon().slot;
    let prev_sync_committee_hash: B256 = store.current_sync_committee.tree_hash_root();
    let mut verifier = EraVerifier::new(pins);
    for update in updates.iter() {
        verifier.verify_update(update, expected_current_slot, &store, genesis_root)?;
        apply_update(&mut store, update);
    }
    let finality_era = verifier.verify_finality_update(&finality_update, expected_current_slot, &store, genesis_root)?;
    apply_finality_update(&mut store, &finality_update);
    let head = store.finalized_header.beacon().slot;
    check_finalized_head(prev_head, head).map_err(|e| format!("eth-reflection: {e}"))?;
    let sync_committee_hash: B256 = store.current_sync_committee.tree_hash_root();
    Ok((LcStep { store, prev_head, head, prev_sync_committee_hash, sync_committee_hash, finality_era }, contract_storage))
}

/// The finalized execution state root. Up to `fulu` the light-client header carries the execution payload header, so the
/// root is read from it. A `gloas` header commits only to the execution BLOCK HASH, so the prover supplies the execution
/// header and it must hash to exactly that committed block hash (the hash is authenticated by the sync-committee
/// signature and the SSZ branch; the header is then fixed by keccak, so its `state_root` is the finalized one).
pub fn exec_state_root(header: &LightClientHeader, execution: Option<&alloy_consensus::Header>) -> Result<B256, String> {
    if let LightClientHeader::Gloas(h) = header {
        let e = execution.ok_or("eth-reflection: a gloas header needs its execution header")?;
        if e.hash_slow() != h.execution_block_hash {
            return Err("eth-reflection: the execution header is not the finalized block".into());
        }
        return Ok(e.state_root);
    }
    header.execution().map(|e| *e.state_root()).map_err(|_| "execution payload missing".to_string())
}
