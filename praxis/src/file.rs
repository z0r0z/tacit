//! A lock as a file, so one person can make it and another open it: a header (parameters, the forms seed and the five
//! public inputs it encrypts to), then every group element, compressed. Points are read without curve-order checks: the
//! file's maker can only make it fail to open.
use crate::grid::{Big, Ciphertext, Grid};
use crate::pairing::{Bls12, G1, G2, GT};
use ark_bls12_381::{Fr, G1Affine, G1Projective, G2Affine, G2Projective};
use ark_ec::{pairing::PairingOutput, scalar_mul::ScalarMul, CurveGroup, PrimeGroup};
use ark_serialize::{CanonicalDeserialize, CanonicalSerialize, Compress, Validate};
use std::io::{self, Read, Write};

const MAGIC: &[u8; 8] = b"PXLOCK01";
const CHUNK: usize = 1 << 16;
/// no header word of a real lock is near this (the unknowns are capped near 1.23 million, n is a few thousand); the
/// bound keeps a made-up header from sizing an allocation, and K1 K2 from overflowing
const MAX_WORD: u64 = 1 << 22;

#[derive(Clone, Debug, PartialEq)]
pub struct Header {
    pub unknowns: usize,
    /// the extension degree n of the grid, with K1 K2 = n/2
    pub n: usize,
    pub k1: usize,
    pub k2: usize,
    pub jq: usize,
    pub jr: usize,
    /// the forms: k ring rows of degree d_r
    pub k: usize,
    pub d_r: usize,
    pub g: u64,
    pub seed: [u8; 32],
    pub public: [Fr; 5],
}

impl Header {
    pub fn grid(&self) -> Grid {
        Grid::new(self.n, self.k1, self.k2).chunks(self.jq, self.jr)
    }
    /// the nine words as the file writes them, u64 all through: a 32-bit host cannot truncate `g` on the way
    fn words(&self) -> [u64; 9] {
        [self.unknowns, self.n, self.k1, self.k2, self.jq, self.jr, self.k, self.d_r].map(|x| x as u64).into_iter().chain([self.g]).collect::<Vec<u64>>().try_into().expect("nine words")
    }
}

fn bad(why: &str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, why.to_string())
}

fn put_len(w: &mut impl Write, n: usize) -> io::Result<()> {
    w.write_all(&(n as u64).to_le_bytes())
}
/// no list in a lock is near this long
const MAX_LIST: u64 = 1 << 32;

fn get_len(r: &mut impl Read) -> io::Result<usize> {
    get_len_max(r, MAX_LIST as usize)
}
/// a list's length, refused if it is past `max`: where the header fixes a list's length, the file is held to it before
/// anything is read for it. Nothing here reserves room for a length a file claims: lists grow as their bytes arrive, so
/// a file costs memory in proportion to its own size.
fn get_len_max(r: &mut impl Read, max: usize) -> io::Result<usize> {
    let mut b = [0u8; 8];
    r.read_exact(&mut b)?;
    let n = u64::from_le_bytes(b);
    if n > MAX_LIST || n > max as u64 { return Err(bad("length out of range")); }
    Ok(n as usize)
}
fn put<T: CanonicalSerialize>(w: &mut impl Write, t: &T) -> io::Result<()> {
    t.serialize_compressed(w).map_err(|_| bad("write"))
}
fn get<T: CanonicalDeserialize>(r: &mut impl Read) -> io::Result<T> {
    T::deserialize_compressed(r).map_err(|_| bad("not a field or group element"))
}

/// points of one group, converted to affine a chunk at a time (one inversion per chunk)
fn put_points<P: CurveGroup>(w: &mut impl Write, v: impl ExactSizeIterator<Item = P>) -> io::Result<()> {
    let n = v.len();
    put_len(w, n)?;
    let mut it = v;
    let mut done = 0;
    while done < n {
        let chunk: Vec<P> = it.by_ref().take(CHUNK).collect();
        done += chunk.len();
        for a in P::normalize_batch(&chunk) { put(w, &a)?; }
    }
    Ok(())
}

