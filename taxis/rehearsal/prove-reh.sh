#!/bin/bash
# prove-reh.sh: the Sepolia gate's Groth16 proof over the rehearsal burn, under the ceremony key, and its export.
# waits for the proving key (pkget.sh), executes until the burn is in a finalized block, then proves.
set -u
exec >> /root/reh/prove.log 2>&1
log() { echo "== $(date -u +%T) $*"; }
export PATH=$PATH:/usr/local/go/bin:/root/.cargo/bin:/root/.sp1/bin GOTOOLCHAIN=auto SP1_CIRCUIT_MODE=dev
C=/root/.sp1/circuits/8023db1a697598a2-groth16-dev; G=/root/src/taxis/gate; H=$G/host/target/release/taxis-gate-host
ELF=$G/program/sepolia-elf/taxis-gate-sepolia
A="--elf $ELF --consensus-rpc https://lodestar-sepolia.chainsafe.io --execution-rpc https://rpc.sepolia.ethpandaops.io --pool 0xeFAd70a0cB7dFa2c3833D6aDFF4FD90E8F36fB2a --seed 0xa22f5b18dcd0bd70e69904335ede011dba866377e39427b9480185b177c1e158 --key /root/reh/redeem.secret --nonce 1453618396,1307126771,1014778993,1829184788"
log wait for the proving key
until grep -q "PK OK\|PK BAD" /root/reh/pk.log 2>/dev/null; do sleep 30; done
grep -q "PK OK" /root/reh/pk.log || { echo "DONE pk bad"; exit 1; }
log execute until the burn is finalized
ok=0
for i in $(seq 1 40); do
  $H execute $A > /root/reh/exec.out 2>&1; rc=$?
  grep -v "^\s*$" /root/reh/exec.out | tail -4 | cut -c1-300
  [ $rc = 0 ] && { ok=1; break; }; sleep 60
done
[ $ok = 1 ] || { echo "DONE execute never passed"; exit 1; }
log groth16 proof under the ceremony key
mkdir -p /root/proof-reh && cd /root/proof-reh && $H groth16 $A --other-groth16-key 2>&1 | grep -v "^\s*$" | tail -12 | cut -c1-300
[ -f /root/proof-reh/gate-groth16.proof.json ] || { echo "DONE no proof"; exit 1; }
log export
(cd /root/sp1-port/crates/recursion/gnark-ffi/go && go build -o /root/proof-reh/export ./export) || { echo "DONE export build failed"; exit 1; }
python3 -I -c '
import json
g=json.load(open("gate-groth16.proof.json"))["proof"]["Groth16"]
json.dump({"public_inputs":g["public_inputs"]},open("public_inputs.json","w"),indent=1); open("raw.hex","w").write(g["raw_proof"])
print("public inputs", g["public_inputs"])' && ./export $C/groth16_vk.bin raw.hex > export-proof.txt && wc -l export-proof.txt
echo "DONE proof run ended"
