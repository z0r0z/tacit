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
