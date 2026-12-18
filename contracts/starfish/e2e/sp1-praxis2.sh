#!/bin/bash
# The SP1 Groth16 proof under the Praxis key, checked against the Praxis verifying key (the SDK's own check knows only Succinct's).
. $HOME/.cargo/env
export PATH=/usr/local/go/bin:$HOME/.sp1/bin:$PATH
# It runs on the folder sp1-praxis.sh built, which must still hold its `.complete` marker: SP1 reads a circuit folder without one as an unfinished
# download and replaces it with Succinct's files.
[ -f /root/praxis-circuits/v6.1.0/.complete ] || { echo "sp1-praxis2: /root/praxis-circuits/v6.1.0 has no .complete marker (sp1-praxis.sh makes it)" >&2; exit 1; }
cd /root/w4/starfish/sp1-block/host
echo "== sp1 groth16 (praxis key, checked with its vk) $(date -u +%T)"
SP1_GROTH16_CIRCUIT_PATH=/root/praxis-circuits SP1_GROTH16_VK=/root/praxis-circuits/v6.1.0/groth16_vk.bin CARGO_TARGET_DIR=/root/w4/sp1-target cargo +nightly-2026-03-04 run --release -- 1 --groth16 /root/w4/probe --lander 0x8464135c8F25Da09e49BC8782676a84730C318bC --time 1796609937 --block deposits > /root/w4/sp1-praxis.out 2>&1
echo "exit $?"
grep -E "^n = |^  block|^  proved|panicked|Error" /root/w4/sp1-praxis.out | head -8
ls -la /root/w4/probe
python3 -c "print('proof selector', open('/root/w4/probe/sp1-proof.bin','rb').read()[:4].hex())"
echo "== done $(date -u +%T)"
