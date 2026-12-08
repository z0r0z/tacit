#!/bin/sh
# The Render service's start (starfish-leader/Dockerfile): the leader, its node on Render's PORT, and what its provers reach over SSH.
#
# The legs prove on GPU machines through contracts/starfish/e2e/remote-leg.sh, e.g.
#   PROVER_ZIREN='SSH_PORT=50054 contracts/starfish/e2e/remote-leg.sh root@<prover-a> /root/starfish/e2e/prove-ziren-leg.sh {input} {out} {publicValues}'
# with the provers' SSH key in a secret file (PROVER_SSH_KEY_FILE) and their host keys in another (SSH_KNOWN_HOSTS, known_hosts lines,
# "[host]:port" for a port other than 22), so a prover is reached only at the key it was pinned to.
set -eu
mkdir -p /data/archive
if [ -n "${PROVER_SSH_KEY_FILE:-}" ]; then
  # a secret file is readable by others, and ssh takes only a key file private to its owner
  umask 077
  cp "$PROVER_SSH_KEY_FILE" /tmp/prover-key
  export SSH_KEY=/tmp/prover-key
fi
export NODE_ADDR="0.0.0.0:${PORT:-10000}"
exec node starfish-leader/leader.mjs
