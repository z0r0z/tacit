//! Pool S mint guest: the proof `BridgeGate.bridgeMint` consumes.
//!
//! For each Bitcoin burn (0x2B), proves what `cxfer_core::gate_mint::verify_mint` checks: the burn is in the attested burn
//! set with a destination commitment that pins the pool note and the amount delivered; the burned note is in the attested
//! note tree; and its secp256k1 commitment opens to `unitsOut + fee`, so the units are revealed publicly for `pool.shield`.
//! No recursion over the relay proof: the gate itself checks that the committed burn root is the LATEST attested one and the
//! pool root a known one, and caps every mint at the units escrowed for that asset.
//!
//! WITNESS STREAM (the host must emit exactly this order):
//!   u64 gate_chain_id, Vec<u8>[20] gate_address   -> chainBinding = keccak(be32(chainid) || gate), derived not witnessed
//!   r32 burn_root, r32 pool_root                  (committed; the gate enforces knownBitcoinBurnRoot / known pool root)
//!   u32 n, then n x:
//!     r32 spent_txid, u32 spent_vout, r32 asset, r32 cx, r32 cy, r32 auth_key, u8 bound, r32 target,
//!     u64 total_units, r32 blinding, u64 units_out, r32 inner,
//!     u64 note_index, path note_path, r32 burn_next, u64 burn_index, path burn_path
//! (a `path` is 32 x r32).
#![no_main]
sp1_zkvm::entrypoint!(main);

use cxfer_core::gate_mint::{encode_mint_pv, verify_mints, MintWitness};
use cxfer_core::gate_scan::gate_chain_binding;
use sp1_zkvm::io;

fn r_n<const N: usize>() -> [u8; N] {
    let v: Vec<u8> = io::read();
    v.try_into().expect("witness field length")
}
fn r32() -> [u8; 32] {
    r_n::<32>()
}
fn r_path() -> Vec<[u8; 32]> {
    (0..32).map(|_| r32()).collect()
}

fn read_mint() -> MintWitness {
    let spent_txid = r32();
    let spent_vout: u32 = io::read();
    let asset = r32();
    let cx = r32();
    let cy = r32();
    let auth_key = r32();
    let bound: u8 = io::read();
    let target = r32();
    let total_units: u64 = io::read();
    let blinding = r32();
    let units_out: u64 = io::read();
    let inner = r32();
    let note_index: u64 = io::read();
    let note_path = r_path();
    let burn_next = r32();
    let burn_index: u64 = io::read();
    let burn_path = r_path();
    MintWitness {
        spent_txid, spent_vout, asset, cx, cy, auth_key, bound, target, total_units, blinding, units_out, inner,
        note_index, note_path, burn_next, burn_index, burn_path,
    }
}

pub fn main() {
    let gate_chain_id: u64 = io::read();
    let gate_address: [u8; 20] = r_n::<20>();
    let chain_binding = gate_chain_binding(gate_chain_id, &gate_address);
    let burn_root = r32();
    let pool_root = r32();
    let n: u32 = io::read();
    let ws: Vec<MintWitness> = (0..n).map(|_| read_mint()).collect();
    let minted = verify_mints(&chain_binding, &burn_root, &pool_root, &ws).expect("mint batch verifies");
    io::commit_slice(&encode_mint_pv(&chain_binding, &burn_root, &pool_root, &minted));
}
