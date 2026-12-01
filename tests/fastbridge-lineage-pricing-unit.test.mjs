// Offline unit tests for opt-in TAC recovery pricing; no network, wallet, storage or new dependencies.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeLineagePricing, recoveryClass } from '../dapp/fastbridge-lineage-pricing.js';

const TXID = 'ab'.repeat(32), VOUT = 7;
const CONFIG = { haircutBps: { clean: 0, long: 1000, pool: 2500 }, costUnits: '100', marginBps: 30 };
const ceilBps = (amount, bps) => (amount * bps + 9999n) / 10000n;
const pointKey = (point) => point.txid + ':' + point.vout;
const reader = (verdict) => async (points) => new Map(points.map((point) => [pointKey(point), verdict]));
const pricing = (verdict = { state: 'tracked' }, config = CONFIG) => makeLineagePricing(config, reader(verdict));
const offer = (amount, payout, extra = {}) => ({
  btc: { txid: TXID, vout: VOUT, value: String(amount) },
  evm: { amount: String(payout) },
  ...extra,
});

test('recoveryClass leaves two transfers after the actual lock output', () => {
  assert.equal(recoveryClass({ state: 'tracked' }), 'clean');
  for (const hops of [0, 1, 253, 254]) assert.equal(recoveryClass({ state: 'traced', hops }), 'clean', String(hops));
  for (const hops of [255, 256, 257, 400]) assert.equal(recoveryClass({ state: 'traced', hops }), 'long', String(hops));
  assert.equal(recoveryClass({ state: 'long' }), 'long', 'a capped walk is not exact depth evidence');
});

test('recoveryClass distinguishes pool-origin evidence from unknown provenance', () => {
  for (const through of ['shielded', 'pool']) assert.equal(recoveryClass({ state: 'unprovable', through }), 'pool');
  for (const through of ['arrived', 'other', 'poolExit', '', null, undefined]) {
    assert.equal(recoveryClass({ state: 'unprovable', through }), null, String(through));
  }
  for (const verdict of [null, undefined, {}, 'clean', 3, { state: 'unread' }, { state: 'future' }, { state: 'clean' }]) {
    assert.equal(recoveryClass(verdict), null);
  }
});

