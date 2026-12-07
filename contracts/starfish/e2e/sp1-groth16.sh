#!/bin/bash
# The same block as e2e-probe (contract address, time, one deposit), proven by SP1 for Ethereum (Groth16).
. $HOME/.cargo/env
export PATH=$HOME/.foundry/bin:/usr/local/go/bin:$HOME/.sp1/bin:$PATH
E=/root/w3/e2e-probe
T=$(python3 -c "import json; print(json.load(open(\"$E/block.json\"))[\"time\"])")
echo "== sp1 groth16 $(date -u +%T) time $T"
cd /root/w3/starfish/sp1-block/host
CARGO_TARGET_DIR=/root/w3/sp1g/script/target cargo +nightly-2026-03-04 run --release -- 1 --groth16 $E --lander 0x8464135c8F25Da09e49BC8782676a84730C318bC --time $T --block deposits > /root/w3/sp1-groth16.out 2>&1
echo "exit $?"
grep -E "^n = |^  proved|panicked|Error" /root/w3/sp1-groth16.out | head -5
python3 -c "
import json
want = json.load(open(\"$E/block.json\"))[\"publicValues\"][2:]
got = open(\"$E/sp1-public-values.bin\",\"rb\").read().hex()
print(\"SP1 commits the block words\" if got == want else \"MISMATCH\")
"
echo "== done $(date -u +%T)"
