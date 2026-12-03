import assert from 'node:assert/strict';
import { recoveryClassOf } from '../dapp/fastbridge-recovery-class.js';
import { makeCounter } from '../dapp/fastbridge-http.js';
import { recoveryPricing, recoveryTerms } from '../fastbridge-lp/lib/recovery-pricing.mjs';
import { VALUE, world } from './lib/fastbridge-world.mjs';
import { bothDone, configFor, service, startSwap } from './lib/lp-harness.mjs';

const tracked = { state: 'tracked' };
const traced = (hops) => ({ state: 'traced', hops });
const exit = { state: 'unprovable', through: 'shielded' };

const cases = [];
const test = (name, fn) => cases.push([name, fn]);

test('the class describes the entire fast lock including the lock and take transfers', () => {
  assert.equal(recoveryClassOf([traced(253)]), 'clean');
  assert.equal(recoveryClassOf([traced(254)]), 'long');
  assert.equal(recoveryClassOf([traced(180), traced(90)]), 'long');
  assert.equal(recoveryClassOf([traced(254), exit]), 'mixed');
  assert.equal(recoveryClassOf([exit]), 'pool-exit');
  assert.equal(recoveryClassOf([tracked, tracked]), 'clean');
  for (const verdicts of [[], [tracked, traced(5)], [{ state: 'unread' }], [{ state: 'unprovable', through: 'other' }]]) {
    assert.equal(recoveryClassOf(verdicts), null);
  }
});

async function setup(actualVerdict) {
  let svc;
  const counter = makeCounter((method, path, body) => svc.handle({ method, path, body }));
  const w = world({ funds: 0, userCounter: () => counter });
  w.lEvm.fund(VALUE, 'ordinary');
  w.lEvm.fund(4900n, 'discounted');
  const policy = { maxAgeSecs: 4000, minReceipts: 2, marginBps: 50, maxBps: 400 };
  const receipts = [0, 1].map((i) => ({
    id: 'lot-' + i, kind: 'long', closedAt: w.clock.now() - 1000 - i,
    originalUnits: String(VALUE), netRecoveredUnits: '4925',
  }));
  const checked = [];
  const config = configFor(w, { quote: { lineageBps: policy.maxBps }, policy: {
    recoveryVet: async (inputs) => {
      checked.push(...inputs);
      return new Map(inputs.map((n) => [`${n.txid}:${n.vout}`, actualVerdict]));
    },
  } });
  config.anyTac = false;
  config.recoveryTerms = (amount, kind, now) => recoveryTerms(recoveryPricing({ policy, receipts }, amount, now), kind);
  const provider = await service(w, { config });
  svc = provider.svc;
  return { w, counter, checked, ...provider };
}

test('quotes use only supported classes, survive restart and stop at the evidence deadline', async () => {
  const p = await setup(tracked);
  assert.equal((await p.counter.info()).lineageBps, 400);
  assert.equal((await p.counter.info()).recoveryPricing, true);
  const old = await p.svc.handle({ method: 'POST', path: '/quote', body: { amount: String(VALUE) } });
  assert.equal(old.status, 400);
  assert.equal(old.body.needsRecoveryClass, true);
  await assert.rejects(p.counter.quote(VALUE, { recoveryClass: 'pool-exit' }), /evidence/);
  await assert.rejects(p.counter.quote(VALUE, { recoveryClass: 'mixed' }), /evidence/);
  assert.equal((await p.counter.quote(VALUE, { recoveryClass: 'clean' })).evmAmount, String(VALUE));
  const q = await p.counter.quote(VALUE, { recoveryClass: 'long' });
  assert.equal(q.evmAmount, '4900');
  assert.equal(q.recoveryClass, 'long');
  assert.equal(q.lineage, true);
  assert.equal(q.validUntil, p.w.clock.now() + 2998);
  assert.deepEqual(await p.quoteStore.list(), []);
  const restarted = await service(p.w);
  assert.deepEqual(await restarted.svc.quoter.get(q.id), q);
  assert.equal(await restarted.svc.quoter.get('10' + q.id.slice(2)), null);
  for (const [kind, version] of [['clean', '10'], ['long', '11'], ['pool-exit', '12'], ['mixed', '13']]) {
    const sealed = await p.svc.quoter.quote(VALUE, { lineage: kind !== 'clean', recovery: { kind, bps: kind === 'clean' ? 0 : 200 } });
    assert.equal(sealed.id.slice(0, 2), version);
    assert.deepEqual(await restarted.svc.quoter.get(sealed.id), sealed);
  }
  p.w.clock.advance(3000);
  await assert.rejects(p.counter.quote(VALUE, { recoveryClass: 'long' }), /evidence/);
});

test('a long lock at its recorded price completes on the simulated chains', async () => {
  const p = await setup({ state: 'long' });
  const q = await p.counter.quote(VALUE, { recoveryClass: 'long' });
  await startSwap(p.w, q);
  await p.w.run(bothDone(p.w));
  assert.ok((await p.w.lp()).take);
  assert.deepEqual(p.checked[0], { txid: p.w.note.txid, vout: p.w.note.vout });
});

test('a client claiming a clean class cannot obtain its pool payout for a shielded exit', async () => {
  const p = await setup(exit);
  const q = await p.counter.quote(VALUE, { recoveryClass: 'clean' });
  await startSwap(p.w, q);
  await p.w.run(async () => (await p.w.user())?.phase === 'refund-wait');
  assert.match((await p.w.user()).why, /differ from the quoted recovery class/);
  assert.equal(p.w.evm.locks.leaves.length, 0);
  assert.deepEqual(await p.w.lpStore.list(), []);
});

let passed = 0;
for (const [name, run] of cases) {
  try { await run(); passed++; console.log('ok -', name); }
  catch (error) { console.error('FAIL -', name, error); }
}
console.log(`${passed}/${cases.length} passed`);
process.exit(passed === cases.length ? 0 : 1);
