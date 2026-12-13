#!/usr/bin/env node
// The relay API's private route (server/sealed-api.mjs) through the real server harness: a sealed request is answered by the API's handler, counted under an address made from the
// forwarder's token (never a real one), believed only from a listed forwarder, and limited to what a page asks of the relay. Run: node tests/server-sealed-api.test.mjs
import assert from 'node:assert/strict';
import http from 'node:http';
import { createTacitServer } from '../server/harness.mjs';
import { makeApiSealed, senderAddress, API_CARRIED, ROAD_WRITERS } from '../server/sealed-api.mjs';
import { Readable } from 'node:stream';
import { newGatewayKey, gatewayKeys, sealRequest } from '../dapp/sealed-request.js';

process.env.TRUST_PROXY = '1';
let n = 0;
// the network (first 64 bits) an IPv6 address is counted by, however it is written
const net = (ip) => String(ip).split(':').slice(0, 4).map((g) => parseInt(g || '0', 16)).join(':');
const check = async (name, fn) => { await fn(); n++; console.log(`ok - ${name}`); };

const secret = newGatewayKey(), PUB = Buffer.from(gatewayKeys(secret).pub).toString('hex');
const seen = [];
const workerModule = { fetch: async (req) => { const u = new URL(req.url); seen.push({ path: u.pathname + u.search, ip: req.headers.get('CF-Connecting-IP') }); return new Response(JSON.stringify({ ok: true, path: u.pathname, ip: req.headers.get('CF-Connecting-IP') }), { headers: { 'content-type': 'application/json' } }); } };
const env = {};
const sealed = makeApiSealed({ env, secret, forwarders: ['198.51.100.7'], log: (m) => console.log('LOG', m) });
const ctxFactory = { makeCtx: () => ({ waitUntil() {}, passThroughOnException() {} }), pending: new Set() };
const driver = { get: async () => null };
const srv = createTacitServer({ workerModule, env, driver, ctxFactory, sealed });
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const port = srv.address().port;

const post = (path, body, headers) => new Promise((resolve, reject) => {
  const r = http.request({ host: '127.0.0.1', port, path, method: 'POST', headers: { 'content-length': body.length, ...headers } }, (res) => { const c = []; res.on('data', (d) => c.push(d)); res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(c) })); });
  r.on('error', reject); r.end(body);
});
const get = (path, headers = {}) => new Promise((resolve, reject) => { http.get({ host: '127.0.0.1', port, path, headers }, (res) => { const c = []; res.on('data', (d) => c.push(d)); res.on('end', () => resolve({ status: res.statusCode, body: String(Buffer.concat(c)) })); }).on('error', reject); });
// a sealed request, as a forwarder passes it on (`from` is the forwarder's address as the edge reports it)
const ask = async (req, { from = '198.51.100.7', token = null } = {}) => {
  const sl = await sealRequest(PUB, req);
  const r = await post('/sealed', Buffer.from(sl.bytes), { 'true-client-ip': from, ...(token ? { 'x-tacit-sender': token } : {}) });
  assert.equal(r.status, 200, `the envelope was taken (${r.status} ${String(r.body).slice(0, 80)})`);
  const out = await sl.open(new Uint8Array(r.body));
  return { status: out.status, body: out.body.length ? JSON.parse(Buffer.from(out.body).toString()) : null };
};

await check('a carried request is answered, and the API counts it under an address made from the token', async () => {
  seen.length = 0;
  const r = await ask({ method: 'GET', path: '/confidential/quote?asset=cETH&amountWei=1000' }, { token: 'a1b2c3d4e5f6' });
  assert.equal(r.status, 200); assert.equal(r.body.ok, true);
  assert.equal(seen[0].path, '/confidential/quote?asset=cETH&amountWei=1000');
  assert.equal(seen[0].ip, 'fd00:a1b2:c3d4:e5f6::/64', 'the worker saw the token\'s address, as the /64 it counts an IPv6 caller by');
  assert.ok(!JSON.stringify(seen).includes('198.51.100.7'), 'and not the forwarder\'s');
});

await check('two tokens are two senders, one token is one sender', async () => {
  seen.length = 0;
  for (const t of ['111111111111', '111111111111', '222222222222']) await ask({ method: 'GET', path: '/confidential/relay' }, { token: t });
  assert.equal(seen[0].ip, seen[1].ip); assert.notEqual(seen[0].ip, seen[2].ip);
  assert.equal(senderAddress('111111111111'), 'fd00:1111:1111:1111::1');
});

