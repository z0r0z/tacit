// The Tide Pool's yield on the front page's card (front/main.js tideYieldLoad, front/tile.js rowsOf): which readings make a figure, and that the window it was read over is said.
//   node --test tests/tide-yield-card.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PL, rowsOf, spanText } from '../dapp/front/tile.js';

const main = readFileSync(new URL('../dapp/front/main.js', import.meta.url), 'utf8');
const fn = (head) => { const from = main.indexOf(head); assert.ok(from > 0, head); return main.slice(from, main.indexOf('\n}\n', from) + 3); };
const code = fn('async function tideYieldLoad() {') + fn('function tideFill(v, old, ids) {');
/** One look at the pools, with what each of its readings gives: `fees` the pair's swap fees, `rules` what the pool's rules add, `worth` what a pair holds (in ETH), by slot; `old` is the look before it. */
async function look(fees, rules = {}, { worth = {}, old = null, at = Date.now() } = {}) {
  const kept = {}, slots = { 1: { id: 1, lp: '0x1' }, 2: { id: 2, lp: '0x2' }, 3: { id: 3 }, 4: { id: 4, lp: '0x4' } };
  const lp = { onceReader: () => ({ read: async () => '0x' + '0'.repeat(128) }), slotsOf: () => slots, swapFeeApr: async ({ slot }) => fees[slot.id] ?? null, ruleApr: async ({ slot }) => rules[slot.id] ?? null, poolTotal: async ({ slot }) => (worth[slot.id] != null ? { worth: { eth: BigInt(worth[slot.id]) } } : null) };
  const tide = { tideLive: async () => true, chainOf: () => null, selectors: async () => ({ pools: 'aa' }), TIDE: {}, nodeGet: async () => null };
  const run = new Function('TIDE_LP', 'TIDE_JS', 'TIDEY', 'PL', 'localStorage', 'Date', `${code.replace(/import\('\/spx\/tide\.js[^']*'\)/, 'TIDE_JS').replace(/import\('\/spx\/tide-lp\.js[^']*'\)/, 'TIDE_LP')} return tideYieldLoad();`);
  const v = await run(lp, tide, { key: 'k', slots: [[4], [1], [2]] }, PL, { getItem: () => old && JSON.stringify(old), setItem: (k, s) => { kept[k] = JSON.parse(s); } }, { now: () => at });
  assert.deepEqual(kept.k ?? null, v);
  return v;
}

test('a pair: its swap fees and what the rules add, with the days they were read over', async () => {
  const v = await look({ 4: { apr: 0.3, days: 7.01 }, 1: { apr: 1, days: 1.002 } }, { 4: { apr: 0.06, days: 7 } });
  assert.deepEqual([v.apr, v.fee], [{ 4: 0.36, 1: 1 }, { 4: 0.3, 1: 1 }]);
  assert.deepEqual([spanText(v.days[4]), spanText(v.days[1])], ['7 days', 'day']);
});
test('fees read over a couple of hours, or not read at all, make no figure, whatever the rules add', async () => {
  const v = await look({ 4: { apr: 0.3, days: 7 }, 1: { apr: 9, days: 0.083 } }, { 1: { apr: 0.01, days: 7 }, 2: { apr: 0.02, days: 7 } });
  assert.deepEqual([v.apr, v.fee], [{ 4: 0.3 }, { 4: 0.3 }]);
  assert.equal(await look({}, { 1: { apr: 0.01, days: 7 } }), null);
});
test('a coin held as itself has no pair: what the rules paid is the whole of its yield', async () => {
  assert.deepEqual((await look({}, { 3: { apr: 0.02, days: 7 } })).apr, { 3: 0.02 });
});
test('what a look did not bring is what the look before it had, for six hours after that was read', async () => {
  const H = 3600e3, all = { 1: 5, 2: 6, 4: 7 }, fees = { 1: { apr: 0.1, days: 7 }, 2: { apr: 0.2, days: 7 }, 4: { apr: 0.3, days: 7 } };
  const first = await look(fees, {}, { worth: all, at: 10 * H });
  assert.deepEqual([first.eth, first.short], [{ 1: '5', 2: '6', 4: '7' }, false]);
  // four hours on, a node answers for one pair only
  const part = await look({ 4: { apr: 0.4, days: 1 } }, {}, { worth: { 4: 8 }, old: first, at: 14 * H });
  assert.deepEqual([part.eth, part.short], [{ 1: '5', 2: '6', 4: '8' }, true], 'the pools it missed stand as they were, and the look is marked short');
  assert.deepEqual([part.apr, part.days, part.fee], [{ 1: 0.1, 2: 0.2, 4: 0.4 }, { 1: 7, 2: 7, 4: 1 }, { 1: 0.1, 2: 0.2, 4: 0.4 }], 'a yield goes with its own days');
  // and three hours after that the same again: what was read seven hours ago is not known any more, what was read three hours ago still is
  const late = await look({ 1: { apr: 0.5, days: 7 } }, {}, { worth: { 1: 9 }, old: part, at: 17 * H });
  assert.deepEqual([late.eth, late.apr], [{ 1: '9', 4: '8' }, { 1: 0.5, 4: 0.4 }]);
  assert.equal(await look({}, {}, { worth: all, old: { at: 1, apr: { 1: 1 } } }), null, 'a look kept by an earlier version of the page does not say when its figures were read');
});
test('the card says which window the figure is from', () => {
  const p = PL.find((x) => x.k === 'taclp'), says = (f) => rowsOf(p, 'eth', f)[1];
  assert.equal(says({ apr: '36%', span: 'day' })[1], '36%');
  assert.match(says({ apr: '36%', span: 'day' })[2], /swap fees over the last day, plus/);
  assert.match(says({ apr: '36%', span: '7 days' })[2], /over the last 7 days, plus/);
});
