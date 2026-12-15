//! Pool S relay: the Bitcoin-side reflection `BridgeGate.attestReflection` consumes, written ONCE, generically over
//! [`GuestIo`]. The real guest (`pool-s/relay`) runs [`run_relay`] with an SP1-backed reader; the native tests and the
//! assembler's parity check run the SAME function with a [`crate::gate_stream::StreamReader`], so the stream the host
//! writes is, by construction, read by the guest the way the tests read it. See `pool-s/relay/src/main.rs` for the
//! witness stream's documented order; this function is the authority for it.
//!
//! Panics abort the proof (a guest that cannot honestly fold must not produce a proof); `expect`/`assert` are the intended
//! failure mode, exactly as in the v1 guests.

use crate::gate_scan::{admit_gate_eth_proof, gate_chain_binding, GateScan};
use crate::gate_stream::{read_each, GuestIo};
use crate::{
    bitcoin, bridge_burn_id, btc_note_leaf, btc_note_leaf_bound, from_affine_xy, scan_tx_spends, utxo_membership,
    verify_cxfer_conservation, LiveUtxoSet, Point, BURN_SOURCE_REFLECTED,
};

/// `BridgeGate.ReflectionPV`, 10 static ABI words (no offset: a static struct encodes as its words). The tenth, appended
/// last so the first nine keep their positions, is the Ethereum `finalizedSlot` this cycle's attested eth proof carried
/// (a u64, big-endian in the low 8 bytes): the gate bounds it against `block.timestamp`.
pub fn encode_reflection_pv(
    chain_binding: &[u8; 32],
    prior_digest: &[u8; 32],
    new_digest: &[u8; 32],
    bitcoin_prev_hash: &[u8; 32],
    bitcoin_tip_hash: &[u8; 32],
    bitcoin_height: u64,
    bitcoin_pool_root: &[u8; 32],
    bitcoin_burn_root: &[u8; 32],
    cross_out_count: u64,
    eth_finalized_slot: u64,
) -> Vec<u8> {
    fn word_u64(v: u64) -> [u8; 32] {
        let mut w = [0u8; 32];
        w[24..].copy_from_slice(&v.to_be_bytes());
        w
    }
    let mut out = Vec::with_capacity(10 * 32);
    out.extend_from_slice(chain_binding);
    out.extend_from_slice(prior_digest);
    out.extend_from_slice(new_digest);
    out.extend_from_slice(bitcoin_prev_hash);
    out.extend_from_slice(bitcoin_tip_hash);
    out.extend_from_slice(&word_u64(bitcoin_height));
    out.extend_from_slice(bitcoin_pool_root);
    out.extend_from_slice(bitcoin_burn_root);
    out.extend_from_slice(&word_u64(cross_out_count));
    out.extend_from_slice(&word_u64(eth_finalized_slot));
    out
}

/// The spend authority (x-only P2TR key) of every output a 0x39 declares, at the canonical `vouts`; `None` when any of them
/// cannot carry one: no such output, not a P2TR program, or an all-zero key. A note homed at such an output would have no
/// owner, and (a keyless output being free to create) would only bloat the live set, so a transfer with one onboards
/// NOTHING. The relay guest and the host assembler both decide with this, so they cannot disagree about it.
pub fn bound_output_auths(tx: &[u8], vouts: &[u32]) -> Option<Vec<[u8; 32]>> {
    vouts.iter().map(|v| bitcoin::output_p2tr_xonly(tx, *v as usize).filter(|k| *k != [0u8; 32])).collect()
}

/// Whether a 0x2B burn envelope speaks for the note `spend` burns. The envelope is read from input 0 only, and Bitcoin
/// lets ANY input's owner put whatever they like there (and a tapscript can carry arbitrary opcodes after its last
/// push), so neither the input that carries it nor the key its tapscript names says anything about who owns the note.
/// Authority comes from one thing: the BIP-340 signature inside the envelope, by the note's own non-zero spend-authority
/// key, over `burn_auth_message` (the envelope body, the deployment's chain binding and the burned outpoint). `body` is the
/// envelope's first `BURN_BODY_LEN` bytes. Anything else (a co-signer, an observer planting an envelope that names
/// someone else's note, a replay of a signed envelope on another outpoint, chain or destination) is not that note's burn;
/// the spend still retires the note, and no burn is recorded. The relay guest and the host assembler decide with this
/// one function.
pub fn burn_envelope_authorized(spend: &crate::DetectedSpend, chain_binding: &[u8; 32], body: &[u8], sig: &[u8; 64]) -> bool {
    if spend.auth_key == [0u8; 32] || body.len() != bitcoin::BURN_BODY_LEN {
        return false;
    }
    let msg = crate::burn_auth_message(chain_binding, body, &spend.prev_txid, spend.prev_vout);
    crate::bip340_verify(sig, &msg, &spend.auth_key)
}

