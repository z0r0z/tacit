//! Hash-only Bitcoin pool generation (DESIGN-btc-pool-pq.md): note, nullifier, one-time spend authority, body
//! codec and the spend relation the btc-pool-pq-prover guest proves. Every hash is SHA-256, and a note holds no
//! curve point: its value commitment, its spend authority and its nullifier key are all hashes.
//!
//! The one place a curve remains is the EXIT, which hands value to the outer Tacit layer as a Pedersen
//! commitment, because that is the outer layer's format.

use cxfer_core::{from_affine_xy, scalar_reduce_be, verify_pedersen_opening};
use sha2::{Digest, Sha256};

pub const OPCODE: u8 = 0x70;
pub const PV_VERSION: u16 = 2;
pub const MAX_IN: usize = 2;
pub const MAX_OUT: usize = 3;
/// Room for a hybrid ML-KEM-768 + secp256k1 memo (1,153 bytes) with headroom; the guest never reads it.
pub const MAX_MEMO: usize = 1536;
pub const TREE_DEPTH: usize = 32;
/// exit_vout ‖ Cx ‖ Cy ‖ dest_spk_hash, as in the outer layer.
pub const EXIT_LEN: usize = 4 + 32 + 32 + 32;
/// txid ‖ vout: an outpoint the carrier must spend, all zero for none.
pub const BIND_LEN: usize = 32 + 4;
/// vout ‖ value ‖ spk_hash.
pub const WANT_LEN: usize = 4 + 8 + 32;

// No tag is a prefix of another, so tag ‖ data never collides across two kinds of hash.
pub const TAG_LEAF: &[u8] = b"tacit-pqpool-leaf-v1";
pub const TAG_NF: &[u8] = b"tacit-pqpool-nf-v1";
pub const TAG_VC: &[u8] = b"tacit-pqpool-vc-v1";
pub const TAG_NK: &[u8] = b"tacit-pqpool-nk-v1";
pub const TAG_AUTH: &[u8] = b"tacit-pqpool-auth-v1";
pub const TAG_PK: &[u8] = b"tacit-pqpool-pk-v1";
pub const TAG_SPEND: &[u8] = b"tacit-pqpool-spend-v1";
pub const TAG_SK: &[u8] = b"tacit-pqpool-sk-v1";

/// Authority kind 1: one W-OTS key. Other kinds slot in without a leaf change, because the leaf commits only
/// to the hash of the descriptor.
pub const AUTH_KIND_WOTS: u8 = 0x01;
/// Authority kind 2: two (key, hash-lock) slots, either of which spends. Slot k is spent by the one-time key
/// whose kind-1 authority is `auth_k` together with a 32-byte `x` with SHA-256(x) = `lock_k`. The hash-lock
/// swap (DESIGN-btc-pool-pq.md §6) puts B's key with N's lock in slot 0 and N's key with B's lock in slot 1.
pub const AUTH_KIND_JOINT: u8 = 0x02;

// W-OTS over SHA-256, tweakable-hash form (as SPHINCS+-SHA2 "simple"): n = 32 bytes, w = 16.
pub const WOTS_N: usize = 32;
pub const WOTS_W: u32 = 16;
pub const WOTS_LEN1: usize = 64;
pub const WOTS_LEN2: usize = 3;
pub const WOTS_LEN: usize = WOTS_LEN1 + WOTS_LEN2;
pub const WOTS_SIG_LEN: usize = WOTS_LEN * WOTS_N;

pub fn h(parts: &[&[u8]]) -> [u8; 32] {
    let mut s = Sha256::new();
    for p in parts {
        s.update(p);
    }
    s.finalize().into()
}

/// value commitment = SHA-256(tag ‖ value(8, BE) ‖ blinding(32)). Binding by collision resistance, hiding by
/// the 256-bit blinding. The relation opens every commitment explicitly, so nothing needs it to be homomorphic.
pub fn value_commitment(value: u64, blinding: &[u8; 32]) -> [u8; 32] {
    h(&[TAG_VC, &value.to_be_bytes(), blinding])
}

