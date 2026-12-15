//! The header `PraxisPool.header(seed)` builds, read and checked with this crate's own code, and a share made by this
//! crate's maker over it. `sol/test/PraxisPool.t.sol` (`test_a_share_made_in_rust`) puts the same share into the pool,
//! which must take it. The bytes below are the pool's, printed by `forge test --mt test_rust_header -vvvv` with the
//! test's deploy (chain 31337, the pool at 0x5991…76A9, the test's gate vkey and TOY-sized words).
use ark_bls12_381::Fr;
use ark_ff::{BigInteger, PrimeField};
use k256::SecretKey;
use sha2::{Digest, Sha256};
use tacit_praxis::file::{ciphertext_id, proof_nonce, proof_nonce_input, read_header, write_header, KOALABEAR};
use tacit_praxis::lock::{check_pool_header, sign_share};

const POOL_HEADER: &str = "50584c4f434b303164000000000000008000000000000000080000000000000008000000000000000300000000000000010000000000000001000000000000004000000000000000400000000000000074c59be22ab30bdd03fb63a11013185138bb17b3464540ef8b82c02f84658cc0e5d4c3f2e1a3b1d0c2d0c7e3f2a3d6161e4b1cbab3a1d0a20ece46cd8b5daa0094b0bd335ba64dc4bf13c1382cd0455d50ba836976bd466de993abde30798f1400000000000000000000000000000000000000000000000000000000000000005253f257d0403257286d46defa5bc098b01408cd500ec06c4d9798e90e852f00b2f833708a6c3893b67f1c007fb4450e00000000000000000000000000000000";
const POOL: &str = "5991A2dF15A8F6A256D3Ec51E99254Cd3fb576A9";
const CHAIN: u64 = 31337;
const GATE: &str = "00aa5d8bcd46ce0ea2d0a1b3ba1c4b1e16d6a3f2e3c7d0c2d0b1a3e1f2c3d4e5";
const VK_ROOT: &str = "002f850ee998974d6cc00e50cd0814b098c05bfade466d28573240d057f25352";

fn hex(s: &str) -> Vec<u8> {
    (0..s.len()).step_by(2).map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap()).collect()
}

fn be(s: &str) -> Fr {
    Fr::from_be_bytes_mod_order(&hex(s))
}

fn seed() -> [u8; 32] {
    // keccak256("seed rust"), as the Solidity test names it; read here from the header, checked against its place
    hex(&POOL_HEADER[2 * 80..2 * 112]).try_into().unwrap()
}

#[test]
fn the_pool_header_reads_and_writes_back_byte_for_byte() {
    let bytes = hex(POOL_HEADER);
    assert_eq!(bytes.len(), 272);
    let h = read_header(&mut &bytes[..]).expect("the pool's header reads");
    let mut again = Vec::new();
    write_header(&mut again, &h).unwrap();
    assert_eq!(again, bytes);
    assert_eq!(h.seed, seed());
    assert_eq!((h.unknowns, h.n, h.k1, h.k2, h.jq, h.jr, h.k, h.d_r, h.g), (100, 128, 8, 8, 3, 1, 1, 64, 64));
}

#[test]
fn the_pool_header_names_the_statement() {
    let h = read_header(&mut &hex(POOL_HEADER)[..]).unwrap();
    // STATEMENT.md v1: S = tag ‖ u32le kind ‖ u32le len ‖ params; kind 1's params u64le chainid ‖ pool ‖ seed
    let mut s = b"tacit-praxis-statement-v2".to_vec();
    s.extend_from_slice(&1u32.to_le_bytes());
    s.extend_from_slice(&60u32.to_le_bytes());
    s.extend_from_slice(&CHAIN.to_le_bytes());
    s.extend_from_slice(&hex(POOL));
    s.extend_from_slice(&seed());
    assert_eq!(s.len(), 25 + 8 + 60);
    let mut d: [u8; 32] = Sha256::digest(&s).into();
    d[0] &= 0x1f;
    assert_eq!(h.public[0], be(GATE), "gate vkey");
    assert_eq!(h.public[1], Fr::from_be_bytes_mod_order(&d), "public-values digest");
    assert_eq!(h.public[2], Fr::from(0u64), "exit code");
    assert_eq!(h.public[3], be(VK_ROOT), "vk root");
    // the CLI's check pins the same root, and takes the statement this header names
    assert_eq!(tacit_praxis::lock::VK_ROOT.to_vec(), hex(VK_ROOT));
    assert_eq!(h.public[4], proof_nonce_input(proof_nonce(&h)), "proof nonce");
}

