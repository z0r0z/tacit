// A person's own Bitcoin history reads (dapp/confidential-recovery-btc.js, dapp/esplora-route.js): the history provider asks the private route's /chain/main paths and no
// public explorer, and when the road cannot carry a read the read fails and nothing is sent in the open. (How the road carries a read, and what the gateway carries, is
// tests/route-api.test.mjs; what the API answers is tests/chain-main-path.test.mjs.)
//
// Run: node tests/esplora-route.test.mjs
import assert from 'node:assert/strict';
import { makeBtcHistoryProvider, routedHistoryOptions, ESPLORA_BASES } from '../dapp/confidential-recovery-btc.js';
import { esploraRoute, esploraRead, esploraGet, esploraRouted, esploraBroadcaster, esploraBroadcast, esploraBtcRoute, BROADCAST_BIG_NO, BROADCAST_ROAD_MAX_HEX } from '../dapp/esplora-route.js';
import { ROUTE, ESPLORA_DOWN, esploraCarries, API_DIRECT_NO } from '../dapp/private-route.js';
import { sha256 } from '../dapp/vendor/tacit-deps.min.js';
import { readFileSync } from 'node:fs';
import { API_CARRIED } from '../server/sealed-api.mjs';

let n = 0;
const check = async (name, fn) => { await fn(); n++; console.log(`ok - ${name}`); };
const priv = '11'.repeat(32);

// the page reads nothing in the open here: every fetch of the page is recorded and none may happen
const opened = [];
const realFetch = globalThis.fetch;
globalThis.fetch = async (url) => { opened.push(String(url)); return new Response('[]', { status: 200 }); };

await check('the route names the API\'s /chain/main as the one base, mainnet only', async () => {
  assert.ok(esploraRouted());
  const r = esploraRoute('bc');
  assert.deepEqual(r.bases, [`${ROUTE.api.url}/chain/main`]);
  assert.equal(esploraRoute('tb'), null, 'a test network is read as it was');
  assert.deepEqual(await routedHistoryOptions('tb'), {});
  assert.deepEqual(Object.keys(await routedHistoryOptions('bc')).sort(), ['bases', 'fetchImpl']);
  assert.ok(!r.bases.some((b) => ESPLORA_BASES.includes(b)));
});

await check('the history provider asks only paths the route carries, and each is one the gateway lists', async () => {
  const urls = [];
  const opts = await routedHistoryOptions('bc');
  const p = makeBtcHistoryProvider({ sha256, hrp: 'bc', ...opts, fetchImpl: async (u) => { urls.push(String(u)); return new Response('[]', { status: 200 }); } });
  await p.history(priv);
  await p.openCommits(priv);
  assert.ok(urls.length >= 3);
  for (const u of urls) {
    assert.ok(u.startsWith(`${ROUTE.api.url}/chain/main/scripthash/`) && !u.includes('?'), u);
    assert.ok(esploraCarries(u.slice(`${ROUTE.api.url}/chain/main`.length)), `carried: ${u}`);
  }
});

await check('the history provider\'s own fetch is the route\'s: a road that cannot carry a read fails the history, and nothing is read in the open', async () => {
  // in this test the sealed module cannot load (its page-absolute address), which is a road that does not answer
  opened.length = 0;
  const opts = await routedHistoryOptions('bc');
  const p = makeBtcHistoryProvider({ sha256, hrp: 'bc', timeoutMs: 2000, ...opts });
  await assert.rejects(p.history(priv), (e) => e.message === ESPLORA_DOWN, 'a failed read is a failed history, not an empty one');
  await assert.rejects(p.locks(priv), (e) => e.message === ESPLORA_DOWN);
  assert.deepEqual(opened, [], 'no explorer and no API was asked directly');
});

