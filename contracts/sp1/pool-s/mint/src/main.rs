//! Pool S mint guest: the proof `BridgeGate.bridgeMint` consumes.
//!
//! For each Bitcoin burn (0x2B), proves what `cxfer_core::gate_mint::verify_mint` checks: the burn is in the attested burn
//! set with a destination commitment that pins the pool note, the amount delivered and the hash of the memo it travels
//! with and who may take the relay fee (so the submitter can neither strip nor swap the memo, nor redirect the fee); the
//! burned note is in the attested note tree; and its secp256k1 commitment opens to `unitsOut + fee`, so the units are revealed publicly for `pool.shield`.
//! No recursion over the relay proof: the gate itself checks that the committed burn root is one an attested reflection
//! recorded (any earlier one is accepted too: the burn set only grows, so a burn proven against an older root stays a
//! member of every later one) and the pool root a known one, and caps every mint at the units escrowed for that asset.
//!
//! WITNESS STREAM (the host must emit exactly this order):
//!   u64 gate_chain_id, Vec<u8> gate_address (exactly 20 bytes, else abort) -> chainBinding = keccak(be32(chainid) || gate), derived not witnessed
//!   r32 burn_root, r32 pool_root                  (committed; the gate enforces knownBitcoinBurnRoot / known pool root)
//!   u32 n, then n x:
//!     r32 spent_txid, u32 spent_vout, r32 asset, r32 cx, r32 cy, r32 auth_key, u8 bound, r32 target,
//!     u64 total_units, r32 blinding, u64 units_out, r32 inner, r32 memo_hash (keccak256 of the memo, keccak256("") for none),
//!     Vec<u8> fee_to (exactly 20 bytes: the address allowed to take the fee, all zero = anyone),
//!     u64 note_index, path note_path, r32 burn_next, u64 burn_index, path burn_path
//! (a `path` is 32 x r32).
//!
//! THE LOGIC LIVES IN `cxfer_core::gate_mint::run_mint`; this file is only the SP1 adapter (see the relay guest).
#![no_main]
sp1_zkvm::entrypoint!(main);

use cxfer_core::gate_mint::run_mint;
use cxfer_core::gate_stream::GuestIo;
use sp1_zkvm::io;

struct Sp1Io;

impl GuestIo for Sp1Io {
    fn bytes(&mut self) -> Vec<u8> {
        io::read::<Vec<u8>>()
    }
    fn u64(&mut self) -> u64 {
        io::read::<u64>()
    }
    fn u32(&mut self) -> u32 {
        io::read::<u32>()
    }
    fn u8(&mut self) -> u8 {
        io::read::<u8>()
    }
    fn verify_eth_proof(&mut self, _eth_pv: &[u8]) {
        unreachable!("the mint guest never recurses: the gate checks the roots it commits against the relay's attested ones");
    }
}

pub fn main() {
    io::commit_slice(&run_mint(&mut Sp1Io));
}