await check('a token is believed only from a listed forwarder; anyone else is counted under the address they came from', async () => {
  seen.length = 0;
  await ask({ method: 'GET', path: '/confidential/relay' }, { from: '203.0.113.9', token: 'abcdefabcdef' });
  assert.equal(seen[0].ip, '203.0.113.9', 'a forged token changed nothing');
  await ask({ method: 'GET', path: '/confidential/relay' }, { from: '198.51.100.7', token: 'not-a-token' });
  assert.equal(seen[1].ip, '198.51.100.7', 'a listed forwarder with a bad token is its own address');
  await ask({ method: 'GET', path: '/confidential/relay' }, { from: '198.51.100.7' });
  assert.equal(seen[2].ip, '198.51.100.7', 'and with none');
});

// an envelope as the Nostr road hands it over (worker-relay/src/lib/evm-pool-keeper-nostr.js runTake): from 127.0.0.9, no sender
const viaRoad = async (reqs) => {
  const sl = await sealRequest(PUB, reqs);
  const bytes = Buffer.from(sl.bytes), rq = Readable.from([bytes]);
  rq.method = 'POST'; rq.url = '/sealed'; rq.headers = { 'content-length': String(bytes.length) }; rq.socket = { remoteAddress: '127.0.0.9' };
  const body = await new Promise((resolve) => { const c = []; sealed(rq, { headersSent: false, setHeader() {}, writeHead() { this.headersSent = true; }, write(d) { c.push(Buffer.from(d)); }, end(d) { if (d) c.push(Buffer.from(d)); resolve(Buffer.concat(c)); } }, srv.handle); });
  return sl.open(new Uint8Array(body));
};
const pooled = ROAD_WRITERS.map(net);

await check('on the Nostr road a request that changes state is counted under one of a few shared addresses, taken in turn', async () => {
  seen.length = 0;
  const writes = [['/confidential/submit', { type: 'swap', op: {} }], ['/prover/pool/hold', {}], ['/shop/order', {}], ['/confidential/landed', {}], ['/confidential/arm', {}]];
  for (let i = 0; i < 2; i++) for (const [path, body] of writes) await viaRoad({ method: 'POST', path, body });
  assert.equal(seen.length, 10);
  assert.ok(seen.every((x) => pooled.includes(net(x.ip))), seen.map((x) => x.ip).join(' '));
  assert.equal(new Set(seen.map((x) => net(x.ip))).size, ROAD_WRITERS.length, 'every shared address is used, and no others');
  assert.ok(!seen.some((x) => /127\.0\.0\.(1|9)/.test(x.ip)));
});

await check('on the Nostr road a read stays counted under an address of its own, also inside a batch with a write', async () => {
  seen.length = 0;
  for (let i = 0; i < 6; i++) await viaRoad({ method: 'GET', path: '/confidential/relay' });
  await viaRoad([{ method: 'GET', path: '/confidential/relay' }, { method: 'POST', path: '/confidential/submit', body: { type: 'swap', op: {} } }]);
  const reads = seen.filter((x) => x.path === '/confidential/relay').map((x) => x.ip), write = seen.find((x) => x.path === '/confidential/submit').ip;
  assert.equal(reads.length, 7); assert.equal(new Set(reads).size, 7, 'seven reads, seven addresses');
  assert.ok(reads.every((ip) => /^fd00:/.test(ip) && !pooled.includes(net(ip))), reads.join(' '));
  assert.ok(pooled.includes(net(write)));
});

await check('off the road a write is counted as before: the forwarder\'s token, or the address it came from', async () => {
  seen.length = 0;
  await ask({ method: 'POST', path: '/confidential/submit', body: { type: 'swap', op: {} } }, { token: '444444444444' });
  await ask({ method: 'POST', path: '/confidential/submit', body: { type: 'swap', op: {} } }, { from: '203.0.113.9' });
  assert.equal(seen[0].ip, 'fd00:4444:4444:4444::/64'); assert.equal(seen[1].ip, '203.0.113.9');
});

await check('a submission is carried with its body, and what the relay\'s own services call is not carried', async () => {
  seen.length = 0;
  const sub = await ask({ method: 'POST', path: '/confidential/submit', body: { type: 'swap', op: {} } }, { token: '333333333333' });
  assert.equal(sub.status, 200); assert.equal(seen[0].path, '/confidential/submit');
  for (const [m, p] of [['GET', '/confidential/job'], ['POST', '/confidential/ack'], ['POST', '/confidential/refresh'], ['GET', '/confidential/queue'], ['GET', '/stats'], ['GET', '/prover/pool/stats'], ['POST', '/confidential/requeue'], ['POST', '/confidential/stage']]) {
    const r = await ask({ method: m, path: p, ...(m === 'POST' ? { body: {} } : {}) }, { token: '333333333333' });
    assert.equal(r.status, 403, `${m} ${p}`);
  }
  assert.equal(seen.length, 1, 'none of those reached the handler');
});

