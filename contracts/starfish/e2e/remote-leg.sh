#!/bin/bash
# One leg proven on another machine over SSH, for the v2 leader's prover templates:
#
#   remote-leg.sh <destination> <remote script> <input> <out> <public values>
#
# e.g. PROVER_ZIREN='contracts/starfish/e2e/remote-leg.sh root@prover /root/starfish/e2e/prove-ziren-leg.sh {input} {out} {publicValues}'.
# It copies <input> to a fresh directory there, runs the leg's script on it, and copies back the answer: <out>.calls when the leg wrote
# one, then <out>. The remote script runs in the remote login's environment; REMOTE_ENV names a file there that is sourced first (the
# leg's settings: ZSHRINK, OPSUCCINCT, ZIREN_BUILD, SP1_GROTH16_CIRCUIT_PATH, ...). SSH_PORT and SSH_KEY give the port and the key for
# both ssh and scp; SSH_KNOWN_HOSTS a known_hosts file holding the prover's host key, which is then required (no other key is taken);
# KEEP_REMOTE=1 keeps the remote directory.
set -euo pipefail
[ $# -eq 5 ] || { echo "usage: remote-leg.sh <destination> <remote script> <input> <out> <public values>" >&2; exit 2; }
DEST=$1 SCRIPT=$2 IN=$3 OUT=$4 PV=$5
[[ $PV =~ ^0x([0-9a-fA-F]{2})*$ ]] || { echo "remote-leg: the public values are not 0x hex" >&2; exit 2; }
opts=(-o BatchMode=yes -o ServerAliveInterval=30)
[ -z "${SSH_KEY:-}" ] || opts+=(-i "$SSH_KEY")
[ -z "${SSH_KNOWN_HOSTS:-}" ] || opts+=(-o UserKnownHostsFile="$SSH_KNOWN_HOSTS" -o StrictHostKeyChecking=yes)
sp=(); cp=()
[ -z "${SSH_PORT:-}" ] || { sp=(-p "$SSH_PORT"); cp=(-P "$SSH_PORT"); }
on() { ssh "${opts[@]}" ${sp[@]+"${sp[@]}"} "$DEST" "$@"; }
R=$(on 'mktemp -d /tmp/leg.XXXXXX')
[ -n "${KEEP_REMOTE:-}" ] || trap 'on "rm -rf $R" || true' EXIT
rm -f "$OUT" "$OUT.calls"
scp -q "${opts[@]}" ${cp[@]+"${cp[@]}"} "$IN" "$DEST:$R/in"
# The leg runs on a terminal there, so it is hung up once this connection ends: the leader stops a leg by killing this script's
# process group, and a remote job would otherwise outlive it, proving on beside the retry.
ssh -tt "${opts[@]}" ${sp[@]+"${sp[@]}"} "$DEST" "${REMOTE_ENV:+. $REMOTE_ENV && }$SCRIPT $R/in $R/out $PV" </dev/null >&2
if on "test -f $R/out.calls"; then scp -q "${opts[@]}" ${cp[@]+"${cp[@]}"} "$DEST:$R/out.calls" "$OUT.calls"; fi
scp -q "${opts[@]}" ${cp[@]+"${cp[@]}"} "$DEST:$R/out" "$OUT"
