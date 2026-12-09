#!/bin/bash
# The block from e2e-probe landed with BOTH real proofs on a fresh local Osaka node: the generated Ziren verifier (e2e-build) and
# SP1's v6.1.0 Groth16 verifier, the SP1 proof from sp1-groth16.sh.
set -euo pipefail
. $HOME/.cargo/env
export PATH=$HOME/.foundry/bin:$PATH
E=/root/w3/e2e-probe
K0=0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80
K1=0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d
LANDER=$(cast compute-address $(cast wallet address --private-key $K1) --nonce 0 | grep -o '0x[0-9a-fA-F]\{40\}')
T=$(python3 -c "import json; print(json.load(open('$E/block.json'))['time'])")
export WORK=/root/zkop-work PYTHONDONTWRITEBYTECODE=1
here=$(cd "$(dirname "$0")" && pwd)
RUN=$(mktemp -d)   # this run's own logs: nothing is read from an earlier run
rm -f $WORK/both-verification.json
cd /root/opsuccinct && . $WORK/venv/bin/activate
anvil --host 127.0.0.1 --port 18630 --hardfork osaka --enable-tx-gas-limit --gas-limit 60000000 --no-request-size-limit --silent &
APID=$!
trap "kill $APID" EXIT
for i in $(seq 40); do cast chain-id --rpc-url http://127.0.0.1:18630 >/dev/null 2>&1 && break; sleep 0.5; done
cast rpc --rpc-url http://127.0.0.1:18630 anvil_setTime $T >/dev/null   # the node starts at the block time: it lands within the hour after
echo "== deploy Ziren verifier $(date -u +%T)"
python3 contracts/ziren-shrink-verifier/native/measure.py --build $WORK/e2e-build --fixtures $WORK/e2e-proof --rpc http://127.0.0.1:18630 --capped-osaka --skip-checkpoints --out $WORK/both-verification.json > $RUN/measure.log 2>&1
python3 -I -c "
import json; d=json.load(open('$WORK/both-verification.json')); v=[x for k, x in d.items() if 'succeeded' in k]
assert v and all(v), ('the Ziren verifier did not accept the proof', v)
print('the Ziren verifier accepted the proof')"
ENTRY=$(python3 -c "import json; print(json.load(open('$WORK/both-verification.json'))['entry_address'])")
VKEY=
if [ -f $E/sp1-proof.bin ] && [ -z "$NO_SP1" ]; then cp $E/sp1-proof.bin /root/w3/starfish/test/fixtures/e2e/; VKEY=$(cat $E/sp1-vkey.txt); fi
cd /root/w3/starfish
rm -rf broadcast/LandBlock.s.sol
echo "== deploy chain $(date -u +%T) sp1 key $VKEY"
STEP=deploy BLOCK_DIR=test/fixtures/e2e DEPLOYER_KEY=$K0 LANDER_KEY=$K1 SHRINK_ENTRY=$ENTRY env ${VKEY:+SP1_VKEY=$VKEY} forge script script/LandBlock.s.sol --tc LandBlock --rpc-url http://127.0.0.1:18630 --broadcast --slow > $RUN/deploy.log 2>&1
grep -E 'chain 0x' $RUN/deploy.log
echo "== land $(date -u +%T)"
STEP=land BLOCK_DIR=test/fixtures/e2e DEPLOYER_KEY=$K0 LANDER_KEY=$K1 SHRINK_ENTRY=$ENTRY env ${VKEY:+SP1_VKEY=$VKEY} forge script script/LandBlock.s.sol --tc LandBlock --rpc-url http://127.0.0.1:18630 --broadcast --slow --gas-estimate-multiplier 105 > $RUN/land.log 2>&1
grep -E 'landed at height' $RUN/land.log
"$here/assert-landing.sh" broadcast/LandBlock.s.sol/31337/run-latest.json http://127.0.0.1:18630 $LANDER "$(python3 -I -c "import json; print(json.load(open('test/fixtures/e2e/block.json'))['next'])")"
echo "== done $(date -u +%T)"
