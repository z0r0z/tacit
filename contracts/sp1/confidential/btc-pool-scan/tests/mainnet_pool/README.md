# Milestone 14: authentic mainnet A2 replay

This ignored native test reads a compact provenance bundle and 157 complete
framed Bitcoin blocks from external directories. The compact bundle is pinned
by SHA-256 digest `6403b27b0c5a1f5c36de9aaef9675023ed0a2c3eb492df3ed025d699cdc74dd5`;
the framed-block manifest is pinned by
`ab1c85ba86699ce4260bd12944e73a3de0235f5cc22e27cb2629b1a206b7159b`.
The test checks each file it reads and processes one complete block at a time.

The checkpoint authenticates 45 real TAC transfers. Both tests first replay
blocks 969026–969147, then apply the checkpoint immediately before shield block
969148, using provenance roots available only through 969147. The checkpoint
does not advance the block cursor. A2 starts at the configured historical pool
height 969026 with an empty note tree and nullifier set. `activation=None`
selects historical acceptance semantics.
The initial shared Ethereum consumed-outpoint set is **assumed empty** for this
isolated run; its actual historical commitment has not been authenticated.
Thus a backed shield and credited exit here are conditional on that assumption.
The terminal hash at 969182 is externally supplied. This test establishes no
current UTXO status, provider ownership, or recovery authorization.

From the WSL repository root, with existing local Rust dependencies cached:

```sh
export TACIT_M14_EVIDENCE_DIR="$HOME/Developer/tacit-research/m14-implementation"
export TACIT_M14_FRAMED_DIR="$HOME/Developer/tacit-research/m14-input/framed-blocks"
test "$(sha256sum "$TACIT_M14_EVIDENCE_DIR/compact/SHA256SUMS" | cut -d ' ' -f 1)" = 6403b27b0c5a1f5c36de9aaef9675023ed0a2c3eb492df3ed025d699cdc74dd5
test "$(sha256sum "$TACIT_M14_EVIDENCE_DIR/framed-blocks.sha256" | cut -d ' ' -f 1)" = ab1c85ba86699ce4260bd12944e73a3de0235f5cc22e27cb2629b1a206b7159b
(cd "$TACIT_M14_EVIDENCE_DIR/compact" && sha256sum -c SHA256SUMS)
(cd "$TACIT_M14_FRAMED_DIR" && sha256sum -c "$TACIT_M14_EVIDENCE_DIR/framed-blocks.sha256")
cargo test --manifest-path contracts/sp1/confidential/btc-pool-scan/Cargo.toml --release --locked --offline --test mainnet_pool -- --ignored --nocapture --test-threads=1
```

The witness planner and A2 scanner share the carrier parser. The scanner still
derives its decisions from every authenticated block, independently of the
preliminary event inventory; this test does not establish parser diversity.

The two ignored tests cover the authenticated replay and four fail-closed
variants: a skipped block, corrupted VOA backing membership, corrupted proof
bytes, and a corrupted nullifier insertion witness. The corrupted proof is
rejected by a direct call to the pinned Halo2 verifier. The corresponding
altered Bitcoin carrier is separately rejected by BIP141 witness-commitment
authentication before A2 reaches Halo2. The invalid block variants assert
atomic state rollback. No production guest or contract is modified.

## Reproduction from bundled evidence

Run from the repository root on Linux or WSL with the existing Rust
toolchain and Node.js 24. Install the repository's existing dependencies
and populate the Cargo dependency cache before offline execution.

```sh
set -e

export TACIT_M14_REPO="$PWD"

FIXTURE="$PWD/contracts/sp1/confidential/btc-pool-scan/tests/mainnet_pool"

(cd "$FIXTURE" && sha256sum -c SHA256SUMS)

WORK="$(mktemp -d)"

export TACIT_M14_EVIDENCE_DIR="$WORK/evidence"
export TACIT_M14_FRAMED_DIR="$WORK/framed-blocks"
export TACIT_M14_RAW_DIR="$WORK/raw-blocks"

mkdir -p "$TACIT_M14_EVIDENCE_DIR"

tar -xzf "$FIXTURE/evidence.tar.gz" -C "$TACIT_M14_EVIDENCE_DIR"

(cd "$TACIT_M14_EVIDENCE_DIR" && sha256sum -c SHA256SUMS)
(cd "$TACIT_M14_EVIDENCE_DIR/compact" && sha256sum -c SHA256SUMS)

node "$FIXTURE/reproduce-blocks.mjs"

(cd "$TACIT_M14_FRAMED_DIR" && sha256sum -c SHA256SUMS)

export CARGO_BUILD_JOBS=1
export RAYON_NUM_THREADS=2

cargo test --manifest-path contracts/sp1/confidential/btc-pool-scan/Cargo.toml --release --locked --offline --test mainnet_pool -- --ignored --nocapture --test-threads=1
```

The reconstruction script supports cached raw Bitcoin blocks and
network acquisition from Esplora endpoints. The cached reconstruction
path reproduced all 157 pinned frame checksums. Fresh acquisition by
this bundled script has not been separately tested.

Allow approximately 500 MB for raw and framed block storage,
excluding build artifacts.

The execution report records the tested Rust source and the README
revision before these publication instructions were appended.
