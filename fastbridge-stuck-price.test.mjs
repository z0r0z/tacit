// Option C: a pricing and policy rule for stuck TAC, by class (docs/STUCK-TAC-PRICING.md).
// Offline and pure: no chain, no network, no wallet. Run: node tests/fastbridge-stuck-price.test.mjs
import assert from 'node:assert/strict';
import {
  classifyVerdict, deriveExtraBps, readStuckPolicy, utilizationBps, extraBpsAt,
  priceStuckLock, toLegacyLineageBps, DEFAULT_STUCK_POLICY,
} from '../dapp/fastbridge-stuck-price.js';

let ran = 0, passed = 0;
function test(name, fn) {
  ran++;
  try { fn(); passed++; console.log(`  ok - ${name}`); }
  catch (e) { console.log(`  FAIL - ${name}\n${e.stack}`); process.exitCode = 1; }
}
const TAC = 10n ** 8n;
const clean = { state: 'tracked' }, traced = { state: 'traced', hops: 12 };
const long = { state: 'long', hops: 300, max: 255 };
const poolExit = { state: 'unprovable', through: 'shielded' };
const poolTrade = { state: 'unprovable', through: 'pool' };
const unread = { state: 'unread' };
const base = { feeBps: 30, flatFee: TAC, inventory: 50000n * TAC, stuckHeld: 0n };

test('classification: verdicts map to clean / long / poolExit, and unread is never priced', () => {
  assert.equal(classifyVerdict(clean), 'clean');
  assert.equal(classifyVerdict(traced), 'clean');
  assert.equal(classifyVerdict({ state: 'traced', hops: 255 }), 'clean');
  assert.equal(classifyVerdict({ state: 'traced', hops: 256 }), 'long');
  assert.equal(classifyVerdict(long), 'long');
  assert.equal(classifyVerdict(poolExit), 'poolExit');
  assert.equal(classifyVerdict(poolTrade), 'poolExit', 'no path home either: priced, not waved through');
  assert.equal(classifyVerdict(unread), 'unread');
  assert.equal(classifyVerdict(null), 'unread');
  assert.equal(classifyVerdict({ state: 'something-new' }), 'unread');
});

test('derivation: the extra rate is haircut + resale + capital + risk - recovery', () => {
  assert.equal(deriveExtraBps(DEFAULT_STUCK_POLICY.classes.long), 428);
  assert.equal(deriveExtraBps(DEFAULT_STUCK_POLICY.classes.poolExit), 665);
  assert.equal(deriveExtraBps({ haircutBps: 300, recoveryBps: 100 }), 200);
  assert.equal(deriveExtraBps({ haircutBps: 10, recoveryBps: 50 }), 0, 'never negative');
  for (const bad of [null, {}, { haircutBps: -1 }, { haircutBps: 1.5 }, { haircutBps: 10001 }, { haircutBps: 1, holdingDays: -1 }]) {
    assert.equal(deriveExtraBps(bad), null, JSON.stringify(bad));
  }
});

test('policy parsing: no policy is null, a broken policy is null, clean may not be surcharged', () => {
  assert.equal(readStuckPolicy(null), null);
  assert.equal(readStuckPolicy('x'), null);
  assert.equal(readStuckPolicy({ maxStuckBps: 0 }), null);
  assert.equal(readStuckPolicy({ classes: { long: { haircutBps: '300' } } }), null);
  assert.equal(readStuckPolicy({ classes: { clean: { haircutBps: 10 } } }), null);
  assert.equal(readStuckPolicy({}).classes.poolExit.baseBps, 665, 'defaults fill in');
});

test('clean locks are untouched, with or without a policy', () => {
  for (const policy of [null, {}, DEFAULT_STUCK_POLICY]) {
    const r = priceStuckLock({ ...base, amount: 1000n * TAC, policy, notes: [{ amount: 1000n * TAC, verdict: clean }] });
    assert.equal(r.ok, true); assert.equal(r.class, 'clean'); assert.equal(r.extraFee, 0n);
    assert.equal(r.fee, 4n * TAC, '30 bps + 1 flat, as today'); assert.equal(r.evmAmount, 996n * TAC);
  }
});

test('no policy refuses stuck notes exactly as screening does today', () => {
  const r = priceStuckLock({ ...base, amount: 1000n * TAC, policy: null, notes: [{ amount: 1000n * TAC, verdict: poolExit }] });
  assert.equal(r.ok, false); assert.match(r.why, /does not take/);
});

test('unread refuses with retry even when a price is configured: a price never buys a guess', () => {
  const r = priceStuckLock({ ...base, amount: 1000n * TAC, policy: {}, notes: [{ amount: 1000n * TAC, verdict: unread }] });
  assert.equal(r.ok, false); assert.equal(r.retry, true);
  const missing = priceStuckLock({ ...base, amount: 1000n * TAC, policy: {}, notes: [{ amount: 1000n * TAC }] });
  assert.equal(missing.ok, false); assert.equal(missing.retry, true);
});