await check('a request that is not sealed goes to the handler as it always did, and /sealed/key is public', async () => {
  seen.length = 0;
  const r = await get('/stats', { 'true-client-ip': '203.0.113.5' });
  assert.equal(r.status, 200); assert.equal(JSON.parse(r.body).ip, '203.0.113.5');
  const k = await get('/sealed/key');
  assert.equal(k.status, 200);
});

await check('the carried list is a page\'s side of the relay, and nothing with a box token', () => {
  const text = API_CARRIED.map(([m, re]) => `${m} ${re.source}`).join(' ');
  for (const bad of ['ack', 'job', 'queue', 'refresh', 'requeue', 'wake', 'ledger', 'stage']) assert.ok(!new RegExp(`confidential\\\\/[^ ]*\\b${bad}\\b`).test(text.replace(/\(status\|quote\|relay\|open\|index\|armed\)/, '')), `${bad} is not carried`);
});

// The explorer reads (a history walked a page at a time) have an allowance of their own, so a few walks cannot leave the relay's writes refused. A small ratePerMin makes the limits reachable.
{
  const sealed2 = makeApiSealed({ env, secret, forwarders: ['198.51.100.7'], ratePerMin: 1 });
  const srv2 = createTacitServer({ workerModule, env, driver, ctxFactory, sealed: sealed2 });
  await new Promise((r) => srv2.listen(0, '127.0.0.1', r));
  const port2 = srv2.address().port;
  const raw = async (req, token) => {
    const sl = await sealRequest(PUB, req);
    const body = Buffer.from(sl.bytes);
    const r = await new Promise((resolve, reject) => {
      const q = http.request({ host: '127.0.0.1', port: port2, path: '/sealed', method: 'POST', headers: { 'content-length': body.length, 'true-client-ip': '198.51.100.7', 'cf-connecting-ip': '198.51.100.7', 'x-tacit-sender': token } }, (res) => { const c = []; res.on('data', (d) => c.push(d)); res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(c) })); });
      q.on('error', reject); q.end(body);
    });
    if (r.status !== 200) return { http: r.status };
    const out = await sl.open(new Uint8Array(r.body));
    return { http: 200, status: out.status };
  };
  const hist = (i) => ({ method: 'GET', path: `/chain/main/scripthash/${i.toString(16).padStart(64, '0')}/txs` });
  const write = { method: 'POST', path: '/confidential/landed', body: {} };

  await check('a sender who walks histories runs out of the explorer allowance, and the relay\'s writes through the same forwarder still go', async () => {
    const codes = [];
    for (let i = 0; i < 40; i++) codes.push((await raw(hist(i), 'aaaaaaaaaaaa')).http);
    assert.ok(codes.slice(0, 10).every((c) => c === 200), 'the first reads pass: ' + codes.join());
    assert.ok(codes.includes(429), 'then the sender is limited: ' + codes.join());
    for (let i = 0; i < 5; i++) assert.equal((await raw(write, 'bbbbbbbbbbbb')).http, 200, 'a write from the same forwarder is not refused');
  });

  await check('the allowance is per sender: another sender\'s walk is not held up by the first', async () => {
    assert.equal((await raw(hist(900), 'cccccccccccc')).http, 200);
    assert.equal((await raw(hist(901), 'aaaaaaaaaaaa')).http, 429, 'the first is still limited');
  });

  await check('an envelope with a write in it is counted as before, whatever else it holds', async () => {
    const sl = await sealRequest(PUB, [hist(1), write]);
    const body = Buffer.from(sl.bytes);
    const r = await new Promise((resolve, reject) => {
      const q = http.request({ host: '127.0.0.1', port: port2, path: '/sealed', method: 'POST', headers: { 'content-length': body.length, 'true-client-ip': '198.51.100.7', 'cf-connecting-ip': '198.51.100.7', 'x-tacit-sender': 'aaaaaaaaaaaa' } }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
      q.on('error', reject); q.end(body);
    });
    assert.equal(r, 200);
  });
  srv2.close();
}

