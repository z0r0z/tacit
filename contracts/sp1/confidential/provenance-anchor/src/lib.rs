//! Provenance anchors for Bitcoin shielded-pool exits (`0x6D`) and long transfer histories (`ncx > 256`),
//! for a successor reflection fold (`docs/STUCK-TAC-POOL-BACKING.md`, Option D: design + tests, no deploy).
//!
//! Two gaps block `cxfer_core::burn_deposit` today (`docs/STUCK-TAC-BOUNTY.md` §1):
//!   1. `T_BTC_SPEND` (`0x6D`) exits create a transparent note `(asset, C_secp)` with no `T_CXFER` parent.
//!   2. Histories past 256 transfers hit `ncx > 256` in `burn_deposit.rs`; `reflect.rs` step 4 refuses
//!      `pool_memberships` shortcuts because `bitcoinPoolRoot` leaves commit `(asset, cx, cy, owner)` with
//!      no outpoint binding, noting that a shortcut needs an outpoint→leaf accumulator.
//!
//! This crate supplies both pieces without requiring private note openings (mainnet `0x6C`/`0x6D` never
//! publish plaintext values or blindings):
//!   - [`PoolBackingState`] replays confirmed carrier transactions in canonical input order (`fold_carrier`),
//!     matching `worker/src/btc-shielded-pool.js` and `DESIGN-btc-shielded-pool-security.md` (G1/G2/G3/G9):
//!     BIP141 carrier auth, BIP-340 shield kernel conservation (`E = C_secp − Σ C_in`), in-crate 825-byte
//!     sigma + 64-bit BP+ boundary check, `T_CXFER_BOUND` / consumed-outpoint refusal, depth-32 Poseidon
//!     frontier (`PoseidonFrontier`), 144-block anchor window, cross-block nullifiers, `T_BTC_AGG` (`0x6E`),
//!     and per-asset taint on unbacked shields so live reflection never halts.
//!   - [`AnchorSet`] is the outpoint→commitment accumulator unifying pool-exit anchors and `<= 256`-hop
//!     checkpoints verified by `cxfer_core::burn_deposit::verify_provenance_dag_leaves`, backed by one
//!     shared consumed-outpoint set (`consumed_burns`).

use btc_pool_zk_core::{boundary as zk_boundary, fr_to_be, fr_u64, identity, poseidon, zeros, Pt};
use cxfer_core::burn_deposit::{verify_provenance_dag_leaves, VerifiedCxfer};
use cxfer_core::{
    bip340_verify, commitment_hash_compressed, compress, decompress, outpoint_key, Point,
};
use std::collections::{BTreeMap, BTreeSet};

pub const ANCHOR_MAX_HOPS: u32 = 256;
pub const TREE_DEPTH: usize = btc_pool_zk_core::TREE_DEPTH;

pub const T_BTC_SHIELD: u8 = 0x6c;
pub const T_BTC_SPEND: u8 = 0x6d;
pub const T_BTC_AGG: u8 = 0x6e;

pub const AGG_WRAP_PLONK: u8 = 1;
pub const AGG_WRAP_GROTH16: u8 = 2;
pub const AGG_PROOF_MAX: usize = 4096;

pub const POOL_OUTPUT_LEN: usize = 32 + 33 + 24;
pub const BOUNDARY_LEN: usize = 33 + 32 + 169 + 591;
pub const EXIT_LEN: usize = 4 + 32 + BOUNDARY_LEN;
pub const WANT_LEN: usize = 4 + 8 + 32;
pub const BIND_LEN: usize = 36;
pub const PROOF_MAX: usize = 4096;
pub const SPEND_MAX_IN: usize = 2;
pub const SPEND_MAX_OUT: usize = 3;
pub const SHIELD_MAX_IN: usize = 8;
pub const KERNEL_SIG_LEN: usize = 64;
pub const ANCHOR_WINDOW: u32 = 144;

const SHIELD_KERNEL_DOMAIN: &[u8] = b"tacit-btc-pool-zk-shield-v1";
const AGG_STATEMENT_DOMAIN: &[u8] = b"tacit-btc-pool-agg-v1";
const POOL_STATE_DIGEST_DOMAIN: &[u8] = b"tacit-pool-backing-state-v1";
const ANCHOR_SET_DIGEST_DOMAIN: &[u8] = b"tacit-provenance-anchor-set-v1";

/// BN254 scalar field modulus `p`, big-endian (`P_FR` in `dapp/btc-pool-zk.js`).
pub const P_FR_BE: [u8; 32] = [
    0x30, 0x64, 0x4e, 0x72, 0xe1, 0x31, 0xa0, 0x29, 0xb8, 0x50, 0x45, 0xb6, 0x81, 0x81, 0x58, 0x5d,
    0x28, 0x33, 0xe8, 0x48, 0x79, 0xb9, 0x70, 0x91, 0x43, 0xe1, 0xf5, 0x93, 0xf0, 0x00, 0x00, 0x01,
];

/// Twelve 32-byte big-endian circuit public inputs in `spend.circom` / `btc-pool-halo2` order:
/// `[root, bodyHash, asset, nf[0], nf[1], outLeaf[0], outLeaf[1], outLeaf[2], exitC.x, exitC.y, depC.x, depC.y]`.
pub type SpendPublicInputs = [[u8; 32]; 12];

/// External Halo2-KZG (or Groth16) spend proof verifier against the 12 derived public inputs.
pub type SpendProofVerifier<'a> = &'a dyn Fn(&[u8], &SpendPublicInputs) -> bool;

/// External `T_BTC_AGG` verifier: `(wrap, proof_bytes, statement_sha256) -> bool`.
pub type AggregateProofVerifier<'a> = &'a dyn Fn(u8, &[u8], &[u8; 32]) -> bool;

pub fn is_canonical_field(b: &[u8; 32]) -> bool {
    *b < P_FR_BE
}

pub fn is_nonzero_field(b: &[u8; 32]) -> bool {
    *b != [0u8; 32] && *b < P_FR_BE
}

fn fr_from_be_canonical(bytes: &[u8; 32]) -> Option<Pt> {
    if !is_canonical_field(bytes) {
        return None;
    }
    let shift32 = fr_u64(1u64 << 32);
    let shift64 = shift32 * shift32;
    let mut acc = fr_u64(0);
    for chunk in bytes.as_chunks::<8>().0 {
        acc = acc * shift64 + fr_u64(u64::from_be_bytes(*chunk));
    }
    Some((acc, acc))
}

/// Strictly SEC1-compressed secp256k1 point (`0x02` or `0x03`).
/// `k256` also accepts 33-byte `0x05` compact tags, which `worker/src/btc-shielded-pool.js` rejects.
fn decompress_compressed_secp(b: &[u8; 33]) -> Option<Point> {
    if b[0] != 0x02 && b[0] != 0x03 {
        return None;
    }
    decompress(b)
}

fn point_is_identity(p: &Point) -> bool {
    compress(p)[0] == 0
}

// ───────────────────────────── boundary, kernel & circuit publics ─────────────────────────────

/// Verify an 825-byte boundary in-crate with no private opening (cross-curve sigma + 64-bit BP+).
pub fn verify_boundary(boundary: &Boundary<'_>) -> Option<Pt> {
    let mut raw = Vec::with_capacity(BOUNDARY_LEN);
    raw.extend_from_slice(&boundary.c_secp);
    raw.extend_from_slice(&boundary.c_bjj);
    raw.extend_from_slice(boundary.proof);
    zk_boundary::verify_bytes(&raw)
}

