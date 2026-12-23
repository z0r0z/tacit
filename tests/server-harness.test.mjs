// Harness bridge test: boots the real worker (worker/src/index.js) on the
// Node harness with the mem driver and exercises the HTTP path end to end —
// request bridging, CORS, body handling, IP-header hygiene, the caches shim,
// and cron alignment. No network egress: only KV-free routes are hit.
//
// Run: `node tests/server-harness.test.mjs`

import { createMemDriver } from '../server/driver-mem.mjs';
import { createCacheStorage } from '../server/cache-mem.mjs';

let pass = 0, fail = 0;
function ok(name, cond, detail) {
  if (cond) { pass++; console.log(`  ok  ${name}`); }
  else { fail++; console.error(`FAIL  ${name}${detail !== undefined ? ` — ${JSON.stringify(detail)}` : ''}`); }
}

// caches.default must exist before the worker module loads.
const cacheStorage = createCacheStorage({ maxBytes: 8 * 1024 * 1024 });
globalThis.caches = cacheStorage;

const { buildEnv, createCtxFactory, createTacitServer, nextTickDelay, clientIpFrom, toWebRequest } =
  await import('../server/harness.mjs');
const workerModule = (await import('../worker/src/index.js')).default;

const driver = createMemDriver();
const env = buildEnv(driver);
const ctxFactory = createCtxFactory();
const server = createTacitServer({ workerModule, env, driver, ctxFactory });
await new Promise((r) => server.listen(0, r));
const base = `http://127.0.0.1:${server.address().port}`;

// wrangler [vars] flow through buildEnv
ok('env carries wrangler vars', typeof env.ALLOWED_ORIGINS === 'string'
  && env.ALLOWED_ORIGINS.includes('https://tacit.finance'));

// harness-level health (storage probe)
const hz = await fetch(`${base}/healthz`);
ok('/healthz 200', hz.status === 200 && (await hz.json()).ok === true);

// worker route end to end
const h = await fetch(`${base}/health`, { headers: { Origin: 'https://tacit.finance' } });
const hBody = await h.json();
ok('worker /health 200 with body', h.status === 200 && hBody.ok === true);
ok('CORS header on allowed origin', h.headers.get('access-control-allow-origin') === 'https://tacit.finance');

// OPTIONS preflight
const opt = await fetch(`${base}/anything`, { method: 'OPTIONS', headers: { Origin: 'https://tacit.finance' } });
ok('OPTIONS preflight 204', opt.status === 204);

// unknown route falls through the full router and still returns JSON + CORS
const nf = await fetch(`${base}/no-such-route-xyz`, { headers: { Origin: 'https://tacit.finance' } });
ok('unknown route is a handled 404', nf.status === 404
  && (nf.headers.get('content-type') || '').includes('json'));

// POST body bridging: /prover-heartbeat parses JSON and auth-gates before any
// KV/egress, so a bad token proves the body crossed the bridge intact
const hb = await fetch(`${base}/prover-heartbeat`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ token: 'wrong-token', ok: true }),
});
ok('POST body reaches worker (auth-gated, not 5xx)', hb.status >= 400 && hb.status < 500, hb.status);

