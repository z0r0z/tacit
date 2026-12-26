// The day's board (src/lib/points-day-board.js): the same pot /points reports, and the addresses ranked by today's points.
//   node worker-relay/tests/points-day-board.test.mjs

import assert from 'node:assert/strict';
import { dayPot, dayBoard } from '../src/lib/points-day-board.js';

const TAC = 10n ** 18n;
const budget = 1111n * TAC;
const rows = [
  { address: '0xB', dayPoints: 300 },
  { address: '0xA', dayPoints: 300 },
  { address: '0xC', dayPoints: 1200.5 },
  { address: '0xD', dayPoints: 0 },
];

{
  const { totalPoints, pot } = dayPot(rows, budget);
  assert.equal(totalPoints, 1800.5);
  assert.equal(pot, budget, 'with no ceiling the pot is the whole budget');
  assert.equal(dayPot([], budget).pot, budget, 'a day nobody has scored in still has its budget');
  assert.equal(dayPot([], budget).totalPoints, 0);
  console.log('ok - the pot is the budget when no ceiling applies');
}

{
  const cap = 3n * TAC / 100n; // 0.03 TAC per point
  const { pot } = dayPot(rows, budget, cap);
  assert.equal(pot, 1800n * cap + cap / 2n, 'a ceiling that binds trims the pot to points x rate');
  assert.equal(dayPot(rows, budget, 10n * TAC).pot, budget, 'a ceiling above the budget changes nothing');
  console.log('ok - the TAC-per-point ceiling trims the pot the way settlement does');
}

{
  const b = dayBoard(rows, { budgetWei: budget });
  assert.deepEqual(b.rows.map((r) => r.address), ['0xc', '0xa', '0xb'], 'ranked by points today, ties by address, scoreless addresses left out');
  assert.equal(b.taking, 3);
  assert.equal(b.totalPoints, 1800.5);
  assert.equal(b.dayBudgetWei, budget.toString());
  assert.deepEqual(dayBoard(rows, { budgetWei: budget, limit: 2 }).rows.map((r) => r.address), ['0xc', '0xa']);
  assert.equal(dayBoard(rows, { budgetWei: budget, limit: 2 }).taking, 3, 'the count is of everyone, not of the page');
  assert.deepEqual(dayBoard([], { budgetWei: budget }).rows, []);
  console.log('ok - the board ranks today\'s points and counts everyone taking part');
}

// The split settlement uses, and what each day paid one address.
import { splitDayBudget, dayHistory } from '../src/lib/points-day-board.js';

{
  const r = [{ address: '0xa', dayPoints: 100 }, { address: '0xb', dayPoints: 300 }];
  const paid = splitDayBudget(r, 1000n, null);
  assert.equal(paid.get('0xa'), 250n);
  assert.equal(paid.get('0xb'), 750n);
  assert.equal(splitDayBudget([], 1000n).size, 0, 'a day without points pays nothing');
  assert.equal(splitDayBudget([{ address: '0xa', dayPoints: 0 }], 1000n).size, 0);
  const capped = splitDayBudget(r, 1000n * TAC, 2n * TAC / 100n); // 0.02 TAC per point: 400 points earn 8 TAC
  assert.equal(capped.get('0xa'), 2n * TAC);
  assert.equal(capped.get('0xb'), 6n * TAC);
  console.log('ok - the day splits pro rata and a ceiling that binds trims the pot');
}

