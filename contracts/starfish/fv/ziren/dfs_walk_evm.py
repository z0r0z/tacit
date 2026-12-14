#!/usr/bin/env python3
"""In-EVM test of the depth-first multiproof walk of the generated WHIR tail (dfsOrder, dfsLeaves, dfsWalk), with repeated query indices.

An honest proof almost never samples one index twice, so the tamper tests on a real proof cannot reach the repeated-index branches of the walk.
This test takes the four Yul functions out of the BUILD's CompiledWhirVerifier.yul and runs them in the EVM on random Merkle trees:
  * honest cases (small trees force repeated indices; larger ones do not): the walk must return the true root having read exactly the stream;
  * one change each (a hint byte, a stream bit, a leaf byte of any query, one index, two hints swapped, the stream one word short or long,
    a repeated index whose second leaf differs): the walk must revert or return another root or stop elsewhere than at the end of the stream;
  * mutants: every guard (`if ... { fail(..) }`) of the four functions turned off, one at a time; a mutant is killed when some honest case is
    refused or some changed case is accepted with the true root and the full stream read. Survivors are printed with the guard.

usage: dfs_walk_evm.py BUILD SOLC RPC [CASES] [SEED]   (GEN = the generator's native directory)
"""
import importlib.util, os, random, re, sys, tempfile
from pathlib import Path

sys.dont_write_bytecode = True
GEN = Path(os.environ['GEN']); sys.path.insert(0, str(GEN))
from stream import Node, word  # noqa: E402
import dfs_transport as D  # noqa: E402

BUILD, SOLC, RPC = sys.argv[1:4]
NCASES = int(sys.argv[4]) if len(sys.argv) > 4 else 300
rng = random.Random(int(sys.argv[5]) if len(sys.argv) > 5 else 1)
spec = importlib.util.spec_from_file_location('native_compile', GEN / 'compile.py'); G = importlib.util.module_from_spec(spec); spec.loader.exec_module(G)
yul = (Path(BUILD) / 'CompiledWhirVerifier.yul').read_text()
funcs = {n: G.block(yul, f'function {n}(') for n in ('dfsChain', 'dfsLeaves', 'dfsOrder', 'dfsWalk')}
indices_at = int(re.search(r'mload\(add\((\d+),shl\(5,q\)\)\)', funcs['dfsOrder']).group(1))
FAIL = 'function fail(selector) {mstore(0,shl(224,selector)) revert(0,4)}'
kh = D.kh


def harness(f):
    return f'''object "T" {{
  code {{ datacopy(0,dataoffset("R"),datasize("R")) return(0,datasize("R")) }}
  object "R" {{ code {{
    {FAIL}
    {f['dfsChain']}
    {f['dfsLeaves']}
    {f['dfsOrder']}
    {f['dfsWalk']}
    mstore(0x40,0x20000)
    let n := calldataload(0) let height := calldataload(32) let leafBytes := calldataload(64)
    let hintAt := calldataload(96) let leafAt := calldataload(128) let streamAt := calldataload(160)
    let prevN := calldataload(192)
    if prevN {{
      // an earlier tree of the same tail leaves its indices and leaf hashes in memory: replay one first
      calldatacopy({indices_at},calldataload(224),shl(5,prevN))
      dfsOrder(calldataload(256),prevN,height)
      dfsLeaves(calldataload(288),leafBytes,leafBytes,prevN)
      let p2, r2 := dfsWalk(prevN,calldataload(320))
    }}
    calldatacopy({indices_at},calldataload(352),shl(5,n))
    dfsOrder(hintAt,n,height)
    dfsLeaves(leafAt,leafBytes,leafBytes,n)
    let ptr, root := dfsWalk(n,streamAt)
    mstore(0,root) mstore(32,ptr) return(0,64)
  }} }}
}}'''


node = Node(RPC); cache = Path(tempfile.mkdtemp())


def deploy(f):
    built = G.compile_yul(SOLC, harness(f), 'T', cache, 'full', 900, True, 1)
    rec = node.send(None, bytes.fromhex(built['bytecode']), 16_000_000); assert int(rec['status'], 16) == 1
    return rec['contractAddress']


