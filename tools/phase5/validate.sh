#!/usr/bin/env bash
# Phase 5 local validation. Nothing is deployed, proven on a network, committed or pushed.
#   tools/phase5/validate.sh tests        A1, Track B and A2 test suites (cargo test --release --locked)
#   tools/phase5/validate.sh mutation     mutation campaign in a disposable copy (~80 min; resumable)
#   tools/phase5/validate.sh sp1-check    aggregate statement binding against the btc-pool-agg host
#   tools/phase5/validate.sh sp1-measure  SP1 execute cycle counts, n = 1 2 4 8 16 (needs ~8 GB free memory)
set -euo pipefail
REPO=$(cd "$(dirname "$0")/../.." && pwd)
CONF=$REPO/contracts/sp1/confidential
case "${1:-}" in
  tests)
    for c in btc-pool-fold successor-migration-research btc-pool-scan; do
      echo "== $c"
      (cd "$CONF/$c" && cargo test --release --locked 2>&1 | grep -E '^test result|FAILED|panicked|^error')
    done ;;
  mutation) shift; python3 "$REPO/tools/phase5/mutation.py" "$@" ;;
  sp1-check) "$REPO/tools/phase5/sp1-agg.sh" check ;;
  sp1-measure) shift; "$REPO/tools/phase5/sp1-agg.sh" measure "$@" ;;
  *) sed -n '2,7p' "$0"; exit 2 ;;
esac
