//! Pool S: the mint guest's verification for `BridgeGate.bridgeMint` (contracts/poolv2/src/BridgeGate.sol).
//!
//! A mint is the way a Bitcoin note comes back to Ethereum: the holder burns the note with a 0x2B reflected burn, the relay
//! guest records `burnId -> destCommitment` in the burn set (`GateScan::fold_burn`), and this proves, for each burn:
//!   1. the burn is in the attested burn set, with a destination commitment that pins the pool note (`inner`), the
//!      amount delivered (`unitsOut`), the hash of the discovery memo the pool note travels with (`memoHash`) and who
//!      may take the relay fee (`feeTo`, zero = anyone), so a relayer cannot redirect it, skim more than the burner
//!      allowed, strip or swap the memo, or front-run the relayer that paid for the proof by taking its fee;
//!   2. the burned note is a member of the attested Bitcoin note tree (the gate marks pool roots it has seen);
//!   3. the burned note's secp256k1 commitment OPENS to `unitsOut + fee`, revealing the units publicly because the pool's
//!      `shield` takes a public amount.
//! Secp256k1 and keccak only: no kernel, no range proof, no BN254. The gate caps the damage of any forged proof at the units
//! it escrowed for that asset, and allows one mint per burn.
//!
//! The burn envelope (0x2B) carries no amount, only `destCommitment` and the target binding. The amount lives in the note's
//! commitment, so the opener (the burner, or whoever the burner told) supplies `(total_units, blinding)`. A cross-out
//! minted note has zero blinding; after a 0x39 transfer it is arbitrary.

use crate::gate_stream::read_each;
use crate::{
    be_lt, bridge_burn_id, btc_note_leaf, btc_note_leaf_bound, from_affine_xy, keccak_merkle_verify, kn, pedersen_commit_xy,
    utxo_membership, BURN_SOURCE_REFLECTED,
};

/// Domain for the destination commitment a mint burn pins:
/// `keccak(DOMAIN || inner || unitsOut_be8 || memoHash || feeTo_20)`.
pub const GATE_DEST_DOMAIN: &[u8] = b"tacit-gate-dest-v3";
/// `MintPV.version`: the gate reverts on anything else.
pub const MINT_VERSION: u16 = 1;

/// The hash of a mint's discovery memo: `keccak256(memo)`. An EMPTY memo is allowed; its hash is `keccak256("")`. The gate
/// recomputes this over the memo calldata it is handed and requires it to equal the `memoHash` this proof commits, so the
/// memo cannot be dropped or replaced by whoever submits the mint.
pub fn memo_hash(memo: &[u8]) -> [u8; 32] {
    crate::keccak_bytes(memo)
}

/// The BLS12-381 scalar field order R (big-endian): every pool note's `inner` must be below it.
pub const BLS12_381_R: [u8; 32] = [
    0x73, 0xed, 0xa7, 0x53, 0x29, 0x9d, 0x7d, 0x48, 0x33, 0x39, 0xd8, 0x08, 0x09, 0xa1, 0xd8, 0x05, 0x53, 0xbd, 0xa4, 0x02, 0xff, 0xfe, 0x5b, 0xfe,
    0xff, 0xff, 0xff, 0xff, 0x00, 0x00, 0x00, 0x01,
];

/// The destination commitment a burner puts in the 0x2B envelope for a mint into pool v2. It pins the pool note's secret
/// commitment (`inner`, a field element the pool re-checks), the units delivered and the memo hash, so the relay fee
/// (`total - unitsOut`) is the burner's choice and the memo (which a recipient needs to ever find and spend the note) is the
/// burner's, and so is who collects that fee (`fee_to`; the zero address means anyone may): none of them can be changed by
/// whoever submits the mint, and a mempool observer that copies a relayer's proof cannot redirect the fee to itself.
pub fn gate_dest_commitment(inner: &[u8; 32], units_out: u64, memo_hash: &[u8; 32], fee_to: &[u8; 20]) -> [u8; 32] {
    kn(&[GATE_DEST_DOMAIN, inner, &units_out.to_be_bytes(), memo_hash, fee_to])
}

