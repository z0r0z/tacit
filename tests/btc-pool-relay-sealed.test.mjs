#!/usr/bin/env node
// The Bitcoin shielded pool's relayer over the private route, end to end: the page's btcPoolFetch (dapp/private-route.js), the sealed request, a real forwarder that adds a caller token, the
// gateway (worker-relay/src/lib/btc-pool-relay-sealed.js) and the real relayer handler (worker-relay/src/lib/btc-pool-relayer.js) over a real HTTP server. The relayer counts callers by
// clientKey, so what it reports for each request is what the test reads. Run: node tests/btc-pool-relay-sealed.test.mjs
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFileSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Readable } from 'node:stream';
import { makeBtcPoolRelaySealed, BTC_POOL_RELAY_CARRIED } from '../worker-relay/src/lib/btc-pool-relay-sealed.js';
import { ROAD_WRITERS, senderAddress } from '../worker-relay/src/lib/sealed-sender.js';
import { createRelayer } from '../worker-relay/src/lib/btc-pool-relayer.js';
import { clientKey } from '../worker-relay/src/lib/token-bucket.js';
import { makeForwarder, senderToken } from '../worker-relay/src/lib/evm-pool-forwarder.js';
import { newGatewayKey, gatewayKeys, sealRequest } from '../dapp/sealed-request.js';
import { withRelayer } from '../worker-relay/src/btc-pool-indexer.js';

let n = 0;
const check = async (name, fn) => { await fn(); n++; console.log(`ok - ${name}`); };

// the page's side: private-route.js with its imports pointed at dapp/
const sealedUrl = pathToFileURL(new URL('../dapp/sealed-request.js', import.meta.url).pathname).href;
const pageSource = readFileSync(new URL('../dapp/private-route.js', import.meta.url), 'utf8');
const source = pageSource.replace(/\/sealed-request\.js\?cb=[A-Za-z0-9_-]+/, sealedUrl)
  .replace(/(from\s*)'\.\/([\w./-]+\.js)'/g, (m, f, p) => `${f}'${pathToFileURL(new URL(`../dapp/${p}`, import.meta.url).pathname).href}'`);
const dir = mkdtempSync(join(tmpdir(), 'btc-pool-relay-sealed-'));
writeFileSync(join(dir, 'private-route.mjs'), source);
const { ROUTE, btcPoolFetch, apiFetch, API_DIRECT_NO } = await import(pathToFileURL(join(dir, 'private-route.mjs')).href);

// the relayer: the real one, with a stand-in chain, pool and mempool
const ASSET = '0x' + 'ab'.repeat(32), strip = (h) => h.replace(/^0x/, '');
const rnd = (len) => crypto.getRandomValues(new Uint8Array(len));
const BTC_KEY = rnd(32); BTC_KEY[0] = 1;
const COINS = [{ txid: 'ee'.repeat(32), vout: 1, value: 200_000 }, { txid: 'dd'.repeat(32), vout: 0, value: 50_000 }];
const makeRelayer = (over = {}) => createRelayer({
  network: 'signet', btcKey: BTC_KEY, poolSeed: rnd(32), fees: { [ASSET]: 10n },
  pool: { tip: () => 1000, chainTip: () => 1000, rootAt: () => null, isSpent: () => false, pendingSpend: () => null, aheadComplete: () => true },
  verifier: { enabled: true, verify: async () => true },
  chain: { utxos: async () => COINS.map((c) => ({ ...c, status: { confirmed: true } })), feeRate: async () => 2, broadcast: async () => 'ok', txStatus: async () => null },
  mempool: { refresh: async () => {}, conflict: () => null },
  batchMs: 60_000, ...over,
});

// the service: what btc-pool-indexer.js composes, with a record of each request the relayer's handler is given
const gwKey = newGatewayKey(), PUB = Buffer.from(gatewayKeys(gwKey).pub).toString('hex');
const relayer = makeRelayer({ rateLimit: { perMin: 1, burst: 2 } });
const seen = [], fellThrough = [];
const recording = (inner, res) => { seen.push({ method: inner.method, url: inner.url, ip: inner.headers['cf-connecting-ip'], key: clientKey(inner) }); return relayer.handle(inner, res); };
const take = makeBtcPoolRelaySealed({ secret: gwKey, forwarders: ['127.0.0.1', '198.51.100.7'] });
const wrapped = relayer.wrap((req, res) => { fellThrough.push(`${req.method} ${req.url}`); res.writeHead(404, { 'content-type': 'application/json' }); res.end('{"error":"not found"}'); });
const srv = http.createServer((req, res) => (take(req, res, recording) ? undefined : wrapped(req, res)));
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const SERVICE = `http://127.0.0.1:${srv.address().port}`;

