# Spend verification in SP1

Counts what checking one spend proof costs inside a zkVM, as the block program will. `script` makes a real spend proof natively,
then runs `program` in SP1's executor in three modes: input only, plus the verifier key (the fixed columns' commitment), plus the
verification. Needs the SP1 toolchain (`sp1up`) and `protoc`; run `cargo run --release` in `script`.

Measured 2026-12-07 (SP1 6.10.0, Plonky3 `0d80373`, 88 KB proof): input 7,750 instructions; verifier key 32.6M; verification
93.3M more, about 70% of it Plonky3's symbolic analysis of the AIR, which runs on every verify. A block program keeps the key as a
constant and would run the analysis once per block (a small Plonky3 change), leaving about 30M per spend.
