// A person's own Bitcoin history reads (dapp/confidential-recovery-btc.js, dapp/esplora-route.js): the history provider asks the private route's /chain/main paths and no
// public explorer, and when the road cannot carry a read the read fails and nothing is sent in the open. (How the road carries a read, and what the gateway carries, is
// tests/route-api.test.mjs; what the API answers is tests/chain-main-path.test.mjs.)
//
// Run: node tests/esplora-route.test.mjs
import assert from 'node:assert/strict';
import { makeBtcHistoryProvider, routedHistoryOptions, ESPLORA_BASES } from '../dapp/confidential-recovery-btc.js';
import { esploraRoute, esploraRead, esploraGet, esploraRouted } from '../dapp/esplora-route.js';
import { ROUTE, ESPLORA_DOWN, esploraCarries } from '../dapp/private-route.js';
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

await check('the Bitcoin reads are a list of their own, the one the API carries, and not in the list a plain apiFetch uses', () => {
  const src = readFileSync(new URL('../dapp/private-route.js', import.meta.url), 'utf8');
  const list = (name) => (0, eval)(`(${src.match(new RegExp(`const ${name} = (\\[[\\s\\S]*?\\]\\]);`))[1]})`);
  assert.ok(!list('API_PATHS').some(([, re]) => re.source.includes('chain')));
  const gate = API_CARRIED.filter(([, re]) => re.source.startsWith('^\\/chain\\/main\\/')).map(([m, re]) => `${m} ${re.source}`);
  assert.deepEqual(list('ESPLORA_PATHS').map(([m, re]) => `${m} ${re.source}`), gate);
  assert.equal(gate.length, 1);
});

globalThis.fetch = realFetch;
console.log(`\n${n} checks passed`);
process.exit(0);
