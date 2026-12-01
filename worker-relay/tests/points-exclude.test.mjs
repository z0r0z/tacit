// Addresses left out of a day's split (POINTS_EXCLUDE_ADDRESSES: src/lib/points-engagement.js, points-counted.js): from the entry's day on, an
// excluded address has no rows in any activity, whatever the other rules do to the day, the others' rows and the days before it are as they were,
// and the pot an excluded address would have taken goes to the rest.
//   node worker-relay/tests/points-exclude.test.mjs
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStore } from '../src/lib/points-store.js';
import { makeCounted } from '../src/lib/points-counted.js';
import { dayBoard } from '../src/lib/points-day-board.js';
import { parseExcludedAddresses, excludedAddressesForDay, parseAddressDayCaps } from '../src/lib/points-engagement.js';

const ETH = 10n ** 18n, DAY = 86400, D = 20785;
const A = '0x' + 'a'.repeat(40), B = '0x' + 'b'.repeat(40), C = '0x' + 'c'.repeat(40), E = '0x' + 'e'.repeat(40);
let n = 0;
const wei = (eth) => String(BigInt(Math.round(eth * 1000)) * ETH / 1000n);
const dep = (depositor, day, activity, eth, extra = {}) => ({ txHash: '0x' + (++n).toString(16).padStart(64, '0'), blockNumber: n, blockTime: day * DAY + 100 + n, depositor, amountWei: wei(eth), priorDepositCount: 0, points: eth * 1000, activity, chainId: 8453, ...extra });
const pts = (rows) => Object.fromEntries(rows.map((r) => [r.address, Math.round(r.dayPoints)]));
const ok = (m) => console.log('ok -', m);

{
  const s = parseExcludedAddresses(`${D}:${A},${B.toUpperCase().replace('0X', '0x')};${D + 5}:${C}`);
  assert.deepEqual(s.map((e) => e.fromDay), [D, D + 5]);
  assert.equal(excludedAddressesForDay(s, D - 1).size, 0, 'nothing before the first day');
  assert.deepEqual([...excludedAddressesForDay(s, D)].sort(), [A, B], 'addresses are kept in lower case');
  assert.deepEqual([...excludedAddressesForDay(s, D + 5)].sort(), [A, B, C], 'a later entry adds to the earlier one');
  const bad = [];
  assert.deepEqual(parseExcludedAddresses(`nonsense;${D}:0x123;${D}:`, (m) => bad.push(m)), [], 'a malformed entry makes no rule');
  assert.equal(bad.length, 3, 'and each one is reported');
  assert.deepEqual(parseExcludedAddresses('', () => {}), []);
  ok('the schedule parses by day, entries add up, addresses are lower-cased, bad entries are reported');
}

const dir = mkdtempSync(join(tmpdir(), 'points-exclude-'));
try {
  const store = openStore(join(dir, 'p.db'));
  // A and B are left out from D; C and E are not. Each has swaps and a wrap; A's swaps are past the day's limit.
  for (const who of [A, B, C, E]) { store.recordDeposit(dep(who, D, 'zswapeth', 3)); store.recordDeposit(dep(who, D, 'wrap', 1)); }
  store.recordDeposit(dep(A, D, 'zswapeth', 4));
  for (const who of [A, C]) store.recordDeposit(dep(who, D - 1, 'zswapeth', 2));
  const rule = parseExcludedAddresses(`${D}:${A},${B}`);

  // Without any weight, cap or group the day is the store's sums by address.
  const plain = makeCounted({ store }), plainOut = makeCounted({ store, excludedSchedule: rule });
  assert.deepEqual(pts(plain.rows(D)), { [A]: 8000, [B]: 4000, [C]: 4000, [E]: 4000 });
  assert.deepEqual(pts(plainOut.rows(D)), { [C]: 4000, [E]: 4000 }, 'the excluded addresses have no row in any activity');
  assert.deepEqual(pts(plainOut.rows(D - 1)), pts(plain.rows(D - 1)), 'the day before the rule is split as it was');
  ok('from its day on an excluded address has no row; the day before, and the others, are as they were');

  // With a limit on the activity (the per-activity path through the day's rows).
  const caps = parseAddressDayCaps(`20741:zswapeth=5`);
  const capped = makeCounted({ store, addressDayCaps: caps }), cappedOut = makeCounted({ store, addressDayCaps: caps, excludedSchedule: rule });
  assert.equal(pts(capped.rows(D))[A], 6000, 'A, past its limit, counts 5 ETH of swaps and the wrap');
  assert.deepEqual(pts(cappedOut.rows(D)), { [C]: 4000, [E]: 4000 }, 'with a limit in force the excluded addresses are still left out');
  ok('the same holds on the path that applies a limit to an activity');

  // With groups sharing the day: the excluded addresses' points are in no group.
  const groups = [{ name: 'use', activities: ['zswapeth'], share: 0.5, maxWeiPerPoint: null }, { name: 'loop', activities: ['wrap'], share: 0.5, maxWeiPerPoint: null }];
  const withGroups = makeCounted({ store, budgetSchedule: [{ fromDay: D, groups }], excludedSchedule: rule });
  const rows = withGroups.rows(D);
  assert.deepEqual(rows.map((r) => r.address).sort(), [C, E]);
  assert.ok(rows.every((r) => r.by && Object.values(r.by).every((v) => v > 0)), 'each remaining row carries its points by activity');
  ok('with groups in force the excluded addresses carry points in none');

  // What the others are paid: the excluded addresses take no share of the pot.
  const budget = 100n * ETH;
  const board = (c) => Object.fromEntries(dayBoard(c.rows(D), { budgetWei: budget }).rows.map((r) => [r.address, BigInt(r.tacWei)]));
  const before = board(plain), after = board(plainOut);
  assert.equal(after[A], undefined); assert.equal(after[B], undefined);
  assert.ok(before[C] < after[C] && before[E] < after[E], 'C and E are paid more once A and B are out');
  assert.ok(after[C] + after[E] <= budget && after[C] + after[E] > budget - 10n, 'and the pot is split between them');
  ok('the pot an excluded address would have taken goes to the rest');
  store.db.close();
} finally {
  rmSync(dir, { recursive: true, force: true });
}