// spoofed CF-Connecting-IP is stripped and re-derived
{
  const fakeReq = {
    method: 'GET',
    url: '/x',
    headers: { host: 'h', 'cf-connecting-ip': '6.6.6.6', 'x-forwarded-for': '9.9.9.9' },
    socket: { remoteAddress: '127.0.0.1' },
  };
  const req1 = toWebRequest(fakeReq, { ...env, TRUST_PROXY: undefined });
  ok('spoofed CF-Connecting-IP replaced by socket addr',
    req1.headers.get('CF-Connecting-IP') === '127.0.0.1');
  const req2 = toWebRequest(fakeReq, { ...env, TRUST_PROXY: '1' });
  ok('TRUST_PROXY=1 ignores a client-written single X-Forwarded-For hop',
    req2.headers.get('CF-Connecting-IP') === '127.0.0.1');
  // Render now: <client-sent…>, <client>, <edge>; True-Client-IP is set by its edge. It used to add an internal hop (TRUST_PROXY_HOPS=3).
  const render = { ...fakeReq, headers: { host: 'h', 'x-forwarded-for': '9.9.9.9, 81.97.145.24, 172.71.195.123' } };
  ok('TRUST_PROXY=1 takes the second hop from the right (the client\'s address as Render records it)',
    toWebRequest(render, { ...env, TRUST_PROXY: '1' }).headers.get('CF-Connecting-IP') === '81.97.145.24');
  ok('a forged forwarded list cannot move it: only what the platform appended counts', toWebRequest({ ...render, headers: { host: 'h', 'x-forwarded-for': '1.1.1.1, 2.2.2.2, 3.3.3.3, 81.97.145.24, 172.71.195.123' } }, { ...env, TRUST_PROXY: '1' }).headers.get('CF-Connecting-IP') === '81.97.145.24');
  const old3 = { ...fakeReq, headers: { host: 'h', 'x-forwarded-for': '9.9.9.9, 81.97.145.24, 172.71.195.123, 10.226.90.65' } };
  ok('TRUST_PROXY_HOPS=3 reads the older layout, and a bad value falls back to 2', toWebRequest(old3, { ...env, TRUST_PROXY: '1', TRUST_PROXY_HOPS: '3' }).headers.get('CF-Connecting-IP') === '81.97.145.24' && toWebRequest(old3, { ...env, TRUST_PROXY: '1', TRUST_PROXY_HOPS: '99' }).headers.get('CF-Connecting-IP') === '172.71.195.123');
  ok('one entry is not enough to take a hop from', clientIpFrom({ ...fakeReq, headers: { host: 'h', 'x-forwarded-for': '7.7.7.7' } }, { ...env, TRUST_PROXY: '1' }) === '127.0.0.1');
  const edge = { ...render, headers: { ...render.headers, 'true-client-ip': '81.97.145.25' } };
  ok('TRUST_PROXY=1 prefers True-Client-IP',
    toWebRequest(edge, { ...env, TRUST_PROXY: '1' }).headers.get('CF-Connecting-IP') === '81.97.145.25');
  const envKey = { ...env, TRUST_PROXY: undefined, PROXY_TRUST_KEY: 's3cret' };
  const proxied = {
    ...fakeReq,
    headers: { ...fakeReq.headers, 'x-tacit-proxy-key': 's3cret', 'x-tacit-forwarded-ip': '1.2.3.4' },
  };
  ok('legacy proxy handshake forwards client ip', clientIpFrom(proxied, envKey) === '1.2.3.4');
  const badKey = { ...proxied, headers: { ...proxied.headers, 'x-tacit-proxy-key': 'nope' } };
  ok('wrong proxy key ignored', clientIpFrom(badKey, envKey) === '127.0.0.1');
  // An IPv6 client is counted by its /64: every address in it is one client, and an IPv4 one is kept as it is.
  const v6 = (ip) => ({ ...fakeReq, headers: { ...fakeReq.headers, 'true-client-ip': ip } });
  const trust = { ...env, TRUST_PROXY: '1' };
  ok('a True-Client-IP that is not an address is not taken for one', clientIpFrom(v6('anon'), trust) === '127.0.0.1' && clientIpFrom(v6('<script>'), trust) === '127.0.0.1' && clientIpFrom(v6('1'.repeat(60)), trust) === '127.0.0.1');
  ok('the forwarded list is used when True-Client-IP is not an address', clientIpFrom({ ...fakeReq, headers: { ...fakeReq.headers, 'true-client-ip': 'x', 'x-forwarded-for': 'a, b, 7.7.7.7, 8.8.8.8' } }, trust) === '7.7.7.7');
  ok('an IPv6 client is keyed by its /64', clientIpFrom(v6('2001:db8:1234:5678:aaaa:bbbb:cccc:dddd'), trust) === '2001:db8:1234:5678::/64');
  ok('every address of a /64 is one client', clientIpFrom(v6('2001:db8:1234:5678:1::2'), trust) === clientIpFrom(v6('2001:DB8:1234:5678:ffff:ffff:ffff:ffff'), trust));
  ok('another /64 is another client', clientIpFrom(v6('2001:db8:1234:5679::1'), trust) !== clientIpFrom(v6('2001:db8:1234:5678::1'), trust));
  ok('a compressed address is read in full', clientIpFrom(v6('2001:db8::1'), trust) === '2001:db8:0:0::/64');
  ok('an IPv4 client and an IPv4-mapped one are kept as they are', clientIpFrom(v6('81.97.145.25'), trust) === '81.97.145.25' && clientIpFrom(v6('::ffff:81.97.145.25'), trust) === '::ffff:81.97.145.25');
}

// caches shim: store/match/delete with X-Cached-At preserved (SWR contract)
{
  const key = new Request('https://_market-cache_/market?network=mainnet', { method: 'GET' });
  const stamped = Date.now();
  await caches.default.put(key, new Response(JSON.stringify({ rows: [1] }), {
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'max-age=60', 'X-Cached-At': String(stamped) },
  }));
  const hit = await caches.default.match(key);
  ok('cache match returns stored response', hit && (await hit.json()).rows[0] === 1);
  ok('X-Cached-At preserved', hit.headers.get('X-Cached-At') === String(stamped));
  ok('cache delete', (await caches.default.delete(key)) === true
    && (await caches.default.match(key)) === undefined);
  await caches.default.put(key, new Response('x', { headers: { 'Cache-Control': 'no-store' } }));
  ok('no-store responses are not cached', (await caches.default.match(key)) === undefined);
}

// cron alignment: ticks land on wall-clock multiples like Cloudflare's scheduler
{
  const interval = 5 * 60 * 1000;
  const boundary = 1_700_000_100_000 - (1_700_000_100_000 % interval);
  ok('nextTickDelay reaches the boundary',
    (boundary - 1234 + nextTickDelay(boundary - 1234, interval)) % interval === 0);
  ok('nextTickDelay at boundary waits a full interval',
    nextTickDelay(boundary, interval) === interval);
}

// a handler error is logged with the route and method, not the query or the address in the path
{
  const thrower = { fetch: async () => { throw new Error('handler failed'); } };
  const s2 = createTacitServer({ workerModule: thrower, env, driver, ctxFactory: createCtxFactory() });
  await new Promise((r) => s2.listen(0, r));
  const b2 = `http://127.0.0.1:${s2.address().port}`;
  const lines = [];
  const orig = console.error;
  console.error = (...a) => { lines.push(a.map(String).join(' ')); };
  const addr = '0x' + 'ab12'.repeat(10);
  let r1, r2;
  try {
    r1 = await fetch(`${b2}/points/${addr}?dest=bc1qexampleexampleexample&address=${addr}`);
    r2 = await fetch(`${b2}/relay/economics`);
  } finally { console.error = orig; }
  s2.close();
  const joined = lines.join('\n');
  ok('a handler error still answers 500', r1.status === 500 && r2.status === 500);
  ok('the error log names the route', /\[harness\] GET \/points\/:id/.test(joined) && /\[harness\] GET \/relay\/economics/.test(joined), joined.slice(0, 300));
  ok('the error log leaves out the address and the query', !joined.includes(addr) && !joined.includes('dest=') && !joined.includes('bc1qexample'), joined.slice(0, 300));
}

server.close();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail > 0 ? 1 : 0);
