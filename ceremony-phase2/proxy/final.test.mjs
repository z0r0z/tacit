// The proxy after the ceremony (COORDINATOR_URL=final): every answer from the committed record, no coordinator.
//   node --test ceremony-phase2/proxy/final.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { praxisVerdict } from '../../worker-relay/src/lib/praxis-health.js';

const T = JSON.parse(readFileSync(new URL('../final/transcript.json', import.meta.url), 'utf8'));

test('the closed record is served with no coordinator', async (t) => {
  const port = 20000 + Math.floor(Math.random() * 20000);
  const p = spawn(process.execPath, [new URL('./server.mjs', import.meta.url).pathname], { env: { PATH: process.env.PATH, COORDINATOR_URL: 'final', PORT: String(port) }, stdio: ['ignore', 'pipe', 'inherit'] });
  t.after(() => p.kill());
  await new Promise((resolve, reject) => { p.stdout.once('data', resolve); p.once('exit', (c) => reject(new Error(`exit ${c}`))); });
  const get = async (path, init) => { const r = await fetch(`http://127.0.0.1:${port}${path}`, init); return { status: r.status, body: await r.json() }; };

  const head = (await get('/api/head')).body, tr = (await get('/api/transcript')).body;
  assert.equal(head.closed, true);
  assert.equal(head.index, T.head_index);
  assert.equal(head.sha256, T.head_sha256);
  assert.deepEqual(tr, T);
  assert.deepEqual(praxisVerdict(head, tr).alerts, [], 'the monitor raises nothing for a closed ceremony');
  const files = (await get('/api/mirror')).body.files;
  assert.equal(Object.keys(files).length, T.head_index - T.base_index + 1);
  assert.ok(files[String(T.head_index)].cid && files[String(T.head_index)].sha256 === T.head_sha256);
  const c = (await get('/api/coordinator')).body;
  assert.equal(c.open, false);
  assert.equal(c.browser, false);

  const day = Math.floor(Date.parse(T.receipts.at(-1).at) / 86_400_000);
  const tally = (await get(`/api/credits?day=${day}`)).body;
  assert.equal(tally.miners.length, 37, 'the last day credits the same 37 addresses it was paid for');
  assert.equal((await get('/api/c/join', { method: 'POST', body: '{}', headers: { 'content-type': 'application/json' } })).status, 410);
});
