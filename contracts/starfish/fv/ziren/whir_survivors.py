#!/usr/bin/env python3
"""Reviews the survivors of a whir_mut run that no input tamper can kill. SURVIVORS.json is the SURVIVOR lines of its log as a JSON list.
Sections (SEC=ABCDE): A targeted proof tampers; B survivors against them; C fault injection after the transcript (final-polynomial check,
query points, canonical guard); D a stub that forwards to the real closing module and bends one answer (every tail returndata guard);
E equivalence of a redundant length guard.
usage: whir_survivors.py BUILD FIXTURE MEASURED.json RPC SOLC OUTDIR SURVIVORS.json
"""
import json, re, sys, subprocess, time, hashlib
from pathlib import Path
from stream import Node, Stream, P, word, sel, kh
B, W, MEAS, RPC, SOLC, OUT, SURV = sys.argv[1:8]
OUT = Path(OUT); OUT.mkdir(parents=True, exist_ok=True)
from compile import compile_yul
node = Node(RPC); S = Stream(node, B, W, MEAS); two = json.load(open(MEAS))
manifest = json.load(open(Path(B) / 'native.json'))
whir = two['whir_address']; closing_real = two['closing_module_address']; L = S.layout['context_bytes']; N = S.n
runs = manifest.get('whir_optimizer_runs', 1); policy = manifest.get('yul_optimizer_policy', 'full')
cache = OUT / 'cache'; cache.mkdir(exist_ok=True)
yul = open(Path(B) / 'CompiledWhirVerifier.yul').read(); lines = yul.split('\n')

def trace_input(to, data, target):
    t = node.rpc('debug_traceCall', [{'from': node.accounts[0], 'to': to, 'data': '0x' + data.hex(), 'gas': hex(16_777_216)}, 'latest', {'tracer': 'callTracer'}], 1800)['result']
    found = []
    def walk(fr):
        if fr.get('to', '').lower() == target.lower(): found.append(bytes.fromhex(fr['input'][2:]))
        for c in fr.get('calls', []) or []: walk(c)
    walk(t); assert len(found) == 1; return found[0]
ok, out = node.call(S.entry, S.begin_data(S.packet, S.digest)); assert ok
st = S.state_of(out, 0); snap = node.snapshot()
assert int(node.send(S.entry, S.begin_data(S.packet, S.digest))['status'], 16) == 1
seg = []
for k in range(N):
    data = S.step_data(k, st, S.chunk(S.packet, k)); seg.append(trace_input(S.entry, data, whir))
    ok, out = node.call(S.entry, data); assert ok
    assert int(node.send(S.entry, data)['status'], 16) == 1
    if k + 1 < N: st = S.state_of(out, k + 1)
node.revert(snap)
def run(addr, inp): return node.call(addr, inp, 16_777_216)
honest = [run(whir, x) for x in seg]; assert all(h[0] for h in honest)
print('segments', [len(x) for x in seg], 'honest ok', flush=True)

def deploy_src(src, name='x'):
    built = compile_yul(SOLC, src, 'CompiledWhirVerifier', cache, policy, 900, False, runs)
    rec = node.send(None, bytes.fromhex(built['bytecode']), 16_777_216); assert int(rec['status'], 16) == 1
    return rec['contractAddress']
def edit(src_lines, ln1, fn):  # ln1 1-based
    l = list(src_lines); l[ln1 - 1] = fn(l[ln1 - 1]); return '\n'.join(l)
def set_at(b, off, v): q = bytearray(b); q[off:off + len(v)] = v; return bytes(q)
def flip(b, off, bit=0): q = bytearray(b); q[off] ^= 1 << bit; return bytes(q)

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

# ---- A. input tampers of the real proof's segment inputs (direct to the tail) -------------------------------------------------
T = []   # (label, segment, input)
loops = [(m.group(1), int(m.group(2)), int(m.group(3)), int(m.group(4)), int(m.group(5)), int(m.group(6)))
         for m in re.finditer(r'merkle(\d+)\(add\((\d+),mul\(q,(\d+)\)\),(\d+),add\((\d+),mul\(q,(\d+)\)\)', yul)]
