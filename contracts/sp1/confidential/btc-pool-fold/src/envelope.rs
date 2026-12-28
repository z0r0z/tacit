//! Pool envelopes as the canonical replay reads them: the Taproot envelope of one input
//! (`worker-relay/src/lib/btc-pool-chain.js` `inputEnvelope` / `decodeEnvelopeScript`, strict) and the
//! `T_BTC_SHIELD` / `T_BTC_SPEND` codecs (`dapp/btc-shielded-pool.js` `parseShield` / `parseSpend`).
//! Every malformed case is a `None`; the fold refuses the batch on it.

use btc_pool_zk_core::boundary::BOUNDARY_LEN;
use num_bigint::BigUint;

pub const T_BTC_SHIELD: u8 = 0x6c;
pub const T_BTC_SPEND: u8 = 0x6d;
pub const T_BTC_AGG: u8 = 0x6e;
pub const SHIELD_MAX_IN: usize = 8;
pub const SPEND_MAX_IN: usize = 2;
pub const MAX_OUT: usize = 3;
pub const CT_NOTE_LEN: usize = 24;
pub const NOTE_LEN: usize = 32 + 33 + CT_NOTE_LEN;
pub const BIND_LEN: usize = 36;
pub const KERNEL_SIG_LEN: usize = 64;
pub const MAX_PROOF: usize = 4096;
const P_DEC: &str = "21888242871839275222246405745257275088548364400416034343698204186575808495617";

/// A non-zero element of the BN254 scalar field, as 32 big-endian bytes (leaves, nullifiers).
pub fn field_ok(b: &[u8; 32]) -> bool {
    let x = BigUint::from_bytes_be(b);
    x != BigUint::from(0u8) && x < BigUint::parse_bytes(P_DEC.as_bytes(), 10).unwrap()
}

// ───────────────────────────── transactions ─────────────────────────────

/// A segwit transaction's inputs (internal-order txid, vout, witness stack) and outputs (value, script).
pub struct Tx {
    pub inputs: Vec<([u8; 32], u32, Vec<Vec<u8>>)>,
    pub outputs: Vec<(u64, Vec<u8>)>,
}

fn varint(b: &[u8], p: &mut usize) -> Option<usize> {
    let f = *b.get(*p)?;
    let (v, n) = match f {
        0..=0xfc => (f as u64, 1),
        0xfd => (u16::from_le_bytes(b.get(*p + 1..*p + 3)?.try_into().ok()?) as u64, 3),
        0xfe => (u32::from_le_bytes(b.get(*p + 1..*p + 5)?.try_into().ok()?) as u64, 5),
        0xff => (u64::from_le_bytes(b.get(*p + 1..*p + 9)?.try_into().ok()?), 9),
    };
    *p += n;
    usize::try_from(v).ok()
}
fn take<'a>(b: &'a [u8], p: &mut usize, n: usize) -> Option<&'a [u8]> {
    let s = b.get(*p..p.checked_add(n)?)?;
    *p += n;
    Some(s)
}

/// Parse a segwit-serialized transaction exactly (no trailing bytes). Pool carriers are segwit: their envelope is
/// a witness item.
pub fn parse_tx(b: &[u8]) -> Option<Tx> {
    let mut p = 4;
    if take(b, &mut p, 2)? != [0x00, 0x01] {
        return None;
    }
    let n_in = varint(b, &mut p)?;
    if n_in == 0 || n_in > 100_000 {
        return None;
    }
    let mut inputs = Vec::with_capacity(n_in);
    for _ in 0..n_in {
        let txid: [u8; 32] = take(b, &mut p, 32)?.try_into().ok()?;
        let vout = u32::from_le_bytes(take(b, &mut p, 4)?.try_into().ok()?);
        let sl = varint(b, &mut p)?;
        take(b, &mut p, sl)?;
        take(b, &mut p, 4)?;
        inputs.push((txid, vout, vec![]));
    }
    let n_out = varint(b, &mut p)?;
    let mut outputs = Vec::with_capacity(n_out.min(10_000));
    for _ in 0..n_out {
        let v = u64::from_le_bytes(take(b, &mut p, 8)?.try_into().ok()?);
        let sl = varint(b, &mut p)?;
        outputs.push((v, take(b, &mut p, sl)?.to_vec()));
    }
    for i in inputs.iter_mut() {
        let n = varint(b, &mut p)?;
        for _ in 0..n {
            let l = varint(b, &mut p)?;
            i.2.push(take(b, &mut p, l)?.to_vec());
        }
    }
    take(b, &mut p, 4)?;
    if p != b.len() {
        return None;
    }
    Some(Tx { inputs, outputs })
}

