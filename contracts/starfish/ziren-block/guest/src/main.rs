//! TacitBlocks v2's block program in Ziren, the program the hash leg pins: the SP1 guest's statement (`../../sp1-block/program`), so
//! both legs prove the same seventeen words of the same block. The malformed-proof corpus runs through the spend verifier in Ziren's
//! executor too (`../verify`, `../host`'s `corpus`): a proof only one leg refused would stop the chain as surely as a panic.
#![no_main]
zkm_zkvm::entrypoint!(main);

use tacit_spend_v2::relation::SpendRelation;

pub fn main() {
    let input = zkm_zkvm::io::read_vec();
    let words = tacit_block_v2::run::<SpendRelation>(&input).expect("a block");
    zkm_zkvm::io::commit_slice(&words);
}
