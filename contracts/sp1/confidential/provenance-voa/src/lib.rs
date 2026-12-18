//! Verified-outpoint accumulator (VOA) and provenance checkpoints for the burn-deposit fold.
//! Stuck TAC bounty, option D. Design and rule: `docs/STUCK-TAC-VOA.md`.
//!
//! The problem this closes. A burn-deposit must walk a note's history back to the etch supply note `C_0`
//! (`cxfer_core::burn_deposit`), and the walk is capped at 256 transfers (`ProvenanceBlob::parse`). The walk
//! cannot stop earlier at a note the reflection has already proven, because the only shortcut —
//! `verify_pool_membership_leaf` — is refused by the guest (`reflect.rs`, `fold_burn_deposit` step 4): a
//! note-tree leaf commits `(asset, cx, cy, owner)` but no outpoint, so a holder could spend a dust UTXO "as"
//! a tracked note. The guest names the missing piece: an outpoint→leaf accumulator.
//!
//! What this crate adds, and nothing else:
//!
//! 1. **The VOA**: an append-only UTXO-style indexed Merkle tree (the burn set's `utxo_leaf` shape, so it
//!    stores a value, unlike the key-only spent set) keyed by `outpoint_key(txid, vout)`, valued
//!    `voa_value(asset, commitment_hash)`.
//! 2. **Anchors** ([`AnchorWitness`], [`verify_anchor`]): a burn's provenance DAG may bottom out at a VOA
//!    member, proven by membership of the exact `(outpoint, asset, commitment)` triple AND by non-membership
//!    of the outpoint in `consumed_outpoints_root` (the fast lane's retired-outpoint set).
//! 3. **Checkpoints** ([`Checkpoint`], [`apply_checkpoints`]): a chunk of at most 256 confirmed transfers,
//!    rooted at `C_0` or anchors, carried in the reflection witness with no Bitcoin transaction, no holder
//!    signature and no secret. Every output of every verified hop enters the VOA.
//!
//! Trust boundary. Nothing a caller hands this crate is taken as a verification result:
//!
//! - canonical blocks come only from [`ConfirmedRoots::from_header_chain`], which checks proof of work and
//!   linkage up to the batch anchor;
//! - supply leaves come only from [`BaseLeaves::from_etch`], which verifies the etch against the asset;
//! - DAG-derived VOA entries exist only as [`VerifiedEntries`], which only the verifying functions construct;
//! - fold witnesses are checked against the root; a failed batch leaves the state untouched.
//!
//! What remains the caller's, because it IS the reflection's committed state rather than a claim: the
//! current `VoaState`, `consumed_outpoints_root`, the batch's relay-anchored block hash, and (for
//! [`fold_scan`]) the live-set record of a note the guest's own scan verified.
//!
//! Per-hop cryptography (txid, merkle inclusion, BIP141, envelope, conservation, canonical vouts) and the DAG
//! linkage are NOT re-implemented: every path calls `burn_deposit::verify_provenance_leaves` unchanged, with
//! the anchors added to its leaves.
//!
//! No guest links this crate. cxfer-core, reflect.rs, the digest and every contract are unchanged.

use cxfer_core::bitcoin;
use cxfer_core::burn_deposit::{self, ProvenanceBlob, ProvenanceWitness};
use cxfer_core::{
    canonical_output_vout, commitment_hash_compressed, imt_leaf, imt_non_membership, keccak_bytes,
    keccak_merkle_root, outpoint_key, utxo_insert_transition, utxo_leaf, utxo_membership,
    ImtAccumulator, UtxoAccumulator, KECCAK_TREE_DEPTH,
};

/// Domain tag of a VOA value. A VOA value is never zero (it is a hash), so the `{0 → 0, 0}` sentinel can
/// never be presented as an anchor.
pub const VOA_DOMAIN: &[u8] = b"tacit-voa-v1";
/// Anchors one burn or one checkpoint may present. A real lineage needs a handful; a larger count is only a
/// proving-cost amplifier (same reasoning as `ProvenanceBlob::parse`'s caps).
pub const MAX_ANCHORS: usize = 64;
/// Transfers in one burn's DAG or one checkpoint chunk: exactly the existing guest cap (`ncx > 256` refuses).
pub const MAX_CHUNK_HOPS: usize = 256;
/// Default per-batch checkpoint budget. At the measured ~2.48M cycles per transfer
/// (`ops/DESIGN-burndep-live-tracer.md`), 512 hops is about 1.3B cycles, a few blocks' worth of a batch.
pub const DEFAULT_BATCH_HOP_BUDGET: usize = 512;
/// Default cap on checkpoints per batch.
pub const DEFAULT_MAX_CHECKPOINTS: usize = 8;
/// Upper bound on one serialized provenance blob inside a checkpoint (allocation guard for `parse`).
pub const MAX_BLOB_BYTES: usize = 8 << 20;
/// Upper bound on one header chain (allocation and cost guard). TAC's etch is about 30k blocks below the
/// current tip; 65,536 headers is 5.2 MB of witness.
pub const MAX_HEADER_CHAIN: usize = 65_536;
/// Leaf slots in a depth-32 tree. An index at or above this aliases a lower one in `merkle_root_from`, so a
/// witness carrying it is a second encoding of the same proof; refused.
pub const TREE_SLOTS: u64 = 1 << KECCAK_TREE_DEPTH;

