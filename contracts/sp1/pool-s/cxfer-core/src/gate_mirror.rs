//! Pool S assembler: the HOST side of the gate's witness streams.
//!
//! [`GateAssembler`] mirrors the Bitcoin-side state the relay guest folds (the note tree, the spent set, the burn set, the
//! consumed-cross-out set, the live notes' openings) and, given Bitcoin blocks and the Ethereum cross-out set, writes the
//! relay guest's witness stream in exactly the order `gate_relay::run_relay` reads it, advancing its own `GateScan` through
//! the SAME fold functions the guest uses. It then builds the mint guest's stream from that mirror.
//!
//! Parity is the whole point, so it is checked, not assumed: every test replays the assembler's stream through
//! `run_relay` / `run_mint` (the same functions the guests run) and requires the committed bytes to equal what the
//! assembler predicted. Any divergence in item order, type or content panics at the exact item.
//!
//! NOT done here (the network edges): fetching Bitcoin blocks (an RPC/indexer), the Ethereum light-client updates and
//! EIP-1186 storage proofs for the eth-reflection guest, persisting the mirror between cycles, and converting `Item`s to
//! `SP1Stdin`. Those need a network and the SP1 SDK; this module is the deterministic core they feed.

use std::collections::BTreeMap;

use crate::eth_reflection::{eth_crossout_leaf, EthCrossOut, DEST_CHAIN_BITCOIN};
use crate::gate_mint::{write_mint_stream, MintWitness};
use crate::gate_reflection::{gate_eth_refl_digest, gate_eth_refl_genesis_digest};
use crate::gate_relay::{bound_output_auths, burn_envelope_authorized, encode_reflection_pv};
use crate::gate_scan::{admit_gate_eth_proof, gate_chain_binding, GateScan};
use crate::gate_stream::StreamWriter;
use crate::{
    bitcoin, bridge_burn_id, btc_note_leaf, btc_note_leaf_bound, canonical_output_vout, commitment_hash_compressed,
    compressed_xy, from_affine_xy, imt_leaf, keccak_zeros, kn, outpoint_key, reflected_note_leaf_bound, scan_tx_spends,
    utxo_leaf, verify_cxfer_conservation, ImtAccumulator, KeccakTreeAccumulator, Point, UtxoAccumulator, BURN_SOURCE_REFLECTED,
    KECCAK_TREE_DEPTH,
};

/// The depth-32 keccak Merkle sibling path of leaf `index` over `leaves` (missing leaves are the empty subtrees).
pub fn keccak_path(leaves: &[[u8; 32]], mut index: u64) -> Vec<[u8; 32]> {
    let zeros = keccak_zeros();
    let mut path = Vec::with_capacity(KECCAK_TREE_DEPTH);
    let mut level: Vec<[u8; 32]> = leaves.to_vec();
    for z in zeros.iter().take(KECCAK_TREE_DEPTH) {
        let sib = (index ^ 1) as usize;
        path.push(if sib < level.len() { level[sib] } else { *z });
        let mut next = Vec::with_capacity(level.len() / 2 + 1);
        let mut k = 0;
        while k * 2 < level.len() {
            let l = level[2 * k];
            let r = if 2 * k + 1 < level.len() { level[2 * k + 1] } else { *z };
            next.push(kn(&[&l, &r]));
            k += 1;
        }
        level = next;
        index >>= 1;
    }
    path
}

fn zero_path() -> Vec<[u8; 32]> {
    vec![[0u8; 32]; 32]
}

fn imt_leaves(acc: &ImtAccumulator) -> Vec<[u8; 32]> {
    acc.links().iter().map(|(v, n)| imt_leaf(v, n)).collect()
}

/// IMT insert witness for a key NOT in the set: `(low_value, low_next, low_index, low_path, new_path)`; or, for a key already
/// present, the membership-gated duplicate form the guests accept: `low_value == key`, `new_path` zeros.
fn imt_insert_or_dup(acc: &ImtAccumulator, key: &[u8; 32]) -> ([u8; 32], [u8; 32], u64, Vec<[u8; 32]>, Vec<[u8; 32]>) {
    let leaves = imt_leaves(acc);
    if let Some(i) = acc.links().iter().position(|(v, _)| v == key) {
        return (*key, acc.links()[i].1, i as u64, keccak_path(&leaves, i as u64), zero_path());
    }
    let (low_i, low_v, low_n) = acc.non_membership_low(key).expect("IMT straddling low leaf");
    let low_path = keccak_path(&leaves, low_i as u64);
    let mut interm = leaves.clone();
    interm[low_i] = imt_leaf(&low_v, key);
    (low_v, low_n, low_i as u64, low_path, keccak_path(&interm, leaves.len() as u64))
}

/// Burn-set insert witness `(low_key, low_next, low_value, low_index, low_path, new_path)`, or the duplicate form
/// (`low_key == key`: the entry's own next/value/index/path, `new_path` zeros).
fn utxo_insert_or_dup(
    acc: &UtxoAccumulator,
    key: &[u8; 32],
) -> ([u8; 32], [u8; 32], [u8; 32], u64, Vec<[u8; 32]>, Vec<[u8; 32]>) {
    let leaves = acc.leaves();
    if let Some((i, next, value)) = acc.membership(key) {
        return (*key, next, value, i as u64, keccak_path(&leaves, i as u64), zero_path());
    }
    let (low_i, low_k, low_n, low_v) = acc.low(key).expect("burn-set straddling low leaf");
    let low_path = keccak_path(&leaves, low_i as u64);
    let mut interm = leaves.clone();
    interm[low_i] = utxo_leaf(&low_k, key, &low_v);
    (low_k, low_n, low_v, low_i as u64, low_path, keccak_path(&interm, leaves.len() as u64))
}

/// One Bitcoin block: its 80-byte header and ALL its transactions in order.
#[derive(Clone, Debug)]
pub struct Block {
    pub header: Vec<u8>,
    pub txs: Vec<Vec<u8>>,
}

/// A bridge-back request: which burned note to mint, and what the burner pinned.
#[derive(Clone, Debug)]
pub struct BurnRequest {
    pub spent_txid: [u8; 32],
    pub spent_vout: u32,
    pub asset: [u8; 32],
    pub cx: [u8; 32],
    pub cy: [u8; 32],
    pub auth_key: [u8; 32],
    pub bound: u8,
    pub total_units: u64,
    pub blinding: [u8; 32],
    pub units_out: u64,
    pub inner: [u8; 32],
    /// `keccak256(memo)` of the discovery memo the burner pinned (`gate_mint::memo_hash`; `keccak256("")` for none).
    pub memo_hash: [u8; 32],
    /// Who the burner allowed to collect the fee (zero = anyone).
    pub fee_to: [u8; 20],
}

pub struct GateAssembler {
    pub gate_chain_id: u64,
    pub gate_address: [u8; 20],
    pub chain_binding: [u8; 32],
    pub eth_genesis_committee: [u8; 32],
    /// The `finalizedSlot` the assembler's next eth proof attests (a real cycle takes it from the proven light client).
    pub eth_slot: u64,
    /// The state the guest will hold after the cycles assembled so far (advanced through the guest's own folds).
    pub state: GateScan,
    notes: KeccakTreeAccumulator,
    note_leaves: Vec<[u8; 32]>,
    spent: ImtAccumulator,
    burns: UtxoAccumulator,
    consumed: ImtAccumulator,
    eth_set: ImtAccumulator,
    eth_count: u64,
    /// `(Cx, Cy)` of every live note, by outpoint key: the opening the vin scan needs when the note is spent.
    openings: BTreeMap<[u8; 32], ([u8; 32], [u8; 32])>,
}

impl GateAssembler {
    /// A deployment's genesis: an empty state resumed at `start_height`.
    pub fn new(gate_chain_id: u64, gate_address: [u8; 20], eth_genesis_committee: [u8; 32], start_height: u64) -> Self {
        Self {
            gate_chain_id,
            gate_address,
            chain_binding: gate_chain_binding(gate_chain_id, &gate_address),
            eth_genesis_committee,
            eth_slot: 1,
            state: GateScan::genesis_at(start_height),
            notes: KeccakTreeAccumulator::new(),
            note_leaves: Vec::new(),
            spent: ImtAccumulator::new(),
            burns: UtxoAccumulator::new(),
            consumed: ImtAccumulator::new(),
            eth_set: ImtAccumulator::new(),
            eth_count: 0,
            openings: BTreeMap::new(),
        }
    }

    /// The Ethereum lane's set grew by one cross-out (what the eth-reflection guest folds from the gate's storage).
    pub fn add_ethereum_crossout(&mut self, co: &EthCrossOut) {
        self.eth_set.insert(&eth_crossout_leaf(co));
        self.eth_count += 1;
    }

    /// The 9 public-value words the eth-reflection proof for the CURRENT set commits (the relay recurses over it).
    pub fn eth_public_values(&self, next_committee: &[u8; 32]) -> Vec<u8> {
        let prior = if self.state.eth_refl_digest == [0u8; 32] {
            gate_eth_refl_genesis_digest(&self.gate_address)
        } else {
            self.state.eth_refl_digest
        };
        let committee = if self.state.eth_sync_committee == [0u8; 32] { self.eth_genesis_committee } else { self.state.eth_sync_committee };
        let new = gate_eth_refl_digest(&self.gate_address, &self.eth_set.root(), self.eth_count);
        let mut gate_word = [0u8; 32];
        gate_word[12..].copy_from_slice(&self.gate_address);
        let mut count_word = [0u8; 32];
        count_word[24..].copy_from_slice(&self.eth_count.to_be_bytes());
        let mut slot_word = [0u8; 32];
        slot_word[24..].copy_from_slice(&self.eth_slot.to_be_bytes());
        let mut pv = Vec::with_capacity(9 * 32);
        for w in [&prior, &new, &gate_word, &self.eth_set.root(), &count_word, &slot_word, &[0x5e; 32], next_committee, &committee] {
            pv.extend_from_slice(w);
        }
        pv
    }

