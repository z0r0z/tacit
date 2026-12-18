# Reproduce the Starfish beta that runs on Ethereum

Rebuild the Ziren guest, compare its program key with the release pin, and check the deployed contracts against the public source. These steps need no wallet or private keys.

## What you are checking

| Item | Value |
|---|---|
| Core contract (TacitBlocksV2) | `0x000000000000001a8f86d612db457d7c0252a282` |
| Ziren guest ELF, SHA-256 | `cd3dcae9f47f90de19c5b32f79dcc369c0d8cbd98e51ed0120d743235f30204c` |
| Ziren program key | `0x00f874bec98d06bcadc18db0b98f7f82fc618cab7302705a6b830fe8fc903b28` |
| Ziren recursion root (`vk_root`) | `0x0086542dd97950bad8088e3a64111074a855a2c7b2697f771204df7a46168052` |
| Ziren fork commit | `9dad0989406fb25943e8ffd2945a7abc8e5b321f` |

The core address comes from [the CREATE3 deployment plan](../contracts/starfish/script/create3.json). The other values come from [the release pins](../contracts/starfish/programs/pins.json).

## Sources

Start in an empty directory and run the steps in order in the same Bash session. The commands use a fixed Tacit revision and check both public `starfish-beta` tags against their expected commits. Stop if any command fails. The Ziren fork supplies the guest runtime, proving key map and recursion root.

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
~/.zkm-toolchain/bin/zkmup install -v 20260917
~/.zkm-toolchain/bin/zkmup setup -v 20260917
. ~/.zkm-toolchain/env

# Keep all three repositories side by side.
work=$PWD
git clone https://github.com/z0r0z/tacit
git -C tacit checkout --detach a956fa4ee9c221f31c1aaa9e451611e6c346001e
git clone --branch starfish-beta https://github.com/z0r0z/Ziren ziren-fork
test "$(git -C ziren-fork rev-parse HEAD)" = 9dad0989406fb25943e8ffd2945a7abc8e5b321f || exit 1
export ZIREN_FORK_TREE="$work/ziren-fork"

# rebuild and check against pins.json (read-only: it never writes the pins)
cd "$work/tacit/contracts/starfish"
bash programs/pins.sh ziren
```

Expected last line: `ziren: matches pins.json:` followed by the ELF hash and program key above. The script stops with a message if anything differs.

## 2. Check the deployed contracts against the source

```sh
# Foundry v1.5.1 (the pinned compiler, solc 0.8.39, is fetched by forge)
curl -L https://foundry.paradigm.xyz | bash && export PATH=$HOME/.foundry/bin:$PATH
foundryup -i v1.5.1

cd "$work/tacit/contracts/starfish"
bash programs/install-forge-deps.sh        # forge-std and solady at the pinned commits
bash script/verify-pins.sh https://ethereum-rpc.publicnode.com
```

The script checks 12 creation-code hashes, the hasher runtime, the deployment script's Ziren program key and the entry fixture against the release pins. With a mainnet RPC it also checks deployed code, including the Ziren entry and kernel hashes. Expect `source and deployed contracts match the pins`. An archive node is unnecessary.

## What this does and does not cover

The Ziren entry exposes no getter for its program key. Step 1 checks the rebuilt guest against the pins. Step 2 checks the deployed entry's code hash and [compares the recorded application key and recursion root](../contracts/starfish/script/DeployTacitBlocksV2.s.sol#L1406-L1417) with the corresponding pins.

Connecting that bytecode to those keys relies on the release's recorded binding. The separate [entry generation script](../contracts/starfish/programs/ziren-entry.sh) checks the compiled program's binding and rebuilds the entry from recursion artifacts. This guide does not run that script, generate a block proof or settle one.

## 3. The Ziren prover

Build three tools used by the [leader's Ziren prover](../contracts/starfish/e2e/prove-ziren-rec-leg.sh) on the machine from step 1.

```sh
cd "$work"
git clone --branch starfish-beta https://github.com/z0r0z/OPSuccinct op
test "$(git -C op rev-parse HEAD)" = 1e2856b8f7470f6d719f186c670dd1006ed6bbcf || exit 1

# the two Ziren-side programs, from the fork
cd "$ZIREN_FORK_TREE"
RUSTUP_TOOLCHAIN=nightly-2026-09-17 cargo build --release -p zkm-prover --features zk-circuit --example zk_rec_leg
RUSTUP_TOOLCHAIN=nightly-2026-09-17 cargo build --release -p zkm-prover --features zk --example zk_p2_wrap

# the generator's exporter, from OPSuccinct (its Ziren crates are the same fork commit, 9dad0989)
cd "$work/op"
RUSTUP_TOOLCHAIN=nightly-2026-09-17 cargo build --release -p ziren-shrink-export --features machine --example export_fixture
```

Checked: all three build from a fresh clone of the two tags on a clean Linux machine. Not checked here: a full block proof made from these builds and settled against the verifier. The OPSuccinct tag is the exact source tree the beta prover machine runs, with its Ziren dependency pointed at the public fork instead of a local path.

## 4. The SP1 side

The Starfish SP1 guest needs SP1 6.10 (via `sp1up`), `protoc` from step 1 and the [host's pinned Rust nightly](../contracts/starfish/sp1-block/host/rust-toolchain.toml). With SP1 installed, run the following in the same shell.

```sh
cd "$work/tacit/contracts/starfish"
rustup toolchain install nightly-2026-03-04
bash programs/pins.sh sp1
```

## If something does not match

Tell us which step and paste the last 30 lines of its output. A mismatch is something we want to hear about, and we will fix the instructions or the pins.
