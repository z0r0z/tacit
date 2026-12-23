//! Provenance anchors for Bitcoin shielded-pool exits (`0x6D`) and long transfer histories (`ncx > 256`),
//! designed for a successor reflection fold (`docs/STUCK-TAC-POOL-BACKING.md`, Option D: design + tests,
//! no deploy).
//!
//! ## Problem
//!
//! `cxfer_core::burn_deposit::fold_burn_deposit` refuses two valid classes of TAC on Bitcoin
//! (`docs/STUCK-TAC-BOUNTY.md` §1):
//!
//! 1. **Pool exits (`T_BTC_SPEND`, `0x6D`, `has_exit = 1`).** A note leaving Bitcoin's shielded pool
//!    reappears as a transparent note `(asset, C_secp)` at `(carrier_txid, exit_vout)` with no `T_CXFER`
//!    history behind it.
//! 2. **Long histories (`ncx > 256`).** `burn_deposit.rs` caps a single provenance blob at 256 transfers.
//!
//! ## Privacy-preserving design (no private note openings required)
//!
//! On Bitcoin mainnet, neither `T_BTC_SHIELD` (`0x6C`) nor `T_BTC_SPEND` (`0x6D`) reveals plaintext note
//! amounts or blindings (`DESIGN-btc-shielded-pool.md` §3): both carry confidential Pedersen commitments
//! (`C_secp` on secp256k1 and `C_bjj` on BabyJubJub). A public reflection fold therefore **cannot** check
//! openings `(value, blinding)` for arbitrary shields or exits.
//!
//! Instead, backing soundness comes directly from the pool's own zero-knowledge conservation:
//!
//! 1. **Shields (`fold_shield`)** must spend transparent inputs `vin[1..=n_in]` whose commitments `C_in`
//!    resolve to proven real supply (tracked live UTXOs or admitted provenance anchors). In-crate checks
//!    verify:
//!    - carrier inclusion + BIP141 witness commitment (`authenticate_carrier`),
//!    - `T_BTC_SHIELD` on `vin[0]` and `inputs.len() >= n_in + 1`,
//!    - BIP-340 kernel conservation `E = C_secp − Σ C_in` (`verify_shield_kernel`), proving
//!      `value(C_secp) == Σ value(C_in)` without opening any amount,
//!    - the 825-byte cross-curve sigma + 64-bit Bulletproofs+ boundary (`verify_boundary`), proving
//!      `value(C_bjj) == value(C_secp) < 2^64`,
//!    - the 12 derived circuit public inputs (`SpendPublicInputs`) against the injected pool proof verifier.
//! 2. **Spends and exits (`fold_spend`)** replay against the crate's own depth-32 Poseidon note tree
//!    (`btc_pool_zk_core::Tree`), 144-block anchor root window, and cross-block spent nullifier set. Every
//!    carrier rule of `worker/src/btc-shielded-pool.js` is enforced in-crate, including `carrierPoolEnvelopes`
//!    (a `T_BTC_SHIELD` on `vin[0]` silences later spends), `T_BTC_AGG` (`0x6E`) structure for proofless
//!    spends, `bind`, `want`, `dest_spk_hash`, and `verify_boundary`.
//! 3. **Homomorphic accounting & fail-closed taint.** Per asset, `AssetBacking` accumulates the homomorphic
//!    Pedersen commitments `c_funded += C_secp` on verified shields and `c_exited += C_secp` on verified exits.
//!    If a pool shield's input provenance cannot be established, live reflection does **not** halt: the caller
//!    may supply a bounded provenance checkpoint for that input, or call `record_unbacked_shield` to advance
//!    the Poseidon tree in lockstep while marking only that asset `tainted = true` (refusing new exit anchors
//!    for it).
//! 4. **Long histories (`AnchorSet`).** `admit_checkpoint` runs the real
//!    `cxfer_core::burn_deposit::verify_provenance_dag_leaves` on any `<= 256`-hop segment rooted in `C_0`,
//!    cmints, or prior anchors, admitting its output as a new anchor. Multi-segment lineages (e.g. 600 hops)
//!    and post-exit `T_CXFER` chains verify through `verify_burn` against one shared consumed-outpoint set.

use btc_pool_zk_core::{boundary as zk_boundary, fr_to_be, fr_u64, identity, Pt, Tree};
use cxfer_core::burn_deposit::{verify_provenance_dag_leaves, VerifiedCxfer};
use cxfer_core::{
    bip340_verify, commitment_hash_compressed, compress, decompress, outpoint_key, Point,
};
use std::collections::{BTreeMap, BTreeSet};

/// Inclusive hop cap per provenance segment, matching `ncx > 256` in `cxfer-core/src/burn_deposit.rs`.
pub const ANCHOR_MAX_HOPS: u32 = 256;

/// `T_BTC_SHIELD`: move transparent notes into the shielded pool.
pub const T_BTC_SHIELD: u8 = 0x6c;
/// `T_BTC_SPEND`: shielded transfer, exit, or both.
pub const T_BTC_SPEND: u8 = 0x6d;
/// `T_BTC_AGG`: aggregate proof covering a carrier's proofless (`proof_len == 0`) spends.
pub const T_BTC_AGG: u8 = 0x6e;

pub const AGG_WRAP_PLONK: u8 = 1;
pub const AGG_WRAP_GROTH16: u8 = 2;
pub const AGG_PROOF_MAX: usize = 4096;

/// `leaf(32) ‖ pk_eph(33) ‖ ct_note(24)` — 89 bytes (`DESIGN-btc-shielded-pool.md` §3).
pub const POOL_OUTPUT_LEN: usize = 32 + 33 + 24;
/// `C_secp(33) ‖ C_bjj(32) ‖ sigma(169) ‖ bpp(591)` — 825 bytes.
pub const BOUNDARY_LEN: usize = 33 + 32 + 169 + 591;
/// `exit_vout(4) ‖ dest_spk_hash(32) ‖ boundary(825)` — 861 bytes.
pub const EXIT_LEN: usize = 4 + 32 + BOUNDARY_LEN;
/// `vout(4) ‖ value(8) ‖ spk_hash(32)` — 44 bytes.
pub const WANT_LEN: usize = 4 + 8 + 32;
/// `txid(32) ‖ vout(4)`, all zero for none.
pub const BIND_LEN: usize = 36;
/// §3's bound on a spend/shield proof.
pub const PROOF_MAX: usize = 4096;
pub const SPEND_MAX_IN: usize = 2;
pub const SPEND_MAX_OUT: usize = 3;
pub const SHIELD_MAX_IN: usize = 8;
/// §3's BIP-340 `kernel_sig` length on a shield.
pub const KERNEL_SIG_LEN: usize = 64;
/// `ANCHOR_WINDOW` in `worker/src/btc-shielded-pool.js`: `h_anchor ∈ [H - 144, H - 1]`.
pub const ANCHOR_WINDOW: u32 = 144;

