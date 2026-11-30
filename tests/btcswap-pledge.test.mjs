import test from 'node:test';
import assert from 'node:assert/strict';
import { makeDeskPledge } from '../btcswap-desk/pledge.mjs';
import { makeBtcSwapDesk } from '../dapp/btcswap-desk.js';
import { makeBtcSwapHolder, holderDone } from '../dapp/btcswap-holder.js';
import { makeMemoryStore } from '../fastbridge-lp/lib/store.mjs';

const id = 'aa'.repeat(32), name = id + ':1';
const policy = { outpoints: [name], minDiscountBps: 500, maxLockFeeSats: 1000 };
const note = { txid: id, vout: 1, amount: 1000n, value: 546 };
function setup(spec, { state = 'tracked', fee = 500 } = {}) {
  const store = makeMemoryStore(), quotes = makeMemoryStore(), pledge = makeDeskPledge(spec);
  const desk = makeBtcSwapDesk({ btc: { wallet: { pub: Buffer.from('02' + id, 'hex') } }, seed: new Uint8Array(32), now: () => 1000,
    policy: { asset: id, minAmount: 1n, maxAmount: 1000n, feeBps: fee, pledge }, store, quotes,
    inventory: { notes: async () => [note, { ...note, vout: 2 }] },
    tracking: async ns => new Map(ns.map(n => [n.txid + ':' + n.vout, state])) });
  return { desk, store, quotes };
}
test('only a named and tracked outpoint counts, funded change needs a new pledge', async () => {
  assert.equal(await setup({ ...policy, outpoints: [] }).desk.available(), 0n);
  assert.equal(await setup(policy, { state: 'new' }).desk.available(), 0n);
  const { desk, store } = setup(policy);
  assert.equal(await desk.available(), 1000n);
  await store.put({ id: 'old', phase: 'done', lockPair: {}, noteInputs: [ { txid: id, vout: 1 } ] });
  assert.equal(await desk.available(), 0n);
});
test('the actual TAC ratio must meet the floor, including integer rounding', async () => {
  const { desk } = setup(policy);
  assert.equal((await desk.quote({ amount: '1000' })).quote.out, '950');
  assert.match((await desk.quote({ amount: '999' })).why, /floor/);
  assert.match((await setup(policy, { fee: 499 }).desk.quote({ amount: '1000' })).why, /floor/);
});
test('a quote saved under older terms is refused before chain access', async () => {
  const { desk, quotes } = setup(policy);
  await quotes.put({ id: 'saved', value: '1000', out: '951', validUntil: 2000 });
  const r = await desk.receive({ quoteId: 'saved', offer: { swapId: '00'.repeat(36) } });
  assert.match(r.why, /floor/);
});
test('miner fee uses spent inputs and actual change, including dust omitted by the builder', () => {
  const pledge = makeDeskPledge(policy);
  const pair = { commitTx: { inputs: [{ txid: id, vout: 2 }], outputs: [{ value: 2000 }, { value: 4000 }] },
    revealTx: { outputs: [{ value: 546 }, { value: 1000 }] } };
  const coins = [{ txid: id, vout: 2, value: 6000 }, { txid: id, vout: 3, value: 9999 }];
  assert.equal(pledge.withinLockFee(pair, coins, [note]), true);
  pair.revealTx.outputs[1].value--;
  assert.equal(pledge.withinLockFee(pair, coins, [note]), false);
});
test('invalid pledges fail before quoting', () => {
  for (const bad of [null, {}, { ...policy, outpoints: [id + ':4294967296'] }, { ...policy, outpoints: [id + ':01'] },
    { ...policy, minDiscountBps: -1 }, { ...policy, maxLockFeeSats: 0 }]) assert.throws(() => makeDeskPledge(bad));
});

test('a restart expires an unsent lock but recovers a previously authorized broadcast', async () => {
  const store = makeMemoryStore(), sent = [];
  const btc = { broadcast: async p => {
    assert.equal((await store.get('started')).sending, true);
    sent.push(p.revealTxid);
  } };
  const holder = makeBtcSwapHolder({ store, now: () => 11, btc });
  const record = { id: 'fresh', phase: 'built', startBy: 10, lock: { txid: 'tx' } };
  await store.put(record);
  assert.ok(holderDone(await holder.step(record)));
  assert.equal((await store.get('fresh')).phase, 'expired');
  assert.equal(sent.length, 0);
  const started = { ...record, id: 'started', sending: true };
  await store.put(started);
  assert.equal((await holder.step(started)).phase, 'broadcast');
  assert.deepEqual(sent, ['tx']);
});
