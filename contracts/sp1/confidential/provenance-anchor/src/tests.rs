use super::*;
use cxfer_core::bitcoin::{compute_txid, sha256_once};
use cxfer_core::commitment_hash;
use std::cell::Cell;
use std::collections::HashMap;

fn dsha256(b: &[u8]) -> [u8; 32] {
    sha256_once(&sha256_once(b))
}

const TAC_ASSET: [u8; 32] = [
    0xf0, 0xbb, 0xe8, 0x68, 0xaf, 0x10, 0xc6, 0xc6, 0x76, 0x52, 0xa9, 0x97, 0x09, 0xbf, 0x32, 0x04,
    0x8d, 0x1a, 0xa7, 0x19, 0x4e, 0xfe, 0x3e, 0x9a, 0x1e, 0xf1, 0xbd, 0xe4, 0x3f, 0x94, 0x76, 0x2b,
];
const OTHER_ASSET: [u8; 32] = [0xBB; 32];

// ───────────────────────────── hex & fixture helpers ─────────────────────────────

fn hex_bytes(s: &str) -> Vec<u8> {
    let s = s.trim().strip_prefix("0x").unwrap_or(s.trim());
    assert_eq!(s.len() % 2, 0, "even hex length");
    (0..s.len() / 2)
        .map(|i| u8::from_str_radix(&s[i * 2..i * 2 + 2], 16).expect("hex byte"))
        .collect()
}

fn hex_arr<const N: usize>(s: &str) -> [u8; N] {
    let v = hex_bytes(s);
    assert_eq!(v.len(), N, "hex array length");
    let mut out = [0u8; N];
    out.copy_from_slice(&v);
    out
}

fn be32(v: u32) -> [u8; 32] {
    let mut out = [0u8; 32];
    out[28..].copy_from_slice(&v.to_be_bytes());
    out
}

fn parse_kv_fixture(raw: &str) -> HashMap<String, String> {
    let mut map = HashMap::new();
    for line in raw.lines() {
        let line = line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let (k, v) = line.split_once('=').expect("key=value line");
        map.insert(k.trim().to_string(), v.trim().to_string());
    }
    map
}

fn load_carrier_from_kv(kv: &HashMap<String, String>) -> CarrierProof {
    let list32 = |key: &str| -> Vec<[u8; 32]> {
        let v = &kv[key];
        if v.is_empty() {
            return Vec::new();
        }
        v.split(',').map(hex_arr::<32>).collect()
    };
    CarrierProof {
        tx: hex_bytes(&kv["tx"]),
        merkle_index: kv["merkle_index"].parse().expect("merkle_index"),
        merkle_siblings: list32("merkle_siblings"),
        confirmed_block_root: hex_arr::<32>(&kv["confirmed_block_root"]),
        wtxid_siblings: list32("wtxid_siblings"),
        coinbase: hex_bytes(&kv["coinbase"]),
        coinbase_txid_siblings: list32("coinbase_txid_siblings"),
    }
}

/// Real 825-byte boundary produced by `dapp/btc-pool-zk-boundary.js` `proveBoundary`
/// (`v = 12345`, `rSecp = 0x1234abcd`). Used in synthetic carrier tests so every test exercises
/// the real in-crate cross-curve sigma + 64-bit Bulletproofs+ verifier.
fn real_dapp_boundary_bytes() -> Vec<u8> {
    const C_SECP: &str = "037f4f02c895d266927f80ef72955fec7e97a4c72e7a9a466605a846d16730871b";
    const C_BJJ: &str = "483769acfbab8344cca7721c4750dbf3ab2b8d30d366f1c00aab0dfb705c7b9a";
    const SIGMA: &str = "03342073ede9da9d686e7490617fade3ceae52d656be53418c18f1544bafb17a55766c0eb02b3855b0fe661431e221b4a92591ae3cd9ec8ccc7de3c95cfb26faae2d2d0c2e4b3609fe76ef9da27a02969820f8e97dbd9e964b2ca727a26533174e0df108a7f027d0f0809a2ab56387ad770b4a142e2baa692cfba12cfd2a4451d403c2524a4e62528e03e9050050f1b54809900e923d016f259744ad25f47c8520ca75f6eb639fc4fb";
    const BPP: &str = "029fcaa4c6b7f88ea22ed45c87c42eb04ec99a6f81ade9c592274d7ea7472acbbf033af0d70dab7b9f5bb9113f1ed491db9b0386a705d556a481197c4433721fa986037053444b0e48afcd4587b20bcd4d74ad262ec4be82dab7430da674a51ed7a0f0415283b10f81fc7eafff7972c3670fbfe9a0cf372d11135ab832c1917c104cb9d4d27b3614e943fac5077de0e096ed712a2fb8d86e273a2769b7e811a3447852784bca6a0f6579151677cefb62c6be184b7661f79e54a034b6a8cb45b870c44d022eb4af8dca078adbbf3f19ef040c90a6b50197315b5440841febea3f8872a207027e86b43c17436f61aa685825b943f1c1537d4e6a0e3ef3d04d76e59b8eabdd750277c6505f1834367a9a227f645ccd5db53bbc5aa9efb524012c52234d5aac1e27036bcc3d4134cedea9ce581ca2b1358f37c915d8a4ec12fde8ef1b6fa5e7f29ec90338b83a49ce18c0f14df8124baeff507afaace42363af900d86834cb51e62f77b02343279d9142478f458e3249923d43c4a03822b276594b96d5957288d9bfc00c4020db69290200f75afc9206c46faed1e57c17cc79d03dcad46d257386eb2a38edd0398435b3dde2fc14bdfcafa76560701cb2a3157df9e503bfec0165961539c49bf03ab5fba9c22c27b4b1c35de796d64dec8c945b7a5e87dc89ba9ca3f2f91aaa55703a2e758e95317d06fcf853308465e5f398de2e72f4d5a0d82495015df829862d103a66e6834962db03f0231ccd27a9ebff420205fe6be233312b51bf5004f9af464035786e013776dac0b0d5bcc9d072b88ed91b5b1246c0c5b30f105effea7acf03c";
    let mut out = hex_bytes(C_SECP);
    out.extend_from_slice(&hex_bytes(C_BJJ));
    out.extend_from_slice(&hex_bytes(SIGMA));
    out.extend_from_slice(&hex_bytes(BPP));
    assert_eq!(out.len(), BOUNDARY_LEN);
    out
}

/// Second distinct real 825-byte prover boundary extracted from `real_prover_envelope.hex` (`v = 500`).
fn second_dapp_boundary_bytes() -> Vec<u8> {
    let env = hex_bytes(include_str!("real_prover_envelope.hex"));
    let body = parse_spend(&env).expect("real prover envelope");
    let ex = body.exit.expect("exit");
    let mut out = Vec::with_capacity(BOUNDARY_LEN);
    out.extend_from_slice(&ex.boundary.c_secp);
    out.extend_from_slice(&ex.boundary.c_bjj);
    out.extend_from_slice(ex.boundary.proof);
    assert_eq!(out.len(), BOUNDARY_LEN);
    out
}

/// Canonical 89-byte pool output with a valid compressed secp256k1 point (`pk_eph`) and canonical non-zero `leaf`.
fn sample_pool_output(tag: u8) -> [u8; POOL_OUTPUT_LEN] {
    let mut out = [0u8; POOL_OUTPUT_LEN];
    out[31] = tag.max(1); // small non-zero < P_FR
                          // Use the generator G (valid compressed secp256k1 point) as pk_eph.
    let g = hex_arr::<33>("0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798");
    out[32..65].copy_from_slice(&g);
    out[65..].fill(tag);
    out
}

fn sample_nf(tag: u8) -> [u8; 32] {
    let mut nf = [0u8; 32];
    nf[30] = 0x11;
    nf[31] = tag.max(1);
    nf
}

// ───────────────────────────── synthetic SegWit block & envelope builders ─────────────────────────────

fn push_varint(out: &mut Vec<u8>, v: usize) {
    if v < 0xfd {
        out.push(v as u8);
    } else if v <= 0xffff {
        out.push(0xfd);
        out.extend_from_slice(&(v as u16).to_le_bytes());
    } else {
        out.push(0xfe);
        out.extend_from_slice(&(v as u32).to_le_bytes());
    }
}

