//! Pool S eth-reflection guest: proves `BridgeGate` cross-outs on FINALIZED Ethereum, so the Bitcoin
//! reflection can fold a `0x6F` cross-out mint against them without trusting the worker.
//!
//! Forked from the v1 eth-reflection guest and pruned to the gate's storage layout (see
//! `cxfer_core::gate_reflection`): no consumed-nu fast lane and no outbox messages, since the gate has
//! neither. What it proves per cross-out, from the gate's own storage at the finalized block:
//!   `crossOutAt[i]` (the log), `crossOutCommitment[claimId]` (the destination note) and
//!   `crossOutUnits[claimId]` (the public value the gate escrowed, bound into the set leaf), plus
//!   `crossOutCount` as the freshness anchor (the fold must cover every cross-out recorded as of the block).
//! The light-client and zero-tolerant storage verification are the v1 code, unchanged.
//!
//! Two CBOR inputs: (1) sp1-helios `ProofInputs` (LC + storage), (2) `GateReflInputs` (the accumulator
//! resume + per-cross-out witnesses). Commits `GateReflectionPublicValues`.
#![no_main]
sp1_zkvm::entrypoint!(main);

use alloy_primitives::{Address, FixedBytes, B256};
use alloy_sol_types::{sol, SolValue};
use helios_consensus_core::types::{Fork, Forks, LightClientHeader};
use helios_consensus_core::{apply_finality_update, apply_update, verify_finality_update, verify_update};
use serde::{Deserialize, Serialize};
use sp1_helios_primitives::types::ProofInputs;
use tree_hash::TreeHash;

use cxfer_core::gate_reflection::{
    check_finalized_head, fold_gate_crossouts, gate_eth_refl_digest, GateCrossOutWitness, ProvenSlot, MAINNET_FORK_SCHEDULE, MAINNET_GLOAS_FORK,
};

