#!/bin/bash
# ON the spare box, detached, only under $BOX_WORK (default /root/work): build the Ziren examples of the source tree $SRC (default $BOX_WORK/src) as variant $1.
# usage: build-ziren-box2.sh VARIANT [extra cargo args]
set -x
W=${BOX_WORK:-/root/work}; VAR=$1; shift
SRC=${SRC:-$W/src}
export PATH=/usr/local/go/bin:/root/.cargo/bin:$PATH CARGO_HOME=$W/cargo-home RUSTUP_HOME=/root/.rustup RUSTUP_TOOLCHAIN=nightly-2026-09-17 CARGO_TARGET_DIR=$W/target CARGO_BUILD_JOBS=${JOBS:-24}
mkdir -p $CARGO_HOME $W/bin/$VAR
cd $SRC
# The test guest programs are not built here (the examples never use them), but the test-artifacts crate wants the files to exist:
# empty placeholders, so `include_bytes!` compiles. Nothing a proof depends on reads them.
E=$W/target/elf-compilation/mipsel-zkm-zkvm-elf/release; mkdir -p $E
for n in $(grep -o 'include_elf!("[^"]*")' crates/test-artifacts/src/lib.rs | sed 's/.*("\(.*\)")/\1/'); do [ -e $E/$n ] || : > $E/$n; done
ls $E | wc -l
date -u +%T
time cargo build --release -p zkm-prover --features zk-circuit --example zk_rec_leg --example zk_p2_wrap "$@"
rc=$?
echo "cargo exit $rc"
date -u +%T
if [ $rc = 0 ]; then
  for e in zk_rec_leg zk_p2_wrap; do cp -f $W/target/release/examples/$e $W/bin/$VAR/$e; done
  sha256sum $W/bin/$VAR/*
  $W/bin/$VAR/zk_rec_leg --build-info; $W/bin/$VAR/zk_p2_wrap --build-info
fi
echo "BUILD-ZIREN-DONE $VAR rc=$rc"