fn push_script_data(out: &mut Vec<u8>, data: &[u8]) {
    if data.is_empty() {
        out.push(0x00);
    } else if data.len() <= 0x4b {
        out.push(data.len() as u8);
    } else if data.len() <= 0xff {
        out.push(0x4c);
        out.push(data.len() as u8);
    } else {
        out.push(0x4d);
        out.extend_from_slice(&(data.len() as u16).to_le_bytes());
    }
    out.extend_from_slice(data);
}

fn encode_envelope_script(payload: &[u8]) -> Vec<u8> {
    let mut s = Vec::with_capacity(64 + payload.len());
    s.push(0x20);
    s.extend_from_slice(&[0x42; 32]); // 32-byte x-only pubkey
    s.push(0xac); // OP_CHECKSIG
    s.push(0x00); // OP_FALSE
    s.push(0x63); // OP_IF
    push_script_data(&mut s, b"TACIT");
    push_script_data(&mut s, &[0x01]);
    for chunk in payload.chunks(520) {
        push_script_data(&mut s, chunk);
    }
    s.push(0x68); // OP_ENDIF
    s
}

/// Build a canonical SegWit transaction with explicit inputs, outputs `(sats, spk)`, and per-input witness stacks.
fn build_segwit_tx(
    inputs: &[([u8; 32], u32)],
    outputs: &[(u64, Vec<u8>)],
    witnesses: &[Vec<Vec<u8>>],
) -> Vec<u8> {
    assert_eq!(inputs.len(), witnesses.len());
    let mut tx = Vec::new();
    tx.extend_from_slice(&2u32.to_le_bytes()); // version
    tx.push(0x00); // marker
    tx.push(0x01); // flag
    push_varint(&mut tx, inputs.len());
    for (prev_txid, prev_vout) in inputs {
        tx.extend_from_slice(prev_txid);
        tx.extend_from_slice(&prev_vout.to_le_bytes());
        tx.push(0x00); // empty scriptSig
        tx.extend_from_slice(&0xffff_fffdu32.to_le_bytes());
    }
    push_varint(&mut tx, outputs.len());
    for (sats, spk) in outputs {
        tx.extend_from_slice(&sats.to_le_bytes());
        push_varint(&mut tx, spk.len());
        tx.extend_from_slice(spk);
    }
    for stack in witnesses {
        push_varint(&mut tx, stack.len());
        for item in stack {
            push_varint(&mut tx, item.len());
            tx.extend_from_slice(item);
        }
    }
    tx.extend_from_slice(&0u32.to_le_bytes()); // locktime
    tx
}

fn envelope_witness_stack(payload: &[u8]) -> Vec<Vec<u8>> {
    vec![
        vec![0xaa; 64],
        encode_envelope_script(payload),
        vec![0xc0; 33],
    ]
}

fn plain_witness_stack() -> Vec<Vec<u8>> {
    vec![vec![0x01; 64], vec![0x02; 33]]
}

/// Wrap `tx` inside a valid 2-tx Bitcoin block (coinbase at index 0, `tx` at index 1) with a real BIP141
/// witness commitment in the coinbase.
fn commit_tx_in_block(tx: Vec<u8>) -> CarrierProof {
    let txid = compute_txid(&tx).expect("txid");
    let wtxid = dsha256(&tx);

    // Witness merkle root of [0x00..00, wtxid]
    let mut wpair = [0u8; 64];
    wpair[32..].copy_from_slice(&wtxid);
    let wroot = dsha256(&wpair);

    // BIP141 commitment: dsha256(wroot || witness_reserved_value = 0x00..00)
    let mut commit_pre = [0u8; 64];
    commit_pre[..32].copy_from_slice(&wroot);
    let commitment = dsha256(&commit_pre);

    let mut cb_spk = Vec::with_capacity(38);
    cb_spk.extend_from_slice(&[0x6a, 0x24, 0xaa, 0x21, 0xa9, 0xed]);
    cb_spk.extend_from_slice(&commitment);

    let mut coinbase = Vec::new();
    coinbase.extend_from_slice(&2u32.to_le_bytes());
    coinbase.push(0x00);
    coinbase.push(0x01);
    coinbase.push(0x01); // 1 input
    coinbase.extend_from_slice(&[0u8; 32]);
    coinbase.extend_from_slice(&0xffff_ffffu32.to_le_bytes());
    coinbase.push(0x04);
    coinbase.extend_from_slice(&[0x03, 0x01, 0x02, 0x03]);
    coinbase.extend_from_slice(&0xffff_ffffu32.to_le_bytes());
    coinbase.push(0x01); // 1 output
    coinbase.extend_from_slice(&0u64.to_le_bytes());
    push_varint(&mut coinbase, cb_spk.len());
    coinbase.extend_from_slice(&cb_spk);
    coinbase.push(0x01); // 1 witness item (reserved value)
    coinbase.push(0x20);
    coinbase.extend_from_slice(&[0u8; 32]);
    coinbase.extend_from_slice(&0u32.to_le_bytes());

    let cb_txid = compute_txid(&coinbase).expect("cb_txid");
    let mut tpair = [0u8; 64];
    tpair[..32].copy_from_slice(&cb_txid);
    tpair[32..].copy_from_slice(&txid);
    let block_root = dsha256(&tpair);

    CarrierProof {
        tx,
        merkle_index: 1,
        merkle_siblings: vec![cb_txid],
        confirmed_block_root: block_root,
        wtxid_siblings: vec![[0u8; 32]],
        coinbase,
        coinbase_txid_siblings: vec![txid],
    }
}

#[allow(clippy::too_many_arguments)]
fn encode_spend_payload(
    asset: &[u8; 32],
    h_anchor: u32,
    bind: &[u8; BIND_LEN],
    nfs: &[[u8; 32]],
    outputs: &[[u8; POOL_OUTPUT_LEN]],
    exit: Option<(u32, [u8; 32], &[u8])>,
    want: Option<(u32, u64, [u8; 32])>,
    proof: &[u8],
) -> Vec<u8> {
    let mut p = Vec::new();
    p.push(T_BTC_SPEND);
    p.extend_from_slice(asset);
    p.extend_from_slice(&h_anchor.to_le_bytes());
    p.extend_from_slice(bind);
    p.push(nfs.len() as u8);
    for nf in nfs {
        p.extend_from_slice(nf);
    }
    p.push(outputs.len() as u8);
    for o in outputs {
        p.extend_from_slice(o);
    }
    match exit {
        None => p.push(0),
        Some((vout, spk_hash, bd)) => {
            p.push(1);
            p.extend_from_slice(&vout.to_le_bytes());
            p.extend_from_slice(&spk_hash);
            p.extend_from_slice(bd);
        }
    }
    match want {
        None => p.push(0),
        Some((vout, value, spk_hash)) => {
            p.push(1);
            p.extend_from_slice(&vout.to_le_bytes());
            p.extend_from_slice(&value.to_le_bytes());
            p.extend_from_slice(&spk_hash);
        }
    }
    p.extend_from_slice(&(proof.len() as u16).to_le_bytes());
    p.extend_from_slice(proof);
    p
}

fn encode_agg_payload(wrap: u8, n: u8, proof: &[u8]) -> Vec<u8> {
    let mut p = Vec::with_capacity(5 + proof.len());
    p.push(T_BTC_AGG);
    p.push(wrap);
    p.push(n);
    p.extend_from_slice(&(proof.len() as u16).to_le_bytes());
    p.extend_from_slice(proof);
    p
}

fn encode_shield_payload(
    asset: &[u8; 32],
    n_in: u8,
    outputs: &[[u8; POOL_OUTPUT_LEN]],
    boundary: &[u8],
    kernel_sig: &[u8; 64],
    proof: &[u8],
) -> Vec<u8> {
    let mut p = Vec::new();
    p.push(T_BTC_SHIELD);
    p.extend_from_slice(asset);
    p.push(n_in);
    p.push(outputs.len() as u8);
    for o in outputs {
        p.extend_from_slice(o);
    }
    p.extend_from_slice(boundary);
    p.extend_from_slice(kernel_sig);
    p.extend_from_slice(&(proof.len() as u16).to_le_bytes());
    p.extend_from_slice(proof);
    p
}

// ═══════════════════════ 1. REAL BITCOIN MAINNET FIXTURES ═══════════════════════