/// Verify a boundary and check its transparent Pedersen opening (for wallets / burn-time checks).
pub fn boundary_opens(boundary: &Boundary<'_>, value: u64, blinding: &[u8; 32]) -> bool {
    if value == 0 || verify_boundary(boundary).is_none() {
        return false;
    }
    match decompress_compressed_secp(&boundary.c_secp) {
        Some(c) => {
            cxfer_core::verify_pedersen_opening(&c, value, &cxfer_core::scalar_reduce_be(blinding))
        }
        None => false,
    }
}

/// `SHA-256("tacit-btc-pool-zk-shield-v1" ‖ (txid_wire ‖ vout_le)×n_in ‖ body)`.
pub fn shield_kernel_msg(body: &[u8], outpoints: &[([u8; 32], u32)]) -> [u8; 32] {
    let mut buf =
        Vec::with_capacity(SHIELD_KERNEL_DOMAIN.len() + outpoints.len() * 36 + body.len());
    buf.extend_from_slice(SHIELD_KERNEL_DOMAIN);
    for (txid, vout) in outpoints {
        buf.extend_from_slice(txid);
        buf.extend_from_slice(&vout.to_le_bytes());
    }
    buf.extend_from_slice(body);
    cxfer_core::bitcoin::sha256_once(&buf)
}

/// Verify `T_BTC_SHIELD` BIP-340 conservation: `E = C_secp − Σ C_in ≠ O`, `kernel_sig` valid under `x(E)`.
pub fn verify_shield_kernel(
    body: &ShieldBody<'_>,
    outpoints: &[([u8; 32], u32)],
    input_commitments: &[[u8; 33]],
) -> bool {
    if outpoints.len() != body.n_in || input_commitments.len() != body.n_in {
        return false;
    }
    let mut sum = Point::default();
    for c_bytes in input_commitments {
        let Some(c) = decompress_compressed_secp(c_bytes) else {
            return false;
        };
        sum += c;
    }
    let Some(c_pool) = decompress_compressed_secp(&body.boundary.c_secp) else {
        return false;
    };
    let excess = c_pool - sum;
    if point_is_identity(&excess) {
        return false;
    }
    let compressed_e = compress(&excess);
    let mut pub_x = [0u8; 32];
    pub_x.copy_from_slice(&compressed_e[1..33]);
    bip340_verify(
        &body.kernel_sig,
        &shield_kernel_msg(body.body, outpoints),
        &pub_x,
    )
}

pub fn shield_public_inputs(body: &ShieldBody<'_>, dep_c: &Pt) -> SpendPublicInputs {
    let id = identity();
    let mut out = [[0u8; 32]; 12];
    out[1] = fr_to_be(&btc_pool_zk_core::body_hash(body.body));
    out[2] = fr_to_be(&btc_pool_zk_core::asset_field(&body.asset));
    for (i, o) in body.outputs.iter().enumerate() {
        out[5 + i].copy_from_slice(&o[..32]);
    }
    out[8] = fr_to_be(&id.0);
    out[9] = fr_to_be(&id.1);
    out[10] = fr_to_be(&dep_c.0);
    out[11] = fr_to_be(&dep_c.1);
    out
}

pub fn spend_public_inputs(
    body: &SpendBody<'_>,
    root: &[u8; 32],
    exit_c: Option<&Pt>,
) -> Option<SpendPublicInputs> {
    if !is_canonical_field(root) {
        return None;
    }
    let id = identity();
    let ex = exit_c.unwrap_or(&id);
    let mut out = [[0u8; 32]; 12];
    out[0] = *root;
    out[1] = fr_to_be(&btc_pool_zk_core::body_hash(body.body));
    out[2] = fr_to_be(&btc_pool_zk_core::asset_field(&body.asset));
    for (i, nf) in body.nullifiers.iter().enumerate() {
        out[3 + i] = *nf;
    }
    for (i, o) in body.outputs.iter().enumerate() {
        out[5 + i].copy_from_slice(&o[..32]);
    }
    out[8] = fr_to_be(&ex.0);
    out[9] = fr_to_be(&ex.1);
    out[10] = fr_to_be(&id.0);
    out[11] = fr_to_be(&id.1);
    Some(out)
}

/// `SHA-256("tacit-btc-pool-agg-v1" ‖ vk_digest(64) ‖ n(u32 LE) ‖ publics…)`.
pub fn aggregate_statement(vk_digest: &[u8; 64], publics_list: &[SpendPublicInputs]) -> [u8; 32] {
    let mut buf =
        Vec::with_capacity(AGG_STATEMENT_DOMAIN.len() + 64 + 4 + publics_list.len() * 12 * 32);
    buf.extend_from_slice(AGG_STATEMENT_DOMAIN);
    buf.extend_from_slice(vk_digest);
    buf.extend_from_slice(&(publics_list.len() as u32).to_le_bytes());
    for pubs in publics_list {
        for field in pubs {
            buf.extend_from_slice(field);
        }
    }
    cxfer_core::bitcoin::sha256_once(&buf)
}

// ───────────────────────────── wire parsing (DESIGN-btc-shielded-pool.md §3) ─────────────────────────────

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Boundary<'a> {
    pub c_secp: [u8; 33],
    pub c_bjj: [u8; 32],
    pub proof: &'a [u8],
}

impl<'a> Boundary<'a> {
    pub const LEN: usize = BOUNDARY_LEN;

    pub fn parse(bytes: &'a [u8]) -> Option<Self> {
        if bytes.len() != BOUNDARY_LEN {
            return None;
        }
        let c_secp: [u8; 33] = bytes[..33].try_into().ok()?;
        decompress_compressed_secp(&c_secp)?;
        let c_bjj: [u8; 32] = bytes[33..65].try_into().ok()?;
        Some(Self {
            c_secp,
            c_bjj,
            proof: &bytes[65..],
        })
    }
}

fn parse_pool_output(raw: &[u8]) -> Option<[u8; POOL_OUTPUT_LEN]> {
    let out: [u8; POOL_OUTPUT_LEN] = raw.try_into().ok()?;
    let leaf: [u8; 32] = out[..32].try_into().ok()?;
    let pk_eph: [u8; 33] = out[32..65].try_into().ok()?;
    if !is_nonzero_field(&leaf) || decompress_compressed_secp(&pk_eph).is_none() {
        return None;
    }
    Some(out)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct SpendExit<'a> {
    pub exit_vout: u32,
    pub dest_spk_hash: [u8; 32],
    pub boundary: Boundary<'a>,
}

