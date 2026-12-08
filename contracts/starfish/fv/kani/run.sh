#!/bin/sh
set -eu

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../../../.." && pwd)
MANIFEST="$ROOT/contracts/starfish/fv/kani/Cargo.toml"

if ! command -v cargo-kani >/dev/null 2>&1 && ! command -v kani >/dev/null 2>&1; then
  echo "Kani: unavailable (install the pinned runner release)" >&2
  [ "${FV_ALLOW_MISSING:-0}" = 1 ] && exit 0
  exit 127
fi

exec cargo kani --manifest-path "$MANIFEST" --tests
