// The claim hold (server/claim-hold.mjs) against the real service: server/index.mjs with memory storage, the real claim route, board and rate limiter. A claim
// with nothing to race is held to its deadline; a job posted while a claim is held goes back to that claim; a claim held at SIGTERM is answered and the process
// ends. Not part of the automatic tests (it starts the server and takes about half a minute):   node tests/prover-board-claim-hold-http.mjs
import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';

const PORT = 19500 + Math.floor(Math.random() * 400), TOKEN = 'box-token-box-token-1234';
const env = { ...process.env, PORT: String(PORT), CRON_DISABLED: '1', TRUST_PROXY: '1', CONFIDENTIAL_BOX_TOKEN: TOKEN, CACHE_MAX_MB: '16', SHED_LAG_MS: '100000', CLAIM_HOLD_MS: '14000', CLAIM_HOLD_WARM_MS: '0' };
delete env.DATABASE_URL; delete env.RENDER; delete env.CLAIM_HOLD_ASK_MS;   // the default pace, which the route's limiter has to allow
const child = spawn('node', ['server/index.mjs'], { cwd: new URL('..', import.meta.url).pathname, env, stdio: ['ignore', 'pipe', 'pipe'] });
let out = '';
child.stdout.on('data', (d) => { out += d; }); child.stderr.on('data', (d) => { out += d; });
const ended = new Promise((r) => child.once('exit', (code) => r(code)));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const addr = (i) => '0x' + i.toString(16).padStart(40, '0');
const call = async (path, body, auth, ip) => {
  const r = await fetch(`http://127.0.0.1:${PORT}${path}`, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', 'user-agent': 'tacit-fleet/1', ...(auth ? { Authorization: `Bearer ${TOKEN}` } : {}), ...(ip ? { 'True-Client-IP': ip } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
  return { status: r.status, body: await r.json().catch(() => null) };
};
const timed = async (i) => { const t = Date.now(); const r = await call('/prover/community/claim', { miner: addr(i) }, false, `10.0.0.${i}`); return { ...r, ms: Date.now() - t }; };
const holds = async () => (await call('/healthz')).body.holds;
try {
  let up = false;
  for (let i = 0; i < 80 && !up && child.exitCode === null; i++) { await sleep(250); up = /listening on/.test(out); }
  assert.ok(up, `the server did not start:\n${out.slice(-1200)}`);
  await sleep(300);
  assert.equal((await holds()).holding, true);

  const idle = await timed(1);
  assert.equal(idle.status, 200, JSON.stringify(idle)); assert.deepEqual(idle.body, {}); assert.ok(idle.ms >= 7500 && idle.ms < 15000, `held for two or three asks, took ${idle.ms}`);

  const waiting = timed(2);
  await sleep(1000);
  const posted = await call('/prover/jobs', { class: 'public', stdin: Buffer.from('a new wrap').toString('base64'), cycleLimit: 1e6, gasLimit: 1e8, deadline: Math.floor(Date.now() / 1000) + 3600, label: 'a new wrap' }, true);
  assert.equal(posted.status, 200, JSON.stringify(posted));
  const got = await waiting;
  assert.equal(got.status, 200); assert.equal(got.body?.job?.jobId, posted.body.jobId, JSON.stringify(got.body)); assert.equal(got.body.job.race, true);
  assert.ok(got.ms < 5500, `the job came at the next ask, took ${got.ms}`);
  const state = await holds();
  assert.deepEqual([state.held, state.idle, state.served, state.skipped], [2, 1, 1, 0], JSON.stringify(state));

  assert.equal((await call('/prover/jobs/cancel', { jobId: posted.body.jobId }, true)).status, 200);
  const last = timed(3);
  await sleep(1500); const t = Date.now(); child.kill('SIGTERM');
  const end = await last; const code = await Promise.race([ended, sleep(15000).then(() => 'still running')]);
  assert.equal(end.status, 200); assert.deepEqual(end.body, {}); assert.ok(end.ms < 8500, `answered at shutdown, within the release spread, took ${end.ms}`);
  assert.equal(code, 0, `the process ended: ${code}\n${out.slice(-800)}`);
  console.log(`ok - idle claim held ${idle.ms} ms; a job posted 1000 ms into a hold went back after ${got.ms} ms; at SIGTERM the held claim answered and the process ended in ${Date.now() - t} ms`);
} finally {
  child.kill('SIGKILL');
}
