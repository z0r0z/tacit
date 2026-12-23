import test from 'node:test';
import assert from 'node:assert/strict';
import { rateLimiter, ttlCache } from '../src/lib/rate-limit.js';

test('bucket allows perMin then blocks, refills over time, isolates keys', () => {
  let t = 0;
  const ok = rateLimiter(60, () => t);
  for (let i = 0; i < 60; i++) assert.equal(ok('a'), true);
  assert.equal(ok('a'), false);
  assert.equal(ok('b'), true);
  t += 2000; // 2s -> 2 tokens
  assert.equal(ok('a'), true);
  assert.equal(ok('a'), true);
  assert.equal(ok('a'), false);
});

test('ttl cache loads once within ttl, again after', async () => {
  let t = 0, n = 0;
  const c = ttlCache(1000, 10, () => t);
  const load = async () => ++n;
  assert.equal(await c('k', load), 1);
  assert.equal(await c('k', load), 1);
  t = 1001;
  assert.equal(await c('k', load), 2);
});

import { withRateLimit } from '../src/lib/rate-limit.js';
import { makeTokenBucket } from '../src/lib/token-bucket.js';

test('withRateLimit: 429s past the burst, never counts exempt paths or OPTIONS', () => {
  let t = 0, served = 0;
  const h = withRateLimit(() => { served++; }, { allow: makeTokenBucket({ perMin: 60, burst: 3, now: () => t }), key: () => 'ip' });
  const res = () => ({ code: 0, writeHead(c) { this.code = c; }, end() {} });
  const call = (url, method = 'GET') => { const r = res(); h({ url, method, resume() {} }, r); return r.code; };
  for (let i = 0; i < 3; i++) assert.equal(call('/x?a=1'), 0);
  assert.equal(call('/x'), 429);
  for (let i = 0; i < 20; i++) assert.equal(call('/health'), 0);
  assert.equal(call('/x', 'OPTIONS'), 0);
  t += 1000;
  assert.equal(call('/x'), 0);
  assert.equal(served, 3 + 20 + 1 + 1);
});
