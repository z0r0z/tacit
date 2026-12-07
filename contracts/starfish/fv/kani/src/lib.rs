#![allow(unexpected_cfgs)]

use tacit_block_v2::{BlockIn, NfMember, NfWitness, SpendData, State, STATE_LEN};

/// The harnesses are compiled by Kani. Kani treats an arbitrary fixed-size
/// byte array as symbolic input and reports a panic if a decoder indexes
/// beyond its checked boundary.
#[cfg(kani)]
#[kani::proof]
#[kani::unwind(2)]
fn state_decoder_is_total_for_short_inputs() {
    let bytes: [u8; 64] = kani::any();
    assert!(State::from_bytes(&bytes).is_none());
}

#[cfg(kani)]
#[kani::proof]
#[kani::unwind(3)]
fn witness_decoders_are_total_for_short_inputs() {
    let bytes: [u8; 64] = kani::any();
    let _ = NfWitness::from_bytes(&bytes);
    let _ = NfMember::from_bytes(&bytes);
    let _ = SpendData::from_bytes(&bytes);
}

#[cfg(kani)]
#[kani::proof]
#[kani::unwind(2)]
fn block_decoder_is_total_for_short_inputs() {
    let bytes: [u8; 128] = kani::any();
    let _ = BlockIn::from_bytes(&bytes);
}

#[cfg(kani)]
#[kani::proof]
fn state_length_is_fixed() {
    assert_eq!(STATE_LEN, 2264);
}