{
  const days = { 10: [{ address: '0xA', dayPoints: 100 }, { address: '0xB', dayPoints: 300 }], 11: [{ address: '0xb', dayPoints: 50 }], 12: [{ address: '0xA', dayPoints: 10 }, { address: '0xb', dayPoints: 10 }] };
  const reads = {}, ledger = { '0xa': 250n, '0xb': 1750n };
  const history = dayHistory({
    dayRowsFor: (d) => { reads[d] = (reads[d] || 0) + 1; return days[d] || []; },
    budgetFor: () => 1000n,
    capFor: (d) => (d === 12 ? 10n : null),   // a ceiling of 10 wei per point trims day 12 to 10 x 20 = 200
    ledgerFor: (a) => ledger[a],
  });
  const span = { fromDay: 9, throughDay: 12, lastSettledDay: 11 };
  const a = history('0xa', span);
  assert.deepEqual(a.days.map((d) => d.day), [12, 10], 'newest first, and days without points are left out');
  assert.deepEqual(a.days.map((d) => d.settled), [false, true], 'a day after the last settled one is marked so');
  assert.equal(a.days[1].tacWei, '250');
  assert.equal(a.days[0].tacWei, '100', 'today is read at the ceiling: 10 points at 10 wei a point');
  assert.equal(a.earnedWei, '250');
  assert.equal(a.reconciled, true);
  const b = history('0xB', span);
  assert.deepEqual(b.days.map((d) => d.tacWei), ['100', '1000', '750'], 'case does not matter and the same split serves every address');
  assert.equal(reads[10], 1, 'a settled day is read once, however many addresses ask');
  assert.equal(reads[12], 2, 'the day in progress is read each time');
  assert.deepEqual(history('0xc', span), { earnedWei: '0', reconciled: true, days: [] });
  console.log('ok - an address\'s days are what settlement pays, settled days are kept and today is not');

  ledger['0xb'] = 1700n;   // the ledger paid 50 less than the days re-split to: the settled days cannot be shown as paid
  const off = history('0xb', span);
  assert.equal(off.reconciled, false);
  assert.equal(off.earnedWei, '1700', 'what was earned is the ledger\'s');
  assert.deepEqual(off.days.map((d) => d.tacWei), ['100', null, null], 'settled days carry points only; today is still an estimate');
  assert.deepEqual(off.days.map((d) => d.points), [10, 50, 300]);
  console.log('ok - settled days that do not add up to the ledger carry points only');
}

{
  // A day's rows may carry the multiplier the address's points were counted at; the history says which day had one.
  const days = { 10: [{ address: '0xa', dayPoints: 150, rawPoints: 100, factor: 1.5 }, { address: '0xb', dayPoints: 50 }] };
  const history = dayHistory({ dayRowsFor: (d) => days[d] || [], budgetFor: () => 200n, capFor: () => null, ledgerFor: () => 0n });
  const span = { fromDay: 10, throughDay: 10, lastSettledDay: 10 };
  assert.equal(history('0xa', span).days[0].factor, 1.5);
  assert.equal(history('0xb', span).days[0].factor, 1, 'a row with no multiplier counts at 1');
  assert.equal(history('0xa', span).days[0].points, 150, 'the points are the ones the day was split by');
  console.log('ok - the history carries the multiplier a day was counted at');
}

{
  // Before a day's first point there is nothing to split under the ceiling, so its pot is its budget.
  const empty = dayPot([], 1000n, 10n);
  assert.deepEqual([empty.totalPoints, empty.pot], [0, 1000n], 'the day\'s pot before any points is its budget');
  assert.equal(dayPot([{ address: '0xa', dayPoints: 5 }], 1000n, 10n).pot, 50n, 'with points the ceiling trims it: 5 points at 10 wei a point');
  assert.equal(dayBoard([], { budgetWei: 1000n, maxWeiPerPoint: 10n }).dayBudgetWei, '1000');
  // The history says what a day's points were scored at, beside what they were counted at.
  const days = { 10: [{ address: '0xa', dayPoints: 300, rawPoints: 100 }, { address: '0xb', dayPoints: 50 }] };
  const history = dayHistory({ dayRowsFor: (d) => days[d] || [], budgetFor: () => 350n, capFor: () => null, ledgerFor: () => 0n });
  const e = history('0xa', { fromDay: 10, throughDay: 10, lastSettledDay: 10 }).days[0];
  assert.deepEqual([e.points, e.raw], [300, 100]);
  assert.equal(history('0xb', { fromDay: 10, throughDay: 10, lastSettledDay: 10 }).days[0].raw, 50, 'a row with no raw figure counts at what it scored');
  console.log('ok - an empty day\'s pot is its budget, and the history carries the points a day was scored at');
}

