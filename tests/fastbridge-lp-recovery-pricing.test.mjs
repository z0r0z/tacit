import assert from 'node:assert/strict';
import { test } from 'node:test';
import { recoveryPricing, recoveryTerms } from '../fastbridge-lp/lib/recovery-pricing.mjs';
import { makeQuoter } from '../fastbridge-lp/lib/pricing.mjs';

const NOW = 1_800_000_000;
const TAC = 100_000_000n;
const units = (tac) => String(BigInt(tac) * TAC);
const policy = { maxAgeSecs: 3600, minReceipts: 2, marginBps: 100, maxBps: 4000 };
const receipt = (id, kind, recovered, { original = 100, closedAt = NOW - 100 } = {}) => ({
  id, kind, closedAt, originalUnits: units(original), netRecoveredUnits: units(recovered),
});
const receipts = [receipt('l1', 'long', 95), receipt('l2', 'long', 90),
  receipt('p1', 'pool-exit', 85), receipt('p2', 'pool-exit', 80, { closedAt: NOW - 1200 })];
const price = (rows = receipts, amount = units(100), now = NOW) => recoveryPricing({ policy, receipts: rows }, amount, now);

test('a priced quote covers the larger class loss using the existing TAC quote format', async () => {
  const result = price();
  assert.equal(result.byClass.long.requiredBps, '1100');
  assert.equal(result.byClass['pool-exit'].requiredBps, '2100');
  assert.equal(result.expiresAt, NOW + 2400);
  const originalQuote = {
    minAmount: units(100), maxAmount: units(100), feeBps: 30, flatFee: units(1),
    claimPub: '02' + 'ab'.repeat(32), btcAsset: 'ab'.repeat(32), evmAsset: 'ab'.repeat(32),
    csvBlocks: 144, evmWindowSecs: 14400, minConfsFor: () => 1, validSecs: 600,
  };
  const quoter = makeQuoter({
    store: { put: async () => {}, get: async () => null }, now: () => NOW, macKey: new Uint8Array(32).fill(7),
    params: { ...originalQuote, lineageBps: result.lineageBps },
  });
  const plain = await quoter.quote(units(100));
  const stuck = await quoter.quote(units(100), { lineage: true });
  assert.equal(BigInt(plain.evmAmount) - BigInt(stuck.evmAmount), 21n * TAC);
  assert.equal((await quoter.get(stuck.id)).lineage, true);
});

test('a replay uses only comparable lots closed at quote time and within the evidence window', () => {
  const rows = [
    ...receipts,
    receipt('future', 'pool-exit', 0, { closedAt: NOW + 1 }),
    receipt('stale', 'pool-exit', 0, { closedAt: NOW - policy.maxAgeSecs }),
    receipt('small', 'pool-exit', 0, { original: 99 }),
    receipt('large', 'pool-exit', 0, { original: 201 }),
  ];
  assert.equal(price(rows).lineageBps, 2100);
  assert.equal(price(rows, units(101)).lineageBps, null, 'do not apply the rate to a bigger quote');
  assert.equal(price(receipts, units(100), NOW + 2400).lineageBps, null, 'a class has too few receipts once its evidence expires');
  assert.equal(price(rows, units(100), NOW + 1).byClass['pool-exit'].status, 'above-cap');
});

test('a larger comparable settlement keeps the entire observed loss and rounds the surcharge up', () => {
  const larger = receipt('larger', 'long', 129, { original: 150 });
  larger.netRecoveredUnits = String(129n * TAC - 1n);
  const priced = price([...receipts, larger]);
  assert.equal(priced.byClass.long.worstLossUnits, String(21n * TAC + 1n));
  assert.equal(priced.lineageBps, 2201);
});

test('a write-off with execution costs pauses the combined surcharge', () => {
  const result = price([...receipts, receipt('loss', 'long', -1)]);
  assert.equal(result.byClass.long.status, 'above-cap');
  assert.equal(result.byClass.long.requiredBps, '10200');
  assert.equal(result.lineageBps, null);
  assert.equal(result.expiresAt, null);
  assert.equal(recoveryTerms(result, 'long'), null);
  assert.equal(recoveryTerms(result, 'mixed'), null);
  assert.equal(recoveryTerms(result, 'unknown'), null);
  assert.equal(recoveryTerms(result, 'pool-exit').bps, 2100);
  assert.deepEqual(recoveryTerms(result, 'clean'), { bps: 0, expiresAt: null });
});

test('a profitable lot cannot offset the loss on another lot; the configured cap is inclusive', () => {
  const rows = [...receipts, receipt('favourable', 'long', 140), receipt('at-cap', 'long', 61)];
  const result = price(rows);
  assert.equal(result.byClass.long.worstLossUnits, units(39));
  assert.equal(result.lineageBps, policy.maxBps);
  const worse = { ...rows.at(-1), netRecoveredUnits: String(61n * TAC - 1n) };
  assert.equal(price([...rows.slice(0, -1), worse]).lineageBps, null);
});

test('duplicate lots and imprecise amount fields cannot become pricing evidence', () => {
  assert.throws(() => price([...receipts, { ...receipts[0] }]), /unique and nonempty/);
  assert.throws(() => price([{ ...receipts[0], netRecoveredUnits: 1 }]), /netRecoveredUnits must be a decimal string/);
  assert.throws(() => price(receipts, '0'), /quoteUnits must be a decimal string/);
});
