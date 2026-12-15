//! The fork-agnostic light-client half, on REAL data from public no-auth beacon endpoints (captured 2026-12-15):
//!   * Ethereum mainnet and Hoodi, still `fulu` (the pre-`gloas` era);
//!   * Sepolia, which has run `gloas` since epoch 353,024: the last pre-fork sync-committee update (period 1378), the first
//!     post-fork one (period 1379) and a live finality update with its finalized execution header.
//! Testnets use a test-only base schedule and genesis root through `ChainPins`; the guest's own pins are mainnet's.

use alloy_primitives::{hex, Address, Bytes, B256, U256};
use alloy_trie::TrieAccount;
use helios_consensus_core::types::{FinalityUpdate, Forks, LightClientHeader, LightClientStore, SyncCommittee, Update};
use helios_consensus_core::{verify_finality_update, verify_update};
use pool_s_eth_reflection_program::{
    advance_light_client, exec_state_root, BaseSchedule, ChainPins, Era, EraVerifier, ForkEras, Spec, MAINNET_PINS,
};
use serde::de::DeserializeOwned;
use sp1_helios_primitives::types::{ContractStorage, ProofInputs, StorageSlotWithProof};
use sp1_helios_primitives::verify_storage_slot_proofs;

fn raw(name: &str) -> serde_json::Value {
    let path = format!("{}/tests/fixtures/{name}.json", env!("CARGO_MANIFEST_DIR"));
    serde_json::from_str(&std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("{path}: {e}"))).unwrap()
}
/// A beacon-API response file: `{"version":..,"data":{..}}`.
fn data<T: DeserializeOwned>(name: &str) -> T {
    serde_json::from_value(raw(name)["data"].clone()).unwrap_or_else(|e| panic!("{name}: {e}"))
}
fn committee(name: &str) -> SyncCommittee<Spec> {
    serde_json::from_value(raw(name)).unwrap_or_else(|e| panic!("{name}: {e}"))
}

/// A store resumed at `slot` (the first slot of the signing period) with `committee` as the current committee.
fn store(committee: SyncCommittee<Spec>, slot: u64) -> LightClientStore<Spec> {
    let mut header = LightClientHeader::default();
    if let LightClientHeader::Bellatrix(h) = &mut header {
        h.beacon.slot = slot;
    }
    LightClientStore { finalized_header: header.clone(), current_sync_committee: committee, optimistic_header: header, ..Default::default() }
}

fn hex32(s: &str) -> [u8; 32] {
    let mut out = [0u8; 32];
    for i in 0..32 {
        out[i] = u8::from_str_radix(&s[2 + 2 * i..4 + 2 * i], 16).unwrap();
    }
    out
}

const SEPOLIA_BASE: BaseSchedule = [
    (0, [0x90, 0, 0, 0x69]),
    (50, [0x90, 0, 0, 0x70]),
    (100, [0x90, 0, 0, 0x71]),
    (56_832, [0x90, 0, 0, 0x72]),
    (132_608, [0x90, 0, 0, 0x73]),
    (222_464, [0x90, 0, 0, 0x74]),
    (272_640, [0x90, 0, 0, 0x75]),
];
/// Sepolia's real `gloas` fork: epoch 353,024, version 0x90000076. NOT given to the guest's schedules (it pins no epoch);
/// the tests below use it only to state what the real chain did.
const SEPOLIA_GLOAS_EPOCH: u64 = 353_024;
fn sepolia() -> ChainPins {
    ChainPins {
        genesis_validators_root: hex32("0xd8ea171f3c94aea21ebc42a1ed61052acf3f9209c00e4efbaaddac09ed9b8078"),
        base: SEPOLIA_BASE,
        gloas_version: [0x90, 0, 0, 0x76],
    }
}
fn hoodi() -> ChainPins {
    ChainPins {
        genesis_validators_root: hex32("0x212f13fc4df078b6cb7db228f1c8307566dcecf900867401a92023d7ba99cb5f"),
        base: [
            (0, [0x10, 0, 0x09, 0x10]),
            (0, [0x20, 0, 0x09, 0x10]),
            (0, [0x30, 0, 0x09, 0x10]),
            (0, [0x40, 0, 0x09, 0x10]),
            (0, [0x50, 0, 0x09, 0x10]),
            (2_048, [0x60, 0, 0x09, 0x10]),
            (50_688, [0x70, 0, 0x09, 0x10]),
        ],
        // Hoodi's `gloas` version is not published yet; no pre-fork test depends on it.
        gloas_version: [0x80, 0, 0x09, 0x10],
    }
}