impl<'a> SpendExit<'a> {
    fn parse(bytes: &'a [u8]) -> Option<Self> {
        if bytes.len() != EXIT_LEN {
            return None;
        }
        Some(Self {
            exit_vout: u32::from_le_bytes(bytes[..4].try_into().ok()?),
            dest_spk_hash: bytes[4..36].try_into().ok()?,
            boundary: Boundary::parse(&bytes[36..])?,
        })
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ShieldBody<'a> {
    pub asset: [u8; 32],
    pub n_in: usize,
    pub outputs: Vec<[u8; POOL_OUTPUT_LEN]>,
    pub boundary: Boundary<'a>,
    pub kernel_sig: [u8; KERNEL_SIG_LEN],
    pub proof: &'a [u8],
    pub body: &'a [u8],
}

impl<'a> ShieldBody<'a> {
    pub fn parse(payload: &'a [u8]) -> Option<Self> {
        let mut p = 0usize;
        let take = |n: usize, p: &mut usize| -> Option<&'a [u8]> {
            let end = p.checked_add(n)?;
            let s = payload.get(*p..end)?;
            *p = end;
            Some(s)
        };
        if *take(1, &mut p)?.first()? != T_BTC_SHIELD {
            return None;
        }
        let asset: [u8; 32] = take(32, &mut p)?.try_into().ok()?;
        let n_in = *take(1, &mut p)?.first()? as usize;
        if !(1..=SHIELD_MAX_IN).contains(&n_in) {
            return None;
        }
        let n_out = *take(1, &mut p)?.first()? as usize;
        if !(1..=SPEND_MAX_OUT).contains(&n_out) {
            return None;
        }
        let mut outputs = Vec::with_capacity(n_out);
        for _ in 0..n_out {
            outputs.push(parse_pool_output(take(POOL_OUTPUT_LEN, &mut p)?)?);
        }
        let boundary = Boundary::parse(take(BOUNDARY_LEN, &mut p)?)?;
        let body = &payload[..p];
        let kernel_sig: [u8; KERNEL_SIG_LEN] = take(KERNEL_SIG_LEN, &mut p)?.try_into().ok()?;
        let proof_len = u16::from_le_bytes(take(2, &mut p)?.try_into().ok()?) as usize;
        if proof_len > PROOF_MAX {
            return None;
        }
        let proof = take(proof_len, &mut p)?;
        if p != payload.len() {
            return None;
        }
        Some(Self {
            asset,
            n_in,
            outputs,
            boundary,
            kernel_sig,
            proof,
            body,
        })
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SpendBody<'a> {
    pub asset: [u8; 32],
    pub h_anchor: u32,
    pub bind: [u8; BIND_LEN],
    pub nullifiers: Vec<[u8; 32]>,
    pub outputs: Vec<[u8; POOL_OUTPUT_LEN]>,
    pub exit: Option<SpendExit<'a>>,
    pub want: Option<[u8; WANT_LEN]>,
    pub proof: &'a [u8],
    pub body: &'a [u8],
}

pub fn parse_spend(payload: &[u8]) -> Option<SpendBody<'_>> {
    let mut p = 0usize;
    let take = |n: usize, p: &mut usize| -> Option<&[u8]> {
        let end = p.checked_add(n)?;
        let s = payload.get(*p..end)?;
        *p = end;
        Some(s)
    };
    if *take(1, &mut p)?.first()? != T_BTC_SPEND {
        return None;
    }
    let asset: [u8; 32] = take(32, &mut p)?.try_into().ok()?;
    let h_anchor = u32::from_le_bytes(take(4, &mut p)?.try_into().ok()?);
    let bind: [u8; BIND_LEN] = take(BIND_LEN, &mut p)?.try_into().ok()?;

    let n_in = *take(1, &mut p)?.first()? as usize;
    if !(1..=SPEND_MAX_IN).contains(&n_in) {
        return None;
    }
    let mut nullifiers: Vec<[u8; 32]> = Vec::with_capacity(n_in);
    for _ in 0..n_in {
        let nf: [u8; 32] = take(32, &mut p)?.try_into().ok()?;
        if !is_nonzero_field(&nf) || nullifiers.contains(&nf) {
            return None;
        }
        nullifiers.push(nf);
    }

    let n_out = *take(1, &mut p)?.first()? as usize;
    if n_out > SPEND_MAX_OUT {
        return None;
    }
    let mut outputs = Vec::with_capacity(n_out);
    for _ in 0..n_out {
        outputs.push(parse_pool_output(take(POOL_OUTPUT_LEN, &mut p)?)?);
    }

    let exit = match *take(1, &mut p)?.first()? {
        0 => None,
        1 => Some(SpendExit::parse(take(EXIT_LEN, &mut p)?)?),
        _ => return None,
    };
    let want: Option<[u8; WANT_LEN]> = match *take(1, &mut p)?.first()? {
        0 => None,
        1 => Some(take(WANT_LEN, &mut p)?.try_into().ok()?),
        _ => return None,
    };
    if n_out == 0 && exit.is_none() {
        return None;
    }
    let body = payload.get(..p)?;

    let proof_len = u16::from_le_bytes(take(2, &mut p)?.try_into().ok()?) as usize;
    if proof_len > PROOF_MAX {
        return None;
    }
    let proof = take(proof_len, &mut p)?;
    if p != payload.len() {
        return None;
    }

    Some(SpendBody {
        asset,
        h_anchor,
        bind,
        nullifiers,
        outputs,
        exit,
        want,
        proof,
        body,
    })
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct AggregateBody<'a> {
    pub wrap: u8,
    pub n: usize,
    pub proof: &'a [u8],
}

impl<'a> AggregateBody<'a> {
    pub fn parse(payload: &'a [u8]) -> Option<Self> {
        if payload.len() < 5 || payload[0] != T_BTC_AGG {
            return None;
        }
        let wrap = payload[1];
        if wrap != AGG_WRAP_PLONK && wrap != AGG_WRAP_GROTH16 {
            return None;
        }
        let n = payload[2] as usize;
        if n < 1 {
            return None;
        }
        let proof_len = u16::from_le_bytes([payload[3], payload[4]]) as usize;
        if !(1..=AGG_PROOF_MAX).contains(&proof_len) || payload.len() != 5 + proof_len {
            return None;
        }
        Some(Self {
            wrap,
            n,
            proof: &payload[5..],
        })
    }
}

// ───────────────────────────── Poseidon frontier (checkpointable depth-32 tree) ─────────────────────────────

/// Append-only depth-32 circomlib Poseidon tree matching `btc_pool_zk_core::Tree`, with O(depth)
/// frontier export and verified checkpoint restoration.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PoseidonFrontier {
    filled: [[u8; 32]; TREE_DEPTH],
    root: [u8; 32],
    len: u64,
}

impl Default for PoseidonFrontier {
    fn default() -> Self {
        Self::new()
    }
}

impl PoseidonFrontier {
    pub fn new() -> Self {
        Self {
            filled: [[0u8; 32]; TREE_DEPTH],
            root: fr_to_be(&zeros()[TREE_DEPTH]),
            len: 0,
        }
    }

    /// Restore from a `(len, filled)` frontier checkpoint and verify its computed root equals `expected_root`.
    /// Only entries where `(len >> d) & 1 == 1` affect the root and future appends; inactive entries are zeroed.
    pub fn from_frontier(
        len: u64,
        mut filled: [[u8; 32]; TREE_DEPTH],
        expected_root: &[u8; 32],
    ) -> Option<Self> {
        if len >= (1u64 << TREE_DEPTH) || !is_canonical_field(expected_root) {
            return None;
        }
        let z = zeros();
        let computed = if len == 0 {
            filled = [[0u8; 32]; TREE_DEPTH];
            fr_to_be(&z[TREE_DEPTH])
        } else {
            let d0 = len.trailing_zeros() as usize;
            let mut cur = z[d0];
            for (d, slot) in filled.iter_mut().enumerate() {
                if (len >> d) & 1 == 1 {
                    let (f, _) = fr_from_be_canonical(slot)?;
                    cur = poseidon(&[f, cur]);
                } else {
                    *slot = [0u8; 32];
                    if d >= d0 {
                        cur = poseidon(&[cur, z[d]]);
                    }
                }
            }
            fr_to_be(&cur)
        };
        if computed != *expected_root {
            return None;
        }
        Some(Self {
            filled,
            root: computed,
            len,
        })
    }

