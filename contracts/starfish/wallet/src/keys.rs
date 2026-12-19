//! A wallet's keys, all from one 32-byte seed, and the address a sender needs.
//!
//! The seed comes from the person's sign-in (`seed_from_root`): prf(root, "tacit-v2-seed"), the root a passkey's PQ ID root or, for a
//! sign-in with a wallet's signature, `signature_root`, never a key whose public key is shown anywhere.
//!
//! Keys are per deployment (`Keys::for_chain`, `Keys::at`). A deployment is a chain id and a landing contract, named by the block
//! program's `chain_binding` = SHA-256("tacit-v2-chain" ‖ chain id as a 32-byte word ‖ landing contract), and its keys are the ones
//! below worked out from the deployment's seed, prf(seed, "tacit-v2-deployment-seed" ‖ chain_binding), in the seed's place. So what an
//! exodus's `bind` reveals on one deployment is no key of any other, and a wallet is restored from its seed and the deployment's chain
//! id and landing contract. Two exceptions: the alpha (chain 1, `ALPHA_LANDER`), whose keys are the seed's own (`Keys::from_seed`), as
//! its users' notes name them; and the boxes' root, which is the seed's own on every deployment (a box's signatures and address
//! already carry its chain and boxes contract).
//!
//! With prf(key, label ‖ x) = HMAC-SHA256(key, label ‖ x), a deployment's seed (on the alpha, the seed) gives:
//! - the spend secret, eight KoalaBear elements: prf(seed, "tacit-v2-spend-key" ‖ 0) ‖ prf(seed, "tacit-v2-spend-key" ‖ 1), each
//!   8 bytes big-endian mod the field's prime. It never leaves the wallet but inside a spend proof's witness. Its hash
//!   `nullifier_key(secret)` names every nullifier of the wallet's notes: `nullifier(nk, position)`;
//! - the bind key, eight KoalaBear elements the same way from "tacit-v2-bind-key": what an exodus's `bind` reveals, with the
//!   nullifier key. The owner key every note of the wallet's names is `owner_of(bind, secret)` = compress(bind_hash(bind), nk). What a
//!   `bind` reveals (the bind key and the nullifier key) spends no note: a spend proves knowledge of the spend secret, of which the
//!   nullifier key is a hash. It does name the owner's nullifiers on that deployment, and is all a `bind` asks for there, which is why
//!   no two deployments share them;
//! - the scan key, a secp256k1 scalar: prf(seed, "tacit-v2-scan" ‖ 0) ‖ prf(seed, "tacit-v2-scan" ‖ 1) mod (n - 1), plus one;
//! - the ML-KEM-768 key pair, FIPS 203's keygen from the 64-byte seed d ‖ z = prf(seed, "tacit-v2-kem" ‖ 0) ‖ prf(seed,
//!   "tacit-v2-kem" ‖ 1);
//! - the spend key, prf(seed, "tacit-v2-spend-rand"), which every spend's salt and memo randomness derive from (the `wallet`
//!   module);
//! - the boxes' root, prf(seed, "tacit-v2-box") of the wallet's seed itself, which every deposit box's owner key derives from (the
//!   `boxes` module).
//!
//! An address is version (1) ‖ owner key (32) ‖ scan key, compressed (33) ‖ ML-KEM-768 encapsulation key (1,184) ‖ checksum (4), the
//! checksum being the first 4 bytes of SHA-256("tacit-v2-address" ‖ version ‖ the 1,249 bytes between). As text it is "tacit2:" and
//! those 1,254 bytes in hex. That is an alpha address. Any other deployment's address has version 2 and the same layout, and its
//! checksum covers the deployment too: SHA-256("tacit-v2-address" ‖ chain_binding ‖ version ‖ the 1,249 bytes between), so a wallet
//! reads only the addresses of its own deployment (`Address::decode_for`) and never pays a note to another's owner key. The encapsulation key fixes the address at about 1.25 KB whatever the encoding, so a denser alphabet saves
//! little (base64url: 1,672 characters, hex: 2,508); hex needs no alphabet table, is read in either case, and in capitals fits a QR
//! code's alphanumeric mode in one symbol. Bech32m's error detection is designed for strings under 90 characters, and base58 decodes
//! in time quadratic in the length.
//!
//! Its short form is "tacit2:" and the address's fingerprint in hex (`encode_short`: SHA-256("tacit-v2-address-id" ‖ the 1,254
//! bytes), 64 characters after the prefix): what a person can read out or type. A sender fetches the whole address from anyone and
//! takes it only if its fingerprint matches, so a lookup needs no trust.

