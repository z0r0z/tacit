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
#   SP1_GROTH16_CIRCUIT_PATH  the folder holding `v6.1.0/`, SP1's Groth16 files with the Tacit Praxis ceremony's proving and
#                    verifying keys in place of Succinct's (setup4.sh fetches both sets, sp1-praxis.sh builds the folder): the chain's
#                    SP1 verifier (SP1VerifierPraxis) takes only proofs under that key. SP1 adds the `v6.1.0` itself, so naming that
#                    folder here proves under no key it has. `v6.1.0/` must hold the marker file `.complete` (sp1-praxis.sh makes it):
#                    SP1 6.10 reads a circuit folder without it as an unfinished download, fetches Succinct's files and deletes the
#                    folder to move them in, so the proof would come out under Succinct's key and not the Praxis one
#   SP1_GROTH16_VK   that key's groth16_vk.bin, which the proof is checked against (the SDK's own check knows only Succinct's key)
#   SP1_PROVE_INPUT  the host's prover (default ../sp1-block/host/target/release/prove_input)
#   SP1_VKEY         optional: the pinned program key (programs/pins.json's sp1.vkey), checked before anything is proven
#   SP1_PROVER       cuda proves on the GPU (prove_input built with --features cuda) and, if that fails, once more on the CPU;
#                    unset or cpu proves on the CPU only
set -euo pipefail
[ $# -eq 3 ] || { echo "usage: prove-sp1-leg.sh <input> <out> <public values>" >&2; exit 2; }
IN=$1 OUT=$2 PV=$3
HERE=$(cd "$(dirname "$0")" && pwd)
STARFISH=$(dirname "$HERE")
: "${SP1_GROTH16_CIRCUIT_PATH:?the Praxis Groth16 files}" "${SP1_GROTH16_VK:?the Praxis verifying key, groth16_vk.bin}"
FILES=$SP1_GROTH16_CIRCUIT_PATH/v6.1.0
[ -d "$FILES" ] || { echo "sp1 leg: no $FILES: SP1_GROTH16_CIRCUIT_PATH is the folder that holds v6.1.0/" >&2; exit 2; }
[ -f "$FILES/.complete" ] \
  || { echo "sp1 leg: $FILES has no .complete marker: SP1 would take it for an unfinished download, fetch Succinct's files and delete it to move them in (sp1-praxis.sh makes the marker)" >&2; exit 2; }
cmp -s "$FILES/groth16_vk.bin" "$SP1_GROTH16_VK" \
  || { echo "sp1 leg: $FILES/groth16_vk.bin is not SP1_GROTH16_VK: the proof would not verify under the Praxis key" >&2; exit 2; }
PROVE=${SP1_PROVE_INPUT:-$STARFISH/sp1-block/host/target/release/prove_input}
rm -f "$OUT"
echo "sp1 leg: prove $IN ($(date -u +%T))" >&2
args=(prove "$IN" "$OUT" --expect "$PV")
[ -z "${SP1_VKEY:-}" ] || args+=(--vkey "$SP1_VKEY")
if [ "${SP1_PROVER:-cpu}" = cuda ]; then
  SP1_PROVER=cuda "$PROVE" "${args[@]}" || { echo "sp1 leg: the GPU prover failed, proving on the CPU ($(date -u +%T))" >&2
                                            rm -f "$OUT"; SP1_PROVER=cpu "$PROVE" "${args[@]}"; }
else
  SP1_PROVER=cpu "$PROVE" "${args[@]}"
fi
echo "sp1 leg: done ($(date -u +%T))" >&2
