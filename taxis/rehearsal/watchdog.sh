#!/bin/bash
# destroys box $ID when $D/DONE exists, at the deadline, or when Vast credit is under FLOOR; ends once the box is gone
ID=67400099; FLOOR=4; END=$1; D=/private/tmp/claude-501/s/002145660795/scratchpad/reh
V() { perl -e 'alarm shift; exec @ARGV' 60 env -u VAST_API_KEY /opt/homebrew/bin/vastai "$@"; }
while :; do
  C=$(V show user --raw 2>/dev/null | python3 -I -c 'import json,sys; print(json.load(sys.stdin).get("credit",""))' 2>/dev/null)
  LOW=$(echo "$C $FLOOR" | awk '{print (NF==2 && $1<$2)?1:0}')
  WHY=""
  [ -e $D/DONE ] && WHY="run ended"
  [ "$(date +%s)" -ge "$END" ] && WHY="deadline"
  [ "$LOW" = 1 ] && WHY="credit $C"
  if [ -n "$WHY" ]; then echo "$(date -u +%T) destroying $ID: $WHY"; V destroy instance $ID -y; fi
  if L=$(V show instances --raw 2>/dev/null) && echo "$L" | grep -q '^\[' && ! echo "$L" | grep -q "\"id\": $ID"; then
    echo "$(date -u +%T) $ID is gone"; break
  fi
  echo "$(date -u +%T) credit $C"
  sleep 120
done
