//! The Praxis gate program, kind 1: "a burn in an Ethereum pool" (`praxis/DESIGN-gate.md`).
//!
//! Commits exactly the statement bytes `S` of `praxis/STATEMENT-v2.md`, and only when, from private inputs:
//!
//! 1. a light-client bootstrap is the checkpoint pinned below (`verify_bootstrap`), so its sync committee is the
//!    pinned anchor's; sync-committee updates walk from it, and a finality update signed by the committee they reach
//!    gives a finalized beacon header strictly after the anchor;
//! 2. that header's execution state root (in Gloas through an execution header that hashes to the header's
//!    `execution_block_hash`) holds the pool's `redeemKeyOf[seed] = K`;
//! 3. `K` signed `sha256("tacit-praxis/open/v1" ‖ S)` (`praxis_gate_core::check_burn`).
//!
//! Everything the prover supplies is checked against the anchor: the chain's genesis root and fork schedule are
//! constants here, not inputs. This first build walks every handoff from the anchor inline (`DESIGN-gate.md` §4: the
//! recursive `eth-chain` replaces that walk).
#![no_main]
sp1_zkvm::entrypoint!(main);

use alloy_primitives::B256;
use helios_consensus_core::{
    apply_bootstrap, apply_finality_update, apply_update,
    types::{LightClientHeader, LightClientStore},
    verify_bootstrap, verify_finality_update, verify_update,
};
use praxis_gate_core::{check_burn, header_format_fits};

mod shared;
use shared::{chain, GateInputs, S};

/// the finalized execution state root; in Gloas the header's witness must hash to the committed block hash
fn state_root(header: &LightClientHeader, execution: Option<&alloy_consensus::Header>) -> B256 {
    // the header's format must be the one the pinned schedule has for its slot
    let slot = header.beacon().slot;
    let is_gloas = matches!(header, LightClientHeader::Gloas(_));
    assert!(
        header_format_fits(slot, chain::forks().gloas.epoch, is_gloas),
        "the finalized header's format does not fit its slot in the pinned fork schedule"
    );
    if let LightClientHeader::Gloas(h) = header {
        let e = execution.expect("a Gloas header needs its execution header");
        assert_eq!(e.hash_slow(), h.execution_block_hash, "the execution header is not the finalized block");
        return e.state_root;
    }
    *header.execution().expect("no execution payload in the finalized header").state_root()
}

pub fn main() {
    let input: GateInputs = serde_cbor::from_slice(&sp1_zkvm::io::read_vec()).expect("inputs");
    let forks = chain::forks();

    // 1. the anchor: the bootstrap is the pinned checkpoint, and its committee is proven in that header's state
    verify_bootstrap(&input.bootstrap, chain::ANCHOR, &forks).expect("not the pinned anchor");
    let mut store = LightClientStore::<S>::default();
    apply_bootstrap(&mut store, &input.bootstrap);
    assert_eq!(store.finalized_header.beacon().slot, chain::ANCHOR_SLOT);

    for u in &input.updates {
        verify_update(u, input.expected_current_slot, &store, chain::GENESIS_ROOT, &forks).expect("update");
        apply_update(&mut store, u);
    }
    verify_finality_update(&input.finality_update, input.expected_current_slot, &store, chain::GENESIS_ROOT, &forks)
        .expect("finality update");
    apply_finality_update(&mut store, &input.finality_update);
    // the header read below must be one the committee signed for, never the anchor's own
    let head = store.finalized_header.beacon().slot;
    assert!(head > chain::ANCHOR_SLOT, "the finalized head did not move past the anchor");
    // The head need not sit on an epoch boundary: the finalized checkpoint names the latest block at or before the
    // boundary slot, so when that slot was missed the finalized header is at a lower slot and is as final. What
    // authenticates it is the committee's signature and the finality branch the light client verified, not its slot's
    // alignment, and `header_format_fits` reads the header's own slot.

    // 2–3. the burn in that state and the redeemer's signature
    let root = state_root(&store.finalized_header, input.execution_header.as_ref());
    // a test build that stops here and shows what the light client reached; its vkey opens nothing
    #[cfg(feature = "lc-check")]
    {
        let mut out = head.to_be_bytes().to_vec();
        out.extend_from_slice(root.as_slice());
        sp1_zkvm::io::commit_slice(&out);
        return;
    }
    let witness = input.burn.witness().expect("a 64-byte signature");
    let s = check_burn(root, chain::CHAIN_ID, input.burn.pool, input.burn.seed, &witness).expect("no burn opens");
    sp1_zkvm::io::commit_slice(&s);
}