/// Whether a 0x39 bound transfer speaks for every note it spends: one BIP-340 signature per spent note, in vin order, by
/// that note's own non-zero spend-authority key over `bound_auth_message` (the envelope body, the deployment's chain
/// binding, every spent outpoint and the keys the new notes are homed to). The envelope is read from input 0 and Bitcoin
/// lets another input's owner author it, so nothing but these signatures says the notes' owners meant this transfer. A
/// transfer that fails is a hostile-but-canonical tx like any other failed 0x39: its spends are already nullified and
/// nothing is onboarded. The relay guest and the host assembler decide with this one function.
pub fn bound_transfer_authorized(
    spends: &[crate::DetectedSpend],
    chain_binding: &[u8; 32],
    body: &[u8],
    sigs: &[[u8; 64]],
    output_auths: &[[u8; 32]],
) -> bool {
    if spends.is_empty() || sigs.len() != spends.len() || spends.len() > 255 || output_auths.len() > 255 {
        return false;
    }
    let outpoints: Vec<([u8; 32], u32)> = spends.iter().map(|s| (s.prev_txid, s.prev_vout)).collect();
    let msg = crate::bound_auth_message(chain_binding, body, &outpoints, output_auths);
    spends.iter().zip(sigs).all(|(s, sig)| s.auth_key != [0u8; 32] && crate::bip340_verify(sig, &msg, &s.auth_key))
}

/// One spent-set (or consumed-claim) IMT insert witness: low leaf value + next + index, its path, the new leaf's path.
fn read_spent_insert<I: GuestIo>(io: &mut I) -> ([u8; 32], [u8; 32], u64, Vec<[u8; 32]>, Vec<[u8; 32]>) {
    let low_value = io.r32();
    let low_next = io.r32();
    let low_index = io.u64();
    let low_path = io.path();
    let new_path = io.path();
    (low_value, low_next, low_index, low_path, new_path)
}

/// One bridge-burn set insert witness.
fn read_burn_insert<I: GuestIo>(io: &mut I) -> ([u8; 32], [u8; 32], [u8; 32], u64, Vec<[u8; 32]>, Vec<[u8; 32]>) {
    let low_key = io.r32();
    let low_next = io.r32();
    let low_value = io.r32();
    let low_index = io.u64();
    let low_path = io.path();
    let new_path = io.path();
    (low_key, low_next, low_value, low_index, low_path, new_path)
}

/// Resume state. The digest re-derivation pins every field (the live set included), and the contract chains it, so a
/// wrong handoff fails the `priorDigest == knownReflectionDigest` check; `from_sorted_tagged` rejects an unsorted or
/// duplicated live set.
pub fn read_prior_state<I: GuestIo>(io: &mut I) -> GateScan {
    let pool_root = io.r32();
    let note_count = io.u64();
    let spent_root = io.r32();
    let spent_count = io.u64();
    let n_live = io.u32();
    let live_quints: Vec<([u8; 32], [u8; 32], [u8; 32], [u8; 32], u8)> = read_each(n_live, || {
        let (a, b, c, d) = (io.r32(), io.r32(), io.r32(), io.r32());
        (a, b, c, d, io.u8())
    });
    let live = LiveUtxoSet::from_sorted_tagged(live_quints).expect("handed live UTXO set not sorted/unique");
    let burn_root = io.r32();
    let burn_count = io.u64();
    let height = io.u64();
    let eth_refl_digest = io.r32();
    let eth_sync_committee = io.r32();
    let consumed_crossout_root = io.r32();
    let consumed_crossout_count = io.u64();
    let eth_finalized_slot = io.u64();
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
        eth_finalized_slot,
    }
}

