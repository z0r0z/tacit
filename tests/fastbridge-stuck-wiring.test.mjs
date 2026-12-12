// Offline tests for the wiring of fastbridge-stuck.js into the provider's quote/screen path and for
// the per-class holdings cap (stuck TAC bounty, entry C). The upstream files themselves are not
// imported here (they pull the whole bridge); what is tested is every judgement the wiring delegates
// to this module, in the shapes fastbridge-provider.js / fastbridge-el.js / fast/wire.js pass, plus a
// restatement of the quoter's fee sum so the class price is checked against the sum that will charge
// it. Run: node tests/fastbridge-stuck-wiring.test.mjs
import assert from 'node:assert';
import {
  DEFAULT_STUCK_POLICY, addBpsForClass, capLeft, overCap, holdingsOf, quoteBpsFor, stuckTerms,
  STUCK_QUOTE_VERSION, classOfQuoteVersion, screenPricedLock, screenVerdicts, priceLock,
} from '../dapp/fastbridge-stuck.js';

import { feeOf, offersStuck } from '../dapp/fastbridge-price.js';

const TAC = 100_000_000n;
const clean = { state: 'traced', hops: 3 }, long = { state: 'long', hops: 999 },
  exit = { state: 'unprovable', through: 'shielded' }, other = { state: 'unprovable', through: 'pool' };

// ── backwards compatibility: no stuck policy, nothing changes ──
// a provider that sets none prices no class, advertises nothing, and is uncapped
assert.equal(quoteBpsFor(null, 'long'), null);
assert.equal(quoteBpsFor(undefined, 'pool-exit'), null);
assert.equal(stuckTerms(null), null);
assert.equal(capLeft(DEFAULT_STUCK_POLICY, 'long', { long: 10n ** 18n }), null);   // no cap named: uncapped
assert.equal(overCap(DEFAULT_STUCK_POLICY, 'long', 10n ** 18n, {}), false);
// the old screen shape still answers exactly as before when no cap/priced class is passed
assert.equal(screenVerdicts([long], DEFAULT_STUCK_POLICY), null);
assert.equal(screenVerdicts([clean, { state: 'unread' }], DEFAULT_STUCK_POLICY).retry, true);

// ── the quote price by class, against the quoter's own sum (fastbridge-provider.js `price`) ──
// fee = amount*feeBps/10000 + flatFee + amount*addBps/10000, as the single lineageBps is added today
const price = (amount, feeBps, flatFee, addBps) =>
  amount - ((amount * BigInt(feeBps)) / 10000n + flatFee + (amount * BigInt(addBps)) / 10000n);
const amount = 100n * TAC;
assert.equal(price(amount, 30, 10_000_000n, quoteBpsFor(DEFAULT_STUCK_POLICY, 'long')), amount - 540_000_000n);
assert.equal(price(amount, 30, 10_000_000n, quoteBpsFor(DEFAULT_STUCK_POLICY, 'pool-exit')), amount - 1_040_000_000n);
assert.equal(price(amount, 30, 10_000_000n, quoteBpsFor(DEFAULT_STUCK_POLICY, 'other')), amount - 1_540_000_000n);
// a refused class is never quoted, however the quote is asked for
const noOther = { ...DEFAULT_STUCK_POLICY, refuse: ['other'] };
assert.equal(quoteBpsFor(noOther, 'other'), null);
assert.deepEqual(stuckTerms(noOther), { stuckBps: { long: 500, 'pool-exit': 1000 } });
assert.deepEqual(stuckTerms(DEFAULT_STUCK_POLICY), { stuckBps: { long: 500, 'pool-exit': 1000, other: 1500 } });

// ── the sealed quote version carries the priced class, and only a stuck class ──
for (const cls of ['long', 'pool-exit', 'other']) assert.equal(classOfQuoteVersion(STUCK_QUOTE_VERSION[cls]), cls);
assert.equal(classOfQuoteVersion('01'), null);   // plain quote, as today
assert.equal(classOfQuoteVersion('02'), null);   // lineage quote, as today
assert.equal(classOfQuoteVersion('99'), null);

// ── the screen of a priced lock: the lock must be no worse than its price ──
const P = DEFAULT_STUCK_POLICY;
assert.equal(screenPricedLock([long], P, { pricedClass: 'long' }), null);
assert.equal(screenPricedLock([clean], P, { pricedClass: 'long' }), null);          // cleaner than priced: through
assert.equal(screenPricedLock([long], P, { pricedClass: 'pool-exit' }), null);      // priced worse than it is: through
const underpriced = screenPricedLock([exit], P, { pricedClass: 'long' });           // claimed long, spends pool-exit
assert.ok(underpriced && /priced for long TAC but spends pool-exit TAC/.test(underpriced.why) && !underpriced.retry);
assert.ok(screenPricedLock([other], P, { pricedClass: 'pool-exit' }));              // other is worse than pool-exit here
assert.equal(screenPricedLock([clean, { state: 'unread' }], P, { pricedClass: 'other' }).retry, true);
// the comparison is by the policy's own add-ons, not a fixed class order
const fearsLong = { haircutBps: { clean: 0, long: 1800, 'pool-exit': 400, other: 900 }, maxAddBps: 2000, refuse: [] };
assert.ok(screenPricedLock([long], fearsLong, { pricedClass: 'pool-exit' }));
assert.equal(screenPricedLock([exit], fearsLong, { pricedClass: 'long' }), null);

