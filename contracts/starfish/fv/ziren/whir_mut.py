#!/usr/bin/env python3
"""Source mutation of the generated streaming WHIR tail (CompiledWhirVerifier.yul): is every check it makes needed by the tests?

1. On a node where run.sh deployed the build, the honest flow is traced: each step's input to the tail (verifySegment) is captured.
2. Tampered segment inputs: for each segment, single changes on every byte range it reads (a chunk field +1 mod p, a chunk hash
   bit, a carried byte, a resumed-state byte). The pinned tail must refuse each one (any it accepts is reported as unread and dropped).
3. Mutants: one textual change of the Yul each (a guard turned off, a loop bound or grind lowered, an index mask narrowed, a Merkle
   level dropped or its sides swapped, plus/minus/times swapped), compiled the generator's way (compile_yul, optimizer 'full',
   runs as native.json says) and deployed. A mutant is killed if it refuses an honest segment, returns another state for one, or
   accepts any tampered input. A survivor is printed with its diff for review: equivalent, or a check the tests do not reach.

usage: whir_mut.py BUILD FIXTURE MEASURED.json RPC SOLC OUTDIR [MUTANTS] [TAMPERS_PER_SEGMENT]
"""
import json, os, random, re, sys, time
from pathlib import Path
from stream import Node, Stream, P, word, sel

B, W, MEAS, RPC, SOLC, OUT = sys.argv[1:7]
NMUT = int(sys.argv[7]) if len(sys.argv) > 7 else 120
NT = int(sys.argv[8]) if len(sys.argv) > 8 else 40
OUT = Path(OUT); OUT.mkdir(parents=True, exist_ok=True)
from compile import compile_yul  # GEN on sys.path via stream
node = Node(RPC); S = Stream(node, B, W, MEAS); two = json.load(open(MEAS))
manifest = json.load(open(Path(B) / 'native.json'))
whir = two['whir_address']; L = S.layout['context_bytes']; N = S.n
rng = random.Random(20261208)

def trace_input(to, data, target):
    t = node.rpc('debug_traceCall', [{'from': node.accounts[0], 'to': to, 'data': '0x' + data.hex(), 'gas': hex(16_777_216)}, 'latest',
                                     {'tracer': 'callTracer'}], 1800)['result']
    found = []
    def walk(fr):
        if fr.get('to', '').lower() == target.lower(): found.append(bytes.fromhex(fr['input'][2:]))
        for c in fr.get('calls', []) or []: walk(c)
    walk(t); assert len(found) == 1, len(found); return found[0]

# 1. Honest segment inputs.
ok, out = node.call(S.entry, S.begin_data(S.packet, S.digest)); assert ok
st = S.begin_state(out); snap = node.snapshot()
assert int(node.send(S.entry, S.begin_data(S.packet, S.digest))['status'], 16) == 1
seg_in = []
seg_in = [trace_input(S.entry, S.begin_data(S.packet, S.digest), whir)] if S.first else []   # a merged build runs segment 0 inside begin
for k in range(S.first, N):
    data = S.step_data(k, st, S.chunk(S.packet, k))
    seg_in.append(trace_input(S.entry, data, whir))
    ok, out = node.call(S.entry, data); assert ok
    assert int(node.send(S.entry, data)['status'], 16) == 1
    if k + 1 < N: st = S.state_of(out, k + 1)
node.revert(snap)
def run_seg(addr, inp):
    # The answer and, for a refusal, its revert data: a mutant that refuses at another check than the pinned tail is told apart.
    return node.call(addr, inp, 16_777_216)
honest_out = [run_seg(whir, x) for x in seg_in]
assert all(o[0] for o in honest_out), honest_out

