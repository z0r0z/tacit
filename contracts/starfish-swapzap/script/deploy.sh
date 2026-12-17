#!/usr/bin/env bash
# Deploys TacitV2SwapZap through CreateX (CREATE3) at a fixed address that only the deployer below can use.
#
#   script/deploy.sh          check everything and simulate the call (sends nothing)
#   script/deploy.sh fork     send it to a local anvil fork as the impersonated deployer (RPC_URL, default http://127.0.0.1:8545)
#   script/deploy.sh send     send it on mainnet, signed with the key in the macOS keychain item tacit-deployer-key
set -euo pipefail
set +x
cd "$(dirname "$0")/.."
PATH="$PATH:$HOME/.foundry/bin"
unset ETH_RPC_URL ETH_FROM FOUNDRY_PROFILE
MODE="${1:-check}"
case "$MODE" in
  check|send) RPC_URL="${RPC_URL:-https://ethereum-rpc.publicnode.com}" ;;
  fork) RPC_URL="${RPC_URL:-http://127.0.0.1:8545}" ;;
  *) echo "usage: $0 [check|fork|send]" >&2; exit 2 ;;
esac
CREATEX=0xba5Ed099633D3B313e4D5F7bdc1305d3c28ba5Ed
DEPLOYER=0x68575B073DE49a94e3E3ACf6F3A0d6E3b66267C7
CHAIN=0x000000000000001a8f86d612db457d7c0252a282
ZROUTER=0x000000000000FB114709235f1ccBFfb925F600e4
DAI=0x6B175474E89094C44Da98b954EedeAC495271d0F
WSTETH=0x7f39C581F595B53c5cb19bD0b3f8dA6c935E2Ca0
SALT=0x68575b073de49a94e3e3acf6f3a0d6e3b66267c700957fe1571090942ed5ce6a
ADDR=0x000000A04402Bf4D29ba783Fd385DFA1c7cFD836
INIT_HASH=0xcba05612200c121c245ca740ccca9123cb67d711e876c8e660a1c1b9e46958f8
RUNTIME_HASH=0x5145ac81895400260d7f842f76302fa635d397fb751ade57284ee35606171154
die() { echo "$*" >&2; exit 1; }
lc() { tr '[:upper:]' '[:lower:]' <<<"$1"; }
same() { [ "$(lc "$2")" = "$(lc "$3")" ] || die "$1: expected $3, got $2"; }

same "chain id" "$(cast chain-id -r "$RPC_URL")" 1
forge build --force >/dev/null
CODE="$(forge inspect src/TacitV2SwapZap.sol:TacitV2SwapZap bytecode)"
ARGS="$(cast abi-encode 'c(address,address)' "$CHAIN" "$ZROUTER")"
INIT="$CODE${ARGS#0x}"
same "init code hash" "$(cast keccak "$INIT")" "$INIT_HASH"
# a salt that starts with the sender and then 0x00 is guarded as keccak256(abi.encode(sender, salt))
GUARDED="$(cast keccak "$(cast abi-encode 'g(address,bytes32)' "$DEPLOYER" "$SALT")")"
same "predicted address" "$(cast call "$CREATEX" 'computeCreate3Address(bytes32)(address)' "$GUARDED" -r "$RPC_URL")" "$ADDR"
[ "$(cast code "$ADDR" -r "$RPC_URL")" = "0x" ] || die "there is already code at $ADDR"
DATA="$(cast calldata 'deployCreate3(bytes32,bytes)' "$SALT" "$INIT")"
same "simulated deploy" "$(cast call "$CREATEX" 'deployCreate3(bytes32,bytes)(address)' "$SALT" "$INIT" --from "$DEPLOYER" -r "$RPC_URL")" "$ADDR"
echo "checks passed. deploys $ADDR from $DEPLOYER"

case "$MODE" in
  check) echo "nothing sent. to deploy:  $0 send"; exit 0 ;;
  fork)
    cast rpc anvil_impersonateAccount "$DEPLOYER" -r "$RPC_URL" >/dev/null   # anvil only: any other node refuses this
    cast rpc anvil_setBalance "$DEPLOYER" 0xde0b6b3a7640000 -r "$RPC_URL" >/dev/null
    cast send "$CREATEX" "$DATA" -r "$RPC_URL" --unlocked --from "$DEPLOYER" ;;
  send)
    KEY="$(security find-generic-password -s tacit-deployer-key -w)" || die "no keychain item tacit-deployer-key"
    [[ "$KEY" == 0x* ]] || KEY="0x$KEY"
    same "keychain key's address" "$(cast wallet address --private-key "$KEY")" "$DEPLOYER"
    cast send "$CREATEX" "$DATA" -r "$RPC_URL" --private-key "$KEY"
    unset KEY ;;
esac

code="$(cast code "$ADDR" -r "$RPC_URL")"
[ "$code" != "0x" ] || die "no code at $ADDR after the transaction"
same "runtime codehash" "$(cast keccak "$code")" "$RUNTIME_HASH"
for pair in "CHAIN $CHAIN" "ZROUTER $ZROUTER" "DAI $DAI" "WSTETH $WSTETH"; do
  set -- $pair
  same "$1" "$(cast call "$ADDR" "$1()(address)" -r "$RPC_URL")" "$2"
done
same "UNIT" "$(cast call "$ADDR" 'UNIT()(uint256)' -r "$RPC_URL" | awk '{print $1}')" 10000000000
echo "deployed and verified at $ADDR"
