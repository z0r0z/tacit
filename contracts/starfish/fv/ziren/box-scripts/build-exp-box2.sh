#!/bin/bash
# ON the spare box, detached, only under $BOX_WORK (default /root/work): build the OPSuccinct exporter in $1 (a generator tree whose Cargo.toml points at a Ziren source tree) into target dir $2.
set -x
W=${BOX_WORK:-/root/work}; OPD=$1; TGT=$2
export PATH=/usr/local/go/bin:/root/.cargo/bin:$PATH CARGO_HOME=$W/cargo-home RUSTUP_HOME=/root/.rustup RUSTUP_TOOLCHAIN=nightly-2026-09-17 CARGO_TARGET_DIR=$TGT CARGO_BUILD_JOBS=${JOBS:-8}
cd $OPD
date -u +%T
time cargo build --release -p ziren-shrink-export --features machine --example export_fixture
rc=$?
echo "exporter exit $rc"; date -u +%T
ls -la $TGT/release/examples/export_fixture; sha256sum $TGT/release/examples/export_fixture
echo "BUILD-EXP-DONE rc=$rc"
