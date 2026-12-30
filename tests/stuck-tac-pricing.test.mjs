import assert from 'node:assert/strict';
import { priceStuck, validateStuckPricing } from '../dapp/stuck-tac-pricing.js';

// Illustrative rates only, not market estimates.
const config = { classes: { clean: { haircutBps: 0, riskBps: 0, cost: '0' }, long: { haircutBps: 750, riskBps: 250, cost: '2' }, poolExit: { haircutBps: 2000, riskBps: 500, cost: '0' } } };
const quote = (overrides = {}) => priceStuck({ amount: '1000', feeBps: 100, flatFee: '3', num: '2', den: '1', classification: 'long', config, ...overrides });
assert.deepEqual(quote(), { base: 13n, extra: 102n, fee: 115n, payout: 1770n });
assert.equal(quote({ amount: '11', feeBps: 0, flatFee: '0', classification: 'poolExit' }).extra, 3n);
assert.equal(quote({ classification: 'clean' }).fee, 13n);
assert.throws(() => quote({ classification: 'unknown' }));
assert.throws(() => quote({ amount: '1' }));
assert.throws(() => quote({ den: 0 }));
assert.throws(() => quote({ amount: Number.MAX_SAFE_INTEGER + 1 }));
assert.throws(() => validateStuckPricing({ classes: { ...config.classes, long: { haircutBps: 9999, riskBps: 2, cost: 0 } } }));
assert.throws(() => quote({ amount: '18446744073709551616' }));
assert.ok(quote({ num: '18446744073709551615' }).payout > 18446744073709551615n);
assert.throws(() => quote({ num: '340282366920938463463374607431768211455' }));
console.log('stuck TAC pricing: 11 checks passed');