fn genesis(p: &ChainPins) -> B256 {
    B256::from(p.genesis_validators_root)
}

fn finality(name: &str) -> FinalityUpdate<Spec> {
    data(name)
}
fn finality_sig_slot(f: &FinalityUpdate<Spec>) -> u64 {
    *f.signature_slot()
}
fn update_sig_slot(u: &Update<Spec>) -> u64 {
    *u.signature_slot()
}

fn only(eras: &ForkEras, era: Era) -> &Forks {
    eras.get(era)
}

// ---------------------------------------------------------------------------------------------------------------------
// pre-fork era: real mainnet and real Hoodi (still `fulu`)
// ---------------------------------------------------------------------------------------------------------------------

#[test]
fn a_real_mainnet_finality_update_verifies_under_the_pre_schedule_and_only_there() {
    let f = finality("mainnet_finality_update");
    let st = store(committee("mainnet_committee_p1937"), 1937 * 8192);
    let g = genesis(&MAINNET_PINS);
    let mut v = EraVerifier::new(&MAINNET_PINS);
    assert_eq!(v.verify_finality_update(&f, finality_sig_slot(&f), &st, g), Ok(Era::Pre));
    // the POST schedule reads every epoch from fulu+1 as `gloas`, so a real `fulu` header is refused there
    let eras = ForkEras::new(&MAINNET_PINS);
    assert!(verify_finality_update(&f, finality_sig_slot(&f), &st, g, only(&eras, Era::Pre)).is_ok());
    let post = verify_finality_update(&f, finality_sig_slot(&f), &st, g, only(&eras, Era::Post));
    assert!(post.is_err(), "a pre-fork header must not verify under the post schedule: {post:?}");
}

#[test]
fn a_real_hoodi_finality_update_verifies_under_the_pre_schedule() {
    let f = finality("hoodi_finality_update");
    let st = store(committee("hoodi_committee_p560"), 560 * 8192);
    let mut v = EraVerifier::new(&hoodi());
    assert_eq!(v.verify_finality_update(&f, finality_sig_slot(&f), &st, genesis(&hoodi())), Ok(Era::Pre));
}

// ---------------------------------------------------------------------------------------------------------------------
// both sides of a real fork: Sepolia
// ---------------------------------------------------------------------------------------------------------------------

#[test]
fn the_last_pre_fork_sepolia_update_is_accepted_pre_and_refused_post() {
    let u: Update<Spec> = data("sepolia_update_p1378");
    assert!(matches!(u, Update::Electra(_)), "a fulu-era update has the electra shape: {:?}", std::mem::discriminant(&u));
    let attested_epoch = u.attested_header().beacon().slot / 32;
    assert!(attested_epoch < SEPOLIA_GLOAS_EPOCH, "captured before the fork");
    let st = store(committee("sepolia_committee_p1378"), 1378 * 8192);
    let g = genesis(&sepolia());
    let mut v = EraVerifier::new(&sepolia());
    assert_eq!(v.verify_update(&u, update_sig_slot(&u), &st, g), Ok(Era::Pre));
    let eras = ForkEras::new(&sepolia());
    assert!(verify_update(&u, update_sig_slot(&u), &st, g, only(&eras, Era::Post)).is_err());
}

#[test]
fn the_first_post_fork_sepolia_update_is_accepted_post_and_refused_pre() {
    let u: Update<Spec> = data("sepolia_update_p1379");
    assert!(matches!(u, Update::Gloas(_)), "a gloas-era update has the gloas shape");
    let attested_epoch = u.attested_header().beacon().slot / 32;
    assert!(attested_epoch >= SEPOLIA_GLOAS_EPOCH, "captured after the fork");
    // committee of period 1379 = the next committee the last pre-fork update announced
    let prev: Update<Spec> = data("sepolia_update_p1378");
    let st = store(prev.next_sync_committee().clone(), 1379 * 8192);
    let g = genesis(&sepolia());
    let mut v = EraVerifier::new(&sepolia());
    assert_eq!(v.verify_update(&u, update_sig_slot(&u), &st, g), Ok(Era::Post));
    let eras = ForkEras::new(&sepolia());
    assert!(verify_update(&u, update_sig_slot(&u), &st, g, only(&eras, Era::Pre)).is_err(), "gloas data is refused by the pre schedule");
}

