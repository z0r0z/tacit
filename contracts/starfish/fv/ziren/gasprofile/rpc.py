"""Replay of the leader's real settlement calldata on a LOCAL anvil fork, and its opcode profile.

    anvil --fork-url <public rpc> --fork-block-number N --hardfork osaka --port 18545 --gas-limit 60000000 \
          --disable-code-size-limit --auto-impersonate --steps-tracing
    python3 rpc.py 0 1 2          # sends in0.hex (begin), in1.hex (step 1), in2.hex (step 2) from the leader address; local only
    curl -s -H 'content-type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"debug_traceTransaction","params":["<tx>",{"disableStack":true,"disableMemory":true,"disableStorage":true}]}' \
        http://127.0.0.1:18545 | python3 profile.py calls<k>.json prof<k>.json      # calls<k>.json: callTracer walk, see profile.py
    python3 showprof.py prof<k>.json
"""
import json, sys, time, urllib.request
L = 'http://127.0.0.1:18545'
W = '0x841d93ae315E3D9AF5Fd98C09299CA62148Ff65d'
E = '0x00000000000142412d89f92d9bb215f96cf8741d'


def rpc(m, p):
    q = urllib.request.Request(L, json.dumps({'jsonrpc': '2.0', 'id': 1, 'method': m, 'params': p}).encode(), {'Content-Type': 'application/json'})
    j = json.load(urllib.request.urlopen(q, timeout=3600))
    if 'error' in j:
        raise Exception(j['error'])
    return j['result']


def send(data, gas=16777216, frm=W, to=E):
    h = rpc('eth_sendTransaction', [{'from': frm, 'to': to, 'data': data, 'gas': hex(gas)}])
    for _ in range(600):
        r = rpc('eth_getTransactionReceipt', [h])
        if r:
            return h, r
        time.sleep(0.5)


if __name__ == '__main__':
    assert L.startswith('http://127.0.0.1'), 'local anvil only'
    for k in sys.argv[1:]:
        h, r = send('0x' + open(f'in{k}.hex').read())
        print(k, h, r['status'], int(r['gasUsed'], 16), len(r['logs']))
