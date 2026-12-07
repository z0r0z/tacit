#!/bin/sh
set -eu

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../../../.." && pwd)
MANIFEST="$ROOT/contracts/starfish/fv/fuzz/Cargo.toml"

if ! command -v cargo-fuzz >/dev/null 2>&1; then
  echo "cargo-fuzz: unavailable (install the pinned runner release)" >&2
  [ "${FV_ALLOW_MISSING:-0}" = 1 ] && exit 0
  exit 127
fi

CORPUS="${FV_CORPUS:-$ROOT/contracts/starfish/fv/fuzz/corpus/decode}"
mkdir -p "$CORPUS"
cd "$(dirname -- "$MANIFEST")"
exec cargo fuzz run --fuzz-dir . decode "$CORPUS" -- -max_total_time="${FV_FUZZ_SECONDS:-60}"
