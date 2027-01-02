#!/usr/bin/env node
// The relay API over the private route, end to end: the page's apiFetch, a forwarder that adds a caller token, the real server harness with the API gateway, and a stand-in worker that
// records the address each request was counted under. Run: node tests/route-api.test.mjs
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFileSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Readable } from 'node:stream';
import { createTacitServer } from '../server/harness.mjs';
import { makeApiSealed, senderAddress, API_CARRIED, SWAP_LP_CARRIED } from '../server/sealed-api.mjs';
import { makeV2NodeProxy } from '../server/v2-node.mjs';
import { makeHttpServer } from '../fastbridge-lp/lib/http.mjs';
import { makeForwarder, senderToken } from '../worker-relay/src/lib/evm-pool-forwarder.js';
import { newGatewayKey, gatewayKeys } from '../dapp/sealed-request.js';

process.env.TRUST_PROXY = '1';
let n = 0;
const check = async (name, fn) => { await fn(); await quiet(); n++; console.log(`ok - ${name}`); };

const sealedUrl = pathToFileURL(new URL('../dapp/sealed-request.js', import.meta.url).pathname).href;
const source = readFileSync(new URL('../dapp/private-route.js', import.meta.url), 'utf8').replace(/\/sealed-request\.js\?cb=[A-Za-z0-9_-]+/, sealedUrl)
  .replace(/(from\s*)'\.\/([\w./-]+\.js)'/g, (m, f, p) => `${f}'${pathToFileURL(new URL(`../dapp/${p}`, import.meta.url).pathname).href}'`);      // (its relative imports, ./evm-pool-relays.js and any later one, are dapp/'s)
// (the page's own connection, which comes and goes: what private-route.js hears of it)
const ups = []; globalThis.addEventListener ??= (type, f) => { if (type === 'online') ups.push(f); };
const line = (up) => { Object.defineProperty(globalThis, 'navigator', { value: { onLine: up }, configurable: true, writable: true }); if (up) for (const f of ups) f(); };
const dir = mkdtempSync(join(tmpdir(), 'route-api-'));
writeFileSync(join(dir, 'private-route.mjs'), source);
const { ROUTE, apiFetch, nftFetch, ownFetch, NFT_DOWN, swapLpFetch, SWAP_LP_BASE, SWAP_LP_DOWN, btcPoolFetch, esploraFetch, esploraCarries, ESPLORA_DOWN, API_DIRECT_NO } = await import(pathToFileURL(join(dir, 'private-route.mjs')).href);

// the API: a real server harness with the gateway in front, and a worker that records what it was asked and who it counted it under
const apiKey = newGatewayKey(), PUB = Buffer.from(gatewayKeys(apiKey).pub).toString('hex');
const worker = [];
const workerModule = { fetch: async (req) => { const u = new URL(req.url); const body = req.method === 'POST' ? await req.text() : null; worker.push({ method: req.method, path: u.pathname + u.search, ip: req.headers.get('CF-Connecting-IP'), body });
  return new Response(u.pathname === '/confidential/quote' && u.searchParams.get('amountWei') === 'bad' ? '{"error":"bad amount"}' : '{"ok":true}', { status: u.searchParams.get('amountWei') === 'bad' ? 400 : 200, headers: { 'content-type': 'application/json' } }); } };
const env = {};
const sealed = makeApiSealed({ env, secret: apiKey, forwarders: ['127.0.0.1'] });
const srv = createTacitServer({ workerModule, env, driver: { get: async () => null }, ctxFactory: { makeCtx: () => ({ waitUntil() {}, passThroughOnException() {} }), pending: new Set() }, sealed });
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const API_DIRECT = `http://127.0.0.1:${srv.address().port}`;

// a forwarder in front of it, with the sender key
const SECRET = 'c'.repeat(64);
let fwd = makeForwarder({ gateways: { a: `${API_DIRECT}/sealed` }, senderSecret: SECRET, senderIds: ['a'], ratePerMin: 600 });
let callerIp = '203.0.113.7', forwarderUp = true, forwarderDelay = 0, dropReply = false, outageGate = null, blocked = 0; const direct = [];
const realFetch = globalThis.fetch;
// what the forwarder still has in hand: a read the page gave up on is carried all the same, and would be counted in the check after it
const inHand = new Set(), quiet = async () => { while (inHand.size) await Promise.allSettled([...inHand]); };
globalThis.fetch = (url, init) => { const p = carry(url, init); if (String(url) === 'https://f1.test/f/a') { inHand.add(p); const off = () => inHand.delete(p); p.then(off, off); } return p; };
const carry = async (url, init = {}) => {
  const u = String(url);
  if (u === 'https://f1.test/f/b') { blocked++; await outageGate; throw new Error('Bitcoin forwarder unavailable'); }
  if (u === 'https://f1.test/f/a') {
    if (!forwarderUp) { blocked++; if (outageGate) await outageGate; throw new Error('connection refused'); }
    if (forwarderDelay) await new Promise((r) => setTimeout(r, forwarderDelay));
    const bytes = Buffer.from(init.body);
    const req = Readable.from([bytes]); req.method = 'POST'; req.url = '/f/a'; req.headers = { 'content-length': String(bytes.length), 'x-forwarded-for': callerIp, origin: 'https://tacit.finance' }; req.socket = { remoteAddress: callerIp };
    return new Promise((resolve, reject) => { const chunks = []; let status = 200; fwd(req, { headersSent: false, setHeader() {}, writeHead(c) { status = c; }, write(d) { chunks.push(Buffer.from(d)); }, end(d) { if (dropReply) { reject(new Error('response lost after API accepted request')); return; } if (d) chunks.push(Buffer.from(d)); resolve(new Response(Buffer.concat(chunks), { status })); } }); });
  }
  if (u.startsWith('https://api.test') || u.startsWith('https://other.test')) { direct.push(u); return new Response('{"direct":true}', { status: 200, headers: { 'content-type': 'application/json' } }); }
  return realFetch(url, init);
};
Object.assign(ROUTE, { gateway: 'unused-but-set', forwarders: ['https://f1.test'], api: { url: 'https://api.test', id: 'a', gateway: PUB } });
ROUTE.gateway = Buffer.from(gatewayKeys(newGatewayKey()).pub).toString('hex');   // the relay key the page also names, so the route counts as available

