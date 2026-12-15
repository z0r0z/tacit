//! Replays REAL Hoodi light-client data captured across the `gloas` fork (epoch 143,616 = slot 4,595,712, which is also the first
//! slot of sync-committee period 561) through the guest's era verifier. Ignored by default: it needs the captured files.
//!
//!   HOODI_CAPTURE_DIR=<dir with out/*.json> cargo test --offline --test hoodi_straddle -- --ignored --nocapture
//!
//! For every captured finality update, in signature-slot order, it prints which era (if any) the update verifies under and checks it
//! against the era the real chain was in when the committee signed (the signature domain is read from signature_slot - 1).

use alloy_primitives::B256;
use helios_consensus_core::types::{FinalityUpdate, LightClientHeader, LightClientStore, SyncCommittee, Update};
use pool_s_eth_reflection_program::{advance_light_client, exec_state_root, BaseSchedule, ChainPins, Era, EraVerifier, Spec};
use sp1_helios_primitives::types::ProofInputs;
use serde::de::DeserializeOwned;

const FORK_EPOCH: u64 = 143_616;
const BASE: BaseSchedule = [
    (0, [0x10, 0, 0x09, 0x10]),
    (0, [0x20, 0, 0x09, 0x10]),
    (0, [0x30, 0, 0x09, 0x10]),
    (0, [0x40, 0, 0x09, 0x10]),
    (0, [0x50, 0, 0x09, 0x10]),
    (2_048, [0x60, 0, 0x09, 0x10]),
    (50_688, [0x70, 0, 0x09, 0x10]),
];

fn hex32(s: &str) -> [u8; 32] {
    let mut out = [0u8; 32];
    for i in 0..32 {
        out[i] = u8::from_str_radix(&s[2 + 2 * i..4 + 2 * i], 16).unwrap();
    }
    out
}
fn hoodi() -> ChainPins {
    ChainPins {
        genesis_validators_root: hex32("0x212f13fc4df078b6cb7db228f1c8307566dcecf900867401a92023d7ba99cb5f"),
        base: BASE,
        gloas_version: [0x80, 0, 0x09, 0x10], // the chain's own published GLOAS_FORK_VERSION (0x80000910)
    }
}
fn read(path: &std::path::Path) -> serde_json::Value {
    serde_json::from_str(&std::fs::read_to_string(path).unwrap_or_else(|e| panic!("{path:?}: {e}"))).unwrap()
}
fn data<T: DeserializeOwned>(path: &std::path::Path) -> T {
    serde_json::from_value(read(path)["data"].clone()).unwrap_or_else(|e| panic!("{path:?}: {e}"))
}
fn store(committee: SyncCommittee<Spec>, slot: u64) -> LightClientStore<Spec> {
    let mut header = LightClientHeader::default();
    if let LightClientHeader::Bellatrix(h) = &mut header {
        h.beacon.slot = slot;
    }
    LightClientStore { finalized_header: header.clone(), current_sync_committee: committee, optimistic_header: header, ..Default::default() }
}
/// `HOODI_REQUIRE_CROSSING=1` turns the replay from a report into a release check: it must have accepted at least one update on each side of the
/// fork, and the entry-point test must have produced a finalized state root from a `gloas` header's execution header, equal to that header's own `stateRoot`.
fn require_crossing() -> bool {
    std::env::var("HOODI_REQUIRE_CROSSING").map(|v| v == "1").unwrap_or(false)
}

fn real_era(sig_slot: u64) -> Era {
    if (sig_slot - 1) / 32 >= FORK_EPOCH {
        Era::Post
    } else {
        Era::Pre
    }
}

