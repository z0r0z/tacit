#!/usr/bin/env bash
# Deploys TacitV2SwapZap through CreateX (CREATE2), at an address fixed by the salt and the init code alone.
#
#   script/deploy.sh                 print the init code hash, the predicted address and the send command (sends nothing)
#   script/deploy.sh send <signer>   send it; <signer> is cast's own signer flags, e.g. --ledger or --account deployer
#
# RPC_URL overrides the endpoint. SALT overrides the salt: its first 20 bytes must be neither zero nor the sending account,
# so CreateX takes its permissionless path (guarded salt = keccak256(abi.encode(salt))).
set -euo pipefail
cd "$(dirname "$0")/.."
PATH="$PATH:$HOME/.foundry/bin"
RPC_URL="${RPC_URL:-https://ethereum-rpc.publicnode.com}"
CREATEX=0xba5Ed099633D3B313e4D5F7bdc1305d3c28ba5Ed
CHAIN=0x000000000000001a8f86d612db457d7c0252a282
ZROUTER=0x000000000000FB114709235f1ccBFfb925F600e4
SALT="${SALT:-$(cast keccak "tacit.starfish.swapzap.v1")}"

forge build --force >/dev/null
CODE="$(forge inspect src/TacitV2SwapZap.sol:TacitV2SwapZap bytecode)"
ARGS="$(cast abi-encode 'c(address,address)' "$CHAIN" "$ZROUTER")"
INIT="$CODE${ARGS#0x}"
GUARDED="$(cast keccak "$SALT")"
ADDR="$(cast create2 --deployer "$CREATEX" --salt "$GUARDED" --init-code "$INIT" | grep -oE '0x[0-9a-fA-F]{40}' | tail -1)"
DATA="$(cast calldata 'deployCreate2(bytes32,bytes)' "$SALT" "$INIT")"

echo "salt            $SALT"
echo "init code hash  $(cast keccak "$INIT")"
echo "predicted       $ADDR"
echo "to              $CREATEX"
if [ "${1:-}" != "send" ]; then
  echo "calldata        $DATA"
  echo "nothing sent. to deploy:  $0 send --ledger"
  exit 0
fi
shift
[ "$(cast code "$ADDR" -r "$RPC_URL")" = "0x" ] || { echo "there is already code at $ADDR" >&2; exit 1; }
cast send "$CREATEX" "$DATA" -r "$RPC_URL" "$@"
[ "$(cast code "$ADDR" -r "$RPC_URL")" != "0x" ] || { echo "no code at $ADDR after the transaction" >&2; exit 1; }
for f in CHAIN ZROUTER DAI WSTETH; do echo "$f $(cast call "$ADDR" "$f()(address)" -r "$RPC_URL")"; done
echo "deployed at $ADDR"
