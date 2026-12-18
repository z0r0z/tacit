//! Shared test helpers: transaction, block and header construction with cxfer-core's own primitives, and the
//! two authentic fixtures (`conserving_m1`, and the long history from `tests/gen-voa-long-history.mjs`).
#![allow(dead_code)]

use cxfer_core::bitcoin::{
    asset_id_from_etch, be_bytes_lte, bits_to_target, compute_merkle_root, compute_txid,
    double_sha256,
};
use cxfer_core::burn_deposit::ProvenanceWitness;
use cxfer_core::{commitment_hash_compressed, outpoint_key, ImtAccumulator};
use provenance_voa::*;

pub fn h(n: u32) -> [u8; 32] {
    let mut a = [0u8; 32];
    a[28..].copy_from_slice(&n.to_be_bytes());
    a
}

fn strip(s: &str) -> &str {
    s.strip_prefix("0x").unwrap_or(s)
}
pub fn arr32(s: &str) -> [u8; 32] {
    hex::decode(strip(s)).unwrap().try_into().unwrap()
}
pub fn arr33(s: &str) -> [u8; 33] {
    hex::decode(strip(s)).unwrap().try_into().unwrap()
}

/// A Taproot reveal carrying `envelope`, spending `(in_txid, in_vout)`: byte-identical to cxfer-core's
/// burn_deposit test builder and to `revealTx` in the JS generators.
pub fn build_reveal_tx(envelope: &[u8], in_txid: &[u8; 32], in_vout: u32) -> Vec<u8> {
    let mut script = vec![0x20];
    script.extend_from_slice(&[0u8; 32]);
    script.extend_from_slice(&[0xac, 0x00, 0x63, 0x05]);
    script.extend_from_slice(b"TACIT");
    script.extend_from_slice(&[
        0x01,
        0x01,
        0x4d,
        (envelope.len() & 0xff) as u8,
        (envelope.len() >> 8) as u8,
    ]);
    script.extend_from_slice(envelope);
    script.push(0x68);
    let mut tx = vec![0x02, 0, 0, 0, 0x00, 0x01, 0x01];
    tx.extend_from_slice(in_txid);
    tx.extend_from_slice(&in_vout.to_le_bytes());
    tx.push(0x00);
    tx.extend_from_slice(&[0xfd, 0xff, 0xff, 0xff]);
    tx.push(0x01);
    tx.extend_from_slice(&[0u8; 8]);
    tx.push(0x00);
    tx.push(0x03);
    tx.push(0x40);
    tx.extend_from_slice(&[0u8; 0x40]);
    let sl = script.len();
    if sl < 0xfd {
        tx.push(sl as u8);
    } else {
        tx.push(0xfd);
        tx.extend_from_slice(&(sl as u16).to_le_bytes());
    }
    tx.extend_from_slice(&script);
    tx.push(0x21);
    tx.extend_from_slice(&[0xc0; 0x21]);
    tx.extend_from_slice(&[0u8; 4]);
    tx
}

pub fn build_coinbase(commitment: &[u8; 32], reserved: &[u8; 32]) -> Vec<u8> {
    let mut cb = vec![0x01u8, 0, 0, 0, 0x00, 0x01, 0x01];
    cb.extend_from_slice(&[0u8; 32]);
    cb.extend_from_slice(&[0xff, 0xff, 0xff, 0xff]);
    cb.push(0x00);
    cb.extend_from_slice(&[0xff, 0xff, 0xff, 0xff]);
    cb.push(0x01);
    cb.extend_from_slice(&[0u8; 8]);
    cb.push(0x26);
    cb.extend_from_slice(&[0x6a, 0x24, 0xaa, 0x21, 0xa9, 0xed]);
    cb.extend_from_slice(commitment);
    cb.push(0x01);
    cb.push(0x20);
    cb.extend_from_slice(reserved);
    cb.extend_from_slice(&[0, 0, 0, 0]);
    cb
}

/// A two-transaction block `[coinbase, tx]` whose coinbase commits to the witness root (BIP141).
pub struct Block {
    pub tx: Vec<u8>,
    pub txid: [u8; 32],
    pub coinbase: Vec<u8>,
    pub coinbase_txid: [u8; 32],
    pub root: [u8; 32],
}

pub fn block(tx: Vec<u8>, tag: u32) -> Block {
    let mut reserved = [0u8; 32];
    reserved[..4].copy_from_slice(&tag.to_le_bytes());
    let witness_root = compute_merkle_root(&[[0u8; 32], double_sha256(&tx)]);
    let mut pre = [0u8; 64];
    pre[..32].copy_from_slice(&witness_root);
    pre[32..].copy_from_slice(&reserved);
    let coinbase = build_coinbase(&double_sha256(&pre), &reserved);
    let coinbase_txid = compute_txid(&coinbase).unwrap();
    let txid = compute_txid(&tx).unwrap();
    let root = compute_merkle_root(&[coinbase_txid, txid]);
    Block {
        tx,
        txid,
        coinbase,
        coinbase_txid,
        root,
    }
}

