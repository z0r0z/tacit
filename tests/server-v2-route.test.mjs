#!/usr/bin/env node
// The API's /v2/ road to the v2 node, through the real server harness and the private route: with V2_NODE_URL named, a direct and a sealed request for a wallet call reach the node
// (the node sees this service, and the caller only as the day's token address when a forwarder carried it); a leader call is not carried; with no node named /v2/ is not found
// (what the live API answers today). Run: node tests/server-v2-route.test.mjs
import assert from 'node:assert/strict';
import http from 'node:http';
import { createTacitServer } from '../server/harness.mjs';
import { makeApiSealed, API_CARRIED } from '../server/sealed-api.mjs';
import { makeV2NodeProxy, V2_CARRIED, V2_CLIENT_HEADER } from '../server/v2-node.mjs';
import { newGatewayKey, gatewayKeys, sealRequest } from '../dapp/sealed-request.js';

process.env.TRUST_PROXY = '1';
let n = 0;
const check = async (name, fn) => { await fn(); n++; console.log(`ok - ${name}`); };

const secret = newGatewayKey(), PUB = Buffer.from(gatewayKeys(secret).pub).toString('hex');
const env = { TACIT_NODE_PROXY_SECRET: 'proxy-secret-for-test' };
const nodeCalls = [];
const fetchImpl = async (u, i) => {
  nodeCalls.push({ u, i });
  return new Response(JSON.stringify({ node: true, path: new URL(u).pathname }), { status: 200, headers: { 'content-type': 'application/json' } });
};
const workerModule = { fetch: async () => new Response(JSON.stringify({ error: 'not found' }), { status: 404, headers: { 'content-type': 'application/json' } }) };
const ctxFactory = { makeCtx: () => ({ waitUntil() {}, passThroughOnException() {} }), pending: new Set() };
const driver = { get: async () => null };
const start = async (v2) => {
  const sealed = makeApiSealed({ env, secret, forwarders: ['198.51.100.7'] });   // one per server: the gateway keeps the first handler it is given
  const srv = createTacitServer({ workerModule, env, driver, ctxFactory, sealed, v2 });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port;
  const send = (path, { method = 'GET', body, headers = {} } = {}) => new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, path, method, headers: { ...(body ? { 'content-length': body.length } : {}), ...headers } }, (res) => { const c = []; res.on('data', (d) => c.push(d)); res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(c) })); });
    r.on('error', reject); r.end(body);
  });
  const ask = async (req, { from = '198.51.100.7', token = null } = {}) => {
    const sl = await sealRequest(PUB, req);
    const r = await send('/sealed', { method: 'POST', body: Buffer.from(sl.bytes), headers: { 'true-client-ip': from, ...(token ? { 'x-tacit-sender': token } : {}) } });
    assert.equal(r.status, 200, `the envelope was taken (${r.status})`);
    const out = await sl.open(new Uint8Array(r.body));
    return { status: out.status, body: out.body.length ? JSON.parse(Buffer.from(out.body).toString()) : null };
  };
  return { srv, send, ask };
};

await check('with no node named, /v2/ is not found (the live API today)', async () => {
  const { srv, send, ask } = await start(null);
  const r = await send('/v2/state');
  assert.equal(r.status, 404);
  const s = await ask({ method: 'GET', path: '/v2/state' }, { token: 'a1b2c3d4e5f6' });
  assert.equal(s.status, 404, 'and through the private route too');
  srv.close();
});

const v2 = makeV2NodeProxy({ url: 'https://node.test', env, fetchImpl, peers: [] });
const { srv, send, ask } = await start(v2);

await check('a direct read reaches the node with the proxy secret and the caller header', async () => {
  nodeCalls.length = 0;
  const r = await send('/v2/fee', { headers: { 'true-client-ip': '203.0.113.9' } });
  assert.equal(r.status, 200); assert.equal(JSON.parse(r.body).path, '/fee');
  assert.equal(nodeCalls[0].u, 'https://node.test/fee');
  assert.equal(nodeCalls[0].i.headers['x-tacit-proxy'], 'proxy-secret-for-test');
  assert.ok(nodeCalls[0].i.headers[V2_CLIENT_HEADER]);
});

await check('a sealed read and a sealed spend reach the node, which sees the token address and never the forwarder', async () => {
  nodeCalls.length = 0;
  const a = await ask({ method: 'GET', path: '/v2/state' }, { token: 'a1b2c3d4e5f6' });
  assert.equal(a.status, 200, JSON.stringify(a)); assert.equal(a.body.path, '/state');
  const payload = { payload: '0xaa' };
  const b = await ask({ method: 'POST', path: '/v2/spend'  , body: payload }, { token: 'a1b2c3d4e5f6' });
  assert.equal(b.status, 200); assert.equal(b.body.path, '/spend');
  assert.deepEqual(nodeCalls.map((c) => c.u), ['https://node.test/state', 'https://node.test/spend']);
  assert.equal(String(nodeCalls[1].i.body), JSON.stringify(payload), 'the spend body arrives whole');
  for (const c of nodeCalls) {
    const who = c.i.headers[V2_CLIENT_HEADER];
    assert.ok(who.startsWith('fd00:a1b2:c3d4:e5f6'), `the node counts the token address (${who})`);
    assert.ok(!JSON.stringify(c).includes('198.51.100.7'), 'the forwarder is not sent to the node');
  }
});

await check('a leader call and a wrong method are not carried', async () => {
  nodeCalls.length = 0;
  for (const [method, path] of [['POST', '/v2/build'], ['POST', '/v2/landed'], ['POST', '/v2/fee'], ['GET', '/v2/mempool'], ['GET', '/v2/notes'], ['GET', '/v2/spend']]) {
    const r = await ask({ method, path, body: method === 'POST' ? {} : undefined }, { token: 'a1b2c3d4e5f6' });
    assert.notEqual(r.status, 200, `${method} ${path} is not served`);
    const d = await send(path, { method, body: method === 'POST' ? Buffer.from('{}') : undefined });
    assert.equal(d.status, 404, `${method} ${path} direct is not found`);
  }
  assert.equal(nodeCalls.length, 0, 'the node was never called');
});

await check('every wallet call the dapp route lists (dapp/private-route.js, starfish-spec) is in the API list', () => {
  for (const [m, path] of [['GET', '/v2/fee'], ['GET', '/v2/state'], ['GET', '/v2/blocks'], ['GET', '/v2/deposits'], ['GET', '/v2/pending-notes'], ['GET', '/v2/exodus'], ['GET', '/v2/receipt/abc'], ['GET', '/v2/address/0x00'], ['GET', '/v2/register/0x00'], ['POST', '/v2/spend'], ['POST', '/v2/forced'], ['POST', '/v2/address'], ['POST', '/v2/register']]) {
    assert.ok(API_CARRIED.some(([mm, re]) => mm === m && re.test(path)), `${m} ${path}`);
    assert.ok(V2_CARRIED.some(([mm, re]) => mm === m && re.test(path)));
  }
});

srv.close();
console.log(`\n${n} checks passed`);
process.exit(0);
