#!/bin/bash
# The block from e2e-probe landed with BOTH real proofs on a fresh local Osaka node: the generated Ziren verifier (e2e-build) and
# SP1's v6.1.0 Groth16 verifier, the SP1 proof from sp1-groth16.sh.
# Both legs or it fails: a missing sp1-proof.bin is an error, not a one-leg landing that ends "done". A deliberate single-leg run sets
# SINGLE_LEG=ziren (the SP1 leg then holds a stand-in verifier, the run prints it, and its last line says so). The box's paths are W3 (default
# /root/w3), WORK, OPSUCCINCT.
set -euo pipefail
. $HOME/.cargo/env
export PATH=$HOME/.foundry/bin:$PATH
W3=${W3:-/root/w3}
E=$W3/e2e-probe
K0=0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80
K1=0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d
LANDER=$(cast compute-address $(cast wallet address --private-key $K1) --nonce 0 | grep -o '0x[0-9a-fA-F]\{40\}')
T=$(python3 -c "import json; print(json.load(open('$E/block.json'))['time'])")
export WORK=${WORK:-/root/zkop-work} PYTHONDONTWRITEBYTECODE=1
here=$(cd "$(dirname "$0")" && pwd)
RUN=$(mktemp -d)   # this run's own logs: nothing is read from an earlier run
rm -f $WORK/both-verification.json
cd ${OPSUCCINCT:-/root/opsuccinct} && . $WORK/venv/bin/activate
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
if [ "${SINGLE_LEG:-}" = ziren ]; then
  echo "SINGLE LEG (SINGLE_LEG=ziren): the SP1 leg is a stand-in: this is NOT a both-legs landing" >&2
else
  [ -f $E/sp1-proof.bin ] || { echo "land-both: $E/sp1-proof.bin is missing: both legs need both proofs (SINGLE_LEG=ziren runs the hash leg alone, on purpose)" >&2; exit 1; }
  [ -f $E/sp1-vkey.txt ] || { echo "land-both: $E/sp1-vkey.txt is missing" >&2; exit 1; }
  cp $E/sp1-proof.bin $W3/starfish/test/fixtures/e2e/; VKEY=$(cat $E/sp1-vkey.txt)
fi
cd $W3/starfish
rm -rf broadcast/LandBlock.s.sol
echo "== deploy chain $(date -u +%T) sp1 key $VKEY"
STEP=deploy BLOCK_DIR=test/fixtures/e2e DEPLOYER_KEY=$K0 LANDER_KEY=$K1 SHRINK_ENTRY=$ENTRY env ${VKEY:+SP1_VKEY=$VKEY} forge script script/LandBlock.s.sol --tc LandBlock --rpc-url http://127.0.0.1:18630 --broadcast --slow > $RUN/deploy.log 2>&1
grep -E 'chain 0x' $RUN/deploy.log
CHAIN=$(grep -oE 'chain 0x[0-9a-fA-F]{40}' $RUN/deploy.log | tail -1 | cut -d' ' -f2)
[ -n "$CHAIN" ] || { echo "land-both: the deployment printed no chain address" >&2; exit 1; }
if [ "${SINGLE_LEG:-}" = ziren ]; then ALLOW_UNPINNED=1 "$here/assert-deployment.sh" http://127.0.0.1:18630 $CHAIN; else "$here/assert-deployment.sh" http://127.0.0.1:18630 $CHAIN; fi
echo "== land $(date -u +%T)"
STEP=land BLOCK_DIR=test/fixtures/e2e DEPLOYER_KEY=$K0 LANDER_KEY=$K1 SHRINK_ENTRY=$ENTRY env ${VKEY:+SP1_VKEY=$VKEY} forge script script/LandBlock.s.sol --tc LandBlock --rpc-url http://127.0.0.1:18630 --broadcast --slow --gas-estimate-multiplier 105 > $RUN/land.log 2>&1
grep -E 'landed at height' $RUN/land.log
"$here/assert-landing.sh" broadcast/LandBlock.s.sol/31337/run-latest.json http://127.0.0.1:18630 $LANDER "$(python3 -I -c "import json; print(json.load(open('test/fixtures/e2e/block.json'))['next'])")"
if [ "${SINGLE_LEG:-}" = ziren ]; then echo "== done, SINGLE LEG (hash leg only; SP1 leg a stand-in) $(date -u +%T)"; else echo "== done, both legs $(date -u +%T)"; fi
