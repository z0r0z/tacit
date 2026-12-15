// The polling routes' rate limit (lease, claim, beat) lives in this process's memory, not in KV: same burst and refill as the stored bucket, no database access,
// and a bounded map. Also the route level: the 7th lease in a burst and the 21st claim are turned away with Retry-After, and nothing is written for the bucket.
import test from 'node:test';
import assert from 'node:assert/strict';
import worker, { _pollRateLimit as poll, _pollBucketCount as count, _pollBucketsClear as clear } from '../worker/src/index.js';
import { createKVNamespace } from '../server/kv-store.mjs';
import { createMemDriver } from '../server/driver-mem.mjs';

const trap = () => new Proxy({}, { get() { throw new Error('the limiter touched KV'); } });
const env = { REGISTRY_KV: trap() };

test('a bucket allows its burst, then refuses with a retry, then refills one token per step', () => {
  clear();
  const t0 = 1_000_000;
  for (let i = 0; i < 6; i++) assert.deepEqual(poll(env, '1.2.3.4', 'pool-lease', 6, 5000, t0 + i), { ok: true }, `ask ${i + 1}`);
  const no = poll(env, '1.2.3.4', 'pool-lease', 6, 5000, t0 + 10);
  assert.equal(no.ok, false);
  assert.equal(no.retryAfter, 5);
  assert.equal(poll(env, '1.2.3.4', 'pool-lease', 6, 5000, t0 + 4999).ok, false, 'not yet a step');
  assert.deepEqual(poll(env, '1.2.3.4', 'pool-lease', 6, 5000, t0 + 5005), { ok: true }, 'a step on: one more');
  assert.equal(poll(env, '1.2.3.4', 'pool-lease', 6, 5000, t0 + 5006).ok, false, 'and only one');
});

test('addresses and buckets are separate', () => {
  clear();
  const t = 2_000_000;
  for (let i = 0; i < 6; i++) poll(env, '1.2.3.4', 'pool-lease', 6, 5000, t);
  assert.equal(poll(env, '1.2.3.4', 'pool-lease', 6, 5000, t).ok, false);
  assert.equal(poll(env, '1.2.3.5', 'pool-lease', 6, 5000, t).ok, true, 'another address');
  assert.equal(poll(env, '1.2.3.4', 'board-community-claim', 20, 3000, t).ok, true, 'another bucket');
});

test('no address, anon, or no KV: let through and nothing remembered; no KV method is ever called', () => {
  clear();
  for (let i = 0; i < 50; i++) {
    assert.equal(poll(env, '', 'pool-lease', 6, 5000).ok, true);
    assert.equal(poll(env, 'anon', 'pool-lease', 6, 5000).ok, true);
    assert.equal(poll({}, '1.2.3.4', 'pool-lease', 6, 5000).ok, true);
  }
  assert.equal(count(), 0);
});

test('a bucket full again is dropped when met, and the map never passes its cap', () => {
  clear();
  const t = 3_000_000;
  for (let i = 0; i < 1000; i++) poll(env, `9.${(i >> 8) & 255}.${i & 255}.1`, 'pool-lease', 6, 5000, t);
  assert.equal(count(), 1000);
  poll(env, '8.8.8.8', 'pool-lease', 6, 5000, t + 6 * 5000 + 1);   // every earlier bucket has refilled: those met are dropped, four a call
  assert.ok(count() <= 1000 - 4 + 1, `dropped some: ${count()}`);
  clear();
  for (let i = 0; i < 100_050; i++) poll(env, `7.${(i >> 16) & 255}.${(i >> 8) & 255}.${i & 255}`, 'pool-lease', 6, 5000, t);
  assert.ok(count() <= 100_000, `bounded: ${count()}`);
});

const mem = () => { const base = createKVNamespace(createMemDriver()); const puts = []; return { kv: { ...base, get: (...x) => base.get(...x), getWithMetadata: (...x) => base.getWithMetadata(...x), put: (k, ...x) => { puts.push(k); return base.put(k, ...x); }, delete: (...x) => base.delete(...x), list: (...x) => base.list(...x), count: (...x) => base.count(...x), withJsonLock: (...x) => base.withJsonLock(...x) }, puts }; };
const post = (e, path, body, ip) => worker.fetch(new Request(`https://api.tacit.finance${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'CF-Connecting-IP': ip }, body: JSON.stringify(body) }), e, { waitUntil() {} });
const MINER = '0x' + 'ab'.repeat(20);

test('route: the 7th lease from one address in a burst gets 429 with Retry-After, and no rate-limit key is written', async () => {
  clear();
  const { kv, puts } = mem(), e = { REGISTRY_KV: kv };
  const st = [];
  for (let i = 0; i < 7; i++) { const r = await post(e, '/prover/pool/lease', { miner: MINER }, '45.1.2.3'); st.push(r.status); if (r.status === 429) { assert.equal(r.headers.get('Retry-After'), '5'); assert.equal((await r.json()).code, 'rate'); } }
  assert.deepEqual(st, [204, 204, 204, 204, 204, 204, 429]);
  assert.equal(puts.filter((k) => k.startsWith('cps:rl:')).length, 0, 'the stored bucket is not used');
});

test('route: the 21st claim in a burst gets 429, the first 20 are answered', async () => {
  clear();
  const { kv, puts } = mem(), e = { REGISTRY_KV: kv };
  const st = [];
  for (let i = 0; i < 21; i++) st.push((await post(e, '/prover/community/claim', { miner: MINER }, '45.9.9.9')).status);
  assert.deepEqual(st.slice(0, 20), Array(20).fill(200));
  assert.equal(st[20], 429);
  assert.equal(puts.filter((k) => k.startsWith('cps:rl:board-community-claim')).length, 0);
});
