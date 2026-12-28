//! Native mainnet A2 replay at the historical pool start. External evidence is pinned, never embedded.
//! The empty shared consumed set is an explicit research assumption; this is not recovery authorization.

use btc_pool_fold::envelope::{input_envelope, parse_shield, parse_spend, parse_tx};
use btc_pool_fold::fold::envelope_publics;
use btc_pool_fold::{ConfirmedBlocks, ImtInsert, PoolVerifier};
use btc_pool_scan::{
    apply_with_policy, carrier_pool_envelopes, AggregatePolicy, Consumed, Context, Decision,
    EventWitness, ExitInsert, InputWitness, Member, NfWitness, Outcome, ScanBlock, ScanError,
    ScanState, Step,
};
use btc_pool_zk_core::boundary;
use cxfer_core::bitcoin::{self, double_sha256};
use cxfer_core::burn_deposit::ProvenanceWitness;
use cxfer_core::{
    canonical_output_vout, commitment_hash_compressed, imt_leaf, outpoint_key, sha256,
    ImtAccumulator,
};
use provenance_voa::{
    consumed_root, merkle_path, verify_anchors, BaseLeaves, BatchBudget, Checkpoint,
    ConfirmedRoots, EtchWitness, VoaAccumulator, VoaEntry, VoaFoldWitness,
};
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::env;
use std::fs;
use std::path::{Component, Path, PathBuf};

const COMPACT_MANIFEST: &str = "6403b27b0c5a1f5c36de9aaef9675023ed0a2c3eb492df3ed025d699cdc74dd5";
const FRAMED_MANIFEST: &str = "ab1c85ba86699ce4260bd12944e73a3de0235f5cc22e27cb2629b1a206b7159b";
const ASSET: &str = "f0bbe868af10c6c67652a99709bf32048d1aa7194efe3e9a1ef1bde43f94762b";
const ETCH: &str = "e2d10be19c2b73b86e14be99dc237a3d999ba3dfbe6f3e3714590acee2ca481e";
const SHIELD_INPUT: &str = "09e57853020b9ac4386d6deca46410d9ab488ab77c796d001d81bbcfc592615e";
const EXIT: &str = "f0bc06434201cd037874ec53907ab59f45091e9b8bd74fe82c8ece7a1851607d";
const TERMINAL: &str = "000000000000000000009e27f2e39ab29331136e2c995671931be94fbcace4f6";
const ETCH_HEIGHT: u32 = 948_242;
const START: u32 = 969_026;
const SHIELD_HEIGHT: u32 = 969_148;
const EXIT_HEIGHT: u32 = 969_170;
const LAST: u32 = 969_182;
const COMPACT_LAST: u32 = 977_609;
const TOTAL_TXS: usize = 708_209;

fn h32(s: &str) -> [u8; 32] {
    hex::decode(s).unwrap().try_into().unwrap()
}
fn internal(s: &str) -> [u8; 32] {
    let mut h = h32(s);
    h.reverse();
    h
}
fn display(h: &[u8; 32]) -> String {
    let mut x = *h;
    x.reverse();
    hex::encode(x)
}
fn hashes(v: &Value, name: &str) -> Vec<[u8; 32]> {
    v[name]
        .as_array()
        .expect("hash array")
        .iter()
        .map(|x| h32(x.as_str().expect("hash")))
        .collect()
}
fn get_u32(bytes: &[u8], pos: &mut usize) -> u32 {
    let end = (*pos).checked_add(4).expect("frame position");
    let x = u32::from_le_bytes(
        bytes
            .get(*pos..end)
            .expect("truncated frame")
            .try_into()
            .unwrap(),
    );
    *pos = end;
    x
}

/// Locate one byte of the decoded envelope in the actual Taproot leaf script.
/// The payload is split into script pushes, so a long Halo2 proof is not a
/// contiguous byte slice of the serialized transaction.
fn script_payload_byte(script: &[u8], envelope: &[u8], target: usize) -> usize {
    assert_eq!(
        btc_pool_fold::envelope::decode_envelope_script(script).as_deref(),
        Some(envelope)
    );
    assert!(target < envelope.len());
    assert_eq!(script[0], 32);
    assert_eq!(&script[33..36], &[0xac, 0x00, 0x63]);
    let mut pos = 36usize;
    let mut push = 0usize;
    let mut logical = 0usize;
    let mut found = None;
    while pos < script.len() && script[pos] != 0x68 {
        let op = script[pos];
        pos += 1;
        let len = match op {
            0 => 0,
            1..=75 => op as usize,
            0x4c => {
                let n = script[pos] as usize;
                pos += 1;
                n
            }
            0x4d => {
                let n = u16::from_le_bytes(script[pos..pos + 2].try_into().unwrap()) as usize;
                pos += 2;
                n
            }
            _ => panic!("noncanonical envelope push"),
        };
        let start = pos;
        let end = start.checked_add(len).expect("script push length");
        let bytes = script.get(start..end).expect("complete script push");
        match push {
            0 => assert_eq!(bytes, b"TACIT"),
            1 => assert_eq!(bytes, &[1]),
            _ => {
                if (logical..logical + len).contains(&target) {
                    assert!(found.is_none(), "ambiguous payload byte");
                    found = Some(start + target - logical);
                }
                logical += len;
            }
        }
        pos = end;
        push += 1;
    }
    assert_eq!(script.get(pos), Some(&0x68));
    assert_eq!(pos + 1, script.len());
    assert_eq!(logical, envelope.len());
    let offset = found.expect("target belongs to a payload push");
    assert_eq!(script[offset], envelope[target]);
    offset
}

