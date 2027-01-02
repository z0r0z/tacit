// The worker's points proxy and its second-season prefix. The first season's reads go to the first points service as ever; the same reads under /s2/ go
// to the second one with the prefix dropped, open to any origin, never cached, with the first one's timeout, and kept apart in the dedupe of reads in flight.
// /s2/ opens no other path of that service, but for one address's part in a campaign (/s1/lp?address=…, /s2/mine?address=…), which a page asks for by the private route.
// Run through the real worker (worker.fetch), with the points services as stand-ins that count their calls.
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

// 4. /s2/ opens nothing else of its service: any other path, the wrong method, a malformed address, a doubled prefix
{
  calls.length = 0;
  const shut = ['/s2', '/s2/', '/s2leaderboard', '/s2/s2/leaderboard', '/S2/leaderboard', '/s2/rewards', '/s2/health', '/s2/supply', '/s2/supply/total', '/s2/tasks', '/s2/tasks/claim',
    '/s2/tasks/approve', '/s2/holding', '/s2/holding/claim', '/s2/lp/farms', '/s2/lp/day/20810', '/s2/mine/day/20810', '/s2/tvl', '/s2/tethbtc/back', '/s2/tethbtc/register', '/s2/prover/pool', '/s1', '/s1/', '/s1/leaderboard', `/s1/claim/${ADDR}`, '/s3/lp', '/s2/s1/lp', '/lp', '/mine', '/tethbtc', '/s2/stats', '/s2/gas/order',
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

// 7. one address's part in a campaign: its own season's service, the address and nothing else passed on, and an answer that stands for half a minute
{
  const parts = [['/s1/lp', S1, '/lp'], ['/s2/lp', S2, '/lp'], ['/s2/mine', S2, '/mine'], ['/s1/tethbtc', S1, '/tethbtc'], ['/s1/tethbtc/pool', S1, '/tethbtc/pool']];
  const at = (i) => '0x' + (i + 1).toString(16).padStart(40, '0');
  calls.length = 0;
  for (const [path, host, up] of parts) {
    const r = await ask(`${path}?farm=x&address=${ADDR.toUpperCase().replace('0X', '0x')}&day=1`);
    ok(r.status === 200 && JSON.parse(r.text).url === `${host}${up}?address=${ADDR}`, `${path} asks ${host} for ${up} with the address and nothing else`);
    ok(r.headers.get('Cache-Control') === 'no-store' && /json/.test(r.headers.get('Content-Type')), `${path} is JSON, and nothing on the way keeps it`);
  }
  calls.length = 0;
  for (const q of ['', '?address=', '?address=0xabc', `?address=${ADDR}0`, `?address=${ADDR.slice(0, -1)}g`, `?account=${ADDR}`]) ok((await ask(`/s2/lp${q}`)).status === 400, `/s2/lp${q.slice(0, 20)} is refused: it is for an address`);
  ok((await ask(`/s2/lp?address=${ADDR}`, { method: 'POST' })).status !== 200 && upstreamCalls().length === 0, 'and none of those reached a points service');

  const real = Date.now; let skew = 0; Date.now = () => real() + skew;
  try {
    calls.length = 0;
    const first = await ask(`/s1/lp?address=${at(1)}`), again = await ask(`/s1/lp?address=${at(1)}`);
    ok(first.text === again.text && upstreamCalls().length === 1, 'asked again within half a minute, the kept answer is given');
    await ask(`/s2/lp?address=${at(1)}`); await ask(`/s1/lp?address=${at(2)}`); await ask(`/s1/tethbtc?address=${at(1)}`);
    ok(upstreamCalls().length === 4, 'another season, address or campaign is a read of its own');
    await ask(`/s1/lp?address=${at(1)}&fresh=1`); await ask(`/s1/lp?address=${at(1)}`);
    ok(upstreamCalls().length === 5 && upstreamCalls().at(-1)[0] === `${S1}/lp?address=${at(1)}`, 'a page that has just registered something may ask past the kept answer, and what it gets is kept');
    skew += 31_000; await ask(`/s1/lp?address=${at(1)}`);
    ok(upstreamCalls().length === 6, 'after half a minute it is asked again');
    fail = S1; skew += 31_000; const down = await ask(`/s1/lp?address=${at(1)}`); fail = null;
    ok(down.status === 502 && (await ask(`/s1/lp?address=${at(1)}`)).status === 200, 'a read that failed is not kept');
    calls.length = 0; let release; hold = new Promise((r) => { release = r; });
    const two = [ask(`/s2/mine?address=${at(3)}`), ask(`/s2/mine?address=${at(3)}`)];
    await new Promise((r) => setTimeout(r, 30)); release(); hold = null; await Promise.all(two);
    ok(upstreamCalls().length === 1, 'two reads of one address in flight together are one request');
    // and there are never more than two thousand of them: the oldest goes first
    await ask(`/s2/lp?address=${at(9000)}`);
    for (let i = 0; i < 2000; i += 50) await Promise.all(Array.from({ length: 50 }, (_, k) => ask(`/s2/lp?address=${at(10_000 + i + k)}`)));
    calls.length = 0; await ask(`/s2/lp?address=${at(11_999)}`); const newest = upstreamCalls().length; await ask(`/s2/lp?address=${at(9000)}`);
    ok(newest === 0 && upstreamCalls().length === 1, 'the newest two thousand are kept, and an older one is asked for again');
  } finally { Date.now = real; }
}

// 9. what a person hands the first season's service (a sign-up, a box link, a task's transactions) is passed on as it was, and each person is limited here: the service counts everyone who comes
// this way as one caller
{
  calls.length = 0;
  const send = async (path, body, ip = '198.51.100.9') => {
    const r = await worker.fetch(new Request(`https://api.test${path}`, { method: 'POST', headers: { 'CF-Connecting-IP': ip, 'Content-Type': 'application/json' }, body }), env, ctx);
    return { status: r.status, headers: r.headers, text: await r.text() };
  };
  const paths = ['/tethbtc/register', '/tethbtc/pool/register', '/starfish/box-bind', '/starfish/box-claim', '/tasks/claim'];
  for (const p of paths) {
    const r = await send(`/s1${p}`, '{"a":1}'), [u, init] = calls.at(-1);
    ok(r.status === 200 && u === `${S1}${p}` && init.method === 'POST' && init.body === '{"a":1}', `/s1${p} is passed to the first service as it was`);
    ok(r.headers.get('Cache-Control') === 'no-store', `and its answer is not cached`);
  }
  calls.length = 0;
  for (const p of ['/s1/tasks/approve', '/s2/tasks/claim', '/s1/holding/claim']) await send(p, '{}');
  ok(upstreamCalls().length === 0, 'no other send, and no other season, is passed on');
  ok((await send('/s1/tethbtc/register', 'x'.repeat(70_000), '198.51.100.10')).status === 413 && upstreamCalls().length === 0, 'an outsize body is not passed on');
  let refused = 0;
  for (let i = 0; i < 12; i++) refused += (await send('/s1/starfish/box-claim', '{}', '198.51.100.11')).status === 429 ? 1 : 0;
  ok(refused === 4 && upstreamCalls().length === 8, `one person is let 8 at once and no more (${refused} refused)`);
  ok((await send('/s1/starfish/box-claim', '{}', '198.51.100.12')).status === 200, 'and it is theirs alone: another person is let through');
  // the key the service shares: who sent is named to it, and only then
  const heads = async (e) => { calls.length = 0; await worker.fetch(new Request('https://api.test/s1/tasks/claim', { method: 'POST', headers: { 'CF-Connecting-IP': '198.51.100.14', 'x-tacit-relay-client': '203.0.113.9' }, body: '{}' }), e, ctx); return calls.at(-1)[1].headers; };
  const plain = await heads(env), named = await heads({ ...env, POINTS_RELAY_KEY: 'k'.repeat(48) });
  ok(!plain['x-tacit-relay-key'] && !plain['x-tacit-relay-client'], 'with no shared key nothing about the sender is passed on');
  ok(named['x-tacit-relay-key'] === 'k'.repeat(48) && named['x-tacit-relay-client'] === '198.51.100.14', 'with one, the service is told who sent, as the API saw them and not as they claim');
  fail = S1; const down = await send('/s1/tasks/claim', '{}', '198.51.100.13'); fail = null;
  ok(down.status === 502 && /did not answer/.test(down.text), 'a service that cannot be reached is said to be that');
}

console.log(`${n} ok`);
process.exit(0);
