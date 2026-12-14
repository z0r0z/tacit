#!/bin/bash
# ON the spare box, detached, only under $BOX_WORK (default /root/work): shrink dir -> exporter replay -> compile-machine -> build-native (two-step) -> measure.
# usage: pipeline-box2.sh NAME SHRINKDIR EXPORTER OPDIR PORT [extra compile.py args, one quoted string]
# env: REUSE_FX=<existing fixture dir> skips export/compile-machine; CACHE=<compiler-cache dir to start from>
set -x
W=${BOX_WORK:-/root/work}; N=$1; REC=$2; EXP=$3; OP=$4; PORT=$5; EXTRA=${6:-}
export PATH=$W/tools/bin:$PATH PYTHONDONTWRITEBYTECODE=1
PY=$W/venv/bin/python3
D=$W/runs/$N; rm -rf $D; mkdir -p $D $D/build
date -u +%T
if [ -n "$REUSE_FX" ]; then
  cp -r $REUSE_FX $D/fx
else
  $EXP replay $REC $D/fx --derived 2>&1 | tail -4 | cut -c1-300
  (cd $OP && $PY contracts/ziren-shrink-verifier/compile-machine.py $D/fx/machine $D/fx/compiled 2>&1 | tail -2 | cut -c1-400)
  cp $D/fx/statement.json $D/fx/compiled/
fi
date -u +%T
[ -n "$CACHE" ] && [ -d "$CACHE" ] && cp -r $CACHE $D/build/compiler-cache
(cd $OP && $PY scripts/build-native.py --fixtures $D/fx --out $D/build --solc $W/tools/bin/solc-0.8.30 --two-step --extra "$EXTRA" 2>&1 | tail -3 | cut -c1-300)
echo "build exit $?"; date -u +%T
bash $W/run-measure.sh $OP $D/build $D/fx $D/measured.json $PORT
$PY $W/summ.py $D/measured.json $N
echo "PIPELINE-DONE $N"