    fn write_prior_state(&self, w: &mut StreamWriter) {
        let s = &self.state;
        w.r32(&s.pool_root).u64(s.note_count).r32(&s.spent_root).u64(s.spent_count);
        w.u32(s.live.len() as u32);
        for (k, v, a, ak, b) in s.live.entries() {
            w.r32(k).r32(v).r32(a).r32(ak).u8(*b);
        }
        w.r32(&s.burn_root).u64(s.burn_count).u64(s.height).r32(&s.eth_refl_digest).r32(&s.eth_sync_committee);
        w.r32(&s.consumed_crossout_root).u64(s.consumed_crossout_count).u64(s.eth_finalized_slot);
    }

    fn append_note(&mut self, leaf: [u8; 32]) {
        self.notes.append(&leaf);
        self.note_leaves.push(leaf);
    }

    /// Writes the relay guest's stream for one batch of consecutive blocks starting at `anchor_height`, advancing the
    /// mirror, and returns the `ReflectionPV` bytes the guest must commit. Panics on any input the guest would refuse
    /// (an invalid header chain, an incomplete block, a bad witness commitment): the assembler never writes a stream for a
    /// batch that cannot be proved.
    pub fn assemble_relay(&mut self, w: &mut StreamWriter, next_committee: &[u8; 32], anchor_height: u64, blocks: &[Block]) -> Vec<u8> {
        assert!(!blocks.is_empty(), "a reflection batch needs at least one block");
        let cb = self.chain_binding;
        w.u64(self.gate_chain_id).bytes(&self.gate_address);
        self.write_prior_state(w);
        let prior_digest = self.state.digest();

        let eth_pv = self.eth_public_values(next_committee);
        w.bytes(&eth_pv);
        let eth = admit_gate_eth_proof(&mut self.state, &eth_pv, &self.eth_genesis_committee, &self.gate_address)
            .expect("assembler's own eth public values are admissible");

        let headers: Vec<&[u8]> = blocks.iter().map(|b| b.header.as_slice()).collect();
        let tip_hash = bitcoin::verify_header_chain(&headers).expect("valid Bitcoin header chain");
        let prev_hash: [u8; 32] = blocks[0].header[4..36].try_into().unwrap();
        assert_eq!(anchor_height, self.state.height + 1, "a batch must append exactly");
        w.u64(anchor_height).u32(blocks.len() as u32);
        for b in blocks {
            w.bytes(&b.header);
        }

        for (bi, block) in blocks.iter().enumerate() {
            let txids: Vec<[u8; 32]> = block.txs.iter().map(|t| bitcoin::compute_txid(t).expect("well-formed tx")).collect();
            assert_eq!(
                bitcoin::compute_merkle_root_checked(&txids),
                Some(bitcoin::extract_merkle_root(&block.header)),
                "block {bi}: txs are not the complete block"
            );
            assert!(bitcoin::is_coinbase(&block.txs[0]), "block {bi}: tx[0] is not a coinbase");
            let tx_refs: Vec<&[u8]> = block.txs.iter().map(|t| t.as_slice()).collect();
            let witness_committed = match bitcoin::verify_witness_commitment(&tx_refs) {
                Some(true) => true,
                Some(false) => panic!("block {bi}: witness commitment mismatch"),
                None => false,
            };
            w.u32(block.txs.len() as u32);
            for t in &block.txs {
                w.bytes(t);
            }
            self.state.height = anchor_height + bi as u64;
            for (ti, tx) in block.txs.iter().enumerate() {
                self.assemble_tx(w, &cb, tx, txids[ti], ti, witness_committed, &eth.crossout_set_root);
            }
        }

        encode_reflection_pv(
            &cb,
            &prior_digest,
            &self.state.digest(),
            &prev_hash,
            &tip_hash,
            self.state.height,
            &self.state.pool_root,
            &self.state.burn_root,
            eth.crossout_count,
            self.state.eth_finalized_slot,
        )
    }

    #[allow(clippy::too_many_arguments)]
    fn assemble_tx(&mut self, w: &mut StreamWriter, cb: &[u8; 32], tx: &[u8], txid: [u8; 32], ti: usize, witness_committed: bool, crossout_root: &[u8; 32]) {
        // The openings of the live vins, in vin order, exactly as `scan_tx_spends` will ask for them.
        let inputs = bitcoin::extract_inputs(tx).expect("tx inputs");
        let mut openings: Vec<([u8; 32], [u8; 32])> = Vec::new();
        for (t, v) in &inputs {
            let key = outpoint_key(t, *v);
            if self.state.live.get(&key).is_some() {
                openings.push(*self.openings.get(&key).expect("a live note has a recorded opening"));
            }
        }
        for (cx, cy) in &openings {
            w.r32(cx).r32(cy);
        }
        let mut it = openings.iter();
        let spends = scan_tx_spends(tx, &mut self.state.live, cb, || *it.next().expect("opening")).expect("vin scan");
        for s in &spends {
            self.openings.remove(&s.outpoint);
        }

        let env: Option<Vec<u8>> = if witness_committed && ti != 0 { bitcoin::extract_taproot_envelope(tx) } else { None };
        let burn = env.as_ref().and_then(|e| bitcoin::parse_burn_envelope(e));
        let cxfer_bound = env.as_ref().and_then(|e| bitcoin::parse_cxfer_bound_envelope_signed(e));

        for s in &spends {
            let (sv, sn, si, sp, snew) = imt_insert_or_dup(&self.spent, &s.nu);
            w.r32(&sv).r32(&sn).u64(si).path(&sp).path(&snew);
            if sv != s.nu {
                self.state.fold_spent(&s.nu, &sv, &sn, si, &sp, &snew).expect("spent-set fold");
                self.spent.insert(&s.nu);
            }
        }

        if let Some((b_asset, env_nu, env_dest, env_target, env_sig)) = &burn {
            if spends.len() == 1 && &spends[0].nu == env_nu && &spends[0].asset == b_asset && burn_envelope_authorized(&spends[0], cb, &env.as_ref().expect("burn implies env")[..bitcoin::BURN_BODY_LEN], env_sig) {
                let s = &spends[0];
                let src_leaf = match s.bound {
                    1 => btc_note_leaf_bound(&s.asset, &s.cx, &s.cy, &s.auth_key, cb),
                    0 => btc_note_leaf(&s.asset, &s.cx, &s.cy, &s.auth_key),
                    _ => panic!("unknown live-set generation domain"),
                };
                let burn_id = bridge_burn_id(BURN_SOURCE_REFLECTED, &s.prev_txid, s.prev_vout, &src_leaf, env_target);
                let (bk, bn, bv, bi, bp, bnew) = utxo_insert_or_dup(&self.burns, &burn_id);
                w.r32(&bk).r32(&bn).r32(&bv).u64(bi).path(&bp).path(&bnew);
                if bk != burn_id {
                    self.state.fold_burn(&burn_id, env_dest, &bk, &bn, &bv, bi, &bp, &bnew).expect("burn-set fold");
                    self.burns.insert(&burn_id, env_dest);
                }
            }
        }

        if let Some(((target, asset, kernel_sig, commitments, range_proof), body_len, auth_sigs)) = &cxfer_bound {
            let in_outpoints: Vec<([u8; 32], u32)> = spends.iter().map(|s| (s.prev_txid, s.prev_vout)).collect();
            let in_points: Vec<Point> = spends.iter().map(|s| from_affine_xy(&s.cx, &s.cy).expect("input xy")).collect();
            let in_assets: Vec<[u8; 32]> = spends.iter().map(|s| s.asset).collect();
            let canon_vouts: Option<Vec<u32>> = (0..commitments.len()).map(|i| canonical_output_vout(0x39, i, commitments.len())).collect();
            let output_auths: Option<Vec<[u8; 32]>> = canon_vouts.as_ref().and_then(|v| bound_output_auths(tx, v));
            if !spends.is_empty()
                && in_assets.iter().all(|a| a == asset)
                && target == cb
                && canon_vouts.is_some()
                && output_auths.is_some()
                && bitcoin::note_spends_bind_outputs(tx, &in_outpoints)
                && output_auths.as_ref().is_some_and(|oa| {
                    crate::gate_relay::bound_transfer_authorized(&spends, cb, &env.as_ref().expect("bound implies env")[..*body_len], auth_sigs, oa)
                })
                && verify_cxfer_conservation(asset, &in_outpoints, &in_points, commitments, range_proof, kernel_sig)
            {
                let vouts = canon_vouts.unwrap();
                let output_auths = output_auths.unwrap();
                let mut paths: Vec<Vec<[u8; 32]>> = Vec::new();
                for (i, c) in commitments.iter().enumerate() {
                    let leaf = reflected_note_leaf_bound(asset, c, &output_auths[i], cb).expect("output commitment on curve");
                    let path = self.notes.append_path();
                    w.path(&path);
                    paths.push(path);
                    self.append_note(leaf);
                }
                self.state
                    .fold_cxfer_bound_conservation_checked(asset, cb, &in_outpoints, &in_points, &in_assets, &txid, commitments, &paths, &vouts, &output_auths, range_proof, kernel_sig)
                    .expect("cxfer-bound fold");
                for (i, c) in commitments.iter().enumerate() {
                    let _ = commitment_hash_compressed(c).expect("on curve");
                    self.openings.insert(outpoint_key(&txid, vouts[i]), compressed_xy(c).expect("on curve"));
                }
            }
        }

        if let Some((co_asset, claim_id, cx, cy, _owner, units)) = env.as_ref().and_then(|e| bitcoin::parse_crossout_mint_envelope(e)) {
            let dest_auth_key = bitcoin::output_p2tr_xonly(tx, 0).unwrap_or([0u8; 32]);
            let dest_commitment = btc_note_leaf(&co_asset, &cx, &cy, &dest_auth_key);
            let co = EthCrossOut { claim_id, dest_chain: DEST_CHAIN_BITCOIN, dest_commitment, asset_id: co_asset, units };
            let leaf = eth_crossout_leaf(&co);
            let eth_leaves = imt_leaves(&self.eth_set);
            let (is_member, m_next, m_low_value, m_index, m_path) = match self.eth_set.links().iter().position(|(v, _)| *v == leaf) {
                Some(i) => (1u32, self.eth_set.links()[i].1, [0u8; 32], i as u64, keccak_path(&eth_leaves, i as u64)),
                None => {
                    let (li, lv, ln) = self.eth_set.non_membership_low(&leaf).expect("eth set straddling low");
                    (0u32, ln, lv, li as u64, keccak_path(&eth_leaves, li as u64))
                }
            };
            w.u32(is_member).r32(&m_next).r32(&m_low_value).u64(m_index).path(&m_path);
            let note_path = self.notes.append_path();
            w.path(&note_path);
            let (clv, cln, cli, clp, cnp) = imt_insert_or_dup(&self.consumed, &claim_id);
            w.r32(&clv).r32(&cln).u64(cli).path(&clp).path(&cnp);
            let before = self.state.note_count;
            let _ = self.state.fold_crossout(
                &co_asset, &claim_id, &cx, &cy, units, is_member != 0, &m_next, &m_low_value, m_index, &m_path, crossout_root, &txid, 0,
                &dest_auth_key, &note_path, &clv, &cln, cli, &clp, &cnp,
            );
            if self.state.note_count == before + 1 {
                self.append_note(dest_commitment);
                self.consumed.insert(&claim_id);
                self.openings.insert(outpoint_key(&txid, 0), (cx, cy));
            }
        }
    }

