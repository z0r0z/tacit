//! Pool S relay guest: the Bitcoin-side reflection `BridgeGate.attestReflection` consumes.
//!
//! Forked from the v1 reflection prover and cut down to what the gate's Bitcoin lane does:
//!   * FULL SCAN. Every tx of every block is walked, the provided txs must re-hash to the header's merkle root, and
//!     every vin is resolved against the live UTXO set, so no spend of a tracked note can be omitted;
//!   * `0x6F` cross-out mint (an Ethereum cross-out becomes a Bitcoin note), folded only if the cross-out is a member of
//!     the gate eth-reflection's set, which this guest recursively verifies on EVERY cycle;
//!   * `0x39` bound transfer between Bitcoin holders (kernel + BP+ range re-verified before any output is onboarded);
//!   * `0x2B` reflected burn, the way back: records burnId -> destCommitment, which the gate's mint proves membership of.
//! Every other Bitcoin op type is unrecognised: a tx of such a type that spends a tracked note still retires it through
//! the vin scan (fail-closed), and it onboards nothing. See `cxfer_core::gate_scan` for the state and the folds, which are
//! natively tested (differentially against the v1 folds); this file is only the SP1 wiring around them.
//!
//! COST BOUNDS NOT YET MEASURED (to settle before `RELAY_VKEY` is frozen). This guest has not been built or benchmarked on SP1.
//! Two costs are bounded only by what Bitcoin and the wire format allow, not by a rule in the guest:
//!   * one Bitcoin block is one indivisible unit of the proof (a batch cannot end mid-block), and every `0x39` in it re-verifies
//!     its kernel and one aggregated range proof over up to 8 outputs (the format allows 1, 2, 4 or 8). A block filled with
//!     8-output `0x39` transfers is the worst case for cycles and memory;
//!   * the live UTXO set is handed in whole every cycle, kept sorted (an `O(n)` insert per new note) and hashed into the
//!     digest, so cost grows with the number of live notes, and `0x39` can create up to 7 more per transaction.
//! The guest deliberately adds no rule to cap either: a `0x39` it refuses is skipped, which retires its inputs (they are
//! already nullified by the vin scan) and strands the notes of an honest sender. Zero-value outputs in particular are a normal
//! change output. Before freezing, benchmark the densest block of valid 8-output `0x39` transfers against the prover's
//! memory and cycle limits, and a live set at the size the pool is expected to reach; the gate's `MAX_LANE_STALE` is the
//! liveness budget a stalled proof would burn. If the numbers do not fit, the fix is a protocol-level change (an output cap
//! or an indexed live-set tree), made before the freeze and not by silently skipping transfers.
//!
//! WITNESS STREAM (the host/assembler must emit exactly this order; it is the v1 reflection stream minus every v1 lane):
//!   u64 gate_chain_id, Vec<u8> gate_address (read as 20 fixed bytes: any other length aborts) -> chainBinding = keccak(be32(chainid) || gate), derived not witnessed
//!   resume state: r32 pool_root, u64 note_count, r32 spent_root, u64 spent_count, u32 n_live then n_live x
//!                 (r32 key, r32 commitment_hash, r32 asset, r32 auth_key, u8 bound), r32 burn_root, u64 burn_count,
//!                 u64 height, r32 eth_refl_digest, r32 eth_sync_committee, r32 consumed_crossout_root,
//!                 u64 consumed_crossout_count, u64 eth_finalized_slot
//!   Vec<u8> eth_pv (9 ABI words; the inner proof comes via SP1Stdin::write_proof)
//!   u64 anchor_height, u32 num_headers, num_headers x Vec<u8> header
//!   per block: u32 n_tx, n_tx x Vec<u8> tx; then per tx in order:
//!     per live vin (vin order): r32 cx, r32 cy (the opening, bound to the stored commitment by scan_tx_spends)
//!     per detected spend: spent-set insert witness [r32 low_value, r32 low_next, u64 low_index, path, new_path]
//!       (low_value == nu flags an already-spent nu: low_next/index/path then prove membership)
//!     0x2B reflected burn (exactly one live spend whose nu == the envelope nu, asset matching, and an envelope that speaks
//!       for that note: the 225-byte envelope carries a BIP-340 signature by the note's own key over the burn): burn insert witness
//!       [r32 low_key, r32 low_next, r32 low_value, u64 low_index, path, new_path]
//!     0x39 that conserves and whose every output is a P2TR key: one note-append path per output (any keyless output: none)
//!     0x6F: u32 is_member, r32 m_next, r32 m_low_value, u64 m_index, path m_path, path note_path, then the
//!       consumed-claim insert witness [r32 low_value, r32 low_next, u64 low_index, path, new_path]
//! (a `path` is 32 x r32).
//!
//! THE LOGIC LIVES IN `cxfer_core::gate_relay::run_relay`, generic over the witness source. This file is only the SP1
//! adapter: the reader, the pinned constants and the recursion call. The native tests and the host assembler
//! (`cxfer_core::gate_mirror`) run that SAME function over a typed stream, so the stream order above is enforced by a test,
//! not by hand.
#![no_main]
sp1_zkvm::entrypoint!(main);