/// the same points, decompressed on every core
fn get_points<A, P>(r: &mut impl Read, max: usize, wrap: impl Fn(A) -> P) -> io::Result<Vec<P>>
where
    A: CanonicalDeserialize + CanonicalSerialize + Send + Default,
    P: Send,
{
    let n = get_len_max(r, max)?;
    let size = A::default().compressed_size();
    let threads = std::thread::available_parallelism().map_or(1, |t| t.get());
    let mut out = Vec::new();
    let mut buf = Vec::new();
    let mut done = 0;
    while done < n {
        let m = (n - done).min(CHUNK);
        buf.resize(m * size, 0);
        r.read_exact(&mut buf)?;
        let per = m.div_ceil(threads) * size;
        let parts: Vec<Option<Vec<A>>> = std::thread::scope(|s| {
            let hs: Vec<_> = buf.chunks(per).map(|part| s.spawn(move || {
                part.chunks(size).map(|b| A::deserialize_with_mode(b, Compress::Yes, Validate::No).ok()).collect::<Option<Vec<A>>>()
            })).collect();
            hs.into_iter().map(|h| h.join().unwrap()).collect()
        });
        for p in parts {
            out.extend(p.ok_or_else(|| bad("not a group element"))?.into_iter().map(&wrap));
        }
        done += m;
    }
    Ok(out)
}

fn g1s(r: &mut impl Read, max: usize) -> io::Result<Vec<G1>> {
    get_points(r, max, |a: G1Affine| G1(a.into()))
}
fn g2s(r: &mut impl Read, max: usize) -> io::Result<Vec<G2>> {
    get_points(r, max, |a: G2Affine| G2(a.into()))
}
fn w1(w: &mut impl Write, v: &[G1]) -> io::Result<()> {
    put_points::<G1Projective>(w, v.iter().map(|p| p.0))
}
fn w2(w: &mut impl Write, v: &[G2]) -> io::Result<()> {
    put_points::<G2Projective>(w, v.iter().map(|p| p.0))
}

pub fn write<W: Write>(w: &mut W, h: &Header, ct: &Ciphertext<Fr, Bls12>) -> io::Result<()> {
    write_body(w, h, ct, |w| {
        put_len(w, ct.f.len())?;
        for row in &ct.f { for i in 0..2 { put_points::<G1Projective>(w, row.iter().map(|p| p[i].0))?; } }
        Ok(())
    }, |w, alpha| {
        let legs = if alpha { &ct.ah } else { &ct.h };
        put_len(w, legs.len())?;
        for row in legs { for i in 0..2 { put_points::<G2Projective>(w, row.iter().map(|p| p[i].0))?; } }
        Ok(())
    })
}

/// The same bytes as `write`, from `grid::encrypt_split`: the f rows and the h and ah legs are encoded a row at a time,
/// straight to affine points and into `w`, so a lock's points are never all in memory.
pub fn write_streamed<W: Write>(w: &mut W, h: &Header, ct: &Ciphertext<Fr, Bls12>, big: &Big<Fr>) -> io::Result<()> {
    let half = |row: &[(Fr, Fr)], i: usize, s: Fr| -> Vec<Fr> { row.iter().map(|p| s * if i == 0 { p.0 } else { p.1 }).collect() };
    write_body(w, h, ct, |w| {
        put_len(w, big.rows())?;
        for k1 in 0..big.rows() {
            let row = big.f_row(k1);
            for i in 0..2 { put_affine(w, &G1Projective::generator().batch_mul(&half(&row, i, Fr::from(1u64))))?; }
        }
        Ok(())
    }, |w, alpha| {
        let s = if alpha { big.alpha } else { Fr::from(1u64) };
        put_len(w, big.hv.len())?;
        for row in &big.hv { for i in 0..2 { put_affine(w, &G2Projective::generator().batch_mul(&half(row, i, s)))?; } }
        Ok(())
    })
}

fn put_affine<A: CanonicalSerialize>(w: &mut impl Write, v: &[A]) -> io::Result<()> {
    put_len(w, v.len())?;
    for a in v { put(w, a)?; }
    Ok(())
}

/// a lock in file order; `f` writes the f rows, `legs` the h legs (false) or the ah legs (true)
fn write_body<W: Write>(
    w: &mut W,
    h: &Header,
    ct: &Ciphertext<Fr, Bls12>,
    f: impl Fn(&mut W) -> io::Result<()>,
    legs: impl Fn(&mut W, bool) -> io::Result<()>,
) -> io::Result<()> {
    assert!(ct.n == h.unknowns && ct.g == h.g, "header and ciphertext disagree");
    write_header(w, h)?;

    f(w)?;
    w1(w, &ct.quo)?;
    put_len(w, ct.rem.len())?;
    for (k, _) in &ct.rem { put_len(w, *k)?; }
    put_points::<G1Projective>(w, ct.rem.iter().map(|(_, p)| p.0))?;
    w1(w, &ct.ycol)?;
    legs(w, false)?;
    legs(w, true)?;
    w2(w, &ct.s)?;
    w2(w, &ct.as_)?;
    for cube in [&ct.bquo, &ct.abquo, &ct.brem, &ct.abrem] {
        put_len(w, cube.len())?;
        for row in cube {
            put_len(w, row.len())?;
            for v in row { w2(w, v)?; }
        }
    }
    for tie in [&ct.btie, &ct.abtie] {
        put_len(w, tie.len())?;
        for (a, iota, v) in tie {
            put_len(w, *a)?;
            w.write_all(&[*iota as u8])?;
            w2(w, v)?;
        }
    }
    put(w, &ct.akappa.0)?;
    w.write_all(&ct.masked)?;
    w.flush()
}

