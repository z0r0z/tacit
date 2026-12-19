#!/usr/bin/env bash
# The EIP-2537 verifier on a real node: start anvil --hardfork prague, deploy the DEV pub8 verifier, and call it with
# a valid proof, a flipped bit, an x + R alias, an off-subgroup A and a 511-byte proof. Prints each answer and the
# gas a transaction calling verifyProof with the valid proof used (receipt gasUsed, so it includes the 21,000 base and
# the calldata). eth_estimateGas is no use here: with too little gas the precompile calls fail and verifyProof returns
# false instead of reverting, so the estimate comes out far too low.
#   tools/pool-v2/anvil-verifier-check.sh
set -euo pipefail
cd "$(dirname "$0")/../../contracts/poolv2"
PATH="$HOME/.foundry/bin:$PATH"
PORT="${PORT:-18545}"
RPC="http://127.0.0.1:$PORT"
KEY=0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80 # anvil's well-known dev account 0

anvil --hardfork prague --port "$PORT" --silent &
ANVIL=$!
trap 'kill $ANVIL 2>/dev/null' EXIT
for _ in $(seq 1 50); do cast chain-id --rpc-url "$RPC" >/dev/null 2>&1 && break; sleep 0.2; done

ADDR=$(forge create test/Pub8VerifierBLS.sol:Pub8VerifierBLS --rpc-url "$RPC" --private-key "$KEY" --broadcast 2>/dev/null | awk '/Deployed to:/ {print $3}')
echo "verifier at $ADDR"

FX=test/fixtures/pub8.json
PROOF=$(node -e "console.log(require('./$FX').proofs[0].proof)")
PUB=$(node -e "console.log('[' + require('./$FX').proofs[0].pub.map(BigInt).join(',') + ']')")
SIG='verifyProof(bytes,uint256[8])(bool)'

call() { cast call "$ADDR" "$SIG" "$1" "$2" --rpc-url "$RPC"; }
echo "valid:          $(call "$PROOF" "$PUB")"
FLIP=$(node -e "const p='$PROOF'; const i=2+2*200; const b=(parseInt(p.slice(i,i+2),16)^1).toString(16).padStart(2,'0'); console.log(p.slice(0,i)+b+p.slice(i+2))")
echo "flipped bit:    $(call "$FLIP" "$PUB")"
ALIAS=$(node -e "
const R=0x73eda753299d7d483339d80809a1d80553bda402fffe5bfeffffffff00000001n;
const p=require('./$FX').proofs[0].pub.map(BigInt);
const k=p.findIndex(x=>x+R<(1n<<256n)); p[k]+=R; console.log('['+p.join(',')+']')")
echo "x + R alias:    $(call "$PROOF" "$ALIAS")"
OFF=$(node -e "const f=require('./$FX'); console.log('0x'+f.offSubgroupG1.slice(2)+f.proofs[0].proof.slice(2+256))")
echo "off-subgroup A: $(call "$OFF" "$PUB")"
echo "511-byte proof: $(call "${PROOF:0:1024}" "$PUB")"
DATA=$(cast calldata "verifyProof(bytes,uint256[8])" "$PROOF" "$PUB")
echo "gas used (valid, whole tx): $(cast send "$ADDR" "$DATA" --rpc-url "$RPC" --private-key "$KEY" --gas-limit 1000000 --json | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(BigInt(JSON.parse(s).gasUsed).toString()))")"
