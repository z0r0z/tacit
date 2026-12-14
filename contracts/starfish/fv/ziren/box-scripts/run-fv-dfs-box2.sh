#!/bin/bash
# ON the spare box, only under $BOX_WORK (default /root/work): fv/ziren/run.sh WHAT over the depth-first build runs/d1 (generator ops-dfs). usage: run-fv-dfs.sh WHAT PORT [args]
W=${BOX_WORK:-/root/work}; what=$1; port=$2; shift 2
cd $W/tacit/contracts/starfish/fv/ziren
export OP=$W/ops-dfs VENV=$W/venv FOUNDRY=$W/tools/bin EXP=$W/target-op624/release/examples/export_fixture BUILD=${BUILD:-$W/runs/d1/build} FX=${FX:-$W/runs/d1/fx} WORK=$W/fv-d1-$what PORT=$port SOLC=$W/tools/bin/solc-0.8.30
date -u +%T
bash ./run.sh $what "$@"
echo "FV-DONE $what rc=$?"
date -u +%T
