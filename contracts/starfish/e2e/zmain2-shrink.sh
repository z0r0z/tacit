#!/bin/bash
# The four-asset block: main's compact shrink (checked by main's verifier), exported, compiled and built in an own copy of the ported
# generator (single transaction), so the two-step build can reuse the fixtures.
. $HOME/.cargo/env
export PATH=$HOME/.foundry/bin:/usr/local/go/bin:$PATH RUSTUP_TOOLCHAIN=nightly-2026-09-17 WORK=/root/zkop-work PYTHONDONTWRITEBYTECODE=1
P=/root/w3/zmain2-probe
echo "== shrink $(date -u +%T)"
/root/zkop-main-target/release/zshrink $P/proof.bin $P/program.elf $P/public_values.bin /root/w3/zmain2-shrink 2>&1 | tail -4
echo "== generator copy $(date -u +%T)"
if [ ! -d /root/opsuccinct-e2e ]; then cp -r /root/opsuccinct-main /root/opsuccinct-e2e && cd /root/opsuccinct-e2e && git checkout -- contracts crates && git apply /root/w3/combined.diff && git status --short | wc -l; fi
cd /root/opsuccinct-e2e && . $WORK/venv/bin/activate
OUT=$WORK/zmain2-proof; BUILD=$WORK/zmain2-build; rm -rf $OUT $BUILD
echo "== export $(date -u +%T)"
/root/zkop-main-target/release/examples/export_fixture replay /root/w3/zmain2-shrink $OUT --derived 2>&1 | tail -2
python3 contracts/ziren-shrink-verifier/compile-machine.py $OUT/machine $OUT/compiled 2>&1 | tail -1 | cut -c1-200
cp $OUT/statement.json $OUT/compiled/
echo "== build $(date -u +%T)"
python3 scripts/build-native.py --fixtures $OUT --out $BUILD --solc /usr/local/bin/solc-0.8.30 2>&1 | tail -2 | cut -c1-200
echo "== done $(date -u +%T)"
