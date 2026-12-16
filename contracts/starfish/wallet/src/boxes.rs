//! Deposit boxes (`TacitV2Boxes`): a box is an address anything can pay with a plain transfer, which its owner then completes into a
//! deposit on the chain or reclaims, and which a wallet finds again from its seed alone.
//!
//! A box is fixed by its asset and its owner, the Ethereum address of a secp256k1 key the wallet derives from its seed and the box's
//! index: prf(seed, "tacit-v2-box") is the boxes' root, and box i's owner key prf(root, "tacit-v2-box-owner" ‖ i ‖ 0) ‖ prf(root,
//! "tacit-v2-box-owner" ‖ i ‖ 1) mod (n - 1), plus one (i a u32, big-endian). Its address is the boxes contract's CREATE2 address
//! for the salt keccak256(abi.encode(asset, owner)), so a wallet's boxes are the addresses it derives for indices 0, 1, 2, … in the
//! four assets, and a wallet restored from the seed finds every funded box by reading their balances (`Wallet::find_boxes`).
//!
//! Nothing else about a box is fixed in advance: the deposit it completes into (shares, amount, body, refund) and a tip for whoever
//! completes it are chosen when it completes, at the rate then, and the owner's key signs them (`Complete`, EIP-712); the same key
//! signs a reclaim of whatever the box holds of a token to an address it names (`Reclaim`), at any time. A rate that moves before a
//! box completes, a retired chain or a switched TAC therefore strands nothing: the owner signs a new completion or a reclaim. Each
//! signature names the time it is good until, and the boxes contract takes each one once.

use k256::ecdsa::{RecoveryId, Signature, SigningKey, VerifyingKey};
use k256::elliptic_curve::sec1::ToSec1Point;
use k256::NonZeroScalar;
use sha3::{Digest as _, Keccak256};

use crate::{prf, scalar};

/// What a wallet keeps to derive its boxes' owner keys: prf(seed, "tacit-v2-box").
#[derive(Clone)]
pub(crate) struct BoxRoot(pub(crate) [u8; 32]);

pub fn keccak(parts: &[&[u8]]) -> [u8; 32] {
    let mut h = Keccak256::new();
    for p in parts {
        h.update(p);
    }
    h.finalize().into()
}

/// An address as a 32-byte ABI word.
fn word(a: &[u8; 20]) -> [u8; 32] {
    let mut w = [0u8; 32];
    w[12..].copy_from_slice(a);
    w
}

/// An unsigned integer as a 32-byte ABI word.
fn uint(x: impl Into<u128>) -> [u8; 32] {
    let mut w = [0u8; 32];
    w[16..].copy_from_slice(&x.into().to_be_bytes());
    w
}

/// The Ethereum address of a secp256k1 key: the last 20 bytes of keccak256 of its uncompressed point, without the 0x04 prefix.
pub fn eth_address(key: &VerifyingKey) -> [u8; 20] {
    let point = key.as_affine().to_sec1_point(false);
    keccak(&[&point.as_bytes()[1..]])[12..].try_into().unwrap()
}

/// The address `CREATE` gives a contract `sender` makes with `nonce` (below 128): keccak256(rlp([sender, nonce]))[12..].
pub fn create_address(sender: &[u8; 20], nonce: u8) -> [u8; 20] {
    assert!(nonce < 0x80, "a one-byte nonce");
    let n = if nonce == 0 { 0x80 } else { nonce };
    keccak(&[&[0xd6, 0x94], sender, &[n]])[12..].try_into().unwrap()
}

/// The boxes contract a wallet's boxes are in, on its chain: its address and its `BOX_CODE_HASH`, the hash of the code every box is
/// created with.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct BoxesContract {
    pub chain_id: u64,
    pub address: [u8; 20],
    pub code_hash: [u8; 32],
}