#[test]
fn a_live_sepolia_finality_update_verifies_post_and_its_gloas_execution_header_yields_the_state_root() {
    let f = finality("sepolia_finality_update");
    let st = store(committee("sepolia_committee_p1440"), 1440 * 8192);
    let g = genesis(&sepolia());
    let mut v = EraVerifier::new(&sepolia());
    assert_eq!(v.verify_finality_update(&f, finality_sig_slot(&f), &st, g), Ok(Era::Post));
    let eras = ForkEras::new(&sepolia());
    assert!(verify_finality_update(&f, finality_sig_slot(&f), &st, g, only(&eras, Era::Pre)).is_err());

    // exec_state_root on the real finalized gloas header with the real execution header (from the chain's EL)
    let header = f.finalized_header();
    assert!(matches!(header, LightClientHeader::Gloas(_)));
    let el: alloy_consensus::Header = serde_json::from_value(raw("sepolia_finalized_exec_header")).expect("execution header JSON");
    let want = B256::from(hex32(raw("sepolia_finalized_exec_header")["stateRoot"].as_str().unwrap()));
    assert_eq!(exec_state_root(&header, Some(&el)), Ok(want), "the supplied header hashes to the committed block hash");
    // a header that is not the finalized block, or none at all, is refused
    let mut wrong = el.clone();
    wrong.gas_used += 1;
    assert!(exec_state_root(&header, Some(&wrong)).unwrap_err().contains("not the finalized block"));
    assert!(exec_state_root(&header, None).unwrap_err().contains("needs its execution header"));
    let mut other_state = el.clone();
    other_state.state_root = B256::repeat_byte(0x11);
    assert!(exec_state_root(&header, Some(&other_state)).is_err(), "changing the state root changes the block hash");
}

#[test]
fn a_fulu_header_reads_its_state_root_from_the_payload_header() {
    let f = finality("mainnet_finality_update");
    let want = B256::from(hex32(raw("mainnet_finality_update")["data"]["finalized_header"]["execution"]["state_root"].as_str().unwrap()));
    assert_eq!(exec_state_root(&f.finalized_header(), None), Ok(want));
}

// ---------------------------------------------------------------------------------------------------------------------
// the latch: once a post-fork update is accepted, a pre-fork one is refused
// ---------------------------------------------------------------------------------------------------------------------

#[test]
fn once_a_post_update_is_accepted_a_pre_update_is_refused() {
    let pre: Update<Spec> = data("sepolia_update_p1378");
    let post: Update<Spec> = data("sepolia_update_p1379");
    let st_pre = store(committee("sepolia_committee_p1378"), 1378 * 8192);
    let st_post = store(pre.next_sync_committee().clone(), 1379 * 8192);
    let g = genesis(&sepolia());
    // control: pre then post is the real order and works
    let mut ok = EraVerifier::new(&sepolia());
    assert_eq!(ok.verify_update(&pre, update_sig_slot(&pre), &st_pre, g), Ok(Era::Pre));
    assert_eq!(ok.verify_update(&post, update_sig_slot(&post), &st_post, g), Ok(Era::Post));
    // post first: the pre update, which verifies on its own, is now refused
    let mut v = EraVerifier::new(&sepolia());
    assert_eq!(v.verify_update(&post, update_sig_slot(&post), &st_post, g), Ok(Era::Post));
    let err = v.verify_update(&pre, update_sig_slot(&pre), &st_pre, g).unwrap_err();
    assert!(err.contains("no fork schedule"), "{err}");
    assert!(EraVerifier::new(&sepolia()).verify_update(&pre, update_sig_slot(&pre), &st_pre, g).is_ok(), "it verifies on its own");
}

// ---------------------------------------------------------------------------------------------------------------------
// refusals
// ---------------------------------------------------------------------------------------------------------------------

