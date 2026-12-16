// The wallet's reads of the API's own note index (GET /chain/tac/notes, by address) and archive (POST /chain/tac/ancestry, by transaction) name the wallet's address and transactions, so on mainnet
// they go through the private route like its other reads. When the route's module does not load, or the route does not carry the url (a page whose API is not the one the route is set for), the read
// fails ("not available right now"); it is never sent in the open instead. Every fetch here is stubbed; nothing is sent anywhere.
//
// Run (Node 22): node --no-experimental-global-navigator tests/tacit-tac-index-route-down.test.mjs
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { JSDOM } from './_jsdom.mjs';

// the page imports its route module as './esplora-route.js': here that import fails, as it does when the file cannot be fetched
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, next) { if (s === './esplora-route.js' && /\\/dapp\\/tacit\\.js/.test(c.parentURL || '') && globalThis.__ROUTE_MODULE_DOWN__) return { url: 'data:text/javascript,throw new Error("module did not load")', shortCircuit: true }; return next(s, c); }`));
globalThis.__ROUTE_MODULE_DOWN__ = true;

const dom = new JSDOM('', { url: 'https://tacit.test/' });
Object.assign(globalThis, { window: dom.window, document: dom.window.document, localStorage: dom.window.localStorage, location: dom.window.location, __TACIT_NO_INIT__: true });
if (!globalThis.navigator) globalThis.navigator = dom.window.navigator;
localStorage.setItem('tacit-network-v1', 'mainnet');

let n = 0;
const check = async (name, fn) => { await fn(); n++; console.log(`ok - ${name}`); };
const ROOT = 'ab'.repeat(32), ADDR = 'bc1q' + 'x'.repeat(38);
const direct = [];
globalThis.fetch = async (url, init = {}) => { direct.push(`${init.method || 'GET'} ${String(url)}`); return new Response(JSON.stringify({ notes: [], txs: {} }), { status: 200, headers: { 'content-type': 'application/json' } }); };

const { ROUTE } = await import('../dapp/private-route.js');
const { newGatewayKey, gatewayKeys } = await import('../dapp/sealed-request.js');
const PUB = Buffer.from(gatewayKeys(newGatewayKey()).pub).toString('hex');
Object.assign(ROUTE, { gateway: 'unused-but-set', forwarders: ['https://f1.test'], nostr: [], api: { url: 'https://api.tacit.finance', id: 'a', gateway: PUB } });
const T = await import('../dapp/tacit.js');
await new Promise((r) => setTimeout(r, 100));
const tacRead = () => direct.filter((u) => /\/chain\/tac\//.test(u));

await check('the route module did not load: the note index read for an address fails and nothing is sent in the open', async () => {
  direct.length = 0;
  await assert.rejects(T._tacIndexUtxosForTests(ADDR), (e) => /not available right now/.test(e.message));
  assert.deepEqual(tacRead(), []);
});

await check('the route module did not load: the archive read for transactions fails and nothing is sent in the open', async () => {
  direct.length = 0;
  await T._txArchiveForTests().prefetch([ROOT], { depth: 1 }).catch(() => {});   // (the archive rests when its read fails: the walk then asks the transactions one by one)
  assert.deepEqual(tacRead(), [], 'the transaction ids were not named in the open');
});

await check('a page whose API is not the one the route is set for fails the read, never sends it in the open', async () => {
  // (the route is set, but its module is reachable now: a url the route does not carry)
  globalThis.__ROUTE_MODULE_DOWN__ = false;
  const saved = ROUTE.api.url;
  ROUTE.api.url = 'https://staging.test';
  try {
    direct.length = 0;
    await assert.rejects(T._tacIndexUtxosForTests(ADDR), (e) => /not available right now/.test(e.message));
    assert.deepEqual(tacRead(), []);
  } finally { ROUTE.api.url = saved; }
});

await check('the read of a transaction by query is one the route handles too', () => {
  const re = T._chainIdentReadForTests;
  assert.ok(re.test(`/tx/${ROOT}`) && re.test(`/tx/${ROOT}/hex`) && re.test(`/tx/${ROOT}?x=1`) && re.test(`/address/${ADDR}`));
  assert.ok(!re.test('/blocks/tip/height') && !re.test(`/tx/${ROOT}zz`) && !re.test('/tx/abc'));
});

console.log(`\n${n} checks passed`);
process.exit(0);
