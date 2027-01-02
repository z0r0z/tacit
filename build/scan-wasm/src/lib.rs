//! The slow steps of finding one's own notes: the secp256k1 shared point of a memo; for a Tacit chain memo, its ML-KEM-768 decapsulation; and for a note a bridge mint
//! left without a memo or a deposit, every one the key could have made. All are constant-time in the key. One buffer carries the input in and the output out (`buf`); keys live in
//! this module until `clear`.
use core::{hint::black_box, ptr::addr_of_mut};
use k256::elliptic_curve::{ops::Reduce, sec1::{FromEncodedPoint, ToEncodedPoint}, BatchNormalize};
use k256::{AffinePoint, EncodedPoint, FieldBytes, FieldElement, ProjectivePoint, Scalar, U256};
use ml_kem::{kem::{Decapsulate, DecapsulationKey}, Ciphertext, EncodedSizeUser, MlKem768, MlKem768Params};

pub const MAX: usize = 64;
const CT: usize = 1088;
const DK: usize = 2400;
static mut BUF: [u8; MAX * CT] = [0; MAX * CT];
static mut SCALAR: Scalar = Scalar::ZERO;
static mut KEM: Option<DecapsulationKey<MlKem768Params>> = None;
static mut GRID: Vec<(FieldElement, FieldElement)> = Vec::new();
static mut WORTH: Vec<u64> = Vec::new();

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

fn field(b: &[u8]) -> Option<FieldElement> { FieldElement::from_bytes(&FieldBytes::from(<[u8; 32]>::try_from(b).ok()?)).into() }
fn lanes(b: &[u8]) -> [u64; 4] { core::array::from_fn(|i| u64::from_le_bytes(b[i * 8..i * 8 + 8].try_into().unwrap())) }

/// The points `walk` and `deposits` add to each blinding, kept until others are given: n of them (x then y, 32 bytes each) after those already given, or in their place with `first`.
/// How many there are now; 0 when one is out of the field, and then there are none.
#[no_mangle]
pub extern "C" fn grid(first: u32, n: u32) -> u32 {
    let g = unsafe { &mut *addr_of_mut!(GRID) };
    if first != 0 { g.clear(); }
    if n as usize > MAX * CT / 64 { return 0; }
    for p in io()[..n as usize * 64].chunks_exact(64) {
        let (Some(x), Some(y)) = (field(&p[..32]), field(&p[32..])) else { g.clear(); return 0 };
        g.push((x, y));
    }
    g.len() as u32
}

/// What each point of the grid is worth, for `deposits`: n of them, 8 bytes each, big-endian.
#[no_mangle]
pub extern "C" fn worth(n: u32) -> u32 {
    let v = unsafe { &mut *addr_of_mut!(WORTH) };
    if n as usize > MAX * CT / 8 { return 0; }
    *v = io()[..n as usize * 8].chunks_exact(8).map(|b| u64::from_le_bytes(b.try_into().unwrap())).collect();
    v.len() as u32
}

// Every point of the grid plus `blinding` times the generator: its x and y, as lanes. The additions share one inversion; a point with the blinding's own x would need another formula, and has no
// inverse here: then there is no answer, and the script works it out.
fn sums(g: &[(FieldElement, FieldElement)], blinding: &[u8]) -> Option<Vec<([u64; 4], [u64; 4])>> {
    let s = <Scalar as Reduce<U256>>::reduce(U256::from_be_slice(blinding));
    let q = (ProjectivePoint::GENERATOR * s).to_affine().to_encoded_point(false);
    let (qx, qy) = (field(q.x()?)?, field(q.y()?)?);
    let (nx, ny) = (qx.negate(1), qy.negate(1));
    let mut before = Vec::with_capacity(g.len());
    let mut all = FieldElement::ONE;
    for (x, _) in g { before.push(all); all *= &(*x + &nx); }
    let mut inv = Option::<FieldElement>::from(all.invert())?;
    let mut at = vec![([0u64; 4], [0u64; 4]); g.len()];
    for k in (0..g.len()).rev() {
        let (x, y) = &g[k];
        let slope = (*y + &ny) * &(inv * &before[k]);
        inv *= &(*x + &nx);
        let sx = (slope.square() + &x.negate(1) + &nx).normalize();
        let sy = (slope * &(qx + &sx.negate(1)) + &ny).normalize();
        at[k] = (lanes(&sx.to_bytes()), lanes(&sy.to_bytes()));
    }
    Some(at)
}

