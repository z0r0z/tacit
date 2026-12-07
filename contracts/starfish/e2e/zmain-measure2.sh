#!/bin/bash
# The same verifier on an Osaka node without the transaction gas cap: does the honest proof verify, and for how much gas?
. $HOME/.cargo/env
export PATH=$HOME/.foundry/bin:$PATH WORK=/root/zkop-work PYTHONDONTWRITEBYTECODE=1
cd /root/opsuccinct-main && . $WORK/venv/bin/activate
anvil --host 127.0.0.1 --port 18651 --hardfork osaka --gas-limit 200000000 --no-request-size-limit --silent &
APID=$!
trap "kill $APID" EXIT
for i in $(seq 40); do cast chain-id --rpc-url http://127.0.0.1:18651 >/dev/null 2>&1 && break; sleep 0.5; done
echo "== measure uncapped $(date -u +%T)"
python3 contracts/ziren-shrink-verifier/native/measure.py --build $WORK/zmain-build --fixtures $WORK/zmain-proof --rpc http://127.0.0.1:18651 --skip-checkpoints --verification-gas-limit 150000000 --out $WORK/zmain-verification-uncapped.json 2>&1 | tail -12
python3 -c "
import json; d=json.load(open('$WORK/zmain-verification-uncapped.json'))
print({k: v for k, v in d.items() if 'gas' in k or 'succeeded' in k or 'bytes' in k})
" 2>&1 | tail -3
echo "== done $(date -u +%T)"
