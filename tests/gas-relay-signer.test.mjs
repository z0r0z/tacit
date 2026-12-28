// What the page says when it waits for the relay to run a deposit order: a read that failed must never be taken for "the order did not run". Run: node --test tests/gas-relay-signer.test.mjs
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import * as gr from '../dapp/gas-relay.js';

const ACCOUNT = '0x' + '11'.repeat(20), ROUTER = '0x' + '22'.repeat(20), USED = '0xad04dc3f';

// A chain that answers by `chain`: `used` is what the relay contract's used-nonce read gives (a function, so it can fail), `block` the head read.
const rpcOver = (chain) => async (method, params = []) => {
  const call = params[0] || {};
  if (method === 'eth_call' && call.from) return '0x';                                  // the order run here first: it would go through
  if (method === 'eth_call' && String(call.data).startsWith(USED)) return chain.used();
  if (method === 'eth_call') return '0x' + '00'.repeat(32);                             // the token's permit nonce
  if (method === 'eth_blockNumber') return chain.block();
  if (method === 'eth_getLogs') return [];
  throw new Error('unexpected ' + method);
};
// A signer over that chain, sending a deposit.
function signerOver(chain) {
  const sign = { permit: async () => ({ v: 27, r: '0x' + '33'.repeat(32), s: '0x' + '44'.repeat(32) }), order: async () => '0x' + '55'.repeat(65) };
  return gr.relaySigner({ address: ACCOUNT, token: gr.TAC, router: ROUTER, symbol: 'TAC', amount: 10n ** 18n, plan: { fee: 10n ** 17n }, rpc: rpcOver(chain), step: () => {}, sign, now: () => 1_800_000_000 });
}
// An order for any call (the swap card's way), placed over that chain and waited for.
function orderOver(chain) {
  const { order, data } = gr.buildOrder({ payer: ACCOUNT, tokenIn: gr.TAC, amountIn: 10n ** 18n, feeToken: gr.TAC, fee: 10n ** 17n, tokenOut: '0x' + '77'.repeat(20), minOut: 1n, recipient: ACCOUNT, target: ROUTER, data: '0x' + '66'.repeat(40), now: 1_800_000_000 });
  return gr.placeOrder({ order, data, from: ACCOUNT, symbol: 'TAC', sign: { typed: async () => '0x' + '55'.repeat(65) }, rpc: rpcOver(chain), now: () => 1_800_000_000, post: async () => ({ ok: true }) });
}

// The wait is 10 minutes of three-second looks: run it on a clock that is stepped, not waited for (timers mocked, Date.now moved by hand with them).
async function run(chain, start = (c) => signerOver(c).send({ to: ROUTER, data: '0x' + '66'.repeat(40) })) {
  const realFetch = globalThis.fetch, realNow = Date.now;
  let t = 1_800_000_000_000;
  globalThis.fetch = async () => ({ json: async () => ({ ok: true }) });
  Date.now = () => t;
  try { mock.timers.enable({ apis: ['setTimeout'] }); } catch { mock.timers.enable(['setTimeout']); }      // Node 22 takes options (given a list it mocks every timer, setImmediate too, and the loop below never turns); early Node 20 takes the list
  try {
    const p = start(chain);
    let over = false, out;
    p.then((v) => { over = true; out = { v }; }, (e) => { over = true; out = { e }; });
    for (let i = 0; i < 400 && !over; i++) { await new Promise((r) => setImmediate(r)); t += 3000; mock.timers.tick(3000); }
    await new Promise((r) => setImmediate(r));
    assert.ok(over, 'the wait ended');
    return out;
  } finally { mock.timers.reset(); Date.now = realNow; globalThis.fetch = realFetch; }
}

test('every look at the relay failing is not "nothing was spent": the order may have run', async () => {
  const out = await run({ used: () => { throw new Error('all nodes failed'); }, block: () => '0x10' });
  assert.match(out.e?.message || '', /could not be read, so it may have sent the order/);
  assert.doesNotMatch(out.e?.message || '', /nothing was spent/i);
});

