#!/bin/bash
# The hash leg's prover for the v2 leader (PROVER_ZIREN), run on the proving machine:
#
#   prove-ziren-leg.sh <input> <out> <public values>
#
# as the leader's template `prove-ziren-leg.sh {input} {out} {publicValues}` (or through remote-leg.sh from another machine). <input> is
# the block program's input (BlockIn bytes) and <public values> the block's (0x hex). It proves the block compressed in Ziren
# (ziren-block/host's `prove_input`, which refuses a block whose words are not those), shrinks the proof (main's compact shrink,
# zshrink-main.rs), exports it (OPSuccinct's `export_fixture replay`), compiles the exported machine and checks that it is the one the
# deployed verifier was built from (`source_program_hash` in the build's native.json), and writes the leader's answer: <out> holds the
# packet (0x hex) on the first line and the public values the proof commits on the second, and <out>.calls the transactions that settle
# it on the streaming verifier (ziren-calls.py: begin, then each step), which the leader sends itself (ZIREN_LAND=builtin). Nothing is
# written to <out> or <out>.calls unless every step passed.
#
# This is the 2026-12-07 leg, on Ziren main d991994c. The recursion leg V2 launched with is prove-ziren-rec-leg.sh, on the Ziren fork.
#
# From the environment:
#   ZSHRINK          the compact-shrink binary (zshrink-main.rs with zshrink-Cargo.toml, built against Ziren main)
#   EXPORT_FIXTURE   OPSuccinct's export_fixture, built with `--features machine` from the checkout below
#   OPSUCCINCT       the OPSuccinct checkout the verifier was generated with (ziren-main-cargo.diff and ziren-main-port.diff applied)
#   ZIREN_BUILD      the streaming build of the deployed verifier (`build-native.py --two-step`: its native.json names ABI begin-steps-v3)
#   PYTHON           a Python with the generator's requirements (pycryptodome), e.g. OPSuccinct's venv (default python3)
#   ZIREN_PROVE_INPUT  the host's prover (default ../ziren-block/host/target/release/prove_input)
#   ZIREN_VKEY       the pinned program key (programs/pins.json's ziren.program_vkey), checked before anything is proven
#   ZIREN_SHARD_BATCH, ZIREN_SHARD_LOG  optional: the CPU prover's shard batch and log shard size, under a container's memory limit
#   ZIREN_LEG_WORK   where the work directory goes (default $TMPDIR or /tmp); KEEP=1 keeps it
set -euo pipefail
[ $# -eq 3 ] || { echo "usage: prove-ziren-leg.sh <input> <out> <public values>" >&2; exit 2; }
IN=$1 OUT=$2 PV=$3
HERE=$(cd "$(dirname "$0")" && pwd)
STARFISH=$(dirname "$HERE")
: "${ZSHRINK:?the compact-shrink binary}" "${EXPORT_FIXTURE:?OPSuccinct export_fixture}" "${OPSUCCINCT:?the OPSuccinct checkout}" "${ZIREN_BUILD:?the streaming build}"
: "${ZIREN_VKEY:?the pinned program key (programs/pins.json ziren.program_vkey)}"
PYTHON=${PYTHON:-python3}
PROVE=${ZIREN_PROVE_INPUT:-$STARFISH/ziren-block/host/target/release/prove_input}
GEN=$OPSUCCINCT/contracts/ziren-shrink-verifier/native
W=$(mktemp -d "${ZIREN_LEG_WORK:-${TMPDIR:-/tmp}}/ziren-leg.XXXXXX")
[ -n "${KEEP:-}" ] || trap 'rm -rf "$W"' EXIT
rm -f "$OUT" "$OUT.calls"
stage() { echo "ziren leg: $1 ($(date -u +%T))" >&2; }

stage "prove $IN"
args=(prove "$IN" "$W/proof" --expect "$PV" --vkey "$ZIREN_VKEY")
[ -z "${ZIREN_SHARD_BATCH:-}" ] || args+=(--shard-batch "$ZIREN_SHARD_BATCH")
[ -z "${ZIREN_SHARD_LOG:-}" ] || args+=(--shard-log "$ZIREN_SHARD_LOG")
"$PROVE" "${args[@]}"

stage "compact shrink"
"$ZSHRINK" "$W/proof/proof.bin" "$W/proof/program.elf" "$W/proof/public_values.bin" "$W/shrink"

stage "export"
"$EXPORT_FIXTURE" replay "$W/shrink" "$W/fixture" --derived

stage "compile the machine and check it is the verifier's"
(cd "$OPSUCCINCT" && "$PYTHON" contracts/ziren-shrink-verifier/compile-machine.py "$W/fixture/machine" "$W/fixture/compiled")
"$PYTHON" -I - "$GEN" "$ZIREN_BUILD/native.json" "$W/fixture/compiled/program.bin" <<'PY'
import json, sys
sys.path.insert(0, sys.argv[1])
from reference import kh  # the generator's Keccak-256
want = json.load(open(sys.argv[2]))['source_program_hash']
got = '0x' + kh(open(sys.argv[3], 'rb').read()).hex()
if got != want:
    sys.exit(f'the proof is of the machine {got}, but the verifier was built for {want}: another program, or another build')
PY

stage "settlement calls"
"$PYTHON" -I "$HERE/ziren-calls.py" --generator "$GEN" --build "$ZIREN_BUILD" --program "$W/fixture/compiled/program.json" \
    --raw "$W/fixture/raw.bin" --public-values "$W/fixture/public_values.bin" --expect "$PV" > "$W/calls"
"$PYTHON" -I - "$W/fixture/raw.bin" "$W/fixture/public_values.bin" "$W/answer" <<'PY'
import sys
raw = open(sys.argv[1], 'rb').read()
framed = open(sys.argv[2], 'rb').read()
if len(framed) < 8 or int.from_bytes(framed[:8], 'little') != len(framed) - 8:
    sys.exit('public values: not an 8-byte little-endian length and then that many bytes')
open(sys.argv[3], 'w').write('0x' + raw.hex() + '\n0x' + framed[8:].hex() + '\n')
PY
mv "$W/calls" "$OUT.calls"
mv "$W/answer" "$OUT"
stage "done: $(($(wc -l < "$OUT.calls"))) settlement calls"
