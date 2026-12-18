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
#
# EXPORT_FIXTURE and OPSUCCINCT are z0r0z/OPSuccinct (branch tune-first-fold) built against the SAME Ziren fork commit as ZK_P2_WRAP and
# ZK_REC_LEG (programs/pins.json ziren_zk.commit), not against Ziren main: the branch's Cargo.toml still names main (d991994c), which has no
# RC_16_38, so its export_fixture does not compile until the six zkm-* dependencies point at the fork (e2e/README.md, "The launch legs").
set -euo pipefail
# rayon's default 2 MiB worker stack overflows in the prover
export RUST_MIN_STACK="${RUST_MIN_STACK:-67108864}"
export RECURSION_SHARD_BATCH_SIZE="${RECURSION_SHARD_BATCH_SIZE:-6}"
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

# A grind (the proof-of-work nonce of a WHIR round) searches the field's own elements, p = 2^31 - 2^24 + 1 of them: at 28 bits of the plain
# Keccak shrink a search finds none with probability (1 - 2^-28)^p, about 0.036 %, and the shrink makes 23 of them, so about one proof in
# 120 has no nonce in some round and the prover stops there ("failed to find a PoW witness"). The wrap's own grinds (27 bits over Poseidon2)
# fail about once in 400,000. Steps 4-5 are plain and take no coins, so the same wrap proves to the same end: the wrap is proven again (it
# draws fresh coins), up to ZK_REC_ATTEMPTS times in all (default 4). Any other failure stops the leg at once.
ATTEMPTS=${ZK_REC_ATTEMPTS:-4}
ERR=$W/steps45.err
steps45() {
  : > "$ERR"
  local SPID
  SPID=$( [ -n "${ZK_REC_SERVE:-}" ] && cat "$ZK_REC_SERVE/serve.pid" 2>/dev/null || true)
  if [ -n "$SPID" ] && kill -0 "$SPID" 2>/dev/null \
     && [ "$(cat "$ZK_REC_SERVE/serve.exe")" = "$(readlink -f "$ZK_REC_LEG")" ]; then
    local J T4
    J=$ZK_REC_SERVE/$(date +%s)-$(basename "$W")
    { printf '%s\n%s\n' "$W/zk" "$W/shrink" > "$J.tmp" && mv "$J.tmp" "$J.job"; } \
      || { echo "could not hand the job to the step-4/5 server" > "$ERR"; return 1; }
    T4=$(date +%s)
    until [ -e "$J.ok" ] || [ -e "$J.err" ]; do
      kill -0 "$SPID" 2>/dev/null || { echo "the step-4/5 server $SPID died" > "$ERR"; return 1; }
      sleep 2
    done
    [ -e "$J.ok" ] || { cat "$J.err" > "$ERR"; rm -f "$J.err"; return 1; }
    rm -f "$J.ok"
    echo "ziren rec leg:   steps 4-5 (server $SPID): $(( $(date +%s) - T4 )) s" >&2
  else
    timed "steps 4-5" "$ZK_REC_LEG" "$W/zk" "$W/shrink" 2>&1 | tee "$ERR" >&2
  fi
}
n=0
while :; do
  n=$((n + 1))
  rm -rf "$W/zk" "$W/shrink"
  stage "zk wrap over Poseidon2 (attempt $n of $ATTEMPTS)"
  timed "zk wrap" "$ZK_P2_WRAP" "$W/proof/proof.bin" "$W/proof/program.elf" "$W/proof/public_values.bin" "$W/zk"
  stage "step 4 (verify the zk wrap) and step 5 (plain Keccak shrink)"
  if steps45; then break; fi
  if [ "$n" -lt "$ATTEMPTS" ] && grep -q -E "PoW witness|server [0-9]+ died" "$ERR"; then
    echo "rec leg: steps 4-5 found no grinding nonce or lost their server (attempt $n): proving the wrap again" >&2
    continue
  fi
  echo "rec leg: steps 4-5: $(cat "$ERR")" >&2
  exit 1
done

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
