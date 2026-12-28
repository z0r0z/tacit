// The Tacit wallet's own Bitcoin reads (dapp/tacit.js api(): getTx, getUtxos, and what they feed) on mainnet, end to end through the private route: the page's reads are coalesced into batches
// (dapp/esplora-batch.js), sealed to the API's gateway, carried by a forwarder, answered by the real server gateway and the real worker (/chain/main/batch, the single-read door, /chain/tac/notes) from
// stubbed explorers. A read the road cannot carry fails ("not available right now") and nothing is read in the open; a failed read is never an empty list, a missing transaction or a finished scan.
//
// Run (Node 22): node --no-experimental-global-navigator tests/tacit-chain-reads-route.test.mjs
import assert from 'node:assert/strict';
import http from 'node:http';
import { register } from 'node:module';
import { pathToFileURL } from 'node:url';
import { Readable } from 'node:stream';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { JSDOM } from './_jsdom.mjs';

process.env.TRUST_PROXY = '1';
// the page names its own modules by absolute path (/sealed-request.js?cb=...), which a browser serves and Node does not: resolve them to the files
const dapp = pathToFileURL(new URL('../dapp/', import.meta.url).pathname).href;
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, next) { const m = /^\\/(sealed-request|route-nostr)\\.js(\\?.*)?$/.exec(s); if (m) return { url: ${JSON.stringify(dapp)} + m[1] + '.js', shortCircuit: true }; return next(s, c); }`));

const dom = new JSDOM('', { url: 'https://tacit.test/' });
Object.assign(globalThis, { window: dom.window, document: dom.window.document, localStorage: dom.window.localStorage, location: dom.window.location, __TACIT_NO_INIT__: true });
if (!globalThis.navigator) globalThis.navigator = dom.window.navigator;
localStorage.setItem('tacit-network-v1', 'mainnet');

let n = 0;
const check = async (name, fn) => { await fn(); n++; console.log(`ok - ${name}`); };
const tx = (i) => i.toString(16).padStart(64, '0');
const ADDR = 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq';
// A real serialized transaction (one input, one output; the worker reads a broadcast's structure and works out its txid) and the txid it has: double SHA-256 of its bytes, reversed.
const rawTx = (seed) => {
  const hex = '02000000' + '01' + Buffer.alloc(32, seed).toString('hex') + '00000000' + '00' + 'fdffffff' + '01' + '1027000000000000' + '16' + '0014' + 'a0'.repeat(20) + '00000000';
  const sha = (b) => createHash('sha256').update(b).digest();
  return { hex, txid: Buffer.from(sha(sha(Buffer.from(hex, 'hex')))).reverse().toString('hex') };
};
const J = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } });

// ---- the API: the real server harness with the gateway in front, running the real worker; the worker's explorers are stubbed
const { createTacitServer } = await import('../server/harness.mjs');
const { makeApiSealed } = await import('../server/sealed-api.mjs');
const { makeForwarder } = await import('../worker-relay/src/lib/evm-pool-forwarder.js');
const { newGatewayKey, gatewayKeys } = await import('../dapp/sealed-request.js');
const worker = await import('../worker/src/index.js');
const als = new AsyncLocalStorage();
const apiKey = newGatewayKey(), PUB = Buffer.from(gatewayKeys(apiKey).pub).toString('hex');
const atWorker = [];    // what reached the worker: "METHOD /path"
const upstream = [];    // what the worker asked the explorers: the esplora path
const direct = [];      // what the page asked in the open
let explorer = (path) => null;   // (esplora path) => Response | null: a case's own explorer answer
const env = { REGISTRY_KV: { get: async () => null, put: async () => {}, delete: async () => {}, list: async () => ({ keys: [], list_complete: true }) } };
const workerModule = { fetch: (req, e, ctx) => { const u = new URL(req.url); atWorker.push(`${req.method} ${u.pathname}`); return als.run('worker', () => worker.default.fetch(req, e, ctx)); } };
const sealed = makeApiSealed({ env, secret: apiKey, forwarders: ['127.0.0.1'] });
const srv = createTacitServer({ workerModule, env, driver: { get: async () => null }, ctxFactory: { makeCtx: () => ({ waitUntil() {}, passThroughOnException() {} }), pending: new Set() }, sealed });
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const fwd = makeForwarder({ gateways: { a: `http://127.0.0.1:${srv.address().port}/sealed` }, senderSecret: 'c'.repeat(64), senderIds: ['a'], ratePerMin: 6000 });
let forwarderUp = true;
let directAnswer = () => null;   // (url, init) => Response | null: a case's own answer for a request made in the open
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init = {}) => {
  const u = String(url);
  if (u === 'https://f1.test/f/a') {
    if (!forwarderUp) throw new Error('connection refused');
    const bytes = Buffer.from(init.body);
    const req = Readable.from([bytes]); req.method = 'POST'; req.url = '/f/a'; req.headers = { 'content-length': String(bytes.length), 'x-forwarded-for': '203.0.113.7', origin: 'https://tacit.finance' }; req.socket = { remoteAddress: '203.0.113.7' };
    return new Promise((resolve) => { const chunks = []; let status = 200; fwd(req, { headersSent: false, setHeader() {}, writeHead(c) { status = c; }, write(d) { chunks.push(Buffer.from(d)); }, end(d) { if (d) chunks.push(Buffer.from(d)); resolve(new Response(Buffer.concat(chunks), { status })); } }); });
  }
  if (u.startsWith('http://127.0.0.1')) return realFetch(url, init);
  if (als.getStore() === 'worker') {
    const path = u.replace(/^https?:\/\/[^/]+(?:\/api)?/, '').replace(/^\/signet/, '');
    upstream.push(path);
    const own = explorer(path);
    if (own) return own;
    let m;
    if ((m = /^\/tx\/([0-9a-f]{64})$/.exec(path))) return m[1].startsWith('dead') ? J({ error: 'Transaction not found' }, 404) : J({ txid: m[1], status: { confirmed: true, block_height: 800000 }, vin: [], vout: [] });
    if (/^\/address\/[^/]+\/utxo$/.test(path)) return J([{ txid: tx(1), vout: 0, value: 5000, status: { confirmed: true } }]);
    if (/^\/address\/[^/]+$/.test(path)) return J({ chain_stats: { tx_count: 1 }, mempool_stats: { tx_count: 0 } });
    return J([]);
  }
  direct.push(u);
  { const own = directAnswer(u, init); if (own) return own; }
  return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
};

