#!/bin/sh
# The Render service's start (starfish-leader/Dockerfile): the leader, its node on Render's PORT, and what its provers reach over SSH.
#
# The legs prove on GPU machines through contracts/starfish/e2e/remote-leg.sh, e.g.
#   PROVER_ZIREN='SSH_PORT=50054 contracts/starfish/e2e/remote-leg.sh root@<prover-a> /root/starfish/e2e/prove-ziren-leg.sh {input} {out} {publicValues}'
# with the provers' SSH key in a secret file (PROVER_SSH_KEY_FILE) and their host keys in another (SSH_KNOWN_HOSTS, known_hosts lines,
# "[host]:port" for a port other than 22), so a prover is reached only at the key it was pinned to.
set -eu
# The node tells its callers apart by the client address it reads: with the image's TACIT_NODE_TRUST_PROXY=1 that is the last X-Forwarded-For entry, which
# for every page user who comes through the API server (server/v2-node.mjs) is the API server's own. To count each user apart, the node must read the
# header the API server sets (TACIT_NODE_CLIENT_HEADER=x-tacit-v2-client) and take it only from a request that holds the proxy secret
# (TACIT_NODE_PROXY_SECRET, the same value on the API server): without the secret any caller who reaches the node names whatever address it likes.
if [ -z "${TACIT_NODE_PROXY_SECRET:-}" ]; then
  echo "WARNING: TACIT_NODE_PROXY_SECRET is not set. The node counts every caller that comes through the proxy as one client (the proxy's address), or, with TACIT_NODE_CLIENT_HEADER set, takes any caller's own claim of its address. Set the same TACIT_NODE_PROXY_SECRET on the node and on the proxy in front of it (the API server's V2_NODE_URL service), with TACIT_NODE_CLIENT_HEADER=x-tacit-v2-client on the node (docs/V2-DEPLOY-RUNBOOK.md, 'Client identity')." >&2
elif [ -z "${TACIT_NODE_CLIENT_HEADER:-}" ]; then
  echo "WARNING: TACIT_NODE_PROXY_SECRET is set but TACIT_NODE_CLIENT_HEADER is not: the node reads X-Forwarded-For and never looks at the secret, so every caller through the proxy is still one client. Set TACIT_NODE_CLIENT_HEADER=x-tacit-v2-client (docs/V2-DEPLOY-RUNBOOK.md, 'Client identity')." >&2
fi
mkdir -p /data/archive
if [ -n "${PROVER_SSH_KEY_FILE:-}" ]; then
  # a secret file is readable by others, and ssh takes only a key file private to its owner
  umask 077
  cp "$PROVER_SSH_KEY_FILE" /tmp/prover-key
  export SSH_KEY=/tmp/prover-key
fi
export NODE_ADDR="0.0.0.0:${PORT:-10000}"
# Operator test traffic, off unless COVER_ENABLED=1 and its file is on the service as a secret file. It sends only from the leader's own funds,
# within its own caps, and its state lives on /data/cover. Its output goes to this service's log; COVER_ENABLED=0 (or no file) leaves it out.
# A secret file may be a symlink, and node then runs a script's main only when it is started by its real path: so the file is copied first (as the
# prover key is), and a line in the log says the sidecar was launched, so a sidecar that prints nothing cannot pass for one that never started.
if [ "${COVER_ENABLED:-0}" = "1" ] && [ -f /etc/secrets/cover.mjs ]; then
  mkdir -p /data/cover
  cp /etc/secrets/cover.mjs /tmp/cover.mjs
  echo "cover: sidecar launching"
  ( COVER_FUNDER_KEY="$LEADER_KEY" COVER_STATE_DIR=/data/cover node /tmp/cover.mjs run 2>&1 | sed -u 's/^/cover: /' ) &
fi
exec node starfish-leader/leader.mjs