    pub fn append(&mut self, leaf_be: &[u8; 32]) -> Option<u64> {
        if self.len >= (1u64 << TREE_DEPTH) {
            return None;
        }
        let (mut cur, _) = fr_from_be_canonical(leaf_be)?;
        let z = zeros();
        let index = self.len;
        for (d, slot) in self.filled.iter_mut().enumerate() {
            if (index >> d) & 1 == 0 {
                *slot = fr_to_be(&cur);
                cur = poseidon(&[cur, z[d]]);
            } else {
                let (left, _) = fr_from_be_canonical(slot)?;
                cur = poseidon(&[left, cur]);
            }
        }
        self.root = fr_to_be(&cur);
        self.len += 1;
        Some(index)
    }

    pub fn root(&self) -> [u8; 32] {
        self.root
    }

    pub fn len(&self) -> u64 {
        self.len
    }

    pub fn is_empty(&self) -> bool {
        self.len == 0
    }

    /// Export `(len, canonical_filled)` for fork-block checkpointing (inactive levels zeroed).
    pub fn frontier(&self) -> (u64, [[u8; 32]; TREE_DEPTH]) {
        let mut out = [[0u8; 32]; TREE_DEPTH];
        for (d, slot) in out.iter_mut().enumerate() {
            if (self.len >> d) & 1 == 1 {
                *slot = self.filled[d];
            }
        }
        (self.len, out)
    }
}

// ───────────────────────────── carrier auth & sequential pool replay ─────────────────────────────

#[derive(Clone, Debug)]
pub struct CarrierProof {
    pub tx: Vec<u8>,
    pub merkle_index: u32,
    pub merkle_siblings: Vec<[u8; 32]>,
    pub confirmed_block_root: [u8; 32],
    pub wtxid_siblings: Vec<[u8; 32]>,
    pub coinbase: Vec<u8>,
    pub coinbase_txid_siblings: Vec<[u8; 32]>,
}

fn authenticate_carrier(c: &CarrierProof) -> Option<[u8; 32]> {
    let txid = cxfer_core::bitcoin::compute_txid(&c.tx)?;
    if cxfer_core::bitcoin::verify_merkle_path(&txid, &c.merkle_siblings, c.merkle_index)
        != c.confirmed_block_root
    {
        return None;
    }
    cxfer_core::bitcoin::verify_tx_witness_committed(
        &c.tx,
        c.merkle_index,
        &c.wtxid_siblings,
        &c.coinbase,
        &c.coinbase_txid_siblings,
        &c.confirmed_block_root,
    )?;
    Some(txid)
}

/// Mirrors `carrierPoolEnvelopes` in `worker/src/btc-shielded-pool.js`:
/// if `vin[0]` is `T_BTC_SHIELD`, ONLY `vin[0]` is read; otherwise every `T_BTC_SHIELD`, `T_BTC_SPEND`,
/// and `vin > 0` `T_BTC_AGG` in input order.
struct CarrierEnvelopes {
    vin0_tacit_op: bool,
    items: Vec<(usize, Vec<u8>)>,
}

fn carrier_pool_envelopes(tx: &[u8], n_inputs: usize) -> CarrierEnvelopes {
    let e0 = envelope_of_input(tx, 0);
    let op0 = e0.as_ref().and_then(|p| p.first().copied());
    let vin0_is_pool = matches!(op0, Some(T_BTC_SHIELD) | Some(T_BTC_SPEND));
    let vin0_tacit_op = e0.is_some() && !vin0_is_pool;

    if op0 == Some(T_BTC_SHIELD) {
        return CarrierEnvelopes {
            vin0_tacit_op: false,
            items: vec![(0, e0.unwrap())],
        };
    }

    let mut items = Vec::new();
    for vin in 0..n_inputs {
        let Some(p) = envelope_of_input(tx, vin) else {
            continue;
        };
        let is_pool = match p.first().copied() {
            Some(T_BTC_SHIELD) | Some(T_BTC_SPEND) => true,
            Some(T_BTC_AGG) => vin > 0,
            _ => false,
        };
        if is_pool {
            items.push((vin, p));
        }
    }
    CarrierEnvelopes {
        vin0_tacit_op,
        items,
    }
}

fn carrier_spends_bind(inputs: &[([u8; 32], u32)], bind: &[u8; BIND_LEN]) -> bool {
    if *bind == [0u8; BIND_LEN] {
        return true;
    }
    let txid: [u8; 32] = bind[..32].try_into().unwrap();
    let vout = u32::from_le_bytes([bind[32], bind[33], bind[34], bind[35]]);
    inputs.iter().any(|(t, v)| *t == txid && *v == vout)
}

fn want_holds(tx: &[u8], want: &[u8; WANT_LEN]) -> Option<u32> {
    let vout = u32::from_le_bytes([want[0], want[1], want[2], want[3]]);
    let value = u64::from_le_bytes(want[4..12].try_into().ok()?);
    let spk_hash: [u8; 32] = want[12..].try_into().ok()?;
    let (out_value, spk) = cxfer_core::bitcoin::parse_tx_output(tx, vout)?;
    if out_value >= value && cxfer_core::bitcoin::sha256_once(&spk) == spk_hash {
        Some(vout)
    } else {
        None
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AnchorSource {
    PoolExit,
    Checkpoint,
}

/// Authenticated `(asset, outpoint, commitment_hash)` leaf admissible in a burn provenance DAG.
/// Fields are private so anchors cannot be constructed outside `fold_carrier` or `admit_checkpoint`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ProvenanceAnchor {
    outpoint: [u8; 32],
    commitment: [u8; 32],
    asset: [u8; 32],
    source: AnchorSource,
}

impl ProvenanceAnchor {
    pub fn outpoint(&self) -> &[u8; 32] {
        &self.outpoint
    }
    pub fn commitment(&self) -> &[u8; 32] {
        &self.commitment
    }
    pub fn asset(&self) -> &[u8; 32] {
        &self.asset
    }
    pub fn source(&self) -> AnchorSource {
        self.source
    }
}

/// Per-asset backing state. Conservation (`Σ v_exit <= Σ v_shield`) follows by induction over
/// verified shields (BIP-340 kernel + boundary lemma + Halo2 `depC`) and spends (`Σ v_in = Σ v_out + v_exit`
/// with 64-bit bounds and fresh nullifiers; `DESIGN-btc-shielded-pool-security.md` §3.3).
/// If an unbacked shield enters the tree for an asset, `tainted` flips to `true` and refuses all
/// subsequent exit anchors for that asset only.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct AssetBacking {
    shield_count: u64,
    exit_count: u64,
    tainted: bool,
}

impl AssetBacking {
    pub fn shield_count(&self) -> u64 {
        self.shield_count
    }
    pub fn exit_count(&self) -> u64 {
        self.exit_count
    }
    pub fn is_tainted(&self) -> bool {
        self.tainted
    }
}

/// A proven real-supply transparent note eligible to fund a `T_BTC_SHIELD`.
/// `bound == true` (`T_CXFER_BOUND`, `0x39`) is always refused per `DESIGN-btc-shielded-pool-security.md` §3.3.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ProvenSupplyNote {
    pub asset: [u8; 32],
    pub commitment: [u8; 33],
    pub bound: bool,
}

/// Input to [`PoolBackingState::fold_carrier`]: one confirmed carrier transaction at `confirmed_block_height`.
#[derive(Clone, Debug)]
pub struct CarrierFoldInput {
    pub carrier: CarrierProof,
    pub confirmed_block_height: u32,
    /// Proven real-supply transparent notes (`outpoint_key -> ProvenSupplyNote`) for `T_BTC_SHIELD` inputs.
    pub proven_supply: BTreeMap<[u8; 32], ProvenSupplyNote>,
    /// Outpoints already retired on Ethereum's fast lane or bridged; rejected as shield inputs.
    pub consumed_outpoints: BTreeSet<[u8; 32]>,
    /// Required only when the carrier uses `T_BTC_AGG` (`0x6E`) for proofless spends.
    pub agg_vk_digest: Option<[u8; 64]>,
}