const { ROUTE, API_DIRECT_NO } = await import('../dapp/private-route.js');
Object.assign(ROUTE, { gateway: 'unused-but-set', forwarders: ['https://f1.test'], nostr: [], api: { url: 'https://api.tacit.finance', id: 'a', gateway: PUB } });

const T = await import('../dapp/tacit.js');
await new Promise((r) => setTimeout(r, 100));   // (the route's module is loaded ahead)
// the page's clock can be moved on, to pass the minute the road rests after it failed
let skew = 0; const realNow = Date.now.bind(Date); Date.now = () => realNow() + skew;
const reset = () => { atWorker.length = 0; upstream.length = 0; direct.length = 0; explorer = () => null; };
const isExplorerHost = (u) => /mempool\.space|blockstream\.info|emzy|bitaroo|api\.tacit\.finance/.test(u);

await check('thirty transactions read at once go out as a few batches, through the route, and each is its own', async () => {
  reset();
  const ids = Array.from({ length: 30 }, (_, i) => tx(0x100 + i));
  const got = await Promise.all(ids.map((id) => T.getTx(id)));
  assert.deepEqual(got.map((t) => t && t.txid), ids, 'each read is the transaction asked for');
  assert.deepEqual(direct.filter(isExplorerHost), [], 'nothing was read from an explorer or the API in the open');
  const posts = atWorker.filter((x) => x === 'POST /chain/main/batch').length;
  assert.ok(posts >= 1 && posts <= 4, `batches: ${posts}`);
  assert.ok(!atWorker.some((x) => x.startsWith('GET /chain/main/tx/')) || atWorker.filter((x) => x.startsWith('GET /chain/main/tx/')).length <= 3, 'not one request each: ' + atWorker.length);
  assert.deepEqual([...new Set(upstream)].sort(), ids.map((i) => `/tx/${i}`).sort(), 'the explorers were asked each transaction once');
});

await check('a transaction read twice is kept: no second read', async () => {
  reset();
  const t = await T.getTx(tx(0x100));
  assert.equal(t.txid, tx(0x100));
  assert.equal(atWorker.length, 0); assert.equal(direct.length, 0);
});

await check('a transaction that does not exist is a 404 (not found), after two explorers agreed; the wallet takes it as not there', async () => {
  reset();
  const gone = 'dead' + tx(1).slice(4);
  assert.equal(await T.getTx(gone), null);
  assert.equal(upstream.filter((p) => p === `/tx/${gone}`).length, 2, 'two explorers were asked before it stood');
  assert.deepEqual(direct.filter(isExplorerHost), []);
});

await check('the coins of an address are read through the route', async () => {
  reset();
  const utxos = await T.getUtxos(ADDR);
  assert.equal(utxos.length, 1); assert.equal(utxos[0].value, 5000);
  assert.ok(upstream.includes(`/address/${ADDR}/utxo`));
  assert.deepEqual(direct.filter(isExplorerHost), [], 'the address was not named in the open');
});

