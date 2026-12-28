// An idle poll of the prover fleet held open by the API and asked again on the machine's behalf (server/claim-hold.mjs, wired in server/harness.mjs): off by
// default; the worker sees the same request at the fleet's pace; a job goes back at once; the deadline, a client that leaves, a shutdown, a newer process and
// storage that cannot be read each end a hold; a held request takes no place among the polls in flight; a request carried by the private route is never held.
//   node tests/server-claim-hold.test.mjs
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import net from 'node:net';
import { makeClaimHold, isIdle, markIn } from '../server/claim-hold.mjs';
import { createMemDriver } from '../server/driver-mem.mjs';
import { createCacheStorage } from '../server/cache-mem.mjs';

let ran = 0, passed = 0;
async function test(name, fn) { ran++; try { await fn(); passed++; console.log(`  ok - ${name}`); } catch (e) { console.log(`  FAIL - ${name}\n${e.stack}`); process.exitCode = 1; } }

const enc = (s) => new TextEncoder().encode(s);
const IDLE = () => ({ status: 200, headers: [['content-type', 'application/json']], body: enc('{}') });
const JOB = () => ({ status: 200, headers: [['content-type', 'application/json']], body: enc('{"job":{"jobId":"j1"}}') });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (cond, ms = 5000) => { const end = Date.now() + ms; while (!cond()) { if (Date.now() > end) throw new Error('waited too long'); await sleep(10); } };

// a clock a test moves by hand: timers fire in order as time is advanced
function handClock() {
  let t = 1_000_000, seq = 0; const q = new Map();
  const settle = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };
  return {
    now: () => t,
    timers: { set: (fn, ms) => { const id = ++seq; q.set(id, { at: t + ms, fn }); return id; }, clear: (id) => { q.delete(id); } },
    pending: () => q.size,
    async advance(ms) {
      const end = t + ms;
      for (;;) {
        await settle();
        const next = [...q.entries()].filter(([, v]) => v.at <= end).sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0];
        if (!next) break;
        q.delete(next[0]); t = next[1].at; next[1].fn();
      }
      t = end; await settle();
    },
  };
}
const res = () => Object.assign(new EventEmitter(), { destroyed: false });
const ON = { CLAIM_HOLD_MS: '20000', CLAIM_HOLD_WARM_MS: '0' };

await test('the answer that is held is exactly 200 with an empty object, and nothing else', () => {
  assert.equal(isIdle(IDLE()), true);
  for (const a of [JOB(), { status: 429, headers: [], body: enc('{}') }, { status: 200, headers: [], body: enc('{ }') }, { status: 200, headers: [], body: enc('[]') }, { status: 200, headers: [], body: enc('') }, { status: 503, headers: [], body: enc('{"error":"busy"}') }, null]) assert.equal(isIdle(a), false);
});

await test('off by default: no request is taken and an idle answer goes straight back', async () => {
  for (const env of [{}, { CLAIM_HOLD_MS: '0' }, { CLAIM_HOLD_MS: '' }, { CLAIM_HOLD_MS: 'x' }]) {
    const h = makeClaimHold({ env });
    assert.equal(h.on, false); assert.equal(h.takes('POST', '/prover/community/claim'), false);
    let asked = 0; const first = IDLE();
    assert.equal(await h.hold(res(), first, async () => { asked++; return IDLE(); }), first); assert.equal(asked, 0);
  }
});

await test('only the fleet\'s claim is taken: not its other polls, not a token worker\'s claim, not a GET', () => {
  const h = makeClaimHold({ env: ON });
  assert.equal(h.takes('POST', '/prover/community/claim', 'tacit-fleet/1'), true); assert.equal(h.takes('POST', '/prover/community/claim?x=1', 'ureq/2.12.1'), true);
  for (const agent of ['', undefined, 'curl/8.4.0', 'node', 'python-requests/2.31', 'my-tacit-fleet/1']) assert.equal(h.takes('POST', '/prover/community/claim', agent), false, `not held: ${agent}`);
  assert.equal(makeClaimHold({ env: { ...ON, CLAIM_HOLD_AGENTS: 'mine/' } }).takes('POST', '/prover/community/claim', 'mine/2'), true);
  for (const [m, u] of [['GET', '/prover/community/claim'], ['OPTIONS', '/prover/community/claim'], ['POST', '/prover/claim'], ['POST', '/prover/community/beat'], ['POST', '/prover/community/result'], ['POST', '/prover/pool/lease'], ['POST', '/prover/community/claim/x']]) assert.equal(h.takes(m, u, 'tacit-fleet/1'), false, `${m} ${u}`);
});

