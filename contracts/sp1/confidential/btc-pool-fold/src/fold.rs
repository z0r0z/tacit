//! The pool fold: shields, spends and provenance checkpoints applied to the reflection's provenance state in
//! canonical order, all or nothing per batch.

use crate::chain::{verify_carrier, Carrier, ConfirmedBlocks};
use crate::envelope::{self, input_envelope, parse_shield, parse_spend, parse_tx, vin0_transparent_op, PoolNote};
use crate::tree::{Frontier, DEPTH};
use btc_pool_zk_core::{asset_field, big_from_fr, body_hash, boundary, identity, Pt};
use cxfer_core::{bip340_verify, commitment_hash_compressed, compress, decompress, imt_empty_root, imt_insert_transition, outpoint_key};
use num_bigint::BigUint;
use provenance_voa::{
    apply_checkpoints, check_budget, fold_scan, verify_anchor, AnchorWitness, BaseLeaves, BatchBudget, Checkpoint, ConfirmedRoots,
    VoaEntry, VoaFoldWitness, VoaState,
};
use sha2::{Digest, Sha256};

/// `ANCHOR_WINDOW` of the replay: a spend anchors at one of the 144 blocks before its own.
pub const ANCHOR_WINDOW: u32 = 144;
pub const SHIELD_KERNEL_DOMAIN: &[u8] = b"tacit-btc-pool-zk-shield-v1";
pub const PINNED_VK_SHA256: &str = "81ec8357ff3e27901d27524f0207c464a3fc44dfb08c17caa201a7f027700cdc";
pub const STATE_DOMAIN: &[u8] = b"tacit-pool-fold-state-v1";
/// The newest record at or below the window's floor, one per height above it, and the record being written.
pub const MAX_ROOT_RECORDS: usize = ANCHOR_WINDOW as usize + 2;
pub const PINNED_PARAMS_SHA256: &str = "24807dc26cf87ee2700cb330e284f587335cebc1b5784867f60c236d67624bce";

/// Whether a spend in block `height` may anchor at `h_anchor`: `height - ANCHOR_WINDOW <= h_anchor <= height - 1`, the
/// replay's window. Written without `h_anchor + 1`, which wraps at `u32::MAX` in release builds.
pub fn anchor_in_window(h_anchor: u32, height: u32) -> bool {
    h_anchor < height && h_anchor >= height.saturating_sub(ANCHOR_WINDOW)
}

fn sha256(parts: &[&[u8]]) -> [u8; 32] {
    let mut h = Sha256::new();
    for p in parts {
        h.update(p);
    }
    h.finalize().into()
}
fn hex32(b: &[u8; 32]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}

// ───────────────────────────── the pinned verifier ─────────────────────────────

/// The pool's Halo2-KZG verifier (btc-pool-halo2, the relation and key `dapp/btc-pool/pin.json` pins). Built only
/// from artifacts whose SHA-256 equals the pin, so a different key or SRS cannot be substituted.
pub struct PoolVerifier {
    params: btc_pool_halo2::Params,
    vk: btc_pool_halo2::Vk,
}

impl PoolVerifier {
    pub fn from_pinned_artifacts(params: &[u8], vk: &[u8]) -> Result<Self, &'static str> {
        if hex32(&sha256(&[vk])) != PINNED_VK_SHA256 {
            return Err("fold: verifying key is not the pinned one");
        }
        if hex32(&sha256(&[params])) != PINNED_PARAMS_SHA256 {
            return Err("fold: SRS parameters are not the pinned ones");
        }
        Ok(PoolVerifier {
            params: btc_pool_halo2::srs::read_params(params).map_err(|_| "fold: params unreadable")?,
            vk: btc_pool_halo2::vk_from_bytes(vk).map_err(|_| "fold: vk unreadable")?,
        })
    }
    pub fn verify(&self, publics: &[String], proof: &[u8]) -> bool {
        match btc_pool_halo2::publics_from_dec(publics) {
            Ok(p) => btc_pool_halo2::verify(&self.params, &self.vk, &p, proof),
            Err(_) => false,
        }
    }
}

