//! The spend relation as the node runs it: `R` with every proof it has accepted remembered, so that a spend checked at admission, at
//! each build and after each landing, and once more when a block's input is run, costs one verification.

use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::marker::PhantomData;
use std::sync::{Mutex, OnceLock};
use tacit_block_v2::{Relation, PUBLICS, TREE_DEPTH};

/// How many accepted proofs are remembered before the set starts again.
const REMEMBERED: usize = 1 << 16;

fn accepted() -> &'static Mutex<HashSet<[u8; 32]>> {
    static A: OnceLock<Mutex<HashSet<[u8; 32]>>> = OnceLock::new();
    A.get_or_init(|| Mutex::new(HashSet::new()))
}

/// `R`, its verifications remembered: the same id, digests and tree, and `verify` true for a proof `R` has accepted for these public
/// values. A verifier that panics panics here too, as it does in the block program, which cannot catch it: a block that reads such a
/// spend cannot be proven, so a block is never built as though it had been refused. Admission alone takes a panic for a refusal
/// (`serve.rs`).
pub struct Remembered<R>(PhantomData<R>);

impl<R: Relation> Relation for Remembered<R> {
    const ID: [u8; 32] = R::ID;

    fn canonical(w: &[u8; 32]) -> bool {
        R::canonical(w)
    }

    fn node(a: &[u8; 32], b: &[u8; 32]) -> [u8; 32] {
        R::node(a, b)
    }

    fn zeros() -> &'static [[u8; 32]; TREE_DEPTH + 1] {
        R::zeros()
    }

    fn verify(publics: &[[u8; 32]; PUBLICS], proof: &[u8]) -> bool {
        let mut h = Sha256::new();
        h.update(R::ID);
        h.update(publics.concat());
        h.update((proof.len() as u64).to_be_bytes());
        h.update(proof);
        let key: [u8; 32] = h.finalize().into();
        if accepted().lock().map(|s| s.contains(&key)).unwrap_or(false) {
            return true;
        }
        let ok = R::verify(publics, proof);
        if ok {
            if let Ok(mut s) = accepted().lock() {
                if s.len() >= REMEMBERED {
                    s.clear();
                }
                s.insert(key);
            }
        }
        ok
    }
}
