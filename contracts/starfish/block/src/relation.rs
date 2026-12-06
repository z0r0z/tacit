//! The spend relation a block program is built for: the client's proof that a spend is sound, and the field and hash its notes live
//! in. The block logic (`apply`) is the same for every relation; a deployment picks one (`contracts/starfish/spend`, a Plonky3 AIR
//! over KoalaBear), and its id is public word 9, which the landing contract pins (`SPEND_VK`).
//!
//! What a relation must prove for a spend with public values `Spend` (`PUBLICS` words, in `Spend::from_publics` order):
//! - each live input (non-zero nullifier) is a note of the spend's asset in the note tree with root `root`, owned by the prover (who
//!   knows the secret its owner key commits to), with nullifier `nf[i]`, a hash of that secret and the note's position;
//! - each live output (non-zero leaf) is a note of the spend's asset and the value the prover chose; an empty slot holds nothing;
//! - value balances over the integers: in0 + in1 + dep = out0 + out1 + exit + fee;
//! - the proof is bound to all of the public values, the body hash among them, so a copied proof cannot be pointed at other outputs,
//!   another exit or another chain.
//!
//! The block program holds a spend to everything else: its body, the deposit and exit records, the anchor, the fee (none for ETH, at
//! least the least for a spend of TAC notes), and that no nullifier was spent before.

use crate::{PUBLICS, TREE_DEPTH};

pub trait Relation {
    /// The relation's id: public word 9, which the landing contract's `SPEND_VK` must equal.
    const ID: [u8; 32];

    /// Whether `w` is the canonical encoding of one value of the relation's digests: what note roots, leaves and nullifiers must be,
    /// so that no value has two encodings the block would see as two values. Zero must be canonical (an empty slot).
    fn canonical(w: &[u8; 32]) -> bool;

    /// The note tree's node hash.
    fn node(a: &[u8; 32], b: &[u8; 32]) -> [u8; 32];

    /// The note tree's empty subtree roots from the empty leaf (zero) up; the last is the empty tree's root.
    fn zeros() -> &'static [[u8; 32]; TREE_DEPTH + 1];

    /// Whether `proof` proves the relation for these public values.
    fn verify(publics: &[[u8; 32]; PUBLICS], proof: &[u8]) -> bool;
}
