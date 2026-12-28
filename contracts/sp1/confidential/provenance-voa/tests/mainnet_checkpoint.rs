//! Authentic mainnet TAC lineage. Extract the bundled compact evidence before execution.
//! Run only with TACIT_M13_COMPACT_DIR set; see mainnet_checkpoint/README.md.

use cxfer_core::bitcoin::{self, double_sha256};
use cxfer_core::burn_deposit::ProvenanceWitness;
use cxfer_core::{
    canonical_output_vout, commitment_hash_compressed, outpoint_key, sha256, ImtAccumulator,
};
use provenance_voa::{
    apply_checkpoints, consumed_root, verify_anchors, verify_checkpoint, BaseLeaves, BatchBudget,
    Checkpoint, ConfirmedRoots, EtchWitness, VoaAccumulator, VoaEntry, VoaState,
};
use serde_json::Value;
use std::collections::{BTreeSet, HashMap, HashSet};
use std::env;
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::sync::OnceLock;

const MANIFEST_SHA256: &str = "4da4c03dcbcc8ccfce1939e60fc0bdf53407afdf8dd9897acc2c2caeee6e4211";
const ASSET: &str = "f0bbe868af10c6c67652a99709bf32048d1aa7194efe3e9a1ef1bde43f94762b";
const ETCH: &str = "e2d10be19c2b73b86e14be99dc237a3d999ba3dfbe6f3e3714590acee2ca481e";
const CANDIDATE: &str = "c80e3645d7630e2ef3e51a6ca60d31b83d59d3eb4e33c38464fb0763c1dc74ab";
const CANDIDATE_COMMITMENT: &str =
    "0381e584e3a461784a43dca803fc0e3d6bea5cdc126334175cea2b3099514de0d9";
const TERMINAL: &str = "00000000000000000001b73a5a2490567c8470294263e2f64838e477e803f1c9";
const FIRST_HEIGHT: u32 = 948_242;
const LAST_HEIGHT: u32 = 977_609;
const HEADER_COUNT: usize = (LAST_HEIGHT - FIRST_HEIGHT + 1) as usize;

fn bytes32(s: &str) -> [u8; 32] {
    hex::decode(s).expect("hex32").try_into().expect("32 bytes")
}

fn display_hash(internal: &[u8; 32]) -> String {
    let mut d = *internal;
    d.reverse();
    hex::encode(d)
}

fn internal_hash(display: &str) -> [u8; 32] {
    let mut h = bytes32(display);
    h.reverse();
    h
}

fn hashes(v: &Value, name: &str) -> Vec<[u8; 32]> {
    v[name]
        .as_array()
        .expect("inclusion path array")
        .iter()
        .map(|x| bytes32(x.as_str().expect("hash string")))
        .collect()
}

fn verify_bundle(dir: &Path) {
    let manifest = fs::read(dir.join("SHA256SUMS")).expect("SHA256SUMS");
    assert_eq!(hex::encode(sha256(&manifest)), MANIFEST_SHA256);
    let mut seen = HashSet::new();
    for line in std::str::from_utf8(&manifest)
        .expect("manifest UTF-8")
        .lines()
    {
        let (digest, rel) = line.split_once("  ./").expect("sha256sum format");
        let path = Path::new(rel);
        assert!(path.components().all(|c| matches!(c, Component::Normal(_))));
        assert!(seen.insert(rel.to_owned()), "duplicate manifest path");
        let data = fs::read(dir.join(path)).expect("manifest file");
        assert_eq!(hex::encode(sha256(&data)), digest, "checksum: {rel}");
    }
    assert_eq!(seen.len(), 522);
}

struct Inclusion {
    index: u32,
    root: [u8; 32],
    siblings: Vec<[u8; 32]>,
    wtxid_siblings: Vec<[u8; 32]>,
    coinbase: Vec<u8>,
    coinbase_txid_siblings: Vec<[u8; 32]>,
}

struct Producer {
    height: u32,
    display: String,
    txid: [u8; 32],
    tx: Vec<u8>,
    inclusion: Inclusion,
    asset_inputs: Vec<([u8; 32], u32)>,
    input_commitments: Vec<[u8; 33]>,
    outputs: Vec<(u32, [u8; 33])>,
}