nq = [int(m.group(1)) for m in re.finditer(r'for \{ let q:=0 \} lt\(q,(\d+)\) \{ q:=add\(q,1\) \} \{\n\s+merkle', yul)]
print('merkle loops', loops, nq, flush=True)
for (lev, leaf0, leafsz, leafn, path0, pathsz), n in zip(loops, nq):
    k = 0 if path0 < 137000 and False else None
    for kk in range(N):
        pass
    # which segment holds it: the one whose chunk covers the offset (step 1 for round>=1; round 0 of begin-owned in step 0)
    for kk in range(N):
        if any(a <= path0 < a + 32 * c for a, c, _ in S.steps[kk]['hashes']): k = kk
    if k is None: print('no segment for', path0); continue
    for q in sorted({0, n - 1}):
        for lvl in (0, int(lev) - 1):
            T.append((f'merkle{lev} q{q}/{n} path level {lvl} bit', k, flip(seg[k], path0 + q * pathsz + 32 * lvl + 5)))
    # last query leaf byte (changes claim too)
    T.append((f'merkle{lev} q{n-1} leaf byte', k, flip(seg[k], leaf0 + (n - 1) * leafsz + 1)))
# real final-polynomial coefficient flip (observed into the transcript as well)
fp = 133610
T.append(('final poly coeff0 +1 (real tamper)', 1, set_at(seg[1], fp, ((int.from_bytes(seg[1][fp:fp + 4], 'little') + 1) % P).to_bytes(4, 'little'))))
T.append(('final poly coeff15 +1 (real tamper)', 1, set_at(seg[1], fp + 300, ((int.from_bytes(seg[1][fp + 300:fp + 304], 'little') + 1) % P).to_bytes(4, 'little'))))
# calldata shape guards
fwd = forward_stub(node, SOLC, closing_real, OUT)
for k in range(N):
    T.append((f'step{k} selector word', k, flip(seg[k], 0)))
    T.append((f'step{k} closing = forwarding stub (other code hash)', k, set_at(seg[k], 36, bytes(12) + bytes.fromhex(fwd[2:]))))
T.append(('step0 offset word 64->96', 0, set_at(seg[0], 4, word(96))))
T.append(('step0 trailing 32 bytes', 0, seg[0] + bytes(32)))
T.append(('step1 trailing 32 bytes', 1, seg[1] + bytes(32)))
T.append(('step0 truncated 1', 0, seg[0][:-1]))
T.append(('step0 length word 284718->284719', 0, set_at(seg[0], 68, word(284719))))
# carried sponge state guard (mload(288) pending length < 100, mload(320) left <= 8): word at calldata 100+... carried copy 25284 -> 256
for k in range(N):
    base = None
for k, off in ((0, 25284), (1, 284900)):
    if len(seg[k]) > off + 288:
        T.append((f'step{k} carried pending-length 100', k, set_at(seg[k], off + 32, word(100))))
        T.append((f'step{k} carried pending-length 2^255', k, set_at(seg[k], off + 32, word(2**255))))
        T.append((f'step{k} carried left 9', k, set_at(seg[k], off + 64, word(9))))
        T.append((f'step{k} carried left 2^255', k, set_at(seg[k], off + 64, word(2**255))))
print(len(T), 'input tampers', flush=True)

# ---- B. deploy baseline and mutants ---------------------------------------------------------------------------------------------
surv = json.load(open(SURV))
def mutant_src(s):
    ln = s['line']; orig = lines[ln - 1]; ws = orig[:len(orig) - len(orig.lstrip())]
    assert orig.strip()[:200] == s['before'], (ln, orig.strip()[:200], s['before'])
    return edit(lines, ln, lambda _: ws + s['after'])
base_addr = whir
def answers(addr, tams): return [run(addr, q) for _, _, q in tams]
base_ans = answers(base_addr, T)
rows = []
for (lab, k, q), a in zip(T, base_ans):
    print(f'BASE {lab:60s} -> {"ACCEPT" if a[0] else "reject " + str(a[1])[:40]}', flush=True)
    rows.append(dict(tamper=lab, unmutated=('accept' if a[0] else 'reject'), why=str(a[1])[:60]))
bad = [r for r in rows if r['unmutated'] == 'accept' and ('real tamper' in r['tamper'] or 'merkle' in r['tamper'] or 'offset' in r['tamper'] or 'trailing' in r['tamper'] or 'truncated' in r['tamper'])]
print('UNMUTATED ACCEPTS A TAMPER:' if bad else 'unmutated tail rejects every tamper above except as listed', json.dumps([r for r in rows if r['unmutated'] == 'accept']), flush=True)

