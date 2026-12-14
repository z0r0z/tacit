#!/usr/bin/env python3
"""In-EVM test of the final-polynomial check of the generated WHIR tail: finalFolded[q] == Horner(finalPoly, finalBases[q]) for every final query q.

The check sits after a transcript whose challenges depend on the final polynomial, so a tamper of one coefficient in a real segment input fails earlier (the
final grind) and never reaches it; a source mutation of the check therefore survives the segment-input tamper corpus. This test takes the loop out of the
BUILD's CompiledWhirVerifier.yul (its memory addresses and trip count are read from the text) and runs it on its own:
  * honest data (random point below p, random coefficients, the folded values computed in Python): accepted;
  * one change each: a folded value +1 (every query index in turn, so the last one too), a changed coefficient, a swapped pair of coefficients, a base point
    of p or above (non-canonical): refused;
  * mutants: the equality guard off, the range guard off, the loop bound one lower: each must be refused by the harness' honest runs or accept a change.

usage: final_poly_evm.py BUILD SOLC RPC [SEED]   (GEN = the generator's native directory)
"""
import importlib.util, os, random, re, sys, tempfile
from pathlib import Path

sys.dont_write_bytecode = True
GEN = Path(os.environ['GEN']); sys.path.insert(0, str(GEN))
from stream import Node, word  # noqa: E402

BUILD, SOLC, RPC = sys.argv[1:4]
rng = random.Random(int(sys.argv[4]) if len(sys.argv) > 4 else 1)
spec = importlib.util.spec_from_file_location('native_compile', GEN / 'compile.py'); G = importlib.util.module_from_spec(spec); spec.loader.exec_module(G)
P = 0x7f000001
yul = (Path(BUILD) / 'CompiledWhirVerifier.yul').read_text()
m = re.search(r'for \{ let q:=0 \} lt\(q,(\d+)\) \{ q:=add\(q,1\) \} \{\n\s+let x:=mload\(add\((\d+),mul\(q,32\)\)\)', yul)
assert m, 'final polynomial loop not found'
N, BASES = int(m.group(1)), int(m.group(2))
start = m.start(); body_at = yul.index('{', yul.index('{ q:=add(q,1) }', start) + 15); depth = 1; end = body_at + 1
while depth:
    depth += (yul[end] == '{') - (yul[end] == '}'); end += 1
block = yul[start:end]
POLY_END, POLY_AT = map(int, re.search(r'for \{ let src:=(\d+) \} gt\(src,(\d+)\)', block).groups())
FOLDED = int(re.search(r'mload\(add\((\d+),mul\(q,32\)\)\),horner', block).group(1))
POLY_AT, POLY_END = min(POLY_AT, POLY_END), max(POLY_AT, POLY_END)
CELLS = (POLY_END - POLY_AT) // 64
print(f'loop of {N} final queries; bases at {BASES}, folded values at {FOLDED}, {CELLS} coefficients at {POLY_AT}', flush=True)


def harness(text):
    return f'''object "T" {{
  code {{ datacopy(0,dataoffset("R"),datasize("R")) return(0,datasize("R")) }}
  object "R" {{ code {{
    function fail(selector) {{mstore(0,shl(224,selector)) revert(0,4)}}
    for {{ let i:=0 }} lt(i,{N}) {{ i:=add(i,1) }} {{
      mstore(add({BASES},shl(5,i)),calldataload(shl(5,i)))
      mstore(add({FOLDED},shl(5,i)),calldataload(add({32 * N},shl(5,i))))
    }}
    for {{ let j:=0 }} lt(j,{2 * CELLS}) {{ j:=add(j,1) }} {{ mstore(add({POLY_AT},shl(5,j)),calldataload(add({64 * N},shl(5,j)))) }}
    {text}
    mstore(0,1) return(0,32)
  }} }}
}}'''


node = Node(RPC); cache = Path(tempfile.mkdtemp())


