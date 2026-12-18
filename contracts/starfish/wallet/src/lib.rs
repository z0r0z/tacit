//! TacitBlocks v2's wallet core: what a wallet keeps and does, all of it from one 32-byte seed, the deployment's chain id and landing
//! contract, and the lists each block publishes.
//!
//! - Keys (`Keys::for_chain`, per deployment): the spend secret and the bind key, KoalaBear digests whose owner key (`owner_of`) every note of the wallet names; the
//!   memo keys, a secp256k1 scan key and an ML-KEM-768 key pair; and the key every spend's salt and memo randomness derive from.
//! - The address (`Address`): owner key ‖ scan key ‖ ML-KEM-768 encapsulation key, everything a sender needs.
//! - Memos (`memo::seal`, `memo::open`): MEMO_LEN bytes beside each output that only its recipient opens, with a shared secret that
//!   needs both key exchanges; the note's rho derives from it.
//! - Scanning (`Wallet::scan`): each block's published lists in order give the wallet's notes, their positions, Merkle paths and
//!   nullifiers, and which of them are spent.
//! - Building (`Wallet::send`, `Wallet::deposit`, `Wallet::exit`): spends the block program takes, with their memos and the bytes a
//!   leader or the landing contract's queue takes.
//! - Deposit boxes (`boxes`, `Wallet::new_box`, `Wallet::complete_box`, `Wallet::reclaim_box`): addresses anything can pay, each
//!   owned by a key the seed gives, completed into a deposit or reclaimed by that key's signature.
//!
//! Nothing a wallet holds is the only copy of anything: a wallet restored from the seed and the published lists reaches the same
//! notes, positions, paths and spent marks, rebuilds a pending deposit's spend from the deposit's record, finds its funded boxes by
//! deriving their addresses, and takes its next deposit nonce past every one it handed out that it finds (`Wallet::recover`).

use hmac::{Hmac, Mac};
use k256::elliptic_curve::ops::ReduceNonZero;
use k256::{Scalar, WideBytes};
use p3_field::PrimeCharacteristicRing;
use sha2::{Digest as _, Sha256};
use tacit_spend_v2::F;

pub mod boxes;
pub mod exodus;
pub mod keys;
pub mod memo;
pub mod terms;
pub mod tree;
pub mod wallet;
#[cfg(feature = "wasm")]
pub mod wasm;

pub use keys::{seed_from_root, signature_root, Address, Keys};
pub use memo::{open, rho, seal, Opened};
pub use terms::Terms;
pub use tree::Tree;
pub use boxes::{BoxComplete, BoxReclaim, BoxRef, BoxesContract};
pub use wallet::{Built, DepositCall, Draft, Lander, Note, Published, Wallet};

/// The assets a wallet looks for in the notes it opens, as the asset value a leaf holds: the block program's, ETH 1, TAC 2, DAI 3,
/// wstETH 4.
pub const ASSETS: [u32; tacit_block_v2::ASSETS] = [1, 2, 3, 4];

/// The 32-byte word a spend names an asset by: the asset's number, big-endian.
pub const fn asset_word(asset: u32) -> [u8; 32] {
    let mut w = [0u8; 32];
    let b = asset.to_be_bytes();
    w[28] = b[0];
    w[29] = b[1];
    w[30] = b[2];
    w[31] = b[3];
    w
}

/// The asset number a word names, when it is one of the chain's.
pub fn asset_of(w: &[u8; 32]) -> Option<u32> {
    tacit_block_v2::asset_index(w).map(|i| i as u32 + 1)
}

const KOALABEAR: u64 = 0x7f00_0001;

/// HMAC-SHA256(key, label ‖ parts…): every secret the wallet derives is one of these, each under its own label.
pub(crate) fn prf(key: &[u8], label: &[u8], parts: &[&[u8]]) -> [u8; 32] {
    let mut m = <Hmac<Sha256> as Mac>::new_from_slice(key).expect("HMAC takes a key of any length");
    m.update(label);
    for p in parts {
        m.update(p);
    }
    m.finalize().into_bytes().into()
}

/// prf(key, label ‖ 0) ‖ prf(key, label ‖ 1): 64 bytes for a value wider than one output.
pub(crate) fn prf64(key: &[u8], label: &[u8]) -> [u8; 64] {
    let mut w = [0u8; 64];
    w[..32].copy_from_slice(&prf(key, label, &[&[0]]));
    w[32..].copy_from_slice(&prf(key, label, &[&[1]]));
    w
}

pub(crate) fn sha256(parts: &[&[u8]]) -> [u8; 32] {
    let mut h = Sha256::new();
    for p in parts {
        h.update(p);
    }
    h.finalize().into()
}

/// A KoalaBear element from 8 bytes: their big-endian value mod the field's prime, within 2^-32 of uniform.
pub(crate) fn felt(b: &[u8]) -> F {
    F::from_u32((u64::from_be_bytes(b[..8].try_into().unwrap()) % KOALABEAR) as u32)
}

/// A secp256k1 scalar from 64 bytes: their big-endian value mod (n - 1), plus one, so never zero and within 2^-256 of uniform.
pub(crate) fn scalar(wide: [u8; 64]) -> Scalar {
    <Scalar as ReduceNonZero<WideBytes>>::reduce_nonzero(&WideBytes::from(wide))
}

pub(crate) fn hex(b: &[u8]) -> String {
    let mut s = String::with_capacity(2 * b.len());
    for x in b {
        s.push(char::from_digit((x >> 4) as u32, 16).unwrap());
        s.push(char::from_digit((x & 15) as u32, 16).unwrap());
    }
    s
}

pub(crate) fn unhex(s: &str) -> Option<Vec<u8>> {
    let b = s.as_bytes();
    if !b.len().is_multiple_of(2) {
        return None;
    }
    b.chunks(2).map(|p| Some((char::from(p[0]).to_digit(16)? * 16 + char::from(p[1]).to_digit(16)?) as u8)).collect()
}

#[cfg(test)]
mod tests;