    /// The mint witnesses for these burns against the CURRENT mirror (call after the relay batch that folded the burns).
    pub fn mint_witnesses(&self, reqs: &[BurnRequest]) -> Vec<MintWitness> {
        let cb = self.chain_binding;
        let burn_leaves = self.burns.leaves();
        reqs.iter()
            .map(|r| {
                let src_leaf = match r.bound {
                    1 => btc_note_leaf_bound(&r.asset, &r.cx, &r.cy, &r.auth_key, &cb),
                    _ => btc_note_leaf(&r.asset, &r.cx, &r.cy, &r.auth_key),
                };
                let note_index = self.note_leaves.iter().position(|l| *l == src_leaf).expect("burned note is in the note tree") as u64;
                let burn_id = bridge_burn_id(BURN_SOURCE_REFLECTED, &r.spent_txid, r.spent_vout, &src_leaf, &cb);
                let (burn_index, burn_next, _v) = self.burns.membership(&burn_id).expect("the burn was folded");
                MintWitness {
                    spent_txid: r.spent_txid, spent_vout: r.spent_vout, asset: r.asset, cx: r.cx, cy: r.cy, auth_key: r.auth_key,
                    bound: r.bound, target: cb, total_units: r.total_units, blinding: r.blinding, units_out: r.units_out, inner: r.inner,
                    memo_hash: r.memo_hash,
                    fee_to: r.fee_to,
                    note_index,
                    note_path: keccak_path(&self.note_leaves, note_index),
                    burn_next,
                    burn_index: burn_index as u64,
                    burn_path: keccak_path(&burn_leaves, burn_index as u64),
                }
            })
            .collect()
    }