/// The circuit's 12 public inputs (`envelopePublics`): root, bodyHash, assetF, nf[2], outLeaf[3], exitC, depC.
/// Empty slots are 0; an absent exitC / depC is the BabyJub identity.
pub fn envelope_publics(root: &[u8; 32], body: &[u8], asset: &[u8; 32], nf: &[[u8; 32]], leaves: &[PoolNote], exit_c: Option<Pt>, dep_c: Option<Pt>) -> Vec<String> {
    let dec = |b: &[u8; 32]| BigUint::from_bytes_be(b).to_string();
    let mut v = vec![dec(root), big_from_fr(&body_hash(body)).to_string(), big_from_fr(&asset_field(asset)).to_string()];
    for i in 0..2 {
        v.push(nf.get(i).map(dec).unwrap_or_else(|| "0".into()));
    }
    for i in 0..3 {
        v.push(leaves.get(i).map(|n| dec(&n.leaf)).unwrap_or_else(|| "0".into()));
    }
    for p in [exit_c.unwrap_or_else(identity), dep_c.unwrap_or_else(identity)] {
        v.push(big_from_fr(&p.0).to_string());
        v.push(big_from_fr(&p.1).to_string());
    }
    v
}

// ───────────────────────────── state ─────────────────────────────

/// What the fold adds to (or shares with) a successor reflection's committed state. Root-only: every write is a
/// witnessed transition, as a guest would run it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PoolFoldState {
    /// The VOA (provenance-voa). Checkpoints and pool exits write it.
    pub voa: VoaState,
    /// The consumed-outpoint IMT, shared with the burn-deposit fast lane: a shield input is consumed here, so a note
    /// enters the pool, or leaves on the fast lane, once.
    pub consumed_root: [u8; 32],
    pub consumed_slots: u64,
    /// The pool's spent-nullifier IMT.
    pub nf_root: [u8; 32],
    pub nf_slots: u64,
    pub tree: Frontier,
    /// `(height, root)` after the last pool envelope at or below that height, kept for the anchor window.
    pub roots: Vec<(u32, [u8; 32])>,
    /// The first height the pool is replayed from (`BTC_POOL_START_HEIGHT`).
    pub start_height: u32,
    /// The last folded envelope's canonical position (height, tx index, vin).
    pub last: Option<(u32, u32, u32)>,
    /// Outputs of the last folded carrier already claimed by an exit or a want (`claimed` in acceptSpend).
    pub carrier_claims: Option<([u8; 32], Vec<u32>)>,
}

impl PoolFoldState {
    pub fn genesis(start_height: u32, consumed_root: [u8; 32], consumed_slots: u64) -> Self {
        let tree = Frontier::new();
        PoolFoldState {
            voa: VoaState::genesis(),
            consumed_root,
            consumed_slots,
            nf_root: imt_empty_root(),
            nf_slots: 1,
            roots: vec![(start_height.saturating_sub(1), tree.root)],
            tree,
            start_height,
            last: None,
            carrier_claims: None,
        }
    }

    /// R[h] as a spend in block `height` sees it: the tree root after every envelope at or below `h`. `None` unless
    /// `h` is inside the replayed range and the anchor window, so no root is returned for `height` itself or above.
    pub fn root_at(&self, h: u32, height: u32) -> Option<[u8; 32]> {
        if h < self.start_height || !anchor_in_window(h, height) {
            return None;
        }
        self.roots.iter().rev().find(|(x, _)| *x <= h).map(|(_, r)| *r)
    }

    fn record_root(&mut self, height: u32) {
        let root = self.tree.root;
        match self.roots.last_mut() {
            Some((h, r)) if *h == height => *r = root,
            _ => self.roots.push((height, root)),
        }
        // Keep the newest record at or below the window's floor and everything above it.
        let floor = height.saturating_sub(ANCHOR_WINDOW);
        while self.roots.len() > 1 && self.roots[1].0 <= floor {
            self.roots.remove(0);
        }
    }

