//! Finite codec differential harness. No prover, verifier, proof mutation, or
//! cryptographic validity claim: the full values below exercise Serde layout.
use std::io::{self, BufRead};

use p3_field::extension::QuinticTrinomialExtensionField;
use p3_field::PrimeCharacteristicRing;
use p3_fri::{BatchMultiOpening, CommitPhaseMultiStep, FriProof};
use p3_koala_bear::KoalaBear;
use p3_merkle_tree::PrunedMerklePaths;
use p3_symmetric::MerkleCap;
use p3_uni_stark::{Commitments, OpenedValues, PreprocessedOpenedValues};
use tacit_spend_v2::{shape, Config, Proof, F};

type E = QuinticTrinomialExtensionField<F>;

fn bytes(hex: &str) -> Vec<u8> {
    assert_eq!(hex.len() % 2, 0);
    (0..hex.len()).step_by(2)
        .map(|i| u8::from_str_radix(&hex[i..i+2], 16).unwrap()).collect()
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

// Different base elements and digests make every retained payload meaningful.
// Direct binary deserialization chooses a Montgomery representative in range.
struct Fill(u32);
impl Fill {
    fn f(&mut self) -> F {
        self.0 = self.0.wrapping_mul(1664525).wrapping_add(1013904223);
        postcard::from_bytes(&(self.0 % 0x7f000001).to_le_bytes()).unwrap()
    }
    fn e(&mut self) -> E {
        let mut data = Vec::with_capacity(20);
        for _ in 0..5 { data.extend(postcard::to_allocvec(&self.f()).unwrap()); }
        postcard::from_bytes(&data).unwrap()
    }
    fn digest(&mut self) -> [u8;32] {
        std::array::from_fn(|_| { self.0 = self.0.wrapping_mul(1664525).wrapping_add(1013904223); self.0 as u8 })
    }
    fn cap(&mut self) -> MerkleCap<F,[u8;32]> { MerkleCap::new(vec![self.digest()]) }
    fn fs(&mut self, n: usize) -> Vec<F> { (0..n).map(|_| self.f()).collect() }
    fn es(&mut self, n: usize) -> Vec<E> { (0..n).map(|_| self.e()).collect() }
    fn salts(&mut self, matrices: usize) -> Vec<Vec<Vec<F>>> {
        (0..tacit_spend_v2::NUM_QUERIES).map(|_| (0..matrices).map(|_| self.fs(shape::SALT)).collect()).collect()
    }
    fn paths(&mut self, n: usize) -> PrunedMerklePaths<u8,32> {
        PrunedMerklePaths { sibling_hashes: (0..n).map(|_| self.digest()).collect() }
    }
}

fn value(counts: [usize;7], seed: u32) -> Proof<Config> {
    let mut fill = Fill(seed);
    let commitments = Commitments { trace: fill.cap(), quotient_chunks: fill.cap(), random: Some(fill.cap()) };
    let opened_values = OpenedValues {
        trace_local: fill.es(tacit_spend_v2::MAIN_WIDTH),
        trace_next: Some(fill.es(tacit_spend_v2::MAIN_WIDTH)),
        preprocessed: Some(PreprocessedOpenedValues {
            local: fill.es(tacit_spend_v2::PREP_WIDTH), next: Some(fill.es(tacit_spend_v2::PREP_WIDTH)),
        }),
        quotient_chunks: (0..shape::QUOTIENT_CHUNKS).map(|_| fill.es(shape::EXT)).collect(),
        random: Some(fill.es(shape::EXT)),
    };
    let random = shape::ROUNDS.iter().map(|r|
        (0..r.matrices).map(|_| (0..r.points).map(|_| fill.es(r.random)).collect()).collect()
    ).collect();
    let input_openings = shape::ROUNDS.iter().enumerate().map(|(i,r)| BatchMultiOpening {
        opened_values: (0..tacit_spend_v2::NUM_QUERIES).map(|_|
            (0..r.matrices).map(|_| fill.fs(r.width)).collect()).collect(),
        opening_proof: (fill.salts(r.matrices),fill.paths(counts[i])),
    }).collect();
    let commit_phase_openings = shape::LOG_ARITIES.iter().enumerate().map(|(i,a)| CommitPhaseMultiStep {
        sibling_values: (0..tacit_spend_v2::NUM_QUERIES).map(|_| fill.es((1<<a)-1)).collect(),
        opening_proof: (fill.salts(1),fill.paths(counts[i+4])),
    }).collect();
    let fri = FriProof {
        batch_pow_witness: F::ZERO,
        commit_phase_commits: (0..shape::LOG_ARITIES.len()).map(|_| fill.cap()).collect(),
        commit_pow_witnesses: vec![F::ZERO;shape::LOG_ARITIES.len()],
        input_openings,
        commit_phase_openings,
        final_poly: fill.es(shape::FINAL_POLY_LEN),
        query_pow_witness: fill.f(),
    };
    Proof { commitments,opened_values,opening_proof:(random,fri),degree_bits:shape::DEGREE_BITS,ood_pow_witness:F::ZERO }
}

// Count the actual typed payload, independently of the Lean census formula.
// Extension coordinates count as five base elements; digest bytes do not.
fn field_elements(p: &Proof<Config>) -> usize {
    let o = &p.opened_values;
    let opened = o.trace_local.len()
        + o.trace_next.as_ref().map_or(0, Vec::len)
        + o.preprocessed.as_ref().map_or(0, |p| p.local.len() + p.next.as_ref().map_or(0, Vec::len))
        + o.quotient_chunks.iter().map(Vec::len).sum::<usize>()
        + o.random.as_ref().map_or(0, Vec::len);
    let (random, fri) = &p.opening_proof;
    let random = random.iter().flatten().flatten().map(Vec::len).sum::<usize>();
    let inputs = fri.input_openings.iter().map(|b|
        b.opened_values.iter().flatten().map(Vec::len).sum::<usize>()
        + b.opening_proof.0.iter().flatten().map(Vec::len).sum::<usize>()
    ).sum::<usize>();
    let folds = fri.commit_phase_openings.iter().map(|s|
        shape::EXT * s.sibling_values.iter().map(Vec::len).sum::<usize>()
        + s.opening_proof.0.iter().flatten().map(Vec::len).sum::<usize>()
    ).sum::<usize>();
    shape::EXT * (opened + random + fri.final_poly.len()) + inputs + folds
        + fri.commit_pow_witnesses.len() + 3 // batch, query, and OOD witnesses
}

fn main() {
    for line in io::stdin().lock().lines() {
        let line = line.unwrap();
        let parts: Vec<_> = line.split('|').collect();
        match parts[0] {
            "config" => println!("config|{}|{}|{}|{}", tacit_spend_v2::NUM_QUERIES,
                shape::ROUNDS.len(), shape::LOG_LDE,
                shape::ROUND_HEIGHTS.iter().map(|h| h.to_string()).collect::<Vec<_>>().join(",")),
            "u32" => {
                let data = bytes(parts[1]);
                match postcard::take_from_bytes::<u32>(&data) {
                    Ok((n,rest)) => println!("u32|{}|{}|{}",n,hex(rest),hex(&postcard::to_allocvec(&n).unwrap())),
                    Err(_) => println!("u32|ERR"),
                }
            }
            "u64" => {
                let data = bytes(parts[1]);
                match postcard::take_from_bytes::<u64>(&data) {
                    Ok((n,rest)) => println!("u64|{}|{}|{}",n,hex(rest),hex(&postcard::to_allocvec(&n).unwrap())),
                    Err(_) => println!("u64|ERR"),
                }
            }
            "monty" => {
                let data = bytes(parts[1]);
                match postcard::take_from_bytes::<KoalaBear>(&data) {
                    Ok((n,[])) => println!("monty|{}",hex(&postcard::to_allocvec(&n).unwrap())),
                    _ => println!("monty|ERR"),
                }
            }
            "shape" => {
                let counts: Vec<usize> = parts[1].split(',').map(|n| n.parse().unwrap()).collect();
                let proof = value(counts.try_into().unwrap(),parts[2].parse().unwrap());
                assert!(shape::holds(&proof));
                let data = postcard::to_allocvec(&proof).unwrap();
                assert_eq!(data.len(),shape::encoded_len(&proof));
                let decoded = tacit_spend_v2::read(&data).unwrap();
                assert_eq!(data,postcard::to_allocvec(&decoded).unwrap());
                println!("shape|{}|{}|{}|{}",parts[1],data.len(),field_elements(&proof),hex(&data));
            }
            other => panic!("unexpected kind {other}"),
        }
    }
}
