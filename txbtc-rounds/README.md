# The makers' rounds of txBTC: the coordinator

One small service with no database. `GET /round.json` is everything a round needs (terms, tools and checksums, who is ready, each
lock's seed, slots, makers, deadlines and files), read from the chain and `dapp/prove/txbtc.json`. `POST /links` gives a maker of a
drawn lock upload links for its own slot; `POST /done` writes the slot's manifest and answers its IPFS address. `server.mjs` starts
with the whole interface. The makers' side is `taxis/ops/share-parts.mjs`.

It is a convenience: makers check every byte and every term themselves, and any maker can host its files elsewhere.

Limits: one slot of one drawn lock, signed by that slot's maker, until the share is on chain or its time is over; a share's exact
part sizes; links for 4 hours, 12 requests a slot, 32 KB a request. So a lock can take at most its makers x 31.44 GB.

## Deploy

1. Keys of a bucket used for nothing else, on a paid plan: a lock of 3 is 94 GB, a lock of 6 is 189 GB.
2. Links carry the size and sha256. Filebase (tried 2 Jan 2027) refuses a body of another size and takes one of the right size whose
   bytes differ: the hash is checked by everyone who fetches a part, not by the store. `BIND_LINKS=0` is for a store that refuses such
   links: they are then good for any body, and the size is checked after the upload.
3. A Render web service, one instance (the request counters are in memory), made in the dashboard:
   start `node txbtc-rounds/server.mjs`, health check `/health`, no build step, name `tacit-txbtc-rounds`.
   Env: `S3_ENDPOINT=https://s3.filebase.com`, `S3_BUCKET`, `S3_KEY`, `S3_SECRET`, `ETH_RPC_URLS` (a node with logs first).
4. `sweep.mjs` lists the files of dropped locks, and removes them with `--delete`. It never touches a listed lock's.

Test: `node --test tests/txbtc-rounds.test.mjs`.
