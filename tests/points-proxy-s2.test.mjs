// The worker's points proxy and its second-season prefix. The first season's reads go to the first points service as ever; the same reads under /s2/ go
// to the second one with the prefix dropped, open to any origin, never cached, with the first one's timeout, and kept apart in the dedupe of reads in flight.
// /s2/ opens no path that the first season does not. Run through the real worker (worker.fetch), with the points services as stand-ins that count their calls.
//   node tests/points-proxy-s2.test.mjs
import assert from 'node:assert';
import worker from '../worker/src/index.js';

const S1 = 'https://tacit-points.onrender.com', S2 = 'https://tacit-points-s2.onrender.com';
const ADDR = '0x' + 'ab'.repeat(20);
const calls = [];                                   // every request that reached a points service: [url, init]
let hold = null;                                    // a promise the stand-in waits for, to keep reads in flight together
let fail = null;                                    // a host that refuses
globalThis.fetch = async (url, init = {}) => {
  const u = String(url);
  calls.push([u, init]);
  if (hold) await hold;
  if (fail && u.startsWith(fail)) throw new Error('connection refused');
  const season = u.startsWith(S2) || u.startsWith('https://points-s2.test') ? 's2' : u.startsWith(S1) ? 's1' : 'other';
  if (/\/claim\/0x0{40}$/.test(u)) return new Response(JSON.stringify({ error: 'nope', season }), { status: 404 });
  return new Response(JSON.stringify({ season, url: u }), { status: 200 });
};
const store = new Map();
const env = { ALLOWED_ORIGINS: 'https://tacit.finance', REGISTRY_KV: { get: async (k) => store.get(k) ?? null, put: async (k, v) => { store.set(k, v); }, delete: async (k) => { store.delete(k); }, list: async () => ({ keys: [], list_complete: true }) } };
const ctx = { waitUntil() {}, passThroughOnException() {} };
let n = 0;
const ok = (c, m) => { assert.ok(c, m); console.log('ok  -', m); n++; };
const OUTSIDER = 'https://outsider.example';
const ask = async (path, { method = 'GET', e = env, ip = '203.0.113.7' } = {}) => {
  const r = await worker.fetch(new Request(`https://api.test${path}`, { method, headers: { 'CF-Connecting-IP': ip, Origin: OUTSIDER } }), e, ctx);
  return { status: r.status, headers: r.headers, text: await r.text() };
};
const upstreamCalls = () => calls.filter(([u]) => u.startsWith(S1) || u.startsWith(S2) || u.startsWith('https://points-s2.test'));

// 1. the first season, as before: its host, the whole path and query, open to any origin, never cached
{
  calls.length = 0;
  for (const path of ['/leaderboard?limit=5', '/recent?limit=3', `/points/${ADDR}`, `/points/${ADDR}/days`, `/claim/${ADDR}`]) {
    const r = await ask(path);
    ok(r.status === 200 && JSON.parse(r.text).url === `${S1}${path}`, `${path} goes to the first points service`);
    ok(r.headers.get('Access-Control-Allow-Origin') === '*' && r.headers.get('Cache-Control') === 'no-store' && /json/.test(r.headers.get('Content-Type')), `${path} is open to any origin, JSON, and not cached`);
  }
}

// 2. the second season: the same five reads under /s2/, the prefix dropped, the second host, the query kept
{
  calls.length = 0;
  for (const path of ['/leaderboard?limit=5&day=today', '/recent?limit=3', `/points/${ADDR}`, `/points/${ADDR}/days`, `/claim/${ADDR}`]) {
    const r = await ask(`/s2${path}`);
    ok(r.status === 200 && JSON.parse(r.text).season === 's2', `/s2${path} is answered by the second service`);
    ok(JSON.parse(r.text).url === `${S2}${path}`, `and asked for ${path} with the /s2 dropped and the query kept`);
    ok(r.headers.get('Access-Control-Allow-Origin') === '*', `/s2${path} is open to any origin (an outsider's origin is answered with *)`);
    ok(r.headers.get('Cache-Control') === 'no-store' && /json/.test(r.headers.get('Content-Type')), `/s2${path} is JSON and not cached`);
  }
  ok(upstreamCalls().every(([u]) => !u.startsWith(S1)), 'a second-season read never reaches the first service');
  // a preflight is answered for the same paths
  const pre = await ask(`/s2/claim/${ADDR}`, { method: 'OPTIONS' });
  ok(pre.status === 204 && pre.headers.get('Access-Control-Allow-Origin') === '*', 'a preflight for a second-season read is answered, open to any origin');
}

// 3. the host is one setting: POINTS_S2_API_BASE, with a trailing slash tolerated; unset, the default
{
  calls.length = 0;
  const r = await ask('/s2/leaderboard', { e: { ...env, POINTS_S2_API_BASE: 'https://points-s2.test/' } });
  ok(JSON.parse(r.text).url === 'https://points-s2.test/leaderboard', 'POINTS_S2_API_BASE moves the second season to another host (no double slash)');
  const d = await ask('/s2/leaderboard');
  ok(JSON.parse(d.text).url === `${S2}/leaderboard`, 'unset, it is the default host');
  const e2 = await ask('/leaderboard', { e: { ...env, POINTS_S2_API_BASE: 'https://points-s2.test' } });
  ok(JSON.parse(e2.text).url === `${S1}/leaderboard`, 'and the setting does not move the first season');
}

