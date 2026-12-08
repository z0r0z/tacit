#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"
LAB="$PWD"

source "$HOME/.cargo/env"

TC="$HOME/.zkm-toolchain/rust-toolchain-x86-64-unknown-linux-gnu-20260917"
export PATH="$HOME/.sp1/bin:$PATH:$TC/bin"
export ZIREN_ZKM_CC=mipsel-zkm-zkvm-elf-gcc
export CARGO_BUILD_JOBS=2
export RAYON_NUM_THREADS=2

RESULTS=$(mktemp -d)
export VOA_PARITY_DIR="$RESULTS"

echo "Results: $RESULTS"

(
  cd fixtures
  sha256sum -c SHA256SUMS
)

cargo run --release --locked \
  --manifest-path voa-ziren/host/Cargo.toml \
  --bin voa-ziren-host

cargo run --release --locked \
  --manifest-path voa-ziren/host/Cargo.toml \
  --bin voa-ziren-host -- checkpoint

(
  cd voa-sp1/guest
  cargo prove build --locked \
    --output-directory "$RESULTS" \
    --elf-name voa-sp1.elf
)

cargo run --release --locked \
  --manifest-path voa-sp1/host/Cargo.toml \
  --bin voa-bench-host \
  -- "$RESULTS/voa-sp1.elf" "$RESULTS"

for case in anchored_walk_1 cp_257_257; do
  for ext in input sp1 ziren; do
    cmp "$RESULTS/$case.$ext" "$LAB/fixtures/$case.$ext"
  done
  echo "PASS: reproduced $case"
done

cargo run --release --locked \
  --manifest-path voa-ziren/host/Cargo.toml \
  --bin reject \
  -- "$LAB/fixtures/cp_257_257.corrupt.input"

cargo run --release --locked \
  --manifest-path voa-sp1/host/Cargo.toml \
  --bin reject \
  -- "$RESULTS/voa-sp1.elf" \
     "$LAB/fixtures/cp_257_257.corrupt.input"

echo "PASS: cross-zkVM portability reproduced"
