// The hop budget (dapp/fast/hop-budget.js): which notes a fast-bridge lock may spend so the note the
// provider receives can still be burned, and what that provider holds after a run of bridges.
//   node tests/fastbridge-hop-budget.test.mjs

import assert from 'node:assert/strict';
import { classOf, judgeSpend, narrow, holdingsAfter, HOME_MAX, PROOF_MAX, FAST_EXTRA } from '../dapp/fast/hop-budget.js';

const n = (id, amount = 100n) => ({ txid: id.repeat(64), vout: 0, amount });
const at = (table) => (note) => table[note.txid[0]] || null;
let ran = 0;
const test = (name, fn) => { fn(); ran++; console.log('ok', name); };

test('the page burns at most 255 hops, and a fast-bridge take adds the lock and the claim', () => {
  assert.equal(HOME_MAX, 255);
  assert.equal(PROOF_MAX, 256);
  assert.equal(FAST_EXTRA, 2);
});

test('a note is classed by what the provider would hold, not by the holder\'s note alone', () => {
  assert.equal(classOf({ state: 'traced', hops: 253 }).cls, 'home');
  assert.equal(classOf({ state: 'traced', hops: 254 }).cls, 'direct');
  assert.equal(classOf({ state: 'traced', hops: 255 }).cls, 'direct');
  assert.equal(classOf({ state: 'long', hops: 256 }).cls, 'over');
  assert.equal(classOf({ state: 'long', hops: 300 }).cls, 'over');
  assert.equal(classOf({ state: 'long' }).cls, 'over');
  assert.equal(classOf({ state: 'tracked' }).cls, 'home');
  assert.equal(classOf({ state: 'unprovable', through: 'shielded' }).cls, 'exit');
  assert.equal(classOf(null).cls, 'unread');
  assert.equal(classOf({ state: 'unread' }).cls, 'unread');
});

test('a lock of one note the page can still burn is refused when the two extra hops would put it past the page', () => {
  const notes = [n('a')];
  const no = judgeSpend(notes, at({ a: { state: 'traced', hops: 255 } }), { allowExit: true });
  assert.equal(no.ok, false);
  assert.equal(no.code, 'direct');
  const yes = judgeSpend(notes, at({ a: { state: 'traced', hops: 253 } }), { allowExit: false });
  assert.equal(yes.ok, true);
  assert.deepEqual([yes.low, yes.high], [255, 255]);
});

test('two histories are not spent together unless their combined transfers still fit, and overlapping transfer ids are counted once', () => {
  const notes = [n('a', 60n), n('b', 60n)];
  const split = judgeSpend(notes, at({ a: { state: 'traced', hops: 200 }, b: { state: 'traced', hops: 200 } }), {});
  assert.equal(split.ok, false);
  assert.equal(split.code, 'split');
  assert.equal(split.low, 202);
  assert.equal(split.high, 402);
  const shared = 'aa'.repeat(32);
  const fit = judgeSpend(notes, at({
    a: { state: 'traced', hops: 200, txids: [shared, 'a1'] },
    b: { state: 'traced', hops: 200, txids: [shared, 'b1'] },
  }), {});
  assert.equal(fit.ok, true);
  assert.equal(fit.high, 5);
});

test('a note the proof follows is not spent in the same lock as a pool exit or a history already past the cap', () => {
  const poison = judgeSpend([n('a', 90n), n('b', 10n)], at({ a: { state: 'tracked' }, b: { state: 'unprovable', through: 'shielded' } }), { allowExit: true });
  assert.equal(poison.code, 'poison');
  assert.deepEqual(poison.drop, [`${n('a').txid}:0`]);
  const alone = judgeSpend([n('b', 10n)], at({ b: { state: 'unprovable', through: 'shielded' } }), { allowExit: true });
  assert.equal(alone.ok, true);
  assert.equal(alone.cls, 'exit');
  const over = judgeSpend([n('c')], at({ c: { state: 'long', hops: 300 } }), { allowOver: true });
  assert.equal(over.ok, true);
  assert.equal(over.cls, 'over');
});

test('an unread history stops the choice, and narrowing drops the note that would stick the rest', () => {
  const unread = judgeSpend([n('a'), n('b')], at({ a: { state: 'tracked' } }), {});
  assert.equal(unread.code, 'unread');
  const notes = [n('a', 1000n), n('b', 1000n)];
  const table = { a: { state: 'traced', hops: 255 }, b: { state: 'traced', hops: 253 } };
  const pick = (room) => room.filter((x) => x.amount >= 1000n).slice(0, 1);
  const out = narrow(notes, pick, at(table), { allowExit: true });
  assert.equal(out.ok, true);
  assert.deepEqual(out.notes.map((x) => x.txid[0]), ['b']);
  const both = [n('c', 40n), n('d', 40n)];
  const joined = narrow(both, (room) => (room.reduce((s, x) => s + x.amount, 0n) >= 80n ? room : null), at({ c: { state: 'traced', hops: 200 }, d: { state: 'traced', hops: 200 } }), {});
  assert.equal(joined.ok, false);
  assert.equal(joined.code, 'split');
});

test('after 100 bridges the provider keeps the fee on notes it can burn home, and does not pay out on notes the budget leaves with the holder', () => {
  const U = 10n ** 8n, start = 10000n * U, size = 100n * U;
  const common = { start, size, feeBps: 30, home: 90, direct: 5, split: 5, exit: 0 };
  const without = holdingsAfter({ ...common, withBudget: false });
  const withIt = holdingsAfter({ ...common, withBudget: true });
  assert.equal(without.lendable, 9030n * U);
  assert.equal(without.stuck, 1000n * U);
  assert.equal(withIt.lendable, 10027n * U);
  assert.equal(withIt.stuck, 0n);
  assert.equal(withIt.taken, 90);
  // an exit is still taken. Five exits of 100 TAC, on top of the same 90 home bridges.
  const exits = holdingsAfter({ ...common, exit: 5, withBudget: true });
  assert.equal(exits.stuck, 500n * U);
  assert.equal(exits.lendable, 10027n * U - 5n * (size - (size * 30n) / 10000n));
});

console.log(`${ran} tests`);
