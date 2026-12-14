#!/usr/bin/env python3
"""Every byte of begin's transported wire flipped (bit BIT), through begin; each wire begin accepts is then driven through every
step with the honest chunks. Reports, per accepted flip: where in the wire it sits, whether begin's state equals the honest one
outside the running hash (state bytes 32..64 hash the consumed calldata, so any wire change moves them), and whether the
statement ends verified. A flip that completes with a state that differs beyond the running hash is a lead.

usage: [SHARD=i/n] [BIT=0] wire_scan.py BUILD FIXTURE MEASURED.json RPC OUTDIR
"""
import json, os, sys, time
from pathlib import Path
from stream import Node, Stream

B, W, MEAS, RPC, OUT = sys.argv[1:6]
OUT = Path(OUT); OUT.mkdir(parents=True, exist_ok=True)
shard, shards = map(int, os.environ.get('SHARD', '0/1').split('/')); bit = int(os.environ.get('BIT', '0'))
node = Node(RPC); S = Stream(node, B, W, MEAS)
data = S.begin_data(S.packet, S.digest)
ok, out = node.call(S.entry, data); assert ok
honest = S.begin_state(out)
WIRE0 = 4 + 96   # selector, offset, digest, length
log = open(OUT / f'wire-{shard}.jsonl', 'a'); t0 = time.time(); acc = 0
for n, i in enumerate(range(WIRE0 + shard, len(data), shards)):
    q = bytearray(data); q[i] ^= 1 << bit; q = bytes(q)
    ok, out = node.call(S.entry, q)
    if not ok: continue
    acc += 1; st = S.begin_state(out)
    row = dict(byte=i - WIRE0, same_state=st == honest, same_but_running_hash=st[:32] + st[64:] == honest[:32] + honest[64:])
    # Drive it: begin as a transaction, then every step with the honest chunks.
    s = node.snapshot()
    try:
        assert int(node.send(S.entry, q)['status'], 16) == 1
        cur = st; stage = 'accepted'
        for k in range(S.first, S.n):
            d = S.step_data(k, cur, S.chunk(S.packet, k)); ok2, o2 = node.call(S.entry, d)
            if not ok2: stage = f'step{k}: {o2}'; break
            assert int(node.send(S.entry, d)['status'], 16) == 1
            if k + 1 < S.n: cur = S.state_of(o2, k + 1)
        row['flow'] = stage; row['verified'] = S.verified(S.digest)
    finally:
        node.revert(s)
    print('ACCEPTED-BEGIN', json.dumps(row), flush=True); log.write(json.dumps(row) + '\n'); log.flush()
    if n % 2000 == 0: print(f'{n} {time.time() - t0:.0f}s accepted={acc}', flush=True)
print('SUMMARY', json.dumps(dict(shard=shard, bytes=len(range(WIRE0 + shard, len(data), shards)), accepted=acc, seconds=round(time.time() - t0))), flush=True)