// 4. /s2/ opens nothing the first season does not: any other path, the wrong method, a malformed address, a doubled prefix
{
  calls.length = 0;
  const shut = ['/s2', '/s2/', '/s2leaderboard', '/s2/s2/leaderboard', '/S2/leaderboard', '/s2/rewards', '/s2/health', '/s2/supply', '/s2/supply/total', '/s2/tasks', '/s2/tasks/claim',
    '/s2/tasks/approve', '/s2/holding', '/s2/holding/claim', '/s2/lp', '/s2/mine', '/s2/tvl', '/s2/tethbtc', '/s2/prover/pool', '/s2/stats', '/s2/gas/order',
    `/s2/points`, `/s2/points/${ADDR}/days/extra`, '/s2/points/0xabc', `/s2/points/${ADDR.slice(0, -1)}g`, `/s2/claim/${ADDR}/x`, '/s2/claim', `/s2/claim/${ADDR}%2Fx`, `/s2/leaderboard/x`, '/s2/recent/x',
    `/s2//claim/${ADDR}`, `/s2/%2e%2e/rewards`];
  for (const path of shut) {
    const r = await ask(path);
    ok(r.status !== 200 || !/"season"/.test(r.text), `${path} is not forwarded (status ${r.status})`);
    ok(r.headers.get('Access-Control-Allow-Origin') !== '*', `${path} is not opened to every origin`);
  }
  for (const method of ['POST', 'DELETE', 'PUT']) {
    const r = await ask(`/s2/leaderboard`, { method });
    ok(!/"season"/.test(r.text) && r.status !== 200, `${method} /s2/leaderboard is not forwarded (status ${r.status})`);
  }
  ok(upstreamCalls().length === 0, `none of those reached a points service (${upstreamCalls().length} calls)`);
  // the dot segments the URL parser resolves land on the first season's own routes, which were open already
  const dots = await ask(`/s2/../leaderboard`);
  ok(upstreamCalls().length === 1 && upstreamCalls()[0][0] === `${S1}/leaderboard` && dots.status === 200, '/s2/../leaderboard is /leaderboard, the first season\'s, as it always was');
  // and the routes the first season has not open stay shut
  for (const path of ['/rewards', '/health', '/supply', '/tasks', `/points/${ADDR}/x`]) {
    calls.length = 0;
    const r = await ask(path);
    ok(upstreamCalls().length === 0 && !/"season"/.test(r.text), `${path} is not forwarded for the first season, as before`);
  }
}

// 5. the same timeout, and the same answer to a refusal and to an upstream error
{
  const seen = [], real = AbortSignal.timeout;
  AbortSignal.timeout = (ms) => { seen.push(ms); return real.call(AbortSignal, ms); };
  calls.length = 0;
  await ask('/leaderboard'); await ask('/s2/leaderboard');
  AbortSignal.timeout = real;
  ok(seen.length === 2 && seen.every((ms) => ms === 15000) && calls.every(([, i]) => i.signal), 'each read is given the same 15 s limit');
  fail = S2;
  const down = await ask('/s2/recent');
  ok(down.status === 502 && JSON.parse(down.text).error === 'points service unavailable' && down.headers.get('Cache-Control') === 'no-store' && down.headers.get('Access-Control-Allow-Origin') === '*', 'a second service that refuses is a 502, as the first one is');
  const fine = await ask('/recent');
  ok(fine.status === 200, 'and the first service is unaffected');
  fail = null;
  const nf = await ask('/s2/claim/0x' + '0'.repeat(40));
  ok(nf.status === 404 && JSON.parse(nf.text).error === 'nope', 'an upstream status and body pass through');
}

// 6. reads in flight together: the same read shares one request within a season, and the two seasons never share one
{
  calls.length = 0;
  let release; hold = new Promise((r) => { release = r; });
  const reads = [ask('/s2/leaderboard?x=1', { ip: '203.0.113.1' }), ask('/s2/leaderboard?x=1', { ip: '203.0.113.2' }), ask('/s2/leaderboard?x=1', { ip: '203.0.113.3' }),
    ask('/leaderboard?x=1', { ip: '203.0.113.4' }), ask('/leaderboard?x=1', { ip: '203.0.113.5' }), ask('/s2/leaderboard?x=2', { ip: '203.0.113.6' })];
  await new Promise((r) => setTimeout(r, 50));
  release(); hold = null;
  const out = await Promise.all(reads);
  const seasons = out.map((r) => JSON.parse(r.text).season);
  ok(JSON.stringify(seasons) === JSON.stringify(['s2', 's2', 's2', 's1', 's1', 's2']), `every read gets its own season's answer (${seasons.join(' ')})`);
  const urls = upstreamCalls().map(([u]) => u).sort();
  ok(urls.length === 3 && urls.join() === [`${S1}/leaderboard?x=1`, `${S2}/leaderboard?x=1`, `${S2}/leaderboard?x=2`].sort().join(), `six reads were three requests: one per season and query (${urls.length})`);
}

console.log(`${n} ok`);
process.exit(0);
