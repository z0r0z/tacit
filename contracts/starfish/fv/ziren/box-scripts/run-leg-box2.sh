#!/bin/bash
# ON the spare box, detached, only under $BOX_WORK (default /root/work): steps 4-5 (zk_rec_leg) of variant $1 over the saved zk wrap, output dir out/$2.
# usage: run-leg-box2.sh VARIANT NAME [THREADS] [WRAPDIR]
W=${BOX_WORK:-/root/work}; VAR=$1; N=$2; T=${3:-12}; Z=${4:-$W/rec1/zk}
mkdir -p $W/out/$N; rm -rf $W/out/$N/*
export RAYON_NUM_THREADS=$T
date -u +%T
( time $W/bin/$VAR/zk_rec_leg $Z $W/out/$N ) > $W/log-leg-$N.txt 2>&1; rc=$?
echo "leg $N exit $rc"; date -u +%T
grep -E "== |^real|^user" $W/log-leg-$N.txt | cut -c1-200
sha256sum $W/out/$N/* 2>/dev/null
echo "LEG-DONE $N rc=$rc"