let clock = 1e12;
const f = (o = {}) => apiFetch({ now: () => clock, ask: () => { throw new Error('asked'); }, ...o });
const day = Math.floor(Date.now() / 86_400_000);
const ipKey64 = (a) => a.replace(/::1$/, '').split(':').map((x) => x.replace(/^0+(?=.)/, '')).join(':') + '::/64';   // as the server counts an IPv6 caller: its /64, leading zeros dropped
const reset = () => { worker.length = 0; direct.length = 0; clock += 120_000; };

await check('a read of the relay goes through a forwarder, and the worker counts it under the caller\'s token, never an address', async () => {
  reset();
  const r = await f()('https://api.test/confidential/quote?asset=cETH&amountWei=1000');
  assert.equal(r.status, 200); assert.deepEqual(await r.json(), { ok: true });
  assert.equal(direct.length, 0, 'the API was not asked directly');
  assert.equal(worker[0].path, '/confidential/quote?asset=cETH&amountWei=1000');
  assert.equal(worker[0].ip, ipKey64(senderAddress(senderToken(SECRET, '203.0.113.7', day))), 'the address the worker counted is made from the token');
  const seenAnywhere = JSON.stringify(worker);
  assert.ok(!seenAnywhere.includes('203.0.113') && !seenAnywhere.includes('127.0.0.1') && !seenAnywhere.includes('tacit.finance'), 'no address and no origin reached the worker');
});

await check('a submission carries its body, and callers on one network are one sender, on two networks two', async () => {
  reset();
  callerIp = '203.0.113.7'; await f()('https://api.test/confidential/submit', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ type: 'swap', op: { x: 1 } }) });
  callerIp = '203.0.113.99'; await f()('https://api.test/confidential/status?id=0xaa');
  callerIp = '198.51.100.4'; await f()('https://api.test/confidential/status?id=0xbb');
  callerIp = '203.0.113.7';
  assert.deepEqual(JSON.parse(worker[0].body), { type: 'swap', op: { x: 1 } });
  assert.equal(worker[0].ip, worker[1].ip, 'the same /24');
  assert.notEqual(worker[0].ip, worker[2].ip, 'another network');
  assert.equal(direct.length, 0);
});

await check('an answer of the API\'s own, an error included, is the answer', async () => {
  reset();
  const r = await f()('https://api.test/confidential/quote?asset=cETH&amountWei=bad');
  assert.equal(r.status, 400); assert.deepEqual(await r.json(), { error: 'bad amount' });
  assert.equal(direct.length, 0, 'not sent again in the open');
});

await check('what is not on the carried list, and any other host, is fetched as it was', async () => {
  reset();
  await f()('https://api.test/stats?network=mainnet');
  await f()('https://api.test/confidential/ack', { method: 'POST', body: '{}' });
  await f()('https://other.test/confidential/quote?asset=cETH');
  assert.deepEqual(direct, ['https://api.test/stats?network=mainnet', 'https://api.test/confidential/ack', 'https://other.test/confidential/quote?asset=cETH']);
  assert.equal(worker.length, 0);
});

await check('when no forwarder answers the relay is still reached, and the road is left alone for a minute', async () => {
  reset(); forwarderUp = false; const g = f();
  const r = await g('https://api.test/confidential/relay');
  assert.equal(r.status, 200); assert.deepEqual(await r.json(), { direct: true });
  assert.equal(direct.length, 1);
  await g('https://api.test/confidential/relay'); await g('https://api.test/confidential/status?id=0x1');
  assert.equal(direct.length, 3, 'not tried through the road again within the minute');
  forwarderUp = true; clock += 61_000;
  assert.deepEqual(await (await g('https://api.test/confidential/relay')).json(), { ok: true }, 'and tried again after it');
});

await check('a write is never sent straight on its own: with no forwarder the person is asked, a "no" sends nothing, a "yes" holds for the visit', async () => {
  reset(); forwarderUp = false;
  const asked = [];
  const no = f({ ask: (t) => { asked.push(t); return false; } });
  const submit = () => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ type: 'swap' }) });
  await assert.rejects(no('https://api.test/confidential/submit', submit()), (e) => e.message === API_DIRECT_NO);
  await assert.rejects(no('https://api.test/confidential/submit', submit()), (e) => e.message === API_DIRECT_NO);
  assert.equal(asked.length, 1, 'not asked again while the road rests'); assert.equal(direct.length, 0, 'nothing went direct');
  const yes = f({ ask: (t) => { asked.push(t); return true; } });
  await yes('https://api.test/confidential/submit', submit()); await yes('https://api.test/confidential/submit', submit());
  assert.equal(asked.length, 2, 'asked once'); assert.equal(direct.length, 2);
  forwarderUp = true;
});