    /// Structural invariants every state reached from `genesis` by `apply_batch` satisfies. A state that fails them is
    /// refused before any envelope is read (`apply_batch`, `resume`).
    pub fn validate(&self) -> Result<(), &'static str> {
        if self.tree.left.len() != DEPTH || self.tree.size > 1u64 << DEPTH {
            return Err("fold state: malformed note-tree frontier");
        }
        if self.consumed_slots == 0 || self.nf_slots == 0 || self.consumed_slots > provenance_voa::TREE_SLOTS || self.nf_slots > provenance_voa::TREE_SLOTS {
            return Err("fold state: malformed set counters");
        }
        if self.roots.is_empty() || self.roots.len() > MAX_ROOT_RECORDS {
            return Err("fold state: malformed root window");
        }
        if self.roots.windows(2).any(|w| w[0].0 >= w[1].0) || self.roots[0].0 < self.start_height.saturating_sub(1) {
            return Err("fold state: root window out of order");
        }
        let newest = self.roots[self.roots.len() - 1];
        if newest.1 != self.tree.root {
            return Err("fold state: newest recorded root is not the tree's");
        }
        match (self.last, &self.carrier_claims) {
            (None, None) => {
                if self.tree.size != 0 || self.roots.len() != 1 || newest.0 != self.start_height.saturating_sub(1) {
                    return Err("fold state: envelopes recorded without a position");
                }
            }
            (Some(last), Some((_, claims))) => {
                if last.0 < self.start_height || newest.0 != last.0 {
                    return Err("fold state: position and root window disagree");
                }
                let mut c = claims.clone();
                c.sort_unstable();
                c.dedup();
                if c.len() != claims.len() {
                    return Err("fold state: an output claimed twice");
                }
            }
            _ => return Err("fold state: position and carrier claims disagree"),
        }
        Ok(())
    }

    /// The canonical encoding the digest commits: every persistent field, fixed widths, explicit lengths for the
    /// variable-length ones and explicit presence for the optional ones, so no two distinct states share an encoding.
    /// Two normalizations, both of state that cannot change any later acceptance: frontier slots at levels where the
    /// tree's size has a zero bit (never read before `append` overwrites them) are encoded as zero, and a carrier's
    /// claimed outputs are encoded as a sorted set.
    pub fn encode(&self) -> Vec<u8> {
        let mut b = STATE_DOMAIN.to_vec();
        let (vr, vc) = self.voa.digest_fields();
        b.extend_from_slice(&vr);
        b.extend_from_slice(&vc);
        b.extend_from_slice(&self.consumed_root);
        b.extend_from_slice(&self.consumed_slots.to_be_bytes());
        b.extend_from_slice(&self.nf_root);
        b.extend_from_slice(&self.nf_slots.to_be_bytes());
        b.extend_from_slice(&self.tree.size.to_be_bytes());
        b.extend_from_slice(&self.tree.root);
        b.extend_from_slice(&(self.tree.left.len() as u32).to_be_bytes());
        for (i, l) in self.tree.left.iter().enumerate() {
            let live = i < 64 && (self.tree.size >> i) & 1 == 1;
            b.extend_from_slice(if live { l } else { &[0u8; 32] });
        }
        b.extend_from_slice(&self.start_height.to_be_bytes());
        b.extend_from_slice(&(self.roots.len() as u32).to_be_bytes());
        for (h, r) in &self.roots {
            b.extend_from_slice(&h.to_be_bytes());
            b.extend_from_slice(r);
        }
        match self.last {
            None => b.push(0),
            Some((h, t, v)) => {
                b.push(1);
                for x in [h, t, v] {
                    b.extend_from_slice(&x.to_be_bytes());
                }
            }
        }
        match &self.carrier_claims {
            None => b.push(0),
            Some((txid, claims)) => {
                b.push(1);
                b.extend_from_slice(txid);
                let mut c = claims.clone();
                c.sort_unstable();
                b.extend_from_slice(&(c.len() as u32).to_be_bytes());
                for v in c {
                    b.extend_from_slice(&v.to_be_bytes());
                }
            }
        }
        b
    }

    /// keccak of the canonical encoding: what a successor's digest would carry (Track B decides where).
    pub fn digest(&self) -> [u8; 32] {
        cxfer_core::keccak_bytes(&self.encode())
    }

    /// A batch boundary: a state handed back to the fold is accepted only if it is well formed and its digest is the
    /// one the previous batch attested. This is the check a guest makes on its prior state.
    pub fn resume(&self, attested: &[u8; 32]) -> Result<(), &'static str> {
        self.validate()?;
        if self.digest() != *attested {
            return Err("fold state: digest is not the attested one");
        }
        Ok(())
    }
}

// ───────────────────────────── operations ─────────────────────────────

/// A witnessed IMT insert (`imt_insert_transition`): the straddling low leaf and both paths. It also proves the key
/// was absent, so a consumed outpoint or a spent nullifier cannot be inserted again.
#[derive(Clone, Debug)]
pub struct ImtInsert {
    pub low_value: [u8; 32],
    pub low_next: [u8; 32],
    pub low_index: u64,
    pub low_path: Vec<[u8; 32]>,
    pub new_path: Vec<[u8; 32]>,
}

