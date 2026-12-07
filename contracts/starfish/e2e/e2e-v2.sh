#!/bin/bash
# The four-asset block landed on TacitBlocksV2 with both legs real, on a local Osaka node that enforces the 16,777,216-gas cap:
# the Ziren main compact shrink settled in two transactions by the two-step verifier generated for the block program, and SP1's
# Groth16 proof under the Tacit Praxis ceremony's key (sp1-proof.bin from the second box).
set -e
. $HOME/.cargo/env
export PATH=$HOME/.foundry/bin:/usr/local/go/bin:$PATH WORK=/root/zkop-work PYTHONDONTWRITEBYTECODE=1
E=/root/w3/zmain2-probe
K0=0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80   # anvil's well-known account 0 (local only)
K1=0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d   # account 1: deploys the chain as its first contract
T=$(python3 -c "import json; print(json.load(open('$E/block.json'))['time'])")
cd /root/opsuccinct-e2e && git checkout -q -- contracts crates scripts && git clean -fdq contracts crates scripts && git apply /root/w3/full-twostep.diff && echo "generator: port + two-step applied"
. $WORK/venv/bin/activate
OUT=$WORK/zmain2-proof; BUILD=$WORK/zmain2-build2
if [ ! -f $BUILD/native.json ]; then
  rm -rf $OUT/compiled $BUILD
  python3 contracts/ziren-shrink-verifier/compile-machine.py $OUT/machine $OUT/compiled | tail -1 | cut -c1-160
  cp $OUT/statement.json $OUT/compiled/
  echo "== build $(date -u +%T)"
  python3 scripts/build-native.py --fixtures $OUT --out $BUILD --solc /usr/local/bin/solc-0.8.30 --two-step 2>&1 | tail -1 | cut -c1-160
fi
anvil --host 127.0.0.1 --port 18640 --hardfork osaka --enable-tx-gas-limit --gas-limit 60000000 --no-request-size-limit --silent &
APID=$!
trap "kill $APID" EXIT
for i in $(seq 40); do cast chain-id --rpc-url http://127.0.0.1:18640 >/dev/null 2>&1 && break; sleep 0.5; done
cast rpc --rpc-url http://127.0.0.1:18640 anvil_setTime $T >/dev/null
echo "== deploy the two-step verifier, settle the proof (begin, finish) $(date -u +%T)"
python3 contracts/ziren-shrink-verifier/native/measure.py --build $BUILD --fixtures $OUT --rpc http://127.0.0.1:18640 --capped-osaka --skip-checkpoints --zero-runs --out $WORK/zmain2-v2.json 2>&1 | grep -E -i "begin|finish|succeeded|gas" | head -8
python3 -c "
import json; d=json.load(open('$WORK/zmain2-v2.json'))
print({k: v for k, v in d.items() if ('gas' in k and 'deploy' not in k) or 'succeeded' in k or k == 'entry_address'})"
ENTRY=$(python3 -c "import json; print(json.load(open('$WORK/zmain2-v2.json'))['entry_address'])")
DIG=$(python3 -c "import json; print(json.load(open('$OUT/statement.json'))['output_digest'])")
echo "verified[digest] on the entry: $(cast call --rpc-url http://127.0.0.1:18640 $ENTRY 'verify(bytes,bytes32)(bool)' 0x $DIG)"
VKEY=$(cat $E/sp1-vkey.txt)
mkdir -p /root/w3/zmain2/test/fixtures/e2e && cp $E/block.json $E/sp1-proof.bin /root/w3/zmain2/test/fixtures/e2e/
cd /root/w3/zmain2
echo "== deploy chain $(date -u +%T) sp1 key $VKEY (praxis)"
STEP=deploy BLOCK_DIR=test/fixtures/e2e DEPLOYER_KEY=$K0 LANDER_KEY=$K1 SHRINK_ENTRY=$ENTRY SP1_VKEY=$VKEY SP1_KEY=praxis forge script script/LandBlock.s.sol --tc LandBlock --rpc-url http://127.0.0.1:18640 --broadcast --slow 2>&1 | grep -E "chain 0x|Error|error|revert" | head -4
echo "== land $(date -u +%T)"
STEP=land BLOCK_DIR=test/fixtures/e2e DEPLOYER_KEY=$K0 LANDER_KEY=$K1 SHRINK_ENTRY=$ENTRY SP1_VKEY=$VKEY SP1_KEY=praxis ZIREN_TWO_STEP=true forge script script/LandBlock.s.sol --tc LandBlock --rpc-url http://127.0.0.1:18640 --broadcast --slow --gas-estimate-multiplier 105 2>&1 | grep -E "landed at height|Error|error|revert" | head -4
python3 -c "
import json; d=json.load(open('broadcast/LandBlock.s.sol/31337/run-latest.json'))
for t, r in zip(d['transactions'], d['receipts']):
    print('land tx', r['transactionHash'], 'status', r['status'], 'gas used', int(r['gasUsed'], 16), 'calldata bytes', (len(t['transaction']['input']) - 2) // 2)
"
LANDER=$(cast compute-address $(cast wallet address --private-key $K1) --nonce 0 | grep -o '0x[0-9a-fA-F]\{40\}')
echo "state now $(cast call --rpc-url http://127.0.0.1:18640 $LANDER 'state()(bytes32)'), want $(python3 -c "import json; print(json.load(open('test/fixtures/e2e/block.json'))['next'])")"
echo "== done $(date -u +%T)"