await check('pool v2\'s relayer reads that name what the person does (a spend\'s state, a quote, its terms) ask before they go straight, like a write', async () => {
  reset(); forwarderUp = false;
  const asked = [];
  const no = f({ ask: (t) => { asked.push(t); return false; } });
  const id = 'ab'.repeat(32);
  await assert.rejects(no(`https://api.test/pool-v2/relay/status?chain=1&id=${id}`), (e) => e.message === API_DIRECT_NO && e.routeDown);
  await assert.rejects(no('https://api.test/pool-v2/relay/quote', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"chainId":"1","to":"0x","asset":"1"}' }), (e) => e.message === API_DIRECT_NO);
  await assert.rejects(no('https://api.test/pool-v2/relay/info?chain=1'), (e) => e.message === API_DIRECT_NO);
  assert.equal(asked.length, 1, 'asked once while the road rests'); assert.equal(direct.length, 0, 'nothing went direct');
  // through the road again once it answers
  forwarderUp = true; clock += 61_000;
  const r = await no(`https://api.test/pool-v2/relay/status?chain=1&id=${id}`);
  assert.deepEqual(await r.json(), { ok: true }); assert.equal(direct.length, 0);
});

await check('a read the road failed does not send the next write straight: the write still tries the road', async () => {
  reset(); forwarderUp = false; const g = f();
  await g('https://api.test/confidential/relay');
  assert.equal(direct.length, 1, 'the read went direct');
  forwarderUp = true;
  const r = await g('https://api.test/confidential/submit', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"type":"swap"}' });
  assert.deepEqual(await r.json(), { ok: true }); assert.equal(direct.length, 1, 'the write went through the road within the read\'s pause');
  assert.equal(worker.at(-1).path, '/confidential/submit');
});

await check('a governance vote and a proposal go through the road, query and all', async () => {
  reset(); const id = 'ab'.repeat(32);
  await f()(`https://api.test/governance/proposal/${id}/vote?network=mainnet`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"kind":"private-chain","choice":0,"proofs":[]}' });
  await f()('https://api.test/governance/proposals?network=mainnet', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"kind":"public"}' });
  assert.deepEqual(worker.map((w) => w.path), [`/governance/proposal/${id}/vote?network=mainnet`, '/governance/proposals?network=mainnet']);
  assert.equal(direct.length, 0);
});

await check('a proof-pool wrap request and its result polls, and a bridge\'s Bitcoin step and its reads, go through the road, query and all', async () => {
  reset(); const claim = 'cd'.repeat(32);
  await f()('https://api.test/prover/pool/request', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"type":"wrap"}' });
  await f()('https://api.test/prover/pool/result?ids=j1,j2');
  await f()('https://api.test/crossout/relay?network=mainnet', { method: 'POST', headers: { 'content-type': 'application/json' }, body: `{"claimId":"0x${claim}"}` });
  await f()(`https://api.test/crossout/relay?claim=${claim}&network=mainnet`);
  await f()(`https://api.test/crossout/minted?asset=${claim}&claim=${claim}&network=mainnet`);
  await f()('https://api.test/reflection/eth-state/covers?block=123&network=mainnet');
  assert.deepEqual(worker.map((w) => `${w.method} ${w.path}`), ['POST /prover/pool/request', 'GET /prover/pool/result?ids=j1,j2', 'POST /crossout/relay?network=mainnet',
    `GET /crossout/relay?claim=${claim}&network=mainnet`, `GET /crossout/minted?asset=${claim}&claim=${claim}&network=mainnet`, 'GET /reflection/eth-state/covers?block=123&network=mainnet']);
  assert.equal(direct.length, 0);
  // the matching is anchored: a neighbour of a carried path is not carried
  await f()('https://api.test/crossout/relay/info?network=mainnet');
  await f()('https://api.test/prover/pool/requests');
  assert.equal(direct.length, 2); assert.equal(worker.length, 6);
});

await check('a read of a Bitcoin script or transaction goes through the road, and fails when the road does: it is never sent to the API or an explorer in the open', async () => {
  reset(); const h = 'ab'.repeat(32), t = 'cd'.repeat(32);
  const g = (o = {}) => esploraFetch({ now: () => clock, ask: () => { throw new Error('asked'); }, ...o });
  const r = await g()(`https://api.test/chain/main/scripthash/${h}/txs`);
  assert.equal(r.status, 200); assert.equal(direct.length, 0, 'not asked in the open');
  assert.equal(worker[0].path, `/chain/main/scripthash/${h}/txs`);
  assert.ok(!JSON.stringify(worker).includes('203.0.113'), 'no address reached the API');
  assert.equal(worker[0].ip, ipKey64(senderAddress(senderToken(SECRET, '203.0.113.7', day))), 'counted under the caller\'s token');
  await g()(`https://api.test/chain/main/tx/${t}`); await g()(`https://api.test/chain/main/address/bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq/utxo`);
  assert.equal(worker.length, 3); assert.equal(direct.length, 0);
  // the road fails: the read fails, quietly, and nothing goes direct, within the minute the road rests as well
  forwarderUp = false; reset(); const down = g();
  await assert.rejects(down(`https://api.test/chain/main/scripthash/${h}/txs`), (e) => e.message === ESPLORA_DOWN);
  await assert.rejects(down(`https://api.test/chain/main/tx/${t}`), (e) => e.message === ESPLORA_DOWN);
  assert.equal(direct.length, 0, 'nothing went direct'); assert.equal(worker.length, 0);
  // a caller that asked the person may allow it
  const yes = await g({ allowDirect: true })(`https://api.test/chain/main/tx/${t}`);
  assert.deepEqual(await yes.json(), { direct: true }); assert.equal(direct.length, 1);
  forwarderUp = true; clock += 61_000;
  assert.equal((await down(`https://api.test/chain/main/tx/${t}`)).status, 200, 'and tried again after the road rested');
});

await check('a Bitcoin read slower than the wait fails without resting the road for the other reads, and a plain apiFetch refuses these paths', async () => {
  reset(); const h = 'ab'.repeat(32), t = 'cd'.repeat(32);
  const g = esploraFetch({ now: () => clock, readWait: 400 });
  await esploraFetch({ now: () => clock })(`https://api.test/chain/main/tx/${t}`);   // (the road's keys and modules are made by the first read, which has the usual time)
  forwarderDelay = 1200;
  await assert.rejects(g(`https://api.test/chain/main/tx/${t}`), (e) => e.message === ESPLORA_DOWN, 'the slow read fails');
  forwarderDelay = 0; await quiet();   // (the slow answer arrives and is dropped)
  const r = await g(`https://api.test/chain/main/scripthash/${h}/txs`);   // the same clock: the road is not resting
  assert.equal(r.status, 200); assert.equal(direct.length, 0, 'nothing went direct');
  // an API read that is slow still rests the road, as before
  reset(); const a = apiFetch({ now: () => clock, readWait: 400 }); forwarderDelay = 1200;
  await a('https://api.test/confidential/relay'); assert.equal(direct.length, 1, 'the slow API read went direct');
  forwarderDelay = 0; await a('https://api.test/confidential/relay'); assert.equal(direct.length, 2, 'and the road rests');
  await quiet(); reset();
  await assert.rejects(f()(`https://api.test/chain/main/tx/${t}`), /esploraFetch/);
  assert.equal(direct.length, 0); assert.equal(worker.length, 0);
});

await check('a batch of Bitcoin reads goes through the road as one POST, is a read (it fails, it does not ask, when the road does), and so do the wallet\'s reads of the Tacit index', async () => {
  reset(); const t = 'cd'.repeat(32), u = 'ef'.repeat(32), A = 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq';
  const g = (o = {}) => esploraFetch({ now: () => clock, ask: () => { throw new Error('asked'); }, ...o });
  const batch = { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ paths: [`/chain/main/tx/${t}`, `/chain/main/tx/${u}/hex`] }) };
  const r = await g()('https://api.test/chain/main/batch', batch);
  assert.equal(r.status, 200); assert.equal(direct.length, 0, 'not asked in the open');
  assert.equal(worker.length, 1); assert.equal(worker[0].method, 'POST'); assert.equal(worker[0].path, '/chain/main/batch');
  assert.deepEqual(JSON.parse(worker[0].body), JSON.parse(batch.body), 'the body reached the API as it was');
  assert.equal(worker[0].ip, ipKey64(senderAddress(senderToken(SECRET, '203.0.113.7', day))), 'counted under the caller\'s token');
  assert.ok(!JSON.stringify(worker).includes('203.0.113'), 'no address reached the API');
  await g()('https://api.test/chain/tac/ancestry?network=mainnet', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ roots: [t] }) });
  await g()(`https://api.test/chain/tac/notes?network=mainnet&address=${A}`);
  assert.deepEqual(worker.slice(1).map((w) => `${w.method} ${w.path.split('?')[0]}`), ['POST /chain/tac/ancestry', 'GET /chain/tac/notes']);
  assert.equal(direct.length, 0);
  // the road fails: a batch is a read, so it fails ("not available right now"): it is not asked about, and it is not sent in the open
  forwarderUp = false; reset(); const down = g();
  for (const [url, init] of [['https://api.test/chain/main/batch', batch], ['https://api.test/chain/tac/ancestry?network=mainnet', { method: 'POST', body: '{"roots":[]}' }], [`https://api.test/chain/tac/notes?network=mainnet&address=${A}`, {}]]) {
    await assert.rejects(down(url, init), (e) => e.message === ESPLORA_DOWN, url);
  }
  assert.equal(direct.length, 0, 'nothing went direct'); assert.equal(worker.length, 0);
  forwarderUp = true; clock += 61_000;
  assert.equal((await down('https://api.test/chain/main/batch', batch)).status, 200, 'and tried again after the road rested');
  // a gateway that does not carry the batch yet is a road that failed
  reset(); const saved = API_CARRIED.splice(API_CARRIED.findIndex(([m, re]) => m === 'POST' && re.test('/chain/main/batch')), 1);
  try { await assert.rejects(g()('https://api.test/chain/main/batch', batch), (e) => e.message === ESPLORA_DOWN); assert.equal(direct.length, 0); assert.equal(worker.length, 0); } finally { API_CARRIED.push(...saved); clock += 61_000; }
  // a batch is not a single read: the list a page asks "is this one carried" of does not have it
  assert.ok(!esploraCarries('/batch') && !esploraCarries(`/chain/main/batch`));
});

