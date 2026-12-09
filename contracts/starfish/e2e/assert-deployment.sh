#!/bin/bash
# What a landing wrapper asserts about the chain it just deployed, before it lands: both legs are in the verifier set (VERIFIER_COUNT == 2, the
# Ziren hash leg first) and each leg pins the program `programs/pins.json` names, so a landing that says "both legs" cannot be a run of other programs:
#   assert-deployment.sh RPC CHAIN [PINS_JSON]
# ZirenBlockVerifier.SHRINK_CODEHASH must be pins.ziren.entry_codehash and SP1BlockVerifier.PROGRAM_VKEY pins.sp1.vkey. A rehearsal over a probe block
# built from other programs names that with ALLOW_UNPINNED=1 (printed loudly, never silent).
set -euo pipefail
rpc=${1:?RPC}; chain=${2:?CHAIN}; here=$(cd "$(dirname "$0")" && pwd); pins=${3:-$here/../programs/pins.json}
count=$(cast call --rpc-url "$rpc" "$chain" 'VERIFIER_COUNT()(uint256)' | awk '{print $1}')
[ "$count" = 2 ] || { echo "deployment: VERIFIER_COUNT is $count, not 2: a landing would run fewer legs than both" >&2; exit 1; }
ziren=$(cast call --rpc-url "$rpc" "$chain" 'verifierAt(uint256)(address)' 0)
sp1=$(cast call --rpc-url "$rpc" "$chain" 'verifierAt(uint256)(address)' 1)
got_entry=$(cast call --rpc-url "$rpc" "$ziren" 'SHRINK_CODEHASH()(bytes32)')
got_vkey=$(cast call --rpc-url "$rpc" "$sp1" 'PROGRAM_VKEY()(bytes32)')
want_entry=$(python3 -I -c 'import json,sys; print(json.load(open(sys.argv[1]))["ziren"]["entry_codehash"])' "$pins")
want_vkey=$(python3 -I -c 'import json,sys; print(json.load(open(sys.argv[1]))["sp1"]["vkey"])' "$pins")
lc() { echo "$1" | tr 'A-F' 'a-f'; }
bad=
[ "$(lc "$got_entry")" = "$(lc "$want_entry")" ] || bad="$bad SHRINK_CODEHASH $got_entry != pins.ziren.entry_codehash $want_entry;"
[ "$(lc "$got_vkey")" = "$(lc "$want_vkey")" ] || bad="$bad PROGRAM_VKEY $got_vkey != pins.sp1.vkey $want_vkey;"
if [ -n "$bad" ]; then
  if [ "${ALLOW_UNPINNED:-}" = 1 ]; then echo "WARNING (ALLOW_UNPINNED=1): this deployment is NOT the pinned programs:$bad" >&2
  else echo "deployment: not the pinned programs:$bad (a rehearsal over other programs sets ALLOW_UNPINNED=1)" >&2; exit 1; fi
else echo "deployment: two legs, the pinned Ziren entry and the pinned SP1 program key"; fi
