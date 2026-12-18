//! Mainnet historical-exit regression (issue #92).
//! Pool roots are reconstructed from replay-service leaves.
//! The terminal Bitcoin block hash is an external trust anchor.
//! Neither recovery eligibility nor pool-wide backing is established.

use btc_pool_fold::{
    anchor_in_window, envelope_publics, verify_carrier,
    Carrier, ConfirmedBlocks, PoolVerifier,
    envelope::{parse_tx, input_envelope, parse_spend,
               vin0_transparent_op},
    tree::Frontier,
};
use btc_pool_zk_core::boundary;
use cxfer_core::{bitcoin, commitment_hash_compressed};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{fs, path::Path};

const FIX: &str = "fixtures/phase10-historical-exit";

const EXIT_TXID: &str =
    "ce03b2ef4453fda112a0c952ab1b8d70523677f2093da9c6b0612f7187191b5d";

const SPEND_TXID: &str =
    "834007c9a9266cd2bfaac90c9ec80d14890ced8e46db8a5344ad3ea32804303a";

const ANCHOR: &str =
    "000000000000000000015f5b7c9e1163bfc0c843f1fcaf31f30eb4d812f03357";

fn hash(s: &str) -> [u8; 32] {
    hex::decode(s).unwrap().try_into().unwrap()
}

fn internal_hash(s: &str) -> [u8; 32] {
    let mut h = hash(s);
    h.reverse();
    h
}

fn fixture(name: &str) -> Vec<u8> {
    fs::read(
        Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("tests")
            .join(FIX)
            .join(name)
    ).unwrap()
}

fn json(name: &str) -> Value {
    serde_json::from_slice(&fixture(name)).unwrap()
}

fn siblings(v: &Value, reverse: bool) -> Vec<[u8; 32]> {
    v.as_array().unwrap().iter().map(|x| {
        let s = x.as_str().unwrap();
        if reverse { internal_hash(s) } else { hash(s) }
    }).collect()
}

fn spends_outpoint(
    raw: &[u8],
    txid: &[u8; 32],
    vout: u32,
) -> bool {
    parse_tx(raw).map_or(false, |tx| {
        tx.inputs.iter().any(|(t, v, _)| {
            t == txid && *v == vout
        })
    })
}

