#!/usr/bin/env bash
# Pool v2 on a real node: start anvil --hardfork prague, deploy hasher, DEV verifier, mock txBTC, pool, router and venue
# with anvil's dev account 0 (so they land on the fixture's addresses), run the real-proof scenario as transactions
# (contracts/poolv2/script/PoolV2Scenario.s.sol) and print each receipt's gasUsed: cold storage, the 21,000 base and
# calldata included.
#   tools/pool-v2/anvil-pool-check.sh
set -euo pipefail
cd "$(dirname "$0")/../../contracts/poolv2"
PATH="$HOME/.foundry/bin:$PATH"
PORT="${PORT:-18546}"
RPC="http://127.0.0.1:$PORT"
KEY=0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80 # anvil's well-known dev account 0

anvil --hardfork prague --port "$PORT" --silent &
ANVIL=$!
trap 'kill $ANVIL 2>/dev/null' EXIT
for _ in $(seq 1 50); do cast chain-id --rpc-url "$RPC" >/dev/null 2>&1 && break; sleep 0.2; done

forge script script/PoolV2Scenario.s.sol --rpc-url "$RPC" --private-key "$KEY" --broadcast --slow >/dev/null
node -e '
const run = require(process.argv[1]);
const names = ["deploy Poseidon2Hasher", "deploy TransactVerifierDEV", "deploy MockToken", "deploy ShieldedPoolV2",
  "deploy SwapShieldRouter", "deploy MockVenue", "venue.setRate", "txbtc.mint", "txbtc.approve",
  "shield ETH (first insert)", "shield ETH", "shield txBTC (token pull)",
  "transact T1: 1 in, 2 out + 2 memos, exit + fee (ETH)", "router T2: transact + swap + shield (ETH -> txBTC)",
  "transact T3: 2 in, no outputs, exit + fee (txBTC)", "transact T4: 2 in, 1 out + memo, no exit"];
run.receipts.forEach((r, i) => {
  if (r.status !== "0x1") throw new Error(`${names[i]}: failed`);
  console.log(`${String(BigInt(r.gasUsed)).padStart(9)}  ${names[i] ?? i}`);
});
' "$PWD/broadcast/PoolV2Scenario.s.sol/31337/run-latest.json"
