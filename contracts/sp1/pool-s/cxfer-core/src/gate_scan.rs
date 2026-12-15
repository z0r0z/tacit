//! Pool S: the Bitcoin-side reflection state for `BridgeGate` (contracts/poolv2/src/BridgeGate.sol).
//!
//! `GateScan` is the minimal state the gate's relay guest folds Bitcoin blocks into. It exists INSTEAD of
//! `ScanReflection`, which carries v1 lanes the gate never uses (cBTC locks, AMM reserves, farms, the consumed-nu
//! fast lane, honored messages, burn-deposit pending set) and commits all of them in its digest. Every fold here
//! is the v1 fold with the v1 fields removed; `tests::gate_scan_folds_match_scan_reflection` runs the same
//! witnesses through both states and requires identical roots, which is what keeps the copies honest.
//!
//! What the gate's Bitcoin lane does, and so all this state has to hold:
//!   * a cross-out mint (opcode 0x6F) creates a note from an Ethereum cross-out the gate recorded (`fold_crossout`);
//!   * a bound transfer (0x39) moves such a note between Bitcoin holders (`fold_cxfer_bound`);
//!   * a reflected burn (0x2B) is the way back: it records burnId -> destCommitment (`fold_burn`), which the gate's
//!     mint proves membership of;
//!   * every other spend of a tracked note is retired through the spent set (`fold_spent`); nothing else onboards.
//!
//! The Ethereum side is the gate's own eth-reflection guest (`pool-s/eth-reflection`); `admit_gate_eth_proof`
//! checks its public values and chains its digest and sync committee across cycles.

use crate::eth_reflection::{self, EthCrossOut};
use crate::gate_reflection::gate_eth_refl_genesis_digest;
use crate::{
    btc_note_leaf, commitment_hash, commitment_hash_compressed, from_affine_xy, imt_empty_root, imt_insert_transition,
    imt_membership, keccak_bytes, keccak_merkle_root, keccak_tree_append_transition, kn, outpoint_key,
    pedersen_commit_xy, reflected_note_leaf_bound, utxo_insert_transition, verify_cxfer_conservation, LiveUtxoSet,
    Point, UtxoAccumulator,
};

/// keccak256(abi.encodePacked(uint256 chainId, address gate)): the gate's `CHAIN_BINDING`. The relay guest derives
/// it from the witnessed deployment instead of reading it, so the binding it commits is, by preimage resistance,
/// the real (chain, gate) the on-chain check compares against, and the eth proof's gate address can be tied to it.
pub fn gate_chain_binding(chain_id: u64, gate: &[u8; 20]) -> [u8; 32] {
    let mut b = [0u8; 52];
    b[24..32].copy_from_slice(&chain_id.to_be_bytes());
    b[32..].copy_from_slice(gate);
    keccak_bytes(&b)
}

/// The Bitcoin-side reflection state. See the module docs for why this is not `ScanReflection`.
pub struct GateScan {
    /// Note tree (headless: root + count, O(delta) per cycle).
    pub pool_root: [u8; 32],
    pub note_count: u64,
    /// Spent-set IMT (every nullifier of every retired tracked note), {0->0} sentinel at index 0.
    pub spent_root: [u8; 32],
    pub spent_count: u64,
    /// The live UTXO set (the vin-lookup source), the only full in-memory structure.
    pub live: LiveUtxoSet,
    /// Bridge-burn set (burnId -> destCommitment): what the gate's mint proves membership of.
    pub burn_root: [u8; 32],
    pub burn_count: u64,
    /// Last reflected Bitcoin height.
    pub height: u64,
    /// The gate eth-reflection accumulator digest after the last cycle ([0;32] until the first): chains the
    /// witnessed eth prior across cycles so a forged prior set root cannot be slipped in.
    pub eth_refl_digest: [u8; 32],
    /// The sync committee the last eth proof ended on ([0;32] = the pinned genesis committee).
    pub eth_sync_committee: [u8; 32],
    /// Cross-out replay gate: IMT of every claimId already minted on Bitcoin ({0->0} sentinel, count starts at 1).
    pub consumed_crossout_root: [u8; 32],
    pub consumed_crossout_count: u64,
    /// The beacon slot the last eth proof finalized at (0 until the first). A later proof may not end on an EARLIER
    /// slot: the light client accepts any finalized header of the committee's period, so without this a prover could
    /// replay an older snapshot of the gate's storage over a newer one.
    pub eth_finalized_slot: u64,
}

