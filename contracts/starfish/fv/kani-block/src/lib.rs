//! The block crate's own source (block/src/lib.rs, unchanged) with the Kani harnesses added as a child module, so they reach its
//! private items while the pinned guest crate stays byte-identical to what pins.json was built from.
#![allow(unexpected_cfgs)]
include!(concat!(env!("OUT_DIR"), "/src/lib.rs"));

#[cfg(kani)]
#[path = "../../kani/block_props.rs"]
mod fv_kani_props;
