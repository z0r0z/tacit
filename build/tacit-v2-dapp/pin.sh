#!/usr/bin/env bash
# Pins dist/tacit-v2.html on Filebase (IPFS), reads it back through the public gateway, checks its SHA-256 against dist/SHA256SUMS, prints the CID and URL, and
# writes them to dist/IPFS (the record of this build's pin).
# Credentials come from the macOS keychain (tacit-filebase-key / tacit-filebase-secret, as the other pins in this repository use them) and are never printed or
# passed in argv: curl reads them from a mode-600 config file that is removed on exit. Anyone can check the pin without them: fetch the URL, hash it, compare.
#   BUCKET=tacit PREFIX=starfish-app bash build/tacit-v2-dapp/pin.sh
set -euo pipefail
cd "$(dirname "$0")/../.."
BUCKET="${BUCKET:-tacit}"
PREFIX="${PREFIX:-starfish-app}"
GATEWAY="${GATEWAY:-https://ipfs.filebase.io/ipfs}"
FILE=build/tacit-v2-dapp/dist/tacit-v2.html
SUMS=build/tacit-v2-dapp/dist/SHA256SUMS
want="$(awk '$2=="tacit-v2.html"{print $1}' "$SUMS")"
have="$(shasum -a 256 "$FILE" | awk '{print $1}')"
[ -n "$want" ] && [ "$want" = "$have" ] || { echo "dist/tacit-v2.html is not what dist/SHA256SUMS says ($have vs $want): build it again" >&2; exit 1; }
NAME="tacit-v2-${want:0:12}.html"
CFG="$(mktemp)"; HDR="$(mktemp)"
trap 'rm -f "$CFG" "$HDR"' EXIT
chmod 600 "$CFG"
printf 'user = "%s:%s"\naws-sigv4 = "aws:amz:us-east-1:s3"\n' \
  "$(security find-generic-password -s tacit-filebase-key -w)" \
  "$(security find-generic-password -s tacit-filebase-secret -w)" > "$CFG"
curl -sS --fail --max-time 600 -K "$CFG" -D "$HDR" -o /dev/null -X PUT -T "$FILE" -H 'content-type: text/html' "https://s3.filebase.com/$BUCKET/$PREFIX/$NAME"
cid="$(tr -d '\r' < "$HDR" | awk -F': ' 'tolower($1)=="x-amz-meta-cid"{print $2}')"
[ -n "$cid" ] || { echo "Filebase gave no CID for $NAME" >&2; exit 1; }
got="$(curl -sS --fail --max-time 600 "$GATEWAY/$cid" | shasum -a 256 | awk '{print $1}')"
[ "$got" = "$want" ] || { echo "$NAME: the gateway serves sha256 $got, the file is $want" >&2; exit 1; }
# the record that goes with the build (publish.mjs shows it on the download page, and a test holds the docs to it): which file, where it is pinned
b32=""; command -v ipfs >/dev/null 2>&1 && b32="$(IPFS_PATH="${IPFS_PATH:-$(mktemp -d)}" ipfs cid base32 "$cid" 2>/dev/null || true)"
{ printf 'sha256 %s\ncid %s\n' "$want" "$cid"; [ -n "$b32" ] && printf 'cid-base32 %s\n' "$b32"; printf 'url %s/%s\n' "$GATEWAY" "$cid"; } > build/tacit-v2-dapp/dist/IPFS
printf '%s\n  sha256 %s\n  cid    %s\n  url    %s/%s\n' "$NAME" "$want" "$cid" "$GATEWAY" "$cid"
