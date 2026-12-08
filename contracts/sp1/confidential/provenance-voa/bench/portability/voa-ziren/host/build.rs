
use zkm_build::{build_program_with_args, BuildArgs};

fn main() {
    build_program_with_args("../guest", BuildArgs {
        locked: true,
        ..Default::default()
    });
}