fn verify_compact(dir: &Path) {
    let bytes = fs::read(dir.join("SHA256SUMS")).expect("compact SHA256SUMS");
    assert_eq!(hex::encode(sha256(&bytes)), COMPACT_MANIFEST);
    let mut seen = HashSet::new();
    for line in std::str::from_utf8(&bytes).unwrap().lines() {
        let (sum, rel) = line.split_once("  ./").expect("manifest row");
        assert!(Path::new(rel)
            .components()
            .all(|x| matches!(x, Component::Normal(_))));
        assert!(seen.insert(rel.to_owned()));
        assert_eq!(
            hex::encode(sha256(&fs::read(dir.join(rel)).expect("compact file"))),
            sum,
            "{rel}"
        );
    }
    assert_eq!(seen.len(), 96);
}

struct Inclusion {
    index: u32,
    siblings: Vec<[u8; 32]>,
    wtxid_siblings: Vec<[u8; 32]>,
    coinbase: Vec<u8>,
    coinbase_txid_siblings: Vec<[u8; 32]>,
    root: [u8; 32],
}

struct Producer {
    height: u32,
    id: String,
    tx: Vec<u8>,
    txid: [u8; 32],
    inclusion: Inclusion,
    inputs: Vec<([u8; 32], u32)>,
    commitments: Vec<[u8; 33]>,
    outputs: Vec<(u32, [u8; 33])>,
}

