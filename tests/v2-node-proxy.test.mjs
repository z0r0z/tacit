// The v2 node proxy (server/v2-node.mjs): what it carries, and the hand-on of a posted spend to peer nodes (V2_PEER_NODES).
//   node tests/v2-node-proxy.test.mjs
import assert from 'node:assert';
import { Readable } from 'node:stream';
import { makeV2NodeProxy, peerBases, V2_CLIENT_HEADER } from '../server/v2-node.mjs';

assert.deepStrictEqual(peerBases('https://a.example.com, http://b.example.com, https://1.2.3.4, https://u:p@c.example.com, https://a.example.com/x, junk, https://d.example.org'),
  ['https://a.example.com', 'https://d.example.org'], 'https origins on DNS names only, once each');
assert.deepStrictEqual(peerBases(''), []);
assert.strictEqual(makeV2NodeProxy({ url: '' }), null, 'no node, no proxy');

const run = async ({ method, url, body, status = 200, peers, env = { TACIT_NODE_PROXY_SECRET: 'sekrit' }, peerFails = false }) => {
  const calls = [];
  const fetchImpl = async (u, i) => {
    calls.push({ u, i });
    if (u.startsWith('https://peer') && peerFails) throw new Error('down');
    return new Response('{"id":"x"}', { status: u.startsWith('https://node') ? status : 200, headers: { 'content-type': 'application/json' } });
  };
  const proxy = makeV2NodeProxy({ url: 'https://node.example.com', env, fetchImpl, peers });
  const req = Object.assign(Readable.from(body ? [Buffer.from(body)] : []), { method, url, headers: { 'x-forwarded-for': '203.0.113.9' }, socket: { remoteAddress: '203.0.113.9' } });
  const out = { code: 0, body: '' };
  const res = { writeHead: (c) => { out.code = c; }, end: (b) => { out.body = String(b || ''); } };
  await proxy(req, res);
  await new Promise((r) => setTimeout(r, 20));
  return { out, calls };
};

