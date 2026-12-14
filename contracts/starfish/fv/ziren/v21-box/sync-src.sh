#!/bin/bash
# usage: sync-src.sh GITDIR COMMIT   (stream `git archive COMMIT` to the spare box, then update /root/v21/src by checksum so only changed files get new mtimes)
GITDIR=$1; C=$2
git -C $GITDIR archive $C | /Users/z/q6-final/v21/verifier-data/box2.sh 'rm -rf /root/v21/stage && mkdir -p /root/v21/stage && tar -x -C /root/v21/stage && rsync -rlc --delete --exclude target /root/v21/stage/ /root/v21/src/ && echo synced && rm -rf /root/v21/stage'
