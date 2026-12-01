// Offline integration: real quote sealing and bridge state machines, simulated Bitcoin/pool only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeLineagePricing } from '../dapp/fastbridge-lineage-pricing.js';
import { makeQuoter, makeLpService } from '../dapp/fastbridge-provider.js';
import { world, memStore, VALUE } from './lib/fastbridge-world.mjs';
import { configFor } from './lib/lp-harness.mjs';
import { ASSET } from './lib/chain-sim.mjs';

const cfg = () => ({ haircutBps: { clean: 0, long: 1000, pool: 2500 }, costUnits: '10', marginBps: 30 });
const hx = b => Buffer.from(b).toString('hex');
const verdictMap = (points, verdict) => new Map(points.map(p => [p.txid + ':' + p.vout, verdict]));
const TAC = 'f0bbe868af10c6c67652a99709bf32048d1aa7194efe3e9a1ef1bde43f94762b';

function quoter(pricing, store = memStore()) {
  return makeQuoter({ store, now: () => 1800000000, macKey: new Uint8Array(32).fill(42), params: {
    minAmount: 100, maxAmount: 1_000_000, feeBps: 0, flatFee: 0, claimPub: 'ab'.repeat(33), btcAsset: TAC, evmAsset: TAC,
    csvBlocks: 144, evmWindowSecs: 14400, minConfsFor: () => 1, maxPayout: pricing.maxPayout,
  } });
}

test('class hints only select authenticated payout; v1 seal survives missing stored metadata and tampering fails', async () => {
  const risk = makeLineagePricing(cfg(), async ns => verdictMap(ns, { state: 'traced', hops: 2 }));
  const q = quoter(risk);
  const clean = await q.quote('10000', 'clean'), pool = await q.quote('10000', 'pool');
  assert.equal(clean.evmAmount, '9960');
  assert.equal(pool.evmAmount, '7459');
  assert.equal((await q.quote('10000')).evmAmount, pool.evmAmount, 'old clients receive worst enabled haircut');
  assert.match(clean.id, /^01[0-9a-f]{120}$/);
  assert.deepEqual(await quoter(risk).get(clean.id), clean, 'new quoter/store decodes the existing v1 seal');
  assert.equal(await q.get(clean.id.slice(0, -1) + (clean.id.endsWith('0') ? '1' : '0')), null);
  await assert.rejects(q.quote('10000', 'pretend'), /not enabled/);
});

test('capacity inversion remains monotone with adversarial integer rounding', async () => {
  const risk = makeLineagePricing(cfg(), async () => new Map());
  const q = quoter(risk);
  for (const free of [100n, 1000n, 5000n]) {
    const max = q.maxAmountFor(free);
    if (max > 0n) assert.ok(q.price(max).evmAmount <= free);
    if (max < 1_000_000n) assert.ok(q.price(max + 1n).evmAmount > free);
  }
});

test('HTTP opts in without trusting client hints; advertised floors and capped history reject underpayment', async () => {
  const w = world();
  const c = configFor(w);
  c.quote.btcAsset = c.quote.evmAsset = TAC;
  c.lineagePricing = cfg();
  const btc = { ...w.lBtc, lineage: async ns => verdictMap(ns, { state: 'long', hops: 256 }) };
  const svc = makeLpService({ seed: w.lKeys.seed, btc, evm: w.lEvmCtx, swaps: memStore(), quoteStore: memStore(), config: c, now: w.clock.now });
  await svc.start();
  const info = await svc.handle({ method: 'GET', path: '/info' });
  assert.equal(info.body.lineagePricing.quoteHaircutBps, 2500);
  const quote = await svc.handle({ method: 'POST', path: '/quote', body: { amount: '5000', lineageClass: 'clean' } });
  assert.equal(quote.status, 200);
  const risk = makeLineagePricing(cfg(), btc.lineage);
  const out = await risk.admit({ offer: { btc: { txid: 'ab'.repeat(32), vout: 0, value: quote.body.btcValue }, evm: { amount: quote.body.evmAmount } } });
  assert.match(out.why, /exceeds/);
  const bad = { ...c, quote: { ...c.quote, btcAsset: 'aa'.repeat(32), evmAsset: 'aa'.repeat(32) } };
  assert.throws(() => makeLpService({ seed: w.lKeys.seed, btc, evm: w.lEvmCtx, swaps: memStore(), quoteStore: memStore(), config: bad, now: w.clock.now }), /same-asset TAC/);
});

async function scenario(verdict, requestedClass = null, readError = false) {
  let mode = verdict;
  let asked = [];
  const risk = makeLineagePricing(cfg(), async ns => { asked.push(ns); if (readError) throw new Error('offline'); return verdictMap(ns, mode); });
  const w = world({ lp: { recoveryCheck: risk.admit }, funds: 0 });
  const payout = risk.maxPayout(VALUE, requestedClass);
  w.lEvm.fund(payout, 'priced-inventory');
  w.quote.evmAmount = payout;
  const r = await w.userBl.start({ asset: w.etch.asset, amount: VALUE, notes: [w.note], counterClaimPub: w.lW.wallet.pub, evmAsset: ASSET, evmAmount: payout, quoteId: w.quote.id });
  return { w, r, risk, asked, setVerdict: v => { mode = v; } };
}

