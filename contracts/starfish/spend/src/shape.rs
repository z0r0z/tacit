//! The one shape a spend proof has. The AIR and the proof parameters fix the length of every list in a proof but one kind: a Merkle
//! multiproof sends one sibling per level for each query whose path no other query's covers, so its length depends on where the
//! queries land, and is at most the queries times the tree's height. `holds` checks every length against these constants (and that
//! each grinding witness is zero, where the parameters grind nothing), so the verifier is handed nothing but proofs of the shape an honest prover makes, whatever bytes a queue entry
//! carries. The tests work each constant out from the AIR and the parameters, and check an honest proof against all of them.
//!
//! The opening rounds, in the order the verifier opens them, and what each commits:
//!
//! | round | matrices | committed width | points | random values per point |
//! |---|---|---|---|---|
//! | the randomizer | 1 | 5 + 5 | zeta | 5 |
//! | the trace | 1 | `MAIN_WIDTH` + 5 | zeta, next | 5 |
//! | the quotient | `QUOTIENT_CHUNKS` | 5 + 5 | zeta | 5 |
//! | the fixed columns | 1 | `PREP_WIDTH` | zeta, next | 0 |
//!
//! (5 is both the challenge field's degree and `RANDOM_CODEWORDS`.)
//!
//! A proof of the one shape has one encoding: postcard writes lengths as varints, which it also reads written longer than they need,
//! so a proof's bytes are its one encoding exactly when they are as long as that encoding (`encoded_len`, worked out from the shape
//! and the multiproofs' lengths: every other part has one size).

use p3_field::PrimeCharacteristicRing;
use p3_symmetric::MerkleCap;

use crate::{Config, Proof, F, LOG_BLOWUP, LOG_FINAL_POLY_LEN, LOG_ROWS, MAIN_WIDTH, NUM_QUERIES, PREP_WIDTH, RANDOM_CODEWORDS, SIZING};

/// The challenge field's degree over KoalaBear: what one opened value of it is in base elements.
pub const EXT: usize = 5;
/// The trace's height in a proof, with its zero-knowledge rows.
pub const DEGREE_BITS: usize = LOG_ROWS + 1;
/// The quotient's chunks, doubled for zero knowledge.
pub const QUOTIENT_CHUNKS: usize = 1 << (SIZING.log_num_quotient_chunks + 1);
/// Every committed matrix's height: 2^(DEGREE_BITS + LOG_BLOWUP) rows, the leaves of each input tree.
pub const LOG_LDE: usize = DEGREE_BITS + LOG_BLOWUP;
/// Field elements in each leaf's salt (the hiding commitment's `SALT_ELEMS`).
pub const SALT: usize = 4;
/// FRI's folding rounds, each one's log arity, from the codewords' height down to the final polynomial's (`p3_fri::fold_schedule`).
pub const LOG_ARITIES: [usize; 3] = [3, 3, 2];
/// The height of each folding round's tree: its codeword's rows after the round folds `2^log_arity` values into a leaf.
pub const ROUND_HEIGHTS: [usize; 3] = [LOG_LDE - 3, LOG_LDE - 6, LOG_LDE - 8];
/// The final polynomial's coefficients.
pub const FINAL_POLY_LEN: usize = 1 << LOG_FINAL_POLY_LEN;

/// One opening round: its matrices, each one's committed width, the points each is opened at and the random values beside each point.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Round {
    pub matrices: usize,
    pub width: usize,
    pub points: usize,
    pub random: usize,
}

/// The opening rounds in the order the verifier opens them: the randomizer, the trace, the quotient's chunks and the fixed columns.
pub const ROUNDS: [Round; 4] = [
    Round { matrices: 1, width: EXT + RANDOM_CODEWORDS, points: 1, random: RANDOM_CODEWORDS },
    Round { matrices: 1, width: MAIN_WIDTH + RANDOM_CODEWORDS, points: 2, random: RANDOM_CODEWORDS },
    Round { matrices: QUOTIENT_CHUNKS, width: EXT + RANDOM_CODEWORDS, points: 1, random: RANDOM_CODEWORDS },
    Round { matrices: 1, width: PREP_WIDTH, points: 2, random: 0 },
];

/// A commitment: one Merkle root (no cap).
fn root(c: &MerkleCap<F, [u8; 32]>) -> bool {
    c.roots().len() == 1
}

/// One query's salts: one per matrix, each `SALT` elements.
fn salts(s: &[Vec<Vec<F>>], matrices: usize) -> bool {
    s.len() == NUM_QUERIES && s.iter().all(|q| q.len() == matrices && q.iter().all(|m| m.len() == SALT))
}