test('a last look that failed after earlier good ones is not "nothing was spent" either', async () => {
  let looks = 0;
  const out = await run({ used: () => { if (++looks < 5) return '0x' + '00'.repeat(32); throw new Error('rate limited'); }, block: () => '0x10' });
  assert.match(out.e?.message || '', /could not be read, so it may have sent the order/);
});

test('an order the relay never ran, read to the end, says it lapsed and nothing was spent', async () => {
  const out = await run({ used: () => '0x' + '00'.repeat(32), block: () => '0x10' });
  assert.match(out.e?.message || '', /order has now lapsed, so nothing was spent/);
});

test('an order that ran is not failed by the head read that finds its transaction', async () => {
  const out = await run({ used: () => '0x' + '00'.repeat(31) + '01', block: () => { throw new Error('all nodes failed'); } });
  assert.match(out.e?.message || '', /relay sent it, but its transaction could not be found/);
  assert.doesNotMatch(out.e?.message || '', /all nodes failed/);
});

test('an order for any call: a last look that failed after earlier good ones is not "nothing was spent" either', async () => {
  let looks = 0;
  const out = await run({ used: () => { if (++looks < 5) return '0x' + '00'.repeat(32); throw new Error('rate limited'); }, block: () => '0x10' }, orderOver);
  assert.match(out.e?.message || '', /could not be read, so it may have sent the order/);
  assert.ok(!out.e?.nothingSpent, 'not marked as having spent nothing');
});

test('an order for any call the relay never ran, read to the end, says it lapsed and nothing was spent', async () => {
  const out = await run({ used: () => '0x' + '00'.repeat(32), block: () => '0x10' }, orderOver);
  assert.match(out.e?.message || '', /lapsed.*Nothing was spent/);
  assert.strictEqual(out.e?.nothingSpent, true);
});

// The deposit fee's bounds, as the swap card's: the gas it pays for, a USDC fee in dollars, and a quarter of the deposit.
test('a deposit plan is offered at a usual gas price, and not when the gas it pays for is above its bound or a USDC fee above 25 USDC', async () => {
  const USDC = '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48', realFetch = globalThis.fetch;
  const chainAt = (gwei) => async (method) => (method === 'eth_getCode' ? '0x6080' : method === 'eth_gasPrice' ? '0x' + (gwei * 10n ** 9n).toString(16) : '0x0');
  let out = 0n;
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ data: { routeSummary: { amountOut: String(out) } } }) });
  try {
    out = 3_000_000n;
    assert.deepEqual(await gr.relayDepositPlan({ rpc: chainAt(1n), ethOf: async () => 0n, token: USDC }), { fee: 3_000_000n, gasPrice: 10n ** 9n });
    assert.equal(await gr.relayDepositPlan({ rpc: chainAt(20n), ethOf: async () => 0n, token: USDC }), null, 'gas above the bound');
    out = 26_000_000n;
    assert.equal(await gr.relayDepositPlan({ rpc: chainAt(1n), ethOf: async () => 0n, token: USDC }), null, 'a USDC fee above 25 USDC');
  } finally { globalThis.fetch = realFetch; }
});

test('a deposit whose fee is more than a quarter of it is refused before anything is signed', async () => {
  let signed = 0;
  const sign = { permit: async () => { signed++; return { v: 27, r: '0x' + '33'.repeat(32), s: '0x' + '44'.repeat(32) }; }, order: async () => { signed++; return '0x' + '55'.repeat(65); } };
  const s = gr.relaySigner({ address: ACCOUNT, token: gr.TAC, router: ROUTER, symbol: 'TAC', amount: 10n ** 18n, plan: { fee: 10n ** 18n / 4n + 1n }, rpc: rpcOver({ used: () => '0x' + '00'.repeat(32), block: () => '0x10' }), step: () => {}, sign, now: () => 1_800_000_000 });
  await assert.rejects(s.send({ to: ROUTER, data: '0x' + '66'.repeat(40) }), /more than a quarter of this deposit/);
  assert.equal(signed, 0);
});
