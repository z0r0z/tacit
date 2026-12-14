#!/bin/bash
# ON the spare box, only under $BOX_WORK (default /root/work): honest flow on a fresh anvil (no steps tracing), then fv/ziren/frontrun.py, over build $1 and fixture $2.
W=${BOX_WORK:-/root/work}; B=$1; FX=$2; PORT=$3; WORK=$4
export PATH=$W/tools/bin:$PATH PYTHONDONTWRITEBYTECODE=1 GEN=$W/ops-624/contracts/ziren-shrink-verifier/native
. $W/venv/bin/activate
mkdir -p $WORK; rm -rf $WORK/build; cp -r $B $WORK/build
nice -n 15 anvil --hardfork osaka --enable-tx-gas-limit --port $PORT --gas-limit 2000000000 --code-size-limit 10000000 --no-request-size-limit > $WORK/anvil.log 2>&1 & AP=$!
sleep 4
(cd $W/ops-624 && nice -n 15 python3 contracts/ziren-shrink-verifier/native/measure.py --build $WORK/build --fixtures $FX --rpc http://127.0.0.1:$PORT --skip-checkpoints --capped-osaka --zero-runs --out $WORK/measured.json > $WORK/measure.log 2>&1)
cd $W/tacit/contracts/starfish/fv/ziren && nice -n 15 python3 frontrun.py $WORK/build $FX $WORK/measured.json http://127.0.0.1:$PORT
echo "FRONTRUN rc=$?"
kill $AP