/// Whether `p` has the shape every honest proof of the spend relation has, read from its lengths alone.
pub fn holds(p: &Proof<Config>) -> bool {
    let c = &p.commitments;
    if !(root(&c.trace) && root(&c.quotient_chunks) && c.random.as_ref().is_some_and(root)) {
        return false;
    }
    let o = &p.opened_values;
    let opened = o.trace_local.len() == MAIN_WIDTH
        && o.trace_next.as_ref().is_some_and(|v| v.len() == MAIN_WIDTH)
        && o.preprocessed.as_ref().is_some_and(|x| x.local.len() == PREP_WIDTH && x.next.as_ref().is_some_and(|n| n.len() == PREP_WIDTH))
        && o.quotient_chunks.len() == QUOTIENT_CHUNKS
        && o.quotient_chunks.iter().all(|q| q.len() == EXT)
        && o.random.as_ref().is_some_and(|r| r.len() == EXT);
    if !opened {
        return false;
    }
    let (random, fri) = &p.opening_proof;
    // the random codewords' values beside each round's openings
    let random_ok = random.len() == ROUNDS.len()
        && random.iter().zip(&ROUNDS).all(|(r, s)| r.len() == s.matrices && r.iter().all(|m| m.len() == s.points && m.iter().all(|v| v.len() == s.random)));
    // every input round opened at each query: one row per matrix of the round's width, a salt per matrix, and its tree's siblings
    let inputs_ok = fri.input_openings.len() == ROUNDS.len()
        && fri.input_openings.iter().zip(&ROUNDS).all(|(b, s)| {
            b.opened_values.len() == NUM_QUERIES
                && b.opened_values.iter().all(|q| q.len() == s.matrices && q.iter().all(|row| row.len() == s.width))
                && salts(&b.opening_proof.0, s.matrices)
                && b.opening_proof.1.sibling_hashes.len() <= NUM_QUERIES * LOG_LDE
        });
    // every folding round: its root, its grinding witness (none: zero), and at each query the arity's other values, one salt and
    // its tree's siblings
    let rounds = LOG_ARITIES.len();
    let folds_ok = fri.commit_phase_commits.len() == rounds
        && fri.commit_phase_commits.iter().all(root)
        && fri.commit_pow_witnesses.len() == rounds
        && fri.commit_pow_witnesses.iter().all(|w| *w == F::ZERO)
        && fri.commit_phase_openings.len() == rounds
        && fri.commit_phase_openings.iter().zip(LOG_ARITIES.iter().zip(&ROUND_HEIGHTS)).all(|(step, (log_arity, height))| {
            step.sibling_values.len() == NUM_QUERIES
                && step.sibling_values.iter().all(|q| q.len() == (1 << log_arity) - 1)
                && salts(&step.opening_proof.0, 1)
                && step.opening_proof.1.sibling_hashes.len() <= NUM_QUERIES * height
        });
    // no grinding before the batching challenge or the out-of-domain point: both witnesses zero
    random_ok
        && inputs_ok
        && folds_ok
        && fri.final_poly.len() == FINAL_POLY_LEN
        && fri.batch_pow_witness == F::ZERO
        && p.ood_pow_witness == F::ZERO
        && p.degree_bits == DEGREE_BITS
}

/// A varint's length: 7 bits a byte.
const fn varint(n: usize) -> usize {
    let mut k = 1;
    let mut n = n >> 7;
    while n > 0 {
        k += 1;
        n >>= 7;
    }
    k
}

/// What postcard writes for each part: a base element in 4 bytes, an extension element as its 5, a digest as 32, an option's tag in
/// one byte, and a list as its length and its items.
const BASE: usize = 4;
const EXT_BYTES: usize = 4 * EXT;
const DIGEST: usize = 32;
const TAG: usize = 1;

const fn list(n: usize, item: usize) -> usize {
    varint(n) + n * item
}

/// A commitment: one root.
const CAP: usize = list(1, DIGEST);

/// The length of the one encoding of a proof of the one shape (`holds`), with its multiproofs' lengths.
pub fn encoded_len(p: &Proof<Config>) -> usize {
    let (_, fri) = &p.opening_proof;
    let commitments = CAP + CAP + TAG + CAP;
    let opened = list(MAIN_WIDTH, EXT_BYTES)
        + TAG
        + list(MAIN_WIDTH, EXT_BYTES)
        + TAG
        + list(PREP_WIDTH, EXT_BYTES)
        + TAG
        + list(PREP_WIDTH, EXT_BYTES)
        + list(QUOTIENT_CHUNKS, list(EXT, EXT_BYTES))
        + TAG
        + list(EXT, EXT_BYTES);
    let random = varint(ROUNDS.len()) + ROUNDS.iter().map(|r| list(r.matrices, list(r.points, list(r.random, EXT_BYTES)))).sum::<usize>();
    // a multiproof: each query's salts, one per matrix, then its siblings
    let multiproof = |matrices: usize, siblings: usize| list(NUM_QUERIES, list(matrices, list(SALT, BASE))) + list(siblings, DIGEST);
    let inputs = varint(ROUNDS.len())
        + fri.input_openings.iter().zip(&ROUNDS).map(|(b, r)| list(NUM_QUERIES, list(r.matrices, list(r.width, BASE))) + multiproof(r.matrices, b.opening_proof.1.sibling_hashes.len())).sum::<usize>();
    let rounds = LOG_ARITIES.len();
    let folds = varint(rounds)
        + fri.commit_phase_openings.iter().zip(LOG_ARITIES).map(|(step, a)| list(NUM_QUERIES, list((1 << a) - 1, EXT_BYTES)) + multiproof(1, step.opening_proof.1.sibling_hashes.len())).sum::<usize>();
    let fri_len = BASE + list(rounds, CAP) + list(rounds, BASE) + inputs + folds + list(FINAL_POLY_LEN, EXT_BYTES) + BASE;
    commitments + opened + random + fri_len + varint(DEGREE_BITS) + BASE
}
