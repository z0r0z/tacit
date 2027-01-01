//! The two slow steps of finding one's own notes: the secp256k1 shared point of a memo and, for a Tacit chain memo, its ML-KEM-768 decapsulation.
//! Both are constant-time in the key. One buffer carries the input in and the output out (`buf`); keys live in this module until `clear`.
use core::ptr::addr_of_mut;
use k256::elliptic_curve::{ops::Reduce, sec1::{FromEncodedPoint, ToEncodedPoint}, BatchNormalize};
use k256::{AffinePoint, EncodedPoint, ProjectivePoint, Scalar, U256};
use ml_kem::{kem::{Decapsulate, DecapsulationKey}, Ciphertext, EncodedSizeUser, MlKem768, MlKem768Params};

pub const MAX: usize = 64;
const CT: usize = 1088;
const DK: usize = 2400;
static mut BUF: [u8; MAX * CT] = [0; MAX * CT];
static mut SCALAR: Scalar = Scalar::ZERO;
static mut KEM: Option<DecapsulationKey<MlKem768Params>> = None;

fn io() -> &'static mut [u8; MAX * CT] { unsafe { &mut *addr_of_mut!(BUF) } }

#[no_mangle]
pub extern "C" fn buf() -> *mut u8 { addr_of_mut!(BUF) as *mut u8 }

/// The scan key: 32 bytes, big-endian, in 1..n. 1 when taken, 0 when not a key.
#[no_mangle]
pub extern "C" fn set_scalar() -> u32 {
    let b = io();
    let raw = U256::from_be_slice(&b[..32]);
    let s = <Scalar as Reduce<U256>>::reduce(raw);
    b[..32].fill(0);
    if bool::from(s.is_zero()) || U256::from(&s) != raw { return 0; }
    unsafe { *addr_of_mut!(SCALAR) = s; }
    1
}

/// n compressed points (33 bytes each) in, n compressed shared points out, in place. A point that is not on the curve gives a first byte of 0.
#[no_mangle]
pub extern "C" fn ecdh(n: u32) -> u32 {
    let n = n as usize;
    let s = unsafe { *addr_of_mut!(SCALAR) };
    if n == 0 || n > MAX || bool::from(s.is_zero()) { return 0; }
    let b = io();
    let mut ok = [false; MAX];
    let mut out: Vec<ProjectivePoint> = Vec::with_capacity(n);
    for i in 0..n {
        let p = EncodedPoint::from_bytes(&b[i * 33..i * 33 + 33]).ok().filter(|e| e.is_compressed()).and_then(|e| Option::<AffinePoint>::from(AffinePoint::from_encoded_point(&e)));
        ok[i] = p.is_some();
        out.push(match p { Some(p) => ProjectivePoint::from(p) * s, None => ProjectivePoint::GENERATOR });
    }
    let aff = <ProjectivePoint as BatchNormalize<[ProjectivePoint]>>::batch_normalize(out.as_slice());
    for i in 0..n {
        let to = &mut b[i * 33..i * 33 + 33];
        if ok[i] { to.copy_from_slice(aff[i].to_encoded_point(true).as_bytes()); } else { to.fill(0); }
    }
    1
}

/// The ML-KEM-768 decapsulation key (2,400 bytes, as FIPS 203 writes it).
#[no_mangle]
pub extern "C" fn set_kem() -> u32 {
    let b = io();
    let Ok(enc) = ml_kem::Encoded::<DecapsulationKey<MlKem768Params>>::try_from(&b[..DK]) else { return 0 };
    let dk = DecapsulationKey::<MlKem768Params>::from_bytes(&enc);
    b[..DK].fill(0);
    unsafe { *addr_of_mut!(KEM) = Some(dk); }
    1
}

/// n ciphertexts (1,088 bytes each) in, n shared secrets (32 bytes each) out from the start of the buffer.
#[no_mangle]
pub extern "C" fn decapsulate(n: u32) -> u32 {
    let n = n as usize;
    let Some(dk) = (unsafe { &*addr_of_mut!(KEM) }) else { return 0 };
    if n == 0 || n > MAX { return 0; }
    let b = io();
    for i in 0..n {
        let Ok(ct) = Ciphertext::<MlKem768>::try_from(&b[i * CT..i * CT + CT]) else { return 0 };
        let Ok(k) = dk.decapsulate(&ct) else { return 0 };
        b[i * 32..i * 32 + 32].copy_from_slice(&k);
    }
    1
}

/// Forgets both keys and whatever the buffer holds.
#[no_mangle]
pub extern "C" fn clear() {
    unsafe { *addr_of_mut!(SCALAR) = Scalar::ZERO; *addr_of_mut!(KEM) = None; }
    io().fill(0);
}
