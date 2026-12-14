#!/bin/bash
# ON the spare box, only under $BOX_WORK (default /root/work): measure.py (the generator's own gas measurement) on one build over a fresh capped-Osaka anvil.
# usage: run-measure-box2.sh OPDIR BUILD FIXTURES OUT PORT [extra measure.py args]
W=${BOX_WORK:-/root/work}
export PATH=$W/tools/bin:$PATH PYTHONDONTWRITEBYTECODE=1
OP=$1; B=$2; FX=$3; OUT=$4; PORT=$5; shift 5
mkdir -p $(dirname $OUT)
nice -n 10 anvil --hardfork osaka --enable-tx-gas-limit --port $PORT --gas-limit 2000000000 --code-size-limit 10000000 --no-request-size-limit > $OUT.anvil.log 2>&1 &
AP=$!
sleep 5
cd $OP
$W/venv/bin/python3 contracts/ziren-shrink-verifier/native/measure.py --build $B --fixtures $FX --rpc http://127.0.0.1:$PORT --skip-checkpoints --capped-osaka --zero-runs --out $OUT "$@" > $OUT.log 2>&1
echo "measure exit $?"
kill $AP