pub fn write_header(w: &mut impl Write, h: &Header) -> io::Result<()> {
    w.write_all(MAGIC)?;
    for x in h.words() { w.write_all(&x.to_le_bytes())?; }
    w.write_all(&h.seed)?;
    for x in &h.public { put(w, x)?; }
    Ok(())
}

/// `praxis/STATEMENT-v2.md`'s ciphertext id: SHA-256 of the header without its public inputs (the magic, the nine
/// words and the seed), all fixed before any share is made
pub fn ciphertext_id(h: &Header) -> [u8; 32] {
    use sha2::{Digest, Sha256};
    let mut s = Sha256::new();
    s.update(MAGIC);
    for x in h.words() { s.update(x.to_le_bytes()); }
    s.update(h.seed);
    s.finalize().into()
}

/// SP1's field (KoalaBear): a nonce word at or above it is reduced by a release build and panics a debug one
pub const KOALABEAR: u32 = (1 << 31) - (1 << 24) + 1;

/// `praxis/STATEMENT-v2.md`'s proof nonce: the first 16 bytes of SHA-256("tacit-praxis-nonce-v2" ‖ ciphertext id) as four u32 words,
/// each read big-endian, then reduced into SP1's field: the words a decryptor hands SP1 (`with_proof_nonce`)
pub fn proof_nonce(h: &Header) -> [u32; 4] {
    use sha2::{Digest, Sha256};
    let d: [u8; 32] = Sha256::new().chain_update(b"tacit-praxis-nonce-v2").chain_update(ciphertext_id(h)).finalize().into();
    std::array::from_fn(|i| u32::from_be_bytes(d[4 * i..4 * i + 4].try_into().unwrap()) % KOALABEAR)
}

/// the nonce as SP1's Groth16 takes it in its fifth public input: Σ w_i · 2^(31·(3−i))
pub fn proof_nonce_input(words: [u32; 4]) -> Fr {
    let mut n = num_bigint::BigUint::from(0u32);
    for w in words { n = (n << 31u32) + num_bigint::BigUint::from(w % KOALABEAR); }
    Fr::from(n)
}
fn get_u64(r: &mut impl Read) -> io::Result<u64> {
    let mut b = [0u8; 8];
    r.read_exact(&mut b)?;
    Ok(u64::from_le_bytes(b))
}

pub fn read_header(r: &mut impl Read) -> io::Result<Header> {
    let mut magic = [0u8; 8];
    r.read_exact(&mut magic)?;
    if &magic != MAGIC { return Err(bad("not a lock file")); }
    let mut x = [0u64; 9];
    for v in &mut x { *v = get_u64(r)?; }
    let mut seed = [0u8; 32];
    r.read_exact(&mut seed)?;
    let mut public = [Fr::from(0u64); 5];
    for v in &mut public { *v = get(r)?; }
    // the words size every allocation and `Grid::new` asserts on them: a file may not make either one blow up
    if x[..8].iter().any(|&v| v == 0 || v > MAX_WORD) || x[8] == 0 { return Err(bad("a header word is out of range")); }
    let u = |i: usize| x[i] as usize;
    if u(1) % 2 != 0 || u(2) * u(3) != u(1) / 2 { return Err(bad("K1 K2 is not n/2")); }
    Ok(Header { unknowns: u(0), n: u(1), k1: u(2), k2: u(3), jq: u(4), jr: u(5), k: u(6), d_r: u(7), g: x[8], seed, public })
}

