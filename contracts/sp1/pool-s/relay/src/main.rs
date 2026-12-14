//! Pool S relay guest: the Bitcoin-side reflection `BridgeGate.attestReflection` consumes.
//!
//! Forked from the v1 reflection prover and cut down to what the gate's Bitcoin lane does:
//!   * FULL SCAN. Every tx of every block is walked, the provided txs must re-hash to the header's merkle root, and
//!     every vin is resolved against the live UTXO set, so no spend of a tracked note can be omitted;
//!   * `0x6F` cross-out mint (an Ethereum cross-out becomes a Bitcoin note), folded only if the cross-out is a member of
//!     the gate eth-reflection's set, which this guest recursively verifies on EVERY cycle;
//!   * `0x39` bound transfer between Bitcoin holders (kernel + BP+ range re-verified before any output is onboarded);
//!   * `0x2B` reflected burn, the way back: records burnId -> destCommitment, which the gate's mint proves membership of.
//! Every other Bitcoin op type is unrecognised: a tx of such a type that spends a tracked note still retires it through
//! the vin scan (fail-closed), and it onboards nothing. See `cxfer_core::gate_scan` for the state and the folds, which are
//! natively tested (differentially against the v1 folds); this file is only the SP1 wiring around them.
//!
//! WITNESS STREAM (the host/assembler must emit exactly this order; it is the v1 reflection stream minus every v1 lane):
//!   u64 gate_chain_id, [u8;20] gate_address        -> chainBinding = keccak(be32(chainid) || gate), derived not witnessed
//!   resume state: r32 pool_root, u64 note_count, r32 spent_root, u64 spent_count, u32 n_live then n_live x
//!                 (r32 key, r32 commitment_hash, r32 asset, r32 auth_key, u8 bound), r32 burn_root, u64 burn_count,
//!                 u64 height, r32 eth_refl_digest, r32 eth_sync_committee, r32 consumed_crossout_root,
//!                 u64 consumed_crossout_count
//!   Vec<u8> eth_pv (9 ABI words; the inner proof comes via SP1Stdin::write_proof)
//!   u64 anchor_height, u32 num_headers, num_headers x Vec<u8> header
//!   per block: u32 n_tx, n_tx x Vec<u8> tx; then per tx in order:
//!     per live vin (vin order): r32 cx, r32 cy (the opening, bound to the stored commitment by scan_tx_spends)
//!     per detected spend: spent-set insert witness [r32 low_value, r32 low_next, u64 low_index, path, new_path]
//!       (low_value == nu flags an already-spent nu: low_next/index/path then prove membership)
//!     0x2B reflected burn (exactly one live spend whose nu == the envelope nu, asset matching): burn insert witness
//!       [r32 low_key, r32 low_next, r32 low_value, u64 low_index, path, new_path]
//!     0x39 that conserves: one note-append path per output
//!     0x6F: u32 is_member, r32 m_next, r32 m_low_value, u64 m_index, path m_path, path note_path, then the
//!       consumed-claim insert witness [r32 low_value, r32 low_next, u64 low_index, path, new_path]
//! (a `path` is 32 x r32).
#![no_main]
sp1_zkvm::entrypoint!(main);

use alloy_sol_types::sol;
use alloy_sol_types::SolType;
use cxfer_core::gate_scan::{admit_gate_eth_proof, gate_chain_binding, GateScan};
use cxfer_core::{
    bitcoin, bridge_burn_id, btc_note_leaf, btc_note_leaf_bound, from_affine_xy, scan_tx_spends, utxo_membership,
    verify_cxfer_conservation, LiveUtxoSet, Point, BURN_SOURCE_REFLECTED,
};
use sp1_zkvm::io;

sol! {
    /// Byte-identical to `BridgeGate.ReflectionPV`: 9 static ABI words, decoded by `abi.decode(pv, (ReflectionPV))`.
    struct ReflectionPV {
        bytes32 chainBinding;     // keccak(chainid, gate), derived from the witnessed deployment
        bytes32 priorDigest;      // the GateScan digest this cycle resumes from
        bytes32 newDigest;        // the GateScan digest after the batch
        bytes32 bitcoinPrevHash;  // headers[0]'s prev field: the anchor this batch resumes from
        bytes32 bitcoinTipHash;   // double-SHA256 of the last header
        uint64  bitcoinHeight;    // confirmed Bitcoin height the batch advanced to
        bytes32 bitcoinPoolRoot;  // note-tree root after the batch
        bytes32 bitcoinBurnRoot;  // bridge-burn set root after the batch
        uint64  crossOutCount;    // the gate eth proof's crossOutCount (the gate requires it == its live count)
    }
}

