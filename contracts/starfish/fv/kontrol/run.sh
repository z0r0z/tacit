#!/bin/sh
set -eu

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../../../.." && pwd)
STARFISH="$ROOT/contracts/starfish"

if ! command -v kontrol >/dev/null 2>&1; then
  echo "kontrol: unavailable (run with the pinned K runner)" >&2
  [ "${FV_ALLOW_MISSING:-0}" = 1 ] && exit 0
  exit 127
fi

exec kontrol prove --match-test 'check_.*' --test-directory "$STARFISH/test/fv" \
  --include "$STARFISH/fv/halmos/TacitBlocksV2Halmos.t.sol"