await check('a broadcast goes through the road as a POST: it is a write, so when the road fails the person is asked first, a "no" sends nothing, and a "yes" sends it to the API (never to an explorer)', async () => {
  reset(); const hex = 'ab'.repeat(70), url = 'https://api.test/chain/main/broadcast';
  const init = { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(hex) };
  let asked = 0;
  const g = (yes) => esploraFetch({ now: () => clock, ask: () => { asked++; return yes; } });
  const r = await g(false)(url, init);
  assert.equal(r.status, 200); assert.equal(direct.length, 0, 'not sent in the open'); assert.equal(asked, 0);
  assert.equal(worker.length, 1); assert.equal(worker[0].method, 'POST'); assert.equal(worker[0].path, '/chain/main/broadcast');
  assert.equal(JSON.parse(worker[0].body), hex, 'the hex reached the API as it was, and nothing else');
  assert.ok(!JSON.stringify(worker).includes('203.0.113'), 'no address reached the API');
  assert.equal(worker[0].ip, ipKey64(senderAddress(senderToken(SECRET, '203.0.113.7', day))), 'counted under the caller\'s token');
  // the road fails: the person is asked once; a "no" sends nothing, to anyone, and is not asked again while the road rests
  forwarderUp = false; reset(); asked = 0;
  const no = g(false);
  await assert.rejects(no(url, init), (e) => e.message === API_DIRECT_NO);
  await assert.rejects(no(url, init), (e) => e.message === API_DIRECT_NO);
  assert.equal(asked, 1); assert.equal(direct.length, 0, 'a "no" sent nothing'); assert.equal(worker.length, 0);
  const accepted = g(true);
  const yes = await accepted(url, init);
  assert.deepEqual(await yes.json(), { direct: true }); assert.equal(direct.length, 1, 'a "yes" sends it to the API'); assert.equal(direct[0], url);
  // A broadcast decision must never override the Bitcoin reader's privacy setting.
  const read = 'https://api.test/chain/main/tx/' + 'ab'.repeat(32);
  await assert.rejects(accepted(read), e => e.message === ESPLORA_DOWN);
  clock += 61_000;
  await assert.rejects(accepted(read), e => e.message === ESPLORA_DOWN);
  assert.deepEqual(direct, [url], 'only the approved broadcast used the direct route');
  forwarderUp = true; clock += 61_000;
  // a gateway that does not carry it yet is a road that failed: asked, and a "no" sends nothing
  reset(); asked = 0; const saved = API_CARRIED.splice(API_CARRIED.findIndex(([m, re]) => m === 'POST' && re.test('/chain/main/broadcast')), 1);
  try { await assert.rejects(g(false)(url, init), (e) => e.message === API_DIRECT_NO); assert.equal(asked, 1); assert.equal(direct.length, 0); assert.equal(worker.length, 0); } finally { API_CARRIED.push(...saved); clock += 61_000; }
  assert.ok(!esploraCarries('/broadcast'), 'a broadcast is not a read the page asks "is this carried" of');
});

