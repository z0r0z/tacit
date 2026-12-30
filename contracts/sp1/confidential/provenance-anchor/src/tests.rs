use super::*;
use cxfer_core::bitcoin::{compute_txid, sha256_once};
use cxfer_core::commitment_hash;
use std::cell::Cell;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::OnceLock;

const TAC_ASSET: [u8; 32] = [
    0xf0, 0xbb, 0xe8, 0x68, 0xaf, 0x10, 0xc6, 0xc6, 0x76, 0x52, 0xa9, 0x97, 0x09, 0xbf, 0x32, 0x04,
    0x8d, 0x1a, 0xa7, 0x19, 0x4e, 0xfe, 0x3e, 0x9a, 0x1e, 0xf1, 0xbd, 0xe4, 0x3f, 0x94, 0x76, 0x2b,
];
const OTHER_ASSET: [u8; 32] = [0xBB; 32];

/// Pinned BLAKE2b-512 of `dapp/btc-pool/vk.bin` from `dapp/btc-pool/pin.json`.
const PINNED_HALO2_VK_HASH: &str = "bd1d3ebbdbf29520274c3bf3ffa5b3b34b5c629e49e06ce2c72935f41ddb1d9a0b70ebcea43829bf751b6f159f0952f8f9cebf3716bdfe80909e31ce2fd05b0f";

// ───────────────────────────── real pinned Halo2 verifier (dapp/btc-pool/) ─────────────────────────────

struct PinnedHalo2 {
    params: btc_pool_halo2::Params,
    vk: btc_pool_halo2::Vk,
}

fn pinned_halo2() -> &'static PinnedHalo2 {
    static VERIFIER: OnceLock<PinnedHalo2> = OnceLock::new();
    VERIFIER.get_or_init(|| {
        let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../../..")
            .join("dapp/btc-pool");
        let params_bytes =
            std::fs::read(root.join("params-k13.bin")).expect("read dapp/btc-pool/params-k13.bin");
        let vk_bytes = std::fs::read(root.join("vk.bin")).expect("read dapp/btc-pool/vk.bin");
        let params = btc_pool_halo2::srs::read_params(&params_bytes).expect("parse params-k13.bin");
        let vk = btc_pool_halo2::vk_from_bytes(&vk_bytes).expect("parse vk.bin");
        assert_eq!(
            btc_pool_halo2::vk_digest(&vk),
            PINNED_HALO2_VK_HASH,
            "dapp/btc-pool/vk.bin digest must match pin.json"
        );
        PinnedHalo2 { params, vk }
    })
}

/// Convert a 32-byte big-endian unsigned integer to canonical decimal string (no external crates).
fn be32_to_dec(bytes: &[u8; 32]) -> String {
    let mut digits = vec![0u8];
    for &byte in bytes {
        let mut carry = byte as u32;
        for d in &mut digits {
            let val = (*d as u32) * 256 + carry;
            *d = (val % 10) as u8;
            carry = val / 10;
        }
        while carry > 0 {
            digits.push((carry % 10) as u8);
            carry /= 10;
        }
    }
    digits
        .into_iter()
        .rev()
        .map(|d| (b'0' + d) as char)
        .collect()
}

fn verify_halo2_mainnet(proof: &[u8], publics: &SpendPublicInputs) -> bool {
    let h = pinned_halo2();
    let dec: Vec<String> = publics.iter().map(be32_to_dec).collect();
    let Ok(fr_publics) = btc_pool_halo2::publics_from_dec(&dec) else {
        return false;
    };
    btc_pool_halo2::verify(&h.params, &h.vk, &fr_publics, proof)
}

// ───────────────────────────── hex & fixture helpers ─────────────────────────────

fn dsha256(b: &[u8]) -> [u8; 32] {
    sha256_once(&sha256_once(b))
}

fn hex_bytes(s: &str) -> Vec<u8> {
    let s = s.trim().strip_prefix("0x").unwrap_or(s.trim());
    assert_eq!(s.len() % 2, 0);
    (0..s.len() / 2)
        .map(|i| u8::from_str_radix(&s[i * 2..i * 2 + 2], 16).expect("hex"))
        .collect()
}

fn hex_arr<const N: usize>(s: &str) -> [u8; N] {
    let v = hex_bytes(s);
    assert_eq!(v.len(), N);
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
        let (k, v) = line.split_once('=').expect("key=value");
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
        merkle_index: kv["merkle_index"].parse().unwrap(),
        merkle_siblings: list32("merkle_siblings"),
        confirmed_block_root: hex_arr::<32>(&kv["confirmed_block_root"]),
        wtxid_siblings: list32("wtxid_siblings"),
        coinbase: hex_bytes(&kv["coinbase"]),
        coinbase_txid_siblings: list32("coinbase_txid_siblings"),
    }
}

fn load_frontier_filled(kv: &HashMap<String, String>) -> [[u8; 32]; TREE_DEPTH] {
    let parts: Vec<[u8; 32]> = kv["frontier_filled"]
        .split(',')
        .map(hex_arr::<32>)
        .collect();
    assert_eq!(parts.len(), TREE_DEPTH);
    parts.try_into().unwrap()
}

fn real_dapp_boundary_bytes() -> Vec<u8> {
    const C_SECP: &str = "037f4f02c895d266927f80ef72955fec7e97a4c72e7a9a466605a846d16730871b";
    const C_BJJ: &str = "483769acfbab8344cca7721c4750dbf3ab2b8d30d366f1c00aab0dfb705c7b9a";
    const SIGMA: &str = "03342073ede9da9d686e7490617fade3ceae52d656be53418c18f1544bafb17a55766c0eb02b3855b0fe661431e221b4a92591ae3cd9ec8ccc7de3c95cfb26faae2d2d0c2e4b3609fe76ef9da27a02969820f8e97dbd9e964b2ca727a26533174e0df108a7f027d0f0809a2ab56387ad770b4a142e2baa692cfba12cfd2a4451d403c2524a4e62528e03e9050050f1b54809900e923d016f259744ad25f47c8520ca75f6eb639fc4fb";
    const BPP: &str = "029fcaa4c6b7f88ea22ed45c87c42eb04ec99a6f81ade9c592274d7ea7472acbbf033af0d70dab7b9f5bb9113f1ed491db9b0386a705d556a481197c4433721fa986037053444b0e48afcd4587b20bcd4d74ad262ec4be82dab7430da674a51ed7a0f0415283b10f81fc7eafff7972c3670fbfe9a0cf372d11135ab832c1917c104cb9d4d27b3614e943fac5077de0e096ed712a2fb8d86e273a2769b7e811a3447852784bca6a0f6579151677cefb62c6be184b7661f79e54a034b6a8cb45b870c44d022eb4af8dca078adbbf3f19ef040c90a6b50197315b5440841febea3f8872a207027e86b43c17436f61aa685825b943f1c1537d4e6a0e3ef3d04d76e59b8eabdd750277c6505f1834367a9a227f645ccd5db53bbc5aa9efb524012c52234d5aac1e27036bcc3d4134cedea9ce581ca2b1358f37c915d8a4ec12fde8ef1b6fa5e7f29ec90338b83a49ce18c0f14df8124baeff507afaace42363af900d86834cb51e62f77b02343279d9142478f458e3249923d43c4a03822b276594b96d5957288d9bfc00c4020db69290200f75afc9206c46faed1e57c17cc79d03dcad46d257386eb2a38edd0398435b3dde2fc14bdfcafa76560701cb2a3157df9e503bfec0165961539c49bf03ab5fba9c22c27b4b1c35de796d64dec8c945b7a5e87dc89ba9ca3f2f91aaa55703a2e758e95317d06fcf853308465e5f398de2e72f4d5a0d82495015df829862d103a66e6834962db03f0231ccd27a9ebff420205fe6be233312b51bf5004f9af464035786e013776dac0b0d5bcc9d072b88ed91b5b1246c0c5b30f105effea7acf03c";
    let mut out = hex_bytes(C_SECP);
    out.extend_from_slice(&hex_bytes(C_BJJ));
    out.extend_from_slice(&hex_bytes(SIGMA));
    out.extend_from_slice(&hex_bytes(BPP));
    out
}

