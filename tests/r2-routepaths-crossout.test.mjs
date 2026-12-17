#!/usr/bin/env node
// dapp/crossout-ux.js: with no fetch named, the bridge's calls to the relay API use the page's private-route fetch (globalThis.__tacitRelayFetch, read at each call),
// and the plain fetch when the page has none. Run: node tests/r2-routepaths-crossout.test.mjs
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const realFetch = globalThis.fetch;
await import('./_domshim.mjs');
const { makeCrossoutUx } = await import('../dapp/crossout-ux.js');

let t = 1e12;
const stub = {};
const ux = makeCrossoutUx({ network: 'mainnet', workerBase: 'https://api.test', secp: stub, hmac: stub, sha256: stub, crossOut: stub, pool: stub, rpc: stub, evmLog: stub, chain: stub,
  tacAssetId: '0x' + '11'.repeat(32), clock: () => t, storage: { getItem: () => null, setItem() {}, removeItem() {}, length: 0, key: () => null } });

const routed = [], plain = [];
globalThis.fetch = async (u) => { plain.push(String(u)); return new Response('{"ready":false,"via":"plain"}'); };
globalThis.__tacitRelayFetch = async (u, i) => { routed.push([String(u), i]); return new Response('{"ready":true,"via":"route"}'); };
assert.deepEqual(await ux.relayInfo(), { ready: true, via: 'route' });
assert.equal(routed.length, 1); assert.equal(plain.length, 0);
assert.equal(routed[0][0], 'https://api.test/crossout/relay/info?network=mainnet');

delete globalThis.__tacitRelayFetch; t += 120e3;
assert.deepEqual(await ux.relayInfo(), { ready: false, via: 'plain' });
assert.equal(plain.length, 1);