#[test]
fn historical_exit_proof_and_subsequent_spend() {
    let headers = fixture("headers.bin");
    assert_eq!(headers.len(), 33 * 80);

    let chain: Vec<&[u8]> =
        headers.chunks_exact(80).collect();

    let anchor = internal_hash(ANCHOR);

    let blocks = ConfirmedBlocks::from_header_chain(
        &chain, &anchor, 977247
    ).expect("invalid anchored header chain");

    let mut wrong_anchor = anchor;
    wrong_anchor[0] ^= 1;

    assert!(ConfirmedBlocks::from_header_chain(
        &chain, &wrong_anchor, 977247
    ).is_none());

    println!("PASS: native anchored header verification");

    let inc = json("carrier-inclusion.json");
    assert_eq!(inc["height"].as_u64(), Some(977247));
    assert_eq!(inc["tx_index"].as_u64(), Some(1117));
    assert_eq!(
        hex::decode(inc["header"].as_str().unwrap()).unwrap(),
        chain[0]
    );

    let carrier = Carrier {
        tx: fixture("carrier.bin"),
        height: 977247,
        tx_index: 1117,
        merkle_siblings: siblings(
            &inc["merkle_siblings"], false
        ),
        wtxid_siblings: siblings(
            &inc["wtxid_siblings"], false
        ),
        coinbase: hex::decode(
            inc["coinbase"].as_str().unwrap()
        ).unwrap(),
        coinbase_txid_siblings: siblings(
            &inc["coinbase_txid_siblings"], false
        ),
    };

    let exit_txid = internal_hash(EXIT_TXID);

    assert_eq!(
        verify_carrier(&blocks, &carrier),
        Some(exit_txid)
    );

    let mut corrupted = carrier.clone();
    corrupted.wtxid_siblings[0][0] ^= 1;

    assert!(verify_carrier(&blocks, &corrupted).is_none());

    println!("PASS: native TXID and BIP141 witness inclusion");
    println!("PASS: corrupted witness path rejected");

    let tx = parse_tx(&carrier.tx).unwrap();

    let env = input_envelope(&tx, 0).unwrap();
    let sp = parse_spend(&env).unwrap();
    let exit = sp.exit.as_ref().unwrap();

    assert_eq!(exit.vout, 0);
    assert_eq!(sp.h_anchor, 977243);

    assert_eq!(
        hex::encode(sp.asset),
        "f0bbe868af10c6c67652a99709bf32048d1aa7194efe3e9a1ef1bde43f94762b"
    );

    assert!(anchor_in_window(sp.h_anchor, carrier.height));
    assert!(!vin0_transparent_op(&tx));

    if let Some((bound_txid, bound_vout)) = sp.bind {
        assert!(spends_outpoint(
            &carrier.tx, &bound_txid, bound_vout
        ));
    }

    let (_, script) = &tx.outputs[exit.vout as usize];
    let script_hash: [u8; 32] =
        Sha256::digest(script).into();

    assert_eq!(script_hash, exit.dest_spk_hash);

    let exit_c = boundary::verify_bytes(&exit.boundary)
        .expect("invalid exit boundary");

    let bd = boundary::parse(&exit.boundary).unwrap();

    assert_eq!(
        commitment_hash_compressed(&bd.c_secp).unwrap(),
        hash("95b5debfc493ea56f6b97a58a05e8182f3cc88855a33f476a5a4ae2c3ec2ee51")
    );

    println!("PASS: exact exit script and commitment");

    let notes = String::from_utf8(fixture("notes.tsv")).unwrap();
    let mut tree = Frontier::new();
    let mut previous_height = 0;

    assert_eq!(notes.lines().count(), 753);

    for (index, line) in notes.lines().enumerate() {
        let fields: Vec<_> = line.split('\t').collect();
        assert_eq!(fields.len(), 3);
        assert_eq!(fields[0].parse::<usize>().unwrap(), index);

        let height = fields[1].parse::<u32>().unwrap();
        assert!(height >= previous_height);
        previous_height = height;

        if height <= sp.h_anchor {
            assert_eq!(
                tree.append(&hash(fields[2])),
                Some(index as u64)
            );
        }
    }

    assert_eq!(tree.size, 580);

    assert_eq!(
        tree.root,
        hash("25110f253969f17af402908ebedeed9478e85607480bacbb6f35c00ed44473b1")
    );

    let artifacts = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../../dapp/btc-pool");

    let verifier = PoolVerifier::from_pinned_artifacts(
        &fs::read(artifacts.join("params-k13.bin")).unwrap(),
        &fs::read(artifacts.join("vk.bin")).unwrap(),
    ).unwrap();

    let publics = envelope_publics(
        &tree.root, &sp.body, &sp.asset,
        &sp.nullifiers, &sp.outputs, Some(exit_c), None
    );

    assert_eq!(sp.proof.len(), 2080);
    assert!(verifier.verify(&publics, &sp.proof));

    let mut bad_proof = sp.proof.clone();
    bad_proof[0] ^= 1;

    assert!(!verifier.verify(&publics, &bad_proof));

    let mut wrong_publics = publics.clone();
    wrong_publics[0] = "0".into();

    assert_ne!(wrong_publics, publics);
    assert!(!verifier.verify(&wrong_publics, &sp.proof));

    println!("PASS: historical Halo2 proof");
    println!("PASS: corrupted proof and wrong root rejected");

    // A spending transaction's inputs are TXID-committed.
    // Its witness is not required to establish the outpoint link.

    let raw = hex::decode(
        String::from_utf8(fixture("successor.hex"))
            .unwrap().trim()
    ).unwrap();

    let spend_txid = internal_hash(SPEND_TXID);
    assert_eq!(bitcoin::compute_txid(&raw), Some(spend_txid));

    let proof = json("successor-merkle.json");
    assert_eq!(proof["block_height"].as_u64(), Some(977279));

    let path = siblings(&proof["merkle"], true);
    let position = proof["pos"].as_u64().unwrap() as u32;

    let root = blocks.root_at(977279).unwrap();

    assert_eq!(
        bitcoin::verify_merkle_path(
            &spend_txid, &path, position
        ),
        root
    );

    let mut bad_path = path.clone();
    bad_path[0][0] ^= 1;

    assert_ne!(
        bitcoin::verify_merkle_path(
            &spend_txid, &bad_path, position
        ),
        root
    );

    let spending_tx = parse_tx(&raw).unwrap();

    assert_eq!(spending_tx.inputs[1].0, exit_txid);
    assert_eq!(spending_tx.inputs[1].1, exit.vout);

    assert!(spends_outpoint(&raw, &exit_txid, exit.vout));
    assert!(!spends_outpoint(&raw, &exit_txid, u32::MAX));

    println!("PASS: subsequent spending transaction inclusion");
    println!("PASS: original exit is spent at anchored height");
    println!("PASS: unrelated outpoint not classified as spent");
    println!("PASS: mainnet negative recovery evidence");
}
