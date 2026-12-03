// A tETH provider's upkeep (fastbridge-lp/lib/teth-upkeep.mjs): the auto-shield's gas cap, a merge that is only ever free and only while nothing is under
// way, and what /info says it needs. The pool, the relay and the stores are stood in for.
//   node tests/fastbridge-teth-upkeep.test.mjs

import assert from 'node:assert/strict';
import { makeTethUpkeep } from '../fastbridge-lp/lib/teth-upkeep.mjs';
import { shieldConfig } from '../fastbridge-lp/lib/shield.mjs';
import { makeMemoryStore } from '../fastbridge-lp/lib/store.mjs';

const ASSET = '0x' + '3c'.repeat(32);
const gwei = 10n ** 9n, eth = 10n ** 18n;

function world({ env = {}, balance = eth / 20n, gas = gwei, relay = 'ok', swaps = [], held = 0n, values = [] } = {}) {
  const sent = [], deposits = [], alerts = [], w = { gas, relay, balance, t: 1_000_000 };
  const ux = {
    account: () => ({ address: '0x' + 'a1'.repeat(20) }), identity: () => ({ pubHex: '02' + '11'.repeat(32) }),
    balance: async () => ({ byAsset: { [ASSET]: { notes: values.map((v, i) => ({ value: v, leaf: '0x' + String(i) })) } } }),
    relay: { state: async () => ({ state: w.relay }) },
    rpc: async (m) => {
      if (m === 'eth_gasPrice') return '0x' + w.gas.toString(16);
      if (m === 'eth_getBalance') return '0x' + w.balance.toString(16);
      if (m === 'eth_getTransactionCount') return '0x0';
      if (m === 'eth_getTransactionReceipt') return { status: '0x1' };
      return '0x';
    },
    nextWrapIndex: async () => 0,
    buildRouterWrap: async ({ amountWei }) => ({ to: '0x' + 'b2'.repeat(20), value: amountWei, calldata: '0x' }),
    routerWrap: async ({ amountWei, ticker }) => { deposits.push({ amountWei, ticker }); return { txHash: '0x' + 'cd'.repeat(32) }; },
    submitWrapSettle: async () => ({}),
    transfer: async (x) => { sent.push(x); return { txHash: '0x' + 'ef'.repeat(32) }; },
  };
  const u = makeTethUpkeep({
    key: new Uint8Array(32).fill(1), ux, btc: { address: 'bc1qprovider', satsUtxos: async () => [{ value: 30_000 }] },
    service: { reservations: new Map(), held: async () => held, free: async () => 4_000_000n }, swapStore: { list: async () => swaps }, asset: ASSET,
    store: makeMemoryStore(), env, now: () => w.t, alert: (a) => alerts.push(a),
  });
  return { ...w, w, u, sent, deposits, alerts };
}

const ENV = { FB_LP_AUTO_SHIELD: 'on', FB_LP_SHIELD_RESERVE_ETH: '0.01', FB_LP_SHIELD_MIN_ETH: '0.005', FB_LP_SHIELD_MAX_GWEI: '8' };
const tests = [];
const test = (name, fn) => tests.push([name, fn]);

test('no deposit while gas is over the cap; once it is under, the ETH over the reserve and the deposit\'s own gas is shielded as cETH', async () => {
  const x = world({ env: ENV, gas: 80n * gwei });
  assert.equal((await x.u.shield.step()).did, 'gas');
  assert.equal(x.deposits.length, 0);
  x.w.gas = 2n * gwei;
  assert.equal((await x.u.shield.step()).did, 'shielded');
  assert.equal(x.deposits.length, 1);
  assert.equal(x.deposits[0].ticker, 'cETH');
  assert.equal(x.deposits[0].amountWei, eth / 20n - eth / 100n - 300_000n * (2n * 2n * gwei + 1_500_000_000n));
});

test('the cap is optional and must be a price', () => {
  assert.equal(shieldConfig({}).maxGasWei, undefined);
  assert.equal(shieldConfig({ FB_LP_SHIELD_MAX_GWEI: '7.5' }).maxGasWei, 7_500_000_000n);
  for (const bad of ['0', '-1', 'abc']) assert.throws(() => shieldConfig({ FB_LP_SHIELD_MAX_GWEI: bad }), /gas price/);
});

const MANY = [100_000n, 200_000n, 300_000n, 400_000n, 500_000n, 600_000n, 700_000n, 800_000n];
test('many notes are merged into one of their sum, with no fee, to the provider\'s own key; not again before its time', async () => {
  const x = world({ values: MANY });
  const r = await x.u.merge();
  assert.equal(r.did, 'merged');
  assert.equal(x.sent[0].amount, 3_600_000n);
  assert.equal(x.sent[0].fee, 0n);
  assert.equal(x.sent[0].recipientPubHex, '02' + '11'.repeat(32));
  assert.equal((await x.u.merge()).did, 'wait');
});

test('no merge with a swap under way, a promise out, a relay that is not sending, or past the day\'s count', async () => {
  for (const [over, did] of [[{ swaps: [{ phase: 'locked' }] }, 'quiet'], [{ held: 5n }, 'quiet'], [{ relay: 'held' }, 'relay']]) {
    const x = world({ values: MANY, ...over });
    assert.equal((await x.u.merge()).did, did);
    assert.equal(x.sent.length, 0);
  }
  const x = world({ values: MANY });
  for (let i = 0; i < 3; i++) { assert.equal((await x.u.merge()).did, 'merged'); x.w.t += 1000; }
  assert.equal((await x.u.merge()).did, 'enough');
});

test('/info says what the provider needs, other answers pass as they are', async () => {
  const x = world({ env: { FB_LP_ALERT_LOW_ETH: '0.01', FB_LP_ALERT_LOW_SATS: '20000' } });
  await x.u.watch.check();
  const h = x.u.wrap(async (req) => ({ status: 200, body: { path: req.path } }));
  const info = (await h({ method: 'GET', path: '/info' })).body;
  assert.equal(info.refill.sats, '30000');
  assert.equal(info.refill.freeEth, '0.0400');
  assert.deepEqual(info.refill.alerting, []);
  assert.deepEqual((await h({ method: 'GET', path: '/health' })).body, { path: '/health' });
});

test('no new quote while the relay is not sending settles, and nothing shown available; every other request is served, and quotes come back with the relay', async () => {
  const x = world({ relay: 'held' });
  const asked = [];
  const h = x.u.wrap(async (req) => { asked.push(req.path); return { status: 200, body: { available: '2000000' } }; });
  const q = await h({ method: 'POST', path: '/quote', body: { amount: '300000' } });
  assert.equal(q.status, 503);
  assert.match(q.body.error, /not taking/);
  assert.deepEqual(asked, []);
  assert.equal((await h({ method: 'GET', path: '/info' })).body.available, '0');
  assert.equal((await h({ method: 'POST', path: '/offer', body: {} })).status, 200);
  x.w.relay = 'busy';
  assert.equal((await h({ method: 'POST', path: '/quote', body: {} })).status, 200);
  assert.equal((await h({ method: 'GET', path: '/info' })).body.available, '2000000');
});

let failed = 0;
for (const [name, fn] of tests) {
  try { await fn(); console.log(`  ok ${name}`); } catch (e) { failed++; console.log(`  FAIL ${name}\n    ${e.stack?.split('\n').slice(0, 5).join('\n    ')}`); }
}
console.log(`${tests.length - failed}/${tests.length} tETH upkeep checks passed`);
process.exit(failed ? 1 : 0);
