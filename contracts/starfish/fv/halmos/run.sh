#!/bin/sh
# Halmos over an etched fixture (no constructor in setUp). Regenerate the fixture after any change to src/TacitBlocksV2.sol:
#   python3 fv/halmos/gen_fixture.py
# Halmos builds the whole Foundry project itself; run it in a copy without test/ExodusAudit.t.sol.
set -eu
STARFISH=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd)
if ! command -v halmos >/dev/null 2>&1; then
  echo "halmos: unavailable (pinned: 0.3.3)" >&2
  [ "${FV_ALLOW_MISSING:-0}" = 1 ] && exit 0
  exit 127
fi
exec halmos --root "$STARFISH" --contract TacitBlocksV2HalmosC --loop 4 --solver-timeout-assertion 0 "$@"
