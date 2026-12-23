#!/bin/bash
cd /root/reh
python3 -I -c "
import json; p=dict(l.split()[0:2] for l in open('nonce.txt') if l.startswith('PUBLIC')); json.dump({'public_inputs':[p[f'PUBLIC{i}'] for i in range(5)]}, open('statement.json','w'))"
T=/root/src/taxis/target/release/taxis; VK=/root/.sp1/circuits/8023db1a697598a2-groth16-dev/groth16_vk.bin
for k in 0 1; do
  m=$([ $k = 0 ] && echo 388a360E2028Ec0561b44310f4B0838f8d6D6876 || echo 96e215C83E88b031cB53a15bFE211254c025DAA0)
  ( s=$(date +%s); $T seed --level 112 --genone $k --maker $m --pool-header /root/header.hex --vk-bin $VK statement.json a22f5b18dcd0bd70e69904335ede011dba866377e39427b9480185b177c1e158 m$k.lock > m$k.out 2> m$k.err; echo "exit $? secs $(( $(date +%s) - s ))" >> m$k.out ) &
done
wait; echo ALL DONE > makers.done
