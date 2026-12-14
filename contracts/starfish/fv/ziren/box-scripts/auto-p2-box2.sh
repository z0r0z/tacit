#!/bin/bash
# ON the spare box, detached, only under $BOX_WORK (default /root/work): wait for the p2a leg (pin + #623 + #624) to finish, then resume the paused control legs at low priority and run the quick pipeline (replay, compile-machine, build, measure) and the repo's own entry flow.
W=${BOX_WORK:-/root/work}
while ! grep -q "LEG-DONE p2a" $W/log-run-p2a.txt 2>/dev/null; do sleep 3; done
date -u +%T; echo "p2a leg done"
for p in 9320 9318; do
  kill -CONT $p 2>/dev/null
  for t in /proc/$p/task/*; do renice -n 19 -p $(basename $t) >/dev/null 2>&1; done
done
if [ ! -s $W/out/p2a/shrink.bin ]; then echo "p2a produced no shrink.bin"; exit 1; fi
CACHE=$W/runs/base/build/compiler-cache bash $W/pipeline.sh p2 $W/out/p2a $W/target-op624/release/examples/export_fixture $W/ops-624 19120 "--jobs 16" > $W/log-pipe-p2.txt 2>&1
echo "pipeline p2 exit $?"
date -u +%T
