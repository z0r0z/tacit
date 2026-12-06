// Offline unit tests for the stuck-TAC pricing / policy rule (Option C).
// Run with: node --test dapp/test-stuck-tac-policy.mjs
// or: node dapp/test-stuck-tac-policy.mjs

import { makeQuoter } from './fastbridge-provider.js';
import { lineageScreen } from './fast/wire.js';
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
});

describe('lineageScreen (existing behaviour, confirmed)', () => {
  it('refuses unprovable notes when lineage=false', async () => {
    const vet = async () => new Map([['txid:0', { state: 'unprovable', through: 'pool' }]]);
    const screen = lineageScreen(vet);
    const res = await screen([{ txid: 'txid', vout: 0 }], { lineage: false });
    assert.ok(res && res.why);
  });

  it('accepts unprovable notes when lineage=true', async () => {
    const vet = async () => new Map([['txid:0', { state: 'unprovable', through: 'pool' }]]);
    const screen = lineageScreen(vet);
    const res = await screen([{ txid: 'txid', vout: 0 }], { lineage: true });
    assert.equal(res, null);
  });

  it('retries on unread', async () => {
    const vet = async () => new Map([['txid:0', { state: 'unread' }]]);
    const screen = lineageScreen(vet);
    const res = await screen([{ txid: 'txid', vout: 0 }], { lineage: true });
    assert.ok(res && res.retry === true);
  });
});

console.log('All stuck-TAC policy tests passed.');
