#!/bin/bash
# SP1 Groth16 proof of the four-asset block program's one-deposit block, under the Tacit Praxis ceremony's sealed key: SP1's v6.1.0
# Groth16 files with the proving and verifying keys swapped for the sealed ones (same circuit), picked up by SP1_GROTH16_CIRCUIT_PATH.
set -e
. $HOME/.cargo/env
export PATH=/usr/local/go/bin:$HOME/.sp1/bin:$PATH
S=/root/.sp1/circuits/groth16/v6.1.0; P=/root/praxis-circuits/v6.1.0
# The marker file `.complete`: SP1 6.10 (sp1-prover's build.rs, circuit_artifacts_installed) reads a circuit folder as installed only if it holds
# one. Without it SP1 fetches Succinct's files (6 GB) and, once they are in, deletes the folder to move them in: the Praxis keys are gone and the
# proof is under Succinct's key (prove_input stops it as Groth16VkeyHashMismatch, after the download). So $P gets its own marker below, made by
# name, and not the copy of $S's that the `ls -A` of the loop happens to pick up because of its leading dot.
if [ ! -f $S/.complete ]; then mkdir -p $S && tar xzf /root/sp1dl/groth16.tar.gz -C $S && touch $S/.complete; fi
ls $S | head -20
rm -rf /root/praxis-circuits && mkdir -p $P
for f in $(ls -A $S); do [ "$f" = groth16_pk.bin ] || [ "$f" = groth16_vk.bin ] || [ "$f" = .complete ] || ln $S/$f $P/$f; done
ln /root/praxis-key/groth16_pk.bin $P/groth16_pk.bin && cp /root/praxis_groth16_vk.bin $P/groth16_vk.bin
touch $P/.complete
[ -f $P/.complete ] && [ -f $P/groth16_pk.bin ] && [ -f $P/groth16_vk.bin ] || { echo "sp1-praxis: $P is not a finished circuit folder" >&2; exit 1; }
sha256sum $P/groth16_pk.bin $P/groth16_vk.bin $S/groth16_vk.bin | cut -c1-16
rm -rf /root/w4 && mkdir -p /root/w4/starfish && tar xzf /root/zmain2.tgz -C /root/w4/starfish && find /root/w4 -type f -exec touch {} +
mkdir -p /root/w4/probe && cd /root/w4/starfish/sp1-block/host
echo "== sp1 groth16 (praxis key) $(date -u +%T)"
SP1_GROTH16_CIRCUIT_PATH=/root/praxis-circuits CARGO_TARGET_DIR=/root/w4/sp1-target cargo +nightly-2026-03-04 run --release -- 1 --groth16 /root/w4/probe --lander 0x8464135c8F25Da09e49BC8782676a84730C318bC --time 1796609937 --block deposits > /root/w4/sp1-praxis.out 2>&1
echo "exit $?"
grep -E "^n = |^  block|^  proved|panicked|Error|error" /root/w4/sp1-praxis.out | head -8
ls -la /root/w4/probe
python3 -c "print('proof selector', open('/root/w4/probe/sp1-proof.bin','rb').read()[:4].hex())"
echo "== done $(date -u +%T)"