/// A DAG leaf: `(outpoint_key, commitment_hash)`, the shape `burn_deposit`'s `valid_leaves` takes.
pub type Leaf = ([u8; 32], [u8; 32]);

/// The value a VOA leaf stores for a note: binds the asset and the commitment to the outpoint key.
pub fn voa_value(asset: &[u8; 32], commitment_hash: &[u8; 32]) -> [u8; 32] {
    let mut pre = Vec::with_capacity(VOA_DOMAIN.len() + 64);
    pre.extend_from_slice(VOA_DOMAIN);
    pre.extend_from_slice(asset);
    pre.extend_from_slice(commitment_hash);
    keccak_bytes(&pre)
}

/// One note: its outpoint key, asset and commitment hash (`commitment_hash(cx, cy)`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct VoaEntry {
    pub outpoint: [u8; 32],
    pub asset: [u8; 32],
    pub commitment_hash: [u8; 32],
}

impl VoaEntry {
    pub fn value(&self) -> [u8; 32] {
        voa_value(&self.asset, &self.commitment_hash)
    }
}

/// The VOA as a successor generation's reflection state carries it: one root and one count, both committed
/// in the resume digest. Nothing in it is generation-local, so a generational rebase carries it unchanged
/// (unlike `consumed_count` / `folded_crossout_count`, which `ScanReflection::rebase` resets).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct VoaState {
    pub root: [u8; 32],
    /// Leaf slots used, sentinel included (the next insert's index). Starts at 1.
    pub count: u64,
}

impl VoaState {
    pub fn genesis() -> Self {
        VoaState {
            root: UtxoAccumulator::new().root(),
            count: 1,
        }
    }

    /// The two fields a successor's `digest()` appends, in this order.
    pub fn digest_fields(&self) -> ([u8; 32], [u8; 32]) {
        let mut c = [0u8; 32];
        c[24..].copy_from_slice(&self.count.to_be_bytes());
        (self.root, c)
    }

    /// Generational rebase: the VOA is provenance state, valid across generations, so nothing resets.
    pub fn rebase(&mut self) {}
}

// ───────────────────────────── canonical blocks and supply leaves ─────────────────────────────

/// Block merkle roots on a header chain proven to end at the batch's relay-anchored block. The only way to
/// make one is [`ConfirmedRoots::from_header_chain`], so a caller cannot declare a fabricated block canonical:
///
/// ```compile_fail
/// let any = provenance_voa::ConfirmedRoots { roots: vec![[0u8; 32]] };
/// ```
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ConfirmedRoots {
    roots: Vec<[u8; 32]>,
}

impl ConfirmedRoots {
    /// Verify `headers` (80 bytes each, oldest first): proof of work on every header against its own bits,
    /// each one extending the previous, the last hashing to `anchor`. This is `fold_burn_deposit` step 1, the
    /// same `bitcoin::verify_header_chain`. `anchor` is the batch's relay-anchored block hash, a fact of the
    /// reflection's committed state; work and depth are the relay's (the anchor is buried 24 deep on Ethereum).
    pub fn from_header_chain(headers: &[&[u8]], anchor: &[u8; 32]) -> Option<Self> {
        if headers.is_empty() || headers.len() > MAX_HEADER_CHAIN {
            return None;
        }
        if bitcoin::verify_header_chain(headers)? != *anchor {
            return None;
        }
        // Every header passed the 80-byte check above, so extract_merkle_root cannot go out of bounds.
        Some(ConfirmedRoots {
            roots: headers
                .iter()
                .map(|h| bitcoin::extract_merkle_root(h))
                .collect(),
        })
    }

    pub fn contains(&self, root: &[u8; 32]) -> bool {
        self.roots.iter().any(|r| r == root)
    }
}

/// The etch transaction of an asset, with its block inclusion and witness-commitment proof.
pub struct EtchWitness {
    pub tx: Vec<u8>,
    pub index: u32,
    pub siblings: Vec<[u8; 32]>,
    pub wtxid_siblings: Vec<[u8; 32]>,
    pub coinbase: Vec<u8>,
    pub coinbase_txid_siblings: Vec<[u8; 32]>,
}

/// The supply leaves a lineage may bottom out at besides anchors. Made only by [`BaseLeaves::from_etch`]
/// (the verified `C_0`) or [`BaseLeaves::none`] (anchor-only), so a caller cannot root an asset's lineage at
/// another asset's supply or at an invented note:
///
/// ```compile_fail
/// let invented = provenance_voa::BaseLeaves { leaves: vec![([1u8; 32], [2u8; 32])] };
/// ```
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct BaseLeaves {
    leaves: Vec<Leaf>,
}

impl BaseLeaves {
    /// No supply leaf: the lineage must bottom out at anchors only.
    pub fn none() -> Self {
        BaseLeaves { leaves: vec![] }
    }