await test('held to the deadline: the worker is asked every four seconds, the last ask is at the deadline, and the machine gets the last empty answer', async () => {
  const c = handClock(), h = makeClaimHold({ env: ON, now: c.now, timers: c.timers, random: () => 0 });
  const at = []; let done = null;
  const p = h.hold(res(), IDLE(), async () => { at.push(c.now() - 1_000_000); return IDLE(); }).then((a) => { done = a; });
  await c.advance(19_999); assert.deepEqual(at, [4000, 8000, 12000, 16000]); assert.equal(done, null); assert.equal(h.state().open, 1);
  await c.advance(1); await p;
  assert.deepEqual(at, [4000, 8000, 12000, 16000, 20000]); assert.equal(isIdle(done), true);
  assert.deepEqual([h.state().open, h.state().held, h.state().idle, h.state().asks, c.pending()], [0, 1, 1, 5, 0]);
});

await test('a hold that is not a whole number of asks ends on time with one last ask', async () => {
  const c = handClock(), h = makeClaimHold({ env: { ...ON, CLAIM_HOLD_MS: '10000' }, now: c.now, timers: c.timers, random: () => 0 });
  const at = []; const p = h.hold(res(), IDLE(), async () => { at.push(c.now() - 1_000_000); return IDLE(); });
  await c.advance(8000); assert.equal(isIdle(await p), true); assert.deepEqual(at, [4000, 8000]);   // a hold is a whole number of asks: none sooner than the pace
});

await test('a job goes back at the ask that finds it, and nothing more is asked', async () => {
  const c = handClock(), h = makeClaimHold({ env: ON, now: c.now, timers: c.timers, random: () => 0 });
  let n = 0, done = null; const job = JOB();
  const p = h.hold(res(), IDLE(), async () => (++n === 3 ? job : IDLE())).then((a) => { done = a; });
  await c.advance(11_999); assert.equal(done, null);
  await c.advance(1); await p; assert.equal(done, job); assert.equal(n, 3);
  await c.advance(60_000); assert.equal(n, 3); assert.deepEqual([h.state().served, h.state().open, c.pending()], [1, 0, 0]);
});

await test('a refusal or an error ends the hold as a job does: the machine is told at once, as it would have been', async () => {
  for (const status of [429, 500, 503, 400]) {
    const c = handClock(), h = makeClaimHold({ env: ON, now: c.now, timers: c.timers, random: () => 0 });
    const bad = { status, headers: [], body: enc('{"error":"x"}') };
    const p = h.hold(res(), IDLE(), async () => bad); await c.advance(4000); assert.equal(await p, bad);
  }
});

await test('an answer that is not empty is never held: a job, a 429, a 500 go straight back', async () => {
  const h = makeClaimHold({ env: ON });
  for (const first of [JOB(), { status: 429, headers: [], body: enc('{"error":"slow down"}') }, { status: 500, headers: [], body: enc('{}') }]) {
    let asked = 0; assert.equal(await h.hold(res(), first, async () => { asked++; return IDLE(); }), first); assert.equal(asked, 0);
  }
  assert.equal(h.state().held, 0);
});

await test('a client that goes away is asked for no more, and nothing is written for it', async () => {
  const c = handClock(), h = makeClaimHold({ env: ON, now: c.now, timers: c.timers, random: () => 0 });
  let n = 0; const r = res(); let done = 'pending';
  const p = h.hold(r, IDLE(), async () => { n++; return IDLE(); }).then((a) => { done = a; });
  await c.advance(9000); assert.equal(n, 2);
  r.destroyed = true; r.emit('close'); await p;
  assert.equal(done, null); await c.advance(60_000); assert.equal(n, 2);
  assert.deepEqual([h.state().gone, h.state().open, c.pending(), r.listenerCount('close')], [1, 0, 0, 0]);
});