import os
SEC=os.environ.get('SEC','ABCD')
res = []
for s in (surv if 'B' in SEC else []):
    addr = deploy_src(mutant_src(s))
    hon = [run(addr, x) for x in seg]
    killed = []
    if hon != honest: killed.append('honest answer changed')
    for (lab, k, q), a, b in zip(T, base_ans, answers(addr, T)):
        if a != b: killed.append(f'{lab}: unmutated {"ACCEPT" if a[0] else "reject"}, mutant {"ACCEPT" if b[0] else "reject"} {str(b[1])[:30] if not b[0] else ""}')
    r = dict(line=s['line'], kind=s['kind'], before=s['before'][:90], killed_by=killed[:6], n_killed_by=len(killed))
    res.append(r); print('MUT', json.dumps(r), flush=True)

# ---- C. fault injection: a value produced after the transcript, then each check must see it -----------------------------------
# Memory words the tail computes after the last transcript use; the injection edits one, nothing the transcript observed.
def inject_before(ln_text_prefix, stmt, occ=0):
    idx = [i for i, l in enumerate(lines) if l.startswith(ln_text_prefix)]
    i = idx[occ]; l = list(lines); l.insert(i, stmt); return l
FI = {}
loop716 = [i for i, l in enumerate(lines) if l.strip() == 'for { let q:=0 } lt(q,24) { q:=add(q,1) } {' and 'let x:=mload(add(17408' in lines[i + 1]][0]
def with_inj(stmt):
    l = list(lines); l.insert(loop716, stmt); return l
FI['x[23]+1 (query point of last final-poly query)'] = with_inj('mstore(add(17408,mul(23,32)),add(mload(add(17408,mul(23,32))),1))')
FI['x[0]+1'] = with_inj('mstore(17408,add(mload(17408),1))')
FI['x[23]+p (non-canonical, same value mod p)'] = with_inj('mstore(add(17408,mul(23,32)),add(mload(add(17408,mul(23,32))),2130706433))')
FI['final poly coeff0 limb +1 after the transcript'] = with_inj('mstore(18176,add(mload(18176),1))')
FI['folded value q23 +1 (15840+23*32)'] = with_inj('mstore(add(15840,mul(23,32)),add(mload(add(15840,mul(23,32))),1))')
fires = {}
for name, ls in (FI.items() if 'C' in SEC else []):
    a = deploy_src('\n'.join(ls)); o = run(a, seg[1]); fires[name] = (a, o)
    print('FI base', name, '->', 'ACCEPT' if o[0] else 'reject ' + str(o[1])[:50], flush=True)
fi_rows = []
for s in (surv if 'C' in SEC else []):
    if s['line'] not in (716, 718, 728): continue
    for name, ls in FI.items():
        m = list(ls); off = 1  # injected one line above the loop: shifts later lines by one
        ln = s['line'] + (1 if s['line'] >= loop716 + 1 else 0)
        orig = m[ln - 1]; ws = orig[:len(orig) - len(orig.lstrip())]
        assert orig.strip()[:200] == s['before'], (ln, orig.strip()[:100])
        m[ln - 1] = ws + s['after']
        a = deploy_src('\n'.join(m)); o = run(a, seg[1]); base = fires[name][1]
        row = dict(line=s['line'], kind=s['kind'], injection=name, with_check=('ACCEPT' if base[0] else 'reject ' + str(base[1])[:30]),
                   mutant=('ACCEPT' if o[0] else 'reject ' + str(o[1])[:30]), distinguishes=(o != base))
        fi_rows.append(row); print('FI', json.dumps(row), flush=True)