const SHIELD_KERNEL_DOMAIN: &[u8] = b"tacit-btc-pool-zk-shield-v1";
const AGG_STATEMENT_DOMAIN: &[u8] = b"tacit-btc-pool-agg-v1";
const POOL_STATE_DIGEST_DOMAIN: &[u8] = b"tacit-pool-backing-state-v1";
const ANCHOR_SET_DIGEST_DOMAIN: &[u8] = b"tacit-provenance-anchor-set-v1";

/// BN254 scalar field modulus `p = 21888242871839275222246405745257275088548364400416034343698204186575808495617`,
/// big-endian. Mirrors `P_FR` in `dapp/btc-pool-zk.js`.
pub const P_FR_BE: [u8; 32] = [
    0x30, 0x64, 0x4e, 0x72, 0xe1, 0x31, 0xa0, 0x29, 0xb8, 0x50, 0x45, 0xb6, 0x81, 0x81, 0x58, 0x5d,
    0x28, 0x33, 0xe8, 0x48, 0x79, 0xb9, 0x70, 0x91, 0x43, 0xe1, 0xf5, 0x93, 0xf0, 0x00, 0x00, 0x01,
];

/// Twelve 32-byte big-endian circuit public inputs in exact `spend.circom` / `btc-pool-halo2` order:
/// `[root, bodyHash, asset, nf[0], nf[1], outLeaf[0], outLeaf[1], outLeaf[2], exitC.x, exitC.y, depC.x, depC.y]`.
pub type SpendPublicInputs = [[u8; 32]; 12];

/// The single external cryptographic seam: verifies the Halo2-KZG (or Groth16) spend proof against the
/// 12 circuit public inputs derived in-crate.
pub type SpendProofVerifier<'a> = &'a dyn Fn(&[u8], &SpendPublicInputs) -> bool;

/// Aggregate proof verifier for `T_BTC_AGG` (`0x6E`): `(wrap, proof_bytes, statement_sha256) -> bool`.
pub type AggregateProofVerifier<'a> = &'a dyn Fn(u8, &[u8], &[u8; 32]) -> bool;

/// True iff `b` encodes a canonical BN254 field element (`< P_FR`).
pub fn is_canonical_field(b: &[u8; 32]) -> bool {
    *b < P_FR_BE
}

/// True iff `b` encodes a non-zero canonical BN254 field element (`0 < b < P_FR`), matching
/// `fieldOk(x) && x !== 0n` in `worker/src/btc-shielded-pool.js`.
pub fn is_nonzero_field(b: &[u8; 32]) -> bool {
    *b != [0u8; 32] && *b < P_FR_BE
}

/// Convert a canonical big-endian 32-byte field element (`< P_FR`) into `btc_pool_zk_core`'s `Fr`
/// using only `btc_pool_zk_core::fr_u64` (no extra crate dependencies).
fn fr_from_be_canonical(bytes: &[u8; 32]) -> Option<btc_pool_zk_core::Pt> {
    // Returns `(fr, fr)` so we avoid naming `bn::Fr` directly in the signature; callers take `.0`.
    if !is_canonical_field(bytes) {
        return None;
    }
    let shift32 = fr_u64(1u64 << 32);
    let shift64 = shift32 * shift32;
    let mut acc = fr_u64(0);
    for chunk in bytes.as_chunks::<8>().0 {
        let limb = u64::from_be_bytes(*chunk);
        acc = acc * shift64 + fr_u64(limb);
    }
    Some((acc, acc))
}

fn point_is_identity(p: &Point) -> bool {
    compress(p)[0] == 0
}

/// Decompress a strictly SEC1-compressed secp256k1 point (`0x02` or `0x03` prefix only).
///
/// `k256` (`sec1::EncodedPoint::from_bytes`) also accepts the 33-byte `0x05` compact-encoding tag, which
/// `worker/src/btc-shielded-pool.js` (`pointFromCompressed`) rejects. Checking the prefix explicitly prevents
/// consensus divergence on `0x05`-tagged points.
fn decompress_compressed_secp(b: &[u8; 33]) -> Option<Point> {
    if b[0] != 0x02 && b[0] != 0x03 {
        return None;
    }
    decompress(b)
}

// ───────────────────────────── in-crate boundary & kernel verification ─────────────────────────────

/// Verify an 825-byte boundary entirely in-crate with **no private opening**:
/// 169-byte cross-curve Camenisch–Stadler sigma, 591-byte 64-bit Bulletproofs+ range proof on `C_secp`,
/// valid compressed `C_secp`, and non-identity BabyJubJub point `C_bjj`.
///
/// Returns the verified BabyJubJub point (`depC` for a shield, `exitC` for an exit) to bind directly into
/// the circuit's 12 public inputs.
pub fn verify_boundary(boundary: &Boundary<'_>) -> Option<Pt> {
    let mut raw = Vec::with_capacity(BOUNDARY_LEN);
    raw.extend_from_slice(&boundary.c_secp);
    raw.extend_from_slice(&boundary.c_bjj);
    raw.extend_from_slice(boundary.proof);
    zk_boundary::verify_bytes(&raw)
}

/// Verify a boundary **and** check that `C_secp` opens to `(value, blinding)`.
///
/// Not required by `fold_shield` or `fold_spend` (which never see private openings on mainnet); provided for
/// wallets and burn-time opening checks where the note owner reveals `(value, blinding)`. Refuses `value == 0`.
pub fn boundary_opens(boundary: &Boundary<'_>, value: u64, blinding: &[u8; 32]) -> bool {
    if value == 0 || verify_boundary(boundary).is_none() {
        return false;
    }
    match decompress(&boundary.c_secp) {
        Some(c) => {
            cxfer_core::verify_pedersen_opening(&c, value, &cxfer_core::scalar_reduce_be(blinding))
        }
        None => false,
    }
}