await check('when the road is down a read fails ("not available right now"), nothing is read in the open, and the failure is not remembered as "no such transaction"', async () => {
  reset();
  forwarderUp = false;
  const fresh = tx(0x500);
  const D1 = 'bc1q' + 'd'.repeat(38);
  const rs = await Promise.allSettled([T.getUtxos(D1), T.getUtxos(D1, null, { forSpend: false, split: true })]);
  assert.ok(rs.every((r) => r.status === 'rejected' && /not available right now/.test(r.reason.message)), JSON.stringify(rs.map((r) => r.status === 'rejected' ? r.reason.message : r.value)));
  assert.equal(await T.getTx(fresh), null, 'a transaction that could not be read is no transaction yet');
  assert.deepEqual(direct.filter(isExplorerHost), [], 'nothing went direct, not the address and not a transaction');
  assert.equal(atWorker.length, 0);
  forwarderUp = true;
  // the road comes back (it rested a minute: skip the rest by waiting out the page's own clock)
  skew += 61_000;
  const t = await T.getTx(fresh);
  assert.equal(t && t.txid, fresh, 'asked again, the transaction is there: the failure was not kept as a "not found"');
  assert.equal((await T.getUtxos(D1)).length, 1);
});

await check('an address with too many coins is walked by its history through the route, and a page of it that fails fails the walk: never a short list taken as the coins', async () => {
  reset();
  const HEAVY = 'bc1q' + 'q'.repeat(38);
  explorer = (path) => (path === `/address/${HEAVY}/utxo` ? new Response('Too many unspent transaction outputs', { status: 400 }) : path === `/address/${HEAVY}/txs/chain` ? new Response('down', { status: 503 }) : null);
  await assert.rejects(T.getUtxos(HEAVY), (e) => /^API (5\d\d|4\d\d)/.test(e.message) || /not available|rate limited/.test(e.message), 'the walk failed');
  assert.deepEqual(direct.filter(isExplorerHost), [], 'no explorer was turned to in the open');
  assert.ok(upstream.some((p) => p.startsWith(`/address/${HEAVY}/txs`)), 'the history was read through the route');
  explorer = (path) => (path === `/address/${HEAVY}/utxo` ? new Response('Too many unspent transaction outputs', { status: 400 }) : path === `/address/${HEAVY}/txs/chain` ? J([{ txid: tx(7), status: { confirmed: true }, vin: [], vout: [{ scriptpubkey_address: HEAVY, value: 700 }] }]) : null);
  const utxos = await T.getUtxos(HEAVY);
  assert.deepEqual(utxos.map((u) => u.value), [700], 'a walk that reads every page is the coins');
  assert.ok(!utxos._truncated);
});

await check('when the explorers refuse, the API\'s note index is asked for the address through the route too, never in the open', async () => {
  reset();
  const A2 = 'bc1q' + 'w'.repeat(38);
  explorer = (path) => (path.startsWith(`/address/${A2}`) ? new Response('busy', { status: 503 }) : null);
  await assert.rejects(T.getUtxos(A2));
  assert.deepEqual(direct.filter(isExplorerHost), [], 'the address was not named in the open');
  assert.ok(atWorker.includes('GET /chain/tac/notes'), 'the note index was asked, by the road: ' + atWorker.join());
});

await check('a transaction is broadcast through the route: the API sends it to the explorers, and nothing is sent in the open; a refusal reads as the explorer\'s own words', async () => {
  reset();
  const { hex: HEX, txid: TXID } = rawTx(3);
  explorer = (path) => (path === '/tx' ? new Response(TXID, { status: 200 }) : null);
  const id = await T.broadcastWithRetry(HEX);
  assert.equal(id, TXID, 'the txid the explorer gave');
  assert.ok(atWorker.includes('POST /chain/main/broadcast'), 'through the road: ' + atWorker.join());
  assert.ok(upstream.includes('/tx'), 'the API sent it to an explorer');
  assert.deepEqual(direct.filter((u) => isExplorerHost(u) || /\/tx$/.test(u)), [], 'nothing was sent in the open');
  // a refusal is thrown with the explorer\'s status and words
  reset();
  explorer = (path) => (path === '/tx' ? new Response('bad-txns-nonstandard-inputs', { status: 400 }) : null);
  await assert.rejects(T.broadcastWithRetry(HEX), (e) => /^API 400: bad-txns-nonstandard-inputs/.test(e.message));
  // "already known" is taken as sent
  reset();
  explorer = (path) => (path === '/tx' ? new Response('txn-already-known', { status: 400 }) : null);
  assert.equal(await T.broadcastWithRetry(HEX), null);
  assert.deepEqual(direct.filter((u) => isExplorerHost(u)), []);
});