// a forwarder in front of it, with the sender key
const SECRET = 'd'.repeat(64);
const realFetch = globalThis.fetch;
const fwd = makeForwarder({ gateways: { b: `${SERVICE}/sealed` }, senderSecret: SECRET, senderIds: ['b'], ratePerMin: 600, fetchImpl: realFetch });
let callerIp = '203.0.113.7', forwarderUp = true; const direct = [];
globalThis.fetch = async (url, init = {}) => {
  const u = String(url);
  if (u === 'https://f1.test/f/b') {
    if (!forwarderUp) throw new Error('connection refused');
    const bytes = Buffer.from(init.body);
    const req = Readable.from([bytes]); req.method = 'POST'; req.url = '/f/b'; req.headers = { 'content-length': String(bytes.length), 'x-forwarded-for': callerIp, origin: 'https://tacit.finance' }; req.socket = { remoteAddress: callerIp };
    return new Promise((resolve) => { const chunks = []; let status = 200; fwd(req, { headersSent: false, setHeader() {}, writeHead(c) { status = c; }, write(d) { chunks.push(Buffer.from(d)); }, end(d) { if (d) chunks.push(Buffer.from(d)); resolve(new Response(Buffer.concat(chunks), { status })); } }); });
  }
  if (u.startsWith('https://relay.test') || u.startsWith('https://other.test')) { direct.push(`${String(init.method || 'GET')} ${u}`); return new Response('{"direct":true}', { status: 200, headers: { 'content-type': 'application/json' } }); }
  return realFetch(url, init);
};
Object.assign(ROUTE, { gateway: Buffer.from(gatewayKeys(newGatewayKey()).pub).toString('hex'), forwarders: ['https://f1.test'], btcPool: { url: 'https://relay.test', id: 'b', gateway: PUB } });

let clock = 1e12;
const f = (o = {}) => btcPoolFetch({ now: () => clock, ask: () => { throw new Error('asked'); }, ...o });
const day = Math.floor(Date.now() / 86_400_000);
const reset = () => { seen.length = 0; fellThrough.length = 0; direct.length = 0; clock += 120_000; };
const json = (r) => r.json();
const post = (body) => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const net64 = (token) => `${senderAddress(token).replace(/::1$/, '')}::/64`.replace(/:0+(?=[0-9a-f])/g, ':');   // as clientKey writes an IPv6 caller: its /64, leading zeros dropped

await check('info, quote, submit and status go through a forwarder, and the relayer counts the caller under the token\'s address, never a real one', async () => {
  reset(); callerIp = '203.0.113.7';
  const token = senderToken(SECRET, callerIp, day);
  const info = await f()('https://relay.test/btc-pool/relay/info');
  assert.equal(info.status, 200); assert.deepEqual((await json(info)).fees, { [ASSET]: '10' });
  const q = await f()('https://relay.test/btc-pool/relay/quote', post({ asset: ASSET }));
  assert.equal(q.status, 200); const quote = await json(q); assert.ok(quote.quoteId && quote.bind);
  const sub = await f()('https://relay.test/btc-pool/relay/submit', post({ payload: 'zz', quoteId: quote.quoteId }));
  assert.equal(sub.status, 400); assert.deepEqual(await json(sub), { error: 'payload must be hex' }, 'the real relayer read the body and answered with its own error');
  const st = await f()(`https://relay.test/btc-pool/relay/status/${'ab'.repeat(16)}`);
  assert.equal(st.status, 404); assert.deepEqual(await json(st), { error: 'unknown payload' });
  assert.equal(direct.length, 0, 'the relay was never asked directly');
  assert.deepEqual(seen.map((s) => `${s.method} ${s.url}`), ['GET /btc-pool/relay/info', 'POST /btc-pool/relay/quote', 'POST /btc-pool/relay/submit', `GET /btc-pool/relay/status/${'ab'.repeat(16)}`]);
  for (const s of seen) { assert.equal(s.ip, senderAddress(token)); assert.equal(s.key, net64(token), 'what the relayer counts the caller under'); }
  assert.ok([...relayer._state.quotes.values()].every((x) => x.client === net64(token)), 'the quote is kept under that address');
  const everything = JSON.stringify(seen);
  assert.ok(!everything.includes('203.0.113') && !everything.includes('127.0.0.1') && !everything.includes('tacit.finance'), 'no address and no origin reached the relayer');
  assert.deepEqual(fellThrough, []);
});

