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

Start in an empty directory with no spaces in its path. Use the same Bash session throughout and stop if any command fails. The commands use Tacit main and check both public `starfish-beta` tags against their expected commits. The Ziren fork supplies the guest runtime, proving key map and recursion root.

## 1. Rebuild the Ziren program and compare its key

Needs Linux x86-64 (the pinned build path is fixed at `/tmp/tacit-v2-guests`, and no other path reproduces the hashes), about 8 GB of RAM and 15 GB of disk. A fresh Ubuntu 22.04 or 24.04 machine works. About 10 minutes.

```sh
# system packages
sudo apt-get update
sudo apt-get install -y build-essential git curl pkg-config libssl-dev cmake clang protobuf-compiler python3 python3-venv xz-utils ca-certificates

# Go 1.25 or newer (the recursion library builds a Go archive; apt's older Go fails with "invalid go version '1.25.0'")
curl -sSL https://go.dev/dl/go1.25.0.linux-amd64.tar.gz | sudo tar -C /usr/local -xzf -
export PATH=/usr/local/go/bin:$PATH

# Rust, then Ziren's toolchain at the pinned release
curl https://sh.rustup.rs -sSf | sh -s -- -y && . ~/.cargo/env
rustup toolchain install nightly-2026-09-17
curl -L https://raw.githubusercontent.com/ProjectZKM/toolchain/refs/heads/main/setup.sh | sh
. ~/.zkm-toolchain/env
zkmup install -v 20260917 && zkmup setup -v 20260917

# sources
export WORK=$PWD
git clone https://github.com/z0r0z/tacit
git clone --branch starfish-beta https://github.com/z0r0z/Ziren ziren-fork
test "$(git -C ziren-fork rev-parse HEAD)" = 9dad0989406fb25943e8ffd2945a7abc8e5b321f || exit 1
export ZIREN_FORK_TREE=$WORK/ziren-fork

# rebuild and check against pins.json (read-only: it never writes the pins)
cd "$WORK/tacit/contracts/starfish"
bash programs/pins.sh ziren
```

If the pin check runs out of memory on an 8 GB machine, retry with `ZIREN_PREWARM_BANDS='' bash programs/pins.sh ziren`. This disables prewarming for that command only.

Expected last line: `ziren: matches pins.json:` followed by the ELF hash and program key above. The script stops with a message if anything differs.

## 2. Check the deployed contracts against the source

```sh
# Foundry v1.5.1 (the pinned compiler, solc 0.8.39, is fetched by forge)
curl -L https://foundry.paradigm.xyz | bash && export PATH=$HOME/.foundry/bin:$PATH
foundryup -i v1.5.1

# from tacit/contracts/starfish (where step 1 ended)
bash programs/install-forge-deps.sh        # forge-std and solady at the pinned commits
bash script/verify-pins.sh https://ethereum-rpc.publicnode.com
```

The script checks 12 creation-code hashes, the hasher runtime, the deployment script's Ziren program key and the entry fixture against the release pins. With a mainnet RPC it also checks deployed code, including the Ziren entry and kernel hashes. Expect `source and deployed contracts match the pins`. An archive node is unnecessary.

## How the key is tied to the deployed entry

The Ziren entry exposes no getter for its program key. Step 1 checks the rebuilt guest against the pins. Step 2 checks the deployed entry's code hash and [compares the recorded application key and recursion root](../contracts/starfish/script/DeployTacitBlocksV2.s.sol#L1406-L1417) with the corresponding pins.

Step 5 rebuilds the entry from proof artifacts, checks the keys baked into it and lets you compare its runtime code hash with the one verified on Ethereum in step 2.

## What the steps show

| Step | Shows |
| --- | --- |
| 1 | The rebuilt guest matches the pinned ELF hash and program key. |
| 2 | The deployed code matches the release pins. |
| 3 and 4 | You can build the prover tools and optionally generate a fresh proof. |
| 5 | The verifier rebuilt from either proof matches the deployed entry and settles the proof locally. |

## 3. Build the Ziren prover

The beta's Ziren proofs come from three programs, all built from public sources at the tags below. Build them on the same machine as step 1:

