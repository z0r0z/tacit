// When the private route's module does not load, a request that names the person is not sent in the open instead.
//   node tests/private-route-load-failure.test.mjs        (Node 22; runs the real dapp/tacit.js)
//
// Two places fell back to a plain fetch on a failed dynamic import of the route module:
//   - a private governance vote or proposal (_govRoutedFetch): the weight proof went to the API with the voter's IP;
//   - a heavy Bitcoin address's history walk (_getUtxosViaTxHistory): with esplora-route.js not loaded, `_chainReadsRouted` was still
//     false, so the address went to the worker and the explorers directly, and the mempool read was dropped without a word.
// A resolve hook makes tacit.js's own imports of the two route modules fail, as a network error or a bad deploy would, and nothing else.
import assert from 'node:assert/strict';
import { register } from 'node:module';

register('data:text/javascript,' + encodeURIComponent(`
  export async function resolve(specifier, context, next) {
    if (/^\\.\\/(esplora-route|private-route)\\.js(\\?|$)/.test(specifier) && /\\/dapp\\/tacit\\.js$/.test(context.parentURL || '')) throw new Error('route module blocked by the test');
    return next(specifier, context);
  }
`));

import { JSDOM } from './_jsdom.mjs';
const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/' });
globalThis.window = dom.window;
globalThis.document = dom.window.document;
globalThis.localStorage = dom.window.localStorage;
globalThis.sessionStorage = dom.window.sessionStorage;
globalThis.location = dom.window.location;
Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true, writable: true });
globalThis.prompt = () => null;
globalThis.alert = () => {};
globalThis.confirm = () => false;
if (!globalThis.crypto) globalThis.crypto = dom.window.crypto;
globalThis.__TACIT_NO_INIT__ = true;
const ADDR = 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq';
localStorage.setItem('tacit-network-v1', 'mainnet');
localStorage.setItem('tacit-heavy-addrs-v1:mainnet', JSON.stringify([ADDR]));

const sent = [];   // every request that left the page, in the open
globalThis.fetch = async (input, init = {}) => { sent.push([String(init.method || 'GET'), String(input?.url ?? input)]); throw new Error('offline'); };
delete globalThis.__tacitRelayFetch;

const { secp, sha256 } = await import('../dapp/vendor/tacit-deps.min.js');
const T = await import('../dapp/tacit.js');
T.wallet.priv = sha256(new TextEncoder().encode('private-route-load-failure key'));
T.wallet.pub = secp.getPublicKey(T.wallet.priv, true);

let n = 0;
const test = async (name, fn) => { await fn(); n++; console.log(`ok - ${name}`); };

await test('a private vote is not posted in the open when the route module does not load', async () => {
  sent.length = 0;
  const E8 = 100_000_000n, ASSET = 'f0bbe868af10c6c67652a99709bf32048d1aa7194efe3e9a1ef1bde43f94762b';
  const utxos = [{ utxo: { txid: '01'.padStart(64, '0'), vout: 0 }, amount: 5000n * E8, blinding: 1000n, commitment: null }];
  T._testInjectHoldingsCache({ fetchedAt: Date.now(), holdings: new Map([[ASSET, { assetIdHex: ASSET, ticker: 'TAC', decimals: 8, balance: 5000n * E8, utxos, ghosts: [], inflated: [], pending: [], unverified: [] }]]) });
  await assert.rejects(() => T.governanceApi().votePrivate('ab'.repeat(32), 0, 1000n * E8, {}), (e) => {
    assert.match(e.message, /private route did not load, so nothing was sent/);
    assert.notEqual(e.unsure, true, 'it is not "may still have gone through": nothing was sent');
    return true;
  });
  assert.deepEqual(sent.filter(([m, u]) => m === 'POST' || /\/governance\//.test(u)), [], 'no weight proof reached the network');
});

await test('a heavy address history is not read in the open when the route module does not load', async () => {
  sent.length = 0;
  await assert.rejects(() => T.getUtxos(ADDR), /Bitcoin history is not available right now/);
  assert.deepEqual(sent.filter(([, u]) => u.includes(ADDR)), [], 'the address was not named to the worker or an explorer');
  assert.deepEqual(sent, [], 'and nothing else went out either');
});

console.log(`${n} passed`);
process.exit(0);
