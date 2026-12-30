import assert from 'node:assert/strict';
import { makeQuoter, makeLpService } from '../dapp/fastbridge-provider.js';

// Test values are illustrative, not estimates of market discounts.
const policy = { classes: {
  clean: { haircutBps: 0, riskBps: 0, cost: '0' },
  long: { haircutBps: 750, riskBps: 250, cost: '2' },
  poolExit: { haircutBps: 2000, riskBps: 500, cost: '0' },
} };
assert.throws(() => makeLpService({ config: { stuckPolicy: { enabled: true } } }), /isolated provider/, 'opt-in must fail closed without isolation and a tracer');
const saved = new Map();
const store = { put: async q => saved.set(q.id, q), get: async id => saved.get(id) || null };
const params = { minAmount: 1, maxAmount: (1n << 64n) - 1n, feeBps: 100, flatFee: '3', rate: { num: 2n, den: 1n }, claimPub: '02' + 'ab'.repeat(32), btcAsset: 'ab'.repeat(32), evmAsset: 'ab'.repeat(32), csvBlocks: 144, evmWindowSecs: 14400, minConfsFor: () => 1 };
const make = (previewPricing, overrides = {}) => makeQuoter({ store, now: () => 1800000000, params: { ...params, ...overrides }, previewPricing });
const old = await make(null).quote(1000n);
assert.equal(old.evmAmount, '1974');
assert.ok(old.id && !old.previewOnly);
await assert.rejects(() => make(null).quote(1000n, { classification: 'clean' }), /not enabled/);
await assert.rejects(() => make(null, { previewPricing: policy }).quote(1000n, { classification: 'clean' }), /not enabled/, 'provider params cannot enable the separate internal option');
const q = make(policy);
for (const [classification, payout, fee] of [['clean', '1974', '13'], ['long', '1770', '115'], ['poolExit', '1474', '263']]) {
  const result = await q.quote(1000n, { classification });
  assert.deepEqual(result, { previewOnly: true, classification, btcValue: '1000', evmAmount: payout, fee });
  assert.equal(result.id, undefined);
}
assert.equal(saved.size, 1, 'previews do not enter the quote store');
await assert.rejects(() => q.quote(1000n, { classification: 'unknown' }), /unknown classification/);
await assert.rejects(() => q.quote(1000n), /unknown classification/);
for (const name of ['constructor', 'toString', '__proto__', 'valueOf']) await assert.rejects(() => q.quote(1000n, { classification: name }), /unknown classification/);
assert.throws(() => q.maxAmountFor(1000n), /unavailable/);
await assert.rejects(() => q.quote(1000n, { classification: 'long', lineage: true }), /cannot be combined/);
assert.throws(() => make({ classes: {} }), /missing clean/);
const round = make(policy, { feeBps: 0, flatFee: '0', rate: { num: 1n, den: 1n } });
assert.equal((await round.quote(11n, { classification: 'poolExit' })).evmAmount, '8');
assert.equal((await round.quote((1n << 64n) - 1n, { classification: 'clean' })).btcValue, '18446744073709551615');
await assert.rejects(() => round.quote(1n << 64n, { classification: 'clean' }), /out of range/);
await assert.rejects(() => round.quote(Number.MAX_SAFE_INTEGER + 1, { classification: 'clean' }), /integer/);
const wide = make(policy, { feeBps: 0, flatFee: '0', rate: { num: 2n, den: 1n } });
assert.equal((await wide.quote((1n << 64n) - 1n, { classification: 'clean' })).evmAmount, '36893488147419103230');
await assert.rejects(() => make(policy, { feeBps: 0, flatFee: '0', rate: { num: (1n << 128n) - 1n, den: 1n } }).quote(2n, { classification: 'clean' }), /payout out of range/);
await assert.rejects(() => make(policy, { rate: { num: 1n, den: 0n } }).quote(1000n, { classification: 'clean' }), /positive/);
console.log('stuck TAC quoter integration checks passed');