# ---- D. closing-module output shape: a stub forwards to the real closing module and bends its answer for ONE call (the one whose
#          calldata size is TS); every other call is forwarded honestly. The tail pins the closing code hash, so each variant tail pins
#          the stub's code hash instead and nothing else changes.
def stub(mode, ts):
    src = f'''object "S" {{ code {{ datacopy(0, dataoffset("r"), datasize("r")) return(0, datasize("r")) }}
object "r" {{ code {{ calldatacopy(0,0,calldatasize())
 if iszero(staticcall(gas(), {closing_real}, 0, calldatasize(), 0, 0)) {{ returndatacopy(0,0,returndatasize()) revert(0,returndatasize()) }}
 let n := returndatasize() returndatacopy(0,0,n)
 if eq(calldatasize(), {ts}) {{
 switch {mode} case 1 {{ mstore(n,0) n := add(n,32) }} case 2 {{ mstore(0, xor(mload(0),1)) }} case 3 {{ mstore(32, xor(mload(32),1)) }} }}
 return(0,n) }} }} }}'''
    p = OUT / f'stub{mode}_{ts}.yul'; p.write_text(src)
    r = subprocess.run([SOLC, '--strict-assembly', '--bin', str(p)], capture_output=True, text=True); assert r.returncode == 0, r.stderr
    code = r.stdout.strip().splitlines()[-1]
    rec = node.send(None, bytes.fromhex(code), 5_000_000); assert int(rec['status'], 16) == 1
    a = rec['contractAddress']; h = '0x' + kh(bytes.fromhex(node.rpc('eth_getCode', [a, 'latest'])['result'][2:])).hex()
    return a, h
pin = re.search(r'extcodehash\(closing\),(0x[0-9a-f]{64})', yul).group(1)
def seg_with_closing(k, a): return set_at(seg[k], 36, bytes(12) + bytes.fromhex(a[2:]))
def call_size(ln):
    for j in range(ln - 1, 0, -1):
        m = re.search(r'staticcall\(gas\(\),closing,buffer,(\d+),', lines[j])
        if m: return int(m.group(1)), j + 1
stub_rows = []
for s in (surv if 'D' in SEC else []):
    if not re.search(r'returndatasize|buffer', s['before']): continue
    ln = s['line']; ts, callline = call_size(ln - 1)
    orig = lines[ln - 1]; ws = orig[:len(orig) - len(orig.lstrip())]
    kills = []; seen = []
    for m in (1, 2, 3):
        a, h = stub(m, ts); pinned = yul.replace(pin, h).split('\n')
        base = deploy_src('\n'.join(pinned)); mut = list(pinned); mut[ln - 1] = ws + s['after']; mu = deploy_src('\n'.join(mut))
        for k in range(N):
            inp = seg_with_closing(k, a); b = run(base, inp); o = run(mu, inp)
            seen.append(f'mode {m} seg {k}: pinned {"ACCEPT" if b[0] else "reject"}/mutant {"ACCEPT" if o[0] else "reject"}')
            if o != b: kills.append(f'bent call (calldata {ts} B, line {callline}) mode {m} seg {k}: pinned tail reject {str(b[1])[:25]}, mutant {"ACCEPT" if o[0] else "reject"}')
    r = dict(line=ln, before=s['before'][:90], call_calldata_bytes=ts, distinguished_by=kills[:4], n=len(kills), all=seen if not kills else []); stub_rows.append(r)
    print('STUBMUT', json.dumps(r), flush=True)
# line 369's equivalence: every input shorter than 284818 bytes is refused by the unmutated tail and by the 369-off mutant alike.
eq369 = []
if 'E' in SEC:
    s = [x for x in surv if x['line'] == 369][0]; mu = deploy_src(mutant_src(s))
    for k in range(N):
        for ln_ in (0, 4, 36, 100, 25000, 284817, 284818, 284835, 284836, 284867):
            if ln_ <= len(seg[k]):
                inp = seg[k][:ln_]; b = run(whir, inp); o = run(mu, inp); eq369.append(dict(seg=k, length=ln_, unmutated='ACCEPT' if b[0] else 'reject', mutant='ACCEPT' if o[0] else 'reject', same=(b == o)))
    print('EQ369', json.dumps(eq369), flush=True)

# ---- F. survivors whose compiled code equals the unmutated tail's: equivalent by construction -----------------------------------------
same_code = []
if 'F' in SEC:
    ref = compile_yul(SOLC, yul, 'CompiledWhirVerifier', cache, policy, 900, False, runs)['bytecode']
    for s in surv:
        built = compile_yul(SOLC, mutant_src(s), 'CompiledWhirVerifier', cache, policy, 900, False, runs)['bytecode']
        row = dict(line=s['line'], kind=s['kind'], before=s['before'][:90], same_bytecode=(built == ref)); same_code.append(row)
        print('SAMECODE', json.dumps(row), flush=True)
json.dump(dict(base=rows, mutants=res, fault_injection=fi_rows, stub=stub_rows, eq369=eq369, same_code=same_code), open(OUT / ('whir-survivors-%s.json' % SEC), 'w'), indent=1)
print('DONE')
