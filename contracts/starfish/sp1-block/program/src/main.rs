//! TacitBlocks v2's block program in SP1, the program the SP1 leg (`SP1BlockVerifier`) pins: reads a block's input
//! (`tacit_block_v2::BlockIn` bytes), runs it with the spend relation (`tacit_block_v2::run`), and commits the fourteen words
//! `TacitBlocksV2.land` checks. Only a block `apply` accepts has a proof; a posted entry the block cannot take is passed over, never
//! a reason to refuse it (and the spend verifier refuses a malformed proof without panicking, which a guest could not survive).
#![no_main]
sp1_zkvm::entrypoint!(main);

use tacit_spend_v2::relation::SpendRelation;

pub fn main() {
    let input = sp1_zkvm::io::read_vec();
    let words = tacit_block_v2::run::<SpendRelation>(&input).expect("a block");
    sp1_zkvm::io::commit_slice(&words);
}
