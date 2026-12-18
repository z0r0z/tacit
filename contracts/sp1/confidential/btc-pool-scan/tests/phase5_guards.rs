//! Adversarial checks for block shape and state witness authentication.

#[path = "../../provenance-voa/tests/common/mod.rs"]
mod common;

use btc_pool_fold::envelope::{input_envelope, parse_shield, parse_spend, parse_tx};
use btc_pool_fold::{ConfirmedBlocks, PoolVerifier};
use btc_pool_scan::{
    apply, verify_block, Absence, Context, EventWitness, InputWitness, Member, NfWitness,
    ScanBlock, ScanError, ScanState, Step,
};
use common::mine;
use cxfer_core::bitcoin::{compute_merkle_root, compute_txid, double_sha256};
use cxfer_core::{commitment_hash_compressed, outpoint_key, ImtAccumulator};
use provenance_voa::{
    BaseLeaves, BatchBudget, ConfirmedRoots, VoaAccumulator, VoaEntry, VoaFoldWitness,
};
use serde_json::Value;
use std::sync::OnceLock;

fn fixture() -> &'static Value {
    static FIXTURE: OnceLock<Value> = OnceLock::new();
    FIXTURE.get_or_init(|| {
        serde_json::from_str(include_str!("../../fixtures/a1_pool_fold.json")).unwrap()
    })
}

fn case(name: &str) -> &'static Value {
    fixture()["blocks"]
        .as_array()
        .unwrap()
        .iter()
        .find(|b| b["name"] == name)
        .unwrap()
}

fn commitment(s: &str) -> [u8; 33] {
    hex::decode(s).unwrap().try_into().unwrap()
}

fn tx(name: &str) -> Vec<u8> {
    hex::decode(case(name)["tx"].as_str().unwrap()).unwrap()
}

fn height(name: &str) -> u32 {
    case(name)["height"].as_u64().unwrap() as u32
}

fn verifier() -> &'static PoolVerifier {
    static VERIFIER: OnceLock<PoolVerifier> = OnceLock::new();
    VERIFIER.get_or_init(|| {
        PoolVerifier::from_pinned_artifacts(
            include_bytes!("../../btc-pool-halo2/artifacts/params-k13.bin"),
            include_bytes!("../../btc-pool-halo2/artifacts/vk.bin"),
        )
        .unwrap()
    })
}

struct World {
    blocks: ConfirmedBlocks,
    roots: ConfirmedRoots,
    base: BaseLeaves,
    block: ScanBlock,
}

impl World {
    fn with_body(height: u32, txs: Vec<Vec<u8>>) -> Self {
        let ids: Vec<_> = txs.iter().map(|t| compute_txid(t).unwrap()).collect();
        let root = compute_merkle_root(&ids);
        let header = mine(None, &root, height);
        let tip = double_sha256(&header);
        let blocks = ConfirmedBlocks::from_header_chain(&[&header], &tip, height).unwrap();
        let roots = ConfirmedRoots::from_header_chain(&[&header], &tip).unwrap();
        World {
            blocks,
            roots,
            base: BaseLeaves::none(),
            block: ScanBlock {
                height,
                txs,
                witnesses: vec![],
            },
        }
    }

    fn with_carrier(name: &str) -> Self {
        let h = height(name);
        let b = common::block(tx(name), h);
        Self::with_body(h, vec![b.coinbase, b.tx])
    }

    fn context(&self) -> Context<'_> {
        Context {
            blocks: &self.blocks,
            verifier: verifier(),
            checkpoint_asset: [0; 32],
            base: &self.base,
            roots: &self.roots,
            budget: BatchBudget::default(),
        }
    }
}

fn genesis(height: u32) -> ScanState {
    ScanState::genesis(
        height,
        provenance_voa::consumed_root(&ImtAccumulator::new()),
        1,
        None,
    )
}

