//! This relation as the block program takes it (`tacit_block_v2::Relation`): 32-byte words for its public values, the note tree's
//! node hash and empty roots, and the proof check.
//!
//! A digest (root, nullifier, leaf) is its eight field elements as 4-byte big-endian words, each below KoalaBear's modulus. The body
//! hash is eight such words below 2^30 (`tacit_block_v2::body_hash`). The asset word holds 1 to 4 (ETH, TAC, DAI, wstETH). A value
//! word holds a u64.

use crate::{compress, verify, zeros, Digest, Statement, DEPTH, F};
use p3_field::{PrimeCharacteristicRing, PrimeField32};
use std::sync::OnceLock;
use tacit_block_v2::{Relation, ASSETS, PUBLICS, TREE_DEPTH};

/// What the relation id names; change it with any change to the AIR or the parameters.
pub const ID_DESCRIPTION: &str = "tacit-spend-v2 relation 2 split keys rho 6 plonky3 0d803737b681774186cd283b1fd2d8e493655c82 koalabear quintic sha256 hiding 5 rows 128 blowup 2^6 queries 30 pow 20 arity 2^3";

/// The spend relation: this AIR at these proof parameters.
pub struct SpendRelation;

const MODULUS: u32 = 0x7f00_0001;

/// A word's eight field elements, when each is canonical.
pub fn digest_of(w: &[u8; 32]) -> Option<Digest> {
    let mut d = [F::ZERO; 8];
    for (i, x) in d.iter_mut().enumerate() {
        let v = u32::from_be_bytes(w[4 * i..4 * i + 4].try_into().unwrap());
        if v >= MODULUS {
            return None;
        }
        *x = F::from_u32(v);
    }
    Some(d)
}

pub fn word_of(d: &Digest) -> [u8; 32] {
    let mut w = [0u8; 32];
    for (i, x) in d.iter().enumerate() {
        w[4 * i..4 * i + 4].copy_from_slice(&x.as_canonical_u32().to_be_bytes());
    }
    w
}

fn value_of(w: &[u8; 32]) -> Option<u64> {
    (w[..24] == [0u8; 24]).then(|| u64::from_be_bytes(w[24..].try_into().unwrap()))
}

/// The statement ten public words state, when they are this relation's.
pub fn statement_of(p: &[[u8; 32]; PUBLICS]) -> Option<Statement> {
    let asset = value_of(&p[2]).filter(|a| (1..=ASSETS as u64).contains(a))?;
    Some(Statement {
        root: digest_of(&p[0])?,
        body: digest_of(&p[1])?,
        asset: F::from_u32(asset as u32),
        nf: [digest_of(&p[3])?, digest_of(&p[4])?],
        out: [digest_of(&p[5])?, digest_of(&p[6])?],
        dep: value_of(&p[7])?,
        exit: value_of(&p[8])?,
        fee: value_of(&p[9])?,
    })
}

impl Relation for SpendRelation {
    /// SHA-256 of `ID_DESCRIPTION`: the relation, the Plonky3 revision and the proof parameters.
    const ID: [u8; 32] = [0x9e, 0x39, 0x71, 0xc3, 0xf9, 0x35, 0xd3, 0xc6, 0x9e, 0xef, 0xe3, 0x5a, 0x89, 0x5f, 0x54, 0x4b, 0x68, 0xb3, 0xb9, 0x14, 0x67, 0x11, 0x79, 0x50, 0x0f, 0x8c, 0x01, 0x72, 0x08, 0x37, 0x75, 0xb6];

    fn canonical(w: &[u8; 32]) -> bool {
        digest_of(w).is_some()
    }

    fn node(a: &[u8; 32], b: &[u8; 32]) -> [u8; 32] {
        word_of(&compress(&digest_of(a).expect("a canonical child"), &digest_of(b).expect("a canonical child")))
    }

    fn zeros() -> &'static [[u8; 32]; TREE_DEPTH + 1] {
        static Z: OnceLock<[[u8; 32]; TREE_DEPTH + 1]> = OnceLock::new();
        assert_eq!(DEPTH, TREE_DEPTH);
        Z.get_or_init(|| zeros().map(|d| word_of(&d)))
    }

    fn verify(publics: &[[u8; 32]; PUBLICS], proof: &[u8]) -> bool {
        statement_of(publics).is_some_and(|s| verify(proof, &s))
    }
}