// The settled days are split ahead, one at a time with a pause between them (history.warm), so the first request after a start does not split every
// settled day in one go: on the first season's service that was 34 s in which nothing else was answered (2026-12-25).
{
  const rowsOf = (d) => [{ address: '0xa', dayPoints: 100 + d }, { address: '0xb', dayPoints: 50 }];
  const make = (over = {}) => {
    const h = { reads: [] };
    h.history = dayHistory({ dayRowsFor: (d) => { h.reads.push(d); return (over.rowsOf || rowsOf)(d); }, budgetFor: () => 1000n, capFor: () => null, ledgerFor: () => 0n });
    return h;
  };
  const span = { fromDay: 10, throughDay: 21, lastSettledDay: 19 };
  const settled = [10, 11, 12, 13, 14, 15, 16, 17, 18, 19];
  const want = make().history('0xa', span);                       // as it is answered with no pass before it

  const a = make();
  let pauses = 0;
  const seenAtPause = [];
  await a.history.warm(span, async () => { pauses += 1; seenAtPause.push(a.reads.length); });
  assert.deepEqual(a.reads, settled, 'each settled day is read once, in order, and no day after the last settled one');
  assert.equal(pauses, settled.length, 'with a pause after each');
  assert.deepEqual(seenAtPause, settled.map((_, i) => i + 1), 'one day between pauses, never two');
  a.reads.length = 0;
  assert.deepEqual(a.history('0xa', span), want, 'the answer is the one given without the pass');
  assert.deepEqual(a.history('0xb', span), make().history('0xb', span));
  assert.deepEqual(a.reads, [20, 21, 20, 21], 'answered from the days kept: only the days not settled are read afresh');
  a.reads.length = 0; pauses = 0;
  await a.history.warm(span, async () => { pauses += 1; });
  assert.deepEqual([a.reads, pauses], [[], 0], 'a second pass finds nothing to do');
  await a.history.warm({ ...span, lastSettledDay: 20 }, async () => { pauses += 1; });
  assert.deepEqual([a.reads, pauses], [[20], 1], 'a day that has settled since is the only one split');
  console.log('ok - the settled days are split ahead one at a time with a pause after each, and the history answers the same from them');

  // callers at the same time share one pass, and one that asks for more gets the rest
  const b = make();
  const turn = () => new Promise((r) => setImmediate(r));
  const [p1, p2, p3] = [b.history.warm({ ...span, lastSettledDay: 14 }, turn), b.history.warm(span, turn), b.history.warm(span, turn)];
  let others = 0, on = true;
  const other = () => { if (on) { others += 1; setImmediate(other); } };      // whatever else is waiting for a turn
  setImmediate(other);
  await Promise.all([p1, p2, p3]);
  on = false;
  assert.deepEqual([...b.reads].sort((x, y) => x - y), settled, 'three callers at once: each settled day is split once');
  assert.ok(others >= settled.length - 1, `other work had a turn between the days (${others} turns for ${settled.length} days)`);
  assert.deepEqual(b.history('0xa', span), want);
  console.log('ok - callers at the same time share one pass, and other work runs between its days');

  // a day that cannot be read stops the pass and says so; the days before it stay kept and the next pass goes on from it
  let broken = true;
  const c = make({ rowsOf: (d) => { if (d === 13 && broken) throw new Error('database is busy'); return rowsOf(d); } });
  await assert.rejects(c.history.warm(span, turn), /database is busy/);
  assert.deepEqual(c.reads, [10, 11, 12, 13]);
  assert.throws(() => c.history('0xa', span), /database is busy/, 'and a request for the history fails as it did');
  broken = false; c.reads.length = 0;
  await c.history.warm(span, turn);
  assert.deepEqual(c.reads, [13, 14, 15, 16, 17, 18, 19], 'the next pass takes up at the day that failed');
  assert.deepEqual(c.history('0xa', span), want);
  // nothing settled, or a program that has not begun: nothing to do
  const d = make();
  await d.history.warm({ fromDay: 10, throughDay: 21, lastSettledDay: 9 }, turn);
  await d.history.warm({ fromDay: 30, throughDay: 21, lastSettledDay: 40 }, turn);
  assert.deepEqual(d.reads, []);
  console.log('ok - a day that cannot be read stops the pass, the next one goes on from it, and with nothing settled there is nothing to split');

  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../src/points-indexer.js', import.meta.url), 'utf8');
  assert.match(src, /await history\.warm\(\{ fromDay: startDay, throughDay, lastSettledDay \}\);\n        res\.end\(JSON\.stringify\(\{\n          address: daysMatch\[1\]/, 'the route waits for the pass before it answers');
  assert.match(src, /server\.listen\([^\n]+\n  \/\/ The settled days' splits[^\n]+\n  if \(CFG\.pointsProgramStartSec\) \{[\s\S]{0,700}history\.warm\(\{ fromDay: startDay, throughDay, lastSettledDay \}\)\.then\(/, 'and the service begins the pass when it starts');
  console.log('ok - the service splits the settled days when it starts, and the route waits for that pass');
}