await check('callers on one network are one sender, on two networks two, and the relayer\'s per-caller limit binds each', async () => {
  reset(); relayer.setRateLimit({ perMin: 1, burst: 2 });
  const asked = async (ip) => { callerIp = ip; return f()('https://relay.test/btc-pool/relay/quote', post({ asset: ASSET })); };
  assert.equal((await asked('203.0.113.7')).status, 200);
  assert.equal((await asked('203.0.113.99')).status, 200, 'the same /24');
  const third = await asked('203.0.113.50');
  assert.equal(third.status, 429, 'a third from that network is limited'); assert.match((await json(third)).error, /rate limited/);
  assert.equal((await asked('198.51.100.4')).status, 200, 'another network has its own allowance');
  assert.equal(seen[0].ip, seen[1].ip); assert.notEqual(seen[0].ip, seen[3].ip);
  callerIp = '203.0.113.7'; relayer.setRateLimit({ perMin: 6000, burst: 600 });
});

await check('what is not carried is fetched as it was, and the relayer sees none of it from the road', async () => {
  reset();
  const g = f();
  await g('https://relay.test/btc-pool/relay/flush', { method: 'POST', body: '{}' });
  await g('https://relay.test/btc-pool/relay/quote');                                       // a GET of a POST path
  await g('https://relay.test/btc-pool/relay/status/xyz');
  await g(`https://relay.test/btc-pool/relay/status/${'ab'.repeat(16)}/x`);
  await g('https://relay.test/btc-pool/relay/info/');
  await g('https://relay.test/btc-pool/state');
  await g('https://relay.test/metrics');
  await g('https://relay.test/btc-pool/relay/quote/', { method: 'POST', body: '{}' });
  await g('https://other.test/btc-pool/relay/info');
  assert.equal(direct.length, 9, 'every one was fetched directly, another host included');
  assert.equal(seen.length, 0);
});

await check('the gateway itself carries only the four paths: anything else is refused before the relayer, whoever seals it', async () => {
  reset();
  const ask = async (req, { from = '198.51.100.7', token = null } = {}) => {
    const sl = await sealRequest(PUB, req);
    const r = await new Promise((resolve, reject) => {
      const rq = http.request(`${SERVICE}/sealed`, { method: 'POST', headers: { 'content-length': sl.bytes.length, 'cf-connecting-ip': from, ...(token ? { 'x-tacit-sender': token } : {}) } }, (res) => { const c = []; res.on('data', (d) => c.push(d)); res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(c) })); });
      rq.on('error', reject); rq.end(Buffer.from(sl.bytes));
    });
    assert.equal(r.status, 200, `the envelope was taken (${r.status})`);
    const out = await sl.open(new Uint8Array(r.body));
    return { status: out.status, body: out.body.length ? JSON.parse(Buffer.from(out.body).toString()) : null };
  };
  for (const [m, p] of [['POST', '/btc-pool/relay/flush'], ['GET', '/metrics'], ['GET', '/btc-pool/state'], ['GET', '/btc-pool/status'], ['GET', '/health'], ['POST', '/btc-pool/relay/info'], ['GET', '/btc-pool/relay/quote'],
    ['GET', '/btc-pool/relay/status/zz'], ['GET', `/btc-pool/relay/status/${'ab'.repeat(16)}/x`], ['GET', '/btc-pool/relay/info/'], ['POST', '/btc-pool/relay/submit/x'], ['POST', '/sp/hints'], ['GET', '/btc-pool/relay/info/../flush']]) {
    const r = await ask({ method: m, path: p, ...(m === 'POST' ? { body: {} } : {}) }, { token: '111111111111' });
    assert.equal(r.status, 403, `${m} ${p}`); assert.deepEqual(r.body, { error: 'this request is not carried on the private route' });
  }
  assert.equal(seen.length, 0, 'none of those reached the relayer');
  // a caller cannot choose the headers of the request that is run: the envelope has no place for them, and what it is made with is dropped
  const r0 = await ask({ method: 'GET', path: '/btc-pool/relay/info', headers: { 'cf-connecting-ip': '9.9.9.9' } }, { from: '203.0.113.9' });
  assert.equal(r0.status, 200); assert.equal(seen.at(-1).ip, '203.0.113.9');
  // a token is believed only from a listed forwarder; anyone else is counted under the address they came from
  seen.length = 0;
  await ask({ method: 'GET', path: '/btc-pool/relay/info' }, { from: '203.0.113.9', token: 'abcdefabcdef' });
  assert.equal(seen[0].ip, '203.0.113.9', 'a forged token changed nothing');
  await ask({ method: 'GET', path: '/btc-pool/relay/info' }, { from: '198.51.100.7', token: 'not-a-token' });
  assert.equal(seen[1].ip, '198.51.100.7', 'a listed forwarder with a bad token is its own address');
  await ask({ method: 'GET', path: '/btc-pool/relay/info' }, { from: '198.51.100.7', token: 'a1b2c3d4e5f6' });
  assert.equal(seen[2].ip, senderAddress('a1b2c3d4e5f6'), 'and with a good one, the token\'s');
  await ask({ method: 'GET', path: '/btc-pool/relay/info' }, { from: '2001:db8:1:2:3:4:5:6' });
  assert.equal(seen[3].ip, '2001:db8:1:2::', 'an IPv6 caller keeps its network');
  assert.equal(seen.every((s) => /^[0-9a-f:.]+$/i.test(s.ip)), true);
});

