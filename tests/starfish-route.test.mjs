// The relay's routes chosen when an exit runs (server/starfish-route.mjs): the onchain quoter is asked beside the aggregators, and a lane that answers
// nothing or fails never takes the others with it.
//   node --test tests/starfish-route.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
const { makeLiveRoutes, quoterCall } = await import('../server/starfish-route.mjs');

const q = { tokenIn: '0x' + '0'.repeat(40), tokenOut: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48', amountIn: 10n ** 17n, decIn: 18, decOut: 6, slippageBps: 100, taker: '0x' + '1'.repeat(40) };
const agg = { id: 'agg', price: async () => ({ out: 5n, ctx: null }), firm: async () => ({ router: '0x' + '2'.repeat(40), data: '0x01', out: 5n }) };

test('an eth_call carries the gas, sender, value and state the quoter asks for', async () => {
  const seen = [];
  const call = quoterCall(async (method, params) => { seen.push([method, params]); return '0x'; });
  await call('0xaa', '0xbb');
  await call('0xaa', '0xbb', 'latest', { from: '0xcc', value: 16n, gas: '0x7A1200', state: { '0xcc': { balance: '0x1' } } });
  assert.deepEqual(seen[0], ['eth_call', [{ to: '0xaa', data: '0xbb' }, 'latest']]);
  assert.deepEqual(seen[1], ['eth_call', [{ to: '0xaa', data: '0xbb', from: '0xcc', value: '0x10', gas: '0x7A1200' }, 'latest', { '0xcc': { balance: '0x1' } }]]);
});

test('the onchain quoter is one more lane, asked only when the relay gives it a way to read the chain', async () => {
  let asked = 0;
  const ethCall = async () => { asked++; throw Object.assign(new Error('execution reverted'), { revert: true }); };
  assert.deepEqual((await makeLiveRoutes({ solvers: [agg] })(q)).map((r) => r.id), ['agg']);
  assert.equal(asked, 0);
  assert.deepEqual((await makeLiveRoutes({ solvers: [agg], ethCall })(q)).map((r) => r.id), ['agg']);
  assert.ok(asked > 0);
});

test('a chain that cannot be read leaves the aggregators standing', async () => {
  const ethCall = async () => { throw new Error('fetch failed'); };
  assert.deepEqual((await makeLiveRoutes({ solvers: [agg], ethCall })(q)).map((r) => r.id), ['agg']);
});