use cxfer_core::bitcoin;
use cxfer_core::gate_relay::run_relay;
use cxfer_core::gate_stream::GuestIo;
use sp1_zkvm::io;

/// The recursion vkey of `pool-s/eth-reflection` (the Poseidon digest `verify_sp1_proof` checks, i.e. `vk.hash_u32()`,
/// NOT the on-chain bytes32). It is ALL ZERO until that guest has been built and its vkey computed: with zero, the
/// assert below fails every proof, so an unpinned build can never attest (fail-closed). Rebuilding the eth guest
/// rotates it; keep the two in lockstep.
const ETH_REFLECTION_VKEY: [u32; 8] = [0, 0, 0, 0, 0, 0, 0, 0];

/// Genesis sync-committee root the FIRST cycle's eth proof must chain from (mainnet, period 1859 boundary, slot
/// 15,228,928: the v1 pin, in lockstep with the eth guest's `ETH_GENESIS_VALIDATORS_ROOT`). It anchors only the first
/// cycle; later cycles chain from the committee the previous one ended on. RE-PIN AT DEPLOY: the older the anchor, the
/// more light-client updates the first proof needs, and beacon nodes only retain a bounded window of them.
const ETH_GENESIS_SYNC_COMMITTEE: [u8; 32] = [
    0xba, 0xdc, 0x9e, 0x8e, 0xdd, 0xe5, 0x25, 0xd5, 0x8e, 0xa8, 0xdf, 0x0f, 0x25, 0x8d, 0xa9, 0x76, 0x8b, 0xe4, 0xf2, 0xd6, 0x8a, 0xdd,
    0x89, 0xd8, 0xc5, 0x5b, 0x03, 0xc2, 0x17, 0xc4, 0xf5, 0xec,
];

/// The SP1-backed witness reader. `verify_eth_proof` is the recursion over the gate's Ethereum-side proof.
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
    fn verify_eth_proof(&mut self, eth_pv: &[u8]) {
        assert!(
            ETH_REFLECTION_VKEY != [0u32; 8],
            "pool-s relay: ETH_REFLECTION_VKEY is unpinned (build the eth-reflection guest, set its recursion vkey, rebuild)"
        );
        // `verify_sp1_proof` binds these bytes to the eth-reflection program (the inner proof is supplied via SP1Stdin::write_proof).
        sp1_lib::verify::verify_sp1_proof(&ETH_REFLECTION_VKEY, &bitcoin::sha256_once(eth_pv));
    }
}

pub fn main() {
    let pv = run_relay(&mut Sp1Io, &ETH_GENESIS_SYNC_COMMITTEE);
    io::commit_slice(&pv);
}
