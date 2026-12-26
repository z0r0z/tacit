// The BLS ceremonies' windows after the ceremonies (COORDINATOR_URL=final, CEREMONY=phase1|pool|wrap): head, transcript and the
// credits feed from the committed record in ../final/<CEREMONY>/, no coordinator.
//   node --test ceremony-phase2/proxy/final-bls.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';

// what each window credited per day and per contribution, as read from the record's signed receipts:
// day -> addresses, and the points a credit carries (CEREMONY_POINTS on the window)
const WINDOWS = {
  phase1: { points: 100, days: { 20800: 5, 20801: 7, 20802: 3, 20803: 0 } },
  pool: { points: 30, days: { 20802: 24, 20803: 81 } },
  wrap: { points: 60, days: { 20802: 0, 20803: 30 } },
};

for (const [ceremony, w] of Object.entries(WINDOWS)) {
  test(`${ceremony}: the closed record is served with no coordinator`, async (t) => {
    const T = JSON.parse(readFileSync(new URL(`../final/${ceremony}/transcript.json`, import.meta.url), 'utf8'));
    const port = 20000 + Math.floor(Math.random() * 20000);
    const p = spawn(process.execPath, [new URL('./server.mjs', import.meta.url).pathname], { env: { PATH: process.env.PATH, COORDINATOR_URL: 'final', CEREMONY: ceremony, CEREMONY_POINTS: String(w.points), PORT: String(port) }, stdio: ['ignore', 'pipe', 'inherit'] });
    t.after(() => p.kill());
    await new Promise((resolve, reject) => { p.stdout.once('data', resolve); p.once('exit', (c) => reject(new Error(`exit ${c}`))); });
    const get = async (path, init) => { const r = await fetch(`http://127.0.0.1:${port}${path}`, init); return { status: r.status, body: await r.json() }; };

    const head = (await get('/api/head')).body;
    assert.equal(head.closed, true);
    assert.equal(head.index, T.head_index);
    assert.equal(head.sha256, T.head_sha256);
    assert.deepEqual((await get('/api/transcript')).body, T);
    const c = (await get('/api/coordinator')).body;
    assert.equal(c.open, false);
    assert.equal(c.key, T.coordinator_pubkey);
    assert.equal((await get('/api/mirror')).status, 404, 'no mirror is listed for a BLS ceremony');

    for (const [day, n] of Object.entries(w.days)) {
      const r = await get(`/api/credits?day=${day}`);
      assert.equal(r.status, 200);
      assert.equal(r.body.day, Number(day));
      assert.equal(r.body.over, true);
      assert.equal(r.body.miners.length, n, `day ${day} credits ${n} addresses`);
      for (const m of r.body.miners) assert.equal(m.points, w.points);
    }
    assert.equal((await get('/api/c/join', { method: 'POST', body: '{}', headers: { 'content-type': 'application/json' } })).status, 410);
  });
}