test('per-class pricing: pool exit pays more than long history, both on top of the ordinary fee', () => {
  const at = (verdict) => priceStuckLock({ ...base, amount: 1000n * TAC, policy: {}, notes: [{ amount: 1000n * TAC, verdict }] });
  const l = at(long), p = at(poolExit);
  assert.equal(l.extraBps, 428); assert.equal(l.extraFee, 428n * TAC / 10n);
  assert.equal(p.extraBps, 665); assert.equal(p.extraFee, 665n * TAC / 10n);
  assert.equal(l.fee, 4n * TAC + l.extraFee); assert.equal(p.evmAmount, 1000n * TAC - p.fee);
});

test('mixed notes are priced part by part; unknown amounts fall back to the worst class on the whole lock', () => {
  const mixed = priceStuckLock({
    ...base, amount: 1000n * TAC, policy: {},
    notes: [{ amount: 600n * TAC, verdict: clean }, { amount: 400n * TAC, verdict: long }],
  });
  assert.equal(mixed.ok, true); assert.equal(mixed.class, 'long'); assert.equal(mixed.stuckAmount, 400n * TAC);
  assert.equal(mixed.extraFee, ceil(400n * TAC * 428n));
  const unknown = priceStuckLock({ ...base, amount: 1000n * TAC, policy: {}, notes: [{ verdict: clean }, { verdict: poolExit }] });
  assert.equal(unknown.stuckAmount, 1000n * TAC); assert.equal(unknown.extraBps, 665);
  function ceil(x) { return (x + 9999n) / 10000n; }
});

test('the stuck cap bounds accumulation, and the rate rises as the book fills', () => {
  assert.equal(utilizationBps({ stuckHeld: 0n, inventory: 50000n * TAC, maxStuckBps: 2000 }), 0);
  assert.equal(utilizationBps({ stuckHeld: 10000n * TAC, inventory: 50000n * TAC, maxStuckBps: 2000 }), 10000);
  assert.equal(extraBpsAt(665, 0), 665); assert.equal(extraBpsAt(665, 10000), 998);
  const full = priceStuckLock({ ...base, amount: 1000n * TAC, policy: {}, stuckHeld: 9500n * TAC, notes: [{ amount: 1000n * TAC, verdict: long }] });
  assert.equal(full.ok, false); assert.match(full.why, /as much TAC/); assert.equal(full.retry, true);
  const dearer = priceStuckLock({ ...base, amount: 1000n * TAC, policy: {}, stuckHeld: 9000n * TAC, notes: [{ amount: 1000n * TAC, verdict: long }] });
  assert.equal(dearer.ok, true); assert.ok(dearer.extraBps > 428, 'nearly full is dearer than empty');
  const noRoom = priceStuckLock({ ...base, amount: 1000n * TAC, policy: {}, inventory: 0n, notes: [{ amount: 1000n * TAC, verdict: long }] });
  assert.equal(noRoom.ok, false);
});

test('the extra rate itself is capped: past maxExtraBps the answer is a refusal, not a price', () => {
  const r = priceStuckLock({
    ...base, amount: 1000n * TAC, stuckHeld: 9000n * TAC,
    policy: { maxExtraBps: 500 }, notes: [{ amount: 1000n * TAC, verdict: poolExit }],
  });
  assert.equal(r.ok, false); assert.match(r.why, /above the most/);
});

test('rounding never keeps less than the named rate, and a fee that eats the amount refuses', () => {
  const tiny = priceStuckLock({ ...base, amount: 3n, feeBps: 0, flatFee: 0n, policy: {}, notes: [{ amount: 3n, verdict: long }] });
  assert.equal(tiny.ok, true); assert.equal(tiny.extraFee, 1n, 'ceil, not floor');
  const eaten = priceStuckLock({ ...base, amount: 10n * TAC, flatFee: 20n * TAC, policy: {}, notes: [{ amount: 10n * TAC, verdict: long }] });
  assert.equal(eaten.ok, false); assert.match(eaten.why, /does not cover/);
});

test('legacy lineageBps: the dearest class at a full book, or null when nothing should be advertised', () => {
  assert.equal(toLegacyLineageBps({}), 998);
  assert.equal(toLegacyLineageBps(null), null);
  assert.equal(toLegacyLineageBps({ maxExtraBps: 500 }), null, 'would underprice a full book: advertise nothing');
  assert.equal(toLegacyLineageBps({ classes: { long: { haircutBps: 0 }, poolExit: { haircutBps: 0 } } }), null);
});

console.log(`\n${passed}/${ran} stuck-price checks passed`);
process.exit(process.exitCode || 0);