impl Default for GateScan {
    fn default() -> Self {
        Self::genesis()
    }
}

impl GateScan {
    /// Genesis: empty note tree, sentinel-seeded spent / burn / replay sets, empty live set. The handed live set
    /// at deploy MUST be empty: a seeded one is pinned only by the digest chain and could carry any asset.
    pub fn genesis() -> Self {
        Self {
            pool_root: keccak_merkle_root(&[]),
            note_count: 0,
            spent_root: imt_empty_root(),
            spent_count: 1,
            live: LiveUtxoSet::new(),
            burn_root: UtxoAccumulator::new().root(),
            burn_count: 1,
            height: 0,
            eth_refl_digest: [0u8; 32],
            eth_sync_committee: [0u8; 32],
            consumed_crossout_root: imt_empty_root(),
            consumed_crossout_count: 1,
            eth_finalized_slot: 0,
        }
    }

    /// Genesis at a chosen Bitcoin height: the deployment's resume state. The relay's first batch must start at
    /// `height + 1` (strict append-only), and the gate is deployed with `digest()` of this and the matching block hash.
    pub fn genesis_at(height: u64) -> Self {
        Self { height, ..Self::genesis() }
    }

    /// Cross-out mints folded into the pool so far (the replay set holds a sentinel at index 0).
    pub fn crossouts_folded(&self) -> u64 {
        self.consumed_crossout_count - 1
    }

    /// Resumption anchor: every root + count, the LIVE-set root and size, the height and the eth chaining values.
    /// A resumed cycle proves it continues THIS digest, so the handed live set is pinned and no guard can be skipped.
    pub fn digest(&self) -> [u8; 32] {
        let u64b = |n: u64| {
            let mut a = [0u8; 32];
            a[24..].copy_from_slice(&n.to_be_bytes());
            a
        };
        kn(&[
            b"tacit-gate-scan-v2".as_slice(),
            &self.pool_root, &u64b(self.note_count),
            &self.spent_root, &u64b(self.spent_count),
            &self.live.root(), &u64b(self.live.len() as u64),
            &self.burn_root, &u64b(self.burn_count),
            &u64b(self.height),
            &self.eth_refl_digest,
            &self.eth_sync_committee,
            &self.consumed_crossout_root, &u64b(self.consumed_crossout_count),
            &u64b(self.eth_finalized_slot),
        ])
    }

