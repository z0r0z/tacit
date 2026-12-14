//! Every guest crate builds its release profile with overflow checks: an arithmetic overflow in a guest has to abort
//! the proof, not wrap into a value that is then committed.

use std::fs;
use std::path::Path;

fn manifest(guest: &str) -> String {
    let p = Path::new(env!("CARGO_MANIFEST_DIR")).join("..").join(guest).join("Cargo.toml");
    fs::read_to_string(&p).unwrap_or_else(|e| panic!("read {}: {e}", p.display()))
}

/// The value of `key` inside the `[section]` table, if the table sets it.
fn setting(toml: &str, section: &str, key: &str) -> Option<String> {
    let mut inside = false;
    for line in toml.lines() {
        let l = line.trim();
        if l.starts_with('[') {
            inside = l == format!("[{section}]");
            continue;
        }
        if inside {
            if let Some((k, v)) = l.split_once('=') {
                if k.trim() == key {
                    return Some(v.split('#').next().unwrap().trim().to_string());
                }
            }
        }
    }
    None
}

#[test]
fn every_guest_release_profile_checks_overflow() {
    for guest in ["relay", "mint", "eth-reflection"] {
        let m = manifest(guest);
        assert_eq!(
            setting(&m, "profile.release", "overflow-checks").as_deref(),
            Some("true"),
            "{guest}/Cargo.toml must set [profile.release] overflow-checks = true"
        );
    }
}

#[test]
fn the_setting_reader_reads_only_its_own_table() {
    let t = "[a]\noverflow-checks = true\n[profile.release]\nlto = true\n";
    assert_eq!(setting(t, "profile.release", "overflow-checks"), None);
    assert_eq!(setting(t, "a", "overflow-checks").as_deref(), Some("true"));
}