/// EIP-712's domain type, and the two messages a box's owner signs.
pub const DOMAIN_TYPE: &str = "EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)";
pub const COMPLETE_TYPE: &str = "Complete(bytes32 asset,uint256 shares,uint256 amount,bytes32 body,address refund,uint256 tip,address tipTo,uint64 validUntil,uint256 epoch)";
pub const RECLAIM_TYPE: &str = "Reclaim(bytes32 asset,address token,address to,uint64 validUntil,uint256 epoch)";
/// The same two messages as the alpha's boxes contract takes them: it was deployed before boxes had an epoch, and its code is fixed.
pub const ALPHA_COMPLETE_TYPE: &str = "Complete(bytes32 asset,uint256 shares,uint256 amount,bytes32 body,address refund,uint256 tip,address tipTo,uint64 validUntil)";
pub const ALPHA_RECLAIM_TYPE: &str = "Reclaim(bytes32 asset,address token,address to,uint64 validUntil)";
/// The alpha's boxes contract (chain 1), 0x000000000000405778dce503380cfc52cd3b4116.
pub const ALPHA_BOXES: [u8; 20] = [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x40, 0x57, 0x78, 0xdc, 0xe5, 0x03, 0x38, 0x0c, 0xfc, 0x52, 0xcd, 0x3b, 0x41, 0x16];

impl BoxesContract {
    /// Whether this is the alpha's boxes contract, whose messages name no epoch (a `BoxComplete` or `BoxReclaim`'s is not signed).
    pub fn is_alpha(&self) -> bool {
        self.chain_id == crate::keys::ALPHA_CHAIN_ID && self.address == ALPHA_BOXES
    }

    /// The address of the box of `asset` (its 32-byte word) owned by `owner`: CREATE2 by the boxes contract with the salt
    /// keccak256(abi.encode(asset, owner)).
    pub fn box_of(&self, asset: &[u8; 32], owner: &[u8; 20]) -> [u8; 20] {
        let salt = keccak(&[asset, &word(owner)]);
        keccak(&[&[0xff], &self.address, &salt, &self.code_hash])[12..].try_into().unwrap()
    }

    /// EIP-712's domain separator: name "TacitV2Boxes", version "1", the chain and the boxes contract.
    pub fn domain(&self) -> [u8; 32] {
        let (t, name, version) = (keccak(&[DOMAIN_TYPE.as_bytes()]), keccak(&[b"TacitV2Boxes"]), keccak(&[b"1"]));
        keccak(&[&t, &name, &version, &uint(self.chain_id), &word(&self.address)])
    }

    fn digest(&self, message: &[u8; 32]) -> [u8; 32] {
        keccak(&[&[0x19, 0x01], &self.domain(), message])
    }

    /// The digest a box's owner signs to complete it into the deposit `deposit(asset, shares, amount, body, refund)`, paying `tip`
    /// base units of the asset's token to `tip_to` (zero: whoever sends the call).
    pub fn complete_digest(&self, c: &BoxComplete) -> [u8; 32] {
        let (asset, shares, amount) = (c.asset, uint(c.shares), uint(c.amount));
        let (refund, tip, tip_to, until, epoch) = (word(&c.refund), uint(c.tip), word(&c.tip_to), uint(c.valid_until), uint(c.epoch));
        if self.is_alpha() {
            let t = keccak(&[ALPHA_COMPLETE_TYPE.as_bytes()]);
            return self.digest(&keccak(&[&t, &asset, &shares, &amount, &c.body, &refund, &tip, &tip_to, &until]));
        }
        let t = keccak(&[COMPLETE_TYPE.as_bytes()]);
        self.digest(&keccak(&[&t, &asset, &shares, &amount, &c.body, &refund, &tip, &tip_to, &until, &epoch]))
    }

