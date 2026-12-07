//! TacitBlocks v2's block program in SP1, the program the SP1 leg (`SP1BlockVerifier`) pins: reads a block's input
//! (`tacit_block_v2::BlockIn` bytes), runs it with the spend relation (`tacit_block_v2::run`), and commits the seventeen words
//! `TacitBlocksV2.land` checks. Only a block `apply` accepts has a proof; a posted entry the block cannot take is passed over, never
//! a reason to refuse it. A guest cannot survive a panic, so the spend verifier hands Plonky3 only proofs of the one shape an honest
//! prover makes, in their one encoding (`tacit_spend_v2::read`); the malformed-proof corpus runs through this verifier in SP1's
//! executor (`../verify`, `../host`'s `corpus`).
#![no_main]
sp1_zkvm::entrypoint!(main);

use tacit_spend_v2::relation::SpendRelation;

pub fn main() {
    let input = sp1_zkvm::io::read_vec();
    let words = tacit_block_v2::run::<SpendRelation>(&input).expect("a block");
    sp1_zkvm::io::commit_slice(&words);
}