#[test]
fn a_wrong_genesis_root_is_refused_in_both_eras() {
    let st_main = store(committee("mainnet_committee_p1937"), 1937 * 8192);
    let f = finality("mainnet_finality_update");
    let wrong = genesis(&sepolia());
    assert!(EraVerifier::new(&MAINNET_PINS).verify_finality_update(&f, finality_sig_slot(&f), &st_main, wrong).is_err());
    let fs = finality("sepolia_finality_update");
    let st_sep = store(committee("sepolia_committee_p1440"), 1440 * 8192);
    assert!(EraVerifier::new(&sepolia()).verify_finality_update(&fs, finality_sig_slot(&fs), &st_sep, genesis(&MAINNET_PINS)).is_err());
}

#[test]
fn a_tampered_fork_version_is_refused_in_both_eras() {
    // mainnet fulu data under a schedule whose fulu version is off by one bit
    let mut bad = MAINNET_PINS.clone();
    bad.base[6].1 = [0x06, 0x00, 0x00, 0x01];
    let f = finality("mainnet_finality_update");
    let st = store(committee("mainnet_committee_p1937"), 1937 * 8192);
    assert!(EraVerifier::new(&bad).verify_finality_update(&f, finality_sig_slot(&f), &st, genesis(&MAINNET_PINS)).is_err());
    // sepolia gloas data under a wrong gloas version
    let mut bad_gloas = sepolia();
    bad_gloas.gloas_version = [0x07, 0, 0, 0];
    let fs = finality("sepolia_finality_update");
    let st_sep = store(committee("sepolia_committee_p1440"), 1440 * 8192);
    assert!(EraVerifier::new(&bad_gloas).verify_finality_update(&fs, finality_sig_slot(&fs), &st_sep, genesis(&sepolia())).is_err());
    // control: the right version verifies
    assert!(EraVerifier::new(&sepolia()).verify_finality_update(&fs, finality_sig_slot(&fs), &st_sep, genesis(&sepolia())).is_ok());
}

#[test]
fn wrong_shape_and_tampered_data_are_refused() {
    let st_sep = store(committee("sepolia_committee_p1440"), 1440 * 8192);
    let g = genesis(&sepolia());
    let check = |mutate: &dyn Fn(&mut serde_json::Value)| -> Option<Result<Era, String>> {
        let mut v = raw("sepolia_finality_update");
        mutate(&mut v["data"]);
        let f: FinalityUpdate<Spec> = serde_json::from_value(v["data"].clone()).ok()?; // wrong shapes may not even parse
        Some(EraVerifier::new(&sepolia()).verify_finality_update(&f, finality_sig_slot(&f), &st_sep, g))
    };
    assert!(check(&|_| {}).unwrap().is_ok(), "control");
    // a flipped finality-branch node
    let r = check(&|d| d["finality_branch"][3] = serde_json::json!("0x00000000000000000000000000000000000000000000000000000000000000ab")).unwrap();
    assert!(r.is_err());
    // a finalized header swapped for another one (the branch no longer proves it)
    let r = check(&|d| d["finalized_header"]["beacon"]["slot"] = serde_json::json!("11797000")).unwrap();
    assert!(r.is_err());
    // a forged execution block hash on the finalized header
    let r = check(&|d| d["finalized_header"]["execution_block_hash"] = serde_json::json!("0x00000000000000000000000000000000000000000000000000000000000000cd")).unwrap();
    assert!(r.is_err());
    // a signature signed over something else
    let r = check(&|d| d["attested_header"]["beacon"]["proposer_index"] = serde_json::json!("1")).unwrap();
    assert!(r.is_err());
    // an eight-node branch is not any fork's shape: it must not even parse
    assert!(check(&|d| d["finality_branch"].as_array_mut().unwrap().truncate(8)).is_none());
    // a pre-fork-shaped (electra: payload-header) finalized header in a gloas-shaped update does not parse either
    let mainnet_fin = raw("mainnet_finality_update");
    assert!(check(&|d| d["finalized_header"] = mainnet_fin["data"]["finalized_header"].clone()).is_none());
}

#[test]
fn the_pre_and_post_schedules_differ_only_in_the_gloas_epoch() {
    for pins in [MAINNET_PINS.clone(), sepolia(), hoodi()] {
        let eras = ForkEras::new(&pins);
        assert_eq!(eras.pre.gloas.epoch, u64::MAX);
        assert_eq!(eras.post.gloas.epoch, pins.base[6].0 + 1);
        assert_eq!(eras.pre.gloas.fork_version, eras.post.gloas.fork_version);
        assert_eq!(eras.pre.fulu.epoch, eras.post.fulu.epoch);
        assert_eq!(eras.pre.electra.fork_version, eras.post.electra.fork_version);
    }
}

