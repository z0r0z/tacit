// The daemon's reader and the reflection worker classify a recorded Bitcoin pool exit and its real child.
// Only the explorer, pool replay, reflection snapshot and KV are served locally. No swap was settled here.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import worker from '../worker/src/index.js';
import { loadTacit } from '../worker-relay/src/lib/btc-pool-transparent.js';
import { recoveryClassOf } from '../dapp/fastbridge-recovery-class.js';

const fixture = JSON.parse(readFileSync(new URL('./fixtures/pool-exit-lineage-2026-11-29.json', import.meta.url), 'utf8'));
const { exit, child, record, txs } = fixture;
const funding = txs[child].vin[0].txid; // The child's plain Bitcoin funding input is outside the fixture.
const kv = new Map([
  [`asset:mainnet:${record.asset.slice(2)}`, JSON.stringify({ etch_txid: 'e2d10be19c2b73b86e14be99dc237a3d999ba3dfbe6f3e3714590acee2ca481e' })],
  [`burndepshallow:mainnet:${funding}`, JSON.stringify({ kind: 'funding', v: 2 })],
]);
const env = {
  MAINNET_API: 'https://esplora.test/api', BTC_POOL_API_MAINNET: 'https://pool.test',
  REGISTRY_KV: {
    async get(k, type) { const s = kv.get(k); return s == null ? null : type === 'json' ? JSON.parse(s) : s; },
    async put(k, value) { kv.set(k, value); },
  },
};
globalThis.__TACIT_WORKER_BASE__ = 'https://worker.test';
let reply = new Response('', { status: 503 });
globalThis.fetch = async (input, init) => {
  const url = new URL(input?.url || input);
  if (url.pathname === '/reflection/dump') return Response.json({ snapshot: { liveTriples: [], burnNodes: [] } });
  if (url.pathname === '/reflection/burndep/trace') return worker.fetch(new Request(url, init), env, { waitUntil() {} });
  if (url.hostname === 'pool.test' && url.pathname.startsWith(`/btc-pool/exit/${exit}/`)) {
    return url.pathname.endsWith('/0') ? reply.clone() : Response.json({ exists: false, height: record.height });
  }
  const txid = /\/tx\/([a-f0-9]{64})$/.exec(url.pathname)?.[1];
  if (txs[txid]) return Response.json(txs[txid]);
  throw new Error('offline fixture has no ' + url);
};

const tacit = await loadTacit('mainnet', { livePool: true });
const lineage = async (txid, vout) => (await tacit.bridgeUx().lineage([{ txid, vout }])).get(`${txid}:${vout}`);
for (const waiting of [reply, Response.json({ exists: false, height: record.height - 1 })]) {
  reply = waiting;
  const unread = await lineage(exit, 0);
  assert.equal(unread.state, 'unread', JSON.stringify(unread));
  assert.equal(recoveryClassOf([unread]), null);
}
reply = Response.json(record);
for (const txid of [exit, child]) {
  const verdict = await lineage(txid, 0);
  assert.equal(verdict.through, 'shielded', JSON.stringify(verdict));
  assert.equal(verdict.at, exit);
  assert.equal(recoveryClassOf([verdict]), 'pool-exit');
}
assert.equal(recoveryClassOf([await lineage(exit, 1)]), null, 'another output has no recorded exit');
console.log('Mainnet exit and child classified by the headless provider and reflection worker.');
process.exit(0); // The headless wallet keeps browser timers alive.
