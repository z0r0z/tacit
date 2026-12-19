// The Starfish bucket (src/lib/points-sfbucket.js): a pocket of TAC shared each UTC day by the Starfish points that unlock that day, credited as ledger
// adjustments from a pocket of its own. The rules, on a real store; then the same campaign over the real Starfish rules (lib/points-starfish.js dayRows,
// and the Starfish service itself on a fake chain), including that it hands dayRows everything the ledger's events() returns (the cap changes).
//   node --test worker-relay/tests/points-sfbucket.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { encodeAbiParameters, keccak256, toBytes } from 'viem';
import { openStore } from '../src/lib/points-store.js';
import { parseLpSchedule, allocateLpDay, WAD } from '../src/lib/points-lp.js';
import { hashRecord } from '../src/lib/points-lp-record.js';
import { createSfBucket, allocateSfDay, readRows, starfishDayRows, starfishReady, sfDayId, SF_PREFIX, MICRO, MAX_ADDRESS_DAY_POINTS } from '../src/lib/points-sfbucket.js';
import * as P from '../src/lib/points-starfish.js';
import { createStarfish } from '../src/lib/points-starfish-service.js';

const A = '0x' + 'a1'.repeat(20), B = '0x' + 'b2'.repeat(20), C = '0x' + 'c3'.repeat(20);
const tac = (n) => BigInt(Math.round(n * 1e6)) * 10n ** 12n;
const DAY = 86400, D0 = 20809, T = (day, hour = 0) => day * DAY + hour * 3600;      // D0: season 2's first day (2026-12-22)
const rowsOf = (...pairs) => pairs.map(([address, points]) => ({ address, points, ethWei: '0' }));
const byId = (a, b) => (a.id < b.id ? -1 : 1);

// A bucket on a real store and one clock (seconds). `days` maps a UTC day to the rows the ledger gives for it; `asked` lists the days it was asked about.
function world(over = {}) {
  const clock = { t: T(D0 + 1, 1) }, dir = mkdtempSync(join(tmpdir(), 'sfbucket-')), said = [], asked = [], days = { ...(over.days ?? {}) };
  const state = { ready: null, rowsError: null };
  const path = join(dir, 'points.db'), store = over.store ?? openStore(path);
  const make = (extra = {}) => createSfBucket({
    store,
    ...(over.ledger ? { ledger: over.ledger } : {
      rows: over.rows ?? (async (day) => { asked.push(day); if (state.rowsError) throw state.rowsError; return days[day] ?? []; }),
      ready: over.ready ?? (async () => state.ready),
    }),
    budgetFor: over.budgetFor ?? (() => 1111n * WAD), graceSecs: 1800, nowSec: () => clock.t, log: (...x) => said.push(x.join(' ')),
    fundingInputs: over.fundingInputs ?? (async () => ({ heldWei: 100_000n * WAD, claimedWei: 0n, nextDay: D0 + 1 })),
    cfg: { schedule: parseLpSchedule(`${D0}:daily=222.22,cap=0.02`), pocketWei: 20_000n * WAD, endSec: T(D0 + 90), minDay: D0, ...over.cfg, ...extra.cfg },
  });
  const credits = () => store.listAdjustments().filter((a) => a.id.startsWith(SF_PREFIX)).map((a) => ({ id: a.id, address: a.address, wei: BigInt(a.wei) })).sort(byId);
  return { s: make(), make, store, path, dir, clock, said, asked, state, days, credits, done: () => rmSync(dir, { recursive: true, force: true }) };
}

// ── the rules ──

test('the rules: a day\'s amount is shared by points, no point is paid more than the cap, and what is left stays unpaid', () => {
  const rows = readRows(rowsOf([A, 60], [B, 40], [C, 0]));
  assert.deepEqual(rows.map((r) => [r.address, r.micro]), [[A, 60_000_000n], [B, 40_000_000n]], 'an address with no points is left out');
  // a busy day: the amount shared by points
  assert.deepEqual(allocateSfDay({ rows, dailyWei: tac(10), capWeiPerPoint: tac(5) }), [{ address: A, wei: tac(6) }, { address: B, wei: tac(4) }]);
  // a quiet day: every point at the cap, and the rest of the amount is not shared again
  const quiet = allocateSfDay({ rows, dailyWei: tac(222.22), capWeiPerPoint: tac(0.02) });
  assert.deepEqual(quiet, [{ address: A, wei: tac(1.2) }, { address: B, wei: tac(0.8) }]);
  assert.equal(quiet.reduce((s, c) => s + c.wei, 0n), tac(2), '2 TAC of 222.22 is paid; the other 220.22 stays in the pocket');
  // points count to six places
  const fine = readRows(rowsOf([A, 0.000001], [B, 0.000003]));
  assert.deepEqual(allocateSfDay({ rows: fine, dailyWei: 1000n, capWeiPerPoint: tac(5) }), [{ address: A, wei: 250n }, { address: B, wei: 750n }]);
  // nothing to share, or nothing to share it by
  assert.deepEqual(allocateSfDay({ rows: [], dailyWei: tac(10), capWeiPerPoint: tac(5) }), []);
  assert.deepEqual(allocateSfDay({ rows, dailyWei: 0n, capWeiPerPoint: tac(5) }), []);
  assert.deepEqual(allocateSfDay({ rows: readRows(rowsOf([A, 0])), dailyWei: tac(10), capWeiPerPoint: tac(5) }), [], 'a day whose points sum to nothing pays nothing');
});

