import { test } from 'node:test';
import assert from 'node:assert/strict';
import { poolRoute, checkPool, deposit, withdrawal, mountPosition } from '../dapp/farm/position.js';

const id = '0x' + 'a'.repeat(64);
const pool = { assetA: 'a', assetB: 'b', reserveA: 100n, reserveB: 250n, totalShares: 100n, feeBps: 5 };
test('exact pool links and integer quotes', () => {
  assert.equal(poolRoute('pool-' + id), id);
  assert.equal(poolRoute('pool-' + id + '0'), null);
  assert.throws(() => checkPool({ routePoolId: () => 'other' }, id, pool));
  assert.deepEqual(deposit(pool, 3n), { a: 3n, b: 8n, shares: 3n });
  assert.deepEqual(deposit(pool, 8n, 1), { a: 4n, b: 8n, shares: 3n });
  assert.deepEqual(withdrawal(pool, 3n), { a: 3n, b: 7n, shares: 3n });
  assert.throws(() => withdrawal(pool, 100n));
});

test('review before settlement, reject moved quotes and redeem only the chosen pool', async ctx => {
  const inputs = [{ value: '' }, { value: '' }], tabs = inputs.map(() => ({ setAttribute() {} }));
  const go = {}, info = {}, select = { replaceChildren(first) { this.value = first?.value || ''; } };
  globalThis.Option = class { constructor(label, value) { this.value = value; } };
  ctx.after(() => { delete globalThis.Option; });
  const host = { querySelectorAll: s => s === 'input' ? inputs : tabs,
    querySelector: s => ({ '.lp-action': go, '.lp-info': info, select })[s] || {} };
  let r = pool, sent = 0;
  const notes = ['a', 'b', 'wrong', 'lp'].map(asset => ({ asset, value: 30n, leaf: asset }));
  const t = { cfg: { chainId: 1, pool: 'contract' }, routePoolId: () => id, lpShareId: () => 'lp',
    assets: ['a', 'b'].map(assetId => ({ assetId, ticker: assetId, tacitDecimals: 0 })),
    balance: async () => ({ notes }),
    lpAdd: args => {
      assert.equal(args.contributeA, 4n);
      assert.equal(args.contributeB, 10n);
      assert.equal(args.feeBps, 5);
      return args.selfSettle({});
    },
    lpRemove: args => {
      assert.equal(args.shareNote, notes[3]);
      return args.selfSettle({});
    } };
  await mountPosition(host, id, { getUx: async () => t, contract: 'contract', read: async () => r,
    current: () => true, busy: () => false, heading() {}, lock() {}, esc: String, plain: String, parseUnits: BigInt,
    W: { account: 'gas' }, openKey() {}, session: () => ({ unlocked: true, key: { pubHex: 'key' }, priv() {} }),
    run: () => ({ wait() {} }), walletSettle: () => () => ({ txHash: ++sent }) });
  inputs[0].value = '4';
  inputs[0].oninput();
  assert.equal(inputs[1].value, '10');
  await go.onclick();
  assert.equal(sent, 0);
  r = { ...pool, reserveB: 300n };
  await go.onclick();
  assert.match(info.textContent, /Quote changed/);
  assert.equal(sent, 0);
  r = pool;
  await go.onclick();
  await go.onclick();
  assert.equal(sent, 1);
  tabs[1].onclick();
  await go.onclick();
  assert.equal(sent, 1);
  await go.onclick();
  assert.equal(sent, 2);
});
