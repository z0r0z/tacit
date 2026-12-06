# provenance-voa bench (research only)

Executes the VOA verification paths in SP1's RISC-V executor and reports **execution cycles** per phase and
witness bytes. It does not generate or verify proofs, so no figure here is a proving time or a proving cost.
Results and their interpretation: `docs/STUCK-TAC-VOA.md` §11.

- `guest/`: an SP1 program that links only `provenance-voa` and `cxfer-core`, with the same `sha2` and `k256`
  precompile patches as the deployed reflection guest. Not a production guest; nothing deploys it.
- `host/`: rebuilds the authentic 258-transfer chain (`fixtures/voa_long_history.txt`) with the crate's own test
  helpers, runs each scenario, and prints one JSON line per run. It also re-runs the pinned reflection ELF on
  upstream's own fixtures (`calib`) through the shared `reflect-stdin` writer.
- `results-2026-12-03.jsonl`: the raw output of the runs reported in the doc.

Neither crate is a workspace member, and neither changes `cxfer-core`, the reflection guest, its digest, any
verifying key or any contract. Dependencies are ones the repo already uses (`sp1-zkvm` as in the guest crate,
`sp1-sdk =6.2.3` as in `reflect-exec`, with `profiling` as in `harnesses/`).

## Toolchain (as measured)

| Component | Version |
| --- | --- |
| `cargo-prove` | sp1 `4809e79` (2026-06-01), release v6.2.3 |
| zkVM Rust toolchain | `succinct-1.94.0-64bit` (`rustc 1.94.0-dev`), target `riscv64im-succinct-zkvm-elf` |
| `sp1-zkvm` (guest) | 6.2.3 |
| `sp1-sdk` (host) | 6.2.3, `default-features = false`, features `blocking`, `profiling` |
| Host Rust | 1.97.0 |
| `protoc` (sp1-sdk build) | 3.21.12 |
| Node (calibration fixtures) | 22.23.5 |
| Guest ELF, this source | sha256 `47fd0aabcf435de60d058eaa7dca56cd25e98197ff6c1bfedbd4c3bd21590b07` (local build) |
| Guest ELF the results were produced with | sha256 `d81ddfeb72c0a09578bd6b07000e902b43501c3deaf66ea776fe3217306e6053`: the same source before `cargo fmt`; seven scenarios re-run on the formatted build gave identical cycles, phases and bytes |
| Reflection ELF (calibration) | `elf/reflection-prover`, sha256 `55b5ccff…2c5b` (the pinned one) |

The guest ELF is built locally, not in SP1's Docker image, so its hash can differ on another machine. Cycle
counts depend only on the ELF and the input; a rebuild with the same toolchain gave identical counts on unchanged
paths to within 7 cycles in 22M (code layout).

## Reproduce

```sh
# Toolchain (cargo-prove v6.2.3 and the succinct-1.94.0-64bit toolchain from GitHub releases, or `sp1up -v v6.2.3`).
cd contracts/sp1/confidential/provenance-voa/bench/guest && cargo prove build
cd ../host && cargo build --release
ELF=../guest/target/elf-compilation/riscv64im-succinct-zkvm-elf/release/voa-bench-guest

VOA_BENCH_ELF=$ELF ./target/release/voa-bench-host full          # full DAG from C_0: 1, 16, 64, 128, 256 transfers
VOA_BENCH_ELF=$ELF ./target/release/voa-bench-host anchored      # anchored burns: 1, 2, 16, 64, 128, 256 transfers
VOA_BENCH_ELF=$ELF ./target/release/voa-bench-host checkpoint    # checkpoint batches (VOA_FILTER=<name> runs one)
VOA_BENCH_ELF=$ELF ./target/release/voa-bench-host probe         # one-time setup (cold vs warm)
VOA_BENCH_ELF=$ELF ./target/release/voa-bench-host integration   # chained batches, refusals, public-value checks

# Calibration: upstream's own fixtures on the pinned reflection ELF (expect 27,569,116 / 64,695,999 / 665,102,922).
for n in 1 16 256; do HOPS=$n node ../../../../../../tests/gen-reflection-burn-deposit-chain.mjs > /tmp/bd-$n.json; done
./target/release/voa-bench-host calib ../../../elf/reflection-prover /tmp/bd-1.json /tmp/bd-16.json /tmp/bd-256.json
```

The host uses SP1's light node (`.mock()`): the same executor as `.cpu()` without the proving setup, which needs
more than the 8 GB the runs were made on. Peak memory was about 2.4 GB; the 256-transfer runs take about 5
minutes each on 2 cores with profiling on.

## What the integration run trusts

The guest verifies the header chain, the etch, every transfer and anchor, and every VOA insert. It does **not**
authenticate the prior VOA state, the consumed-outpoint root or the header chain's tip: it commits them as public
values, and the host checks them against genesis, the previous batch's committed output, the current consumed root
and the expected tip. No proof is generated or verified: the host compares public values, acting as the verifier. A
successor reflection guest would bind the same three through its chained digest and the relay-attested anchor, and
would also have to bind the asset, the burned outpoint and the operation domain (doc §11.8). Generation carry-over
(`VoaState::rebase`, a no-op) is checked on the host only.

Scenario totals in the doc are phase-derived: the bench repeats some verification to split phases, so the executor's
raw total for a run is not the cost of the operation (doc §11.3).