```sh
# the prover's generator is z0r0z/OPSuccinct, tag starfish-beta (its Ziren crates are the same fork commit, 9dad0989)
git clone --branch starfish-beta https://github.com/z0r0z/OPSuccinct "$WORK/op"
test "$(git -C "$WORK/op" rev-parse HEAD)" = 1e2856b8f7470f6d719f186c670dd1006ed6bbcf || exit 1

# the two Ziren-side programs, from the fork checkout of step 1
cd $WORK/ziren-fork
RUSTUP_TOOLCHAIN=nightly-2026-09-17 cargo build --release -p zkm-prover --features zk-circuit --example zk_rec_leg
RUSTUP_TOOLCHAIN=nightly-2026-09-17 cargo build --release -p zkm-prover --features zk --example zk_p2_wrap

# the generator's exporter
cd $WORK/op
RUSTUP_TOOLCHAIN=nightly-2026-09-17 cargo build --release -p ziren-shrink-export --features machine --example export_fixture

# Default for step 5 if you skip step 4.
SHRINK="$WORK/tacit/contracts/starfish/programs/ziren-beta-proof/shrink"
```

The OPSuccinct tag is the source tree the beta prover machine runs, with its Ziren dependency pointed at the public fork instead of a local path. The first build adds a few `source = ` lines for the fork's own crates to its `Cargo.lock`; that is expected. `contracts/starfish/e2e/prove-ziren-rec-leg.sh` is the script the leader's prover runs with these three programs.

## 4. Make a Ziren proof

A one-spend test block, proven with the pinned program. This needs a large machine: we used 64 cores and 252 GB of memory (the first stage peaks near 53 GB). Skip to step 5 and use the ready-made files in [`contracts/starfish/programs/ziren-beta-proof`](../contracts/starfish/programs/ziren-beta-proof) if you only want to check the verifier.

```sh
sudo apt-get install -y time
. ~/.zkm-toolchain/env
TC=$HOME/.zkm-toolchain/rust-toolchain-x86-64-unknown-linux-gnu-20260917
export PATH=$PATH:$TC/bin ZIREN_ZKM_CC=mipsel-zkm-zkvm-elf-gcc RUST_MIN_STACK=67108864 RECURSION_SHARD_BATCH_SIZE=6

# the host's prover, from the same staged tree step 1 built (so it embeds the same program)
R=/tmp/tacit-v2-guests
(cd $R/starfish/ziren-block/host && CARGO_HOME=$R/cargo CARGO_TARGET_DIR=$R/target-ziren cargo build --release --locked --bin prove_input)
P=$R/target-ziren/release/prove_input
F=$WORK/ziren-fork/target/release/examples

mkdir -p $WORK/run && cd $WORK/run
$P bench 1 b.in > b.pv                                                      # the test block and its public values
$P prove b.in proof --expect "$(cat b.pv)" \
  --vkey 0x00f874bec98d06bcadc18db0b98f7f82fc618cab7302705a6b830fe8fc903b28  # core + compress, about 14 minutes
$F/zk_p2_wrap proof/proof.bin proof/program.elf proof/public_values.bin zk  # zero-knowledge wrap, about 12 minutes
$F/zk_rec_leg zk shrink                                                     # steps 4 and 5, about 58 minutes
SHRINK="$WORK/run/shrink"
```

`prove` refuses to run unless the program's key is the pinned one. `shrink/` ends up holding `application_vk.bin`, `public_values.bin`, `shrink.bin` and `step4.bin`.

## 5. Rebuild the on-chain verifier entry and compare

The Ziren verifier on chain is a generated contract (an entry, a WHIR verifier and a closing module). `programs/ziren-entry.sh` regenerates it from a proof, twice from clean directories, and checks that both builds are byte-identical and that the entry's baked keys are the pinned program key and the fork's recursion root.