impl Producer {
    fn witness(&self) -> ProvenanceWitness {
        ProvenanceWitness {
            tx: self.tx.clone(),
            input_commitments: self.commitments.clone(),
            output_vouts: self.outputs.iter().map(|(v, _)| *v).collect(),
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
    fn entries(&self, asset: [u8; 32]) -> Vec<VoaEntry> {
        self.outputs
            .iter()
            .map(|(v, c)| VoaEntry {
                outpoint: outpoint_key(&self.txid, *v),
                asset,
                commitment_hash: commitment_hash_compressed(c).expect("producer commitment"),
            })
            .collect()
    }
}

fn producer(dir: &Path, headers: &[u8], height: u32, id: &str) -> Producer {
    assert!((ETCH_HEIGHT..=SHIELD_HEIGHT - 1).contains(&height));
    let tx = fs::read(dir.join("transactions").join(format!("{id}.raw"))).expect("producer tx");
    let txid = bitcoin::compute_txid(&tx).expect("producer format");
    assert_eq!(display(&txid), id);
    let inc: Value = serde_json::from_slice(
        &fs::read(dir.join("inclusion").join(format!("{id}.json"))).unwrap(),
    )
    .unwrap();
    assert_eq!(inc["height"].as_u64(), Some(height as u64));
    let header = &headers[((height - ETCH_HEIGHT) as usize) * 80..][..80];
    assert_eq!(
        hex::decode(inc["header"].as_str().unwrap()).unwrap(),
        header
    );
    let index = u32::try_from(inc["tx_index"].as_u64().unwrap()).unwrap();
    assert!(index > 0 && (index as u64) < inc["tx_count"].as_u64().unwrap());
    Producer {
        height,
        id: id.into(),
        tx,
        txid,
        inclusion: Inclusion {
            index,
            siblings: hashes(&inc, "merkle_siblings"),
            wtxid_siblings: hashes(&inc, "wtxid_siblings"),
            coinbase: hex::decode(inc["coinbase"].as_str().unwrap()).unwrap(),
            coinbase_txid_siblings: hashes(&inc, "coinbase_txid_siblings"),
            root: header[36..68].try_into().unwrap(),
        },
        inputs: vec![],
        commitments: vec![],
        outputs: vec![],
    }
}

struct Evidence {
    framed: PathBuf,
    frame_sums: Vec<[u8; 32]>,
    blocks: ConfirmedBlocks,
    roots: ConfirmedRoots, // through 969147, never a same-block checkpoint root
    base: BaseLeaves,
    producers: Vec<Producer>, // topological 45-transfer lineage
    entries: Vec<VoaEntry>,
    shield_commitment: [u8; 33],
}

impl Evidence {
    fn new() -> Self {
        let root =
            PathBuf::from(env::var_os("TACIT_M14_EVIDENCE_DIR").expect("TACIT_M14_EVIDENCE_DIR"));
        let framed =
            PathBuf::from(env::var_os("TACIT_M14_FRAMED_DIR").expect("TACIT_M14_FRAMED_DIR"));
        let compact = root.join("compact");
        verify_compact(&compact);
        let manifest = fs::read(root.join("framed-blocks.sha256")).expect("framed manifest");
        assert_eq!(hex::encode(sha256(&manifest)), FRAMED_MANIFEST);
        let lines: Vec<_> = std::str::from_utf8(&manifest).unwrap().lines().collect();
        assert_eq!(lines.len(), (LAST - START + 1) as usize);
        let frame_sums = lines
            .iter()
            .enumerate()
            .map(|(i, line)| {
                let (sum, file) = line.split_once("  ").expect("framed row");
                assert_eq!(file, format!("{}.bin", START + i as u32));
                h32(sum)
            })
            .collect();
        let headers = fs::read(compact.join("headers.bin")).expect("headers.bin");
        assert_eq!(
            headers.len(),
            ((COMPACT_LAST - ETCH_HEIGHT + 1) as usize) * 80
        );
        let start = ((START - ETCH_HEIGHT) as usize) * 80;
        let end = ((LAST - ETCH_HEIGHT + 1) as usize) * 80;
        let pool_headers: Vec<&[u8]> = headers[start..end].chunks_exact(80).collect();
        assert_eq!(
            double_sha256(pool_headers.last().unwrap()),
            internal(TERMINAL)
        );
        let blocks = ConfirmedBlocks::from_header_chain(&pool_headers, &internal(TERMINAL), START)
            .expect("authenticated consecutive pool headers");
        let pre_end = ((SHIELD_HEIGHT - ETCH_HEIGHT) as usize) * 80;
        let pre_headers: Vec<&[u8]> = headers[..pre_end].chunks_exact(80).collect();
        let pre_tip = double_sha256(pre_headers.last().unwrap());
        let roots = ConfirmedRoots::from_header_chain(&pre_headers, &pre_tip)
            .expect("etch-to-pre-shield ancestry");
        // The checkpoint's terminal header is the same byte sequence authenticated by the
        // longer chain to the externally supplied 969182 tip.
        let rows: Vec<(u32, String)> = fs::read_to_string(compact.join("producers.tsv"))
            .unwrap()
            .lines()
            .map(|r| {
                let (h, id) = r.split_once('\t').unwrap();
                (h.parse().unwrap(), id.into())
            })
            .collect();
        assert_eq!(rows.len(), 46);
        assert_eq!(rows[0].1, ETCH);
        assert_eq!(
            rows.iter().map(|(_, id)| id).collect::<HashSet<_>>().len(),
            46
        );
        let etch = producer(&compact, &headers, rows[0].0, &rows[0].1);
        assert_eq!(etch.height, ETCH_HEIGHT);
        let asset = h32(ASSET);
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
        .expect("authentic TAC etch");
        let (c0, authority, _) = bitcoin::verify_etch_anchor(&etch.tx, &asset).unwrap();
        assert_eq!(authority, [0; 32], "TAC fixed supply");
        let mut producers: Vec<Producer> = rows[1..]
            .iter()
            .map(|(h, id)| producer(&compact, &headers, *h, id))
            .collect();
        let mut output_map: HashMap<([u8; 32], u32), [u8; 33]> = HashMap::new();
        output_map.insert((etch.txid, 0), c0);
        for p in &mut producers {
            let env = bitcoin::extract_taproot_envelope(&p.tx).expect("producer envelope");
            let (id, _, cs, _) = bitcoin::parse_cxfer_envelope_full(&env).expect("CXFER");
            assert_eq!(id, asset);
            for (i, c) in cs.iter().enumerate() {
                let v = canonical_output_vout(env[0], i, cs.len()).expect("canonical vout");
                assert!(output_map.insert((p.txid, v), *c).is_none());
                p.outputs.push((v, *c));
            }
        }
        let index: HashMap<[u8; 32], usize> = producers
            .iter()
            .enumerate()
            .map(|(i, p)| (p.txid, i))
            .collect();
        for p in &mut producers {
            let all = bitcoin::extract_inputs(&p.tx).expect("producer inputs");
            assert_eq!(all.len(), 2, "one BTC commit vin and one TAC vin");
            assert!(!output_map.contains_key(&all[0]));
            p.inputs = all[1..].to_vec();
            p.commitments = p
                .inputs
                .iter()
                .map(|op| *output_map.get(op).expect("ancestor output"))
                .collect();
        }
        let mut pending: HashSet<usize> = (0..producers.len()).collect();
        let mut order = vec![];
        while !pending.is_empty() {
            let mut ready: Vec<usize> = pending
                .iter()
                .copied()
                .filter(|i| {
                    producers[*i]
                        .inputs
                        .iter()
                        .all(|(id, _)| index.get(id).map(|j| !pending.contains(j)).unwrap_or(true))
                })
                .collect();
            assert!(!ready.is_empty(), "cyclic ancestry");
            ready.sort_by_key(|i| (producers[*i].height, producers[*i].id.clone()));
            pending.retain(|i| !ready.contains(i));
            order.extend(ready);
        }
        let mut slots: Vec<Option<Producer>> = producers.into_iter().map(Some).collect();
        let producers: Vec<Producer> = order
            .into_iter()
            .map(|i| slots[i].take().unwrap())
            .collect();
        assert_eq!(producers.len(), 45);
        assert_eq!(producers.last().unwrap().id, SHIELD_INPUT);
        let entries: Vec<VoaEntry> = producers.iter().flat_map(|p| p.entries(asset)).collect();
        let shield_commitment = *output_map
            .get(&(internal(SHIELD_INPUT), 0))
            .expect("shield input commitment");
        assert!(entries
            .iter()
            .any(|e| e.outpoint == outpoint_key(&internal(SHIELD_INPUT), 0)));
        Self {
            framed,
            frame_sums,
            blocks,
            roots,
            base,
            producers,
            entries,
            shield_commitment,
        }
    }

    fn frame(&self, height: u32) -> ScanBlock {
        let i = usize::try_from(height.checked_sub(START).expect("height below start")).unwrap();
        assert!(i < self.frame_sums.len());
        let path = self.framed.join(format!("{height}.bin"));
        assert!(
            fs::metadata(&path).expect("framed block").len() <= 8 << 20,
            "oversized framed block"
        );
        let bytes = fs::read(path).expect("framed block");
        assert_eq!(
            sha256(&bytes),
            self.frame_sums[i],
            "framed block checksum at {height}"
        );
        let mut pos = 0usize;
        let count = get_u32(&bytes, &mut pos) as usize;
        assert!(count > 0 && count <= 100_000);
        let mut txs = Vec::with_capacity(count);
        for _ in 0..count {
            let len = get_u32(&bytes, &mut pos) as usize;
            assert!(len > 0 && len <= 4_000_000);
            let end = pos.checked_add(len).unwrap();
            txs.push(bytes.get(pos..end).expect("truncated transaction").to_vec());
            pos = end;
        }
        assert_eq!(pos, bytes.len(), "trailing framed bytes");
        ScanBlock {
            height,
            txs,
            witnesses: vec![],
        }
    }

    fn checkpoint(&self) -> Checkpoint {
        Checkpoint {
            sink_txid: internal(SHIELD_INPUT),
            sink_vout: 0,
            prov: self.producers.iter().map(Producer::witness).collect(),
            anchors: vec![],
        }
    }
}

fn imt_insert_witness(acc: &ImtAccumulator, key: &[u8; 32]) -> ImtInsert {
    let (i, low, next) = acc.non_membership_low(key).expect("fresh key");
    let leaves: Vec<[u8; 32]> = acc.links().iter().map(|(a, b)| imt_leaf(a, b)).collect();
    let mut interim = leaves.clone();
    interim[i] = imt_leaf(&low, key);
    ImtInsert {
        low_value: low,
        low_next: next,
        low_index: i as u64,
        low_path: merkle_path(&leaves, i as u64),
        new_path: merkle_path(&interim, leaves.len() as u64),
    }
}

fn copy_imt(a: &ImtAccumulator) -> ImtAccumulator {
    let mut b = ImtAccumulator::new();
    for (key, _) in a.links().iter().skip(1) {
        b.insert(key);
    }
    b
}

struct Mirror {
    voa: VoaAccumulator,
    consumed: ImtAccumulator,
    nullifiers: ImtAccumulator,
    exit: Option<VoaEntry>,
    leaves: u64,
    shields: usize,
    spends: usize,
}

impl Mirror {
    fn new() -> Self {
        Self {
            voa: VoaAccumulator::new(),
            consumed: ImtAccumulator::new(),
            nullifiers: ImtAccumulator::new(),
            exit: None,
            leaves: 0,
            shields: 0,
            spends: 0,
        }
    }
    fn fork(&self) -> Self {
        Self {
            voa: self.voa.clone(),
            consumed: copy_imt(&self.consumed),
            nullifiers: copy_imt(&self.nullifiers),
            exit: self.exit,
            leaves: self.leaves,
            shields: self.shields,
            spends: self.spends,
        }
    }
    fn member(&self, e: &VoaEntry, commitment: [u8; 33]) -> Member {
        match self.voa.fold_witness(e) {
            VoaFoldWitness::Present { next, index, path } => Member {
                asset: e.asset,
                commitment,
                next,
                index,
                path,
            },
            _ => panic!("shield input is not in authenticated checkpoint VOA"),
        }
    }
    /// Build witnesses from the current verified mirror and the block's actual carriers.
    /// Changes are speculative until A2 accepts the complete block and its decisions are checked.
    fn plan(&mut self, txs: &[Vec<u8>], evidence: &Evidence) -> Vec<EventWitness> {
        let mut witnesses = vec![];
        for raw in txs.iter().skip(1) {
            // The scanner remains authoritative for discovery. This filter only saves parsing
            // unrelated transactions while constructing witnesses; any missed event makes A2 fail.
            if !raw.windows(5).any(|w| w == b"TACIT") {
                continue;
            }
            let Some(tx) = parse_tx(raw) else { continue };
            let (_, items) = carrier_pool_envelopes(&tx);
            let txid = bitcoin::compute_txid(raw).expect("carrier txid");
            for (vin, env) in items {
                match env[0] {
                    0x6c if vin == 0 => {
                        let Some(sh) = parse_shield(&env) else {
                            continue;
                        };
                        assert_eq!(sh.asset, h32(ASSET));
                        assert_eq!(sh.n_in, 1, "one authentic shield input");
                        let (parent, vout, _) = &tx.inputs[1];
                        assert_eq!((*parent, *vout), (internal(SHIELD_INPUT), 0));
                        let key = outpoint_key(parent, *vout);
                        let entry = evidence
                            .entries
                            .iter()
                            .find(|e| e.outpoint == key)
                            .expect("authenticated shield producer");
                        let member = self.member(entry, evidence.shield_commitment);
                        let insert = imt_insert_witness(&self.consumed, &key);
                        witnesses.push(EventWitness::Shield {
                            inputs: vec![InputWitness::Voa {
                                member,
                                consumed: Consumed::Fresh(insert),
                            }],
                        });
                        self.consumed.insert(&key);
                        self.leaves += sh.outputs.len() as u64;
                        self.shields += 1;
                    }
                    0x6d => {
                        let Some(sp) = parse_spend(&env) else {
                            continue;
                        };
                        assert_eq!(sp.asset, h32(ASSET));
                        let mut nfs = vec![];
                        for nf in &sp.nullifiers {
                            let insert = imt_insert_witness(&self.nullifiers, nf);
                            nfs.push(NfWitness::Fresh(insert));
                            self.nullifiers.insert(nf);
                        }
                        let exit = sp.exit.as_ref().map(|x| {
                            let commitment = boundary::parse(&x.boundary)
                                .expect("parsed exit boundary")
                                .c_secp;
                            let entry = VoaEntry {
                                outpoint: outpoint_key(&txid, x.vout),
                                asset: sp.asset,
                                commitment_hash: commitment_hash_compressed(&commitment)
                                    .expect("exit commitment"),
                            };
                            let w = self.voa.fold_witness(&entry);
                            self.voa.record(&entry);
                            assert!(self.exit.replace(entry).is_none(), "one candidate exit");
                            ExitInsert(w)
                        });
                        witnesses.push(EventWitness::Spend {
                            nullifiers: nfs,
                            exit,
                        });
                        self.leaves += sp.outputs.len() as u64;
                        self.spends += 1;
                    }
                    _ => {} // scanner must independently reject or halt any extra envelope
                }
            }
        }
        witnesses
    }
}

fn verifier() -> PoolVerifier {
    PoolVerifier::from_pinned_artifacts(
        include_bytes!("../../btc-pool-halo2/artifacts/params-k13.bin"),
        include_bytes!("../../btc-pool-halo2/artifacts/vk.bin"),
    )
    .expect("pinned mainnet Halo2 verifier artifacts")
}

fn ctx<'a>(e: &'a Evidence, v: &'a PoolVerifier) -> Context<'a> {
    Context {
        blocks: &e.blocks,
        verifier: v,
        checkpoint_asset: h32(ASSET),
        base: &e.base,
        roots: &e.roots,
        budget: BatchBudget::default(),
    }
}

fn initialized() -> (ScanState, Mirror) {
    // Pool genesis at the configured mainnet start, before any pool event. The empty
    // shared consumed set is assumed, not authenticated from Ethereum history.
    // activation=None retains the historical acceptance rule; it is distinct from
    // the successor-rule activation field and does not enable a production successor.
    let s = ScanState::genesis(START, consumed_root(&ImtAccumulator::new()), 1, None);
    let m = Mirror::new();
    assert_eq!(s.next_height, START);
    check_mirror(&s, &m);
    (s, m)
}

fn apply_pre_shield_checkpoint(
    state: &mut ScanState,
    mirror: &mut Mirror,
    evidence: &Evidence,
    context: &Context,
) {
    assert_eq!(
        state.next_height, SHIELD_HEIGHT,
        "all preceding blocks replayed"
    );
    check_mirror(state, mirror);
    let target = evidence
        .entries
        .iter()
        .find(|entry| entry.outpoint == outpoint_key(&internal(SHIELD_INPUT), 0))
        .expect("shield input in checkpoint lineage");
    assert_eq!(state.voa, provenance_voa::VoaState::genesis());
    assert!(
        matches!(
            mirror.voa.fold_witness(target),
            VoaFoldWitness::Insert { .. }
        ),
        "shield input absent from the authenticated VOA before folding"
    );
    assert!(
        evidence.producers.iter().all(|p| p.height < SHIELD_HEIGHT),
        "every checkpoint producer predates the shield block"
    );

    let mut planned = mirror.fork();
    let fold = planned.voa.fold_witnesses(&evidence.entries);
    let cursor = state.next_height;
    let report = apply_with_policy(
        state,
        context,
        &[Step::Checkpoint {
            cp: evidence.checkpoint(),
            fold,
        }],
        AggregatePolicy::HaltAlways,
    )
    .expect("pre-shield authentic checkpoint");
    assert_eq!((report.checkpoints, report.blocks), (1, 0));
    assert_eq!(
        state.next_height, cursor,
        "checkpoint does not advance the block cursor"
    );
    check_mirror(state, &planned);
    let anchor = planned
        .voa
        .anchor_witness(target, &planned.consumed)
        .expect("shield input member after checkpoint");
    assert_eq!(
        verify_anchors(
            &h32(ASSET),
            &state.voa.root,
            &state.consumed_root,
            &[anchor]
        )
        .expect("authenticated shield input membership"),
        vec![(target.outpoint, target.commitment_hash)]
    );
    *mirror = planned;
}

fn check_mirror(s: &ScanState, m: &Mirror) {
    assert_eq!(s.voa, m.voa.state(), "authenticated VOA/mirror agreement");
    assert_eq!(s.consumed_root, m.consumed.root(), "shared consumed root");
    assert_eq!(s.consumed_slots, m.consumed.links().len() as u64);
    assert_eq!(s.nf_root, m.nullifiers.root(), "nullifier root");
    assert_eq!(s.nf_slots, m.nullifiers.links().len() as u64);
    assert_eq!(s.tree.size, m.leaves, "accepted note leaves");
}

const EXPECTED: [(u32, u32, u32, u8, &str); 6] = [
    (
        969148,
        362,
        0,
        0x6c,
        "2556426c6dd2a320794e57824954ca399d512ab894937e38e0567d6fc0c9cfe3",
    ),
    (
        969161,
        879,
        0,
        0x6d,
        "1c6e2089203e2c17e2588bab244b83bc0ee02efc201dc99167a8f8dbc6db5f75",
    ),
    (EXIT_HEIGHT, 1178, 0, 0x6d, EXIT),
    (
        969175,
        4493,
        0,
        0x6d,
        "f0135eb591df5a1e77c538564b1612a26587274bf3c2da210cb9bc10ba6840cd",
    ),
    (
        969175,
        4497,
        0,
        0x6d,
        "f54c691516ff51ebaf6ea9151bd30972b0261a471070f63b4ccf1ed306538db4",
    ),
    (
        969178,
        1792,
        0,
        0x6d,
        "e78409601f16d420ca919a24841864c7b35bfb65475a6c61acb853aab74df8ac",
    ),
];

fn check_decision(d: &Decision, txs: &[Vec<u8>], nth: usize) {
    let (height, index, vin, opcode, id) = EXPECTED[nth];
    assert_eq!(
        (d.height, d.tx_index, d.vin, d.opcode),
        (height, index, vin, opcode)
    );
    assert_eq!(
        display(&bitcoin::compute_txid(&txs[index as usize]).unwrap()),
        id
    );
    assert_eq!(
        d.outcome,
        Outcome::Accepted,
        "authentic event refused: {d:?}"
    );
    assert_eq!(d.backed, if opcode == 0x6c { Some(true) } else { None });
}

fn scan_spends(txs: &[Vec<u8>], exit: &[u8; 32]) {
    for tx in txs {
        for (parent, vout) in bitcoin::extract_inputs(tx).expect("complete block tx inputs") {
            assert_ne!(
                (parent, vout),
                (*exit, 0),
                "candidate exit spent before fixed terminal"
            );
        }
    }
}

#[test]
#[ignore = "requires TACIT_M14_EVIDENCE_DIR and TACIT_M14_FRAMED_DIR on WSL"]
fn authentic_mainnet_backing_and_credited_exit() {
    let evidence = Evidence::new();
    let verifier = verifier();
    let (mut state, mut mirror) = initialized();
    let context = ctx(&evidence, &verifier);
    let mut decisions = 0usize;
    let mut transactions = 0usize;
    let mut credited = 0usize;
    let mut unbacked = 0usize;
    let exit_txid = internal(EXIT);
    for height in START..=LAST {
        if height == SHIELD_HEIGHT {
            assert_eq!(
                decisions, 0,
                "no earlier pool event needed future VOA state"
            );
            apply_pre_shield_checkpoint(&mut state, &mut mirror, &evidence, &context);
        }
        let mut block = evidence.frame(height);
        let mut planned = mirror.fork();
        block.witnesses = planned.plan(&block.txs, &evidence);
        let step = Step::Block(block);
        let report = apply_with_policy(
            &mut state,
            &context,
            std::slice::from_ref(&step),
            AggregatePolicy::HaltAlways,
        )
        .expect("complete authenticated mainnet block");
        assert_eq!((report.blocks, report.checkpoints), (1, 0));
        let Step::Block(block) = &step else {
            unreachable!()
        };
        transactions += block.txs.len();
        for d in &report.decisions {
            assert!(decisions < EXPECTED.len(), "unexpected pool envelope {d:?}");
            check_decision(d, &block.txs, decisions);
            decisions += 1;
        }
        credited += report.credited_exits;
        unbacked += report.unbacked_exits;
        mirror = planned; // only after A2 verified the block and expected decisions
        check_mirror(&state, &mirror);
        scan_spends(&block.txs, &exit_txid); // every transaction, not the preliminary event inventory
        assert_eq!(state.next_height, height + 1);
    }
    assert_eq!(transactions, TOTAL_TXS);
    assert_eq!(decisions, EXPECTED.len());
    assert_eq!((mirror.shields, mirror.spends), (1, 5));
    assert_eq!((credited, unbacked), (1, 0));
    assert_eq!(state.next_height, LAST + 1);
    assert_eq!(state.start_height, START);
    assert_eq!(
        state.activation, None,
        "historical rule, not a successor activation"
    );
    assert!(!state.is_latched(&h32(ASSET)) && state.latched.is_empty());
    assert!(
        mirror.nullifiers.links().len() > 1,
        "accepted fresh nullifiers"
    );
    let entry = mirror.exit.expect("one credited exit");
    assert_eq!(entry.outpoint, outpoint_key(&exit_txid, 0));
    assert_eq!(entry.asset, h32(ASSET));
    let anchor = mirror
        .voa
        .anchor_witness(&entry, &mirror.consumed)
        .expect("fresh exit VOA membership");
    assert_eq!(
        verify_anchors(
            &h32(ASSET),
            &state.voa.root,
            &state.consumed_root,
            &[anchor]
        )
        .unwrap(),
        vec![(entry.outpoint, entry.commitment_hash)]
    );
}

fn invalid_preserves_state(
    state: &mut ScanState,
    context: &Context,
    block: ScanBlock,
    reason: &str,
) {
    let before = state.clone();
    match apply_with_policy(
        state,
        context,
        &[Step::Block(block)],
        AggregatePolicy::HaltAlways,
    ) {
        Err(ScanError::Invalid(m)) => assert!(m.contains(reason), "expected {reason}, got {m}"),
        other => panic!("expected invalid {reason}, got {other:?}"),
    }
    assert_eq!(*state, before, "invalid block must roll back state");
}

#[test]
#[ignore = "requires TACIT_M14_EVIDENCE_DIR and TACIT_M14_FRAMED_DIR on WSL"]
fn omitted_block_and_corrupted_backing_proof_or_nullifier_are_refused() {
    let evidence = Evidence::new();
    let verifier = verifier();
    let (mut state, mut mirror) = initialized();
    let context = ctx(&evidence, &verifier);
    let mut decisions = 0usize;
    for height in START..=969_161 {
        if height == SHIELD_HEIGHT {
            assert_eq!(
                decisions, 0,
                "no earlier pool event needed future VOA state"
            );
            apply_pre_shield_checkpoint(&mut state, &mut mirror, &evidence, &context);
        }
        if height == START + 1 {
            let skipped = evidence.frame(START + 2);
            invalid_preserves_state(&mut state, &context, skipped, "not the next height");
        }
        let mut block = evidence.frame(height);
        let mut planned = mirror.fork();
        block.witnesses = planned.plan(&block.txs, &evidence);
        if height == SHIELD_HEIGHT {
            let mut bad = block.clone();
            let EventWitness::Shield { inputs } = &mut bad.witnesses[0] else {
                panic!("expected shield")
            };
            let InputWitness::Voa { member, .. } = &mut inputs[0] else {
                panic!("expected VOA backing")
            };
            member.path[0][0] ^= 1;
            invalid_preserves_state(&mut state, &context, bad, "VOA membership invalid");

            let carrier = parse_tx(&block.txs[362]).expect("real shield carrier");
            let envelope = input_envelope(&carrier, 0).expect("real shield envelope");
            let shield = parse_shield(&envelope).expect("canonical shield");
            let dep = boundary::verify_bytes(&shield.boundary).expect("valid deposit boundary");
            let publics = envelope_publics(
                &[0; 32],
                &shield.body,
                &shield.asset,
                &[],
                &shield.outputs,
                None,
                Some(dep),
            );
            assert!(
                verifier.verify(&publics, &shield.proof),
                "authentic pinned Halo2 proof"
            );
            let mut damaged = shield.proof.clone();
            let mid = damaged.len() / 2;
            damaged[mid] ^= 1;
            assert!(
                !verifier.verify(&publics, &damaged),
                "the pinned Halo2 verifier independently refuses corrupted proof data"
            );
            let mut tampered_block = block.clone();
            let script = &carrier.inputs[0].2[1];
            let logical = shield.body.len() + shield.kernel_sig.len() + 2 + mid;
            assert_eq!(envelope[logical], shield.proof[mid]);
            let script_offset = script_payload_byte(script, &envelope, logical);
            let locations: Vec<usize> = block.txs[362]
                .windows(script.len())
                .enumerate()
                .filter_map(|(i, w)| (w == script.as_slice()).then_some(i))
                .collect();
            assert_eq!(
                locations.len(),
                1,
                "one exact Taproot leaf script in the carrier"
            );
            tampered_block.txs[362][locations[0] + script_offset] ^= 1;
            let tampered_tx =
                parse_tx(&tampered_block.txs[362]).expect("tampered segwit transaction");
            let tampered_envelope = input_envelope(&tampered_tx, 0).expect("tampered envelope");
            let mut expected_envelope = envelope.clone();
            expected_envelope[logical] ^= 1;
            assert_eq!(
                tampered_envelope, expected_envelope,
                "only the selected proof byte changed"
            );
            assert_eq!(
                parse_shield(&tampered_envelope)
                    .expect("tampered shield shape")
                    .proof,
                damaged,
                "serialized witness mutation changes the intended Halo2 proof byte"
            );
            assert_eq!(
                bitcoin::compute_txid(&tampered_block.txs[362]),
                bitcoin::compute_txid(&block.txs[362]),
                "only the witness changed"
            );
            // A2 rejects the altered *Bitcoin block* at BIP141 authentication.
            // The verifier.verify assertion above is the separate Halo2 rejection.
            invalid_preserves_state(
                &mut state,
                &context,
                tampered_block,
                "witness commitment mismatch",
            );
        }
        if height == 969_161 {
            let mut bad = block.clone();
            let EventWitness::Spend { nullifiers, .. } = &mut bad.witnesses[0] else {
                panic!("expected spend")
            };
            let NfWitness::Fresh(insert) = &mut nullifiers[0] else {
                panic!("expected fresh nullifier")
            };
            insert.new_path[0][0] ^= 1;
            invalid_preserves_state(&mut state, &context, bad, "insert witness invalid");
        }
        let step = Step::Block(block);
        let report = apply_with_policy(
            &mut state,
            &context,
            std::slice::from_ref(&step),
            AggregatePolicy::HaltAlways,
        )
        .expect("authentic prefix after failed variants");
        let Step::Block(block) = &step else {
            unreachable!()
        };
        for d in &report.decisions {
            assert!(decisions < EXPECTED.len());
            check_decision(d, &block.txs, decisions);
            decisions += 1;
        }
        mirror = planned;
        check_mirror(&state, &mirror);
    }
    assert_eq!(
        decisions, 2,
        "shield and first spend survived failure/retry"
    );
}