test('rounding: down, so the payouts never add up to more than the day\'s amount, on any machine, in any order; the same rule as the other pockets\' share-out', () => {
  let a = 20261222;
  const rand = () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const addr = (i) => '0x' + (i + 1).toString(16).padStart(40, '0');
  let binds = 0, capped = 0;
  for (let n = 0; n < 400; n++) {
    const size = 1 + Math.floor(rand() * 40);
    const list = Array.from({ length: size }, (_, i) => ({ address: addr(i), points: rand() < 0.2 ? Math.round(rand() * 10) / 1e6 : Math.round(rand() * 5000 * 1e6) / 1e6, ethWei: '0' }));
    const rows = readRows(list), dailyWei = BigInt(Math.floor(rand() * 5000 * 1e6)) * 10n ** 12n + BigInt(Math.floor(rand() * 1e12));
    const capWeiPerPoint = rand() < 0.3 ? tac(100) : tac(0.0001 + rand() * 0.05) + BigInt(Math.floor(rand() * 1e9));
    const out = allocateSfDay({ rows, dailyWei, capWeiPerPoint });
    const total = rows.reduce((s, r) => s + r.micro, 0n), paid = out.reduce((s, c) => s + c.wei, 0n);
    assert.ok(paid <= dailyWei, `case ${n}: ${paid} paid of ${dailyWei}`);
    for (const c of out) {
      const m = rows.find((r) => r.address === c.address).micro, share = (dailyWei * m) / total, ceiling = (capWeiPerPoint * m) / MICRO;
      assert.equal(c.wei, share < ceiling ? share : ceiling, `case ${n}: ${c.address} is paid the lower of its share and its cap`);
      assert.ok(c.wei > 0n);
      if (share >= ceiling) capped++; else binds++;
    }
    assert.deepEqual(allocateSfDay({ rows: [...rows].reverse(), dailyWei, capWeiPerPoint }), out, `case ${n}: the order the rows come in changes nothing`);
    // the liquidity campaign's share-out, with a millionth of a point where it has a dollar: the same arithmetic
    const lp = allocateLpDay({ rows: rows.map((r) => ({ address: r.address, valueUsdWei: r.micro * 10n ** 12n, weightBps: 10_000n })), dailyWei, capWeiPerUsdDay: capWeiPerPoint });
    assert.deepEqual(out, lp, `case ${n}: same as lib/points-lp.js allocateLpDay`);
  }
  assert.ok(binds > 50 && capped > 50, `the cases cover both the share binding (${binds}) and the cap (${capped})`);
  // 100 wei between three equal rows: 33 each, one wei of it left over
  assert.deepEqual(allocateSfDay({ rows: readRows(rowsOf([A, 1], [B, 1], [C, 1])), dailyWei: 100n, capWeiPerPoint: tac(5) }).map((c) => c.wei), [33n, 33n, 33n]);
});

test('the ledger\'s rows are checked: an address once, whole numbers of points between nothing and the guard, six places', () => {
  assert.deepEqual(readRows(rowsOf([A.toUpperCase().replace('0X', '0x'), 1.5])).map((r) => r.address), [A], 'addresses are lower case');
  assert.deepEqual(readRows([{ address: B, points: 2, ethWei: '12' }, { address: A, points: 1, ethWei: 'x' }]).map((r) => [r.address, r.ethWei]), [[A, '0'], [B, '12']], 'by address; the ETH is for the record only');
  assert.equal(readRows(rowsOf([A, 0.0000004])).length, 0, 'under half a millionth of a point is nothing');
  assert.equal(readRows(rowsOf([A, 0.0000006]))[0].micro, 1n);
  assert.equal(readRows(rowsOf([A, 12.345678]))[0].micro, 12_345_678n, 'a point is kept to six places, exactly');
  assert.throws(() => readRows(rowsOf([A, 1], [A, 2])), /twice/);
  assert.throws(() => readRows(rowsOf(['me', 1])), /not an address/);
  assert.throws(() => readRows(rowsOf([A, -1])), /points/);
  assert.throws(() => readRows(rowsOf([A, NaN])), /points/);
  assert.throws(() => readRows(rowsOf([A, Infinity])), /points/);
  assert.throws(() => readRows(rowsOf([A, MAX_ADDRESS_DAY_POINTS + 1])), /points/);
  assert.throws(() => readRows({}), /no list/);
  assert.equal(sfDayId(D0, A.toUpperCase().replace('0X', '0x')), `sf:day:${D0}:${A}`);
});

// ── the campaign ──