/// Kernel message signed by a `T_BTC_SHIELD`:
/// `SHA-256("tacit-btc-pool-zk-shield-v1" ‖ (txid_wire ‖ vout_le)×n_in ‖ body)`.
///
/// `outpoints` carries `txid` in wire byte order (the exact order `cxfer_core::bitcoin::extract_inputs`
/// returns and `worker/src/btc-shielded-pool.js` `shieldKernelMsg` hashes).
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

/// Verify the BIP-340 conservation kernel of a `T_BTC_SHIELD` in-crate without any private opening:
/// `E = C_secp − Σ C_in ≠ O`, and `kernel_sig` verifies under `x(E)` over `shield_kernel_msg`.
///
/// Mirrors `acceptShield` in `worker/src/btc-shielded-pool.js` lines 447–458.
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
    let msg = shield_kernel_msg(body.body, outpoints);
    bip340_verify(&body.kernel_sig, &msg, &pub_x)
}

/// Derive the 12 circuit public inputs for a `T_BTC_SHIELD` (`root = 0`, empty nullifiers, `exitC = (0, 1)`,
/// `depC = verified boundary point`). Mirrors `envelopePublics` in `worker/src/btc-shielded-pool.js`.
pub fn shield_public_inputs(body: &ShieldBody<'_>, dep_c: &Pt) -> SpendPublicInputs {
    let id = identity();
    let mut out = [[0u8; 32]; 12];
    out[0] = [0u8; 32]; // root = 0 for shield
    out[1] = fr_to_be(&btc_pool_zk_core::body_hash(body.body));
    out[2] = fr_to_be(&btc_pool_zk_core::asset_field(&body.asset));
    // out[3..5] = [0, 0] (no input nullifiers on shield)
    for (i, o) in body.outputs.iter().enumerate() {
        out[5 + i].copy_from_slice(&o[..32]);
    }
    out[8] = fr_to_be(&id.0);
    out[9] = fr_to_be(&id.1);
    out[10] = fr_to_be(&dep_c.0);
    out[11] = fr_to_be(&dep_c.1);
    out
}

/// Derive the 12 circuit public inputs for a `T_BTC_SPEND` (`root = R[h_anchor]`, `exitC = verified boundary`
/// or `(0, 1)`, `depC = (0, 1)`). Mirrors `envelopePublics` in `worker/src/btc-shielded-pool.js`.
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

/// Compute the `T_BTC_AGG` statement digest:
/// `SHA-256("tacit-btc-pool-agg-v1" ‖ vk_digest(64) ‖ n(u32 LE) ‖ publics…)`.
/// Mirrors `aggregateStatement` in `worker/src/btc-shielded-pool.js`.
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

// ───────────────────────────── wire parsing (§3) ─────────────────────────────

/// The 825-byte boundary a pool envelope carries: `C_secp(33) ‖ C_bjj(32) ‖ sigma(169) ‖ bpp(591)`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Boundary<'a> {
    pub c_secp: [u8; 33],
    pub c_bjj: [u8; 32],
    pub proof: &'a [u8],
}

impl<'a> Boundary<'a> {
    pub const LEN: usize = BOUNDARY_LEN;

    /// Parse a canonical §3 boundary. Rejects any wrong length or invalid compressed secp256k1 point
    /// (`pointFromCompressed(bd.cSecp)` in `worker/src/btc-shielded-pool.js`).
    pub fn parse(bytes: &'a [u8]) -> Option<Self> {
        if bytes.len() != BOUNDARY_LEN {
            return None;
        }
        let mut c_secp = [0u8; 33];
        c_secp.copy_from_slice(&bytes[..33]);
        decompress_compressed_secp(&c_secp)?;
        let mut c_bjj = [0u8; 32];
        c_bjj.copy_from_slice(&bytes[33..65]);
        Some(Self {
            c_secp,
            c_bjj,
            proof: &bytes[65..],
        })
    }
}

/// Validate one 89-byte pool output (`leaf(32) ‖ pk_eph(33) ‖ ct_note(24)`), mirroring `readOutputs` in
/// `worker/src/btc-shielded-pool.js`: non-zero canonical field element `leaf < P_FR` and valid compressed
/// secp256k1 point `pk_eph`.
fn parse_pool_output(raw: &[u8]) -> Option<[u8; POOL_OUTPUT_LEN]> {
    let out: [u8; POOL_OUTPUT_LEN] = raw.try_into().ok()?;
    let leaf: [u8; 32] = out[..32].try_into().ok()?;
    let pk_eph: [u8; 33] = out[32..65].try_into().ok()?;
    if !is_nonzero_field(&leaf) || decompress_compressed_secp(&pk_eph).is_none() {
        return None;
    }
    Some(out)
}

/// One pool exit as §3 encodes it: `exit_vout(4) ‖ dest_spk_hash(32) ‖ boundary(825)`.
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

/// A parsed canonical `T_BTC_SHIELD` (`0x6C`) payload.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ShieldBody<'a> {
    pub asset: [u8; 32],
    pub n_in: usize,
    pub outputs: Vec<[u8; POOL_OUTPUT_LEN]>,
    pub boundary: Boundary<'a>,
    pub kernel_sig: [u8; KERNEL_SIG_LEN],
    pub proof: &'a [u8],
    /// Canonical body bytes through `boundary` (signed by `kernel_sig` and hashed into `bodyHash`).
    pub body: &'a [u8],
}

impl<'a> ShieldBody<'a> {
    /// Parse `0x6C ‖ asset ‖ n_in ‖ n_out ‖ output×n_out ‖ boundary ‖ kernel_sig ‖ proof_len(2) ‖ proof`.
    /// Enforces every canonical check of `parseShield` in `worker/src/btc-shielded-pool.js`.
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

/// A parsed canonical `T_BTC_SPEND` (`0x6D`) payload.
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
    /// Canonical body bytes through `has_want`/`want` (hashed into `bodyHash`).
    pub body: &'a [u8],
}

/// Parse `0x6D ‖ asset ‖ h_anchor ‖ bind ‖ n_in ‖ nf×n_in ‖ n_out ‖ output×n_out ‖ has_exit ‖ [exit] ‖
/// has_want ‖ [want] ‖ proof_len(2) ‖ proof`. Enforces every canonical check of `parseSpend` in
/// `worker/src/btc-shielded-pool.js`. Total and panic-free on hostile input.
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
    // `proof_len == 0` is valid when covered by one `T_BTC_AGG` (`0x6E`) on a `vin > 0` input of the same
    // carrier (`worker/src/btc-shielded-pool.js` `aggregateFor`).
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