/// `decodeEnvelopeScript`: PUSH32 key, OP_CHECKSIG, OP_FALSE OP_IF, "TACIT", 0x01, payload pushes, OP_ENDIF, nothing after.
pub fn decode_envelope_script(s: &[u8]) -> Option<Vec<u8>> {
    if s.len() < 36 || s[0] != 32 || s[33] != 0xac || s[34] != 0x00 || s[35] != 0x63 {
        return None;
    }
    let mut p = 36;
    let mut pushes: Vec<&[u8]> = vec![];
    let mut endif = false;
    while p < s.len() {
        let op = s[p];
        p += 1;
        if op == 0x68 {
            endif = true;
            break;
        }
        let ln = match op {
            1..=75 => op as usize,
            0x4c => {
                let l = *s.get(p)? as usize;
                p += 1;
                l
            }
            0x4d => {
                let l = u16::from_le_bytes(s.get(p..p + 2)?.try_into().ok()?) as usize;
                p += 2;
                l
            }
            0x00 => 0,
            _ => return None,
        };
        pushes.push(s.get(p..p + ln)?);
        p += ln;
    }
    if !endif || p != s.len() || pushes.len() < 3 || pushes[0] != b"TACIT" || pushes[1] != [0x01] {
        return None;
    }
    let payload: Vec<u8> = pushes[2..].concat();
    if payload.is_empty() {
        None
    } else {
        Some(payload)
    }
}

/// `inputEnvelope`: the envelope in witness item 1 of an input with at least three items.
pub fn input_envelope(tx: &Tx, vin: usize) -> Option<Vec<u8>> {
    let w = &tx.inputs.get(vin)?.2;
    if w.len() < 3 {
        return None;
    }
    decode_envelope_script(&w[1])
}

/// `carrierPoolEnvelopes`' `vin0TacitOp`: vin 0 holds a Tacit envelope that is not a pool envelope.
pub fn vin0_transparent_op(tx: &Tx) -> bool {
    matches!(input_envelope(tx, 0), Some(e) if e[0] != T_BTC_SHIELD && e[0] != T_BTC_SPEND)
}

// ───────────────────────────── pool envelopes ─────────────────────────────

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PoolNote {
    pub leaf: [u8; 32],
    pub pk_eph: [u8; 33],
    pub ct_note: [u8; CT_NOTE_LEN],
}

#[derive(Clone, Debug)]
pub struct Shield {
    pub asset: [u8; 32],
    pub n_in: usize,
    pub outputs: Vec<PoolNote>,
    pub boundary: Vec<u8>,
    pub body: Vec<u8>,
    pub kernel_sig: [u8; 64],
    pub proof: Vec<u8>,
}

#[derive(Clone, Debug)]
pub struct Exit {
    pub vout: u32,
    pub dest_spk_hash: [u8; 32],
    pub boundary: Vec<u8>,
}

#[derive(Clone, Debug)]
pub struct Want {
    pub vout: u32,
    pub value: u64,
    pub spk_hash: [u8; 32],
}

#[derive(Clone, Debug)]
pub struct Spend {
    pub asset: [u8; 32],
    pub h_anchor: u32,
    /// Internal-order txid and vout the carrier must spend.
    pub bind: Option<([u8; 32], u32)>,
    pub nullifiers: Vec<[u8; 32]>,
    pub outputs: Vec<PoolNote>,
    pub exit: Option<Exit>,
    pub want: Option<Want>,
    pub body: Vec<u8>,
    pub proof: Vec<u8>,
}

fn note(b: &[u8]) -> Option<PoolNote> {
    let n = PoolNote {
        leaf: b[0..32].try_into().ok()?,
        pk_eph: b[32..65].try_into().ok()?,
        ct_note: b[65..NOTE_LEN].try_into().ok()?,
    };
    if !field_ok(&n.leaf) || cxfer_core::decompress(&n.pk_eph).is_none() {
        return None;
    }
    Some(n)
}
fn boundary(b: &[u8]) -> Option<Vec<u8>> {
    let bd = btc_pool_zk_core::boundary::parse(b)?;
    cxfer_core::decompress(&bd.c_secp)?;
    Some(b.to_vec())
}
fn proof_tail(b: &[u8], p: &mut usize) -> Option<Vec<u8>> {
    let len = u16::from_le_bytes(take(b, p, 2)?.try_into().ok()?) as usize;
    if len > MAX_PROOF {
        return None;
    }
    let pf = take(b, p, len)?.to_vec();
    if *p != b.len() {
        return None;
    }
    Some(pf)
}