await check('only the listed Bitcoin reads are the route\'s: a neighbour, a query form, and the chain tip are fetched as they were', async () => {
  reset(); const h = 'ab'.repeat(32), t = 'cd'.repeat(32);
  assert.ok(esploraCarries(`/tx/${t}/status`) && esploraCarries(`/scripthash/${h}/txs/chain/${t}`) && esploraCarries('/address/bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq/txs'));
  assert.ok(!esploraCarries('/blocks/tip/height') && !esploraCarries('/v1/fees/recommended') && !esploraCarries(`/tx/${t.toUpperCase()}`) && !esploraCarries(`/tx/${t}/raw`) && !esploraCarries(`/scripthash/${h.slice(1)}/txs`));
  await esploraFetch({ now: () => clock })('https://api.test/chain/main/blocks/tip/height');
  await esploraFetch({ now: () => clock })(`https://api.test/chain/tx/${t}?network=mainnet`);
  assert.equal(direct.length, 2); assert.equal(worker.length, 0);
});

await check('Tide checks fee waivers privately for the four pool slots only', async () => {
  reset();
  const previousIp = callerIp;
  callerIp = '192.0.2.25'; // separate sender bucket from earlier reads
  try {
    // Like Tide's relayFetch, refuse a direct request rather than expose the box.
    const read = f({ fetchImpl: async () => { throw new Error('direct request refused'); }, ask: () => false });
    const box = '0x' + 'ab'.repeat(20);
    const url = 'https://api.test/tide-move/owed-';
    for (const slot of [1, 2, 3, 4]) {
      const r = await read(url + slot + '/' + box);
      assert.equal(r.status, 200);
      assert.deepEqual(worker.filter(w => w.path.startsWith('/tide-move/')).map(w => [w.method, w.path]),
        [['GET', `/tide-move/owed-${slot}/${box}`]]);
      reset();
    }
    for (const path of [`0/${box}`, `5/${box}`, `01/${box}`, `1/${box.slice(1)}`, `1/${box.slice(0, -1)}`,
      `1/${box}0`, `1/0x${box.slice(2).toUpperCase()}`, `1/${box}/extra`]) {
      await assert.rejects(read(url + path), /direct request refused/);
    }
    await assert.rejects(read(url + '1/' + box, { method: 'POST' }), /direct request refused/);
    forwarderUp = false;
    await assert.rejects(read(url + '1/' + box), /direct request refused/);
    assert.ok(!worker.some(w => w.path.startsWith('/tide-move/')));
    assert.equal(direct.length, 0);
  } finally { callerIp = previousIp; forwarderUp = true; }
});

await check('a wallet\'s NFTs and their pictures go through the route together, and never straight when it fails', async () => {
  reset(); clock += 61_000;
  const g = (o = {}) => nftFetch({ now: () => clock, ask: () => { throw new Error('asked'); }, ...o }), who = `owner=0x${'ab'.repeat(20)}`, url = `https://api.test/nft/holdings?${who}&all=1`;
  const read = g(), all = await Promise.all([read(url), read('https://api.test/nft/art?c=0x01&id=7'), read('https://api.test/nft/art?c=0x01&id=8')]);
  assert.deepEqual(all.map((r) => r.status), [200, 200, 200]);
  assert.deepEqual(worker.map((w) => w.path).sort(), ['/nft/art?c=0x01&id=7', '/nft/art?c=0x01&id=8', `/nft/holdings?${who}&all=1`]);
  assert.ok(!JSON.stringify(worker).includes('203.0.113') && direct.length === 0, 'the API sees no address of the person\'s, and is not asked straight');
  // nothing else of this service, and no other method or host, is asked through it or around it
  for (const [u, i] of [['https://api.test/nft/rarity?group=zombi'], ['https://api.test/nft/holdings/x'], ['https://other.test/nft/holdings'], [url, { method: 'POST', body: '{}' }]]) await assert.rejects(g()(u, i), (e) => e.message === NFT_DOWN && e.routeDown);
  reset(); forwarderUp = false;
  try { await assert.rejects(g()(url), (e) => e.message === NFT_DOWN); } finally { forwarderUp = true; }
  assert.equal(direct.length + worker.length, 0, 'the road is down: the read fails and is not sent in the open');
  // a gateway that does not carry the path yet is the same
  const saved = ['holdings', 'art'].map((k) => API_CARRIED.splice(API_CARRIED.findIndex(([, re]) => re.test(`/nft/${k}`)), 1)[0]);
  try { await assert.rejects(g()(url), (e) => e.message === NFT_DOWN); assert.equal(direct.length + worker.length, 0); } finally { API_CARRIED.push(...saved); clock += 61_000; }
});

await check('the picture a wallet chose, read for it and saved by it, goes through the route alone, and nobody is asked to send it in the open', async () => {
  reset(); clock += 61_000;
  let asked = 0; const g = () => nftFetch({ now: () => clock, ask: () => { asked++; return true; } }), me = '0x' + 'ab'.repeat(20), face = `https://api.test/profile/pfps?owners=${me}`, set = 'https://api.test/profile/pfp', body = JSON.stringify({ owner: me, collection: null, tokenId: null, at: 1, token: 'f'.repeat(64) });
  const save = (o = {}) => g()(set, { method: 'POST', headers: { 'content-type': 'application/json' }, body, ...o });
  assert.equal((await g()(face)).status, 200); assert.equal((await save()).status, 200);
  assert.deepEqual(worker.map((w) => [w.method, w.path, w.body]), [['GET', `/profile/pfps?owners=${me}`, null], ['POST', '/profile/pfp', body]]);
  assert.ok(!JSON.stringify(worker).includes('203.0.113'), 'the API sees no address of the person\'s');
  // (the other way round, neither is carried)
  for (const [u, i] of [[set], [face, { method: 'POST', body }], ['https://api.test/profile/pfps/x'], ['https://api.test/profile/other']]) await assert.rejects(g()(u, i), (e) => e.message === NFT_DOWN && e.routeDown);
  reset(); forwarderUp = false;
  try { await assert.rejects(g()(face), (e) => e.routeDown); await assert.rejects(save({ signal: AbortSignal.timeout(20000) }), (e) => e.message === NFT_DOWN && e.routeDown); } finally { forwarderUp = true; }
  assert.equal(direct.length + worker.length + asked, 0, 'the road is down: both fail, nothing is sent in the open and nobody is asked to');
  clock += 61_000;
});