await check('a single read: a carried path through the route fails the same way; a path that names no one is not the route\'s', async () => {
  opened.length = 0;
  await assert.rejects(esploraRead(`/tx/${'cd'.repeat(32)}/status`), (e) => e.message === ESPLORA_DOWN);
  await assert.rejects(esploraGet(`/address/bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq/utxo`), (e) => e.message === ESPLORA_DOWN);
  assert.equal(esploraRead('/blocks/tip/height'), null);
  assert.equal(await esploraGet('/v1/fees/recommended'), null);
  assert.deepEqual(opened, []);
});

await check('with no API gateway named the page reads as it did', async () => {
  const saved = ROUTE.api; ROUTE.api = null;
  try {
    assert.equal(esploraRoute('bc'), null); assert.equal(esploraRead(`/tx/${'cd'.repeat(32)}`), null);
    assert.deepEqual(await routedHistoryOptions('bc'), {});
  } finally { ROUTE.api = saved; }
});

await check('a broadcast: with the road down (here the sealed module cannot load) the person is asked once, a "no" blocks a direct API call, a "yes" sends it to the API and never to an explorer', async () => {
  const hex = 'ab'.repeat(70);
  opened.length = 0; let asked = 0;
  const no = esploraBroadcaster({ ask: () => { asked++; return false; } });
  await assert.rejects(no(hex), (e) => e.message === API_DIRECT_NO);
  await assert.rejects(no(hex), (e) => e.message === API_DIRECT_NO);
  assert.equal(asked, 1, 'asked once');
  assert.deepEqual(opened, [], 'a "no" prevented the direct fallback');
  const yes = esploraBroadcaster({ ask: () => true });
  await yes(hex);
  assert.deepEqual(opened, [`${ROUTE.api.url}/chain/main/broadcast`], 'a "yes" goes to the API, and the explorers are not asked');
  // with nobody to ask (no confirm in this process) the answer is no
  opened.length = 0;
  await assert.rejects(esploraBroadcast(hex), (e) => e.message === API_DIRECT_NO);
  assert.deepEqual(opened, []);
  // the drivers' pair: reads and broadcast, both null where the page does not reach the route
  const saved = ROUTE.api; ROUTE.api = null;
  try { assert.equal(esploraBtcRoute.broadcast(hex), null); assert.equal(esploraBtcRoute.read(`/tx/${'cd'.repeat(32)}`), null); } finally { ROUTE.api = saved; }
  assert.equal(esploraBtcRoute.read('/blocks/tip/height'), null, 'what names no one is not the route\'s');
});

await check('a broadcast whose call to the API fails too (no answer, a 429, a 5xx) asks a second time; a "yes" gives null (the caller sends it to the explorers), a "no" prevents a direct explorer submission', async () => {
  const hex = 'ab'.repeat(70), api = `${ROUTE.api.url}/chain/main/broadcast`;
  for (const [name, bad] of [['no answer', async () => { throw new TypeError('Failed to fetch'); }], ['429', async () => new Response('slow down', { status: 429 })], ['502', async () => new Response('no explorer answered', { status: 502 })], ['503', async () => new Response('', { status: 503 })]]) {
    // yes, yes
    opened.length = 0; const prompts = [];
    const both = esploraBroadcaster({ ask: (t) => { prompts.push(t); return true; }, fetchImpl: async (u) => { opened.push(String(u)); return bad(); } });
    assert.equal(await both(hex), null, `${name}: the person agreed to the explorers, so the caller sends it`);
    assert.equal(prompts.length, 2, `${name}: asked twice`);
    assert.match(prompts[0], /relay/); assert.match(prompts[1], /public Bitcoin explorers/); assert.match(prompts[1], /IP address/);
    assert.match(prompts[1], /did not confirm/);
    assert.deepEqual(opened, [api], `${name}: only the API was called here, and once; no explorer`);
    // yes, no
    opened.length = 0; let k = 0;
    const second = esploraBroadcaster({ ask: () => ++k === 1, fetchImpl: async (u) => { opened.push(String(u)); return bad(); } });
    const declined = (e) => {
      assert.notEqual(e.message, API_DIRECT_NO);
      assert.match(e.message, /tried the relay directly/i);
      assert.match(e.message, /may have seen your IP address/);
      assert.match(e.message, /broadcast is unconfirmed/i);
      assert.match(e.message, /did not send it directly to public explorers/i);
      return true;
    };
    await assert.rejects(second(hex), declined, name);
    assert.deepEqual(opened, [api]);
    await assert.rejects(second(hex), declined, name);
    assert.deepEqual(opened, [api, api], 'only the previously approved relay is retried');
    assert.equal(k, 2, 'asked twice in all (the second "no" is remembered)');
  }
  // an answer of the API's own (a refusal of the transaction, a 200) is an answer: no second question
  for (const [code, text] of [[200, 'f'.repeat(64)], [400, 'bad-txns-inputs-missingorspent'], [400, 'txn-already-known']]) {
    let asked = 0; opened.length = 0;
    const b = esploraBroadcaster({ ask: () => { asked++; return true; }, fetchImpl: async (u) => { opened.push(String(u)); return new Response(text, { status: code }); } });
    const r = await b(hex);
    assert.equal(r.status, code); assert.equal(await r.text(), text);
    assert.equal(asked, 1, 'only the first question (the road was down)');
  }
});

