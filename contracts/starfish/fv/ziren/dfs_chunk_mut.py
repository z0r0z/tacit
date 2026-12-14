#!/usr/bin/env python3
"""Single-change mutations of the depth-first payload of every step chunk (begin-steps-v4-dfs): each must be refused.

The honest flow is sent; before each step, the step is called (not sent) with the honest state and a chunk whose payload
(BE16 word count, hint bytes, sibling words) carries one change: a bit of the count, of every hint byte, of one bit in every
sibling word (a different bit per word), a zeroed word, a word replaced by its neighbour, two words swapped, the count one up or
down with the stream resized, the chunk one byte shorter or longer, and the other step's payload. A change the entry accepts is
printed (an accepted change is a second encoding of one proof, or a missing check) and fails the run.

usage: dfs_chunk_mut.py BUILD FIXTURE MEASURED.json RPC [SEED]
"""
import random, sys
from stream import Node, Stream, word
from two_step import begin_wire

B, W, MEAS, RPC = sys.argv[1:5]
seed = int(sys.argv[5]) if len(sys.argv) > 5 else 1
rng = random.Random(seed)
node = Node(RPC); S = Stream(node, B, W, MEAS)
assert S.dfs, 'build is not depth-first'
data = S.begin_data(S.packet, S.digest)
ok, out = node.call(S.entry, data); assert ok
rec = node.send(S.entry, data); assert int(rec['status'], 16) == 1
state = S.begin_state(out)
wire = begin_wire(S.packet, S.layout, S.nf, S.nh, True)   # begin's wire; in a merged build chunk 0 rides in begin
pays = S.payloads(S.packet); assert pays
total = accepted = 0
failures = []


def check(k, label, chunk):
    global total, accepted
    total += 1
    data = S.begin_with_chunk(wire, S.digest, chunk) if k < S.first else S.step_data(k, state, chunk)
    ok, out = node.call(S.entry, data)
    if ok:
        accepted += 1; failures.append((k, label)); print('ACCEPTED', k, label, flush=True)


for k in range(S.n):
    chunk = S.chunk(S.packet, k)
    d = S.steps[k].get('dfs')
    if d:
        pay = pays[k]; start = len(chunk) - len(pay)
        assert chunk[start:] == pay
        hb = d['hint_bytes']; words = int.from_bytes(pay[:2], 'big')
        stream = [pay[2 + hb + 32 * i:2 + hb + 32 * i + 32] for i in range(words)]
        head = chunk[:start]
        def rebuild(count, hints, sibs): return head + count.to_bytes(2, 'big') + hints + b''.join(sibs)
        hints = pay[2:2 + hb]
        for bit in range(16):
            b = bytearray(pay); b[bit // 8] ^= 1 << (bit % 8); check(k, f'count bit {bit}', head + bytes(b))
        for i in range(hb):
            for bit in (0, 3, 7):
                h = bytearray(hints); h[i] ^= 1 << bit; check(k, f'hint byte {i} bit {bit}', rebuild(words, bytes(h), stream))
        for i in range(words):
            w = bytearray(stream[i]); bit = rng.randrange(256); w[bit // 8] ^= 1 << (bit % 8)
            check(k, f'sibling {i} bit {bit}', rebuild(words, hints, stream[:i] + [bytes(w)] + stream[i + 1:]))
        for i in rng.sample(range(words), min(words, 200)):
            check(k, f'sibling {i} zeroed', rebuild(words, hints, stream[:i] + [bytes(32)] + stream[i + 1:]))
            if i + 1 < words and stream[i] != stream[i + 1]:
                check(k, f'sibling {i} := {i + 1}', rebuild(words, hints, stream[:i] + [stream[i + 1]] + stream[i + 1:]))
                sw = list(stream); sw[i], sw[i + 1] = sw[i + 1], sw[i]; check(k, f'swap {i},{i + 1}', rebuild(words, hints, sw))
        check(k, 'count + 1, one word more', rebuild(words + 1, hints, stream + [bytes(32)]))
        check(k, 'count - 1, one word less', rebuild(words - 1, hints, stream[:-1]))
        check(k, 'count + 1, same bytes', rebuild(words + 1, hints, stream))
        check(k, 'count - 1, same bytes', rebuild(words - 1, hints, stream))
        check(k, 'one byte shorter', chunk[:-1])
        check(k, 'one byte longer', chunk + b'\x00')
        check(k, 'payload dropped', head)
        check(k, 'empty payload count', head + (0).to_bytes(2, 'big') + hints)
        others = [j for j in pays if j != k]
        for j in others:
            check(k, f'payload of step {j}', head + pays[j])
    # advance with the honest chunk
    if k < S.first: continue
    dat = S.step_data(k, state, chunk)
    ok, out = node.call(S.entry, dat); assert ok, ('honest step refused', k, out)
    rec = node.send(S.entry, dat); assert int(rec['status'], 16) == 1
    if k + 1 < S.n: state = S.state_of(out, k + 1)
print('SUMMARY', {'cases': total, 'accepted': accepted, 'seed': seed}, flush=True)
sys.exit(1 if failures else 0)
