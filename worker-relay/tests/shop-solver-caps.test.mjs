// The shop solver's day cap and its box check before a refund (src/lib/shop-solver.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeShopSolver } from '../src/lib/shop-solver.js';

const order = (id, pay = 100n) => ({ id: '0x' + id.padStart(64, '0'), order: { pay: String(pay), eth: true } });
const solver = (orders, o = {}) => {
  const sent = [];
  const s = makeShopSolver({
    listOrders: async () => orders,
    simulateFill: async () => { throw new Error('not paid'); },
    simulateRefund: async () => 200_000n,
    gasPrice: async () => 10n ** 9n,
    send: async (x, kind) => { sent.push([x.id, kind]); return '0xtx'; },
    clear: async () => {},
    ...o,
  });
  return { s, sent };
};

test('a refund is sent only when the box holds the order\'s pay', async () => {
  const holds = { [order('1').id]: 1n, [order('2').id]: 100n };
  const { s, sent } = solver([order('1'), order('2')], { boxHolds: async (x) => holds[x.id] });
  assert.equal(await s.pass(), true);
  assert.deepEqual(sent, [[order('2').id, 'refund']], 'the dust-funded box is left for its owner');
});

test('the day cap stops sends once reached, and resets the next UTC day', async () => {
  let t = 0;
  const { s, sent } = solver([order('1'), order('2'), order('3')], { dailyWei: 5n * 10n ** 14n, retryMs: 0, now: () => t });   // 0.0005 ETH: two sends of 0.0002
  assert.equal(await s.pass(), true);
  assert.equal(await s.pass(), true);
  assert.equal(sent.length, 2);
  await s.pass();
  assert.equal(sent.length, 2, 'a third send would pass the cap');
  t = 86_400_000;
  assert.equal(await s.pass(), true);
  assert.equal(sent.length, 3, 'a new day starts the tally again');
});

test('without a box reader or a cap the solver sends as before', async () => {
  const { s, sent } = solver([order('1')]);
  assert.equal(await s.pass(), true);
  assert.equal(sent.length, 1);
});
