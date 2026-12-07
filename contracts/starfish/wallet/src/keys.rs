//! A wallet's keys, all from one 32-byte seed, and the address a sender needs.
//!
//! With prf(key, label ‖ x) = HMAC-SHA256(key, label ‖ x), the seed gives:
//! - the spend secret, eight KoalaBear elements: prf(seed, "tacit-v2-spend-secret" ‖ 0) ‖ prf(seed, "tacit-v2-spend-secret" ‖ 1),
//!   each 8 bytes big-endian mod the field's prime; the owner key every note of the wallet's names is `owner_of(secret)`, and a note's
//!   nullifier is `nullifier(secret, position)`;
//! - the scan key, a secp256k1 scalar: prf(seed, "tacit-v2-scan" ‖ 0) ‖ prf(seed, "tacit-v2-scan" ‖ 1) mod (n - 1), plus one;
//! - the ML-KEM-768 key pair, FIPS 203's keygen from the 64-byte seed d ‖ z = prf(seed, "tacit-v2-kem" ‖ 0) ‖ prf(seed,
//!   "tacit-v2-kem" ‖ 1);
//! - the spend key, prf(seed, "tacit-v2-spend-rand"), which every spend's salt and memo randomness derive from (the `wallet`
//!   module);
//! - the boxes' root, prf(seed, "tacit-v2-box"), which every deposit box's owner key derives from (the `boxes` module).
//!
//! An address is version (1) ‖ owner key (32) ‖ scan key, compressed (33) ‖ ML-KEM-768 encapsulation key (1,184) ‖ checksum (4), the
//! checksum being the first 4 bytes of SHA-256("tacit-v2-address" ‖ version ‖ the 1,249 bytes between). As text it is "tacit2:" and
//! those 1,254 bytes in hex. The encapsulation key fixes the address at about 1.25 KB whatever the encoding, so a denser alphabet saves
//! little (base64url: 1,672 characters, hex: 2,508); hex needs no alphabet table, is read in either case, and in capitals fits a QR
//! code's alphanumeric mode in one symbol. Bech32m's error detection is designed for strings under 90 characters, and base58 decodes
//! in time quadratic in the length.

use k256::elliptic_curve::group::GroupEncoding;
use k256::{ProjectivePoint, PublicKey, Scalar};
use ml_kem::{DecapsulationKey, EncapsulationKey, KeyExport, MlKem768, Seed};
use std::fmt;
use std::str::FromStr;
use tacit_spend_v2::relation::{digest_of, word_of};
use tacit_spend_v2::{owner_of, Digest};

use crate::{felt, hex, prf, prf64, scalar, sha256, unhex};

/// A compressed secp256k1 key.
pub const SCAN_LEN: usize = 33;
/// An ML-KEM-768 encapsulation key.
pub const KEM_KEY_LEN: usize = 1184;
pub const ADDRESS_VERSION: u8 = 1;
/// version ‖ owner key ‖ scan key ‖ encapsulation key ‖ checksum.
pub const ADDRESS_LEN: usize = 1 + 32 + SCAN_LEN + KEM_KEY_LEN + 4;
pub const ADDRESS_PREFIX: &str = "tacit2:";

const ADDRESS_DOMAIN: &[u8] = b"tacit-v2-address";

/// Where a sender's memos and notes go: the owner key its notes name, and the two keys its memos are sealed to. Every address is
/// checked when made: the owner key is eight canonical KoalaBear elements, the scan key a point of the curve other than the identity,
/// and the encapsulation key passes FIPS 203's modulus check.
#[derive(Clone)]
pub struct Address {
    owner: Digest,
    scan: [u8; SCAN_LEN],
    kem: Vec<u8>,
    pub(crate) point: ProjectivePoint,
    pub(crate) ek: EncapsulationKey<MlKem768>,
}

