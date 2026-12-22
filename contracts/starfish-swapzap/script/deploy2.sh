#!/usr/bin/env bash
# Deploys TacitV2SwapZap2 (DAI, TAC, wstETH) through CreateX (CREATE3) at a fixed address that only the deployer below can use.
#
#   script/deploy2.sh          check everything and simulate the call (sends nothing)
#   script/deploy2.sh fork     send it to a local anvil fork as the impersonated deployer (RPC_URL, default http://127.0.0.1:8545)
#   script/deploy2.sh send     send it on mainnet, signed with the key in the macOS keychain item tacit-deployer-key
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
TAC=0xA1313eb9f3A445606D9583bcAc3ebeB56a858279
TAC_POOL=0x0155358241411dB868BA714aE7c83A27087e3D6E
TAC_AMM=0x00000000E36C7EC997CC59DCda9E03673B448119
SALT=0x68575b073de49a94e3e3acf6f3a0d6e3b66267c700000000000001a28342af55
ADDR=0x00000231f50079dB98ACd691211f2C64aCaA42b2
INIT_HASH=0x2b59cb615c92143eb4590690d871d4232db0613d596853144f8b262944ef1750
RUNTIME_HASH=0x990f5979390bdf9127e9a86d0fe2cbb5c877efba9dd8ec2403c27881cdc78008
die() { echo "$*" >&2; exit 1; }
lc() { tr '[:upper:]' '[:lower:]' <<<"$1"; }
same() { [ "$(lc "$2")" = "$(lc "$3")" ] || die "$1: expected $3, got $2"; }

same "chain id" "$(cast chain-id -r "$RPC_URL")" 1
forge build --force >/dev/null
CODE="$(forge inspect src/TacitV2SwapZap2.sol:TacitV2SwapZap2 bytecode)"
ARGS="$(cast abi-encode 'c(address,address,address,address)' "$CHAIN" "$ZROUTER" "$TAC_POOL" "$TAC_AMM")"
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
for pair in "CHAIN $CHAIN" "ZROUTER $ZROUTER" "DAI $DAI" "WSTETH $WSTETH" "TAC $TAC" "TAC_POOL $TAC_POOL" "TAC_AMM $TAC_AMM"; do
  set -- $pair
  same "$1" "$(cast call "$ADDR" "$1()(address)" -r "$RPC_URL")" "$2"
done
same "UNIT" "$(cast call "$ADDR" 'UNIT()(uint256)' -r "$RPC_URL" | awk '{print $1}')" 10000000000
echo "deployed and verified at $ADDR"