/// Per-envelope verdict emitted in canonical input order by [`PoolBackingState::fold_carrier`].
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum EnvelopeOutcome {
    ShieldBacked {
        vin: usize,
        leaves_appended: usize,
        body_hash: [u8; 32],
    },
    ShieldAlreadyCredited {
        vin: usize,
    },
    /// At least one transparent shield input was absent from `proven_supply`. State is unchanged:
    /// prove the input with a checkpoint and retry, or call [`PoolBackingState::record_unbacked_shield`].
    ShieldUnprovenInput {
        vin: usize,
        missing_outpoint: [u8; 32],
    },
    SpendInternal {
        vin: usize,
        leaves_appended: usize,
    },
    SpendExitAdmitted {
        vin: usize,
        anchor: ProvenanceAnchor,
        leaves_appended: usize,
    },
    SpendExitWithheldTainted {
        vin: usize,
        leaves_appended: usize,
    },
    AggregateVerified {
        vin: usize,
        covered: usize,
    },
    Rejected {
        vin: usize,
    },
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct PoolBackingState {
    tree: PoseidonFrontier,
    roots: BTreeMap<u32, [u8; 32]>,
    tip_height: Option<u32>,
    nullifiers: BTreeSet<[u8; 32]>,
    credited_shields: BTreeSet<[u8; 32]>,
    admitted_exits: BTreeSet<[u8; 32]>,
    per_asset: BTreeMap<[u8; 32], AssetBacking>,
}

impl PoolBackingState {
    pub fn new() -> Self {
        Self::default()
    }

    /// Seed from a fork-block checkpoint with a verified [`PoseidonFrontier`].
    /// Refuses unless the frontier hashes to `anchor_root` and every nullifier is canonical non-zero.
    pub fn from_checkpoint(
        anchor_height: u32,
        frontier_len: u64,
        frontier_filled: [[u8; 32]; TREE_DEPTH],
        anchor_root: [u8; 32],
        spent_nullifiers: impl IntoIterator<Item = [u8; 32]>,
    ) -> Option<Self> {
        let tree = PoseidonFrontier::from_frontier(frontier_len, frontier_filled, &anchor_root)?;
        let mut st = Self {
            tree,
            roots: BTreeMap::new(),
            tip_height: Some(anchor_height),
            nullifiers: BTreeSet::new(),
            credited_shields: BTreeSet::new(),
            admitted_exits: BTreeSet::new(),
            per_asset: BTreeMap::new(),
        };
        st.roots.insert(anchor_height, anchor_root);
        for nf in spent_nullifiers {
            if !is_nonzero_field(&nf) {
                return None;
            }
            st.nullifiers.insert(nf);
        }
        Some(st)
    }

    pub fn current_root(&self) -> [u8; 32] {
        self.tree.root()
    }

    pub fn leaf_count(&self) -> u64 {
        self.tree.len()
    }

    pub fn frontier(&self) -> (u64, [[u8; 32]; TREE_DEPTH]) {
        self.tree.frontier()
    }

    pub fn root_at(&self, height: u32) -> Option<&[u8; 32]> {
        self.roots.get(&height)
    }

    pub fn tip_height(&self) -> Option<u32> {
        self.tip_height
    }

    pub fn nullifier_count(&self) -> usize {
        self.nullifiers.len()
    }

    pub fn has_nullifier(&self, nf: &[u8; 32]) -> bool {
        self.nullifiers.contains(nf)
    }

    pub fn asset_backing(&self, asset: &[u8; 32]) -> Option<&AssetBacking> {
        self.per_asset.get(asset)
    }

    /// Record `R[height]` at block end and prune roots older than `ANCHOR_WINDOW` (144 blocks),
    /// enforcing monotonic block heights (`BtcPoolState.endBlock`).
    pub fn commit_block(&mut self, height: u32) -> Option<[u8; 32]> {
        if let Some(tip) = self.tip_height {
            if height != tip.checked_add(1)? {
                return None;
            }
        }
        let root = self.tree.root();
        self.roots.insert(height, root);
        let min_keep = height.saturating_add(1).saturating_sub(ANCHOR_WINDOW);
        self.roots.retain(|&h, _| h >= min_keep);
        self.tip_height = Some(height);
        Some(root)
    }

    /// Fold all pool envelopes in one confirmed carrier transaction in canonical input order (`0..n`),
    /// matching `worker-relay/src/btc-pool-indexer.js` lines 200–236 and G9 (batch independence).
    /// Returns `None` if `confirmed_block_height != tip + 1` (when a tip is set) or carrier auth fails.
    pub fn fold_carrier(
        &mut self,
        input: &CarrierFoldInput,
        proof_ok: SpendProofVerifier<'_>,
        agg_ok: Option<AggregateProofVerifier<'_>>,
    ) -> Option<Vec<EnvelopeOutcome>> {
        if let Some(tip) = self.tip_height {
            if input.confirmed_block_height != tip.checked_add(1)? {
                return None;
            }
        }
        let txid = authenticate_carrier(&input.carrier)?;
        let inputs = cxfer_core::bitcoin::extract_inputs(&input.carrier.tx)?;
        if inputs.is_empty() {
            return None;
        }
        let envs = carrier_pool_envelopes(&input.carrier.tx, inputs.len());
        let agg_verified = self.eval_carrier_aggregate(
            &envs,
            input.confirmed_block_height,
            input.agg_vk_digest.as_ref(),
            agg_ok,
        );

        let mut claimed_vouts: BTreeSet<u32> = BTreeSet::new();
        let mut outcomes = Vec::with_capacity(envs.items.len());

        for (vin, payload) in &envs.items {
            let outcome = match payload.first().copied() {
                Some(T_BTC_SHIELD) => self.apply_shield(
                    *vin,
                    payload,
                    &inputs,
                    &input.proven_supply,
                    &input.consumed_outpoints,
                    proof_ok,
                ),
                Some(T_BTC_SPEND) => self.apply_spend(
                    *vin,
                    payload,
                    &txid,
                    &input.carrier.tx,
                    &inputs,
                    input.confirmed_block_height,
                    envs.vin0_tacit_op,
                    &mut claimed_vouts,
                    agg_verified.as_ref(),
                    proof_ok,
                ),
                Some(T_BTC_AGG) if *vin > 0 && AggregateBody::parse(payload).is_some() => {
                    match &agg_verified {
                        Some(map) if !map.is_empty() => EnvelopeOutcome::AggregateVerified {
                            vin: *vin,
                            covered: map.len(),
                        },
                        _ => EnvelopeOutcome::Rejected { vin: *vin },
                    }
                }
                _ => EnvelopeOutcome::Rejected { vin: *vin },
            };
            outcomes.push(outcome);
        }
        Some(outcomes)
    }

    fn apply_shield(
        &mut self,
        vin: usize,
        payload: &[u8],
        inputs: &[([u8; 32], u32)],
        proven_supply: &BTreeMap<[u8; 32], ProvenSupplyNote>,
        consumed_outpoints: &BTreeSet<[u8; 32]>,
        proof_ok: SpendProofVerifier<'_>,
    ) -> EnvelopeOutcome {
        if vin != 0 {
            return EnvelopeOutcome::Rejected { vin };
        }
        let Some(body) = ShieldBody::parse(payload) else {
            return EnvelopeOutcome::Rejected { vin };
        };
        let body_key = cxfer_core::bitcoin::sha256_once(body.body);
        if self.credited_shields.contains(&body_key) {
            return EnvelopeOutcome::ShieldAlreadyCredited { vin };
        }
        if inputs.len() < body.n_in + 1 {
            return EnvelopeOutcome::Rejected { vin };
        }
        let shielded_ops = &inputs[1..1 + body.n_in];
        let mut seen = BTreeSet::new();
        let mut c_ins = Vec::with_capacity(body.n_in);
        for (ptxid, pvout) in shielded_ops {
            let op_key = outpoint_key(ptxid, *pvout);
            if !seen.insert(op_key) || consumed_outpoints.contains(&op_key) {
                return EnvelopeOutcome::Rejected { vin };
            }
            match proven_supply.get(&op_key) {
                Some(note) if note.asset == body.asset && !note.bound => {
                    c_ins.push(note.commitment);
                }
                Some(_) => return EnvelopeOutcome::Rejected { vin },
                None => {
                    return EnvelopeOutcome::ShieldUnprovenInput {
                        vin,
                        missing_outpoint: op_key,
                    };
                }
            }
        }
        if !verify_shield_kernel(&body, shielded_ops, &c_ins) {
            return EnvelopeOutcome::Rejected { vin };
        }
        let Some(dep_c) = verify_boundary(&body.boundary) else {
            return EnvelopeOutcome::Rejected { vin };
        };
        let publics = shield_public_inputs(&body, &dep_c);
        if !proof_ok(body.proof, &publics) {
            return EnvelopeOutcome::Rejected { vin };
        }
        let Ok(leaves_appended) = self.append_outputs(&body.outputs) else {
            return EnvelopeOutcome::Rejected { vin };
        };
        self.credited_shields.insert(body_key);
        let ab = self.per_asset.entry(body.asset).or_default();
        ab.shield_count = ab.shield_count.saturating_add(1);
        EnvelopeOutcome::ShieldBacked {
            vin,
            leaves_appended,
            body_hash: body_key,
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn apply_spend(
        &mut self,
        vin: usize,
        payload: &[u8],
        txid: &[u8; 32],
        tx: &[u8],
        inputs: &[([u8; 32], u32)],
        confirmed_block_height: u32,
        vin0_tacit_op: bool,
        claimed_vouts: &mut BTreeSet<u32>,
        agg_verified: Option<&BTreeMap<usize, SpendPublicInputs>>,
        proof_ok: SpendProofVerifier<'_>,
    ) -> EnvelopeOutcome {
        let Some(body) = parse_spend(payload) else {
            return EnvelopeOutcome::Rejected { vin };
        };
        if body.h_anchor < confirmed_block_height.saturating_sub(ANCHOR_WINDOW)
            || body.h_anchor > confirmed_block_height.saturating_sub(1)
        {
            return EnvelopeOutcome::Rejected { vin };
        }
        let Some(&root) = self.roots.get(&body.h_anchor) else {
            return EnvelopeOutcome::Rejected { vin };
        };
        if !carrier_spends_bind(inputs, &body.bind) {
            return EnvelopeOutcome::Rejected { vin };
        }
        if body
            .nullifiers
            .iter()
            .any(|nf| self.nullifiers.contains(nf))
        {
            return EnvelopeOutcome::Rejected { vin };
        }

        let want_vout = if let Some(want) = body.want {
            let Some(wv) = want_holds(tx, &want) else {
                return EnvelopeOutcome::Rejected { vin };
            };
            if claimed_vouts.contains(&wv) {
                return EnvelopeOutcome::Rejected { vin };
            }
            if let Some(ex) = body.exit {
                if ex.exit_vout == wv {
                    return EnvelopeOutcome::Rejected { vin };
                }
            }
            Some(wv)
        } else {
            None
        };

        let exit_info = if let Some(ex) = body.exit {
            if vin0_tacit_op || claimed_vouts.contains(&ex.exit_vout) {
                return EnvelopeOutcome::Rejected { vin };
            }
            let Some((_sats, spk)) = cxfer_core::bitcoin::parse_tx_output(tx, ex.exit_vout) else {
                return EnvelopeOutcome::Rejected { vin };
            };
            if cxfer_core::bitcoin::sha256_once(&spk) != ex.dest_spk_hash {
                return EnvelopeOutcome::Rejected { vin };
            }
            let op = outpoint_key(txid, ex.exit_vout);
            if self.admitted_exits.contains(&op) {
                return EnvelopeOutcome::Rejected { vin };
            }
            let Some(pt) = verify_boundary(&ex.boundary) else {
                return EnvelopeOutcome::Rejected { vin };
            };
            let Some(ch) = commitment_hash_compressed(&ex.boundary.c_secp) else {
                return EnvelopeOutcome::Rejected { vin };
            };
            Some((ex.exit_vout, op, ch, pt))
        } else {
            None
        };

        let Some(publics) = spend_public_inputs(&body, &root, exit_info.as_ref().map(|x| &x.3))
        else {
            return EnvelopeOutcome::Rejected { vin };
        };

        if body.proof.is_empty() {
            match agg_verified.and_then(|m| m.get(&vin)) {
                Some(bound) if *bound == publics => {}
                _ => return EnvelopeOutcome::Rejected { vin },
            }
        } else if !proof_ok(body.proof, &publics) {
            return EnvelopeOutcome::Rejected { vin };
        }

        let Ok(leaves_appended) = self.append_outputs(&body.outputs) else {
            return EnvelopeOutcome::Rejected { vin };
        };
        for nf in &body.nullifiers {
            self.nullifiers.insert(*nf);
        }
        if let Some(wv) = want_vout {
            claimed_vouts.insert(wv);
        }
        match exit_info {
            None => EnvelopeOutcome::SpendInternal {
                vin,
                leaves_appended,
            },
            Some((ev, op, ch, _)) => {
                claimed_vouts.insert(ev);
                let ab = self.per_asset.entry(body.asset).or_default();
                if ab.tainted {
                    return EnvelopeOutcome::SpendExitWithheldTainted {
                        vin,
                        leaves_appended,
                    };
                }
                self.admitted_exits.insert(op);
                ab.exit_count = ab.exit_count.saturating_add(1);
                EnvelopeOutcome::SpendExitAdmitted {
                    vin,
                    anchor: ProvenanceAnchor {
                        outpoint: op,
                        commitment: ch,
                        asset: body.asset,
                        source: AnchorSource::PoolExit,
                    },
                    leaves_appended,
                }
            }
        }
    }

    /// Evaluates `T_BTC_AGG` (`0x6E`) once per carrier across all proofless spends in input order,
    /// mirroring `BtcPoolState.aggregateFor` (`worker/src/btc-shielded-pool.js:488`).
    fn eval_carrier_aggregate(
        &self,
        envs: &CarrierEnvelopes,
        confirmed_block_height: u32,
        vk_digest: Option<&[u8; 64]>,
        agg_ok: Option<AggregateProofVerifier<'_>>,
    ) -> Option<BTreeMap<usize, SpendPublicInputs>> {
        let mut aggs = Vec::new();
        let mut covered: Vec<(usize, SpendPublicInputs)> = Vec::new();
        let mut saw_proofless = false;

        for (vin, payload) in &envs.items {
            match payload.first().copied() {
                Some(T_BTC_AGG) if *vin > 0 => {
                    if let Some(a) = AggregateBody::parse(payload) {
                        aggs.push(a);
                    }
                }
                Some(T_BTC_SPEND) => {
                    let Some(s) = parse_spend(payload) else {
                        continue;
                    };
                    if !s.proof.is_empty() {
                        continue;
                    }
                    saw_proofless = true;
                    if s.h_anchor < confirmed_block_height.saturating_sub(ANCHOR_WINDOW)
                        || s.h_anchor > confirmed_block_height.saturating_sub(1)
                    {
                        return None;
                    }
                    let &root = self.roots.get(&s.h_anchor)?;
                    let exit_pt = match s.exit {
                        Some(ex) => Some(verify_boundary(&ex.boundary)?),
                        None => None,
                    };
                    let pubs = spend_public_inputs(&s, &root, exit_pt.as_ref())?;
                    covered.push((*vin, pubs));
                }
                _ => {}
            }
        }

        if !saw_proofless {
            return None;
        }
        let (vk_digest, agg_ok) = (vk_digest?, agg_ok?);
        if aggs.len() != 1 || aggs[0].n != covered.len() {
            return None;
        }
        let pubs_list: Vec<SpendPublicInputs> = covered.iter().map(|(_, p)| *p).collect();
        let stmt = aggregate_statement(vk_digest, &pubs_list);
        if !agg_ok(aggs[0].wrap, aggs[0].proof, &stmt) {
            return None;
        }
        Some(covered.into_iter().collect())
    }

    /// Non-halting fallback when a confirmed `T_BTC_SHIELD`'s transparent input cannot be proven:
    /// appends its verified leaves so the Poseidon tree stays in lockstep with mainnet, and sets
    /// `tainted = true` on `body.asset` only.
    pub fn record_unbacked_shield(
        &mut self,
        carrier: &CarrierProof,
        proof_ok: SpendProofVerifier<'_>,
    ) -> Option<usize> {
        authenticate_carrier(carrier)?;
        let inputs = cxfer_core::bitcoin::extract_inputs(&carrier.tx)?;
        let envs = carrier_pool_envelopes(&carrier.tx, inputs.len());
        let (0, payload) = envs.items.first()? else {
            return None;
        };
        let body = ShieldBody::parse(payload)?;
        let body_key = cxfer_core::bitcoin::sha256_once(body.body);
        if self.credited_shields.contains(&body_key) || inputs.len() < body.n_in + 1 {
            return None;
        }
        let dep_c = verify_boundary(&body.boundary)?;
        let publics = shield_public_inputs(&body, &dep_c);
        if !proof_ok(body.proof, &publics) {
            return None;
        }
        let leaves_appended = self.append_outputs(&body.outputs).ok()?;
        self.credited_shields.insert(body_key);
        self.per_asset.entry(body.asset).or_default().tainted = true;
        Some(leaves_appended)
    }

    fn append_outputs(&mut self, outputs: &[[u8; POOL_OUTPUT_LEN]]) -> Result<usize, ()> {
        let mut leaves = Vec::with_capacity(outputs.len());
        for o in outputs {
            let leaf: [u8; 32] = o[..32].try_into().map_err(|_| ())?;
            if !is_nonzero_field(&leaf) {
                return Err(());
            }
            leaves.push(leaf);
        }
        if self.tree.len().checked_add(leaves.len() as u64).ok_or(())? > (1u64 << TREE_DEPTH) {
            return Err(());
        }
        for leaf in &leaves {
            self.tree.append(leaf).ok_or(())?;
        }
        Ok(leaves.len())
    }

    pub fn digest(&self) -> [u8; 32] {
        let mut buf = Vec::new();
        buf.extend_from_slice(POOL_STATE_DIGEST_DOMAIN);
        match self.tip_height {
            Some(h) => {
                buf.push(1);
                buf.extend_from_slice(&h.to_le_bytes());
            }
            None => buf.push(0),
        }
        buf.extend_from_slice(&self.tree.len().to_le_bytes());
        buf.extend_from_slice(&self.tree.root());
        buf.extend_from_slice(&(self.roots.len() as u64).to_le_bytes());
        for (h, r) in &self.roots {
            buf.extend_from_slice(&h.to_le_bytes());
            buf.extend_from_slice(r);
        }
        buf.extend_from_slice(&(self.nullifiers.len() as u64).to_le_bytes());
        for nf in &self.nullifiers {
            buf.extend_from_slice(nf);
        }
        buf.extend_from_slice(&(self.credited_shields.len() as u64).to_le_bytes());
        for s in &self.credited_shields {
            buf.extend_from_slice(s);
        }
        buf.extend_from_slice(&(self.admitted_exits.len() as u64).to_le_bytes());
        for e in &self.admitted_exits {
            buf.extend_from_slice(e);
        }
        buf.extend_from_slice(&(self.per_asset.len() as u64).to_le_bytes());
        for (asset, ab) in &self.per_asset {
            buf.extend_from_slice(asset);
            buf.extend_from_slice(&ab.shield_count.to_le_bytes());
            buf.extend_from_slice(&ab.exit_count.to_le_bytes());
            buf.push(u8::from(ab.tainted));
        }
        cxfer_core::bitcoin::sha256_once(&buf)
    }
}

// ───────────────────────────── outpoint→commitment anchor set & segmented provenance ─────────────────────────────

/// Outpoint→commitment accumulator unifying pool-exit anchors and `<= 256`-hop checkpoints behind one
/// shared `consumed_burns` set (the structure `reflect.rs` step 4 notes a later generation needs).
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct AnchorSet {
    anchors: BTreeMap<([u8; 32], [u8; 32]), [u8; 32]>,
    consumed_burns: BTreeSet<[u8; 32]>,
}

impl AnchorSet {
    pub fn len(&self) -> usize {
        self.anchors.len()
    }

    pub fn is_empty(&self) -> bool {
        self.anchors.is_empty()
    }

    pub fn get(&self, asset: &[u8; 32], outpoint: &[u8; 32]) -> Option<&[u8; 32]> {
        self.anchors.get(&(*asset, *outpoint))
    }

    pub fn is_consumed(&self, outpoint: &[u8; 32]) -> bool {
        self.consumed_burns.contains(outpoint)
    }

    /// Record an outpoint already retired on Ethereum's fast lane (`consumed_outpoints_root`).
    pub fn mark_consumed(&mut self, outpoint: [u8; 32]) {
        self.consumed_burns.insert(outpoint);
    }

    pub fn admit_anchor(&mut self, anchor: &ProvenanceAnchor) -> bool {
        let key = (anchor.asset, anchor.outpoint);
        match self.anchors.get(&key) {
            Some(existing) => *existing == anchor.commitment,
            None => {
                self.anchors.insert(key, anchor.commitment);
                true
            }
        }
    }

    /// Unconsumed `base` leaves plus unconsumed anchors for `asset`; `base` wins on outpoint collisions.
    pub fn valid_leaves(
        &self,
        asset: &[u8; 32],
        base: &[([u8; 32], [u8; 32])],
    ) -> Vec<([u8; 32], [u8; 32])> {
        let mut out: Vec<([u8; 32], [u8; 32])> = base
            .iter()
            .copied()
            .filter(|(op, _)| !self.consumed_burns.contains(op))
            .collect();
        for ((a, op), ch) in &self.anchors {
            if a != asset || self.consumed_burns.contains(op) {
                continue;
            }
            if out.iter().any(|(o, _)| o == op) {
                continue;
            }
            out.push((*op, *ch));
        }
        out
    }

    fn spends_consumed(&self, cxfers: &[VerifiedCxfer]) -> bool {
        cxfers.iter().any(|cx| {
            cx.inputs
                .iter()
                .any(|(txid, vout, _)| self.consumed_burns.contains(&outpoint_key(txid, *vout)))
        })
    }

    /// Verify a `1..=256`-hop segment through `cxfer_core::burn_deposit::verify_provenance_dag_leaves`
    /// and admit `target_outpoint` as a reusable checkpoint anchor.
    pub fn admit_checkpoint(
        &mut self,
        asset: &[u8; 32],
        base_leaves: &[([u8; 32], [u8; 32])],
        target_outpoint: &[u8; 32],
        cxfers: &[VerifiedCxfer],
    ) -> Option<ProvenanceAnchor> {
        if cxfers.is_empty()
            || cxfers.len() > ANCHOR_MAX_HOPS as usize
            || self.consumed_burns.contains(target_outpoint)
            || self.spends_consumed(cxfers)
        {
            return None;
        }
        let leaves = self.valid_leaves(asset, base_leaves);
        let ch = verify_provenance_dag_leaves(&leaves, target_outpoint, cxfers)?;
        let anchor = ProvenanceAnchor {
            outpoint: *target_outpoint,
            commitment: ch,
            asset: *asset,
            source: AnchorSource::Checkpoint,
        };
        if !self.admit_anchor(&anchor) {
            return None;
        }
        Some(anchor)
    }

    /// Verify a bridge burn (`0..=256` hops) and record `burned_outpoint` in `consumed_burns`.
    /// Empty `cxfers` resolves ONLY an authenticated anchor in `self` (never unauthenticated `base_leaves`).
    pub fn verify_burn(
        &mut self,
        asset: &[u8; 32],
        base_leaves: &[([u8; 32], [u8; 32])],
        burned_outpoint: &[u8; 32],
        cxfers: &[VerifiedCxfer],
    ) -> Option<[u8; 32]> {
        if self.consumed_burns.contains(burned_outpoint)
            || cxfers.len() > ANCHOR_MAX_HOPS as usize
            || self.spends_consumed(cxfers)
        {
            return None;
        }
        let ch = if cxfers.is_empty() {
            *self.anchors.get(&(*asset, *burned_outpoint))?
        } else {
            let leaves = self.valid_leaves(asset, base_leaves);
            verify_provenance_dag_leaves(&leaves, burned_outpoint, cxfers)?
        };
        self.consumed_burns.insert(*burned_outpoint);
        Some(ch)
    }

    pub fn digest(&self) -> [u8; 32] {
        let mut buf = Vec::new();
        buf.extend_from_slice(ANCHOR_SET_DIGEST_DOMAIN);
        buf.extend_from_slice(&(self.anchors.len() as u64).to_le_bytes());
        for ((asset, op), ch) in &self.anchors {
            buf.extend_from_slice(asset);
            buf.extend_from_slice(op);
            buf.extend_from_slice(ch);
        }
        buf.extend_from_slice(&(self.consumed_burns.len() as u64).to_le_bytes());
        for op in &self.consumed_burns {
            buf.extend_from_slice(op);
        }
        cxfer_core::bitcoin::sha256_once(&buf)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Lineage {
    Full {
        hops: u32,
    },
    Anchored {
        hops: u32,
        from: [u8; 32],
        distance: u32,
    },
    Refused {
        hops: u32,
        cap: u32,
    },
}

pub fn lineage(hops: u32, anchor: Option<([u8; 32], u32)>) -> Lineage {
    if hops <= ANCHOR_MAX_HOPS {
        return Lineage::Full { hops };
    }
    match anchor {
        Some((from, d)) if d <= ANCHOR_MAX_HOPS => Lineage::Anchored {
            hops,
            from,
            distance: d,
        },
        _ => Lineage::Refused {
            hops,
            cap: ANCHOR_MAX_HOPS,
        },
    }
}

// ───────────────────────────── witness envelope reading ─────────────────────────────

/// Extract witness item 1 of a `>= 3`-item stack (`inputEnvelope` in `btc-pool-chain.js`).
pub fn envelope_of_input(tx: &[u8], vin: usize) -> Option<Vec<u8>> {
    if tx.len() < 6 || tx[4] != 0x00 || tx[5] != 0x01 {
        return None;
    }
    let mut pos = 6usize;
    let (inputs, vl) = read_varint(tx, pos)?;
    if inputs == 0 || vin >= inputs {
        return None;
    }
    pos = pos.checked_add(vl)?;
    for _ in 0..inputs {
        pos = pos.checked_add(36)?;
        let (slen, vl) = read_varint(tx, pos)?;
        pos = pos.checked_add(vl)?.checked_add(slen)?.checked_add(4)?;
    }
    let (outputs, vl) = read_varint(tx, pos)?;
    pos = pos.checked_add(vl)?;
    for _ in 0..outputs {
        pos = pos.checked_add(8)?;
        let (slen, vl) = read_varint(tx, pos)?;
        pos = pos.checked_add(vl)?.checked_add(slen)?;
    }
    for i in 0..inputs {
        let (items, vl) = read_varint(tx, pos)?;
        pos = pos.checked_add(vl)?;
        if i == vin && items < 3 {
            return None;
        }
        for k in 0..items {
            let (len, vl) = read_varint(tx, pos)?;
            pos = pos.checked_add(vl)?;
            let end = pos.checked_add(len)?;
            let item = tx.get(pos..end)?;
            if i == vin && k == 1 {
                return decode_envelope_script(item);
            }
            pos = end;
        }
    }
    None
}

fn read_varint(data: &[u8], pos: usize) -> Option<(usize, usize)> {
    let b = *data.get(pos)?;
    match b {
        0..=0xfc => Some((b as usize, 1)),
        0xfd => Some((
            u16::from_le_bytes(data.get(pos + 1..pos + 3)?.try_into().ok()?) as usize,
            3,
        )),
        0xfe => Some((
            u32::from_le_bytes(data.get(pos + 1..pos + 5)?.try_into().ok()?) as usize,
            5,
        )),
        _ => usize::try_from(u64::from_le_bytes(
            data.get(pos + 1..pos + 9)?.try_into().ok()?,
        ))
        .ok()
        .map(|v| (v, 9)),
    }
}

/// `<xonly(32)> OP_CHECKSIG OP_FALSE OP_IF "TACIT" 0x01 <pushes…> OP_ENDIF`.
fn decode_envelope_script(script: &[u8]) -> Option<Vec<u8>> {
    if script.len() < 36
        || script[0] != 0x20
        || script[33] != 0xac
        || script[34] != 0x00
        || script[35] != 0x63
    {
        return None;
    }
    let mut p = 36usize;
    let mut pushes: Vec<&[u8]> = Vec::new();
    let mut saw_endif = false;
    while p < script.len() {
        if script[p] == 0x68 {
            p += 1;
            saw_endif = true;
            break;
        }
        let op = script[p];
        p += 1;
        let len = match op {
            0x01..=0x4b => op as usize,
            0x4c => {
                let v = *script.get(p)? as usize;
                p += 1;
                v
            }
            0x4d => {
                let v = u16::from_le_bytes(script.get(p..p + 2)?.try_into().ok()?) as usize;
                p += 2;
                v
            }
            0x00 => 0,
            _ => return None,
        };
        let end = p.checked_add(len)?;
        pushes.push(script.get(p..end)?);
        p = end;
    }
    if !saw_endif || p != script.len() || pushes.len() < 3 {
        return None;
    }
    if pushes[0] != b"TACIT" || pushes[1].len() != 1 || pushes[1][0] != 0x01 {
        return None;
    }
    let payload = pushes[2..].concat();
    if payload.is_empty() {
        return None;
    }
    Some(payload)
}

#[cfg(test)]
mod tests;