{
  const { out, calls } = await run({ method: 'POST', url: '/v2/spend', body: '{"payload":"aa"}', peers: ['https://peer1.example.com', 'https://peer2.example.com'] });
  assert.strictEqual(out.code, 200);
  assert.deepStrictEqual(calls.map((c) => c.u), ['https://node.example.com/spend', 'https://peer1.example.com/spend', 'https://peer2.example.com/spend'], 'the node first, then each peer');
  assert.strictEqual(calls[0].i.headers['x-tacit-proxy'], 'sekrit', 'the node gets the proxy secret');
  for (const c of calls.slice(1)) {
    assert.strictEqual(String(c.i.body), '{"payload":"aa"}', 'a peer gets the same spend');
    assert.strictEqual(c.i.headers['x-tacit-proxy'], undefined, 'a peer never gets the proxy secret');
    assert.ok(c.i.headers[V2_CLIENT_HEADER], 'a peer tells callers apart by the same header');
    assert.ok(!JSON.stringify(c.i.headers).includes('sekrit'));
  }
}
{
  const { out, calls } = await run({ method: 'POST', url: '/v2/spend', body: '{"payload":"aa"}', status: 400, peers: ['https://peer1.example.com'] });
  assert.strictEqual(out.code, 400);
  assert.strictEqual(calls.length, 1, 'a spend the node refused is not handed on');
}
{
  const { out, calls } = await run({ method: 'POST', url: '/v2/spend', body: '{"payload":"aa"}', peers: ['https://peer1.example.com'], peerFails: true });
  assert.strictEqual(out.code, 200, 'a peer that is down changes nothing for the caller');
  assert.strictEqual(calls.length, 2);
}
for (const [method, url] of [['GET', '/v2/fee'], ['POST', '/v2/forced'], ['POST', '/v2/address'], ['GET', '/v2/state']]) {
  const { calls } = await run({ method, url, body: method === 'POST' ? '{}' : undefined, peers: ['https://peer1.example.com'] });
  assert.strictEqual(calls.length, 1, `${method} ${url} is not handed on`);
}
{
  const { out, calls } = await run({ method: 'POST', url: '/v2/build', body: '{}', peers: ['https://peer1.example.com'] });
  assert.strictEqual(out.code, 404);
  assert.strictEqual(calls.length, 0, 'a leader route is not carried');
}
{
  const { calls } = await run({ method: 'POST', url: '/v2/spend', body: '{}', peers: undefined, env: { V2_PEER_NODES: 'https://envpeer.example.com' } });
  assert.deepStrictEqual(calls.map((c) => c.u), ['https://node.example.com/spend', 'https://envpeer.example.com/spend'], 'V2_PEER_NODES names them');
}
// the path is what is forwarded: a dot segment as an id would be resolved away by the address the node is asked at (`/receipt/..` is the node's `/`), so none is carried; no
// encoded or odd form of one gets through either, and a query cannot turn into a path or a fragment
for (const [method, url] of [
  ['GET', '/v2/receipt/..'], ['GET', '/v2/receipt/.'], ['GET', '/v2/address/..'], ['GET', '/v2/register/..'], ['GET', '/v2/receipt/%2e%2e'], ['GET', '/v2/receipt/%2E%2E'], ['GET', '/v2/receipt/..%2fbuild'],
  ['GET', '/v2/receipt/../build'], ['GET', '/v2/receipt/..\\build'], ['GET', '/v2//state'], ['GET', '//v2/state'], ['GET', '/v2/state/'], ['GET', '/v2/receipt/'], ['GET', '/v2/receipt//x'],
  ['GET', '/v2/receipt/.hidden'], ['GET', '/v2/receipt/a/..'], ['GET', '/v2/state/..'], ['GET', '/v2/state;x'], ['GET', '/v2/fee#/../build'], ['GET', '/v2/state?x=1#/../build'],
  ['POST', '/v2/spend/..'], ['POST', '/v2/spend/../build'], ['POST', '/v2/%2e%2e/build'], ['GET', '/v2/receipt/' + 'a'.repeat(161)], ['GET', '/v2/RECEIPT/x'], ['PUT', '/v2/spend'],
]) {
  const { out, calls } = await run({ method, url, body: method === 'GET' ? undefined : '{}' });
  assert.strictEqual(out.code, 404, `${method} ${url}`);
  assert.strictEqual(calls.length, 0, `${method} ${url} reaches no node`);
}
// and what is carried keeps its path and its query exactly, and every address the node is asked at resolves to the path matched
for (const [method, url, want] of [
  ['GET', '/v2/receipt/' + 'ab'.repeat(32), '/receipt/' + 'ab'.repeat(32)], ['GET', '/v2/address/tacit2:' + 'cd'.repeat(32), '/address/tacit2:' + 'cd'.repeat(32)],
  ['GET', '/v2/receipt/a.b-c_d:e', '/receipt/a.b-c_d:e'], ['GET', '/v2/receipt/a..b', '/receipt/a..b'], ['GET', '/v2/register/0', '/register/0'], ['GET', '/v2/blocks?from=3&limit=100', '/blocks?from=3&limit=100'],
  ['GET', '/v2/exodus?position=5&nullifier=0x' + 'ab'.repeat(32), '/exodus?position=5&nullifier=0x' + 'ab'.repeat(32)], ['POST', '/v2/register', '/register'],
]) {
  const { out, calls } = await run({ method, url, body: method === 'POST' ? '{}' : undefined });
  assert.strictEqual(out.code, 200, `${method} ${url}`);
  assert.strictEqual(calls.length, 1);
  assert.strictEqual(calls[0].u, `https://node.example.com${want}`, `${method} ${url} is forwarded as it came`);
  assert.strictEqual(new URL(calls[0].u).pathname + new URL(calls[0].u).search, want, 'the address resolves to the path that was allowed');
}
// every route the sealed gateway carries for the node is held to the same list (it imports V2_CARRIED)
{
  const { V2_CARRIED } = await import('../server/v2-node.mjs');
  for (const url of ['/v2/receipt/..', '/v2/address/.', '/v2/register/..']) assert.ok(!V2_CARRIED.some(([m, re]) => m === 'GET' && re.test(url)), `${url} is not carried`);
  for (const url of ['/v2/receipt/ab', '/v2/address/tacit2:ab']) assert.ok(V2_CARRIED.some(([m, re]) => m === 'GET' && re.test(url)), `${url} is carried`);
}
// the beta's node has a path of its own: /v2-beta/ reaches it, /v2/ does not, and only the same calls are carried
{
  const { makeV2NodeProxy: make, V2_BETA_CARRIED } = await import('../server/v2-node.mjs');
  const asked = [];
  const proxy = make({ url: 'https://beta.example.com', prefix: '/v2-beta', env: {}, peers: [], fetchImpl: async (u) => { asked.push(u); return new Response('{}', { status: 200 }); } });
  const ask = async (url) => { let code; await proxy({ method: 'GET', url, headers: {}, socket: { remoteAddress: '203.0.113.9' }, resume() {} }, { writeHead(c) { code = c; }, end() {} }); return code; };
  assert.strictEqual(await ask('/v2-beta/state'), 200);
  assert.strictEqual(await ask('/v2-beta/blocks?from=0'), 200);
  assert.deepStrictEqual(asked, ['https://beta.example.com/state', 'https://beta.example.com/blocks?from=0']);
  for (const u of ['/v2/state', '/v2-beta/build', '/v2-beta/receipt/..']) assert.strictEqual(await ask(u), 404, u);
  assert.strictEqual(asked.length, 2);
  assert.ok(V2_BETA_CARRIED.every(([, re]) => re.source.includes('v2-beta')));
}
console.log('v2 node proxy: all passed');