// keccak256 of three or four words of 32 bytes, which fit in one block
fn keccak<const N: usize>(words: [&[u64; 4]; N]) -> [u64; 4] {
    let mut st = [0u64; 25];
    for (i, w) in words.iter().enumerate() { st[i * 4..i * 4 + 4].copy_from_slice(&w[..]); }
    st[N * 4] ^= 1;
    st[16] ^= 1 << 63;
    keccak::f1600(&mut st);
    [st[0], st[1], st[2], st[3]]
}

/// Which of the notes a blinding could have made are among `w` leaves. In: the blinding (32 bytes), `o` of (asset id, owner) and the leaves. For every pair and every
/// point of the grid the leaf is keccak256(asset id, x, y, owner) of that point plus blinding times the generator. Out: (pair, point) of each match, two u32 little-endian,
/// in that order. How many; u32::MAX when this cannot be worked out here.
#[no_mangle]
pub extern "C" fn walk(o: u32, w: u32) -> u32 {
    let (o, w, b, g) = (o as usize, w as usize, io(), unsafe { &*addr_of_mut!(GRID) });
    if g.is_empty() || o == 0 || w == 0 || 32 + o * 64 + w * 32 > b.len() { return u32::MAX; }
    let Some(at) = sums(g, &b[..32]) else { return u32::MAX };
    let mut pairs: Vec<([u64; 4], [u64; 4])> = b[32..32 + o * 64].chunks_exact(64).map(|p| (lanes(&p[..32]), lanes(&p[32..]))).collect();
    let want: Vec<[u64; 4]> = b[32 + o * 64..32 + o * 64 + w * 32].chunks_exact(32).map(lanes).collect();
    let mut hits = 0;
    for (i, (asset, owner)) in pairs.iter().enumerate() {
        for (k, (x, y)) in at.iter().enumerate() {
            let leaf = keccak([asset, x, y, owner]);
            if want.iter().any(|l| *l == leaf) {
                if (hits + 1) * 8 > b.len() { return u32::MAX; }
                b[hits * 8..hits * 8 + 4].copy_from_slice(&(i as u32).to_le_bytes());
                b[hits * 8 + 4..hits * 8 + 8].copy_from_slice(&(k as u32).to_le_bytes());
                hits += 1;
            }
        }
    }
    black_box(&mut pairs).fill(Default::default());
    hits as u32
}

/// The deposits a blinding could have made, one for each point of the grid. In: the blinding, the owner and the asset id, 32 bytes each. Out: the first 8 bytes of each
/// deposit's id, keccak256(asset id, worth, keccak256(x, y, owner)) of that point plus blinding times the generator. How many; u32::MAX when this cannot be worked out here.
#[no_mangle]
pub extern "C" fn deposits() -> u32 {
    let (b, g, v) = (io(), unsafe { &*addr_of_mut!(GRID) }, unsafe { &*addr_of_mut!(WORTH) });
    if g.is_empty() || g.len() != v.len() || g.len() * 8 > b.len() { return u32::MAX; }
    let (owner, asset) = (lanes(&b[32..64]), lanes(&b[64..96]));
    let Some(at) = sums(g, &b[..32]) else { return u32::MAX };
    for (k, (x, y)) in at.iter().enumerate() {
        let id = keccak([&asset, &[0, 0, 0, v[k]], &keccak([x, y, &owner])]);
        b[k * 8..k * 8 + 8].copy_from_slice(&id[0].to_le_bytes());
    }
    g.len() as u32
}

/// Forgets the keys, whatever the buffer holds and what the last call left on the stack.
#[no_mangle]
pub extern "C" fn clear() {
    unsafe { *addr_of_mut!(SCALAR) = Scalar::ZERO; *addr_of_mut!(KEM) = None; }
    io().fill(0);
    black_box(&mut [0u8; 1 << 17]);
}
