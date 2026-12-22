//! For tests only (feature `sham`): relations whose proofs anyone can make. `Checked` keeps the spend relation's note tree and
//! digests, so the wallet crate's notes, paths and roots are the chain's, with the block crate's stand-in proof (SHA-256 of the public
//! values); `Sham` is the block crate's. Each has its own id, so no block of either lands where `SPEND_VK` is the spend relation's.

pub use tacit_block_v2::testing::{sham_proof, Sham};
use tacit_block_v2::{Relation, PUBLICS, TREE_DEPTH};
use tacit_spend_v2::relation::SpendRelation;

/// The spend relation's note tree and digests with the stand-in proof.
pub struct Checked;

impl Relation for Checked {
    const ID: [u8; 32] = *b"tacit-node-v2 test: no proofs!!!";

    fn canonical(w: &[u8; 32]) -> bool {
        <SpendRelation as Relation>::canonical(w)
    }

    fn node(a: &[u8; 32], b: &[u8; 32]) -> [u8; 32] {
        <SpendRelation as Relation>::node(a, b)
    }

    fn zeros() -> &'static [[u8; 32]; TREE_DEPTH + 1] {
        <SpendRelation as Relation>::zeros()
    }

    fn verify(publics: &[[u8; 32]; PUBLICS], proof: &[u8]) -> bool {
        proof == sham_proof(publics)
    }
}