```sh
# Foundry 1.10.1 for this step (its anvil takes --enable-tx-gas-limit), a Python venv, and solc 0.8.30
foundryup -i v1.10.1
python3 -m venv $WORK/venv && $WORK/venv/bin/pip install pycryptodome
sudo curl -sSL -o /usr/local/bin/solc-0.8.30 https://github.com/ethereum/solidity/releases/download/v0.8.30/solc-static-linux
sudo chmod +x /usr/local/bin/solc-0.8.30
sha256sum /usr/local/bin/solc-0.8.30      # f3e987dc6ecebd4bd350c48edcbc320b46cf9e3109bd3fc3d88f1acaf4c428f7

cd $WORK/tacit/contracts/starfish
ALLOW_FORGE_VERSION=1 bash programs/install-forge-deps.sh     # (this step only: the pinned forge is 1.5.1)
OP=$WORK/op VENV=$WORK/venv EXP=$WORK/op/target/release/examples/export_fixture SOLC=/usr/local/bin/solc-0.8.30 \
FORK_VK_ROOT=$WORK/ziren-fork/crates/verifier/bn254-vk/vk_root.bin \
bash programs/ziren-entry.sh "$SHRINK" "$WORK/entry-out"        # no --write: it would rewrite the pins
```

The script prints `ziren-entry: matches`, then `build A = build B` for seven files. Compare them with the production build:

```sh
cd $WORK/entry-out/buildA && sha256sum entry-creation.bin whir-creation.bin closing-creation.bin native.json entry-artifact.json whir-artifact.json closing-artifact.json
```

```
c936f35cfc9f9194bbd5d2fcd3920c699044ad01371fe42762dce67861f62aec  entry-creation.bin
b9902710ce57ba6b5f717521a812cb6296073cf6a75309ae5168c3e9314d205f  whir-creation.bin
00edcfa1bf83a781cebab5ca5485c70fc02cbe5ff27461331814e353addfe78d  closing-creation.bin
ea539eb414fa659f2857ead9375c1b5d6da6db89f6159ce172c3cd6435bf3773  native.json
96d715c83408956c4a2ac9afd34d1ad95509e9c31b33cc4a0974e8460f138ea3  entry-artifact.json
acb8d60f17a554bf932ae51ff382352b98acdac307c68ed7a3c1b8035eb92640  whir-artifact.json
09a841934efaff078c826fdc81985a94ae48675796158a95595366a2837b9d85  closing-artifact.json
```

The script then deploys the entry on a local chain, with CreateX at its real address, and prints the entry's runtime code hash and the kernels' hash. They are the pins (`ziren.entry_codehash`, `code.ziren_kernels_hash`) that step 2 finds on mainnet:

```
entry_codehash 0x1d831543c2e89f721e87e93e5c22a50377c7b40db86c7c1e19812c3abf1322de
ziren_kernels_hash 0x5bf1d0649598b8587c1782e670b180e75567dbee05f93dc8c9ac1c3f03d00528
```

Next it settles the real proof through the streaming verifier on a second local chain (it prints `entry at its place; gas per transaction: {...} cap 16777216`; for the sample proof the two figures are `'begin': 12812614` and `'step1': 5115237`, and another proof gives slightly different ones) and checks both chains give the same runtime code hash. The last stage is a front-run test (`fv/ziren/frontrun.py`). On a fresh copy of the entry, checked to have the deployed entry's runtime code, a front-runner sends calldata that decodes to the same proof but is encoded differently, ahead of the honest transaction. For `step` that kills the honest transaction (`StateNotPending()`) and the front-runner's transaction completes the statement. For `begin`, which consumes no recorded state, the honest `begin` still lands, and the honest prover finishes from the front-runner's `StateRecorded` log alone. The stage ends with a line starting `FRONTRUN-OK`. It stops the script, and is never skipped, if the entry has an ABI the harness does not drive.

These are the hashes of the build the beta's verifier was deployed from, and they come out the same from a proof you make yourself. The build record the script writes may call the generator tree "not clean": that is the `Cargo.lock` note of step 3.

## 6. The SP1 side

