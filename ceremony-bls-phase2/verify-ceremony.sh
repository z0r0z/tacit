#!/bin/sh
# verify-ceremony.sh: re-derive the BLS12-381 Groth16 keys from the two published transcripts and compare them with the
# published keys, end to end. Every step re-computes; nothing is taken from the coordinator but the files.
#
#   ./verify-ceremony.sh <phase1-dir> <phase2-dir> <circuit.r1cs> <vk> [<pk>] [<workdir>]
#
#   <phase1-dir>    the phase-1 transcript: state.json and phase1-0 ... phase1-<closed head>
#   <phase2-dir>    the phase-2 transcript: state.json, init.json, evals and phase2-0 ... phase2-<closed head>
#   <circuit.r1cs>  the compiled circuit (built from the pinned source; its SHA-256 is in init.json)
#   <vk>, <pk>      the published keys to compare (pk optional: it is large)
#
# Steps:
#   1. phase 1: verify-chain from the all-generators start to the closed head (every link, every receipt, the signed close)
#   2. phase 1: seal the closed head with its announced beacon (the Bitcoin block at the planned height, from a node or an
#      Esplora API, and the planned drand quicknet round, checked against the pinned key); the commons' SHA-256 must be the
#      phase-2 tool's pinned phase-1 output (PinnedCommonsSHA256; or COMMONS_SHA256 before it is pinned)
#   3. phase 2: verify-chain from Initialize re-run on those commons and the circuit to the closed head
#   4. phase 2: seal the closed head with its announced beacon; the keys' SHA-256s must be the published ones
#
# Environment: BTC1, BTC2 the block hashes (display order) at the two planned heights, as `bitcoin-cli getblockhash <height>`
# prints them (each seal prints the height it wants; with BITCOIN_API="" no API is asked and you vouch for the hashes);
# BITCOIN_API an Esplora API (default mempool.space's); COMMONS_SHA256 before the pin is in the tool.
#
# Cost at 2^25 / a 2^24 circuit: about 70 GB of free disk; phase 1 about 7 minutes a link and 30 for the seal on 46 cores (a
# few times that on 8); phase-2 Initialize and seal hold tens of GB of memory (64 GB or more).
set -eu
[ $# -ge 4 ] || { sed -n '2,25p' "$0" >&2; exit 2; }
P1=$1 P2=$2 R1CS=$3 VK=$4 PK=${5:-} W=${6:-./verify-work}
: "${BTC1:?BTC1: the Bitcoin block hash at phase 1's planned height}"
: "${BTC2:?BTC2: the Bitcoin block hash at phase 2's planned height}"
API=${BITCOIN_API-https://mempool.space/api}
HERE=$(cd "$(dirname "$0")" && pwd)
mkdir -p "$W"
sha() { if command -v sha256sum >/dev/null; then sha256sum "$1"; else shasum -a 256 "$1"; fi | cut -d' ' -f1; }
step() { echo "=== $(date -u +%FT%TZ) $*"; }

step "build both tools from this checkout"
(cd "$HERE/../ceremony-phase1" && go build -trimpath -o "$W/p1" ./cmd/tacit-p1ceremony)
(cd "$HERE" && go build -trimpath -o "$W/p2" ./cmd/tacit-bls-p2ceremony)

PIN=$(sed -n 's/^const PinnedCommonsSHA256 = "\([0-9a-f]*\)"$/\1/p' "$HERE/seal.go")
PIN=${PIN:-${COMMONS_SHA256:-}}
[ -n "$PIN" ] || { echo "no pinned phase-1 output in the tool yet: set COMMONS_SHA256" >&2; exit 2; }

step "1. phase 1: the closed chain, from the all-generators start"
"$W/p1" verify-chain "$P1"

step "2. phase 1: the seal, with the announced beacon"
"$W/p1" seal --bitcoin-api "$API" "$P1" "$BTC1" "$W/commons"
got=$(sha "$W/commons")
[ "$got" = "$PIN" ] || { echo "MISMATCH: the phase-1 seal is $got, the pinned output is $PIN" >&2; exit 1; }
echo "ok: the phase-1 output is the pinned $PIN"

step "3. phase 2: the closed chain, from Initialize re-run on those commons and the circuit"
echo "circuit sha256 $(sha "$R1CS") (init.json: $(sed -n 's/.*"circuit_sha256": *"\([0-9a-f]*\)".*/\1/p' "$P2/init.json"))"
"$W/p2" verify-chain --commons "$W/commons" --commons-sha256 "$PIN" --circuit "$R1CS" "$P2"

step "4. phase 2: the seal, with the announced beacon"
"$W/p2" seal --commons-sha256 "$PIN" --bitcoin-api "$API" "$P2" "$W/commons" "$BTC2" "$W/pk" "$W/vk"
[ "$(sha "$W/vk")" = "$(sha "$VK")" ] || { echo "MISMATCH: the verifying key re-derived here is not the published one" >&2; exit 1; }
echo "ok: the verifying key is the published one, $(sha "$VK")"
if [ -n "$PK" ]; then
	[ "$(sha "$W/pk")" = "$(sha "$PK")" ] || { echo "MISMATCH: the proving key re-derived here is not the published one" >&2; exit 1; }
	echo "ok: the proving key is the published one, $(sha "$PK")"
fi
step "the keys follow from both transcripts"
