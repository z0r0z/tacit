//! Builds the block program and the verifier-only program for SP1, with locked dependencies and the paths a guest carries (panic
//! locations) written without the machine's own (`/starfish` for this repository's crates, `/cargo` for the cargo home). The
//! compiler still sees the machine's paths, and they move the program's code a little, so the pinned program is built from fixed
//! paths: `../../programs/pins.sh` stages the sources and the cargo home there and checks the ELF and its key against
//! `../../programs/pins.json`. A host built that way embeds exactly the pinned program.
use std::path::{Path, PathBuf};

use sp1_build::{build_program_with_args, BuildArgs};

fn main() {
    let starfish = Path::new(&std::env::var("CARGO_MANIFEST_DIR").unwrap()).join("../..").canonicalize().unwrap();
    let cargo_home = std::env::var_os("CARGO_HOME").map(PathBuf::from).unwrap_or_else(|| PathBuf::from(std::env::var("HOME").unwrap()).join(".cargo"));
    let args = || BuildArgs {
        locked: true,
        rustflags: vec![format!("--remap-path-prefix={}=/starfish", starfish.display()), format!("--remap-path-prefix={}=/cargo", cargo_home.display())],
        ..Default::default()
    };
    build_program_with_args("../program", args());
    build_program_with_args("../verify", args());
}