// ---------------------------------------------------------------------------------------------------------------------
// the guest entry: a prover-supplied schedule is never read
// ---------------------------------------------------------------------------------------------------------------------

fn proof_inputs(f: FinalityUpdate<Spec>, st: LightClientStore<Spec>, g: B256, forks: Forks) -> ProofInputs {
    let slot = finality_sig_slot(&f);
    ProofInputs { updates: vec![], finality_update: f, expected_current_slot: slot, store: st, genesis_root: g, forks, contract_storage: vec![] }
}

#[test]
fn a_prover_supplied_schedule_is_ignored() {
    let pins = sepolia();
    let make = |forks: Forks| {
        proof_inputs(finality("sepolia_finality_update"), store(committee("sepolia_committee_p1440"), 1440 * 8192), genesis(&pins), forks)
    };
    // the honest schedule, a hostile one that would break the real data if it were used, and the all-zero default
    let mut hostile = ForkEras::new(&pins).post;
    hostile.gloas.fork_version = [9, 9, 9, 9].into();
    hostile.gloas.epoch = 0;
    hostile.electra.epoch = 0;
    for forks in [ForkEras::new(&pins).post, hostile, Forks::default()] {
        let (lc, storage) = advance_light_client(&pins, make(forks)).expect("the schedule the prover sent is not read");
        assert_eq!(lc.finality_era, Era::Post);
        assert!(storage.is_empty());
        assert!(lc.head > lc.prev_head);
    }
    // and the converse: a "convenient" schedule cannot rescue data that does not verify under the pinned ones
    let mut bad = make(ForkEras::new(&pins).post);
    bad.genesis_root = genesis(&MAINNET_PINS);
    assert!(advance_light_client(&pins, bad).is_err(), "wrong genesis root");
    let mut bad_pins = pins.clone();
    bad_pins.gloas_version = [1, 2, 3, 4];
    assert!(advance_light_client(&bad_pins, make(ForkEras::new(&pins).post)).is_err(), "a tampered pinned version");
}

#[test]
fn the_resumed_store_is_bound_to_a_next_none_bootstrap_and_the_head_must_advance() {
    let pins = sepolia();
    let f = finality("sepolia_finality_update");
    // a pre-set next committee is refused
    let mut st = store(committee("sepolia_committee_p1440"), 1440 * 8192);
    st.next_sync_committee = Some(committee("sepolia_committee_p1440"));
    assert!(advance_light_client(&pins, proof_inputs(f, st, genesis(&pins), Forks::default())).unwrap_err().contains("next=None"));
    // a store already at (or past) the finalized slot cannot be "advanced" to it
    let f = finality("sepolia_finality_update");
    let finalized = f.finalized_header().beacon().slot;
    let st = store(committee("sepolia_committee_p1440"), finalized);
    assert!(advance_light_client(&pins, proof_inputs(f, st, genesis(&pins), Forks::default())).is_err());
}

#[test]
fn the_auxiliary_store_fields_the_prover_sends_are_not_read() {
    let pins = sepolia();
    let run = |st: LightClientStore<Spec>| {
        advance_light_client(&pins, proof_inputs(finality("sepolia_finality_update"), st, genesis(&pins), Forks::default()))
            .expect("a store that differs only in auxiliary fields verifies the same")
            .0
    };
    let clean = run(store(committee("sepolia_committee_p1440"), 1440 * 8192));
    // the same resumed store with every auxiliary field set to something hostile
    let mut hostile = store(committee("sepolia_committee_p1440"), 1440 * 8192);
    hostile.previous_max_active_participants = u64::MAX;
    hostile.current_max_active_participants = u64::MAX;
    if let LightClientHeader::Bellatrix(h) = &mut hostile.optimistic_header {
        h.beacon.slot = u64::MAX / 2;
    }
    let out = run(hostile);
    assert_eq!(out.head, clean.head);
    assert_eq!(out.prev_head, clean.prev_head);
    assert_eq!(out.prev_sync_committee_hash, clean.prev_sync_committee_hash);
    assert_eq!(out.sync_committee_hash, clean.sync_committee_hash);
    // nothing the prover put in those fields survives into the result
    assert_eq!(out.store.previous_max_active_participants, 0);
    assert_eq!(out.store.current_max_active_participants, clean.store.current_max_active_participants);
    assert_eq!(out.store.optimistic_header.beacon().slot, clean.store.optimistic_header.beacon().slot);
    assert!(out.store.next_sync_committee.is_none());
}