// an envelope as the Nostr road hands it over (evm-pool-keeper-nostr.js runTake): from 127.0.0.9, no sender
const net = (ip) => String(ip).split(':').slice(0, 4).map((g) => parseInt(g || '0', 16)).join(':');
await check('on the Nostr road a write is counted under one of a few shared addresses and a read under one of its own', async () => {
  reset(); relayer.setRateLimit({ perMin: 6000, burst: 600 });
  const shared = ROAD_WRITERS.map(net);
  const road = async (reqs) => {
    const sl = await sealRequest(PUB, reqs);
    const bytes = Buffer.from(sl.bytes), rq = Readable.from([bytes]);
    rq.method = 'POST'; rq.url = '/sealed'; rq.headers = { 'content-length': String(bytes.length), 'cf-connecting-ip': '198.51.100.7' }; rq.socket = { remoteAddress: '127.0.0.9' };
    const body = await new Promise((resolve) => { const c = []; take(rq, { headersSent: false, setHeader() {}, writeHead() { this.headersSent = true; }, write(d) { c.push(Buffer.from(d)); }, end(d) { if (d) c.push(Buffer.from(d)); resolve(Buffer.concat(c)); } }, recording); });
    return sl.open(new Uint8Array(body));
  };
  for (let i = 0; i < 8; i++) await road({ method: 'POST', path: '/btc-pool/relay/submit', body: { payload: 'zz' } });
  const writes = seen.map((s) => s.ip);
  assert.equal(writes.length, 8); assert.ok(writes.every((ip) => shared.includes(net(ip))), writes.join(' '));
  assert.equal(new Set(writes.map(net)).size, ROAD_WRITERS.length, 'every shared address is used, and no others');
  seen.length = 0;
  for (let i = 0; i < 5; i++) await road({ method: 'GET', path: '/btc-pool/relay/info' });
  const reads = seen.map((s) => s.ip);
  assert.equal(new Set(reads).size, 5, 'five reads, five addresses'); assert.ok(reads.every((ip) => /^fd00:/.test(ip) && !shared.includes(net(ip))));
  assert.ok(![...writes, ...reads].some((ip) => /198\.51|127\.0\.0/.test(ip)));
});