/// `0x6C ‖ asset ‖ n_in ‖ n_out ‖ output×n_out ‖ boundary ‖ kernel_sig ‖ proof_len ‖ proof`; body = bytes before kernel_sig.
pub fn parse_shield(b: &[u8]) -> Option<Shield> {
    let mut p = 0;
    if take(b, &mut p, 1)? != [T_BTC_SHIELD] {
        return None;
    }
    let asset: [u8; 32] = take(b, &mut p, 32)?.try_into().ok()?;
    let n_in = take(b, &mut p, 1)?[0] as usize;
    if !(1..=SHIELD_MAX_IN).contains(&n_in) {
        return None;
    }
    let n_out = take(b, &mut p, 1)?[0] as usize;
    if !(1..=MAX_OUT).contains(&n_out) {
        return None;
    }
    let mut outputs = vec![];
    for _ in 0..n_out {
        outputs.push(note(take(b, &mut p, NOTE_LEN)?)?);
    }
    let boundary = boundary(take(b, &mut p, BOUNDARY_LEN)?)?;
    let body = b[..p].to_vec();
    let kernel_sig: [u8; 64] = take(b, &mut p, KERNEL_SIG_LEN)?.try_into().ok()?;
    let proof = proof_tail(b, &mut p)?;
    Some(Shield { asset, n_in, outputs, boundary, body, kernel_sig, proof })
}

/// `0x6D ‖ asset ‖ h_anchor ‖ bind ‖ n_in ‖ nf×n_in ‖ n_out ‖ output×n_out ‖ has_exit [‖ exit] ‖ has_want [‖ want] ‖ proof_len ‖ proof`.
pub fn parse_spend(b: &[u8]) -> Option<Spend> {
    let mut p = 0;
    if take(b, &mut p, 1)? != [T_BTC_SPEND] {
        return None;
    }
    let asset: [u8; 32] = take(b, &mut p, 32)?.try_into().ok()?;
    let h_anchor = u32::from_le_bytes(take(b, &mut p, 4)?.try_into().ok()?);
    let raw = take(b, &mut p, BIND_LEN)?;
    let bind = if raw.iter().all(|&x| x == 0) {
        None
    } else {
        Some((raw[..32].try_into().ok()?, u32::from_le_bytes(raw[32..].try_into().ok()?)))
    };
    let n_in = take(b, &mut p, 1)?[0] as usize;
    if !(1..=SPEND_MAX_IN).contains(&n_in) {
        return None;
    }
    let mut nullifiers: Vec<[u8; 32]> = vec![];
    for _ in 0..n_in {
        let nf: [u8; 32] = take(b, &mut p, 32)?.try_into().ok()?;
        if !field_ok(&nf) || nullifiers.contains(&nf) {
            return None;
        }
        nullifiers.push(nf);
    }
    let n_out = take(b, &mut p, 1)?[0] as usize;
    if n_out > MAX_OUT {
        return None;
    }
    let mut outputs = vec![];
    for _ in 0..n_out {
        outputs.push(note(take(b, &mut p, NOTE_LEN)?)?);
    }
    let exit = match take(b, &mut p, 1)?[0] {
        0 => None,
        1 => Some(Exit {
            vout: u32::from_le_bytes(take(b, &mut p, 4)?.try_into().ok()?),
            dest_spk_hash: take(b, &mut p, 32)?.try_into().ok()?,
            boundary: boundary(take(b, &mut p, BOUNDARY_LEN)?)?,
        }),
        _ => return None,
    };
    let want = match take(b, &mut p, 1)?[0] {
        0 => None,
        1 => Some(Want {
            vout: u32::from_le_bytes(take(b, &mut p, 4)?.try_into().ok()?),
            value: u64::from_le_bytes(take(b, &mut p, 8)?.try_into().ok()?),
            spk_hash: take(b, &mut p, 32)?.try_into().ok()?,
        }),
        _ => return None,
    };
    if outputs.is_empty() && exit.is_none() {
        return None;
    }
    let body = b[..p].to_vec();
    let proof = proof_tail(b, &mut p)?;
    Some(Spend { asset, h_anchor, bind, nullifiers, outputs, exit, want, body, proof })
}
