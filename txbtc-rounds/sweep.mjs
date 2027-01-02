// Frees the storage of locks that came to nothing. For each seed named, reads the chain, and only for a dropped lock lists its makers' objects.
//   node txbtc-rounds/sweep.mjs <seed> [<seed> ...]            says what would go
//   node txbtc-rounds/sweep.mjs --delete <seed> [<seed> ...]   deletes them (S3_* as for the server)
// A drawn or a listed lock's files are never touched: whoever redeems it needs every one of them.
import { readFileSync } from 'node:fs';
import { makeChain } from './chain.mjs';
import { makeStore } from './store.mjs';
import { keyOf, shapeOf } from './server.mjs';
import { SEL } from '../dapp/prove/txbtc-chain.js';

const E = process.env, args = process.argv.slice(2), really = args.includes('--delete'), seeds = args.filter((a) => /^0x[0-9a-f]{64}$/.test(a));
const config = JSON.parse(readFileSync(E.CONFIG || new URL('../dapp/prove/txbtc.json', import.meta.url), 'utf8'));
const chain = makeChain((E.ETH_RPC_URLS || 'https://node.tacit.finance/eth https://ethereum-rpc.publicnode.com').split(/\s+/));
const store = makeStore({ endpoint: E.S3_ENDPOINT || 'https://s3.filebase.com', bucket: E.S3_BUCKET || 'tacit', key: E.S3_KEY, secret: E.S3_SECRET });
if (!seeds.length) { console.error('name the seeds'); process.exit(1); }
for (const seed of seeds) {
  const [lock, count] = await chain.manyAt('finalized')([{ to: config.draw, data: SEL.lockOf + seed.slice(2) }, { to: config.draw, data: '0x9f70ed81' + seed.slice(2) }]);
  const state = lock ? Number(BigInt(lock.slice(0, 66))) : -1;
  if (state !== 3) { console.log(`${seed}: ${['no such lock', 'drawn', 'listed'][state] || 'not read'}, left alone`); continue; }
  let bytes = 0, n = 0;
  for (let slot = 0; slot < Number(BigInt(count)); slot++) for (const p of [...shapeOf(config.share.bytes, config.share.partBytes), { file: 'manifest.txt', part: '-' }]) {
    const k = keyOf(seed, slot, p.file, p.part), o = await store.head(k);
    if (!o) continue;
    bytes += o.size; n++;
    if (really) await store.del(k);
  }
  console.log(`${seed}: dropped; ${n} objects, ${(bytes / 1e9).toFixed(1)} GB ${really ? 'deleted' : 'can go (--delete)'}`);
}