fn imt_insert(root: &mut [u8; 32], slots: &mut u64, key: &[u8; 32], w: &ImtInsert) -> Result<(), &'static str> {
    if w.low_index >= provenance_voa::TREE_SLOTS || *slots >= provenance_voa::TREE_SLOTS {
        return Err("fold: index beyond the tree");
    }
    *root = imt_insert_transition(root, key, &w.low_value, &w.low_next, w.low_index, &w.low_path, *slots, &w.new_path).ok_or("fold: already present, or insert witness invalid")?;
    *slots += 1;
    Ok(())
}

/// One shield input: its commitment (public: the VOA value binds it), the anchor proving the note, and the consume.
#[derive(Clone, Debug)]
pub struct ShieldInput {
    pub commitment: [u8; 33],
    pub anchor: AnchorWitness,
    pub consume: ImtInsert,
}

pub struct ShieldOp {
    pub carrier: Carrier,
    pub inputs: Vec<ShieldInput>,
}

pub struct SpendOp {
    pub carrier: Carrier,
    pub vin: u32,
    pub nullifiers: Vec<ImtInsert>,
    /// The VOA insert of the exit note, when the spend exits.
    pub exit: Option<VoaFoldWitness>,
}

pub enum Op {
    /// A provenance checkpoint (provenance-voa). Witness data, not an on-chain event: it may sit anywhere before the
    /// envelope that anchors on it, and after the exit it anchors on.
    Checkpoint { cp: Checkpoint, fold: Vec<VoaFoldWitness> },
    Shield(ShieldOp),
    Spend(SpendOp),
}

/// What the batch is checked against: facts of the reflection's state and the batch's anchored header chain.
pub struct Context<'a> {
    pub asset: [u8; 32],
    pub base: &'a BaseLeaves,
    pub roots: &'a ConfirmedRoots,
    pub blocks: &'a ConfirmedBlocks,
    pub verifier: &'a PoolVerifier,
    pub budget: BatchBudget,
}

#[derive(Debug, Default, PartialEq, Eq)]
pub struct Report {
    pub checkpoints: usize,
    pub voa_from_checkpoints: u64,
    pub shields: usize,
    pub inputs_consumed: usize,
    pub spends: usize,
    pub nullifiers: usize,
    pub exits: usize,
    pub leaves: usize,
}

/// Apply `ops` in order. All or nothing: on `Err` the state is unchanged.
pub fn apply_batch(state: &mut PoolFoldState, ctx: &Context, ops: &[Op]) -> Result<Report, &'static str> {
    let sizes: Vec<usize> = ops.iter().filter_map(|o| if let Op::Checkpoint { cp, .. } = o { Some(cp.prov.len()) } else { None }).collect();
    check_budget(&sizes, &ctx.budget)?;
    state.validate()?;
    let unlimited = BatchBudget { max_hops: usize::MAX, max_checkpoints: usize::MAX };
    let mut s = state.clone();
    let mut rep = Report::default();
    for op in ops {
        match op {
            Op::Checkpoint { cp, fold } => {
                rep.voa_from_checkpoints += apply_checkpoints(&mut s.voa, &ctx.asset, ctx.base, &s.consumed_root, std::slice::from_ref(cp), std::slice::from_ref(fold), &unlimited, ctx.roots)?;
                rep.checkpoints += 1;
            }
            Op::Shield(sh) => fold_shield(&mut s, ctx, sh, &mut rep)?,
            Op::Spend(sp) => fold_spend(&mut s, ctx, sp, &mut rep)?,
        }
    }
    *state = s;
    Ok(rep)
}

fn advance(s: &mut PoolFoldState, key: (u32, u32, u32), txid: &[u8; 32]) -> Result<(), &'static str> {
    if key.0 < s.start_height {
        return Err("fold: carrier below the pool's start height");
    }
    if let Some(last) = s.last {
        if key <= last {
            return Err("fold: envelope out of canonical order");
        }
    }
    if s.carrier_claims.as_ref().map(|(t, _)| t != txid).unwrap_or(true) {
        s.carrier_claims = Some((*txid, vec![]));
    }
    s.last = Some(key);
    Ok(())
}