/// nk_tag = SHA-256(tag ‖ nk). Any 32 bytes is a valid nk: a hash has no aliases to rule out.
pub fn nk_tag(nk: &[u8; 32]) -> [u8; 32] {
    h(&[TAG_NK, nk])
}

/// auth = SHA-256(tag ‖ kind ‖ pub_seed ‖ pk_root) for a single W-OTS key.
pub fn auth_wots(pub_seed: &[u8; 32], pk_root: &[u8; 32]) -> [u8; 32] {
    h(&[TAG_AUTH, &[AUTH_KIND_WOTS], pub_seed, pk_root])
}

/// auth = SHA-256(tag ‖ 0x02 ‖ auth_0 ‖ lock_0 ‖ auth_1 ‖ lock_1), the joint authority of kind 2.
pub fn auth_joint(auth_0: &[u8; 32], lock_0: &[u8; 32], auth_1: &[u8; 32], lock_1: &[u8; 32]) -> [u8; 32] {
    h(&[TAG_AUTH, &[AUTH_KIND_JOINT], auth_0, lock_0, auth_1, lock_1])
}

/// The hash-lock of a preimage: SHA-256(x), untagged, because it is the value Bitcoin's OP_SHA256 checks.
pub fn hash_lock(x: &[u8; 32]) -> [u8; 32] {
    Sha256::digest(x).into()
}

/// leaf = SHA-256(tag ‖ asset ‖ vc ‖ auth ‖ nk_tag). The memo is not in the leaf, as in the outer layer.
pub fn note_leaf(asset: &[u8; 32], vc: &[u8; 32], auth: &[u8; 32], nk_tag: &[u8; 32]) -> [u8; 32] {
    h(&[TAG_LEAF, asset, vc, auth, nk_tag])
}

/// nf = SHA-256(tag ‖ leaf ‖ nk ‖ leaf_index(8, BE)).
pub fn nullifier(leaf: &[u8; 32], nk: &[u8; 32], leaf_index: u64) -> [u8; 32] {
    h(&[TAG_NF, leaf, nk, &leaf_index.to_be_bytes()])
}

/// The message every input's one-time key signs: SHA-256(tag ‖ body).
pub fn spend_msg(body: &[u8]) -> [u8; 32] {
    h(&[TAG_SPEND, body])
}

// ---------------------------------------------------------------------------------------------- W-OTS

/// The chain hash F(pub_seed, i, j, x) = SHA-256(pub_seed ‖ 0^32 ‖ 0x01 ‖ i ‖ j ‖ 0x00 ‖ x). The first block
/// is the same for every step of one key, so its compression state is computed once and cloned: each step
/// then costs a single compression.
pub struct Chains {
    seed_state: Sha256,
}

impl Chains {
    pub fn new(pub_seed: &[u8; 32]) -> Self {
        let mut block = [0u8; 64];
        block[..32].copy_from_slice(pub_seed);
        let mut seed_state = Sha256::new();
        seed_state.update(block);
        Chains { seed_state }
    }

    fn f(&self, i: u8, j: u8, x: &[u8; 32]) -> [u8; 32] {
        let mut s = self.seed_state.clone();
        s.update([0x01, i, j, 0x00]);
        s.update(x);
        s.finalize().into()
    }

    /// x advanced from position `from` to position `to` of chain `i`.
    pub fn chain(&self, i: usize, from: u32, to: u32, x: &[u8; 32]) -> [u8; 32] {
        let mut cur = *x;
        for j in from..to {
            cur = self.f(i as u8, j as u8, &cur);
        }
        cur
    }
}

