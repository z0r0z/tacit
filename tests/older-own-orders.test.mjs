import test from 'node:test';
import assert from 'node:assert/strict';
import { olderOwn } from '../dapp/evm-limit-orders.js';

test('a maker\'s orders older than the read window are found, and stretches with none are not read twice', async () => {
  const reads = [];
  const read = async (a, b) => { reads.push(a); return Array.from({ length: b - a }, (_, i) => ({ id: a + i, maker: a + i === 5 ? 'me' : 'other' })); };
  const go = () => olderOwn({ key: 'k', lo: 25, chunk: 10, read, own: (o) => o.maker === 'me' });
  assert.deepEqual((await go()).map((o) => o.id), [5]);
  assert.deepEqual(reads, [0, 10, 20]);
  reads.length = 0;
  assert.deepEqual((await go()).map((o) => o.id), [5]);
  assert.deepEqual(reads, [0]);
});