    /// `C_0` of `asset`, verified exactly as `fold_burn_deposit` step 3 does: the etch's asset id is `asset`,
    /// `C_0` is range-bounded (`verify_etch_anchor`), the etch is in a canonical block, and its witness (where
    /// the CETCH lives) is BIP141-committed. Issuer cmint leaves of a mintable asset are not admitted here (a
    /// smaller leaf set only refuses more); TAC is fixed-supply.
    pub fn from_etch(asset: &[u8; 32], etch: &EtchWitness, roots: &ConfirmedRoots) -> Option<Self> {
        let txid = bitcoin::compute_txid(&etch.tx)?;
        let (c0, _mint_authority, _decimals) = bitcoin::verify_etch_anchor(&etch.tx, asset)?;
        let root = bitcoin::verify_merkle_path(&txid, &etch.siblings, etch.index);
        if !roots.contains(&root) {
            return None;
        }
        bitcoin::verify_tx_witness_committed(
            &etch.tx,
            etch.index,
            &etch.wtxid_siblings,
            &etch.coinbase,
            &etch.coinbase_txid_siblings,
            &root,
        )?;
        Some(BaseLeaves {
            leaves: vec![(outpoint_key(&txid, 0), commitment_hash_compressed(&c0)?)],
        })
    }

    pub fn leaves(&self) -> &[Leaf] {
        &self.leaves
    }
}

// ───────────────────────────── writing the VOA ─────────────────────────────

/// The witness for folding one entry: either a fresh insert or proof the identical entry is already there.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum VoaFoldWitness {
    /// Insert: the straddling low node and both paths (`utxo_insert_transition`'s shape). The new node goes
    /// at index `VoaState::count`.
    Insert {
        low_key: [u8; 32],
        low_next: [u8; 32],
        low_value: [u8; 32],
        low_index: u64,
        low_path: Vec<[u8; 32]>,
        new_path: Vec<[u8; 32]>,
    },
    /// Already present with exactly this value: membership, and nothing changes. A key present under a
    /// different value can neither be inserted (no straddling low node) nor proven present (wrong leaf).
    Present {
        next: [u8; 32],
        index: u64,
        path: Vec<[u8; 32]>,
    },
}

/// One entry into `state`. Private: the public writers are [`fold_scan`] and [`fold_verified`].
fn fold_entry(
    state: &mut VoaState,
    entry: &VoaEntry,
    w: &VoaFoldWitness,
) -> Result<bool, &'static str> {
    if entry.outpoint == [0u8; 32] {
        return Err("voa: outpoint key 0 is the sentinel");
    }
    let value = entry.value();
    match w {
        VoaFoldWitness::Insert {
            low_key,
            low_next,
            low_value,
            low_index,
            low_path,
            new_path,
        } => {
            if *low_index >= TREE_SLOTS || state.count >= TREE_SLOTS {
                return Err("voa: index beyond the tree");
            }
            let root = utxo_insert_transition(
                &state.root,
                &entry.outpoint,
                &value,
                low_key,
                low_next,
                low_value,
                *low_index,
                low_path,
                state.count,
                new_path,
            )
            .ok_or("voa: insert witness invalid")?;
            state.root = root;
            state.count += 1;
            Ok(true)
        }
        VoaFoldWitness::Present { next, index, path } => {
            if *index < TREE_SLOTS
                && utxo_membership(&state.root, &entry.outpoint, next, &value, *index, path)
            {
                Ok(false)
            } else {
                Err("voa: present witness invalid")
            }
        }
    }
}

/// The guest's scan hook (doc §6.2): record a note its own scan verified, from the live-set record
/// `(outpoint, asset, commitment_hash, bound)`. `bound = 1` is a `T_CXFER_BOUND` note, which the fast lane
/// can consume on Ethereum while its Bitcoin UTXO stays spendable; it is refused (doc §4.1). Returns
/// `Ok(true)` if inserted, `Ok(false)` if already present; on `Err` the state is unchanged.
pub fn fold_scan(
    state: &mut VoaState,
    entry: &VoaEntry,
    bound: u8,
    w: &VoaFoldWitness,
) -> Result<bool, &'static str> {
    if bound != 0 {
        return Err("voa: a generation-bound note is never an anchor");
    }
    let mut s = *state;
    let r = fold_entry(&mut s, entry, w)?;
    *state = s;
    Ok(r)
}

/// VOA entries derived from a verified provenance DAG or an authenticated direct etch.
/// Only [`accept_burn_anchored`], [`verify_checkpoint`] and [`verify_direct_issuance`]
/// construct it, so no unverified entry can reach [`fold_verified`]:
///
/// ```compile_fail
/// let forged = provenance_voa::VerifiedEntries { entries: vec![] };
/// ```
///
/// ```compile_fail
/// // The single-entry writer behind fold_verified is private.
/// let mut s = provenance_voa::VoaState::genesis();
/// let e = provenance_voa::VoaEntry { outpoint: [1; 32], asset: [2; 32], commitment_hash: [3; 32] };
/// let w = provenance_voa::VoaFoldWitness::Present { next: [0; 32], index: 0, path: vec![] };
/// let _ = provenance_voa::fold_entry(&mut s, &e, &w);
/// ```
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct VerifiedEntries {
    entries: Vec<VoaEntry>,
}

