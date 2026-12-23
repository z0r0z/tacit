#!/bin/bash
# fetch the ceremony proving key with the presigned URL in /root/reh/.pkurl (never printed), resumable, then check sha256
C=/root/.sp1/circuits/8023db1a697598a2-groth16-dev; F=$C/groth16_pk.bin.dl; L=/root/reh/pk.log
for i in $(seq 1 30); do
  printf 'url = "%s"\n' "$(cat /root/reh/.pkurl)" | curl -s -C - -o $F --retry 3 -m 3000 -K - ; echo "$(date -u +%T) curl rc=$? size $(stat -c %s $F 2>/dev/null)" >> $L
  [ "$(stat -c %s $F 2>/dev/null)" = 8781425781 ] && break; sleep 10
done
rm -f /root/reh/.pkurl
if [ "$(sha256sum $F | cut -c1-64)" = e1d73f59bfb73b37983f70e61993b5572ed6bc804a96588b0a48eb43269460e1 ]; then mv $F $C/groth16_pk.bin; echo "PK OK" >> $L; else echo "PK BAD" >> $L; fi