// the page's relay calls in this module go through callWorker, and callWorker reads the routed fetch
const src = readFileSync(new URL('../dapp/crossout-ux.js', import.meta.url), 'utf8');
const body = src.slice(src.indexOf('async function callWorker('), src.indexOf('function fetchChainJson('));
assert.match(body, /globalThis\.__tacitRelayFetch \|\| fetch/);
for (const p of ['/crossout/relay', '/crossout/minted', '/reflection/eth-state/covers']) {
  for (const m of src.matchAll(new RegExp(`['\`]${p.replace(/\//g, '\\/')}[?'\`]`, 'g'))) assert.match(src.slice(Math.max(0, m.index - 40), m.index), /callWorker\('(GET|POST)', $/, `${p} at ${m.index} goes through callWorker`);
}

console.log('ok - crossout-ux sends its relay calls through the page\'s private-route fetch when there is one');

// dapp/tacit.js hands the bridge a routed fetch that never asks to send direct, since its steps run from background ticks. A road that fails on the relay POST (the gateway
// answering 403 "not carried", or no forwarder answering) leaves the record as it was, opens no confirm() and sends nothing straight to the relay. The real private-route.js
// and the real wiring from tacit.js are loaded, with the sealed carrier replaced by a stand-in that fails the way the road does.
{
  const dir = mkdtempSync(join(tmpdir(), 'r2-xo-quiet-'));
  const sealedStub = join(dir, 'sealed-stub.mjs');
  writeFileSync(sealedStub, `export function makeSealedFetch() { return async (u, i) => { globalThis.__sealedCalls.push([String(u), i]);
    if (globalThis.__roadMode === 'not-carried') return new Response(JSON.stringify({ error: 'this request is not carried on the private route' }), { status: 403, headers: { 'content-type': 'application/json' } });
    throw new Error('no forwarder answered'); }; }`);
  const routeSrc = readFileSync(new URL('../dapp/private-route.js', import.meta.url), 'utf8')
    .replace(/'\/sealed-request\.js\?cb=[A-Za-z0-9_-]+'/, `'${pathToFileURL(sealedStub).href}'`)
    .replace(/(from\s*)'\.\/([\w./-]+\.js)'/g, (m, f, p) => `${f}'${pathToFileURL(new URL(`../dapp/${p}`, import.meta.url).pathname).href}'`);
  writeFileSync(join(dir, 'private-route.mjs'), routeSrc);
  const routeUrl = pathToFileURL(join(dir, 'private-route.mjs')).href;
  const route = await import(routeUrl);
  Object.assign(route.ROUTE, { gateway: 'aa'.repeat(32), forwarders: ['https://f1.test'], nostr: [], api: { url: 'https://api.test', id: 'a', gateway: 'bb'.repeat(32) } });
  assert.ok(route.enabled());

  // the wiring exactly as tacit.js has it, with its import pointed at the copy above
  const tsrc = readFileSync(new URL('../dapp/tacit.js', import.meta.url), 'utf8');
  const wiring = tsrc.slice(tsrc.indexOf('let _crossoutQuiet = null;'), tsrc.indexOf('function _crossoutUxSingleton()'));
  assert.match(wiring, /apiFetch\(\{ ask: async \(\) => false \}\)/, 'tacit.js builds the bridge\'s fetch with an ask that always says no');
  const single = tsrc.slice(tsrc.indexOf('function _crossoutUxSingleton()'), tsrc.indexOf('function _crossoutReserved('));
  assert.match(single, /makeCrossoutUx\(\{[^]*fetchImpl: _crossoutFetch,/, 'the bridge singleton is given that fetch');
  assert.equal(wiring.split("import('./private-route.js')").length, 2);
  writeFileSync(join(dir, 'wiring.mjs'), wiring.replace("import('./private-route.js')", `import('${routeUrl}')`) + '\nexport { _crossoutFetch };\n');
  const { _crossoutFetch } = await import(pathToFileURL(join(dir, 'wiring.mjs')).href);

  let asked = 0;
  globalThis.confirm = () => { asked++; return true; };
  const direct = [];
  globalThis.fetch = async (u, i = {}) => {
    direct.push([String(i.method || 'GET'), String(u)]);
    if (String(u).includes('/crossout/relay/info')) return new Response('{"ready":true}');
    if (String(u).includes('/reflection/eth-state/covers')) return new Response('{"covered":false}');
    return new Response('{"status":"queued"}');
  };
  globalThis.__sealedCalls = [];
  delete globalThis.__tacitRelayFetch;

  const PUB = '02' + '33'.repeat(32), ID = '0x' + '44'.repeat(32);
  const settled = { id: ID, network: 'mainnet', walletPub: PUB, stage: 'settled', createdAt: 1, destXonly: '55'.repeat(32),
    source: { assetId: '0x' + '11'.repeat(32), amount: '1000' },
    settle: { claimId: '0x' + '66'.repeat(32), claimIdVerified: true, cx: '77'.repeat(32), cy: '88'.repeat(32), ethBlock: 24_000_000 } };
  const mapStore = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, v), removeItem: (k) => m.delete(k), get length() { return m.size; }, key: (i) => Array.from(m.keys())[i] ?? null }; };
  const makeUx = (fetchImpl) => {
    const storage = mapStore();
    storage.setItem(`tacit-crossout-bridge-v1:mainnet:${PUB}`, JSON.stringify([settled]));
    return makeCrossoutUx({ network: 'mainnet', workerBase: 'https://api.test', fetchImpl, secp: stub, hmac: stub, sha256: stub, crossOut: stub, pool: stub, rpc: stub, evmLog: stub, chain: stub,
      tacAssetId: '0x' + '11'.repeat(32), clock: () => t, storage });
  };

  for (const mode of ['not-carried', 'no-forwarder']) {
    globalThis.__roadMode = mode; globalThis.__sealedCalls.length = 0; direct.length = 0; asked = 0; t += 600e3;
    const ux2 = makeUx(_crossoutFetch);
    for (let tick = 0; tick < 3; tick++, t += 75e3) {
      const rec = await ux2.advance(PUB, ID);
      assert.equal(rec.stage, 'settled', `${mode}: the record waits`);
      assert.equal(rec.relay, undefined, `${mode}: no relay ask is recorded`);
    }
    assert.equal(asked, 0, `${mode}: no confirm() is opened from a step`);
    const posts = globalThis.__sealedCalls.filter(([u, i]) => u.startsWith('https://api.test/crossout/relay?') && String(i?.method).toUpperCase() === 'POST');
    assert.equal(posts.length, 3, `${mode}: the POST is tried on the road at each step`);
    for (const [, i] of posts) assert.ok(i.signal instanceof AbortSignal, `${mode}: the POST carries a deadline`);
    assert.equal(direct.filter(([m]) => m === 'POST').length, 0, `${mode}: nothing is POSTed straight to the relay`);
  }

  // the same step with the page's default routed fetch (ask = the browser's confirm) does ask: the quiet fetch is what keeps the dialog away
  globalThis.__roadMode = 'not-carried'; asked = 0; t += 600e3;
  globalThis.confirm = () => { asked++; return false; };
  await makeUx(route.apiFetch()).advance(PUB, ID);
  assert.equal(asked, 1, 'the default routed fetch would have asked');
}

globalThis.fetch = realFetch;
console.log('ok - a failed road on the cross-out POST never opens a confirm() and sends nothing direct');
process.exit(0);