// ---------------------------------------------------------------------------------------------------------------------
// Storage proofs on POST-fork state. The guest proves a cross-out by (1) verifying a finalized `gloas` light-client header,
// (2) taking the execution state root from the supplied execution header (checked against the committed block hash), and
// (3) verifying each contract-storage proof against that root, as `main.rs` does. The tests above cover (1) and (2) on live
// Sepolia data; these cover (3) on the same kind of data: a live Sepolia finality update, the execution header of its finalized
// block, and an `eth_getProof` for two storage slots of the Sepolia WETH contract at that exact block, captured together on
// 2026-12-15 from public no-auth endpoints (fixture `sepolia_b.json`). The vendored `verify_storage_slot_proofs` is the upstream
// function with the zero-slot exclusion fix; `main.rs` calls a copy that also tolerates zero, so a non-zero slot (as here) goes
// through the same checks.

fn hex_bytes(v: &serde_json::Value) -> Bytes {
    Bytes::from(hex::decode(v.as_str().unwrap()).unwrap())
}
fn u256(v: &serde_json::Value) -> U256 {
    U256::from_str_radix(v.as_str().unwrap().trim_start_matches("0x"), 16).unwrap()
}
/// The `eth_getProof` response as the guest's `ContractStorage`.
fn contract_storage() -> ContractStorage {
    let whole = raw("sepolia_b");
    let p = &whole["getproof"];
    let slots = [B256::ZERO, B256::from(U256::from(1u64))];
    let storage_slots = p["storageProof"]
        .as_array()
        .unwrap()
        .iter()
        .zip(slots)
        .map(|(s, key)| StorageSlotWithProof {
            key,
            value: u256(&s["value"]),
            mpt_proof: s["proof"].as_array().unwrap().iter().map(hex_bytes).collect(),
        })
        .collect();
    ContractStorage {
        address: p["address"].as_str().unwrap().parse::<Address>().unwrap(),
        value: TrieAccount {
            nonce: u256(&p["nonce"]).to::<u64>(),
            balance: u256(&p["balance"]),
            storage_root: B256::from(hex32(p["storageHash"].as_str().unwrap())),
            code_hash: B256::from(hex32(p["codeHash"].as_str().unwrap())),
        },
        mpt_proof: p["accountProof"].as_array().unwrap().iter().map(hex_bytes).collect(),
        storage_slots,
    }
}

/// The guest's own sequence on the captured data: light client first, then the state root from the execution header, then the storage proofs.
fn run_storage(mut cs: ContractStorage, el: &alloy_consensus::Header) -> Result<Vec<B256>, String> {
    let pins = sepolia();
    let f: FinalityUpdate<Spec> = serde_json::from_value(raw("sepolia_b")["finality"]["data"].clone()).expect("finality update");
    let sig = *f.signature_slot();
    let committee = committee("sepolia_committee_p1440");
    assert_eq!(sig / 8192, 1440, "the captured update is in the period the committee fixture is for");
    let proof = ProofInputs {
        updates: vec![],
        finality_update: f,
        expected_current_slot: sig,
        store: store(committee, 1440 * 8192),
        genesis_root: B256::from(pins.genesis_validators_root),
        forks: Default::default(),
        contract_storage: vec![std::mem::replace(&mut cs, ContractStorage { address: Address::ZERO, value: TrieAccount::default(), mpt_proof: vec![], storage_slots: vec![] })],
    };
    let (lc, storage) = advance_light_client(&pins, proof)?;
    assert_eq!(lc.finality_era, Era::Post, "a live Sepolia update is post-fork");
    assert!(matches!(lc.store.finalized_header, LightClientHeader::Gloas(_)), "its finalized header is the gloas variant");
    let root = exec_state_root(&lc.store.finalized_header, Some(el))?;
    let mut out = Vec::new();
    for c in &storage {
        for s in verify_storage_slot_proofs(root, c).map_err(|e| e.to_string())? {
            out.push(s.value);
        }
    }
    Ok(out)
}

