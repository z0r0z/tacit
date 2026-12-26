// What the one-file wallet says a private balance is worth: the sum is shown only when it leaves nothing out.
//   node --test tests/tacit-v2-dapp-worth.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { money, grouped, worth } from '../build/tacit-v2-dapp/src/worth.js';

test('money: cents below a thousand dollars, whole dollars from there, thousands grouped', () => {
  assert.deepEqual([0.5, 12.345, 999.994, 1000, 1234.56, 46189.4, 1e6].map(money), ['$0.50', '$12.35', '$999.99', '$1,000', '$1,235', '$46,189', '$1,000,000']);
});

test('grouped: the whole part of a plain figure, and nothing else', () => {
  assert.deepEqual(['0', '999', '1000', '42000', '1234567.891234', '0.000123', '123456789012345678901234'].map(grouped), ['0', '999', '1,000', '42,000', '1,234,567.891234', '0.000123', '123,456,789,012,345,678,901,234']);
  assert.deepEqual(['Scanning…', '—', '', '1,000', '1e9', '-5'].map(grouped), ['Scanning…', '—', '', '1,000', '1e9', '-5']);
});

test('worth: each balance at its price, a zero worth nothing, and the sum of what is held', () => {
  const w = worth({ 1: 123456700n, 2: '4200000000000', 3: 0n, 4: '25000000' }, [1573.5, 1.04, 1, 1971.12]);
  assert.deepEqual(w.rows.map((r) => [r.read, r.zero]), [[true, false], [true, false], [true, true], [true, false]]);
  assert.ok(Math.abs(w.rows[0].usd - 1.234567 * 1573.5) < 1e-6);
  assert.ok(Math.abs(w.rows[1].usd - 42000 * 1.04) < 1e-6);
  assert.equal(w.rows[2].usd, null, 'a zero has no dollar line');
  assert.ok(Math.abs(w.rows[3].usd - 0.25 * 1971.12) < 1e-6);
  assert.ok(Math.abs(w.total - (1.234567 * 1573.5 + 42000 * 1.04 + 0.25 * 1971.12)) < 1e-6);
});

test('worth: no sum while a balance is unread, when a held coin has no price, or when nothing is held', () => {
  assert.equal(worth({ 1: 100000000n, 2: 0n, 3: 0n }, [1500, 1, 1, 1900]).total, null, 'one balance not read yet');
  assert.equal(worth(null, [1500, 1, 1, 1900]).total, null, 'nothing read');
  const noPrice = worth({ 1: 100000000n, 2: 500000000n, 3: 0n, 4: 0n }, [1500, null, 1, 1900]);
  assert.equal(noPrice.total, null, 'TAC is held and has no price: a sum would leave it out');
  assert.equal(noPrice.rows[0].usd, 1500);
  assert.equal(noPrice.rows[1].usd, null);
  assert.equal(worth({ 1: 0n, 2: 0n, 3: 0n, 4: 0n }, [1500, 1, 1, 1900]).total, null, 'all zero: no "$0.00"');
  assert.equal(worth({ 1: 100000000n, 2: 0n, 3: 0n, 4: 0n }, null).total, null, 'no prices read');
  // a zero balance needs no price for the sum to stand
  assert.equal(worth({ 1: 100000000n, 2: 0n, 3: 0n, 4: 0n }, [1500, null, 1, null]).total, 1500);
});

test('worth: a balance that is not a whole number of units, or a price that is not a number, is never shown as a figure', () => {
  const w = worth({ 1: 'abc', 2: -5n, 3: '1.5', 4: 100000000n }, [1500, 1, 1, NaN]);
  assert.deepEqual(w.rows.map((r) => r.read), [false, false, false, true]);
  assert.equal(w.rows[3].usd, null);
  assert.equal(w.total, null);
  assert.equal(worth({ 1: 100000000n, 2: 0n, 3: 0n, 4: 0n }, [Infinity, 1, 1, 1]).total, null);
  assert.equal(worth({ 1: 100000000n, 2: 0n, 3: 0n, 4: 0n }, [-1, 1, 1, 1]).total, null);
});
