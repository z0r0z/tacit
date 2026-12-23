#!/bin/bash
# watchdog2.sh <box id> <deadline epoch>: STOPS the box when Vast credit is under FLOOR (its disk and files survive, the
# GPU bill ends); DESTROYS it when $D/DONE exists or at the deadline; ends once the box is gone.
ID=$1; END=$2; FLOOR=4; D=/private/tmp/claude-501/s/002145660795/scratchpad/reh
V() { perl -e 'alarm shift; exec @ARGV' 60 env -u VAST_API_KEY /opt/homebrew/bin/vastai "$@"; }
stopped=0
while :; do
  C=$(V show user --raw 2>/dev/null | python3 -I -c 'import json,sys; print(json.load(sys.stdin).get("credit",""))' 2>/dev/null)
  LOW=$(echo "$C $FLOOR" | awk '{print (NF==2 && $1<$2)?1:0}')
  if [ -e $D/DONE ] || [ "$(date +%s)" -ge "$END" ]; then
    echo "$(date -u +%T) destroying $ID: $([ -e $D/DONE ] && echo run ended || echo deadline)"; V destroy instance $ID -y
  elif [ "$LOW" = 1 ] && [ $stopped = 0 ]; then
    echo "$(date -u +%T) STOPPING $ID: credit $C"; V stop instance $ID && stopped=1
  elif [ "$LOW" = 0 ] && [ -n "$C" ]; then
    stopped=0
  fi
  if L=$(V show instances --raw 2>/dev/null) && echo "$L" | grep -q '^\[' && ! echo "$L" | grep -q "\"id\": $ID"; then
    echo "$(date -u +%T) $ID is gone"; break
  fi
  echo "$(date -u +%T) credit $C"
  sleep 120
done