fn sepolia_b_el_header() -> alloy_consensus::Header {
    serde_json::from_value(raw("sepolia_b")["exec_header"].clone()).expect("execution header JSON")
}

#[test]
fn storage_proofs_verify_against_the_state_root_of_a_live_post_fork_gloas_header() {
    let el = sepolia_b_el_header();
    assert!(raw("sepolia_b")["exec_header"].get("blockAccessListHash").is_some(), "the execution header carries the Glamsterdam fields");
    let values = run_storage(contract_storage(), &el).expect("the guest's sequence accepts live post-fork data");
    assert_eq!(values.len(), 2);
    // slot 0 of Sepolia WETH is the short string "Wrapped Ether" (length byte 0x1a = 13 * 2), slot 1 is "WETH"
    assert_eq!(&values[0][..13], b"Wrapped Ether");
    assert_eq!(values[0][31], 0x1a);
    assert_eq!(&values[1][..4], b"WETH");
}

#[test]
fn a_changed_slot_value_a_changed_account_or_a_damaged_proof_is_refused() {
    let el = sepolia_b_el_header();
    // the slot's value changed
    let mut c = contract_storage();
    c.storage_slots[0].value += U256::from(1u64);
    assert!(run_storage(c, &el).unwrap_err().contains("Storage proof invalid"));
    // the slot key changed (a proof for slot 0 does not prove slot 2)
    let mut c = contract_storage();
    c.storage_slots[0].key = B256::from(U256::from(2u64));
    assert!(run_storage(c, &el).is_err());
    // the account's storage root changed
    let mut c = contract_storage();
    c.value.storage_root = B256::repeat_byte(0x11);
    assert!(run_storage(c, &el).is_err());
    // the account's balance changed (the account leaf no longer matches the state trie)
    let mut c = contract_storage();
    c.value.balance += U256::from(1u64);
    assert!(run_storage(c, &el).unwrap_err().contains("TrieAccount"));
    // a flipped byte in the account proof, and in the storage proof
    let mut c = contract_storage();
    let mut n = c.mpt_proof[3].to_vec();
    n[10] ^= 1;
    c.mpt_proof[3] = Bytes::from(n);
    assert!(run_storage(c, &el).is_err());
    let mut c = contract_storage();
    let mut n = c.storage_slots[0].mpt_proof[2].to_vec();
    n[10] ^= 1;
    c.storage_slots[0].mpt_proof[2] = Bytes::from(n);
    assert!(run_storage(c, &el).is_err());
    // a proof for another contract does not verify as this one
    let mut c = contract_storage();
    c.address = Address::repeat_byte(0x42);
    assert!(run_storage(c, &el).is_err());
}

#[test]
fn the_proofs_do_not_verify_under_a_different_execution_header() {
    // an execution header that is not the finalized block's is refused before any storage proof is looked at
    let mut el = sepolia_b_el_header();
    el.state_root = B256::repeat_byte(0x22);
    assert!(run_storage(contract_storage(), &el).unwrap_err().contains("not the finalized block"));
    let mut el = sepolia_b_el_header();
    el.gas_used += 1;
    assert!(run_storage(contract_storage(), &el).unwrap_err().contains("not the finalized block"));
}

// ---------------------------------------------------------------------------------------------------------------------
// One store across Sepolia's real fork, through the guest's own entry point. Ignored by default: it needs the 63 real period
// updates (3.4 MB, not shipped; any beacon node with the light-client API serves them):
//
//   curl -s -H 'Accept: application/json' 'https://lodestar-sepolia.chainsafe.io/eth/v1/beacon/light_client/updates?start_period=1378&count=63' > updates.json
//   SEPOLIA_UPDATES_FILE=$PWD/updates.json cargo test --offline --test fork_agnostic -- --ignored --nocapture
//
// The store starts as a `next=None` bootstrap at the start of period 1378 (the last `fulu` period; Sepolia's `gloas` epoch 353,024 is the
// first slot of period 1379), takes the period updates for periods 1378..=1439 in order (the first signed under the pre-fork domain, the rest
// under the post-fork one), and then the live post-fork finality update, with the contract-storage proofs of the capture above: the whole
// path `main.rs` runs, in one call, over a real fork.
fn sepolia_period_updates() -> Vec<Update<Spec>> {
    let path = std::env::var("SEPOLIA_UPDATES_FILE").expect("set SEPOLIA_UPDATES_FILE to the 63 captured period updates");
    let list: Vec<serde_json::Value> = serde_json::from_str(&std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("{path}: {e}"))).unwrap();
    let all: Vec<Update<Spec>> = list.iter().map(|u| serde_json::from_value(u["data"].clone()).expect("update")).collect();
    let periods: Vec<u64> = all.iter().map(|u| u.attested_header().beacon().slot / 8192).collect();
    assert_eq!(periods, (1378..=1440).collect::<Vec<u64>>(), "one update per period, 1378 to 1440");
    all.into_iter().filter(|u| u.attested_header().beacon().slot / 8192 <= 1439).collect()
}

