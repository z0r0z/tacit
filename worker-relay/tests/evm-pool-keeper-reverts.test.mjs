// A relayed send that reverts once mined: its spend is refused for a day when it went through the router, a different spend is still taken, and its gas
// counts against the chain's revert allowance, which once used holds back sends with a call while plain withdrawals go on.
//   node --test tests/evm-pool-keeper-reverts.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createIntakeHandler } from '../src/lib/evm-pool-keeper-intake.js';
import { callIntent, callIntentJson, callEscrowAddress } from '../../dapp/evm-pool-gateway.js';
import { loadKeeperConfig } from '../src/lib/evm-pool-keeper-config.js';
import { openKeeperStore } from '../src/lib/evm-pool-keeper-store.js';
import { makeGasBudget } from '../src/lib/evm-pool-gas-budget.js';

const POOL = '0x1111111111111111111111111111111111111111', ROUTER = '0x2222222222222222222222222222222222222222', KEEPER = '0x4444444444444444444444444444444444444444', REFUND = '0x5555555555555555555555555555555555555555';
const ZERO = '0x0000000000000000000000000000000000000000', TARGET = '0x' + '77'.repeat(20);
const T0 = 1_800_000_000;

async function serve({ dayWei = 10n ** 18n } = {}) {
  const cfg = { ...loadKeeperConfig({ EVM_POOL_ADDR: POOL, EVM_POOL_ROUTER_ADDR: ROUTER, EVM_POOL_RPC_URL: 'http://127.0.0.1:1' }), ratePerMin: 1000 };
  const sent = [], receipts = new Map(), clock = { t: T0 };
  const chain = { address: KEEPER, chainId: 1, pool: POOL, router: ROUTER, asset: ZERO, v1: ZERO, gasPrice: async () => 100_000_000n, estimate: async () => 350000n, canFront: async () => ({ ok: true }),
    send: async (functionName) => { sent.push(functionName); const h = '0x' + String(sent.length).padStart(64, '0'); return h; },
    // the receipt the test settles a send with
    waitReceipt: (hash) => new Promise((resolve) => receipts.set(hash, resolve)) };
  const store = openKeeperStore(':memory:');
  const revertBudget = makeGasBudget({ dayWei });
  const server = createServer(createIntakeHandler({ store, chain, zk: null, assetField: 0n, cfg, now: () => clock.t, revertBudget, log: () => {} }));
  await new Promise((r) => server.listen(0, r));
  const base = `http://127.0.0.1:${server.address().port}/evm-pool/keeper`;
  const mine = async (n, status, gasUsed = 300000n) => {
    const hash = '0x' + String(n).padStart(64, '0');
    receipts.get(hash)({ transactionHash: hash, status, gasUsed, effectiveGasPrice: 1_000_000_000n });
    await new Promise((r) => setImmediate(r));
  };
  return { base, sent, store, clock, revertBudget, mine, close: () => { server.close(); store.close(); } };
}

// a withdrawal (no change notes, so it is sent straight, simulated) spending nullifier `nf`; with `nonce`, through the router with a call
const body = (nf, nonce = null) => {
  const intent = nonce == null ? null : callIntent({ calls: [{ target: TARGET, value: 1n, data: '0x' }], outputs: [], to: REFUND, refund: REFUND, deadline: BigInt(T0 + 3600), nonce: BigInt(nonce) });
  return {
    tx: { pA: ['1', '2'], pB: [['3', '4'], ['5', '6']], pC: ['7', '8'], publicInputs: ['11', '22', '33', '1000', '0', '0', '5', String(nf), '0', '0', '0'],
      recipient: intent ? callEscrowAddress(intent, ROUTER) : REFUND, extAmount: '-5000', relayer: KEEPER, fee: '100000000000000', memo0: '0x', memo1: '0x' },
    ...(intent ? { call: callIntentJson(intent) } : {}),
  };
};
const post = async (base, b) => { const r = await fetch(base + '/relay', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) }); return { status: r.status, body: await r.json() }; };

test('a call that reverts once mined: the same nullifier is refused for a day, a different one is taken', async () => {
  const s = await serve();
  try {
    assert.equal((await post(s.base, body(901, 1))).status, 200);
    await s.mine(1, 'reverted');
    assert.equal(s.store.revertHeld('nf:901', T0), true, 'kept in the store');
    for (const again of [body(901, 1), body(901, 2), body(901)]) {
      const r = await post(s.base, again);
      assert.equal(r.status, 409, 'the same spend, with any call or none');
      assert.match(r.body.error, /reverted on chain/);
      assert.equal(r.body.stale, undefined, 'not a re-prove');
    }
    assert.equal((await post(s.base, body(902, 3))).status, 200, 'another spend');
    assert.equal(s.sent.length, 2);
    s.clock.t = T0 + 86_400;
    assert.equal((await post(s.base, body(901))).status, 200, 'taken again once the day has passed');
  } finally { s.close(); }
});

test('a call that lands is not held, and a plain withdrawal that reverts once mined is charged but not held', async () => {
  const s = await serve();
  try {
    assert.equal((await post(s.base, body(911, 1))).status, 200);
    await s.mine(1, 'success');
    assert.equal(s.store.revertHeld('nf:911', T0), false);
    const left = s.revertBudget.left();
    assert.equal((await post(s.base, body(912))).status, 200);
    await s.mine(2, 'reverted', 200000n);
    assert.equal(s.store.revertHeld('nf:912', T0), false, 'a plain send is not held');
    assert.equal(left - s.revertBudget.left(), 200000n * 1_000_000_000n, 'its gas is charged');
  } finally { s.close(); }
});

test('once the chain\'s revert allowance is used, calls are refused and plain withdrawals go on', async () => {
  const s = await serve({ dayWei: 400000n * 1_000_000_000n });
  try {
    assert.equal((await post(s.base, body(921, 1))).status, 200);
    await s.mine(1, 'reverted', 380000n);
    const r = await post(s.base, body(922, 2));
    assert.equal(r.status, 503, 'what is left does not cover a call at its gas limit');
    assert.match(r.body.error, /with a call/);
    assert.equal((await post(s.base, body(923))).status, 200, 'a plain withdrawal');
    assert.deepEqual(s.sent, ['withdrawAndCall', 'pool.transact']);
  } finally { s.close(); }
});

test('the revert settings: a day held, 0.02 ETH a day per chain, unless the operator says', () => {
  const env = { EVM_POOL_ADDR: POOL, EVM_POOL_ROUTER_ADDR: ROUTER, EVM_POOL_RPC_URL: 'http://127.0.0.1:1' };
  const cfg = loadKeeperConfig(env);
  assert.equal(cfg.revertHoldSecs, 86400);
  assert.equal(cfg.revertDayWei, 20_000_000_000_000_000n);
  const set = loadKeeperConfig({ ...env, EVM_POOL_KEEPER_REVERT_HOLD_SECS: '172800', EVM_POOL_KEEPER_REVERT_DAY_WEI: '5' });
  assert.equal(set.revertHoldSecs, 172800);
  assert.equal(set.revertDayWei, 5n);
});