    /// The mint guest's stream for these burns, against the roots the relay last committed.
    pub fn assemble_mints(&self, w: &mut StreamWriter, reqs: &[BurnRequest]) -> Vec<MintWitness> {
        let ws = self.mint_witnesses(reqs);
        write_mint_stream(w, self.gate_chain_id, &self.gate_address, &self.state.burn_root, &self.state.pool_root, &ws);
        ws
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::bitcoin::{compute_merkle_root_checked, double_sha256};
    use crate::gate_mint::{encode_mint_pv, gate_dest_commitment, memo_hash, run_mint};
    use crate::gate_relay::run_relay;
    use crate::gate_stream::{Item, StreamReader};
    use crate::{nullifier, pedersen_commit_xy};

    const GATE: [u8; 20] = [0x5e; 20];
    const CHAIN: u64 = 1;
    const GENESIS_COMMITTEE: [u8; 32] = [0xc0; 32];
    const ASSET: [u8; 32] = [0x11; 32];
    /// The x-only public key of the secret `[0x44; 32]` (`AUTH_SEED`): a note homed at `AUTH` can be burned only by a
    /// signature from that secret.
    const AUTH_SEED: [u8; 32] = [0x44; 32];
    const AUTH: [u8; 32] = [
        0x2c, 0x0b, 0x7c, 0xf9, 0x53, 0x24, 0xa0, 0x7d, 0x05, 0x39, 0x8b, 0x24, 0x01, 0x74, 0xdc, 0x0c, 0x2b, 0xe4, 0x44, 0xd9, 0x6b,
        0x15, 0x9a, 0xa6, 0xc7, 0xf7, 0xb1, 0xe6, 0x68, 0x68, 0x09, 0x91,
    ];
    const UNITS: u64 = 1000;
    /// The discovery memo the burners in these scenarios pin (a recipient's ciphertext; only its hash enters the proofs).
    const PINNED_MEMO: [u8; 40] = [0x5a; 40];
    /// The fee recipient the burners in these scenarios name.
    const FEE_TO: [u8; 20] = [0xfe; 20];

    fn varint(n: usize) -> Vec<u8> {
        if n < 0xfd {
            vec![n as u8]
        } else {
            let mut v = vec![0xfd];
            v.extend_from_slice(&(n as u16).to_le_bytes());
            v
        }
    }

    /// A segwit tx spending `inputs` (no scriptSig), paying `outputs`, whose first input carries a Taproot script-path
    /// witness holding `payload` as a TACIT envelope (or a plain 1-item witness when there is none).
    fn tx(inputs: &[([u8; 32], u32)], outputs: &[(u64, Vec<u8>)], payload: Option<&[u8]>) -> Vec<u8> {
        tx_keyed(inputs, outputs, payload, &[0u8; 32])
    }

    /// [`tx`] with the x-only key the first input's envelope script commits to (`<key> OP_CHECKSIG OP_FALSE OP_IF ...`),
    /// i.e. the key that must have signed that input for the tx to be valid on Bitcoin.
    fn tx_keyed(inputs: &[([u8; 32], u32)], outputs: &[(u64, Vec<u8>)], payload: Option<&[u8]>, script_key: &[u8; 32]) -> Vec<u8> {
        let mut t = vec![0x02, 0, 0, 0, 0x00, 0x01];
        t.extend(varint(inputs.len()));
        for (txid, vout) in inputs {
            t.extend_from_slice(txid);
            t.extend_from_slice(&vout.to_le_bytes());
            t.push(0x00);
            t.extend_from_slice(&[0xfd, 0xff, 0xff, 0xff]);
        }
        t.extend(varint(outputs.len()));
        for (v, spk) in outputs {
            t.extend_from_slice(&v.to_le_bytes());
            t.extend(varint(spk.len()));
            t.extend_from_slice(spk);
        }
        for i in 0..inputs.len() {
            match (i, payload) {
                (0, Some(p)) => {
                    let mut script = vec![0x20];
                    script.extend_from_slice(script_key);
                    script.extend_from_slice(&[0xac, 0x00, 0x63, 0x05]);
                    script.extend_from_slice(b"TACIT");
                    script.extend_from_slice(&[0x01, 0x01, 0x4d, (p.len() & 0xff) as u8, (p.len() >> 8) as u8]);
                    script.extend_from_slice(p);
                    script.push(0x68);
                    t.push(0x03);
                    t.push(0x40);
                    t.extend_from_slice(&[0u8; 0x40]);
                    t.extend(varint(script.len()));
                    t.extend_from_slice(&script);
                    t.push(0x21);
                    t.extend_from_slice(&[0xc0; 0x21]);
                }
                _ => {
                    t.push(0x01);
                    t.push(0x40);
                    t.extend_from_slice(&[0u8; 0x40]);
                }
            }
        }
        t.extend_from_slice(&[0u8; 4]);
        t
    }

    fn p2tr(key: &[u8; 32]) -> Vec<u8> {
        let mut s = vec![0x51, 0x20];
        s.extend_from_slice(key);
        s
    }

    /// A SegWit coinbase committing the BIP141 witness root of `others` (the non-coinbase txs, in order).
    fn coinbase(height: u8, others: &[Vec<u8>]) -> Vec<u8> {
        let mut wtxids = vec![[0u8; 32]];
        wtxids.extend(others.iter().map(|t| double_sha256(t)));
        let root = compute_merkle_root_checked(&wtxids).expect("witness root");
        let mut pre = [0u8; 64];
        pre[..32].copy_from_slice(&root);
        let commitment = double_sha256(&pre); // reserved value = 32 zero bytes
        let mut spk = vec![0x6a, 0x24, 0xaa, 0x21, 0xa9, 0xed];
        spk.extend_from_slice(&commitment);
        let mut t = vec![0x01, 0, 0, 0, 0x00, 0x01, 0x01];
        t.extend_from_slice(&[0u8; 32]);
        t.extend_from_slice(&[0xff, 0xff, 0xff, 0xff]);
        t.extend_from_slice(&[0x02, 0x01, height]); // scriptSig: a 1-byte push of the height
        t.extend_from_slice(&[0xff, 0xff, 0xff, 0xff]);
        t.push(0x02);
        t.extend_from_slice(&5_000_000_000u64.to_le_bytes());
        t.extend_from_slice(&[0x01, 0x51]);
        t.extend_from_slice(&0u64.to_le_bytes());
        t.extend(varint(spk.len()));
        t.extend_from_slice(&spk);
        t.extend_from_slice(&[0x01, 0x20]); // witness: one item, the 32-byte reserved value
        t.extend_from_slice(&[0u8; 32]);
        t.extend_from_slice(&[0u8; 4]);
        t
    }

    /// Mines a block at easy difficulty over `others`, linking to `prev` (a hash).
    fn block(prev: [u8; 32], height: u8, others: Vec<Vec<u8>>) -> (Block, [u8; 32]) {
        let mut txs = vec![coinbase(height, &others)];
        txs.extend(others);
        let txids: Vec<[u8; 32]> = txs.iter().map(|t| bitcoin::compute_txid(t).unwrap()).collect();
        let merkle = compute_merkle_root_checked(&txids).unwrap();
        let mut h = [0u8; 80];
        h[0..4].copy_from_slice(&1u32.to_le_bytes());
        h[4..36].copy_from_slice(&prev);
        h[36..68].copy_from_slice(&merkle);
        h[68..72].copy_from_slice(&1_700_000_000u32.to_le_bytes());
        h[72..76].copy_from_slice(&0x1f7fffffu32.to_le_bytes());
        for nonce in 0u32..5_000_000 {
            h[76..80].copy_from_slice(&nonce.to_le_bytes());
            if bitcoin::verify_header_chain(&[&h[..]]).is_some() {
                return (Block { header: h.to_vec(), txs }, double_sha256(&h));
            }
        }
        panic!("no PoW nonce");
    }

    fn mint_env(claim: &[u8; 32], cx: &[u8; 32], cy: &[u8; 32], units: u64) -> Vec<u8> {
        let mut e = vec![0x6F];
        e.extend_from_slice(&ASSET);
        e.extend_from_slice(claim);
        e.extend_from_slice(cx);
        e.extend_from_slice(cy);
        e.extend_from_slice(&[0u8; 32]);
        e.extend_from_slice(&units.to_be_bytes());
        e
    }

    /// The 161-byte body of a 0x2B burn envelope (everything the owner signs).
    fn burn_body(asset: &[u8; 32], nu: &[u8; 32], dest: &[u8; 32], target: &[u8; 32]) -> Vec<u8> {
        let mut e = vec![0x2B];
        e.extend_from_slice(asset);
        e.extend_from_slice(&[0x99; 32]); // bitcoinPoolRoot field (not consumed by the fold)
        e.extend_from_slice(nu);
        e.extend_from_slice(dest);
        e.extend_from_slice(target);
        e
    }

    /// A 225-byte burn envelope: `body`, then a BIP-340 signature by `signer_seed`'s key over the burn of outpoint
    /// `(txid, vout)` on the deployment `msg_cb`.
    fn sign_burn(body: &[u8], msg_cb: &[u8; 32], txid: &[u8; 32], vout: u32, signer_seed: &[u8; 32]) -> Vec<u8> {
        let msg = crate::burn_auth_message(msg_cb, body, txid, vout);
        let (_px, sig) = crate::test_bip340_sign(signer_seed, &[0x07; 32], &msg);
        let mut e = body.to_vec();
        e.extend_from_slice(&sig);
        e
    }

    /// The note's owner burns outpoint `(txid, 0)`: signed with `AUTH_SEED`, for the deployment `target`.
    fn burn_env(nu: &[u8; 32], dest: &[u8; 32], target: &[u8; 32], txid: &[u8; 32]) -> Vec<u8> {
        sign_burn(&burn_body(&ASSET, nu, dest, target), target, txid, 0, &AUTH_SEED)
    }

    struct Scenario {
        asm: GateAssembler,
        claim: [u8; 32],
        cx: [u8; 32],
        cy: [u8; 32],
        mint_txid: [u8; 32],
        tip: [u8; 32],
        relay_streams: Vec<(Vec<Item>, Vec<u8>)>,
    }

    fn replay_relay(items: Vec<Item>, expect_pv: &[u8]) {
        let mut r = StreamReader::new(items);
        let got = run_relay(&mut r, &GENESIS_COMMITTEE);
        assert_eq!(r.verified_eth_pvs.len(), 1, "the guest asked for exactly one eth-proof recursion");
        r.finish();
        assert_eq!(got, expect_pv, "the guest's committed ReflectionPV equals the assembler's prediction");
    }

    /// Cycle 1: an Ethereum cross-out (in the eth set) is minted on Bitcoin by a 0x6F tx.
    fn minted() -> Scenario {
        let mut asm = GateAssembler::new(CHAIN, GATE, GENESIS_COMMITTEE, 100);
        let (cx, cy) = pedersen_commit_xy(UNITS, &[0u8; 32]);
        let claim = [0x77u8; 32];
        let dest_commitment = btc_note_leaf(&ASSET, &cx, &cy, &AUTH);
        asm.add_ethereum_crossout(&EthCrossOut { claim_id: claim, dest_chain: DEST_CHAIN_BITCOIN, dest_commitment, asset_id: ASSET, units: UNITS });
        let mint_tx = tx(&[([0x01; 32], 0)], &[(546, p2tr(&AUTH))], Some(&mint_env(&claim, &cx, &cy, UNITS)));
        let mint_txid = bitcoin::compute_txid(&mint_tx).unwrap();
        let (b101, tip) = block([0xaa; 32], 101, vec![mint_tx]);
        let mut w = StreamWriter::new();
        let pv = asm.assemble_relay(&mut w, &[0xc1; 32], 101, &[b101]);
        replay_relay(w.items.clone(), &pv);
        Scenario { asm, claim, cx, cy, mint_txid, tip, relay_streams: vec![(w.items, pv)] }
    }

    #[test]
    fn a_crossout_mint_folds_and_the_stream_replays_to_the_predicted_values() {
        let sc = minted();
        assert_eq!(sc.asm.state.note_count, 1, "the cross-out minted exactly one note");
        assert_eq!(sc.asm.state.live.len(), 1);
        assert_eq!(sc.asm.state.crossouts_folded(), 1);
        assert_eq!(sc.asm.state.height, 101);
        // mirror invariant: the assembler's accumulators agree with the guest-fold state
        assert_eq!(sc.asm.notes.root(), sc.asm.state.pool_root);
        assert_eq!(sc.asm.consumed.root(), sc.asm.state.consumed_crossout_root);
    }

    #[test]
    fn the_whole_round_trip_cross_out_burn_then_mint_replays_end_to_end() {
        let mut sc = minted();
        let cb = sc.asm.chain_binding;
        let inner = [0x2au8; 32];
        let units_out = 900u64;
        // The holder burns the minted note (an input spending its outpoint, a 0x2B envelope pinning inner + unitsOut).
        let src_leaf = btc_note_leaf(&ASSET, &sc.cx, &sc.cy, &AUTH);
        let nu = nullifier(&src_leaf);
        let burn_tx = tx(&[(sc.mint_txid, 0)], &[(546, p2tr(&[0x55; 32]))], Some(&burn_env(&nu, &gate_dest_commitment(&inner, units_out, &memo_hash(&PINNED_MEMO), &FEE_TO), &cb, &sc.mint_txid)));
        let burn_txid = bitcoin::compute_txid(&burn_tx).unwrap();
        let (b102, _tip2) = block(sc.tip, 102, vec![burn_tx]);
        let mut w2 = StreamWriter::new();
        let pv2 = sc.asm.assemble_relay(&mut w2, &[0xc2; 32], 102, &[b102]);
        replay_relay(w2.items.clone(), &pv2);
        assert_eq!(sc.asm.state.live.len(), 0, "the burned note is retired");
        assert_eq!(sc.asm.state.spent_count, 2, "its nullifier is in the spent set");
        assert_eq!(sc.asm.state.burn_count, 2, "and the burn is recorded");
        assert_eq!(sc.asm.burns.root(), sc.asm.state.burn_root);
        assert_eq!(sc.asm.spent.root(), sc.asm.state.spent_root);

        // The mint proof for that burn, against the roots the relay just committed.
        let req = BurnRequest {
            spent_txid: sc.mint_txid, spent_vout: 0, asset: ASSET, cx: sc.cx, cy: sc.cy, auth_key: AUTH, bound: 0,
            total_units: UNITS, blinding: [0u8; 32], units_out, inner, memo_hash: memo_hash(&PINNED_MEMO), fee_to: FEE_TO,
        };
        let mut w3 = StreamWriter::new();
        let ws = sc.asm.assemble_mints(&mut w3, &[req]);
        let mut r = StreamReader::new(w3.items);
        let mint_pv = run_mint(&mut r);
        r.finish();
        let burn_id = bridge_burn_id(BURN_SOURCE_REFLECTED, &sc.mint_txid, 0, &src_leaf, &cb);
        let minted = crate::gate_mint::Minted { bridge_id: ASSET, burn_id, units_out, fee: UNITS - units_out, inner, memo_hash: memo_hash(&PINNED_MEMO), fee_to: FEE_TO };
        assert_eq!(mint_pv, encode_mint_pv(&cb, &sc.asm.state.burn_root, &sc.asm.state.pool_root, &[minted]));
        assert_eq!(ws.len(), 1);
        // the mint PV's roots are the relay PV's committed roots (what the gate cross-checks on-chain)
        assert_eq!(&pv2[6 * 32..7 * 32], &sc.asm.state.pool_root, "ReflectionPV.bitcoinPoolRoot");
        assert_eq!(&pv2[7 * 32..8 * 32], &sc.asm.state.burn_root, "ReflectionPV.bitcoinBurnRoot");
        let _ = burn_txid;
        // emitted for the Foundry cross-check: REAL guest outputs of this scenario (generated, never hand-copied)
        if let Ok(dir) = std::env::var("EMIT_GATE_PV_DIR") {
            let hex = |b: &[u8]| b.iter().map(|x| format!("{x:02x}")).collect::<String>();
            std::fs::write(format!("{dir}/relay-pv.hex"), hex(&pv2)).unwrap();
            std::fs::write(format!("{dir}/mint-pv-roundtrip.hex"), hex(&mint_pv)).unwrap();
        }
    }

    #[test]
    fn the_duplicate_witness_forms_satisfy_the_checks_the_guest_asserts() {
        use crate::{imt_membership, utxo_membership};
        let mut spent = ImtAccumulator::new();
        spent.insert(&[0x40; 32]);
        let (v, n, i, p, np) = imt_insert_or_dup(&spent, &[0x40; 32]);
        assert_eq!(v, [0x40; 32], "a present key is reported as the duplicate form (low_value == key)");
        assert!(imt_membership(&spent.root(), &[0x40; 32], &n, i, &p), "and proves membership against the root");
        assert_eq!(np, zero_path());
        let (v2, ..) = imt_insert_or_dup(&spent, &[0x41; 32]);
        assert_ne!(v2, [0x41; 32], "an absent key is a straddling insert");
        let mut burns = UtxoAccumulator::new();
        burns.insert(&[0x50; 32], &[0xde; 32]);
        let (k, next, value, idx, path, _np) = utxo_insert_or_dup(&burns, &[0x50; 32]);
        assert_eq!(k, [0x50; 32]);
        assert!(utxo_membership(&burns.root(), &[0x50; 32], &next, &value, idx, &path));
        assert_eq!(value, [0xde; 32]);
    }

    #[test]
    fn the_relay_commits_the_ethereum_finalized_slot_as_its_last_word() {
        let mut sc = minted();
        let before = sc.asm.state.eth_finalized_slot;
        assert_eq!(before, 1, "the first cycle attested slot 1");
        sc.asm.eth_slot = 9_876_543;
        let (blk, _t) = block(sc.tip, 102, vec![]);
        let mut w = StreamWriter::new();
        let pv = sc.asm.assemble_relay(&mut w, &[0xc2; 32], 102, &[blk]);
        // the guest, replayed from the stream, commits exactly these bytes
        replay_relay(w.items, &pv);
        assert_eq!(pv.len(), 10 * 32, "ReflectionPV is ten static words");
        let mut want = [0u8; 32];
        want[24..].copy_from_slice(&9_876_543u64.to_be_bytes());
        assert_eq!(&pv[9 * 32..], &want, "the last word is the attested finalized slot, big-endian");
        assert_eq!(sc.asm.state.eth_finalized_slot, 9_876_543, "and it is the scan's slot");
        // the nine earlier words keep their positions
        assert_eq!(&pv[6 * 32..7 * 32], &sc.asm.state.pool_root);
        assert_eq!(&pv[7 * 32..8 * 32], &sc.asm.state.burn_root);
        assert_eq!(&pv[8 * 32..9 * 32][24..], &sc.asm.eth_count.to_be_bytes(), "crossOutCount stays word 8");
    }

    #[test]
    fn a_replayed_or_fake_mint_folds_nothing_and_still_replays() {
        let mut sc = minted();
        // a SECOND 0x6F for the same claim (replay) and a 0x6F for a claim the eth lane never recorded (fake)
        let replay_tx = tx(&[([0x02; 32], 0)], &[(546, p2tr(&AUTH))], Some(&mint_env(&sc.claim, &sc.cx, &sc.cy, UNITS)));
        let fake_tx = tx(&[([0x03; 32], 0)], &[(546, p2tr(&AUTH))], Some(&mint_env(&[0x88; 32], &sc.cx, &sc.cy, UNITS)));
        let (blk, _t) = block(sc.tip, 102, vec![replay_tx, fake_tx]);
        let mut w = StreamWriter::new();
        let before = (sc.asm.state.note_count, sc.asm.state.live.len());
        let pv = sc.asm.assemble_relay(&mut w, &[0xc2; 32], 102, &[blk]);
        replay_relay(w.items, &pv);
        assert_eq!((sc.asm.state.note_count, sc.asm.state.live.len()), before, "neither the replay nor the fake minted a note");
        assert_eq!(sc.asm.state.crossouts_folded(), 1);
    }

    #[test]
    fn a_plain_spend_of_a_pool_note_retires_it() {
        let mut sc = minted();
        let spend = tx(&[(sc.mint_txid, 0)], &[(546, p2tr(&[0x66; 32]))], None); // no envelope at all
        let (blk, _t) = block(sc.tip, 102, vec![spend]);
        let mut w = StreamWriter::new();
        let pv = sc.asm.assemble_relay(&mut w, &[0xc2; 32], 102, &[blk]);
        replay_relay(w.items, &pv);
        assert_eq!(sc.asm.state.live.len(), 0, "an ordinary Bitcoin spend still retires the tracked note (fail-closed)");
        assert_eq!(sc.asm.state.spent_count, 2);
        assert_eq!(sc.asm.state.burn_count, 1, "and it recorded no burn");
    }

    #[test]
    fn the_mint_is_refused_for_a_burn_that_pinned_other_units_or_a_note_it_does_not_own() {
        let mut sc = minted();
        let cb = sc.asm.chain_binding;
        let src_leaf = btc_note_leaf(&ASSET, &sc.cx, &sc.cy, &AUTH);
        let burn_tx = tx(&[(sc.mint_txid, 0)], &[(546, p2tr(&[0x55; 32]))], Some(&burn_env(&nullifier(&src_leaf), &gate_dest_commitment(&[0x2a; 32], 900, &memo_hash(&PINNED_MEMO), &FEE_TO), &cb, &sc.mint_txid)));
        let (b102, _t) = block(sc.tip, 102, vec![burn_tx]);
        sc.asm.assemble_relay(&mut StreamWriter::new(), &[0xc2; 32], 102, &[b102]);
        let good = BurnRequest {
            spent_txid: sc.mint_txid, spent_vout: 0, asset: ASSET, cx: sc.cx, cy: sc.cy, auth_key: AUTH, bound: 0,
            total_units: UNITS, blinding: [0u8; 32], units_out: 900, inner: [0x2a; 32], memo_hash: memo_hash(&PINNED_MEMO), fee_to: FEE_TO,
        };
        for (name, bad) in [
            ("other units than pinned", BurnRequest { units_out: 901, ..good.clone() }),
            ("other inner than pinned", BurnRequest { inner: [0x2b; 32], ..good.clone() }),
            ("memo stripped (empty) though one was pinned", BurnRequest { memo_hash: memo_hash(&[]), ..good.clone() }),
            ("memo swapped for another", BurnRequest { memo_hash: memo_hash(&[0x5b; 40]), ..good.clone() }),
            ("fee recipient swapped for the submitter", BurnRequest { fee_to: [0x01; 20], ..good.clone() }),
            ("fee recipient opened to anyone", BurnRequest { fee_to: [0u8; 20], ..good.clone() }),
            ("wrong blinding (cannot open)", BurnRequest { blinding: [0x01; 32], ..good.clone() }),
        ] {
            let mut w = StreamWriter::new();
            sc.asm.assemble_mints(&mut w, &[bad]);
            let r = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| run_mint(&mut StreamReader::new(w.items))));
            assert!(r.is_err(), "{name}: the mint guest must refuse");
        }
    }

    #[test]
    #[should_panic(expected = "guest wanted")]
    fn a_stream_with_an_item_of_the_wrong_type_is_caught_at_that_item() {
        let sc = minted();
        let (mut items, pv) = sc.relay_streams[0].clone();
        // item 0 chain id (u64), 1 gate address, 2 pool_root (r32), 3 note_count (a u64): make that one a u32
        assert!(matches!(items[3], Item::U64(_)));
        items[3] = Item::U32(0);
        replay_relay(items, &pv);
    }

    #[test]
    #[should_panic(expected = "underrun")]
    fn a_truncated_stream_is_caught() {
        let sc = minted();
        let (mut items, pv) = sc.relay_streams[0].clone();
        items.truncate(items.len() - 1);
        replay_relay(items, &pv);
    }

    #[test]
    #[should_panic(expected = "unread")]
    fn a_stream_with_a_trailing_item_is_caught() {
        let sc = minted();
        let (mut items, pv) = sc.relay_streams[0].clone();
        items.push(Item::U8(0));
        replay_relay(items, &pv);
    }

    #[test]
    #[should_panic(expected = "not the complete block")]
    fn a_block_with_a_tx_dropped_is_refused() {
        let sc = minted();
        let (mut items, pv) = sc.relay_streams[0].clone();
        // find the n_tx item (U32(2): coinbase + the mint) and claim only the coinbase, dropping the mint tx from the block
        let i = items.iter().position(|it| *it == Item::U32(2)).expect("n_tx");
        items[i] = Item::U32(1);
        items.remove(i + 2); // the dropped tx's bytes
        replay_relay(items, &pv);
    }

    fn tampered(f: impl FnOnce(&mut Vec<Item>)) -> (Vec<Item>, Vec<u8>) {
        let sc = minted();
        let (mut items, pv) = sc.relay_streams[0].clone();
        f(&mut items);
        (items, pv)
    }

    #[test]
    #[should_panic(expected = "reflection must append exactly")]
    fn a_batch_that_does_not_start_right_after_the_last_reflected_block_is_refused() {
        let (items, pv) = tampered(|it| {
            let i = it.iter().position(|x| *x == Item::U64(101)).expect("anchor height");
            it[i] = Item::U64(102);
        });
        replay_relay(items, &pv);
    }

    #[test]
    #[should_panic(expected = "invalid Bitcoin header chain")]
    fn a_header_without_proof_of_work_is_refused() {
        let (items, pv) = tampered(|it| {
            let i = it.iter().position(|x| matches!(x, Item::Bytes(b) if b.len() == 80)).expect("header");
            if let Item::Bytes(h) = &mut it[i] {
                h[72..76].copy_from_slice(&0x1d00ffffu32.to_le_bytes()); // mainnet-genesis difficulty: the mined nonce no longer meets it
            }
        });
        replay_relay(items, &pv);
    }

    #[test]
    #[should_panic(expected = "witness commitment mismatch")]
    fn a_block_whose_witnesses_were_swapped_is_refused() {
        let (items, pv) = tampered(|it| {
            let i = it
                .iter()
                .position(|x| matches!(x, Item::Bytes(b) if b.windows(5).any(|w| w == b"TACIT")))
                .expect("the envelope tx");
            if let Item::Bytes(t) = &mut it[i] {
                let n = t.len();
                t[n - 6] ^= 1; // a witness byte (the last control-block byte): the txid is unchanged, the wtxid is not
            }
        });
        replay_relay(items, &pv);
    }

    #[test]
    #[should_panic(expected = "ethGate is not this deployment")]
    fn an_eth_proof_for_another_gate_is_refused() {
        let (items, pv) = tampered(|it| {
            let i = it.iter().position(|x| matches!(x, Item::Bytes(b) if b.len() == 9 * 32)).expect("eth pv");
            if let Item::Bytes(b) = &mut it[i] {
                b[2 * 32 + 31] ^= 1;
            }
        });
        replay_relay(items, &pv);
    }

    #[test]
    fn a_wrong_resume_state_cannot_be_proved() {
        // The handed pool_root is not the genesis one: the note-append witness no longer verifies against it, so the guest
        // aborts mid-fold and NO proof exists. (Had it folded nothing it would commit a priorDigest the gate rejects.)
        let sc = minted();
        let (mut items, _pv) = sc.relay_streams[0].clone();
        items[2] = Item::Bytes(vec![0xee; 32]);
        let r = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| run_relay(&mut StreamReader::new(items), &GENESIS_COMMITTEE)));
        assert!(r.is_err());
    }

    /// Two cross-outs mint byte-identical notes (same asset, commitment and key) at different outpoints, so they share a
    /// nullifier; one tx then spends both. Returns the spend cycle's stream, its predicted PV and the shared note's parts.
    fn shared_nullifier_scenario() -> (Vec<Item>, Vec<u8>, [u8; 32], [u8; 32]) {
        let mut asm = GateAssembler::new(CHAIN, GATE, GENESIS_COMMITTEE, 100);
        let (cx, cy) = pedersen_commit_xy(UNITS, &[0u8; 32]);
        let dest = btc_note_leaf(&ASSET, &cx, &cy, &AUTH);
        for claim in [[0x71u8; 32], [0x72u8; 32]] {
            asm.add_ethereum_crossout(&EthCrossOut { claim_id: claim, dest_chain: DEST_CHAIN_BITCOIN, dest_commitment: dest, asset_id: ASSET, units: UNITS });
        }
        let m1 = tx(&[([0x01; 32], 0)], &[(546, p2tr(&AUTH))], Some(&mint_env(&[0x71; 32], &cx, &cy, UNITS)));
        let m2 = tx(&[([0x02; 32], 0)], &[(546, p2tr(&AUTH))], Some(&mint_env(&[0x72; 32], &cx, &cy, UNITS)));
        let (t1, t2) = (bitcoin::compute_txid(&m1).unwrap(), bitcoin::compute_txid(&m2).unwrap());
        let (b101, tip) = block([0xaa; 32], 101, vec![m1, m2]);
        let mut w = StreamWriter::new();
        let pv = asm.assemble_relay(&mut w, &[0xc1; 32], 101, &[b101]);
        replay_relay(w.items, &pv);
        assert_eq!(asm.state.live.len(), 2);
        let both = tx(&[(t1, 0), (t2, 0)], &[(546, p2tr(&[0x66; 32]))], None);
        let (b102, _t) = block(tip, 102, vec![both]);
        let mut w2 = StreamWriter::new();
        let pv2 = asm.assemble_relay(&mut w2, &[0xc2; 32], 102, &[b102]);
        assert_eq!(asm.state.live.len(), 0);
        assert_eq!(asm.state.spent_count, 2, "the shared nullifier entered the spent set exactly once");
        (w2.items, pv2, cx, nullifier(&dest))
    }

    #[test]
    fn two_notes_sharing_a_nullifier_spent_together_use_the_duplicate_form_and_replay() {
        let (items, pv2, _cx, _nu) = shared_nullifier_scenario();
        // (cycle 1 replayed inside the scenario; the second cycle resumes from the state its stream carries)
        let mut asm_state_check = StreamReader::new(items);
        let got = run_relay(&mut asm_state_check, &GENESIS_COMMITTEE);
        asm_state_check.finish();
        assert_eq!(got, pv2);
    }

    #[test]
    #[should_panic(expected = "claimed-duplicate nu is not a member")]
    fn a_false_duplicate_claim_for_a_fresh_nullifier_aborts_the_proof() {
        // A prover that says "this nullifier is already spent" for a FIRST spend would silently drop it from the spent set.
        let (mut items, _pv, cx, nu) = shared_nullifier_scenario();
        let i = items.iter().position(|x| *x == Item::Bytes(cx.to_vec())).expect("first opening");
        // openings of both vins come first (cx, cy, cx, cy); the first spend's insert witness starts right after, at i + 4
        items[i + 4] = Item::Bytes(nu.to_vec()); // low_value := nu
        // the SECOND spend is the genuine duplicate; make the FIRST one lie by also keeping its tail: only the first claim matters
        run_relay(&mut StreamReader::new(items), &GENESIS_COMMITTEE);
    }

    #[test]
    #[should_panic(expected = "claimed-duplicate burnId is not a member")]
    fn a_false_duplicate_claim_for_a_fresh_burn_aborts_the_proof() {
        let mut sc = minted();
        let cb = sc.asm.chain_binding;
        let src_leaf = btc_note_leaf(&ASSET, &sc.cx, &sc.cy, &AUTH);
        let burn_tx = tx(&[(sc.mint_txid, 0)], &[(546, p2tr(&[0x55; 32]))], Some(&burn_env(&nullifier(&src_leaf), &gate_dest_commitment(&[0x2a; 32], 900, &memo_hash(&PINNED_MEMO), &FEE_TO), &cb, &sc.mint_txid)));
        let (blk, _t) = block(sc.tip, 102, vec![burn_tx]);
        let mut w = StreamWriter::new();
        sc.asm.assemble_relay(&mut w, &[0xc2; 32], 102, &[blk]);
        let burn_id = bridge_burn_id(BURN_SOURCE_REFLECTED, &sc.mint_txid, 0, &src_leaf, &cb);
        let mut items = w.items;
        let i = items.iter().position(|x| *x == Item::Bytes(sc.cx.to_vec())).expect("the spend's opening");
        // opening (cx, cy), then the spent insert (sv, sn, si, 32 path, 32 new path), then the burn witness's first item
        assert!(matches!(items[i + 2 + 3 + 64], Item::Bytes(_)));
        items[i + 2 + 3 + 64] = Item::Bytes(burn_id.to_vec()); // low_key := burn_id, the duplicate claim
        run_relay(&mut StreamReader::new(items), &GENESIS_COMMITTEE);
    }

    #[test]
    fn a_burn_envelope_naming_another_nullifier_folds_no_burn_but_the_spend_still_retires_the_note() {
        let mut sc = minted();
        let cb = sc.asm.chain_binding;
        // hostile but canonical: the 0x2B names a nullifier that is NOT the spent note's
        let burn_tx = tx(&[(sc.mint_txid, 0)], &[(546, p2tr(&[0x55; 32]))], Some(&burn_env(&[0x13; 32], &gate_dest_commitment(&[0x2a; 32], 900, &memo_hash(&PINNED_MEMO), &FEE_TO), &cb, &sc.mint_txid)));
        let (blk, _t) = block(sc.tip, 102, vec![burn_tx]);
        let mut w = StreamWriter::new();
        let pv = sc.asm.assemble_relay(&mut w, &[0xc2; 32], 102, &[blk]);
        replay_relay(w.items, &pv);
        assert_eq!(sc.asm.state.burn_count, 1, "no burn was recorded");
        assert_eq!(sc.asm.state.live.len(), 0, "but the spent note is retired regardless");
    }

    #[test]
    fn a_burn_envelope_naming_another_asset_folds_no_burn() {
        let mut sc = minted();
        let cb = sc.asm.chain_binding;
        let nu = nullifier(&btc_note_leaf(&ASSET, &sc.cx, &sc.cy, &AUTH));
        // declared asset differs from the note's, and the owner signed exactly that
        let body = burn_body(&[0x12; 32], &nu, &gate_dest_commitment(&[0x2a; 32], 900, &memo_hash(&PINNED_MEMO), &FEE_TO), &cb);
        let env = sign_burn(&body, &cb, &sc.mint_txid, 0, &AUTH_SEED);
        let burn_tx = tx(&[(sc.mint_txid, 0)], &[(546, p2tr(&[0x55; 32]))], Some(&env));
        let (blk, _t) = block(sc.tip, 102, vec![burn_tx]);
        let mut w = StreamWriter::new();
        let pv = sc.asm.assemble_relay(&mut w, &[0xc2; 32], 102, &[blk]);
        replay_relay(w.items, &pv);
        assert_eq!(sc.asm.state.burn_count, 1, "a declared-asset mismatch is skipped, never aborted and never folded");
    }

    // ── 0x39 bound transfers, driven by the REAL conserving vector (kernel + BP+ range) the v1 fold tests use. ──

    fn bound_env(target: &[u8; 32], asset: &[u8; 32], sig: &[u8; 64], outs: &[[u8; 33]], rp: &[u8]) -> Vec<u8> {
        let mut e = vec![0x39];
        e.extend_from_slice(target);
        e.extend_from_slice(asset);
        e.extend_from_slice(sig);
        e.push(outs.len() as u8);
        for c in outs {
            e.extend_from_slice(c);
            e.extend_from_slice(&[0u8; 8]); // amount ciphertext (not read by the fold)
        }
        e.extend_from_slice(&(rp.len() as u16).to_le_bytes());
        e.extend_from_slice(rp);
        e
    }

    struct BoundWorld {
        asm: GateAssembler,
        asset: [u8; 32],
        /// The note inputs of the vector, in kernel order.
        notes: Vec<([u8; 32], u32)>,
        outs: Vec<[u8; 33]>,
        sig: [u8; 64],
        rp: Vec<u8>,
    }

    /// A gate whose live set already holds the two notes the `conserving_m2` vector spends (asset = the vector's), each
    /// bound-tagged and homed at `AUTH`, with their openings known to the assembler.
    fn bound_world() -> BoundWorld {
        let f: serde_json::Value = serde_json::from_str(include_str!("../../fixtures/cxfer_conservation_diff.json")).unwrap();
        let v = f["vectors"].as_array().unwrap().iter().find(|x| x["name"].as_str() == Some("conserving_m2")).expect("vector");
        let unhex = |s: &str| hex_bytes(s);
        let asset: [u8; 32] = unhex(v["asset"].as_str().unwrap()).try_into().unwrap();
        let mut asm = GateAssembler::new(CHAIN, GATE, GENESIS_COMMITTEE, 100);
        let mut notes = Vec::new();
        for i in v["inputs"].as_array().unwrap() {
            let txid: [u8; 32] = unhex(i["txid"].as_str().unwrap()).try_into().unwrap();
            let vout = i["vout"].as_u64().unwrap() as u32;
            let c: [u8; 33] = unhex(i["commitment"].as_str().unwrap()).try_into().unwrap();
            let (cx, cy) = compressed_xy(&c).expect("on curve");
            let key = outpoint_key(&txid, vout);
            asm.state.live.insert_tagged(&key, &crate::commitment_hash(&cx, &cy), &asset, &AUTH, 1);
            asm.openings.insert(key, (cx, cy));
            notes.push((txid, vout));
        }
        let outs: Vec<[u8; 33]> = v["outsCompressed"].as_array().unwrap().iter().map(|c| unhex(c.as_str().unwrap()).try_into().unwrap()).collect();
        let sig: [u8; 64] = unhex(v["kernelSig"].as_str().unwrap()).try_into().unwrap();
        let rp = unhex(v["rangeProof"].as_str().unwrap());
        BoundWorld { asm, asset, notes, outs, sig, rp }
    }

    fn hex_bytes(s: &str) -> Vec<u8> {
        hex::decode(s.trim_start_matches("0x")).unwrap()
    }

    /// Replays a block holding `tx` through the assembler and the guest; returns the guest-state facts.
    fn run_bound_block(w: &mut BoundWorld, t: Vec<u8>) -> (u64, usize) {
        let (blk, _tip) = block([0xaa; 32], 101, vec![t]);
        let mut sw = StreamWriter::new();
        let pv = w.asm.assemble_relay(&mut sw, &[0xc1; 32], 101, &[blk]);
        replay_relay(sw.items, &pv);
        (w.asm.state.note_count, w.asm.state.live.len())
    }

    /// The x-only key each of the first `n` outputs is homed at (zero where an output is not P2TR).
    fn output_keys(outputs: &[(u64, Vec<u8>)], n: usize) -> Vec<[u8; 32]> {
        outputs.iter().take(n).map(|(_, spk)| if spk.len() == 34 && spk[0] == 0x51 { spk[2..34].try_into().unwrap() } else { [0u8; 32] }).collect()
    }

    /// The vector's envelope, then (when `signer` is given) one authorization signature per spent note by that seed's key over
    /// `bound_auth_message` for a transfer homing its outputs at `keys`.
    fn bound_env_signed(w: &BoundWorld, keys: &[[u8; 32]], signer: Option<&[u8; 32]>) -> Vec<u8> {
        let mut env = bound_env(&w.asm.chain_binding, &w.asset, &w.sig, &w.outs, &w.rp);
        if let Some(seed) = signer {
            let msg = crate::bound_auth_message(&w.asm.chain_binding, &env, &w.notes, keys);
            let sig = crate::test_bip340_sign(seed, &[0x07; 32], &msg).1;
            for _ in &w.notes {
                env.extend_from_slice(&sig);
            }
        }
        env
    }

    /// vin[0] is the commit output carrying `env`, the note inputs follow (the wallet's reveal layout).
    fn bound_tx_with_env(w: &BoundWorld, outputs: &[(u64, Vec<u8>)], env: &[u8]) -> Vec<u8> {
        let mut ins = vec![([0xee; 32], 0u32)];
        ins.extend(w.notes.iter().cloned());
        tx(&ins, outputs, Some(env))
    }

    /// A transfer the notes' owner (`AUTH_SEED`) authorized.
    fn bound_tx(w: &BoundWorld, outputs: &[(u64, Vec<u8>)]) -> Vec<u8> {
        let env = bound_env_signed(w, &output_keys(outputs, w.outs.len()), Some(&AUTH_SEED));
        bound_tx_with_env(w, outputs, &env)
    }

    #[test]
    fn a_bound_transfer_with_p2tr_outputs_onboards_both_notes_with_their_keys() {
        let mut w = bound_world();
        let (k1, k2) = ([0x61u8; 32], [0x62u8; 32]);
        let t = bound_tx(&w, &[(546, p2tr(&k1)), (546, p2tr(&k2))]);
        let (notes, live) = run_bound_block(&mut w, t);
        assert_eq!((notes, live), (2, 2), "both outputs onboarded; the two spent notes retired");
        let auths: Vec<[u8; 32]> = w.asm.state.live.entries().iter().map(|e| e.3).collect();
        assert!(auths.contains(&k1) && auths.contains(&k2), "each note carries the x-only key of its own output");
    }

    /// The kernel and range proofs of a 0x39 transfer are verified once per path (assembler, relay guest), not
    /// twice: they are the most expensive thing the guest does per transfer.
    #[test]
    fn a_bound_transfer_is_verified_once_per_path() {
        let mut w = bound_world();
        let t = bound_tx(&w, &[(546, p2tr(&[0x61; 32])), (546, p2tr(&[0x62; 32]))]);
        crate::CONSERVATION_CHECKS.with(|c| c.set(0));
        let (notes, _) = run_bound_block(&mut w, t);
        assert_eq!(notes, 2);
        // assemble_relay runs the guest logic once itself and replay_relay runs it again from the stream
        assert_eq!(crate::CONSERVATION_CHECKS.with(|c| c.get()), 2, "one verification in the assembler, one in the replayed guest");
    }

    #[test]
    fn a_bound_transfer_whose_output_cannot_carry_a_key_onboards_nothing_and_the_stream_stays_in_sync() {
        // vout 1 is an OP_RETURN: the second commitment has no key to be homed at.
        let mut w = bound_world();
        let t = bound_tx(&w, &[(546, p2tr(&[0x61; 32])), (0, vec![0x6a, 0x01, 0x00])]);
        let (notes, live) = run_bound_block(&mut w, t);
        assert_eq!(notes, 0, "no note is onboarded when any output cannot carry a spend key");
        assert_eq!(live, 0, "no keyless note enters the live set; the spent inputs are retired regardless");
        assert_eq!(w.asm.state.spent_count, 3, "the two spent notes' nullifiers are in the spent set (sentinel + 2)");

        // a P2WPKH output (non-P2TR) is the same
        let mut w2 = bound_world();
        let mut p2wpkh = vec![0x00, 0x14];
        p2wpkh.extend_from_slice(&[0x77; 20]);
        let t2 = bound_tx(&w2, &[(546, p2tr(&[0x61; 32])), (546, p2wpkh)]);
        assert_eq!(run_bound_block(&mut w2, t2), (0, 0), "a non-P2TR output onboards nothing");

        // more commitments than outputs: the missing vout has no script at all
        let mut w3 = bound_world();
        let t3 = bound_tx(&w3, &[(546, p2tr(&[0x61; 32]))]);
        assert_eq!(run_bound_block(&mut w3, t3), (0, 0), "a commitment with no output onboards nothing");

        // a P2TR program whose key is all zero cannot be spent either
        let mut w4 = bound_world();
        let t4 = bound_tx(&w4, &[(546, p2tr(&[0x61; 32])), (546, p2tr(&[0u8; 32]))]);
        assert_eq!(run_bound_block(&mut w4, t4), (0, 0), "a zero key is not a spend authority");
    }

    // ── 0x2B: a burn is authorized by a BIP-340 signature of the note's own key INSIDE the envelope, and by nothing else. ──

    fn mine() -> [u8; 32] {
        gate_dest_commitment(&[0x2a; 32], 900, &memo_hash(&PINNED_MEMO), &FEE_TO)
    }

    fn src_nu(sc: &Scenario) -> [u8; 32] {
        nullifier(&btc_note_leaf(&ASSET, &sc.cx, &sc.cy, &AUTH))
    }

    /// A reveal in the wallet layout, whichever way the burner arranges it: `vin[0]` is some other input whose script
    /// key is `script_key`, `vin[1]` is the minted note, the envelope is `env`.
    fn burn_at_vin1(sc: &Scenario, script_key: &[u8; 32], env: &[u8]) -> Vec<u8> {
        tx_keyed(&[([0xcc; 32], 0), (sc.mint_txid, 0)], &[(546, p2tr(&[0x55; 32]))], Some(env), script_key)
    }

    /// The note itself is `vin[0]` and carries the envelope.
    fn burn_at_vin0(sc: &Scenario, script_key: &[u8; 32], env: &[u8]) -> Vec<u8> {
        tx_keyed(&[(sc.mint_txid, 0)], &[(546, p2tr(&[0x55; 32]))], Some(env), script_key)
    }

    fn fold_one(sc: &mut Scenario, t: Vec<u8>) {
        let (blk, _t) = block(sc.tip, 102, vec![t]);
        let mut w = StreamWriter::new();
        let pv = sc.asm.assemble_relay(&mut w, &[0xc2; 32], 102, &[blk]);
        replay_relay(w.items, &pv);
    }

    /// The burn was recorded (burn_count starts at 1: the genesis sentinel) and the note was retired either way.
    fn burn_recorded(sc: &Scenario) -> bool {
        assert_eq!(sc.asm.state.live.len(), 0, "the spend retires the note, authorized or not (fail-closed)");
        sc.asm.state.burn_count == 2
    }

    #[test]
    fn the_owners_signed_burn_is_honoured_at_the_notes_own_input() {
        let mut sc = minted();
        let env = burn_env(&src_nu(&sc), &mine(), &sc.asm.chain_binding, &sc.mint_txid);
        let t = burn_at_vin0(&sc, &[0x01; 32], &env);
        fold_one(&mut sc, t);
        assert!(burn_recorded(&sc), "the owner's burn is recorded, whatever the tapscript key");
    }

    #[test]
    fn the_owners_signed_burn_is_honoured_at_another_input_whatever_the_script_key() {
        // The wallet's reveal: the envelope rides vin[0], the note vin[1]. The signature in the envelope is the authority,
        // so which key the tapscript names does not matter.
        let mut sc = minted();
        let env = burn_env(&src_nu(&sc), &mine(), &sc.asm.chain_binding, &sc.mint_txid);
        let t = burn_at_vin1(&sc, &[0xb0; 32], &env);
        fold_one(&mut sc, t);
        assert!(burn_recorded(&sc));
    }

    #[test]
    fn a_burn_envelope_planted_by_a_co_input_does_not_burn_someone_elses_note() {
        // Alice's note is at vin[1]; Bob controls vin[0], the tapscript key and the whole envelope: he names her note's
        // nullifier and a destination of his and signs with HIS key. The signature does not verify under her note's key.
        let mut sc = minted();
        let cb = sc.asm.chain_binding;
        let bobs_dest = gate_dest_commitment(&[0xb0; 32], 900, &memo_hash(&PINNED_MEMO), &FEE_TO);
        let body = burn_body(&ASSET, &src_nu(&sc), &bobs_dest, &cb);
        let env = sign_burn(&body, &cb, &sc.mint_txid, 0, &[0xb0; 32]);
        let t = burn_at_vin1(&sc, &[0xb0; 32], &env);
        fold_one(&mut sc, t);
        assert!(!burn_recorded(&sc), "no burn is recorded for an envelope the note's owner did not sign");
        assert_eq!(sc.asm.state.spent_count, 2);
    }

    #[test]
    fn an_envelope_with_an_empty_or_garbage_signature_burns_nothing() {
        // The attack shape: the attacker claims a victim's key as the tapscript signer and has no
        // signature of the victim's. Whatever the script says, the 64 bytes must verify under the note's own key.
        for sig in [[0u8; 64], [0xffu8; 64], [0x01u8; 64]] {
            let mut sc = minted();
            let mut env = burn_body(&ASSET, &src_nu(&sc), &mine(), &sc.asm.chain_binding);
            env.extend_from_slice(&sig);
            let t = burn_at_vin1(&sc, &AUTH, &env);
            fold_one(&mut sc, t);
            assert!(!burn_recorded(&sc), "a signature that does not verify authorizes nothing");
        }
    }

    #[test]
    fn an_unsigned_161_byte_burn_envelope_is_not_a_burn() {
        let mut sc = minted();
        let env = burn_body(&ASSET, &src_nu(&sc), &mine(), &sc.asm.chain_binding);
        assert_eq!(env.len(), 161);
        let t = burn_at_vin0(&sc, &AUTH, &env);
        fold_one(&mut sc, t);
        assert!(!burn_recorded(&sc), "the legacy unsigned shape is not accepted");
    }

    #[test]
    fn a_signed_burn_cannot_be_lifted_onto_another_outpoint_chain_destination_or_target() {
        let cases: Vec<(&str, Box<dyn Fn(&Scenario) -> Vec<u8>>)> = vec![
            ("another outpoint", Box::new(|sc| {
                let cb = sc.asm.chain_binding;
                sign_burn(&burn_body(&ASSET, &src_nu(sc), &mine(), &cb), &cb, &sc.mint_txid, 1, &AUTH_SEED)
            })),
            ("another txid", Box::new(|sc| {
                let cb = sc.asm.chain_binding;
                sign_burn(&burn_body(&ASSET, &src_nu(sc), &mine(), &cb), &cb, &[0xee; 32], 0, &AUTH_SEED)
            })),
            ("another deployment", Box::new(|sc| {
                let cb = sc.asm.chain_binding;
                sign_burn(&burn_body(&ASSET, &src_nu(sc), &mine(), &cb), &[0xdd; 32], &sc.mint_txid, 0, &AUTH_SEED)
            })),
            ("a swapped destination", Box::new(|sc| {
                let cb = sc.asm.chain_binding;
                let mut e = sign_burn(&burn_body(&ASSET, &src_nu(sc), &mine(), &cb), &cb, &sc.mint_txid, 0, &AUTH_SEED);
                e[97..129].copy_from_slice(&[0x77; 32]);
                e
            })),
            ("a swapped target generation", Box::new(|sc| {
                let cb = sc.asm.chain_binding;
                let mut e = sign_burn(&burn_body(&ASSET, &src_nu(sc), &mine(), &cb), &cb, &sc.mint_txid, 0, &AUTH_SEED);
                e[129..161].copy_from_slice(&[0x66; 32]);
                e
            })),
        ];
        for (name, mk) in cases {
            let mut sc = minted();
            let env = mk(&sc);
            let t = burn_at_vin0(&sc, &AUTH, &env);
            fold_one(&mut sc, t);
            assert!(!burn_recorded(&sc), "a signature for {name} must not authorize this burn");
        }
    }

    #[test]
    fn the_burn_source_rule_is_the_one_the_guest_and_the_assembler_share() {
        use crate::gate_relay::burn_envelope_authorized;
        let cb = [0x5c; 32];
        let spend = |auth: [u8; 32]| crate::DetectedSpend {
            outpoint: [0; 32], nu: [0; 32], prev_txid: [0x21; 32], prev_vout: 3, cx: [0; 32], cy: [0; 32], asset: ASSET, auth_key: auth,
            bound: 0, vin_index: 0,
        };
        let body = burn_body(&ASSET, &[0x33; 32], &[0x44; 32], &cb);
        let sig_of = |seed: &[u8; 32]| {
            let msg = crate::burn_auth_message(&cb, &body, &[0x21; 32], 3);
            crate::test_bip340_sign(seed, &[0x07; 32], &msg).1
        };
        assert!(burn_envelope_authorized(&spend(AUTH), &cb, &body, &sig_of(&AUTH_SEED)), "the note's own signature");
        assert!(!burn_envelope_authorized(&spend(AUTH), &cb, &body, &sig_of(&[0xb0; 32])), "someone else's signature");
        assert!(!burn_envelope_authorized(&spend(AUTH), &cb, &body, &[0u8; 64]), "an empty signature");
        assert!(!burn_envelope_authorized(&spend(AUTH), &[0x5d; 32], &body, &sig_of(&AUTH_SEED)), "another deployment");
        assert!(!burn_envelope_authorized(&spend(AUTH), &cb, &body[..160], &sig_of(&AUTH_SEED)), "a truncated body");
        let b0 = crate::test_bip340_sign(&[0xb0; 32], &[0x07; 32], &[0u8; 32]).0;
        assert!(!burn_envelope_authorized(&spend([0; 32]), &cb, &body, &sig_of(&[0xb0; 32])), "a keyless note cannot be burned by any key");
        assert_ne!(b0, [0u8; 32]);
    }

    // ── leads B (co-signer / forged input): extra angles on the 0x2B authority, checked against the current guest ──

    #[test]
    fn attacker_signed_burn_under_a_script_that_names_the_victims_key_burns_nothing() {
        // The "forged input script" shape: vin[0] is the attacker's; its tapscript names the VICTIM's key (the extractor never
        // ties the script to a spent output and ignores anything after the first OP_ENDIF), and the envelope is signed
        // by the ATTACKER's key over the exactly-correct message for the victim's outpoint. Only the note's own key counts.
        let mut sc = minted();
        let cb = sc.asm.chain_binding;
        let bobs_dest = gate_dest_commitment(&[0xb0; 32], 900, &memo_hash(&PINNED_MEMO), &FEE_TO);
        let env = sign_burn(&burn_body(&ASSET, &src_nu(&sc), &bobs_dest, &cb), &cb, &sc.mint_txid, 0, &[0xb0; 32]);
        let t = burn_at_vin1(&sc, &AUTH, &env);
        fold_one(&mut sc, t);
        assert!(!burn_recorded(&sc), "a script naming the victim's key authorizes nothing");
    }

    #[test]
    fn a_script_sig_that_spells_a_tracked_outpoint_is_not_a_spend_of_it() {
        // The vin scan resolves the PREVOUT outpoint field only. A scriptSig that carries the victim's outpoint bytes does
        // not make the input claim the note.
        let sc = minted();
        let mut t = vec![0x02, 0, 0, 0, 0x00, 0x01, 0x01];
        t.extend_from_slice(&[0xcc; 32]);
        t.extend_from_slice(&0u32.to_le_bytes());
        t.push(36);
        t.extend_from_slice(&sc.mint_txid);
        t.extend_from_slice(&0u32.to_le_bytes());
        t.extend_from_slice(&[0xfd, 0xff, 0xff, 0xff]);
        t.push(0x01);
        t.extend_from_slice(&546u64.to_le_bytes());
        t.extend(varint(p2tr(&[0x55; 32]).len()));
        t.extend_from_slice(&p2tr(&[0x55; 32]));
        t.extend_from_slice(&[0x01, 0x40]);
        t.extend_from_slice(&[0u8; 0x40]);
        t.extend_from_slice(&[0u8; 4]);
        let mut live = sc.asm.state.live.clone();
        let spends = crate::scan_tx_spends(&t, &mut live, &sc.asm.chain_binding, || panic!("no opening may be read")).expect("scan");
        assert!(spends.is_empty(), "the outpoint spelled inside a scriptSig is not an input of the tx");
        assert_eq!(live.len(), 1, "the victim's note stays live");
    }

    #[test]
    fn a_bound_transfer_whose_payload_the_notes_owner_never_signed_must_not_onboard() {
        // The notes (homed at AUTH) are spent at vin[1] and vin[2]; vin[0], the input that carries the envelope, is another
        // party's (0xee), and so are the keys of both outputs. Nothing in the envelope is authorized by AUTH's key. The only
        // other things asked of the note spends are a witness sig that commits to the outputs (a real
        // owner's signature would be there on Bitcoin) and the kernel, whose secret is the blinding difference, which the
        // envelope's author knows for any note whose opening is public (every 0x6F-minted note: zero blinding).
        let attacker = [0xa7u8; 32];
        let outs = [(546, p2tr(&attacker)), (546, p2tr(&attacker))];
        let keys = output_keys(&outs, 2);
        let cases: Vec<(&str, Option<[u8; 32]>)> = vec![
            ("no authorization at all", None),
            ("signed by the co-signer's own key", Some([0xb0; 32])),
        ];
        for (name, signer) in cases {
            let mut w = bound_world();
            let env = bound_env_signed(&w, &keys, signer.as_ref());
            let t = bound_tx_with_env(&w, &outs, &env);
            assert_eq!(run_bound_block(&mut w, t), (0, 0), "{name}: a transfer no spent note's key authorized onboards nothing");
        }
    }

    #[test]
    fn an_owner_signed_bound_transfer_cannot_be_lifted_onto_other_outputs_or_another_deployment() {
        // The owner signs a transfer homing its outputs at k1, k2. The same signed body re-used in a transaction that homes
        // them at the attacker's keys (or a body re-targeted at another deployment) is not what the owner signed.
        let (k1, k2, attacker) = ([0x61u8; 32], [0x62u8; 32], [0xa7u8; 32]);
        let honest = [(546, p2tr(&k1)), (546, p2tr(&k2))];
        let hostile = [(546, p2tr(&attacker)), (546, p2tr(&k2))];
        let mut w = bound_world();
        let env = bound_env_signed(&w, &output_keys(&honest, 2), Some(&AUTH_SEED));
        let t = bound_tx_with_env(&w, &hostile, &env);
        assert_eq!(run_bound_block(&mut w, t), (0, 0), "a signature for other output keys authorizes nothing");

        // one note's signature missing (a single signature for two spent notes)
        let mut w = bound_world();
        let mut short = bound_env_signed(&w, &output_keys(&honest, 2), Some(&AUTH_SEED));
        short.truncate(short.len() - 64);
        let t = bound_tx_with_env(&w, &honest, &short);
        assert_eq!(run_bound_block(&mut w, t), (0, 0), "one signature per spent note is required");

        // the honest transfer still folds
        let mut w = bound_world();
        let t = bound_tx(&w, &honest);
        assert_eq!(run_bound_block(&mut w, t), (2, 2), "the owner's own signed transfer is honoured");
    }

    #[test]
    fn auth_is_the_public_key_of_auth_seed() {
        let (px, _) = crate::test_bip340_sign(&AUTH_SEED, &[0x07; 32], &[0u8; 32]);
        assert_eq!(px, AUTH);
    }
}