await test('a job found for a client that left during the ask is not sent, and is counted', async () => {
  const c = handClock(), h = makeClaimHold({ env: ON, now: c.now, timers: c.timers, random: () => 0 });
  const r = res();
  const p = h.hold(r, IDLE(), async () => { r.destroyed = true; return JOB(); });
  await c.advance(4000); assert.equal(await p, null); assert.deepEqual([h.state().lost, h.state().served], [1, 0]);
});

await test('an ask that is not made (the service is behind) leaves the hold open, and the next one is made', async () => {
  const c = handClock(), h = makeClaimHold({ env: ON, now: c.now, timers: c.timers, random: () => 0 });
  let n = 0; const job = JOB();
  const p = h.hold(res(), IDLE(), async () => { n++; return n < 3 ? null : job; });
  await c.advance(12_000); assert.equal(await p, job); assert.deepEqual([h.state().skipped, h.state().asks], [2, 1]);
});

await test('shutdown: every held poll is answered at once with its empty answer, and nothing is held after', async () => {
  const c = handClock(), h = makeClaimHold({ env: ON, now: c.now, timers: c.timers, random: () => 0 });
  let n = 0; const out = [];
  for (let i = 0; i < 5; i++) h.hold(res(), IDLE(), async () => { n++; return IDLE(); }).then((a) => out.push(a));
  await c.advance(5000); assert.equal(n, 5); assert.equal(h.state().open, 5);
  h.release(); await c.advance(0);
  assert.equal(out.length, 5); assert.ok(out.every(isIdle)); assert.equal(n, 5); assert.equal(h.state().open, 0);
  const first = IDLE(); assert.equal(await h.hold(res(), first, async () => { n++; return IDLE(); }), first); assert.equal(n, 5);
});

await test('room: past CLAIM_HOLD_MAX a poll is answered as it comes', async () => {
  const c = handClock(), h = makeClaimHold({ env: { ...ON, CLAIM_HOLD_MAX: '2' }, now: c.now, timers: c.timers, random: () => 0 });
  h.hold(res(), IDLE(), async () => IDLE()); h.hold(res(), IDLE(), async () => IDLE());
  const first = IDLE(); assert.equal(await h.hold(res(), first, async () => IDLE()), first); assert.deepEqual([h.state().open, h.state().full], [2, 1]);
  h.release();
});

await test('the hold is at most 30 s whatever is asked for (the fleet\'s client gives a request 60 s), and the pace at least a quarter second', () => {
  const s = makeClaimHold({ env: { CLAIM_HOLD_MS: '600000', CLAIM_HOLD_ASK_MS: '1' } }).state();
  assert.deepEqual([s.holdMs, s.askMs], [30_000, 250]);
});

await test('the pace and the number of asks of each hold vary by a random part, the pace only upwards', async () => {
  const c = handClock(), h = makeClaimHold({ env: ON, now: c.now, timers: c.timers, random: () => 1 });
  const at = [], begun = c.now(); let done = null;
  const p = h.hold(res(), IDLE(), async () => { at.push(Math.round(c.now() - begun)); return IDLE(); }).then((a) => { done = a; });
  await c.advance(13_199); assert.equal(done, null); await c.advance(2); await p;
  assert.deepEqual(at, [4400, 8800, 13200]);
});

await test('shutdown answers the held polls over a short spread, not all in one instant', async () => {
  let letting = false, k = 0;
  const c = handClock(), h = makeClaimHold({ env: ON, now: c.now, timers: c.timers, random: () => (letting ? [0.1, 0.3, 0.5, 0.7, 0.9][k++] : 0) });
  let answered = 0;
  for (let i = 0; i < 5; i++) h.hold(res(), IDLE(), async () => IDLE()).then(() => { answered++; });
  await c.advance(1000); letting = true; h.release(); letting = false;
  await c.advance(499); assert.equal(answered, 0); await c.advance(1); assert.equal(answered, 1);
  await c.advance(2000); assert.equal(answered, 3); await c.advance(2000); assert.equal(answered, 5);
  assert.equal(h.state().open, 0);
});

// --- only the newest process holds -------------------------------------------------------------
const shared = () => { const s = { v: null, fail: false }; return { s, mark: { read: async () => { if (s.fail) throw new Error('storage'); return s.v; }, write: async (x) => { if (s.fail) throw new Error('storage'); s.v = x; } } }; };
const FAST = { CLAIM_HOLD_MS: '20000', CLAIM_HOLD_ASK_MS: '250', CLAIM_HOLD_WATCH_MS: '20', CLAIM_HOLD_WARM_MS: '120' };

