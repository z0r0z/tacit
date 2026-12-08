#!/usr/bin/env python3
"""Differential check: the streaming on-chain verifier (begin, then every step, each a transaction at the 16,777,216 cap on a local
Osaka node) against Ziren's native verifier (export_fixture verify-packet) on the honest proof and a tampered corpus. Every case is
run through both; any case where one accepts and the other refuses is a disagreement and is printed at once.

Corpus (seeded, reproducible):
  slots      every schema class (a field or hash path with list indices dropped): up to PER_CLASS slots, each field given a
             random nonzero delta, set to zero and written non-canonically (v + p), each hash given a random bit flip and zeroed
  header     a bit flip in each of the 38 header bytes
  edges      the first and last field and hash of every field run and hash run each step's chunk carries (chunk boundaries)
  unread     every per-chip cumulative sum (opened_values/.../local_cumulative_sum), which no verifier reads
  statement  the honest packet against every one-bit-flipped byte of the statement digest
  length     the packet truncated or extended at several points (sent untransported and unblanked)
  transport  the honest packet sent raw, zero-run and unblanked to begin; a flipped byte in begin's transported wire

usage: [SHARD=i/n] diff_corpus.py BUILD FIXTURE MEASURED.json RPC EXPORTER OUTDIR [PER_CLASS] [LIMIT]
"""
import json, random, sys, time
from pathlib import Path
from stream import Node, Stream, native, slots, klass, P, sel, word, pad

B, W, MEAS, RPC, EXP, OUT = sys.argv[1:7]
PER_CLASS = int(sys.argv[7]) if len(sys.argv) > 7 else 4
LIMIT = int(sys.argv[8]) if len(sys.argv) > 8 else 10**9
OUT = Path(OUT); OUT.mkdir(parents=True, exist_ok=True)
node = Node(RPC); S = Stream(node, B, W, MEAS)
pk, dg, nf, nh = S.packet, S.digest, S.nf, S.nh
FOFF = lambda ix: 38 + 4 * ix
HOFF = lambda ix: 38 + 4 * nf + 32 * ix
rng = random.Random(20261208)

cases = []   # (class, label, packet, digest, transport, blank)
def add(cls, label, p, d=dg, transport=True, blank=True): cases.append((cls, label, bytes(p), d, transport, blank))

def set_field(p, ix, v): q = bytearray(p); q[FOFF(ix):FOFF(ix) + 4] = v.to_bytes(4, 'little'); return q
def get_field(p, ix): return int.from_bytes(p[FOFF(ix):FOFF(ix) + 4], 'little')