use k256::elliptic_curve::group::GroupEncoding;
use k256::{ProjectivePoint, PublicKey, Scalar};
use ml_kem::{DecapsulationKey, EncapsulationKey, KeyExport, MlKem768, Seed};
use std::fmt;
use std::str::FromStr;
use tacit_block_v2::chain_binding;
use tacit_spend_v2::relation::{digest_of, word_of};
use tacit_spend_v2::{nullifier_key, owner_of, Digest};

use crate::{felt, hex, prf, prf64, scalar, sha256, unhex};

/// A compressed secp256k1 key.
pub const SCAN_LEN: usize = 33;
/// An ML-KEM-768 encapsulation key.
pub const KEM_KEY_LEN: usize = 1184;
/// The version of an alpha address, whose keys are the seed's own.
pub const ADDRESS_VERSION: u8 = 1;
/// The version of every other deployment's address, whose keys and checksum are that deployment's.
pub const DEPLOYMENT_ADDRESS_VERSION: u8 = 2;
/// The alpha: the one deployment whose keys are the seed's own. Its users' notes name those keys, so this never changes.
pub const ALPHA_CHAIN_ID: u64 = 1;
/// The alpha's landing contract, 0x0000000000000C9e1D42cBD694a1DD3715e22D83.
pub const ALPHA_LANDER: [u8; 20] = [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x0c, 0x9e, 0x1d, 0x42, 0xcb, 0xd6, 0x94, 0xa1, 0xdd, 0x37, 0x15, 0xe2, 0x2d, 0x83];
/// version ‖ owner key ‖ scan key ‖ encapsulation key ‖ checksum.
pub const ADDRESS_LEN: usize = 1 + 32 + SCAN_LEN + KEM_KEY_LEN + 4;
pub const ADDRESS_PREFIX: &str = "tacit2:";

const ADDRESS_DOMAIN: &[u8] = b"tacit-v2-address";
const DEPLOYMENT_SEED_LABEL: &[u8] = b"tacit-v2-deployment-seed";
const FINGERPRINT_DOMAIN: &[u8] = b"tacit-v2-address-id";
/// The short form's length after its prefix: the fingerprint, 32 bytes in hex.
pub const SHORT_LEN: usize = 64;

/// The seed a wallet's keys come from, from the 32-byte root of the person's sign-in: prf(root, "tacit-v2-seed"). The root must be a
/// secret that no public key shows, or a quantum computer that reads the key off the public key gets every v2 key too: a passkey's PQ
/// ID root (its PRF output for the chain-root salt, which says nothing of the earlier Tacit key), or, for a sign-in with a wallet's
/// signature, `signature_root`. Never the earlier Tacit key itself, whose public key every tacit1 address shows.
pub fn seed_from_root(root: &[u8; 32]) -> [u8; 32] {
    prf(root, b"tacit-v2-seed", &[])
}

/// Whether `chain` (a `chain_binding`) is the alpha's.
pub fn is_alpha(chain: &[u8; 32]) -> bool {
    *chain == chain_binding(ALPHA_CHAIN_ID, &ALPHA_LANDER)
}

/// The seed of the keys a wallet has on the deployment bound to `chain`, which is not the alpha: prf(seed,
/// "tacit-v2-deployment-seed" ‖ chain).
fn deployment_seed(seed: &[u8; 32], chain: &[u8; 32]) -> [u8; 32] {
    prf(seed, DEPLOYMENT_SEED_LABEL, &[chain])
}

fn checksum(deployment: Option<&[u8; 32]>, body: &[u8]) -> [u8; 4] {
    let sum = match deployment {
        None => sha256(&[ADDRESS_DOMAIN, body]),
        Some(chain) => sha256(&[ADDRESS_DOMAIN, chain, body]),
    };
    sum[..4].try_into().unwrap()
}

/// The root of a sign-in made with a wallet's signature of the v2 wallet's own message (`v2IdentityMessage`, dapp/identity-message.js: never the Tacit
/// identity message, which every Tacit app asks for and whose signature is the earlier Tacit key; the 65 bytes, v 27 or 28): prf(signature,
/// "tacit-v2-identity-root"). The earlier Tacit key is the signature's SHA-256, a different function of it, so the key read off a tacit1
/// address leads back to neither the signature nor this root. It is as safe as the wallet's own key: whoever can make that signature
/// again can make this root.
pub fn signature_root(signature: &[u8; 65]) -> [u8; 32] {
    prf(signature, b"tacit-v2-identity-root", &[])
}