await test('a process holds nothing until it has read its own name back from storage and its warm time has passed', async () => {
  const { s, mark } = shared(), h = makeClaimHold({ env: FAST, mark });
  assert.equal(h.state().holding, false);
  await h.ready; assert.equal(s.v, h.name); assert.equal(h.state().holding, false, 'named, not yet warm');
  const first = IDLE(); assert.equal(await h.hold(res(), first, async () => IDLE()), first, 'not held while warming');
  await sleep(160); assert.equal(h.state().holding, true);
  h.release();
});

await test('when a newer process starts, the older one answers its held polls and holds no more; the newer one holds after its warm time', async () => {
  const { s, mark } = shared();
  const a = makeClaimHold({ env: FAST, mark }); await a.ready; await sleep(160);
  let asked = 0, out = 'pending';
  a.hold(res(), IDLE(), async () => { asked++; return IDLE(); }).then((x) => { out = x; });
  assert.equal(a.state().open, 1);
  const b = makeClaimHold({ env: FAST, mark }); await b.ready; assert.equal(s.v, b.name); assert.equal(b.state().holding, false, 'the newer one is still warming');
  await until(() => out !== 'pending');
  assert.equal(isIdle(out), true, 'the older process let its poll go at its next turn to ask'); const after = asked; await sleep(400); assert.equal(asked, after, 'and asks no more for it');
  assert.equal(a.state().holding, false); assert.equal(a.state().stopped, 'a newer process holds');
  const first = IDLE(); assert.equal(await a.hold(res(), first, async () => IDLE()), first, 'and holds nothing again');
  await sleep(120); assert.equal(b.state().holding, true); assert.equal(a.state().holding, false);
  assert.equal(s.v, b.name, 'the older process did not write its name back');
  a.release(); b.release();
});

await test('storage that cannot be read: held polls are let go and nothing is held until the name is read again', async () => {
  const { s, mark } = shared(), h = makeClaimHold({ env: FAST, mark }); await h.ready; await sleep(160);
  let out = 'pending'; h.hold(res(), IDLE(), async () => IDLE()).then((x) => { out = x; });
  s.fail = true; await until(() => out !== 'pending');
  assert.equal(isIdle(out), true); assert.equal(h.state().holding, false); assert.equal(h.state().stopped, undefined, 'not for good');
  s.fail = false; await sleep(80); assert.equal(h.state().holding, true);
  h.release();
});

await test('a name that has gone from storage is written again', async () => {
  const { s, mark } = shared(), h = makeClaimHold({ env: FAST, mark }); await h.ready;
  s.v = null; await sleep(80); assert.equal(s.v, h.name);
  h.release();
});

await test('the name is kept through the database driver, as bytes', async () => {
  const d = createMemDriver(), m = markIn(d);
  assert.equal(await m.read(), null); await m.write('abc'); assert.equal(await m.read(), 'abc');
  assert.ok(Buffer.isBuffer((await d.get('REGISTRY_KV', '__claim_hold__')).value));
});