test('old bridge protocol completes a swap with pool-origin discount, no new wire fields or signer', async () => {
  const { w, asked } = await scenario({ state: 'unprovable', through: 'shielded' });
  await w.run(async () => (await w.lp())?.phase === 'done' && (await w.user())?.phase === 'done');
  assert.ok(asked.length >= 2, 'admission and pre-send checks');
  const rec = await w.lp();
  assert.equal(asked[0][0].txid, rec.offer.btc.txid);
  assert.equal(asked[0][0].vout, rec.offer.btc.vout, 'entire lock output, not max(parent.hops)');
});

test('a clean hint with capped/hidden pool ancestry is rejected before any pool debit', async () => {
  const { w } = await scenario({ state: 'long', hops: 256 }, 'clean');
  await w.run(async () => (await w.user())?.phase === 'refunded');
  assert.equal(await w.lp(), undefined);
  assert.equal(w.evm.notes.leaves.length, 1, 'only initial inventory exists');
});

test('unknown origin is never treated as a pool exit', async () => {
  const { w } = await scenario({ state: 'unprovable', through: 'arrived' });
  await w.run(async () => (await w.user())?.phase === 'refunded');
  assert.equal(await w.lp(), undefined);
});

test('recovery rule rechecks a resumed locking swap before submitting funds', async () => {
  const { w, setVerdict } = await scenario({ state: 'traced', hops: 2 }, 'clean');
  await w.run(async () => (await w.lp())?.phase === 'locking');
  setVerdict({ state: 'unprovable', through: 'shielded' });
  w.restartLp();
  await w.lpTick();
  assert.equal((await w.lp()).phase, 'aborted');
});

test('lost submit response persists the monitor obligation before the RPC, including a policy change and restart', async () => {
  const { w, setVerdict } = await scenario({ state: 'traced', hops: 2 }, 'clean');
  await w.run(async () => { const r = await w.lp(); return r?.phase === 'locking' && r.lock?.op && !r.lock.jobId; });
  const submit = w.lEvmCtx.submit;
  w.lEvmCtx.submit = async (...args) => { await submit(...args); throw new Error('response lost after submission'); };
  await w.lpTick();
  assert.match((await w.lp()).lastError, /response lost/);
  assert.equal((await w.lp()).recoverySubmitted, true, 'durable before any result');
  setVerdict({ state: 'unprovable', through: 'other' });
  w.lEvmCtx.submit = submit;
  w.restartLp();
  await w.lpTick();
  assert.notEqual((await w.lp()).phase, 'aborted', 'not on-chain yet does not mean never sent');
  await w.run(async () => (await w.lp())?.phase === 'done' && (await w.user())?.phase === 'done');
});

test('an explicit anyTac false still wins over opt-in class configuration', async () => {
  const w = world(), c = configFor(w);
  c.quote.btcAsset = c.quote.evmAsset = TAC;
  c.lineagePricing = cfg(); c.anyTac = false;
  const svc = makeLpService({ seed: w.lKeys.seed, btc: { ...w.lBtc, lineage: async ns => verdictMap(ns, {state:'tracked'}) }, evm: w.lEvmCtx, swaps: memStore(), quoteStore: memStore(), config: c, now: w.clock.now });
  await svc.start();
  assert.equal((await svc.handle({method:'GET',path:'/info'})).body.anyTac, false);
});

test('legacy fee advertisements bound every class quote, including rounding and base fees', () => {
  const p = makeLineagePricing(cfg(), async () => new Map());
  for (const baseBps of [0, 30, 3000]) for (const baseFlat of [0n, 5n, 100n]) {
    const ad = p.advertised(baseBps, baseFlat);
    for (const gross of [1000n, 1001n, 9999n, 10000n, 10001n, 999999n]) for (const kind of ['clean','long','pool',undefined]) {
      const legacyOut = gross - gross*BigInt(baseBps)/10000n - baseFlat;
      const output = legacyOut < p.maxPayout(gross, kind) ? legacyOut : p.maxPayout(gross, kind);
      const advertisedFee = gross*BigInt(ad.feeBps)/10000n + BigInt(ad.flatFee);
      assert.ok(gross-output <= advertisedFee, 'old feeOf(ad) must not mark a valid risk quote aboveTerms');
    }
  }
  assert.equal(quoter(p).price(10000n).fee, 10000n-quoter(p).price(10000n).evmAmount);
});

test('enabling pricing does not abandon legacy in-flight records whose submit history is unknown', async () => {
  const { w, setVerdict } = await scenario({state:'traced',hops:2}, 'clean');
  await w.run(async () => (await w.lp())?.phase === 'locking');
  const rec = await w.lp(); delete rec.recoveryChecked; await w.lpStore.put(rec);
  setVerdict({state:'unprovable',through:'other'});
  w.restartLp(); await w.lpTick();
  assert.notEqual((await w.lp()).phase,'aborted');
});

test('a known on-chain pool lock is never abandoned by a new recovery refusal', async () => {
  const { w, setVerdict } = await scenario({ state: 'traced', hops: 2 }, 'clean');
  await w.run(async () => { const r = await w.lp(); return r?.phase === 'offered'; });
  setVerdict({ state: 'unprovable', through: 'other' });
  await w.run(async () => (await w.lp())?.phase === 'done' && (await w.user())?.phase === 'done');
});
