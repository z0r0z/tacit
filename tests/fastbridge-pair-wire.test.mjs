// The pair's page wiring (dapp/fast/pair-wire.js) and the discovery it relies on (dapp/fast/discover.js): providers are found by what they swap, so a provider of Bitcoin
// for ETH is never taken for one that bridges TAC (and its sats read as TAC), the page's own price is read from Chainlink through the pool's RPC, the Bitcoin address the
// key makes must be the one the wallet reads, and one tab at a time takes the swaps' steps. The modules import by site path, which a loader hook maps to dapp/.
//   node tests/fastbridge-pair-wire.test.mjs        (Node 22)

import { register } from 'node:module';
register('data:text/javascript,' + encodeURIComponent(`const D = ${JSON.stringify(new URL('../dapp', import.meta.url).href)};
export async function resolve(spec, ctx, next) {
  if (spec.startsWith('/') && !spec.startsWith('//')) return next(D + spec.split('?')[0], ctx);
  return next(spec, ctx);
}`));

import assert from 'node:assert/strict';
import { tacit as T, fetched } from './lib/btc-sim.mjs';
import { secp, bytesToHex } from '../dapp/vendor/tacit-deps.min.js';
import { signAd } from '../dapp/fastbridge-board.js';
import { gatewayOf } from '../dapp/fastbridge-mailbox.js';
import { forgetQuorum } from '../dapp/fastbridge-rate.js';

const { discoverProviders, TAC_PAIR } = await import('../dapp/fast/discover.js');
const { openPair, loadLists } = await import('../dapp/fast/pair-wire.js');
const { SATS_ASSET, ETH_ASSET } = await import('../dapp/fastbridge-pair.js');

const tests = [];
const test = (name, fn) => tests.push([name, fn]);
const TAC = TAC_PAIR.btcAsset;
const key = (n) => new Uint8Array(32).fill(n);
const openWallet = (priv) => { T.wallet.priv = priv; T.wallet.pub = secp.getPublicKey(priv, true); };
const POOL = '0x000000000Ed1eabD231Be41d93b719056F7febFC';
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const T0 = Math.floor(Date.now() / 1000);
const ad = (n, over = {}) => {
  const p = key(n), gw = gatewayOf(p);
  return signAd({ claimPub: bytesToHex(secp.getPublicKey(p, true)), gateway: bytesToHex(gw.pub), btcAsset: TAC, evmAsset: TAC, minAmount: '1000000000', maxAmount: '5000000000', available: '2000000000', feeBps: 30, flatFee: '10000000', csvBlocks: 144, evmWindowSecs: 14400, name: 'p' + n, at: T0, until: T0 + 300, ...over }, p);
};
const reverse = { minAmount: '1000000', maxAmount: '100000000', available: '50000000', feeBps: 30, flatFee: '20000', csvBlocks: 96, evmWindowSecs: 14400 };
const pairAd = (n, over = {}) => ad(n, { btcAsset: SATS_ASSET, evmAsset: ETH_ASSET, minAmount: '50000', maxAmount: '5000000', available: '4000000', flatFee: '1000', ...over });