/// A parsed canonical `T_BTC_AGG` (`0x6E`) payload: `0x6E ‖ wrap(1) ‖ n(1) ‖ proof_len(2) ‖ proof`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct AggregateBody<'a> {
    pub wrap: u8,
    pub n: usize,
    pub proof: &'a [u8],
}

impl<'a> AggregateBody<'a> {
    /// Mirrors `parseAggregate` in `worker/src/btc-shielded-pool.js`.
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

// ───────────────────────────── carrier authentication & rules ─────────────────────────────

/// Bitcoin inclusion + BIP141 witness commitment proof for a carrier transaction.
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

/// Prove `tx` into `confirmed_block_root` and bind its witness to the block's BIP141 coinbase commitment.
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

/// Carrier envelope classification mirroring `carrierPoolEnvelopes` in `worker/src/btc-shielded-pool.js`
/// lines 291–299:
/// - If `vin[0]` holds a `T_BTC_SHIELD`, ONLY `vin[0]` is read (any `T_BTC_SPEND` on later inputs is ignored).
/// - Otherwise every `T_BTC_SPEND` (any `vin`) and every `T_BTC_AGG` (`vin > 0`) is collected in input order.
/// - `vin0_tacit_op` is true iff `vin[0]` carries a Tacit envelope whose opcode is not `T_BTC_SHIELD` or
///   `T_BTC_SPEND` (including `T_BTC_AGG` on `vin[0]`, or an empty payload).
struct CarrierEnvelopes {
    vin0_is_shield: bool,
    vin0_tacit_op: bool,
    items: Vec<(usize, Vec<u8>)>,
}

fn carrier_pool_envelopes(tx: &[u8]) -> Option<CarrierEnvelopes> {
    let inputs = cxfer_core::bitcoin::extract_inputs(tx)?;
    let n = inputs.len();
    if n == 0 {
        return None;
    }
    let e0 = envelope_of_input(tx, 0);
    let op0 = e0.as_ref().and_then(|p| p.first().copied());
    let vin0_is_shield = op0 == Some(T_BTC_SHIELD);
    let vin0_is_pool = matches!(op0, Some(T_BTC_SHIELD) | Some(T_BTC_SPEND));
    let vin0_tacit_op = e0.is_some() && !vin0_is_pool;

    if let Some(p0) = e0 {
        if vin0_is_shield {
            return Some(CarrierEnvelopes {
                vin0_is_shield: true,
                vin0_tacit_op: false,
                items: vec![(0, p0)],
            });
        }
    }

    let mut items = Vec::new();
    for vin in 0..n {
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
    Some(CarrierEnvelopes {
        vin0_is_shield: false,
        vin0_tacit_op,
        items,
    })
}

fn carrier_spends_bind(inputs: &[([u8; 32], u32)], bind: &[u8; BIND_LEN]) -> bool {
    if *bind == [0u8; BIND_LEN] {
        return true;
    }
    let mut txid = [0u8; 32];
    txid.copy_from_slice(&bind[..32]);
    let vout = u32::from_le_bytes([bind[32], bind[33], bind[34], bind[35]]);
    inputs.iter().any(|(t, v)| *t == txid && *v == vout)
}

fn want_holds(tx: &[u8], want: &[u8; WANT_LEN]) -> bool {
    let vout = u32::from_le_bytes([want[0], want[1], want[2], want[3]]);
    let Ok(val_arr) = want[4..12].try_into() else {
        return false;
    };
    let value = u64::from_le_bytes(val_arr);
    let Ok(spk_hash): Result<[u8; 32], _> = want[12..].try_into() else {
        return false;
    };
    match cxfer_core::bitcoin::parse_tx_output(tx, vout) {
        Some((out_value, spk)) => {
            out_value >= value && cxfer_core::bitcoin::sha256_once(&spk) == spk_hash
        }
        None => false,
    }
}

fn carrier_claims_vout(envelopes: &CarrierEnvelopes, our_vin: usize, vout: u32) -> bool {
    for (vin, payload) in &envelopes.items {
        let Some(body) = parse_spend(payload) else {
            continue;
        };
        if *vin != our_vin {
            if let Some(e) = body.exit {
                if e.exit_vout == vout {
                    return true;
                }
            }
        }
        if let Some(w) = body.want {
            if u32::from_le_bytes([w[0], w[1], w[2], w[3]]) == vout {
                return true;
            }
        }
    }
    false
}

fn carrier_repeats_a_nullifier(
    envelopes: &CarrierEnvelopes,
    our_vin: usize,
    our_nfs: &[[u8; 32]],
) -> bool {
    for (vin, payload) in &envelopes.items {
        if *vin == our_vin {
            continue;
        }
        let Some(body) = parse_spend(payload) else {
            continue;
        };
        if body.nullifiers.iter().any(|nf| our_nfs.contains(nf)) {
            return true;
        }
    }
    false
}

// ───────────────────────────── provenance anchors & pool backing state ─────────────────────────────

/// How a [`ProvenanceAnchor`] entered the fold's trusted leaf set.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AnchorSource {
    /// Authenticated `T_BTC_SPEND` (`0x6D`) pool exit backed by verified pool replay.
    PoolExit,
    /// Authenticated `<= 256`-hop `T_CXFER` checkpoint verified by `verify_provenance_dag_leaves`.
    Checkpoint,
}

/// An authenticated transparent note `(outpoint, commitment, asset)` that a burn provenance DAG may bottom
/// out at, alongside `C_0` and cmint leaves.
///
/// Fields are private so callers outside this crate can never fabricate an anchor out of band: the only
/// constructors are [`PoolBackingState::fold_spend`] and [`AnchorSet::admit_checkpoint`].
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

/// Per-asset homomorphic backing accounting — tracks pool custody without ever opening a secret amount.
///
/// `c_funded` is `Σ C_secp` over all supply-backed shields; `c_exited` is `Σ C_secp` over all admitted exits.
/// Because Pedersen commitments are additively homomorphic, `c_funded − c_exited` commits to the pool's exact
/// net transparent custody (`Σ v_shield − Σ v_exit`), while the Halo2 circuit + Poseidon tree + nullifier set
/// enforce `Σ v_out + v_exit == Σ v_in` on every spend so `Σ v_exit <= Σ v_shield` holds unconditionally.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct AssetBacking {
    c_funded: Point,
    c_exited: Point,
    shield_count: u64,
    exit_count: u64,
    /// Set to `true` only if an unbacked shield entered the canonical pool tree for this asset.
    /// Fails closed (refuses new exit anchors for this asset) without halting live reflection.
    tainted: bool,
}