    /// Fold a detected spend's nullifier into the spent set (witnessed IMT insert). The live-set removal and the
    /// nu<->note binding already happened in `scan_tx_spends`; this is the monotone spent-set transition only.
    pub fn fold_spent(
        &mut self,
        nu: &[u8; 32],
        s_low_value: &[u8; 32],
        s_low_next: &[u8; 32],
        s_low_index: u64,
        s_low_path: &[[u8; 32]],
        s_new_path: &[[u8; 32]],
    ) -> Result<(), &'static str> {
        self.spent_root = imt_insert_transition(
            &self.spent_root, nu, s_low_value, s_low_next, s_low_index, s_low_path, self.spent_count, s_new_path,
        )
        .ok_or("spent-set insert witness invalid")?;
        self.spent_count += 1;
        Ok(())
    }

    /// Record a reflected bridge-out: burnId -> destCommitment in the burn set (witnessed insert).
    #[allow(clippy::too_many_arguments)]
    pub fn fold_burn(
        &mut self,
        burn_id: &[u8; 32],
        dest_commitment: &[u8; 32],
        b_low_key: &[u8; 32],
        b_low_next: &[u8; 32],
        b_low_value: &[u8; 32],
        b_low_index: u64,
        b_low_path: &[[u8; 32]],
        b_new_path: &[[u8; 32]],
    ) -> Result<(), &'static str> {
        self.burn_root = utxo_insert_transition(
            &self.burn_root, burn_id, dest_commitment, b_low_key, b_low_next, b_low_value, b_low_index, b_low_path,
            self.burn_count, b_new_path,
        )
        .ok_or("burn-set insert witness invalid")?;
        self.burn_count += 1;
        Ok(())
    }

    /// Append a note to the tree and mark its outpoint live, tagged `bound` (1 = bound-domain leaf, 0 = the
    /// cross-out's unbound leaf).
    #[allow(clippy::too_many_arguments)]
    fn fold_output(
        &mut self,
        note_leaf: &[u8; 32],
        note_path: &[[u8; 32]],
        outpoint: &[u8; 32],
        commitment_hash: &[u8; 32],
        asset: &[u8; 32],
        auth_key: &[u8; 32],
        bound: u8,
    ) -> Result<(), &'static str> {
        self.pool_root = keccak_tree_append_transition(&self.pool_root, self.note_count, note_path, note_leaf)
            .ok_or("note append witness invalid")?;
        self.note_count += 1;
        self.live.insert_tagged(outpoint, commitment_hash, asset, auth_key, bound);
        Ok(())
    }

    /// Fold a confirmed generation-bound CXFER (0x39): its outputs are new BOUND notes, but ONLY if the tx conserves
    /// value (BIP-340 kernel + BP+ range over the spent notes and the envelope's outputs) and every spent note is of
    /// the envelope's asset. Fails closed (folds nothing) otherwise; the caller has already nullified the spends.
    #[allow(clippy::too_many_arguments)]
    pub fn fold_cxfer_bound(
        &mut self,
        asset: &[u8; 32],
        target_chain_binding: &[u8; 32],
        input_outpoints: &[([u8; 32], u32)],
        input_commitments: &[Point],
        input_assets: &[[u8; 32]],
        txid: &[u8; 32],
        output_commitments_compressed: &[[u8; 33]],
        output_paths: &[Vec<[u8; 32]>],
        output_vouts: &[u32],
        output_auths: &[[u8; 32]],
        range_proof: &[u8],
        kernel_sig: &[u8; 64],
    ) -> Result<(), &'static str> {
        self.fold_cxfer_bound_inner(asset, target_chain_binding, input_outpoints, input_commitments, input_assets, txid, output_commitments_compressed, output_paths, output_vouts, output_auths, range_proof, kernel_sig, false)
    }

    /// `fold_cxfer_bound` for a caller that has ALREADY run `verify_cxfer_conservation` on exactly these arguments (the
    /// relay guest and the assembler gate on it to decide whether to read the output witnesses): it does not run the
    /// kernel and range verification a second time, which would double the proving cycles of every 0x39 transfer.
    #[allow(clippy::too_many_arguments)]
    pub fn fold_cxfer_bound_conservation_checked(
        &mut self,
        asset: &[u8; 32],
        target_chain_binding: &[u8; 32],
        input_outpoints: &[([u8; 32], u32)],
        input_commitments: &[Point],
        input_assets: &[[u8; 32]],
        txid: &[u8; 32],
        output_commitments_compressed: &[[u8; 33]],
        output_paths: &[Vec<[u8; 32]>],
        output_vouts: &[u32],
        output_auths: &[[u8; 32]],
        range_proof: &[u8],
        kernel_sig: &[u8; 64],
    ) -> Result<(), &'static str> {
        self.fold_cxfer_bound_inner(asset, target_chain_binding, input_outpoints, input_commitments, input_assets, txid, output_commitments_compressed, output_paths, output_vouts, output_auths, range_proof, kernel_sig, true)
    }

    #[allow(clippy::too_many_arguments)]
    fn fold_cxfer_bound_inner(
        &mut self,
        asset: &[u8; 32],
        target_chain_binding: &[u8; 32],
        input_outpoints: &[([u8; 32], u32)],
        input_commitments: &[Point],
        input_assets: &[[u8; 32]],
        txid: &[u8; 32],
        output_commitments_compressed: &[[u8; 33]],
        output_paths: &[Vec<[u8; 32]>],
        output_vouts: &[u32],
        output_auths: &[[u8; 32]],
        range_proof: &[u8],
        kernel_sig: &[u8; 64],
        conservation_checked: bool,
    ) -> Result<(), &'static str> {
        let n = output_commitments_compressed.len();
        if output_paths.len() != n || output_vouts.len() != n || output_auths.len() != n {
            return Err("cxfer-bound fold: output witness length mismatch");
        }
        if input_assets.len() != input_commitments.len() {
            return Err("cxfer-bound fold: input asset length mismatch");
        }
        // A note needs a real spend authority: a zero key (a missing or non-P2TR output) has no owner. Refused BEFORE
        // anything is appended, so a refusal leaves the state untouched.
        if output_auths.iter().any(|k| k == &[0u8; 32]) {
            return Err("cxfer-bound fold: zero spend key (output is missing or not P2TR)");
        }
        if input_assets.iter().any(|a| a != asset) {
            return Err("cxfer-bound fold: non-asset-preserving (input asset != envelope asset)");
        }
        if !conservation_checked
            && !verify_cxfer_conservation(asset, input_outpoints, input_commitments, output_commitments_compressed, range_proof, kernel_sig)
        {
            return Err("cxfer-bound fold: tx does not conserve value (kernel/range)");
        }
        for i in 0..n {
            let commitment = &output_commitments_compressed[i];
            let note_leaf = reflected_note_leaf_bound(asset, commitment, &output_auths[i], target_chain_binding)
                .ok_or("cxfer-bound fold: output commitment not a curve point")?;
            let ch = commitment_hash_compressed(commitment).ok_or("cxfer-bound fold: output commitment not a curve point")?;
            let outpoint = outpoint_key(txid, output_vouts[i]);
            self.fold_output(&note_leaf, &output_paths[i], &outpoint, &ch, asset, &output_auths[i], 1)?;
        }
        Ok(())
    }

    /// Fold an Ethereum -> Bitcoin cross-out mint (0x6F) into the pool, ONLY if the cross-out is a member of the gate
    /// eth-reflection's cross-out set (proven on finalized Ethereum). The minted note must be exactly the escrowed
    /// `units` as a transparent commitment (units*H, zero blinding), since the gate cannot check secp256k1 and the
    /// escrow is public. Skip-not-panic on every tx-controlled failure (a fake 0x6F folds nothing); ABORT on a lying
    /// prover witness (a false presence claim, or a failed insert for a real, authorised cross-out), so a prover can
    /// neither skip a real mint nor fold a fake one.
    #[allow(clippy::too_many_arguments)]
    pub fn fold_crossout(
        &mut self,
        asset: &[u8; 32],
        claim_id: &[u8; 32],
        cx: &[u8; 32],
        cy: &[u8; 32],
        units: u64,
        is_member: bool,
        m_next: &[u8; 32],
        m_low_value: &[u8; 32],
        m_index: u64,
        m_path: &[[u8; 32]],
        crossout_set_root: &[u8; 32],
        crossout_txid: &[u8; 32],
        vout: u32,
        dest_auth_key: &[u8; 32],
        note_path: &[[u8; 32]],
        c_low_value: &[u8; 32],
        c_low_next: &[u8; 32],
        c_low_index: u64,
        c_low_path: &[[u8; 32]],
        c_new_path: &[[u8; 32]],
    ) -> Result<(), &'static str> {
        from_affine_xy(cx, cy).ok_or("crossout fold: commitment not a curve point")?;
        if units == 0 {
            return Err("crossout fold: zero units");
        }
        let (vx, vy) = pedersen_commit_xy(units, &[0u8; 32]);
        if cx != &vx || cy != &vy {
            return Err("crossout fold: commitment is not units*H (value does not match the escrowed units)");
        }
        if dest_auth_key == &[0u8; 32] {
            return Err("crossout fold: zero destination key (non-P2TR mint output)");
        }
        let dest_commitment = btc_note_leaf(asset, cx, cy, dest_auth_key);
        let co = EthCrossOut {
            claim_id: *claim_id,
            dest_chain: eth_reflection::DEST_CHAIN_BITCOIN,
            dest_commitment,
            asset_id: *asset,
            units,
        };
        if crossout_set_root == &[0u8; 32] {
            return Err("crossout fold: no eth crossout set attested");
        }
        let is_real = eth_reflection::eth_crossout_imt(&co, crossout_set_root, is_member, m_next, m_low_value, m_index, m_path)
            .expect("crossout: prover's IMT presence claim is false (bad witness) — cannot skip a real cross-out");
        if !is_real {
            return Ok(()); // valid non-membership proof: a fake 0x6F, fold nothing
        }
        // A genuine replay (a 2nd mint tx for the same claimId) presents c_low_value == claim_id, impossible for a real
        // insert; it is a membership-gated no-op. Anything else must insert and append, or the proof is bad.
        if c_low_value == claim_id {
            assert!(
                imt_membership(&self.consumed_crossout_root, claim_id, c_low_next, c_low_index, c_low_path),
                "crossout: claimed-replay claim_id not in consumed set after valid eth membership (bad prover witness)"
            );
            return Ok(());
        }
        let new_consumed = imt_insert_transition(
            &self.consumed_crossout_root, claim_id, c_low_value, c_low_next, c_low_index, c_low_path,
            self.consumed_crossout_count, c_new_path,
        )
        .expect("crossout: fresh consumed-set insert failed after valid eth membership (bad prover witness)");
        let outpoint = outpoint_key(crossout_txid, vout);
        let ch = commitment_hash(cx, cy);
        self.fold_output(&dest_commitment, note_path, &outpoint, &ch, asset, dest_auth_key, 0)
            .expect("crossout: note append failed after a valid cross-out (bad prover witness)");
        self.consumed_crossout_root = new_consumed;
        self.consumed_crossout_count += 1;
        Ok(())
    }
}