test('a day: paid once it is over and the settle grace has passed, once, by points under the cap; the day keeps its record', async () => {
  const w = world({ cfg: { schedule: parseLpSchedule(`${D0}:daily=222.22,cap=0.02;${D0 + 1}:daily=1.5,cap=0.05;${D0 + 2}:off`) }, days: { [D0]: rowsOf([A, 60], [B, 40]), [D0 + 1]: rowsOf([A, 60], [B, 40]), [D0 + 2]: rowsOf([A, 60]) } });
  try {
    w.clock.t = T(D0 + 1) + 1799;
    await w.s.cycle();
    assert.deepEqual(w.asked, [], 'within the grace nothing is asked and nothing paid');
    w.clock.t = T(D0 + 1) + 1800;
    await w.s.cycle();
    assert.deepEqual(w.credits(), [{ id: sfDayId(D0, A), address: A, wei: tac(1.2) }, { id: sfDayId(D0, B), address: B, wei: tac(0.8) }], 'a quiet day: the cap binds');
    assert.ok(w.said.some((x) => x.includes(`Starfish bucket day ${D0}: ${tac(2)} wei to 2 credit(s)`)));
    await w.s.cycle(); await w.s.cycle();
    assert.equal(w.credits().length, 2, 'a paid day is never paid again');
    w.clock.t = T(D0 + 2, 1);
    await w.s.cycle();
    assert.deepEqual(w.credits().filter((c) => c.id.includes(`:${D0 + 1}:`)), [{ id: sfDayId(D0 + 1, A), address: A, wei: tac(0.9) }, { id: sfDayId(D0 + 1, B), address: B, wei: tac(0.6) }], 'a busy day: the amount shared by points');
    w.clock.t = T(D0 + 3, 1);
    await w.s.cycle();
    assert.equal(w.credits().length, 4, 'the schedule is off from D0+2: that day pays nothing');
    assert.deepEqual(w.asked, [D0, D0 + 1], 'and its rows are not even asked for');
    const kept = w.s.dayRecord(D0);
    assert.equal(kept.sha256, hashRecord(kept.record));
    assert.match(kept.sha256, /^[0-9a-f]{64}$/);
    assert.deepEqual(kept.record.terms, { dailyWei: String(tac(222.22)), capWeiPerPoint: String(tac(0.02)) });
    assert.deepEqual(kept.record.rows, rowsOf([A, 60], [B, 40]));
    assert.deepEqual(kept.record.credits, [{ id: sfDayId(D0, A), address: A, wei: String(tac(1.2)) }, { id: sfDayId(D0, B), address: B, wei: String(tac(0.8)) }]);
    assert.equal(kept.record.campaign, 'starfish');
    assert.equal(w.s.dayRecord(D0 + 2).record.terms, null, 'a day the schedule does not pay is recorded as such');
    assert.equal(w.s.dayRecord(D0 - 1), null);
    const v = w.s.view({ address: A.toUpperCase().replace('0X', '0x') });
    assert.deepEqual(v.pocket, { totalWei: String(20_000n * WAD), creditedWei: String(tac(3.5)), remainingWei: String(20_000n * WAD - tac(3.5)) });
    assert.deepEqual(v.account, { address: A, creditedWei: String(tac(2.1)) });
    assert.equal(v.lastPaidDay, D0 + 2);
    assert.deepEqual(v.terms, null);
    assert.equal(w.s.credited(), tac(3.5));
  } finally { w.done(); }
});

test('an empty day pays nothing: no rows, or rows with no points', async () => {
  const w = world({ days: { [D0 + 1]: rowsOf([A, 0], [B, 0]) } });
  try {
    w.clock.t = T(D0 + 2, 1);
    await w.s.cycle();
    assert.deepEqual(w.credits(), []);
    assert.deepEqual(w.asked, [D0, D0 + 1], 'both days were read and settled');
    assert.deepEqual(w.s.dayRecord(D0).record.credits, []);
    assert.equal(w.s.view().lastPaidDay, D0 + 1);
    assert.equal(w.store.allRewards().length, 0, 'nothing reached the ledger');
  } finally { w.done(); }
});

test('exact and repeatable: two services over the same rows write the same credits and the same records; a restart, or a lost day table, credits nothing twice', async () => {
  const days = { [D0]: rowsOf([A, 33.333333], [B, 12.000001], [C, 0.000007]), [D0 + 1]: rowsOf([A, 7.5], [C, 99.999999]), [D0 + 2]: rowsOf([B, 1.25]) };
  const run = async () => {
    const w = world({ days, cfg: { schedule: parseLpSchedule(`${D0}:daily=222.22,cap=0.02;${D0 + 1}:daily=3,cap=0.05`) } });
    w.clock.t = T(D0 + 3, 1);
    await w.s.cycle();
    return w;
  };
  const one = await run(), two = await run();
  try {
    assert.ok(one.credits().length >= 5);
    assert.deepEqual(one.credits(), two.credits());
    for (const d of [D0, D0 + 1, D0 + 2]) assert.deepEqual(one.s.dayRecord(d), two.s.dayRecord(d), `day ${d}: the same record and hash`);
    const snap = () => JSON.stringify(one.credits(), (k, v) => (typeof v === 'bigint' ? String(v) : v));
    const before = snap(), records = [D0, D0 + 1, D0 + 2].map((d) => one.s.dayRecord(d).sha256);
    // a restart: a new campaign over the same database
    const again = one.make();
    await again.cycle(); await again.cycle();
    assert.equal(snap(), before);
    assert.deepEqual([D0, D0 + 1, D0 + 2].map((d) => again.dayRecord(d).sha256), records);
    assert.deepEqual(one.asked, [D0, D0 + 1, D0 + 2], 'and it does not read a paid day again');
    // the day table lost (a restore from before it): the ids keep the ledger from paying a day twice
    one.store.db.exec('DELETE FROM sfb_days');
    const total = one.store.allRewards().reduce((s, r) => s + BigInt(r.cumulativeWei), 0n);
    const rerun = one.make();
    await rerun.cycle();
    assert.equal(one.store.allRewards().reduce((s, r) => s + BigInt(r.cumulativeWei), 0n), total);
    assert.equal(snap(), before);
  } finally { one.done(); two.done(); }
});

test('a day before the season is never paid, whatever the schedule says; nor before the schedule, nor after it is off', async () => {
  const w = world({ cfg: { schedule: parseLpSchedule(`${D0 - 3}:daily=222.22,cap=0.02;${D0 + 2}:off`) }, days: Object.fromEntries([D0 - 3, D0 - 2, D0 - 1, D0, D0 + 1, D0 + 2, D0 + 3].map((d) => [d, rowsOf([A, 10])])) });
  try {
    w.clock.t = T(D0 + 5, 1);
    await w.s.cycle();
    assert.deepEqual(w.credits().map((c) => c.id), [sfDayId(D0, A), sfDayId(D0 + 1, A)]);
    assert.deepEqual(w.asked, [D0, D0 + 1], 'the days before the first day were never even read');
    assert.equal(w.s.view().lastPaidDay, D0 + 4);
  } finally { w.done(); }
  // a schedule that begins later than the season does: the first day is the schedule's
  const late = world({ cfg: { schedule: parseLpSchedule(`${D0 + 2}:daily=222.22,cap=0.02`) }, days: { [D0]: rowsOf([A, 10]), [D0 + 2]: rowsOf([A, 10]) } });
  try {
    late.clock.t = T(D0 + 4, 1);
    await late.s.cycle();
    assert.deepEqual(late.credits().map((c) => c.id), [sfDayId(D0 + 2, A), sfDayId(D0 + 3, A)].slice(0, late.credits().length));
    assert.deepEqual(late.asked.slice(0, 1), [D0 + 2]);
  } finally { late.done(); }
});