/// An 80-byte header over `merkle` extending `prev_header` (None: the first), mined against easy bits (0x1f7fffff; `bits_to_target` decodes 0x207fffff to a zero target).
/// `verify_header_chain` checks each header's work against its own bits; canonicality is the relay anchor.
pub fn mine(prev_header: Option<&[u8]>, merkle: &[u8; 32], tag: u32) -> Vec<u8> {
    let mut hd = vec![0u8; 80];
    hd[..4].copy_from_slice(&0x2000_0000u32.to_le_bytes());
    if let Some(p) = prev_header {
        hd[4..36].copy_from_slice(&double_sha256(p));
    }
    hd[36..68].copy_from_slice(merkle);
    hd[68..72].copy_from_slice(&(1_700_000_000u32 + tag).to_le_bytes());
    hd[72..76].copy_from_slice(&0x1f7f_ffffu32.to_le_bytes());
    let target = bits_to_target(&hd).unwrap();
    for nonce in 0u32.. {
        hd[76..80].copy_from_slice(&nonce.to_le_bytes());
        let mut rev = double_sha256(&hd);
        rev.reverse();
        if be_bytes_lte(&rev, &target) {
            return hd;
        }
    }
    unreachable!()
}

pub fn witness_in(b: &Block, input_commitments: Vec<[u8; 33]>) -> ProvenanceWitness {
    ProvenanceWitness {
        tx: b.tx.clone(),
        input_commitments,
        output_vouts: vec![0],
        burned_amount: 0,
        input_skip: 0,
        merkle_index: 1,
        merkle_siblings: vec![b.coinbase_txid],
        confirmed_block_root: b.root,
        wtxid_siblings: vec![[0u8; 32]],
        coinbase: b.coinbase.clone(),
        coinbase_txid_siblings: vec![b.txid],
    }
}

pub fn roots_of(headers: &[Vec<u8>]) -> ConfirmedRoots {
    let refs: Vec<&[u8]> = headers.iter().map(|x| x.as_slice()).collect();
    ConfirmedRoots::from_header_chain(&refs, &double_sha256(headers.last().unwrap()))
        .expect("header chain")
}

pub fn empty_consumed() -> (ImtAccumulator, [u8; 32]) {
    let c = ImtAccumulator::new();
    let r = consumed_root(&c);
    (c, r)
}

// ───────────────────────────── conserving_m1: one real transfer ─────────────────────────────

pub struct Real {
    pub asset: [u8; 32],
    pub in_op: [u8; 32],
    pub in_ch: [u8; 32],
    pub out_txid: [u8; 32],
    pub out_op: [u8; 32],
    pub out_ch: [u8; 32],
    pub env: Vec<u8>,
    pub roots: ConfirmedRoots,
    pub headers: Vec<Vec<u8>>,
}

pub fn real() -> (Real, ProvenanceWitness) {
    let f: serde_json::Value = serde_json::from_str(include_str!(
        "../../../fixtures/cxfer_conservation_diff.json"
    ))
    .unwrap();
    let v = f["vectors"]
        .as_array()
        .unwrap()
        .iter()
        .find(|x| x["name"].as_str() == Some("conserving_m1"))
        .unwrap();
    let asset = arr32(v["asset"].as_str().unwrap());
    let in_txid = arr32(v["inputs"][0]["txid"].as_str().unwrap());
    let in_vout = v["inputs"][0]["vout"].as_u64().unwrap() as u32;
    let in_c = arr33(v["inputs"][0]["commitment"].as_str().unwrap());
    let out_c = arr33(v["outsCompressed"][0].as_str().unwrap());
    let rp = hex::decode(strip(v["rangeProof"].as_str().unwrap())).unwrap();
    let sig: [u8; 64] = hex::decode(strip(v["kernelSig"].as_str().unwrap()))
        .unwrap()
        .try_into()
        .unwrap();
    let mut env = vec![0x23u8];
    env.extend_from_slice(&asset);
    env.extend_from_slice(&sig);
    env.push(0x01);
    env.extend_from_slice(&out_c);
    env.extend_from_slice(&[0u8; 8]);
    env.extend_from_slice(&(rp.len() as u16).to_le_bytes());
    env.extend_from_slice(&rp);
    let b = block(build_reveal_tx(&env, &in_txid, in_vout), 7);
    let headers = vec![mine(None, &b.root, 0)];
    let w = witness_in(&b, vec![in_c]);
    let r = Real {
        asset,
        in_op: outpoint_key(&in_txid, in_vout),
        in_ch: commitment_hash_compressed(&in_c).unwrap(),
        out_txid: b.txid,
        out_op: outpoint_key(&b.txid, 0),
        out_ch: commitment_hash_compressed(&out_c).unwrap(),
        env,
        roots: roots_of(&headers),
        headers,
    };
    (r, w)
}

// ───────────────────────────── the authentic long history ─────────────────────────────

/// One hop of the authentic chain: the transfer's envelope fields, its rebuilt transaction and block.
pub struct Hop {
    pub sig: [u8; 64],
    pub out_c: [u8; 33],
    pub range: Vec<u8>,
    pub in_c: [u8; 33],
    pub block: Block,
}