/// Where a sender's memos and notes go: the owner key its notes name, and the two keys its memos are sealed to. Every address is
/// checked when made: the owner key is eight canonical KoalaBear elements, the scan key a point of the curve other than the identity,
/// and the encapsulation key passes FIPS 203's modulus check.
#[derive(Clone)]
pub struct Address {
    owner: Digest,
    scan: [u8; SCAN_LEN],
    kem: Vec<u8>,
    /// The `chain_binding` of the deployment the address is for; none for an alpha address.
    deployment: Option<[u8; 32]>,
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
        Ok(Address { owner, scan, kem: kem.to_vec(), deployment: None, point, ek })
    }

    /// The `chain_binding` of the deployment the address is for; none for an alpha address.
    pub fn deployment(&self) -> Option<&[u8; 32]> {
        self.deployment.as_ref()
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
        b.push(if self.deployment.is_some() { DEPLOYMENT_ADDRESS_VERSION } else { ADDRESS_VERSION });
        b.extend_from_slice(&word_of(&self.owner));
        b.extend_from_slice(&self.scan);
        b.extend_from_slice(&self.kem);
        let sum = checksum(self.deployment.as_ref(), &b);
        b.extend_from_slice(&sum);
        b
    }

    /// An alpha address from its bytes. A wallet reads a recipient with `from_bytes_for`.
    pub fn from_bytes(b: &[u8]) -> Result<Address, &'static str> {
        Address::read(b, None)
    }

    /// An address of the deployment bound to `chain` from its bytes: the alpha's are version 1, any other's version 2 with that
    /// deployment in the checksum. An address of another deployment is refused.
    pub fn from_bytes_for(b: &[u8], chain: &[u8; 32]) -> Result<Address, &'static str> {
        Address::read(b, (!is_alpha(chain)).then_some(chain))
    }

    fn read(b: &[u8], deployment: Option<&[u8; 32]>) -> Result<Address, &'static str> {
        if b.len() != ADDRESS_LEN {
            return Err("an address is 1,254 bytes");
        }
        match (b[0], deployment) {
            (ADDRESS_VERSION, None) | (DEPLOYMENT_ADDRESS_VERSION, Some(_)) => {}
            (ADDRESS_VERSION, Some(_)) => return Err("that is a v2 alpha address: ask the recipient for their address on this deployment"),
            (DEPLOYMENT_ADDRESS_VERSION, None) => return Err("that address is for another v2 deployment: ask the recipient for their address on this one"),
            _ => return Err("an address version this wallet does not read"),
        }
        let (body, sum) = b.split_at(ADDRESS_LEN - 4);
        if checksum(deployment, body) != *sum {
            return Err(if deployment.is_some() { "the address's checksum does not match: it is mistyped, or it is for another v2 deployment" } else { "the address's checksum does not match" });
        }
        let mut a = Address::new(body[1..33].try_into().unwrap(), &body[33..33 + SCAN_LEN], &body[33 + SCAN_LEN..])?;
        a.deployment = deployment.copied();
        Ok(a)
    }

    /// "tacit2:" and the address's bytes in hex.
    pub fn encode(&self) -> String {
        format!("{ADDRESS_PREFIX}{}", hex(&self.to_bytes()))
    }

    /// The alpha address `encode` wrote, in either case. A wallet reads a recipient with `decode_for`.
    pub fn decode(s: &str) -> Result<Address, &'static str> {
        Address::from_bytes(&Address::text_bytes(s)?)
    }

    /// The address `encode` wrote for the deployment bound to `chain`, in either case (`from_bytes_for`).
    pub fn decode_for(s: &str, chain: &[u8; 32]) -> Result<Address, &'static str> {
        Address::from_bytes_for(&Address::text_bytes(s)?, chain)
    }

    fn text_bytes(s: &str) -> Result<Vec<u8>, &'static str> {
        let bytes = unhex(after_prefix(s)?).ok_or("an address that is not hex after its prefix")?;
        if bytes.len() == SHORT_LEN / 2 {
            return Err("a short address: fetch the whole address and check it against the short one (`Address::decode_short`)");
        }
        Ok(bytes)
    }

    /// The fingerprint of a whole address's text, of any deployment, without reading its keys: what a short form is compared with. An
    /// alpha address's checksum is checked; another's needs its deployment, and the wallet that pays it checks it (`decode_for`).
    pub fn fingerprint_of_text(s: &str) -> Result<[u8; 32], &'static str> {
        let bytes = Address::text_bytes(s)?;
        if bytes.len() != ADDRESS_LEN {
            return Err("an address is 1,254 bytes");
        }
        if bytes[0] != DEPLOYMENT_ADDRESS_VERSION {
            Address::from_bytes(&bytes)?;
        }
        Ok(sha256(&[FINGERPRINT_DOMAIN, &bytes]))
    }

    /// The address's fingerprint, SHA-256("tacit-v2-address-id" ‖ its 1,254 bytes): what its short form carries. A sender who has
    /// only the short form fetches the whole address from anyone (a lookup needs no trust) and takes it only if this matches.
    pub fn fingerprint(&self) -> [u8; 32] {
        sha256(&[FINGERPRINT_DOMAIN, &self.to_bytes()])
    }

    /// The short form: "tacit2:" and the fingerprint in hex, 64 characters after the prefix.
    pub fn encode_short(&self) -> String {
        format!("{ADDRESS_PREFIX}{}", hex(&self.fingerprint()))
    }

    /// The fingerprint a short form `encode_short` wrote carries, in either case.
    pub fn decode_short(s: &str) -> Result<[u8; 32], &'static str> {
        let bytes = unhex(after_prefix(s)?).ok_or("an address that is not hex after its prefix")?;
        bytes.try_into().map_err(|_| "a short address is 32 bytes after its prefix")
    }
}

