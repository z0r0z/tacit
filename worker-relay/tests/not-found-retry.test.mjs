import test from 'node:test';
import assert from 'node:assert/strict';
import { withNotFoundFallback, isNotFound } from '../src/lib/not-found-retry.js';

const nf = () => Object.assign(new Error('Transaction receipt with hash 0xab could not be found.'), { name: 'TransactionReceiptNotFoundError' });
const mk = (fn) => ({ getTransaction: fn, getTransactionReceipt: fn, getBlock: async () => 'block' });

test('not-found is recognised, other errors are not', () => {
  assert.equal(isNotFound(nf()), true);
  assert.equal(isNotFound(new Error('HTTP request failed')), false);
});

test('a null-like first answer is retried on the same client, then on the fallbacks', async () => {
  let a = 0, b = 0;
  const primary = mk(async () => { a++; throw nf(); });
  const fallback = mk(async () => { b++; return { ok: true }; });
  const c = withNotFoundFallback(primary, [fallback]);
  assert.deepEqual(await c.getTransactionReceipt({ hash: '0xab' }), { ok: true });
  assert.equal(a, 2); assert.equal(b, 1);
});

test('the same client is enough when the second ask succeeds', async () => {
  let n = 0;
  const primary = mk(async () => { if (n++ === 0) throw nf(); return 'tx'; });
  const c = withNotFoundFallback(primary, []);
  assert.equal(await c.getTransaction({ hash: '0xab' }), 'tx');
});

test('a real error is thrown at once, with no fallback asked', async () => {
  let b = 0;
  const primary = mk(async () => { throw new Error('boom'); });
  const c = withNotFoundFallback(primary, [mk(async () => { b++; })]);
  await assert.rejects(c.getTransaction({ hash: '0xab' }), /boom/);
  assert.equal(b, 0);
});

test('every endpoint saying not found throws not found, and other methods pass through', async () => {
  const primary = mk(async () => { throw nf(); });
  const c = withNotFoundFallback(primary, [mk(async () => { throw nf(); })]);
  await assert.rejects(c.getTransactionReceipt({ hash: '0xab' }), /could not be found/);
  assert.equal(await c.getBlock({}), 'block');
});
