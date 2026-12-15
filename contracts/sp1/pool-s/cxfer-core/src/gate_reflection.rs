//! Pool S: the Ethereum-reflection fold for `BridgeGate` (contracts/poolv2/src/BridgeGate.sol).
//!
//! The Ethereum-reflection guest proves the gate's cross-out storage against a finalized execution state root, then calls
//! `fold_gate_crossouts` to turn those proven slots into the cross-out set the Bitcoin reflection folds 0x6F mints against.
//! The fold is a pure function so it is tested natively; the guest only does the light-client and MPT proofs around it.
//!
//! Gate storage layout (pinned by `test_storageLayoutIsPinned` in BridgeGate.t.sol; a drift would prove the wrong storage):
//!   slot 0  `mapping(bytes32 claimId => bytes32) crossOutCommitment`   (the destination note leaf)
//!   slot 1  `mapping(bytes32 claimId => uint64)  crossOutUnits`        (the public value the gate escrowed)
//!   slot 2  `mapping(uint256 i => bytes32 claimId) crossOutAt`         (the enumerable log)
//!   slot 3  `uint64 crossOutCount`                                     (the freshness anchor)
//! claimId = keccak(uint16(1) ‖ destCommitment ‖ nf0 ‖ bridgeId): the same shape as `claim_id` below, with the pool's spend
//! nullifier as the nullifier and the gate's scoped bridge id as the asset.

use crate::eth_reflection::{eth_crossout_leaf, mapping_slot_key, plain_slot_key, EthCrossOut, DEST_CHAIN_BITCOIN};
use crate::{claim_id, imt_insert_transition, kn};

pub const GATE_CROSSOUT_SLOT_INDEX: u64 = 0;
pub const GATE_CROSSOUT_UNITS_SLOT_INDEX: u64 = 1;
pub const GATE_CROSSOUT_AT_SLOT_INDEX: u64 = 2;
pub const GATE_CROSSOUT_COUNT_SLOT_INDEX: u64 = 3;

/// One verified storage slot of the gate (the MPT proof was checked by the guest).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ProvenSlot {
    pub key: [u8; 32],
    pub value: [u8; 32],
}

/// One cross-out being folded, with the IMT insert witness for its set leaf.
#[derive(Clone, Debug)]
pub struct GateCrossOutWitness {
    pub claim_id: [u8; 32],
    pub dest_chain: u16,
    pub dest_commitment: [u8; 32],
    pub nullifier: [u8; 32],
    pub asset_id: [u8; 32],
    pub units: u64,
    pub low_value: [u8; 32],
    pub low_next: [u8; 32],
    pub low_index: u64,
    pub low_path: Vec<[u8; 32]>,
    pub new_index: u64,
    pub new_path: Vec<[u8; 32]>,
}

pub fn crossout_commitment_key(claim_id: &[u8; 32]) -> [u8; 32] {
    mapping_slot_key(claim_id, GATE_CROSSOUT_SLOT_INDEX)
}
pub fn crossout_units_key(claim_id: &[u8; 32]) -> [u8; 32] {
    mapping_slot_key(claim_id, GATE_CROSSOUT_UNITS_SLOT_INDEX)
}
pub fn crossout_at_key(index: u64) -> [u8; 32] {
    let mut k = [0u8; 32];
    k[24..].copy_from_slice(&index.to_be_bytes());
    mapping_slot_key(&k, GATE_CROSSOUT_AT_SLOT_INDEX)
}
pub fn crossout_count_key() -> [u8; 32] {
    plain_slot_key(GATE_CROSSOUT_COUNT_SLOT_INDEX)
}

/// A uint64 storage value as the 32-byte slot word.
pub fn units_word(units: u64) -> [u8; 32] {
    let mut w = [0u8; 32];
    w[24..].copy_from_slice(&units.to_be_bytes());
    w
}

fn word_to_u64(w: &[u8; 32]) -> Result<u64, &'static str> {
    if w[..24].iter().any(|&b| b != 0) {
        return Err("gate crossout fold: storage count exceeds u64");
    }
    Ok(u64::from_be_bytes(w[24..].try_into().unwrap()))
}

