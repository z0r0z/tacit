#!/bin/bash
# Builds and runs TacitBlocks v2's Ziren host: the guest with Ziren's toolchain, the host with Ziren's pinned nightly, both locked to
# the Plonky3 fork commit OPSuccinct and Ziren d1932fd9 lock.
set -e
. $HOME/.cargo/env
export PATH=/usr/local/go/bin:$PATH ZIREN_ZKM_CC=mipsel-zkm-zkvm-elf-gcc
TC=/root/.zkm-toolchain/rust-toolchain-x86-64-unknown-linux-gnu-20260917
rustup toolchain list | grep -q '^zkm' || rustup toolchain link zkm $TC
export PATH=$PATH:$TC/bin
FORK=5ccd557f5f1a21f5a4c4b0bad83da8729ba2f091
for d in guest host; do
  cd /root/w3/starfish/ziren-block/$d
  RUSTUP_TOOLCHAIN=nightly-2026-09-17 cargo generate-lockfile -q
  RUSTUP_TOOLCHAIN=nightly-2026-09-17 cargo update -q -p 'git+https://github.com/ProjectZKM/Plonky3#p3-field' --precise $FORK 2>&1 | tail -1 || true
  echo "$d: $(grep -A1 'ProjectZKM/Plonky3' Cargo.lock | grep -o '#[0-9a-f]*' | sort -u | tr '\n' ' ')"
done
cd /root/w3/starfish/ziren-block/host
export CARGO_TARGET_DIR=${ZTARGET:-/root/w3/ziren-target} RUSTUP_TOOLCHAIN=nightly-2026-09-17
echo "== build $(date -u +%T)"
cargo build --release 2>&1 | grep -E "^error|^warning: tacit|panicked|Finished" | head -20
echo "== run $(date -u +%T)"
cargo run --release -- "$@" 2>&1 | grep -E "^n = |^  block|^  proved|^error|panicked|cycles" | head -30
echo "== done $(date -u +%T)"
