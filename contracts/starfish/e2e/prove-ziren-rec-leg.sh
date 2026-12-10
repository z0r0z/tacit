#!/bin/bash
# The hash leg's prover, "zk inside, plain outside":
#
#   prove-ziren-rec-leg.sh <input> <out> <public values>
#
# as prove-ziren-leg.sh, with the same answer format and the same streaming verifier ABI, but the plain Keccak shrink the chain checks
# is of a recursion program that verifies a ZERO-KNOWLEDGE wrap of the block, never the block's compress proof itself:
#   1-2 core + compress (ziren-block/host prove_input; or ZIREN_COMPRESSED, a saved proof dir)
#   3   zk wrap over Poseidon2-KoalaBear (ZK_P2_WRAP: the fork's zk_p2_wrap example)
#   4-5 the step-4 program verifying that zk proof, then the plain compact Keccak shrink over it (ZK_REC_LEG: zk_rec_leg example)
#   6   OPSuccinct export, machine compile, and the check that it is the deployed verifier's machine
#   7   the settlement calls (ziren-calls.py)
# Nothing is written to <out> or <out>.calls unless every step passed.
#
# From the environment: ZK_P2_WRAP, ZK_REC_LEG, EXPORT_FIXTURE, OPSUCCINCT, ZIREN_BUILD, ZIREN_VKEY, PYTHON, ZIREN_PROVE_INPUT,
# ZIREN_COMPRESSED, ZIREN_LEG_WORK, KEEP (see prove-ziren-leg.sh and prove-ziren-zk-leg.sh), and ZK_REC_SERVE: the spool of a
# running `$ZK_REC_LEG --serve <spool>`, which keeps the step-4/5 proving keys across blocks (each costs about a minute to set up);
# steps 4-5 run there when that server is alive and is $ZK_REC_LEG, and in a fresh process otherwise.
set -euo pipefail
[ $# -eq 3 ] || { echo "usage: prove-ziren-rec-leg.sh <input> <out> <public values>" >&2; exit 2; }
IN=$1 OUT=$2 PV=$3
[[ $PV =~ ^0x([0-9a-fA-F]{2})+$ ]] || { echo "rec leg: the public values are not 0x hex" >&2; exit 2; }
HERE=$(cd "$(dirname "$0")" && pwd)
STARFISH=$(dirname "$HERE")
PYTHON=${PYTHON:-python3}
: "${ZK_P2_WRAP:?the zk Poseidon2 wrap (the fork's zk_p2_wrap example)}" "${ZK_REC_LEG:?the step-4/5 prover (the fork's zk_rec_leg example)}"
: "${EXPORT_FIXTURE:?OPSuccinct export_fixture}" "${OPSUCCINCT:?the OPSuccinct checkout}" "${ZIREN_BUILD:?the streaming build}"
: "${ZIREN_VKEY:?the pinned program key (programs/pins.json ziren.program_vkey)}"
[ "$("$ZK_REC_LEG" --build-info)" = "zk-test-hooks off" ] || { echo "rec leg: the step-4/5 prover was built with zk-test-hooks" >&2; exit 2; }
[ "$("$ZK_P2_WRAP" --build-info)" = "zk-test-hooks off" ] || { echo "rec leg: the zk wrap prover was built with zk-test-hooks" >&2; exit 2; }
PROVE=${ZIREN_PROVE_INPUT:-$STARFISH/ziren-block/host/target/release/prove_input}
GEN=$OPSUCCINCT/contracts/ziren-shrink-verifier/native
W=$(mktemp -d "${ZIREN_LEG_WORK:-${TMPDIR:-/tmp}}/ziren-rec-leg.XXXXXX")
[ -n "${KEEP:-}" ] || trap 'rm -rf "$W"' EXIT
rm -f "$OUT" "$OUT.calls"
T0=$(date +%s)
stage() { echo "ziren rec leg: $1 ($(date -u +%T), +$(( $(date +%s) - T0 )) s)" >&2; }
timed() { /usr/bin/time -f "ziren rec leg:   $1: %e s, peak %M KiB" "${@:2}"; }

if [ -n "${ZIREN_COMPRESSED:-}" ]; then
  stage "compressed proof from $ZIREN_COMPRESSED"
  cp -r "$ZIREN_COMPRESSED" "$W/proof"
else
  stage "prove $IN (core + compress)"
  timed "core + compress" "$PROVE" prove "$IN" "$W/proof" --expect "$PV" --vkey "$ZIREN_VKEY"
fi
[ "0x$(od -An -v -tx1 "$W/proof/public_values.bin" | tr -d ' \n')" = "$(echo "$PV" | tr A-F a-f)" ] \
  || { echo "rec leg: the compressed proof committed other public values than the block" >&2; exit 1; }

stage "zk wrap over Poseidon2"
timed "zk wrap" "$ZK_P2_WRAP" "$W/proof/proof.bin" "$W/proof/program.elf" "$W/proof/public_values.bin" "$W/zk"

stage "step 4 (verify the zk wrap) and step 5 (plain Keccak shrink)"
SPID=$( [ -n "${ZK_REC_SERVE:-}" ] && cat "$ZK_REC_SERVE/serve.pid" 2>/dev/null || true)
if [ -n "$SPID" ] && kill -0 "$SPID" 2>/dev/null \
   && [ "$(cat "$ZK_REC_SERVE/serve.exe")" = "$(readlink -f "$ZK_REC_LEG")" ]; then
  J=$ZK_REC_SERVE/$(date +%s)-$(basename "$W")
  printf '%s\n%s\n' "$W/zk" "$W/shrink" > "$J.tmp" && mv "$J.tmp" "$J.job"
  T4=$(date +%s)
  until [ -e "$J.ok" ] || [ -e "$J.err" ]; do
    kill -0 "$SPID" 2>/dev/null || { echo "rec leg: the step-4/5 server $SPID died" >&2; exit 1; }
    sleep 2
  done
  [ -e "$J.ok" ] || { echo "rec leg: steps 4-5: $(cat "$J.err")" >&2; rm -f "$J.err"; exit 1; }
  rm -f "$J.ok"
  echo "ziren rec leg:   steps 4-5 (server $SPID): $(( $(date +%s) - T4 )) s" >&2
else
  timed "steps 4-5" "$ZK_REC_LEG" "$W/zk" "$W/shrink"
fi

stage "export"
timed "export" "$EXPORT_FIXTURE" replay "$W/shrink" "$W/fixture" --derived

stage "compile the machine and check it is the verifier's"
(cd "$OPSUCCINCT" && "$PYTHON" contracts/ziren-shrink-verifier/compile-machine.py "$W/fixture/machine" "$W/fixture/compiled")
"$PYTHON" -I - "$GEN" "$ZIREN_BUILD/native.json" "$W/fixture/compiled/program.bin" <<'PY'
import json, sys
sys.path.insert(0, sys.argv[1])
from reference import kh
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
stage "done: zk wrap $(wc -c < "$W/zk/zk_p2_wrap.bin") B, step 4 $(wc -c < "$W/shrink/step4.bin") B, shrink $(wc -c < "$W/shrink/shrink.bin") B, raw packet $(wc -c < "$W/fixture/raw.bin") B, $(wc -l < "$OUT.calls") settlement calls"