await check('with no gateway key named the page asks the relay directly, exactly as before', async () => {
  reset(); const saved = ROUTE.btcPool.gateway; ROUTE.btcPool.gateway = '';
  const g = f({ ask: () => { throw new Error('asked'); } });
  await g('https://relay.test/btc-pool/relay/info');
  await g('https://relay.test/btc-pool/relay/quote', post({ asset: ASSET }));
  await g('https://relay.test/btc-pool/relay/submit', post({ payload: 'aa' }));
  await g(`https://relay.test/btc-pool/relay/status/${'ab'.repeat(16)}`);
  assert.deepEqual(direct, ['GET https://relay.test/btc-pool/relay/info', 'POST https://relay.test/btc-pool/relay/quote', 'POST https://relay.test/btc-pool/relay/submit', `GET https://relay.test/btc-pool/relay/status/${'ab'.repeat(16)}`]);
  assert.equal(seen.length, 0, 'nothing went through the road');
  ROUTE.btcPool.gateway = saved;
  // and with no entry at all
  reset(); const entry = ROUTE.btcPool; ROUTE.btcPool = null;
  await f()('https://relay.test/btc-pool/relay/info'); assert.equal(direct.length, 1); ROUTE.btcPool = entry;
});

await check('a read the road cannot carry goes direct and the road rests a minute; a write asks first, and a "no" sends nothing', async () => {
  reset(); forwarderUp = false; const g = f();
  const r = await g('https://relay.test/btc-pool/relay/info');
  assert.deepEqual(await json(r), { direct: true }); assert.equal(direct.length, 1);
  await g(`https://relay.test/btc-pool/relay/status/${'ab'.repeat(16)}`); assert.equal(direct.length, 2, 'not tried through the road again within the minute');
  reset(); forwarderUp = false;
  const asked = [];
  const no = f({ ask: (t) => { asked.push(t); return false; } });
  await assert.rejects(no('https://relay.test/btc-pool/relay/submit', post({ payload: 'aa' })), (e) => e.message === API_DIRECT_NO);
  await assert.rejects(no('https://relay.test/btc-pool/relay/quote', post({ asset: ASSET, exitScriptPubKey: '0014' + '00'.repeat(20) })), (e) => e.message === API_DIRECT_NO);
  assert.equal(asked.length, 1, 'not asked again while the road rests'); assert.equal(direct.length, 0, 'nothing went direct'); assert.equal(seen.length, 0);
  const yes = f({ ask: (t) => { asked.push(t); return true; } });
  await yes('https://relay.test/btc-pool/relay/submit', post({ payload: 'aa' })); await yes('https://relay.test/btc-pool/relay/submit', post({ payload: 'aa' }));
  assert.equal(asked.length, 2, 'asked once'); assert.equal(direct.length, 2);
  forwarderUp = true; clock += 61_000;
  assert.equal((await f()('https://relay.test/btc-pool/relay/info')).status, 200, 'the road is tried again after the minute'); assert.equal(direct.length, 2);
});

await check('a write still tries the road within a read\'s pause, and a gateway that does not carry the path is a road that failed', async () => {
  reset(); forwarderUp = false; const g = f();
  await g('https://relay.test/btc-pool/relay/info'); assert.equal(direct.length, 1);
  forwarderUp = true;
  const r = await g('https://relay.test/btc-pool/relay/quote', post({ asset: ASSET }));
  assert.equal(r.status, 200); assert.equal(direct.length, 1, 'the write went through the road'); assert.equal(seen.at(-1).url, '/btc-pool/relay/quote');
  reset(); const saved = BTC_POOL_RELAY_CARRIED.splice(BTC_POOL_RELAY_CARRIED.findIndex(([, re]) => re.test('/btc-pool/relay/submit')), 1);
  try {
    const asked = [];
    await assert.rejects(f({ ask: (t) => { asked.push(t); return false; } })('https://relay.test/btc-pool/relay/submit', post({ payload: 'aa' })), (e) => e.message === API_DIRECT_NO);
    assert.equal(asked.length, 1); assert.equal(direct.length, 0); assert.equal(seen.length, 0);
  } finally { BTC_POOL_RELAY_CARRIED.push(...saved); }
});

await check('the page routes what the gateway carries, and the gateway carries what the page routes', () => {
  const page = (0, eval)(`(${pageSource.match(/const BTC_POOL_PATHS = (\[[\s\S]*?\]\]);/)[1]})`).map(([m, re]) => `${m} ${re.source}`).sort();
  assert.deepEqual(page, BTC_POOL_RELAY_CARRIED.map(([m, re]) => `${m} ${re.source}`).sort());
});