fn second_dapp_boundary_bytes() -> Vec<u8> {
    let env = hex_bytes(include_str!("real_prover_envelope.hex"));
    let ex = parse_spend(&env).unwrap().exit.unwrap();
    let mut out = Vec::with_capacity(BOUNDARY_LEN);
    out.extend_from_slice(&ex.boundary.c_secp);
    out.extend_from_slice(&ex.boundary.c_bjj);
    out.extend_from_slice(ex.boundary.proof);
    out
}

fn sample_pool_output(tag: u8) -> [u8; POOL_OUTPUT_LEN] {
    let mut out = [0u8; POOL_OUTPUT_LEN];
    out[31] = tag.max(1);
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

// ───────────────────────────── synthetic carrier builders ─────────────────────────────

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
    s.extend_from_slice(&[0x42; 32]);
    s.push(0xac);
    s.push(0x00);
    s.push(0x63);
    push_script_data(&mut s, b"TACIT");
    push_script_data(&mut s, &[0x01]);
    for chunk in payload.chunks(520) {
        push_script_data(&mut s, chunk);
    }
    s.push(0x68);
    s
}

fn build_segwit_tx(
    inputs: &[([u8; 32], u32)],
    outputs: &[(u64, Vec<u8>)],
    witnesses: &[Vec<Vec<u8>>],
) -> Vec<u8> {
    assert_eq!(inputs.len(), witnesses.len());
    let mut tx = Vec::new();
    tx.extend_from_slice(&2u32.to_le_bytes());
    tx.push(0x00);
    tx.push(0x01);
    push_varint(&mut tx, inputs.len());
    for (prev_txid, prev_vout) in inputs {
        tx.extend_from_slice(prev_txid);
        tx.extend_from_slice(&prev_vout.to_le_bytes());
        tx.push(0x00);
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
    tx.extend_from_slice(&0u32.to_le_bytes());
    tx
}

fn env_stack(payload: &[u8]) -> Vec<Vec<u8>> {
    vec![
        vec![0xaa; 64],
        encode_envelope_script(payload),
        vec![0xc0; 33],
    ]
}

fn commit_tx_in_block(tx: Vec<u8>) -> CarrierProof {
    let txid = compute_txid(&tx).unwrap();
    let wtxid = dsha256(&tx);
    let mut wpair = [0u8; 64];
    wpair[32..].copy_from_slice(&wtxid);
    let wroot = dsha256(&wpair);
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
    coinbase.push(0x01);
    coinbase.extend_from_slice(&[0u8; 32]);
    coinbase.extend_from_slice(&0xffff_ffffu32.to_le_bytes());
    coinbase.push(0x04);
    coinbase.extend_from_slice(&[0x03, 0x01, 0x02, 0x03]);
    coinbase.extend_from_slice(&0xffff_ffffu32.to_le_bytes());
    coinbase.push(0x01);
    coinbase.extend_from_slice(&0u64.to_le_bytes());
    push_varint(&mut coinbase, cb_spk.len());
    coinbase.extend_from_slice(&cb_spk);
    coinbase.push(0x01);
    coinbase.push(0x20);
    coinbase.extend_from_slice(&[0u8; 32]);
    coinbase.extend_from_slice(&0u32.to_le_bytes());

    let cb_txid = compute_txid(&coinbase).unwrap();
    let mut tpair = [0u8; 64];
    tpair[..32].copy_from_slice(&cb_txid);
    tpair[32..].copy_from_slice(&txid);

    CarrierProof {
        tx,
        merkle_index: 1,
        merkle_siblings: vec![cb_txid],
        confirmed_block_root: dsha256(&tpair),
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

fn fold_input_for(carrier: CarrierProof, height: u32) -> CarrierFoldInput {
    CarrierFoldInput {
        carrier,
        confirmed_block_height: height,
        proven_supply: BTreeMap::new(),
        consumed_outpoints: BTreeSet::new(),
        agg_vk_digest: None,
    }
}

fn checkpoint_empty(height: u32) -> PoolBackingState {
    let f = PoseidonFrontier::new();
    let (len, filled) = f.frontier();
    PoolBackingState::from_checkpoint(height, len, filled, f.root(), []).unwrap()
}

// ═══════════════ 1. REAL MAINNET GENESIS REPLAY + REAL PINNED HALO2-KZG ═══════════════

/// Replays real Bitcoin mainnet from pool genesis (block 969148 -> 969161 -> 969170) with ZERO
/// trusted checkpoints and real pinned Halo2-KZG verification (`dapp/btc-pool/vk.bin` + `params-k13.bin`):
/// - Block 969148: genesis `T_BTC_SHIELD` (`2556426c...`) -> BIP141 + BIP-340 kernel + boundary + Halo2 -> exact mainnet root
/// - Block 969161: first internal `T_BTC_SPEND` (`1c6e2089...`, `h_anchor = 969150`) -> BIP141 + Halo2 -> exact mainnet root
/// - Block 969170: first mainnet `T_BTC_SPEND` exit (`f0bc0643...`, `h_anchor = 969166`) -> BIP141 + boundary + Halo2 -> exact mainnet root & `ProvenanceAnchor`
/// - Verifies `PoseidonFrontier` checkpoint resumption at 969161 produces the exact same root & anchor at 969170
/// - Verifies 1-bit corruption of a real mainnet Halo2 proof, wrong `C_in`, `bound: true`, consumed shield input, and BIP141 witness flip all fail.
#[test]
fn mainnet_genesis_replay_969148_to_969170_verifies_real_halo2_and_exact_roots() {
    let kv_shield = parse_kv_fixture(include_str!("mainnet_shield_969148.fixture"));
    let kv_spend = parse_kv_fixture(include_str!("mainnet_spend_969161.fixture"));
    let kv_exit = parse_kv_fixture(include_str!("mainnet_exit_969170.fixture"));

    let shield_carrier = load_carrier_from_kv(&kv_shield);
    let spend_carrier = load_carrier_from_kv(&kv_spend);
    let exit_carrier = load_carrier_from_kv(&kv_exit);

    let c_in = hex_arr::<33>(&kv_shield["input_commitments"]);
    let shield_inputs = cxfer_core::bitcoin::extract_inputs(&shield_carrier.tx).unwrap();
    let shielded_op = outpoint_key(&shield_inputs[1].0, shield_inputs[1].1);

    let mut proven_supply = BTreeMap::new();
    proven_supply.insert(
        shielded_op,
        ProvenSupplyNote {
            asset: TAC_ASSET,
            commitment: c_in,
            bound: false,
        },
    );

    let mut state = PoolBackingState::new();
    let d0 = state.digest();

    // 1. Block 969148: genesis T_BTC_SHIELD verified by real pinned Halo2-KZG + BIP-340 + BP+/sigma.
    let shield_in = CarrierFoldInput {
        carrier: shield_carrier.clone(),
        confirmed_block_height: 969148,
        proven_supply: proven_supply.clone(),
        consumed_outpoints: BTreeSet::new(),
        agg_vk_digest: None,
    };
    let out_shield = state
        .fold_carrier(&shield_in, &verify_halo2_mainnet, None)
        .expect("969148 carrier authenticates");
    assert!(matches!(
        out_shield.as_slice(),
        [EnvelopeOutcome::ShieldBacked {
            vin: 0,
            leaves_appended: 1,
            ..
        }]
    ));
    // Re-folding same shield inside the open block is idempotent.
    assert_eq!(
        state.fold_carrier(&shield_in, &verify_halo2_mainnet, None),
        Some(vec![EnvelopeOutcome::ShieldAlreadyCredited { vin: 0 }])
    );

    let r_969148 = state.commit_block(969148).unwrap();
    assert_eq!(
        r_969148,
        hex_arr::<32>(&kv_shield["expected_pool_root"]),
        "block 969148 Poseidon root must match live mainnet indexer"
    );
    assert_eq!(state.leaf_count(), 1);
    assert_ne!(state.digest(), d0);
    // Out-of-order / already-committed height (<= tip) is refused fail-closed.
    assert_eq!(
        state.fold_carrier(&shield_in, &verify_halo2_mainnet, None),
        None
    );

    // Advance empty blocks 969149..=969160 so R[969150] is retained.
    for h in 969149..=969160 {
        assert_eq!(state.commit_block(h), Some(r_969148));
    }

    // 2. Block 969161: first real mainnet internal spend verified against R[969150] by real Halo2-KZG.
    let out_spend = state
        .fold_carrier(
            &fold_input_for(spend_carrier.clone(), 969161),
            &verify_halo2_mainnet,
            None,
        )
        .expect("969161 carrier authenticates");
    assert_eq!(
        out_spend,
        vec![EnvelopeOutcome::SpendInternal {
            vin: 0,
            leaves_appended: 3
        }]
    );
    let r_969161 = state.commit_block(969161).unwrap();
    assert_eq!(
        r_969161,
        hex_arr::<32>(&kv_spend["expected_pool_root"]),
        "block 969161 Poseidon root must match live mainnet indexer"
    );
    assert_eq!(state.leaf_count(), 4);

    // Snapshot frontier at 969161 for checkpoint resumption test below.
    let (cp_len, cp_filled) = state.frontier();
    let spend_env = envelope_of_input(&spend_carrier.tx, 0).unwrap();
    let spend_nfs = parse_spend(&spend_env).unwrap().nullifiers;
    let mut cp_state = PoolBackingState::from_checkpoint(
        969161,
        cp_len,
        cp_filled,
        r_969161,
        spend_nfs.iter().copied(),
    )
    .expect("valid frontier checkpoint at 969161");

    // Corrupted frontier root must be rejected by from_checkpoint.
    let mut bad_root = r_969161;
    bad_root[0] ^= 0x01;
    assert!(PoolBackingState::from_checkpoint(969161, cp_len, cp_filled, bad_root, []).is_none());

    // Advance empty blocks 969162..=969169 so R[969166] is retained.
    for h in 969162..=969169 {
        assert_eq!(state.commit_block(h), Some(r_969161));
        assert_eq!(cp_state.commit_block(h), Some(r_969161));
    }

    // 3. Block 969170: first real mainnet pool exit verified against R[969166] by real Halo2-KZG + boundary.
    let out_exit = state
        .fold_carrier(
            &fold_input_for(exit_carrier.clone(), 969170),
            &verify_halo2_mainnet,
            None,
        )
        .expect("969170 carrier authenticates");
    let anchor = match out_exit.as_slice() {
        [EnvelopeOutcome::SpendExitAdmitted {
            vin: 0,
            anchor,
            leaves_appended: 3,
        }] => *anchor,
        other => panic!("expected SpendExitAdmitted at 969170, got {other:?}"),
    };
    let expected_ch = commitment_hash(
        &hex_arr::<32>(&kv_exit["expected_cx"]),
        &hex_arr::<32>(&kv_exit["expected_cy"]),
    );
    assert_eq!(anchor.commitment(), &expected_ch);
    assert_eq!(anchor.asset(), &TAC_ASSET);
    assert_eq!(anchor.source(), AnchorSource::PoolExit);

    let r_969170 = state.commit_block(969170).unwrap();
    assert_eq!(
        r_969170,
        hex_arr::<32>(&kv_exit["expected_pool_root"]),
        "block 969170 Poseidon root must match live mainnet indexer"
    );
    assert_eq!(state.leaf_count(), 7);
    assert_eq!(state.asset_backing(&TAC_ASSET).unwrap().shield_count(), 1);
    assert_eq!(state.asset_backing(&TAC_ASSET).unwrap().exit_count(), 1);

    // Checkpointed state from 969161 reproduces the exact same anchor and root at 969170.
    let cp_out = cp_state
        .fold_carrier(
            &fold_input_for(exit_carrier.clone(), 969170),
            &verify_halo2_mainnet,
            None,
        )
        .unwrap();
    assert_eq!(cp_out, out_exit);
    assert_eq!(cp_state.commit_block(969170), Some(r_969170));

    // Negative cryptographic checks on real mainnet shield:
    // (a) Flip 1 bit of real 2080-byte Halo2 proof -> real Halo2 pairing check returns false.
    let raw_shield_env = envelope_of_input(&shield_carrier.tx, 0).unwrap();
    let parsed_shield = ShieldBody::parse(&raw_shield_env).unwrap();
    let dep_c = verify_boundary(&parsed_shield.boundary).unwrap();
    let shield_pubs = shield_public_inputs(&parsed_shield, &dep_c);
    assert!(verify_halo2_mainnet(parsed_shield.proof, &shield_pubs));
    let mut bad_proof = parsed_shield.proof.to_vec();
    bad_proof[100] ^= 0x01;
    assert!(!verify_halo2_mainnet(&bad_proof, &shield_pubs));
    let mut bad_pubs = shield_pubs;
    bad_pubs[1][31] ^= 0x01; // tamper bodyHash
    assert!(!verify_halo2_mainnet(parsed_shield.proof, &bad_pubs));

    // (b) Bound note (T_CXFER_BOUND) is refused as a shield input (DESIGN-btc-shielded-pool-security.md §3.3).
    let mut fresh = PoolBackingState::new();
    let mut bound_supply = BTreeMap::new();
    bound_supply.insert(
        shielded_op,
        ProvenSupplyNote {
            asset: TAC_ASSET,
            commitment: c_in,
            bound: true,
        },
    );
    assert_eq!(
        fresh.fold_carrier(
            &CarrierFoldInput {
                carrier: shield_carrier.clone(),
                confirmed_block_height: 969148,
                proven_supply: bound_supply,
                consumed_outpoints: BTreeSet::new(),
                agg_vk_digest: None,
            },
            &verify_halo2_mainnet,
            None,
        ),
        Some(vec![EnvelopeOutcome::Rejected { vin: 0 }])
    );

    // (c) Fast-lane consumed outpoint is refused as a shield input.
    let mut consumed = BTreeSet::new();
    consumed.insert(shielded_op);
    assert_eq!(
        fresh.fold_carrier(
            &CarrierFoldInput {
                carrier: shield_carrier.clone(),
                confirmed_block_height: 969148,
                proven_supply: proven_supply.clone(),
                consumed_outpoints: consumed,
                agg_vk_digest: None,
            },
            &verify_halo2_mainnet,
            None,
        ),
        Some(vec![EnvelopeOutcome::Rejected { vin: 0 }])
    );

    // (d) Wrong C_in breaks real BIP-340 kernel conservation.
    let mut wrong_c_supply = BTreeMap::new();
    wrong_c_supply.insert(
        shielded_op,
        ProvenSupplyNote {
            asset: TAC_ASSET,
            commitment: hex_arr::<33>(
                "0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798",
            ),
            bound: false,
        },
    );
    assert_eq!(
        fresh.fold_carrier(
            &CarrierFoldInput {
                carrier: shield_carrier.clone(),
                confirmed_block_height: 969148,
                proven_supply: wrong_c_supply,
                consumed_outpoints: BTreeSet::new(),
                agg_vk_digest: None,
            },
            &verify_halo2_mainnet,
            None,
        ),
        Some(vec![EnvelopeOutcome::Rejected { vin: 0 }])
    );

    // (e) Flipping 1 byte in carrier witness breaks real BIP141 commitment even though txid is unchanged.
    let mut tampered = shield_in;
    let last = tampered.carrier.tx.len() - 6;
    tampered.carrier.tx[last] ^= 0x01;
    assert_eq!(
        fresh.fold_carrier(&tampered, &verify_halo2_mainnet, None),
        None
    );
}

/// Real Bitcoin mainnet issue #92 exit (block 977247, tx `ce03b2ef...`, 972.07564851 TAC):
/// restores the real 580-leaf `PoseidonFrontier` at block 977243, verifies the real 2080-byte Halo2-KZG
/// proof + 825-byte sigma/BP+ boundary + BIP141 commitment, verifies block 977247's Poseidon root matches
/// the live mainnet indexer byte-for-byte (`len = 583`), and proves direct, 3-hop, and 300-hop post-exit
/// burns through `cxfer_core::burn_deposit::verify_provenance_dag_leaves`.
#[test]
fn mainnet_issue_92_exit_977247_verifies_real_halo2_frontier_and_burn_dag() {
    let kv = parse_kv_fixture(include_str!("mainnet_exit_977247.fixture"));
    let carrier = load_carrier_from_kv(&kv);
    let height: u32 = kv["height"].parse().unwrap();
    let h_anchor: u32 = kv["h_anchor"].parse().unwrap();
    let root_977243 = hex_arr::<32>(&kv["pool_root"]);
    let expected_root_977247 = hex_arr::<32>(&kv["expected_pool_root"]);
    let frontier_len: u64 = kv["frontier_len"].parse().unwrap();
    let frontier_filled = load_frontier_filled(&kv);
    let expected_ch = commitment_hash(
        &hex_arr::<32>(&kv["expected_cx"]),
        &hex_arr::<32>(&kv["expected_cy"]),
    );

    let mut state =
        PoolBackingState::from_checkpoint(h_anchor, frontier_len, frontier_filled, root_977243, [])
            .expect("580-leaf mainnet frontier at 977243 verifies against root[977243]");
    for h in (h_anchor + 1)..height {
        assert_eq!(state.commit_block(h), Some(root_977243));
    }

    let out = state
        .fold_carrier(
            &fold_input_for(carrier.clone(), height),
            &verify_halo2_mainnet,
            None,
        )
        .expect("977247 carrier authenticates");
    let anchor = match out.as_slice() {
        [EnvelopeOutcome::SpendExitAdmitted {
            vin: 0,
            anchor,
            leaves_appended: 3,
        }] => *anchor,
        other => panic!("expected issue #92 SpendExitAdmitted, got {other:?}"),
    };
    let exit_txid = compute_txid(&carrier.tx).unwrap();
    assert_eq!(anchor.outpoint(), &outpoint_key(&exit_txid, 0));
    assert_eq!(anchor.commitment(), &expected_ch);
    assert_eq!(state.nullifier_count(), 2);

    // Block 977247 root matches live mainnet indexer after appending all 3 outputs onto the 580-leaf frontier.
    assert_eq!(state.commit_block(height), Some(expected_root_977247));
    assert_eq!(state.leaf_count(), 583);

    // Already-committed height is refused; next block (height + 1) is rejected by cross-block nullifiers.
    assert_eq!(
        state.fold_carrier(
            &fold_input_for(carrier.clone(), height),
            &verify_halo2_mainnet,
            None
        ),
        None
    );
    assert_eq!(
        state.fold_carrier(
            &fold_input_for(carrier, height + 1),
            &verify_halo2_mainnet,
            None
        ),
        Some(vec![EnvelopeOutcome::Rejected { vin: 0 }])
    );

    // Path A: direct burn of the pool-exit note (0 intermediate CXFERs).
    let mut direct = AnchorSet::default();
    assert!(direct.admit_anchor(&anchor));
    assert_eq!(
        direct.verify_burn(&TAC_ASSET, &[], anchor.outpoint(), &[]),
        Some(expected_ch)
    );
    assert_eq!(
        direct.verify_burn(&TAC_ASSET, &[], anchor.outpoint(), &[]),
        None
    );

    // Path B: combined stuck class — issue #92 pool exit followed by 300 transparent transfers (> 256).
    let mut anchors = AnchorSet::default();
    assert!(anchors.admit_anchor(&anchor));
    let (chain, final_op, final_ch) = make_linear_chain(exit_txid, 0, expected_ch, 300, 0xB0);
    assert_eq!(
        anchors.verify_burn(&TAC_ASSET, &[], &final_op, &chain),
        None
    );
    let cp_op = outpoint_key(&chain[255].txid, 0);
    assert!(anchors
        .admit_checkpoint(&TAC_ASSET, &[], &cp_op, &chain[..256])
        .is_some());
    assert_eq!(
        anchors.verify_burn(&TAC_ASSET, &[], &final_op, &chain[256..]),
        Some(final_ch)
    );
}

// ═══════════════ 2. DAPP PROVER BOUNDARY & ENVELOPE INTEROP ═══════════════

#[test]
fn boundary_opens_verifies_dapp_vectors_and_rejects_tampering() {
    let raw = real_dapp_boundary_bytes();
    let bd = Boundary::parse(&raw).unwrap();
    let blinding = be32(0x1234abcd);

    assert!(verify_boundary(&bd).is_some());
    assert!(boundary_opens(&bd, 12_345, &blinding));
    assert!(!boundary_opens(&bd, 12_346, &blinding));
    assert!(!boundary_opens(&bd, 0, &blinding));
    assert!(!boundary_opens(&bd, 12_345, &be32(0x1234abce)));

    let mut bad_bpp = raw.clone();
    bad_bpp[65 + 300] ^= 0x01;
    assert!(verify_boundary(&Boundary::parse(&bad_bpp).unwrap()).is_none());

    let mut bad_sigma = raw.clone();
    bad_sigma[65 + 40] ^= 0x01;
    assert!(verify_boundary(&Boundary::parse(&bad_sigma).unwrap()).is_none());

    assert!(Boundary::parse(&raw[..BOUNDARY_LEN - 1]).is_none());
    let mut long = raw;
    long.push(0);
    assert!(Boundary::parse(&long).is_none());

    // Dapp-built single exit (500) and chained split exit (250).
    let env1 = hex_bytes(include_str!("real_prover_envelope.hex"));
    let ex1 = parse_spend(&env1).unwrap().exit.unwrap();
    let r1 = hex_arr::<32>("763d074479473e50ebdd2944fdcc0099137e55ae8f30e9b33730ae9bf7c9078d");
    assert!(boundary_opens(&ex1.boundary, 500, &r1));
    assert!(!boundary_opens(&ex1.boundary, 501, &r1));

    let env2 = hex_bytes(include_str!("chained_exit_envelope.hex"));
    let ex2 = parse_spend(&env2).unwrap().exit.unwrap();
    let r2 = hex_arr::<32>("a7380e980225323ee0fa9d62a5498a0e785fc83186d316f55dcdeaab03331658");
    assert!(boundary_opens(&ex2.boundary, 250, &r2));
    assert!(!boundary_opens(&ex2.boundary, 251, &r2));
}

// ═══════════════ 3. SEGMENTED PROVENANCE & SHARED CONSUMPTION ═══════════════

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

#[test]
fn segmented_provenance_600_hops_and_fast_lane_consumption_gate() {
    let c0_txid = [0x01; 32];
    let c0_ch = [0xC0; 32];
    let base = [(outpoint_key(&c0_txid, 0), c0_ch)];
    let (chain, final_op, final_ch) = make_linear_chain(c0_txid, 0, c0_ch, 600, 0xA0);

    let mut anchors = AnchorSet::default();
    assert_eq!(
        anchors.verify_burn(&TAC_ASSET, &base, &final_op, &chain),
        None
    );
    assert_eq!(
        anchors.admit_checkpoint(&TAC_ASSET, &base, &final_op, &chain),
        None
    );

    let cp1_op = outpoint_key(&chain[255].txid, 0);
    let cp1 = anchors
        .admit_checkpoint(&TAC_ASSET, &base, &cp1_op, &chain[..256])
        .expect("segment 1 (256 hops)");
    assert_eq!(cp1.source(), AnchorSource::Checkpoint);

    let cp2_op = outpoint_key(&chain[511].txid, 0);
    assert!(anchors
        .admit_checkpoint(&TAC_ASSET, &base, &cp2_op, &chain[256..512])
        .is_some());
    assert_eq!(
        anchors.verify_burn(&TAC_ASSET, &base, &final_op, &chain[512..]),
        Some(final_ch)
    );
    assert!(anchors.is_consumed(&final_op));
    assert_eq!(
        anchors.verify_burn(&TAC_ASSET, &base, &final_op, &chain[512..]),
        None
    );

    // Fast-lane consumption gate: once an outpoint is marked consumed, neither direct burn nor any
    // downstream checkpoint/burn spending that consumed outpoint is allowed.
    let mut gated = AnchorSet::default();
    let cp_gate = gated
        .admit_checkpoint(&TAC_ASSET, &base, &cp1_op, &chain[..256])
        .unwrap();
    gated.mark_consumed(*cp_gate.outpoint());
    assert!(gated.valid_leaves(&TAC_ASSET, &[]).is_empty());
    assert_eq!(gated.verify_burn(&TAC_ASSET, &base, &cp1_op, &[]), None);
    assert_eq!(
        gated.admit_checkpoint(&TAC_ASSET, &base, &cp2_op, &chain[256..512]),
        None
    );
    assert_eq!(
        gated.verify_burn(
            &TAC_ASSET,
            &base,
            &outpoint_key(&chain[256].txid, 0),
            &chain[256..257]
        ),
        None
    );

    // Lineage helper inclusive 256 boundary.
    assert_eq!(
        lineage(256, Some((cp1_op, 10))),
        Lineage::Full { hops: 256 }
    );
    assert_eq!(
        lineage(257, Some((cp1_op, 256))),
        Lineage::Anchored {
            hops: 257,
            from: cp1_op,
            distance: 256
        }
    );
    assert_eq!(
        lineage(257, Some((cp1_op, 257))),
        Lineage::Refused {
            hops: 257,
            cap: 256
        }
    );
}

// ═══════════════ 4. G9 BATCH INDEPENDENCE, WORKER PARITY & ADVERSARIAL CHECKS ═══════════════

/// Regression for G9 (`DESIGN-btc-shielded-pool-security.md` §2):
/// envelopes sharing a carrier are processed sequentially in input order. An invalid or colliding
/// later spend (`vin[1]`) must NEVER poison an earlier valid spend (`vin[0]`).
#[test]
fn g9_batch_independence_later_colliding_spend_never_poisons_earlier_valid_spend() {
    let bd1 = real_dapp_boundary_bytes();
    let bd2 = second_dapp_boundary_bytes();
    let dest_spk = vec![0x00, 0x14, 0xde, 0xad, 0xbe, 0xef];
    let dest_hash = sha256_once(&dest_spk);
    let spk2 = vec![0x00, 0x14, 0xca, 0xfe, 0xba, 0xbe];
    let hash2 = sha256_once(&spk2);

    // Case A: vin[0] and vin[1] both exit to vout 0 -> vin[0] succeeds, vin[1] rejected.
    let ex0 = encode_spend_payload(
        &TAC_ASSET,
        100,
        &[0u8; BIND_LEN],
        &[sample_nf(1)],
        &[sample_pool_output(1)],
        Some((0, dest_hash, &bd1)),
        None,
        &[0x01; 4],
    );
    let ex1_same_vout = encode_spend_payload(
        &TAC_ASSET,
        100,
        &[0u8; BIND_LEN],
        &[sample_nf(2)],
        &[sample_pool_output(2)],
        Some((0, dest_hash, &bd2)),
        None,
        &[0x01; 4],
    );
    let tx_a = build_segwit_tx(
        &[([0x01; 32], 0), ([0x02; 32], 0)],
        &[(546, dest_spk.clone())],
        &[env_stack(&ex0), env_stack(&ex1_same_vout)],
    );
    let mut st_a = checkpoint_empty(100);
    let out_a = st_a
        .fold_carrier(
            &fold_input_for(commit_tx_in_block(tx_a), 101),
            &|_, _| true,
            None,
        )
        .unwrap();
    assert!(matches!(
        out_a.as_slice(),
        [
            EnvelopeOutcome::SpendExitAdmitted {
                vin: 0,
                leaves_appended: 1,
                ..
            },
            EnvelopeOutcome::Rejected { vin: 1 }
        ]
    ));
    assert_eq!(st_a.leaf_count(), 1);
    assert!(st_a.has_nullifier(&sample_nf(1)));
    assert!(!st_a.has_nullifier(&sample_nf(2)));

    // Case B: vin[0] and vin[1] share a nullifier -> vin[0] succeeds, vin[1] rejected.
    let ex1_same_nf = encode_spend_payload(
        &TAC_ASSET,
        100,
        &[0u8; BIND_LEN],
        &[sample_nf(1)],
        &[sample_pool_output(3)],
        Some((1, hash2, &bd2)),
        None,
        &[0x01; 4],
    );
    let tx_b = build_segwit_tx(
        &[([0x03; 32], 0), ([0x04; 32], 0)],
        &[(546, dest_spk.clone()), (546, spk2.clone())],
        &[env_stack(&ex0), env_stack(&ex1_same_nf)],
    );
    let mut st_b = checkpoint_empty(100);
    let out_b = st_b
        .fold_carrier(
            &fold_input_for(commit_tx_in_block(tx_b), 101),
            &|_, _| true,
            None,
        )
        .unwrap();
    assert!(matches!(
        out_b.as_slice(),
        [
            EnvelopeOutcome::SpendExitAdmitted { vin: 0, .. },
            EnvelopeOutcome::Rejected { vin: 1 }
        ]
    ));

    // Case C: vin[0] fails proof check while claiming vout 0 -> vin[1] CAN still claim vout 0!
    let ex0_bad = encode_spend_payload(
        &TAC_ASSET,
        100,
        &[0u8; BIND_LEN],
        &[sample_nf(10)],
        &[],
        Some((0, dest_hash, &bd1)),
        None,
        &[0xba; 4],
    );
    let ex1_good = encode_spend_payload(
        &TAC_ASSET,
        100,
        &[0u8; BIND_LEN],
        &[sample_nf(11)],
        &[],
        Some((0, dest_hash, &bd2)),
        None,
        &[0x60; 4],
    );
    let tx_c = build_segwit_tx(
        &[([0x05; 32], 0), ([0x06; 32], 0)],
        &[(546, dest_spk)],
        &[env_stack(&ex0_bad), env_stack(&ex1_good)],
    );
    let mut st_c = checkpoint_empty(100);
    let out_c = st_c
        .fold_carrier(
            &fold_input_for(commit_tx_in_block(tx_c), 101),
            &|pf, _| pf == [0x60; 4],
            None,
        )
        .unwrap();
    assert!(matches!(
        out_c.as_slice(),
        [
            EnvelopeOutcome::Rejected { vin: 0 },
            EnvelopeOutcome::SpendExitAdmitted { vin: 1, .. }
        ]
    ));
}

#[test]
fn shield_on_vin0_silences_later_spends_and_shield_on_vin1_is_rejected() {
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

    // Shield on vin[0] -> carrierPoolEnvelopes yields ONLY vin[0]; vin[1] spend is never read.
    let tx_s0 = build_segwit_tx(
        &[([0x10; 32], 0), ([0x20; 32], 0)],
        &[(546, dest_spk.clone())],
        &[env_stack(&shield_env), env_stack(&spend_env)],
    );
    let mut st = checkpoint_empty(100);
    let out_s0 = st
        .fold_carrier(
            &fold_input_for(commit_tx_in_block(tx_s0), 101),
            &|_, _| true,
            None,
        )
        .unwrap();
    assert_eq!(
        out_s0.len(),
        1,
        "vin[1] spend silenced when vin[0] is T_BTC_SHIELD"
    );
    assert!(matches!(
        out_s0[0],
        EnvelopeOutcome::ShieldUnprovenInput { vin: 0, .. }
    ));
    assert!(!st.has_nullifier(&sample_nf(9)));

    // Spend on vin[0], shield on vin[1] -> vin[0] spend succeeds, vin[1] shield rejected.
    let tx_s1 = build_segwit_tx(
        &[([0x11; 32], 0), ([0x21; 32], 0)],
        &[(546, dest_spk)],
        &[env_stack(&spend_env), env_stack(&shield_env)],
    );
    let out_s1 = st
        .fold_carrier(
            &fold_input_for(commit_tx_in_block(tx_s1), 101),
            &|_, _| true,
            None,
        )
        .unwrap();
    assert!(matches!(
        out_s1.as_slice(),
        [
            EnvelopeOutcome::SpendExitAdmitted { vin: 0, .. },
            EnvelopeOutcome::Rejected { vin: 1 }
        ]
    ));
}

#[test]
fn unproven_shield_input_does_not_halt_and_taint_quarantines_only_that_asset() {
    let kv = parse_kv_fixture(include_str!("mainnet_shield_969148.fixture"));
    let carrier = load_carrier_from_kv(&kv);
    let inputs = cxfer_core::bitcoin::extract_inputs(&carrier.tx).unwrap();
    let shielded_op = outpoint_key(&inputs[1].0, inputs[1].1);

    let mut state = PoolBackingState::new();
    let d0 = state.digest();
    assert_eq!(
        state.fold_carrier(
            &fold_input_for(carrier.clone(), 969148),
            &verify_halo2_mainnet,
            None
        ),
        Some(vec![EnvelopeOutcome::ShieldUnprovenInput {
            vin: 0,
            missing_outpoint: shielded_op
        }])
    );
    assert_eq!(state.digest(), d0);

    // Fallback: record_unbacked_shield keeps Poseidon root in exact lockstep with mainnet while tainting only TAC.
    assert_eq!(
        state.record_unbacked_shield(&carrier, &verify_halo2_mainnet),
        Some(1)
    );
    assert_eq!(
        state.commit_block(969148),
        Some(hex_arr::<32>(&kv["expected_pool_root"]))
    );
    assert!(state.asset_backing(&TAC_ASSET).unwrap().is_tainted());

    let dest_spk = vec![0x00, 0x14, 0xaa, 0xbb, 0xcc, 0xdd];
    let dest_hash = sha256_once(&dest_spk);

    // Tainted TAC exit advances tree + nullifiers, but withholds anchor.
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
    let tx_tac = build_segwit_tx(
        &[([0x31; 32], 0)],
        &[(546, dest_spk.clone())],
        &[env_stack(&tac_exit)],
    );
    assert_eq!(
        state.fold_carrier(
            &fold_input_for(commit_tx_in_block(tx_tac), 969149),
            &|_, _| true,
            None
        ),
        Some(vec![EnvelopeOutcome::SpendExitWithheldTainted {
            vin: 0,
            leaves_appended: 1
        }])
    );
    assert_eq!(state.leaf_count(), 2);

    // Untainted OTHER_ASSET exit still admits normally.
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
    let tx_other = build_segwit_tx(
        &[([0x32; 32], 0)],
        &[(546, dest_spk)],
        &[env_stack(&other_exit)],
    );
    assert!(matches!(
        state
            .fold_carrier(
                &fold_input_for(commit_tx_in_block(tx_other), 969149),
                &|_, _| true,
                None
            )
            .unwrap()
            .as_slice(),
        [EnvelopeOutcome::SpendExitAdmitted { vin: 0, .. }]
    ));
}

#[test]
fn worker_carrier_rules_anchor_window_bind_want_and_bind_zero_replay() {
    let bd1 = real_dapp_boundary_bytes();
    let dest_spk = vec![0x00, 0x14, 0xde, 0xad, 0xbe, 0xef];
    let dest_hash = sha256_once(&dest_spk);
    let want_spk = vec![0x00, 0x14, 0xca, 0xfe, 0xba, 0xbe];
    let want_hash = sha256_once(&want_spk);

    // 144-block anchor window & pruning + monotonic height check.
    let mut st = checkpoint_empty(155);
    for h in 156..=300 {
        assert!(st.commit_block(h).is_some());
    }
    assert!(st.root_at(155).is_none());
    assert!(st.root_at(157).is_some());
    assert!(st.commit_block(300).is_none());
    assert!(st.commit_block(302).is_none());

    // Open block after commit_block(300) is 301; stale (300) and skipped (302) block heights return None.
    assert_eq!(
        st.fold_carrier(
            &fold_input_for(
                commit_tx_in_block(build_segwit_tx(
                    &[([0x01; 32], 0)],
                    &[(546, dest_spk.clone())],
                    &[vec![vec![0; 64]]]
                )),
                300
            ),
            &|_, _| true,
            None
        ),
        None
    );
    assert_eq!(
        st.fold_carrier(
            &fold_input_for(
                commit_tx_in_block(build_segwit_tx(
                    &[([0x01; 32], 0)],
                    &[(546, dest_spk.clone())],
                    &[vec![vec![0; 64]]]
                )),
                302
            ),
            &|_, _| true,
            None
        ),
        None
    );

    // At H = 301, anchor window is [157, 300]: stale (156) and same-block (301) anchors are refused.
    for bad_anchor in [156u32, 301u32] {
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
            &[env_stack(&env)],
        );
        assert_eq!(
            st.fold_carrier(
                &fold_input_for(commit_tx_in_block(tx), 301),
                &|_, _| true,
                None
            ),
            Some(vec![EnvelopeOutcome::Rejected { vin: 0 }])
        );
    }

    // Transparent op (0x39) on vin[0] refuses exit on vin[1].
    let exit_env = encode_spend_payload(
        &TAC_ASSET,
        300,
        &[0u8; BIND_LEN],
        &[sample_nf(2)],
        &[],
        Some((0, dest_hash, &bd1)),
        None,
        &[0x01; 4],
    );
    let tx_vin0_op = build_segwit_tx(
        &[([0x02; 32], 0), ([0x03; 32], 0)],
        &[(546, dest_spk.clone())],
        &[env_stack(&[0x39, 0x01, 0x02]), env_stack(&exit_env)],
    );
    assert_eq!(
        st.fold_carrier(
            &fold_input_for(commit_tx_in_block(tx_vin0_op), 301),
            &|_, _| true,
            None
        ),
        Some(vec![EnvelopeOutcome::Rejected { vin: 1 }])
    );

    // Unspent bind refused.
    let mut bind = [0u8; BIND_LEN];
    bind[..32].copy_from_slice(&[0x77; 32]);
    bind[32..].copy_from_slice(&3u32.to_le_bytes());
    let bind_env = encode_spend_payload(
        &TAC_ASSET,
        300,
        &bind,
        &[sample_nf(3)],
        &[],
        Some((0, dest_hash, &bd1)),
        Some((1, 1000, want_hash)),
        &[0x01; 4],
    );
    let tx_bad_bind = build_segwit_tx(
        &[([0x77; 32], 2)],
        &[(546, dest_spk.clone()), (1000, want_spk.clone())],
        &[env_stack(&bind_env)],
    );
    assert_eq!(
        st.fold_carrier(
            &fold_input_for(commit_tx_in_block(tx_bad_bind), 301),
            &|_, _| true,
            None
        ),
        Some(vec![EnvelopeOutcome::Rejected { vin: 0 }])
    );

    // Underpaid want refused; colliding want/exit vout refused; wrong dest_spk_hash refused.
    let tx_underpaid = build_segwit_tx(
        &[([0x77; 32], 3)],
        &[(546, dest_spk.clone()), (999, want_spk.clone())],
        &[env_stack(&bind_env)],
    );
    assert_eq!(
        st.fold_carrier(
            &fold_input_for(commit_tx_in_block(tx_underpaid), 301),
            &|_, _| true,
            None
        ),
        Some(vec![EnvelopeOutcome::Rejected { vin: 0 }])
    );

    let same_vout = encode_spend_payload(
        &TAC_ASSET,
        300,
        &[0u8; BIND_LEN],
        &[sample_nf(4)],
        &[],
        Some((0, dest_hash, &bd1)),
        Some((0, 500, dest_hash)),
        &[0x01; 4],
    );
    let tx_same = build_segwit_tx(
        &[([0x04; 32], 0)],
        &[(600, dest_spk.clone())],
        &[env_stack(&same_vout)],
    );
    assert_eq!(
        st.fold_carrier(
            &fold_input_for(commit_tx_in_block(tx_same), 301),
            &|_, _| true,
            None
        ),
        Some(vec![EnvelopeOutcome::Rejected { vin: 0 }])
    );

    // Valid bind + valid want + valid exit accepted.
    let tx_ok = build_segwit_tx(
        &[([0x77; 32], 3)],
        &[(546, dest_spk.clone()), (1000, want_spk)],
        &[env_stack(&bind_env)],
    );
    assert!(matches!(
        st.fold_carrier(
            &fold_input_for(commit_tx_in_block(tx_ok), 301),
            &|_, _| true,
            None
        )
        .unwrap()
        .as_slice(),
        [EnvelopeOutcome::SpendExitAdmitted { vin: 0, .. }]
    ));

    // bind == 0 exit carried in a second tx is rejected by cross-block nullifiers.
    let c1 = commit_tx_in_block(build_segwit_tx(
        &[([0xA1; 32], 0)],
        &[(546, dest_spk.clone())],
        &[env_stack(&exit_env)],
    ));
    let c2 = commit_tx_in_block(build_segwit_tx(
        &[([0xA2; 32], 0)],
        &[(546, dest_spk)],
        &[env_stack(&exit_env)],
    ));
    assert!(matches!(
        st.fold_carrier(&fold_input_for(c1, 301), &|_, _| true, None)
            .unwrap()
            .as_slice(),
        [EnvelopeOutcome::SpendExitAdmitted { vin: 0, .. }]
    ));
    assert_eq!(
        st.fold_carrier(&fold_input_for(c2, 301), &|_, _| true, None),
        Some(vec![EnvelopeOutcome::Rejected { vin: 0 }])
    );
}

#[test]
fn t_btc_agg_covers_batched_proofless_spends_and_rejects_mismatches() {
    let bd1 = real_dapp_boundary_bytes();
    let bd2 = second_dapp_boundary_bytes();
    let spk0 = vec![0x00, 0x14, 0x11, 0x22, 0x33, 0x44];
    let spk1 = vec![0x00, 0x14, 0x55, 0x66, 0x77, 0x88];
    let h0 = sha256_once(&spk0);
    let h1 = sha256_once(&spk1);
    let vk_digest = [0x99u8; 64];

    let p0 = encode_spend_payload(
        &TAC_ASSET,
        100,
        &[0u8; BIND_LEN],
        &[sample_nf(50)],
        &[],
        Some((0, h0, &bd1)),
        None,
        &[],
    );
    let p1 = encode_spend_payload(
        &TAC_ASSET,
        100,
        &[0u8; BIND_LEN],
        &[sample_nf(51)],
        &[],
        Some((1, h1, &bd2)),
        None,
        &[],
    );

    let mut st = checkpoint_empty(100);
    let r100 = st.current_root();

    // Missing aggregate -> rejected.
    let tx_no_agg = build_segwit_tx(
        &[([0x50; 32], 0)],
        &[(546, spk0.clone())],
        &[env_stack(&p0)],
    );
    let mut fi = fold_input_for(commit_tx_in_block(tx_no_agg), 101);
    fi.agg_vk_digest = Some(vk_digest);
    assert_eq!(
        st.fold_carrier(&fi, &|_, _| true, Some(&|_, _, _| true)),
        Some(vec![EnvelopeOutcome::Rejected { vin: 0 }])
    );

    // Wrong agg.n -> rejected.
    let bad_n = encode_agg_payload(AGG_WRAP_GROTH16, 1, &[0xCD; 16]);
    let tx_bad_n = build_segwit_tx(
        &[([0x51; 32], 0), ([0x52; 32], 0), ([0x53; 32], 0)],
        &[(546, spk0.clone()), (546, spk1.clone())],
        &[env_stack(&p0), env_stack(&p1), env_stack(&bad_n)],
    );
    let mut fi_bad = fold_input_for(commit_tx_in_block(tx_bad_n), 101);
    fi_bad.agg_vk_digest = Some(vk_digest);
    assert_eq!(
        st.fold_carrier(&fi_bad, &|_, _| true, Some(&|_, _, _| true)),
        Some(vec![
            EnvelopeOutcome::Rejected { vin: 0 },
            EnvelopeOutcome::Rejected { vin: 1 },
            EnvelopeOutcome::Rejected { vin: 2 },
        ])
    );

    // Valid T_BTC_AGG on vin[2] covering 2 proofless exits alongside a malformed 0x6E on vin[3]:
    // mirrors worker parseEnvelope (malformed 0x6E is rejected, valid aggregate verifies).
    let s0 = parse_spend(&p0).unwrap();
    let s1 = parse_spend(&p1).unwrap();
    let pub0 = spend_public_inputs(
        &s0,
        &r100,
        Some(&verify_boundary(&s0.exit.unwrap().boundary).unwrap()),
    )
    .unwrap();
    let pub1 = spend_public_inputs(
        &s1,
        &r100,
        Some(&verify_boundary(&s1.exit.unwrap().boundary).unwrap()),
    )
    .unwrap();
    let expected_stmt = aggregate_statement(&vk_digest, &[pub0, pub1]);

    let good_agg = encode_agg_payload(AGG_WRAP_GROTH16, 2, &[0xCD; 16]);
    let malformed_agg = [T_BTC_AGG, 0x99, 0x01, 0x00, 0x01, 0x00]; // invalid wrap 0x99
    let tx_ok = build_segwit_tx(
        &[
            ([0x54; 32], 0),
            ([0x55; 32], 0),
            ([0x56; 32], 0),
            ([0x57; 32], 0),
        ],
        &[(546, spk0), (546, spk1)],
        &[
            env_stack(&p0),
            env_stack(&p1),
            env_stack(&good_agg),
            env_stack(&malformed_agg),
        ],
    );
    let mut fi_ok = fold_input_for(commit_tx_in_block(tx_ok), 101);
    fi_ok.agg_vk_digest = Some(vk_digest);
    let saw_stmt = Cell::new([0u8; 32]);
    let out = st
        .fold_carrier(
            &fi_ok,
            &|_, _| false,
            Some(&|wrap, pf, stmt| {
                saw_stmt.set(*stmt);
                wrap == AGG_WRAP_GROTH16 && pf == [0xCD; 16]
            }),
        )
        .unwrap();
    assert!(matches!(
        out.as_slice(),
        [
            EnvelopeOutcome::SpendExitAdmitted { vin: 0, .. },
            EnvelopeOutcome::SpendExitAdmitted { vin: 1, .. },
            EnvelopeOutcome::AggregateVerified { vin: 2, covered: 2 },
            EnvelopeOutcome::Rejected { vin: 3 }
        ]
    ));
    assert_eq!(saw_stmt.get(), expected_stmt);
}

#[test]
fn canonical_field_and_strict_secp_prefix_checks_match_worker() {
    assert!(!is_nonzero_field(&[0u8; 32]));
    assert!(!is_nonzero_field(&P_FR_BE));
    let mut p_minus_1 = P_FR_BE;
    p_minus_1[31] -= 1;
    assert!(is_nonzero_field(&p_minus_1));
    assert_eq!(
        fr_to_be(&fr_from_be_canonical(&p_minus_1).unwrap().0),
        p_minus_1
    );

    let bd = real_dapp_boundary_bytes();
    let good_out = sample_pool_output(1);

    // nf == P_FR and duplicate nullifiers rejected.
    let p_nf = encode_spend_payload(
        &TAC_ASSET,
        100,
        &[0u8; BIND_LEN],
        &[P_FR_BE],
        &[good_out],
        None,
        None,
        &[1; 4],
    );
    assert!(parse_spend(&p_nf).is_none());
    let dup = encode_spend_payload(
        &TAC_ASSET,
        100,
        &[0u8; BIND_LEN],
        &[sample_nf(7), sample_nf(7)],
        &[good_out],
        None,
        None,
        &[1; 4],
    );
    assert!(parse_spend(&dup).is_none());

    // leaf == 0, leaf == P_FR, and 0x05 compact SEC1 prefix (accepted by k256, rejected by worker) all refused.
    let mut bad_leaf_0 = good_out;
    bad_leaf_0[..32].fill(0);
    let mut bad_leaf_p = good_out;
    bad_leaf_p[..32].copy_from_slice(&P_FR_BE);
    let mut bad_pk_05 = good_out;
    bad_pk_05[32] = 0x05;

    for bad_out in [bad_leaf_0, bad_leaf_p, bad_pk_05] {
        let sp = encode_spend_payload(
            &TAC_ASSET,
            100,
            &[0u8; BIND_LEN],
            &[sample_nf(2)],
            &[bad_out],
            None,
            None,
            &[1; 4],
        );
        assert!(parse_spend(&sp).is_none());
        let sh = encode_shield_payload(&TAC_ASSET, 1, &[bad_out], &bd, &[0x11; 64], &[1; 4]);
        assert!(ShieldBody::parse(&sh).is_none());
    }

    let mut bad_bd = bd;
    bad_bd[0] = 0x05;
    assert!(Boundary::parse(&bad_bd).is_none());
}

#[test]
fn cross_asset_isolation_digests_and_hostile_fuzz_corpus() {
    let mut anchors = AnchorSet::default();
    let ad0 = anchors.digest();
    let a = ProvenanceAnchor {
        outpoint: [0x11; 32],
        commitment: [0x22; 32],
        asset: OTHER_ASSET,
        source: AnchorSource::PoolExit,
    };
    assert!(anchors.admit_anchor(&a));
    assert_ne!(anchors.digest(), ad0);
    assert!(anchors.valid_leaves(&TAC_ASSET, &[]).is_empty());

    let conflict = ProvenanceAnchor {
        outpoint: [0x11; 32],
        commitment: [0x33; 32],
        asset: OTHER_ASSET,
        source: AnchorSource::PoolExit,
    };
    assert!(!anchors.admit_anchor(&conflict));
    assert_eq!(
        anchors.valid_leaves(&OTHER_ASSET, &[([0x11; 32], [0x99; 32])]),
        vec![([0x11; 32], [0x99; 32])]
    );
    assert_eq!(
        anchors.verify_burn(&TAC_ASSET, &[([0x11; 32], [0x99; 32])], &[0x11; 32], &[]),
        None
    );

    // Every prefix truncation of a real mainnet SegWit carrier + 4,000 pseudo-random payloads are panic-free.
    let kv = parse_kv_fixture(include_str!("mainnet_exit_977247.fixture"));
    let tx = hex_bytes(&kv["tx"]);
    for len in 0..tx.len() {
        let _ = envelope_of_input(&tx[..len], 0);
    }

    let mut script = encode_envelope_script(&[0x6d, 0x01, 0x02]);
    let mut no_endif = script.clone();
    no_endif.pop();
    assert!(decode_envelope_script(&no_endif).is_none());
    let mut trailing = script.clone();
    trailing.push(0x00);
    assert!(decode_envelope_script(&trailing).is_none());
    script[37..42].copy_from_slice(b"NOPE!");
    assert!(decode_envelope_script(&script).is_none());
    assert!(decode_envelope_script(&encode_envelope_script(&[])).is_none());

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
