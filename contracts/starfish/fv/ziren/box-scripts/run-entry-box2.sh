#!/bin/bash
# ON the spare box, detached, only under $BOX_WORK (default /root/work): the repo's own programs/ziren-entry.sh (dry run, no --write) over a rec dir with the #624-capable generator tree.
# usage: run-entry-box2.sh REC_DIR OUT_DIR PORT [OP_DIR] [EXPORTER]
W=${BOX_WORK:-/root/work}
export PATH=$W/tools/bin:/usr/local/go/bin:/root/.cargo/bin:$PATH
export OP=${4:-$W/ops-624} VENV=$W/venv EXP=${5:-$W/target-op624/release/examples/export_fixture} SOLC=$W/tools/bin/solc-0.8.30 PORT=$3 FORK_VK_ROOT=$W/base/vk_root.bin
export ALLOW_FORGE_VERSION=1 PYTHONDONTWRITEBYTECODE=1
cd $W/tacit/contracts/starfish
date -u +%T
nice -n 10 bash programs/ziren-entry.sh $1 $2
echo "ziren-entry exit $?"
date -u +%T
echo ENTRY-DONE
