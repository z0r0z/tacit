//! Canonical blocks with their heights, and carriers proven into them.
//!
//! [`ConfirmedBlocks`] is `provenance_voa::ConfirmedRoots` with heights: the same `verify_header_chain`
//! (proof of work on every header against its own bits, each extending the previous, the last hashing to the
//! batch's relay-anchored block). The pool needs the height (canonical order, the anchor window), which
//! `ConfirmedRoots` does not expose. The base height comes with the anchor, from the reflection's state.

use cxfer_core::bitcoin;

pub struct ConfirmedBlocks {
    base_height: u32,
    roots: Vec<[u8; 32]>,
}

impl ConfirmedBlocks {
    pub fn from_header_chain(headers: &[&[u8]], anchor: &[u8; 32], base_height: u32) -> Option<Self> {
        if headers.is_empty() || headers.len() > provenance_voa::MAX_HEADER_CHAIN {
            return None;
        }
        if bitcoin::verify_header_chain(headers)? != *anchor {
            return None;
        }
        base_height.checked_add(headers.len() as u32)?;
        Some(ConfirmedBlocks { base_height, roots: headers.iter().map(|h| bitcoin::extract_merkle_root(h)).collect() })
    }
    pub fn root_at(&self, height: u32) -> Option<[u8; 32]> {
        self.roots.get(height.checked_sub(self.base_height)? as usize).copied()
    }
}

/// A pool carrier and its place in a block: txid merkle path, and the coinbase's BIP141 commitment to its wtxid
/// (the envelope is witness data, which the txid does not cover).
#[derive(Clone, Debug)]
pub struct Carrier {
    pub tx: Vec<u8>,
    pub height: u32,
    pub tx_index: u32,
    pub merkle_siblings: Vec<[u8; 32]>,
    pub wtxid_siblings: Vec<[u8; 32]>,
    pub coinbase: Vec<u8>,
    pub coinbase_txid_siblings: Vec<[u8; 32]>,
}

/// The carrier's txid, iff it is a non-coinbase transaction of the block at its height, witness included.
pub fn verify_carrier(blocks: &ConfirmedBlocks, c: &Carrier) -> Option<[u8; 32]> {
    let root = blocks.root_at(c.height)?;
    if c.tx_index == 0 || bitcoin::is_coinbase(&c.tx) {
        return None;
    }
    let txid = bitcoin::compute_txid(&c.tx)?;
    if bitcoin::verify_merkle_path(&txid, &c.merkle_siblings, c.tx_index) != root {
        return None;
    }
    bitcoin::verify_tx_witness_committed(&c.tx, c.tx_index, &c.wtxid_siblings, &c.coinbase, &c.coinbase_txid_siblings, &root)?;
    Some(txid)
}
