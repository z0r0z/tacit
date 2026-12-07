// Offline tests for lineage-classes.mjs. No chain, no network, no repo code.
// Run: node --test test-lineage-classes.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  classOfVerdict, lockClass, feeForClass, priceLock, screenLock, DESK_SCHEDULE,
} from './lineage-classes.mjs';

const TAC = 100000000n; // 1 TAC = 10^8 base units, as in the example configs.
const v = (state, through) => (through === undefined ? { state } : { state, through });

test('classifier: every verdict shape lands in its class', () => {
  assert.equal(classOfVerdict({ state: 'tracked' }), 'clean');
  assert.equal(classOfVerdict({ state: 'traced', hops: 12 }), 'clean');
  assert.equal(classOfVerdict({ state: 'long', hops: 301, max: 255 }), 'long');
  assert.equal(classOfVerdict({ state: 'unprovable', through: 'shielded' }), 'shielded');
  assert.equal(classOfVerdict({ state: 'unprovable', through: 'pool' }), 'pool');
  assert.equal(classOfVerdict({ state: 'unprovable', through: 'arrived' }), 'arrived');
  assert.equal(classOfVerdict({ state: 'unprovable', through: 'other' }), 'other');
  assert.equal(classOfVerdict({ state: 'unread', error: 'boom' }), 'unread');
});

test('classifier: unknown shapes are unread, never priced', () => {
  for (const bad of [null, undefined, 0, 'long', [], {}, { state: 'weird' }, { state: 'unprovable' }]) {
    // { state: 'unprovable' } with no `through` is 'other': the note is
    // unprovable, only its cause is unknown.
    const want = bad && bad.state === 'unprovable' ? 'other' : 'unread';
    assert.equal(classOfVerdict(bad), want, JSON.stringify(bad));
  }
});

test('lockClass: worst wins, empty is clean, unread dominates', () => {
  assert.equal(lockClass([]), 'clean');
  assert.equal(lockClass([v('tracked'), v('traced')]), 'clean');
  assert.equal(lockClass([v('tracked'), v('long')]), 'long');
  assert.equal(lockClass([v('long'), v('unprovable', 'shielded')]), 'shielded');
  assert.equal(lockClass([v('unprovable', 'pool'), v('unprovable', 'arrived')]), 'arrived');
  assert.equal(lockClass([v('unprovable', 'other'), v('unprovable', 'shielded')]), 'other');
  assert.equal(lockClass([v('unprovable', 'other'), v('unread')]), 'unread');
});

test('feeForClass: clean is free, unread is refused, fallback and overrides', () => {
  const s = { fallback: { bps: 30, flat: TAC }, byClass: { long: { bps: 150, flat: 0n }, pool: null } };
  assert.deepEqual(feeForClass('clean', s), { bps: 0n, flat: 0n });
  assert.equal(feeForClass('unread', s), null);
  assert.deepEqual(feeForClass('long', s), { bps: 150n, flat: 0n });
  assert.deepEqual(feeForClass('shielded', s), { bps: 30n, flat: TAC });
  assert.equal(feeForClass('pool', s), null); // explicitly refused
  assert.equal(feeForClass('arrived', {}), null); // nothing set: refused, not free
  assert.equal(feeForClass('arrived', null), null);
});

test('feeForClass: bad numbers are refused, never clamped', () => {
  assert.equal(feeForClass('long', { fallback: { bps: 10001, flat: 0n } }), null);
  assert.equal(feeForClass('long', { fallback: { bps: -1, flat: 0n } }), null);
  assert.equal(feeForClass('long', { fallback: { bps: 1.5, flat: 0n } }), null);
  assert.equal(feeForClass('long', { fallback: { bps: 30, flat: -1n } }), null);
  assert.equal(feeForClass('long', { fallback: { bps: 30, flat: 'x' } }), null);
});

test('priceLock: desk fee on 100 TAC of long-history TAC is 1.3 TAC', () => {
  const r = priceLock(100n * TAC, [v('long')], DESK_SCHEDULE);
  assert.equal(r.refused, undefined);
  assert.equal(r.cls, 'long');
  assert.equal(r.fee, 130000000n); // 0.3 TAC by rate + 1 TAC flat
});

test('priceLock: clean pays nothing extra; small stuck amounts are refused', () => {
  assert.deepEqual(priceLock(100n * TAC, [v('tracked')], DESK_SCHEDULE), { fee: 0n, cls: 'clean' });
  const small = priceLock(1n * TAC, [v('long')], DESK_SCHEDULE);
  assert.equal(small.refused, true); // 1 TAC does not cover 1.03 TAC of fee
  const unread = priceLock(100n * TAC, [v('unread')], DESK_SCHEDULE);
  assert.equal(unread.refused, true);
  assert.equal(unread.retry, true);
  const unset = priceLock(100n * TAC, [v('long')], { fallback: null, byClass: {} });
  assert.equal(unset.refused, true);
});

test('priceLock: a mixed lock pays its worst class', () => {
  const s = { fallback: { bps: 30, flat: 0n }, byClass: { shielded: { bps: 200, flat: 0n } } };
  const r = priceLock(100n * TAC, [v('long'), v('unprovable', 'shielded')], s);
  assert.equal(r.cls, 'shielded');
  assert.equal(r.fee, 200000000n); // 2 TAC
});

test('screenLock: clean passes, long needs a priced quote, unread always stops', () => {
  const longLock = [v('tracked'), v('long')];
  assert.equal(screenLock([v('tracked')], {}), null);
  assert.equal(screenLock(longLock, {}).why.includes('long'), true);
  assert.equal(screenLock(longLock, { lineage: false }).why.includes('long'), true);
  assert.equal(screenLock(longLock, { lineage: true }), null);
  assert.equal(screenLock(longLock, { lineage: true, lineageClass: 'long' }), null);
  assert.equal(screenLock(longLock, { lineage: true, lineageClass: 'any' }), null);
  const wrong = screenLock(longLock, { lineage: true, lineageClass: 'shielded' });
  assert.equal(wrong.why.includes('shielded'), true);
  assert.equal(wrong.why.includes('long'), true);
  const unread = screenLock([v('unread')], { lineage: true, lineageClass: 'any' });
  assert.equal(unread.retry, true);
});

test('screenLock: the long-history leak, as it stands today', () => {
  // Today the screen only refuses 'unprovable' notes on an unpriced quote,
  // so a lock spending a long-history note passes with no surcharge at all.
  // With this module the same lock is refused until the quote is priced
  // for it: the leak is the behaviour this entry closes.
  const longLock = [v('long')];
  assert.notEqual(screenLock(longLock, {}), null);
  assert.equal(screenLock(longLock, { lineage: true, lineageClass: 'long' }), null); // priced: passes
});