test('a day before the season is not paid even when an earlier run left its days table behind', async () => {
  // the table says days up to D0-5 were settled (by a run with other settings): the next days are D0-4 ... D0-1, which this season does not pay
  const w = world({ cfg: { schedule: parseLpSchedule(`${D0 - 6}:daily=222.22,cap=0.02`) }, days: Object.fromEntries([D0 - 4, D0 - 3, D0 - 2, D0 - 1, D0].map((d) => [d, rowsOf([A, 10])])) });
  try {
    w.store.db.prepare('INSERT INTO sfb_days (day, paid_at, wei, sha256, json) VALUES (?, 0, ?, ?, ?)').run(D0 - 5, '0', 'x', '{}');
    w.clock.t = T(D0 + 1, 1);
    await w.s.cycle();
    assert.deepEqual(w.credits().map((c) => c.id), [sfDayId(D0, A)]);
    assert.deepEqual(w.asked, [D0], 'the days before the season are passed over without a look');
    assert.equal(w.s.dayRecord(D0 - 2).record.terms, null);
  } finally { w.done(); }
});

test('the days paid do not depend on when the service was switched on', async () => {
  const days = { [D0]: rowsOf([A, 5]), [D0 + 1]: rowsOf([A, 5], [B, 5]), [D0 + 2]: rowsOf([B, 5]) };
  const early = world({ days }), late = world({ days });
  try {
    early.clock.t = T(D0 + 1, 1); await early.s.cycle();
    early.clock.t = T(D0 + 2, 1); await early.s.cycle();
    early.clock.t = T(D0 + 3, 1); await early.s.cycle();
    late.clock.t = T(D0 + 3, 1); await late.s.cycle();                  // switched on on day D0+3: the same three days are paid
    assert.deepEqual(late.credits(), early.credits());
    assert.equal(late.credits().length, 4);
  } finally { early.done(); late.done(); }
});

