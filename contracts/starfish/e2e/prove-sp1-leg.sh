#!/bin/bash
# The SP1 leg's prover for the v2 leader (PROVER_SP1), run on the proving machine:
#
#   prove-sp1-leg.sh <input> <out> <public values>
#
# as the leader's template `prove-sp1-leg.sh {input} {out} {publicValues}` (or through remote-leg.sh from another machine). <input> is
# the block program's input (BlockIn bytes) and <public values> the block's (0x hex). sp1-block/host's `prove_input` refuses a block
# whose words are not those, proves it for Ethereum (Groth16) under the key in SP1's circuit files, checks the proof, and writes the
# leader's answer to <out>: the proof as the chain's SP1 verifier takes it (0x hex) on the first line, the public values on the second.
#
# From the environment:
#   SP1_GROTH16_CIRCUIT_PATH  SP1's v6.1.0 Groth16 files with the Tacit Praxis ceremony's proving and verifying keys in place of
#                    Succinct's (setup4.sh makes them): the chain's SP1 verifier (SP1VerifierPraxis) takes only proofs under that key
#   SP1_GROTH16_VK   that key's groth16_vk.bin, which the proof is checked against (the SDK's own check knows only Succinct's key)
#   SP1_PROVE_INPUT  the host's prover (default ../sp1-block/host/target/release/prove_input)
#   SP1_VKEY         optional: the pinned program key (programs/pins.json's sp1.vkey), checked before anything is proven
set -euo pipefail
[ $# -eq 3 ] || { echo "usage: prove-sp1-leg.sh <input> <out> <public values>" >&2; exit 2; }
IN=$1 OUT=$2 PV=$3
HERE=$(cd "$(dirname "$0")" && pwd)
STARFISH=$(dirname "$HERE")
: "${SP1_GROTH16_CIRCUIT_PATH:?the Praxis Groth16 files}" "${SP1_GROTH16_VK:?the Praxis verifying key, groth16_vk.bin}"
PROVE=${SP1_PROVE_INPUT:-$STARFISH/sp1-block/host/target/release/prove_input}
rm -f "$OUT"
echo "sp1 leg: prove $IN ($(date -u +%T))" >&2
args=(prove "$IN" "$OUT" --expect "$PV")
[ -z "${SP1_VKEY:-}" ] || args+=(--vkey "$SP1_VKEY")
"$PROVE" "${args[@]}"
echo "sp1 leg: done ($(date -u +%T))" >&2