test('a provider of Bitcoin for ETH on the same board is not listed on the TAC bridge page, whose amounts would be read in the wrong unit, and a page of the pair finds it and not the TAC providers', async () => {
  const ads = [ad(3), pairAd(4, { reverse }), pairAd(5)];
  const fetchImpl = async (url) => (String(url) === 'https://board.example/ads' ? json({ ads }) : json({ error: 'no' }, 404));
  const tac = await discoverProviders({ providers: [], boards: ['https://board.example'], fetchImpl });
  assert.deepEqual(tac.map((p) => p.id), [ads[0].claimPub], 'the bridge page, by default, sees TAC providers only');
  assert.deepEqual(tac[0].assets, { btcAsset: TAC, evmAsset: TAC });
  const pair = await discoverProviders({ providers: [], boards: ['https://board.example'], fetchImpl, assets: { btcAsset: SATS_ASSET, evmAsset: ETH_ASSET } });
  // one the site's list names for a pair is asked for that pair alone: a page of TAC does not wait for it
  const asked = [], counting = (u, o) => { asked.push(String(u)); return Promise.resolve({ ok: false, status: 503, json: async () => ({}), text: async () => '' }); };
  const listed = [{ name: 'Pair', base: 'https://pair.example', claimPub: '02' + 'ab'.repeat(32), btcAsset: SATS_ASSET, evmAsset: ETH_ASSET }, { name: 'Any', base: 'https://any.example', claimPub: '02' + 'cd'.repeat(32) }];
  await discoverProviders({ providers: listed, boards: [], fetchImpl: counting });
  assert.ok(asked.length && asked.every((u) => u.startsWith('https://any.example/')), `for TAC only the one that names no other pair is asked: ${asked}`);
  asked.length = 0; await discoverProviders({ providers: listed, boards: [], fetchImpl: counting, assets: { btcAsset: SATS_ASSET, evmAsset: ETH_ASSET } });
  assert.ok(asked.some((u) => u.startsWith('https://pair.example/')), 'and for its own pair it is asked as before');
  assert.deepEqual(pair.map((p) => p.id).sort(), [ads[1].claimPub, ads[2].claimPub].sort());
  assert.deepEqual(pair.find((p) => p.id === ads[1].claimPub).assets, { btcAsset: SATS_ASSET, evmAsset: ETH_ASSET });
  assert.equal(pair.find((p) => p.id === ads[1].claimPub).reverse.minAmount, 1000000n);
  assert.equal('reverse' in pair.find((p) => p.id === ads[2].claimPub), false);
});

test('the same for a provider that serves HTTP, and an ad that names its assets with 0x and capitals is still the same asset', async () => {
  const info = (btcAsset, evmAsset) => ({ claimPub: '02' + 'ab'.repeat(32), btcAsset, evmAsset, minAmount: '1', maxAmount: '9', available: null, feeBps: 1, flatFee: '0', csvBlocks: 144, evmWindowSecs: 14400 });
  const serve = (i) => async (url) => (String(url).endsWith('/info') ? json(i) : json({ error: 'no' }, 404));
  const p = [{ base: 'https://lp.example', claimPub: '02' + 'ab'.repeat(32) }];
  assert.equal((await discoverProviders({ providers: p, boards: [], fetchImpl: serve(info(SATS_ASSET, '0x' + ETH_ASSET)) })).length, 0, 'not on the TAC page');
  const found = await discoverProviders({ providers: p, boards: [], fetchImpl: serve(info(SATS_ASSET, '0x' + ETH_ASSET.toUpperCase())), assets: { btcAsset: SATS_ASSET, evmAsset: ETH_ASSET } });
  assert.equal(found.length, 1);
  assert.deepEqual(found[0].assets, { btcAsset: SATS_ASSET, evmAsset: ETH_ASSET });
  assert.equal((await discoverProviders({ providers: p, boards: [], fetchImpl: serve(info(TAC, TAC)) })).length, 1, 'a TAC provider is still listed for the TAC page');
  assert.equal((await discoverProviders({ providers: p, boards: [], fetchImpl: serve({ ...info(TAC, TAC), btcAsset: undefined, evmAsset: undefined }) })).length, 1, 'one that names no assets (an old one) is taken as TAC\'s');
});