/// Everything the mint proof needs about one burn (witnessed; every field is bound by a check below).
#[derive(Clone, Debug)]
pub struct MintWitness {
    /// The Bitcoin outpoint the 0x2B burn tx spent.
    pub spent_txid: [u8; 32],
    pub spent_vout: u32,
    /// The burned note: its asset (the gate's bridge id), commitment, spend authority and generation tag (0 = the unbound
    /// cross-out note, 1 = a bound 0x39 note).
    pub asset: [u8; 32],
    pub cx: [u8; 32],
    pub cy: [u8; 32],
    pub auth_key: [u8; 32],
    pub bound: u8,
    /// The burn envelope's target chain binding. Must be THIS deployment's.
    pub target: [u8; 32],
    /// The opening of the note's commitment: `C = total_units*H + blinding*G`.
    pub total_units: u64,
    pub blinding: [u8; 32],
    /// What the burner pinned through the destination commitment.
    pub units_out: u64,
    pub inner: [u8; 32],
    /// `keccak256(memo)` of the discovery memo the burner pinned (`keccak256("")` for none).
    pub memo_hash: [u8; 32],
    /// Who the burner allowed to collect the fee; all zero = anyone.
    pub fee_to: [u8; 20],
    /// Note-tree membership of the burned note's leaf.
    pub note_index: u64,
    pub note_path: Vec<[u8; 32]>,
    /// Burn-set membership (the entry's successor key and position).
    pub burn_next: [u8; 32],
    pub burn_index: u64,
    pub burn_path: Vec<[u8; 32]>,
}

/// One verified mint: exactly the gate's `Mint` struct.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Minted {
    pub bridge_id: [u8; 32],
    pub burn_id: [u8; 32],
    pub units_out: u64,
    pub fee: u64,
    pub inner: [u8; 32],
    pub memo_hash: [u8; 32],
    pub fee_to: [u8; 20],
}

/// Verifies one burn against the attested roots. `chain_binding` is the gate's CHAIN_BINDING.
pub fn verify_mint(
    chain_binding: &[u8; 32],
    burn_root: &[u8; 32],
    pool_root: &[u8; 32],
    w: &MintWitness,
) -> Result<Minted, &'static str> {
    if &w.target != chain_binding {
        return Err("mint: the burn targets another deployment");
    }
    if w.units_out == 0 {
        return Err("mint: zero units out");
    }
    // The pool's `shield` hashes `inner` into the note and refuses anything >= R, which would revert the whole mint
    // batch: a burn that pinned such a value can never be paid out, so it is refused here, before it is proven.
    if !be_lt(&w.inner, &BLS12_381_R) {
        return Err("mint: inner is not a BLS12-381 scalar field element (>= R)");
    }
    if w.units_out > w.total_units {
        return Err("mint: units out exceeds the note's value (negative fee)");
    }
    from_affine_xy(&w.cx, &w.cy).ok_or("mint: commitment is not a curve point")?;
    // The note's leaf over ITS OWN generation domain, the same the relay's fold_burn used.
    let src_leaf = match w.bound {
        1 => btc_note_leaf_bound(&w.asset, &w.cx, &w.cy, &w.auth_key, chain_binding),
        0 => btc_note_leaf(&w.asset, &w.cx, &w.cy, &w.auth_key),
        _ => return Err("mint: unknown note generation domain"),
    };
    let burn_id = bridge_burn_id(BURN_SOURCE_REFLECTED, &w.spent_txid, w.spent_vout, &src_leaf, &w.target);
    // 1. The burn is in the burn set, with a value that is exactly the destination commitment for
    //    (inner, unitsOut, memoHash, feeTo).
    let dest = gate_dest_commitment(&w.inner, w.units_out, &w.memo_hash, &w.fee_to);
    if !utxo_membership(burn_root, &burn_id, &w.burn_next, &dest, w.burn_index, &w.burn_path) {
        return Err("mint: burn is not in the burn set with this destination (inner / unitsOut / memoHash / feeTo)");
    }
    // 2. The burned note is in the attested note tree.
    if !keccak_merkle_verify(&src_leaf, w.note_index, &w.note_path, pool_root) {
        return Err("mint: burned note is not a member of the attested note tree");
    }
    // 3. The commitment opens to the total.
    if pedersen_commit_xy(w.total_units, &w.blinding) != (w.cx, w.cy) {
        return Err("mint: the commitment does not open to the claimed value");
    }
    Ok(Minted {
        bridge_id: w.asset,
        burn_id,
        units_out: w.units_out,
        fee: w.total_units - w.units_out,
        inner: w.inner,
        memo_hash: w.memo_hash,
        fee_to: w.fee_to,
    })
}