impl AssetBacking {
    /// Compressed secp256k1 commitment to total backed shields (`[0; 33]` when empty).
    pub fn funded_commitment(&self) -> [u8; 33] {
        compress(&self.c_funded)
    }
    /// Compressed secp256k1 commitment to total admitted exits (`[0; 33]` when empty).
    pub fn exited_commitment(&self) -> [u8; 33] {
        compress(&self.c_exited)
    }
    /// Compressed net custody commitment `c_funded − c_exited` (`[0; 33]` when exact zero).
    pub fn net_custody_commitment(&self) -> [u8; 33] {
        compress(&(self.c_funded - self.c_exited))
    }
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

/// Outcome of attempting to fold a `T_BTC_SHIELD`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ShieldOutcome {
    /// Shield verified end-to-end and credited as backed supply; holds `(leaves_appended, shield_body_hash)`.
    Backed {
        leaves_appended: usize,
        body_hash: [u8; 32],
    },
    /// At least one transparent input `vin[1..=n_in]` was not in the caller's proven-supply map.
    /// Live reflection does not halt: supply a provenance checkpoint for the missing input and retry, or
    /// call [`PoolBackingState::record_unbacked_shield`] to keep the Poseidon tree in lockstep while
    /// quarantining only this asset.
    UnprovenInput { missing_outpoint: [u8; 32] },
    /// Already folded (idempotent no-op).
    AlreadyCredited,
    /// Carrier, layout, kernel signature, boundary, or pool proof invalid.
    Rejected,
}

/// Outcome of attempting to fold a `T_BTC_SPEND`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum SpendOutcome {
    /// Internal spend (no exit) verified; nullifiers recorded and output leaves appended.
    Internal { leaves_appended: usize },
    /// Spend with exit verified and backed; emits an authenticated [`ProvenanceAnchor`].
    ExitAdmitted {
        anchor: ProvenanceAnchor,
        leaves_appended: usize,
    },
    /// Spend with exit verified on the pool tree, but this asset's backing is tainted (an unbacked shield
    /// previously entered the tree for this asset), so no provenance anchor is emitted.
    ExitWithheldTainted { leaves_appended: usize },
    /// Carrier, layout, anchor window, nullifier, carrier rule, boundary, or pool proof invalid.
    Rejected,
}

/// Witness for folding one `T_BTC_SHIELD` transaction.
#[derive(Clone, Debug)]
pub struct ShieldFoldInput {
    pub carrier: CarrierProof,
    /// Proven real-supply transparent commitments `outpoint_key(txid, vout) -> (asset, C_secp_compressed)`
    /// supplied by the reflection's tracked UTXO set and/or admitted provenance checkpoints.
    pub proven_supply: BTreeMap<[u8; 32], ([u8; 32], [u8; 33])>,
}

/// Witness for folding one `T_BTC_SPEND` envelope from a confirmed carrier.
#[derive(Clone, Debug)]
pub struct SpendFoldInput {
    pub carrier: CarrierProof,
    pub vin: usize,
    pub confirmed_block_height: u32,
    /// Required only when the carrier uses `T_BTC_AGG` (`proof_len == 0`): the 64-byte BLAKE2b-512 VK digest
    /// that binds the aggregate statement (`worker/src/btc-shielded-pool.js` `aggregateStatement`).
    pub agg_vk_digest: Option<[u8; 64]>,
}

/// Canonical Bitcoin shielded-pool replay state + per-asset homomorphic backing for a successor reflection
/// fold. Maintains the exact depth-32 Poseidon tree, 144-block anchor root window, and cross-block nullifier
/// set alongside per-asset homomorphic commitments.
pub struct PoolBackingState {
    tree: Tree,
    roots: BTreeMap<u32, [u8; 32]>,
    tip_height: Option<u32>,
    nullifiers: BTreeSet<[u8; 32]>,
    credited_shields: BTreeSet<[u8; 32]>,
    admitted_exits: BTreeSet<[u8; 32]>,
    exited_commitments: BTreeSet<[u8; 32]>,
    per_asset: BTreeMap<[u8; 32], AssetBacking>,
}

impl Default for PoolBackingState {
    fn default() -> Self {
        Self::new()
    }
}

impl PoolBackingState {
    /// Start an empty pool state (genesis replay mode — §0.5 option 1).
    pub fn new() -> Self {
        Self {
            tree: Tree::default(),
            roots: BTreeMap::new(),
            tip_height: None,
            nullifiers: BTreeSet::new(),
            credited_shields: BTreeSet::new(),
            admitted_exits: BTreeSet::new(),
            exited_commitments: BTreeSet::new(),
            per_asset: BTreeMap::new(),
        }
    }

    /// Seed from a fork-block checkpoint (genesis §0.5 option 2): installs an attested `(height, root)` into
    /// the anchor root window and any already-spent nullifiers.
    pub fn from_checkpoint(
        anchor_height: u32,
        anchor_root: [u8; 32],
        spent_nullifiers: impl IntoIterator<Item = [u8; 32]>,
    ) -> Option<Self> {
        if !is_canonical_field(&anchor_root) {
            return None;
        }
        let mut st = Self::new();
        st.roots.insert(anchor_height, anchor_root);
        st.tip_height = Some(anchor_height);
        for nf in spent_nullifiers {
            if !is_nonzero_field(&nf) {
                return None;
            }
            st.nullifiers.insert(nf);
        }
        Some(st)
    }

    /// Current Poseidon Merkle root of the pool note tree.
    pub fn current_root(&self) -> [u8; 32] {
        fr_to_be(&self.tree.root())
    }

    /// Total leaves appended to the Poseidon note tree.
    pub fn leaf_count(&self) -> u64 {
        self.tree.len
    }

    /// Retained root at `height`, if inside the 144-block window.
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

