# finish.py <submit|test>: the child + package for the rehearsal's signed parent, which is in the journal (run on the box, python3 -I)
import json, subprocess, sys, urllib.parse
CLI = ['/root/bitcoin-31.0/bin/bitcoin-cli', '-signet', '-datadir=/root/signet']
def call(m, *a):
    r = subprocess.run(CLI + [m] + [x if isinstance(x, str) else json.dumps(x) for x in a], capture_output=True, text=True)
    if r.returncode: raise SystemExit(f'{m}: {r.stderr.strip()}')
    o = r.stdout.strip()
    try: return json.loads(o)
    except Exception: return o
FUND = 'c1fcca8132f8e7715052e1150071589a5a06a0a85ba341217c93ea9ebdd6e946'
DEST = 'tb1q2jcngu0uv37xcg0q3gfj556vpl6jwkar7pw0ll'
CHANGE_SATS, CHANGE_SPK, FEE = 6403, None, 4000
parent = None
for line in open('/root/reh/journal.log'):
    f = dict(kv.split('=', 1) for kv in line.rstrip('\n').split('\t'))
    if f.get('state') == 'signed': parent = f['parent']
d = call('decoderawtransaction', parent)
assert d['txid'] == 'fd4b7b9c2d9dee4accba23b2c6433f324ad4e8f0100bc269b68b2f5d1f396627', d['txid']
assert d['vin'][0]['txid'] == FUND and d['vin'][0]['vout'] == 0 and len(d['vout']) == 2
print('parent', d['txid'], 'vsize', d['vsize'], 'out0', d['vout'][0]['value'], 'anchor', d['vout'][1]['scriptPubKey']['hex'], d['version'])
ft = call('getrawtransaction', FUND, True) if False else None
fund = json.load(open('/root/reh/fund2.json')) if False else call('decoderawtransaction', json.loads(open('/root/reh/fund2.hex').read())['hex'])
ch = fund['vout'][2]; assert round(ch['value'] * 1e8) == CHANGE_SATS and ch['scriptPubKey']['address'] == DEST
child = call('createrawtransaction', [{'txid': d['txid'], 'vout': 1}, {'txid': FUND, 'vout': 2}],
             [{DEST: f'{(CHANGE_SATS - FEE) / 1e8:.8f}'}], 0, False, 3)
s = call('signrawtransactionwithkey', child, [open('/root/reh/.wif').read().strip()],
         [{'txid': d['txid'], 'vout': 1, 'scriptPubKey': d['vout'][1]['scriptPubKey']['hex'], 'amount': '0.00000000'},
          {'txid': FUND, 'vout': 2, 'scriptPubKey': ch['scriptPubKey']['hex'], 'amount': f'{CHANGE_SATS / 1e8:.8f}'}])
print('child complete', s['complete'], s.get('errors'))
cd = call('decoderawtransaction', s['hex']); print('child', cd['txid'], 'vsize', cd['vsize'], 'version', cd['version'])
pkg = [parent, s['hex']]
print('testmempoolaccept', json.dumps(call('testmempoolaccept', pkg))[:900])
if sys.argv[1] == 'submit':
    print('submitpackage', json.dumps(call('submitpackage', pkg))[:1200])