/// The 67 base-16 digits a key signs: 64 from the message, then 3 of the checksum Σ(15 − d), which stops a
/// forger from pushing any digit forward without pulling a checksum digit back.
pub fn wots_digits(msg: &[u8; 32]) -> [u32; WOTS_LEN] {
    let mut d = [0u32; WOTS_LEN];
    for (k, b) in msg.iter().enumerate() {
        d[2 * k] = (b >> 4) as u32;
        d[2 * k + 1] = (b & 0x0f) as u32;
    }
    let csum: u32 = d[..WOTS_LEN1].iter().map(|&x| WOTS_W - 1 - x).sum();
    d[WOTS_LEN1] = (csum >> 8) & 0x0f;
    d[WOTS_LEN1 + 1] = (csum >> 4) & 0x0f;
    d[WOTS_LEN1 + 2] = csum & 0x0f;
    d
}

fn pk_root_of(pub_seed: &[u8; 32], ends: &[[u8; 32]]) -> [u8; 32] {
    let mut s = Sha256::new();
    s.update(TAG_PK);
    s.update(pub_seed);
    for e in ends {
        s.update(e);
    }
    s.finalize().into()
}

fn wots_sk(sk_seed: &[u8; 32], pub_seed: &[u8; 32], i: usize) -> [u8; 32] {
    h(&[TAG_SK, sk_seed, pub_seed, &(i as u16).to_be_bytes()])
}

/// The public key root of the one-time key behind (sk_seed, pub_seed).
pub fn wots_keygen(sk_seed: &[u8; 32], pub_seed: &[u8; 32]) -> [u8; 32] {
    let c = Chains::new(pub_seed);
    let ends: Vec<[u8; 32]> =
        (0..WOTS_LEN).map(|i| c.chain(i, 0, WOTS_W - 1, &wots_sk(sk_seed, pub_seed, i))).collect();
    pk_root_of(pub_seed, &ends)
}

/// A one-time signature. Deterministic: signing the same message again gives the same bytes and reveals nothing
/// new. Signing a DIFFERENT message with the same key gives a forger chain positions it can combine, so a key
/// signs exactly one body.
pub fn wots_sign(sk_seed: &[u8; 32], pub_seed: &[u8; 32], msg: &[u8; 32]) -> Vec<[u8; 32]> {
    let c = Chains::new(pub_seed);
    let d = wots_digits(msg);
    (0..WOTS_LEN).map(|i| c.chain(i, 0, d[i], &wots_sk(sk_seed, pub_seed, i))).collect()
}

/// The public key root a signature implies for `msg`. A signature is valid exactly when this equals the
/// signer's key root, which the relation checks by recomputing `auth` and proving the leaf is in the tree.
pub fn wots_pk_from_sig(pub_seed: &[u8; 32], msg: &[u8; 32], sig: &[[u8; 32]]) -> Option<[u8; 32]> {
    if sig.len() != WOTS_LEN {
        return None;
    }
    let c = Chains::new(pub_seed);
    let d = wots_digits(msg);
    let ends: Vec<[u8; 32]> = (0..WOTS_LEN).map(|i| c.chain(i, d[i], WOTS_W - 1, &sig[i])).collect();
    Some(pk_root_of(pub_seed, &ends))
}

// ---------------------------------------------------------------------------------------------- tree

pub fn tree_zeros() -> [[u8; 32]; TREE_DEPTH + 1] {
    let mut z = [[0u8; 32]; TREE_DEPTH + 1];
    for i in 1..=TREE_DEPTH {
        z[i] = h(&[&z[i - 1], &z[i - 1]]);
    }
    z
}

/// The root a leaf at `index` reaches along `path` (siblings, leaf level first). Node = SHA-256(left ‖ right).
pub fn root_from_path(leaf: &[u8; 32], index: u64, path: &[[u8; 32]]) -> [u8; 32] {
    let mut cur = *leaf;
    for (d, sib) in path.iter().enumerate() {
        cur = if (index >> d) & 1 == 0 { h(&[&cur, sib]) } else { h(&[sib, &cur]) };
    }
    cur
}