#[test]
fn the_nonce_follows_statement_md() {
    let h = read_header(&mut &hex(POOL_HEADER)[..]).unwrap();
    let mut prefix = hex(POOL_HEADER)[..112].to_vec();
    assert_eq!(ciphertext_id(&h), <[u8; 32]>::from(Sha256::digest(&prefix)));
    prefix = [b"tacit-praxis-nonce-v2".to_vec(), ciphertext_id(&h).to_vec()].concat();
    let d = Sha256::digest(&prefix);
    let words = proof_nonce(&h);
    for i in 0..4 {
        let w = u32::from_be_bytes(d[4 * i..4 * i + 4].try_into().unwrap());
        assert_eq!(words[i], w % KOALABEAR);
    }
    // the input packs the reduced words in 31-bit slots, the highest first
    let packed = proof_nonce_input(words).into_bigint().to_bytes_be();
    let mut n = 0u128;
    for w in words { n = (n << 31) | w as u128; }
    assert_eq!(packed[16..], n.to_be_bytes()[..]);
}

/// the share `test_a_share_made_in_rust` hands the pool
const RUST_POINT: &str = "02e04639fbdefe87aa4fae9da6a3dfc3d902c1b14f63c1f0ea604b5ae7f2f8d8e9";
const RUST_PROOF: &str = "6a761274e9fab1f8e24ebabadb979375ab46245fe0f9974a8e25ac73e3ccbb26a47c633711677d1b6f37043729b571949f71420f38c91c5f011bbf631cc795e5";
/// the account that sends it: the test's first maker, address(0xa0), which the proof names
const RUST_MAKER: [u8; 20] = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0xa0];

#[test]
fn a_share_made_here_for_the_pool() {
    let h = read_header(&mut &hex(POOL_HEADER)[..]).unwrap();
    let d: [u8; 32] = Sha256::digest(b"tacit-praxis rust maker").into();
    let share = sign_share(&h, &RUST_MAKER, &SecretKey::from_bytes(&d.into()).unwrap(), &[7u8; 32]);
    assert!(share.verify(&h, &RUST_MAKER));
    // the proof is the maker's: under another maker's name it is no proof
    let mut other = RUST_MAKER;
    other[19] = 0xa1;
    assert!(!share.verify(&h, &other));
    let enc = |b: &[u8]| b.iter().map(|x| format!("{x:02x}")).collect::<String>();
    println!("RUST_POINT {}\nRUST_PROOF {}", enc(&share.point), enc(&share.proof));
    assert_eq!(enc(&share.point), RUST_POINT);
    assert_eq!(enc(&share.proof), RUST_PROOF);
}

/// a seed whose statement encodes to another size than the pool pins is refused before any encrypting, naming the word
#[test]
fn a_header_that_is_not_the_pools_is_refused_before_a_share_is_made() {
    let pool = hex(POOL_HEADER);
    let h = read_header(&mut &pool[..]).unwrap();
    check_pool_header(&h, &pool).expect("the pool's own header fits");

    let mut other = h.clone();
    other.unknowns += 1;
    let why = check_pool_header(&other, &pool).unwrap_err();
    assert!(why.contains("unknowns = 101") && why.contains("pins unknowns = 100") && why.contains("another seed"), "{why}");

    let mut other = h.clone();
    other.jr += 1;
    assert!(check_pool_header(&other, &pool).unwrap_err().contains("jr"));

    let mut other = h.clone();
    other.seed[0] ^= 1;
    assert!(check_pool_header(&other, &pool).is_err());

    let mut other = h.clone();
    other.public[4] += Fr::from(1u64);
    assert!(check_pool_header(&other, &pool).unwrap_err().contains("public inputs"));

    assert!(check_pool_header(&h, &pool[..100]).is_err(), "a cut header does not read");
}