await check('the API\'s fetch does not take the relayer\'s paths, and the relayer\'s does not take the API\'s', async () => {
  reset();
  await apiFetch({ now: () => clock, ask: () => { throw new Error('asked'); } })('https://relay.test/btc-pool/relay/info');
  await f()('https://api.tacit.finance/confidential/quote?asset=cETH', { method: 'POST', body: '{}', signal: AbortSignal.abort() }).catch(() => {});   // another host: never this route's (aborted before it can leave the page)
  assert.equal(seen.length, 0); assert.deepEqual(direct, ['GET https://relay.test/btc-pool/relay/info']);
});

await check('the service mounts the gateway from its env, takes the key out of it, and leaves the direct routes alone', async () => {
  const key = newGatewayKey(), pub = Buffer.from(gatewayKeys(key).pub).toString('hex');
  const env = { BTC_POOL_RELAYER_BTC_KEY: Buffer.from(BTC_KEY).toString('hex'), BTC_POOL_RELAYER_POOL_SEED: 'cd'.repeat(32), BTC_POOL_RELAYER_MEMPOOL: 'off', BTC_POOL_RELAYER_FEES: `${strip(ASSET)}:10`, BTC_POOL_RELAY_GATEWAY_KEY: key, BTC_POOL_RELAY_FORWARDERS: '198.51.100.7, 198.51.100.8' };
  const ix = { state: { tip: 1000 }, chainTip: 1000 };
  const logs = [];
  const h = await withRelayer((req, res) => { res.writeHead(418); res.end(); }, { ix, store: null, verifier: { enabled: true }, network: 'signet', esploraBases: 'http://127.0.0.1:9', log: (m) => logs.push(m), env });
  assert.equal(env.BTC_POOL_RELAY_GATEWAY_KEY, undefined, 'the key is not left in the environment');
  assert.ok(logs.some((l) => /private route for the relayer is on at POST \/sealed/.test(l)));
  const s2 = http.createServer(h); await new Promise((r) => s2.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${s2.address().port}`;
  const direct1 = await realFetch(`${base}/btc-pool/relay/info`); assert.equal(direct1.status, 200, 'the direct route still answers');
  assert.equal((await realFetch(`${base}/anything`)).status, 418, 'and the rest of the service');
  const sl = await sealRequest(pub, { method: 'GET', path: '/btc-pool/relay/info' });
  const r = await realFetch(`${base}/sealed`, { method: 'POST', headers: { 'content-type': 'application/octet-stream', 'cf-connecting-ip': '198.51.100.7', 'x-tacit-sender': 'a1b2c3d4e5f6' }, body: sl.bytes });
  assert.equal(r.status, 200); const out = await sl.open(new Uint8Array(await r.arrayBuffer())); assert.equal(out.status, 200);
  assert.deepEqual(JSON.parse(Buffer.from(out.body).toString()).fees, { [ASSET]: '10' });
  const refused = await sealRequest(pub, { method: 'POST', path: '/btc-pool/relay/flush', body: {} });
  const r2 = await realFetch(`${base}/sealed`, { method: 'POST', body: refused.bytes, headers: { 'content-type': 'application/octet-stream' } });
  assert.equal((await refused.open(new Uint8Array(await r2.arrayBuffer()))).status, 403);
  // without the key nothing is mounted
  const env2 = { ...env, BTC_POOL_RELAYER_BTC_KEY: Buffer.from(BTC_KEY).toString('hex'), BTC_POOL_RELAYER_POOL_SEED: 'cd'.repeat(32) }; delete env2.BTC_POOL_RELAY_GATEWAY_KEY;
  const h2 = await withRelayer((req, res) => { res.writeHead(418); res.end(); }, { ix, store: null, verifier: { enabled: true }, network: 'signet', esploraBases: 'http://127.0.0.1:9', log() {}, env: env2 });
  const s3 = http.createServer(h2); await new Promise((r2_) => s3.listen(0, '127.0.0.1', r2_));
  assert.equal((await realFetch(`http://127.0.0.1:${s3.address().port}/sealed`, { method: 'POST', body: sl.bytes })).status, 418, 'no key, no gateway');
  s2.close(); s3.close();
});

srv.close(); globalThis.fetch = realFetch;
console.log(`\n${n} checks passed`);
process.exit(0);
