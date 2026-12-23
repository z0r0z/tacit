#!/bin/sh
# Halmos over an etched fixture (no constructor in setUp) for TacitBlocksV2HalmosC, and over the test base (its setUp runs the constructor,
# which needs the patch below) for TacitBlocksV2Halmos. Regenerate the fixture after any change to src/TacitBlocksV2.sol:
#   python3 fv/halmos/gen_fixture.py
# Halmos builds the whole Foundry project itself (FOUNDRY_DYNAMIC_TEST_LINKING=false: it reads plain artifacts).
# Halmos 0.3.3 declares the SHA-256 precompile's function over `arg_size` bits, not 8 x `arg_size` (the size is in bytes), so a path
# that hashes with it (the chain's own digests in `land`, `freeze`, `force`) stops at "Sort mismatch ... f_sha256_N". The checks that
# take such a path need the one-line patch of this folder applied to the installed package:
#   patch -p1 -d "$(python3 -c 'import halmos, os; print(os.path.dirname(os.path.dirname(halmos.__file__)))')" < fv/halmos/halmos-0.3.3-sha256.patch
set -eu
STARFISH=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd)
if ! command -v halmos >/dev/null 2>&1; then
  echo "halmos: unavailable (pinned: 0.3.3)" >&2
  [ "${FV_ALLOW_MISSING:-0}" = 1 ] && exit 0
  exit 127
fi
exec env FOUNDRY_DYNAMIC_TEST_LINKING=false halmos --root "$STARFISH" --match-contract '^TacitBlocksV2Halmos(C)?$' --loop 4 --solver-timeout-assertion 0 "$@"
