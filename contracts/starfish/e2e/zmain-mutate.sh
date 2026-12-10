#!/bin/bash
. $HOME/.cargo/env
export PATH=$HOME/.foundry/bin:$PATH WORK=/root/zkop-work PYTHONDONTWRITEBYTECODE=1 RUSTUP_TOOLCHAIN=nightly-2026-09-17
cd /root/opsuccinct-main && . $WORK/venv/bin/activate
anvil --host 127.0.0.1 --port 18653 --hardfork osaka --gas-limit 300000000 --no-request-size-limit --silent &
APID=$!
trap "kill $APID" EXIT
for i in $(seq 40); do cast chain-id --rpc-url http://127.0.0.1:18653 >/dev/null 2>&1 && break; sleep 0.5; done
echo "== deploy $(date -u +%T)"
python3 contracts/ziren-shrink-verifier/native/measure.py --build $WORK/zmain-build --fixtures $WORK/zmain-proof --rpc http://127.0.0.1:18653 --skip-checkpoints --verification-gas-limit 150000000 --out $WORK/zmain-mut-deploy.json > /dev/null 2>&1
echo "== mutate $(date -u +%T)"
python3 /root/w3/mutate.py $WORK/zmain-mut-deploy.json $WORK/zmain-proof http://127.0.0.1:18653 ${1:-300} /root/zkop-main-target/release/examples/export_fixture 2>&1
echo "== done $(date -u +%T)"
