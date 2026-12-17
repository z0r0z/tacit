#!/usr/bin/env bash
# Pins the pool v2 DEV circuit (transact.wasm) and DEV proving key (transact_dev.zkey) on Filebase for the Sepolia preview, reads each back
# through the public gateway and checks its SHA-256, and prints the URL and SHA-256 for dapp/pool-v2/deployments.js. The DEV key's toxic
# waste is known: it is for test networks only, and the card checks the bytes against the pinned SHA-256 before proving.
# Credentials come from the macOS keychain (tacit-filebase-key / tacit-filebase-secret, as tools/mirror-pins.sh and the other pins use them)
# and are never printed or passed in argv: curl reads them from a mode-600 config file removed on exit.
#   BUCKET=tacit PREFIX=pool-v2/sepolia-dev bash tools/pool-v2/pin-dev-artifacts.sh
# (The bucket's audit in tools/mirror-pins.sh lists these as objects outside its canonical set; they are the preview's, not a mirror.)
set -euo pipefail
cd "$(dirname "$0")/../.."
BUCKET="${BUCKET:-tacit}"
PREFIX="${PREFIX:-pool-v2/sepolia-dev}"
GATEWAY="${GATEWAY:-https://ipfs.filebase.io/ipfs}"
BUILD=dapp/circuits/pool-v2/build
CFG="$(mktemp)"; HDR="$(mktemp)"
trap 'rm -f "$CFG" "$HDR"' EXIT
chmod 600 "$CFG"
printf 'user = "%s:%s"\naws-sigv4 = "aws:amz:us-east-1:s3"\n' \
  "$(security find-generic-password -s tacit-filebase-key -w)" \
  "$(security find-generic-password -s tacit-filebase-secret -w)" > "$CFG"

pin() { # file, object name
  local file="$1" name="$2" want cid got
  want="$(shasum -a 256 "$file" | awk '{print $1}')"
  curl -sS --fail --max-time 600 -K "$CFG" -D "$HDR" -o /dev/null -X PUT -T "$file" -H 'content-type: application/octet-stream' \
    "https://s3.filebase.com/$BUCKET/$PREFIX/$name"
  cid="$(tr -d '\r' < "$HDR" | awk -F': ' 'tolower($1)=="x-amz-meta-cid"{print $2}')"
  [ -n "$cid" ] || { echo "Filebase gave no CID for $name" >&2; exit 1; }
  got="$(curl -sS --fail --max-time 600 "$GATEWAY/$cid" | shasum -a 256 | awk '{print $1}')"
  [ "$got" = "$want" ] || { echo "$name: the gateway serves sha256 $got, the file is $want" >&2; exit 1; }
  printf '%s %s/%s %s\n' "$name" "$GATEWAY" "$cid" "$want"
}
pin "$BUILD/transact_js/transact.wasm" transact.wasm
pin "$BUILD/transact_dev.zkey" transact_dev.zkey