// ── the holdings cap: a class stops at the provider's own limit ──
const capped = { ...P, holdingsCap: { long: 250n * TAC, 'pool-exit': '0' } };       // BigInt or string, as config may hold either
assert.equal(capLeft(capped, 'long', { long: 200n * TAC }), 50n * TAC);
assert.equal(capLeft(capped, 'long', { long: 300n * TAC }), 0n);                    // past the cap: no room, never negative
assert.equal(capLeft(capped, 'other', { other: 10n ** 18n }), null);                // a class with no cap named is uncapped
assert.equal(overCap(capped, 'long', 50n * TAC, { long: 200n * TAC }), false);      // exactly to the cap is taken
assert.equal(overCap(capped, 'long', 50n * TAC + 1n, { long: 200n * TAC }), true);
assert.equal(overCap(capped, 'pool-exit', 1n, {}), true);                           // a cap of 0 takes none
// an unreadable cap leaves no room rather than no bound
assert.equal(capLeft({ ...P, holdingsCap: { long: 'lots' } }, 'long', {}), 0n);
// the cap refuses at the screen (retry: holdings fall as stuck TAC is sold) and in priceLock
const full = screenPricedLock([long], capped, { pricedClass: 'long', amount: 100n * TAC, holdings: { long: 200n * TAC } });
assert.ok(full && /already holds as much long TAC/.test(full.why) && full.retry === true);
assert.equal(screenPricedLock([long], capped, { pricedClass: 'long', amount: 50n * TAC, holdings: { long: 200n * TAC } }), null);
assert.equal(priceLock([long], capped, { feeBps: 30 }, { amount: 100n * TAC, holdings: { long: 200n * TAC } }).ok, false);
assert.equal(priceLock([long], capped, { feeBps: 30 }, { amount: 50n * TAC, holdings: { long: 200n * TAC } }).ok, true);

// ── holdingsOf: what the provider's own records say it holds, by class ──
const rec = (phase, stuckClass, value) => ({ phase, stuckClass, offer: { btc: { value: String(value) } } });
const held = holdingsOf([
  rec('done', 'long', 100n * TAC), rec('accepted', 'long', 50n * TAC), rec('offered', 'pool-exit', 20n * TAC),
  rec('refunded', 'long', 999n * TAC), rec('rejected', 'other', 999n * TAC), rec('aborted', 'other', 999n * TAC),
  rec('done', undefined, 999n * TAC),            // a record from before classes were kept
  rec('done', 'clean', 999n * TAC),
  { phase: 'done', stuckClass: 'other', offer: { btc: { value: 'not a number' } } },
  null, {},
]);
assert.deepEqual(held, { long: 150n * TAC, 'pool-exit': 20n * TAC });
// and the cap reads those holdings whole: 150 held of a 250 cap leaves room for 100, not 101
assert.equal(overCap(capped, 'long', 100n * TAC, held), false);
assert.equal(overCap(capped, 'long', 101n * TAC, held), true);

// ── the holder's side reads the same price: a class quote is judged against its class's terms ──
// (fastbridge-client.js quoteAll asks only providers that offer the class, and `aboveTerms` is
// fee > feeOf(terms, amount, { stuckClass }): at the advertised price that is false, above it true)
const terms = { feeBps: 30, flatFee: 10_000_000n, ...stuckTerms(DEFAULT_STUCK_POLICY) };
assert.equal(offersStuck(terms, 'long'), true);
assert.equal(offersStuck({ feeBps: 30, flatFee: 0n, ...stuckTerms(noOther) }, 'other'), false);
assert.equal(offersStuck({ feeBps: 30, flatFee: 0n }, 'long'), false);   // no stuck terms: never asked for a class
assert.equal(feeOf(terms, amount, { stuckClass: 'long' }), 540_000_000n);
assert.equal(feeOf(terms, amount, { stuckClass: 'pool-exit' }), 1_040_000_000n);
assert.equal(feeOf(terms, amount), 40_000_000n);                          // a plain quote is judged as before
assert.ok(!(540_000_000n > feeOf(terms, amount, { stuckClass: 'long' })));        // at its price: not above terms
assert.ok(540_000_001n > feeOf(terms, amount, { stuckClass: 'long' }));           // a unit over: above terms

console.log('fastbridge-stuck wiring+cap: all tests passed');
