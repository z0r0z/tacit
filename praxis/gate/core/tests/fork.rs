//! The header-format guard of the gate program: a Gloas header only from the pinned Gloas epoch on.
use praxis_gate_core::{header_format_fits, SLOTS_PER_EPOCH};

const GLOAS: u64 = 353_024;

#[test]
fn a_header_is_read_only_in_the_format_its_epoch_has() {
    let first = GLOAS * SLOTS_PER_EPOCH;
    // before Gloas: only the earlier format
    assert!(header_format_fits(first - 1, GLOAS, false));
    assert!(!header_format_fits(first - 1, GLOAS, true));
    // from the Gloas epoch's first slot on: only Gloas
    assert!(header_format_fits(first, GLOAS, true));
    assert!(!header_format_fits(first, GLOAS, false));
    assert!(header_format_fits(first + 10 * SLOTS_PER_EPOCH, GLOAS, true));
    assert!(!header_format_fits(u64::MAX, GLOAS, false));
}
