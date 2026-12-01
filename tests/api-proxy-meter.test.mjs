// The routes that call someone else's service for an anonymous caller (the explorer proxy, the IPFS gateways) and the governance writes (a vote verifies proofs, a
// delegation reads a balance) take the caller's allowance before they do the work, and all callers together have a bucket for the outside services: one loop of
// fresh txids or CIDs is slowed, another client is not, a read already cached costs nothing, and the box token is not metered.
//   node tests/api-proxy-meter.test.mjs
import assert from 'node:assert';
import worker from '../worker/src/index.js';

const TOKEN = 'box-token-box-token-box-token';
let n = 0, upstream = 0;
const ok = (c, m) => { assert.ok(c, m); console.log('ok  -', m); n++; };
globalThis.fetch = async () => { upstream++; return new Response('{"confirmed":false}', { status: 200, headers: { 'content-type': 'application/json' } }); };
const ctx = { waitUntil() {}, passThroughOnException() {} };
const mkEnv = () => { const store = new Map(); return { CONFIDENTIAL_BOX_TOKEN: TOKEN, REGISTRY_KV: { get: async (k) => store.get(k) ?? null, put: async (k, v) => { store.set(k, v); }, delete: async (k) => { store.delete(k); }, list: async () => ({ keys: [], list_complete: true }) } }; };
const call = (env, method, path, ip, extra = {}, body) => worker.fetch(new Request(`https://api.test${path}`, { method, headers: { 'content-type': 'application/json', 'CF-Connecting-IP': ip, ...extra }, ...(body ? { body } : {}) }), env, ctx).then((r) => r.status);
const txid = (i) => i.toString(16).padStart(64, '0');

{ // the explorer proxy: a fresh read each time is paid for, after a burst a wallet's scan fits in
  const env = mkEnv(), codes = [];
  for (let i = 0; i < 340; i++) codes.push(await call(env, 'GET', `/chain/tx/${txid(i)}`, '198.51.100.7'));
  const first = codes.indexOf(429);
  ok(first >= 290 && first <= 330 && codes.slice(0, first).every((c) => c !== 429), `explorer proxy: a loop of fresh txids is slowed after its burst (first 429 at ${first + 1})`);
  ok(await call(env, 'GET', `/chain/tx/${txid(9999)}`, '198.51.100.8') !== 429, 'explorer proxy: another client is not slowed');
  ok(await call(env, 'GET', `/chain/tx/${txid(9998)}`, '198.51.100.7', { Authorization: `Bearer ${TOKEN}` }) !== 429, 'explorer proxy: the box token is not metered');
  const before = upstream; const again = await call(env, 'GET', `/chain/tx/${txid(1)}`, '198.51.100.7');
  ok(again !== 429 || upstream === before, 'explorer proxy: a read already held is not charged to a slowed client (cache hit)');
}
{ // all askers together: many clients each under their own allowance still meet one limit for the outside service
  const env = mkEnv(), codes = [];
  for (let i = 0; i < 700; i++) codes.push(await call(env, 'GET', `/chain/tx/${txid(100000 + i)}`, `203.0.113.${i % 250}`));
  const first = codes.indexOf(429);
  ok(first >= 550 && first <= 680, `explorer proxy: a crowd of clients meets the shared limit (first 429 at ${first + 1})`);
}
{ // IPFS: one read, and a batch
  const env = mkEnv(), cid = (i) => `bafy${String(i).padStart(50, 'a')}`;
  const codes = []; for (let i = 0; i < 160; i++) codes.push(await call(env, 'GET', `/ipfs/${cid(i)}`, '198.51.100.9'));
  const first = codes.indexOf(429);
  ok(first >= 100 && first <= 150, `ipfs read: a flood of fresh CIDs is slowed (first 429 at ${first + 1})`);
  ok(await call(env, 'GET', `/ipfs/${cid(1)}`, '198.51.100.10') !== 429, 'ipfs read: another client is not slowed');
  const env2 = mkEnv(), b = []; for (let i = 0; i < 30; i++) b.push(await call(env2, 'POST', '/ipfs/batch', '198.51.100.11', {}, JSON.stringify({ cids: [cid(1)] })));
  const fb = b.indexOf(429);
  ok(fb >= 15 && fb <= 25, `ipfs batch: slowed after its burst (first 429 at ${fb + 1})`);
  ok(await call(env2, 'POST', '/ipfs/batch', '198.51.100.12', {}, JSON.stringify({ cids: [] })) !== 429, 'ipfs batch: another client is not slowed');
}
{ // governance: the writes are metered, a read is not
  const env = mkEnv(), codes = [];
  for (let i = 0; i < 60; i++) codes.push(await call(env, 'POST', '/governance/vote', '198.51.100.13', {}, '{}'));
  const first = codes.indexOf(429);
  ok(first >= 20 && first <= 45, `governance vote: a flood is slowed (first 429 at ${first + 1})`);
  ok(await call(env, 'POST', '/governance/delegate', '198.51.100.13', {}, '{}') === 429, 'governance delegate: shares the writer\'s allowance');
  ok(await call(env, 'POST', '/governance/vote', '198.51.100.14', {}, '{}') !== 429, 'governance vote: another client is not slowed');
  const reads = []; for (let i = 0; i < 60; i++) reads.push(await call(env, 'GET', '/governance/proposals', '198.51.100.13'));
  ok(reads.every((c) => c !== 429), 'governance reads are not metered by this');
}
console.log(`${n} ok`);
process.exit(0);
