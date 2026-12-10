#!/bin/sh
set -eu

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../../../.." && pwd)
STARFISH="$ROOT/contracts/starfish"
SPEC="$STARFISH/fv/certora/TacitBlocksV2.spec"

if ! command -v certoraRun >/dev/null 2>&1; then
  echo "certoraRun: unavailable (run with the pinned Certora runner)" >&2
  [ "${FV_ALLOW_MISSING:-0}" = 1 ] && exit 0
  exit 127
fi

exec certoraRun "$SPEC" --verify "$STARFISH/src/TacitBlocksV2.sol:TacitBlocksV2" \
  --solc "${FV_SOLC:-solc8.39}" --solc_via_ir --optimizations 200 \
  --msg "TacitBlocks v2 freeze C1/C3/C6/C7/C12"
