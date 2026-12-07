#!/bin/sh
set -eu

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../../../.." && pwd)
MODEL="$ROOT/contracts/starfish/fv/apalache/TacitBlocksV2Timing.tla"

if ! command -v apalache-mc >/dev/null 2>&1; then
  echo "apalache-mc: unavailable (install the pinned Apalache release)" >&2
  [ "${FV_ALLOW_MISSING:-0}" = 1 ] && exit 0
  exit 127
fi

exec apalache-mc check --init=Init --next=Next --inv=Safety --length="${FV_MODEL_LENGTH:-12}" \
  --const=ForceDelay=2,SkipAfter=2,ExodusAfter=8,MaxForced=2,TimeWindow=2 "$MODEL"
