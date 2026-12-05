#![no_main]
//! Hash-only Bitcoin pool guest (DESIGN-btc-pool-pq.md): proves one spend and commits
//! `abi.encode(uint16 2, bytes32 root, bytes32 sha256(body))`. The relation is `btc_pool_pq_core::verify_spend`.
//!
//! Witness order (each byte string is a bincode Vec<u8>):
//!   body, root[32], n_in u32,
//!   per input:   value u64, blinding[32], pub_seed[32], nk[32], leaf_index u64, path 32×[32], sig[67×32],
//!                is_joint u8, then when 1: slot u8, preimage[32], other_auth[32], other_lock[32]
//!   n_open u32,
//!   per opening: value u64, blinding[32]     (one per pool output in body order, then the exit's)

sp1_zkvm::entrypoint!(main);

use alloy_sol_types::{sol, SolValue};
use btc_pool_pq_core::{
    verify_spend, JointSlot, Opening, SpendInput, SpendWitness, MAX_IN, MAX_OUT, PV_VERSION, TREE_DEPTH, WOTS_LEN, WOTS_N,
};
use sp1_zkvm::io;

sol! {
    struct PqPoolSpendValues {
        uint16 version;
        bytes32 root;
        bytes32 bodyHash;
    }
}

fn r_n<const N: usize>() -> [u8; N] {
    let v: Vec<u8> = io::read();
    v.try_into().expect("witness field length")
}

pub fn main() {
    let body: Vec<u8> = io::read();
    let root = r_n::<32>();
    let n_in: u32 = io::read();
    assert!(n_in >= 1 && n_in as usize <= MAX_IN, "pq-pool: input count out of range");
    let inputs: Vec<SpendInput> = (0..n_in)
        .map(|_| {
            let value = io::read();
            let blinding = r_n();
            let pub_seed = r_n();
            let nk = r_n();
            let leaf_index = io::read();
            let path = (0..TREE_DEPTH).map(|_| r_n::<32>()).collect();
            let raw: Vec<u8> = io::read();
            assert!(raw.len() == WOTS_LEN * WOTS_N, "pq-pool: signature length");
            let sig = raw.chunks_exact(WOTS_N).map(|c| c.try_into().unwrap()).collect();
            let is_joint: u8 = io::read();
            let joint = match is_joint {
                0 => None,
                1 => Some(JointSlot { slot: io::read(), preimage: r_n(), other_auth: r_n(), other_lock: r_n() }),
                _ => panic!("pq-pool: bad is_joint"),
            };
            SpendInput { value, blinding, pub_seed, nk, leaf_index, path, sig, joint }
        })
        .collect();
    let n_open: u32 = io::read();
    assert!(n_open >= 1 && n_open as usize <= MAX_OUT + 1, "pq-pool: output count out of range");
    let outputs: Vec<Opening> = (0..n_open).map(|_| Opening { value: io::read(), blinding: r_n() }).collect();

    let st = verify_spend(&SpendWitness { body, root, inputs, outputs }).expect("pq-pool: spend relation");
    io::commit_slice(
        &PqPoolSpendValues { version: PV_VERSION, root: st.root.into(), bodyHash: st.body_hash.into() }.abi_encode(),
    );
}
