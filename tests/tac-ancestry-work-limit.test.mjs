// /chain/tac/ancestry is limited by the work an address is sent as well as by how often it asks: each answer charges the transactions it held, an empty bucket turns the
// next ask away with the seconds to wait, and a rescan of small answers never meets it. The bucket is in this process's memory (no KV access).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import worker, { _workBucket as work, _workBucketCount as count, _workBucketsClear as clear } from '../worker/src/index.js';
import { createKVNamespace } from '../server/kv-store.mjs';
import { createMemDriver } from '../server/driver-mem.mjs';

const trap = () => new Proxy({}, { get() { throw new Error('the meter touched KV'); } });
const env = { REGISTRY_KV: trap() };

test('a bucket allows its burst of work, goes into debt by the last answer, refuses with the wait, and refills per second', () => {
  clear();
  const t0 = 5_000_000;
  assert.deepEqual(work(env, '9.9.9.9', 'w', 100, 10, 0, t0), { ok: true }, 'looking costs nothing');
  assert.equal(count(), 0, 'and remembers nothing');
  work(env, '9.9.9.9', 'w', 100, 10, 60, t0);                        // 40 left
  assert.deepEqual(work(env, '9.9.9.9', 'w', 100, 10, 0, t0 + 1), { ok: true });
  work(env, '9.9.9.9', 'w', 100, 10, 90, t0 + 2);                    // 40 - 90 = -50: the last answer was allowed to run over
  const no = work(env, '9.9.9.9', 'w', 100, 10, 0, t0 + 3);
  assert.equal(no.ok, false);
  assert.equal(no.retryAfter, 6, '51 units short at 10 a second');
  assert.equal(work(env, '9.9.9.9', 'w', 100, 10, 0, t0 + 5_000).ok, false, '50 units back is still empty');
  assert.equal(work(env, '9.9.9.9', 'w', 100, 10, 0, t0 + 5_200).ok, true, 'past empty: asks again');
});

test('debt is capped at one burst, so a huge answer cannot lock an address out for long', () => {
  clear();
  const t0 = 6_000_000;
  work(env, '9.9.9.8', 'w', 100, 10, 1_000_000, t0);
  const no = work(env, '9.9.9.8', 'w', 100, 10, 0, t0);
  assert.equal(no.ok, false);
  assert.equal(no.retryAfter, 11, '(1 + 100) / 10');
});

test('addresses and buckets are separate; no address or anon is not metered and not remembered', () => {
  clear();
  work(env, '9.9.9.7', 'w', 10, 1, 50, 1);
  assert.equal(work(env, '9.9.9.7', 'w', 10, 1, 0, 1).ok, false);
  assert.equal(work(env, '9.9.9.6', 'w', 10, 1, 0, 1).ok, true, 'another address');
  assert.equal(work(env, '9.9.9.7', 'other', 10, 1, 0, 1).ok, true, 'another bucket');
  clear();
  for (const ip of ['', 'anon', undefined]) { work(env, ip, 'w', 10, 1, 999); assert.equal(work(env, ip, 'w', 10, 1, 0).ok, true); }
  assert.equal(work({}, '9.9.9.7', 'w', 10, 1, 999).ok, true);
  assert.equal(count(), 0);
});

test('the map stays bounded and a refilled bucket is not kept after a look', () => {
  clear();
  for (let i = 0; i < 300; i++) work(env, `10.0.${i >> 8}.${i & 255}`, 'w', 10, 1000, 5, 1);
  assert.equal(count(), 300);
  clear();
  work(env, '9.9.9.5', 'w', 10, 1, 5, 1);
  assert.equal(count(), 1, 'a charged bucket is held');
  work(env, '9.9.9.4', 'w', 10, 1, 0, 1);
  assert.equal(count(), 1, 'a look at an address never charged adds nothing');
  work(env, '9.9.9.5', 'w', 10, 1, 0, 1_000_000);                  // long since full again
  assert.equal(count(), 0, 'a bucket found full again is dropped');
});

// ---- the route -----------------------------------------------------------------------------------------------------------
const FIX = JSON.parse(readFileSync(new URL('./fixtures/burndep-listing-purchase-2026-10-16.json', import.meta.url), 'utf8'));
const id = (p) => Object.keys(FIX).find((k) => k.startsWith(p));
const PURCHASE = id('c654294c'), MID = id('683798fa'), SPLIT = id('57829e14');
const heightOf = (t) => JSON.parse(FIX[t].json).status.block_height;
async function seeded(extra = {}) {
  const kv = createKVNamespace(createMemDriver());
  for (const t of [PURCHASE, MID, SPLIT]) await kv.put(`tacarch:mainnet:${t}`, JSON.stringify({ hex: FIX[t].hex, h: heightOf(t) }));
  return { REGISTRY_KV: kv, ...extra };
}
const ask = (e, ip, roots = [PURCHASE]) => worker.fetch(new Request('https://api.test/chain/tac/ancestry?network=mainnet', {
  method: 'POST', headers: { 'content-type': 'application/json', 'CF-Connecting-IP': ip }, body: JSON.stringify({ roots }) }), e, { waitUntil() {} });

test('route: answers are charged by the transactions they hold; the ask after the bucket is spent gets a 429 with Retry-After', async () => {
  clear();
  const e = await seeded({ TAC_ANCESTRY_WORK_BURST: '5', TAC_ANCESTRY_WORK_PER_S: '1' });
  const a = await ask(e, '7.7.7.7'); assert.equal(a.status, 200);
  const body = await a.json(); const n = Object.keys(body.txs).length; assert.ok(n >= 2, `walked ${n} transactions`);
  const b = await ask(e, '7.7.7.7'); assert.equal(b.status, 200, 'still has some left');
  const c = await ask(e, '7.7.7.7');
  assert.equal(c.status, 429);
  assert.ok(Number(c.headers.get('retry-after')) >= 1);
  assert.match((await c.json()).error, /too much asked for/);
  assert.equal((await ask(e, '7.7.7.8')).status, 200, 'another address is untouched');
});

test('route: small answers are not stopped by the default limit, and the default is one that a full answer can still pass', async () => {
  clear();
  const e = await seeded();
  for (let i = 0; i < 40; i++) assert.equal((await ask(e, '7.7.7.9', [SPLIT])).status, 200, `ask ${i + 1}`);
});