test('a provider that serves HTTP and has an ad on a board under the same key and assets keeps its HTTP terms and mark, and is called through the board; one whose ad differs is not', async () => {
  const pairAssets = { btcAsset: SATS_ASSET, evmAsset: ETH_ASSET };
  const ads = [pairAd(6, { reverse }), ad(7)];
  const infoOf = (claimPub, btcAsset, evmAsset) => ({ claimPub, btcAsset, evmAsset, minAmount: '60000', maxAmount: '7000000', available: '3000000', feeBps: 25, flatFee: '900', csvBlocks: 144, evmWindowSecs: 14400 });
  const infos = { 'https://pair.example': infoOf(ads[0].claimPub, SATS_ASSET, ETH_ASSET), 'https://tac.example': infoOf(ads[1].claimPub, SATS_ASSET, ETH_ASSET) };
  const asked = [];
  const fetchImpl = async (url) => {
    const u = String(url); asked.push(u);
    if (u === 'https://board.example/ads') return json({ ads });
    for (const [b, i] of Object.entries(infos)) {
      if (u === b + '/info') return json(i);
      if (u === b + '/reverse/info') return json({ direction: 'out', btcAsset: SATS_ASSET, evmAsset: ETH_ASSET, ...reverse, minAmount: '2000000' });
    }
    return json({ error: 'no' }, 404);
  };
  const providers = [{ name: 'Tacit', base: 'https://pair.example', claimPub: ads[0].claimPub }, { name: 'Other', base: 'https://tac.example', claimPub: ads[1].claimPub }];
  const list = await discoverProviders({ providers, boards: ['https://board.example'], fetchImpl, assets: pairAssets });
  assert.equal(list.length, 2);
  const merged = list.find((p) => p.id === ads[0].claimPub);
  assert.deepEqual(merged.ref, { kind: 'mailbox', boardBase: 'https://board.example', gateway: ads[0].gateway, claimPub: ads[0].claimPub });
  assert.equal(merged.http, true); assert.equal(merged.name, 'Tacit');
  assert.equal(merged.terms.feeBps, 25, 'the terms are the ones its /info gives');
  assert.equal(merged.reverse.minAmount, 2000000n, 'and the other direction\'s from its /reverse/info');
  const other = list.find((p) => p.id === ads[1].claimPub);
  assert.equal(other.ref.kind, 'http', 'an ad of other assets is not taken as its twin');
  assert.ok(asked.includes('https://pair.example/info'));
});

// the pool's RPC answers Chainlink's ETH / BTC aggregator with a real round (see tests/fastbridge-rate.test.mjs)
const REAL_ROUND = '0x000000000000000000000000000000000000000000000002000000000000637e00000000000000000000000000000000000000000000000000000000002ad77e000000000000000000000000000000000000000000000000000000006b042d18000000000000000000000000000000000000000000000000000000006b042d2f000000000000000000000000000000000000000000000002000000000000637e';
const uxFor = (rpc) => ({ cfg: { pool: POOL }, chainBindingHex: () => '0x' + '11'.repeat(32), rpc, pool: {}, balance: async () => ({ byAsset: {} }) });
// (its round, answer and round answered as read; its two times moved to a minute ago, so the round is never stale under the aggregator's 26 h whenever the test runs)
const freshRound = () => { const t = (Math.floor(Date.now() / 1000) - 60).toString(16).padStart(64, '0'); return REAL_ROUND.slice(0, 2 + 128) + t + t + REAL_ROUND.slice(2 + 256); };
const chainlinkRpc = async (m, p) => (m === 'eth_call' ? (p[0].data === '0x313ce567' ? '0x' + '0'.repeat(63) + '8' : freshRound()) : '0x0');
const mem = new Map();
const storage = { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => { mem.set(k, String(v)); }, removeItem: (k) => { mem.delete(k); }, key: (i) => [...mem.keys()][i] ?? null, get length() { return mem.size; } };

// the public nodes, each answering the aggregator at the block asked (a node may be made to answer another round)
const NODES = ['https://node-a.example', 'https://node-b.example', 'https://node-c.example'];
const nodeServe = (rounds = {}, asked = []) => async (url, init) => {
  const u = String(url);
  if (!NODES.includes(u)) return null;
  const b = JSON.parse(init.body);
  asked.push([u, b.method, b.params]);
  if (rounds[u] === 'down') return json({ error: 'down' }, 503);
  if (b.method === 'eth_blockNumber') return json({ jsonrpc: '2.0', id: b.id, result: '0x1500000' });
  if (b.method === 'eth_call') return json({ jsonrpc: '2.0', id: b.id, result: b.params[0].data === '0x313ce567' ? '0x' + '0'.repeat(63) + '8' : (rounds[u] || freshRound)() });
  return json({ jsonrpc: '2.0', id: b.id, error: { code: -32601, message: 'no' } });
};
// the same round with another answer (BTC per ETH), as a node that answers wrongly would give
const roundWith = (answer) => () => { const r = freshRound(); return r.slice(0, 2 + 64) + BigInt(answer).toString(16).padStart(64, '0') + r.slice(2 + 128); };

