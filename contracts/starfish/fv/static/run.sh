#!/bin/sh
set -eu

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../../../.." && pwd)
STARFISH="$ROOT/contracts/starfish"
FAILED=0

if command -v solc >/dev/null 2>&1; then
  solc --version
  solc --via-ir --optimize --model-checker-engine chc \
    --base-path "$STARFISH" --include-path "$ROOT/contracts/lib/solady/src" \
    "$STARFISH/src/TacitBlocksV2.sol" || FAILED=1
else
  echo "solc: unavailable; SMTChecker step not run" >&2
  FAILED=1
fi

if command -v slither >/dev/null 2>&1; then
  slither "$STARFISH/src/TacitBlocksV2.sol" \
    --solc-remaps "solady/=$ROOT/contracts/lib/solady/src/" || FAILED=1
else
  echo "slither: unavailable" >&2
  FAILED=1
fi

if command -v aderyn >/dev/null 2>&1; then
  aderyn --root "$STARFISH" || FAILED=1
else
  echo "aderyn: unavailable" >&2
  FAILED=1
fi

[ "$FAILED" -eq 0 ] || { [ "${FV_ALLOW_MISSING:-0}" = 1 ] && exit 0; exit 127; }