// ---------------------------------------------------------------------------------------------- body

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Output {
    pub vc: [u8; 32],
    pub auth: [u8; 32],
    pub nk_tag: [u8; 32],
    pub memo: Vec<u8>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Exit {
    pub exit_vout: u32,
    pub cx: [u8; 32],
    pub cy: [u8; 32],
    pub dest_spk_hash: [u8; 32],
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Want {
    pub vout: u32,
    pub value: u64,
    pub spk_hash: [u8; 32],
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Body {
    pub asset: [u8; 32],
    pub h_anchor: u32,
    pub bind: [u8; BIND_LEN],
    pub nullifiers: Vec<[u8; 32]>,
    pub outputs: Vec<Output>,
    pub exit: Option<Exit>,
    pub want: Option<Want>,
}

struct Reader<'a> {
    b: &'a [u8],
    p: usize,
}

impl<'a> Reader<'a> {
    fn take(&mut self, n: usize) -> Result<&'a [u8], &'static str> {
        if self.p + n > self.b.len() {
            return Err("pq-pool: body truncated");
        }
        let s = &self.b[self.p..self.p + n];
        self.p += n;
        Ok(s)
    }
    fn arr<const N: usize>(&mut self) -> Result<[u8; N], &'static str> {
        Ok(self.take(N)?.try_into().unwrap())
    }
    fn u8(&mut self) -> Result<u8, &'static str> {
        Ok(self.take(1)?[0])
    }
    fn u16_le(&mut self) -> Result<u16, &'static str> {
        Ok(u16::from_le_bytes(self.arr()?))
    }
    fn u32_le(&mut self) -> Result<u32, &'static str> {
        Ok(u32::from_le_bytes(self.arr()?))
    }
    fn u64_le(&mut self) -> Result<u64, &'static str> {
        Ok(u64::from_le_bytes(self.arr()?))
    }
}

impl Body {
    /// The canonical parse. Everything it refuses, the relation refuses.
    ///   opcode(1) ‖ asset(32) ‖ h_anchor(u32 LE) ‖ bind(36) ‖ n_in(1) ‖ nf(32)* ‖ n_out(1)
    ///   ‖ per output: vc(32) ‖ auth(32) ‖ nk_tag(32) ‖ memo_len(u16 LE) ‖ memo
    ///   ‖ has_exit(1) ‖ [exit 100] ‖ has_want(1) ‖ [want 44]
    pub fn parse(b: &[u8]) -> Result<Body, &'static str> {
        let mut r = Reader { b, p: 0 };
        if r.u8()? != OPCODE {
            return Err("pq-pool: body opcode");
        }
        let asset = r.arr()?;
        let h_anchor = r.u32_le()?;
        let bind = r.arr()?;
        let n_in = r.u8()? as usize;
        if n_in == 0 || n_in > MAX_IN {
            return Err("pq-pool: n_in out of range");
        }
        let nullifiers = (0..n_in).map(|_| r.arr()).collect::<Result<Vec<_>, _>>()?;
        let n_out = r.u8()? as usize;
        if n_out > MAX_OUT {
            return Err("pq-pool: n_out out of range");
        }
        let mut outputs = Vec::with_capacity(n_out);
        for _ in 0..n_out {
            let vc = r.arr()?;
            let auth = r.arr()?;
            let nk_tag = r.arr()?;
            let ml = r.u16_le()? as usize;
            if ml > MAX_MEMO {
                return Err("pq-pool: memo too long");
            }
            outputs.push(Output { vc, auth, nk_tag, memo: r.take(ml)?.to_vec() });
        }
        let exit = match r.u8()? {
            0 => None,
            1 => {
                let e = Exit { exit_vout: r.u32_le()?, cx: r.arr()?, cy: r.arr()?, dest_spk_hash: r.arr()? };
                if from_affine_xy(&e.cx, &e.cy).is_none() {
                    return Err("pq-pool: exit commitment not a point");
                }
                Some(e)
            }
            _ => return Err("pq-pool: bad has_exit"),
        };
        let want = match r.u8()? {
            0 => None,
            1 => Some(Want { vout: r.u32_le()?, value: r.u64_le()?, spk_hash: r.arr()? }),
            _ => return Err("pq-pool: bad has_want"),
        };
        if n_out == 0 && exit.is_none() {
            return Err("pq-pool: spend has no outputs");
        }
        if r.p != b.len() {
            return Err("pq-pool: trailing bytes in body");
        }
        Ok(Body { asset, h_anchor, bind, nullifiers, outputs, exit, want })
    }

    pub fn encode(&self) -> Vec<u8> {
        let mut b = vec![OPCODE];
        b.extend_from_slice(&self.asset);
        b.extend_from_slice(&self.h_anchor.to_le_bytes());
        b.extend_from_slice(&self.bind);
        b.push(self.nullifiers.len() as u8);
        for n in &self.nullifiers {
            b.extend_from_slice(n);
        }
        b.push(self.outputs.len() as u8);
        for o in &self.outputs {
            b.extend_from_slice(&o.vc);
            b.extend_from_slice(&o.auth);
            b.extend_from_slice(&o.nk_tag);
            b.extend_from_slice(&(o.memo.len() as u16).to_le_bytes());
            b.extend_from_slice(&o.memo);
        }
        match &self.exit {
            None => b.push(0),
            Some(e) => {
                b.push(1);
                b.extend_from_slice(&e.exit_vout.to_le_bytes());
                b.extend_from_slice(&e.cx);
                b.extend_from_slice(&e.cy);
                b.extend_from_slice(&e.dest_spk_hash);
            }
        }
        match &self.want {
            None => b.push(0),
            Some(w) => {
                b.push(1);
                b.extend_from_slice(&w.vout.to_le_bytes());
                b.extend_from_slice(&w.value.to_le_bytes());
                b.extend_from_slice(&w.spk_hash);
            }
        }
        b
    }
}

