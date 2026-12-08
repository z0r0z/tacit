//! The spend crate's own source (spend/src/lib.rs, unchanged) with the S1 AIR mutation tests (fv/s1/air_mutation.rs) added as a
//! child module, kept out of the pinned guest crate.
include!(concat!(env!("OUT_DIR"), "/src/lib.rs"));

#[cfg(test)]
#[path = "../../s1/air_mutation.rs"]
mod fv_s1;