/// The recursion vkey of `pool-s/eth-reflection` (the Poseidon digest `verify_sp1_proof` checks, i.e. `vk.hash_u32()`,
/// NOT the on-chain bytes32). It is ALL ZERO until that guest has been built and its vkey computed: with zero, the
/// assert below fails every proof, so an unpinned build can never attest (fail-closed). Rebuilding the eth guest
/// rotates it; keep the two in lockstep.
const ETH_REFLECTION_VKEY: [u32; 8] = [0, 0, 0, 0, 0, 0, 0, 0];

/// Genesis sync-committee root the FIRST cycle's eth proof must chain from (mainnet, period 1859 boundary, slot
/// 15,228,928: the v1 pin, in lockstep with the eth guest's `ETH_GENESIS_VALIDATORS_ROOT`). It anchors only the first
/// cycle; later cycles chain from the committee the previous one ended on. RE-PIN AT DEPLOY: the older the anchor, the
/// more light-client updates the first proof needs, and beacon nodes only retain a bounded window of them.
const ETH_GENESIS_SYNC_COMMITTEE: [u8; 32] = [
    0xba, 0xdc, 0x9e, 0x8e, 0xdd, 0xe5, 0x25, 0xd5, 0x8e, 0xa8, 0xdf, 0x0f, 0x25, 0x8d, 0xa9, 0x76, 0x8b, 0xe4, 0xf2, 0xd6, 0x8a, 0xdd,
    0x89, 0xd8, 0xc5, 0x5b, 0x03, 0xc2, 0x17, 0xc4, 0xf5, 0xec,
];

fn r_n<const N: usize>() -> [u8; N] {
    let v: Vec<u8> = io::read();
    v.try_into().expect("witness field length")
}
fn r32() -> [u8; 32] {
    r_n::<32>()
}
fn r_path() -> Vec<[u8; 32]> {
    (0..32).map(|_| r32()).collect()
}

/// One spent-set (or consumed-claim) IMT insert witness: low leaf value + next + index, its path, the new leaf's path.
fn read_spent_insert() -> ([u8; 32], [u8; 32], u64, Vec<[u8; 32]>, Vec<[u8; 32]>) {
    let low_value = r32();
    let low_next = r32();
    let low_index: u64 = io::read();
    let low_path = r_path();
    let new_path = r_path();
    (low_value, low_next, low_index, low_path, new_path)
}

/// One bridge-burn set insert witness.
fn read_burn_insert() -> ([u8; 32], [u8; 32], [u8; 32], u64, Vec<[u8; 32]>, Vec<[u8; 32]>) {
    let low_key = r32();
    let low_next = r32();
    let low_value = r32();
    let low_index: u64 = io::read();
    let low_path = r_path();
    let new_path = r_path();
    (low_key, low_next, low_value, low_index, low_path, new_path)
}

/// Resume state. The digest re-derivation pins every field (the live set included), and the contract chains it, so a
/// wrong handoff fails the `priorDigest == knownReflectionDigest` check; `from_sorted_tagged` rejects an unsorted or
/// duplicated live set.
fn read_prior_state() -> GateScan {
    let pool_root = r32();
    let note_count: u64 = io::read();
    let spent_root = r32();
    let spent_count: u64 = io::read();
    let n_live: u32 = io::read();
    let live_quints: Vec<([u8; 32], [u8; 32], [u8; 32], [u8; 32], u8)> =
        (0..n_live).map(|_| (r32(), r32(), r32(), r32(), io::read::<u8>())).collect();
    let live = LiveUtxoSet::from_sorted_tagged(live_quints).expect("handed live UTXO set not sorted/unique");
    let burn_root = r32();
    let burn_count: u64 = io::read();
    let height: u64 = io::read();
    let eth_refl_digest = r32();
    let eth_sync_committee = r32();
    let consumed_crossout_root = r32();
    let consumed_crossout_count: u64 = io::read();
    GateScan {
        pool_root,
        note_count,
        spent_root,
        spent_count,
        live,
        burn_root,
        burn_count,
        height,
        eth_refl_digest,
        eth_sync_committee,
        consumed_crossout_root,
        consumed_crossout_count,
    }
}