/// The whole relay cycle. Returns the committed `ReflectionPV` bytes. `eth_genesis_committee` is the pinned sync-committee
/// root the FIRST cycle's eth proof must chain from (the guest's `ETH_GENESIS_SYNC_COMMITTEE`).
pub fn run_relay<I: GuestIo>(io: &mut I, eth_genesis_committee: &[u8; 32]) -> Vec<u8> {
    // DEPLOYMENT BINDING, derived (not read): the gate's CHAIN_BINDING is keccak(chainid, address(this)); the gate
    // compares the committed value to it, so by preimage resistance the witnessed (chain, gate) are the real ones,
    // and the eth proof's gate address is tied to the same deployment below.
    let gate_chain_id = io.u64();
    let gate_address: [u8; 20] = io.fixed::<20>();
    let chain_binding = gate_chain_binding(gate_chain_id, &gate_address);

    let mut state = read_prior_state(io);
    let prior_digest = state.digest();

    // ── The gate's Ethereum-side proof, EVERY cycle. The gate accepts a PREFIX: crossOutCount may be below its
    // live count (the cross-outs recorded as of the attested Ethereum slot), never above it. A set that lags only means a
    // 0x6F for a newer cross-out folds nothing until a later cycle covers it; there is no forward-only mode.
    let eth_pv: Vec<u8> = io.bytes();
    io.verify_eth_proof(&eth_pv);
    let eth = admit_gate_eth_proof(&mut state, &eth_pv, eth_genesis_committee, &gate_address).expect("gate eth public values");

    // ── Header chain: non-empty, links + valid PoW; the guest EXPOSES its anchor (headers[0]'s prev) and tip so the
    // contract pins them to the canonical relay, forcing the whole batch to be canonical Bitcoin.
    let anchor_height = io.u64();
    let num_headers = io.u32();
    let headers: Vec<Vec<u8>> = read_each(num_headers, || io.bytes());
    assert!(num_headers > 0, "reflection batch needs >=1 header to anchor");
    let refs: Vec<&[u8]> = headers.iter().map(|h| h.as_slice()).collect();
    let tip_hash = bitcoin::verify_header_chain(&refs).expect("invalid Bitcoin header chain");
    let prev_hash: [u8; 32] = headers[0][4..36].try_into().expect("header prev field");
    // Strict append-only: the first scanned block is exactly the one after the last reflected block.
    assert_eq!(anchor_height, state.height + 1, "reflection must append exactly (anchor_height == prior reflected height + 1)");

    // ── FULL SCAN: every tx of every block, in order.
    for block_index in 0..(num_headers as usize) {
        let merkle_root = bitcoin::extract_merkle_root(&headers[block_index]);
        let n_tx = io.u32();
        let txs: Vec<Vec<u8>> = read_each(n_tx, || io.bytes());
        // Completeness: the provided txs ARE the whole block (their txid merkle root equals the header's), so no tx,
        // hence no spend of a tracked note, can be silently omitted.
        let txids: Vec<[u8; 32]> =
            txs.iter().map(|t| bitcoin::compute_txid(t)).collect::<Option<_>>().expect("malformed tx in block");
        assert_eq!(
            bitcoin::compute_merkle_root_checked(&txids),
            Some(merkle_root),
            "provided txs are not the complete block" // checked: a duplicate-tail alias fails here
        );
        // Block-body shape: tx[0] is a real coinbase and no later tx is one.
        assert!(n_tx > 0, "empty block");
        assert!(bitcoin::is_coinbase(&txs[0]), "block tx[0] is not a coinbase");
        for t in txs.iter().skip(1) {
            assert!(!bitcoin::is_coinbase(t), "non-first coinbase in block");
        }
        // BIP141 witness commitment: Tacit envelopes live in the Taproot WITNESS, which the txid merkle root does not
        // commit. A present commitment that does not match is tampering (hard reject).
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
            let spends = scan_tx_spends(tx, &mut state.live, &chain_binding, || (io.r32(), io.r32())).expect("vin scan / opening bind");

            // The Taproot envelope, consensus-bound only when the witness commitment verified. The coinbase is NEVER an
            // envelope source.
            let env: Option<Vec<u8>> = if witness_committed && ti != 0 { bitcoin::extract_taproot_envelope(tx) } else { None };
            let burn = env.as_ref().and_then(|e| bitcoin::parse_burn_envelope(e));
            let cxfer_bound = env.as_ref().and_then(|e| bitcoin::parse_cxfer_bound_envelope_signed(e));

            // Fold each detected spend's nu into the spent set; an already-spent nu arrives with low_value == nu, a
            // membership-GATED no-op.
            for s in &spends {
                let (sv, sn, si, sp, snew) = read_spent_insert(io);
                if sv == s.nu {
                    assert!(
                        crate::imt_membership(&state.spent_root, &s.nu, &sn, si, &sp),
                        "spent-set fold: claimed-duplicate nu is not a member of spent_root"
                    );
                } else {
                    state.fold_spent(&s.nu, &sv, &sn, si, &sp, &snew).expect("spent-set fold");
                }
            }

            // 0x2B REFLECTED BURN: only the one-live-spend-with-matching-nu shape is a bridge-out, and only when the
            // envelope speaks for that note (`burn_envelope_authorized`: the envelope carries a BIP-340 signature by the
            // note's own key over the burn); a declared-asset mismatch or an envelope another input planted, or one whose
            // signature does not verify, is a hostile-but-canonical tx and is SKIPPED, never aborted.
            if let Some((b_asset, env_nu, env_dest, env_target, env_sig)) = &burn {
                if spends.len() == 1 && &spends[0].nu == env_nu && burn_envelope_authorized(&spends[0], &chain_binding, &env.as_ref().expect("burn implies env")[..bitcoin::BURN_BODY_LEN], env_sig) {
                    let s = &spends[0];
                    if &s.asset == b_asset {
                        let src_leaf = match s.bound {
                            1 => btc_note_leaf_bound(&s.asset, &s.cx, &s.cy, &s.auth_key, &chain_binding),
                            0 => btc_note_leaf(&s.asset, &s.cx, &s.cy, &s.auth_key),
                            _ => panic!("fold_burn: unknown live-set generation domain — mint cannot reconstruct"),
                        };
                        let burn_id = bridge_burn_id(BURN_SOURCE_REFLECTED, &s.prev_txid, s.prev_vout, &src_leaf, env_target);
                        let (bk, bn, bv, bi, bp, bnew) = read_burn_insert(io);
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
            // asset, targets THIS deployment, has canonical vouts and every note-spend input commits to all outputs. A
            // failing tx onboards nothing (its spends are already nullified) and reads no output witnesses.
            if let Some(((target, asset, kernel_sig, commitments, range_proof), body_len, auth_sigs)) = &cxfer_bound {
                let in_outpoints: Vec<([u8; 32], u32)> = spends.iter().map(|s| (s.prev_txid, s.prev_vout)).collect();
                let in_points: Vec<Point> =
                    spends.iter().map(|s| from_affine_xy(&s.cx, &s.cy).expect("input commitment xy")).collect();
                let in_assets: Vec<[u8; 32]> = spends.iter().map(|s| s.asset).collect();
                let asset_preserving = in_assets.iter().all(|a| a == asset);
                let target_ok = target == &chain_binding;
                let canon_vouts: Option<Vec<u32>> =
                    (0..commitments.len()).map(|i| crate::canonical_output_vout(0x39, i, commitments.len())).collect();
                let dest_bound = bitcoin::note_spends_bind_outputs(tx, &in_outpoints);
                // Every output must be able to carry a key (see `bound_output_auths`); otherwise the whole transfer is a
                // failed 0x39 like any other: nothing onboarded, no output witnesses read.
                let output_auths: Option<Vec<[u8; 32]>> = canon_vouts.as_ref().and_then(|v| bound_output_auths(tx, v));
                if !spends.is_empty()
                    && asset_preserving
                    && target_ok
                    && canon_vouts.is_some()
                    && output_auths.is_some()
                    && dest_bound
                    && output_auths.as_ref().is_some_and(|oa| {
                        bound_transfer_authorized(&spends, &chain_binding, &env.as_ref().expect("bound implies env")[..*body_len], auth_sigs, oa)
                    })
                    && verify_cxfer_conservation(asset, &in_outpoints, &in_points, commitments, range_proof, kernel_sig)
                {
                    let vouts = canon_vouts.expect("canon_vouts is_some checked");
                    let output_auths = output_auths.expect("output_auths is_some checked");
                    let paths: Vec<Vec<[u8; 32]>> = (0..commitments.len()).map(|_| io.path()).collect();
                    state
                        .fold_cxfer_bound_conservation_checked(
                            asset, &chain_binding, &in_outpoints, &in_points, &in_assets, &txid, commitments, &paths, &vouts,
                            &output_auths, range_proof, kernel_sig,
                        )
                        .expect("cxfer-bound fold");
                }
            }

            // 0x6F CROSS-OUT MINT: fold the minted note ONLY if it is a member of the gate eth-reflection's cross-out set.
            // Witnesses are read for EVERY 0x6F tx so the stream stays in sync; a non-member folds nothing, a lying
            // presence claim aborts.
            if let Some((co_asset, claim_id, cx, cy, _owner, units)) =
                env.as_ref().and_then(|e| bitcoin::parse_crossout_mint_envelope(e))
            {
                let is_member = io.u32();
                let m_next = io.r32();
                let m_low_value = io.r32();
                let m_index = io.u64();
                let m_path = io.path();
                let note_path = io.path();
                let (clv, cln, cli, clp, cnp) = read_spent_insert(io);
                let dest_auth_key = bitcoin::output_p2tr_xonly(tx, 0).unwrap_or([0u8; 32]);
                let _ = state.fold_crossout(
                    &co_asset, &claim_id, &cx, &cy, units, is_member != 0, &m_next, &m_low_value, m_index, &m_path,
                    &eth.crossout_set_root, &txid, 0, &dest_auth_key, &note_path, &clv, &cln, cli, &clp, &cnp,
                );
            }
        }
    }

    encode_reflection_pv(
        &chain_binding,
        &prior_digest,
        &state.digest(),
        &prev_hash,
        &tip_hash,
        state.height,
        &state.pool_root,
        &state.burn_root,
        eth.crossout_count,
        state.eth_finalized_slot,
    )
}
