//! The aggregate statement as a reflection would recompute it, against the statements the btc-pool-agg host
//! computes for real spend proofs (fixtures/a2_agg_statement.json), and against the spends' own envelopes.

use btc_pool_fold::envelope::{input_envelope, parse_spend, parse_tx};
use btc_pool_fold::envelope_publics;
use btc_pool_scan::{aggregate_statement, publics_be};
use btc_pool_zk_core::boundary;
use serde_json::Value;

fn load(s: &str) -> Value {
    serde_json::from_str(s).unwrap()
}
fn agg() -> Value {
    load(include_str!("../../fixtures/a2_agg_statement.json"))
}
fn dec(v: &Value) -> Vec<String> {
    v.as_array().unwrap().iter().map(|x| x.as_str().unwrap().to_string()).collect()
}
fn vk_digest(f: &Value) -> [u8; 64] {
    hex::decode(f["vk_digest"].as_str().unwrap()).unwrap().try_into().unwrap()
}
fn spends(f: &Value) -> Vec<Vec<u8>> {
    f["spends"].as_array().unwrap().iter().map(|s| publics_be(&dec(&s["publics"])).unwrap()).collect()
}
fn st(vk: &[u8; 64], set: &[Vec<u8>]) -> [u8; 32] {
    aggregate_statement(vk, set).unwrap()
}

#[test]
fn the_statement_is_the_one_the_aggregate_guest_commits() {
    let f = agg();
    let pin = load(include_str!("../../../../../dapp/btc-pool/pin.json"));
    assert_eq!(f["vk_digest"], pin["vk_hash"], "statements are over the pinned spend key's BLAKE2b-512");
    let (vk, sp) = (vk_digest(&f), spends(&f));
    for c in f["cases"].as_array().unwrap() {
        let set: Vec<Vec<u8>> = c["spends"].as_array().unwrap().iter().map(|i| sp[i.as_u64().unwrap() as usize].clone()).collect();
        assert_eq!(hex::encode(st(&vk, &set)), c["statement"].as_str().unwrap(), "n = {}", set.len());
    }
}

#[test]
fn every_part_of_the_statement_is_bound() {
    let f = agg();
    let (vk, sp) = (vk_digest(&f), spends(&f));
    let base: Vec<Vec<u8>> = sp[..4].to_vec();
    let mut variants: Vec<(String, [u8; 32])> = vec![("base".into(), st(&vk, &base))];
    let mut push = |name: String, set: Vec<Vec<u8>>, key: &[u8; 64]| variants.push((name, st(key, &set)));
    let mut swapped = base.clone();
    swapped.swap(0, 1);
    push("carrier order".into(), swapped, &vk);
    push("one spend fewer (n)".into(), base[..3].to_vec(), &vk);
    push("one spend more (n)".into(), [base.clone(), vec![base[0].clone()]].concat(), &vk);
    for i in 0..12 {
        let mut set = base.clone();
        set[1][i * 32 + 31] ^= 1;
        push(format!("public {i} of spend 1"), set, &vk);
    }
    let mut other = vk;
    other[63] ^= 1;
    push("spend verification key".into(), base.clone(), &other);
    for (i, (a, x)) in variants.iter().enumerate() {
        for (b, y) in &variants[i + 1..] {
            assert_ne!(x, y, "{a} and {b} give the same statement");
        }
    }
    // Malformed inputs are refused rather than hashed.
    assert!(aggregate_statement(&vk, &[]).is_none());
    assert!(aggregate_statement(&vk, &[base[0][..383].to_vec()]).is_none());
    assert!(publics_be(&dec(&f["spends"][0]["publics"])[..11]).is_none());
}

#[test]
fn the_publics_are_derived_from_the_spends_envelopes() {
    // Each fixture spend's publics are what envelope_publics (the derivation the scan uses) gives for its envelope,
    // with the root it names. Envelopes are found in the A1 fixtures' carriers by their proof bytes.
    let f = agg();
    let mut txs: Vec<Vec<u8>> = vec![];
    let a1 = load(include_str!("../../fixtures/a1_pool_fold.json"));
    txs.extend(a1["blocks"].as_array().unwrap().iter().map(|b| hex::decode(b["tx"].as_str().unwrap()).unwrap()));
    let par = load(include_str!("../../fixtures/a1_parity.json"));
    txs.extend(par["carriers"].as_object().unwrap().values().map(|c| hex::decode(c["tx"].as_str().unwrap()).unwrap()));
    let mut matched = 0;
    for s in f["spends"].as_array().unwrap() {
        let proof = hex::decode(s["proof"].as_str().unwrap()).unwrap();
        let want = dec(&s["publics"]);
        let found = txs.iter().filter_map(|t| parse_tx(t)).flat_map(|tx| (0..tx.inputs.len()).filter_map(move |v| input_envelope(&tx, v)).collect::<Vec<_>>()).filter_map(|e| parse_spend(&e)).find(|sp| sp.proof == proof);
        let Some(sp) = found else { continue };
        let root = num_bigint_be(&want[0]);
        let exit_c = sp.exit.as_ref().map(|x| boundary::verify_bytes(&x.boundary).expect("exit boundary"));
        assert_eq!(envelope_publics(&root, &sp.body, &sp.asset, &sp.nullifiers, &sp.outputs, exit_c, None), want);
        matched += 1;
    }
    // Four of the eight proofs belong to carriers stored in the A1 fixtures. The other four are valid proofs too (the
    // agg host verifies each natively before computing a statement) whose carriers are not stored here.
    assert_eq!(matched, 4);
}

fn num_bigint_be(d: &str) -> [u8; 32] {
    publics_be(&std::iter::repeat(d.to_string()).take(12).collect::<Vec<_>>()).unwrap()[..32].try_into().unwrap()
}