fn append_leaves(s: &mut PoolFoldState, outs: &[PoolNote], height: u32, rep: &mut Report) -> Result<(), &'static str> {
    for o in outs {
        s.tree.append(&o.leaf).ok_or("fold: note tree is full")?;
        rep.leaves += 1;
    }
    s.record_root(height);
    Ok(())
}

fn fold_shield(s: &mut PoolFoldState, ctx: &Context, op: &ShieldOp, rep: &mut Report) -> Result<(), &'static str> {
    let txid = verify_carrier(ctx.blocks, &op.carrier).ok_or("fold: carrier not proven in a canonical block")?;
    let tx = parse_tx(&op.carrier.tx).ok_or("fold: carrier unparsable")?;
    advance(s, (op.carrier.height, op.carrier.tx_index, 0), &txid)?;
    let env = input_envelope(&tx, 0).ok_or("fold: no envelope on vin 0")?;
    let sh = parse_shield(&env).ok_or("fold: not a canonical shield")?;
    if sh.asset != ctx.asset {
        return Err("fold: shield of another asset");
    }
    if tx.inputs.len() < sh.n_in + 1 || op.inputs.len() != sh.n_in {
        return Err("fold: shield inputs do not match the carrier");
    }
    // Each input: the exact outpoint of vin[1 + k], proven a VOA note not yet consumed, bound to its commitment, consumed.
    let mut sum = None;
    let mut msg = vec![SHIELD_KERNEL_DOMAIN.to_vec()];
    for (k, w) in op.inputs.iter().enumerate() {
        let (itxid, ivout, _) = &tx.inputs[1 + k];
        let key = outpoint_key(itxid, *ivout);
        if w.anchor.outpoint != key {
            return Err("fold: anchor is not the carrier's input");
        }
        let (_, ch) = verify_anchor(&ctx.asset, &s.voa.root, &s.consumed_root, &w.anchor).ok_or("fold: shield input not backed (no VOA note, or already consumed)")?;
        if commitment_hash_compressed(&w.commitment) != Some(ch) {
            return Err("fold: input commitment is not the anchored note's");
        }
        let c = decompress(&w.commitment).ok_or("fold: input commitment not a point")?;
        sum = Some(match sum { None => c, Some(t) => t + c });
        imt_insert(&mut s.consumed_root, &mut s.consumed_slots, &key, &w.consume)?;
        msg.push(itxid.to_vec());
        msg.push(ivout.to_le_bytes().to_vec());
        rep.inputs_consumed += 1;
    }
    // Kernel: E = C_pool − ΣC_in carries no H component, so the pool commitment holds exactly the inputs' value.
    let bd = boundary::parse(&sh.boundary).ok_or("fold: boundary malformed")?;
    let c_pool = decompress(&bd.c_secp).ok_or("fold: pool commitment not a point")?;
    let sum = sum.ok_or("fold: shield without inputs")?;
    if c_pool == sum {
        return Err("fold: kernel excess is infinity");
    }
    let ec = compress(&(c_pool - sum));
    msg.push(sh.body.clone());
    let refs: Vec<&[u8]> = msg.iter().map(|x| x.as_slice()).collect();
    if !bip340_verify(&sh.kernel_sig, &sha256(&refs), ec[1..].try_into().unwrap()) {
        return Err("fold: kernel signature does not verify");
    }
    // Boundary: the same value on BabyJub (depC), range-bound; the circuit spends depC into the outputs.
    let dep_c = boundary::verify(&bd).ok_or("fold: boundary does not verify")?;
    let publics = envelope_publics(&[0u8; 32], &sh.body, &sh.asset, &[], &sh.outputs, None, Some(dep_c));
    if !ctx.verifier.verify(&publics, &sh.proof) {
        return Err("fold: shield proof does not verify");
    }
    append_leaves(s, &sh.outputs, op.carrier.height, rep)?;
    rep.shields += 1;
    Ok(())
}

