#!/bin/sh
set -eu

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../../../.." && pwd)
MODEL="$ROOT/contracts/starfish/fv/apalache/TacitBlocksV2Timing.tla"

if ! command -v apalache-mc >/dev/null 2>&1; then
  echo "apalache-mc: unavailable (install the pinned Apalache release)" >&2
  [ "${FV_ALLOW_MISSING:-0}" = 1 ] && exit 0
  exit 127
fi

# Constants come from CInit in the model (Apalache has no --const flag).
exec apalache-mc check --cinit=CInit --init=Init --next=Next --inv=Safety --length="${FV_MODEL_LENGTH:-12}" "$MODEL"