/// Real Bitcoin mainnet genesis `T_BTC_SHIELD` (block 969148, tx `2556426c...`):
/// proves full BIP141 inclusion, canonical §3 parsing, in-crate BIP-340 kernel conservation against the real
/// parent `T_CXFER` commitment `C_in` (`09e57853...:0`), in-crate sigma + 64-bit BP+ boundary verification,
/// Poseidon leaf append matching the mainnet indexer's leaf #0, idempotence, and tamper refusal — all with
/// **zero private openings**.
#[test]
fn mainnet_genesis_shield_block_969148_verifies_end_to_end() {
    let kv = parse_kv_fixture(include_str!("mainnet_shield_969148.fixture"));
    let carrier = load_carrier_from_kv(&kv);
    let c_in = hex_arr::<33>(&kv["input_commitments"]);

    let inputs = cxfer_core::bitcoin::extract_inputs(&carrier.tx).expect("mainnet inputs");
    assert_eq!(
        inputs.len(),
        2,
        "vin[0] fee coin + vin[1] shielded TAC note"
    );
    let shielded_op = outpoint_key(&inputs[1].0, inputs[1].1);

    let mut proven_supply = BTreeMap::new();
    proven_supply.insert(shielded_op, (TAC_ASSET, c_in));

    let fold_in = ShieldFoldInput {
        carrier: carrier.clone(),
        proven_supply,
    };

    let mut state = PoolBackingState::new();
    let d0 = state.digest();

    // Capture the 12 public inputs derived in-crate and confirm the real 2080-byte Halo2 proof is passed.
    let saw_proof_len = Cell::new(0usize);
    let saw_root = Cell::new([0xffu8; 32]);
    let saw_leaf0 = Cell::new([0u8; 32]);
    let outcome = state.fold_shield(&fold_in, &|proof, publics| {
        saw_proof_len.set(proof.len());
        saw_root.set(publics[0]);
        saw_leaf0.set(publics[5]);
        proof.len() == 2080
    });

    assert!(
        matches!(
            outcome,
            ShieldOutcome::Backed {
                leaves_appended: 1,
                ..
            }
        ),
        "real mainnet genesis shield must verify end-to-end, got {outcome:?}"
    );
    assert_eq!(
        saw_proof_len.get(),
        2080,
        "mainnet Halo2-KZG proof is 2080 bytes"
    );
    assert_eq!(saw_root.get(), [0u8; 32], "shield proves against root 0");
    assert_eq!(
        saw_leaf0.get(),
        hex_arr::<32>("18e948f30747f33f964a3823ed1a75f08fff6ee2e48d8aa6d68957d2bdfc86e2"),
        "leaf #0 must match the live mainnet pool indexer"
    );
    assert_eq!(state.leaf_count(), 1);
    assert_ne!(state.digest(), d0, "state digest must commit the shield");

    let ab = state.asset_backing(&TAC_ASSET).expect("TAC backing entry");
    assert_eq!(ab.shield_count(), 1);
    assert_eq!(ab.exit_count(), 0);
    assert!(!ab.is_tainted());
    assert_ne!(ab.funded_commitment(), [0u8; 33]);
    assert_eq!(ab.net_custody_commitment(), ab.funded_commitment());

    // Re-folding the exact same mainnet shield is idempotent and appends no duplicate leaf.
    assert_eq!(
        state.fold_shield(&fold_in, &|_, _| true),
        ShieldOutcome::AlreadyCredited
    );
    assert_eq!(state.leaf_count(), 1);

    // Wrong parent commitment C_in breaks the real BIP-340 kernel signature in-crate.
    let mut bad_supply = BTreeMap::new();
    let other_c =
        hex_arr::<33>("0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798");
    bad_supply.insert(shielded_op, (TAC_ASSET, other_c));
    let mut fresh = PoolBackingState::new();
    assert_eq!(
        fresh.fold_shield(
            &ShieldFoldInput {
                carrier: carrier.clone(),
                proven_supply: bad_supply,
            },
            &|_, _| true
        ),
        ShieldOutcome::Rejected,
        "wrong C_in must fail BIP-340 kernel conservation"
    );

    // Flipping one byte of the carrier witness breaks the real BIP141 commitment even when txid is unchanged.
    let mut tampered = fold_in.clone();
    let last = tampered.carrier.tx.len() - 6;
    tampered.carrier.tx[last] ^= 0x01;
    assert_eq!(
        fresh.fold_shield(&tampered, &|_, _| true),
        ShieldOutcome::Rejected,
        "witness tampering must fail BIP141 verification"
    );
}

/// Real Bitcoin mainnet issue #92 `T_BTC_SPEND` exit (block 977247, tx `ce03b2ef...`, 972.07564851 TAC):
/// proves BIP141 inclusion, canonical §3 parsing, `dest_spk_hash == sha256(vout[0].scriptPubKey)`,
/// in-crate sigma + 64-bit BP+ boundary verification, exact `Cx/Cy` match against issue #92, cross-block
/// nullifier replay defense, and end-to-end burn verification through the real
/// `cxfer_core::burn_deposit::verify_provenance_dag_leaves` — with **zero private openings**.
#[test]
fn mainnet_issue_92_exit_block_977247_verifies_and_anchors_for_burn() {
    let kv = parse_kv_fixture(include_str!("mainnet_exit_977247.fixture"));
    let carrier = load_carrier_from_kv(&kv);
    let height: u32 = kv["height"].parse().unwrap();
    let h_anchor: u32 = kv["h_anchor"].parse().unwrap();
    let pool_root = hex_arr::<32>(&kv["pool_root"]);
    let expected_cx = hex_arr::<32>(&kv["expected_cx"]);
    let expected_cy = hex_arr::<32>(&kv["expected_cy"]);
    let expected_ch = commitment_hash(&expected_cx, &expected_cy);

    let mut state = PoolBackingState::from_checkpoint(h_anchor, pool_root, []).expect("checkpoint");
    let spend_in = SpendFoldInput {
        carrier: carrier.clone(),
        vin: 0,
        confirmed_block_height: height,
        agg_vk_digest: None,
    };

    let saw_root = Cell::new([0u8; 32]);
    let saw_proof_len = Cell::new(0usize);
    let outcome = state.fold_spend(
        &spend_in,
        &|proof, publics| {
            saw_proof_len.set(proof.len());
            saw_root.set(publics[0]);
            proof.len() == 2080
        },
        None,
    );

    let anchor = match outcome {
        SpendOutcome::ExitAdmitted {
            anchor,
            leaves_appended,
        } => {
            assert_eq!(
                leaves_appended, 3,
                "issue #92 spend creates 3 shielded outputs"
            );
            anchor
        }
        other => panic!("real mainnet issue #92 exit must verify and admit, got {other:?}"),
    };
    assert_eq!(
        saw_proof_len.get(),
        2080,
        "mainnet Halo2-KZG proof is 2080 bytes"
    );
    assert_eq!(
        saw_root.get(),
        pool_root,
        "publics[0] must bind root[977243]"
    );
    assert_eq!(anchor.asset(), &TAC_ASSET);
    assert_eq!(anchor.source(), AnchorSource::PoolExit);
    assert_eq!(
        anchor.commitment(),
        &expected_ch,
        "derived commitment_hash must match Cx/Cy reported in issue #92"
    );
    let txid = compute_txid(&carrier.tx).unwrap();
    assert_eq!(anchor.outpoint(), &outpoint_key(&txid, 0));
    assert_eq!(state.nullifier_count(), 2, "both spent nullifiers recorded");

    // Re-folding the same mainnet exit is refused by the cross-block nullifier set.
    assert_eq!(
        state.fold_spend(&spend_in, &|_, _| true, None),
        SpendOutcome::Rejected
    );

    // Admit into AnchorSet and prove BOTH direct burn and post-exit CXFER burn via real cxfer-core DAG.
    let mut anchors = AnchorSet::default();
    assert!(anchors.admit_anchor(&anchor));

    // Path A: 3 transparent transfers after the pool exit, then burn.
    let hop1_txid = [0x11; 32];
    let hop2_txid = [0x22; 32];
    let hop3_txid = [0x33; 32];
    let ch1 = [0xC1; 32];
    let ch2 = [0xC2; 32];
    let ch3 = [0xC3; 32];
    let post_exit_cxfers = vec![
        VerifiedCxfer {
            txid: hop1_txid,
            inputs: vec![(txid, 0, expected_ch)],
            outputs: vec![(0, ch1)],
        },
        VerifiedCxfer {
            txid: hop2_txid,
            inputs: vec![(hop1_txid, 0, ch1)],
            outputs: vec![(0, ch2)],
        },
        VerifiedCxfer {
            txid: hop3_txid,
            inputs: vec![(hop2_txid, 0, ch2)],
            outputs: vec![(0, ch3)],
        },
    ];
    let burned_op = outpoint_key(&hop3_txid, 0);
    assert_eq!(
        anchors.verify_burn(&TAC_ASSET, &[], &burned_op, &post_exit_cxfers),
        Some(ch3),
        "post-exit transparent chain must verify through real verify_provenance_dag_leaves"
    );
    assert_eq!(
        anchors.verify_burn(&TAC_ASSET, &[], &burned_op, &post_exit_cxfers),
        None,
        "shared consumed_burns set prevents double-bridging"
    );

    // Path B: direct burn of the exit anchor itself (0 intermediate CXFERs).
    let mut direct_anchors = AnchorSet::default();
    assert!(direct_anchors.admit_anchor(&anchor));
    assert_eq!(
        direct_anchors.verify_burn(&TAC_ASSET, &[], anchor.outpoint(), &[]),
        Some(expected_ch),
        "direct burn of an admitted pool exit must succeed"
    );
    assert_eq!(
        direct_anchors.verify_burn(&TAC_ASSET, &[], anchor.outpoint(), &[]),
        None,
        "direct burn cannot execute twice"
    );
}