await check('what our services say of a wallet (points, claims, its part in a campaign, its delegation, its chat access) goes through the route alone, and is never sent in the open', async () => {
  reset(); clock += 61_000;
  let asked = 0; const g = (o = {}) => ownFetch({ now: () => clock, ask: () => { asked++; return true; }, ...o }), api = 'https://api.test', me = '0x' + 'ab'.repeat(20);
  const own = [`/points/${me}`, `/points/${me}/days`, `/claim/${me}?chain=0`, `/s2/points/${me}`, `/s2/points/${me}/days`, `/s2/claim/${me}`, `/s1/lp?address=${me}`, `/s2/lp?address=${me}`, `/s2/mine?address=${me}`, `/s1/tethbtc?address=${me}`,
    `/s1/tethbtc/pool?address=${me}`, `/governance/delegation?address=${me}&proposal=${'1'.repeat(64)}`, `/chat/eligible?account=${me}`];
  const all = await Promise.all(own.map((p) => g()(api + p)));
  assert.ok(all.every((r) => r.status === 200)); assert.deepEqual(worker.map((w) => w.path).sort(), [...own].sort());
  worker.length = 0; const body = JSON.stringify({ account: me, key: 'k', nonce: 1, expires: 2, auth: '0x00' });
  assert.equal((await g()(`${api}/chat/eligible`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body })).status, 200);
  assert.deepEqual(worker.map((w) => [w.method, w.path, w.body]), [['POST', '/chat/eligible', body]]);
  assert.ok(!JSON.stringify(worker).includes('203.0.113') && direct.length === 0, 'the API sees no address of the person\'s, and is not asked straight');
  // what a person signs or sends goes by it too, body and all
  const id = '2'.repeat(64), sends = ['/governance/delegate', `/governance/proposal/${id}/vote`, `/governance/proposal/${id}/finalize`, '/chat', '/chat/mod', '/chat/here', '/chat/revoke', '/chat/link',
    '/s1/tethbtc/register', '/s1/tethbtc/pool/register', '/s1/starfish/box-bind', '/s1/starfish/box-claim', '/s1/tasks/claim'];
  worker.length = 0; const was = callerIp; callerIp = '203.0.113.44';      // (another caller: the reads above have used up one's burst at the forwarder)
  for (const p of sends) assert.equal((await g()(api + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body }).catch((e) => { throw new Error(p + ': ' + e.message); })).status, 200, p);
  assert.deepEqual(worker.map((w) => [w.method, w.path, w.body]), sends.map((p) => ['POST', p, body]));
  assert.ok(!JSON.stringify(worker).includes('203.0.113') && direct.length === 0); callerIp = was;
  // what names nobody and any other host is not this road's, and neither is a send it was not given
  for (const [p, i] of [['/leaderboard'], ['/s2/recent'], ['/claim/0xabc'], ['/s3/lp'], ['/s2/lp/farms'], ['/chat/posts'], ['/chat/post', { method: 'POST', body }], ['/chat/nonce', { method: 'POST', body }], ['/governance/proposals'], [own[0], { method: 'POST', body }]])
    await assert.rejects(g()(api + p, i), (e) => e.message === NFT_DOWN && e.routeDown, p);
  await assert.rejects(g()('https://tacit-points-s2.onrender.com/lp?address=' + me), (e) => e.routeDown);
  reset(); forwarderUp = false;
  try { for (const [p, i] of [[own[2]], [own[7]], ['/chat/eligible', { method: 'POST', body }]]) await assert.rejects(g()(api + p, { signal: AbortSignal.timeout(20000), ...i }), (e) => e.message === NFT_DOWN && e.routeDown); } finally { forwarderUp = true; }
  assert.equal(direct.length + worker.length + asked, 0, 'the road is down: they fail, nothing is sent in the open and nobody is asked to');
  clock += 61_000;
});

await check('a wallet\'s own reads are counted with the explorer reads, so a page that makes many does not use up what its writes need', async () => {
  reset(); const before = callerIp; callerIp = '203.0.113.41'; clock += 61_000;
  const me = '0x' + 'cd'.repeat(20), read = () => ownFetch({ now: () => clock })(`https://api.test/claim/${me}`);
  try {
    for (let i = 0; i < 5; i++) assert.ok((await Promise.all(Array.from({ length: 16 }, read))).every((r) => r.status === 200));
    assert.equal(worker.length, 80);
    assert.equal((await f()('https://api.test/confidential/submit', { method: 'POST', body: '{}' })).status, 200);
  } finally { callerIp = before; clock += 61_000; }
});

await check('the page routes what the gateway carries, and the gateway carries what the page routes', () => {
  const src = readFileSync(new URL('../dapp/private-route.js', import.meta.url), 'utf8');
  const list = (name) => (0, eval)(`(${src.match(new RegExp(`const ${name} = (\\[[\\s\\S]*?\\]\\]);`))[1]})`);
  const page = [...list('API_PATHS'), ...list('ESPLORA_PATHS'), ...list('SWAP_LP_PATHS'), ...list('NFT_PATHS'), ...list('OWN_PATHS')].map(([m, re]) => `${m} ${re.source}`).sort();      // (a vote is on two of the page's lists: asked of the relay, or by own-reads.js)
  assert.ok(!list('API_PATHS').some(([, re]) => re.source.includes('chain')), 'the Bitcoin reads are not in the list a plain apiFetch uses');
  const gate = API_CARRIED.map(([m, re]) => `${m} ${re.source}`).sort();
  assert.deepEqual([...new Set(page)], gate);
});

await check('a gateway that does not carry a path yet is a road that failed: a write asks, it is not sent straight', async () => {
  reset(); const saved = API_CARRIED.splice(API_CARRIED.findIndex(([, re]) => re.test('/governance/proposals')), 1);
  try {
    const asked = [];
    await assert.rejects(f({ ask: (t) => { asked.push(t); return false; } })('https://api.test/governance/proposals?network=mainnet', { method: 'POST', body: '{}' }), (e) => e.message === API_DIRECT_NO);
    assert.equal(asked.length, 1); assert.equal(direct.length, 0); assert.equal(worker.length, 0);
  } finally { API_CARRIED.push(...saved); }
});