test('malformed traced hop counts cannot be clean evidence', () => {
  for (const hops of [undefined, null, -1, 1.5, '254', NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal(recoveryClass({ state: 'traced', hops }), null, String(hops));
  }
});

test('quotes use the worst enabled haircut unless a class is requested', () => {
  const p = pricing();
  assert.equal(p.maxPayout('10000'), 7369n);
  assert.equal(p.maxPayout(10000n, null), 7369n);
  assert.equal(p.maxPayout(10000, 'clean'), 9870n);
  assert.equal(p.maxPayout('10000', 'long'), 8869n);
  assert.equal(p.maxPayout('10000', 'pool'), 7369n);
  assert.deepEqual(p.view(), { haircutBps: { clean: 0, long: 1000, pool: 2500 }, costUnits: '100', marginBps: 30, quoteHaircutBps: 2500 });
  assert.equal(p.anyTac, true);
});

test('disabled classes cannot be quoted or admitted', async () => {
  const config = { haircutBps: { clean: 0 }, costUnits: 0, marginBps: 0 };
  const p = pricing({ state: 'unprovable', through: 'shielded' }, config);
  assert.equal(p.anyTac, false);
  for (const kind of ['long', 'pool', 'poolExit', 'unknown', '', 0, false, {}]) {
    assert.throws(() => p.maxPayout('10000', kind), (error) => error.status === 400, String(kind));
  }
  assert.match((await p.admit({ offer: offer(10000, 9000) })).why, /no recovery floor configured for pool/);
});

test('config and reader are explicit, integer-only and bounded', () => {
  const vet = reader({ state: 'tracked' });
  for (const config of [null, undefined, 0, 'config']) assert.throws(() => makeLineagePricing(config, vet));
  assert.throws(() => makeLineagePricing(CONFIG));
  assert.throws(() => makeLineagePricing(CONFIG, {}));
  for (const config of [
    { ...CONFIG, haircutBps: {} },
    { ...CONFIG, haircutBps: { clean: 0, mystery: 1 } },
    { ...CONFIG, haircutBps: { clean: 10001 } },
    { ...CONFIG, haircutBps: { clean: -1 } },
    { ...CONFIG, haircutBps: { clean: 1.5 } },
    { ...CONFIG, haircutBps: { clean: '01' } },
    { ...CONFIG, costUnits: undefined },
    { ...CONFIG, costUnits: -1 },
    { ...CONFIG, costUnits: 0.1 },
    { ...CONFIG, costUnits: '1e3' },
    { ...CONFIG, marginBps: undefined },
    { ...CONFIG, marginBps: -1 },
    { ...CONFIG, marginBps: 10000 },
    { ...CONFIG, marginBps: 1.5 },
  ]) assert.throws(() => makeLineagePricing(config, vet));
  for (const kind of ['clean', 'long', 'pool']) {
    assert.throws(() => makeLineagePricing({ haircutBps: { [kind]: 9990 }, costUnits: 0, marginBps: 11 }, vet), /haircut plus margin/);
  }
  assert.equal(makeLineagePricing({ haircutBps: { clean: 10000 }, costUnits: 0, marginBps: 0 }, vet).maxPayout(10000), 0n);
});

test('pricing snapshots parsed config and returns an independent view', () => {
  const config = { haircutBps: { clean: 0, pool: '2500' }, costUnits: 100n, marginBps: '30' };
  const p = pricing(undefined, config), expected = p.maxPayout(10000);
  config.haircutBps.pool = 0;
  config.costUnits = 0n;
  config.marginBps = '0';
  const view = p.view();
  view.haircutBps.pool = 0;
  view.costUnits = '0';
  assert.equal(p.maxPayout(10000), expected);
  assert.equal(p.view().haircutBps.pool, 2500);
});

test('amounts use canonical unsigned integers, including arbitrary-size BigInts', () => {
  const p = pricing();
  for (const amount of [undefined, null, true, false, {}, [], '', '01', '1.0', ' 1', '1 ', '1e3', '0x10', '-1', -1, -1n, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => p.maxPayout(amount), String(amount));
  }
  for (const amount of [1n, 10000n, 10n ** 40n]) {
    assert.equal(p.maxPayout(String(amount)), p.maxPayout(amount));
  }
  assert.ok(p.maxPayout(0n) <= 0n, 'an uneconomic amount is not made into a positive payout');
});

test('haircuts round against gross, with full cost and a guarded profit ceiling', () => {
  const p = pricing(undefined, { haircutBps: { clean: 0, long: 1, pool: 2500 }, costUnits: 100, marginBps: 30 });
  const gross = 10001n;
  assert.equal(gross - gross * 9999n / 10000n, 2n, 'a fractional haircut requires two base units, not one');
  const payout = p.maxPayout(gross, 'long');
  assert.equal(payout, gross - ceilBps(gross, 31n) - 100n - 1n);
  assert.ok(gross - payout >= ceilBps(gross, 1n) + 100n + ceilBps(gross, 30n));
  const zeroMargin = pricing(undefined, { haircutBps: { pool: 2500 }, costUnits: 1000, marginBps: 0 });
  assert.equal(zeroMargin.maxPayout(10000), 6500n, 'recovery 7500 minus full reserve 1000, not a discounted reserve');
});

test('aggregate rounding stays monotone while covering both individual ceilings', () => {
  for (const haircut of [0n, 1n, 37n, 1000n, 1001n, 2500n, 9999n]) {
    for (const margin of [0n, 1n, 30n, 137n]) {
      if (haircut + margin > 10000n) continue;
      const p = pricing(undefined, { haircutBps: { clean: haircut }, costUnits: 7n, marginBps: margin });
      let previous = p.maxPayout(0n);
      for (let gross = 1n; gross <= 10010n; gross++) {
        const payout = p.maxPayout(gross);
        assert.ok(payout >= previous, 'payout must remain monotone for capacity inversion');
        assert.ok(gross - payout >= ceilBps(gross, haircut) + 7n + ceilBps(gross, margin), 'both individual percentage ceilings and the full reserve must be covered');
        previous = payout;
      }
    }
  }
});

test('admission vets the real lock output and accepts only its actual class floor', async () => {
  const seen = [];
  const p = makeLineagePricing(CONFIG, async (points) => {
    seen.push(points);
    return reader({ state: 'tracked' })(points);
  });
  const payout = p.maxPayout(10000, 'clean');
  assert.equal(await p.admit({ offer: offer(10000, payout) }), null);
  assert.deepEqual(seen, [[{ txid: TXID, vout: VOUT }]]);
  assert.match((await p.admit({ offer: offer(10000, payout + 1n) })).why, /payout exceeds/);
});

test('a spoofed cheap class cannot buy pool-origin TAC at the clean payout', async () => {
  const p = pricing({ state: 'unprovable', through: 'shielded' });
  const spoof = offer(10000, p.maxPayout(10000, 'clean'), { class: 'clean', recoveryClass: 'clean' });
  spoof.btc.class = 'clean';
  assert.match((await p.admit({ offer: spoof, quote: { class: 'clean' } })).why, /pool recovery floor/);
  assert.equal(await p.admit({ offer: offer(10000, p.maxPayout(10000, 'pool')) }), null);
});

test('post-lock depth boundary uses long pricing rather than a clean hint', async () => {
  const clean = pricing({ state: 'traced', hops: 254 });
  const long = pricing({ state: 'traced', hops: 255 });
  const cleanPayout = clean.maxPayout(10000, 'clean');
  assert.equal(await clean.admit({ offer: offer(10000, cleanPayout) }), null);
  assert.match((await long.admit({ offer: offer(10000, cleanPayout) })).why, /long recovery floor/);
  assert.equal(await long.admit({ offer: offer(10000, long.maxPayout(10000, 'long')) }), null);
});

test('capped histories need both floors and use the worse long/pool assumption', async () => {
  const p = pricing({ state: 'long', hops: 256, max: 255 });
  assert.match((await p.admit({ offer: offer(10000, p.maxPayout(10000, 'long')) })).why, /payout exceeds/);
  assert.equal(await p.admit({ offer: offer(10000, p.maxPayout(10000, 'pool')) }), null);
  const onlyLong = pricing({ state: 'long' }, { haircutBps: { long: 1000 }, costUnits: 100, marginBps: 30 });
  assert.match((await onlyLong.admit({ offer: offer(10000, onlyLong.maxPayout(10000)) })).why, /pool-origin recovery floor too/);
  const worseLong = pricing({ state: 'long' }, { haircutBps: { long: 4000, pool: 1000 }, costUnits: 100, marginBps: 30 });
  assert.match((await worseLong.admit({ offer: offer(10000, worseLong.maxPayout(10000, 'pool')) })).why, /payout exceeds/);
  assert.equal(await worseLong.admit({ offer: offer(10000, worseLong.maxPayout(10000, 'long')) }), null);
});

test('unread and unavailable readers retry; unsupported evidence fails closed', async () => {
  for (const verdict of [undefined, { state: 'unread' }]) {
    assert.equal((await makeLineagePricing(CONFIG, reader(verdict)).admit({ offer: offer(10000, 1) })).retry, true);
  }
  for (const verdict of [{ state: 'future' }, { state: 'traced', hops: '254' }, { state: 'unprovable', through: 'arrived' }, { state: 'unprovable', through: 'other' }]) {
    const rejected = await pricing(verdict).admit({ offer: offer(10000, 1) });
    assert.match(rejected.why, /unknown or unsupported/);
    assert.equal(rejected.retry, false);
  }
  for (const vet of [async () => { throw new Error('offline'); }, async () => null, async () => ({})]) {
    assert.equal((await makeLineagePricing(CONFIG, vet).admit({ offer: offer(10000, 1) })).retry, true);
  }
});

test('malformed locks and nonpositive or excessive payouts never admit', async () => {
  let reads = 0;
  const p = makeLineagePricing(CONFIG, async (points) => { reads++; return reader({ state: 'tracked' })(points); });
  for (const malformed of [null, {}, { btc: {} }, offer('1.5', 1), offer(10000, '01'), offer(-1, 1), offer(10000, -1), { btc: { txid: 'xx', vout: 0, value: '10000' }, evm: { amount: '1' } }, { btc: { txid: TXID, vout: -1, value: '10000' }, evm: { amount: '1' } }, { btc: { txid: TXID, vout: 1.5, value: '10000' }, evm: { amount: '1' } }]) {
    assert.match((await p.admit({ offer: malformed })).why, /malformed TAC lock/);
  }
  assert.equal(reads, 0, 'malformed offers do not spend lineage reads');
  for (const payout of [0n, 9871n]) assert.match((await p.admit({ offer: offer(10000, payout) })).why, /payout exceeds/);
  assert.notEqual(await p.admit({ offer: offer(0, 1) }), null);
});