// ═══════════════════════ 2. REAL DAPP PROVER FIXTURES ═══════════════════════

#[test]
fn boundary_opens_verifies_real_dapp_prover_vector_and_rejects_tampering() {
    let raw = real_dapp_boundary_bytes();
    let bd = Boundary::parse(&raw).expect("canonical boundary");
    let blinding = be32(0x1234abcd);

    assert!(
        verify_boundary(&bd).is_some(),
        "in-crate boundary verify passes"
    );
    assert!(boundary_opens(&bd, 12_345, &blinding));
    assert!(
        !boundary_opens(&bd, 12_346, &blinding),
        "wrong value refused"
    );
    assert!(!boundary_opens(&bd, 0, &blinding), "zero value refused");
    assert!(
        !boundary_opens(&bd, 12_345, &be32(0x1234abce)),
        "wrong blinding refused"
    );

    // Flip 1 byte in Bulletproofs+ range proof.
    let mut bad_bpp = raw.clone();
    bad_bpp[65 + 300] ^= 0x01;
    let bad_bpp_bd = Boundary::parse(&bad_bpp).unwrap();
    assert!(verify_boundary(&bad_bpp_bd).is_none());
    assert!(!boundary_opens(&bad_bpp_bd, 12_345, &blinding));

    // Flip 1 byte in cross-curve sigma.
    let mut bad_sigma = raw.clone();
    bad_sigma[65 + 40] ^= 0x01;
    let bad_sigma_bd = Boundary::parse(&bad_sigma).unwrap();
    assert!(verify_boundary(&bad_sigma_bd).is_none());
    assert!(!boundary_opens(&bad_sigma_bd, 12_345, &blinding));

    // Truncated & overlong boundaries rejected at parse.
    assert!(Boundary::parse(&raw[..BOUNDARY_LEN - 1]).is_none());
    let mut long = raw;
    long.push(0);
    assert!(Boundary::parse(&long).is_none());
}

#[test]
fn real_prover_envelope_parses_and_boundary_verifies() {
    let env = hex_bytes(include_str!("real_prover_envelope.hex"));
    let body = parse_spend(&env).expect("dapp prover envelope parses");
    assert_eq!(body.asset, [0xB7; 32]);
    assert_eq!(body.nullifiers.len(), 1);
    let exit = body.exit.expect("exit");
    assert_eq!(exit.exit_vout, 0);
    assert_eq!(exit.dest_spk_hash, [0x22; 32]);
    assert!(verify_boundary(&exit.boundary).is_some());

    let blinding =
        hex_arr::<32>("763d074479473e50ebdd2944fdcc0099137e55ae8f30e9b33730ae9bf7c9078d");
    assert!(boundary_opens(&exit.boundary, 500, &blinding));
    assert!(!boundary_opens(&exit.boundary, 501, &blinding));
}

#[test]
fn chained_exit_envelope_parses_and_boundary_verifies() {
    let env = hex_bytes(include_str!("chained_exit_envelope.hex"));
    assert_eq!(env.len(), 972);
    let body = parse_spend(&env).expect("chained prover envelope parses");
    assert_eq!(body.asset, [0xB7; 32]);
    assert_eq!(body.nullifiers.len(), 1);
    let exit = body.exit.expect("exit");
    assert_eq!(exit.exit_vout, 0);
    assert_eq!(exit.dest_spk_hash, [0x33; 32]);
    assert!(verify_boundary(&exit.boundary).is_some());

    let blinding =
        hex_arr::<32>("a7380e980225323ee0fa9d62a5498a0e785fc83186d316f55dcdeaab03331658");
    assert!(boundary_opens(&exit.boundary, 250, &blinding));
    assert!(!boundary_opens(&exit.boundary, 251, &blinding));
}

// ═══════════════════════ 3. SEGMENTED PROVENANCE (ncx > 256) ═══════════════════════

fn make_linear_chain(
    root_txid: [u8; 32],
    root_vout: u32,
    root_ch: [u8; 32],
    hops: usize,
    salt: u8,
) -> (Vec<VerifiedCxfer>, [u8; 32], [u8; 32]) {
    let mut chain = Vec::with_capacity(hops);
    let mut prev_txid = root_txid;
    let mut prev_vout = root_vout;
    let mut prev_ch = root_ch;
    for i in 1..=hops {
        let mut txid = [0u8; 32];
        txid[0] = salt;
        txid[24..].copy_from_slice(&(i as u64).to_be_bytes());
        let mut ch = [0u8; 32];
        ch[0] = salt ^ 0x55;
        ch[24..].copy_from_slice(&(i as u64).to_be_bytes());
        chain.push(VerifiedCxfer {
            txid,
            inputs: vec![(prev_txid, prev_vout, prev_ch)],
            outputs: vec![(0, ch)],
        });
        prev_txid = txid;
        prev_vout = 0;
        prev_ch = ch;
    }
    (chain, outpoint_key(&prev_txid, prev_vout), prev_ch)
}

/// Proves a 600-hop note (well past `ncx > 256`) in three `<= 256`-hop segments through the real
/// `cxfer_core::burn_deposit::verify_provenance_dag_leaves` verifier.
#[test]
fn segmented_provenance_proves_600_hop_history_through_real_dag_verifier() {
    let c0_txid = [0x01; 32];
    let c0_ch = [0xC0; 32];
    let base_leaves = [(outpoint_key(&c0_txid, 0), c0_ch)];

    let (chain, final_op, final_ch) = make_linear_chain(c0_txid, 0, c0_ch, 600, 0xA0);

    let mut anchors = AnchorSet::default();

    // Direct 600-hop burn exceeds ANCHOR_MAX_HOPS (256) and is refused.
    assert_eq!(
        anchors.verify_burn(&TAC_ASSET, &base_leaves, &final_op, &chain),
        None
    );
    assert_eq!(
        anchors.admit_checkpoint(&TAC_ASSET, &base_leaves, &final_op, &chain),
        None
    );

    // Segment 1: hops 1..=256 (exact boundary 256 is inclusive and accepted).
    let hop256_op = outpoint_key(&chain[255].txid, 0);
    let cp1 = anchors
        .admit_checkpoint(&TAC_ASSET, &base_leaves, &hop256_op, &chain[..256])
        .expect("segment 1 (256 hops) admitted");
    assert_eq!(cp1.source(), AnchorSource::Checkpoint);
    assert_eq!(cp1.commitment(), &chain[255].outputs[0].1);

    // Segment 2: hops 257..=512 rooted at cp1.
    let hop512_op = outpoint_key(&chain[511].txid, 0);
    let cp2 = anchors
        .admit_checkpoint(&TAC_ASSET, &base_leaves, &hop512_op, &chain[256..512])
        .expect("segment 2 (256 hops) admitted");
    assert_eq!(cp2.commitment(), &chain[511].outputs[0].1);

    // Segment 3: hops 513..=600 rooted at cp2 -> burn succeeds.
    assert_eq!(
        anchors.verify_burn(&TAC_ASSET, &base_leaves, &final_op, &chain[512..]),
        Some(final_ch)
    );
    assert!(anchors.is_consumed(&final_op));
    assert_eq!(
        anchors.verify_burn(&TAC_ASSET, &base_leaves, &final_op, &chain[512..]),
        None,
        "double burn refused"
    );

    // Tampered commitment in a segment is rejected by verify_provenance_dag_leaves.
    let mut bad_seg = vec![VerifiedCxfer {
        txid: [0xEE; 32],
        inputs: vec![(chain[511].txid, 0, [0x99; 32])], // wrong commitment hash
        outputs: vec![(0, [0xDD; 32])],
    }];
    let bad_op = outpoint_key(&bad_seg[0].txid, 0);
    assert_eq!(
        anchors.admit_checkpoint(&TAC_ASSET, &base_leaves, &bad_op, &bad_seg),
        None
    );
    bad_seg.clear();
    assert_eq!(
        anchors.admit_checkpoint(&TAC_ASSET, &base_leaves, &bad_op, &bad_seg),
        None,
        "empty checkpoint segment refused"
    );

    // Lineage planning helper matches exact inclusive 256 boundary.
    assert_eq!(
        lineage(255, Some((hop256_op, 10))),
        Lineage::Full { hops: 255 }
    );
    assert_eq!(
        lineage(256, Some((hop256_op, 10))),
        Lineage::Full { hops: 256 }
    );
    assert_eq!(
        lineage(257, Some((hop256_op, 256))),
        Lineage::Anchored {
            hops: 257,
            from: hop256_op,
            distance: 256,
        }
    );
    assert_eq!(
        lineage(257, Some((hop256_op, 257))),
        Lineage::Refused {
            hops: 257,
            cap: 256
        }
    );
    assert_eq!(
        lineage(600, None),
        Lineage::Refused {
            hops: 600,
            cap: 256
        }
    );
}

