#!/bin/bash
# What a landing wrapper (land-both.sh, e2e-v2.sh) asserts after `forge script ... --broadcast`, so a landing that failed cannot end in exit 0:
#   assert-landing.sh BROADCAST_JSON RPC LANDER WANT_STATE
# every transaction of the broadcast has a receipt with status 1 (and there is at least one), and the lander's `state()` is exactly the state
# the block names (`next` in block.json), not printed beside it.
set -euo pipefail
json=${1:?BROADCAST_JSON}; rpc=${2:?RPC}; lander=${3:?LANDER}; want=${4:?WANT_STATE}
python3 -I - "$json" <<'PY'
import json, sys
d = json.load(open(sys.argv[1]))
txs, rcs = d.get("transactions", []), d.get("receipts", [])
if not txs or len(rcs) != len(txs):
    sys.exit(f"landing: {len(txs)} transactions but {len(rcs)} receipts")
for t, r in zip(txs, rcs):
    status = int(str(r["status"]), 16) if str(r["status"]).startswith("0x") else int(r["status"])
    print("land tx", r["transactionHash"], "status", status, "gas used", int(r["gasUsed"], 16), "calldata bytes", (len(t["transaction"]["input"]) - 2) // 2)
    if status != 1:
        sys.exit(f"landing: transaction {r['transactionHash']} failed (status {status})")
PY
got=$(cast call --rpc-url "$rpc" "$lander" 'state()(bytes32)')
[ "$got" = "$want" ] || { echo "landing: state is $got, the block names $want" >&2; exit 1; }
echo "landed: state is the block's next state $got"