/// the lengths of every list in a lock that its header fixes: the f rows and the legs have one pair for each of the
/// unknowns and one more, there are `3 K2` legs and K1 rows, the chunked columns have `jq` and `jr` entries, and the
/// tie lists follow the index set `grid::I`. The quotient and remainder lists depend on the system's own size (its
/// QAP), which a header does not carry: `grid::combine` meets those.
fn check_dims(h: &Header, ct: &Ciphertext<Fr, Bls12>) -> io::Result<()> {
    let (legs, n1) = (3 * h.k2, h.unknowns + 1);
    if ct.f.len() != h.k1 || ct.f.iter().any(|row| row.len() != n1) { return Err(bad("the f rows do not match the header")); }
    if ct.ycol.len() != n1 { return Err(bad("the y column does not match the header")); }
    for part in [&ct.h, &ct.ah] {
        if part.len() != legs || part.iter().any(|leg| leg.len() != n1) { return Err(bad("the legs do not match the header")); }
    }
    for (cube, width) in [(&ct.bquo, h.jq), (&ct.abquo, h.jq), (&ct.brem, h.jr), (&ct.abrem, h.jr)] {
        let fits = cube.len() == h.k1 && cube.iter().all(|row| row.len() == legs && row.iter().all(|chunks| chunks.len() == width));
        if !fits { return Err(bad("the chunked columns do not match the header")); }
    }
    for tie in [&ct.btie, &ct.abtie] {
        if tie.len() != crate::grid::I.len() { return Err(bad("the tie lists do not match the header")); }
        for ((a, iota, bases), (want_a, want_iota)) in tie.iter().zip(crate::grid::I) {
            let want = if want_iota == 0 { h.n - 1 } else { 2 * h.n - 1 };
            if *a != want_a || *iota != want_iota || bases.len() != want { return Err(bad("the tie lists do not match the header")); }
        }
    }
    Ok(())
}

pub fn read(r: &mut impl Read) -> io::Result<(Header, Ciphertext<Fr, Bls12>)> {
    let h = read_header(r)?;
    let (legs, n1) = (3 * h.k2, h.unknowns + 1);
    let pairs1 = |r: &mut _| -> io::Result<Vec<Vec<[G1; 2]>>> {
        (0..get_len_max(r, h.k1)?).map(|_| {
            let (a, b) = (g1s(r, n1)?, g1s(r, n1)?);
            if a.len() != b.len() { return Err(bad("uneven pair")); }
            Ok(a.into_iter().zip(b).map(|(x, y)| [x, y]).collect())
        }).collect()
    };
    let f = pairs1(r)?;
    if f.len() != h.k1 { return Err(bad("the f rows do not match the header")); }
    let quo = g1s(r, MAX_LIST as usize)?;
    let keys: Vec<usize> = (0..get_len(r)?).map(|_| get_len(r)).collect::<io::Result<_>>()?;
    let rem_points = g1s(r, MAX_LIST as usize)?;
    if keys.len() != rem_points.len() { return Err(bad("uneven remainder")); }
    let rem = keys.into_iter().zip(rem_points).collect();
    let ycol = g1s(r, n1)?;
    let mut legs_of = || -> io::Result<Vec<Vec<[G2; 2]>>> {
        (0..get_len_max(r, legs)?).map(|_| {
            let (a, b) = (g2s(r, n1)?, g2s(r, n1)?);
            if a.len() != b.len() { return Err(bad("uneven pair")); }
            Ok(a.into_iter().zip(b).map(|(x, y)| [x, y]).collect())
        }).collect()
    };
    let (hh, ah) = (legs_of()?, legs_of()?);
    let (s, as_) = (g2s(r, legs)?, g2s(r, legs)?);
    // one leg of each kind for each of the K2 exponents
    if [hh.len(), ah.len(), s.len(), as_.len()].iter().any(|&l| l != legs) { return Err(bad("the legs do not match the header")); }
    let mut cube = |width: usize| -> io::Result<Vec<Vec<Vec<G2>>>> {
        (0..get_len_max(r, h.k1)?).map(|_| (0..get_len_max(r, legs)?).map(|_| g2s(r, width)).collect()).collect()
    };
    let (bquo, abquo, brem, abrem) = (cube(h.jq)?, cube(h.jq)?, cube(h.jr)?, cube(h.jr)?);
    let mut tie = || -> io::Result<Vec<(usize, i8, Vec<G2>)>> {
        (0..get_len_max(r, crate::grid::I.len())?).map(|_| {
            let a = get_len(r)?;
            let mut i = [0u8; 1];
            r.read_exact(&mut i)?;
            Ok((a, i[0] as i8, g2s(r, 2 * h.n)?))
        }).collect()
    };
    let (btie, abtie) = (tie()?, tie()?);
    let akappa = GT(PairingOutput(get(r)?));
    let mut masked = [0u8; 32];
    r.read_exact(&mut masked)?;
    let ct = Ciphertext {
        n: h.unknowns, g: h.g, f, quo, rem, ycol, h: hh, ah, s, as_, bquo, abquo, brem, abrem, btie, abtie, akappa, masked,
    };
    check_dims(&h, &ct)?;
    Ok((h, ct))
}