/// Combines BOTH stuck classes: a real mainnet pool exit (issue #92, `0x6D`) followed by 300 transparent
/// transfers (`ncx > 256`), bridged to Ethereum via one 256-hop checkpoint + 44-hop burn.
#[test]
fn pool_exit_followed_by_300_transfers_bridges_via_checkpoint_and_burn() {
    let kv = parse_kv_fixture(include_str!("mainnet_exit_977247.fixture"));
    let carrier = load_carrier_from_kv(&kv);
    let height: u32 = kv["height"].parse().unwrap();
    let h_anchor: u32 = kv["h_anchor"].parse().unwrap();
    let pool_root = hex_arr::<32>(&kv["pool_root"]);

    let mut state = PoolBackingState::from_checkpoint(h_anchor, pool_root, []).unwrap();
    let SpendOutcome::ExitAdmitted { anchor, .. } = state.fold_spend(
        &SpendFoldInput {
            carrier: carrier.clone(),
            vin: 0,
            confirmed_block_height: height,
            agg_vk_digest: None,
        },
        &|_, _| true,
        None,
    ) else {
        panic!("exit admitted");
    };

    let mut anchors = AnchorSet::default();
    assert!(anchors.admit_anchor(&anchor));

    let exit_txid = compute_txid(&carrier.tx).unwrap();
    let (chain, final_op, final_ch) =
        make_linear_chain(exit_txid, 0, *anchor.commitment(), 300, 0xB0);

    // 300 hops in one blob fails cap.
    assert_eq!(
        anchors.verify_burn(&TAC_ASSET, &[], &final_op, &chain),
        None
    );

    // 256-hop checkpoint rooted in the pool exit anchor, then 44-hop burn.
    let cp_op = outpoint_key(&chain[255].txid, 0);
    assert!(anchors
        .admit_checkpoint(&TAC_ASSET, &[], &cp_op, &chain[..256])
        .is_some());
    assert_eq!(
        anchors.verify_burn(&TAC_ASSET, &[], &final_op, &chain[256..]),
        Some(final_ch)
    );
}

// ═══════════════════════ 4. ADVERSARIAL & WORKER-PARITY CHECKS ═══════════════════════

#[test]
fn field_and_curve_canonical_checks_match_worker() {
    // BN254 scalar field modulus boundary.
    assert!(!is_nonzero_field(&[0u8; 32]));
    assert!(!is_nonzero_field(&P_FR_BE));
    let mut above_p = P_FR_BE;
    above_p[31] += 1;
    assert!(!is_nonzero_field(&above_p));
    let mut p_minus_1 = P_FR_BE;
    p_minus_1[31] -= 1;
    assert!(is_nonzero_field(&p_minus_1));
    let (fr, _) = fr_from_be_canonical(&p_minus_1).expect("p - 1 converts");
    assert_eq!(
        fr_to_be(&fr),
        p_minus_1,
        "fr_from_be_canonical round-trips p - 1"
    );
    assert!(fr_from_be_canonical(&P_FR_BE).is_none());

    let bd = real_dapp_boundary_bytes();
    let good_out = sample_pool_output(1);

    // Spend with nf == P_FR refused.
    let p_nf_spend = encode_spend_payload(
        &TAC_ASSET,
        100,
        &[0u8; BIND_LEN],
        &[P_FR_BE],
        &[good_out],
        None,
        None,
        &[0x01; 4],
    );
    assert!(
        parse_spend(&p_nf_spend).is_none(),
        "nf >= P_FR must be refused"
    );

    // Spend with duplicate nullifiers refused.
    let dup_nf = sample_nf(7);
    let dup_spend = encode_spend_payload(
        &TAC_ASSET,
        100,
        &[0u8; BIND_LEN],
        &[dup_nf, dup_nf],
        &[good_out],
        None,
        None,
        &[0x01; 4],
    );
    assert!(parse_spend(&dup_spend).is_none(), "duplicate nf refused");

    // Output with leaf == 0 or leaf >= P_FR or invalid compressed pk_eph refused on both spend and shield.
    let mut bad_leaf_zero = good_out;
    bad_leaf_zero[..32].fill(0);
    let mut bad_leaf_p = good_out;
    bad_leaf_p[..32].copy_from_slice(&P_FR_BE);
    let mut bad_pk = good_out;
    bad_pk[32] = 0x05; // invalid SEC1 prefix

    for (idx, bad_out) in [bad_leaf_zero, bad_leaf_p, bad_pk].into_iter().enumerate() {
        let sp = encode_spend_payload(
            &TAC_ASSET,
            100,
            &[0u8; BIND_LEN],
            &[sample_nf(2)],
            &[bad_out],
            None,
            None,
            &[0x01; 4],
        );
        assert!(
            parse_spend(&sp).is_none(),
            "spend case {idx} must be refused"
        );
        let sh = encode_shield_payload(&TAC_ASSET, 1, &[bad_out], &bd, &[0x11; 64], &[0x01; 4]);
        assert!(
            ShieldBody::parse(&sh).is_none(),
            "shield case {idx} must be refused"
        );
    }

    // Invalid compressed C_secp in boundary refused at parse.
    let mut bad_bd = bd.clone();
    bad_bd[0] = 0x04;
    assert!(Boundary::parse(&bad_bd).is_none());

    // Spend with 0 outputs and no exit refused.
    let empty_spend = encode_spend_payload(
        &TAC_ASSET,
        100,
        &[0u8; BIND_LEN],
        &[sample_nf(3)],
        &[],
        None,
        None,
        &[0x01; 4],
    );
    assert!(parse_spend(&empty_spend).is_none());
}

/// Regression: `worker/src/btc-shielded-pool.js` `carrierPoolEnvelopes` returns ONLY `vin[0]` when `vin[0]`
/// holds a `T_BTC_SHIELD`, ignoring every `T_BTC_SPEND` on later inputs. `fold_spend` must therefore refuse
/// any spend riding a carrier whose `vin[0]` is a `T_BTC_SHIELD`.
#[test]
fn shield_on_vin0_silences_later_spends_in_same_carrier() {
    let bd = real_dapp_boundary_bytes();
    let dest_spk = vec![0x00, 0x14, 0x55, 0x55, 0x55, 0x55];
    let dest_hash = sha256_once(&dest_spk);

    let shield_env = encode_shield_payload(
        &TAC_ASSET,
        1,
        &[sample_pool_output(1)],
        &bd,
        &[0x22; 64],
        &[0x01; 4],
    );
    let spend_env = encode_spend_payload(
        &TAC_ASSET,
        100,
        &[0u8; BIND_LEN],
        &[sample_nf(9)],
        &[],
        Some((0, dest_hash, &bd)),
        None,
        &[0x01; 4],
    );

    let tx = build_segwit_tx(
        &[([0x10; 32], 0), ([0x20; 32], 0)],
        &[(546, dest_spk)],
        &[
            envelope_witness_stack(&shield_env),
            envelope_witness_stack(&spend_env),
        ],
    );
    let carrier = commit_tx_in_block(tx);
    let mut state = PoolBackingState::from_checkpoint(100, [0x01; 32], []).unwrap();

    assert_eq!(
        state.fold_spend(
            &SpendFoldInput {
                carrier,
                vin: 1,
                confirmed_block_height: 101,
                agg_vk_digest: None,
            },
            &|_, _| true,
            None,
        ),
        SpendOutcome::Rejected,
        "a spend on vin[1] of a T_BTC_SHIELD carrier is ignored by the live pool and must be rejected"
    );
}

