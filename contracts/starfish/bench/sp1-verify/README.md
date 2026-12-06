# Spend verification in SP1

Counts what checking one spend proof costs inside a zkVM, as the block program will. `script` makes a real spend proof natively,
then runs `program` in SP1's executor in four modes: input only, plus the verifier key (the fixed columns' commitment), plus one
verification, plus a second (what each further spend in a block costs). Needs the SP1 toolchain (`sp1up`) and `protoc`; run `cargo run --release` in `script`.

Measured 2026-12-07 (SP1 6.10.0 with its Keccak and SHA-256 precompiles, Plonky3 `0d80373` with the vendored `p3-uni-stark`, 88 KB
proof): input 4,212 instructions; verifier key 5.6M (once per block); each verify 6.0M. Upstream works out the AIR's quotient sizing on
every verify, about 78M instructions; the spend crate keeps it as a constant (`SIZING`, checked by a test). Without the precompiles the
key is 32.6M and a verify about 90M. Whole blocks: `../../sp1-block`.
