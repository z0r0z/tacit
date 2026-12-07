#!/bin/sh
set -eu

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../../../.." && pwd)
STARFISH="$ROOT/contracts/starfish"

if ! command -v halmos >/dev/null 2>&1; then
  echo "halmos: unavailable (install the pinned runner release)" >&2
  [ "${FV_ALLOW_MISSING:-0}" = 1 ] && exit 0
  exit 127
fi

exec halmos --root "$STARFISH" --match-contract TacitBlocksV2Halmos --match-test 'check_.*'
