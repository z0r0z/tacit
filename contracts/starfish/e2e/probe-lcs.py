#!/usr/bin/env python3
"""Every chip's opened local cumulative sum, one limb changed: the deployed verifier's verdict and Ziren's native verdict for each."""
import json, random, subprocess, sys, urllib.request
sys.path.insert(0, '/root/opsuccinct-main/contracts/ziren-shrink-verifier/native')
from transport import encode_zero_runs
measured, W, RPC, exporter = sys.argv[1:5]
entry = json.load(open(measured))['entry_address']
m = json.load(open(W + '/compiled/program.json')); meta = m['metadata']
packet = bytearray(open(W + '/raw.bin', 'rb').read())
digest = bytes.fromhex(json.load(open(W + '/statement.json'))['output_digest'][2:])
SEL = subprocess.run(['cast', 'sig', 'verify(bytes,bytes32)'], capture_output=True, text=True).stdout.strip()[2:]
def rpc(meth, params):
    q = urllib.request.Request(RPC, json.dumps({'jsonrpc': '2.0', 'id': 1, 'method': meth, 'params': params}).encode(), {'Content-Type': 'application/json'})
    with urllib.request.urlopen(q, timeout=900) as f: return json.load(f)
def call(pkt):
    pkt = encode_zero_runs(bytes(pkt), meta['field_count'], meta['hash_count'], 8); n = len(pkt); pad = (32 - n % 32) % 32
    r = rpc('eth_call', [{'to': entry, 'data': '0x' + SEL + (64).to_bytes(32, 'big').hex() + digest.hex() + n.to_bytes(32, 'big').hex() + pkt.hex() + '00' * pad, 'gas': hex(150_000_000)}, 'latest'])
    return 'accept' if r.get('result', '').endswith('1') else 'reject'
def native(pkt):
    open(W + '/mutant.bin', 'wb').write(bytes(pkt))
    r = subprocess.run([exporter, 'verify-packet', W, W + '/mutant.bin', '--derived'], capture_output=True, text=True)
    return 'accept' if 'native-accepted' in r.stdout else 'reject'
chips = m['schema']['proof']['jagged_shard_proof']['opened_values']['chips']
names = m['metadata'].get('chip_names') or [None] * len(chips)
random.seed(7); out = []
for i, c in enumerate(chips):
    lcs = c.get('local_cumulative_sum')
    if not lcs: continue
    f = lcs['value'][0]['f'] if isinstance(lcs['value'][0], dict) else lcs['value'][0]
    at = 38 + 4 * f; orig = int.from_bytes(packet[at:at + 4], 'little')
    bad = bytearray(packet); bad[at:at + 4] = ((orig + random.randrange(1, 0x7f000001)) % 0x7f000001).to_bytes(4, 'little')
    out.append((i, names[i] if i < len(names) else None, orig, call(bad), native(bad)))
    print(out[-1], flush=True)
print('chips whose local sum is unbound (accepted on chain):', [o[0] for o in out if o[3] == 'accept'])
print('chain and native agree on every chip:', all(o[3] == o[4] for o in out))
