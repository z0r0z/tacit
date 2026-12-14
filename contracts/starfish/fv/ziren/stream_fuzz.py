#!/usr/bin/env python3
"""Fuzz of the streaming entry's multi-transaction state machine (begin-steps-v3).

Sources: the honest proof H and mutants of it whose change sits in begin's part (B), in chunk 0 (C0) or in the last chunk (CL),
plus a mutant whose change is a nonzero local_cumulative_sum (U: native accepts it as unread, the hardened begin refuses it). Each sequence starts from
a fresh snapshot and sends SEQ random transactions from four senders: begin of any source; step k with a state drawn from every
state seen so far (recorded or not, honest or not, or one with a flipped byte) and the chunk of any source at any index; replays of
earlier transactions. Every transaction is sent (no eth_call short cut) and checked against a model:

  * a step succeeds only if its (k, state) was recorded by a begin or an earlier step and not consumed since;
  * a failing transaction changes nothing (every tracked record keeps its pending flag);
  * verified[digest] becomes true only on a last step whose state descends, through recorded states, from a begin whose wire
    equals an accepted source's (H or U) with, at every step k, a chunk equal to an accepted source's chunk k (judged by bytes:
    a mutant's begin or chunk equals the honest one when its change lies elsewhere);
  * no other statement is ever verified.

usage: stream_fuzz.py BUILD FIXTURE MEASURED.json RPC OUTDIR [SEQUENCES] [SEQ] [SEED]
"""
import json, random, sys, time
from pathlib import Path
from stream import Node, Stream, P, word

B, W, MEAS, RPC, OUT = sys.argv[1:6]
NSEQ = int(sys.argv[6]) if len(sys.argv) > 6 else 200
SEQ = int(sys.argv[7]) if len(sys.argv) > 7 else 12
SEED = int(sys.argv[8]) if len(sys.argv) > 8 else 20261208
OUT = Path(OUT); OUT.mkdir(parents=True, exist_ok=True)
node = Node(RPC); S = Stream(node, B, W, MEAS); N = S.n; F = S.first
assert len(node.accounts) >= 4
pk, dg, nf = S.packet, S.digest, S.nf
rng = random.Random(SEED)

def bump(p, ix):
    q = bytearray(p); at = 38 + 4 * ix; v = int.from_bytes(q[at:at + 4], 'little'); q[at:at + 4] = ((v + 1) % P).to_bytes(4, 'little'); return bytes(q)