impl VerifiedEntries {
    pub fn entries(&self) -> &[VoaEntry] {
        &self.entries
    }
}

/// Authenticate the direct CETCH:0 supply output without admitting an empty transfer lineage.
/// The verified etch must reconstruct the caller's already committed supply base exactly.
/// The returned entry can only be folded through [`fold_verified`].
pub fn verify_direct_issuance(
    asset: &[u8; 32],
    base: &BaseLeaves,
    etch: &EtchWitness,
    roots: &ConfirmedRoots,
    output_vout: u32,
    claimed_commitment_hash: &[u8; 32],
) -> Result<VerifiedEntries, &'static str> {
    if output_vout != 0 {
        return Err("voa: direct issuance output must be CETCH:0");
    }
    let authenticated = BaseLeaves::from_etch(asset, etch, roots).ok_or("voa: issuance etch is not authenticated")?;
    if &authenticated != base || authenticated.leaves.len() != 1 {
        return Err("voa: issuance does not match committed supply base");
    }
    let (outpoint, commitment_hash) = authenticated.leaves[0];
    if commitment_hash != *claimed_commitment_hash {
        return Err("voa: issuance commitment does not match etch");
    }
    Ok(VerifiedEntries { entries: vec![VoaEntry { outpoint, asset: *asset, commitment_hash }] })
}

/// Fold verified entries, one witness each, in order. All or nothing: on `Err` the state is unchanged.
/// Returns how many were newly inserted.
pub fn fold_verified(
    state: &mut VoaState,
    v: &VerifiedEntries,
    ws: &[VoaFoldWitness],
) -> Result<u64, &'static str> {
    if ws.len() != v.entries.len() {
        return Err("voa: one fold witness per entry");
    }
    let mut s = *state;
    let mut n = 0u64;
    for (e, w) in v.entries.iter().zip(ws) {
        if fold_entry(&mut s, e, w)? {
            n += 1;
        }
    }
    *state = s;
    Ok(n)
}

// ───────────────────────────── anchors ─────────────────────────────

/// One anchor a burn or checkpoint presents: the VOA membership of `(outpoint, asset, commitment_hash)` and
/// the non-membership of `outpoint` in the fast lane's `consumed_outpoints_root`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AnchorWitness {
    pub outpoint: [u8; 32],
    pub commitment_hash: [u8; 32],
    pub voa_next: [u8; 32],
    pub voa_index: u64,
    pub voa_path: Vec<[u8; 32]>,
    pub co_low_value: [u8; 32],
    pub co_low_next: [u8; 32],
    pub co_low_index: u64,
    pub co_low_path: Vec<[u8; 32]>,
}

/// Verify one anchor → the `(outpoint, commitment_hash)` leaf the DAG may bottom out at, or None.
///
/// The outpoint is the VOA key and the commitment is inside the VOA value, so a dust UTXO cannot stand in
/// for a note (different key), a forged commitment cannot ride a real outpoint (different value), and a note
/// of one asset cannot anchor a lineage of another (different value). The consumed-set non-membership closes
/// the cross-lane case: a note whose value already left on Ethereum's fast lane is not an anchor, even
/// though its Bitcoin UTXO may still be spendable. Indexes must be real slots (below 2^32), so each anchor
/// has exactly one encoding.
pub fn verify_anchor(
    asset: &[u8; 32],
    voa_root: &[u8; 32],
    consumed_root: &[u8; 32],
    w: &AnchorWitness,
) -> Option<Leaf> {
    if w.voa_index >= TREE_SLOTS || w.co_low_index >= TREE_SLOTS {
        return None;
    }
    if !utxo_membership(
        voa_root,
        &w.outpoint,
        &w.voa_next,
        &voa_value(asset, &w.commitment_hash),
        w.voa_index,
        &w.voa_path,
    ) {
        return None;
    }
    if !imt_non_membership(
        consumed_root,
        &w.outpoint,
        &w.co_low_value,
        &w.co_low_next,
        w.co_low_index,
        &w.co_low_path,
    ) {
        return None;
    }
    Some((w.outpoint, w.commitment_hash))
}

/// Verify a set of anchors (at most [`MAX_ANCHORS`], pairwise distinct outpoints) → their leaves.
pub fn verify_anchors(
    asset: &[u8; 32],
    voa_root: &[u8; 32],
    consumed_root: &[u8; 32],
    anchors: &[AnchorWitness],
) -> Result<Vec<Leaf>, &'static str> {
    if anchors.len() > MAX_ANCHORS {
        return Err("voa: too many anchors");
    }
    let mut out: Vec<Leaf> = Vec::with_capacity(anchors.len());
    for a in anchors {
        if out.iter().any(|(o, _)| o == &a.outpoint) {
            return Err("voa: repeated anchor");
        }
        out.push(verify_anchor(asset, voa_root, consumed_root, a).ok_or("voa: anchor not proven")?);
    }
    Ok(out)
}