impl Address {
    pub fn new(owner: &[u8; 32], scan: &[u8], kem: &[u8]) -> Result<Address, &'static str> {
        let owner = digest_of(owner).ok_or("an owner key that is not eight KoalaBear elements")?;
        let scan: [u8; SCAN_LEN] = scan.try_into().map_err(|_| "a scan key that is not 33 bytes")?;
        let point = PublicKey::from_sec1_bytes(&scan).map_err(|_| "a scan key that is no point of the curve")?.to_projective();
        if kem.len() != KEM_KEY_LEN {
            return Err("an encapsulation key that is not 1,184 bytes");
        }
        let key = ml_kem::array::Array::try_from(kem).map_err(|_| "an encapsulation key that is not 1,184 bytes")?;
        let ek = EncapsulationKey::<MlKem768>::new(&key).map_err(|_| "an encapsulation key that fails the modulus check")?;
        Ok(Address { owner, scan, kem: kem.to_vec(), point, ek })
    }

    pub fn owner(&self) -> Digest {
        self.owner
    }

    pub fn scan_key(&self) -> &[u8; SCAN_LEN] {
        &self.scan
    }

    pub fn kem_key(&self) -> &[u8] {
        &self.kem
    }

    pub fn to_bytes(&self) -> Vec<u8> {
        let mut b = Vec::with_capacity(ADDRESS_LEN);
        b.push(ADDRESS_VERSION);
        b.extend_from_slice(&word_of(&self.owner));
        b.extend_from_slice(&self.scan);
        b.extend_from_slice(&self.kem);
        let sum = sha256(&[ADDRESS_DOMAIN, &b]);
        b.extend_from_slice(&sum[..4]);
        b
    }

    pub fn from_bytes(b: &[u8]) -> Result<Address, &'static str> {
        if b.len() != ADDRESS_LEN {
            return Err("an address is 1,254 bytes");
        }
        if b[0] != ADDRESS_VERSION {
            return Err("an address version this wallet does not read");
        }
        let (body, sum) = b.split_at(ADDRESS_LEN - 4);
        if sha256(&[ADDRESS_DOMAIN, body])[..4] != *sum {
            return Err("the address's checksum does not match");
        }
        Address::new(body[1..33].try_into().unwrap(), &body[33..33 + SCAN_LEN], &body[33 + SCAN_LEN..])
    }

    /// "tacit2:" and the address's bytes in hex.
    pub fn encode(&self) -> String {
        format!("{ADDRESS_PREFIX}{}", hex(&self.to_bytes()))
    }

    /// The address `encode` wrote, in either case.
    pub fn decode(s: &str) -> Result<Address, &'static str> {
        let s = s.trim();
        let rest = s.get(..ADDRESS_PREFIX.len()).filter(|p| p.eq_ignore_ascii_case(ADDRESS_PREFIX)).map(|_| &s[ADDRESS_PREFIX.len()..]);
        let bytes = unhex(rest.ok_or("an address starts with tacit2:")?).ok_or("an address that is not hex after its prefix")?;
        Address::from_bytes(&bytes)
    }
}

impl PartialEq for Address {
    fn eq(&self, other: &Self) -> bool {
        self.owner == other.owner && self.scan == other.scan && self.kem == other.kem
    }
}

impl Eq for Address {}

impl fmt::Display for Address {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.encode())
    }
}

impl fmt::Debug for Address {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "Address({}…)", &self.encode()[..ADDRESS_PREFIX.len() + 16])
    }
}

impl FromStr for Address {
    type Err = &'static str;

    fn from_str(s: &str) -> Result<Address, &'static str> {
        Address::decode(s)
    }
}

/// Everything a wallet's seed gives. It has no `Debug`: nothing here is for logs.
pub struct Keys {
    pub secret: Digest,
    pub owner: Digest,
    pub(crate) scan: Scalar,
    pub(crate) kem: DecapsulationKey<MlKem768>,
    pub(crate) spend_key: [u8; 32],
    pub(crate) box_root: crate::boxes::BoxRoot,
    address: Address,
}

impl Keys {
    pub fn from_seed(seed: &[u8; 32]) -> Keys {
        let wide = prf64(seed, b"tacit-v2-spend-secret");
        let secret: Digest = core::array::from_fn(|i| felt(&wide[8 * i..8 * i + 8]));
        let owner = owner_of(&secret);
        let scan = scalar(prf64(seed, b"tacit-v2-scan"));
        let kem = DecapsulationKey::<MlKem768>::from_seed(Seed::from(prf64(seed, b"tacit-v2-kem")));
        let scan_pub = (ProjectivePoint::GENERATOR * scan).to_bytes();
        let ek = kem.encapsulation_key().to_bytes();
        let address = Address::new(&word_of(&owner), &scan_pub, &ek).expect("a seed's own keys make an address");
        Keys { secret, owner, scan, kem, spend_key: prf(seed, b"tacit-v2-spend-rand", &[]), box_root: crate::boxes::BoxRoot(prf(seed, b"tacit-v2-box", &[])), address }
    }

    pub fn address(&self) -> &Address {
        &self.address
    }
}
