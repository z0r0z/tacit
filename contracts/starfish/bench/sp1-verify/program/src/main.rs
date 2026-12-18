//! Verifies one spend proof, to count what it costs in the zkVM. Mode 0 reads the input only, mode 1 also derives the verifier
//! key (the fixed columns' commitment), mode 2 also verifies (and analyses the AIR, once), mode 3 verifies twice: the second
//! verify is what each further spend in a block costs.
#![no_main]
sp1_zkvm::entrypoint!(main);

use tacit_block_v2::PUBLICS;
use tacit_spend_v2::relation::statement_of;

pub fn main() {
    let mode = sp1_zkvm::io::read::<u32>();
    let proof = sp1_zkvm::io::read_vec();
    let words = sp1_zkvm::io::read_vec();
    let publics: [[u8; 32]; PUBLICS] = core::array::from_fn(|i| words[32 * i..32 * i + 32].try_into().unwrap());
    let s = statement_of(&publics).expect("the relation's words");
    let mut ok = true;
    if mode >= 1 {
        let vk = tacit_spend_v2::verifier_key();
        for _ in 1..mode {
            ok &= tacit_spend_v2::verify_with(vk, &proof, &s);
        }
    }
    sp1_zkvm::io::commit(&ok);
}
