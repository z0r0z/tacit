//! Parser strictness and the note tree against the dapp's published vectors.
use btc_pool_fold::envelope::*;
use btc_pool_fold::tree::Frontier;
use serde_json::Value;

fn dec32(s: &str) -> [u8; 32] {
    let b = num_bigint_dec(s);
    let mut o = [0u8; 32];
    o[32 - b.len()..].copy_from_slice(&b);
    o
}
fn num_bigint_dec(s: &str) -> Vec<u8> {
    // decimal → big-endian bytes, without a bignum dev-dependency: repeated division by 256
    let mut digits: Vec<u32> = s.bytes().map(|c| (c - b'0') as u32).collect();
    let mut out = vec![];
    while !(digits.is_empty() || digits.iter().all(|&d| d == 0)) {
        let mut rem = 0u32;
        let mut next = vec![];
        for d in &digits {
            let cur = rem * 10 + d;
            let q = cur / 256;
            rem = cur % 256;
            if !next.is_empty() || q != 0 {
                next.push(q);
            }
        }
        out.push(rem as u8);
        digits = next;
    }
    out.reverse();
    out
}

#[test]
fn tree_matches_the_zk_vectors() {
    let v: Value = serde_json::from_str(include_str!("../../../../../tests/vectors/btc-pool-zk-vectors.json")).unwrap();
    let mut t = Frontier::new();
    for l in v["tree"]["leaves"].as_array().unwrap() {
        t.append(&dec32(l.as_str().unwrap())).unwrap();
    }
    assert_eq!(t.root, dec32(v["tree"]["root"].as_str().unwrap()));
}

#[test]
fn tree_matches_the_fixture_after_every_block() {
    let f: Value = serde_json::from_str(include_str!("../../fixtures/a1_pool_fold.json")).unwrap();
    let mut t = Frontier::new();
    assert_eq!(hex::encode(t.root), f["emptyRoot"].as_str().unwrap());
    for b in f["blocks"].as_array().unwrap() {
        for l in b["leaves"].as_array().unwrap() {
            t.append(&hex::decode(l.as_str().unwrap()).unwrap().try_into().unwrap()).unwrap();
        }
        assert_eq!(hex::encode(t.root), b["rootAfter"].as_str().unwrap(), "{}", b["name"]);
    }
}

fn envelopes() -> Vec<(String, Vec<u8>)> {
    let f: Value = serde_json::from_str(include_str!("../../fixtures/a1_pool_fold.json")).unwrap();
    f["blocks"].as_array().unwrap().iter().filter(|b| b["kind"] != "transfer").map(|b| {
        let tx = parse_tx(&hex::decode(b["tx"].as_str().unwrap()).unwrap()).unwrap();
        (b["name"].as_str().unwrap().to_string(), input_envelope(&tx, 0).unwrap())
    }).collect()
}

#[test]
fn every_truncation_and_extension_is_refused() {
    for (name, env) in envelopes() {
        let parse = |b: &[u8]| if name.starts_with('S') { parse_shield(b).is_some() } else { parse_spend(b).is_some() };
        assert!(parse(&env), "{name}");
        for cut in [1, 2, 33, 64, env.len() / 2, env.len() - 1] {
            assert!(!parse(&env[..cut]), "{name}: truncated at {cut}");
        }
        let mut longer = env.clone();
        longer.push(0);
        assert!(!parse(&longer), "{name}: trailing byte");
        let mut other = env.clone();
        other[0] ^= 1;
        assert!(!parse(&other), "{name}: opcode");
    }
}

#[test]
fn counts_and_flags_out_of_range_are_refused() {
    for (name, env) in envelopes() {
        if name.starts_with('S') {
            for (at, v) in [(33usize, 0u8), (33, 9), (34, 0), (34, 4)] {
                let mut e = env.clone();
                e[at] = v;
                assert!(parse_shield(&e).is_none(), "{name}: byte {at} = {v}");
            }
        } else {
            let n_in_at = 1 + 32 + 4 + 36;
            for v in [0u8, 3] {
                let mut e = env.clone();
                e[n_in_at] = v;
                assert!(parse_spend(&e).is_none(), "{name}: n_in {v}");
            }
            // a nullifier ≥ p, and zero
            let mut e = env.clone();
            e[n_in_at + 1..n_in_at + 33].copy_from_slice(&[0xff; 32]);
            assert!(parse_spend(&e).is_none(), "{name}: nullifier not in the field");
            let mut e = env.clone();
            e[n_in_at + 1..n_in_at + 33].copy_from_slice(&[0; 32]);
            assert!(parse_spend(&e).is_none(), "{name}: zero nullifier");
        }
    }
}

#[test]
fn the_envelope_script_is_read_strictly() {
    let (_, env) = envelopes().remove(0);
    let mut s = vec![0x20];
    s.extend_from_slice(&[1u8; 32]);
    s.extend_from_slice(&[0xac, 0x00, 0x63, 0x05]);
    s.extend_from_slice(b"TACIT");
    s.extend_from_slice(&[0x01, 0x01]);
    for c in env.chunks(520) {
        s.push(0x4d);
        s.extend_from_slice(&(c.len() as u16).to_le_bytes());
        s.extend_from_slice(c);
    }
    let mut ok = s.clone();
    ok.push(0x68);
    assert_eq!(decode_envelope_script(&ok).unwrap(), env);
    assert!(decode_envelope_script(&s).is_none(), "no OP_ENDIF");
    let mut after = ok.clone();
    after.push(0x51);
    assert!(decode_envelope_script(&after).is_none(), "bytes after OP_ENDIF");
    let mut magic = ok.clone();
    magic[38] ^= 1;
    assert!(decode_envelope_script(&magic).is_none(), "frame");
    let mut ver = ok.clone();
    ver[42] = 0x02;
    assert!(decode_envelope_script(&ver).is_none(), "version push");
}

#[test]
fn anchor_window_is_overflow_safe() {
    use btc_pool_fold::{anchor_in_window, ANCHOR_WINDOW};
    let w = ANCHOR_WINDOW;
    for (a, h, ok) in [
        (u32::MAX, 900_300, false),
        (u32::MAX, u32::MAX, false),
        (u32::MAX - 1, u32::MAX, true),
        (u32::MAX - w, u32::MAX, true),
        (u32::MAX - w - 1, u32::MAX, false),
        (900_300, 900_300, false), // same block
        (900_301, 900_300, false), // future
        (900_299, 900_300, true),  // previous block
        (900_300 - w, 900_300, true),
        (900_300 - w - 1, 900_300, false),
        (0, 0, false),
        (0, 1, true),
        (0, w, true),
        (0, w + 1, false),
    ] {
        assert_eq!(anchor_in_window(a, h), ok, "h_anchor {a} at height {h}");
    }
}