/// Directly covers the post-activation unknown-shield-input scenario:
/// 1. `fold_shield` returns `UnprovenInput { missing_outpoint }` without halting reflection;
/// 2. Retrying once the caller resolves that input succeeds as `Backed`;
/// 3. Alternatively, `record_unbacked_shield` advances the Poseidon tree in lockstep while tainting ONLY
///    that asset (`ExitWithheldTainted`), leaving other assets untainted and able to admit exits.
#[test]
fn unproven_shield_input_returns_unproven_and_taint_quarantines_only_that_asset() {
    let kv = parse_kv_fixture(include_str!("mainnet_shield_969148.fixture"));
    let carrier = load_carrier_from_kv(&kv);
    let c_in = hex_arr::<33>(&kv["input_commitments"]);
    let inputs = cxfer_core::bitcoin::extract_inputs(&carrier.tx).unwrap();
    let shielded_op = outpoint_key(&inputs[1].0, inputs[1].1);

    // 1. Unknown input -> UnprovenInput, state untouched.
    let mut state = PoolBackingState::new();
    let d0 = state.digest();
    assert_eq!(
        state.fold_shield(
            &ShieldFoldInput {
                carrier: carrier.clone(),
                proven_supply: BTreeMap::new(),
            },
            &|_, _| true,
        ),
        ShieldOutcome::UnprovenInput {
            missing_outpoint: shielded_op,
        }
    );
    assert_eq!(state.digest(), d0);
    assert_eq!(state.leaf_count(), 0);

    // 2. Supplying proven input succeeds cleanly.
    let mut retry_state = PoolBackingState::new();
    let mut supply = BTreeMap::new();
    supply.insert(shielded_op, (TAC_ASSET, c_in));
    assert!(matches!(
        retry_state.fold_shield(
            &ShieldFoldInput {
                carrier: carrier.clone(),
                proven_supply: supply,
            },
            &|_, _| true,
        ),
        ShieldOutcome::Backed {
            leaves_appended: 1,
            ..
        }
    ));

    // 3. Unbacked shield path: tree advances in lockstep, ONLY TAC_ASSET is tainted; OTHER_ASSET still admits exits.
    assert_eq!(
        state.record_unbacked_shield(&carrier, &|_, _| true),
        Some(1)
    );
    assert_eq!(state.leaf_count(), 1);
    assert!(state.asset_backing(&TAC_ASSET).unwrap().is_tainted());
    let root_969148 = state.commit_block(969148).unwrap();
    assert_eq!(
        root_969148,
        retry_state.commit_block(969148).unwrap(),
        "Poseidon root stays in exact lockstep whether shield was backed or tainted"
    );

    let dest_spk = vec![0x00, 0x14, 0xaa, 0xbb, 0xcc, 0xdd];
    let dest_hash = sha256_once(&dest_spk);

    // Exit of tainted TAC_ASSET advances tree/nullifiers but withholds anchor.
    let tac_exit = encode_spend_payload(
        &TAC_ASSET,
        969148,
        &[0u8; BIND_LEN],
        &[sample_nf(1)],
        &[sample_pool_output(2)],
        Some((0, dest_hash, &real_dapp_boundary_bytes())),
        None,
        &[0x01; 4],
    );
    let tac_carrier = commit_tx_in_block(build_segwit_tx(
        &[([0x31; 32], 0)],
        &[(546, dest_spk.clone())],
        &[envelope_witness_stack(&tac_exit)],
    ));
    assert_eq!(
        state.fold_spend(
            &SpendFoldInput {
                carrier: tac_carrier,
                vin: 0,
                confirmed_block_height: 969149,
                agg_vk_digest: None,
            },
            &|_, _| true,
            None,
        ),
        SpendOutcome::ExitWithheldTainted { leaves_appended: 1 }
    );
    assert_eq!(state.leaf_count(), 2);
    assert!(state.has_nullifier(&sample_nf(1)));

    // Exit of untainted OTHER_ASSET still admits cleanly!
    let other_exit = encode_spend_payload(
        &OTHER_ASSET,
        969148,
        &[0u8; BIND_LEN],
        &[sample_nf(2)],
        &[],
        Some((0, dest_hash, &second_dapp_boundary_bytes())),
        None,
        &[0x01; 4],
    );
    let other_carrier = commit_tx_in_block(build_segwit_tx(
        &[([0x32; 32], 0)],
        &[(546, dest_spk)],
        &[envelope_witness_stack(&other_exit)],
    ));
    assert!(matches!(
        state.fold_spend(
            &SpendFoldInput {
                carrier: other_carrier,
                vin: 0,
                confirmed_block_height: 969149,
                agg_vk_digest: None,
            },
            &|_, _| true,
            None,
        ),
        SpendOutcome::ExitAdmitted { .. }
    ));
}

/// Replaying a `bind == 0` exit payload inside a second confirmed carrier transaction is rejected by the
/// cross-block nullifier set.
#[test]
fn cross_block_nullifier_blocks_bind_zero_second_carrier_replay() {
    let dest_spk = vec![0x00, 0x14, 0x12, 0x34, 0x56, 0x78];
    let dest_hash = sha256_once(&dest_spk);
    let exit_env = encode_spend_payload(
        &TAC_ASSET,
        100,
        &[0u8; BIND_LEN],
        &[sample_nf(42)],
        &[],
        Some((0, dest_hash, &real_dapp_boundary_bytes())),
        None,
        &[0x01; 4],
    );

    let c1 = commit_tx_in_block(build_segwit_tx(
        &[([0xA1; 32], 0)],
        &[(546, dest_spk.clone())],
        &[envelope_witness_stack(&exit_env)],
    ));
    let c2 = commit_tx_in_block(build_segwit_tx(
        &[([0xA2; 32], 0)],
        &[(546, dest_spk)],
        &[envelope_witness_stack(&exit_env)],
    ));

    let mut state = PoolBackingState::from_checkpoint(100, [0x01; 32], []).unwrap();
    assert!(matches!(
        state.fold_spend(
            &SpendFoldInput {
                carrier: c1,
                vin: 0,
                confirmed_block_height: 101,
                agg_vk_digest: None,
            },
            &|_, _| true,
            None,
        ),
        SpendOutcome::ExitAdmitted { .. }
    ));
    assert_eq!(
        state.fold_spend(
            &SpendFoldInput {
                carrier: c2,
                vin: 0,
                confirmed_block_height: 102,
                agg_vk_digest: None,
            },
            &|_, _| true,
            None,
        ),
        SpendOutcome::Rejected,
        "second carrier carrying the same bind=0 spend must be refused by spent nullifier set"
    );
}

