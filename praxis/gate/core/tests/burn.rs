//! `check_burn` against real proofs from a node. `fixtures/make.sh` starts anvil, writes the test key into
//! `redeemKeyOf[seed]` of an account with code, and saves `eth_getProof` and the block's state root.
use alloy_primitives::{Address, Bytes, B256, U256};
use alloy_trie::TrieAccount;
use k256::schnorr::SigningKey;
use praxis_gate_core::*;
use sha2::{Digest, Sha256};
use std::str::FromStr;

fn secret() -> SigningKey {
    let d: [u8; 32] = Sha256::digest(b"tacit-praxis gate test redeemer").into();
    SigningKey::from_bytes(&d).unwrap()
}

/// the x-only key `fixtures/make.sh` writes into the slot
#[test]
fn the_test_key() {
    let k = secret().verifying_key().to_bytes();
    println!("KEY 0x{}", k.iter().map(|b| format!("{b:02x}")).collect::<String>());
}

struct Fixture {
    root: B256,
    chain: u64,
    pool: Address,
    seed: B256,
    w: BurnWitness,
}

fn fixture() -> Fixture {
    let j: serde_json::Value = serde_json::from_str(include_str!("fixtures/burn.json")).unwrap();
    let s = |v: &serde_json::Value| v.as_str().unwrap().to_string();
    let b256 = |v: &serde_json::Value| B256::from_str(&s(v)).unwrap();
    let u = |v: &serde_json::Value| U256::from_str(&s(v)).unwrap();
    let list = |v: &serde_json::Value| v.as_array().unwrap().iter().map(|x| Bytes::from_str(&s(x)).unwrap()).collect::<Vec<_>>();
    let p = &j["proof"];
    let seed = b256(&j["seed"]);
    let st = &p["storageProof"][0];
    assert_eq!(b256(&st["key"]), redeem_key_slot(seed), "the fixture proves the gate's slot");
    let k = secret().verifying_key().to_bytes();
    let redeem_key = B256::from_slice(&k);
    assert_eq!(u(&st["value"]), U256::from_be_bytes(redeem_key.0));
    let s_bytes = statement(j["chainId"].as_u64().unwrap(), Address::from_str(&s(&j["pool"])).unwrap(), seed);
    let sig = secret().sign_prehash_with_aux_rand(&open_message(&s_bytes), &[9u8; 32]).unwrap();
    Fixture {
        root: b256(&j["stateRoot"]),
        chain: j["chainId"].as_u64().unwrap(),
        pool: Address::from_str(&s(&j["pool"])).unwrap(),
        seed,
        w: BurnWitness {
            account: TrieAccount {
                nonce: u64::from_str_radix(s(&p["nonce"]).trim_start_matches("0x"), 16).unwrap(),
                balance: u(&p["balance"]),
                storage_root: b256(&p["storageHash"]),
                code_hash: b256(&p["codeHash"]),
            },
            account_proof: list(&p["accountProof"]),
            storage_proof: list(&st["proof"]),
            redeem_key,
            signature: sig.to_bytes(),
        },
    }
}

#[test]
fn a_burn_opens() {
    let f = fixture();
    let s = check_burn(f.root, f.chain, f.pool, f.seed, &f.w).expect("the burn is proven");
    assert_eq!(s.len(), 25 + 8 + 60);
    assert_eq!(&s[25..33], &[1, 0, 0, 0, 60, 0, 0, 0]);
}

#[test]
fn the_statement_is_the_pools() {
    // `PraxisPool.gateValues(SEED_ONE)` in the pool's own test (chain 31337, pool 0x5991…76A9), whose digest
    // `test_the_header_bytes` checks; here only the layout: tag, kind 1, 60 bytes, chain, pool, seed
    let pool = Address::from_str("0x5991A2dF15A8F6A256D3Ec51E99254Cd3fb576A9").unwrap();
    let s = statement(31337, pool, B256::repeat_byte(0xab));
    assert_eq!(&s[..25], b"tacit-praxis-statement-v1");
    assert_eq!(&s[33..41], &31337u64.to_le_bytes());
    assert_eq!(&s[41..61], pool.as_slice());
    assert_eq!(&s[61..], &[0xab; 32]);
}

#[test]
fn another_root_is_refused() {
    let f = fixture();
    assert_eq!(check_burn(B256::repeat_byte(1), f.chain, f.pool, f.seed, &f.w), Err(Refused::Account));
}

#[test]
fn another_seed_is_refused() {
    let f = fixture();
    // its slot is empty: the proof of the real slot does not prove it
    assert_eq!(check_burn(f.root, f.chain, f.pool, B256::repeat_byte(2), &f.w), Err(Refused::Storage));
}

#[test]
fn another_pool_is_refused() {
    let f = fixture();
    assert_eq!(check_burn(f.root, f.chain, Address::repeat_byte(3), f.seed, &f.w), Err(Refused::Account));
}

#[test]
fn another_key_is_refused() {
    let mut f = fixture();
    // a key the slot does not hold
    let other = SigningKey::from_bytes(&[5u8; 32]).unwrap();
    f.w.redeem_key = B256::from_slice(&other.verifying_key().to_bytes());
    f.w.signature = other.sign_prehash_with_aux_rand(&open_message(&statement(f.chain, f.pool, f.seed)), &[0u8; 32]).unwrap().to_bytes();
    assert_eq!(check_burn(f.root, f.chain, f.pool, f.seed, &f.w), Err(Refused::Storage));
}

#[test]
fn a_signature_for_another_statement_is_refused() {
    let mut f = fixture();
    let other = statement(f.chain + 1, f.pool, f.seed);
    f.w.signature = secret().sign_prehash_with_aux_rand(&open_message(&other), &[9u8; 32]).unwrap().to_bytes();
    assert_eq!(check_burn(f.root, f.chain, f.pool, f.seed, &f.w), Err(Refused::Signature));
    // and the chain id is in the statement: the right signature over another chain's statement is refused too
    let f = fixture();
    assert_eq!(check_burn(f.root, f.chain + 1, f.pool, f.seed, &f.w), Err(Refused::Signature));
}

#[test]
fn an_empty_slot_is_no_burn() {
    let mut f = fixture();
    f.w.redeem_key = B256::ZERO;
    assert_eq!(check_burn(f.root, f.chain, f.pool, f.seed, &f.w), Err(Refused::NoBurn));
}

#[test]
fn the_statement_hashes_to_the_digest_in_the_pools_header() {
    // the digest input (bytes 144..176, little-endian) of `PraxisPool.header(keccak256("seed rust"))`, the same bytes
    // `praxis/tests/pool_header.rs` reads
    let le = "e666136dbe2adee9876bebd6d14da0823289cfd8e4222acb8df8cf1b3aa5e919";
    let mut want: Vec<u8> = (0..64).step_by(2).map(|i| u8::from_str_radix(&le[i..i + 2], 16).unwrap()).collect();
    want.reverse();
    let pool = Address::from_str("0x5991A2dF15A8F6A256D3Ec51E99254Cd3fb576A9").unwrap();
    let seed = B256::from_str("0x74c59be22ab30bdd03fb63a11013185138bb17b3464540ef8b82c02f84658cc0").unwrap();
    let mut d: [u8; 32] = Sha256::digest(statement(31337, pool, seed)).into();
    d[0] &= 0x1f;
    assert_eq!(d.to_vec(), want);
}
