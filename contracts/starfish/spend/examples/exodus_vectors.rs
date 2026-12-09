//! Writes the vectors `TacitV2Hasher` is held to, bit for bit (`contracts/starfish/test/TacitV2Hasher.t.sol`), from the spend crate's
//! own hash and the block crate's nullifier tree: the Poseidon2 round constants and diagonal as this crate's Plonky3 has them (which
//! `script/TacitV2Hasher.gen.mjs` writes into the contract), whole permutations, `compress`, `owner_from`, `leaf`, `nullifier`, the empty
//! subtree roots, 32-level note paths, SHA-256's compression function (`h64`, the nullifier tree's hash) and nullifier-tree paths, at
//! edge values and at a few hundred random ones from a fixed seed.
//!
//!   cargo run --example exodus_vectors            checks test/fixtures/exodus-hashes.json is current
//!   TACIT_V2_WRITE_FIXTURE=1 cargo run --example exodus_vectors   writes it

use p3_field::{Field, PrimeCharacteristicRing, PrimeField32};
use p3_koala_bear::{default_koalabear_poseidon2_16, GenericPoseidon2LinearLayersKoalaBear, KoalaBear, KOALABEAR_POSEIDON2_RC_16_EXTERNAL_FINAL, KOALABEAR_POSEIDON2_RC_16_EXTERNAL_INITIAL, KOALABEAR_POSEIDON2_RC_16_INTERNAL};
use p3_poseidon2::GenericPoseidon2LinearLayers;
use p3_symmetric::Permutation;
use rand::rngs::StdRng;
use rand::{RngExt, SeedableRng};
use tacit_block_v2::nf_tree::nf_absent;
use tacit_block_v2::testing::NfTree;
use tacit_block_v2::{h64, nf_record, nf_root_of, nf_zeros, NF_LEVELS};
use tacit_spend_v2::relation::word_of;
use tacit_spend_v2::{bind_hash, compress, leaf, node, nullifier, nullifier_key, owner_from, owner_of, zeros, Digest, DEPTH, F, RHO};

const FIXTURE: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../test/fixtures/exodus-hashes.json");
const P: u32 = 0x7f00_0001;

fn hex(b: &[u8]) -> String {
    let mut s = String::from("0x");
    for x in b {
        s.push_str(&format!("{x:02x}"));
    }
    s
}

fn words(ws: &[[u8; 32]]) -> String {
    format!("[{}]", ws.iter().map(|w| format!("\"{}\"", hex(w))).collect::<Vec<_>>().join(", "))
}

fn nums<T: ToString>(xs: &[T]) -> String {
    format!("[{}]", xs.iter().map(|x| x.to_string()).collect::<Vec<_>>().join(", "))
}

fn felt(r: &mut StdRng) -> F {
    // a quarter of the time an edge value, else uniform
    match r.random_range(0..16u32) {
        0 => F::ZERO,
        1 => F::ONE,
        2 => F::from_u32(P - 1),
        3 => F::from_u32(P - 2),
        _ => F::from_u32(r.random_range(0..P)),
    }
}

fn digest(r: &mut StdRng) -> Digest {
    core::array::from_fn(|_| felt(r))
}

fn bytes32(r: &mut StdRng) -> [u8; 32] {
    let mut w = [0u8; 32];
    for b in &mut w {
        *b = r.random();
    }
    w
}

fn canon(f: F) -> u32 {
    f.as_canonical_u32()
}

/// The root a leaf at `index` with `siblings` (bottom up) hashes to under the spend crate's node.
fn root_of(leaf: &Digest, index: u32, siblings: &[Digest]) -> Digest {
    let mut cur = *leaf;
    for (d, s) in siblings.iter().enumerate() {
        cur = if (index >> d) & 1 == 0 { node(&cur, s) } else { node(s, &cur) };
    }
    cur
}