impl Producer {
    fn witness(&self) -> ProvenanceWitness {
        ProvenanceWitness {
            tx: self.tx.clone(),
            input_commitments: self.input_commitments.clone(),
            output_vouts: self.outputs.iter().map(|(vout, _)| *vout).collect(),
            burned_amount: 0,
            input_skip: 1,
            merkle_index: self.inclusion.index,
            merkle_siblings: self.inclusion.siblings.clone(),
            confirmed_block_root: self.inclusion.root,
            wtxid_siblings: self.inclusion.wtxid_siblings.clone(),
            coinbase: self.inclusion.coinbase.clone(),
            coinbase_txid_siblings: self.inclusion.coinbase_txid_siblings.clone(),
        }
    }

    fn entries(&self, asset: &[u8; 32]) -> Vec<VoaEntry> {
        self.outputs
            .iter()
            .map(|(vout, commitment)| VoaEntry {
                outpoint: outpoint_key(&self.txid, *vout),
                asset: *asset,
                commitment_hash: commitment_hash_compressed(commitment).expect("real commitment"),
            })
            .collect()
    }
}

fn load_producer(dir: &Path, headers: &[u8], height: u32, display: &str) -> Producer {
    assert!((FIRST_HEIGHT..=LAST_HEIGHT).contains(&height));
    let tx = fs::read(dir.join("transactions").join(format!("{display}.raw"))).expect("raw tx");
    let txid = bitcoin::compute_txid(&tx).expect("well-formed transaction");
    assert_eq!(display_hash(&txid), display);
    let inclusion: Value = serde_json::from_slice(
        &fs::read(dir.join("inclusion").join(format!("{display}.json"))).expect("inclusion"),
    )
    .expect("inclusion JSON");
    assert_eq!(inclusion["height"].as_u64(), Some(height as u64));
    let offset = (height - FIRST_HEIGHT) as usize * 80;
    let header = &headers[offset..offset + 80];
    assert_eq!(
        hex::decode(inclusion["header"].as_str().expect("header hex")).unwrap(),
        header
    );
    let index = u32::try_from(inclusion["tx_index"].as_u64().expect("tx_index"))
        .expect("tx index fits u32");
    assert!(index > 0 && (index as u64) < inclusion["tx_count"].as_u64().expect("tx_count"));
    let inc = Inclusion {
        index,
        root: header[36..68].try_into().unwrap(),
        siblings: hashes(&inclusion, "merkle_siblings"),
        wtxid_siblings: hashes(&inclusion, "wtxid_siblings"),
        coinbase: hex::decode(inclusion["coinbase"].as_str().expect("coinbase")).unwrap(),
        coinbase_txid_siblings: hashes(&inclusion, "coinbase_txid_siblings"),
    };
    Producer {
        height,
        display: display.to_owned(),
        txid,
        tx,
        inclusion: inc,
        asset_inputs: Vec::new(),
        input_commitments: Vec::new(),
        outputs: Vec::new(),
    }
}

struct Fixture {
    asset: [u8; 32],
    headers: Vec<u8>,
    roots: ConfirmedRoots,
    base: BaseLeaves,
    transfers: Vec<Producer>, // topological, with 200 + 58 checkpoint partition
    boundary: Vec<VoaEntry>,
    candidate: VoaEntry,
}

fn fixture() -> &'static Fixture {
    static F: OnceLock<Fixture> = OnceLock::new();
    F.get_or_init(load_fixture)
}