// --- through the real server ------------------------------------------------------------------
globalThis.caches = createCacheStorage({ maxBytes: 4 * 1024 * 1024 });
const { buildEnv, createCtxFactory, createTacitServer } = await import('../server/harness.mjs');
await fetch('http://127.0.0.1:9/').catch(() => {});   // the first fetch of a process loads its client: not on a test's clock
async function serve(extra = {}, { sealed = null, driver = createMemDriver() } = {}) {
  // (the guard's own lag reading is taken out of these: a test process is late in ways a service is not)
  const env = { ...buildEnv(driver), CLAIM_HOLD_MS: '1000', CLAIM_HOLD_ASK_MS: '250', CLAIM_HOLD_WARM_MS: '0', CLAIM_HOLD_WATCH_MS: '100', SHED_LAG_MS: '100000', ...extra };
  const asks = []; const w = { give: () => null };
  const worker = { fetch: async (req) => {
    const body = await req.text();
    const ask = { path: new URL(req.url).pathname, body, ip: req.headers.get('CF-Connecting-IP'), ua: req.headers.get('user-agent'), type: req.headers.get('content-type'), at: Date.now(), again: req[Symbol.for('tacit.claim-held-again')] === true };
    asks.push(ask);
    const ans = w.give(ask, asks.length);
    if (ans instanceof Response) return ans;
    return new Response(JSON.stringify(ans ? { job: ans } : {}), { status: 200, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', 'access-control-allow-origin': '*' } });
  } };
  const server = createTacitServer({ workerModule: worker, env, driver, ctxFactory: createCtxFactory(), sealed });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  await server.claimHold.ready; await sleep(30);
  const base = `http://127.0.0.1:${server.address().port}`;
  const claim = (name = 'm1', init = {}) => fetch(`${base}/prover/community/claim`, { method: 'POST', headers: { 'content-type': 'application/json', 'user-agent': 'tacit-fleet/1', ...(init.headers || {}) }, body: JSON.stringify({ worker: name, programs: ['confidential'] }), signal: init.signal });
  const close = async () => { server.claimHold.release(); server.closeAllConnections?.(); await new Promise((r) => server.close(r)); };
  return { server, base, asks, w, claim, close };
}

await test('through the real server: an idle claim is held, the worker is asked at the pace with the same request each time, and the empty answer comes at the deadline', async () => {
  const s = await serve();
  const t = Date.now(), r = await s.claim('m1'), took = Date.now() - t;
  assert.equal(r.status, 200); assert.equal(await r.text(), '{}'); assert.equal(r.headers.get('cache-control'), 'no-store'); assert.equal(r.headers.get('access-control-allow-origin'), '*');
  // (a hold is a second less up to a quarter, asked every 250 ms and up to a tenth more: claim-hold.mjs hold. At the least that is two turns, half a second)
  assert.ok(took >= 450 && took < 6000, `held half a second to a second, took ${took}`);
  assert.ok(s.asks.length >= 3 && s.asks.length <= 6, `one ask and one every 250 ms: ${s.asks.length}`);
  assert.deepEqual([s.server.claimHold.state().held, s.server.claimHold.state().idle, s.server.claimHold.state().asks], [1, 1, s.asks.length - 1]);
  const one = s.asks[0];
  for (const a of s.asks) assert.deepEqual([a.path, a.body, a.ip, a.ua, a.type], [one.path, one.body, one.ip, one.ua, one.type]);
  assert.deepEqual(s.asks.map((a) => a.again), s.asks.map((_, i) => i > 0), 'the asks made again are marked, the machine\'s own is not');
  assert.equal(one.body, '{"worker":"m1","programs":["confidential"]}'); assert.ok(one.ip);
  const gaps = s.asks.slice(1).map((a, i) => a.at - s.asks[i].at); assert.ok(gaps.slice(0, -1).every((g) => g >= 200), `the pace: ${gaps}`);   // (the last ask is at the deadline, so it may come sooner)
  await s.close();
});

await test('through the real server and the real route: a held machine that asks again at once is never refused, its limiter charged for its own asks only', async () => {
  const { default: real, _pollBucketsClear } = await import('../worker/src/index.js');
  _pollBucketsClear();
  const driver = createMemDriver();
  const env = { ...buildEnv(driver), CLAIM_HOLD_MS: '1000', CLAIM_HOLD_ASK_MS: '250', CLAIM_HOLD_WARM_MS: '0', CLAIM_HOLD_WATCH_MS: '100', SHED_LAG_MS: '100000' };
  const server = createTacitServer({ workerModule: real, env, driver, ctxFactory: createCtxFactory(), sealed: null });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  await server.claimHold.ready; await sleep(30);
  const claim = () => fetch(`http://127.0.0.1:${server.address().port}/prover/community/claim`, { method: 'POST', headers: { 'content-type': 'application/json', 'user-agent': 'tacit-fleet/1' }, body: JSON.stringify({ miner: '0x' + '1'.repeat(40) }) });
  // no pause between a machine's asks: with the asks made again charged too, the allowance of twenty was gone after a few holds
  for (let i = 1; i <= 9; i++) { const r = await claim(), text = await r.text(); assert.deepEqual([i, r.status, text], [i, 200, '{}']); }
  assert.ok(server.claimHold.state().asks >= 18, `asked again ${server.claimHold.state().asks} times`);
  server.claimHold.release(); server.closeAllConnections?.(); await new Promise((r) => server.close(r));
});

await test('through the real server: a job that appears while a claim is held goes back at the next ask', async () => {
  const s = await serve();
  s.w.give = (ask, n) => (n === 3 ? { jobId: 'j7', label: 'x' } : null);
  const t = Date.now(), r = await s.claim('m2'), took = Date.now() - t;
  assert.deepEqual(await r.json(), { job: { jobId: 'j7', label: 'x' } }); assert.equal(s.asks.length, 3);
  assert.ok(took >= 450, `at the third ask, took ${took}`); assert.equal(s.server.claimHold.state().served, 1);
  await sleep(600); assert.equal(s.asks.length, 3, 'nothing asked after the job went back');
  await s.close();
});

await test('through the real server: a refusal while held is passed on with its status and headers', async () => {
  const s = await serve();
  s.w.give = (ask, n) => (n === 2 ? new Response('{"error":"too many requests"}', { status: 429, headers: { 'retry-after': '3', 'content-type': 'application/json' } }) : null);
  const r = await s.claim('m3');
  assert.equal(r.status, 429); assert.equal(r.headers.get('retry-after'), '3'); assert.deepEqual(await r.json(), { error: 'too many requests' }); assert.equal(s.asks.length, 2);
  await s.close();
});

await test('through the real server: a client that leaves while held is asked for no more', async () => {
  const s = await serve({ CLAIM_HOLD_MS: '3000' });
  const ac = new AbortController(); const p = s.claim('m4', { signal: ac.signal }).catch((e) => e.name);
  await until(() => s.asks.length >= 2); const before = s.asks.length;
  ac.abort(); assert.equal(await p, 'AbortError');
  await until(() => s.server.claimHold.state().open === 0); await sleep(700); assert.ok(s.asks.length <= before + 1, `asked ${s.asks.length - before} more`);
  assert.equal(s.server.claimHold.state().open, 0); assert.equal(s.server.claimHold.state().gone, 1);
  await s.close();
});

await test('through the real server: held polls take no place among the polls in flight, so the fleet is not turned away for its own waiting', async () => {
  const s = await serve({ SHED_MAX_POLLS: '2', CLAIM_HOLD_MS: '4000' });
  const held = []; for (let i = 0; i < 8; i++) { held.push(s.claim(`h${i}`)); await until(() => s.server.claimHold.state().open === i + 1); }
  s.w.give = (ask) => (ask.body.includes('"late"') ? { jobId: 'j9' } : null);
  const r = await s.claim('late'); assert.equal(r.status, 200, 'a ninth machine is answered, not shed'); assert.deepEqual(await r.json(), { job: { jobId: 'j9' } });
  const hz = await (await fetch(`${s.base}/healthz`)).json();
  assert.equal(hz.holds.on, true); assert.equal(hz.holds.open, 8); assert.equal(hz.holds.holding, true); assert.equal(hz.guard.shed, 0);
  s.server.claimHold.release();
  const all = await Promise.all(held); assert.ok(all.every((x) => x.status === 200)); for (const x of all) assert.equal(await x.text(), '{}');
  await s.close();
});

await test('through the real server: shutdown answers the held polls within its spread, not at the end of their hold', async () => {
  const s = await serve({ CLAIM_HOLD_MS: '8000', CLAIM_HOLD_SPREAD_MS: '1000' });
  const t = Date.now(); const p = s.claim('m5'); await until(() => s.server.claimHold.state().open === 1);
  s.server.claimHold.release();
  const r = await p; assert.equal(await r.text(), '{}'); assert.ok(Date.now() - t < 4000, 'well before its hold is over (six seconds at the least)');
  assert.equal(await (await s.claim('m6')).text(), '{}'); assert.equal(s.server.claimHold.state().held, 1, 'and holds nothing after'); assert.equal(s.asks.length, 2);
  await s.close();
});

await test('through the real server: a request carried by the private route is not held, and neither is any other poll', async () => {
  const sealed = (req, res2, handle) => { if (req.headers['x-via'] !== 'route') return false; handle(req, res2); return true; };
  const s = await serve({}, { sealed });
  let r = await s.claim('m7', { headers: { 'x-via': 'route' } });
  assert.equal(await r.text(), '{}'); assert.equal(s.asks.length, 1, 'answered as it came: one ask');
  r = await fetch(`${s.base}/prover/community/beat`, { method: 'POST', body: '{}' });
  assert.equal(await r.text(), '{}'); assert.equal(s.asks.length, 2); assert.equal(s.server.claimHold.state().held, 0);
  await s.close();
});

await test('through the real server: with the hold off (the default) a claim is one ask, answered as it comes, and the health check says nothing of holds', async () => {
  const driver = createMemDriver(), s = await serve({ CLAIM_HOLD_MS: '0' }, { driver });
  const r = await s.claim('m8'); assert.equal(await r.text(), '{}'); assert.equal(s.asks.length, 1); assert.equal(s.server.claimHold.state().held, 0);
  assert.equal(await driver.get('REGISTRY_KV', '__claim_hold__'), null, 'and nothing is written to storage');
  const hz = await (await fetch(`${s.base}/healthz`)).json(); assert.equal(hz.holds, undefined);
  await s.close();
});

await test('through the real server: a second process on the same storage takes the holds over, and the first says so in its health check', async () => {
  const driver = createMemDriver();
  const a = await serve({ CLAIM_HOLD_MS: '5000' }, { driver });
  const t = Date.now(); const p = a.claim('m9'); await until(() => a.server.claimHold.state().open === 1);
  const b = await serve({ CLAIM_HOLD_MS: '5000' }, { driver });
  const r = await p; assert.equal(await r.text(), '{}'); assert.ok(Date.now() - t < 4000, 'the first process let its poll go, well before its five seconds');
  const hz = await (await fetch(`${a.base}/healthz`)).json(); assert.equal(hz.holds.stopped, 'a newer process holds'); assert.equal(hz.holds.holding, false);
  assert.equal((await (await fetch(`${b.base}/healthz`)).json()).holds.holding, true);
  await a.close(); await b.close();
});

await test('through the real server: a body too large for a held poll is refused as before', async () => {
  const s = await serve({ MAX_ANON_REQUEST_BYTES: '64' });
  const r = await fetch(`${s.base}/prover/community/claim`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ worker: 'x'.repeat(200) }) });
  assert.equal(r.status, 413); assert.equal(s.asks.length, 0);
  await s.close();
});