fn main() {
    let mut r = StdRng::seed_from_u64(0x7ac17_e60d05);
    let perm = default_koalabear_poseidon2_16();
    let mut j = String::from("{\n");
    let mut field = |k: &str, v: String| j.push_str(&format!("  \"{k}\": {v},\n"));

    // ── the constants, as this revision of Plonky3 has them (the generator writes them into the contract) ──
    let flat = |rows: &[[KoalaBear; 16]]| rows.iter().flat_map(|row| row.iter().map(|x| canon(*x))).collect::<Vec<_>>();
    field("p", P.to_string());
    field("rcInitial", nums(&flat(&KOALABEAR_POSEIDON2_RC_16_EXTERNAL_INITIAL)));
    field("rcInternal", nums(&KOALABEAR_POSEIDON2_RC_16_INTERNAL.map(canon)));
    field("rcFinal", nums(&flat(&KOALABEAR_POSEIDON2_RC_16_EXTERNAL_FINAL)));
    // the internal layer's diagonal V (state_i -> sum + V_i * state_i), read off the crate's own internal linear layer: on the unit
    // vector e_i it gives sum + V_i = 1 + V_i at i; checked against the vector Plonky3 documents for width 16
    let diag: [F; 16] = core::array::from_fn(|i| {
        let mut e = [F::ZERO; 16];
        e[i] = F::ONE;
        GenericPoseidon2LinearLayersKoalaBear::internal_linear_layer(&mut e);
        e[i] - F::ONE
    });
    let inv = |k: u32| F::from_u32(2).exp_u64(k as u64).inverse();
    let documented = [-F::from_u32(2), F::ONE, F::from_u32(2), inv(1), F::from_u32(3), F::from_u32(4), -inv(1), -F::from_u32(3), -F::from_u32(4), inv(8), inv(3), inv(24), -inv(8), -inv(3), -inv(4), -inv(24)];
    assert_eq!(diag, documented, "the diagonal Plonky3 documents for KoalaBear16");
    field("diag", nums(&diag.map(canon)));

    // ── whole permutations: Plonky3's own test input, every element at its edges, and random states ──
    let mut perm_in: Vec<[F; 16]> = vec![
        [894848333, 1437655012, 1200606629, 1690012884, 71131202, 1749206695, 1717947831, 120589055, 19776022, 42382981, 1831865506, 724844064, 171220207, 1299207443, 227047920, 1783754913].map(F::from_u32),
        [F::ZERO; 16],
        [F::from_u32(P - 1); 16],
        core::array::from_fn(|i| F::from_u32(i as u32)),
    ];
    for _ in 0..60 {
        perm_in.push(core::array::from_fn(|_| felt(&mut r)));
    }
    let perm_out: Vec<[F; 16]> = perm_in.iter().map(|s| perm.permute(*s)).collect();
    field("permIn", nums(&perm_in.iter().flat_map(|s| s.map(canon)).collect::<Vec<_>>()));
    field("permOut", nums(&perm_out.iter().flat_map(|s| s.map(canon)).collect::<Vec<_>>()));

    // ── compress ──
    let (mut ca, mut cb, mut co) = (vec![], vec![], vec![]);
    for i in 0..256 {
        let (a, b) = if i == 0 { ([F::ZERO; 8], [F::ZERO; 8]) } else if i == 1 { ([F::from_u32(P - 1); 8], [F::from_u32(P - 1); 8]) } else { (digest(&mut r), digest(&mut r)) };
        let out = compress(&a, &b);
        let mut s = [F::ZERO; 16];
        s[..8].copy_from_slice(&a);
        s[8..].copy_from_slice(&b);
        let p = perm.permute(s);
        assert_eq!(core::array::from_fn::<F, 8, _>(|j| p[j] + a[j]), out, "compress is the first half of the permutation plus the input");
        ca.push(word_of(&a));
        cb.push(word_of(&b));
        co.push(word_of(&out));
    }
    field("compressA", words(&ca));
    field("compressB", words(&cb));
    field("compressOut", words(&co));

    // ── owner keys (from a bind key and a nullifier key, what an exodus reveals), leaf, nullifier ──
    let (mut binds, mut nks, mut owners, mut rhos, mut assets, mut values, mut indices, mut leaves, mut nfs) = (vec![], vec![], vec![], vec![], vec![], vec![], vec![], vec![], vec![]);
    for i in 0..128u32 {
        let (bind, spend) = (digest(&mut r), digest(&mut r));
        let nk = nullifier_key(&spend);
        let owner = owner_from(&bind_hash(&bind), &nk);
        assert_eq!(owner, owner_of(&bind, &spend));
        let rho: [F; RHO] = core::array::from_fn(|_| felt(&mut r));
        let asset = 1 + (i % 4);
        let value: u64 = match i % 8 {
            0 => 0,
            1 => u64::MAX,
            2 => 1,
            3 => 0xffff,
            4 => 0x1_0000,
            _ => r.random(),
        };
        let index: u32 = match i % 8 {
            0 => 0,
            1 => u32::MAX,
            2 => 0xffff,
            3 => 0x1_0000,
            _ => r.random(),
        };
        binds.push(word_of(&bind));
        nks.push(word_of(&nk));
        owners.push(word_of(&owner));
        rhos.extend(rho.map(canon));
        assets.push(asset);
        values.push(value);
        indices.push(index);
        leaves.push(word_of(&leaf(&owner, &rho, F::from_u32(asset), value)));
        nfs.push(word_of(&nullifier(&nk, index)));
    }
    field("bindKeys", words(&binds));
    field("nullifierKeys", words(&nks));
    field("owners", words(&owners));
    field("rhos", nums(&rhos));
    field("assets", nums(&assets));
    field("values", nums(&values));
    field("indices", nums(&indices));
    field("leaves", words(&leaves));
    field("nullifiers", words(&nfs));

    // ── the empty subtree roots of both trees ──
    let z: Vec<[u8; 32]> = zeros().iter().map(word_of).collect();
    assert_eq!(z.len(), DEPTH + 1);
    field("noteZeros", words(&z));
    field("nfZeros", words(nf_zeros()));

    // ── 32-level note paths: the indices at their edges and random ones, random siblings and some of the empty subtree's ──
    let (mut pl, mut pi, mut ps, mut pr) = (vec![], vec![], vec![], vec![]);
    for i in 0..24u32 {
        let lf = digest(&mut r);
        let index = match i {
            0 => 0,
            1 => u32::MAX,
            2 => 0x5555_5555,
            3 => 0xaaaa_aaaa,
            _ => r.random(),
        };
        let siblings: Vec<Digest> = (0..DEPTH).map(|d| if i % 3 == 0 && d % 2 == 0 { zeros()[d] } else { digest(&mut r) }).collect();
        pl.push(word_of(&lf));
        pi.push(index);
        ps.extend(siblings.iter().map(word_of));
        pr.push(word_of(&root_of(&lf, index, &siblings)));
    }
    field("pathLeaf", words(&pl));
    field("pathIndex", nums(&pi));
    field("pathSiblings", words(&ps));
    field("pathRoot", words(&pr));

    // ── SHA-256's compression function on one block (the nullifier tree's h64) ──
    let (mut ha, mut hb, mut ho) = (vec![], vec![], vec![]);
    for i in 0..256 {
        let (a, b) = match i {
            0 => ([0u8; 32], [0u8; 32]),
            1 => ([0xff; 32], [0xff; 32]),
            _ => (bytes32(&mut r), bytes32(&mut r)),
        };
        ha.push(a);
        hb.push(b);
        ho.push(h64(&a, &b));
    }
    field("h64A", words(&ha));
    field("h64B", words(&hb));
    field("h64Out", words(&ho));

    // ── a nullifier tree of 300 records: the record below each of 40 absent values, with its path to the root ──
    let mut t = NfTree::default();
    for _ in 0..299 {
        t.insert(&word_of(&digest(&mut r)));
    }
    let (root, size) = (t.root(), t.records.len() as u64);
    let (mut av, mut lv, mut ln, mut li, mut lp) = (vec![], vec![], vec![], vec![], vec![]);
    for i in 0..40 {
        // the largest value of all (the record below points at nothing) among them
        let v = if i == 0 { [0x7f; 32] } else { word_of(&digest(&mut r)) };
        let w = t.absent(&v).expect("a random value is not in the tree");
        assert!(nf_absent(&root, size, &v, &w));
        assert_eq!(nf_root_of(&nf_record(&w.value, &w.next), w.index, &w.path), root);
        assert_eq!(w.path.len(), NF_LEVELS);
        av.push(v);
        lv.push(w.value);
        ln.push(w.next);
        li.push(w.index);
        lp.extend(w.path);
    }
    field("nfRoot", format!("\"{}\"", hex(&root)));
    field("nfSize", size.to_string());
    field("nfAbsent", words(&av));
    field("nfLowValue", words(&lv));
    field("nfLowNext", words(&ln));
    field("nfLowIndex", nums(&li));
    field("nfLowPath", words(&lp));
    j.truncate(j.len() - 2);
    j.push_str("\n}\n");

    if std::env::var("TACIT_V2_WRITE_FIXTURE").as_deref() == Ok("1") {
        std::fs::write(FIXTURE, &j).unwrap();
        println!("wrote {FIXTURE}");
    } else {
        assert_eq!(std::fs::read_to_string(FIXTURE).expect("the fixture (TACIT_V2_WRITE_FIXTURE=1 writes it)"), j, "the fixture is stale");
        println!("{FIXTURE} is current");
    }
}
