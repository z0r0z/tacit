#!/bin/sh
set -eu

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../../../.." && pwd)

if ! command -v node >/dev/null 2>&1; then
  echo "node: unavailable" >&2
  [ "${FV_ALLOW_MISSING:-0}" = 1 ] && exit 0
  exit 127
fi

TEST="$ROOT/tests/starfish-leader-anvil.mjs"
if [ ! -f "$TEST" ]; then
  echo "differential fixture not present: $TEST" >&2
  exit 2
fi

echo "Differential target: leader landRefusal versus TacitBlocksV2.land"
echo "Run with ANVIL/RPC configuration supplied by the caller: $TEST"
if [ "${FV_RUN_DIFFERENTIAL:-0}" != 1 ]; then
  echo "Set FV_RUN_DIFFERENTIAL=1 to execute the local-anvil differential suite."
  exit 0
fi
exec node "$TEST"
