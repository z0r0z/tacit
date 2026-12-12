#!/usr/bin/env node
// The two-explorer lock read (/chain/main/lock/<txid>, worker/src/index.js handleChainMainLock) through the API's private route (server/sealed-api.mjs): it is carried on the explorer allowance, it counts as two reads there
// (it asks two explorers), and only that one path is carried. Run: node tests/server-sealed-lock-cost.test.mjs
import assert from 'node:assert/strict';
import http from 'node:http';
import { createTacitServer } from '../server/harness.mjs';
import { makeApiSealed, API_CARRIED } from '../server/sealed-api.mjs';
import { newGatewayKey, gatewayKeys, sealRequest } from '../dapp/sealed-request.js';

process.env.TRUST_PROXY = '1';
let n = 0;
const check = async (name, fn) => { await fn(); n++; console.log(`ok - ${name}`); };
const secret = newGatewayKey(), PUB = Buffer.from(gatewayKeys(secret).pub).toString('hex');
const seen = [];
const workerModule = { fetch: async (req) => { const u = new URL(req.url); seen.push(u.pathname + u.search); return new Response('{}', { headers: { 'content-type': 'application/json' } }); } };
const env = {};
let clockMs = 1_000_000;   // the allowance's own clock, frozen until it is moved
const sealed = makeApiSealed({ env, secret, forwarders: ['198.51.100.7'], ratePerMin: 2, bulkClock: () => clockMs });
const srv = createTacitServer({ workerModule, env, driver: { get: async () => null }, ctxFactory: { makeCtx: () => ({ waitUntil() {}, passThroughOnException() {} }), pending: new Set() }, sealed });
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const port = srv.address().port;
const raw = async (req, token) => {
  const sl = await sealRequest(PUB, req);
  const body = Buffer.from(sl.bytes);
  const r = await new Promise((resolve, reject) => {
    const q = http.request({ host: '127.0.0.1', port, path: '/sealed', method: 'POST', headers: { 'content-length': body.length, 'true-client-ip': '198.51.100.7', 'cf-connecting-ip': '198.51.100.7', 'x-tacit-sender': token } }, (res) => { const c = []; res.on('data', (d) => c.push(d)); res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(c) })); });
    q.on('error', reject); q.end(body);
  });
  if (r.status !== 200) return { http: r.status };
  const out = await sl.open(new Uint8Array(r.body));
  return { http: 200, status: out.status };
};
const hexid = (i) => i.toString(16).padStart(64, '0');
const lock = (i) => ({ method: 'GET', path: `/chain/main/lock/${hexid(i)}` });

await check('the lock read is carried, and a plain read of the same transaction is still its own path', async () => {
  seen.length = 0;
  assert.equal((await raw(lock(1), 'aaaaaaaaaaaa')).http, 200);
  assert.deepEqual(seen, [`/chain/main/lock/${hexid(1)}`]);
  assert.ok(API_CARRIED.some(([m, re]) => m === 'GET' && re.test(`/chain/main/lock/${hexid(1)}`)));
});

await check('only that path is carried: another method, uppercase hex, a short id and a path past it are not', async () => {
  seen.length = 0;
  for (const bad of [{ method: 'POST', path: `/chain/main/lock/${hexid(2)}`, body: {} }, { method: 'GET', path: `/chain/main/lock/${hexid(2).toUpperCase().replace(/X/g, 'x')}`.replace(/[0-9]/g, 'A') }, { method: 'GET', path: `/chain/main/lock/${hexid(2).slice(1)}` }, { method: 'GET', path: `/chain/main/lock/${hexid(2)}/0` }, { method: 'GET', path: '/chain/main/lock' }]) {
    const r = await raw(bad, 'bbbbbbbbbbbb');
    assert.ok(r.http !== 200 || r.status === 403 || r.status === 404, `${bad.method} ${bad.path.slice(0, 40)}: ${JSON.stringify(r)}`);
  }
  assert.deepEqual(seen, [], 'none reached the API');
});

await check('a lock read costs two of the sender\'s explorer allowance (30): 15 pass and the 16th is refused, and a plain read costs one', async () => {
  const codes = [];
  for (let i = 0; i < 17; i++) codes.push((await raw(lock(100 + i), 'cccccccccccc')).http);
  assert.deepEqual(codes.slice(0, 15), Array(15).fill(200), codes.join());
  assert.equal(codes[15], 429, 'the sixteenth is over 30 reads: ' + codes.join());
  clockMs += 1000;   // one token a second refills
  assert.equal((await raw(lock(300), 'cccccccccccc')).http, 429, 'one second gives back one read, and a lock read needs two');
  assert.equal((await raw({ method: 'GET', path: `/chain/main/tx/${hexid(301)}` }, 'cccccccccccc')).http, 200, 'a plain read needs one');
  clockMs += 2000;
  assert.equal((await raw(lock(302), 'cccccccccccc')).http, 200, 'two seconds give back two');
});

srv.close();
console.log(`\n${n} checks passed`);
process.exit(0);
