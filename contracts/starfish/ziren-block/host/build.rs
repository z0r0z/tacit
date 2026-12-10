//! Builds the block program and the verifier-only program for Ziren, with locked dependencies; Ziren's build writes the paths a guest
//! carries without the machine's own (`-Ztrim-paths`). The pinned program is built from fixed paths all the same:
//! `../../programs/pins.sh` stages the sources and the cargo home there and checks the ELF and its key against
//! `../../programs/pins.json`. A host built that way embeds exactly the pinned program.
use zkm_build::{build_program_with_args, BuildArgs};

fn main() {
    let args = || BuildArgs { locked: true, ..Default::default() };
    build_program_with_args("../guest", args());
    build_program_with_args("../verify", args());
}
