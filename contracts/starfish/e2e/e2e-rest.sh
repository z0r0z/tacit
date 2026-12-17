#!/bin/bash
# End to end on a local Osaka node with the 16,777,216-gas transaction cap: a block of deposits proven with Ziren for the
# TacitBlocksV2 the landing script deploys, compact-shrunk, its verifier generated and deployed, then the block landed on the chain.
set -e
. $HOME/.cargo/env
export PATH=$HOME/.foundry/bin:/usr/local/go/bin:$PATH
E=${1:-/root/w3/e2e-probe}
K0=0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80   # anvil's well-known account 0 (local only)
K1=0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d   # account 1: deploys the chain as its first contract
LANDER=$(cast compute-address $(cast wallet address --private-key $K1) --nonce 0 | grep -o '0x[0-9a-fA-F]\{40\}')
T=$(python3 -c "import json; print(json.load(open('$E/block.json'))['time'])")
echo "== using the proof in $E (lander $LANDER)"
export WORK=/root/zkop-work PYTHONDONTWRITEBYTECODE=1 SOLC=/usr/local/bin/solc-0.8.30
cd /root/opsuccinct && . $WORK/venv/bin/activate
OUT=$WORK/e2e-proof; BUILD=$WORK/e2e-build; rm -rf $OUT $BUILD
echo "== shrink $(date -u +%T)"
/root/zkop-work/target/release/examples/export_fixture shrink $E/proof.bin $E/program.elf $E/public_values.bin $OUT --derived 2>&1 | tail -2
echo "== verifier $(date -u +%T)"
python3 contracts/ziren-shrink-verifier/compile-machine.py $OUT/machine $OUT/compiled 2>&1 | tail -1 | cut -c1-120
cp $OUT/statement.json $OUT/compiled/
python3 scripts/build-native.py --fixtures $OUT --out $BUILD --solc $SOLC 2>&1 | tail -1 | cut -c1-160
anvil --host 127.0.0.1 --port 18620 --hardfork osaka --enable-tx-gas-limit --gas-limit 60000000 --no-request-size-limit --silent &
APID=$!
trap "kill $APID" EXIT
for i in $(seq 40); do cast chain-id --rpc-url http://127.0.0.1:18620 >/dev/null 2>&1 && break; sleep 0.5; done
echo "== deploy verifier $(date -u +%T)"
python3 contracts/ziren-shrink-verifier/native/measure.py --build $BUILD --fixtures $OUT --rpc http://127.0.0.1:18620 --capped-osaka --skip-checkpoints --out $WORK/e2e-verification.json 2>&1 | grep -E "complete_verification_succeeded|full_verification_transaction_gas" | head -2
ENTRY=$(python3 -c "import json; print(json.load(open('$WORK/e2e-verification.json'))['entry_address'])")
mkdir -p /root/w3/starfish/test/fixtures/e2e && cp $E/block.json /root/w3/starfish/test/fixtures/e2e/ && cp $OUT/raw.bin /root/w3/starfish/test/fixtures/e2e/raw.bin
cd /root/w3/starfish
echo "== deploy chain $(date -u +%T) entry $ENTRY"
STEP=deploy BLOCK_DIR=test/fixtures/e2e DEPLOYER_KEY=$K0 LANDER_KEY=$K1 SHRINK_ENTRY=$ENTRY forge script script/LandBlock.s.sol --tc LandBlock --rpc-url http://127.0.0.1:18620 --broadcast --slow 2>&1 | grep -E "chain 0x|Error|error|revert|ONCHAIN EXECUTION COMPLETE" | head -6
cast rpc --rpc-url http://127.0.0.1:18620 evm_setNextBlockTimestamp $T >/dev/null
echo "== land $(date -u +%T)"
STEP=land BLOCK_DIR=test/fixtures/e2e DEPLOYER_KEY=$K0 LANDER_KEY=$K1 SHRINK_ENTRY=$ENTRY forge script script/LandBlock.s.sol --tc LandBlock --rpc-url http://127.0.0.1:18620 --broadcast --slow --gas-estimate-multiplier 105 2>&1 | grep -E "landed at height|Error|error|revert|ONCHAIN EXECUTION COMPLETE|Gas used" | head -8
python3 -c "
import json; d=json.load(open('broadcast/LandBlock.s.sol/31337/run-latest.json'))
for t, r in zip(d['transactions'], d['receipts']):
    print('land tx', r['transactionHash'], 'status', r['status'], 'gas used', int(r['gasUsed'], 16), 'calldata bytes', (len(t['transaction']['input']) - 2) // 2)
"
echo "state now $(cast call --rpc-url http://127.0.0.1:18620 $LANDER 'state()(bytes32)'), want $(python3 -c "import json; print(json.load(open('test/fixtures/e2e/block.json'))['next'])")"
echo "== done $(date -u +%T)"