/// Ethereum mainnet's fork schedule, from the natively tested `MAINNET_FORK_SCHEDULE`. The `forks` field of the CBOR
/// `ProofInputs` is NOT read: the epochs select the Merkle depth/index of the finality and committee branches and the
/// fork versions enter the sync-committee signing domain, so a schedule the prover chose would be a verification rule the
/// prover chose.
fn mainnet_forks() -> Forks {
    let fork = |i: usize| {
        let (epoch, version) = MAINNET_FORK_SCHEDULE[i];
        Fork { epoch, fork_version: FixedBytes::<4>::from(version) }
    };
    let (gloas_epoch, gloas_version) = MAINNET_GLOAS_FORK;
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

/// The finalized execution state root. Up to `fulu` the light-client header carries the execution payload header, so the
/// root is read from it. A `gloas` header commits only to the execution BLOCK HASH, so the prover supplies the execution
/// header and it must hash to exactly that committed block hash (the hash is authenticated by the sync-committee
/// signature and the SSZ branch; the header is then fixed by keccak, so its `state_root` is the finalized one).
fn exec_state_root(header: &LightClientHeader, execution: Option<&alloy_consensus::Header>) -> B256 {
    if let LightClientHeader::Gloas(h) = header {
        let e = execution.expect("eth-reflection: a gloas header needs its execution header");
        assert_eq!(e.hash_slow(), h.execution_block_hash, "eth-reflection: the execution header is not the finalized block");
        return e.state_root;
    }
    *header.execution().expect("execution payload missing").state_root()
}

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
    // 1. Light-client verification (verbatim from sp1-helios `light_client.rs`): apply sync-committee
    //    updates, then the finality update, against the resumed store / genesis / forks.
    let ProofInputs {
        updates,
        finality_update,
        expected_current_slot,
        mut store,
        genesis_root,
        forks: _prover_forks,
        contract_storage,
    } = serde_cbor::from_slice(&sp1_zkvm::io::read_vec()).unwrap();
    let forks = mainnet_forks();

    // Chain binding + weak-subjectivity on the witnessed `store`. Without these the resumed store (raw
    // CBOR) admits two forgeries that the recursion + on-chain address gate do not catch: (1) a store
    // bootstrapped on a DIFFERENT chain whose pool shares the CREATE3 address (free testnet cross-outs
    // satisfying a mainnet ethPool gate), and (2) a pre-loaded `next_sync_committee` letting an
    // attacker-chosen committee sign a forged period+1 chain past the genesis committee. The honest host
    // serializes a fresh genesis bootstrap pinned at ETH_GENESIS_SLOT with next=None and never applies
    // updates to it (prover-host eth_prove.rs:189-202,335-339), so all three checks are liveness-safe.
    //
    // VALUES are the MAINNET anchor, in lockstep with ETH_GENESIS_SYNC_COMMITTEE (reflect.rs): mainnet
    // genesis_validators_root = 0x4b363db94e286120d76eb905340fdd4e54bfe9f06bf33ff6cf5ad27f511bfe95, chain-genesis
    // constant (never changes with a re-pin). ETH_GENESIS_SLOT documents the weak-subjectivity bootstrap slot the
    // v1-final re-pin (2026-09-17) used to derive ETH_GENESIS_SYNC_COMMITTEE — period 1859 boundary, slot
    // 15,228,928 (== deployments/1.json ethGenesisValidatorsRoot / ethGenesisSlot). See ops/CHECKLIST-mainnet-reprove.md.
    const ETH_GENESIS_VALIDATORS_ROOT: [u8; 32] = [
        0x4b, 0x36, 0x3d, 0xb9, 0x4e, 0x28, 0x61, 0x20, 0xd7, 0x6e, 0xb9, 0x05, 0x34, 0x0f, 0xdd, 0x4e,
        0x54, 0xbf, 0xe9, 0xf0, 0x6b, 0xf3, 0x3f, 0xf6, 0xcf, 0x5a, 0xd2, 0x7f, 0x51, 0x1b, 0xfe, 0x95,
    ];
    const ETH_GENESIS_SLOT: u64 = 15228928;
    assert_eq!(
        genesis_root.0, ETH_GENESIS_VALIDATORS_ROOT,
        "eth-reflection: wrong genesis_validators_root (chain pin)"
    );
    assert!(
        store.next_sync_committee.is_none(),
        "eth-reflection: resumed store must be a next=None bootstrap (a pre-set next_sync_committee admits a forged period+1 chain)"
    );
    // The store resumes from the LAST-PROVEN committee, not necessarily genesis: the current_sync_committee's
    // root (prev_sync_committee_hash, surfaced as prevSyncCommitteeRoot) must equal the committee the Bitcoin
    // guest's last Mode-B cycle ended on, which starts at ETH_GENESIS_SYNC_COMMITTEE and only advances. So a resume
    // cannot roll back to an earlier committee (root wouldn't match) and cannot skip ahead (next=None bars a
    // pre-loaded period+1). ETH_GENESIS_SLOT is no longer pinned here — the head-advance gate below (which reads
    // exec_state_root only from the REPLACED header) is what keeps the resumed header's exec root out of the
    // proof, independent of the exact resume slot.
    let _ = ETH_GENESIS_SLOT;

    let prev_head = store.finalized_header.beacon().slot;
    let prev_sync_committee_hash: B256 = store.current_sync_committee.tree_hash_root(); // anchor chained FROM
    for update in updates.iter() {
        verify_update(update, expected_current_slot, &store, genesis_root, &forks).expect("update invalid");
        apply_update(&mut store, update);
    }
    verify_finality_update(&finality_update, expected_current_slot, &store, genesis_root, &forks)
        .expect("finality update invalid");
    apply_finality_update(&mut store, &finality_update);

    let head = store.finalized_header.beacon().slot;
    // STRICT advance — this is a safety gate, not a freshness one.
    //
    // The witnessed bootstrap `store` is raw CBOR. We pin its genesis_validators_root, its
    // next_sync_committee == None, its current_sync_committee (via prev_sync_committee_hash, which
    // reflect.rs chains to the committee its last Mode-B cycle ended on) and its finalized SLOT — but NOT its
    // finalized_header's execution payload. Nothing here proves the bootstrap header's
    // execution_state_root is real; a host could fabricate it.
    //
    // With `>=`, a prover could supply a bootstrap carrying an ATTACKER-CHOSEN execution root, then a
    // genuine finality update that verifies but does NOT advance the finalized slot (helios replaces
    // `finalized_header` only on a strictly greater slot). The fabricated header survives, and every
    // storage proof below is then checked against an attacker-chosen root — letting them forge Tacit's
    // crossOut storage, fold it into Bitcoin state, and mint unbacked pool value.
    //
    // Requiring `>` forces `finalized_header` to have been REPLACED by a header that
    // verify_finality_update authenticated against the resumed sync committee, so exec_state_root below
    // is always signed-for. The resumed bootstrap header (whatever its slot) can therefore never be the
    // source of exec_state_root — it is always overwritten before exec_state_root is read.
    //
    // The idempotence this gives up is a LIVENESS convenience only: a prover run that lands on an
    // already-finalized slot must retry with a fresher finality update. That is the correct trade —
    // the contract's resume-digest chain already handles freshness, and it never needed this to be
    // the mechanism.
    //
    // Nothing requires `head % 32 == 0`: the finalized checkpoint of an epoch whose boundary slot was missed names the
    // latest block BEFORE the boundary, a genuine finalized header with `head % 32 != 0`. The light client already
    // authenticated the header (sync-committee signature + SSZ finality branch); see `check_finalized_head`.
    check_finalized_head(prev_head, head).expect("eth-reflection: finalized head");

    // The gate inputs ride the second CBOR input; they are read here so the Gloas execution-header witness is at hand
    // (the read ORDER of the two inputs is unchanged).
    let ethr: GateReflInputs = serde_cbor::from_slice(&sp1_zkvm::io::read_vec()).unwrap();
    let exec_state_root: B256 = exec_state_root(&store.finalized_header, ethr.execution_header.as_ref());
    let sync_committee_hash: B256 = store.current_sync_committee.tree_hash_root();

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
