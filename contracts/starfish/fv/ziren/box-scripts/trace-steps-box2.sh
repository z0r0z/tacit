#!/bin/bash
# ON the spare box, only under $BOX_WORK (default /root/work): honest flow of build $1 / fixture $2 / generator $3 on a fresh anvil (no steps tracing), then the call tree gas of every transaction (callTracer).
W=${BOX_WORK:-/root/work}; B=$1; FX=$2; OP=$3; PORT=$4; OUT=$5
export PATH=$W/tools/bin:$PATH PYTHONDONTWRITEBYTECODE=1
mkdir -p $OUT
nice -n 15 anvil --hardfork osaka --enable-tx-gas-limit --port $PORT --gas-limit 2000000000 --code-size-limit 10000000 --no-request-size-limit > $OUT/anvil.log 2>&1 & AP=$!
sleep 4
(cd $OP && nice -n 15 $W/venv/bin/python3 contracts/ziren-shrink-verifier/native/measure.py --build $B --fixtures $FX --rpc http://127.0.0.1:$PORT --skip-checkpoints --capped-osaka --zero-runs --out $OUT/measured.json > $OUT/measure.log 2>&1)
$W/venv/bin/python3 - $OUT/measured.json http://127.0.0.1:$PORT <<'PY'
import json,sys,urllib.request
m=json.load(open(sys.argv[1]))['two_step']['transactions']
def rpc(meth,params):
    q=urllib.request.Request(sys.argv[2],json.dumps({'jsonrpc':'2.0','id':1,'method':meth,'params':params}).encode(),{'Content-Type':'application/json'})
    return json.load(urllib.request.urlopen(q,timeout=600))['result']
def show(c,d=0):
    print('  '*d+'%s -> %s gasUsed %d'%(c.get('type'),(c.get('to') or '')[:10],int(c['gasUsed'],16)))
    for s in c.get('calls',[]):
        if d<1: show(s,d+1)
for k,v in m.items():
    t=rpc('debug_traceTransaction',[v['transaction_hash'],{'tracer':'callTracer'}])
    print(k,'billed',v['transaction_gas']); show(t)
PY
kill $AP