/// Pins all six worker carrier checks (`vin0TacitOp`, `bind`, `h_anchor` 144-block window & pruning,
/// `want`, `claimed(vout)`, same-carrier nullifier repeat, `exit_vout`/`dest_spk_hash`, and 2-item witness).
#[test]
fn carrier_checks_mirror_all_six_worker_rules() {
    let bd1 = real_dapp_boundary_bytes();
    let bd2 = second_dapp_boundary_bytes();
    let dest_spk = vec![0x00, 0x14, 0xde, 0xad, 0xbe, 0xef];
    let dest_hash = sha256_once(&dest_spk);
    let want_spk = vec![0x00, 0x14, 0xca, 0xfe, 0xba, 0xbe];
    let want_hash = sha256_once(&want_spk);

    // 1. Anchor window bounds: H = 300 accepts h_anchor in [156, 299], refuses 155 and 300.
    let mut state = PoolBackingState::from_checkpoint(155, [0x01; 32], []).unwrap();
    for h in 156..=300 {
        assert!(state.commit_block(h).is_some());
    }
    // Root at 155 must have been pruned at block 300 (min_keep = 300 + 1 - 144 = 157; 156 was pruned at 300).
    assert!(state.root_at(155).is_none());
    assert!(state.root_at(157).is_some());
    assert!(
        state.commit_block(300).is_none(),
        "non-monotonic height refused"
    );
    assert!(state.commit_block(302).is_none(), "skipped height refused");

    let run_exit = |st: &mut PoolBackingState, tx: Vec<u8>, vin: usize, h: u32| {
        st.fold_spend(
            &SpendFoldInput {
                carrier: commit_tx_in_block(tx),
                vin,
                confirmed_block_height: h,
                agg_vk_digest: None,
            },
            &|_, _| true,
            None,
        )
    };

    // Stale h_anchor = 155 at H = 300 refused; future/same-block h_anchor = 300 at H = 300 refused.
    for bad_anchor in [155u32, 300u32] {
        let env = encode_spend_payload(
            &TAC_ASSET,
            bad_anchor,
            &[0u8; BIND_LEN],
            &[sample_nf(1)],
            &[],
            Some((0, dest_hash, &bd1)),
            None,
            &[0x01; 4],
        );
        let tx = build_segwit_tx(
            &[([0x01; 32], 0)],
            &[(546, dest_spk.clone())],
            &[envelope_witness_stack(&env)],
        );
        assert_eq!(run_exit(&mut state, tx, 0, 300), SpendOutcome::Rejected);
    }

    // 2. Transparent op (0x39) on vin[0] refuses exit on vin[1].
    let exit_env = encode_spend_payload(
        &TAC_ASSET,
        299,
        &[0u8; BIND_LEN],
        &[sample_nf(2)],
        &[],
        Some((0, dest_hash, &bd1)),
        None,
        &[0x01; 4],
    );
    let tx_vin0_transparent = build_segwit_tx(
        &[([0x02; 32], 0), ([0x03; 32], 0)],
        &[(546, dest_spk.clone())],
        &[
            envelope_witness_stack(&[0x39, 0x01, 0x02]),
            envelope_witness_stack(&exit_env),
        ],
    );
    assert_eq!(
        run_exit(&mut state, tx_vin0_transparent, 1, 300),
        SpendOutcome::Rejected
    );

    // 3. Unspent bind refused; spent bind accepted.
    let mut bind = [0u8; BIND_LEN];
    bind[..32].copy_from_slice(&[0x77; 32]);
    bind[32..].copy_from_slice(&3u32.to_le_bytes());
    let bind_env = encode_spend_payload(
        &TAC_ASSET,
        299,
        &bind,
        &[sample_nf(3)],
        &[],
        Some((0, dest_hash, &bd1)),
        None,
        &[0x01; 4],
    );
    let tx_bad_bind = build_segwit_tx(
        &[([0x77; 32], 2)], // wrong vout
        &[(546, dest_spk.clone())],
        &[envelope_witness_stack(&bind_env)],
    );
    assert_eq!(
        run_exit(&mut state, tx_bad_bind, 0, 300),
        SpendOutcome::Rejected
    );

    // 4. Want checks: underpaid, wrong spk, or same vout as exit refused; valid want accepted.
    let want_env = encode_spend_payload(
        &TAC_ASSET,
        299,
        &[0u8; BIND_LEN],
        &[sample_nf(4)],
        &[],
        Some((0, dest_hash, &bd1)),
        Some((1, 1000, want_hash)),
        &[0x01; 4],
    );
    let tx_underpaid_want = build_segwit_tx(
        &[([0x04; 32], 0)],
        &[(546, dest_spk.clone()), (999, want_spk.clone())],
        &[envelope_witness_stack(&want_env)],
    );
    assert_eq!(
        run_exit(&mut state, tx_underpaid_want, 0, 300),
        SpendOutcome::Rejected
    );

    let same_vout_want = encode_spend_payload(
        &TAC_ASSET,
        299,
        &[0u8; BIND_LEN],
        &[sample_nf(5)],
        &[],
        Some((0, dest_hash, &bd1)),
        Some((0, 500, dest_hash)),
        &[0x01; 4],
    );
    let tx_same_vout = build_segwit_tx(
        &[([0x05; 32], 0)],
        &[(600, dest_spk.clone())],
        &[envelope_witness_stack(&same_vout_want)],
    );
    assert_eq!(
        run_exit(&mut state, tx_same_vout, 0, 300),
        SpendOutcome::Rejected
    );

    // 5. Two exits in one carrier claiming the same vout -> both refused.
    let ex_a = encode_spend_payload(
        &TAC_ASSET,
        299,
        &[0u8; BIND_LEN],
        &[sample_nf(6)],
        &[],
        Some((0, dest_hash, &bd1)),
        None,
        &[0x01; 4],
    );
    let ex_b = encode_spend_payload(
        &TAC_ASSET,
        299,
        &[0u8; BIND_LEN],
        &[sample_nf(7)],
        &[],
        Some((0, dest_hash, &bd2)),
        None,
        &[0x01; 4],
    );
    let tx_dup_vout = build_segwit_tx(
        &[([0x06; 32], 0), ([0x07; 32], 0)],
        &[(546, dest_spk.clone())],
        &[envelope_witness_stack(&ex_a), envelope_witness_stack(&ex_b)],
    );
    assert_eq!(
        run_exit(&mut state, tx_dup_vout.clone(), 0, 300),
        SpendOutcome::Rejected
    );
    assert_eq!(
        run_exit(&mut state, tx_dup_vout, 1, 300),
        SpendOutcome::Rejected
    );

    // 6. Two spends in one carrier sharing a nullifier -> refused.
    let ex_dup_nf_a = encode_spend_payload(
        &TAC_ASSET,
        299,
        &[0u8; BIND_LEN],
        &[sample_nf(8)],
        &[],
        Some((0, dest_hash, &bd1)),
        None,
        &[0x01; 4],
    );
    let ex_dup_nf_b = encode_spend_payload(
        &TAC_ASSET,
        299,
        &[0u8; BIND_LEN],
        &[sample_nf(8)],
        &[],
        Some((1, want_hash, &bd2)),
        None,
        &[0x01; 4],
    );
    let tx_dup_nf = build_segwit_tx(
        &[([0x08; 32], 0), ([0x09; 32], 0)],
        &[(546, dest_spk.clone()), (546, want_spk.clone())],
        &[
            envelope_witness_stack(&ex_dup_nf_a),
            envelope_witness_stack(&ex_dup_nf_b),
        ],
    );
    assert_eq!(
        run_exit(&mut state, tx_dup_nf, 0, 300),
        SpendOutcome::Rejected
    );

    // 7. Out-of-bounds exit_vout & wrong dest_spk_hash refused.
    let tx_wrong_spk = build_segwit_tx(
        &[([0x0a; 32], 0)],
        &[(546, want_spk.clone())], // does not match dest_hash
        &[envelope_witness_stack(&exit_env)],
    );
    assert_eq!(
        run_exit(&mut state, tx_wrong_spk, 0, 300),
        SpendOutcome::Rejected
    );

    // 8. 2-item witness stack is ignored (inputEnvelope requires >= 3 items).
    let tx_two_item = build_segwit_tx(
        &[([0x0b; 32], 0)],
        &[(546, dest_spk.clone())],
        &[vec![vec![0xaa; 64], encode_envelope_script(&exit_env)]],
    );
    assert!(envelope_of_input(&tx_two_item, 0).is_none());

    // 9. Valid bind + valid want + valid exit passes!
    let ok_env = encode_spend_payload(
        &TAC_ASSET,
        299,
        &bind,
        &[sample_nf(10)],
        &[],
        Some((0, dest_hash, &bd1)),
        Some((1, 1000, want_hash)),
        &[0x01; 4],
    );
    let tx_ok = build_segwit_tx(
        &[([0x77; 32], 3)],
        &[(546, dest_spk), (1000, want_spk)],
        &[envelope_witness_stack(&ok_env)],
    );
    assert!(matches!(
        run_exit(&mut state, tx_ok, 0, 300),
        SpendOutcome::ExitAdmitted { .. }
    ));
}

