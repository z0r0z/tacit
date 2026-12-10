#!/usr/bin/env python3
"""Mutation test of one deployed shrink verifier: the honest packet verifies, and every packet with one field changed or one hash
bit flipped, in every proof section, is refused; so is the honest packet against another statement digest, a truncated packet and a
packet with a byte appended. A sample of the mutants also goes to Ziren's native verifier (export_fixture verify-packet), which must
refuse them too.

usage: mutate.py MEASURED.json FIXTURE_DIR RPC COUNT [EXPORTER]
"""
import json, random, subprocess, sys, urllib.request
sys.path.insert(0, '/root/opsuccinct-main/contracts/ziren-shrink-verifier/native')
from transport import encode_zero_runs

measured, W, RPC, count = sys.argv[1], sys.argv[2], sys.argv[3], int(sys.argv[4])
exporter = sys.argv[5] if len(sys.argv) > 5 else None
entry = json.load(open(measured))['entry_address']
m = json.load(open(W + '/compiled/program.json')); meta = m['metadata']
packet = bytearray(open(W + '/raw.bin', 'rb').read())
digest = bytes.fromhex(json.load(open(W + '/statement.json'))['output_digest'][2:])
nf = meta['field_count']
SEL = subprocess.run(['cast', 'sig', 'verify(bytes,bytes32)'], capture_output=True, text=True).stdout.strip()[2:]

def rpc(meth, params):
    q = urllib.request.Request(RPC, json.dumps({'jsonrpc': '2.0', 'id': 1, 'method': meth, 'params': params}).encode(), {'Content-Type': 'application/json'})
    with urllib.request.urlopen(q, timeout=900) as f:
        return json.load(f)

def call(pkt, dig, zero_runs=True):
    pkt = encode_zero_runs(bytes(pkt), meta['field_count'], meta['hash_count'], 8) if zero_runs else bytes(pkt)
    n = len(pkt); pad = (32 - n % 32) % 32
    data = '0x' + SEL + (64).to_bytes(32, 'big').hex() + dig.hex() + n.to_bytes(32, 'big').hex() + pkt.hex() + '00' * pad
    r = rpc('eth_call', [{'to': entry, 'data': data, 'gas': hex(150_000_000)}, 'latest'])
    return 'accept' if r.get('result', '').endswith('1') else 'reject'

def native(pkt):
    path = W + '/mutant.bin'
    open(path, 'wb').write(bytes(pkt))
    r = subprocess.run([exporter, 'verify-packet', W, path, '--derived'], capture_output=True, text=True)
    # the tool prints its verdict and exits 0 either way
    return 'accept' if 'native-accepted' in r.stdout else 'reject'

def slots(x, acc):
    if isinstance(x, dict):
        if set(x) == {'f'}: acc.append(('f', x['f']))
        elif set(x) == {'h'}: acc.append(('h', x['h']))
        else: [slots(v, acc) for v in x.values()]
    elif isinstance(x, list): [slots(v, acc) for v in x]
    return acc

s = m['schema']; b = s['bundle']
sections = {'WHIR proof': b['whir_proof'], 'jagged commit': b['commit'], 'preceding commits': b.get('preceding_commits', []), 'jagged eval': b['jagged_eval'],
            'reduction': b['reduction'], 'GKR': s['proof']['jagged_shard_proof']['logup_gkr_proof'], 'zerocheck': s['proof']['jagged_shard_proof']['zerocheck_proof'],
            'openings': s['proof']['jagged_shard_proof']['opened_values']}
honest = call(packet, digest); honest_raw = call(packet, digest, zero_runs=False)
print('honest packet:', honest, '(zero-run transport),', honest_raw, '(raw)', flush=True)
assert honest == 'accept' and honest_raw == 'accept'
if exporter: print('honest packet, native verifier:', native(packet), flush=True)
random.seed(20261207); accepted = []; summary = {}; native_checked = 0; native_accepted = []
for name, sec in sections.items():
    pool = slots(sec, [])
    if not pool: summary[name] = (0, 0); continue
    picks = random.sample(pool, min(len(pool), count if name == 'WHIR proof' else max(10, count // 5)))
    rej = 0
    for k, (kind, ix) in enumerate(picks):
        bad = bytearray(packet)
        if kind == 'f':
            at = 38 + 4 * ix; v = int.from_bytes(bad[at:at + 4], 'little')
            bad[at:at + 4] = ((v + random.randrange(1, 0x7f000001)) % 0x7f000001).to_bytes(4, 'little')
        else:
            at = 38 + 4 * nf + 32 * ix; bad[at + random.randrange(32)] ^= 1 << random.randrange(8)
        r = call(bad, digest)
        if r == 'reject': rej += 1
        else: accepted.append((name, kind, ix)); print('ACCEPTED A MUTANT', name, kind, ix, flush=True)
        if exporter and k % 10 == 0:
            native_checked += 1
            if native(bad) == 'accept': native_accepted.append((name, kind, ix)); print('NATIVE ACCEPTED A MUTANT', name, kind, ix, flush=True)
    summary[name] = (len(picks), rej)
    print(f'{name}: {rej} of {len(picks)} mutants refused', flush=True)
other = bytes([digest[0] ^ 1]) + digest[1:]
print('another statement digest:', call(packet, other))
print('truncated by 4 bytes:', call(packet[:-4], digest, zero_runs=False), '; one byte appended:', call(packet + b'\x00', digest, zero_runs=False))
print('SUMMARY', json.dumps({'per_section': summary, 'accepted_mutants': accepted, 'native_checked': native_checked, 'native_accepted': native_accepted}))