// A batch of explorer reads is counted for each read it holds, not as one request, and is carried only as the one path.
{
  // the explorer allowance: a burst of 30 for one sender, 60 for all. The two buckets run on a clock of the test's own (frozen until it is moved), so what has refilled never depends on how long a request took.
  let clockMs = 1_000_000;
  const sealed3 = makeApiSealed({ env, secret, forwarders: ['198.51.100.7'], ratePerMin: 2, bulkClock: () => clockMs });
  const srv3 = createTacitServer({ workerModule, env, driver, ctxFactory, sealed: sealed3 });
  await new Promise((r) => srv3.listen(0, '127.0.0.1', r));
  const port3 = srv3.address().port;
  const raw3 = async (req, token) => {
    const sl = await sealRequest(PUB, req);
    const body = Buffer.from(sl.bytes);
    const r = await new Promise((resolve, reject) => {
      const q = http.request({ host: '127.0.0.1', port: port3, path: '/sealed', method: 'POST', headers: { 'content-length': body.length, 'true-client-ip': '198.51.100.7', 'cf-connecting-ip': '198.51.100.7', 'x-tacit-sender': token } }, (res) => { const c = []; res.on('data', (d) => c.push(d)); res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(c) })); });
      q.on('error', reject); q.end(body);
    });
    if (r.status !== 200) return { http: r.status };
    const out = await sl.open(new Uint8Array(r.body));
    return { http: 200, status: out.status };
  };
  const hexid = (i) => i.toString(16).padStart(64, '0');
  const batchOf = (k, from = 0) => ({ method: 'POST', path: '/chain/main/batch', body: { paths: Array.from({ length: k }, (_, i) => `/chain/main/tx/${hexid(from + i)}`) } });

  await check('a batch is counted for each path it holds: 20 reads then 20 more run out of an allowance of 30, and 10 more still fit', async () => {
    assert.equal((await raw3(batchOf(20), 'eeeeeeeeeeee')).http, 200);
    assert.equal((await raw3(batchOf(20, 100), 'eeeeeeeeeeee')).http, 429, 'a batch bigger than what is left is refused');
    assert.equal((await raw3(batchOf(10, 200), 'eeeeeeeeeeee')).http, 200, 'one that fits is not');
    assert.equal((await raw3({ method: 'GET', path: `/chain/main/tx/${hexid(300)}` }, 'eeeeeeeeeeee')).http, 429, 'and the allowance is spent');
    clockMs += 3000;   // 1 a second refills
    assert.equal((await raw3(batchOf(4, 500), 'eeeeeeeeeeee')).http, 429, 'three seconds give back 3 reads, not 4');
    assert.equal((await raw3(batchOf(3, 600), 'eeeeeeeeeeee')).http, 200, 'and 3 fit');
  });
  await check('the API\'s own note index and archive reads use the explorer allowance, not the one a relay write needs', async () => {
    const notes = (i) => ({ method: 'GET', path: `/chain/tac/notes?network=mainnet&address=bc1q${String(i).padStart(30, '0')}` });
    const anc = (i) => ({ method: 'POST', path: '/chain/tac/ancestry?network=mainnet', body: { txids: [hexid(i)] } });
    clockMs += 120_000;   // both buckets are full again
    const codes = [];
    for (let i = 0; i < 16; i++) codes.push((await raw3(notes(i), 'hhhhhhhhhhhh')).http, (await raw3(anc(i), 'hhhhhhhhhhhh')).http);
    assert.ok(codes.slice(0, 30).every((c) => c === 200), codes.join());
    assert.deepEqual(codes.slice(30), [429, 429], 'the sender\'s explorer allowance of 30 is what they spend');
    assert.equal((await raw3({ method: 'GET', path: `/chain/main/tx/${hexid(700)}` }, 'hhhhhhhhhhhh')).http, 429, 'the same allowance the explorer reads use');
    const write = { method: 'POST', path: '/confidential/landed', body: {} };
    for (let i = 0; i < 6; i++) assert.equal((await raw3(write, 'iiiiiiiiiiii')).http, 200, 'a write from the same forwarder is not refused');
  });
  await check('the allowance is the sender\'s: another sender\'s batch is not held up', async () => {
    assert.equal((await raw3(batchOf(10, 400), 'ffffffffffff')).http, 200);
  });
  await check('a batch is carried at that one path, by POST', async () => {
    clockMs += 120_000;
    seen.length = 0;
    for (const bad of [{ method: 'GET', path: '/chain/main/batch' }, { method: 'POST', path: '/chain/main/batch/x', body: { paths: [] } }, { method: 'POST', path: '/chain/main/batches', body: { paths: [] } }, { method: 'POST', path: `/chain/main/tx/${hexid(1)}`, body: { paths: [] } }]) {
      const r = await raw3(bad, 'gggggggggggg');
      assert.equal(r.status, 403, `${bad.method} ${bad.path}`);
    }
    assert.equal(seen.length, 0, 'none reached the API');
    const good = await raw3(batchOf(2, 900), 'gggggggggggg');
    assert.equal(good.status, 200);
    assert.equal(seen.at(-1).path, '/chain/main/batch');
  });
  await check('the lists the page and the worker use carry the batch path too', () => {
    assert.ok(API_CARRIED.some(([m, re]) => m === 'POST' && re.test('/chain/main/batch') && !re.test('/chain/main/batch/x') && !re.test('/chain/main/batchx')));
  });
  srv3.close();
}

srv.close();
console.log(`\n${n} checks passed`);
process.exit(0);