test('openPair: the page\'s own price is Chainlink read at one block from several nodes that agree, the providers are the pair\'s, and the Bitcoin address is the key\'s', async () => {
  const priv = key(31), pubHex = bytesToHex(secp.getPublicKey(priv, true));
  openWallet(priv);
  const asked = [], nodes = nodeServe({}, asked);
  const fetchImpl = async (url, init) => (await nodes(url, init)) || (String(url) === 'https://board.example/ads' ? json({ ads: [ad(3), pairAd(4, { reverse })] }) : json({ error: 'no' }, 404));
  const { pair, address, lists } = await openPair({ T, ux: uxFor(chainlinkRpc), priv, pubHex, hrp: 'tb', storage, fetchImpl, now: () => T0, priceNodes: NODES, lists: { providers: [], boards: ['https://board.example'] } });
  assert.equal(address, T.wallet.address());
  assert.deepEqual(lists.boards, ['https://board.example']);
  const ref = await pair.reference();
  assert.ok(Math.abs(ref.ethPerBtc - 1 / 0.02807678) < 1e-9);
  assert.equal(ref.source, '2 sources', 'two nodes are asked first (the page asks more only when they fail or disagree)');
  const calls = asked.filter(([, m, p]) => m === 'eth_call' && p[0].data === '0xfeaf968c');
  assert.deepEqual([...new Set(calls.map(([u]) => u))].sort(), NODES.slice(0, 2).sort(), 'the first two nodes are asked');
  assert.ok(calls.every(([, , p]) => p[1] === '0x' + (0x1500000 - 2).toString(16)), 'all at one block a little behind the tip');
  const ps = await pair.providers();
  assert.deepEqual(ps.map((p) => [p.id, p.dirs, p.minSats, p.maxSats]), [[pairAd(4).claimPub, ['b2e'], 50000n, 5000000n]], 'the TAC provider on the same board is not offered Bitcoin for ETH (and ETH for Bitcoin is asked only of a provider the site names)');
  assert.deepEqual(await pair.records(), [], 'a key that has swapped nothing has nothing to show');
});

test('the market price is not taken on one node\'s word: a node that answers another price leaves no price, and the quote is blocked; one node alone is not enough either', async () => {
  const priv = key(35), pubHex = bytesToHex(secp.getPublicKey(priv, true));
  openWallet(priv);
  const discover = async () => [];
  const off = roundWith(BigInt('0x2ad77e') * 110n / 100n);
  const one = await openPair({ T, ux: uxFor(chainlinkRpc), priv, pubHex, hrp: 'tb', storage, fetchImpl: nodeServe({ [NODES[1]]: off }), now: () => T0, priceNodes: NODES, discover, lists: { providers: [], boards: [] } });
  assert.equal(await one.pair.reference(), null, 'nodes that disagree give no price');
  const solo = await openPair({ T, ux: uxFor(chainlinkRpc), priv, pubHex, hrp: 'tb', storage, fetchImpl: nodeServe({ [NODES[0]]: 'down', [NODES[2]]: 'down' }), now: () => T0, priceNodes: NODES, discover, lists: { providers: [], boards: [] } });
  assert.equal(await solo.pair.reference(), null, 'one node that answers alone gives no price');
});

test('openPair refuses a key whose Bitcoin address is not the one the wallet reads, before anything is built that could spend from the wrong one', async () => {
  const priv = key(32);
  openWallet(key(33));
  await assert.rejects(() => openPair({ T, ux: uxFor(chainlinkRpc), priv, pubHex: 'aa', hrp: 'tb', storage, lists: { providers: [], boards: [] } }), /not the one the wallet reads\. Nothing was done/);
});