    /// Commit the current Poseidon tree root at `height` and prune roots older than `ANCHOR_WINDOW` (144)
    /// blocks, mirroring `BtcPoolState.endBlock` in `worker/src/btc-shielded-pool.js`.
    pub fn commit_block(&mut self, height: u32) -> Option<[u8; 32]> {
        if let Some(tip) = self.tip_height {
            if height != tip.checked_add(1)? {
                return None;
            }
        }
        let root = self.current_root();
        self.roots.insert(height, root);
        let min_keep = height.saturating_add(1).saturating_sub(ANCHOR_WINDOW);
        self.roots.retain(|&h, _| h >= min_keep);
        self.tip_height = Some(height);
        Some(root)
    }

    /// Fold one confirmed `T_BTC_SHIELD` (`0x6C`) without needing any private value or blinding.
    pub fn fold_shield(
        &mut self,
        input: &ShieldFoldInput,
        proof_ok: SpendProofVerifier<'_>,
    ) -> ShieldOutcome {
        if authenticate_carrier(&input.carrier).is_none() {
            return ShieldOutcome::Rejected;
        }
        let Some(envelopes) = carrier_pool_envelopes(&input.carrier.tx) else {
            return ShieldOutcome::Rejected;
        };
        if !envelopes.vin0_is_shield {
            return ShieldOutcome::Rejected;
        }
        let Some((0, payload)) = envelopes.items.first() else {
            return ShieldOutcome::Rejected;
        };
        let Some(body) = ShieldBody::parse(payload) else {
            return ShieldOutcome::Rejected;
        };
        let body_key = cxfer_core::bitcoin::sha256_once(body.body);
        if self.credited_shields.contains(&body_key) {
            return ShieldOutcome::AlreadyCredited;
        }
        let Some(inputs) = cxfer_core::bitcoin::extract_inputs(&input.carrier.tx) else {
            return ShieldOutcome::Rejected;
        };
        if inputs.len() < body.n_in + 1 {
            return ShieldOutcome::Rejected;
        }
        let shielded_ops = &inputs[1..1 + body.n_in];
        // Resolve every shielded input against proven real supply; reject duplicates or wrong asset.
        let mut seen_ops = BTreeSet::new();
        let mut input_commitments = Vec::with_capacity(body.n_in);
        for (txid, vout) in shielded_ops {
            let op_key = outpoint_key(txid, *vout);
            if !seen_ops.insert(op_key) {
                return ShieldOutcome::Rejected;
            }
            match input.proven_supply.get(&op_key) {
                Some((in_asset, c_in)) if *in_asset == body.asset => {
                    input_commitments.push(*c_in);
                }
                Some(_) => return ShieldOutcome::Rejected, // wrong asset
                None => {
                    return ShieldOutcome::UnprovenInput {
                        missing_outpoint: op_key,
                    };
                }
            }
        }
        if !verify_shield_kernel(&body, shielded_ops, &input_commitments) {
            return ShieldOutcome::Rejected;
        }
        let Some(dep_c) = verify_boundary(&body.boundary) else {
            return ShieldOutcome::Rejected;
        };
        let publics = shield_public_inputs(&body, &dep_c);
        if !proof_ok(body.proof, &publics) {
            return ShieldOutcome::Rejected;
        }
        let Some(c_pool) = decompress(&body.boundary.c_secp) else {
            return ShieldOutcome::Rejected;
        };
        let Ok(leaves_appended) = self.append_outputs(&body.outputs) else {
            return ShieldOutcome::Rejected;
        };
        self.credited_shields.insert(body_key);
        let backing = self.per_asset.entry(body.asset).or_default();
        backing.c_funded += c_pool;
        backing.shield_count = backing.shield_count.saturating_add(1);
        ShieldOutcome::Backed {
            leaves_appended,
            body_hash: body_key,
        }
    }

