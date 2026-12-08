#![no_main]

use libfuzzer_sys::fuzz_target;
use tacit_block_v2::{BlockIn, NfMember, NfWitness, SpendData, State};

fuzz_target!(|data: &[u8]| {
    let _ = State::from_bytes(data);
    let _ = NfWitness::from_bytes(data);
    let _ = NfMember::from_bytes(data);
    let _ = SpendData::from_bytes(data);
    let _ = BlockIn::from_bytes(data);
});
