// Reads the API shares between callers: concurrent identical reads are made once, and an answer that cannot change is kept.
//   node tests/api-shared-reads.test.mjs
import assert from 'node:assert';
import worker from '../worker/src/index.js';

let n = 0;
const ok = (c, m) => { assert.ok(c, m); console.log('ok  -', m); n++; };
const ctx = { waitUntil() {}, passThroughOnException() {} };
const store = new Map();
let kvReads = {};
const env = { CONFIDENTIAL_BOX_TOKEN: 'box-token-box-token-box-token', REGISTRY_KV: {
  get: async (k) => { kvReads[k] = (kvReads[k] || 0) + 1; await new Promise((r) => setTimeout(r, 20)); return store.get(k) ?? null; },
  put: async (k, v) => { store.set(k, v); }, delete: async (k) => { store.delete(k); }, list: async () => ({ keys: [], list_complete: true }) } };
const call = (path, init = {}, ip = '198.51.100.9') => worker.fetch(new Request(`https://api.test${path}`, { ...init, headers: { 'CF-Connecting-IP': ip, 'content-type': 'application/json', ...(init.headers || {}) } }), env, ctx);

// ---- /chain/txs/batch: a confirmed transaction is read from the explorers once ----
const T1 = '11'.repeat(32), T2 = '22'.repeat(32);
const asked = [];
globalThis.fetch = async (url) => {
  const u = String(url); asked.push(u);
  if (u.includes(T1)) return new Response(JSON.stringify({ txid: T1, status: { confirmed: true, block_height: 5 } }), { status: 200 });
  if (u.includes(T2)) return new Response(JSON.stringify({ txid: T2, status: { confirmed: false } }), { status: 200 });
  return new Response('{}', { status: 404 });
};
const batch = async (txids) => (await call('/chain/txs/batch?network=mainnet', { method: 'POST', body: JSON.stringify({ txids }) })).json();
const first = await batch([T1, T1, T2]);
ok(first.txs[T1].status.confirmed === true && first.txs[T2].status.confirmed === false, 'a batch answers each transaction');
ok(asked.filter((u) => u.includes(T1)).length === 1, 'a transaction named twice in a batch is read once');
const before = asked.filter((u) => u.includes(T1)).length, beforeT2 = asked.filter((u) => u.includes(T2)).length;
const second = await batch([T1, T2]);
ok(second.txs[T1].txid === T1 && asked.filter((u) => u.includes(T1)).length === before, 'a confirmed transaction asked again is not read from an explorer again');
ok(asked.filter((u) => u.includes(T2)).length === beforeT2 + 1, 'an unconfirmed transaction is read again');

// Outpoint aliases share a pending read, but a later request must check again.
let readsStarted = 0;
globalThis.fetch = async () => {
  readsStarted++;
  await new Promise((resolve) => setImmediate(resolve));
  return Response.json({ spent: false });
};
const outspends = (network) => call('/chain/outspends/batch?network=' + network, {
  method: 'POST', body: JSON.stringify({ outpoints: [T2 + ':1', T2 + ':01'] }),
}, 'anon').then((r) => r.json());
const answers = await Promise.all([outspends('mainnet'), outspends('mainnet'), outspends('signet')]);
ok(readsStarted === 2, 'overlapping batches share one outpoint read per network');
ok(answers.every(({ outspends: a }) => a[T2 + ':1'].spent === false && a[T2 + ':01'].spent === false), 'both requested keys are returned');
await outspends('mainnet');
ok(readsStarted === 3, 'an unspent output is checked again on a later request');

// ---- the points proxy: identical reads in flight share one request, a silent service is a 502 ----
let pointsCalls = 0;
globalThis.fetch = async (url) => { pointsCalls++; await new Promise((r) => setTimeout(r, 30)); return new Response('{"rows":[]}', { status: 200 }); };
const reads = await Promise.all([1, 2, 3, 4].map(() => call('/leaderboard?limit=5')));
ok(reads.every((r) => r.status === 200) && pointsCalls === 1, 'four leaderboard reads at once make one request to the points service');
globalThis.fetch = async () => { throw new Error('connect timeout'); };
const down = await call('/leaderboard?limit=6');
ok(down.status === 502 && down.headers.get('access-control-allow-origin') === '*', 'a points service that does not answer is a 502 with the CORS headers');

// ---- reflection status and live: readers arriving together share one read of the persisted record ----
store.set('reflection:scan:mainnet', JSON.stringify({ snapshot: { noteLeaves: [], burnNodes: [], pendingDepositRecords: [], liveTriples: [] }, attestedHeight: 100, tipHeight: 110 }));
store.set('reflection:tip:mainnet', '110');
kvReads = {};
globalThis.fetch = async () => new Response('{}', { status: 404 });
const statuses = await Promise.all(Array.from({ length: 8 }, (_, i) => call('/reflection/status?network=mainnet', {}, `198.51.100.${20 + i}`)));
ok(statuses.every((r) => r.status === 200), 'status answers 200 to every reader');
ok(kvReads['reflection:scan:mainnet'] === 1, `eight status readers at once read the record once (${kvReads['reflection:scan:mainnet']})`);

let scans = 0;
env.REGISTRY_KV.list = async () => {
  scans++;
  await new Promise((resolve) => setImmediate(resolve));
  return { keys: [], list_complete: true };
};
const listing = () => call('/reflection/burndep-list', {}, 'anon');
const lists = await Promise.all([listing(), listing()]);
ok(scans === 1 && lists.every((r) => r.ok), 'concurrent public burn listings share one scan');
console.log(`${n} ok`);
process.exit(0);
