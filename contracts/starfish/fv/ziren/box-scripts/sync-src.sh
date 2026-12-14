#!/bin/bash
# usage: BOX_RUN=<command that runs a shell script given as its argument on the box> [BOX_WORK=/root/work] sync-src.sh GITDIR COMMIT
# (stream `git archive COMMIT` to the box, then update $BOX_WORK/src by checksum so only changed files get new mtimes)
GITDIR=$1; C=$2
BW=${BOX_WORK:-/root/work}
: "${BOX_RUN:?set BOX_RUN to the command that runs a shell script on the box}"
git -C $GITDIR archive $C | $BOX_RUN "rm -rf $BW/stage && mkdir -p $BW/stage && tar -x -C $BW/stage && rsync -rlc --delete --exclude target $BW/stage/ $BW/src/ && echo synced && rm -rf $BW/stage"