/// What a verified gate eth-reflection proof contributes to this cycle.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct GateEthAdmit {
    pub gate: [u8; 20],
    /// Root of the units-bound cross-out set `fold_crossout` proves membership against.
    pub crossout_set_root: [u8; 32],
    /// Cross-outs the eth proof covers (the gate accepts a prefix: this may be below its live `crossOutCount`, not above).
    pub crossout_count: u64,
}

/// Checks a gate eth-reflection proof's public values (9 static ABI words: priorDigest, newDigest, ethGate,
/// crossOutSetRoot, crossOutCount, finalizedSlot, finalizedExecStateRoot, syncCommitteeRoot, prevSyncCommitteeRoot)
/// and advances the chaining state. The proof itself is verified by the caller (`verify_sp1_proof`); this binds its
/// values:
///   * the exact length (a trailing byte or an appended field is a breaking change, so it must fail);
///   * `ethGate` is a canonical, non-zero address equal to the deployment's gate (zero is the "no eth state" sentinel);
///   * the proof chains FROM the committee the last cycle ended on (the pinned genesis committee for the first), and
///     ends on a non-zero one, which becomes the next anchor (weak subjectivity);
///   * its priorDigest continues the digest the last cycle committed (the genesis digest for the first), which bars a
///     witnessed forged prior accumulator. The new digest is carried forward;
///   * its `finalizedSlot` is a u64 no earlier than the last cycle's, so an older snapshot cannot replace a newer one.
///
/// Why the slot check is `>=` and not `>`: the relay guest takes an eth proof EVERY cycle (there is no cycle without one), and
/// the gate's `attestReflection` only requires the slot to be recent, never new. Ethereum finalizes about every 6.4 minutes
/// while a Bitcoin batch can land inside one finalized epoch (or while finality stalls), and a strict rule would then leave
/// no valid proof for the cycle and stall the Bitcoin lane. A strict rule would also not stop a prover from pinning the
/// OLDEST slot the gate still accepts (`last + 1` instead of `last`), so it would add liveness cost without closing that
/// race. What bounds staleness is the gate's own age window and its `crossOutCount` prefix rule; a `0x6F` whose cross-out is
/// not yet covered folds nothing and can be re-broadcast, it is never consumed.
pub fn admit_gate_eth_proof(
    state: &mut GateScan,
    eth_pv: &[u8],
    genesis_committee: &[u8; 32],
    expected_gate: &[u8; 20],
) -> Result<GateEthAdmit, &'static str> {
    if eth_pv.len() != 9 * 32 {
        return Err("gate eth public values: wrong length");
    }
    let word = |i: usize| -> [u8; 32] { eth_pv[i * 32..(i + 1) * 32].try_into().unwrap() };
    let gate_word = word(2);
    if gate_word[..12].iter().any(|&b| b != 0) || gate_word[12..] == [0u8; 20] {
        return Err("gate eth public values: ethGate must be a nonzero canonical address");
    }
    let gate: [u8; 20] = gate_word[12..].try_into().unwrap();
    if &gate != expected_gate {
        return Err("gate eth public values: ethGate is not this deployment's gate");
    }
    let expected_committee = if state.eth_sync_committee == [0u8; 32] { *genesis_committee } else { state.eth_sync_committee };
    if word(8) != expected_committee {
        return Err("gate eth public values: proof does not start from the committed sync committee");
    }
    let next_committee = word(7);
    if next_committee == [0u8; 32] {
        return Err("gate eth public values: zero sync-committee root");
    }
    let expected_prior =
        if state.eth_refl_digest == [0u8; 32] { gate_eth_refl_genesis_digest(&gate) } else { state.eth_refl_digest };
    if word(0) != expected_prior {
        return Err("gate eth public values: prior digest does not continue the committed chain");
    }
    let new_digest = word(1);
    if new_digest == [0u8; 32] {
        return Err("gate eth public values: zero new digest");
    }
    let count_word = word(4);
    if count_word[..24].iter().any(|&b| b != 0) {
        return Err("gate eth public values: crossOutCount exceeds u64");
    }
    let slot_word = word(5);
    if slot_word[..24].iter().any(|&b| b != 0) {
        return Err("gate eth public values: finalizedSlot exceeds u64");
    }
    let finalized_slot = u64::from_be_bytes(slot_word[24..].try_into().unwrap());
    if finalized_slot < state.eth_finalized_slot {
        return Err("gate eth public values: finalizedSlot moved backwards");
    }
    state.eth_refl_digest = new_digest;
    state.eth_sync_committee = next_committee;
    state.eth_finalized_slot = finalized_slot;
    Ok(GateEthAdmit {
        gate,
        crossout_set_root: word(3),
        crossout_count: u64::from_be_bytes(count_word[24..].try_into().unwrap()),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const GATE: [u8; 20] = [0x5e; 20];
    const GENESIS_COMMITTEE: [u8; 32] = [0xc0; 32];

    fn word(b: u8) -> [u8; 32] {
        [b; 32]
    }
    fn addr_word(a: &[u8; 20]) -> [u8; 32] {
        let mut w = [0u8; 32];
        w[12..].copy_from_slice(a);
        w
    }
    fn u64_word(n: u64) -> [u8; 32] {
        let mut w = [0u8; 32];
        w[24..].copy_from_slice(&n.to_be_bytes());
        w
    }
    /// A well-formed public-values blob continuing `prior`, ending on committee `next`, starting from `prev`.
    fn pv(prior: [u8; 32], new: [u8; 32], gate: [u8; 32], root: [u8; 32], count: u64, next: [u8; 32], prev: [u8; 32]) -> Vec<u8> {
        let words = [prior, new, gate, root, u64_word(count), u64_word(64), word(0xee), next, prev];
        words.concat()
    }
    fn good(st: &GateScan) -> Vec<u8> {
        let prior = if st.eth_refl_digest == [0u8; 32] { gate_eth_refl_genesis_digest(&GATE) } else { st.eth_refl_digest };
        let prev = if st.eth_sync_committee == [0u8; 32] { GENESIS_COMMITTEE } else { st.eth_sync_committee };
        pv(prior, word(0x11), addr_word(&GATE), word(0x22), 3, word(0xd1), prev)
    }

    /// The deployment's genesis resume digests, computed independently on the Solidity side with `cast keccak` from the deploy
    /// script's constants (not from this code). Both sides must agree byte for byte, or the first proof can never verify.
    #[test]
    fn the_genesis_digests_match_the_solidity_deploy_script() {
        let hex = |d: [u8; 32]| d.iter().map(|b| format!("{b:02x}")).collect::<String>();
        assert_eq!(hex(GateScan::genesis_at(0).digest()), "6d9156810e88f0c2955b6beb15b2be6ea50e9a9fa76c724ab926941e84c37f73");
        assert_eq!(hex(GateScan::genesis_at(880_000).digest()), "1e555449f02fda88d02b6d1f79e69eea0f2dbdb3416310f69da1ef6c60f593c0");
    }

    #[test]
    fn genesis_at_pins_the_start_height() {
        assert_eq!(GateScan::genesis_at(0).digest(), GateScan::genesis().digest());
        assert_ne!(GateScan::genesis_at(900_000).digest(), GateScan::genesis().digest(), "the start height is in the resume digest");
        assert_eq!(GateScan::genesis_at(900_000).height, 900_000);
        assert_eq!(GateScan::genesis_at(900_000).live.len(), 0, "a deploy resume state has an empty live set");
    }

    #[test]
    fn chain_binding_is_keccak_of_chain_id_and_gate() {
        let b = gate_chain_binding(1, &GATE);
        assert_eq!(b, gate_chain_binding(1, &GATE));
        assert_ne!(b, gate_chain_binding(11155111, &GATE), "the chain id is bound");
        assert_ne!(b, gate_chain_binding(1, &[0x5f; 20]), "the gate address is bound");
        // abi.encodePacked(uint256, address): a 32-byte big-endian chain id then the 20 raw address bytes.
        let mut raw = [0u8; 52];
        raw[31] = 1;
        raw[32..].copy_from_slice(&GATE);
        assert_eq!(b, keccak_bytes(&raw));
    }

    #[test]
    fn admits_a_first_cycle_then_chains_the_next() {
        let mut st = GateScan::genesis();
        let first = good(&st);
        let a = admit_gate_eth_proof(&mut st, &first, &GENESIS_COMMITTEE, &GATE).expect("first cycle");
        assert_eq!(a, GateEthAdmit { gate: GATE, crossout_set_root: word(0x22), crossout_count: 3 });
        assert_eq!(st.eth_refl_digest, word(0x11), "the new digest is carried forward");
        assert_eq!(st.eth_sync_committee, word(0xd1), "the committee advances");
        // The next proof must continue from exactly that state.
        let again = pv(word(0x11), word(0x12), addr_word(&GATE), word(0x23), 4, word(0xd2), word(0xd1));
        admit_gate_eth_proof(&mut st, &again, &GENESIS_COMMITTEE, &GATE).expect("second cycle");
        assert_eq!((st.eth_refl_digest, st.eth_sync_committee), (word(0x12), word(0xd2)));
    }

    #[test]
    fn refuses_every_way_the_eth_values_can_be_wrong_and_changes_nothing() {
        let st0 = GateScan::genesis();
        let ok = good(&st0);
        let refuse = |bytes: Vec<u8>, why: &str| {
            let mut st = GateScan::genesis();
            let before = st.digest();
            assert!(admit_gate_eth_proof(&mut st, &bytes, &GENESIS_COMMITTEE, &GATE).is_err(), "{why}");
            assert_eq!(st.digest(), before, "{why}: a refused proof must not advance the chain");
        };
        // length: short, long (an appended field is a breaking change)
        refuse(ok[..ok.len() - 1].to_vec(), "short");
        let mut long = ok.clone();
        long.push(0);
        refuse(long, "trailing byte");
        let prior = gate_eth_refl_genesis_digest(&GATE);
        // gate: zero sentinel, non-canonical high bytes, a different gate
        refuse(pv(prior, word(0x11), [0u8; 32], word(0x22), 3, word(0xd1), GENESIS_COMMITTEE), "zero gate");
        let mut hi = addr_word(&GATE);
        hi[0] = 1;
        refuse(pv(prior, word(0x11), hi, word(0x22), 3, word(0xd1), GENESIS_COMMITTEE), "non-canonical gate word");
        // another gate, with a prior digest that is self-consistent for THAT gate: only the equality check stops it
        let other = [0x5f; 20];
        refuse(pv(gate_eth_refl_genesis_digest(&other), word(0x11), addr_word(&other), word(0x22), 3, word(0xd1), GENESIS_COMMITTEE), "another gate");
        // committee: wrong start, zero end
        refuse(pv(prior, word(0x11), addr_word(&GATE), word(0x22), 3, word(0xd1), word(0xc1)), "starts from another committee");
        refuse(pv(prior, word(0x11), addr_word(&GATE), word(0x22), 3, [0u8; 32], GENESIS_COMMITTEE), "zero next committee");
        // digest chain: a forged prior accumulator, a zero new digest
        refuse(pv(word(0x99), word(0x11), addr_word(&GATE), word(0x22), 3, word(0xd1), GENESIS_COMMITTEE), "forged prior digest");
        refuse(pv(prior, [0u8; 32], addr_word(&GATE), word(0x22), 3, word(0xd1), GENESIS_COMMITTEE), "zero new digest");
        // count: wider than u64
        let mut wide = u64_word(3);
        wide[0] = 1;
        let words = [prior, word(0x11), addr_word(&GATE), word(0x22), wide, u64_word(64), word(0xee), word(0xd1), GENESIS_COMMITTEE];
        refuse(words.concat(), "count wider than u64");
        // and a later cycle cannot skip back to the genesis committee or digest
        let mut st = GateScan::genesis();
        admit_gate_eth_proof(&mut st, &ok, &GENESIS_COMMITTEE, &GATE).unwrap();
        let rollback = pv(prior, word(0x13), addr_word(&GATE), word(0x22), 3, word(0xd3), GENESIS_COMMITTEE);
        assert!(admit_gate_eth_proof(&mut st, &rollback, &GENESIS_COMMITTEE, &GATE).is_err(), "no rollback to genesis");
    }


    #[test]
    fn fold_cxfer_bound_refuses_a_zero_spend_key_and_changes_nothing() {
        let f: serde_json::Value = serde_json::from_str(include_str!("../../fixtures/cxfer_conservation_diff.json")).unwrap();
        let v = f["vectors"].as_array().unwrap().iter().find(|x| x["name"].as_str() == Some("conserving_m1")).expect("vector");
        let unhex = |s: &str| hex::decode(s.trim_start_matches("0x")).unwrap();
        let asset: [u8; 32] = unhex(v["asset"].as_str().unwrap()).try_into().unwrap();
        let in_txid: [u8; 32] = unhex(v["inputs"][0]["txid"].as_str().unwrap()).try_into().unwrap();
        let in_vout = v["inputs"][0]["vout"].as_u64().unwrap() as u32;
        let in_pt = crate::decompress(&unhex(v["inputs"][0]["commitment"].as_str().unwrap()).try_into().unwrap()).unwrap();
        let out_c: [u8; 33] = unhex(v["outsCompressed"][0].as_str().unwrap()).try_into().unwrap();
        let sig: [u8; 64] = unhex(v["kernelSig"].as_str().unwrap()).try_into().unwrap();
        let rp = unhex(v["rangeProof"].as_str().unwrap());
        let note_path = crate::KeccakTreeAccumulator::new().append_path();
        let fold = |st: &mut GateScan, auth: [u8; 32]| {
            st.fold_cxfer_bound(
                &asset, &[0x7c; 32], &[(in_txid, in_vout)], &[in_pt], &[asset], &[0x99; 32], &[out_c], &[note_path.clone()], &[0u32], &[auth], &rp, &sig,
            )
        };
        let mut st = GateScan::genesis();
        let before = st.digest();
        assert!(fold(&mut st, [0u8; 32]).is_err(), "a zero key is not a spend authority");
        assert_eq!(st.digest(), before, "a refused fold leaves the state untouched");
        fold(&mut st, [0x44; 32]).expect("the same transfer with a real key folds");
        assert_eq!(st.note_count, 1);
    }


    /// [`pv`] with the finalized slot chosen (`pv` fixes it at 64), continuing `st` exactly.
    fn pv_at_slot(st: &GateScan, slot_word: [u8; 32]) -> Vec<u8> {
        let prior = if st.eth_refl_digest == [0u8; 32] { gate_eth_refl_genesis_digest(&GATE) } else { st.eth_refl_digest };
        let prev = if st.eth_sync_committee == [0u8; 32] { GENESIS_COMMITTEE } else { st.eth_sync_committee };
        [prior, word(0x11), addr_word(&GATE), word(0x22), u64_word(3), slot_word, word(0xee), word(0xd1), prev].concat()
    }

    #[test]
    fn the_eth_finalized_slot_is_carried_forward_and_never_moves_backwards() {
        let mut st = GateScan::genesis();
        assert_eq!(st.eth_finalized_slot, 0);
        { let b = pv_at_slot(&st, u64_word(64)); admit_gate_eth_proof(&mut st, &b, &GENESIS_COMMITTEE, &GATE) }.expect("first cycle at slot 64");
        assert_eq!(st.eth_finalized_slot, 64, "the slot is carried into the resume state");
        let digest_at_64 = st.digest();
        // an OLDER snapshot of the same chain (still a valid light-client result) is refused and changes nothing
        let back = pv_at_slot(&st, u64_word(63));
        assert_eq!(admit_gate_eth_proof(&mut st, &back, &GENESIS_COMMITTEE, &GATE), Err("gate eth public values: finalizedSlot moved backwards"));
        assert_eq!(st.digest(), digest_at_64, "a refused proof must not advance the chain");
        // the same slot and a later one are fine (a cycle may land on an unchanged finalized head)
        { let b = pv_at_slot(&st, u64_word(64)); admit_gate_eth_proof(&mut st, &b, &GENESIS_COMMITTEE, &GATE) }.expect("same slot");
        { let b = pv_at_slot(&st, u64_word(65)); admit_gate_eth_proof(&mut st, &b, &GENESIS_COMMITTEE, &GATE) }.expect("later slot");
        assert_eq!(st.eth_finalized_slot, 65);
        // a slot word wider than u64 is not a slot
        let mut wide = u64_word(70);
        wide[0] = 1;
        assert!({ let b = pv_at_slot(&st, wide); admit_gate_eth_proof(&mut st, &b, &GENESIS_COMMITTEE, &GATE) }.is_err(), "a wider-than-u64 slot is refused");
    }
}