    /// The digest a box's owner signs to send the box's whole balance of `token` (zero: ETH) to `to`.
    pub fn reclaim_digest(&self, r: &BoxReclaim) -> [u8; 32] {
        if self.is_alpha() {
            let t = keccak(&[ALPHA_RECLAIM_TYPE.as_bytes()]);
            return self.digest(&keccak(&[&t, &r.asset, &word(&r.token), &word(&r.to), &uint(r.valid_until)]));
        }
        let t = keccak(&[RECLAIM_TYPE.as_bytes()]);
        self.digest(&keccak(&[&t, &r.asset, &word(&r.token), &word(&r.to), &uint(r.valid_until), &uint(r.epoch)]))
    }
}

/// One of a wallet's boxes: its index, its asset (1 to 4), its owner and its address.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct BoxRef {
    pub index: u32,
    pub asset: u32,
    pub owner: [u8; 20],
    pub address: [u8; 20],
}

/// `TacitV2Boxes.complete(asset, owner, shares, amount, body, refund, tip, tipTo, validUntil, signature)`: the box of `asset` owned
/// by `owner` makes the deposit, which `refund` gets back if no block takes it in, and pays `tip` base units of the asset's token
/// (1e-18 of a token, not value units) to `tip_to`, or to whoever sends the call when `tip_to` is zero.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct BoxComplete {
    pub asset: [u8; 32],
    pub owner: [u8; 20],
    pub shares: u64,
    pub amount: u64,
    pub body: [u8; 32],
    pub refund: [u8; 20],
    pub tip: u128,
    pub tip_to: [u8; 20],
    pub valid_until: u64,
    /// `TacitV2Boxes.epoch(owner, asset)` when the message is signed: it is signed, and not an argument of the call.
    pub epoch: u64,
    /// r ‖ s ‖ v, s at most half the group order and v 27 or 28.
    pub signature: [u8; 65],
}

/// `TacitV2Boxes.reclaim(asset, owner, token, to, validUntil, signature)`: the box's whole balance of `token` (zero: ETH) to `to`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct BoxReclaim {
    pub asset: [u8; 32],
    pub owner: [u8; 20],
    pub token: [u8; 20],
    pub to: [u8; 20],
    pub valid_until: u64,
    /// `TacitV2Boxes.epoch(owner, asset)` when the message is signed: it is signed, and not an argument of the call.
    pub epoch: u64,
    pub signature: [u8; 65],
}

impl BoxRoot {
    /// Box `index`'s owner key.
    pub(crate) fn key(&self, index: u32) -> SigningKey {
        let i = index.to_be_bytes();
        let mut wide = [0u8; 64];
        wide[..32].copy_from_slice(&prf(&self.0, b"tacit-v2-box-owner", &[&i, &[0]]));
        wide[32..].copy_from_slice(&prf(&self.0, b"tacit-v2-box-owner", &[&i, &[1]]));
        let s = NonZeroScalar::new(scalar(wide)).expect("a scalar mod (n - 1), plus one, is never zero");
        SigningKey::from(s)
    }
}

/// Signs `digest` with `key`: r ‖ s ‖ v as `ecrecover` takes it (RFC 6979 nonces, low s).
pub(crate) fn sign(key: &SigningKey, digest: &[u8; 32]) -> [u8; 65] {
    let (sig, id) = key.sign_prehash_recoverable(digest);
    let mut out = [0u8; 65];
    out[..64].copy_from_slice(&sig.to_bytes());
    out[64] = 27 + id.to_byte();
    out
}

/// The address that signed `digest`, as `ecrecover` gives it, for a signature with low s; none for anything else.
pub fn signer(digest: &[u8; 32], signature: &[u8; 65]) -> Option<[u8; 20]> {
    let sig = Signature::from_slice(&signature[..64]).ok()?;
    if sig.normalize_s() != sig {
        return None;
    }
    let id = RecoveryId::from_byte(signature[64].checked_sub(27)?)?;
    VerifyingKey::recover_from_prehash(digest, &sig, id).ok().map(|k| eth_address(&k))
}