fn fold_spend(s: &mut PoolFoldState, ctx: &Context, op: &SpendOp, rep: &mut Report) -> Result<(), &'static str> {
    let txid = verify_carrier(ctx.blocks, &op.carrier).ok_or("fold: carrier not proven in a canonical block")?;
    let tx = parse_tx(&op.carrier.tx).ok_or("fold: carrier unparsable")?;
    let h = op.carrier.height;
    advance(s, (h, op.carrier.tx_index, op.vin), &txid)?;
    let env = input_envelope(&tx, op.vin as usize).ok_or("fold: no envelope on that input")?;
    // carrierPoolEnvelopes: a carrier whose vin 0 holds a shield is read for that shield alone.
    if matches!(input_envelope(&tx, 0), Some(e0) if e0[0] == envelope::T_BTC_SHIELD) {
        return Err("fold: a shield carrier holds no spend");
    }
    let sp = parse_spend(&env).ok_or("fold: not a canonical spend")?;
    if sp.asset != ctx.asset {
        return Err("fold: spend of another asset");
    }
    if sp.proof.is_empty() {
        return Err("fold: an aggregate-covered spend (no proof) is not folded by this spike");
    }
    if !anchor_in_window(sp.h_anchor, h) {
        return Err("fold: h_anchor outside the window");
    }
    let root = s.root_at(sp.h_anchor, h).ok_or("fold: no root for h_anchor")?;
    if let Some((bt, bv)) = sp.bind {
        if !tx.inputs.iter().any(|(t, v, _)| *t == bt && *v == bv) {
            return Err("fold: carrier does not spend the bound outpoint");
        }
    }
    if op.nullifiers.len() != sp.nullifiers.len() {
        return Err("fold: one insert witness per nullifier");
    }
    for (nf, w) in sp.nullifiers.iter().zip(&op.nullifiers) {
        imt_insert(&mut s.nf_root, &mut s.nf_slots, nf, w).map_err(|_| "fold: nullifier already spent, or insert witness invalid")?;
        rep.nullifiers += 1;
    }
    let claims = &mut s.carrier_claims.as_mut().expect("set by advance").1;
    let mut exit_c = None;
    if let Some(x) = &sp.exit {
        if vin0_transparent_op(&tx) {
            return Err("fold: exit in a carrier whose vin 0 holds a transparent Tacit op");
        }
        let (_, spk) = tx.outputs.get(x.vout as usize).ok_or("fold: exit_vout is not an output of the carrier")?;
        if claims.contains(&x.vout) {
            return Err("fold: exit_vout already claimed in this carrier");
        }
        if sha256(&[spk]) != x.dest_spk_hash {
            return Err("fold: exit scriptPubKey does not match dest_spk_hash");
        }
        exit_c = Some(boundary::verify_bytes(&x.boundary).ok_or("fold: exit boundary does not verify")?);
    }
    if let Some(w) = &sp.want {
        let (value, spk) = tx.outputs.get(w.vout as usize).ok_or("fold: want vout is not an output of the carrier")?;
        if sp.exit.as_ref().map(|x| x.vout) == Some(w.vout) || claims.contains(&w.vout) {
            return Err("fold: want vout already claimed");
        }
        if *value < w.value || sha256(&[spk]) != w.spk_hash {
            return Err("fold: want output does not pay as named");
        }
    }
    let publics = envelope_publics(&root, &sp.body, &sp.asset, &sp.nullifiers, &sp.outputs, exit_c, None);
    if !ctx.verifier.verify(&publics, &sp.proof) {
        return Err("fold: spend proof does not verify");
    }
    if let Some(x) = &sp.exit {
        claims.push(x.vout);
    }
    if let Some(w) = &sp.want {
        claims.push(w.vout);
    }
    append_leaves(s, &sp.outputs, h, rep)?;
    // The exit is a transparent note at the carrier's exact output: it enters the VOA, so a reshield or a transfer of it
    // can anchor there. Only a fresh insert: an outpoint already in the VOA is never re-recorded.
    if let Some(x) = &sp.exit {
        let bd = boundary::parse(&x.boundary).ok_or("fold: boundary malformed")?;
        let entry = VoaEntry { outpoint: outpoint_key(&txid, x.vout), asset: ctx.asset, commitment_hash: commitment_hash_compressed(&bd.c_secp).ok_or("fold: exit commitment not a point")? };
        let w = op.exit.as_ref().ok_or("fold: exit without a VOA witness")?;
        if !fold_scan(&mut s.voa, &entry, 0, w)? {
            return Err("fold: exit outpoint already in the VOA");
        }
        rep.exits += 1;
    } else if op.exit.is_some() {
        return Err("fold: VOA witness for a spend without an exit");
    }
    rep.spends += 1;
    Ok(())
}