fn load_fixture() -> Fixture {
    let dir =
        PathBuf::from(env::var_os("TACIT_M13_COMPACT_DIR").expect("set TACIT_M13_COMPACT_DIR"));
    verify_bundle(&dir);
    let headers = fs::read(dir.join("headers.bin")).expect("headers.bin");
    assert_eq!(headers.len(), HEADER_COUNT * 80);
    let sources: Value =
        serde_json::from_slice(&fs::read(dir.join("anchor-sources.json")).unwrap()).unwrap();
    for source in [
        "https://blockstream.info/api/block-height/977609",
        "https://mempool.space/api/block-height/977609",
    ] {
        assert_eq!(sources[source].as_str(), Some(TERMINAL));
    }
    let refs: Vec<&[u8]> = headers.chunks_exact(80).collect();
    let anchor = internal_hash(TERMINAL);
    assert_eq!(double_sha256(refs.last().unwrap()), anchor);
    let roots =
        ConfirmedRoots::from_header_chain(&refs, &anchor).expect("anchored 29,368-header chain");
    let rows: Vec<(u32, String)> = fs::read_to_string(dir.join("producers.tsv"))
        .expect("producers.tsv")
        .lines()
        .map(|line| {
            let (h, id) = line.split_once('\t').expect("producer row");
            (h.parse().expect("height"), id.to_owned())
        })
        .collect();
    assert_eq!(rows.len(), 259);
    assert_eq!(rows[0].1, ETCH);
    assert_eq!(
        rows.iter()
            .map(|(height, _)| *height)
            .collect::<HashSet<_>>()
            .len(),
        185
    );
    let mut unique = HashSet::new();
    for (_, id) in &rows {
        assert!(unique.insert(id));
    }
    let etch = load_producer(&dir, &headers, rows[0].0, &rows[0].1);
    assert_eq!(etch.height, FIRST_HEIGHT);
    let asset = bytes32(ASSET);
    let base = BaseLeaves::from_etch(
        &asset,
        &EtchWitness {
            tx: etch.tx.clone(),
            index: etch.inclusion.index,
            siblings: etch.inclusion.siblings.clone(),
            wtxid_siblings: etch.inclusion.wtxid_siblings.clone(),
            coinbase: etch.inclusion.coinbase.clone(),
            coinbase_txid_siblings: etch.inclusion.coinbase_txid_siblings.clone(),
        },
        &roots,
    )
    .expect("authenticated TAC etch");
    let mut transfers: Vec<Producer> = rows[1..]
        .iter()
        .map(|(h, id)| load_producer(&dir, &headers, *h, id))
        .collect();
    assert_eq!(transfers.len(), 258);
    let (c0, _, _) = bitcoin::verify_etch_anchor(&etch.tx, &asset).expect("TAC C0");
    let mut commitments: HashMap<([u8; 32], u32), [u8; 33]> = HashMap::new();
    commitments.insert((etch.txid, 0), c0);
    for p in &mut transfers {
        let env = bitcoin::extract_taproot_envelope(&p.tx).expect("transfer envelope");
        let (id, _, outputs, _) = bitcoin::parse_cxfer_envelope_full(&env).expect("CXFER family");
        assert_eq!(id, asset);
        for (i, commitment) in outputs.iter().enumerate() {
            let vout = canonical_output_vout(env[0], i, outputs.len()).expect("canonical vout");
            assert!(commitments.insert((p.txid, vout), *commitment).is_none());
            p.outputs.push((vout, *commitment));
        }
    }
    let index_by_txid: HashMap<[u8; 32], usize> = transfers
        .iter()
        .enumerate()
        .map(|(i, p)| (p.txid, i))
        .collect();
    for p in &mut transfers {
        let all = bitcoin::extract_inputs(&p.tx).expect("transaction inputs");
        assert!(
            all.len() >= 2 && !commitments.contains_key(&all[0]),
            "non-asset leading vin"
        );
        let env = bitcoin::extract_taproot_envelope(&p.tx).unwrap();
        let end = match bitcoin::axfer_asset_input_count(&env) {
            Some(count) => {
                assert!(1 + count <= all.len());
                1 + count
            }
            None => all.len(),
        };
        p.asset_inputs = all[1..end].to_vec();
        p.input_commitments = p
            .asset_inputs
            .iter()
            .map(|op| *commitments.get(op).expect("producer of each asset input"))
            .collect();
    }
    // Wave-based Kahn sort is independent of producers.tsv's intra-block order. Every source
    // transaction is processed once, and no child precedes an asset-input producer.
    let mut pending: HashSet<usize> = (0..transfers.len()).collect();
    let mut order = Vec::with_capacity(transfers.len());
    while !pending.is_empty() {
        let mut ready: Vec<usize> = pending
            .iter()
            .copied()
            .filter(|&i| {
                transfers[i].asset_inputs.iter().all(|(txid, _)| {
                    index_by_txid
                        .get(txid)
                        .map(|parent| !pending.contains(parent))
                        .unwrap_or(true)
                })
            })
            .collect();
        assert!(!ready.is_empty(), "cycle or missing producer");
        ready.sort_by_key(|&i| (transfers[i].height, transfers[i].display.clone()));
        pending.retain(|i| !ready.contains(i));
        order.extend(ready);
    }
    let mut slots: Vec<Option<Producer>> = transfers.into_iter().map(Some).collect();
    let transfers: Vec<Producer> = order
        .into_iter()
        .map(|i| slots[i].take().unwrap())
        .collect();
    assert_eq!(transfers.last().unwrap().display, CANDIDATE);
    let first: HashSet<[u8; 32]> = transfers[..200].iter().map(|p| p.txid).collect();
    let mut boundary_ops = BTreeSet::new();
    for p in &transfers[200..] {
        for (txid, vout) in &p.asset_inputs {
            if first.contains(txid) {
                boundary_ops.insert((*txid, *vout));
            }
        }
    }
    assert_eq!(boundary_ops.len(), 8, "eight cross-checkpoint anchors");
    let entries: HashMap<[u8; 32], VoaEntry> = transfers[..200]
        .iter()
        .flat_map(|p| p.entries(&asset))
        .map(|e| (e.outpoint, e))
        .collect();
    let boundary: Vec<VoaEntry> = boundary_ops
        .iter()
        .map(|(txid, vout)| {
            *entries
                .get(&outpoint_key(txid, *vout))
                .expect("boundary output")
        })
        .collect();
    let candidate = transfers
        .last()
        .unwrap()
        .entries(&asset)
        .into_iter()
        .find(|e| e.outpoint == outpoint_key(&internal_hash(CANDIDATE), 1))
        .expect("candidate vout 1");
    let pinned_commitment: [u8; 33] = hex::decode(CANDIDATE_COMMITMENT)
        .unwrap()
        .try_into()
        .unwrap();
    assert_eq!(
        transfers
            .last()
            .unwrap()
            .outputs
            .iter()
            .find(|(v, _)| *v == 1)
            .unwrap()
            .1,
        pinned_commitment
    );
    Fixture {
        asset,
        headers,
        roots,
        base,
        transfers,
        boundary,
        candidate,
    }
}

