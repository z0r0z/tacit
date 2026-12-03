import assert from 'node:assert/strict';
import { test } from 'node:test';
import { makeFastBridgeClient, makeFastBridgeMarket, termsOf } from '../dapp/fastbridge-client.js';
import { makeCounter } from '../dapp/fastbridge-http.js';
import { makeAdPublisher, gatewayOf } from '../dapp/fastbridge-mailbox.js';
import { AD_MEMBERS, checkAd } from '../dapp/fastbridge-board.js';
import { bytesToHex, secp } from '../dapp/vendor/tacit-deps.min.js';

const at = 1_800_000_000, amount = '10000', asset = 'ab'.repeat(32);
const key = new Uint8Array(32).fill(7), claimPub = bytesToHex(secp.getPublicKey(key, true));
const info = { btcAsset: asset, evmAsset: asset, claimPub, minAmount: '1', maxAmount: amount, feeBps: 20, flatFee: '0',
  csvBlocks: 144, evmWindowSecs: 14400, lineageBps: 300, anyTac: false };
const answer = (request, extra) => ({
  status: 200, body: { id: 'quote', btcAsset: asset, evmAsset: asset, claimPub, csvBlocks: 144,
    btcValue: amount, evmAmount: request.lineage ? '9740' : '9980', validUntil: at + 600,
    ...(request.lineage ? { lineage: true } : {}), ...(request.recoveryClass ? { recoveryClass: request.recoveryClass } : {}), ...extra },
});
const direct = (counter) => makeFastBridgeClient({ lp: counter, btc: {}, now: () => at });
const marketAt = (counter) => makeFastBridgeMarket({ btc: {}, now: () => at, counterFor: () => counter });
const provider = (kind, terms) => ({ ref: { kind, claimPub }, terms: termsOf(terms) });

test('known capability quotes the selected class and keeps the signed upper bound and holder fee policy', async () => {
  const requests = [];
  let override = {};
  const counter = makeCounter(async (method, path, body) => {
    if (path === '/info') return { status: 200, body: { ...info, recoveryPricing: true } };
    assert.equal(method, 'POST'); assert.equal(path, '/quote');
    requests.push(body);
    return answer(body, override);
  });
  assert.equal((await direct(counter).terms()).recoveryPricing, true);
  const lp = provider('http', await counter.info()), market = marketAt(counter);
  for (const recoveryClass of ['clean', 'long', 'pool-exit', 'mixed']) {
    const { quotes, failed } = await market.quoteAll([lp], amount, { timeoutMs: 30, recoveryClassFor: async () => recoveryClass });
    assert.equal(failed.length, 0);
    assert.deepEqual(requests.at(-1), { amount, ...(recoveryClass === 'clean' ? {} : { lineage: true }), recoveryClass });
    assert.equal(quotes[0].quote.recoveryClass, recoveryClass);
    assert.equal(quotes[0].quote.aboveTerms, false);
  }
  override = { evmAmount: '9400' }; // 6% charged versus the 3.2% signed ceiling and 5% page warning.
  const { quotes } = await market.quoteAll([lp], amount, { timeoutMs: 30, maxFeeBps: 400, recoveryClassFor: () => 'long' });
  assert.equal(quotes[0].quote.aboveTerms, true);
  assert.equal(quotes[0].quote.aboveWant, true);
  assert.equal(quotes[0].quote.highFee, true);
  override = { evmAmount: '1' };
  await assert.rejects(() => direct(counter).quote(amount, { recoveryClass: 'long', lineage: true }), /above the limit/);
});

test('an old-format board ad can negotiate the class before a quote without a new signed member', async () => {
  const ad = await makeAdPublisher({ board: { putAd: async () => {} }, claimPriv: key, claimPub, keys: gatewayOf(key), now: () => at,
    handle: async ({ path }) => path === '/info' ? { status: 200, body: { ...info, recoveryPricing: true } } : { status: 404 },
  }).publish();
  assert.equal(AD_MEMBERS.includes('recoveryPricing'), false);
  assert.equal(checkAd(ad, at).recoveryPricing, undefined);
  const calls = [], counter = makeCounter(async (_method, _path, body) => {
    calls.push(body);
    return body.recoveryClass ? answer(body) : { status: 400, body: { needsRecoveryClass: true } };
  });
  const { quotes } = await marketAt(counter).quoteAll([provider('mailbox', ad)], amount, { timeoutMs: 30, recoveryClassFor: () => 'long' });
  assert.equal(quotes[0].quote.recoveryClass, 'long');
  assert.deepEqual(calls, [{ amount }, { amount, recoveryClass: 'long', lineage: true }]);
});

test('legacy servers receive the original request and an ordinary refusal does not trigger another request', async () => {
  const calls = [];
  let unavailable = false;
  const counter = makeCounter(async (_m, _p, body) => {
    calls.push(body);
    return unavailable ? { status: 503, body: { needsRecoveryClass: true } } : answer(body);
  });
  const market = marketAt(counter), lp = provider('mailbox', info);
  const options = { timeoutMs: 30, lineage: true, recoveryClassFor: () => assert.fail('legacy provider classified notes') };
  assert.equal((await market.quoteAll([lp], amount, options)).quotes.length, 1);
  unavailable = true;
  assert.equal((await market.quoteAll([lp], amount, options)).failed.length, 1);
  assert.deepEqual(calls, [{ amount, lineage: true }, { amount, lineage: true }]);
});

test('a missing, mismatched or unsolicited class and a different surcharge mode cannot authorize a lock', async () => {
  for (const extra of [{ recoveryClass: undefined }, { recoveryClass: 'pool-exit' }, { lineage: false }]) {
    const fb = direct(makeCounter(async (_m, _p, body) => answer(body, extra)));
    await assert.rejects(() => fb.quote(amount, { recoveryClass: 'long', lineage: true }), /does not cover/);
  }
  const unsolicited = direct(makeCounter(async (_m, _p, body) => answer(body, { recoveryClass: 'clean' })));
  await assert.rejects(() => unsolicited.quote(amount), /does not cover/);
});
