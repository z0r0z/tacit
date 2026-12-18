# Reproduce the Starfish beta that runs on Ethereum

This page is for outside reviewers. It lets you rebuild the proof program, check its key against the one the verifier contract holds on chain, and check that the deployed contracts are the ones in this repository. Nothing private is needed: every source below is public.

## What you are checking

| Item | Value |
|---|---|
| Core contract (TacitBlocksV2) | `0x000000000000001a8f86d612db457d7c0252a282` |
| Ziren guest ELF, SHA-256 | `cd3dcae9f47f90de19c5b32f79dcc369c0d8cbd98e51ed0120d743235f30204c` |
| Ziren program key (also held by the on-chain verifier) | `0x00f874bec98d06bcadc18db0b98f7f82fc618cab7302705a6b830fe8fc903b28` |
| Ziren recursion root (`vk_root`) | `0x0086542dd97950bad8088e3a64111074a855a2c7b2697f771204df7a46168052` |
| Ziren fork commit | `9dad0989406fb25943e8ffd2945a7abc8e5b321f` |

All of these are recorded in [`contracts/starfish/programs/pins.json`](../contracts/starfish/programs/pins.json).

## Sources

- This repository, branch `main`: `git clone https://github.com/z0r0z/tacit`
- Our Ziren fork at the exact commit the guest and the verifier were built from, **tag `starfish-beta`**: `git clone https://github.com/z0r0z/Ziren && git -C Ziren checkout starfish-beta` (it must print `9dad0989406fb25943e8ffd2945a7abc8e5b321f`). Use this fork, not upstream Ziren: the guest runtime, the proving key map and the recursion root come from it.

## 1. Rebuild the Ziren program and compare its key

Needs Linux x86-64 (the pinned build path is fixed at `/tmp/tacit-v2-guests`, and no other path reproduces the hashes), about 8 GB of RAM and 15 GB of disk. A fresh Ubuntu 22.04 or 24.04 machine works. About 10 minutes.

```sh
# system packages
sudo apt-get install -y build-essential git curl pkg-config libssl-dev cmake clang protobuf-compiler python3 xz-utils ca-certificates

# Go 1.25 or newer (the recursion library builds a Go archive; apt's older Go fails with "invalid go version '1.25.0'")
curl -sSL https://go.dev/dl/go1.25.0.linux-amd64.tar.gz | sudo tar -C /usr/local -xzf -
export PATH=/usr/local/go/bin:$PATH

# Rust, then Ziren's toolchain at the pinned release
curl https://sh.rustup.rs -sSf | sh -s -- -y && . ~/.cargo/env
curl -L https://raw.githubusercontent.com/ProjectZKM/toolchain/refs/heads/main/setup.sh | sh
zkmup install -v 20260917 && zkmup setup -v 20260917
. ~/.zkm-toolchain/env

# sources
git clone https://github.com/z0r0z/tacit
git clone --branch starfish-beta https://github.com/z0r0z/Ziren ziren-fork
export ZIREN_FORK_TREE=$PWD/ziren-fork

# rebuild and check against pins.json (read-only: it never writes the pins)
cd tacit/contracts/starfish
bash programs/pins.sh ziren
```

Expected last line: `ziren: matches pins.json:` followed by the ELF hash and program key above. The script stops with a message if anything differs.

The rebuilt program key is the key the on-chain Ziren verifier checks, so a match shows the verifier contract belongs to this exact program.

## 2. Check the deployed contracts against the source

```sh
# Foundry v1.5.1 (the pinned compiler, solc 0.8.39, is fetched by forge)
curl -L https://foundry.paradigm.xyz | bash && export PATH=$HOME/.foundry/bin:$PATH
foundryup -i v1.5.1

# from tacit/contracts/starfish (where step 1 ended)
bash programs/install-forge-deps.sh        # forge-std and solady at the pinned commits
bash script/verify-pins.sh https://ethereum-rpc.publicnode.com
```

It compiles the contracts with the pinned compiler, compares the 12 creation-code hashes, the hasher and the Ziren program key with `pins.json` and with the bytecode deployed on mainnet, and checks the Ziren entry contract's code hash and the kernel hash. It ends with `source and deployed contracts match the pins`. An archive node is not needed. Use any mainnet RPC.

## What this does and does not cover

Steps 1 and 2 show that the program you rebuild is the one the on-chain verifier holds, and that the deployed contracts are this source. They do not generate a Ziren proof; step 3 builds the prover but a full proof run is not part of this guide yet.

## 3. The Ziren prover

The beta's Ziren proofs come from three programs, all built from public sources at the tags below. Build them on the same machine as step 1 (Go, Rust and the Ziren toolchain installed):

```sh
# the fork at tag starfish-beta is already in ./ziren-fork (step 1); the prover's generator is z0r0z/OPSuccinct, tag starfish-beta
git clone --branch starfish-beta https://github.com/z0r0z/OPSuccinct op

# the two Ziren-side programs, from the fork
cd ziren-fork
RUSTUP_TOOLCHAIN=nightly-2026-09-17 cargo build --release -p zkm-prover --features zk-circuit --example zk_rec_leg
RUSTUP_TOOLCHAIN=nightly-2026-09-17 cargo build --release -p zkm-prover --features zk --example zk_p2_wrap

# the generator's exporter, from OPSuccinct (its Ziren crates are the same fork commit, 9dad0989)
cd ../op
RUSTUP_TOOLCHAIN=nightly-2026-09-17 cargo build --release -p ziren-shrink-export --features machine --example export_fixture
```

`contracts/starfish/e2e/prove-ziren-rec-leg.sh` is the script the leader's prover runs with these three programs.

Checked: all three build from a fresh clone of the two tags on a clean Linux machine. Not checked here: a full block proof made from these builds and settled against the verifier. The OPSuccinct tag is the exact source tree the beta prover machine runs, with its Ziren dependency pointed at the public fork instead of a local path.

## 4. The SP1 side

The SP1 guest rebuilds the same way with `bash programs/pins.sh sp1` (SP1 6.10 via `sp1up`). See [`REPRODUCIBLE-BUILDS.md`](REPRODUCIBLE-BUILDS.md).

## If something does not match

Tell us which step and paste the last 30 lines of its output. A mismatch is something we want to hear about, and we will fix the instructions or the pins.