// ---------------------------------------------------------------------------------------------- relation

#[derive(Clone, Debug)]
pub struct SpendInput {
    pub value: u64,
    pub blinding: [u8; 32],
    pub pub_seed: [u8; 32],
    pub nk: [u8; 32],
    pub leaf_index: u64,
    pub path: Vec<[u8; 32]>,
    pub sig: Vec<[u8; 32]>,
    /// None for a kind-1 note; for a kind-2 note, the slot this spend uses.
    pub joint: Option<JointSlot>,
}

/// How a kind-2 note is spent: the slot, the preimage of that slot's lock, and the OTHER slot's two hashes
/// (this slot's authority comes from the signature, its lock from the preimage).
#[derive(Clone, Debug)]
pub struct JointSlot {
    pub slot: u8,
    pub preimage: [u8; 32],
    pub other_auth: [u8; 32],
    pub other_lock: [u8; 32],
}

/// The authority an input proves: its key's kind-1 authority, or the kind-2 authority that key and the
/// preimage open in their slot.
pub fn input_auth(key_auth: &[u8; 32], joint: Option<&JointSlot>) -> Result<[u8; 32], &'static str> {
    let Some(j) = joint else { return Ok(*key_auth) };
    let lock = hash_lock(&j.preimage);
    match j.slot {
        0 => Ok(auth_joint(key_auth, &lock, &j.other_auth, &j.other_lock)),
        1 => Ok(auth_joint(&j.other_auth, &j.other_lock, key_auth, &lock)),
        _ => Err("pq-pool: joint slot"),
    }
}

#[derive(Clone, Debug)]
pub struct Opening {
    pub value: u64,
    pub blinding: [u8; 32],
}