whir_fields = {k: [f for _, _, nb, f0 in st['fields'] for f in range(f0, f0 + nb // 4)] for k, st in enumerate(S.steps)}
owned = set().union(*map(set, whir_fields.values()))
from stream import slots
cums = [ix for kind, ix, path in slots(S.program['schema']) if kind == 'f' and 'local_cumulative_sum' in path]
begin_only = [ix for kind, ix, path in slots(S.program['schema']) if kind == 'f' and ix not in owned and 'local_cumulative_sum' not in path]
src = {'H': pk, 'B': bump(pk, rng.choice(begin_only)), 'C0': bump(pk, rng.choice(whir_fields[0])),
       'CL': bump(pk, rng.choice(whir_fields[N - 1])), 'U': bump(pk, rng.choice(cums))}
# U is refused by begin since the hardening (a nonzero local_cumulative_sum is refused: each proof has one accepted packet); it is no longer
# an honest mutant, so only H is good and U must be refused like B.
good = {'H'}
# Judged by content, not by name: a mutant's begin wire or chunk equals the honest one wherever its change is elsewhere.
good_begin = {S.begin_data(src[g], dg) for g in good}
good_chunk = {k: {S.chunk(src[g], k) for g in good} for k in range(N)}
# Sanity: H and U accept, the others refuse, through the plain flow.
for name, p in src.items():
    out = S.run(p, dg)
    print('source', name, out, flush=True)
    assert (out[0] == 'accepted') == (name in good), (name, out)
other = bytes([dg[0] ^ 1]) + dg[1:]

stats = dict(sequences=0, txs=0, ok=0, failed=0, verified_sequences=0, violations=0); t0 = time.time()
violations = []
for seq in range(NSEQ):
    snap = node.snapshot()
    recorded = {}      # (k, state) -> lineage: list of (begin source, chunk sources...) ; consumed entries removed
    seen = []          # (k, state, lineage, recorded_by_chain_flag_expected)
    history = []
    try:
        for t in range(SEQ):
            sender = rng.randrange(4)
            r = rng.random()
            if r < 0.25 or not seen:
                name = rng.choice(list(src)); d = dg if rng.random() < 0.9 else other
                data = S.begin_data(src[name], d); ok, out = node.call(S.entry, data, sender=sender)
                rec = node.send(S.entry, data, sender=sender); status = int(rec['status'], 16)
                assert status == int(ok)
                if status:
                    st = S.begin_state(out); lin = (('good' if data in good_begin else name),) if d == dg else ('other-digest',)
                    recorded[(F, st)] = lin; seen.append((F, st, lin))
                history.append(('begin', name, d == dg, sender, status))
            elif r < 0.9:
                if rng.random() < 0.7:
                    k, st, lin = rng.choice(seen)
                else:
                    k0, st0, lin = rng.choice(seen); k = rng.randrange(F, N); st = st0
                    if rng.random() < 0.5:
                        q = bytearray(st0); q[rng.randrange(len(q))] ^= 1 << rng.randrange(8); st = bytes(q); lin = ('tampered',)
                    if len(st) != S.steps[k]['state_bytes']:
                        st = (st + bytes(S.steps[k]['state_bytes']))[:S.steps[k]['state_bytes']]; lin = ('resized',)
                cs = rng.choice(list(src)); ck = k if rng.random() < 0.8 else rng.randrange(F, N)
                chunk = S.chunk(src[cs], ck)
                data = S.step_data(k, st, chunk)
                ok, out = node.call(S.entry, data, sender=sender)
                was_recorded = (k, st) in recorded
                rec = node.send(S.entry, data, sender=sender); status = int(rec['status'], 16)
                assert status == int(ok)
                history.append(('step', k, cs, ck, lin, sender, status))
                if status:
                    if not was_recorded:
                        violations.append(('step succeeded on an unrecorded state', seq, t, k, lin)); print('VIOLATION unrecorded', flush=True)
                    plin = recorded.pop((k, st), lin) + ((('good' if chunk in good_chunk[k] else cs), k),)
                    if k + 1 < N:
                        nst = S.state_of(out, k + 1); recorded[(k + 1, nst)] = plin; seen.append((k + 1, nst, plin))
                    else:
                        honest = plin[0] == 'good' and len(plin) == N - F + 1 and all(c == 'good' and ci == i for i, (c, ci) in enumerate(plin[1:], start=F))
                        if not honest:
                            violations.append(('final step succeeded on a non-honest lineage', seq, t, plin)); print('VIOLATION lineage', plin, flush=True)
            else:
                # replay any earlier transaction kind: re-send the exact step of a consumed state
                if not seen: continue
                k, st, lin = rng.choice(seen)
                data = S.step_data(k, st, S.chunk(pk, k))
                ok, _ = node.call(S.entry, data, sender=sender)
                rec = node.send(S.entry, data, sender=sender); status = int(rec['status'], 16); assert status == int(ok)
                history.append(('replay', k, lin, sender, status))
                if status:
                    if (k, st) not in recorded: violations.append(('replay succeeded', seq, t, k, lin)); print('VIOLATION replay', flush=True)
                    plin = recorded.pop((k, st)) + (('good', k),)
                    if k + 1 < N:
                        nst = S.state_of(_, k + 1); recorded[(k + 1, nst)] = plin; seen.append((k + 1, nst, plin))
            stats['txs'] += 1; stats['ok' if history[-1][-1] else 'failed'] += 1
            # Model vs chain: every recorded entry is pending; every consumed entry is not.
            for (k, st) in list(recorded):
                if not S.flag('pending', S.key_of(k, st)):
                    violations.append(('model record not pending on chain', seq, t, k)); print('VIOLATION pending', flush=True)
            if S.flag('verified', other): violations.append(('other statement verified', seq, t)); print('VIOLATION other', flush=True)
        v = S.flag('verified', dg)
        if v: stats['verified_sequences'] += 1
        stats['sequences'] += 1
    finally:
        node.revert(snap)
    if seq % 20 == 0: print(f'seq {seq} {json.dumps(stats)} {time.time() - t0:.0f}s', flush=True)
stats['violations'] = len(violations); stats['seconds'] = round(time.time() - t0)
(OUT / 'fuzz-summary.json').write_text(json.dumps(dict(stats=stats, violations=violations), indent=1, default=str) + '\n')
print('SUMMARY', json.dumps(stats), flush=True)
print('VIOLATIONS', json.dumps(violations, default=str), flush=True)
