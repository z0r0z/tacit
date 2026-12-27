import assert from 'node:assert/strict';
import test from 'node:test';
import { makeStuckTacPolicy, priceStuckTac, stuckTacExposure } from '../dapp/fast/stuck-tac-policy.mjs';

const quote = {
  amount: 10_001n,
  classes: ['clean', 'long-history', 'pool-exit'],
  exposure: 5_000n,
  exposureCap: 15_001n,
  now: 1_000,
  fixedCost: 3n,
  reserveBps: 25,
  maxFeeBps: 400,
  bids: {
    'long-history': { haircutBps: 50, capacity: 15_001n, expiresAt: 1_100 },
    'pool-exit': { haircutBps: 200, capacity: 15_001n, expiresAt: 1_100 },
  },
};

test('clean notes get no surcharge or reservation', () => {
  assert.deepEqual(priceStuckTac({ amount: 1n, classes: ['clean'] }),
    { accepted: true, extraFee: 0n, reservation: 0n });
});

test('mixed inputs use the worst recovery cost and round up', () => {
  assert.deepEqual(priceStuckTac(quote),
    { accepted: true, extraFee: 229n, reservation: 10_001n });
});

test('unverified lineage is refused even alongside clean inputs', () => {
  assert.equal(priceStuckTac({ ...quote, classes: ['clean', 'unread'] }).accepted, false);
});

test('a pending reservation can exhaust the cap', () => {
  assert.equal(priceStuckTac({ ...quote, exposure: 5_001n }).reason, 'stuck inventory cap');
});

test('a stale, undersized, or missing recovery bid is refused', () => {
  const bid = quote.bids['pool-exit'];
  for (const poolExit of [{ ...bid, expiresAt: quote.now }, { ...bid, capacity: 15_000n }, null]) {
    const result = priceStuckTac({ ...quote, bids: { ...quote.bids, 'pool-exit': poolExit } });
    assert.equal(result.accepted, false);
  }
});

test('the ceiling uses the effective fee including rounding and fixed cost', () => {
  assert.equal(priceStuckTac({ ...quote, maxFeeBps: 228 }).accepted, false);
  assert.equal(priceStuckTac({ ...quote, maxFeeBps: 229 }).accepted, true);
});

test('a second reservation only fits after the first has been released', () => {
  const first = priceStuckTac(quote);
  assert.equal(priceStuckTac({ ...quote, exposure: quote.exposure + first.reservation }).accepted, false);
  assert.equal(priceStuckTac(quote).accepted, true);
});

test('100 bridge example balances recovery and capacity', () => {
  const amount = 100_000n;
  let baseline = 10_000_000n;
  let priced = baseline;
  for (let fill = 0; fill < 100; fill++) {
    if (fill >= 5) continue;
    const poolExit = fill >= 3;
    const kind = poolExit ? 'pool-exit' : 'long-history';
    const haircutBps = poolExit ? 200 : 50;
    const loss = amount * BigInt(haircutBps) / 10_000n + 300n;
    const policy = priceStuckTac({
      amount, classes: [kind], exposure: 0n, exposureCap: amount, now: 0,
      bids: { [kind]: { haircutBps, capacity: amount, expiresAt: 1 } },
      fixedCost: 300n, reserveBps: 25, maxFeeBps: 400,
    });
    assert.equal(policy.accepted, true);
    baseline -= loss;
    priced += policy.extraFee - loss;
  }
  assert.equal(baseline, 9_993_000n);
  assert.equal(priced, 10_001_250n);
});

test('provider quote prices only configured classes and screening checks actual lineage', async () => {
  const bid = { haircutBps: 200, capacity: '200', expiresAt: 20 };
  const notes = [{ txid: 'abc', vout: 0 }];
  let time = 10;
  let verdict = { state: 'unprovable', through: 'shielded' };
  const policy = makeStuckTacPolicy({
    bids: { 'pool-exit': bid }, exposureCap: '200', maxFeeBps: 400,
  }, { vet: async () => new Map([['abc:0', verdict]]), now: () => time });
  const result = policy.quote(100n);
  assert.equal(result.extraFee, 2n);
  const boundQuote = { btcValue: '100', stuckTacFee: String(result.extraFee) };
  assert.equal(await policy.screen(notes, boundQuote, 100n), null);
  assert.equal((await policy.screen(notes, boundQuote, 101n)).why, 'stuck inventory cap');
  assert.match((await policy.screen(notes, { btcValue: '100', lineage: true }, 0n)).why, /does not cover/);
  assert.match((await policy.screen(notes, { ...boundQuote, stuckTacFee: '1' }, 0n)).why, /does not cover/);
  verdict = { state: 'long' };
  assert.match((await policy.screen(notes, boundQuote, 0n)).why, /bid missing/);
  verdict = { state: 'unread' };
  assert.equal((await policy.screen(notes, boundQuote, 0n)).retry, true);
  verdict = { state: 'unprovable', through: 'shielded' };
  time = 20;
  assert.match((await policy.screen(notes, boundQuote, 0n)).why, /expired/);
  verdict = { state: 'tracked' };
  assert.equal(await policy.screen(notes, { btcValue: '100' }, 200n), null);
});

test('exposure is reconstructed from serialized records after restart', () => {
  const records = [
    { id: 'pending', phase: 'accepted', stuckTacExposure: '100' },
    { id: 'held', phase: 'done', stuckTacExposure: '45' },
    { id: 'recovered', phase: 'done', stuckTacExposure: '20' },
    { id: 'refund', phase: 'refunded', stuckTacExposure: '30' },
    { id: 'normal', phase: 'done' },
  ];
  assert.equal(stuckTacExposure(JSON.parse(JSON.stringify(records)), new Set(['recovered'])), 145n);
});
