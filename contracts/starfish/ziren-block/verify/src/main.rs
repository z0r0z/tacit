//! The spend relation's verifier alone in Ziren, for the malformed-proof corpus (`tacit_spend_v2`'s test `write_the_malformed_corpus`,
//! run by `../host`'s `corpus`): reads a mode byte and entries (ten public words, the proof's length as u32 BE, the proof) and
//! commits a verdict byte per entry. Mode 0 checks each as the block program does (`SpendRelation::verify`); mode 1 hands any proof
//! that decodes to Plonky3's verifier with nothing checked before it. A panic in either ends the execution, which the host reports.
#![no_main]
zkm_zkvm::entrypoint!(main);

use tacit_block_v2::{Relation, PUBLICS};
use tacit_spend_v2::relation::{statement_of, SpendRelation};
use tacit_spend_v2::{verifier_key, verify_proof, Config, Proof};

/// The first entry of `b` and what follows it.
fn entry(b: &[u8]) -> Option<([[u8; 32]; PUBLICS], &[u8], &[u8])> {
    let words = b.get(..32 * PUBLICS)?;
    let n = u32::from_be_bytes(b.get(32 * PUBLICS..32 * PUBLICS + 4)?.try_into().ok()?) as usize;
    let rest = &b[32 * PUBLICS + 4..];
    Some((core::array::from_fn(|i| words[32 * i..32 * i + 32].try_into().unwrap()), rest.get(..n)?, &rest[n..]))
}

pub fn main() {
    let input = zkm_zkvm::io::read_vec();
    let (mode, mut rest) = input.split_first().expect("a mode");
    let mut verdicts = vec![];
    while !rest.is_empty() {
        let (publics, proof, next) = entry(rest).expect("an entry");
        let verdict = match mode {
            0 => SpendRelation::verify(&publics, proof),
            _ => statement_of(&publics).is_some_and(|s| matches!(postcard::take_from_bytes::<Proof<Config>>(proof), Ok((p, [])) if verify_proof(verifier_key(), &p, &s))),
        };
        verdicts.push(verdict as u8);
        rest = next;
    }
    zkm_zkvm::io::commit_slice(&verdicts);
}