test('waits: the ledger not yet read, rows that cannot be read, the pocket, the funding, the end; each holds the day whole and it is paid in full later', async () => {
  // the Starfish ledger has not read the chain up to the day: nothing is asked or paid
  const w = world({ days: { [D0]: rowsOf([A, 60], [B, 40]) } });
  try {
    w.state.ready = 'the Starfish ledger has not read the chain up to the day';
    await w.s.cycle();
    assert.deepEqual(w.credits(), []); assert.deepEqual(w.asked, []);
    assert.ok(w.said.some((x) => /wait: ledger \(day 20809: the Starfish ledger has not read/.test(x)));
    w.state.ready = null; w.state.rowsError = new Error('the event history is incomplete');
    await w.s.cycle();
    assert.deepEqual(w.credits(), []);
    assert.ok(w.said.some((x) => /wait: rows \(day 20809: the event history is incomplete/.test(x)));
    w.state.rowsError = null;
    await w.s.cycle();
    assert.equal(w.credits().length, 2);
    // and a ledger that cannot even be asked holds the day too
    const broken = world({ days: { [D0]: rowsOf([A, 1]) }, ready: async () => { throw new Error('db locked'); } });
    try { await broken.s.cycle(); assert.deepEqual(broken.credits(), []); assert.ok(broken.said.some((x) => /could not be asked: db locked/.test(x))); } finally { broken.done(); }
    // a duplicate address in the rows is a ledger gone wrong: the day waits
    const dup = world({ days: { [D0]: rowsOf([A, 1], [A, 2]) } });
    try { await dup.s.cycle(); assert.deepEqual(dup.credits(), []); assert.ok(dup.said.some((x) => /twice/.test(x))); } finally { dup.done(); }
  } finally { w.done(); }

  // the pocket: a day that would take it past what was put in waits whole, never in part
  const small = world({ cfg: { pocketWei: tac(1.5) }, days: { [D0]: rowsOf([A, 60], [B, 40]) } });
  try {
    await small.s.cycle();
    assert.deepEqual(small.credits(), [], 'the day would pay 2 TAC from a pocket of 1.5');
    assert.ok(small.said.some((x) => /wait: pocket/.test(x)));
    const bigger = small.make({ cfg: { pocketWei: tac(2) } });
    await bigger.cycle();
    assert.equal(small.credits().length, 2, 'once the pocket covers it, it is paid in full');
  } finally { small.done(); }

  // the funding: the regular pot's next two days must stay covered
  let held = 2000n * WAD;
  const poor = world({ days: { [D0]: rowsOf([A, 60], [B, 40]) }, fundingInputs: async () => ({ heldWei: held, claimedWei: 0n, nextDay: D0 + 1 }) });
  try {
    await poor.s.cycle();
    assert.deepEqual(poor.credits(), []);
    assert.ok(poor.said.some((x) => /wait: funding/.test(x)));
    held = 100_000n * WAD;
    await poor.s.cycle();
    assert.equal(poor.credits().length, 2);
  } finally { poor.done(); }
  const blind = world({ days: { [D0]: rowsOf([A, 60]) }, fundingInputs: async () => { throw new Error('rpc down'); } });
  try { await blind.s.cycle(); assert.deepEqual(blind.credits(), []); assert.ok(blind.said.some((x) => /wait: funding unread/.test(x))); } finally { blind.done(); }

  // the end: the last day paid is the one that begins by the end time; a day later is not, and the service stops looking three days after it
  const ends = world({ cfg: { endSec: T(D0 + 2), schedule: parseLpSchedule(`${D0}:daily=222.22,cap=0.02`) }, days: Object.fromEntries([D0, D0 + 1, D0 + 2, D0 + 3].map((d) => [d, rowsOf([A, 10])])) });
  try {
    ends.clock.t = T(D0 + 4, 1);
    await ends.s.cycle();
    assert.deepEqual(ends.credits().map((c) => c.id), [sfDayId(D0, A), sfDayId(D0 + 1, A), sfDayId(D0 + 2, A)]);
    assert.ok(ends.said.some((x) => /wait: ended/.test(x)));
    ends.clock.t = T(D0 + 6, 1);
    const n = ends.asked.length;
    await ends.s.cycle();
    assert.equal(ends.asked.length, n, 'three days after the end it no longer looks');
  } finally { ends.done(); }
});

test('the pocket is bounded in the same transaction that credits: a credit that lands after the check and before the write holds the day', async () => {
  const ref = { calls: 0, fired: false, trap: null };
  // budgetFor is asked by the funding check, which comes after the pocket check and before the write
  const w = world({ cfg: { pocketWei: tac(2) }, days: { [D0]: rowsOf([A, 60], [B, 40]) }, budgetFor: () => { ref.calls++; ref.trap?.(); return 1111n * WAD; } });
  try {
    ref.trap = () => { if (ref.calls === 3 && !ref.fired) { ref.fired = true; w.store.applyAdjustment({ id: `${SF_PREFIX}day:1:${C}`, address: C, wei: tac(0.5) }); } };
    await w.s.cycle();
    assert.ok(ref.fired, 'the other credit landed between the check and the write');
    assert.deepEqual(w.credits().map((c) => c.id), [`${SF_PREFIX}day:1:${C}`], 'the day itself was not paid: 0.5 + 2 is over the pocket of 2');
    assert.ok(w.said.some((x) => /wait: pocket/.test(x)));
    assert.equal(w.s.view().lastPaidDay, null);
    assert.equal(w.s.credited(), tac(0.5), 'and the pocket was not overdrawn');
  } finally { w.done(); }
});

test('the pocket counts as the others do: name, end, size and what it has credited; what is owed shrinks as days are paid', async () => {
  const w = world({ days: { [D0]: rowsOf([A, 60], [B, 40]) } });
  try {
    assert.equal(w.s.name, 'starfish');
    assert.equal(w.s.endSec, T(D0 + 90));
    assert.equal(w.s.pocketWei, 20_000n * WAD);
    assert.equal(w.s.credited(), 0n);
    // what GET /rewards reports for a pocket (points-indexer.js lpFundingFields)
    const owing = (c, now) => (c.endSec > now ? (c.pocketWei > c.credited() ? c.pocketWei - c.credited() : 0n) : 0n);
    assert.equal(owing(w.s, T(D0)), 20_000n * WAD);
    await w.s.cycle();
    assert.equal(w.s.credited(), tac(2));
    assert.equal(owing(w.s, T(D0 + 1)), 20_000n * WAD - tac(2));
    assert.equal(owing(w.s, T(D0 + 91)), 0n, 'after its end it is no longer owed');
    // credited() counts only its own ids
    w.store.applyAdjustment({ id: 'pm:day:1:x', address: C, wei: tac(5) });
    w.store.applyAdjustment({ id: 'sfx', address: C, wei: tac(7) });
    assert.equal(w.s.credited(), tac(2));
  } finally { w.done(); }
});

test('off unless a ledger, a schedule, a pocket and an end are all set, and then it writes nothing', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sfbucket-off-'));
  try {
    const path = join(dir, 'points.db'), store = openStore(path);
    store.applyAdjustment({ id: 'seed', address: A, wei: tac(1) });
    const bytes = () => { store.db.pragma('wal_checkpoint(TRUNCATE)'); return createHash('sha256').update(readFileSync(path)).digest('hex'); };
    const before = bytes();
    const base = { store, rows: async () => rowsOf([A, 1]), fundingInputs: async () => null, budgetFor: () => 0n, nowSec: () => T(D0 + 5) };
    const cfg = { schedule: parseLpSchedule(`${D0}:daily=1,cap=1`), pocketWei: 1n, endSec: T(D0 + 9), minDay: D0 };
    for (const [what, off] of [['rows', { rows: undefined }], ['schedule', { cfg: { ...cfg, schedule: [] } }], ['pocketWei', { cfg: { ...cfg, pocketWei: 0n } }], ['endSec', { cfg: { ...cfg, endSec: 0 } }]]) {
      const s = createSfBucket({ ...base, cfg, ...off });
      assert.equal(s.enabled, false, `without ${what}`);
      assert.deepEqual(s.view(), { enabled: false });
      assert.equal(s.dayRecord(D0), null);
      await s.cycle(); await s.settle();
      assert.equal(s.credited(), 0n);
    }
    assert.equal(bytes(), before, 'a bucket that is off leaves the database byte for byte as it was');
    assert.equal(store.db.prepare(`SELECT COUNT(*) AS n FROM sqlite_master WHERE name = 'sfb_days'`).get().n, 0, 'and has no table of its own');
    assert.deepEqual(store.allRewards(), [{ address: A, cumulativeWei: String(tac(1)) }]);
    // with all four set it is on, and its table is the only thing it adds
    const on = createSfBucket({ ...base, cfg });
    assert.equal(on.enabled, true);
    assert.equal(store.db.prepare(`SELECT COUNT(*) AS n FROM sqlite_master WHERE name = 'sfb_days'`).get().n, 1);
    // a ledger alone is enough, and it is asked: one that has read nothing holds every day. Rows given on their own are used in place of it.
    const ledger = { events: () => ({ deposits: [], blocks: [] }), params: {}, excluded: new Set(), cursor: () => ({ block: 0, time: 0 }) };
    const alone = createSfBucket({ ...base, rows: undefined, cfg, ledger });
    assert.equal(alone.enabled, true);
    await alone.cycle();
    assert.equal(alone.credited(), 0n, 'the ledger has read nothing, so no day is paid');
    assert.equal(createSfBucket({ ...base, cfg, ledger }).enabled, true, 'rows and a ledger together: on');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ── over the real Starfish rules ──

// The Starfish ledger's own test fixtures (tests/points-starfish.test.mjs): deposits that earn a flat 1,000 points an ETH over 30 days.
const SFDAY = D0 - 6, p = P.parseParams(JSON.stringify({ startDay: SFDAY, bonusScale: 0, minEth: 0.01 }));
let seq = 0;
const eth = (x) => BigInt(Math.round(x * 1e8));
function dep(x, { payer, day, asset = 1 }) {
  const d = { asset, shares: String(eth(x)), amount: String(eth(x)), body: '0x' + (++seq).toString(16).padStart(64, '0'), refund: payer };
  return { ...d, block: seq, logIndex: 0, time: day * DAY + 100, payer, priceWei: String(WAD), key: P.depositKey(d) };
}
const land = (deps, { day, pool = 1000 } = {}) => {
  const u = String(eth(pool));
  return { chain: p.chain, block: ++seq, logIndex: 0, time: day * DAY + 200, keys: deps.map((d) => d.key), exits: [], pools: [[u, u], [u, u], [u, u], [u, u]] };
};
const boot = () => ({ ...land([], { day: SFDAY - 1 }), block: 0 });
// A ledger over fixed events, as the Starfish service presents itself to the bucket.
const ledgerOf = (events, { params = p, excluded = new Set(), time = T(D0 + 20) } = {}) => ({ events: () => events, params, excluded, cursor: () => ({ block: 1, time }) });

test('over the real Starfish rules: each day pays what dayRows says, an excluded address earns nothing and dilutes no one, and the same events give the same payouts', async () => {
  const bot = '0x' + 'ee'.repeat(20);
  const a = dep(3, { payer: A, day: D0 - 2 }), b = dep(5, { payer: bot, day: D0 - 2 }), c = dep(1, { payer: C, day: D0 }), a2 = dep(2, { payer: A, day: D0 + 1 });
  const events = { deposits: [a, b, c, a2], blocks: [boot(), land([a, b], { day: D0 - 2 }), land([c], { day: D0 }), land([a2], { day: D0 + 1 })] };
  const schedule = parseLpSchedule(`${D0}:daily=1.5,cap=0.5`);
  const run = async (ledger) => {
    const w = world({ cfg: { schedule }, ledger });
    w.clock.t = T(D0 + 4, 1);
    await w.s.cycle();
    return w;
  };
  const w = await run(ledgerOf(events, { excluded: new Set([bot]) }));
  const without = await run(ledgerOf({ deposits: [a, c, a2], blocks: [boot(), land([a], { day: D0 - 2 }), land([c], { day: D0 }), land([a2], { day: D0 + 1 })] }));
  try {
    // by hand: A has 3,000 points over 30 days from D0-1 (100 a day), C 1,000 from D0+1 (33.333333 a day), A's second deposit 2,000 from D0+2 (66.666667 a day)
    const ledger = ledgerOf(events, { excluded: new Set([bot]) });
    const day = (d) => P.dayRows({ ...events, params: p, excluded: new Set([bot]), day: d });
    assert.deepEqual(day(D0).map((r) => [r.address, r.points]), [[A, 100]]);
    assert.deepEqual(day(D0 + 1).map((r) => [r.address, r.points]), [[A, 100], [C, 33.333333]]);
    assert.deepEqual(day(D0 + 2).map((r) => [r.address, r.points]), [[A, 166.666667], [C, 33.333333]]);
    const pay = (d, who) => w.credits().find((c) => c.id === sfDayId(d, who))?.wei;
    // day D0: A alone, 1.5 TAC would be its whole share, but the cap is 0.5 TAC a point... 100 points x 0.5 = 50: the share binds
    assert.equal(pay(D0, A), tac(1.5));
    // day D0+1: shares of 1.5 TAC by 100 : 33.333333
    assert.equal(pay(D0 + 1, A), (tac(1.5) * 100_000_000n) / 133_333_333n);
    assert.equal(pay(D0 + 1, C), (tac(1.5) * 33_333_333n) / 133_333_333n);
    assert.equal(pay(D0, bot), undefined);
    assert.ok(w.credits().every((c) => c.address !== bot), 'the excluded address is never paid');
    assert.deepEqual(w.credits(), without.credits(), 'and its deposit takes nothing from anyone: the same payouts as if it had never deposited');
    for (const d of [D0, D0 + 1, D0 + 2, D0 + 3]) assert.deepEqual(w.s.dayRecord(d).sha256, without.s.dayRecord(d).sha256);
    // every credit is the share-out of that day's dayRows, worked out here again in plain integers
    for (const d of [D0, D0 + 1, D0 + 2, D0 + 3]) {
      const rows = day(d), total = rows.reduce((s, r) => s + BigInt(Math.round(r.points * 1e6)), 0n);
      for (const r of rows) {
        const m = BigInt(Math.round(r.points * 1e6)), share = (tac(1.5) * m) / total, cap = (tac(0.5) * m) / 1_000_000n;
        assert.equal(pay(d, r.address), share < cap ? share : cap, `day ${d} ${r.address}`);
      }
    }
    assert.equal(ledger.cursor().time, T(D0 + 20));
  } finally { w.done(); without.done(); }
});

test('a day is paid only on rows read through the day: the ledger\'s cursor, and its cap changes when it records them', async () => {
  const a = dep(3, { payer: A, day: D0 - 2 });
  const events = { deposits: [a], blocks: [boot(), land([a], { day: D0 - 2 })] };
  // the ledger has read to the middle of D0-1 only: D0's rows would miss what happened since
  assert.match(starfishReady(ledgerOf(events, { time: T(D0 - 1, 12) }), D0), /not read the chain up to the day/);
  assert.equal(starfishReady(ledgerOf(events, { time: T(D0) }), D0), null, 'read to the day\'s first second: its rows are whole');
  assert.equal(starfishReady(ledgerOf(events, { time: T(D0 + 1) }), D0), null);
  assert.match(starfishReady(ledgerOf(events, { time: 0 }), D0), /not read the chain/, 'a ledger that has read nothing');
  // a ledger that records cap changes and has read none: its rows would lack the cap rounds
  const caps = { block: 5, logIndex: 0, time: T(SFDAY), caps: [String(eth(1200)), null, null, null], priceWei: [String(WAD), '0', '0', '0'] };
  assert.match(starfishReady(ledgerOf({ ...events, caps: [] }), D0), /cap changes/);
  assert.equal(starfishReady(ledgerOf({ ...events, caps: [caps] }), D0), null);
  assert.equal(starfishReady(ledgerOf(events), D0), null, 'a ledger without them (before the rounds) is not held for them');
  const w = world({ ledger: ledgerOf({ ...events, caps: [] }) });
  try { await w.s.cycle(); assert.deepEqual(w.credits(), []); assert.ok(w.said.some((x) => /cap changes/.test(x))); } finally { w.done(); }
});

test('the bucket hands dayRows exactly what the ledger\'s events() returns, the ledger\'s own params and exclusions, and the day', () => {
  const seen = [];
  const events = { deposits: [{ k: 1 }], blocks: [{ k: 2 }], caps: [{ k: 3 }], somethingNew: { k: 4 } };
  const excluded = new Set([A]), params = { ...p };
  const rows = starfishDayRows({ events: () => events, params, excluded }, D0 + 3, (args) => { seen.push(args); return [{ address: B, points: 1, ethWei: '0' }]; });
  assert.deepEqual(seen, [{ deposits: [{ k: 1 }], blocks: [{ k: 2 }], caps: [{ k: 3 }], somethingNew: { k: 4 }, params, excluded, day: D0 + 3 }]);
  assert.equal(seen[0].params, params); assert.equal(seen[0].excluded, excluded);
  assert.deepEqual(rows, [{ address: B, points: 1, ethWei: '0' }]);
  // and the cap changes change the rows (so leaving them out would pay differently): rounds from D0-1, a cap of 1,200 ETH with 1,000 in the pool
  const q = P.parseParams(JSON.stringify({ startDay: SFDAY, bonusScale: 4, bonusHalfEth: 50, rounds: { day: D0 - 1, ladder: [2, 1.75, 1.6, 1.5] } }));
  const a = dep(3, { payer: A, day: D0 - 1 });
  const ev = { deposits: [a], blocks: [boot(), land([a], { day: D0 - 1 })] };
  const caps = [{ block: 1, logIndex: 0, time: T(SFDAY), caps: [String(eth(1200)), null, null, null], priceWei: [String(WAD), '0', '0', '0'] }];
  const with_ = starfishDayRows({ events: () => ({ ...ev, caps }), params: q, excluded: new Set() }, D0 + 1);
  const without = starfishDayRows({ events: () => ev, params: q, excluded: new Set() }, D0 + 1);
  assert.deepEqual(with_, P.dayRows({ ...ev, caps, params: q, excluded: new Set(), day: D0 + 1 }));
  assert.notDeepEqual(with_, without, 'the rows differ without the cap changes');
});

// ── the real Starfish service, on a fake chain ──

const w32 = (v) => BigInt(v).toString(16).padStart(64, '0');
const topic = (a) => '0x' + '0'.repeat(24) + a.slice(2);
const depTopic = keccak256(toBytes('Deposited(bytes32,uint256,uint256,bytes32,address,address)'));
const pubTopic = keccak256(toBytes('Published(uint256,bytes,(bytes,bytes,bytes32[],bytes32[],bytes,bytes,address[],bytes,bytes))'));
const capsTopic = keccak256(toBytes('CapsSet(bytes32,uint256)'));
const U64 = (1n << 64n) - 1n;
// 144 blocks a day, from block 1000 at the start of the ledger's first day; deposits by A and by an excluded B land two days before D0, one by C on D0.
function fakeChain() {
  const blk = (day, off = 0) => 1000 + (day - SFDAY) * 144 + off, time = (n) => T(SFDAY) + (n - 1000) * 600;
  const mk = (from, x, day, i) => ({ from, x, day, hash: '0x' + w32(i + 1), d: { asset: 1, shares: String(eth(x)), amount: String(eth(x)), body: '0x' + w32(900 + i), refund: from } });
  const made = [mk(A, 3, D0 - 2, 0), mk(B, 5, D0 - 2, 1), mk(C, 1, D0, 2)];
  const logs = made.map((m, i) => ({
    address: p.chain, blockNumber: '0x' + blk(m.day, 1).toString(16), logIndex: '0x' + i.toString(16), transactionHash: m.hash,
    topics: [depTopic, '0x' + w32(1), topic(m.from)], data: '0x' + w32(m.d.shares) + w32(m.d.amount) + m.d.body.slice(2) + w32(BigInt(m.d.refund)),
  }));
  const publish = (ms, day) => {
    const words = Array.from({ length: 18 }, () => w32(0));
    words[13] = w32((eth(1000) << 192n) | (eth(1000) << 128n));
    const lists = { leaves: '0x', memos: '0x', nullifiers: [], anchors: [], deposits: '0x' + ms.map((m) => w32(1) + w32(m.d.shares) + m.d.body.slice(2) + w32(m.d.amount)).join(''), exits: '0x', refunds: ms.map((m) => m.d.refund), migrations: '0x', migrationTotals: '0x' };
    return {
      address: p.chain, blockNumber: '0x' + blk(day, 2).toString(16), logIndex: '0x0', topics: [pubTopic, '0x' + w32(1)],
      data: encodeAbiParameters([{ type: 'bytes' }, { type: 'tuple', components: [
        { name: 'leaves', type: 'bytes' }, { name: 'memos', type: 'bytes' }, { name: 'nullifiers', type: 'bytes32[]' }, { name: 'anchors', type: 'bytes32[]' }, { name: 'deposits', type: 'bytes' },
        { name: 'exits', type: 'bytes' }, { name: 'refunds', type: 'address[]' }, { name: 'migrations', type: 'bytes' }, { name: 'migrationTotals', type: 'bytes' },
      ] }], ['0x' + words.join(''), lists]),
    };
  };
  logs.push(publish(made.slice(0, 2), D0 - 2), publish(made.slice(2), D0));
  // the chain sets its first caps when it is made: 1,200 ETH of room, nothing else capped
  logs.push({ address: p.chain, blockNumber: '0x' + blk(SFDAY, 0).toString(16), logIndex: '0x0', topics: [capsTopic], data: '0x' + w32((eth(1200) << 192n) | (U64 << 128n) | (U64 << 64n) | U64) + w32(0) });
  return {
    getBlockNumber: async () => BigInt(blk(D0 + 6) + 64),
    getBlock: async ({ blockNumber }) => ({ timestamp: BigInt(time(Number(blockNumber))) }),
    getTransaction: async ({ hash }) => ({ from: made.find((m) => m.hash === hash).from, to: p.chain }),
    request: async ({ params: [q] }) => {
      const wanted = [].concat(q.topics?.[0] ?? []);
      return logs.filter((l) => Number(l.blockNumber) >= Number(q.fromBlock) && Number(l.blockNumber) <= Number(q.toBlock) && (!wanted.length || wanted.includes(l.topics[0])));
    },
  };
}

test('over the real Starfish service: its params and exclusions, the rows it makes the points it shows from, and a season of days paid from them', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sfbucket-svc-'));
  try {
    const q = P.parseParams(JSON.stringify({ startDay: SFDAY, bonusScale: 0, minEth: 0.01, startBlock: 1000, exitStartBlock: 1000, rounds: { day: SFDAY, ladder: [1, 1] } }));
    const excluded = new Set([B]);
    const svc = createStarfish({ db: new Database(join(dir, 'points-starfish.db')), client: fakeChain(), params: q, excluded, chunk: 500, nowSec: () => T(D0 + 7) });
    assert.equal(svc.params, q, 'the service gives out the params it scores with');
    assert.equal(svc.excluded, excluded, 'and its exclusions');
    assert.match(starfishReady(svc, D0), /not read the chain/, 'before its first scan');
    await svc.cycle();
    assert.equal(svc.events().caps.length, 1, 'it recorded the chain\'s first caps');
    assert.equal(starfishReady(svc, D0), null);
    assert.match(starfishReady(svc, D0 + 7), /not read the chain/, 'a day after what it has read');
    // the rows are what dayRows says of what the service recorded, and they add up to the points the service shows
    const sum = new Map();
    for (let day = SFDAY; day <= D0 + 6; day++) {
      const rows = starfishDayRows(svc, day);
      assert.deepEqual(rows, P.dayRows({ ...svc.events(), params: q, excluded, day }));
      for (const r of rows) sum.set(r.address, (sum.get(r.address) ?? 0) + r.points);
    }
    const shown = svc.refresh().accounts;
    assert.equal(shown.length, 2, 'A and C: the excluded B earns nothing');
    for (const acc of shown) assert.ok(Math.abs(acc.points - sum.get(acc.address)) < 0.011, `${acc.address}: the bucket's rows add up to the ledger's ${acc.points} points (${sum.get(acc.address)})`);
    assert.ok(!sum.has(B));
    // the bucket over that service: each day from D0 (by hand: A 100 points a day from D0-1, C 33.333333 from D0+1)
    const w = world({ cfg: { schedule: parseLpSchedule(`${D0}:daily=1.5,cap=0.5`) }, ledger: svc });
    try {
      w.clock.t = T(D0 + 6, 1);
      await w.s.cycle();
      assert.deepEqual(w.credits().filter((c) => c.id.includes(`:${D0}:`)), [{ id: sfDayId(D0, A), address: A, wei: tac(1.5) }]);
      assert.deepEqual(w.credits().filter((c) => c.id.includes(`:${D0 + 1}:`)).map((c) => c.address), [A, C]);
      assert.equal(w.s.view().lastPaidDay, D0 + 5);
      assert.ok(w.credits().every((c) => c.address !== B));
    } finally { w.done(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
