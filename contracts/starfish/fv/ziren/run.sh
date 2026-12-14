#!/bin/bash
# Runs the Ziren shrink verifier checks on a box that has the generator (OPSuccinct tune tree), its venv, foundry, the exporter
# and a streaming build with its fixture. Every process runs niced; anvil gets its own port and is stopped by pid.
#
#   OP=/root/rec-pipe-op VENV=/root/rec-pipe-venv FOUNDRY=/root/rec-pipe-foundry/bin \
#   EXP=/root/rec-pipe-op-target/release/examples/export_fixture \
#   BUILD=/root/rec-pipe-gen-real/build FX=/root/rec-pipe-gen-real/proof WORK=/root/fvz/run PORT=18911 \
#   [SOLC=/root/rec-pipe-solc] ./run.sh diff|fuzz|mut|pins [args...]
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
: "${OP:?}" "${VENV:?}" "${FOUNDRY:?}" "${EXP:?}" "${BUILD:?}" "${FX:?}" "${WORK:?}" "${PORT:?}"
export PATH=$FOUNDRY:$PATH PYTHONDONTWRITEBYTECODE=1 GEN=$OP/contracts/ziren-shrink-verifier/native
. "$VENV/bin/activate"
mkdir -p "$WORK"; rm -rf "$WORK/build"; cp -r "$BUILD" "$WORK/build"
nice -n 15 anvil --hardfork osaka --enable-tx-gas-limit --port "$PORT" --gas-limit 2000000000 --code-size-limit 10000000 \
  --no-request-size-limit --silent > /dev/null 2>&1 & AP=$!   # a verbose node log grows to tens of GB on the long checks
trap 'kill $AP 2>/dev/null || true' EXIT
sleep 4
# Deploys every module and measures the honest flow (streaming build, every transaction at the cap).
(cd "$OP" && nice -n 15 python3 contracts/ziren-shrink-verifier/native/measure.py --build "$WORK/build" --fixtures "$FX" \
  --rpc "http://127.0.0.1:$PORT" --skip-checkpoints --capped-osaka --zero-runs --out "$WORK/measured.json" > "$WORK/measure.log" 2>&1)
what=$1; shift
cd "$HERE"
case $what in
  diff) nice -n 15 python3 diff_corpus.py "$WORK/build" "$FX" "$WORK/measured.json" "http://127.0.0.1:$PORT" "$EXP" "$WORK/diff" "$@" ;;
  fuzz) nice -n 15 python3 stream_fuzz.py "$WORK/build" "$FX" "$WORK/measured.json" "http://127.0.0.1:$PORT" "$WORK/fuzz" "$@" ;;
  mut) nice -n 15 python3 whir_mut.py "$WORK/build" "$FX" "$WORK/measured.json" "http://127.0.0.1:$PORT" "${SOLC:?}" "$WORK/mut" "$@" ;;
  wire) nice -n 15 python3 wire_scan.py "$WORK/build" "$FX" "$WORK/measured.json" "http://127.0.0.1:$PORT" "$WORK/wire" ;;
  dfsmut) nice -n 15 python3 dfs_chunk_mut.py "$WORK/build" "$FX" "$WORK/measured.json" "http://127.0.0.1:$PORT" "$@" ;;
  closing) nice -n 15 python3 closing_shape_evm.py "$WORK/build" "$FX" "$WORK/measured.json" "http://127.0.0.1:$PORT" "$@" ;;
  pins) nice -n 15 python3 pins.py "$WORK/build" "$FX" "$WORK/measured.json" "http://127.0.0.1:$PORT" ;;
  *) echo "diff, fuzz, mut, wire, dfsmut or pins"; exit 2 ;;
esac