/// The chaining value the gate's Ethereum-reflection guest commits as priorDigest / newDigest (and the Bitcoin
/// reflection stores to chain a cycle to the last): binds the gate address, the cross-out set root and its count.
pub fn gate_eth_refl_digest(gate: &[u8], set_root: &[u8; 32], count: u64) -> [u8; 32] {
    assert_eq!(gate.len(), 20, "gate_eth_refl_digest: the gate must be the 20-byte address");
    kn(&[b"tacit-gate-eth-reflection-v1".as_slice(), gate, set_root.as_slice(), count.to_be_bytes().as_slice()])
}

/// The digest the first cycle must continue from: the empty cross-out set (an empty IMT) and a zero count, for this gate.
pub fn gate_eth_refl_genesis_digest(gate: &[u8]) -> [u8; 32] {
    gate_eth_refl_digest(gate, &crate::imt_empty_root(), 0)
}

/// Whether the light client's finalized head is one the eth-reflection guest may read state from: it must lie STRICTLY past
/// `prev_head`, the slot of the header the (witnessed) resumed store started with.
///
/// That is the whole requirement, and it is a safety one: the resumed store is raw input whose header's execution payload is
/// not proven, so the header the proof reads its execution state root from has to be one the light client REPLACED with an
/// authenticated one. The head is NOT required to be an epoch-boundary slot: the finalized checkpoint names the latest block
/// at or before slot `32 * epoch`, so when the boundary slot itself was missed the finalized header sits below it
/// (`head % 32 != 0`) and is just as final. The sync-committee signature and the SSZ finality branch (verified by the
/// light client) are what authenticate it, not its slot arithmetic; a `head % 32 == 0` check adds no soundness and only
/// rejects genuine finalized checkpoints.
pub fn check_finalized_head(prev_head: u64, head: u64) -> Result<(), &'static str> {
    if head <= prev_head {
        return Err("finalized head did not advance (bootstrap header must be replaced)");
    }
    Ok(())
}

/// Ethereum MAINNET's consensus fork schedule `(activation epoch, fork version)`, genesis first, in the order the light
/// client's `Forks` lists them (genesis, altair, bellatrix, capella, deneb, electra, fulu; `gloas` is the pair of
/// schedules below): the values helios ships for mainnet. The eth-reflection guest uses THESE, never a schedule the prover
/// hands it: the epochs pick the Merkle depth and index of the finality / committee branches and the fork versions enter
/// the sync-committee signing domain, so a prover-chosen schedule is a prover-chosen verification rule.
pub const MAINNET_FORK_SCHEDULE: [(u64, [u8; 4]); 7] = [
    (0, [0x00, 0x00, 0x00, 0x00]),
    (74_240, [0x01, 0x00, 0x00, 0x00]),
    (144_896, [0x02, 0x00, 0x00, 0x00]),
    (194_048, [0x03, 0x00, 0x00, 0x00]),
    (269_568, [0x04, 0x00, 0x00, 0x00]),
    (364_032, [0x05, 0x00, 0x00, 0x00]),
    (411_392, [0x06, 0x00, 0x00, 0x00]),
];

/// The mainnet `gloas` fork version (consensus-specs `configs/mainnet.yaml`: `GLOAS_FORK_VERSION: 0x07000000`). The
/// activation epoch is NOT scheduled yet (`GLOAS_FORK_EPOCH` is `FAR_FUTURE_EPOCH`), and the guest never pins one: the two
/// fixed schedules below stand in for "before" and "after" the fork, whichever epoch it lands on.
pub const GLOAS_FORK_VERSION: [u8; 4] = [0x07, 0x00, 0x00, 0x00];

/// The `gloas` epoch of the PRE schedule: never reached, so every slot is read under the pre-`gloas` rules.
pub const GLOAS_EPOCH_PRE: u64 = u64::MAX;