await check('when the road is down a broadcast makes no direct retry (the person is asked, and with nobody to ask it is a "no"), and goes through once the road is back', async () => {
  reset();
  const { hex: HEX, txid: TXID2 } = rawTx(4);
  forwarderUp = false;
  await assert.rejects(T.broadcastWithRetry(HEX), (e) => e.message === API_DIRECT_NO);
  assert.deepEqual(direct.filter((u) => isExplorerHost(u) || /\/tx$/.test(u)), [], 'not to an explorer, not to the API in the open');
  assert.equal(atWorker.length, 0);
  forwarderUp = true; skew += 61_000;
  explorer = (path) => (path === '/tx' ? new Response(TXID2, { status: 200 }) : null);
  assert.equal(await T.broadcastWithRetry(HEX), TXID2, 'the same signed transaction goes out when asked again');
  assert.ok(atWorker.includes('POST /chain/main/broadcast'));
});

await check('when the call to the API fails too the person is asked a second time, and a "yes" sends the signed transaction to the explorers the way the wallet did before the route; a "no" skips the direct explorer fallback', async () => {
  reset();
  const { hex: HEX } = rawTx(5);
  const apiUrl = 'https://api.tacit.finance/chain/main/broadcast', asked = [];
  forwarderUp = false; skew += 61_000;
  directAnswer = (u) => (u === apiUrl ? new Response('no explorer answered', { status: 502 }) : null);
  globalThis.confirm = (t) => { asked.push(t); return true; };
  try {
    await T.broadcastWithRetry(HEX);
    assert.equal(asked.length, 2, 'the road was down and the API failed: asked twice, ' + asked.join(' | '));
    assert.match(asked[1], /public Bitcoin explorers/);
    const i = direct.indexOf(apiUrl), j = direct.findIndex((u) => /^https:\/\/[^/]+(\/api)?\/tx$/.test(u));
    assert.ok(i >= 0 && j > i, 'the API was tried first, then an explorer: ' + direct.join(' '));
    // (a "no" to the second question is tests/esplora-route.test.mjs: this page's sender now remembers the "yes" for the visit)
  } finally { delete globalThis.confirm; directAnswer = () => null; forwarderUp = true; skew += 61_000; }
});

await check('the tETH panel\'s read of its own deposit or burn transaction goes through the route (never to mempool.space), and a failure of the road or an error answer is a thrown read, not a "not found"', async () => {
  reset();
  const id = tx(0x900);
  const r = await T.bridgeTxRead('https://mempool.space/', id);
  assert.equal((await r.json()).txid, id);
  assert.ok(upstream.includes(`/tx/${id}`), 'read by the API');
  assert.deepEqual(direct.filter(isExplorerHost), [], 'not in the open');
  reset(); skew += 61_000;
  explorer = (path) => (path === `/tx/${tx(0x901)}` ? new Response('busy', { status: 503 }) : null);
  await assert.rejects(T.bridgeTxRead('https://mempool.space/', tx(0x901)));
  forwarderUp = false;
  await assert.rejects(T.bridgeTxRead('https://mempool.space/', tx(0x902)), (e) => /not available right now/.test(e.message));
  assert.deepEqual(direct.filter(isExplorerHost), [], 'the road was down and nothing went direct');
  forwarderUp = true; skew += 61_000;
});

await check('the bridge notes\' read of whether a mint was credited (/crossout/minted names the mint transaction) goes by the road and fails when the road does: never to the API in the open', async () => {
  reset();
  const q = `https://api.tacit.finance/crossout/minted?asset=${tx(1)}&claim=${tx(2)}&txid=${tx(3)}&network=mainnet`;
  await T.crossoutMintedFetch(q);
  assert.ok(atWorker.some((x) => x.startsWith('GET /crossout/minted')), 'through the road: ' + atWorker.join());
  assert.deepEqual(direct.filter((u) => /crossout\/minted/.test(u)), []);
  reset(); forwarderUp = false; skew += 61_000;
  await assert.rejects(T.crossoutMintedFetch(q), (e) => /not available right now/.test(e.message));
  assert.deepEqual(direct.filter((u) => /crossout\/minted/.test(u)), [], 'the road was down: not sent in the open');
  forwarderUp = true; skew += 61_000;
});

await check('a person\'s own indexer (Manage wallet) is read as it always was, in the open and not through the route', async () => {
  reset();
  localStorage.setItem('tacit-custom-api-v1', JSON.stringify({ mainnet: 'https://mine.example/api' }));
  try {
    const t = await T.getTx(tx(0x700));
    assert.ok(t || t === null);
    assert.ok(direct.some((u) => u.startsWith('https://mine.example/api/tx/')), 'the own indexer was asked: ' + direct.join());
    assert.equal(atWorker.filter((x) => x.includes('/chain/main')).length, 0);
  } finally { localStorage.removeItem('tacit-custom-api-v1'); }
});

srv.close();
console.log(`\n${n} checks passed`);
process.exit(0);