#[test]
#[ignore]
fn captured_hoodi_data_straddling_the_fork_verifies_under_the_right_era() {
    let dir = std::path::PathBuf::from(std::env::var("HOODI_CAPTURE_DIR").expect("set HOODI_CAPTURE_DIR")).join("out");
    let fixtures = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures");
    let mut files: Vec<_> = std::fs::read_dir(&dir).unwrap().map(|e| e.unwrap().path()).collect();
    files.sort();
    // committees: period 560 from the fixture, period 561 from the `next_sync_committee` of the latest captured period-560 update
    let c560: SyncCommittee<Spec> = serde_json::from_value(read(&fixtures.join("hoodi_committee_p560.json"))).unwrap();
    let mut c561: Option<(u64, SyncCommittee<Spec>)> = None;
    for f in files.iter().filter(|f| f.file_name().unwrap().to_string_lossy().starts_with("update_")) {
        let u: Update<Spec> = data(f);
        let att = u.attested_header().beacon().slot;
        if att / 8192 == 560 && c561.as_ref().map_or(true, |(s, _)| att > *s) {
            c561 = Some((att, u.next_sync_committee().clone()));
        }
    }
    let c561 = c561.expect("no captured period-560 update: cannot build the period-561 committee").1;
    let g = B256::from(hoodi().genesis_validators_root);

    let mut ups: Vec<(u64, std::path::PathBuf, FinalityUpdate<Spec>)> = Vec::new();
    for f in files.iter().filter(|f| f.file_name().unwrap().to_string_lossy().starts_with("finality_update_")) {
        let u: FinalityUpdate<Spec> = data(f);
        ups.push((*u.signature_slot(), f.clone(), u));
    }
    ups.sort_by_key(|(s, _, _)| *s);
    assert!(!ups.is_empty(), "no captured finality updates");

    let (mut pre_ok, mut post_ok, mut wrong, mut refused_post_window) = (0, 0, 0, 0);
    let mut first_post_accept: Option<u64> = None;
    let mut latched = EraVerifier::new(&hoodi());
    println!("{:>9} {:>9} {:>6} {:>8}  result", "sig_slot", "fin_slot", "real", "ver");
    for (sig, path, u) in &ups {
        let committee = if sig / 8192 == 560 { c560.clone() } else { c561.clone() };
        let st = store(committee, (sig / 8192) * 8192);
        let want = real_era(*sig);
        let fresh = EraVerifier::new(&hoodi()).verify_finality_update(u, *sig, &st, g);
        let seq = latched.verify_finality_update(u, *sig, &st, g);
        let ver = path.file_name().unwrap().to_string_lossy().rsplit('_').next().unwrap().trim_end_matches(".json").to_string();
        println!("{:>9} {:>9} {:>6} {:>8}  fresh={:?} latched={:?}", sig, u.finalized_header().beacon().slot, format!("{want:?}"), ver, fresh, seq);
        match (&fresh, want) {
            (Ok(e), w) if *e == w => {
                if w == Era::Pre { pre_ok += 1 } else { post_ok += 1; first_post_accept.get_or_insert(*sig); }
            }
            (Err(_), Era::Post) => refused_post_window += 1,
            _ => wrong += 1,
        }
    }
    println!("pre accepted as Pre: {pre_ok}; post accepted as Post: {post_ok}; post-fork refused: {refused_post_window}; WRONG: {wrong}");
    if let Some(s) = first_post_accept {
        println!("first post-fork update accepted at signature slot {s} = {} slots ({:.1} min) after the fork slot", s as i64 - (FORK_EPOCH * 32) as i64, (s as i64 - (FORK_EPOCH * 32) as i64) as f64 * 12.0 / 60.0);
    }
    let last_pre = ups.iter().map(|(s, _, _)| *s).filter(|s| real_era(*s) == Era::Pre).max();
    let first_post = ups.iter().map(|(s, _, _)| *s).filter(|s| real_era(*s) == Era::Post).min();
    println!("boundary: last pre-fork signature slot {last_pre:?}, first post-fork signature slot {first_post:?} (fork slot {})", FORK_EPOCH * 32);
    assert_eq!(wrong, 0, "an update verified under the wrong era, or a pre-fork update was refused");
    if require_crossing() {
        assert!(pre_ok >= 1, "HOODI_REQUIRE_CROSSING: no pre-fork update was accepted as Pre");
        assert!(post_ok >= 1, "HOODI_REQUIRE_CROSSING: no post-fork update was accepted as Post");
        assert!(last_pre.is_some() && first_post.is_some(), "HOODI_REQUIRE_CROSSING: the capture does not cover both sides of the boundary");
    }
}