def tree(height, leaf_bytes):
    leaves = [bytes(rng.getrandbits(8) for _ in range(leaf_bytes)) for _ in range(1 << height)]
    levels = [[kh(x) for x in leaves]]
    for _ in range(height):
        prev = levels[-1]; levels.append([kh(prev[2 * i] + prev[2 * i + 1]) for i in range(len(prev) // 2)])
    return leaves, levels


def case(height, n):
    leaf_bytes = rng.choice((20, 40, 160))
    leaves, levels = tree(height, leaf_bytes)
    idx = [rng.randrange(1 << height) for _ in range(n)]
    if rng.random() < 0.5 and n > 2:   # force repeats
        for _ in range(rng.randrange(1, 3)): idx[rng.randrange(n)] = idx[rng.randrange(n)]
    hint = D.hints(idx, height)
    paths = [[levels[h][(i >> h) ^ 1] for h in range(height)] for i in idx]
    root, read = D.walk(hint, idx, [kh(leaves[i]) for i in idx], paths, height)
    assert root == levels[height][0]
    return dict(height=height, leaf_bytes=leaf_bytes, idx=idx, hints=b''.join(bytes(p) for p in hint), leaves=[leaves[i] for i in idx],
                stream=read, root=root, levels=levels)


def calldata(c, idx=None, hints=None, leaves=None, stream=None, prev=None):
    idx = c['idx'] if idx is None else idx; hints = c['hints'] if hints is None else hints
    leaves = c['leaves'] if leaves is None else leaves; stream = c['stream'] if stream is None else stream
    n = len(idx); lb = c['leaf_bytes']; HEAD = 384
    def section(base, idx, hints, leaves, stream):
        hint_blob = hints + bytes(32)
        idx_at = base; hint_at = idx_at + 32 * len(idx); leaf_at = hint_at + len(hint_blob); stream_at = leaf_at + sum(len(x) for x in leaves)
        body = b''.join(word(i) for i in idx) + hint_blob + b''.join(x.ljust(lb, b'\0')[:lb] for x in leaves) + b''.join(stream)
        return (idx_at, hint_at, leaf_at, stream_at), body
    (m_idx, hint_at, leaf_at, stream_at), body = section(HEAD, idx, hints, leaves, stream)
    pn, ph = 0, (0, 0, 0, 0); pbody = b''
    if prev:
        pn = len(prev['idx']); ph, pbody = section(HEAD + len(body), prev['idx'], prev['hints'], prev['leaves'], prev['stream'])
    head = word(n) + word(c['height']) + word(lb) + word(hint_at) + word(leaf_at) + word(stream_at) + word(pn) + word(ph[0]) + word(ph[1]) + word(ph[2]) + word(ph[3]) + word(m_idx)
    assert len(head) == HEAD
    return head + body + pbody, stream_at + 32 * len(stream)


def run(addr, c, **kw):
    data, end = calldata(c, **kw)
    ok, out = node.call(addr, data, 16_000_000)
    if not ok: return 'revert'
    return out[:32], int.from_bytes(out[32:64], 'big'), end


def accepted(addr, c, **kw):
    r = run(addr, c, **kw)
    return r != 'revert' and r[0] == c['root'] and r[1] == r[2]


cases = []
for _ in range(NCASES):
    h = rng.choice((3, 4, 5, 6, 8, 10)); n = rng.randrange(1, min(40, 4 << h) + 1)
    cases.append(case(h, n))
repeats = sum(len(set(c['idx'])) < len(c['idx']) for c in cases)


def changes(c):
    out = []
    n = len(c['idx'])
    if c['hints']:
        i = rng.randrange(len(c['hints'])); b = bytearray(c['hints']); b[i] ^= 1 << rng.randrange(8); out.append(('hint bit', dict(hints=bytes(b))))
    if n > 1:
        h = D.hints(c['idx'], c['height']); a, b2 = rng.sample(range(n), 2); h2 = list(h); h2[a], h2[b2] = h2[b2], h2[a]
        out.append(('two hints swapped', dict(hints=b''.join(bytes(p) for p in h2))))
        j = rng.randrange(n); idx2 = list(c['idx']); idx2[j] ^= 1 << rng.randrange(c['height']); out.append(('index changed', dict(idx=idx2)))
    if c['stream']:
        k = rng.randrange(len(c['stream'])); w = bytearray(c['stream'][k]); w[rng.randrange(32)] ^= 1 << rng.randrange(8)
        out.append(('stream bit', dict(stream=c['stream'][:k] + [bytes(w)] + c['stream'][k + 1:])))
        out.append(('stream one short', dict(stream=c['stream'][:-1])))
    out.append(('stream one long', dict(stream=c['stream'] + [bytes(32)])))
    j = rng.randrange(n); lv = list(c['leaves']); x = bytearray(lv[j]); x[rng.randrange(len(x))] ^= 1 << rng.randrange(8); lv[j] = bytes(x)
    out.append(('leaf byte', dict(leaves=lv)))
    seen = {}
    for q, i in enumerate(c['idx']):
        if i in seen:   # a repeated index whose later leaf differs
            lv = list(c['leaves']); x = bytearray(lv[q]); x[0] ^= 1; lv[q] = bytes(x); out.append(('repeated index, other leaf', dict(leaves=lv))); break
        seen[i] = q
    h = D.hints(c['idx'], c['height'])
    for p in range(len(h) - 1):
        if h[p][1] == 0xff:   # a repeated index: the hint lists the first query twice and drops the second, whose leaf then differs
            qa, qb = h[p][0], h[p + 1][0]; h2 = list(h); h2[p + 1] = (qa, h2[p + 1][1])
            lv = list(c['leaves']); x = bytearray(lv[qb]); x[0] ^= 1; lv[qb] = bytes(x)
            out.append(('repeated index: first query listed twice', dict(hints=b''.join(bytes(q) for q in h2), leaves=lv))); break
    # an earlier tree leaves a query's index and leaf hash behind at a position past this tree's queries; the hint names that position for
    # a query whose leaf then differs (it is never hashed): the range of the query number is what refuses it
    if n > 1 and len(set(c['idx'])) == n:
        j = rng.randrange(n); h = D.hints(c['idx'], c['height'])
        h2 = [(n if q == j else q, t) for q, t in h]
        pidx = c['idx'] + [c['idx'][j]]; pleaves = c['leaves'] + [c['leaves'][j]]; ph = D.hints(pidx, c['height'])
        ppaths = [[c['levels'][k][(i >> k) ^ 1] for k in range(c['height'])] for i in pidx]
        _, pstream = D.walk(ph, pidx, [kh(x) for x in pleaves], ppaths, c['height'])
        prev = dict(idx=pidx, hints=b''.join(bytes(q) for q in ph), leaves=pleaves, stream=pstream)
        forged = [x if q != j else bytes([x[0] ^ 1]) + x[1:] for q, x in enumerate(c['leaves'])]
        out.append(('stale filler past n', dict(hints=b''.join(bytes(q) for q in h2), leaves=forged, prev=prev)))
    return out


negs = [(c, name, kw) for c in cases for name, kw in changes(c)]
print(f'{len(cases)} cases ({repeats} with a repeated index), {len(negs)} changed cases', flush=True)


def evaluate(addr):
    honest_refused = [i for i, c in enumerate(cases) if not accepted(addr, c)]
    bad = [(name, i) for i, (c, name, kw) in enumerate(negs) if accepted(addr, c, **kw)]
    return honest_refused, bad


base = deploy(funcs)
hr, bad = evaluate(base)
print(f'pinned functions: honest refused {len(hr)}, changed cases accepted with the true root and the whole stream {len(bad)}', flush=True)
assert not hr and not bad, (hr[:5], bad[:5])
guards = []
for name, text in funcs.items():
    for m in re.finditer(r'if ([^{}]*?) \{ fail\(0x[0-9a-f]+\) \}', text):
        guards.append((name, m.group(0)))
print(f'{len(guards)} guards in the four functions', flush=True)
survivors = []
for name, g in guards:
    mutated = dict(funcs); mutated[name] = funcs[name].replace(g, re.sub(r'if .*? \{ fail', 'if 0 { fail', g, count=1), 1)
    if mutated[name] == funcs[name]: continue
    try: addr = deploy(mutated)
    except Exception as e: print('not compiling:', g[:80]); continue
    hr, bad = evaluate(addr)
    verdict = 'killed (honest refused)' if hr else 'killed (change accepted)' if bad else 'SURVIVED'
    print(f'{name}: {g[:90]!r} -> {verdict}', flush=True)
    if verdict == 'SURVIVED': survivors.append((name, g))
# The two checks of the sorted order that cover each other (no repeated or out-of-range query number; every number below n seen): each alone is
# redundant given the other, so a single mutant survives; both turned off must be caught.
pair = [g for name, g in survivors if name == 'dfsOrder']
if len(pair) == 2:
    mutated = dict(funcs)
    for g in pair: mutated['dfsOrder'] = mutated['dfsOrder'].replace(g, re.sub(r'if .*? \{ fail', 'if 0 { fail', g, count=1), 1)
    hr, bad = evaluate(deploy(mutated))
    print('both order checks off:', 'killed (change accepted)' if bad else 'killed (honest refused)' if hr else 'SURVIVED', flush=True)
    assert hr or bad, 'the two order checks are not covered by the cases'
print('SUMMARY', {'cases': len(cases), 'repeated': repeats, 'changed': len(negs), 'guards': len(guards), 'survivors': len(survivors)}, flush=True)
for name, g in survivors: print('SURVIVOR', name, g)
sys.exit(0)
