//! What the gate program and the redeemer's host share: the chain's pinned constants and the input layout. The host
//! includes this file as is (`#[path]`), so the two cannot drift apart.
use alloy_primitives::{b256, fixed_bytes, B256};
use helios_consensus_core::{
    consensus_spec::MainnetConsensusSpec,
    types::{Bootstrap, FinalityUpdate, Fork, Forks, Update},
};
use praxis_gate_core::BurnInput;
use serde::{Deserialize, Serialize};

pub type S = MainnetConsensusSpec;

/// The chain this build opens locks for. One build per chain: its vkey is the lock's `gateVkey`.
#[cfg(feature = "sepolia")]
pub mod chain {
    use super::*;
    pub const CHAIN_ID: u64 = 11155111;
    pub const GENESIS_TIME: u64 = 1_655_733_600;
    pub const GENESIS_ROOT: B256 = b256!("d8ea171f3c94aea21ebc42a1ed61052acf3f9209c00e4efbaaddac09ed9b8078");
    /// the weak-subjectivity anchor: the finalized checkpoint at slot 11,734,464 (period 1432), fetched 2026-12-06.
    /// Its bootstrap's committee branch was checked against the header's state root apart from this program.
    pub const ANCHOR: B256 = b256!("0fd84a98197c1728ce08ff1ebc4531cb62daba73f95e11bfbe1148c3960a9300");
    pub const ANCHOR_SLOT: u64 = 11_734_464;
    /// helios 0.12.1's Sepolia schedule, which the chain's own `/eth/v1/config/fork_schedule` matches
    pub fn forks() -> Forks {
        let f = |epoch: u64, v| Fork { epoch, fork_version: v };
        Forks {
            genesis: f(0, fixed_bytes!("90000069")),
            altair: f(50, fixed_bytes!("90000070")),
            bellatrix: f(100, fixed_bytes!("90000071")),
            capella: f(56832, fixed_bytes!("90000072")),
            deneb: f(132608, fixed_bytes!("90000073")),
            electra: f(222464, fixed_bytes!("90000074")),
            fulu: f(272640, fixed_bytes!("90000075")),
            gloas: f(353024, fixed_bytes!("90000076")),
        }
    }
}

/// what the redeemer's host writes (CBOR)
#[derive(Serialize, Deserialize)]
pub struct GateInputs {
    pub bootstrap: Bootstrap<S>,
    pub updates: Vec<Update<S>>,
    pub finality_update: FinalityUpdate<S>,
    pub expected_current_slot: u64,
    /// Gloas only: the execution header whose hash the finalized header commits to
    pub execution_header: Option<alloy_consensus::Header>,
    pub burn: BurnInput,
}

