// Offline unit tests for the stuck-TAC pricing / policy rule (Option C).
// Run with: node --test dapp/test-stuck-tac-policy.mjs
// or: node dapp/test-stuck-tac-policy.mjs

import { makeQuoter } from './fastbridge-provider.js';
import { feeOf, lineageFeeOf, lineageRateOf, offersLineage } from './fastbridge-price.js';
import { makeCounter } from './fastbridge-http.js';
import { makeFastBridgeClient, termsOf } from './fastbridge-client.js';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

const baseParams = {
  minAmount: 1n,
  maxAmount: 1_000_000n * 10n ** 18n,
  feeBps: 30,
  flatFee: 0n,
  rate: { num: 1n, den: 1n },
  claimPub: '02' + '11'.repeat(32),
  btcAsset: 'f0bbe868af10c6c67652a99709bf32048d1aa7194efe3e9a1ef1bde43f94762b',
  evmAsset: '0x' + '22'.repeat(20),
  csvBlocks: 144,
  evmWindowSecs: 7200,
  minConfsFor: () => 1,
};

function quoter(extra = {}) {
  return makeQuoter({
    store: { put: async () => {}, get: async () => null },
    now: () => 1_700_000_000,
    params: { ...baseParams, ...extra },
    macKey: null,
  });
}