fn after_prefix(s: &str) -> Result<&str, &'static str> {
    let s = s.trim();
    s.get(..ADDRESS_PREFIX.len()).filter(|p| p.eq_ignore_ascii_case(ADDRESS_PREFIX)).map(|_| &s[ADDRESS_PREFIX.len()..]).ok_or("an address starts with tacit2:")
}

impl PartialEq for Address {
    fn eq(&self, other: &Self) -> bool {
        self.owner == other.owner && self.scan == other.scan && self.kem == other.kem && self.deployment == other.deployment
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
    /// The spend secret: never revealed.
    pub secret: Digest,
    /// The bind key: revealed by an exodus's `bind`.
    pub bind: Digest,
    /// `nullifier_key(secret)`: revealed by an exodus's `bind`.
    pub nk: Digest,
    pub owner: Digest,
    pub(crate) scan: Scalar,
    pub(crate) kem: DecapsulationKey<MlKem768>,
    pub(crate) spend_key: [u8; 32],
    pub(crate) box_root: crate::boxes::BoxRoot,
    address: Address,
}

impl Keys {
    /// The keys of `seed` on the deployment at landing contract `lander` on chain `chain_id`.
    pub fn at(seed: &[u8; 32], chain_id: u64, lander: &[u8; 20]) -> Keys {
        Keys::for_chain(seed, &chain_binding(chain_id, lander))
    }

    /// The keys of `seed` on the deployment bound to `chain` (its `chain_binding`): the seed's own on the alpha, and on any other
    /// the deployment seed's, with the seed's own boxes' root and an address for that deployment.
    pub fn for_chain(seed: &[u8; 32], chain: &[u8; 32]) -> Keys {
        if is_alpha(chain) {
            return Keys::from_seed(seed);
        }
        let mut k = Keys::from_seed(&deployment_seed(seed, chain));
        k.box_root = crate::boxes::BoxRoot(prf(seed, b"tacit-v2-box", &[]));
        k.address.deployment = Some(*chain);
        k
    }

    /// The alpha's keys of `seed`: no other deployment's (`Keys::for_chain`).
    pub fn from_seed(seed: &[u8; 32]) -> Keys {
        let digest = |label: &[u8]| -> Digest {
            let wide = prf64(seed, label);
            core::array::from_fn(|i| felt(&wide[8 * i..8 * i + 8]))
        };
        let (secret, bind) = (digest(b"tacit-v2-spend-key"), digest(b"tacit-v2-bind-key"));
        let (nk, owner) = (nullifier_key(&secret), owner_of(&bind, &secret));
        let scan = scalar(prf64(seed, b"tacit-v2-scan"));
        let kem = DecapsulationKey::<MlKem768>::from_seed(Seed::from(prf64(seed, b"tacit-v2-kem")));
        let scan_pub = (ProjectivePoint::GENERATOR * scan).to_bytes();
        let ek = kem.encapsulation_key().to_bytes();
        let address = Address::new(&word_of(&owner), &scan_pub, &ek).expect("a seed's own keys make an address");
        Keys { secret, bind, nk, owner, scan, kem, spend_key: prf(seed, b"tacit-v2-spend-rand", &[]), box_root: crate::boxes::BoxRoot(prf(seed, b"tacit-v2-box", &[])), address }
    }

    pub fn address(&self) -> &Address {
        &self.address
    }
}