fn cp(
    p: &[Producer],
    sink: ([u8; 32], u32),
    anchors: Vec<provenance_voa::AnchorWitness>,
) -> Checkpoint {
    Checkpoint {
        sink_txid: sink.0,
        sink_vout: sink.1,
        prov: p.iter().map(Producer::witness).collect(),
        anchors,
    }
}

#[test]
#[ignore = "requires TACIT_M13_COMPACT_DIR and authentic compact mainnet evidence"]
fn authentic_258_transfer_lineage_crosses_two_checkpoints() {
    let f = fixture();
    let consumed = ImtAccumulator::new(); // local test anchor gate; no live spend-status claim
    let consumed_root = consumed_root(&consumed);
    let mut mirror = VoaAccumulator::new();
    let mut state = VoaState::genesis();
    let first_entries: Vec<VoaEntry> = f.transfers[..200]
        .iter()
        .flat_map(|p| p.entries(&f.asset))
        .collect();
    let w1 = mirror.fold_witnesses(&first_entries);
    let anchors: Vec<_> = f
        .boundary
        .iter()
        .map(|e| {
            mirror
                .anchor_witness(e, &consumed)
                .expect("boundary in checkpoint 1 VOA")
        })
        .collect();
    let second_entries: Vec<VoaEntry> = f.transfers[200..]
        .iter()
        .flat_map(|p| p.entries(&f.asset))
        .collect();
    let w2 = mirror.fold_witnesses(&second_entries);
    let first_sink = f.boundary[0].outpoint;
    let (first_txid, first_vout) = f.transfers[..200]
        .iter()
        .flat_map(|p| p.outputs.iter().map(move |(vout, _)| (p.txid, *vout)))
        .find(|(id, vout)| outpoint_key(id, *vout) == first_sink)
        .expect("first sink");
    let checkpoints = [
        cp(&f.transfers[..200], (first_txid, first_vout), vec![]),
        cp(&f.transfers[200..], (internal_hash(CANDIDATE), 1), anchors),
    ];
    let inserted = apply_checkpoints(
        &mut state,
        &f.asset,
        &f.base,
        &consumed_root,
        &checkpoints,
        &[w1, w2],
        &BatchBudget::default(),
        &f.roots,
    )
    .expect("both authentic checkpoints");
    assert_eq!(
        inserted as usize,
        first_entries.len() + second_entries.len()
    );
    assert_eq!(state, mirror.state());
    assert_eq!(state.count, inserted + 1);
    assert_eq!(f.candidate.asset, f.asset);
    assert_eq!(
        f.candidate.outpoint,
        outpoint_key(&internal_hash(CANDIDATE), 1)
    );
    let final_anchor = mirror
        .anchor_witness(&f.candidate, &consumed)
        .expect("candidate VOA member in test state");
    assert_eq!(
        verify_anchors(&f.asset, &state.root, &consumed_root, &[final_anchor]).unwrap(),
        vec![(f.candidate.outpoint, f.candidate.commitment_hash)]
    );
}