/// Verifies a whole batch. Refuses an empty batch and a repeated burn (the gate would revert the second as
/// `AlreadyMinted`; failing here saves a wasted proof). Any single bad burn fails the batch: a proof is all-or-nothing.
pub fn verify_mints(
    chain_binding: &[u8; 32],
    burn_root: &[u8; 32],
    pool_root: &[u8; 32],
    ws: &[MintWitness],
) -> Result<Vec<Minted>, &'static str> {
    if ws.is_empty() {
        return Err("mint: empty batch");
    }
    let mut out: Vec<Minted> = Vec::with_capacity(ws.len());
    for w in ws {
        let m = verify_mint(chain_binding, burn_root, pool_root, w)?;
        if out.iter().any(|o| o.burn_id == m.burn_id) {
            return Err("mint: a burn appears twice in the batch");
        }
        out.push(m);
    }
    Ok(out)
}

/// `abi.encode(MintPV)` for `BridgeGate.bridgeMint`'s `abi.decode(publicValues, (MintPV))`, byte for byte. `MintPV` has a
/// dynamic array, so it is a dynamic tuple: one leading offset word, then the head (version, chainBinding, burnRoot,
/// poolRoot, offset-to-mints), then the array (length, then each static 7-word `Mint` inline). Hand-rolled in the tested
/// core so the guest needs no ABI crate and the layout is pinned by a test and a Foundry decode of the same bytes.
pub fn encode_mint_pv(chain_binding: &[u8; 32], burn_root: &[u8; 32], pool_root: &[u8; 32], mints: &[Minted]) -> Vec<u8> {
    fn word_u64(v: u64) -> [u8; 32] {
        let mut w = [0u8; 32];
        w[24..].copy_from_slice(&v.to_be_bytes());
        w
    }
    let mut out = Vec::with_capacity(32 * (7 + 7 * mints.len()));
    out.extend_from_slice(&word_u64(32)); // offset of the tuple
    out.extend_from_slice(&word_u64(MINT_VERSION as u64)); // uint16 version, left-padded
    out.extend_from_slice(chain_binding);
    out.extend_from_slice(burn_root);
    out.extend_from_slice(pool_root);
    out.extend_from_slice(&word_u64(5 * 32)); // mints array offset, from the tuple start (5 head words)
    out.extend_from_slice(&word_u64(mints.len() as u64));
    for m in mints {
        out.extend_from_slice(&m.bridge_id);
        out.extend_from_slice(&m.burn_id);
        out.extend_from_slice(&word_u64(m.units_out));
        out.extend_from_slice(&word_u64(m.fee));
        out.extend_from_slice(&m.inner); // uint256 inner, big-endian: the 32 bytes as they are
        out.extend_from_slice(&m.memo_hash); // bytes32 memoHash
        out.extend_from_slice(&[0u8; 12]); // address feeTo, left-padded to a word
        out.extend_from_slice(&m.fee_to);
    }
    out
}

/// Reads one burn's witness (the stream order documented in `pool-s/mint/src/main.rs`).
pub fn read_mint_witness<I: crate::gate_stream::GuestIo>(io: &mut I) -> MintWitness {
    let spent_txid = io.r32();
    let spent_vout = io.u32();
    let asset = io.r32();
    let cx = io.r32();
    let cy = io.r32();
    let auth_key = io.r32();
    let bound = io.u8();
    let target = io.r32();
    let total_units = io.u64();
    let blinding = io.r32();
    let units_out = io.u64();
    let inner = io.r32();
    let memo_hash = io.r32();
    let fee_to = io.fixed::<20>();
    let note_index = io.u64();
    let note_path = io.path();
    let burn_next = io.r32();
    let burn_index = io.u64();
    let burn_path = io.path();
    MintWitness {
        spent_txid, spent_vout, asset, cx, cy, auth_key, bound, target, total_units, blinding, units_out, inner, memo_hash, fee_to,
        note_index, note_path, burn_next, burn_index, burn_path,
    }
}

/// The whole mint cycle, generic over the witness source. Returns the committed `MintPV` bytes.
pub fn run_mint<I: crate::gate_stream::GuestIo>(io: &mut I) -> Vec<u8> {
    let gate_chain_id = io.u64();
    let gate_address: [u8; 20] = io.fixed::<20>();
    let chain_binding = crate::gate_scan::gate_chain_binding(gate_chain_id, &gate_address);
    let burn_root = io.r32();
    let pool_root = io.r32();
    let n = io.u32();
    let ws: Vec<MintWitness> = read_each(n, || read_mint_witness(io));
    let minted = verify_mints(&chain_binding, &burn_root, &pool_root, &ws).expect("mint batch verifies");
    encode_mint_pv(&chain_binding, &burn_root, &pool_root, &minted)
}