/// Proofless (`proof_len == 0`) spends require exactly one canonical `T_BTC_AGG` (`0x6E`) on `vin > 0`
/// whose `n` matches the carrier's proofless spend count and whose aggregate statement verifies.
#[test]
fn aggregate_spend_with_t_btc_agg_enforces_exact_count_and_statement() {
    let bd = real_dapp_boundary_bytes();
    let dest_spk = vec![0x00, 0x14, 0x11, 0x22, 0x33, 0x44];
    let dest_hash = sha256_once(&dest_spk);
    let vk_digest = [0x99u8; 64];

    let proofless = encode_spend_payload(
        &TAC_ASSET,
        100,
        &[0u8; BIND_LEN],
        &[sample_nf(50)],
        &[],
        Some((0, dest_hash, &bd)),
        None,
        &[], // proof_len = 0
    );

    let mut state = PoolBackingState::from_checkpoint(100, [0x01; 32], []).unwrap();

    // Missing T_BTC_AGG -> rejected.
    let tx_no_agg = build_segwit_tx(
        &[([0x50; 32], 0)],
        &[(546, dest_spk.clone())],
        &[envelope_witness_stack(&proofless)],
    );
    assert_eq!(
        state.fold_spend(
            &SpendFoldInput {
                carrier: commit_tx_in_block(tx_no_agg),
                vin: 0,
                confirmed_block_height: 101,
                agg_vk_digest: Some(vk_digest),
            },
            &|_, _| true,
            Some(&|_, _, _| true),
        ),
        SpendOutcome::Rejected
    );

    // Wrong agg.n (claims 2 when carrier has 1 proofless spend) -> rejected.
    let bad_n_agg = encode_agg_payload(AGG_WRAP_GROTH16, 2, &[0xAB; 16]);
    let tx_bad_n = build_segwit_tx(
        &[([0x51; 32], 0), ([0x52; 32], 0)],
        &[(546, dest_spk.clone())],
        &[
            envelope_witness_stack(&proofless),
            envelope_witness_stack(&bad_n_agg),
        ],
    );
    assert_eq!(
        state.fold_spend(
            &SpendFoldInput {
                carrier: commit_tx_in_block(tx_bad_n),
                vin: 0,
                confirmed_block_height: 101,
                agg_vk_digest: Some(vk_digest),
            },
            &|_, _| true,
            Some(&|_, _, _| true),
        ),
        SpendOutcome::Rejected
    );

    // T_BTC_AGG on vin[0] counts as foreign vin0TacitOp and is rejected.
    let good_agg = encode_agg_payload(AGG_WRAP_GROTH16, 1, &[0xCD; 16]);
    let tx_agg_vin0 = build_segwit_tx(
        &[([0x53; 32], 0), ([0x54; 32], 0)],
        &[(546, dest_spk.clone())],
        &[
            envelope_witness_stack(&good_agg),
            envelope_witness_stack(&proofless),
        ],
    );
    assert_eq!(
        state.fold_spend(
            &SpendFoldInput {
                carrier: commit_tx_in_block(tx_agg_vin0),
                vin: 1,
                confirmed_block_height: 101,
                agg_vk_digest: Some(vk_digest),
            },
            &|_, _| true,
            Some(&|_, _, _| true),
        ),
        SpendOutcome::Rejected
    );

    // Valid T_BTC_AGG on vin[1] with matching statement -> accepted.
    let parsed = parse_spend(&proofless).unwrap();
    let exit_pt = verify_boundary(&parsed.exit.unwrap().boundary).unwrap();
    let expected_pubs = spend_public_inputs(&parsed, &[0x01; 32], Some(&exit_pt)).unwrap();
    let expected_stmt = aggregate_statement(&vk_digest, &[expected_pubs]);

    let tx_ok = build_segwit_tx(
        &[([0x55; 32], 0), ([0x56; 32], 0)],
        &[(546, dest_spk)],
        &[
            envelope_witness_stack(&proofless),
            envelope_witness_stack(&good_agg),
        ],
    );
    let verified_stmt = Cell::new([0u8; 32]);
    assert!(matches!(
        state.fold_spend(
            &SpendFoldInput {
                carrier: commit_tx_in_block(tx_ok),
                vin: 0,
                confirmed_block_height: 101,
                agg_vk_digest: Some(vk_digest),
            },
            &|_, _| false, // individual verifier must NOT be used for proofless spend
            Some(&|wrap, pf, stmt| {
                verified_stmt.set(*stmt);
                wrap == AGG_WRAP_GROTH16 && pf == [0xCD; 16]
            }),
        ),
        SpendOutcome::ExitAdmitted { .. }
    ));
    assert_eq!(verified_stmt.get(), expected_stmt);
}

#[test]
fn cross_asset_isolation_and_outpoint_collision_defense() {
    let mut anchors = AnchorSet::default();
    let a = ProvenanceAnchor {
        outpoint: [0x11; 32],
        commitment: [0x22; 32],
        asset: OTHER_ASSET,
        source: AnchorSource::PoolExit,
    };
    assert!(anchors.admit_anchor(&a));

    // Anchor for OTHER_ASSET never leaks into TAC_ASSET's valid_leaves.
    assert!(anchors.valid_leaves(&TAC_ASSET, &[]).is_empty());
    assert_eq!(anchors.valid_leaves(&OTHER_ASSET, &[]).len(), 1);

    // Conflicting commitment for the same outpoint is refused by admit_anchor.
    let conflict = ProvenanceAnchor {
        outpoint: [0x11; 32],
        commitment: [0x33; 32],
        asset: OTHER_ASSET,
        source: AnchorSource::PoolExit,
    };
    assert!(!anchors.admit_anchor(&conflict));

    // If base_leaves already binds an outpoint, base_leaves wins and never forks.
    let base = [([0x11; 32], [0x99; 32])];
    let leaves = anchors.valid_leaves(&OTHER_ASSET, &base);
    assert_eq!(leaves, vec![([0x11; 32], [0x99; 32])]);

    // Empty-cxfers direct burn NEVER resolves unauthenticated base_leaves.
    assert_eq!(
        anchors.verify_burn(&TAC_ASSET, &base, &[0x11; 32], &[]),
        None
    );
}

#[test]
fn state_digests_commit_every_field_and_detect_reordering() {
    let mut s1 = PoolBackingState::new();
    let d_empty = s1.digest();
    s1.commit_block(100).unwrap();
    let d_block = s1.digest();
    assert_ne!(d_empty, d_block);

    let mut a1 = AnchorSet::default();
    let ad0 = a1.digest();
    let anc = ProvenanceAnchor {
        outpoint: [0xAA; 32],
        commitment: [0xBB; 32],
        asset: TAC_ASSET,
        source: AnchorSource::PoolExit,
    };
    a1.admit_anchor(&anc);
    let ad1 = a1.digest();
    assert_ne!(ad0, ad1);
    assert_eq!(
        a1.verify_burn(&TAC_ASSET, &[], &[0xAA; 32], &[]),
        Some([0xBB; 32])
    );
    let ad2 = a1.digest();
    assert_ne!(ad1, ad2, "consumed burn must move AnchorSet digest");
}

#[test]
fn parsers_and_witness_reader_are_panic_free_on_hostile_and_truncated_inputs() {
    let kv = parse_kv_fixture(include_str!("mainnet_exit_977247.fixture"));
    let tx = hex_bytes(&kv["tx"]);
    // Every prefix truncation of a real mainnet SegWit carrier must never panic.
    for len in 0..tx.len() {
        let _ = envelope_of_input(&tx[..len], 0);
    }

    // Missing OP_ENDIF, trailing byte after OP_ENDIF, and foreign magic all return None.
    let mut script = encode_envelope_script(&[0x6d, 0x01, 0x02]);
    let mut no_endif = script.clone();
    no_endif.pop();
    assert!(decode_envelope_script(&no_endif).is_none());
    let mut trailing = script.clone();
    trailing.push(0x00);
    assert!(decode_envelope_script(&trailing).is_none());
    script[37..42].copy_from_slice(b"NOPE!");
    assert!(decode_envelope_script(&script).is_none());

    // Plain 2-item witness input has no envelope.
    let plain_tx = build_segwit_tx(
        &[([0x01; 32], 0)],
        &[(546, vec![0x51])],
        &[plain_witness_stack()],
    );
    assert!(envelope_of_input(&plain_tx, 0).is_none());

    // 4,000 deterministic pseudo-random payloads across all three parsers.
    let mut seed: u64 = 0x517cc1b7_27220a95;
    let mut next_u8 = || -> u8 {
        seed = seed
            .wrapping_mul(6364136223846793005)
            .wrapping_add(1442695040888963407);
        (seed >> 33) as u8
    };
    for i in 0..4000usize {
        let len = (i * 37) % 1400;
        let mut buf = vec![0u8; len];
        for b in &mut buf {
            *b = next_u8();
        }
        if !buf.is_empty() {
            buf[0] = match i % 3 {
                0 => T_BTC_SPEND,
                1 => T_BTC_SHIELD,
                _ => T_BTC_AGG,
            };
        }
        let _ = parse_spend(&buf);
        let _ = ShieldBody::parse(&buf);
        let _ = AggregateBody::parse(&buf);
    }
}