// ───────────────────────────── burns and checkpoints ─────────────────────────────

/// Verify a burn-deposit's provenance with anchors: every hop in a block on `roots`, and the burned note
/// descends from `base` or the proven anchors. Returns the burned note's authenticated commitment hash and the
/// VOA entries the burn's verified hops produced. Pure: nothing is folded here.
///
/// What stays with the caller, exactly as in today's `fold_burn_deposit`: the burned outpoint's own
/// consumed-set gate, the opening bind, ν, and the spent / burn / note folds.
#[allow(clippy::too_many_arguments)]
pub fn accept_burn_anchored(
    asset: &[u8; 32],
    base: &BaseLeaves,
    voa_root: &[u8; 32],
    consumed_root: &[u8; 32],
    anchors: &[AnchorWitness],
    burned_outpoint: &[u8; 32],
    prov: &[ProvenanceWitness],
    roots: &ConfirmedRoots,
) -> Result<([u8; 32], VerifiedEntries), &'static str> {
    if prov.is_empty() || prov.len() > MAX_CHUNK_HOPS {
        return Err("voa: provenance length out of range");
    }
    if !prov.iter().all(|c| roots.contains(&c.confirmed_block_root)) {
        return Err("voa: provenance hop not in a canonical block");
    }
    let mut leaves = base.leaves.clone();
    leaves.extend(verify_anchors(asset, voa_root, consumed_root, anchors)?);
    let ch = burn_deposit::verify_provenance_leaves(asset, &leaves, burned_outpoint, prov)?;
    // Verified above: every hop conserves, is confirmed and is reachable from a valid leaf, so every output
    // of every hop is real supply.
    let entries = entries_from_verified_txs(asset, prov)?;
    Ok((ch, VerifiedEntries { entries }))
}

/// Outputs of verified hops, read from the confirmed transactions the same way `burn_deposit` reads them
/// (tx-derived txid, envelope commitments, canonical vouts). Private: only callable after verification.
fn entries_from_verified_txs(
    asset: &[u8; 32],
    prov: &[ProvenanceWitness],
) -> Result<Vec<VoaEntry>, &'static str> {
    let mut out = Vec::new();
    for p in prov {
        let txid = bitcoin::compute_txid(&p.tx).ok_or("voa: malformed tx")?;
        let env = bitcoin::extract_taproot_envelope(&p.tx).ok_or("voa: no envelope")?;
        let (env_asset, _sig, outs, _rp) =
            bitcoin::parse_cxfer_envelope_full(&env).ok_or("voa: not a cxfer envelope")?;
        if &env_asset != asset {
            return Err("voa: asset mismatch");
        }
        for (i, c) in outs.iter().enumerate() {
            let vout =
                canonical_output_vout(env[0], i, outs.len()).ok_or("voa: no canonical vout")?;
            let ch = commitment_hash_compressed(c).ok_or("voa: output not a curve point")?;
            out.push(VoaEntry {
                outpoint: outpoint_key(&txid, vout),
                asset: *asset,
                commitment_hash: ch,
            });
        }
    }
    Ok(out)
}

/// One provenance checkpoint: a chunk of confirmed transfers rooted at `C_0` or anchors, with a `sink`
/// (any output of the chunk that the chunk itself does not spend; `verify_provenance_leaves` needs one
/// target). No Bitcoin transaction carries it; it rides the reflection witness.
pub struct Checkpoint {
    pub sink_txid: [u8; 32],
    pub sink_vout: u32,
    pub prov: Vec<ProvenanceWitness>,
    pub anchors: Vec<AnchorWitness>,
}

/// Verify one checkpoint against the VOA at `voa_root` → the entries for every output of every hop in it.
pub fn verify_checkpoint(
    asset: &[u8; 32],
    base: &BaseLeaves,
    voa_root: &[u8; 32],
    consumed_root: &[u8; 32],
    cp: &Checkpoint,
    roots: &ConfirmedRoots,
) -> Result<VerifiedEntries, &'static str> {
    let sink = outpoint_key(&cp.sink_txid, cp.sink_vout);
    let (_, entries) = accept_burn_anchored(
        asset,
        base,
        voa_root,
        consumed_root,
        &cp.anchors,
        &sink,
        &cp.prov,
        roots,
    )?;
    Ok(entries)
}

/// A batch's checkpoint limits.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct BatchBudget {
    pub max_hops: usize,
    pub max_checkpoints: usize,
}

impl Default for BatchBudget {
    fn default() -> Self {
        BatchBudget {
            max_hops: DEFAULT_BATCH_HOP_BUDGET,
            max_checkpoints: DEFAULT_MAX_CHECKPOINTS,
        }
    }
}

