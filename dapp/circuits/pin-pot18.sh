#!/usr/bin/env bash
# Check pot18_final.ptau against the canonical BLAKE2b pin and record its
# IPFS CID for amm-ceremony-init.sh.
#
# Why: the worker's /pin endpoint and /ceremony/init endpoint are both
# behind Cloudflare's 100 MB request body cap, and the worker itself
# enforces a 32 MB per-file limit on /ceremony/init. pot18 is ~288 MB,
# so it is pinned outside the worker. With a local kubo node this script
# adds it (`ipfs add --cid-version=1`); otherwise it prints the steps. The
# CID is recorded only once it answers on the Filebase gateway, so a CID
# held only by a local node is never recorded. /ceremony/init then accepts `ptau_cid=<this CID>`
# instead of a `ptau` file.
#
# Usage:
#   bash /Users/z/tacit/dapp/circuits/pin-pot18.sh
#   bash /Users/z/tacit/dapp/circuits/pin-pot18.sh <cid>   # record a CID pinned elsewhere (e.g. Filebase)
#
# Output: the CID, also written to ceremony-genesis-amm/pot18_cid.txt
# so amm-ceremony-init.sh can pick it up automatically.

set -euo pipefail

CIRCUITS_DIR="/Users/z/tacit/dapp/circuits"
PTAU_FILE="${CIRCUITS_DIR}/pot18_final.ptau"
CID_FILE="${CIRCUITS_DIR}/ceremony-genesis-amm/pot18_cid.txt"

if [ ! -f "$PTAU_FILE" ]; then
    echo "MISSING: $PTAU_FILE" >&2
    echo "Place pot18_final.ptau (Hermez powers of tau truncated to 2^18) here first." >&2
    exit 1
fi

# Skip re-upload if we've already pinned this exact ptau in a prior run.
# Re-adding the same bytes gives the same CID, so there is nothing to redo.
if [ -f "$CID_FILE" ]; then
    EXISTING_CID="$(tr -d '[:space:]' < "$CID_FILE")"
    if [ -n "$EXISTING_CID" ]; then
        echo "==> pot18 already pinned in a prior run."
        echo "    CID: $EXISTING_CID"
        echo "    (delete $CID_FILE to force a fresh pin)"
        exit 0
    fi
fi

# Cross-check BLAKE2b against the pinned hash before recording a CID.
# A corrupt ptau here would propagate to every contributor's verify step.
EXPECTED_BLAKE2B="7e6a9c2e5f05179ddfc923f38f917c9e6831d16922a902b0b4758b8e79c2ab8a81bb5f29952e16ee6c5067ed044d7857b5de120a90704c1d3b637fd94b95b13e"
echo "==> Computing BLAKE2b-512 of $PTAU_FILE (~30s)…"
ACTUAL_BLAKE2B="$(openssl dgst -blake2b512 "$PTAU_FILE" 2>/dev/null | sed 's/.*= //')"
if [ "$ACTUAL_BLAKE2B" != "$EXPECTED_BLAKE2B" ]; then
    echo "✗ BLAKE2b mismatch — refusing to upload a non-canonical pot18." >&2
    echo "  expected: $EXPECTED_BLAKE2B" >&2
    echo "  actual:   $ACTUAL_BLAKE2B" >&2
    exit 1
fi
echo "    BLAKE2b matches the runbook pin."

CID="${1:-}"
LOCAL_ADD=0
if [ -n "$CID" ]; then
    if ! [[ "$CID" =~ ^(Qm[1-9A-HJ-NP-Za-km-z]{44}|baf[a-z2-7]{50,80})$ ]]; then
        echo "✗ '$CID' is not a CIDv0 (Qm…) or base32 CIDv1 (baf…)." >&2
        exit 1
    fi
fi
if [ -z "$CID" ]; then
    if command -v ipfs >/dev/null 2>&1; then
        echo "==> Adding pot18 to the local IPFS node…"
        CID="$(ipfs add -Q --cid-version=1 "$PTAU_FILE")"
        LOCAL_ADD=1
    else
        echo "No local ipfs (kubo) found. Pin $PTAU_FILE to IPFS (e.g. upload it to" >&2
        echo "the Filebase bucket), then re-run with the CID:" >&2
        echo "  bash $0 <cid>" >&2
        exit 1
    fi
fi

# A local add pins only on this machine: contributors fetch through public gateways, so the CID must
# also be pinned on Filebase before it is recorded.
if ! curl -sfI --max-time 60 "https://ipfs.filebase.io/ipfs/$CID" >/dev/null; then
    if [ "$LOCAL_ADD" = 1 ]; then
        echo "✗ $CID is only on the local IPFS node." >&2
        echo "  Pin it on Filebase too (upload $PTAU_FILE, or a CAR of it, to the bucket)," >&2
        echo "  then re-run: bash $0 $CID" >&2
    else
        echo "✗ https://ipfs.filebase.io/ipfs/$CID does not answer; pin it on Filebase, then re-run." >&2
    fi
    echo "  Nothing was written to $CID_FILE." >&2
    exit 1
fi

mkdir -p "$(dirname "$CID_FILE")"
echo -n "$CID" > "$CID_FILE"

echo
echo "================================================================"
echo "  ✓ pot18 CID answers on the Filebase gateway"
echo "================================================================"
echo
echo "  CID:        $CID"
echo "  Saved to:   $CID_FILE"
echo
echo "  Next: bash $CIRCUITS_DIR/amm-ceremony-init.sh"
echo