#[test]
#[ignore = "requires TACIT_M13_COMPACT_DIR and authentic compact mainnet evidence"]
fn corrupted_witness_and_inclusion_are_refused() {
    let f = fixture();
    let root = VoaState::genesis().root;
    let consumed = consumed_root(&ImtAccumulator::new());
    let first = &f.transfers[0];
    let mut bad_witness = cp(&f.transfers[..1], (first.txid, first.outputs[0].0), vec![]);
    let marker = bad_witness.prov[0]
        .tx
        .windows(5)
        .position(|w| w == b"TACIT")
        .expect("TACIT witness marker");
    bad_witness.prov[0].tx[marker + 12] ^= 1;
    assert_eq!(
        bitcoin::compute_txid(&bad_witness.prov[0].tx),
        Some(first.txid),
        "only witness changed"
    );
    assert!(
        verify_checkpoint(&f.asset, &f.base, &root, &consumed, &bad_witness, &f.roots).is_err()
    );
    let mut bad_path = cp(&f.transfers[..1], (first.txid, first.outputs[0].0), vec![]);
    bad_path.prov[0].merkle_siblings[0][0] ^= 1;
    assert!(verify_checkpoint(&f.asset, &f.base, &root, &consumed, &bad_path, &f.roots).is_err());
}

#[test]
#[ignore = "requires TACIT_M13_COMPACT_DIR and authentic compact mainnet evidence"]
fn corrupted_ancestry_and_boundary_anchor_are_refused() {
    let f = fixture();
    let mut headers = f.headers.clone();
    headers[80 * 100 + 36] ^= 1;
    let refs: Vec<&[u8]> = headers.chunks_exact(80).collect();
    assert!(ConfirmedRoots::from_header_chain(&refs, &internal_hash(TERMINAL)).is_none());
    let consumed = ImtAccumulator::new();
    let consumed_root = consumed_root(&consumed);
    let mut mirror = VoaAccumulator::new();
    let first_entries: Vec<VoaEntry> = f.transfers[..200]
        .iter()
        .flat_map(|p| p.entries(&f.asset))
        .collect();
    mirror.fold_witnesses(&first_entries);
    let mut anchors: Vec<_> = f
        .boundary
        .iter()
        .map(|e| mirror.anchor_witness(e, &consumed).unwrap())
        .collect();
    anchors[0].voa_path[0][0] ^= 1;
    let bad_cp = cp(&f.transfers[200..], (internal_hash(CANDIDATE), 1), anchors);
    assert!(verify_checkpoint(
        &f.asset,
        &f.base,
        &mirror.state().root,
        &consumed_root,
        &bad_cp,
        &f.roots
    )
    .is_err());
}