/// Check a batch's checkpoint sizes against its budget.
pub fn check_budget(
    hops_per_checkpoint: &[usize],
    budget: &BatchBudget,
) -> Result<(), &'static str> {
    if hops_per_checkpoint.len() > budget.max_checkpoints {
        return Err("voa: too many checkpoints in one batch");
    }
    let total: usize = hops_per_checkpoint.iter().sum();
    if total > budget.max_hops {
        return Err("voa: checkpoint hop budget exceeded");
    }
    Ok(())
}

/// Apply a batch's checkpoints in order: each is verified against the VOA as the previous ones left it (so a
/// chunk may anchor at the chunk before it), then every entry it yields is folded with its witness, in the
/// order `verify_checkpoint` yields them. `fold_witnesses[i]` belongs to `checkpoints[i]`.
///
/// All or nothing: on any `Err` the state is unchanged. Checkpoints are a prover's choice, so a failure means
/// the batch's proof does not exist; an honest prover never includes an unverifiable checkpoint, and nothing a
/// third party does can force one in or out.
#[allow(clippy::too_many_arguments)]
pub fn apply_checkpoints(
    state: &mut VoaState,
    asset: &[u8; 32],
    base: &BaseLeaves,
    consumed_root: &[u8; 32],
    checkpoints: &[Checkpoint],
    fold_witnesses: &[Vec<VoaFoldWitness>],
    budget: &BatchBudget,
    roots: &ConfirmedRoots,
) -> Result<u64, &'static str> {
    if fold_witnesses.len() != checkpoints.len() {
        return Err("voa: one witness list per checkpoint");
    }
    let sizes: Vec<usize> = checkpoints.iter().map(|c| c.prov.len()).collect();
    check_budget(&sizes, budget)?;
    let mut s = *state;
    let mut inserted = 0u64;
    for (cp, ws) in checkpoints.iter().zip(fold_witnesses) {
        let v = verify_checkpoint(asset, base, &s.root, consumed_root, cp, roots)?;
        inserted += fold_verified(&mut s, &v, ws)?;
    }
    *state = s;
    Ok(inserted)
}

// ───────────────────────────── indexer-side helpers ─────────────────────────────

fn keccak_zeros() -> [[u8; 32]; KECCAK_TREE_DEPTH] {
    let mut z = [[0u8; 32]; KECCAK_TREE_DEPTH];
    for i in 1..KECCAK_TREE_DEPTH {
        z[i] = keccak_bytes(&[z[i - 1], z[i - 1]].concat());
    }
    z
}

/// The depth-32 Keccak Merkle path of `index` over `leaves` (the tree `keccak_merkle_root` commits).
pub fn merkle_path(leaves: &[[u8; 32]], mut index: u64) -> Vec<[u8; 32]> {
    let zeros = keccak_zeros();
    let mut path = Vec::with_capacity(KECCAK_TREE_DEPTH);
    let mut level: Vec<[u8; 32]> = leaves.to_vec();
    for z in zeros.iter() {
        let sib = (index ^ 1) as usize;
        path.push(if sib < level.len() { level[sib] } else { *z });
        let mut next = Vec::with_capacity(level.len().div_ceil(2));
        let mut k = 0;
        while k * 2 < level.len() {
            let l = level[2 * k];
            let r = if 2 * k + 1 < level.len() {
                level[2 * k + 1]
            } else {
                *z
            };
            next.push(keccak_bytes(&[l, r].concat()));
            k += 1;
        }
        level = next;
        index >>= 1;
    }
    path
}

/// The indexer's stateful mirror of the VOA: builds fold and anchor witnesses and tracks the root the
/// witnessed transitions must reach. Witness building is not trusted by the verifier; a wrong witness fails.
///
/// The root depends on insertion order (each new node takes the next slot), so the mirror keeps its entries in
/// order: an indexer persists [`VoaAccumulator::log`] across restarts and rebuilds with
/// [`VoaAccumulator::from_log`]. Planning a batch advances the mirror, so plan on a clone and keep it only if
/// the batch's proof lands; a failed batch then leaves the mirror equal to the committed state.
#[derive(Default)]
pub struct VoaAccumulator {
    acc: UtxoAccumulator,
    log: Vec<VoaEntry>,
}

impl Clone for VoaAccumulator {
    fn clone(&self) -> Self {
        Self::from_log(&self.log)
    }
}

impl VoaAccumulator {
    pub fn new() -> Self {
        VoaAccumulator {
            acc: UtxoAccumulator::new(),
            log: vec![],
        }
    }

    /// Rebuild from an insertion-ordered log (entries already present are skipped, as `record` does).
    pub fn from_log(entries: &[VoaEntry]) -> Self {
        let mut a = Self::new();
        for e in entries {
            a.record(e);
        }
        a
    }

    /// The entries in insertion order: what an indexer persists to rebuild this mirror.
    pub fn log(&self) -> &[VoaEntry] {
        &self.log
    }

    pub fn state(&self) -> VoaState {
        VoaState {
            root: self.acc.root(),
            count: self.acc.len() as u64,
        }
    }

