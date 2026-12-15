//! Pool S eth-reflection guest: proves `BridgeGate` cross-outs on FINALIZED Ethereum, so the Bitcoin
//! reflection can fold a `0x6F` cross-out mint against them without trusting the worker.
//!
//! Forked from the v1 eth-reflection guest and pruned to the gate's storage layout (see
//! `cxfer_core::gate_reflection`): no consumed-nu fast lane and no outbox messages, since the gate has
//! neither. What it proves per cross-out, from the gate's own storage at the finalized block:
//!   `crossOutAt[i]` (the log), `crossOutCommitment[claimId]` (the destination note) and
//!   `crossOutUnits[claimId]` (the public value the gate escrowed, bound into the set leaf), plus
//!   `crossOutCount` as the freshness anchor (the fold must cover every cross-out recorded as of the block).
//! The light client is NOT the v1 code: it is the fork-agnostic `advance_light_client` of this crate's lib (helios 0.12.1, two
//! fixed fork schedules, strict head advance), and the zero-tolerant storage verification below mirrors
//! `sp1_helios_primitives::verify_storage_slot_proofs` except that a zero-valued slot is proven absent.
//!
//! Two CBOR inputs: (1) sp1-helios `ProofInputs` (LC + storage), (2) `GateReflInputs` (the accumulator
//! resume + per-cross-out witnesses). Commits `GateReflectionPublicValues`.
#![no_main]
sp1_zkvm::entrypoint!(main);

use alloy_primitives::{Address, B256};
use alloy_sol_types::{sol, SolValue};
use pool_s_eth_reflection_program::{advance_light_client, exec_state_root, LcStep, MAINNET_PINS};
use serde::{Deserialize, Serialize};
use sp1_helios_primitives::types::ProofInputs;

use cxfer_core::gate_reflection::{fold_gate_crossouts, gate_eth_refl_digest, GateCrossOutWitness, ProvenSlot};

sol! {
    /// Public values: the gate's cross-out set @ a finalized Ethereum slot. The Bitcoin reflection guest
    /// recursively verifies this proof and folds `0x6F` mints against `crossOutSetRoot`.
    struct GateReflectionPublicValues {
        bytes32 priorDigest;            // gate-reflection state this cycle continues from (chained per cycle)
        bytes32 newDigest;              // state after this cycle (next cycle's prior)
        address ethGate;                // the BridgeGate whose slots were proven (the Bitcoin guest pins it)
        bytes32 crossOutSetRoot;        // indexed-Merkle-tree root keyed by the units-bound EthCrossOut leaf
        uint64  crossOutCount;          // cross-outs recorded as of the finalized slot (monotone)
        uint64  finalizedSlot;          // beacon slot of the finalized header proven against (monotone)
        bytes32 finalizedExecStateRoot; // execution stateRoot the storage proofs were verified against
        bytes32 syncCommitteeRoot;      // CURRENT sync-committee after the batch (next cycle's prev)
        bytes32 prevSyncCommitteeRoot;  // the sync-committee this batch chained FROM
    }
}

/// The accumulator resume state + one witness per cross-out folded this cycle, in `crossOutAt` order.
#[derive(Serialize, Deserialize)]
struct GateReflInputs {
    gate: Address,
    prior_set_root: B256,
    prior_count: u64,
    crossouts: Vec<CrossOutWitness>,
    /// Gloas only: the execution header the finalized header's block hash commits to (None while the finalized header
    /// still carries its execution payload header).
    #[serde(default)]
    execution_header: Option<alloy_consensus::Header>,
}

#[derive(Serialize, Deserialize)]
struct CrossOutWitness {
    claim_id: B256,
    dest_chain: u16,
    dest_commitment: B256,
    nullifier: B256,
    asset_id: B256,
    /// The public value the gate escrowed; proven against `crossOutUnits[claimId]` by the fold.
    units: u64,
    // imt_insert_transition witness: the straddling low leaf + the post-rewire frontier slot.
    low_value: B256,
    low_next: B256,
    low_index: u64,
    low_path: Vec<B256>,
    new_index: u64,
    new_path: Vec<B256>,
}

// Zero-tolerant storage-slot verification (Change B). Mirrors sp1_helios_primitives::verify_storage_slot_proofs
// EXACTLY, except a slot whose value is 0 is verified with an EXCLUSION proof (Ethereum never stores a
// zero-valued slot, so a never-written counter slot is genuinely absent from the storage trie). A monotone
// ++-only counter can never be legitimately absent once non-zero, so a cryptographically-proven-absent counter
// slot is a true 0 — this lets a fresh pool bootstrap Mode-B at bitcoinConsumedCount/crossOutCount == 0 without
// weakening the completeness gate. Prove-absence, never failure-tolerance: verify_proof(None) must succeed.
fn verify_storage_slot_proofs_allow_zero(
    execution_state_root: alloy_primitives::B256,
    cs: &sp1_helios_primitives::types::ContractStorage,
) -> Vec<sp1_helios_primitives::types::StorageSlot> {
    use alloy_primitives::{keccak256, Bytes};
    use alloy_rlp::Encodable;
    use alloy_trie::{proof, Nibbles};
    let address_hash = keccak256(cs.address.as_slice());
    let address_nibbles = Nibbles::unpack(Bytes::copy_from_slice(address_hash.as_ref()));
    let mut rlp_account = Vec::new();
    cs.value.encode(&mut rlp_account);
    proof::verify_proof(execution_state_root, address_nibbles, Some(rlp_account), &cs.mpt_proof)
        .expect("account TrieAccount proof invalid");
    let mut out = Vec::with_capacity(cs.storage_slots.len());
    for slot in &cs.storage_slots {
        let key_hash = keccak256(slot.key.as_slice());
        let key_nibbles = Nibbles::unpack(Bytes::copy_from_slice(key_hash.as_ref()));
        let expected = if slot.value.is_zero() {
            None // genuinely-absent slot => exclusion proof (value 0)
        } else {
            let mut v = Vec::new();
            slot.value.encode(&mut v);
            Some(v)
        };
        proof::verify_proof(cs.value.storage_root, key_nibbles, expected, &slot.mpt_proof)
            .expect("storage slot proof invalid");
        out.push(sp1_helios_primitives::types::StorageSlot {
            key: slot.key,
            value: alloy_primitives::B256::from_slice(&slot.value.to_be_bytes::<32>()),
            contractAddress: cs.address,
        });
    }
    out
}