describe('stuck-TAC pricing (Option C)', () => {
  it('refuses lineage quotes when no lineage bps are set (safe by default)', () => {
    const q = quoter({});
    assert.throws(() => q.price(100n * 10n ** 18n, { lineage: true }), /does not take TAC/);
  });

  it('refuses a long lineage quote when only the pool rate is set', () => {
    const q = quoter({ poolExitBps: 200 });
    assert.throws(() => q.price(100n * 10n ** 18n, { lineage: true, class: 'long' }), /does not take TAC/);
  });

  it('prices clean notes with only the base fee', () => {
    const q = quoter({ lineageBps: 150 });
    const { fee, evmAmount } = q.price(100n * 10n ** 18n, { lineage: false });
    // 30 bps of 100 TAC = 0.3 TAC
    assert.equal(fee, 3n * 10n ** 17n);
    assert.equal(evmAmount, 100n * 10n ** 18n - fee);
  });

  it('adds lineageBps for a generic lineage quote', () => {
    const q = quoter({ lineageBps: 150 });
    const a = 100n * 10n ** 18n;
    const { fee } = q.price(a, { lineage: true });
    // base 30 + lineage 150 = 180 bps → 1.8 TAC
    assert.equal(fee, 18n * 10n ** 17n);
  });

  it('uses longHistoryBps when class is long', () => {
    const q = quoter({ lineageBps: 150, longHistoryBps: 100, poolExitBps: 200 });
    const a = 100n * 10n ** 18n;
    const { fee } = q.price(a, { lineage: true, class: 'long' });
    // base 30 + long 100 = 130 bps → 1.3 TAC
    assert.equal(fee, 13n * 10n ** 17n);
  });

  it('uses poolExitBps when class is pool / shielded', () => {
    const q = quoter({ lineageBps: 150, longHistoryBps: 100, poolExitBps: 200 });
    const a = 100n * 10n ** 18n;
    const { fee: f1 } = q.price(a, { lineage: true, class: 'pool' });
    const { fee: f2 } = q.price(a, { lineage: true, class: 'shielded' });
    // base 30 + pool 200 = 230 bps → 2.3 TAC
    assert.equal(f1, 23n * 10n ** 17n);
    assert.equal(f2, 23n * 10n ** 17n);
  });

  it('keeps the class on lineage quotes', async () => {
    const made = await quoter({ lineageBps: 150 }).quote(100n * 10n ** 18n, { lineage: true, class: 'long' });
    assert.equal(made.class, 'long');
  });

  it('falls back to lineageBps when the specific class fields are absent', () => {
    const q = quoter({ lineageBps: 150 });
    const a = 100n * 10n ** 18n;
    const { fee } = q.price(a, { lineage: true, class: 'long' });
    assert.equal(fee, 18n * 10n ** 17n); // 30 + 150
  });

  it('exposes the three bps on the quoter object', () => {
    const q = quoter({ lineageBps: 150, longHistoryBps: 100, poolExitBps: 200 });
    assert.equal(q.lineageBps, 150);
    assert.equal(q.longHistoryBps, 100);
    assert.equal(q.poolExitBps, 200);
  });

  it('offers and prices class-specific lineage rates', () => {
    const amount = 100n * 10n ** 18n, terms = { feeBps: 30, flatFee: 0n, longHistoryBps: 100, poolExitBps: 200 };
    assert.equal(offersLineage(terms), true);
    assert.equal(lineageRateOf(terms, 'long'), 100);
    assert.equal(lineageRateOf(terms, 'pool'), 200);
    assert.equal(lineageRateOf(terms, 'shielded'), 200);
    assert.equal(lineageRateOf({ lineageBps: 150, poolExitBps: 200 }, 'long'), 150, 'a long class falls back to lineageBps');
    assert.equal(lineageRateOf({ lineageBps: 150, longHistoryBps: 100, poolExitBps: 200 }, 'unknown'), 150);
    assert.equal(lineageFeeOf(terms, amount, 'long'), 1n * 10n ** 18n);
    assert.equal(feeOf(terms, amount, { lineage: true, class: 'pool' }), 23n * 10n ** 17n);
    assert.equal(offersLineage({ longHistoryBps: 100 }), true);
    assert.equal(offersLineage({ poolExitBps: 200 }), true);
    for (const bad of [null, 0, -1, 1.5, 10001, '200']) assert.equal(offersLineage({ poolExitBps: bad }), false, String(bad));
  });

  it('passes a valid lineage class in the provider request and parses class rates from terms', async () => {
    const calls = [];
    const counter = makeCounter(async (...call) => { calls.push(call); return { status: 200, body: { id: 'quote' } }; });
    await counter.quote(100n, { lineage: true, class: 'shielded' });
    assert.deepEqual(calls[0], ['POST', '/quote', { amount: '100', lineage: true, class: 'shielded' }]);
    const base = { feeBps: 30, flatFee: '0', minAmount: '1', maxAmount: '2' };
    assert.equal(termsOf({ ...base, longHistoryBps: 100, poolExitBps: 200 }).longHistoryBps, 100);
    assert.equal(termsOf({ ...base, longHistoryBps: 100, poolExitBps: 200 }).poolExitBps, 200);
    assert.equal(termsOf({ ...base, anyTac: true, longHistoryBps: 100, poolExitBps: 200 }).longHistoryBps, null);
    assert.equal(termsOf({ ...base, longHistoryBps: 10001, poolExitBps: 0 }).longHistoryBps, null);
    assert.equal(termsOf({ ...base, longHistoryBps: 10001, poolExitBps: 0 }).poolExitBps, null);
  });

  it('preserves the provider class on the client quote', async () => {
    const counter = {
      async quote(amount, options) {
        assert.deepEqual(options, { lineage: true, class: 'pool' });
        return {
          id: 'quote', claimPub: '02' + '11'.repeat(32), btcAsset: 'aa'.repeat(32), evmAsset: 'bb'.repeat(32),
          btcValue: String(amount), evmAmount: String(BigInt(amount) - 1n), csvBlocks: 144, validUntil: 2000, takeSats: 0,
          lineage: true, class: 'pool',
        };
      },
    };
    const client = makeFastBridgeClient({ lp: counter, btc: {}, evm: {}, store: {}, seed: new Uint8Array(32), now: () => 1000 });
    const quote = await client.quote(100n, { lineage: true, class: 'pool' });
    assert.equal(quote.class, 'pool');
  });
});

console.log('All stuck-TAC policy tests passed.');