// --- the two changes beside it ----------------------------------------------------------------
await test('a client that goes away in the middle of its body gives its place among the polls back: a hundred of them do not turn the fleet away', async () => {
  const s = await serve({ CLAIM_HOLD_MS: '0' });
  const port = s.server.address().port;
  const cut = () => new Promise((resolve) => {
    const c = net.connect(port, '127.0.0.1', () => {
      c.write('POST /prover/community/claim HTTP/1.1\r\nHost: x\r\nUser-Agent: tacit-fleet/1\r\nContent-Type: application/json\r\nContent-Length: 100\r\n\r\n{"worker":"a"');
      setTimeout(() => { c.destroy(); resolve(); }, 20);
    });
    c.on('error', () => resolve());
  });
  for (let i = 0; i < 100; i++) await cut();
  await sleep(200);
  const r = await s.claim('after'); assert.equal(r.status, 200); assert.equal(await r.text(), '{}');
  const hz = await (await fetch(`${s.base}/healthz`)).json(); assert.equal(hz.guard.shed, 0);
  await s.close();
});

await test('the same for a held poll\'s body, which is read whole before the worker is asked', async () => {
  const s = await serve();
  const port = s.server.address().port;
  for (let i = 0; i < 80; i++) await new Promise((resolve) => {
    const c = net.connect(port, '127.0.0.1', () => { c.write('POST /prover/community/claim HTTP/1.1\r\nHost: x\r\nUser-Agent: tacit-fleet/1\r\nContent-Length: 100\r\n\r\n{"w'); setTimeout(() => { c.destroy(); resolve(); }, 10); });
    c.on('error', () => resolve());
  });
  await sleep(200); assert.equal(s.asks.length, 0, 'the worker was never asked for half a request');
  s.w.give = () => ({ jobId: 'j1' });
  const r = await s.claim('after'); assert.equal(r.status, 200); assert.deepEqual(await r.json(), { job: { jobId: 'j1' } });
  await s.close();
});

