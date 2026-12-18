# TacitBlocks v2's leader as one service: leader.mjs and the node it runs (tacit-node-v2), whose HTTP API (/state, /blocks, /notes,
# /nullifiers, /fee, /spend, /address, /register, …) is what wallets use. Built from the repository root (the root .dockerignore names
# everything copied here). No database: on start the leader replays the chain from its archive and the contract's events into the node.
#
#   docker build -f starfish-leader/Dockerfile -t tacit-v2-leader .
#
# Env (see leader.mjs): RPC_URL, TRACE_URL, BLOCKS, FROM_BLOCK, LEADER_KEY, TACIT_NODE_ADMIN, PROVER_ZIREN, PROVER_SP1, ZIREN_LAND and the
# fee terms; PROVER_SSH_KEY_FILE, SSH_KNOWN_HOSTS and REMOTE_ENV for provers reached over SSH (start.sh). What must outlive a restart is
# on a persistent disk at /data: the archive, the mempool and the address book (the defaults below). The node listens on Render's PORT
# behind its proxy, which sets the client address (TACIT_NODE_TRUST_PROXY=1).

FROM rust:1.95-bookworm AS node
WORKDIR /src
# the node's crates by path (the wallet is a dev-dependency, which cargo resolves though no test is built), Plonky3 by git at a pinned rev
COPY contracts/starfish/block contracts/starfish/block
COPY contracts/starfish/spend contracts/starfish/spend
COPY contracts/starfish/node contracts/starfish/node
COPY contracts/starfish/wallet contracts/starfish/wallet
COPY contracts/starfish/vendor contracts/starfish/vendor
RUN cd contracts/starfish/node && cargo build --release --locked --bin tacit-node-v2

FROM node:20-bookworm-slim
# ssh and scp for the provers (contracts/starfish/e2e/remote-leg.sh)
RUN apt-get update && apt-get install -y --no-install-recommends openssh-client && rm -rf /var/lib/apt/lists/*
WORKDIR /src
COPY --from=node /src/contracts/starfish/node/target/release/tacit-node-v2 /usr/local/bin/tacit-node-v2
# (dapp/package.json marks dapp/ as ES modules)
COPY dapp/package.json dapp/evm-tx.js dapp/
COPY dapp/vendor/tacit-deps.min.js dapp/vendor/tacit-deps.min.js
COPY tacit-leader/rpc.mjs tacit-leader/abi.mjs tacit-leader/seed.mjs tacit-leader/exits.mjs tacit-leader/queue.mjs tacit-leader/node-env.mjs tacit-leader/announce.mjs tacit-leader/
COPY starfish-leader/*.mjs starfish-leader/abi.json starfish-leader/start.sh starfish-leader/
COPY contracts/starfish/e2e/remote-leg.sh contracts/starfish/e2e/remote-leg.sh
ENV NODE_BIN=/usr/local/bin/tacit-node-v2 TACIT_NODE_TRUST_PROXY=1 ARCHIVE_DIR=/data/archive TACIT_NODE_MEMPOOL=/data/mempool.json TACIT_NODE_ADDRESSES=/data/addresses.txt
# the node serves on Render's port (the leader reaches it there too); start.sh says how the provers are reached
CMD ["sh", "starfish-leader/start.sh"]