/// The guest's OWN entry point (`advance_light_client`, the function `main.rs` calls with the chain pins) on the same captured data, shaped
/// the way a prover feeds it: a next=None bootstrap store at the start of the period the resumed head is in, the period update that
/// rolls the committee when the signature is in period 561, then the finality update. Then the finalized state root, from the header
/// itself before the fork and from the supplied execution header (checked against its block hash) once the header is `gloas`.
#[test]
#[ignore]
fn the_guests_entry_point_runs_across_the_fork() {
    let dir = std::path::PathBuf::from(std::env::var("HOODI_CAPTURE_DIR").expect("set HOODI_CAPTURE_DIR")).join("out");
    let fixtures = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures");
    let mut files: Vec<_> = std::fs::read_dir(&dir).unwrap().map(|e| e.unwrap().path()).collect();
    files.sort();
    let name = |f: &std::path::Path| f.file_name().unwrap().to_string_lossy().to_string();
    let c560: SyncCommittee<Spec> = serde_json::from_value(read(&fixtures.join("hoodi_committee_p560.json"))).unwrap();
    let mut roll: Option<Update<Spec>> = None;
    for f in files.iter().filter(|f| name(f).starts_with("update_")) {
        let u: Update<Spec> = data(f);
        if u.attested_header().beacon().slot / 8192 == 560
            && roll.as_ref().map_or(true, |r| u.attested_header().beacon().slot > r.attested_header().beacon().slot)
        {
            roll = Some(u);
        }
    }
    let roll = roll.expect("no captured period-560 update");
    let el_json: Vec<serde_json::Value> = files.iter().filter(|f| name(f).starts_with("exec_header_")).map(|f| read(f)).collect();
    let el_headers: Vec<(String, alloy_consensus::Header)> = files
        .iter()
        .filter(|f| name(f).starts_with("exec_header_"))
        .map(|f| (name(f), serde_json::from_value(read(f)).expect("execution header JSON")))
        .collect();
    let pins = hoodi();
    let g = B256::from(pins.genesis_validators_root);

    let (mut ok_pre, mut ok_post, mut roots, mut bad, mut gloas_roots) = (0, 0, 0, 0, 0);
    let mut ups: Vec<FinalityUpdate<Spec>> =
        files.iter().filter(|f| name(f).starts_with("finality_update_")).map(|f| data(f)).collect();
    ups.sort_by_key(|u| *u.signature_slot());
    for u in ups {
        let sig = *u.signature_slot();
        let want = real_era(sig);
        let updates = if sig / 8192 == 561 { vec![roll.clone()] } else { vec![] };
        let proof = ProofInputs {
            updates,
            finality_update: u.clone(),
            expected_current_slot: sig,
            store: store(c560.clone(), 560 * 8192),
            genesis_root: g,
            forks: Default::default(), // the prover's schedule is never read
            contract_storage: vec![],
        };
        match advance_light_client(&pins, proof) {
            Ok((lc, _)) => {
                let header = u.finalized_header();
                let root = match exec_state_root(&header, None) {
                    Ok(r) => Some(r),
                    Err(_) => el_headers.iter().find_map(|(_, el)| exec_state_root(&header, Some(el)).ok()),
                };
                println!("sig {sig}: real={want:?} guest={:?} head={} state_root={root:?}", lc.finality_era, lc.head);
                if lc.finality_era == want { if want == Era::Pre { ok_pre += 1 } else { ok_post += 1 } } else { bad += 1 }
                if root.is_some() { roots += 1 }
                // a post-fork root from a `gloas` finalized header: the supplied execution header hashed to the committed block hash, and the root
                // the guest read is that header's own `stateRoot` field as the execution client reported it
                if matches!(header, LightClientHeader::Gloas(_)) && want == Era::Post {
                    if let (Some(r), Some(hit)) = (root, el_headers.iter().position(|(_, el)| exec_state_root(&header, Some(el)).is_ok())) {
                        let want_root = el_json[hit]["stateRoot"].as_str().expect("stateRoot");
                        assert_eq!(format!("{r:?}"), want_root.to_lowercase(), "the guest's root differs from the execution client's");
                        gloas_roots += 1;
                    }
                }
            }
            Err(e) => {
                println!("sig {sig}: real={want:?} guest REFUSED: {e}");
                if want == Era::Pre { bad += 1 }
            }
        }
    }
    println!("entry point: pre ok {ok_pre}, post ok {ok_post}, with a finalized state root {roots} ({gloas_roots} from a post-fork gloas header), WRONG {bad}");
    assert_eq!(bad, 0);
    if require_crossing() {
        assert!(ok_pre >= 1, "HOODI_REQUIRE_CROSSING: the entry point accepted no pre-fork update");
        assert!(ok_post >= 1, "HOODI_REQUIRE_CROSSING: the entry point accepted no post-fork update");
        assert!(gloas_roots >= 1, "HOODI_REQUIRE_CROSSING: no post-fork finalized execution state root was produced from a gloas header");
    }
}