fn entry(updates: Vec<Update<Spec>>) -> Result<(pool_s_eth_reflection_program::LcStep, Vec<ContractStorage>), String> {
    let pins = sepolia();
    let f: FinalityUpdate<Spec> = serde_json::from_value(raw("sepolia_b")["finality"]["data"].clone()).expect("finality update");
    let sig = *f.signature_slot();
    advance_light_client(
        &pins,
        ProofInputs {
            updates,
            finality_update: f,
            expected_current_slot: sig,
            store: store(committee("sepolia_committee_p1378"), 1378 * 8192),
            genesis_root: B256::from(pins.genesis_validators_root),
            forks: Default::default(),
            contract_storage: vec![contract_storage()],
        },
    )
}

#[test]
#[ignore]
fn one_store_crosses_sepolias_real_fork_through_the_guests_entry_point() {
    let updates = sepolia_period_updates();
    assert_eq!(updates.len(), 62);
    let real_post = |u: &Update<Spec>| (update_sig_slot(u) - 1) / 32 >= SEPOLIA_GLOAS_EPOCH;
    let pre = updates.iter().filter(|u| !real_post(u)).count();
    let post = updates.iter().filter(|u| real_post(u)).count();
    println!("updates signed before the fork: {pre}, after it: {post}");
    assert!(pre >= 1 && post >= 1, "the update chain really crosses the fork");

    let (lc, storage) = entry(updates.clone()).expect("the guest's entry point accepts the real chain across the fork");
    assert_eq!(lc.finality_era, Era::Post);
    assert!(matches!(lc.store.finalized_header, LightClientHeader::Gloas(_)));
    assert!(lc.head > lc.prev_head);
    println!("head {} -> {}; era {:?}", lc.prev_head, lc.head, lc.finality_era);
    assert_ne!(lc.prev_sync_committee_hash, lc.sync_committee_hash, "the committee advanced 62 periods");

    // then the state root from the finalized gloas header and the storage proofs, exactly as main.rs
    let el = sepolia_b_el_header();
    let root = exec_state_root(&lc.store.finalized_header, Some(&el)).expect("state root");
    let mut values = Vec::new();
    for c in &storage {
        for s in verify_storage_slot_proofs(root, c).expect("storage proofs") {
            values.push(s.value);
        }
    }
    assert_eq!(values.len(), 2);
    assert_eq!(&values[0][..13], b"Wrapped Ether");
    println!("state root {root:?}; slot 0 = {:?}", values[0]);

    // a chain with a missing, repeated or reordered update does not verify
    let mut skip_first_post = updates.clone();
    skip_first_post.remove(1); // the period-1379 update, the first signed under the post-fork domain
    assert!(entry(skip_first_post).is_err(), "a gap at the fork");
    let mut skip_pre = updates.clone();
    skip_pre.remove(0); // without the period-1378 update the store never learns period 1379's committee
    assert!(entry(skip_pre).is_err(), "no pre-fork update");
    let mut swapped = updates.clone();
    swapped.swap(0, 1);
    assert!(entry(swapped).is_err(), "out of order across the fork");
    let mut doubled = updates.clone();
    doubled.insert(1, updates[1].clone());
    println!("a repeated update across the fork is {}", if entry(doubled).is_err() { "refused" } else { "accepted" });
    let mut short = updates.clone();
    short.truncate(40);
    assert!(entry(short).is_err(), "a chain that stops before the head's period");
}