test('one tab at a time takes the steps: a pass that finds the lock held by another tab reads and steps nothing', async () => {
  const priv = key(34), pubHex = bytesToHex(secp.getPublicKey(priv, true));
  openWallet(priv);
  const asked = [];
  const had = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { locks: { request: async (name, opts, cb) => { asked.push([name, opts]); return cb(held ? null : {}); } } } });
  let held = true;
  try {
    const { pair } = await openPair({ T, ux: uxFor(chainlinkRpc), priv, pubHex, hrp: 'tb', storage, lists: { providers: [], boards: [] }, discover: async () => [] });
    assert.deepEqual(await pair.pump(), [], 'another tab holds the lock: only the records are read');
    held = false;
    assert.deepEqual(await pair.pump(), []);
    assert.deepEqual(asked.map((a) => a[0]), [`tacit-fastbridge-pair-tend:${pubHex}`, `tacit-fastbridge-pair-tend:${pubHex}`], 'the lock is the key\'s own');
    assert.deepEqual(asked[0][1], { ifAvailable: true }, 'never waited for: a tab that cannot have it reads instead');
  } finally { if (had) Object.defineProperty(globalThis, 'navigator', had); else delete globalThis.navigator; }
});

test('a start takes the key\'s own start lock, waiting for it; a browser with no Web Locks keeps a short lease, and a second tab within it is told to wait', async () => {
  const priv = key(36), pubHex = bytesToHex(secp.getPublicKey(priv, true));
  openWallet(priv);
  const asked = [];
  const had = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const opts = { T, ux: uxFor(chainlinkRpc), priv, pubHex, hrp: 'tb', storage, lists: { providers: [], boards: [] }, discover: async () => [] };
  try {
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { locks: { request: async (name, a, b) => { asked.push([name, typeof a === 'function' ? null : a]); return (typeof a === 'function' ? a : b)({}); } } } });
    const { pair } = await openPair(opts);
    await assert.rejects(() => pair.start({ blocked: 'not at this price' }), /not at this price/);
    assert.deepEqual(asked, [[`tacit-fastbridge-pair-start:${pubHex}`, null]], 'the key\'s own lock, waited for (no ifAvailable)');
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: {} });
    const lease = `tacit-fastbridge-pair-start:${pubHex}`;
    storage.setItem(lease, JSON.stringify({ at: Date.now(), me: 'other' }));
    const again = (await openPair(opts)).pair;
    await assert.rejects(() => again.start({ blocked: 'not at this price' }), /being started in another tab/);
    storage.setItem(lease, JSON.stringify({ at: Date.now() - 10 * 60e3, me: 'other' }));
    await assert.rejects(() => again.start({ blocked: 'not at this price' }), /not at this price/, 'an old lease is not waited on');
    assert.equal(storage.getItem(lease), null, 'and the start\'s own lease is let go');
  } finally { if (had) Object.defineProperty(globalThis, 'navigator', had); else delete globalThis.navigator; }
});

test('the lists are the ones the fast page names, and a file that cannot be read leaves no provider to ask rather than an error', async () => {
  assert.deepEqual(await loadLists(async () => json({ providers: [{ base: 'https://x' }], boards: ['https://b'] })), { providers: [{ base: 'https://x' }], boards: ['https://b'] });
  assert.deepEqual(await loadLists(async () => json({}, 404)), { providers: [], boards: [] });
  assert.deepEqual(await loadLists(async () => { throw new Error('offline'); }), { providers: [], boards: [] });
  assert.deepEqual(await loadLists(async () => json({ providers: 'no', boards: 7 })), { providers: [], boards: [] });
});

let passed = 0;
for (const [name, fn] of tests) {
  try { forgetQuorum(); await fn(); passed++; console.log(`  ok - ${name}`); } catch (e) { console.log(`  FAIL - ${name}\n${e.stack}`); process.exitCode = 1; }
}
if (fetched.length) { console.log('network reads attempted:', [...new Set(fetched)]); process.exitCode = 1; }
console.log(`\n${passed}/${tests.length} pair wiring checks passed`);
process.exit(process.exitCode || 0);
