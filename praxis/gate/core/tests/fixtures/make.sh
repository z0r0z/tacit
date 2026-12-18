#!/bin/bash
# Makes burn.json: a real eth_getProof of `redeemKeyOf[seed]` (slot 7) from anvil, holding the test redeemer's key
# (`cargo test --test burn the_test_key -- --nocapture` prints it), with the block's state root.
set -euo pipefail
cd "$(dirname "$0")"
PORT=8547
RPC=http://127.0.0.1:$PORT
anvil --port $PORT --silent & A=$!
trap 'kill $A' EXIT
until cast chain-id --rpc-url $RPC >/dev/null 2>&1; do sleep 0.2; done
POOL=0x5991A2dF15A8F6A256D3Ec51E99254Cd3fb576A9
SEED=$(cast keccak "seed rust")
KEY=0x5560d779699793a271c114db0e356f47c25d778e3d3fd6587814c4c9340c98d3
SLOT=$(cast keccak $(cast abi-encode "f(bytes32,uint256)" $SEED 7))
cast rpc --rpc-url $RPC anvil_setCode $POOL 0x00 >/dev/null
cast rpc --rpc-url $RPC anvil_setStorageAt $POOL $SLOT $KEY >/dev/null
# another slot, so the storage trie has more than one leaf
cast rpc --rpc-url $RPC anvil_setStorageAt $POOL $(cast keccak other) $(cast to-uint256 1) >/dev/null
cast rpc --rpc-url $RPC evm_mine >/dev/null
ROOT=$(cast block latest --field stateRoot --rpc-url $RPC)
PROOF=$(cast proof $POOL $SLOT --rpc-url $RPC --block latest)
CHAIN=$(cast chain-id --rpc-url $RPC)
python3 - "$ROOT" "$CHAIN" "$POOL" "$SEED" "$PROOF" > burn.json <<'PY'
import json, sys
root, chain, pool, seed, proof = sys.argv[1:]
print(json.dumps({"stateRoot": root, "chainId": int(chain), "pool": pool, "seed": seed, "proof": json.loads(proof)}, indent=1))
PY
echo "made burn.json: root $ROOT slot $SLOT"