for (const answer of [true, false]) await check(`simultaneous failures share the default confirmation: answer=${answer}`, async () => {
  reset(); forwarderUp = false; blocked = 0;
  let release; outageGate = new Promise(resolve => { release = resolve; });
  const savedConfirm = globalThis.confirm; let prompts = 0;
  // Exercise the default synchronous browserAsk adapter; the native dialog itself is not rendered here.
  globalThis.confirm = () => { prompts++; return answer; };
  try {
    const g = apiFetch({ now: () => clock });
    const results = Promise.allSettled([1, 2].map(i => g('https://api.test/confidential/submit', { method: 'POST', body: JSON.stringify({ i }) })));
    while (blocked < 2) await new Promise(resolve => setImmediate(resolve));
    release();
    const out = await results;
    assert.equal(prompts, 1, 'one shared consent decision');
    assert.ok(out.every(r => r.status === (answer ? 'fulfilled' : 'rejected')));
    assert.equal(direct.length, answer ? 2 : 0);
  } finally { globalThis.confirm = savedConfirm; outageGate = null; forwarderUp = true; }
});

await check('Bitcoin quote and submit share a decision independent of API consent', async () => {
  reset(); forwarderUp = false;
  const saved = ROUTE.btcPool;
  ROUTE.btcPool = { url: 'https://other.test', id: 'b', gateway: PUB };
  try {
    const api = f({ ask: () => true });
    const submit = 'https://api.test/confidential/submit';
    await api(submit, { method: 'POST', body: '{}' });
    let prompts = 0, release;
    blocked = 0;
    outageGate = new Promise(resolve => { release = resolve; });
    const pool = btcPoolFetch({ now: () => clock, ask: () => { prompts++; return false; } });
    const pending = Promise.allSettled(['quote', 'submit'].map(path =>
      pool('https://other.test/btc-pool/relay/' + path, { method: 'POST', body: '{}' })));
    while (blocked < 2) await new Promise(resolve => setImmediate(resolve));
    release();
    const results = await pending;
    assert.equal(prompts, 1);
    assert.ok(results.every(r => r.status === 'rejected' && r.reason.message === API_DIRECT_NO));
    assert.deepEqual(direct, [submit], 'only the API was allowed to go direct');
  } finally { ROUTE.btcPool = saved; forwarderUp = true; outageGate = null; }
});

await check('cancelling a consent waiter rejects promptly without cancelling the other request', async () => {
  reset(); forwarderUp = false; blocked = 0;
  let decide, prompts = 0;
  const decision = new Promise(resolve => { decide = resolve; });
  const g = f({ ask: () => { prompts++; return decision; } }), ctl = new AbortController();
  const a = g('https://api.test/confidential/submit', { method: 'POST', body: '{"id":1}', signal: ctl.signal });
  const rejected = assert.rejects(a, e => e.name === 'AbortError');
  const b = g('https://api.test/confidential/submit', { method: 'POST', body: '{"id":2}' });
  while (blocked < 2 || prompts < 1) await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));
  ctl.abort();
  await rejected;
  assert.equal(direct.length, 0, 'no fallback while decision is pending');
  decide(true); await b;
  assert.equal(prompts, 1); assert.equal(direct.length, 1, 'only the live request falls back');
  forwarderUp = true;
});

await check('an already-cancelled request does not use remembered consent', async () => {
  reset(); forwarderUp = false;
  const g = f({ ask: () => true });
  await g('https://api.test/confidential/submit', { method: 'POST', body: '{}' });
  const before = blocked, ctl = new AbortController(); ctl.abort();
  await assert.rejects(g('https://api.test/confidential/submit', { method: 'POST', body: '{}', signal: ctl.signal }), e => e.name === 'AbortError');
  assert.equal(direct.length, 1); assert.equal(blocked, before, 'no private attempt either');
  forwarderUp = true;
});

await check('failed writes extend a refusal cooldown, and a quiet minute allows another prompt', async () => {
  reset(); forwarderUp = false; let prompts = 0;
  const start = clock, g = f({ ask: () => { prompts++; return false; } });
  const submit = () => g('https://api.test/confidential/submit', { method: 'POST', body: '{}' });
  try {
    for (const seconds of [0, 50, 70, 120]) {
      clock = start + seconds * 1000;
      await assert.rejects(submit(), e => e.message === API_DIRECT_NO);
      assert.equal(prompts, 1, `no repeated prompt at ${seconds}s during continuing failures`);
    }
    clock = start + 181_000;
    await assert.rejects(submit(), e => e.message === API_DIRECT_NO);
    assert.equal(prompts, 2, 'a quiet minute permits a new decision');
    assert.equal(direct.length, 0, 'refusal never permits a direct retry');
  } finally { forwarderUp = true; }
});

await check('a recovered private route is used after consent was declined', async () => {
  reset(); forwarderUp = false; let prompts = 0;
  const g = f({ ask: () => { prompts++; return false; } });
  await assert.rejects(g('https://api.test/confidential/submit', { method: 'POST', body: '{}' }));
  forwarderUp = true;
  await g('https://api.test/confidential/submit', { method: 'POST', body: '{}' });
  assert.equal(worker.length, 1); assert.equal(direct.length, 0); assert.equal(prompts, 1);
});

await check('an uncertain response does not claim the private request was never sent', async () => {
  reset(); forwarderUp = true; dropReply = true;
  try {
    await assert.rejects(f({ ask: () => false })('https://api.test/confidential/submit', { method: 'POST', body: '{"type":"swap"}' }), e => e.message === API_DIRECT_NO);
    assert.equal(worker.length, 1, 'the API received the private submission before its response was lost');
    assert.equal(direct.length, 0, 'refusal prevents a direct retry');
    assert.doesNotMatch(API_DIRECT_NO, /nothing was sent/, 'we cannot promise no submission took place');
  } finally { dropReply = false; }
});

await check('with no API gateway named the page is as it was', async () => {
  reset(); const saved = ROUTE.api; ROUTE.api = null;
  await f()('https://api.test/confidential/quote?asset=cETH');
  assert.equal(direct.length, 1); ROUTE.api = saved;
});

