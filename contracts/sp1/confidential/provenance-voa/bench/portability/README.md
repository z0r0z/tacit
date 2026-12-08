# Cross-zkVM provenance verification

Research only. No deployment or production verifier changes.

## Objective

Demonstrate that the VOA verification logic executes
under both SP1 (RISC-V) and Ziren (MIPS32), following
the proof-system portability direction of Tacit Starfish.

## Revisions

- VOA baseline: a28d8844
- Starfish reference: 9d74b9c5
- SP1: v6.2.3 (4809e79)
- Ziren: d991994cb289fa335270f2b8f214132ddc1bc5f8
- Ziren toolchain: 20260917
- Host Rust: nightly-2026-09-17

## Results

Measured December 7, 2026, on x86-64 Linux under WSL2.

| Scenario | SP1 instructions | Ziren instructions | Public values |
|---|---:|---:|---|
| Anchored burn | 18,575,638 | 1,683,019,079 | 128 bytes, identical |
| Checkpoint | 24,037,673 | 2,415,820,467 | 144 bytes, identical |

Both executors reject an identical single-byte corruption
of the checkpoint insertion witness.

The checkpoint output root matches the anchored burn's
input root. The underlying VOA verification logic is
unchanged.

Instruction counts across different instruction sets and
precompile implementations are not directly comparable.
These are execution measurements, not proving costs.

## Reproduction

Requires the pinned SP1 and Ziren toolchains, Rust,
Go, protobuf and standard Linux build dependencies.

Run:

    bash reproduce.sh

The script checks the recorded fixtures, builds and
executes both guests, compares their public values,
and checks corrupted-witness rejection.

## Limitations

- Uses the existing synthetic, cryptographically valid
  258-transfer fixture.
- The first 256 accumulator entries are host-seeded.
  Checkpoint 257 and anchored burn 258 are executed.
- No actual cryptographic proofs are generated.
- No full successor reflection or Starfish integration.
- Historical BN254 pool-exit authentication is unresolved.
- Portability does not establish post-quantum security.
- Production recovery authorization remains disabled.

## Original guest fingerprints

SP1 ELF SHA-256:
9c12a4e674a16a1d8ca1e6bae97f1ecbde0f0969e527e9d2d522601434d67120

Ziren ELF SHA-256:
38c7f6e70553872292a28278a8d5400e0b68579e534efc5299a79340b962bb91

These identify the original experimental binaries, not
guaranteed reproducible-build hashes after relocation.