#[test]
fn complete_block_requires_a_coinbase_even_without_witness_data() {
    // A validly mined txid root cannot certify an absent coinbase. No SegWit commitment is needed for this legacy tx.
    let mut legacy = vec![2, 0, 0, 0, 1];
    legacy.extend_from_slice(&[7; 32]);
    legacy.extend_from_slice(&0u32.to_le_bytes());
    legacy.extend_from_slice(&[0, 0xff, 0xff, 0xff, 0xff, 1]);
    legacy.extend_from_slice(&0u64.to_le_bytes());
    legacy.push(0);
    legacy.extend_from_slice(&0u32.to_le_bytes());
    let w = World::with_body(1, vec![legacy]);
    assert!(matches!(
        verify_block(&w.blocks, &w.block),
        Err(ScanError::Invalid("block: coinbase not first and only"))
    ));
}

#[test]
fn unbacked_exit_membership_does_not_replace_voa_absence() {
    // S2 really spends X1's exit. Model a continuation in which that exit was recorded while TAC was latched.
    let mut w = World::with_carrier("S2");
    let parsed = parse_tx(&tx("S2")).unwrap();
    let sh = parse_shield(&input_envelope(&parsed, 0).unwrap()).unwrap();
    let key = outpoint_key(&parsed.inputs[1].0, parsed.inputs[1].1);
    let c = commitment(case("S2")["inputs"][0]["commitment"].as_str().unwrap());
    let asset = sh.asset;
    let entry = VoaEntry {
        outpoint: key,
        asset,
        commitment_hash: commitment_hash_compressed(&c).unwrap(),
    };
    let mut exits = VoaAccumulator::new();
    exits.record(&entry);
    let VoaFoldWitness::Present { next, index, path } = exits.fold_witness(&entry) else {
        panic!("exit must be present")
    };
    let mut state = genesis(height("S2"));
    state.unbacked_exits = exits.state();
    state.latched = vec![asset];
    state.validate().unwrap();
    // The real exit membership is paired with a fabricated absence proof for the VOA's committed root.
    let lie = InputWitness::UnbackedExit {
        voa_absent: Absence {
            low_key: [0; 32],
            low_next: [0; 32],
            low_value: [0; 32],
            low_index: 1,
            low_path: vec![],
        },
        member: Member {
            asset,
            commitment: c,
            next,
            index,
            path,
        },
    };
    w.block
        .witnesses
        .push(EventWitness::Shield { inputs: vec![lie] });
    let before = state.digest();
    let error = apply(&mut state, &w.context(), &[Step::Block(w.block.clone())]).unwrap_err();
    assert!(
        matches!(error, ScanError::Invalid("witness: VOA absence invalid")),
        "{error:?}"
    );
    assert_eq!(
        state.digest(),
        before,
        "an invalid witness cannot advance the attested state"
    );
}

#[test]
fn spent_nullifier_claim_requires_membership() {
    // X1alt repeats X1's nullifier. The prover must authenticate the Spent claim against the committed set.
    let mut w = World::with_carrier("X1alt");
    let parsed = parse_tx(&tx("X1alt")).unwrap();
    let sp = parse_spend(&input_envelope(&parsed, 0).unwrap()).unwrap();
    assert_eq!(sp.nullifiers.len(), 1);
    let mut nfs = ImtAccumulator::new();
    nfs.insert(&sp.nullifiers[0]);
    let mut state = genesis(sp.h_anchor);
    state.next_height = height("X1alt");
    state.nf_root = nfs.root();
    state.nf_slots = nfs.links().len() as u64;
    state.validate().unwrap();
    w.block.witnesses.push(EventWitness::Spend {
        nullifiers: vec![NfWitness::Spent {
            next: [0; 32],
            index: 1,
            path: vec![[0; 32]; 32],
        }],
        exit: None,
    });
    let before = state.digest();
    let error = apply(&mut state, &w.context(), &[Step::Block(w.block.clone())]).unwrap_err();
    assert!(
        matches!(
            error,
            ScanError::Invalid("witness: nullifier membership invalid")
        ),
        "{error:?}"
    );
    assert_eq!(
        state.digest(),
        before,
        "an invalid witness cannot advance the attested state"
    );
}
