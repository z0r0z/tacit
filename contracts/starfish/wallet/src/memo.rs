//! The memo beside every output: MEMO_LEN (1,152) bytes that its recipient, and no one else, opens to the note's value and the shared
//! secret its rho derives from. With prf(key, label ‖ x) = HMAC-SHA256(key, label ‖ x):
//!
//! ```text
//! memo  = ML-KEM-768 ciphertext (1,088) ‖ ephemeral secp256k1 key, compressed (33) ‖ value ciphertext (8) ‖ tag (16) ‖ pad (7)
//! s     = SHA-256("tacit-v2-shared-secret" ‖ ML-KEM shared secret (32) ‖ ECDH point, compressed (33) ‖ ephemeral key
//!         ‖ the recipient's scan key (33) ‖ ciphertext)
//! value = BE64(value) ⊕ prf(s, "tacit-v2-memo-value")[0..8]
//! tag   = prf(s, "tacit-v2-memo-tag" ‖ ciphertext ‖ ephemeral key ‖ value ciphertext ‖ pad)[0..16]
//! rho   = (prf(s, "tacit-v2-rho" ‖ 0) ‖ prf(s, "tacit-v2-rho" ‖ 1))[0..48], as six 8-byte big-endian values mod KoalaBear's prime
//! ```
//!
//! A memo's randomness is one 32-byte entropy (`seal`): the ephemeral key is prf(entropy, "tacit-v2-memo-eph" ‖ 0) ‖ prf(entropy,
//! "tacit-v2-memo-eph" ‖ 1) mod (n - 1), plus one; the encapsulation's m is prf(entropy, "tacit-v2-memo-kem"); the pad is
//! prf(entropy, "tacit-v2-memo-pad")[0..7]. A wallet derives each memo's entropy from its seed and the spend, so one spend gives the
//! same memos, byte for byte, however often it is built.
//!
//! s depends on both key exchanges: whoever breaks secp256k1 (a quantum computer, later) still needs ML-KEM's shared secret to read a
//! memo it recorded, to work out a note's rho, or to tell whom it was for, and whoever breaks ML-KEM still needs the ECDH. The tag
//! covers every byte of the memo but itself and is checked in constant time; a memo for someone else and a changed memo fail it alike
//! (ML-KEM's implicit rejection gives a wrong key a pseudorandom shared secret, not an error). The asset is not in the memo: the
//! recipient tries each one when it recomputes the leaf. A note to someone else and change to oneself are sealed the same way.

use hmac::{Hmac, Mac};
use k256::elliptic_curve::group::GroupEncoding;
use k256::{ProjectivePoint, PublicKey};
use ml_kem::{Decapsulate, B32};
use sha2::Sha256;
use tacit_block_v2::MEMO_LEN;
use tacit_spend_v2::{F, RHO};

use crate::keys::{Address, Keys, SCAN_LEN};
use crate::{felt, prf, prf64, scalar, sha256};

/// An ML-KEM-768 ciphertext.
pub const KEM_CT: usize = 1088;
const AT_EPK: usize = KEM_CT;
const AT_VALUE: usize = AT_EPK + SCAN_LEN;
const AT_TAG: usize = AT_VALUE + 8;
const AT_PAD: usize = AT_TAG + 16;
const PAD: usize = MEMO_LEN - AT_PAD;
const _: () = assert!(PAD == 7);

/// What a memo opens to: the note's value and the shared secret, from which its rho (`rho`) derives.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Opened {
    pub value: u64,
    pub shared: [u8; 32],
}

impl Opened {
    pub fn rho(&self) -> [F; RHO] {
        rho(&self.shared)
    }
}

/// A note's rho from its memo's shared secret.
pub fn rho(shared: &[u8; 32]) -> [F; RHO] {
    let r = prf64(shared, b"tacit-v2-rho");
    core::array::from_fn(|i| felt(&r[8 * i..8 * i + 8]))
}

fn shared_secret(kem: &[u8], ecdh: &[u8], epk: &[u8], scan: &[u8], ct: &[u8]) -> [u8; 32] {
    sha256(&[b"tacit-v2-shared-secret", kem, ecdh, epk, scan, ct])
}

/// The tag's MAC over everything in `memo` but the tag.
fn tag_mac(s: &[u8; 32], memo: &[u8]) -> Hmac<Sha256> {
    let mut m = <Hmac<Sha256> as Mac>::new_from_slice(s).expect("HMAC takes a key of any length");
    m.update(b"tacit-v2-memo-tag");
    m.update(&memo[..AT_TAG]);
    m.update(&memo[AT_PAD..]);
    m
}

fn value_pad(s: &[u8; 32]) -> [u8; 32] {
    prf(s, b"tacit-v2-memo-value", &[])
}

/// Seals a note of `value` to `to` with the memo randomness `entropy`: the memo and its shared secret. One entropy for two memos
/// would show both came from one sender; a wallet's entropy is fresh for every memo of every spend it builds.
pub fn seal(to: &Address, value: u64, entropy: &[u8; 32]) -> (Vec<u8>, [u8; 32]) {
    let e = scalar(prf64(entropy, b"tacit-v2-memo-eph"));
    let epk = (ProjectivePoint::GENERATOR * e).to_bytes();
    let ecdh = (to.point * e).to_bytes();
    let (ct, kem) = to.ek.encapsulate_deterministic(&B32::from(prf(entropy, b"tacit-v2-memo-kem", &[])));
    let s = shared_secret(&kem, &ecdh, &epk, to.scan_key(), &ct);
    let pad = value_pad(&s);
    let mut memo = Vec::with_capacity(MEMO_LEN);
    memo.extend_from_slice(&ct);
    memo.extend_from_slice(&epk);
    memo.extend(value.to_be_bytes().iter().zip(&pad).map(|(v, p)| v ^ p));
    memo.extend_from_slice(&[0u8; 16]);
    memo.extend_from_slice(&prf(entropy, b"tacit-v2-memo-pad", &[])[..PAD]);
    let tag = tag_mac(&s, &memo).finalize().into_bytes();
    memo[AT_TAG..AT_PAD].copy_from_slice(&tag[..16]);
    debug_assert_eq!(memo.len(), MEMO_LEN);
    (memo, s)
}

/// Opens a memo with the wallet's keys: the value and shared secret when it is for them and unchanged, else nothing.
pub fn open(keys: &Keys, memo: &[u8]) -> Option<Opened> {
    if memo.len() != MEMO_LEN {
        return None;
    }
    let (ct, epk) = (&memo[..KEM_CT], &memo[AT_EPK..AT_VALUE]);
    let ecdh = (PublicKey::from_sec1_bytes(epk).ok()?.to_projective() * keys.scan).to_bytes();
    let kem = keys.kem.decapsulate_slice(ct).ok()?;
    let s = shared_secret(&kem, &ecdh, epk, keys.address().scan_key(), ct);
    tag_mac(&s, memo).verify_truncated_left(&memo[AT_TAG..AT_PAD]).ok()?;
    let pad = value_pad(&s);
    let v: [u8; 8] = core::array::from_fn(|i| memo[AT_VALUE + i] ^ pad[i]);
    Some(Opened { value: u64::from_be_bytes(v), shared: s })
}