def deploy(text):
    built = G.compile_yul(SOLC, harness(text), 'T', cache, 'full', 900, True, 1)
    rec = node.send(None, bytes.fromhex(built['bytecode']), 16_000_000); assert int(rec['status'], 16) == 1
    return rec['contractAddress']


def pack(v):   # the tail's cell layout of one E5 coefficient (five 32-bit lanes)
    l = [(v >> (32 * i)) & 0xffffffff for i in range(5)]
    return word(l[0] | l[1] << 64 | l[2] << 128 | l[3] << 192) + word(l[4])


def evaluate(coeffs, x):
    return sum((sum(((c >> (32 * i)) & 0xffffffff) * pow(x, k, P) for k, c in enumerate(coeffs)) % P) << (32 * i) for i in range(5))


def case():
    xs = [rng.randrange(P) for _ in range(N)]
    cs = [sum(rng.randrange(P) << (32 * i) for i in range(5)) for _ in range(CELLS)]
    return dict(xs=xs, cs=cs, folded=[evaluate(cs, x) for x in xs])


def data(c, xs=None, cs=None, folded=None):
    xs = c['xs'] if xs is None else xs; cs = c['cs'] if cs is None else cs; folded = c['folded'] if folded is None else folded
    return b''.join(word(x) for x in xs) + b''.join(word(f) for f in folded) + b''.join(pack(v) for v in cs)


def accepted(addr, c, **kw):
    ok, out = node.call(addr, data(c, **kw), 16_000_000)
    return ok and out == word(1)


cases = [case() for _ in range(40)]
negs = []
for c in cases:
    for q in range(N):
        f = list(c['folded']); f[q] ^= 1; negs.append((c, dict(folded=f)))   # every query, the last one included
    cs = list(c['cs']); k = rng.randrange(CELLS); cs[k] ^= 1 << (32 * rng.randrange(5)); negs.append((c, dict(cs=cs)))
    cs = list(c['cs']); a, b = rng.sample(range(CELLS), 2); cs[a], cs[b] = cs[b], cs[a]
    if cs != c['cs']: negs.append((c, dict(cs=cs)))
    q = rng.randrange(N); xs = list(c['xs']); xs[q] = xs[q] + P   # non-canonical point with the folded value of the reduced one
    if xs[q] < 1 << 32: negs.append((c, dict(xs=xs)))
    xs = list(c['xs']); xs[q] = P; f = list(c['folded']); f[q] = evaluate(c['cs'], 0); negs.append((c, dict(xs=xs, folded=f)))
print(f'{len(cases)} honest cases, {len(negs)} changed cases', flush=True)


def evaluate_all(addr):
    return [i for i, c in enumerate(cases) if not accepted(addr, c)], [i for i, (c, kw) in enumerate(negs) if accepted(addr, c, **kw)]


hr, bad = evaluate_all(deploy(block))
print(f'pinned loop: honest refused {len(hr)}, changed cases accepted {len(bad)}', flush=True)
assert not hr and not bad
mutants = [('loop bound -1', block.replace(f'lt(q,{N})', f'lt(q,{N - 1})', 1))]
for g in re.finditer(r'if (?:iszero\(lt\(x,\d+\)\)|iszero\(eq\(mload\(add\(\d+,mul\(q,32\)\)\),horner\)\)) \{[^}]*\}', block):
    mutants.append((f'guard off: {g.group(0)[:60]}', block.replace(g.group(0), 'if 0 {}', 1)))
survivors = []
for name, text in mutants:
    hr, bad = evaluate_all(deploy(text))
    verdict = 'killed (honest refused)' if hr else 'killed (change accepted)' if bad else 'SURVIVED'
    print(f'{name} -> {verdict}', flush=True)
    if verdict == 'SURVIVED': survivors.append(name)
print('SUMMARY', {'cases': len(cases), 'changed': len(negs), 'mutants': len(mutants), 'survivors': len(survivors)}, flush=True)
sys.exit(1 if survivors else 0)
