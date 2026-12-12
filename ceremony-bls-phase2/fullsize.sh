#!/bin/sh
# A full-size rehearsal of the BLS12-381 phase 2 on SP1's wrap circuit (2^24): NOT for a laptop. Run it on a large Linux box
# (64 GB of memory or more for Initialize and the seal; about 20 GB of free disk; every core helps), detached, e.g.
#
#   nohup setsid ./fullsize.sh <commons> <circuit.r1cs> <workdir> > fullsize.log 2>&1 &
#
#   <commons>       the sealed phase-1 output at 2^24 (ceremony-phase1's seal; for a rehearsal, a throwaway one from
#                   tacit-p1ceremony init 24 + one contribution + seal)
#   <circuit.r1cs>  the wrap circuit ported to BLS12-381, compiled (gnark's R1CS WriteTo: the groth16_circuit.bin SP1's
#                   gnark-ffi build writes, from the bls12-port branch's crates/recursion/gnark-ffi/go)
#
# It runs, each under GNU time (peak memory and time in the log): init (gnark's Initialize), two streamed contributions,
# the streamed check of each link, gnark's in-memory check of the second link, the whole-chain check from Initialize re-run,
# and the seal with a fixed test beacon to the proving and verifying keys. The files it makes are a rehearsal's: delete them.
set -eu
[ $# -eq 3 ] || { echo "usage: $0 <commons> <circuit.r1cs> <workdir>" >&2; exit 2; }
COMMONS=$1 R1CS=$2 W=$3
HERE=$(cd "$(dirname "$0")" && pwd)
mkdir -p "$W"
T="/usr/bin/time -v"
[ -x /usr/bin/time ] || T=""
step() { echo "=== $(date -u +%FT%TZ) $*"; }

step build
(cd "$HERE" && go build -o "$W/tool" ./cmd/tacit-bls-p2ceremony)
"$W/tool" version
nproc 2>/dev/null || true
free -g 2>/dev/null || true
df -h "$W" || true

CSHA=$(sha256sum "$COMMONS" | cut -d' ' -f1)
step "init (gnark's Phase2.Initialize, in memory)"
$T "$W/tool" init --commons-sha256 "$CSHA" "$W/chain" "$COMMONS" "$R1CS" "full-size rehearsal"
ls -l "$W/chain"

step "contribution 1 (streamed)"
$T "$W/tool" contribute-file "$W/chain/phase2-0" "$W/chain/phase2-1"
step "check 1 (streamed)"
$T "$W/tool" verify "$W/chain/phase2-0" "$W/chain/phase2-1"

step "contribution 2 (streamed)"
$T "$W/tool" contribute-file "$W/chain/phase2-1" "$W/chain/phase2-2"
step "check 2 (streamed)"
$T "$W/tool" verify "$W/chain/phase2-1" "$W/chain/phase2-2"
step "check 2 (gnark's own, both files in memory)"
$T "$W/tool" verify --gnark "$W/chain/phase2-1" "$W/chain/phase2-2"

step "whole chain, from Initialize re-run"
$T "$W/tool" verify-chain --commons "$COMMONS" --commons-sha256 "$CSHA" --circuit "$R1CS" "$W/chain" 0 2

step "seal (test beacon: a rehearsal seal, not the ceremony's)"
B=$(printf 'tacit full-size rehearsal beacon' | sha256sum | cut -d' ' -f1)
$T "$W/tool" rehearse-seal "$W/chain/phase2-2" "$W/chain/evals" "$COMMONS" "$B" "$W/groth16_pk.bin" "$W/groth16_vk.bin"
ls -l "$W"
step done
