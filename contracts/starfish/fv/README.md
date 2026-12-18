# TacitBlocks v2 formal-verification package

> **New here?** [`OVERVIEW.md`](OVERVIEW.md) explains what the formal verification of Tacit V2 shows, in plain words, with a
> map of this folder. This file describes the tool package.

This package is the verification boundary for the Solidity freeze at
`d7ac3a4289a5a7abac3a1d97f44160188cf9e7f9`. It contains harnesses and
executable models; it does not modify the production contracts, block
program, spend relation, wallet, node, or leader.

The package separates executable checks from proofs that need a larger
environment. A command is successful only when its tool is installed and
the command exits zero. Missing tools are reported as unavailable rather
than treated as a proof.

## Layout

| Directory | Method | Entry point |
| --- | --- | --- |
| `halmos/` | symbolic Foundry checks over the real contract | `run.sh` |
| `certora/` | parametric rules for the contract boundary | `run.sh` |
| `kontrol/` | K/Foundry execution plan and proof targets | `run.sh` |
| `kani/` | bounded checks for state and witness decoders | `run.sh` |
| `fuzz/` | cargo-fuzz targets for decoder totality | `run.sh` |
| `apalache/` | bounded TLA+ timing model for forced inclusion and escape | `run.sh` |
| `static/` | solc SMTChecker, Slither, and Aderyn entry points | `run.sh` |
| `differential/` | contract/leader differential-test entry point | `run.sh` |

`contracts/starfish/test/fv/FVImport.t.sol` is a small Foundry adapter so
the Halmos harness remains inside this package while Foundry discovers it.

## Pins and assumptions

- Solidity: `0.8.39`, via-IR and optimizer settings from
  `contracts/starfish/foundry.toml`.
- Forge: the version installed by the caller; CI should pin it in the
  runner image.
- Halmos: `0.1.0` or newer, with its Foundry-compatible CLI.
- Certora: the runner's pinned `certora-cli` and Prover release.
- K: the runner's pinned Kontrol release and matching K semantics.
- Rust: the toolchains and dependency revisions in the v2 lockfiles.
- Kani: the runner's pinned release matching the Rust toolchain.
- cargo-fuzz/libFuzzer: the runner's pinned cargo-fuzz release.
- Apalache: a pinned release supplied by the runner; the model is bounded.

The trusted base is intentionally not reimplemented here: Solidity/EVM
semantics, SHA-256, Keccak-256, KoalaBear Poseidon2, Plonky3, SP1, Ziren,
the Praxis ceremony, external token behaviour, and the governance
multisig remain assumptions. The internal report records the exact status
of each property and the command used to obtain it.

## Running

From the repository root:

```sh
contracts/starfish/fv/halmos/run.sh
contracts/starfish/fv/certora/run.sh
contracts/starfish/fv/kontrol/run.sh
contracts/starfish/fv/kani/run.sh
contracts/starfish/fv/fuzz/run.sh
contracts/starfish/fv/apalache/run.sh
contracts/starfish/fv/static/run.sh
contracts/starfish/fv/differential/run.sh
```

The scripts are deliberately fail-closed for a missing tool. Set
`FV_ALLOW_MISSING=1` only for an inventory pass that should continue after
reporting unavailable tools.