The Starfish SP1 guest needs SP1 6.10 (via `sp1up`), `protoc` from step 1 and the [host's pinned Rust nightly](../contracts/starfish/sp1-block/host/rust-toolchain.toml). Select SP1 6.10 explicitly since a bare `sp1up` installs the current release. With SP1 installed, run the following in the same shell.

```sh
cd "$WORK/tacit/contracts/starfish"
rustup toolchain install nightly-2026-03-04
bash programs/pins.sh sp1
```

## 7. The formal-verification results

The proofs and test suites behind the formal-verification claims on the Starfish docs page are in this repository under `contracts/starfish/fv`, and each result can be re-run.

**A fixed copy.** The Lean state is pinned by the tag `starfish-beta-fv-2026-12-20` (commit `76dc6f1c5180d59fddbeedd9d3337a6683fa402c`, where the Lean CI run is green). `git clone https://github.com/z0r0z/tacit && cd tacit && git checkout starfish-beta-fv-2026-12-20` gives exactly that state. The same snapshot, with the two CI logs, is also on IPFS (end of this guide).

**Lean (1263 theorems).** [`fv/lean/source-lock.json`](../contracts/starfish/fv/lean/source-lock.json) pins every file the Lean models are checked against (this repository's contracts, and the Ziren and Plonky3 sources) at a public commit, and the check fetches them itself. On Linux x86-64 you need Python 3.12 (standard library only), the Lean launcher `elan` v4.1.2 (it installs Lean 4.19.0 from `lean-toolchain`) and Rust 1.100.1. From a clone of this repository:

```
cd contracts/starfish/fv/lean
python3 scripts/setup_symbolic.py
python3 scripts/setup_pin_checker.py
python3 scripts/validate.py --clean --fetch-external \
  --solc "$PWD/.cache/tools/solc-0.8.39" --cast "$PWD/.cache/tools/cast-v1.10.1"
```

It rebuilds every proof from scratch, audits the axioms (only Lean's three standard ones are used, and there is no `sorry`), checks the models against the pinned sources and ends with `PASS: all checks`. The workflow `.github/workflows/tacit-lean.yml` runs exactly these steps, in under five minutes.

**What the theorems are about.** [`fv/lean/CONTRACT.md`](../contracts/starfish/fv/lean/CONTRACT.md) maps every external state-changing function of `TacitBlocksV2` (17 of 17) and of `TacitSeatsV2` (9 of 9), and the block program's words, records and list digests, to its Lean model and theorems, with the pinned source lines each row transcribes. [`fv/OVERVIEW.md`](../contracts/starfish/fv/OVERVIEW.md) summarizes the results in plain words, and [`fv/lean/README.md`](../contracts/starfish/fv/lean/README.md) indexes all 1263 theorems with a plain-English statement and a pinned source link for each. The newest models (block words and records, governance and seats) rest on that line-referenced transcription and the source hash; differential tests for them are listed as remaining work in [`fv/lean/REMAINING.md`](../contracts/starfish/fv/lean/REMAINING.md).

**Halmos, fuzzing, mutation testing and Kani.** [`contracts/starfish/fv/RESULTS.md`](../contracts/starfish/fv/RESULTS.md) gives, for each tool, the pinned version, the command, the counts, and what is not covered. Halmos 0.3.3 needs the one-line fix in [`contracts/starfish/fv/halmos/halmos-0.3.3-sha256.patch`](../contracts/starfish/fv/halmos/halmos-0.3.3-sha256.patch): stock 0.3.3 stops with a sort-mismatch error (never a counterexample) on 11 of the 28 checks, as `RESULTS.md` explains. Run the Halmos checks on an otherwise idle machine.

## 8. The privacy check (Lean)

This is a second Lean package, separate from the 1263 theorems of section 7. It checks parts of the hiding (zero-knowledge) of the spend proof and of the block wrap, in a stated model. It checks a model, not the running system. [The privacy page](https://tacit.finance/starfish/docs/privacy/) says what it covers and what it leaves out. The package's own [`README.md`](../contracts/starfish/fv/privacy/README.md) has the theorem table (section 1), the status tables (section 4), the list of what it does not cover (section 6) and how to try to break it (section 10).

**Re-run it.** The check reads constants from sources at exact public commits, so next to your clone of this repository you need the Ziren fork at `9dad0989406fb25943e8ffd2945a7abc8e5b321f` (the wrap constants; the commit of tag `starfish-beta`) and Plonky3 at `0d803737b681774186cd283b1fd2d8e493655c82` (the spend constants; the revision the spend crate pins). You also need git, Python 3 and the Lean launcher `elan`, which installs Lean 4.19.0 from the package's `lean-toolchain`. `lake exe cache get` downloads the prebuilt Mathlib so that `lake build` does not compile it. A shallow fetch of each commit is enough:

```sh
git init ziren-pin && cd ziren-pin
git remote add origin https://github.com/z0r0z/Ziren.git
git fetch --depth 1 origin 9dad0989406fb25943e8ffd2945a7abc8e5b321f
export ZIREN_DIR="$PWD"; cd ..

git init plonky3-pin && cd plonky3-pin
git remote add origin https://github.com/Plonky3/Plonky3.git
git fetch --depth 1 origin 0d803737b681774186cd283b1fd2d8e493655c82
git checkout --detach FETCH_HEAD
export PLONKY3_DIR="$PWD"; cd ..

cd tacit/contracts/starfish/fv/privacy
lake exe cache get
lake build
bash scripts/check_clean.sh
```

It ends with `check_clean: OK`. The script scans the Lean sources for `sorry` and the other banned forms, regenerates the bound constants from the sources and fails if they differ (57 constants and 24 structure fingerprints from the spend sources, 29 constants and 26 from the Ziren fork), runs `lake build`, and checks that all 333 declarations use only Lean's three standard axioms. The binding ties numbers and source-line shapes to the code; it does not prove that the code does what the model says (package README, section 5). The workflow `.github/workflows/tacit-lean-privacy.yml` runs these steps whenever the package, or a source file it reads, changes.

## Backup copy on IPFS

If GitHub is unreachable, or a tag ever moves, the sources, the sample proof and the Lean proofs are also pinned on IPFS. Each file below is a plain file; fetch it from any gateway (`https://ipfs.filebase.io/ipfs/<CID>`) and check its SHA-256 against the manifest. The newest manifest lists every file here, including the first bundle (2026-12-18), which is unchanged.

| File | CID |
| --- | --- |
| `MANIFEST-lean-2026-12-20.txt` (every file below with its SHA-256 and CID, what each is, and the checks the Lean CI runs print) | `QmT8ssU2XujQyWkF6h4GbdqT1ZwyBxQgN1B22xDTGRQ682` |
| `tacit-starfish-repro-76dc6f1c.tar.gz` (`contracts/starfish`, with the Lean and privacy packages, and these guides, at tag `starfish-beta-fv-2026-12-20`) | `QmVt1xs4E73WUTxLk5SQ3NfCssyfkHCueQdrHq6k3Mm8Hm` |
| `logs/tacit-lean-ci-76dc6f1c5.log` (the green Lean CI run on that commit) | `QmYwKxdqLfZDDm7ZDvWSgi7R46hHsqGtRm4ghYn6ReEXum` |
| `logs/tacit-lean-privacy-ci-0b1ebca4e.log` (the green privacy CI run) | `QmajMEDsrPQVnanLe75J4Ffdtbs4r9szUuX8uprUCL363K` |
| `MANIFEST.txt` (the first bundle, 2026-12-18: what each of the files below is, its SHA-256 and the expected hashes) | `QmfXiT2RvidmuWrZ72y2889TpwuZF6AR6WMTKpHnv75rkr` |
| `ziren-starfish-beta-9dad0989.tar.gz` (Ziren fork, tag `starfish-beta`) | `QmdCvpXBYENtteSrTHHF94uBuW4eHTwfnYtY67vq7LetUJ` |
| `opsuccinct-starfish-beta-1e2856b8.tar.gz` (prover generator, tag `starfish-beta`) | `QmaoDDKArbqQDrKubBSom6CtKZWZTnAngg5PdwuqwPVvZ8` |
| `tacit-starfish-repro-50b2cf6a.tar.gz` (the earlier snapshot of `contracts/starfish` and these guides) | `QmcRLJQ5sskrgFzpiA6fM6vrRc9gvxZTzN87pCpPm4tpii` |
| `ziren-beta-proof.tar.gz` (the sample proof) | `QmTDcqEy1H9uW9ZwshR6ZXvyFQDc1x6pFb87py2mzxpb82` |
| `logs/ziren-proof-run.log` | `QmUGa4geQ3osFoEYh5J1d1rL68Gp1CRcqk9wm1yVdBQ1ar` |
| `logs/ziren-entry-rebuild.log` | `QmYG6gBkHBvz4NhJYsSokDM83Mv4pCFM6xtZAk86gJ2JMX` |
| `logs/build-record.txt` | `QmWPbnvjXX1hEMBApn8Xfq8y4KoJF726hb15GsnuBifLUP` |

## If something does not match

Tell us which step and paste the last 30 lines of its output. A mismatch is something we want to hear about, and we will fix the instructions or the pins.