pub fn main() {
    // 1. Light-client verification (the lib's `advance_light_client`: chain binding on the witnessed store, every update and
    //    the finality update verified under the two FIXED fork schedules (before / after `gloas`, no epoch pinned), and a
    //    strict head advance). The `forks` field of the CBOR `ProofInputs` is NOT read: a prover-chosen schedule would be a
    //    prover-chosen verification rule. See the lib's header for the argument, and its tests for the real-data checks.
    //
    // The chain pins: mainnet genesis_validators_root 0x4b363db9...bfe95 (chain-genesis constant, never changes with a
    // re-pin); the resumed store is a `next = None` bootstrap whose current committee is chained through
    // `prev_sync_committee_hash` (reflect.rs); the head must be REPLACED by a header the finality update authenticated, so
    // the bootstrap header's unproven execution root can never be the source of `exec_state_root`.
    let proof: ProofInputs = serde_cbor::from_slice(&sp1_zkvm::io::read_vec()).unwrap();
    let (lc, contract_storage) = advance_light_client(&MAINNET_PINS, proof).expect("eth-reflection: light client");
    let LcStep { store, head, prev_sync_committee_hash, sync_committee_hash, .. } = lc;

    // The gate inputs ride the second CBOR input; they are read here so the Gloas execution-header witness is at hand
    // (the read ORDER of the two inputs is unchanged).
    let ethr: GateReflInputs = serde_cbor::from_slice(&sp1_zkvm::io::read_vec()).unwrap();
    let exec_state_root: B256 =
        exec_state_root(&store.finalized_header, ethr.execution_header.as_ref()).expect("eth-reflection: finalized execution state root");

    // 2. Verify the contract storage-slot MPT proofs against the finalized execution state root.
    let mut verified = Vec::new();
    for cs in &contract_storage {
        verified.extend(verify_storage_slot_proofs_allow_zero(exec_state_root, cs));
    }

    // 3. Fold the gate's proven cross-out slots. All the per-slot checks (log order, commitment, UNITS,
    //    claimId binding, completeness against crossOutCount) live in the natively tested pure fold.
    // The gate address is witnessed and becomes `ethGate`; the zero address is reserved as the "no eth-state"
    // marker on the Bitcoin side, so a real proof must never emit it.
    assert!(ethr.gate != Address::ZERO, "eth-reflection: zero gate address (reserved sentinel)");
    let prior_digest = B256::from(gate_eth_refl_digest(ethr.gate.as_slice(), &ethr.prior_set_root.0, ethr.prior_count));

    let gate_slots: Vec<ProvenSlot> = verified
        .iter()
        .filter(|s| s.contractAddress == ethr.gate)
        .map(|s| ProvenSlot { key: s.key.0, value: s.value.0 })
        .collect();
    // No proven slot may belong to any other account: the verifier output is the gate's alone.
    assert_eq!(gate_slots.len(), verified.len(), "eth-reflection: a proven slot is not the gate's");

    let witnesses: Vec<GateCrossOutWitness> = ethr
        .crossouts
        .iter()
        .map(|c| GateCrossOutWitness {
            claim_id: c.claim_id.0,
            dest_chain: c.dest_chain,
            dest_commitment: c.dest_commitment.0,
            nullifier: c.nullifier.0,
            asset_id: c.asset_id.0,
            units: c.units,
            low_value: c.low_value.0,
            low_next: c.low_next.0,
            low_index: c.low_index,
            low_path: c.low_path.iter().map(|p| p.0).collect(),
            new_index: c.new_index,
            new_path: c.new_path.iter().map(|p| p.0).collect(),
        })
        .collect();
    let (set_root, count) =
        fold_gate_crossouts(&gate_slots, &ethr.prior_set_root.0, ethr.prior_count, &witnesses).expect("gate crossout fold");

    let new_digest = B256::from(gate_eth_refl_digest(ethr.gate.as_slice(), &set_root, count));
    let pv = GateReflectionPublicValues {
        priorDigest: prior_digest,
        newDigest: new_digest,
        ethGate: ethr.gate,
        crossOutSetRoot: B256::from(set_root),
        crossOutCount: count,
        finalizedSlot: head,
        finalizedExecStateRoot: exec_state_root,
        syncCommitteeRoot: sync_committee_hash,
        prevSyncCommitteeRoot: prev_sync_committee_hash,
    };
    sp1_zkvm::io::commit_slice(&pv.abi_encode());
}