impl Hop {
    pub fn witness(&self) -> ProvenanceWitness {
        witness_in(&self.block, vec![self.in_c])
    }
    pub fn out_op(&self) -> [u8; 32] {
        outpoint_key(&self.block.txid, 0)
    }
    pub fn out_ch(&self) -> [u8; 32] {
        commitment_hash_compressed(&self.out_c).unwrap()
    }
}

pub struct Chain {
    pub asset: [u8; 32],
    pub etch: Block,
    pub c0: [u8; 33],
    pub hops: Vec<Hop>,
    /// Etch block's header first, then one per hop, oldest first; the last is the batch anchor.
    pub headers: Vec<Vec<u8>>,
}

impl Chain {
    pub fn roots(&self) -> ConfirmedRoots {
        roots_of(&self.headers)
    }
    pub fn etch_witness(&self) -> EtchWitness {
        EtchWitness {
            tx: self.etch.tx.clone(),
            index: 1,
            siblings: vec![self.etch.coinbase_txid],
            wtxid_siblings: vec![[0u8; 32]],
            coinbase: self.etch.coinbase.clone(),
            coinbase_txid_siblings: vec![self.etch.txid],
        }
    }
    /// Witnesses of hops `a..=b` (1-based, as in the fixture).
    pub fn witnesses(&self, a: usize, b: usize) -> Vec<ProvenanceWitness> {
        self.hops[a - 1..b].iter().map(|x| x.witness()).collect()
    }
    pub fn hop(&self, k: usize) -> &Hop {
        &self.hops[k - 1]
    }
    pub fn entry(&self, k: usize) -> VoaEntry {
        VoaEntry {
            outpoint: self.hop(k).out_op(),
            asset: self.asset,
            commitment_hash: self.hop(k).out_ch(),
        }
    }
}

pub struct RawHop {
    pub sig: [u8; 64],
    pub out_c: [u8; 33],
    pub range: Vec<u8>,
}

/// The fixture as written by `tests/gen-voa-long-history.mjs`: the etch payload and each hop's fields.
pub fn long_history_raw() -> (Vec<u8>, Vec<RawHop>) {
    let text = include_str!("../../../fixtures/voa_long_history.txt");
    let mut lines = text.lines();
    let head = lines.next().unwrap();
    assert!(
        head.starts_with("voa-long-history v1 hops="),
        "fixture header"
    );
    let n: usize = head.rsplit('=').next().unwrap().parse().unwrap();
    let etch = hex::decode(lines.next().unwrap()).unwrap();
    let hops: Vec<RawHop> = lines
        .map(|l| {
            let mut f = l.split(' ');
            RawHop {
                sig: hex::decode(f.next().unwrap()).unwrap().try_into().unwrap(),
                out_c: hex::decode(f.next().unwrap()).unwrap().try_into().unwrap(),
                range: hex::decode(f.next().unwrap()).unwrap(),
            }
        })
        .collect();
    assert_eq!(hops.len(), n, "fixture hop count");
    (etch, hops)
}

/// Rebuild the chain: the etch, then each hop spending the previous output 0 (hop 1 spends C_0), each in its
/// own block, each block under a mined header extending the previous one. Every transaction, coinbase witness
/// commitment and header is recomputed here, so a changed field yields a consistent chain to test against.
pub fn build_chain(etch_payload: &[u8], raw: &[RawHop]) -> Chain {
    let etch_tx = build_reveal_tx(etch_payload, &[0u8; 32], 0);
    let asset = asset_id_from_etch(&etch_tx).unwrap();
    let c0: [u8; 33] = etch_payload[6..39].try_into().unwrap();
    let etch = block(etch_tx, 1);
    let mut headers = vec![mine(None, &etch.root, 1)];
    let mut prev_txid = etch.txid;
    let mut prev_c = c0;
    let mut hops = Vec::with_capacity(raw.len());
    for (i, r) in raw.iter().enumerate() {
        let mut env = vec![0x22u8];
        env.extend_from_slice(&asset);
        env.extend_from_slice(&r.sig);
        env.push(0x01);
        env.extend_from_slice(&r.out_c);
        env.extend_from_slice(&[0u8; 8]);
        env.extend_from_slice(&(r.range.len() as u16).to_le_bytes());
        env.extend_from_slice(&r.range);
        let b = block(build_reveal_tx(&env, &prev_txid, 0), 100 + i as u32);
        let hd = mine(Some(headers.last().unwrap()), &b.root, 100 + i as u32);
        headers.push(hd);
        prev_txid = b.txid;
        hops.push(Hop {
            sig: r.sig,
            out_c: r.out_c,
            range: r.range.clone(),
            in_c: prev_c,
            block: b,
        });
        prev_c = r.out_c;
    }
    Chain {
        asset,
        etch,
        c0,
        hops,
        headers,
    }
}

pub fn long_history() -> Chain {
    let (etch, raw) = long_history_raw();
    build_chain(&etch, &raw)
}
