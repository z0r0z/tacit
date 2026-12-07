#!/usr/bin/env python3
"""Gas of one honest verification by callee: debug_traceCall with the call tracer, each frame's own gas (its gasUsed less its
children's), grouped by the contract it runs, named from the build's deployments. usage: gas-profile.py MEASURED.json BUILD FIXTURE RPC"""
import json, subprocess, sys, urllib.request, collections
sys.path.insert(0, '/root/opsuccinct-main/contracts/ziren-shrink-verifier/native')
from transport import encode_zero_runs
measured, B, W, RPC = sys.argv[1:5]
d = json.load(open(measured)); entry = d['entry_address']
names = {}
for k, v in d.items():
    if isinstance(v, str) and v.startswith('0x') and len(v) == 42: names[v.lower()] = k
dep = B + '/deployments.json'
try:
    for k, v in json.load(open(dep)).items():
        if isinstance(v, str) and v.startswith('0x') and len(v) == 42: names[v.lower()] = k
        elif isinstance(v, dict):
            for kk, vv in v.items():
                if isinstance(vv, str) and vv.startswith('0x') and len(vv) == 42: names[vv.lower()] = f'{k}:{kk}'
except Exception as e: print('no deployments map', e)
m = json.load(open(W + '/compiled/program.json')); meta = m['metadata']
packet = open(W + '/raw.bin', 'rb').read()
digest = bytes.fromhex(json.load(open(W + '/statement.json'))['output_digest'][2:])
SEL = subprocess.run(['cast', 'sig', 'verify(bytes,bytes32)'], capture_output=True, text=True).stdout.strip()[2:]
pkt = encode_zero_runs(packet, meta['field_count'], meta['hash_count'], 8); n = len(pkt); pad = (32 - n % 32) % 32
data = '0x' + SEL + (64).to_bytes(32, 'big').hex() + digest.hex() + n.to_bytes(32, 'big').hex() + pkt.hex() + '00' * pad
q = urllib.request.Request(RPC, json.dumps({'jsonrpc': '2.0', 'id': 1, 'method': 'debug_traceCall', 'params': [{'to': entry, 'data': data, 'gas': hex(150_000_000)}, 'latest', {'tracer': 'callTracer'}]}).encode(), {'Content-Type': 'application/json'})
with urllib.request.urlopen(q, timeout=900) as f: t = json.load(f)['result']
own = collections.Counter(); calls = collections.Counter()
def walk(fr):
    g = int(fr.get('gasUsed', '0x0'), 16); kids = fr.get('calls', []) or []
    child = sum(int(c.get('gasUsed', '0x0'), 16) for c in kids)
    to = fr.get('to', '').lower(); own[to] += g - child; calls[to] += 1
    for c in kids: walk(c)
walk(t)
total = int(t.get('gasUsed', '0x0'), 16)
print('execution gas in the trace (incl. intrinsic):', total)
for to, g in own.most_common(45):
    print(f'{g:>10,}  {calls[to]:>4} calls  {names.get(to, to)}')
