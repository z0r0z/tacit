#!/bin/bash
# The hash leg's zero-knowledge prover for the v2 leader (PROVER_ZIREN), run on the proving machine; the zk counterpart of
# prove-ziren-leg.sh, with the same arguments and the same answer:
#
#   prove-ziren-zk-leg.sh <input> <out> <public values>
#
# It proves the block compressed in Ziren (ziren-block/host's `prove_input`, which refuses a block whose words are not <public values>
# and a program whose key is not ZIREN_VKEY), shrinks the proof with our fork's zero-knowledge compact shrink (zk/zkshrink-leg.rs,
# built by zk/build-zk-fork.sh at the commit programs/pins.json `ziren_zk` names), which refuses a shrink key other than the pinned id
# and then strictly decodes and natively verifies the bytes it wrote against SHA-256 of the block's public values; decodes them once
# more with the reference decoder the on-chain one follows and encodes the on-chain packet and its calls (ziren-zk-calls.py, with
# ZK_PACKET_ENCODER as the encoder when set). <out> holds the packet (0x hex) on the first line and the committed public values on the
# second, <out>.calls the transactions that settle it, which the leader sends itself (ZIREN_LAND=builtin). Nothing is written to <out>
# or <out>.calls unless every step passed.
#
# From the environment:
#   ZK_SHRINK        the fork's `zkshrink_leg` example (zk/build-zk-fork.sh prints its path)
#   ZIREN_ZK_KEY_ID  the pinned zk shrink key id (default: programs/pins.json's ziren_zk.shrink_key_id)
#   ZIREN_VKEY       the pinned program key (default: programs/pins.json's ziren.program_vkey), checked before anything is proven
#   ZK_PACKET_ENCODER  optional: another on-chain packet encoder (a command or a Python module, see ziren-zk-calls.py); unset, the
#                    generator's zk/zk-packet-encoder
#   PYTHON           default python3
#   ZIREN_PROVE_INPUT  the host's prover (default ../ziren-block/host/target/release/prove_input)
#   ZIREN_SHARD_BATCH, ZIREN_SHARD_LOG  optional: the CPU prover's shard batch and log shard size
#   ZIREN_COMPRESSED  optional: a directory holding an earlier `prove_input prove` of this very input (proof.bin, program.elf,
#                     public_values.bin) to shrink instead of proving again; its public values must still be <public values>
#   ZIREN_LEG_WORK   where the work directory goes (default $TMPDIR or /tmp); KEEP=1 keeps it
set -euo pipefail
[ $# -eq 3 ] || { echo "usage: prove-ziren-zk-leg.sh <input> <out> <public values>" >&2; exit 2; }
IN=$1 OUT=$2 PV=$3
[[ $PV =~ ^0x([0-9a-fA-F]{2})+$ ]] || { echo "zk leg: the public values are not 0x hex" >&2; exit 2; }
HERE=$(cd "$(dirname "$0")" && pwd)
STARFISH=$(dirname "$HERE")
PYTHON=${PYTHON:-python3}
pin() { "$PYTHON" -I -c 'import json,sys; v=json.load(open(sys.argv[1])); [v:=(v.get(k) or {}) for k in sys.argv[2:]]; print(v or "")' "$STARFISH/programs/pins.json" "$@"; }
: "${ZK_SHRINK:?the zkshrink_leg of the fork (zk/build-zk-fork.sh)}"
"$ZK_SHRINK" --build-info | grep -qx 'zk-test-hooks off' || { echo "zk leg: the zk shrink prover was built with zk-test-hooks" >&2; exit 2; }
KEY_ID=${ZIREN_ZK_KEY_ID:-$(pin ziren_zk shrink_key_id)}
VKEY=${ZIREN_VKEY:-$(pin ziren program_vkey)}
[[ $KEY_ID =~ ^(0x)?[0-9a-f]{64}$ ]] || { echo "zk leg: no pinned zk shrink key id" >&2; exit 2; }
PROVE=${ZIREN_PROVE_INPUT:-$STARFISH/ziren-block/host/target/release/prove_input}
W=$(mktemp -d "${ZIREN_LEG_WORK:-${TMPDIR:-/tmp}}/ziren-zk-leg.XXXXXX")
[ -n "${KEEP:-}" ] || trap 'rm -rf "$W"' EXIT
rm -f "$OUT" "$OUT.calls"
stage() { echo "ziren zk leg: $1 ($(date -u +%T))" >&2; }

if [ -n "${ZIREN_COMPRESSED:-}" ]; then
  stage "compressed proof from $ZIREN_COMPRESSED"
  cp -r "$ZIREN_COMPRESSED" "$W/proof"
else
  stage "prove $IN"
  args=(prove "$IN" "$W/proof" --expect "$PV" --vkey "$VKEY")
  [ -z "${ZIREN_SHARD_BATCH:-}" ] || args+=(--shard-batch "$ZIREN_SHARD_BATCH")
  [ -z "${ZIREN_SHARD_LOG:-}" ] || args+=(--shard-log "$ZIREN_SHARD_LOG")
  "$PROVE" "${args[@]}"
fi
# the committed words are the block's, whichever way the proof came
[ "0x$(od -An -v -tx1 "$W/proof/public_values.bin" | tr -d ' \n')" = "$(echo "$PV" | tr A-F a-f)" ] \
  || { echo "zk leg: the compressed proof committed other public values than the block" >&2; exit 1; }

stage "zk compact shrink, strict decode, native verification"
"$ZK_SHRINK" "$W/proof/proof.bin" "$W/proof/program.elf" "$W/proof/public_values.bin" "$W/shrink" "$KEY_ID"

stage "reference decode, packet, settlement calls"
enc=(); [ -z "${ZK_PACKET_ENCODER:-}" ] || enc=(--encoder "$ZK_PACKET_ENCODER")
"$PYTHON" -I "$HERE/ziren-zk-calls.py" --shrink "$W/shrink/zk_shrink.bin" --public-values "$W/shrink/public_values.bin" \
    --expect "$PV" --out "$W/packet" ${enc[@]+"${enc[@]}"}
{ echo "0x$(od -An -v -tx1 "$W/packet/packet.bin" | tr -d ' \n')"; echo "0x$(od -An -v -tx1 "$W/shrink/public_values.bin" | tr -d ' \n')"; } > "$W/answer"
mv "$W/packet/calls" "$OUT.calls"
mv "$W/answer" "$OUT"
zs=$(wc -c < "$W/shrink/zk_shrink.bin") ps=$(wc -c < "$W/packet/packet.bin") encoding=$(cat "$W/packet/encoding") n=$(wc -l < "$OUT.calls")
stage "done: a $zs-byte zk shrink, a $ps-byte packet, encoding $encoding, $n settlement calls"