/// Writes one burn's witness, in exactly the order `read_mint_witness` reads it.
pub fn write_mint_witness(w: &mut crate::gate_stream::StreamWriter, m: &MintWitness) {
    w.r32(&m.spent_txid).u32(m.spent_vout).r32(&m.asset).r32(&m.cx).r32(&m.cy).r32(&m.auth_key).u8(m.bound).r32(&m.target);
    w.u64(m.total_units).r32(&m.blinding).u64(m.units_out).r32(&m.inner).r32(&m.memo_hash).bytes(&m.fee_to);
    w.u64(m.note_index).path(&m.note_path).r32(&m.burn_next).u64(m.burn_index).path(&m.burn_path);
}

/// The mint guest's whole stream.
pub fn write_mint_stream(
    w: &mut crate::gate_stream::StreamWriter,
    gate_chain_id: u64,
    gate_address: &[u8; 20],
    burn_root: &[u8; 32],
    pool_root: &[u8; 32],
    ws: &[MintWitness],
) {
    w.u64(gate_chain_id).bytes(gate_address).r32(burn_root).r32(pool_root).u32(ws.len() as u32);
    for m in ws {
        write_mint_witness(w, m);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{imt_empty_root as _, keccak_merkle_root, merkle_root_from, utxo_leaf, KeccakTreeAccumulator, UtxoAccumulator, KECCAK_TREE_DEPTH};

    const CB: [u8; 32] = [0xcb; 32];
    const ASSET: [u8; 32] = [0x11; 32];
    const AUTH: [u8; 32] = [0x7e; 32];

    fn merkle_path(leaves: &[[u8; 32]], mut index: u64) -> Vec<[u8; 32]> {
        let zeros = crate::keccak_zeros();
        let mut path = Vec::with_capacity(KECCAK_TREE_DEPTH);
        let mut level: Vec<[u8; 32]> = leaves.to_vec();
        for i in 0..KECCAK_TREE_DEPTH {
            let sib = (index ^ 1) as usize;
            path.push(if sib < level.len() { level[sib] } else { zeros[i] });
            let mut next = Vec::new();
            let mut k = 0;
            while k * 2 < level.len() {
                let l = level[2 * k];
                let r = if 2 * k + 1 < level.len() { level[2 * k + 1] } else { zeros[i] };
                next.push(crate::kn(&[&l, &r]));
                k += 1;
            }
            level = next;
            index >>= 1;
        }
        path
    }

    /// The discovery memo note `i` travels with: note 0 has NONE (an empty memo is allowed), the others a distinct
    /// 1,152-byte one.
    fn memo_of(i: usize) -> Vec<u8> {
        if i == 0 {
            Vec::new()
        } else {
            vec![0xa0 + i as u8; 1152]
        }
    }

    /// Who may take note `i`'s fee: note 0 anyone (the zero address), the others one named relayer.
    fn fee_to_of(i: usize) -> [u8; 20] {
        if i == 0 {
            [0u8; 20]
        } else {
            [0xf0 + i as u8; 20]
        }
    }

    /// A world with `n` burned notes. Note i: value `1000 + i`, blinding `i` (0 = the transparent cross-out note),
    /// delivering `units_out = 900 + i` (a fee of 100) into pool note `inner = [0x40 + i; 32]`, with the memo `memo_of(i)`.
    struct World {
        burn_root: [u8; 32],
        pool_root: [u8; 32],
        ws: Vec<MintWitness>,
    }

    fn world(n: usize, bound: u8) -> World {
        world_with(n, bound, |i| 900 + i as u64)
    }

    /// Like `world`, with the units each burn pins chosen by the caller (to exercise a burn set that pins a bad amount).
    fn world_with(n: usize, bound: u8, units_out: impl Fn(usize) -> u64) -> World {
        world_full(n, bound, units_out, |i| [0x40 + i as u8; 32])
    }

    /// Like `world_with`, with the pool-note commitment each burn pins chosen by the caller too.
    fn world_full(n: usize, bound: u8, units_out: impl Fn(usize) -> u64, inner: impl Fn(usize) -> [u8; 32]) -> World {
        let mut ws: Vec<MintWitness> = Vec::new();
        let mut leaves: Vec<[u8; 32]> = Vec::new();
        for i in 0..n {
            let total = 1000 + i as u64;
            let mut blinding = [0u8; 32];
            blinding[31] = i as u8; // i = 0 is the zero blinding
            let (cx, cy) = pedersen_commit_xy(total, &blinding);
            let txid = [0xa0 + i as u8; 32];
            let leaf = if bound == 1 { btc_note_leaf_bound(&ASSET, &cx, &cy, &AUTH, &CB) } else { btc_note_leaf(&ASSET, &cx, &cy, &AUTH) };
            leaves.push(leaf);
            ws.push(MintWitness {
                spent_txid: txid, spent_vout: 0, asset: ASSET, cx, cy, auth_key: AUTH, bound, target: CB,
                total_units: total, blinding, units_out: units_out(i), inner: inner(i), memo_hash: memo_hash(&memo_of(i)), fee_to: fee_to_of(i),
                note_index: i as u64, note_path: vec![], burn_next: [0; 32], burn_index: 0, burn_path: vec![],
            });
        }
        // the note tree
        let mut tree = KeccakTreeAccumulator::new();
        for l in &leaves {
            tree.append(l);
        }
        let pool_root = tree.root();
        assert_eq!(pool_root, keccak_merkle_root(&leaves), "tree helpers agree");
        for (i, w) in ws.iter_mut().enumerate() {
            w.note_path = merkle_path(&leaves, i as u64);
            assert_eq!(merkle_root_from(&leaves[i], i as u64, &w.note_path), Some(pool_root));
        }
        // the burn set: burnId -> dest
        let mut burns = UtxoAccumulator::new();
        for (i, w) in ws.iter().enumerate() {
            let burn_id = bridge_burn_id(BURN_SOURCE_REFLECTED, &w.spent_txid, w.spent_vout, &leaves[i], &CB);
            burns.insert(&burn_id, &gate_dest_commitment(&w.inner, w.units_out, &w.memo_hash, &w.fee_to));
        }
        let burn_root = burns.root();
        let burn_leaves = burns.leaves();
        for (i, w) in ws.iter_mut().enumerate() {
            let burn_id = bridge_burn_id(BURN_SOURCE_REFLECTED, &w.spent_txid, w.spent_vout, &leaves[i], &CB);
            let (idx, next, _value) = burns.membership(&burn_id).expect("burn member");
            w.burn_next = next;
            w.burn_index = idx as u64;
            w.burn_path = merkle_path(&burn_leaves, idx as u64);
            assert!(utxo_membership(&burn_root, &burn_id, &w.burn_next, &gate_dest_commitment(&w.inner, w.units_out, &w.memo_hash, &w.fee_to), w.burn_index, &w.burn_path));
        }
        let _ = utxo_leaf; // (imported for the membership leaf shape; used inside utxo_membership)
        World { burn_root, pool_root, ws }
    }

    fn check(w: &World, mutate: impl Fn(&mut MintWitness)) -> Result<Minted, &'static str> {
        let mut x = w.ws[0].clone();
        mutate(&mut x);
        verify_mint(&CB, &w.burn_root, &w.pool_root, &x)
    }

    #[test]
    fn dest_commitment_binds_inner_units_memo_hash_and_fee_to_and_is_domain_separated() {
        let m = memo_hash(b"discovery ciphertext");
        let relayer = [0xaa; 20];
        let d = gate_dest_commitment(&[1; 32], 900, &m, &relayer);
        assert_eq!(d, gate_dest_commitment(&[1; 32], 900, &m, &relayer));
        assert_ne!(d, gate_dest_commitment(&[2; 32], 900, &m, &relayer), "inner is bound");
        assert_ne!(d, gate_dest_commitment(&[1; 32], 901, &m, &relayer), "units out is bound");
        assert_ne!(d, gate_dest_commitment(&[1; 32], 900, &memo_hash(b"other ciphertext"), &relayer), "the memo hash is bound");
        assert_ne!(d, gate_dest_commitment(&[1; 32], 900, &memo_hash(b""), &relayer), "a stripped (empty) memo is a different commitment");
        assert_ne!(d, gate_dest_commitment(&[1; 32], 900, &m, &[0xab; 20]), "the fee recipient is bound");
        assert_ne!(d, gate_dest_commitment(&[1; 32], 900, &m, &[0u8; 20]), "naming a relayer differs from 'anyone may take the fee'");
        // the exact layout the dapp encoder must reproduce
        let mut raw = Vec::new();
        raw.extend_from_slice(b"tacit-gate-dest-v3");
        raw.extend_from_slice(&[1; 32]);
        raw.extend_from_slice(&900u64.to_be_bytes());
        raw.extend_from_slice(&m);
        raw.extend_from_slice(&relayer);
        assert_eq!(d, crate::keccak_bytes(&raw));
    }

    #[test]
    fn a_submitter_cannot_swap_the_fee_recipient_the_burner_named() {
        let w = world(2, 0);
        // note 1 named relayer [0xf1; 20]; note 0 named nobody (the zero address: anyone may take the fee)
        verify_mints(&CB, &w.burn_root, &w.pool_root, &w.ws).expect("honest batch, named and open fee recipients");
        let check1 = |mutate: &dyn Fn(&mut MintWitness)| {
            let mut x = w.ws[1].clone();
            mutate(&mut x);
            verify_mint(&CB, &w.burn_root, &w.pool_root, &x)
        };
        assert!(check1(&|x| x.fee_to = [0xee; 20]).is_err(), "a mempool copier naming itself");
        assert!(check1(&|x| x.fee_to = [0u8; 20]).is_err(), "opening a named fee to anyone");
        assert!(check(&w, |x| x.fee_to = [0xee; 20]).is_err(), "naming a recipient on a burn that left the fee open");
        let m = verify_mints(&CB, &w.burn_root, &w.pool_root, &w.ws).unwrap();
        assert_eq!(m[0].fee_to, [0u8; 20], "zero is allowed: anyone may take the fee");
        assert_eq!(m[1].fee_to, [0xf1; 20], "the committed recipient is the burner's pin");
    }

    #[test]
    fn the_memo_hash_is_keccak256_of_the_memo_and_an_empty_memo_hashes_to_keccak256_of_nothing() {
        assert_eq!(memo_hash(b""), crate::keccak_bytes(&[]));
        let empty: String = memo_hash(b"").iter().map(|b| format!("{b:02x}")).collect();
        assert_eq!(empty, "c5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470", "keccak256(\"\")");
        assert_ne!(memo_hash(b"a"), memo_hash(b"b"));
    }

    #[test]
    fn a_submitter_cannot_strip_or_swap_the_memo_the_burner_pinned() {
        let w = world(2, 0);
        // note 1 was burned with a 1,152-byte memo; note 0 with none (an empty memo is a legitimate pin)
        verify_mints(&CB, &w.burn_root, &w.pool_root, &w.ws).expect("honest batch, empty and non-empty memos");
        let check1 = |mutate: &dyn Fn(&mut MintWitness)| {
            let mut x = w.ws[1].clone();
            mutate(&mut x);
            verify_mint(&CB, &w.burn_root, &w.pool_root, &x)
        };
        assert!(check1(&|x| x.memo_hash = memo_hash(b"")).is_err(), "stripped: the empty memo is not what was pinned");
        assert!(check1(&|x| x.memo_hash = memo_hash(&vec![0x11u8; 1152])).is_err(), "swapped for another memo");
        // and the reverse: a burn that pinned NO memo cannot be minted with one attached
        assert!(check(&w, |x| x.memo_hash = memo_hash(&[0xaa; 1152])).is_err(), "a memo added to a burn that pinned none");
        // the committed hash is the burner's pin, ready for the gate's keccak256(memos[i]) == memoHash check
        let m = verify_mints(&CB, &w.burn_root, &w.pool_root, &w.ws).unwrap();
        assert_eq!(m[0].memo_hash, memo_hash(b""));
        assert_eq!(m[1].memo_hash, memo_hash(&memo_of(1)));
    }

    #[test]
    fn an_honest_burn_mints_with_the_fee_the_burner_chose() {
        for bound in [0u8, 1] {
            let w = world(3, bound);
            let m = verify_mints(&CB, &w.burn_root, &w.pool_root, &w.ws).expect("honest batch");
            assert_eq!(m.len(), 3);
            for (i, x) in m.iter().enumerate() {
                assert_eq!(x.bridge_id, ASSET);
                assert_eq!(x.units_out, 900 + i as u64);
                assert_eq!(x.fee, 100, "fee = value - unitsOut, set by the burner via the destination commitment");
                assert_eq!(x.inner, [0x40 + i as u8; 32]);
                assert_eq!(x.memo_hash, memo_hash(&memo_of(i)));
                assert_eq!(x.fee_to, fee_to_of(i));
            }
            assert_ne!(m[0].burn_id, m[1].burn_id);
        }
    }

    #[test]
    fn the_transparent_cross_out_note_and_a_blinded_transferred_note_both_open() {
        let w = world(2, 0); // note 0: blinding 0 (a fresh cross-out mint), note 1: blinding 1 (moved by a transfer)
        assert_eq!(w.ws[0].blinding, [0u8; 32]);
        assert_ne!(w.ws[1].blinding, [0u8; 32]);
        verify_mints(&CB, &w.burn_root, &w.pool_root, &w.ws).expect("both open");
    }

    #[test]
    fn refuses_a_burn_aimed_at_another_deployment() {
        let w = world(1, 0);
        assert!(check(&w, |x| x.target = [0xdd; 32]).is_err());
        assert!(verify_mint(&[0xdd; 32], &w.burn_root, &w.pool_root, &w.ws[0]).is_err(), "and the gate's own binding is what the guest compares to");
    }

    #[test]
    fn refuses_a_burn_that_pinned_an_inner_the_pool_could_not_hash() {
        // the burn set really pins this inner, so only the field check can refuse it
        let at_r = world_full(1, 0, |i| 900 + i as u64, |_| BLS12_381_R);
        let err = verify_mint(&CB, &at_r.burn_root, &at_r.pool_root, &at_r.ws[0]).unwrap_err();
        assert!(err.contains("BLS12-381"), "{err}");
        let mut below = BLS12_381_R;
        below[31] -= 1; // R - 1 is the largest field element
        let ok = world_full(1, 0, |i| 900 + i as u64, |_| below);
        verify_mint(&CB, &ok.burn_root, &ok.pool_root, &ok.ws[0]).expect("R - 1 is a field element");
        let mut over = BLS12_381_R;
        over[0] = 0xff;
        let big = world_full(1, 0, |i| 900 + i as u64, |_| over);
        assert!(verify_mint(&CB, &big.burn_root, &big.pool_root, &big.ws[0]).is_err());
    }

    #[test]
    fn refuses_a_wrong_destination_pin() {
        let w = world(1, 0);
        assert!(check(&w, |x| x.inner = [0x99; 32]).is_err(), "a different pool note than the burner pinned");
        assert!(check(&w, |x| x.units_out -= 1).is_err(), "a different amount than the burner pinned (a relayer skimming)");
        assert!(check(&w, |x| x.units_out += 1).is_err(), "or inflating");
    }

    #[test]
    fn refuses_a_wrong_opening_and_a_negative_or_zero_amount() {
        let w = world(1, 0);
        assert!(check(&w, |x| x.total_units += 1).is_err(), "wrong value for the commitment");
        assert!(check(&w, |x| x.blinding = [0x55; 32]).is_err(), "wrong blinding");
        // value changed AND the destination re-pinned so only the opening can catch it
        let mut forged = w.ws[0].clone();
        forged.total_units = 5_000;
        assert!(verify_mint(&CB, &w.burn_root, &w.pool_root, &forged).is_err());
        assert!(check(&w, |x| x.units_out = 0).is_err(), "zero units out");
        assert!(check(&w, |x| x.units_out = x.total_units + 1).is_err(), "units out above the value");
        assert!(check(&w, |x| { x.cx = [0; 32]; x.cy = [0; 32]; }).is_err(), "not a curve point");
    }

    #[test]
    fn refuses_a_burn_set_that_itself_pins_a_zero_or_excessive_amount() {
        // Here the burn set really does contain the (inner, unitsOut) pin, so membership and the opening both pass:
        // only the explicit amount guards stand between this and a zero mint or an underflowing fee.
        let zero = world_with(1, 0, |_| 0);
        assert_eq!(verify_mint(&CB, &zero.burn_root, &zero.pool_root, &zero.ws[0]), Err("mint: zero units out"));
        let over = world_with(1, 0, |_| 1001); // the note is worth 1000
        assert_eq!(
            verify_mint(&CB, &over.burn_root, &over.pool_root, &over.ws[0]),
            Err("mint: units out exceeds the note's value (negative fee)")
        );
        // the boundary: delivering exactly the whole value (fee 0) is allowed
        let all = world_with(1, 0, |_| 1000);
        assert_eq!(verify_mint(&CB, &all.burn_root, &all.pool_root, &all.ws[0]).expect("fee 0").fee, 0);
    }

    #[test]
    fn refuses_a_note_or_burn_that_is_not_in_the_attested_trees() {
        let w = world(2, 0);
        assert!(check(&w, |x| x.note_index ^= 1).is_err(), "wrong note position");
        assert!(check(&w, |x| x.note_path[0] = [0xaa; 32]).is_err(), "bad note path");
        assert!(check(&w, |x| x.burn_index ^= 1).is_err(), "wrong burn position");
        assert!(check(&w, |x| x.burn_path[0] = [0xaa; 32]).is_err(), "bad burn path");
        assert!(check(&w, |x| x.burn_next = [0xaa; 32]).is_err(), "wrong successor key");
        assert!(check(&w, |x| x.spent_vout = 1).is_err(), "a different outpoint is a different burn id, absent from the set");
        assert!(check(&w, |x| x.spent_txid = [0xee; 32]).is_err());
        assert!(check(&w, |x| x.asset = [0x12; 32]).is_err(), "another asset: a different leaf and burn id");
        assert!(check(&w, |x| x.auth_key = [0x7f; 32]).is_err(), "another spend authority");
        assert!(check(&w, |x| x.bound = 1).is_err(), "the other generation domain");
        assert!(check(&w, |x| x.bound = 2).is_err(), "an unknown domain");
        assert!(verify_mint(&CB, &w.burn_root, &[0x01; 32], &w.ws[0]).is_err(), "a pool root the note is not in");
        assert!(verify_mint(&CB, &[0x01; 32], &w.pool_root, &w.ws[0]).is_err(), "a burn root the burn is not in");
    }

    #[test]
    fn a_batch_is_all_or_nothing_and_never_repeats_a_burn() {
        let w = world(2, 0);
        assert!(verify_mints(&CB, &w.burn_root, &w.pool_root, &[]).is_err(), "empty");
        let mut bad = w.ws.clone();
        bad[1].units_out += 1;
        assert!(verify_mints(&CB, &w.burn_root, &w.pool_root, &bad).is_err(), "one bad burn fails the batch");
        let dup = vec![w.ws[0].clone(), w.ws[0].clone()];
        assert!(verify_mints(&CB, &w.burn_root, &w.pool_root, &dup).is_err(), "the same burn twice");
    }

    #[test]
    fn the_public_values_encoding_is_the_solidity_abi_layout() {
        let ms = vec![
            Minted { bridge_id: [1; 32], burn_id: [2; 32], units_out: 900, fee: 100, inner: [3; 32], memo_hash: [7; 32], fee_to: [0x09; 20] },
            Minted { bridge_id: [4; 32], burn_id: [5; 32], units_out: 7, fee: 0, inner: [6; 32], memo_hash: memo_hash(b""), fee_to: [0u8; 20] },
        ];
        let e = encode_mint_pv(&[0xaa; 32], &[0xbb; 32], &[0xcc; 32], &ms);
        let w = |i: usize| &e[32 * i..32 * (i + 1)];
        let n = |i: usize| {
            assert!(w(i)[..24].iter().all(|b| *b == 0), "word {i} is a small number");
            u64::from_be_bytes(w(i)[24..].try_into().unwrap())
        };
        assert_eq!(e.len(), 32 * (7 + 7 * 2), "7 head words, then 7 static words per Mint");
        assert_eq!(n(0), 32, "offset of the tuple");
        assert_eq!(n(1), 1, "version");
        assert_eq!((w(2), w(3), w(4)), (&[0xaa; 32][..], &[0xbb; 32][..], &[0xcc; 32][..]));
        assert_eq!(n(5), 160, "offset of the mints array, from the tuple start");
        assert_eq!(n(6), 2, "array length");
        assert_eq!((w(7), w(8), n(9), n(10), w(11), w(12)), (&[1; 32][..], &[2; 32][..], 900, 100, &[3; 32][..], &[7; 32][..]));
        assert!(w(13)[..12].iter().all(|b| *b == 0) && w(13)[12..] == [0x09; 20], "feeTo is a left-padded address word");
        assert_eq!((w(14), w(15), n(16), n(17), w(18), w(19)), (&[4; 32][..], &[5; 32][..], 7, 0, &[6; 32][..], &memo_hash(b"")[..]));
        assert_eq!(w(20), &[0u8; 32][..], "a zero feeTo is the all-zero word (anyone may take the fee)");
        // emitted for the Foundry cross-check (test/fixtures/mint-pv.hex is generated from this, never hand-copied)
        if let Ok(path) = std::env::var("EMIT_MINT_PV_HEX") {
            let hex: String = e.iter().map(|b| format!("{b:02x}")).collect();
            std::fs::write(path, hex).unwrap();
        }
    }
}