    /// The witness that folds `e` against the current state (an insert, or a present proof).
    pub fn fold_witness(&self, e: &VoaEntry) -> VoaFoldWitness {
        let leaves = self.acc.leaves();
        if let Some((i, next, _v)) = self.acc.membership(&e.outpoint) {
            return VoaFoldWitness::Present {
                next,
                index: i as u64,
                path: merkle_path(&leaves, i as u64),
            };
        }
        let (low_i, low_key, low_next, low_value) =
            self.acc.low(&e.outpoint).expect("voa: no low node");
        let low_path = merkle_path(&leaves, low_i as u64);
        let mut interm = leaves.clone();
        interm[low_i] = utxo_leaf(&low_key, &e.outpoint, &low_value);
        let new_path = merkle_path(&interm, leaves.len() as u64);
        VoaFoldWitness::Insert {
            low_key,
            low_next,
            low_value,
            low_index: low_i as u64,
            low_path,
            new_path,
        }
    }

    /// Witnesses for a list of entries folded in order, recording each as it goes.
    pub fn fold_witnesses(&mut self, es: &[VoaEntry]) -> Vec<VoaFoldWitness> {
        es.iter()
            .map(|e| {
                let w = self.fold_witness(e);
                self.record(e);
                w
            })
            .collect()
    }

    /// Record `e` (after its witnessed fold succeeded). A present entry is a no-op.
    pub fn record(&mut self, e: &VoaEntry) {
        if self.acc.membership(&e.outpoint).is_none() {
            self.acc.insert(&e.outpoint, &e.value());
            self.log.push(*e);
        }
    }

    /// Build the anchor witness for `e` against the current VOA and a consumed-outpoint set. None if `e` is not
    /// in the VOA with exactly this value, or if its outpoint is consumed.
    pub fn anchor_witness(&self, e: &VoaEntry, consumed: &ImtAccumulator) -> Option<AnchorWitness> {
        let (i, next, v) = self.acc.membership(&e.outpoint)?;
        if v != e.value() {
            return None;
        }
        let (ci, cv, cn) = consumed.non_membership_low(&e.outpoint)?;
        let cleaves: Vec<[u8; 32]> = consumed
            .links()
            .iter()
            .map(|(a, b)| imt_leaf(a, b))
            .collect();
        Some(AnchorWitness {
            outpoint: e.outpoint,
            commitment_hash: e.commitment_hash,
            voa_next: next,
            voa_index: i as u64,
            voa_path: merkle_path(&self.acc.leaves(), i as u64),
            co_low_value: cv,
            co_low_next: cn,
            co_low_index: ci as u64,
            co_low_path: merkle_path(&cleaves, ci as u64),
        })
    }
}

/// Root of a consumed-outpoint set (for tests and the indexer): `imt_root` over its links.
pub fn consumed_root(c: &ImtAccumulator) -> [u8; 32] {
    let leaves: Vec<[u8; 32]> = c.links().iter().map(|(a, b)| imt_leaf(a, b)).collect();
    keccak_merkle_root(&leaves)
}

// ───────────────────────────── wire format ─────────────────────────────
//
// Two new stdin sections for a successor reflection guest, both length-prefixed little-endian with exact
// consumption, both panic-free on any input:
//
//   anchors     = n(u32 ≤ 64) ‖ anchor × n
//   anchor      = outpoint(32) ‖ commitment_hash(32) ‖ voa_next(32) ‖ voa_index(u64) ‖ path ‖
//                 co_low_value(32) ‖ co_low_next(32) ‖ co_low_index(u64) ‖ path
//   path        = len(u32 = 32) ‖ 32 × 32 bytes
//   checkpoints = n(u32 ≤ 8) ‖ (sink_txid(32) ‖ sink_vout(u32) ‖ blob_len(u32) ‖ blob ‖ anchors) × n
//
// `blob` is an ordinary `ProvenanceBlob` (its own serializer, its own 256-hop cap) with an empty etch, no
// cmints and no pool memberships: a checkpoint's roots are anchors or the separately verified `C_0`.

struct Cur<'a> {
    b: &'a [u8],
    i: usize,
}

impl<'a> Cur<'a> {
    fn take(&mut self, n: usize) -> Option<&'a [u8]> {
        let e = self.i.checked_add(n)?;
        if e > self.b.len() {
            return None;
        }
        let s = &self.b[self.i..e];
        self.i = e;
        Some(s)
    }
    fn u32(&mut self) -> Option<u32> {
        Some(u32::from_le_bytes(self.take(4)?.try_into().ok()?))
    }
    fn u64(&mut self) -> Option<u64> {
        Some(u64::from_le_bytes(self.take(8)?.try_into().ok()?))
    }
    fn a32(&mut self) -> Option<[u8; 32]> {
        self.take(32)?.try_into().ok()
    }
    fn path(&mut self) -> Option<Vec<[u8; 32]>> {
        if self.u32()? as usize != KECCAK_TREE_DEPTH {
            return None;
        }
        (0..KECCAK_TREE_DEPTH).map(|_| self.a32()).collect()
    }
}

fn put_path(o: &mut Vec<u8>, p: &[[u8; 32]]) {
    o.extend_from_slice(&(p.len() as u32).to_le_bytes());
    for x in p {
        o.extend_from_slice(x);
    }
}