/// The `gloas` epoch of the POST schedule for a chain whose `fulu` activates at `fulu_epoch`: the first epoch after it. The
/// real activation epoch is strictly later than `fulu`, so this is at or below every real `gloas` slot's epoch; the POST
/// schedule therefore reads every real `gloas` block as `gloas`, and (because it also treats every epoch from here on as
/// `gloas`) refuses every real pre-`gloas` header from that epoch on. Fixed from constants, so no activation announcement
/// can change the guest.
pub const fn gloas_epoch_post(fulu_epoch: u64) -> u64 {
    fulu_epoch + 1
}

/// The POST schedule's `gloas` epoch on mainnet.
pub const MAINNET_GLOAS_EPOCH_POST: u64 = gloas_epoch_post(MAINNET_FORK_SCHEDULE[6].0);

/// Folds the gate's proven cross-out slots into the cross-out IMT.
///
/// `slots` is EVERY proven slot of the gate this cycle. They must be exactly: the count slot (freshness anchor), and for each
/// witness (in `crossOutAt` order, starting at `prior_count`) its log entry, its destination commitment and its units. No
/// other slot, no missing slot. Per cross-out: the log entry at `prior_count + offset` is the witnessed claimId, the
/// commitment slot is the witnessed destCommitment (non-zero), the units slot is the witnessed units (non-zero), the claimId
/// is rebuilt from its fields (so the witnessed nullifier and asset are real), the destination is Bitcoin, and the set leaf
/// (which commits to units) is inserted with its IMT witness. The cumulative count must equal the on-chain `crossOutCount`,
/// which forces completeness: finalizing a slot requires folding every cross-out recorded as of it.
pub fn fold_gate_crossouts(
    slots: &[ProvenSlot],
    prior_set_root: &[u8; 32],
    prior_count: u64,
    witnesses: &[GateCrossOutWitness],
) -> Result<([u8; 32], u64), &'static str> {
    let find = |key: &[u8; 32]| slots.iter().find(|s| &s.key == key).map(|s| s.value);
    let count_key = crossout_count_key();
    let onchain_count = word_to_u64(&find(&count_key).ok_or("gate crossout fold: crossOutCount slot not proven (freshness anchor)")?)?;

    let entries = slots.iter().filter(|s| s.key != count_key).count();
    if entries != 3 * witnesses.len() {
        return Err("gate crossout fold: verified-slot / witness count mismatch");
    }
    for i in 0..witnesses.len() {
        for j in (i + 1)..witnesses.len() {
            if witnesses[i].claim_id == witnesses[j].claim_id {
                return Err("gate crossout fold: duplicate claimId");
            }
        }
    }

    let mut set_root = *prior_set_root;
    let mut count = prior_count;
    for (offset, w) in witnesses.iter().enumerate() {
        let index = prior_count.checked_add(offset as u64).ok_or("gate crossout fold: index overflow")?;
        if find(&crossout_at_key(index)) != Some(w.claim_id) {
            return Err("gate crossout fold: crossOutAt[index] is not the witnessed claimId");
        }
        if find(&crossout_commitment_key(&w.claim_id)) != Some(w.dest_commitment) || w.dest_commitment == [0u8; 32] {
            return Err("gate crossout fold: commitment slot does not match the witnessed destCommitment");
        }
        if w.units == 0 || find(&crossout_units_key(&w.claim_id)) != Some(units_word(w.units)) {
            return Err("gate crossout fold: units slot does not match the witnessed units");
        }
        if w.dest_chain != DEST_CHAIN_BITCOIN {
            return Err("gate crossout fold: only bitcoin-destined cross-outs fold");
        }
        if claim_id(w.dest_chain, &w.dest_commitment, &w.nullifier, &w.asset_id) != w.claim_id {
            return Err("gate crossout fold: claimId binding");
        }
        let leaf = eth_crossout_leaf(&EthCrossOut {
            claim_id: w.claim_id,
            dest_chain: w.dest_chain,
            dest_commitment: w.dest_commitment,
            asset_id: w.asset_id,
            units: w.units,
        });
        // The set is built one way: the sentinel sits at slot 0 and cross-out n goes to slot n + 1. A prover-chosen empty
        // slot would pass the insert check yet give a root no honest mirror can rebuild, and the digest commits it.
        if w.new_index != index + 1 {
            return Err("gate crossout fold: the insert slot is not the next free leaf");
        }
        set_root = imt_insert_transition(
            &set_root, &leaf, &w.low_value, &w.low_next, w.low_index, &w.low_path, w.new_index, &w.new_path,
        )
        .ok_or("gate crossout fold: imt insert transition")?;
        count += 1;
    }
    if count != onchain_count {
        return Err("gate crossout fold: incomplete versus the on-chain crossOutCount");
    }
    Ok((set_root, count))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{imt_leaf, keccak_zeros, ImtAccumulator, KECCAK_TREE_DEPTH};

    #[test]
    fn a_finalized_head_on_a_missed_epoch_boundary_is_admitted_but_one_that_did_not_advance_is_not() {
        let prev = 15_228_928u64; // an epoch-boundary slot
        // a missed boundary: the finalized checkpoint of epoch E names the last block before slot 32E
        let boundary = 15_300_000u64;
        assert_eq!(boundary % 32, 0);
        assert_eq!(check_finalized_head(prev, boundary - 1), Ok(()), "a finalized header below a missed boundary slot");
        assert_eq!(check_finalized_head(prev, boundary), Ok(()));
        assert_eq!(check_finalized_head(prev, prev + 1), Ok(()), "any strictly later slot");
        // the safety gate stays: the resumed header (or an earlier one) is never the source of the execution root
        assert!(check_finalized_head(prev, prev).is_err(), "no advance: the bootstrap header would survive");
        assert!(check_finalized_head(prev, prev - 1).is_err());
        assert!(check_finalized_head(0, 0).is_err());
    }

    #[test]
    fn the_pinned_mainnet_fork_schedule_is_ordered_and_matches_the_known_forks() {
        let s = MAINNET_FORK_SCHEDULE;
        assert_eq!(s.len(), 7, "genesis, altair, bellatrix, capella, deneb, electra, fulu");
        for i in 1..s.len() {
            assert!(s[i].0 > s[i - 1].0, "activation epochs strictly increase");
            assert_eq!(s[i].1, [i as u8, 0, 0, 0], "mainnet fork versions are 0x0N000000");
        }
        assert_eq!(s[0], (0, [0; 4]));
        // the two forks whose epoch selects the branch depth / index of the finality and committee proofs
        assert_eq!(s[5].0, 364_032, "electra");
        assert_eq!(s[6].0, 411_392, "fulu");
        // gloas: version 0x07000000 (consensus-specs mainnet.yaml); PRE never reaches it, POST starts right after fulu
        assert_eq!(GLOAS_FORK_VERSION, [7, 0, 0, 0]);
        assert_eq!(GLOAS_EPOCH_PRE, u64::MAX);
        assert_eq!(MAINNET_GLOAS_EPOCH_POST, 411_393, "the epoch after fulu");
        assert!(MAINNET_GLOAS_EPOCH_POST > s[6].0 && MAINNET_GLOAS_EPOCH_POST < GLOAS_EPOCH_PRE);
    }

    fn merkle_path(leaves: &[[u8; 32]], mut index: u64) -> Vec<[u8; 32]> {
        let zeros = keccak_zeros();
        let mut path = Vec::with_capacity(KECCAK_TREE_DEPTH);
        let mut level: Vec<[u8; 32]> = leaves.to_vec();
        for i in 0..KECCAK_TREE_DEPTH {
            let sib = (index ^ 1) as usize;
            path.push(if sib < level.len() { level[sib] } else { zeros[i] });
            let mut next = Vec::new();
            let mut k = 0;
            while k * 2 < level.len() {
                let l = level[2 * k];
                let r = if 2 * k + 1 < level.len() { level[2 * k + 1] } else { zeros[i] };
                next.push(kn(&[&l, &r]));
                k += 1;
            }
            level = next;
            index >>= 1;
        }
        path
    }

    fn b32(tag: u8, what: &[u8]) -> [u8; 32] {
        kn(&[&[tag][..], what])
    }

    /// Builds a cross-out and its IMT insert witness against `acc` (which the caller then inserts into).
    fn make(tag: u8, units: u64, acc: &ImtAccumulator) -> GateCrossOutWitness {
        let dest_commitment = b32(tag, b"dest");
        let nullifier = b32(tag, b"nf");
        let asset_id = b32(tag, b"bridge-id");
        let cid = claim_id(DEST_CHAIN_BITCOIN, &dest_commitment, &nullifier, &asset_id);
        let leaf = eth_crossout_leaf(&EthCrossOut { claim_id: cid, dest_chain: DEST_CHAIN_BITCOIN, dest_commitment, asset_id, units });
        let leaves: Vec<[u8; 32]> = acc.links().iter().map(|(v, n)| imt_leaf(v, n)).collect();
        let (low_i, low_v, low_n) = acc.non_membership_low(&leaf).expect("low");
        let low_path = merkle_path(&leaves, low_i as u64);
        let mut interm = leaves.clone();
        interm[low_i] = imt_leaf(&low_v, &leaf);
        let new_path = merkle_path(&interm, leaves.len() as u64);
        GateCrossOutWitness {
            claim_id: cid, dest_chain: DEST_CHAIN_BITCOIN, dest_commitment, nullifier, asset_id, units,
            low_value: low_v, low_next: low_n, low_index: low_i as u64, low_path,
            new_index: leaves.len() as u64, new_path,
        }
    }

    fn slots_for(ws: &[GateCrossOutWitness], first_index: u64, onchain_count: u64) -> Vec<ProvenSlot> {
        let mut s = vec![ProvenSlot { key: crossout_count_key(), value: units_word(onchain_count) }];
        for (i, w) in ws.iter().enumerate() {
            s.push(ProvenSlot { key: crossout_at_key(first_index + i as u64), value: w.claim_id });
            s.push(ProvenSlot { key: crossout_commitment_key(&w.claim_id), value: w.dest_commitment });
            s.push(ProvenSlot { key: crossout_units_key(&w.claim_id), value: units_word(w.units) });
        }
        s
    }

    fn leaf_of(w: &GateCrossOutWitness) -> [u8; 32] {
        eth_crossout_leaf(&EthCrossOut { claim_id: w.claim_id, dest_chain: w.dest_chain, dest_commitment: w.dest_commitment, asset_id: w.asset_id, units: w.units })
    }

    /// Two cross-outs, folded in `crossOutAt` order, reproduce the stateful accumulator's root.
    fn two() -> (Vec<GateCrossOutWitness>, [u8; 32], ImtAccumulator) {
        let mut acc = ImtAccumulator::new();
        let a = make(1, 1_000, &acc);
        acc.insert(&leaf_of(&a));
        let b = make(2, 2_500, &acc);
        acc.insert(&leaf_of(&b));
        (vec![a, b], acc.root(), acc)
    }

    #[test]
    fn layout_constants_match_the_gate_and_keys_are_distinct() {
        // BridgeGate.t.sol pins: mappings at slots 0, 1, 2 and the plain counter at slot 3.
        assert_eq!((GATE_CROSSOUT_SLOT_INDEX, GATE_CROSSOUT_UNITS_SLOT_INDEX, GATE_CROSSOUT_AT_SLOT_INDEX, GATE_CROSSOUT_COUNT_SLOT_INDEX), (0, 1, 2, 3));
        let c = [7u8; 32];
        assert_ne!(crossout_commitment_key(&c), crossout_units_key(&c));
        assert_eq!(crossout_count_key(), { let mut k = [0u8; 32]; k[31] = 3; k });
        // Solidity mapping rule: keccak(key ‖ slot), the count is a plain slot.
        let mut slot1 = [0u8; 32];
        slot1[31] = 1;
        assert_eq!(crossout_units_key(&c), kn(&[&c, &slot1]));
        let mut idx = [0u8; 32];
        idx[31] = 5;
        let mut slot2 = [0u8; 32];
        slot2[31] = 2;
        assert_eq!(crossout_at_key(5), kn(&[&idx, &slot2]));
    }

    #[test]
    fn folds_every_crossout_and_matches_the_stateful_accumulator() {
        let (ws, root, _) = two();
        let slots = slots_for(&ws, 0, 2);
        let (got, count) = fold_gate_crossouts(&slots, &ImtAccumulator::new().root(), 0, &ws).expect("honest fold");
        assert_eq!(count, 2);
        assert_eq!(got, root);
    }

    #[test]
    fn resumes_from_a_prior_cycle() {
        let mut acc = ImtAccumulator::new();
        let a = make(1, 1_000, &acc);
        acc.insert(&leaf_of(&a));
        let prior_root = acc.root();
        let b = make(2, 2_500, &acc);
        acc.insert(&leaf_of(&b));
        let slots = slots_for(std::slice::from_ref(&b), 1, 2);
        let (got, count) = fold_gate_crossouts(&slots, &prior_root, 1, std::slice::from_ref(&b)).expect("resumed fold");
        assert_eq!((got, count), (acc.root(), 2));
    }

    #[test]
    fn units_are_proven_from_storage_not_trusted_from_the_witness() {
        let (mut ws, _, _) = two();
        let slots = slots_for(&ws, 0, 2);
        ws[0].units = 999_999; // the witness lies about the value; the proven units slot says 1_000
        assert!(fold_gate_crossouts(&slots, &ImtAccumulator::new().root(), 0, &ws).is_err(), "witness units != proven slot");
        // and the proven slot itself being wrong for the witness is refused the same way
        let (ws, _, _) = two();
        let mut slots = slots_for(&ws, 0, 2);
        let k = crossout_units_key(&ws[1].claim_id);
        slots.iter_mut().find(|s| s.key == k).unwrap().value = units_word(2_501);
        assert!(fold_gate_crossouts(&slots, &ImtAccumulator::new().root(), 0, &ws).is_err());
    }

    #[test]
    fn refuses_zero_units_missing_units_and_stray_slots() {
        let (ws, _, _) = two();
        let empty = ImtAccumulator::new().root();
        // zero units
        let mut z = ws.clone();
        z[0].units = 0;
        assert!(fold_gate_crossouts(&slots_for(&z, 0, 2), &empty, 0, &z).is_err(), "zero units");
        // a proven set that omits the units slot of one cross-out
        let mut s = slots_for(&ws, 0, 2);
        let k = crossout_units_key(&ws[0].claim_id);
        s.retain(|x| x.key != k);
        assert!(fold_gate_crossouts(&s, &empty, 0, &ws).is_err(), "units slot missing");
        // a stray extra proven slot
        let mut s = slots_for(&ws, 0, 2);
        s.push(ProvenSlot { key: [9u8; 32], value: [1u8; 32] });
        assert!(fold_gate_crossouts(&s, &empty, 0, &ws).is_err(), "stray slot");
        // no freshness anchor
        let mut s = slots_for(&ws, 0, 2);
        s.retain(|x| x.key != crossout_count_key());
        assert!(fold_gate_crossouts(&s, &empty, 0, &ws).is_err(), "count slot missing");
    }

    #[test]
    fn completeness_and_log_order_are_enforced() {
        let (ws, _, _) = two();
        let empty = ImtAccumulator::new().root();
        // the chain says 3 cross-outs exist but only 2 were folded: a censored mint
        assert!(fold_gate_crossouts(&slots_for(&ws, 0, 3), &empty, 0, &ws).is_err(), "incomplete vs onchain count");
        // folded out of crossOutAt order
        let rev = vec![ws[1].clone(), ws[0].clone()];
        assert!(fold_gate_crossouts(&slots_for(&ws, 0, 2), &empty, 0, &rev).is_err(), "log order");
        // a duplicate witness
        let dup = vec![ws[0].clone(), ws[0].clone()];
        assert!(fold_gate_crossouts(&slots_for(&dup, 0, 2), &empty, 0, &dup).is_err(), "duplicate claimId");
    }

    #[test]
    fn claim_id_destination_and_commitment_are_bound() {
        let (ws, _, _) = two();
        let empty = ImtAccumulator::new().root();
        // a forged nullifier no longer rebuilds the claimId
        let mut w = ws.clone();
        w[0].nullifier = [0xEE; 32];
        assert!(fold_gate_crossouts(&slots_for(&w, 0, 2), &empty, 0, &w).is_err(), "claimId binding");
        // a non-Bitcoin destination
        let mut w = ws.clone();
        w[0].dest_chain = 2;
        assert!(fold_gate_crossouts(&slots_for(&w, 0, 2), &empty, 0, &w).is_err(), "dest chain");
        // a witnessed commitment that is not what the slot holds
        let mut s = slots_for(&ws, 0, 2);
        let k = crossout_commitment_key(&ws[0].claim_id);
        s.iter_mut().find(|x| x.key == k).unwrap().value = [3u8; 32];
        assert!(fold_gate_crossouts(&s, &empty, 0, &ws).is_err(), "commitment slot");
        // an unset (zero) commitment
        let mut s = slots_for(&ws, 0, 2);
        s.iter_mut().find(|x| x.key == k).unwrap().value = [0u8; 32];
        let mut w = ws.clone();
        w[0].dest_commitment = [0u8; 32];
        assert!(fold_gate_crossouts(&s, &empty, 0, &w).is_err(), "zero commitment");
    }

    /// The insert slot was a prover-supplied witness field that only had to be empty. A slot other
    /// than the next one folded fine and committed a root nobody else can rebuild.
    #[test]
    fn a_witness_cannot_choose_the_insert_slot() {
        let (ws, _root, acc) = two();
        let mut w = ws[0].clone();
        // the same insert, put in the slot after the next one: its path is valid against the intermediate tree
        let leaves: Vec<[u8; 32]> = ImtAccumulator::new().links().iter().map(|(v, n)| imt_leaf(v, n)).collect();
        let leaf = eth_crossout_leaf(&EthCrossOut {
            claim_id: w.claim_id, dest_chain: w.dest_chain, dest_commitment: w.dest_commitment,
            asset_id: w.asset_id, units: w.units,
        });
        let (low_i, low_v, _low_n) = ImtAccumulator::new().non_membership_low(&leaf).expect("low");
        let mut interm = leaves.clone();
        interm[low_i] = imt_leaf(&low_v, &leaf);
        interm.push([0u8; 32]); // slot 1 stays empty, the leaf would go to slot 2
        w.new_index = leaves.len() as u64 + 1;
        w.new_path = merkle_path(&interm, w.new_index);
        let _ = acc;
        let slots = slots_for(&[w.clone()], 0, 1);
        let acc0 = ImtAccumulator::new();
        let r = fold_gate_crossouts(&slots, &acc0.root(), 0, &[w]);
        assert_eq!(r.err(), Some("gate crossout fold: the insert slot is not the next free leaf"));
    }

    #[test]
    fn a_bad_imt_witness_is_refused_and_the_digest_binds_everything() {
        let (mut ws, _, _) = two();
        let empty = ImtAccumulator::new().root();
        ws[1].low_index += 1;
        assert!(fold_gate_crossouts(&slots_for(&ws, 0, 2), &empty, 0, &ws).is_err(), "bad imt witness");
        let g = [0x11u8; 20];
        let r = [0x22u8; 32];
        let d = gate_eth_refl_digest(&g, &r, 2);
        assert_eq!(d, gate_eth_refl_digest(&g, &r, 2));
        assert_ne!(d, gate_eth_refl_digest(&[0x12u8; 20], &r, 2), "gate bound");
        assert_ne!(d, gate_eth_refl_digest(&g, &[0x23u8; 32], 2), "set root bound");
        assert_ne!(d, gate_eth_refl_digest(&g, &r, 3), "count bound");
    }
}