#[derive(Clone, Debug)]
pub struct SpendWitness {
    pub body: Vec<u8>,
    pub root: [u8; 32],
    pub inputs: Vec<SpendInput>,
    /// One opening per pool output in body order, then the exit's when there is one.
    pub outputs: Vec<Opening>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Statement {
    pub root: [u8; 32],
    pub body_hash: [u8; 32],
}

impl Statement {
    /// abi.encode(uint16 2, bytes32 root, bytes32 sha256(body)).
    pub fn abi_encode(&self) -> [u8; 96] {
        let mut out = [0u8; 96];
        out[30..32].copy_from_slice(&PV_VERSION.to_be_bytes());
        out[32..64].copy_from_slice(&self.root);
        out[64..96].copy_from_slice(&self.body_hash);
        out
    }
}

/// The spend relation. Every public fact comes from the parsed body; the witness supplies only openings,
/// nullifier keys, one-time signatures and membership paths.
///
/// An input's signature is checked by recomputing its `auth` from the signature and proving the leaf built
/// with that `auth` is in the tree: a signature over any other body implies a different key root, a different
/// leaf, and no membership. A kind-2 input also supplies its slot's preimage, checked the same way.
pub fn verify_spend(w: &SpendWitness) -> Result<Statement, &'static str> {
    let body = Body::parse(&w.body)?;
    if w.inputs.len() != body.nullifiers.len() {
        return Err("pq-pool: input count does not match body");
    }
    for i in 0..body.nullifiers.len() {
        for j in (i + 1)..body.nullifiers.len() {
            if body.nullifiers[i] == body.nullifiers[j] {
                return Err("pq-pool: repeated nullifier");
            }
        }
    }
    let msg = spend_msg(&w.body);

    let mut sum_in: u128 = 0;
    for (inp, nf_body) in w.inputs.iter().zip(body.nullifiers.iter()) {
        // The tree has 2^32 slots; a wider index would pass membership under a second nullifier.
        if inp.path.len() != TREE_DEPTH || inp.leaf_index >> TREE_DEPTH != 0 {
            return Err("pq-pool: input membership");
        }
        let pk_root = wots_pk_from_sig(&inp.pub_seed, &msg, &inp.sig).ok_or("pq-pool: signature length")?;
        // A joint note's leaf commits to the kind-2 descriptor: a wrong preimage, a wrong slot or a key that
        // is not the slot's gives a different authority, a different leaf, and no membership.
        let auth = input_auth(&auth_wots(&inp.pub_seed, &pk_root), inp.joint.as_ref())?;
        let vc = value_commitment(inp.value, &inp.blinding);
        let leaf = note_leaf(&body.asset, &vc, &auth, &nk_tag(&inp.nk));
        if root_from_path(&leaf, inp.leaf_index, &inp.path) != w.root {
            return Err("pq-pool: input membership or signature");
        }
        if nullifier(&leaf, &inp.nk, inp.leaf_index) != *nf_body {
            return Err("pq-pool: nullifier mismatch");
        }
        sum_in += inp.value as u128;
    }

    if w.outputs.len() != body.outputs.len() + body.exit.is_some() as usize {
        return Err("pq-pool: output count does not match body");
    }
    let mut sum_out: u128 = 0;
    for (o, op) in body.outputs.iter().zip(w.outputs.iter()) {
        if value_commitment(op.value, &op.blinding) != o.vc {
            return Err("pq-pool: output opening");
        }
        sum_out += op.value as u128;
    }
    if let Some(e) = &body.exit {
        let op = &w.outputs[body.outputs.len()];
        let c = from_affine_xy(&e.cx, &e.cy).ok_or("pq-pool: exit commitment not a point")?;
        if !verify_pedersen_opening(&c, op.value, &scalar_reduce_be(&op.blinding)) {
            return Err("pq-pool: exit opening");
        }
        sum_out += op.value as u128;
    }
    if sum_in != sum_out {
        return Err("pq-pool: conservation");
    }

    let body_hash: [u8; 32] = Sha256::digest(&w.body).into();
    Ok(Statement { root: w.root, body_hash })
}

#[cfg(test)]
mod tests;