await check('Tide routes all four relay quotes privately and excludes neighboring paths and methods', async () => {
  reset();
  // Give this burst its own sender bucket, independent of earlier requests.
  const previousIp = callerIp;
  callerIp = '192.0.2.1';
  try {
    // Tide refuses direct requests when a path is outside the private route.
    const quote = f({ fetchImpl: async () => { throw new Error('direct request refused'); } });
    for (const suffix of ['', '-2', '-3', '-4']) {
      const path = '/tide-move/quote' + suffix;
      const r = await quote('https://api.test' + path);
      assert.equal(r.status, 200, path);
      const requests = worker.filter((req) => req.path.startsWith('/tide-move/'));
      assert.equal(requests.length, 1, path);
      assert.equal(requests[0].path, path);
      assert.equal(requests[0].method, 'GET');
      reset();
    }
    for (const suffix of ['-0', '-1', '-5', '-6', '-7', '-8', '-9', '-02', '-4/extra']) {
      await assert.rejects(quote('https://api.test/tide-move/quote' + suffix), /direct request refused/);
    }
    await assert.rejects(quote('https://api.test/tide-move/quote-2', { method: 'POST' }), /direct request refused/);
    assert.ok(!worker.some((req) => req.path.startsWith('/tide-move/')));
    assert.equal(direct.length, 0);
  } finally { callerIp = previousIp; }
});

await check('the swap provider behind the API is asked through the road alone: it sees the API and a token\'s address, and nothing of it ever goes straight', async () => {
  reset();
  const previousIp = callerIp; callerIp = '192.0.2.99';
  const seen = [];
  const lp = makeHttpServer({ handle: async (q) => { seen.push({ method: q.method, path: q.path, client: q.client, body: q.body }); return { status: 200, body: { lp: true } }; }, proxySecret: 's3', clientIp: { header: 'x-tacit-v2-client' }, limits: { default: [120, 60] } });
  await new Promise((r) => lp.listen(0, '127.0.0.1', r));
  const lpUrl = `http://127.0.0.1:${lp.address().port}`;
  const proxy = makeV2NodeProxy({ url: lpUrl, prefix: '/swap-lp', carried: SWAP_LP_CARRIED, env: { TACIT_NODE_PROXY_SECRET: 's3' }, peers: [], what: 'the swap provider' });
  const srv2 = createTacitServer({ workerModule, env: {}, driver: { get: async () => null }, ctxFactory: { makeCtx: () => ({ waitUntil() {}, passThroughOnException() {} }), pending: new Set() }, sealed: makeApiSealed({ env: {}, secret: apiKey, forwarders: ['127.0.0.1'] }), swapLp: proxy });
  await new Promise((r) => srv2.listen(0, '127.0.0.1', r));
  const fwd2 = makeForwarder({ gateways: { a: `http://127.0.0.1:${srv2.address().port}/sealed` }, senderSecret: SECRET, senderIds: ['a'], ratePerMin: 600 });
  const saved = fwd; fwd = fwd2;
  try {
    const g = swapLpFetch({ now: () => clock });
    const post = (body) => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const txid = 'ab'.repeat(32), lock = '0x' + 'cd'.repeat(32), base = 'https://api.test/swap-lp/v2';
    assert.equal(SWAP_LP_BASE, 'https://api.tacit.finance/swap-lp');
    for (const [path, init] of [['/info'], ['/quote', post({ dir: 'b2e', sats: '1' })], ['/swaps', post({ quoteId: 'x' })], [`/swaps/${txid}-0`], [`/swaps/${lock}`],
      [`/swaps/${lock}/nonce`, post({ a: 1 })], [`/swaps/${lock}/sign`, post({ a: 2 })], [`/swaps/${lock}/refund`, post({})]]) {
      const r = await g(base + path, init);
      assert.equal(r.status, 200, path); assert.deepEqual(await r.json(), { lp: true });
    }
    assert.deepEqual(seen.map((s) => s.path), ['/v2/info', '/v2/quote', '/v2/swaps', `/v2/swaps/${txid}-0`, `/v2/swaps/${lock}`, `/v2/swaps/${lock}/nonce`, `/v2/swaps/${lock}/sign`, `/v2/swaps/${lock}/refund`]);
    assert.ok(seen.every((s) => s.client.startsWith('fd00:')), 'the provider counts a token\'s address');
    assert.ok(!JSON.stringify(seen).includes('192.0.2'), 'no address reached the provider');
    assert.equal(direct.length, 0);
    assert.equal((await realFetch(`${lpUrl}/v2/info`)).status, 403, 'and the provider serves no one but the API');
    // another path, another host: refused, not sent
    for (const u of [`${base}/admin`, `${base}/swaps/../info`, 'https://other.test/swap-lp/v2/info', 'https://api.test/stats']) await assert.rejects(g(u), (e) => e.message === SWAP_LP_DOWN);
    // the road down: it fails, it does not ask, nothing goes straight
    forwarderUp = false; reset(); seen.length = 0;
    for (const [path, init] of [['/info'], ['/quote', post({})], [`/swaps/${lock}/sign`, post({})]]) await assert.rejects(swapLpFetch({ now: () => clock })(base + path, init), (e) => e.message === SWAP_LP_DOWN && e.routeDown);
    assert.equal(direct.length, 0, 'nothing went direct'); assert.equal(seen.length, 0);
  } finally { fwd = saved; forwarderUp = true; callerIp = previousIp; srv2.close(); lp.close(); clock += 61_000; }
});

// (the last check: for ten seconds after the connection is back, no road is left alone)
await check('a connection that was down is not held against the road: what is read as it comes back goes by it again', async () => {
  reset(); const g = f(), read = async () => (await g('https://api.test/confidential/status?job=1')).json();
  line(false); forwarderUp = false; await read(); assert.equal(direct.length, 1);
  forwarderUp = true; line(true); assert.deepEqual(await read(), { ok: true }); assert.equal(direct.length, 1, 'and not straight to the API'); assert.equal(worker.length, 1);
});

srv.close(); globalThis.fetch = realFetch;
console.log(`\n${n} checks passed`);
process.exit(0);
