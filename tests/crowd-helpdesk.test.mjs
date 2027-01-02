import { createHash } from 'node:crypto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { helpdeskCredits } from '../tools/crowd-helpdesk.mjs';

const now = 21000, miner = '0x' + 'ab'.repeat(20);
const row = (day, points) => ({ day, over: day < now, miners: points ? [{ miner, points }] : [] });
const ok = value => ({ ok: true, json: async () => value });
const fail = status => ({ ok: false, status });
function replay(respond, dir = '') {
  const calls = [], delays = [];
  const request = async (url, { signal }) => {
    assert.ok(signal instanceof AbortSignal);
    const day = Number(new URL(url).searchParams.get('day'));
    calls.push(day);
    return respond(day, calls.length);
  };
  const run = () => helpdeskCredits(now, { dir, request, wait: async ms => delays.push(ms), random: () => 0.5 });
  return { calls, delays, run };
}
function cache(t) {
  const dir = mkdtempSync(join(tmpdir(), 'crowd-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('transient failures retry the same day with bounded jitter, then count once', async () => {
  const r = replay((d, i) => {
    if (i === 1) throw Error('timeout');
    if (i <= 4) return fail([0, 0, 502, 429, 503][i]);
    return ok(row(d, d === now ? 3 : 0));
  });
  assert.deepEqual(await r.run(), new Map([[miner, 3]]));
  assert.deepEqual(r.delays, [2500, 4500, 8500, 16500, 200]);
  assert.deepEqual(r.calls.slice(0, 5), Array(5).fill(now));
  assert.equal(r.calls.length, 17);
});
test('Cloudflare 520–524 recover on retry and stop after five failures', async () => {
  for (const code of [520, 521, 522, 523, 524]) {
    const r = replay((d, i) => i === 1 ? fail(code) : ok(row(d, d === now ? 7 : 0)));
    assert.deepEqual(await r.run(), new Map([[miner, 7]]));
    assert.deepEqual(r.calls.slice(0, 2), [now, now]);
    const outage = replay(() => fail(code));
    await assert.rejects(outage.run, new RegExp('day=21000.*5 attempt.*HTTP ' + code));
    assert.equal(outage.calls.length, 5);
  }
});
test('helpdesk 400 is not a retention boundary, permanent errors stop immediately', async () => {
  for (const code of [400, 401, 403, 404]) {
    const r = replay(() => fail(code));
    await assert.rejects(r.run, new RegExp('day=21000.*HTTP ' + code));
    assert.equal(r.calls.length, 1);
  }
});
test('an interruption cannot publish partial totals and a rerun reuses only finished days', async t => {
  const dir = cache(t);
  const good = d => ok(row(d, d >= now - 3 ? 3 : 0));
  const first = replay(d => d === now - 2 ? fail(502) : good(d), dir);
  await assert.rejects(first.run, /day=20998.*5 attempt.*502/);
  assert.deepEqual(readdirSync(dir), ['20999.json']);
  const again = replay(d => d === now ? ok(row(d, 9)) : good(d), dir);
  assert.deepEqual(await again.run(), new Map([[miner, 18]]));
  assert.deepEqual(again.calls.slice(0, 3), [now, now - 2, now - 3]);
  assert.equal(readdirSync(dir).length, 3);
});
test('bad responses do not count as quiet days or enter the cache', async t => {
  const dir = cache(t);
  for (const bad of [null, {}, row(now - 2), { ...row(now - 1), over: 'true' },
    ...[[null], [{ miner: 'bad', points: 1 }], [{ miner, points: -1 }], [{ miner, points: '3' }],
      [{ miner, points: 1 }, { miner, points: 2 }]].map(miners => ({ ...row(now - 1), miners }))]) {
    const r = replay(d => ok(d === now ? row(d) : bad), dir);
    await assert.rejects(r.run, /invalid credits/);
  }
  assert.deepEqual(readdirSync(dir), []);
});
test('open days and empty days are never cached, active days reset the quiet window', async t => {
  const dir = cache(t);
  const r = replay(d => ok(d === now - 11 ? { ...row(d, 5), over: false } : row(d)), dir);
  assert.deepEqual(await r.run(), new Map([[miner, 5]]));
  assert.equal(r.calls.length, 24);
  assert.deepEqual(readdirSync(dir), []);
});
test('an unusable cache cannot suppress a live failure', async t => {
  const dir = cache(t), file = join(dir, '20999.json');
  await replay(d => ok(row(d, d === now - 1 ? 1 : 0)), dir).run();
  const hit = JSON.parse(readFileSync(file));
  // Recompute the checksum for each invalid field so a digest mismatch cannot hide a missing guard.
  const changed = fields => {
    const c = { ...hit, ...fields };
    c.digest = createHash('sha256').update(JSON.stringify([hit.source, c.saved, c.row])).digest('hex');
    return JSON.stringify(c);
  };
  for (const entry of [
    '{', JSON.stringify({ ...hit, row: row(now - 1, 99) }), // plausible points with the old digest
    changed({ source: 'other' }), changed({ saved: now + 1 }), changed({ saved: now - 1 }),
    changed({ saved: now - 0.5 }), changed({ row: row(now - 2, 1) }), changed({ row: row(now - 1) }),
    changed({ row: { ...hit.row, over: false } }), changed({ row: row(now - 1, -1) }),
  ]) {
    writeFileSync(file, entry);
    // Only yesterday is unavailable. A bad hit must never pass by failing on a later day.
    const r = replay(d => d === now - 1 ? fail(502) : ok(row(d)), dir);
    await assert.rejects(r.run, /day=20999.*HTTP 502/);
    assert.deepEqual(r.calls, [now, ...Array(5).fill(now - 1)]);
  }
});
test('expired records are refreshed and cache I/O failure only costs a read', async t => {
  const dir = cache(t);
  const data = d => ok(row(d, d % 10 === 0 && d >= now - 40 ? 1 : 0));
  await helpdeskCredits(now - 31, { dir, wait: async () => {}, request: async url => {
    const d = Number(new URL(url).searchParams.get('day'));
    return ok(row(d, d === now - 40 ? 9 : 0));
  } });
  const file = join(dir, '20960.json');
  assert.equal(JSON.parse(readFileSync(file)).saved, now - 31);
  const r = replay(data, dir);
  assert.deepEqual(await r.run(), new Map([[miner, 5]]));
  assert.ok(r.calls.includes(now - 40));
  assert.deepEqual(await replay(data, file).run(), new Map([[miner, 5]]));
});

test('three historical 502 interruptions resume without changing totals', async t => {
  const dir = cache(t);
  const data = d => ok(row(d, d >= 20750 ? 1 : 0));
  const baseline = replay(data);
  const expected = await baseline.run();
  for (const day of [20817, 20762, 20754]) {
    const run = replay(d => d === day ? fail(502) : data(d), dir);
    await assert.rejects(run.run, new RegExp('day=' + day + '.*502'));
    assert.equal(run.calls.filter(d => d === day).length, 5);
  }
  const resumed = replay(data, dir);
  assert.deepEqual(await resumed.run(), expected);
  assert.equal(resumed.calls.length, 18); // today, five missing days, twelve quiet
  assert.equal(baseline.calls.length, 263);
});