await test('a client not known to wait is answered as it comes and never held: some give a request five seconds', async () => {
  const s = await serve();
  for (const ua of ['', 'curl/8.4.0', 'python-requests/2.31']) {
    const t = Date.now(), r = await s.claim('x', { headers: { 'user-agent': ua } });
    assert.equal(r.status, 200); assert.equal(await r.text(), '{}'); assert.ok(Date.now() - t < 700, `${ua}: took ${Date.now() - t}`);
  }
  assert.equal(s.asks.length, 3); assert.equal(s.server.claimHold.state().held, 0);
  await s.close();
});

await test('a claim larger than a few kilobytes is answered as it comes: a request that waits never keeps much', async () => {
  const s = await serve();
  const t = Date.now();
  const r = await fetch(`${s.base}/prover/community/claim`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ worker: 'big', pad: 'x'.repeat(8000) }) });
  assert.equal(r.status, 200); assert.equal(await r.text(), '{}');
  assert.ok(Date.now() - t < 700, `not held, took ${Date.now() - t}`); assert.equal(s.asks.length, 1); assert.equal(s.server.claimHold.state().held, 0);
  await s.close();
});

await test('the three CORS headers only a preflight answer needs are left off every other answer, and kept on OPTIONS; the origin, the exposed headers and Vary stay', async () => {
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'POST, GET, DELETE, OPTIONS', 'access-control-allow-headers': 'Content-Type', 'access-control-expose-headers': 'Retry-After', 'access-control-max-age': '86400', vary: 'Origin', 'content-type': 'application/json' };
  const give = (ask) => new Response(ask.path === '/pre' ? null : '{"ok":true}', { status: ask.path === '/pre' ? 204 : 200, headers: cors });
  const s = await serve({ CLAIM_HOLD_MS: '0' }); s.w.give = give;
  for (const [method, path] of [['GET', '/assets/x'], ['POST', '/prover/community/claim'], ['POST', '/confidential/submit']]) {
    const r = await fetch(`${s.base}${path}`, { method, ...(method === 'POST' ? { body: '{}' } : {}) });
    assert.equal(r.status, 200); assert.deepEqual(await r.json(), { ok: true });
    assert.deepEqual([r.headers.get('access-control-allow-methods'), r.headers.get('access-control-allow-headers'), r.headers.get('access-control-max-age')], [null, null, null], `${method} ${path}`);
    assert.deepEqual([r.headers.get('access-control-allow-origin'), r.headers.get('access-control-expose-headers'), r.headers.get('vary'), r.headers.get('content-type')], ['*', 'Retry-After', 'Origin', 'application/json']);
  }
  const pre = await fetch(`${s.base}/pre`, { method: 'OPTIONS' });
  assert.deepEqual([pre.status, pre.headers.get('access-control-allow-methods'), pre.headers.get('access-control-allow-headers'), pre.headers.get('access-control-max-age'), pre.headers.get('access-control-allow-origin')], [204, 'POST, GET, DELETE, OPTIONS', 'Content-Type', '86400', '*']);
  await s.close();
  const full = await serve({ CLAIM_HOLD_MS: '0', CORS_FULL_HEADERS: '1' }); full.w.give = give;
  const r = await fetch(`${full.base}/assets/x`); assert.equal(r.headers.get('access-control-allow-methods'), 'POST, GET, DELETE, OPTIONS'); assert.equal(r.headers.get('access-control-max-age'), '86400');
  await full.close();
});

await test('an idle connection is kept for two minutes, longer than the platform\'s proxy keeps it; KEEP_ALIVE_MS sets it and 0 leaves Node\'s own', async () => {
  const a = await serve(); assert.equal(a.server.keepAliveTimeout, 120_000); assert.ok(a.server.headersTimeout > 120_000); await a.close();
  const b = await serve({ KEEP_ALIVE_MS: '30000' }); assert.equal(b.server.keepAliveTimeout, 30_000); assert.ok(b.server.headersTimeout >= 31_000); await b.close();
  const c = await serve({ KEEP_ALIVE_MS: '0' }); assert.equal(c.server.keepAliveTimeout, 5000); await c.close();
});

console.log(`\n${passed}/${ran} passed`);
if (passed !== ran) process.exitCode = 1;
setTimeout(() => process.exit(process.exitCode || 0), 50).unref();