all_slots = slots(S.program['schema'])
by_class = {}
for kind, ix, path in all_slots: by_class.setdefault((kind, klass(path)), []).append(ix)
for (kind, cls), ixs in sorted(by_class.items()):
    for ix in rng.sample(ixs, min(len(ixs), PER_CLASS)):
        if kind == 'f':
            v = get_field(pk, ix)
            add('slot:' + cls, f'f{ix} +delta', set_field(pk, ix, (v + rng.randrange(1, P)) % P))
            if v != 0: add('slot:' + cls, f'f{ix} =0', set_field(pk, ix, 0))
            if v + P < 2**32: add('slot:' + cls, f'f{ix} non-canonical', set_field(pk, ix, v + P))
        else:
            q = bytearray(pk); b = rng.randrange(256); q[HOFF(ix) + b // 8] ^= 1 << (b % 8); add('slot:' + cls, f'h{ix} bit{b}', q)
            q = bytearray(pk); q[HOFF(ix):HOFF(ix) + 32] = bytes(32)
            if q != bytearray(pk): add('slot:' + cls, f'h{ix} zeroed', q)
for i in range(38):
    q = bytearray(pk); q[i] ^= 1 << rng.randrange(8); add('header', f'byte{i}', q)
for k, st in enumerate(S.steps):
    for _, _, nb, first in st['fields']:
        for ix in {first, first + nb // 4 - 1}:
            add(f'edge:step{k}:field', f'f{ix}', set_field(pk, ix, (get_field(pk, ix) + 1) % P))
    for _, cnt, first in st['hashes']:
        for ix in {first, first + cnt - 1}:
            q = bytearray(pk); q[HOFF(ix) + 31] ^= 1; add(f'edge:step{k}:hash', f'h{ix}', q)
    # The field just before and just after each run (owned by begin or another chunk).
    for _, _, nb, first in st['fields']:
        for ix in (first - 1, first + nb // 4):
            if 0 <= ix < nf: add(f'edge:step{k}:neighbour', f'f{ix}', set_field(pk, ix, (get_field(pk, ix) + 1) % P))
for kind, ix, path in all_slots:
    if kind == 'f' and 'local_cumulative_sum' in path:
        add('unread:local_cumulative_sum', f'f{ix}', set_field(pk, ix, (get_field(pk, ix) + rng.randrange(1, P)) % P))
for i in range(32):
    d = bytearray(dg); d[i] ^= 1 << rng.randrange(8); add('statement', f'digest byte{i}', pk, bytes(d))
for cut in (1, 4, 32, 33, 1000, len(pk) // 2):
    add('length', f'truncated {cut}', pk[:-cut], dg, False, False)
for ext in (b'\0', b'\0' * 4, b'\x01' * 32):
    add('length', f'extended {len(ext)}', pk + ext, dg, False, False)
add('transport', 'raw, blanked', pk, dg, False, True)
add('transport', 'zero-run, unblanked', pk, dg, True, False)
add('transport', 'raw, unblanked', pk, dg, False, False)
rng.shuffle(cases)
cases = cases[:LIMIT]
import os
shard, shards = map(int, os.environ.get('SHARD', '0/1').split('/'))
cases = cases[shard::shards]
print(f'{len(cases)} cases in {len(set(c[0] for c in cases))} classes; build {B}', flush=True)

honest_s = S.run(pk, dg); honest_n = native(EXP, W, pk, OUT)
print('honest:', honest_s, honest_n, flush=True)
assert honest_s == ('accepted', 'verified') and honest_n[0] == 'accept'

# Wire-level: flip a byte of begin's transported wire (not a packet change; the decoded packet must be refused or be the honest one).
wire_cases = []
data = S.begin_data(pk, dg)
for _ in range(40):
    i = rng.randrange(4 + 96, len(data)); q = bytearray(data); q[i] ^= 1 << rng.randrange(8); wire_cases.append(bytes(q))

rows = []; disagree = []; per_class = {}; t0 = time.time()
for n, (cls, label, p, d, transport, blank) in enumerate(cases):
    stage, why = S.run(p, d, transport, blank)
    nv, nwhy = native(EXP, W, p, OUT) if d == dg else ('reject', 'statement digest differs')
    on = stage == 'accepted'
    row = dict(cls=cls, label=label, onchain=stage, onchain_reason=why, native=nv, native_reason=nwhy)
    rows.append(row)
    with open(OUT / 'diff-rows.partial.jsonl', 'a') as f: f.write(json.dumps(row) + '\n')
    c = per_class.setdefault(cls, dict(cases=0, both_refuse=0, both_accept=0, disagree=0))
    c['cases'] += 1
    if on != (nv == 'accept'):
        c['disagree'] += 1; disagree.append(row); print('DISAGREEMENT', json.dumps(row), flush=True)
    elif on: c['both_accept'] += 1
    else: c['both_refuse'] += 1
    if n % 50 == 0: print(f'{n}/{len(cases)} {time.time() - t0:.0f}s disagreements={len(disagree)}', flush=True)

wire = dict(cases=len(wire_cases), refused=0, accepted=0)
for q in wire_cases:
    s = node.snapshot()
    try:
        ok, out = node.call(S.entry, q)
        if not ok: wire['refused'] += 1; continue
        # begin accepted a changed wire: it must have decoded the honest packet (same state as honest begin), else flag it.
        ok2, out2 = node.call(S.entry, data)
        if out == out2: wire['accepted'] += 1
        else: wire.setdefault('accepted_other_state', 0); wire['accepted_other_state'] += 1; print('WIRE: begin accepted a changed wire with a new state', flush=True)
    finally:
        node.revert(s)

summary = dict(cases=len(rows), disagreements=len(disagree), per_class=per_class, wire=wire,
               onchain_accepted=sum(r['onchain'] == 'accepted' for r in rows), native_accepted=sum(r['native'] == 'accept' for r in rows),
               entry=S.entry, steps=S.n, seconds=round(time.time() - t0))
(OUT / 'diff-rows.jsonl').write_text(''.join(json.dumps(r) + '\n' for r in rows))
(OUT / 'diff-summary.json').write_text(json.dumps(summary, indent=1) + '\n')
print('SUMMARY', json.dumps({k: v for k, v in summary.items() if k != 'per_class'}), flush=True)
print('DISAGREEMENTS', json.dumps(disagree), flush=True)