fn put_anchor(o: &mut Vec<u8>, a: &AnchorWitness) {
    o.extend_from_slice(&a.outpoint);
    o.extend_from_slice(&a.commitment_hash);
    o.extend_from_slice(&a.voa_next);
    o.extend_from_slice(&a.voa_index.to_le_bytes());
    put_path(o, &a.voa_path);
    o.extend_from_slice(&a.co_low_value);
    o.extend_from_slice(&a.co_low_next);
    o.extend_from_slice(&a.co_low_index.to_le_bytes());
    put_path(o, &a.co_low_path);
}

fn get_anchor(c: &mut Cur) -> Option<AnchorWitness> {
    Some(AnchorWitness {
        outpoint: c.a32()?,
        commitment_hash: c.a32()?,
        voa_next: c.a32()?,
        voa_index: c.u64()?,
        voa_path: c.path()?,
        co_low_value: c.a32()?,
        co_low_next: c.a32()?,
        co_low_index: c.u64()?,
        co_low_path: c.path()?,
    })
}

fn put_anchors(o: &mut Vec<u8>, v: &[AnchorWitness]) {
    o.extend_from_slice(&(v.len() as u32).to_le_bytes());
    for a in v {
        put_anchor(o, a);
    }
}

fn get_anchors(c: &mut Cur) -> Option<Vec<AnchorWitness>> {
    let n = c.u32()? as usize;
    if n > MAX_ANCHORS {
        return None;
    }
    (0..n).map(|_| get_anchor(c)).collect()
}

/// Serialize an anchor section.
pub fn serialize_anchors(v: &[AnchorWitness]) -> Vec<u8> {
    let mut o = Vec::new();
    put_anchors(&mut o, v);
    o
}

/// Parse an anchor section; None on any malformation or trailing byte.
pub fn parse_anchors(b: &[u8]) -> Option<Vec<AnchorWitness>> {
    let mut c = Cur { b, i: 0 };
    let v = get_anchors(&mut c)?;
    (c.i == b.len()).then_some(v)
}

/// Field-by-field copy (`ProvenanceWitness` derives nothing in cxfer-core, and this crate does not edit it).
pub fn copy_witness(p: &ProvenanceWitness) -> ProvenanceWitness {
    ProvenanceWitness {
        tx: p.tx.clone(),
        input_commitments: p.input_commitments.clone(),
        output_vouts: p.output_vouts.clone(),
        burned_amount: p.burned_amount,
        input_skip: p.input_skip,
        merkle_index: p.merkle_index,
        merkle_siblings: p.merkle_siblings.clone(),
        confirmed_block_root: p.confirmed_block_root,
        wtxid_siblings: p.wtxid_siblings.clone(),
        coinbase: p.coinbase.clone(),
        coinbase_txid_siblings: p.coinbase_txid_siblings.clone(),
    }
}

/// Serialize a checkpoint section.
pub fn serialize_checkpoints(v: &[Checkpoint]) -> Vec<u8> {
    let mut o = Vec::new();
    o.extend_from_slice(&(v.len() as u32).to_le_bytes());
    for cp in v {
        o.extend_from_slice(&cp.sink_txid);
        o.extend_from_slice(&cp.sink_vout.to_le_bytes());
        let blob = ProvenanceBlob {
            etch_tx: vec![],
            etch_index: 0,
            etch_siblings: vec![],
            etch_wtxid_siblings: vec![],
            etch_coinbase: vec![],
            etch_cb_txid_siblings: vec![],
            cmints: vec![],
            prov: cp.prov.iter().map(copy_witness).collect(),
            pool_memberships: vec![],
        }
        .serialize();
        o.extend_from_slice(&(blob.len() as u32).to_le_bytes());
        o.extend_from_slice(&blob);
        put_anchors(&mut o, &cp.anchors);
    }
    o
}

/// Parse a checkpoint section; None on any malformation, a blob carrying an etch, cmints or pool
/// memberships, a chunk over 256 hops (the blob parser's own cap), more than 8 checkpoints, or a trailing byte.
pub fn parse_checkpoints(b: &[u8]) -> Option<Vec<Checkpoint>> {
    let mut c = Cur { b, i: 0 };
    let n = c.u32()? as usize;
    if n > DEFAULT_MAX_CHECKPOINTS {
        return None;
    }
    let mut out = Vec::with_capacity(n);
    for _ in 0..n {
        let sink_txid = c.a32()?;
        let sink_vout = c.u32()?;
        let len = c.u32()? as usize;
        if len > MAX_BLOB_BYTES {
            return None;
        }
        let pb = ProvenanceBlob::parse(c.take(len)?)?;
        if !pb.etch_tx.is_empty()
            || !pb.cmints.is_empty()
            || !pb.pool_memberships.is_empty()
            || pb.prov.is_empty()
        {
            return None;
        }
        let anchors = get_anchors(&mut c)?;
        out.push(Checkpoint {
            sink_txid,
            sink_vout,
            prov: pb.prov,
            anchors,
        });
    }
    (c.i == b.len()).then_some(out)
}