await check('a transaction too large for the road skips it and asks with that said: a "yes" gives null, a "no" throws and nothing was sent (not the "route is not answering" message)', async () => {
  const big = 'ab'.repeat(BROADCAST_ROAD_MAX_HEX / 2 + 1), edge = 'ab'.repeat(BROADCAST_ROAD_MAX_HEX / 2);
  opened.length = 0; const prompts = [];
  const no = esploraBroadcaster({ ask: (t) => { prompts.push(t); return false; }, fetchImpl: async (u) => { opened.push(String(u)); return new Response('x'); } });
  await assert.rejects(no(big), (e) => e.message === BROADCAST_BIG_NO);
  assert.equal(prompts.length, 1); assert.match(prompts[0], /too large for the private route/); assert.doesNotMatch(prompts[0], /not answering/);
  assert.deepEqual(opened, [], 'neither the road nor the API was tried');
  const yes = esploraBroadcaster({ ask: () => true, fetchImpl: async (u) => { opened.push(String(u)); return new Response('x'); } });
  assert.equal(await yes(big), null);
  assert.deepEqual(opened, []);
  // one that fits is tried on the road (here it is down, so it is the ordinary question about the API)
  const fits = []; 
  const small = esploraBroadcaster({ ask: (t) => { fits.push(t); return false; }, fetchImpl: async () => new Response('x') });
  await assert.rejects(small(edge), (e) => e.message === API_DIRECT_NO);
  assert.match(fits[0], /not answering/);
});

await check('the Bitcoin reads are a list of their own, the one the API carries, and not in the list a plain apiFetch uses', () => {
  const src = readFileSync(new URL('../dapp/private-route.js', import.meta.url), 'utf8');
  const list = (name) => (0, eval)(`(${src.match(new RegExp(`const ${name} = (\\[[\\s\\S]*?\\]\\]);`))[1]})`);
  assert.ok(!list('API_PATHS').some(([, re]) => re.source.includes('chain')));
  const gate = API_CARRIED.filter(([, re]) => /^\^\\\/chain\\\/(main|tac)\\\//.test(re.source)).map(([m, re]) => `${m} ${re.source}`);
  assert.deepEqual(list('ESPLORA_PATHS').map(([m, re]) => `${m} ${re.source}`), gate);
  assert.equal(gate.length, 6, 'the single reads, the lock read, the batch, the broadcast, and the two reads of the Tacit index');
});

globalThis.fetch = realFetch;
console.log(`\n${n} checks passed`);
process.exit(0);
