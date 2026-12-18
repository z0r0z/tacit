#!/bin/sh
set -eu

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../../../.." && pwd)
MANIFEST="$ROOT/contracts/starfish/fv/kani/Cargo.toml"

if ! command -v cargo-kani >/dev/null 2>&1 && ! command -v kani >/dev/null 2>&1; then
  echo "Kani: unavailable (install the pinned runner release)" >&2
  [ "${FV_ALLOW_MISSING:-0}" = 1 ] && exit 0
  exit 127
fi

# B5, the decoders' totality: these four harnesses with Kani's default checks (the S1 harnesses of this crate are run by run-b.sh)
exec cargo kani --manifest-path "$MANIFEST" -Z stubbing --exact \
  --harness state_decoder_is_total_for_short_inputs --harness witness_decoders_are_total_for_short_inputs \
  --harness block_decoder_is_total_for_short_inputs --harness state_length_is_fixed