pub fn main() {
    // DEPLOYMENT BINDING, derived (not read): the gate's CHAIN_BINDING is keccak(chainid, address(this)); the gate
    // compares the committed value to it, so by preimage resistance the witnessed (chain, gate) are the real ones,
    // and the eth proof's gate address is tied to the same deployment below.
    let gate_chain_id: u64 = io::read();
    let gate_address: [u8; 20] = r_n::<20>();
    let chain_binding = gate_chain_binding(gate_chain_id, &gate_address);

    let mut state = read_prior_state();
    let prior_digest = state.digest();

    // ── The gate's Ethereum-side proof, EVERY cycle. The gate requires crossOutCount == its live count on every
    // attest, so a stale cross-out set can never fold a 0x6F; there is no forward-only mode. `verify_sp1_proof` binds
    // these bytes to the eth-reflection program (the inner proof is supplied via SP1Stdin::write_proof).
    assert!(
        ETH_REFLECTION_VKEY != [0u32; 8],
        "pool-s relay: ETH_REFLECTION_VKEY is unpinned (build the eth-reflection guest, set its recursion vkey, rebuild)"
    );
    let eth_pv: Vec<u8> = io::read();
    sp1_lib::verify::verify_sp1_proof(&ETH_REFLECTION_VKEY, &bitcoin::sha256_once(&eth_pv));
    let eth = admit_gate_eth_proof(&mut state, &eth_pv, &ETH_GENESIS_SYNC_COMMITTEE, &gate_address)
        .expect("gate eth public values");

    // ── Header chain: non-empty, links + valid PoW; the guest EXPOSES its anchor (headers[0]'s prev) and tip so the
    // contract pins them to the canonical relay, forcing the whole batch to be canonical Bitcoin.
    let anchor_height: u64 = io::read();
    let num_headers: u32 = io::read();
    let headers: Vec<Vec<u8>> = (0..num_headers).map(|_| io::read()).collect();
    assert!(num_headers > 0, "reflection batch needs >=1 header to anchor");
    let refs: Vec<&[u8]> = headers.iter().map(|h| h.as_slice()).collect();
    let tip_hash = bitcoin::verify_header_chain(&refs).expect("invalid Bitcoin header chain");
    let prev_hash: [u8; 32] = headers[0][4..36].try_into().expect("header prev field");
    // Strict append-only: the first scanned block is exactly the one after the last reflected block. Without this a
    // prover could witness an inflated anchor height (ratcheting the contract's lastRelayHeight to brick honest proofs)
    // or a deflated one (re-folding blocks at or under the prior tip).
    assert_eq!(anchor_height, state.height + 1, "reflection must append exactly (anchor_height == prior reflected height + 1)");

    // ── FULL SCAN: every tx of every block, in order.
    for block_index in 0..(num_headers as usize) {
        let merkle_root = bitcoin::extract_merkle_root(&headers[block_index]);
        let n_tx: u32 = io::read();
        let txs: Vec<Vec<u8>> = (0..n_tx).map(|_| io::read()).collect();
        // Completeness: the provided txs ARE the whole block (their txid merkle root equals the header's), so no tx,
        // hence no spend of a tracked note, can be silently omitted.
        let txids: Vec<[u8; 32]> =
            txs.iter().map(|t| bitcoin::compute_txid(t)).collect::<Option<_>>().expect("malformed tx in block");
        assert_eq!(
            bitcoin::compute_merkle_root_checked(&txids),
            Some(merkle_root),
            "provided txs are not the complete block" // checked: a duplicate-tail alias fails here
        );
        // Block-body shape: tx[0] is a real coinbase and no later tx is one (closes the 64-byte merkle merge, where a
        // fake one-tx block hides a spend).
        assert!(n_tx > 0, "empty block");
        assert!(bitcoin::is_coinbase(&txs[0]), "block tx[0] is not a coinbase");
        for t in txs.iter().skip(1) {
            assert!(!bitcoin::is_coinbase(t), "non-first coinbase in block");
        }
        // BIP141 witness commitment: Tacit envelopes live in the Taproot WITNESS, which the txid merkle root does not
        // commit. A present commitment that does not match is tampering (hard reject); envelope extraction below is
        // gated on a verified commitment.
        let tx_refs: Vec<&[u8]> = txs.iter().map(|t| t.as_slice()).collect();
        let witness_committed = match bitcoin::verify_witness_commitment(&tx_refs) {
            Some(true) => true,
            Some(false) => panic!("block witness commitment mismatch (tampered witnesses)"),
            None => false, // non-segwit block: no commitment, hence no witness envelopes to fold
        };
        let height = anchor_height + block_index as u64;
        assert!(height >= state.height, "reflection height must not decrease");
        state.height = height;

        for (ti, tx) in txs.iter().enumerate() {
            let txid = txids[ti];

            // Vin scan: every input that hits a live note is a spend that MUST be folded. The opening (Cx, Cy) of each is
            // read in vin order and bound to the outpoint's stored commitment inside scan_tx_spends.
            let spends = scan_tx_spends(tx, &mut state.live, &chain_binding, || (r32(), r32())).expect("vin scan / opening bind");

            // The Taproot envelope, consensus-bound only when the witness commitment verified. The coinbase is NEVER an
            // envelope source: its wtxid is fixed to zero, so its witness is the one the commitment does not bind.
            let env = if witness_committed && ti != 0 { bitcoin::extract_taproot_envelope(tx) } else { None };
            let burn = env.as_ref().and_then(|e| bitcoin::parse_burn_envelope(e));
            let cxfer_bound = env.as_ref().and_then(|e| bitcoin::parse_cxfer_bound_envelope(e));

            // Fold each detected spend's nu into the spent set. Two distinct live UTXOs can share a nu (same asset,
            // commitment and key at different outpoints), and spending both must not double-insert (a straddling insert
            // witness does not exist for a present nu, so a naive insert would panic and brick reflection). An
            // already-spent nu arrives with low_value == nu, a membership-GATED no-op: a fresh nu has no such membership,
            // so a prover cannot drop a genuine first spend.
            for s in &spends {
                let (sv, sn, si, sp, snew) = read_spent_insert();
                if sv == s.nu {
                    assert!(
                        cxfer_core::imt_membership(&state.spent_root, &s.nu, &sn, si, &sp),
                        "spent-set fold: claimed-duplicate nu is not a member of spent_root"
                    );
                } else {
                    state.fold_spent(&s.nu, &sv, &sn, si, &sp, &snew).expect("spent-set fold");
                }
            }

            // 0x2B REFLECTED BURN: the burned note is a live tracked note (this reflection saw it created), already
            // nullified above. burnId binds the exact spent outpoint and the note's FULL authenticated leaf plus the
            // envelope's target binding. Only the one-live-spend-with-matching-nu shape is a bridge-out; any other shape
            // spends live notes without being one (already retired above) and folds no burn. A declared-asset mismatch is
            // a hostile-but-canonical tx and must be SKIPPED, never aborted: `b_asset` is attacker-controlled.
            if let Some((b_asset, env_nu, env_dest, env_target)) = &burn {
                if spends.len() == 1 && &spends[0].nu == env_nu {
                    let s = &spends[0];
                    if &s.asset == b_asset {
                        // The note's leaf over ITS OWN domain: 0 = the unbound cross-out mint, 1 = a bound (0x39) note.
                        // Any other tag cannot be reconstructed by the gate's mint, so it must not be folded.
                        let src_leaf = match s.bound {
                            1 => btc_note_leaf_bound(&s.asset, &s.cx, &s.cy, &s.auth_key, &chain_binding),
                            0 => btc_note_leaf(&s.asset, &s.cx, &s.cy, &s.auth_key),
                            _ => panic!("fold_burn: unknown live-set generation domain — mint cannot reconstruct"),
                        };
                        let burn_id = bridge_burn_id(BURN_SOURCE_REFLECTED, &s.prev_txid, s.prev_vout, &src_leaf, env_target);
                        // burnId embeds the spent outpoint, which Bitcoin spends once, so distinct burns never collide.
                        // A duplicate is a membership-GATED no-op, like the spent set.
                        let (bk, bn, bv, bi, bp, bnew) = read_burn_insert();
                        if bk == burn_id {
                            assert!(
                                utxo_membership(&state.burn_root, &burn_id, &bn, &bv, bi, &bp),
                                "burn-set fold: claimed-duplicate burnId is not a member of burn_root"
                            );
                        } else {
                            state.fold_burn(&burn_id, env_dest, &bk, &bn, &bv, bi, &bp, &bnew).expect("burn-set fold");
                        }
                    }
                }
            }

            // 0x39 BOUND TRANSFER: its outputs are new bound notes, but only if it conserves value and preserves the
            // asset, the envelope's target binding is THIS deployment, the vouts are canonical, and every note-spend
            // input commits to all outputs. A failing tx onboards nothing (its spends are already nullified) and reads
            // no output witnesses, so the assembler gates on the SAME predicate.
            if let Some((target, asset, kernel_sig, commitments, range_proof)) = &cxfer_bound {
                let in_outpoints: Vec<([u8; 32], u32)> = spends.iter().map(|s| (s.prev_txid, s.prev_vout)).collect();
                let in_points: Vec<Point> =
                    spends.iter().map(|s| from_affine_xy(&s.cx, &s.cy).expect("input commitment xy")).collect();
                let in_assets: Vec<[u8; 32]> = spends.iter().map(|s| s.asset).collect();
                let asset_preserving = in_assets.iter().all(|a| a == asset);
                let target_ok = target == &chain_binding;
                let canon_vouts: Option<Vec<u32>> =
                    (0..commitments.len()).map(|i| cxfer_core::canonical_output_vout(0x39, i, commitments.len())).collect();
                let dest_bound = bitcoin::note_spends_bind_outputs(tx, &in_outpoints);
                if !spends.is_empty()
                    && asset_preserving
                    && target_ok
                    && canon_vouts.is_some()
                    && dest_bound
                    && verify_cxfer_conservation(asset, &in_outpoints, &in_points, commitments, range_proof, kernel_sig)
                {
                    let vouts = canon_vouts.expect("canon_vouts is_some checked");
                    let paths: Vec<Vec<[u8; 32]>> = (0..commitments.len()).map(|_| r_path()).collect();
                    let output_auths: Vec<[u8; 32]> =
                        vouts.iter().map(|v| bitcoin::output_p2tr_xonly(tx, *v as usize).unwrap_or([0u8; 32])).collect();
                    state
                        .fold_cxfer_bound(
                            asset, &chain_binding, &in_outpoints, &in_points, &in_assets, &txid, commitments, &paths, &vouts,
                            &output_auths, range_proof, kernel_sig,
                        )
                        .expect("cxfer-bound fold");
                }
            }

            // 0x6F CROSS-OUT MINT: fold the minted note ONLY if it is a member of the gate eth-reflection's cross-out set
            // (proven on finalized Ethereum above). Witnesses are read for EVERY 0x6F tx (a bogus set for a non-member)
            // so the stream stays in sync; a non-member folds nothing (skip-not-panic), a lying presence claim aborts.
            if let Some((co_asset, claim_id, cx, cy, _owner, units)) =
                env.as_ref().and_then(|e| bitcoin::parse_crossout_mint_envelope(e))
            {
                let is_member: u32 = io::read();
                let m_next = r32();
                let m_low_value = r32();
                let m_index: u64 = io::read();
                let m_path = r_path();
                let note_path = r_path();
                let (clv, cln, cli, clp, cnp) = read_spent_insert();
                // vout 0 is the mint's single confidential output; its x-only Taproot key is the destination authority the
                // burner named, committed into the destination leaf (a non-P2TR vout 0 yields no authority and folds nothing).
                let dest_auth_key = bitcoin::output_p2tr_xonly(tx, 0).unwrap_or([0u8; 32]);
                let _ = state.fold_crossout(
                    &co_asset, &claim_id, &cx, &cy, units, is_member != 0, &m_next, &m_low_value, m_index, &m_path,
                    &eth.crossout_set_root, &txid, 0, &dest_auth_key, &note_path, &clv, &cln, cli, &clp, &cnp,
                );
            }
        }
    }

    let pv = ReflectionPV {
        chainBinding: chain_binding.into(),
        priorDigest: prior_digest.into(),
        newDigest: state.digest().into(),
        bitcoinPrevHash: prev_hash.into(),
        bitcoinTipHash: tip_hash.into(),
        bitcoinHeight: state.height,
        bitcoinPoolRoot: state.pool_root.into(),
        bitcoinBurnRoot: state.burn_root.into(),
        crossOutCount: eth.crossout_count,
    };
    io::commit_slice(&ReflectionPV::abi_encode(&pv));
}
