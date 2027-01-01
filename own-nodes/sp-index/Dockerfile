# The silent-payment tweak index (index.mjs). Built from the repo root, since it runs the wallet's own input rules (dapp/bip352.js):
#   docker compose --profile btc up -d --build sp-index
# Nothing to install: node:sqlite is the store.
FROM node:24-bookworm-slim
WORKDIR /app
COPY dapp/package.json dapp/bip352.js ./dapp/
COPY dapp/vendor/tacit-deps.min.js ./dapp/vendor/
COPY own-nodes/sp-index/index.mjs ./own-nodes/sp-index/
RUN node -e "import('./own-nodes/sp-index/index.mjs').then(() => console.log('sp-index ok'))" && mkdir /data && chown node /data
USER node
CMD ["node", "own-nodes/sp-index/index.mjs"]