# 2. Tampered inputs. Segment input: selector, offset, closing, length, context (L, padded), k, resume bytes.
CTX = 100; padded = (L + 31) // 32 * 32
tampers = []; dfs_cands = []
for k, stp in enumerate(S.steps):
    base = seg_in[k]; cand = []
    for at, _, nb, _ in stp['fields']:
        for _ in range(4):
            i = at + 4 * rng.randrange(nb // 4); q = bytearray(base); v = int.from_bytes(q[CTX + i:CTX + i + 4], 'little')
            q[CTX + i:CTX + i + 4] = ((v + 1) % P).to_bytes(4, 'little'); cand.append((k, f'field ctx {i}', bytes(q)))
    for at, cnt, _ in stp['hashes']:
        for _ in range(4):
            i = at + 32 * rng.randrange(cnt) + rng.randrange(32); q = bytearray(base); q[CTX + i] ^= 1 << rng.randrange(8)
            cand.append((k, f'hash ctx {i}', bytes(q)))
    for at, o, n in stp['carried']:
        for _ in range(3):
            i = at + rng.randrange(n); q = bytearray(base); q[CTX + i] ^= 1 << rng.randrange(8); cand.append((k, f'carried ctx {i}', bytes(q)))
    dfs = stp.get('dfs')
    if dfs:
        # The segment's multiproof region [count][hint words][siblings]: every hint byte, the count, a sample of siblings (flipped, zeroed,
        # replaced by the next one), the stream shifted by a word. These are always kept (they are not cut to NT).
        a0 = dfs['at']; hb, hw = dfs['hint_bytes'], dfs['hint_words']; words = int.from_bytes(base[CTX + a0:CTX + a0 + 32], 'big')
        s0 = a0 + 32 + 32 * hw
        def put(q, off, data): q[CTX + off:CTX + off + len(data)] = data
        for delta in (1, -1):
            q = bytearray(base); put(q, a0, (words + delta).to_bytes(32, 'big')); dfs_cands.append((k, f'dfs count {delta:+d}', bytes(q)))
        for i in range(hb):
            q = bytearray(base); q[CTX + a0 + 32 + i] ^= 1 << rng.randrange(8); dfs_cands.append((k, f'dfs hint byte {i}', bytes(q)))
        for i in rng.sample(range(words), min(words, 120)):
            q = bytearray(base); q[CTX + s0 + 32 * i + rng.randrange(32)] ^= 1 << rng.randrange(8); dfs_cands.append((k, f'dfs sibling {i} bit', bytes(q)))
        for i in rng.sample(range(words - 1), min(words - 1, 40)):
            q = bytearray(base); put(q, s0 + 32 * i, bytes(32)); dfs_cands.append((k, f'dfs sibling {i} zeroed', bytes(q)))
            q = bytearray(base); put(q, s0 + 32 * i, base[CTX + s0 + 32 * (i + 1):CTX + s0 + 32 * (i + 2)]); dfs_cands.append((k, f'dfs sibling {i} := next', bytes(q)))
        q = bytearray(base); put(q, s0, base[CTX + s0 + 32:CTX + s0 + 32 * words] + bytes(32)); dfs_cands.append((k, 'dfs stream shifted', bytes(q)))
    R = stp['resume_bytes']
    for _ in range(min(6, R)):
        i = rng.randrange(R); q = bytearray(base); q[CTX + padded + 32 + i] ^= 1 << rng.randrange(8); cand.append((k, f'resume {i}', bytes(q)))
    rng.shuffle(cand); tampers += cand[:NT]
tampers += dfs_cands
# Targeted: every literal calldata offset the tail reads, in the segment whose read set holds it; one canonical change (+1 on the
# LE32 lane there, or a bit flip if it is not a canonical lane) and one non-canonical lane (v + p) each, so every check that reads
# a fixed offset is reached by an input it must refuse.
yul_text = open(Path(B) / 'CompiledWhirVerifier.yul').read()
reads = [set() for _ in range(N)]
for k, stp in enumerate(S.steps):
    for at, _, n in stp['carried']: reads[k].update(range(at, at + n))
    for at, _, nb, _ in stp['fields']: reads[k].update(range(at, at + nb))
    for at, cnt, _ in stp['hashes']: reads[k].update(range(at, at + 32 * cnt))
    if stp.get('dfs'): reads[k].update(range(stp['dfs']['at'], stp['dfs']['at'] + 32 * stp['dfs']['slots']))
for K in sorted({int(x) for x in re.findall(r'calldataload\((\d+)\)', yul_text)}):
    i = K - CTX
    for k in range(N):
        if i in reads[k] and i + 4 <= L:
            base = seg_in[k]; v = int.from_bytes(base[K:K + 4], 'little')
            q = bytearray(base)
            if v < P: q[K:K + 4] = ((v + 1) % P).to_bytes(4, 'little')
            else: q[K] ^= 1
            tampers.append((k, f'literal {K} changed', bytes(q)))
            if v < P and v + P < 2**32:
                q = bytearray(base); q[K:K + 4] = (v + P).to_bytes(4, 'little'); tampers.append((k, f'literal {K} non-canonical', bytes(q)))
# Q6 corpus gap (found 2026-12-09): the random picks above rarely reach (a) the LAST query of each Merkle loop (a mutant that checks one
# query fewer survived), (b) the ABI and length words of the segment call, (c) the carried sponge state the tail range-checks. Targeted:
# a path bit (first and last sibling) and a leaf byte of the first and last query of every Merkle loop, the offset word, the length word,
# a trailing word and a truncation of the segment call, and the carried pending-length / left words set out of range.
def forward_stub(node, solc, real, out):
    """A contract that forwards every call to the real closing module unchanged (a different code hash, the same answers)."""
    import subprocess
    src = f'''object "S" {{ code {{ datacopy(0, dataoffset("r"), datasize("r")) return(0, datasize("r")) }}
object "r" {{ code {{ calldatacopy(0,0,calldatasize())
 if iszero(staticcall(gas(), {real}, 0, calldatasize(), 0, 0)) {{ returndatacopy(0,0,returndatasize()) revert(0,returndatasize()) }}
 returndatacopy(0,0,returndatasize()) return(0,returndatasize()) }} }} }}'''
    p = out / 'forward-stub.yul'; p.write_text(src)
    r = subprocess.run([solc, '--strict-assembly', '--bin', str(p)], capture_output=True, text=True); assert r.returncode == 0, r.stderr
    rec = node.send(None, bytes.fromhex(r.stdout.strip().splitlines()[-1]), 5_000_000); assert int(rec['status'], 16) == 1
    return rec['contractAddress']
def seg_of(offset):
    for kk, stp in enumerate(S.steps):
        if any(a <= offset < a + 32 * c for a, c, _ in stp['hashes']) or any(a <= offset < a + nb for a, _, nb, _ in stp['fields']): return kk
loop_re = re.compile(r'for \{ let q:=0 \} lt\(q,(\d+)\) \{ q:=add\(q,1\) \} \{\n\s+merkle(\d+)\(add\((\d+),mul\(q,(\d+)\)\),(\d+),add\((\d+),mul\(q,(\d+)\)\)')
for m in loop_re.finditer(yul_text):
    n, lev, leaf0, leafsz, _, path0, pathsz = map(int, m.groups()); kk = seg_of(path0)
    if kk is None: continue
    for q in sorted({0, n - 1}):
        for lvl in (0, lev - 1):
            i = path0 + q * pathsz + 32 * lvl + 5; b = bytearray(seg_in[kk]); b[i] ^= 1; tampers.append((kk, f'merkle{lev} q{q}/{n} path level {lvl}', bytes(b)))
        i = leaf0 + q * leafsz + 1; b = bytearray(seg_in[kk]); b[i] ^= 1; tampers.append((kk, f'merkle{lev} q{q}/{n} leaf byte', bytes(b)))
fwd = forward_stub(node, SOLC, two['closing_module_address'], OUT)
for kk in range(N):
    b = bytearray(seg_in[kk]); b[0] ^= 1; tampers.append((kk, 'selector word', bytes(b)))
    b = bytearray(seg_in[kk]); b[36:68] = bytes(12) + bytes.fromhex(fwd[2:]); tampers.append((kk, 'closing = forwarding stub (other code hash)', bytes(b)))
    b = bytearray(seg_in[kk]); b[4:36] = (96).to_bytes(32, 'big'); tampers.append((kk, 'abi offset word', bytes(b)))
    b = bytearray(seg_in[kk]); b[68:100] = (int.from_bytes(b[68:100], 'big') + 1).to_bytes(32, 'big'); tampers.append((kk, 'length word +1', bytes(b)))
    tampers.append((kk, 'trailing word', seg_in[kk] + bytes(32))); tampers.append((kk, 'truncated 1', seg_in[kk][:-1]))
for m in re.finditer(r'calldatacopy\(256,(\d+),288\)', yul_text):
    off = int(m.group(1))
    for kk in range(N):
        if len(seg_in[kk]) > off + 288:
            for lab, o, v in (('pending length 100', 32, 100), ('pending length 2^255', 32, 2**255), ('left 9', 64, 9), ('left 2^255', 64, 2**255)):
                b = bytearray(seg_in[kk]); b[off + o:off + o + 32] = v.to_bytes(32, 'big'); tampers.append((kk, f'carried {lab} at {off}', bytes(b)))
unread = []
kept = []
for k, label, q in tampers:
    ok, out = run_seg(whir, q)
    # A non-final segment returns the next resume state; a change it does not check can still change that state (then the next
    # segment or the entry's record refuses it). Count a tamper as refused here only if it reverts or returns another state.
    if ok and out == honest_out[k][1]: unread.append((k, label))
    else: kept.append((k, label, q))
kept_ref = [run_seg(whir, q) for _, _, q in kept]
print(f'{len(kept)} tampered segment inputs; {len(unread)} give the honest output unchanged (unread): {unread[:10]}', flush=True)

# 3. Mutants.
yul = open(Path(B) / 'CompiledWhirVerifier.yul').read()
lines = yul.split('\n')
sites = []
for n, ln in enumerate(lines):
    for mo in re.finditer(r'\bif ((?:iszero|or|and|lt|gt|eq|xor|not)\((?:[^{}]*)\)) \{ *(?:fail|mstore\(0,shl\(224|revert)', ln):
        sites.append(('guard off', n, mo.start(1), mo.end(1), '0'))
    for mo in re.finditer(r'lt\(q,(\d+)\)', ln): sites.append(('loop bound -1', n, mo.start(1), mo.end(1), str(int(mo.group(1)) - 1)))
    for mo in re.finditer(r'grind\((\d+),', ln): sites.append(('grind lowered', n, mo.start(1), mo.end(1), str(int(mo.group(1)) - 1)))
    for mo in re.finditer(r'and\(word\(\),(\d+)\)', ln): sites.append(('mask halved', n, mo.start(1), mo.end(1), str(int(mo.group(1)) >> 1)))
    if 'h:=keccak256(0,64) }' in ln and ln.lstrip().startswith('{ let side'): sites.append(('merkle level dropped', n, 0, len(ln), ''))
    if 'mstore(side,h) mstore(xor(side,32)' in ln:
        i = ln.index('mstore(side,h) mstore(xor(side,32)'); sites.append(('merkle sides swapped', n, i, i + len('mstore(side,h) mstore(xor(side,32)'),
                                                                        'mstore(xor(side,32),h) mstore(side'))
    for mo in re.finditer(r'\b(plus|minus)\(', ln): sites.append(('plus/minus swapped', n, mo.start(1), mo.end(1), 'minus' if mo.group(1) == 'plus' else 'plus'))
    for mo in re.finditer(r'\btimes\(', ln): sites.append(('times -> plus', n, mo.start(), mo.start() + 5, 'plus'))
    for mo in re.finditer(r'\beq\(', ln):
        if 'function' not in ln: sites.append(('eq -> lt', n, mo.start(), mo.start() + 2, 'lt'))
by = {}
for s in sites: by.setdefault(s[0], []).append(s)
print('mutation sites:', {k: len(v) for k, v in by.items()}, flush=True)
# Every guard and every grind/loop/mask site, then a sample of the rest, up to NMUT.
must = [s for k in ('guard off', 'grind lowered', 'loop bound -1', 'mask halved', 'merkle sides swapped') for s in by.get(k, [])]
rest = [s for s in sites if s not in must]
rng.shuffle(must); rng.shuffle(rest)
chosen = (must + rest)[:NMUT]
runs = manifest.get('whir_optimizer_runs', 1); cache = OUT / 'cache'; cache.mkdir(exist_ok=True)
results = []; survivors = []; t0 = time.time()
for m, (kind, n, a, b, rep) in enumerate(chosen):
    ln = lines[n]; new = ln[:a] + rep + ln[b:]
    src = '\n'.join(lines[:n] + [new] + lines[n + 1:])
    try:
        built = compile_yul(SOLC, src, 'CompiledWhirVerifier', cache, manifest.get('yul_optimizer_policy', 'full'), 900, False, runs)
    except Exception as e:
        results.append(dict(kind=kind, line=n, verdict='does not compile')); continue
    rec = node.send(None, bytes.fromhex(built['bytecode']), 16_777_216)
    if int(rec['status'], 16) != 1: results.append(dict(kind=kind, line=n, verdict='does not deploy')); continue
    addr = rec['contractAddress']; why = None
    for k in range(N):
        o = run_seg(addr, seg_in[k])
        if o != honest_out[k]: why = f'honest segment {k} ' + ('refused' if not o[0] else 'returns another state'); break
    if not why:
        for (k, label, q), ref in zip(kept, kept_ref):
            if run_seg(addr, q) != ref: why = f'tamper ({k}, {label}) answered differently'; break
    if not why:
        # A weaker schedule (grind, query count, index mask) answers every proof the same; params.py, run on the mutant's Yul,
        # refuses any schedule that is not the claimed one.
        (OUT / 'mutant.yul').write_text(src)
        import subprocess
        r = subprocess.run([sys.executable, str(Path(__file__).parent / 'params.py'), str(OUT / 'mutant.yul'), str(Path(W) / 'compiled/program.json')],
                           capture_output=True, text=True)
        if r.returncode: why = 'params.py refuses its schedule'
    verdict = 'killed: ' + why if why else 'SURVIVED'
    results.append(dict(kind=kind, line=n + 1, before=ln.strip()[:200], after=new.strip()[:200], verdict=verdict))
    if not why: survivors.append(results[-1]); print('SURVIVOR', json.dumps(results[-1]), flush=True)
    if m % 10 == 0: print(f'{m}/{len(chosen)} {time.time() - t0:.0f}s survivors={len(survivors)}', flush=True)
summary = dict(mutants=len(results), killed=sum(r['verdict'].startswith('killed') for r in results),
               not_compiling=sum(r['verdict'] == 'does not compile' for r in results), survivors=len(survivors),
               tampers=len(kept), unread_tampers=unread, by_kind={k: sum(r['kind'] == k for r in results) for k in by}, seconds=round(time.time() - t0))
(OUT / 'whir-mut.json').write_text(json.dumps(dict(summary=summary, results=results), indent=1) + '\n')
print('SUMMARY', json.dumps(summary), flush=True)
print('SURVIVORS', json.dumps(survivors), flush=True)