    /// Advance the Poseidon tree for a canonical shield whose transparent input provenance could not be
    /// provided, while marking **only** `body.asset` as `tainted = true` (fail-closed: refuses all future
    /// exit anchors for that asset without halting live reflection of ordinary notes or other assets).
    pub fn record_unbacked_shield(
        &mut self,
        carrier: &CarrierProof,
        proof_ok: SpendProofVerifier<'_>,
    ) -> Option<usize> {
        authenticate_carrier(carrier)?;
        let envelopes = carrier_pool_envelopes(&carrier.tx)?;
        if !envelopes.vin0_is_shield {
            return None;
        }
        let (0, payload) = envelopes.items.first()? else {
            return None;
        };
        let body = ShieldBody::parse(payload)?;
        let body_key = cxfer_core::bitcoin::sha256_once(body.body);
        if self.credited_shields.contains(&body_key) {
            return None;
        }
        let inputs = cxfer_core::bitcoin::extract_inputs(&carrier.tx)?;
        if inputs.len() < body.n_in + 1 {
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

    /// Fold one confirmed `T_BTC_SPEND` (`0x6D`) — internal transfer or pool exit — without needing any
    /// private value or blinding.
    pub fn fold_spend(
        &mut self,
        input: &SpendFoldInput,
        proof_ok: SpendProofVerifier<'_>,
        agg_ok: Option<AggregateProofVerifier<'_>>,
    ) -> SpendOutcome {
        let Some(txid) = authenticate_carrier(&input.carrier) else {
            return SpendOutcome::Rejected;
        };
        let Some(inputs) = cxfer_core::bitcoin::extract_inputs(&input.carrier.tx) else {
            return SpendOutcome::Rejected;
        };
        let Some(envelopes) = carrier_pool_envelopes(&input.carrier.tx) else {
            return SpendOutcome::Rejected;
        };
        // A `T_BTC_SHIELD` on vin[0] silences every later spend in the live pool (`carrierPoolEnvelopes`).
        if envelopes.vin0_is_shield {
            return SpendOutcome::Rejected;
        }
        let Some((_, payload)) = envelopes.items.iter().find(|(v, _)| *v == input.vin) else {
            return SpendOutcome::Rejected;
        };
        let Some(body) = parse_spend(payload) else {
            return SpendOutcome::Rejected;
        };
        // Anchor window: h_anchor ∈ [H - 144, H - 1], and root must be retained.
        if body.h_anchor < input.confirmed_block_height.saturating_sub(ANCHOR_WINDOW)
            || body.h_anchor > input.confirmed_block_height.saturating_sub(1)
        {
            return SpendOutcome::Rejected;
        }
        let Some(&root) = self.roots.get(&body.h_anchor) else {
            return SpendOutcome::Rejected;
        };
        if !carrier_spends_bind(&inputs, &body.bind) {
            return SpendOutcome::Rejected;
        }
        if body
            .nullifiers
            .iter()
            .any(|nf| self.nullifiers.contains(nf))
        {
            return SpendOutcome::Rejected;
        }
        if carrier_repeats_a_nullifier(&envelopes, input.vin, &body.nullifiers) {
            return SpendOutcome::Rejected;
        }
        if let Some(want) = body.want {
            if !want_holds(&input.carrier.tx, &want) {
                return SpendOutcome::Rejected;
            }
            if let Some(exit) = body.exit {
                let want_vout = u32::from_le_bytes([want[0], want[1], want[2], want[3]]);
                if want_vout == exit.exit_vout {
                    return SpendOutcome::Rejected;
                }
            }
        }
        let mut exit_pt: Option<Pt> = None;
        if let Some(exit) = body.exit {
            if envelopes.vin0_tacit_op {
                return SpendOutcome::Rejected;
            }
            if carrier_claims_vout(&envelopes, input.vin, exit.exit_vout) {
                return SpendOutcome::Rejected;
            }
            let Some((_sats, spk)) =
                cxfer_core::bitcoin::parse_tx_output(&input.carrier.tx, exit.exit_vout)
            else {
                return SpendOutcome::Rejected;
            };
            if cxfer_core::bitcoin::sha256_once(&spk) != exit.dest_spk_hash {
                return SpendOutcome::Rejected;
            }
            let Some(pt) = verify_boundary(&exit.boundary) else {
                return SpendOutcome::Rejected;
            };
            exit_pt = Some(pt);
        }
        let Some(publics) = spend_public_inputs(&body, &root, exit_pt.as_ref()) else {
            return SpendOutcome::Rejected;
        };

        // Verify either the individual proof or the carrier's `T_BTC_AGG` aggregate proof.
        if body.proof.is_empty() {
            if !self.verify_carrier_aggregate(
                &envelopes,
                input.confirmed_block_height,
                input.agg_vk_digest.as_ref(),
                agg_ok,
            ) {
                return SpendOutcome::Rejected;
            }
        } else if !proof_ok(body.proof, &publics) {
            return SpendOutcome::Rejected;
        }

        // Pre-validate exit idempotence and commitment before mutating any state.
        let exit_commit = if let Some(exit) = body.exit {
            let Some(c_secp) = decompress(&exit.boundary.c_secp) else {
                return SpendOutcome::Rejected;
            };
            let Some(ch) = commitment_hash_compressed(&exit.boundary.c_secp) else {
                return SpendOutcome::Rejected;
            };
            let op = outpoint_key(&txid, exit.exit_vout);
            if self.admitted_exits.contains(&op) || self.exited_commitments.contains(&ch) {
                return SpendOutcome::Rejected;
            }
            Some((op, ch, c_secp))
        } else {
            None
        };

        let Ok(leaves_appended) = self.append_outputs(&body.outputs) else {
            return SpendOutcome::Rejected;
        };
        for nf in &body.nullifiers {
            self.nullifiers.insert(*nf);
        }

        match exit_commit {
            None => SpendOutcome::Internal { leaves_appended },
            Some((op, ch, c_secp)) => {
                let backing = self.per_asset.entry(body.asset).or_default();
                if backing.tainted {
                    return SpendOutcome::ExitWithheldTainted { leaves_appended };
                }
                self.admitted_exits.insert(op);
                self.exited_commitments.insert(ch);
                backing.c_exited += c_secp;
                backing.exit_count = backing.exit_count.saturating_add(1);
                SpendOutcome::ExitAdmitted {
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

    fn verify_carrier_aggregate(
        &self,
        envelopes: &CarrierEnvelopes,
        confirmed_block_height: u32,
        vk_digest: Option<&[u8; 64]>,
        agg_ok: Option<AggregateProofVerifier<'_>>,
    ) -> bool {
        let (Some(vk_digest), Some(agg_ok)) = (vk_digest, agg_ok) else {
            return false;
        };
        let mut aggs = Vec::new();
        let mut covered_publics = Vec::new();
        for (vin, payload) in &envelopes.items {
            match payload.first().copied() {
                Some(T_BTC_AGG) if *vin > 0 => {
                    let Some(a) = AggregateBody::parse(payload) else {
                        return false;
                    };
                    aggs.push(a);
                }
                Some(T_BTC_SPEND) => {
                    let Some(s) = parse_spend(payload) else {
                        continue;
                    };
                    if !s.proof.is_empty() {
                        continue;
                    }
                    if s.h_anchor < confirmed_block_height.saturating_sub(ANCHOR_WINDOW)
                        || s.h_anchor > confirmed_block_height.saturating_sub(1)
                    {
                        return false;
                    }
                    let Some(&r) = self.roots.get(&s.h_anchor) else {
                        return false;
                    };
                    let exit_pt = if let Some(ex) = s.exit {
                        let Some(pt) = verify_boundary(&ex.boundary) else {
                            return false;
                        };
                        Some(pt)
                    } else {
                        None
                    };
                    let Some(pubs) = spend_public_inputs(&s, &r, exit_pt.as_ref()) else {
                        return false;
                    };
                    covered_publics.push(pubs);
                }
                _ => {}
            }
        }
        if aggs.len() != 1 || covered_publics.is_empty() || aggs[0].n != covered_publics.len() {
            return false;
        }
        let stmt = aggregate_statement(vk_digest, &covered_publics);
        agg_ok(aggs[0].wrap, aggs[0].proof, &stmt)
    }

    fn append_outputs(&mut self, outputs: &[[u8; POOL_OUTPUT_LEN]]) -> Result<usize, ()> {
        let mut frs = Vec::with_capacity(outputs.len());
        for o in outputs {
            let leaf: [u8; 32] = o[..32].try_into().map_err(|_| ())?;
            let (f, _) = fr_from_be_canonical(&leaf).ok_or(())?;
            frs.push(f);
        }
        if self.tree.len.checked_add(frs.len() as u64).ok_or(())?
            > (1u64 << btc_pool_zk_core::TREE_DEPTH)
        {
            return Err(());
        }
        for f in frs {
            self.tree.append(f).ok_or(())?;
        }
        Ok(outputs.len())
    }

    /// Deterministic domain-separated SHA-256 commitment to the entire pool backing state, ready to fold
    /// into the reflection guest's `priorDigest` chain.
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
        buf.extend_from_slice(&self.tree.len.to_le_bytes());
        buf.extend_from_slice(&self.current_root());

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
        buf.extend_from_slice(&(self.exited_commitments.len() as u64).to_le_bytes());
        for c in &self.exited_commitments {
            buf.extend_from_slice(c);
        }
        buf.extend_from_slice(&(self.per_asset.len() as u64).to_le_bytes());
        for (asset, ab) in &self.per_asset {
            buf.extend_from_slice(asset);
            buf.extend_from_slice(&ab.funded_commitment());
            buf.extend_from_slice(&ab.exited_commitment());
            buf.extend_from_slice(&ab.shield_count.to_le_bytes());
            buf.extend_from_slice(&ab.exit_count.to_le_bytes());
            buf.push(u8::from(ab.tainted));
        }
        cxfer_core::bitcoin::sha256_once(&buf)
    }
}

// ───────────────────────────── unified anchor accumulator & segmented provenance ─────────────────────────────

/// Accumulator of authenticated provenance anchors `(asset, outpoint) -> commitment_hash` from both
/// shielded-pool exits ([`PoolBackingState::fold_spend`]) and bounded `<= 256`-hop checkpoints
/// ([`AnchorSet::admit_checkpoint`]), paired with one shared consumed-burn set so no outpoint can ever be
/// bridged twice.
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

    /// Admit an authenticated pool-exit (or checkpoint) anchor. Idempotent on an identical
    /// `(asset, outpoint, commitment)`; refuses any conflicting commitment for the same outpoint.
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

    /// Build the `valid_leaves` slice for `verify_provenance_dag_leaves`: `base` (`C_0` + cmints) plus every
    /// admitted anchor for `asset`. If `base` already binds an outpoint to a different commitment, `base`
    /// wins (never forks an outpoint into two identities).
    pub fn valid_leaves(
        &self,
        asset: &[u8; 32],
        base: &[([u8; 32], [u8; 32])],
    ) -> Vec<([u8; 32], [u8; 32])> {
        let mut out = base.to_vec();
        for ((a, op), ch) in &self.anchors {
            if a != asset {
                continue;
            }
            if out.iter().any(|(o, _)| o == op) {
                continue;
            }
            out.push((*op, *ch));
        }
        out
    }

    /// Verify a bounded `1..=256`-hop segment using the real `cxfer_core::burn_deposit::verify_provenance_dag_leaves`
    /// rooted in `base_leaves ∪ self[asset]`, and admit `target_outpoint` as a reusable checkpoint anchor.
    ///
    /// Composing checkpoints proves arbitrarily long transfer histories (`ncx > 256`) while keeping every
    /// individual verification inside `ANCHOR_MAX_HOPS` (256).
    pub fn admit_checkpoint(
        &mut self,
        asset: &[u8; 32],
        base_leaves: &[([u8; 32], [u8; 32])],
        target_outpoint: &[u8; 32],
        cxfers: &[VerifiedCxfer],
    ) -> Option<ProvenanceAnchor> {
        if cxfers.is_empty() || cxfers.len() > ANCHOR_MAX_HOPS as usize {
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

    /// Verify a bridge burn of `burned_outpoint` against `base_leaves ∪ self[asset]` and mark
    /// `burned_outpoint` consumed so it can never be bridged twice.
    ///
    /// - When `cxfers` is non-empty (`1..=256` hops), runs `cxfer_core::burn_deposit::verify_provenance_dag_leaves`
    ///   (covers both post-exit `T_CXFER` chains and multi-segment long histories).
    /// - When `cxfers` is empty, resolves `burned_outpoint` directly against an authenticated anchor in
    ///   `self[asset]` (e.g., burning a pool-exit note straight to Ethereum without an extra hop). Never
    ///   resolves empty `cxfers` against `base_leaves`, preserving `burn_deposit.rs`'s outpoint-binding rule.
    pub fn verify_burn(
        &mut self,
        asset: &[u8; 32],
        base_leaves: &[([u8; 32], [u8; 32])],
        burned_outpoint: &[u8; 32],
        cxfers: &[VerifiedCxfer],
    ) -> Option<[u8; 32]> {
        if self.consumed_burns.contains(burned_outpoint) {
            return None;
        }
        if cxfers.len() > ANCHOR_MAX_HOPS as usize {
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

    /// Deterministic domain-separated SHA-256 commitment to all admitted anchors and consumed burns.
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

/// Presentation plan for a lineage of `hops` transfers given the nearest admitted anchor's distance.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Lineage {
    /// Fits inside `ANCHOR_MAX_HOPS` (`<= 256`): present whole, unchanged from today.
    Full { hops: u32 },
    /// Exceeds `ANCHOR_MAX_HOPS`, with an admitted anchor within `<= 256` hops: present the suffix from `from`.
    Anchored {
        hops: u32,
        from: [u8; 32],
        distance: u32,
    },
    /// Exceeds `ANCHOR_MAX_HOPS` with no admitted anchor within `<= 256` hops: segment via `admit_checkpoint`
    /// first, or refuse.
    Refused { hops: u32, cap: u32 },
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

/// Extract the Tacit envelope payload riding input `vin` (witness item 1 of a `>= 3`-item Taproot stack,
/// matching `inputEnvelope` in `worker-relay/src/lib/btc-pool-chain.js`). Total and panic-free.
pub fn envelope_of_input(tx: &[u8], vin: usize) -> Option<Vec<u8>> {
    if witness_item_count(tx, vin)? < 3 {
        return None;
    }
    decode_envelope_script(&witness_item(tx, vin, 1)?)
}

fn witness_item_count(tx: &[u8], vin: usize) -> Option<usize> {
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
        if i == vin {
            return Some(items);
        }
        for _ in 0..items {
            let (len, vl) = read_varint(tx, pos)?;
            pos = pos.checked_add(vl)?.checked_add(len)?;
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

fn witness_item(tx: &[u8], vin: usize, index: usize) -> Option<Vec<u8>> {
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
        for k in 0..items {
            let (len, vl) = read_varint(tx, pos)?;
            pos = pos.checked_add(vl)?;
            let end = pos.checked_add(len)?;
            let item = tx.get(pos..end)?;
            if i == vin && k == index {
                return Some(item.to_vec());
            }
            pos = end;
        }
    }
    None
}

/// Decode `<xonly(32)> OP_CHECKSIG OP_FALSE OP_IF "TACIT" 0x01 <pushes…> OP_ENDIF`.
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
    Some(pushes[2..].concat())
}

#[cfg(test)]
mod tests;
