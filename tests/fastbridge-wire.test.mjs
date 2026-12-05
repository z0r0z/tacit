// The page's wiring (dapp/fast/wire.js) on the real tacit.js: the Bitcoin address it checks, the key's TAC notes it lists, the providers it
// finds, and a provider and a user, each opened from its own key, reaching each other through a board. The modules import by site
// path ("/x.js?cb=..."), which a loader hook maps to dapp/. The pool wallet, the explorers and the board are stood in for by one fetch.
//   node tests/fastbridge-wire.test.mjs        (Node 22)

import { register } from 'node:module';
register('data:text/javascript,' + encodeURIComponent(`const D = ${JSON.stringify(new URL('../dapp', import.meta.url).href)};
export async function resolve(spec, ctx, next) {
  if (spec.startsWith('/') && !spec.startsWith('//')) return next(D + spec.split('?')[0], ctx);
  return next(spec, ctx);
}`));

import assert from 'node:assert/strict';
import { tacit as T, fetched } from './lib/btc-sim.mjs';
import { secp, bytesToHex } from '../dapp/vendor/tacit-deps.min.js';
import { makeBoard, adLabel } from '../dapp/fastbridge-board.js';
import { termsOf, makeLocalStore } from '../dapp/fastbridge-client.js';
import { makeBoardHandler } from '../fastbridge-lp/lib/board-http.mjs';

const { openFast, openReverse, openProvider, discoverProviders, counterFor, notesOf, untrackedFirst, followed, lineageScreen, TAC_ASSET, EXPLORERS } = await import('../dapp/fast/wire.js');

const tests = [];
const test = (name, fn) => tests.push([name, fn]);
const TAC = 10n ** 8n;
const key = (n) => new Uint8Array(32).fill(n);
const openWallet = (priv) => { T.wallet.priv = priv; T.wallet.pub = secp.getPublicKey(priv, true); };
const POOL = '0x000000000Ed1eabD231Be41d93b719056F7febFC';
const utxo = (n, confirmed = true, value = 546) => ({ txid: String(n).repeat(64), vout: 0, value, status: { confirmed } });
const holdings = (entries) => new Map(entries);
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
// what the bridge's trace says of notes, by the first character of their txid (anything not listed could not be read)
const verdicts = (table) => async (ns) => new Map(ns.map((n) => [`${n.txid}:${n.vout}`, table[n.txid[0]] || { state: 'unread', error: 'down' }]));
const follows = verdicts({ 1: { state: 'tracked' }, 2: { state: 'tracked' }, 3: { state: 'tracked' } });

test('the key\'s TAC notes: confirmed ones, as the lock takes them, and none for an asset the wallet does not hold', async () => {
  T._testSetScanHoldingsOverride(() => holdings([[TAC_ASSET, { utxos: [
    { utxo: utxo(1), amount: 5000n, blinding: 7n, commitment: 'x' }, { utxo: utxo(2, false), amount: 900n, blinding: 8n }, { utxo: utxo(3), amount: 250n, blinding: '0x09' },
  ] }], ['ab'.repeat(32), { utxos: [{ utxo: utxo(4), amount: 1n, blinding: 1n }] }]]));
  const notes = await notesOf(T);
  assert.deepEqual(notes.map((n) => [n.txid[0], n.vout, n.value, n.amount, n.blinding]), [['1', 0, 546, 5000n, 7n], ['3', 0, 546, 250n, 9n]]);
  T._testSetScanHoldingsOverride(() => holdings([]));
  assert.deepEqual(await notesOf(T), []);
  T._testSetScanHoldingsOverride(() => null);
  assert.deepEqual(await notesOf(T), []);
  T._testSetScanHoldingsOverride(null);
});

test('openFast: the address, the notes and the balance of the key, and the quotes of every provider asked, the best first', async () => {
  const priv = key(5), pubHex = bytesToHex(secp.getPublicKey(priv, true));
  openWallet(priv);
  T._testSetScanHoldingsOverride(() => holdings([[TAC_ASSET, { utxos: [{ utxo: utxo(1), amount: 5000n, blinding: 7n }, { utxo: utxo(2), amount: 700n, blinding: 8n }] }]]));
  const claimA = '02' + 'aa'.repeat(32), claimB = '03' + 'bb'.repeat(32), claimC = '03' + 'cc'.repeat(32);
  const quote = (claimPub, evmAmount) => ({ id: claimPub.slice(2, 34), btcAsset: TAC_ASSET, btcValue: '1000', evmAsset: '0x' + TAC_ASSET, evmAmount: String(evmAmount), claimPub, csvBlocks: 144, evmWindowSecs: 14400, minConfs: 1, created: Math.floor(Date.now() / 1000), validUntil: Math.floor(Date.now() / 1000) + 600 });
  const counters = {
    [claimA]: { quote: async () => quote(claimA, 990) }, [claimB]: { quote: async () => quote(claimB, 997) },
    [claimC]: { quote: async () => { throw new Error('down'); } },
  };
  const s = await openFast({ T, withKey: (fn) => fn(T), ux: { cfg: { pool: POOL } }, priv, pubHex, hrp: 'tb', counterFor: (ref) => counters[ref.claimPub] });
  assert.equal(s.address, T.wallet.address());
  assert.equal(await s.balance(), 5700n);
  assert.deepEqual((await s.notes()).map((n) => n.amount), [5000n, 700n]);
  const ps = [{ name: 'A', ref: { kind: 'http', claimPub: claimA } }, { name: 'B', ref: { kind: 'http', claimPub: claimB } }, { name: 'C', ref: { kind: 'http', claimPub: claimC } }];
  const r = await s.quoteAll(ps, 1000n);
  assert.deepEqual(r.quotes.map((x) => [x.provider.name, x.quote.evmAmount]), [['B', 997n], ['A', 990n]]);
  assert.deepEqual(r.failed.map((x) => x.provider.name), ['C']);
  assert.deepEqual(await s.records(), [], 'nothing under way for this key');
  // a provider that quotes with another key than its entry pins is refused by the client
  const claimD = '02' + 'dd'.repeat(32);
  counters[claimD] = { quote: async () => quote(claimB, 990) };
  const bad = await s.quoteAll([{ name: 'D', ref: { kind: 'http', claimPub: claimD } }], 1000n);
  assert.match(bad.failed[0].error.message, /key is not the one this page expects/);
  T._testSetScanHoldingsOverride(null);
});

test('a form that picks a note bridges exactly that note: `only` names the notes a bridge may spend', async () => {
  const priv = key(6), pubHex = bytesToHex(secp.getPublicKey(priv, true));
  openWallet(priv);
  T._testSetScanHoldingsOverride(() => holdings([[TAC_ASSET, { utxos: [{ utxo: utxo(1), amount: 5000n, blinding: 7n }, { utxo: utxo(2), amount: 700n, blinding: 8n }, { utxo: utxo(3), amount: 900n, blinding: 9n }] }]]));
  const s = await openFast({ T, withKey: (fn) => fn(T), ux: { cfg: { pool: POOL } }, priv, pubHex, hrp: 'tb', counterFor: () => ({}), vet: follows });
  let got = null;
  s.market.start = async (o) => { got = o; return { rec: {} }; };
  const q = [{ provider: { ref: { kind: 'http', claimPub: '02' + 'aa'.repeat(32) } }, quote: { btcValue: 100n } }];
  await s.start({ quotes: q, only: [{ txid: utxo(2).txid, vout: 0 }] });
  assert.deepEqual(got.notes.map((n) => n.amount), [700n], 'the one picked and no other');
  await s.start({ quotes: q, only: [{ txid: utxo(3).txid, vout: 0 }, { txid: utxo(1).txid, vout: 0 }] });
  assert.deepEqual(got.notes.map((n) => n.amount), [5000n, 900n]);
  await s.start({ quotes: q, only: [{ txid: 'f'.repeat(64), vout: 0 }] });
  assert.deepEqual(got.notes, [], 'a note that is not the key\'s is not found, and nothing is spent');
  T._testSetScanHoldingsOverride(null);
});

test('the steps of a key\'s bridges are taken by one page at a time: the others show what is stored, and one takes over when the first closes', async () => {
  const priv = key(7), pubHex = bytesToHex(secp.getPublicKey(priv, true));
  openWallet(priv);
  const queue = [];
  let held = false;
  const locks = { request: (name, cb) => new Promise((resolve) => {
    const go = async () => { held = true; try { resolve(await cb({ name })); } finally { held = false; const next = queue.shift(); if (next) next(); } };
    if (held) queue.push(go); else go();
  }) };
  const had = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', { value: { locks }, configurable: true });
  try {
    const open = () => openFast({ T, withKey: (fn) => fn(T), ux: { cfg: { pool: POOL } }, priv, pubHex, hrp: 'tb', counterFor: () => ({}) });
    const [a, b] = [await open(), await open()], log = [], shown = [];
    for (const [n, x] of [['a', a], ['b', b]]) x.market.run = () => { log.push(`${n} tends`); return () => log.push(`${n} stops`); };
    const stopA = a.run({ everyMs: 5 }), stopB = b.run({ everyMs: 5, onChange: (l) => shown.push(l) });
    await new Promise((r) => setTimeout(r, 30));
    assert.deepEqual(log, ['a tends'], 'only the first tends');
    assert.ok(shown.length > 0 && Array.isArray(shown[0]), 'the second shows what is stored');
    stopA();
    await new Promise((r) => setTimeout(r, 30));
    assert.deepEqual(log, ['a tends', 'a stops', 'b tends'], 'the second takes over when the first closes');
    stopB();
    assert.deepEqual(log.slice(-1), ['b stops']);
  } finally { if (had) Object.defineProperty(globalThis, 'navigator', had); else delete globalThis.navigator; }
});

test('a swap spends the notes the bridge does not take directly (out of the shielded pool, untracked) when they alone cover it', () => {
  const n = (c, amount) => ({ txid: c.repeat(64), vout: 0, amount });
  const pool = n('a', 1000n), tracked = n('b', 5000n), fresh = n('c', 300n), all = [tracked, pool, fresh];
  const tracks = new Map([[`${tracked.txid}:0`, 'tracked'], [`${pool.txid}:0`, 'untracked'], [`${fresh.txid}:0`, 'new']]);
  const covers = (want) => (rest) => rest.reduce((s, x) => s + x.amount, 0n) >= want;
  assert.deepEqual(untrackedFirst(all, tracks, covers(1000n)), [pool, fresh], 'the untracked notes cover it: the tracked one is kept');
  assert.deepEqual(untrackedFirst(all, tracks, covers(2000n)), all, 'they do not: every note may be spent');
  assert.deepEqual(untrackedFirst(all, null, covers(10n)), all, 'tracking unknown: every note');
  assert.deepEqual(untrackedFirst([tracked], tracks, covers(10n)), [tracked], 'only tracked notes: those');
  assert.deepEqual(untrackedFirst([pool], tracks, () => false), [pool], 'only untracked notes: those, without asking');
});

test('followed: a note the bridge\'s proof cannot follow is left out and the pick made again, so no lock is built on it', async () => {
  const n = (c, amount) => ({ txid: c.repeat(64), vout: 0, amount });
  const exit = n('a', 5000n), small = n('b', 800n), big = n('c', 3000n);
  // largest first until covered, as the lock picks
  const picker = (want) => async (set) => { let sum = 0n; const out = []; for (const x of [...set].sort((p, q) => (p.amount > q.amount ? -1 : 1))) { out.push(x); sum += x.amount; if (sum >= want) return out; } return null; };
  const table = { a: { state: 'unprovable', through: 'shielded', at: 'f'.repeat(64) }, b: { state: 'traced', hops: 3 }, c: { state: 'tracked' } };
  const asked = [];
  const vet = async (ns) => { asked.push(ns.map((x) => x.txid[0]).join('')); return verdicts(table)(ns); };

  // the exit would be picked first (the largest): it is refused, and the pick is made again from what is left
  const set = await followed([[exit, small, big]], picker(2000n), vet);
  assert.deepEqual(set.map((x) => x.txid[0]), ['b', 'c'], 'the notes the lock may spend, without the exit');
  assert.deepEqual(asked, ['a', 'c'], 'each pick was looked at, and only the notes picked');

  // what the preferred notes leave, once the exit is out, does not cover it: every other note is tried
  asked.length = 0;
  const tiers = [[exit, small], [exit, small, big]];
  assert.deepEqual((await followed(tiers, picker(2000n), vet)).map((x) => x.txid[0]), ['b', 'c'], 'falls back to the notes it kept back, without the exit');

  // all that is left cannot cover it: the error says what was left out, and what else the key holds
  const err = await followed([[exit, small]], picker(2000n), vet).catch((e) => e);
  assert.equal(err.code, 'lineage');
  assert.deepEqual(err.refused.map((r) => [r.txid[0], r.through, r.amount]), [['a', 'shielded', 5000n]]);
  assert.equal(err.left, 800n);

  // everything followed: the set comes back as it was, and a history too long for the proof is not refused
  const same = [small, big, n('d', 1n)];
  assert.deepEqual(await followed([same], picker(10n), verdicts({ b: { state: 'traced' }, c: { state: 'long', hops: 300, max: 255 }, d: { state: 'tracked' } })), same);
});

test('followed: a note whose history could not be read stops the lock; one that is refused is dealt with first', async () => {
  const n = (c, amount) => ({ txid: c.repeat(64), vout: 0, amount });
  const exit = n('a', 5000n), unread = n('e', 700n), ok = n('b', 800n);
  const all = (set) => async () => set;
  const err = await followed([[unread]], all([unread]), verdicts({})).catch((e) => e);
  assert.equal(err.code, 'lineage_unread');
  assert.deepEqual(err.unread, [`${unread.txid}:0`]);
  // the exit is refused and the pick made again, which no longer holds the note that could not be read
  const again = async (set) => (set.some((x) => x === exit) ? [exit, unread] : [ok]);
  const set = await followed([[exit, unread, ok]], again, verdicts({ a: { state: 'unprovable', through: 'other' }, b: { state: 'tracked' } }));
  assert.deepEqual(set, [unread, ok], 'the lock then picks the same notes');
});

test('a lock is not built on a note out of the shielded pool: the lock looks at the notes it would spend, and takes the others', async () => {
  const priv = key(7), pubHex = bytesToHex(secp.getPublicKey(priv, true));
  openWallet(priv);
  // utxo 1 is an exit from the pool, 2 and 3 are followed; the exit is the largest, and the lock picks the smallest that covers or else the largest first
  T._testSetScanHoldingsOverride(() => holdings([[TAC_ASSET, { utxos: [{ utxo: utxo(1), amount: 5000n, blinding: 7n }, { utxo: utxo(2), amount: 700n, blinding: 8n }, { utxo: utxo(3), amount: 900n, blinding: 9n }] }]]));
  const vet = verdicts({ 1: { state: 'unprovable', through: 'shielded' }, 2: { state: 'traced', hops: 4 }, 3: { state: 'tracked' } });
  // the reflection tracks utxo 3 only, so the lock prefers 1 and 2 (the bridge does not take them directly) while they cover it
  const tt = { ...T, bridgeUx: () => ({ noteTracking: async (ns) => new Map(ns.map((x) => [`${x.txid}:${x.vout}`, x.txid[0] === '3' ? 'tracked' : 'untracked'])) }) };
  const open = (v) => openFast({ T: tt, withKey: (fn) => fn(tt), ux: { cfg: { pool: POOL } }, priv, pubHex, hrp: 'tb', counterFor: () => ({}), vet: v });
  const s = await open(vet);
  let got = null;
  s.market.start = async (o) => { got = o; return { rec: {} }; };
  const provider = { ref: { kind: 'http', claimPub: '02' + 'aa'.repeat(32) } };
  const quotes = (v) => [{ provider, quote: { btcValue: v } }];
  await s.start({ quotes: quotes(1500n) });
  assert.deepEqual(got.notes.map((n) => n.amount), [700n, 900n], 'the exit is not among the notes the lock may spend, and the tracked note is then spent too');
  // only the exit, or more than the others hold: nothing is built, and it says why
  for (const [q, only] of [[100n, [{ txid: utxo(1).txid, vout: 0 }]], [3000n, undefined]]) {
    got = null;
    const e = await s.start({ quotes: quotes(q), ...(only ? { only } : {}) }).catch((x) => x);
    assert.equal(e.code, 'lineage', `${q}`);
    assert.equal(got, null, 'no lock was begun');
    assert.equal(e.refused[0].through, 'shielded');
  }
  // the cost of the lock is read from the same notes: the exit fails it the same way, before any lock is built
  const e = await s.cost({ quote: { btcValue: 100n }, provider, only: [{ txid: utxo(1).txid, vout: 0 }] }).catch((x) => x);
  assert.equal(e.code, 'lineage');
  // a history that could not be read stops the lock (it is not guessed at)
  const down = await open(verdicts({}));
  down.market.start = async () => { throw new Error('built a lock on a guess'); };
  assert.equal((await down.start({ quotes: quotes(100n) }).catch((x) => x)).code, 'lineage_unread');
  T._testSetScanHoldingsOverride(null);
});

test('the lock goes to the best provider that takes what it must spend: a provider that takes any TAC is given the notes the bridge\'s proof does not follow, and the others are not', async () => {
  const priv = key(8), pubHex = bytesToHex(secp.getPublicKey(priv, true));
  openWallet(priv);
  // utxo 1 is an exit from the shielded pool (the largest), 3 is followed; nothing is tracked by the reflection
  T._testSetScanHoldingsOverride(() => holdings([[TAC_ASSET, { utxos: [{ utxo: utxo(1), amount: 5000n, blinding: 7n }, { utxo: utxo(3), amount: 900n, blinding: 9n }] }]]));
  const asked = [];
  const vet = async (ns) => { asked.push(ns.map((n) => n.txid[0]).join('')); return verdicts({ 1: { state: 'unprovable', through: 'shielded' }, 3: { state: 'tracked' } })(ns); };
  const tt = { ...T, bridgeUx: () => ({ noteTracking: async () => new Map() }) };
  const s = await openFast({ T: tt, withKey: (fn) => fn(tt), ux: { cfg: { pool: POOL } }, priv, pubHex, hrp: 'tb', counterFor: () => ({}), vet });
  const started = [];
  s.market.start = async (o) => { started.push(o); return { rec: {}, provider: o.quotes[0].provider }; };
  const prov = (name, anyTac) => ({ name, ref: { kind: 'http', claimPub: '02' + name.charCodeAt(0).toString(16).repeat(32) }, terms: { anyTac } });
  const cheap = prov('Cheap', false), open = prov('Open', true), screen2 = prov('Other', false);
  const q = (provider, evm) => ({ provider, quote: { btcValue: 4000n, evmAmount: evm } });
  // 4,000 TAC can only be locked by spending the exit: the better quote is a provider that screens, so it is passed over for the one that takes any
  await s.start({ quotes: [q(cheap, 3990n), q(open, 3980n)] });
  assert.equal(started.length, 1);
  assert.deepEqual(started[0].quotes.map((x) => x.provider.name), ['Open'], 'the lock is begun with the provider that takes it');
  assert.deepEqual(started[0].notes.map((n) => n.amount), [5000n, 900n], 'with the notes that cover the amount, the exit among them');
  // only providers that screen: nothing is built, and it says why
  const e = await s.start({ quotes: [q(cheap, 3990n), q(screen2, 3980n)] }).catch((x) => x);
  assert.equal(e.code, 'lineage'); assert.equal(started.length, 1, 'no lock was begun');
  // an amount the followed TAC covers needs no such provider: the best quote is used, with notes the bridge follows
  const small = (provider, evm) => ({ provider, quote: { btcValue: 800n, evmAmount: evm } });
  await s.start({ quotes: [small(cheap, 790n), small(open, 780n)] });
  assert.deepEqual(started[1].quotes.map((x) => x.provider.name), ['Cheap']);
  assert.deepEqual(s.market.clientFor(cheap.ref).pickNotes(started[1].notes, 800n).notes.map((n) => n.amount), [900n], 'the lock spends the followed note alone');
  // the cost for a provider that takes any TAC still reads the notes the lock would spend: a note the regular bridge can
  // still burn is not locked into a history the provider cannot burn, and a pool exit is still taken
  asked.length = 0;
  await s.cost({ quote: { btcValue: 4000n }, provider: open }).catch(() => {});
  assert.ok(asked.length > 0, 'the hop budget reads the notes a provider that takes any TAC would be paid in');
  const refused = await s.cost({ quote: { btcValue: 4000n }, provider: cheap }).catch((x) => x);
  assert.equal(refused.code, 'lineage');
  T._testSetScanHoldingsOverride(null);
});

test('reach: whether a lock for an amount can be built from notes the bridge\'s proof follows, needs a provider that takes any TAC, or cannot be covered; and the look at a history reports how far it is', async () => {
  const priv = key(9), pubHex = bytesToHex(secp.getPublicKey(priv, true));
  openWallet(priv);
  T._testSetScanHoldingsOverride(() => holdings([[TAC_ASSET, { utxos: [{ utxo: utxo(1), amount: 5000n, blinding: 7n }, { utxo: utxo(3), amount: 900n, blinding: 9n }] }]]));
  const seen = [];
  const vet = async (ns, o) => { seen.push(o); return verdicts({ 1: { state: 'unprovable', through: 'shielded' }, 3: { state: 'tracked' } })(ns); };
  const tt = { ...T, bridgeUx: () => ({ noteTracking: async () => new Map() }) };
  const open = (v) => openFast({ T: tt, withKey: (fn) => fn(tt), ux: { cfg: { pool: POOL } }, priv, pubHex, hrp: 'tb', counterFor: () => ({}), vet: v });
  const s = await open(vet);
  assert.equal(await s.reach(800n), 'all', 'the followed note covers it: any provider will do');
  assert.equal(await s.reach(4000n), 'any', 'it must spend the exit: only a provider that takes any TAC will do');
  assert.equal(await s.reach(10000n), 'none', 'the notes do not cover it');
  assert.equal((await open(verdicts({})).then((x) => x.reach(800n)).catch((e) => e)).code, 'lineage_unread', 'a history that could not be read is not guessed at');
  // the progress hook is handed to the look at the history
  const onProgress = () => {};
  seen.length = 0;
  const prov = { name: 'Cheap', ref: { kind: 'http', claimPub: '02' + 'cc'.repeat(32) }, terms: { anyTac: false } };
  const e = await s.cost({ quote: { btcValue: 4000n }, provider: prov, onProgress }).catch((x) => x);
  assert.equal(e.code, 'lineage'); assert.ok(seen.length && seen.every((o) => o && o.onProgress === onProgress), 'each look reports to the page');
  T._testSetScanHoldingsOverride(null);
});

test('a provider switched not to take TAC out of the shielded pool does not say it takes any: its ad leaves `anyTac` out, and the user\'s side reads it as screening', async () => {
  const pPriv = key(11), pPub = bytesToHex(secp.getPublicKey(pPriv, true));
  let providerAddress = null;
  const { fetchImpl, posts } = world({ coinsFor: (addr) => (addr === providerAddress ? [{ txid: 'c'.repeat(64), vout: 0, value: 200000, status: { confirmed: true, block_height: 1 } }] : []) });
  const uxP = { cfg: { pool: POOL }, chainBindingHex: () => '0x' + '11'.repeat(32), rpc: async () => '0x0', balance: async () => ({ byAsset: { ['0x' + TAC_ASSET]: { notes: [{ value: 5000n * TAC, leaf: '0x' + 'ab'.repeat(32) }] } } }) };
  openWallet(pPriv);
  const provider = await openProvider({ T, ux: uxP, priv: pPriv, pubHex: pPub, boards: ['https://board.example'], fetchImpl, hrp: 'tb', pollMs: 15, tickSecs: 1 });
  providerAddress = provider.address;
  await provider.start({ settings: { feeBps: 30, flatFee: TAC, minAmount: 10n * TAC, maxAmount: 1000n * TAC, anyTac: false }, accept: true });
  try {
    await new Promise((r) => setTimeout(r, 80));
    const ad = posts.at(-1);
    assert.ok(ad && !('anyTac' in ad), 'the ad says nothing of it');
    const found = await discoverProviders({ providers: [], boards: ['https://board.example'], fetchImpl });
    assert.equal(found.length, 1); assert.equal(found[0].terms.anyTac, false);
  } finally { provider.stop(); }
  T._testSetScanHoldingsOverride(null);
});

test('the provider\'s screen: a note the bridge\'s proof cannot follow refuses the lock, one that could not be read asks again, notes that are followed go on', async () => {
  const n = (c) => ({ txid: c.repeat(64), vout: 0 });
  const screen = (table) => lineageScreen(verdicts(table));
  assert.equal(await screen({ 1: { state: 'tracked' }, 2: { state: 'traced', hops: 3 }, 3: { state: 'long', hops: 300, max: 255 } })([n('1'), n('2'), n('3')]), null, 'followed notes, and a history too long for the proof, go on');
  const refused = await screen({ 1: { state: 'tracked' }, 2: { state: 'unprovable', through: 'shielded' } })([n('1'), n('2')]);
  assert.match(refused.why, /history the bridge's proof does not follow/); assert.ok(!refused.retry);
  const unread = await screen({ 1: { state: 'tracked' } })([n('1'), n('2')]);
  assert.equal(unread.retry, true, 'a note with no verdict is asked about again');
  assert.ok(!(await screen({ 1: { state: 'unprovable' }, 2: { state: 'unread' } })([n('1'), n('2')])).retry, 'a note that cannot be followed ends it whatever else is unread');
});

test('a provider that refuses TAC out of the shielded pool but names a price says so in its signed ad, and the user\'s side reads it; one that takes any TAC, or names none, says nothing of a price', async () => {
  for (const [settings, want] of [[{ anyTac: false, lineageBps: 200 }, 200], [{ anyTac: false }, null], [{ anyTac: true, lineageBps: 200 }, null]]) {
    const pPriv = key(11), pPub = bytesToHex(secp.getPublicKey(pPriv, true));
    let providerAddress = null;
    const { fetchImpl, posts } = world({ coinsFor: (addr) => (addr === providerAddress ? [{ txid: 'c'.repeat(64), vout: 0, value: 200000, status: { confirmed: true, block_height: 1 } }] : []) });
    const uxP = { cfg: { pool: POOL }, chainBindingHex: () => '0x' + '11'.repeat(32), rpc: async () => '0x0', balance: async () => ({ byAsset: { ['0x' + TAC_ASSET]: { notes: [{ value: 5000n * TAC, leaf: '0x' + 'ab'.repeat(32) }] } } }) };
    openWallet(pPriv);
    const provider = await openProvider({ T, ux: uxP, priv: pPriv, pubHex: pPub, boards: ['https://board.example'], fetchImpl, hrp: 'tb', pollMs: 15, tickSecs: 1 });
    providerAddress = provider.address;
    await provider.start({ settings: { feeBps: 30, flatFee: TAC, minAmount: 10n * TAC, maxAmount: 1000n * TAC, ...settings }, accept: true });
    try {
      await new Promise((r) => setTimeout(r, 80));
      const ad = posts.at(-1);
      assert.equal(ad && ad.lineageBps !== undefined ? ad.lineageBps : null, want, JSON.stringify(settings));
      const found = await discoverProviders({ providers: [], boards: ['https://board.example'], fetchImpl });
      assert.equal(found.length, 1); assert.equal(found[0].terms.lineageBps, want);
    } finally { provider.stop(); }
    T._testSetScanHoldingsOverride(null);
  }
});

test('a provider that says nothing of it screens: only an ad or info that says `anyTac: true` is read as taking any TAC', () => {
  const base = { claimPub: '02' + 'ab'.repeat(32), minAmount: '1', maxAmount: '2', feeBps: 1, flatFee: '0' };
  assert.equal(termsOf(base).anyTac, false);
  assert.equal(termsOf({ ...base, anyTac: 'yes' }).anyTac, false, 'only the value true');
  assert.equal(termsOf({ ...base, anyTac: true }).anyTac, true);
});

test('a key whose Bitcoin address is not the wallet\'s is refused before anything is built', async () => {
  const priv = key(5);
  openWallet(key(6));
  await assert.rejects(() => openFast({ T, withKey: (fn) => fn(T), ux: { cfg: { pool: POOL } }, priv, pubHex: 'x', hrp: 'tb' }), /not the one the wallet reads/);
  openWallet(priv);
});

test('counters: a provider that serves HTTP, one reached through a board, and one that is not there', async () => {
  const seen = [];
  const http = counterFor({ kind: 'http', base: 'https://lp.example' }, { fetchImpl: async (url) => { seen.push(url); return json({ claimPub: '02' + 'ab'.repeat(32) }); } });
  assert.equal((await http.info()).claimPub, '02' + 'ab'.repeat(32));
  assert.deepEqual(seen, ['https://lp.example/info']);
  assert.equal(typeof counterFor({ kind: 'mailbox', boardBase: 'https://board.example', gateway: '02' + 'cd'.repeat(32) }).quote, 'function');
  await assert.rejects(() => counterFor(null).quote(5), /the provider is not reachable from here/);
});

// one fetch for the explorers and the board of the stand-in world
function world({ coinsFor }) {
  const board = makeBoard();
  const handle = makeBoardHandler(board);
  const posts = [];
  const fetchImpl = async (url, init = {}) => {
    const u = new URL(String(url));
    if (u.host === 'board.example') {
      const method = init.method || 'GET';
      const body = init.body ? JSON.parse(init.body) : null;
      if (method === 'PUT' && u.pathname === '/ad') posts.push(body);
      const r = await handle({ method, path: u.pathname, body });
      return json(r.body, r.status);
    }
    if (u.host === 'mempool.space') {
      if (u.pathname === '/api/fee-estimates') return json({ 3: 4, 6: 2 });
      const m = /^\/api\/address\/([0-9a-z]+)\/utxo$/.exec(u.pathname);
      if (m) return json(coinsFor(m[1]));
    }
    return json({ error: 'not found' }, 404);
  };
  return { board, fetchImpl, posts };
}

test('a provider and a user, each from its own key, find and reach each other through a board; what the provider can take is in its ad', async () => {
  const pPriv = key(7), pPub = bytesToHex(secp.getPublicKey(pPriv, true)), uPriv = key(8), uPub = bytesToHex(secp.getPublicKey(uPriv, true));
  let providerAddress = null;
  const { fetchImpl, posts } = world({ coinsFor: (addr) => (addr === providerAddress ? [{ txid: 'c'.repeat(64), vout: 0, value: 200000, status: { confirmed: true, block_height: 1 } }] : []) });
  // the provider's pool wallet holds 5,000 TAC as one note
  const uxP = {
    cfg: { pool: POOL }, chainBindingHex: () => '0x' + '11'.repeat(32), rpc: async () => '0x0',
    balance: async () => ({ byAsset: { ['0x' + TAC_ASSET]: { notes: [{ value: 5000n * TAC, leaf: '0x' + 'ab'.repeat(32) }] } } }),
  };
  openWallet(pPriv);
  const provider = await openProvider({ T, ux: uxP, priv: pPriv, pubHex: pPub, boards: ['https://board.example'], fetchImpl, hrp: 'tb', pollMs: 15, tickSecs: 1 });
  providerAddress = provider.address;
  const inv = await provider.inventory();
  assert.deepEqual([inv.pool, inv.address === provider.address], [5000n * TAC, true]);
  assert.deepEqual(await provider.status(), { running: false, accepting: false, open: 0, done: 0, earned: 0n, lastError: null, lastTake: null, held: null, taking: false, listed: null, adError: null });
  await provider.start({ settings: { feeBps: 30, flatFee: TAC, minAmount: 10n * TAC, maxAmount: 1000n * TAC }, accept: true });
  try {
    await new Promise((r) => setTimeout(r, 80));
    assert.ok(posts.length >= 1, 'the ad is posted when the provider starts');
    const ad = posts.at(-1);
    assert.deepEqual([ad.claimPub, ad.feeBps, ad.flatFee, ad.minAmount, ad.maxAmount, ad.available, ad.name], [provider.claimPub, 30, String(TAC), String(10n * TAC), String(1000n * TAC), String(1000n * TAC), `Provider ${provider.claimPub.slice(2, 8)}`]);
    assert.equal((await provider.status()).running, true);

    // the user finds it among the ads, and asks it for a quote through the board
    const found = await discoverProviders({ providers: [], boards: ['https://board.example'], fetchImpl });
    assert.equal(found.length, 1);
    assert.deepEqual([found[0].id, found[0].ref.kind, found[0].terms.feeBps, found[0].terms.flatFee, found[0].terms.available], [provider.claimPub, 'mailbox', 30, TAC, 1000n * TAC]);
    assert.equal(ad.anyTac, true, 'the provider says in its signed ad that it takes TAC whatever its history'); assert.equal(found[0].terms.anyTac, true, 'and the user\'s side reads it');
    openWallet(uPriv);
    T._testSetScanHoldingsOverride(() => holdings([[TAC_ASSET, { utxos: [{ utxo: utxo(1), amount: 500n * TAC, blinding: 7n }] }]]));
    const s = await openFast({ T, withKey: (fn) => fn(T), ux: { cfg: { pool: POOL } }, priv: uPriv, pubHex: uPub, hrp: 'tb', fetchImpl, call: { pollMs: 5 } });
    const r = await s.quoteAll(found, 100n * TAC);
    assert.deepEqual(r.failed, []);
    assert.deepEqual([r.quotes[0].quote.btcValue, r.quotes[0].quote.evmAmount, r.quotes[0].quote.fee], [100n * TAC, 9_870_000_000n, 130_000_000n]);
    assert.equal(r.quotes[0].quote.claimPub, provider.claimPub);
    T._testSetScanHoldingsOverride(null);
  } finally { provider.stop(); }
  assert.equal((await provider.status()).running, false);
  // a provider that only finishes what is open takes no requests and posts no ad
  const before = posts.length;
  openWallet(pPriv);
  await provider.start({ accept: false });
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(posts.length, before);
  assert.deepEqual([(await provider.status()).running, (await provider.status()).accepting], [true, false]);
  provider.stop();
});

test('a provider away from its page takes on nothing new: no ad is posted and a quote is declined, until it is back', async () => {
  const pPriv = key(9), pPub = bytesToHex(secp.getPublicKey(pPriv, true)), uPriv = key(10), uPub = bytesToHex(secp.getPublicKey(uPriv, true));
  const { fetchImpl, posts } = world({ coinsFor: () => [] });
  const uxP = {
    cfg: { pool: POOL }, chainBindingHex: () => '0x' + '11'.repeat(32), rpc: async () => '0x0',
    balance: async () => ({ byAsset: { ['0x' + TAC_ASSET]: { notes: [{ value: 5000n * TAC, leaf: '0x' + 'ab'.repeat(32) }] } } }),
  };
  let here = true;
  openWallet(pPriv);
  const provider = await openProvider({ T, ux: uxP, priv: pPriv, pubHex: pPub, boards: ['https://board.example'], fetchImpl, hrp: 'tb', pollMs: 15, tickSecs: 1, present: () => here });
  await provider.start({ settings: { feeBps: 30, flatFee: TAC, minAmount: 10n * TAC, maxAmount: 1000n * TAC }, accept: true });
  try {
    await new Promise((r) => setTimeout(r, 80));
    assert.ok(posts.length >= 1, 'present: the ad is posted');
    const found = await discoverProviders({ providers: [], boards: ['https://board.example'], fetchImpl });
    openWallet(uPriv);
    T._testSetScanHoldingsOverride(() => holdings([[TAC_ASSET, { utxos: [{ utxo: utxo(1), amount: 500n * TAC, blinding: 7n }] }]]));
    const s = await openFast({ T, withKey: (fn) => fn(T), ux: { cfg: { pool: POOL } }, priv: uPriv, pubHex: uPub, hrp: 'tb', fetchImpl, call: { pollMs: 5 } });
    here = false;
    const away = await s.quoteAll(found, 100n * TAC);
    assert.equal(away.quotes.length, 0);
    assert.match(String(away.failed[0].error.message), /away from its page/, 'the user is told why');
    const posted = posts.length;
    await new Promise((r) => setTimeout(r, 1200));
    // the publisher posts every minute; what matters is that nothing it posts while away is an ad
    assert.equal(posts.length, posted, 'no ad while away');
    here = true;
    const back = await s.quoteAll(found, 100n * TAC);
    assert.equal(back.quotes.length, 1, 'back at the page, it quotes');
    T._testSetScanHoldingsOverride(null);
  } finally { provider.stop(); }
});

test('a provider can tell whether bridgers see it: `listed` while its ad stands, `adError` when the board turns it away, `taking` false while the tab is away; a tab that comes back posts at once', async () => {
  const pPriv = key(13), pPub = bytesToHex(secp.getPublicKey(pPriv, true));
  const w = world({ coinsFor: () => [] });
  let refuse = false;
  const fetchImpl = async (url, init = {}) => {
    const u = new URL(String(url));
    return refuse && u.host === 'board.example' && init.method === 'PUT' && u.pathname === '/ad' ? json({ error: 'the board has all the ads it takes' }, 503) : w.fetchImpl(url, init);
  };
  const uxP = {
    cfg: { pool: POOL }, chainBindingHex: () => '0x' + '11'.repeat(32), rpc: async () => '0x0',
    balance: async () => ({ byAsset: { ['0x' + TAC_ASSET]: { notes: [{ value: 5000n * TAC, leaf: '0x' + 'ab'.repeat(32) }] } } }),
  };
  // a page with a tab that can be hidden and shown: the provider listens for it only while it runs
  const listeners = new Set();
  const doc = { hidden: false, addEventListener: (t, f) => { if (t === 'visibilitychange') listeners.add(f); }, removeEventListener: (t, f) => { if (t === 'visibilitychange') listeners.delete(f); } };
  let here = true;
  const settings = { feeBps: 30, flatFee: TAC, minAmount: 10n * TAC, maxAmount: 1000n * TAC };
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  openWallet(pPriv);
  const provider = await openProvider({ T, ux: uxP, priv: pPriv, pubHex: pPub, boards: ['https://board.example'], fetchImpl, hrp: 'tb', pollMs: 15, tickSecs: 1, present: () => here });
  globalThis.document = doc;
  try {
    // nothing to say before it runs
    let st = await provider.status();
    assert.deepEqual([st.taking, st.listed, st.adError], [false, null, null]);
    await provider.start({ settings, accept: true });
    await wait(80);
    st = await provider.status();
    assert.equal(st.taking, true);
    assert.equal(st.adError, null);
    assert.equal(st.listed.name, adLabel({ claimPub: provider.claimPub, name: `Provider ${provider.claimPub.slice(2, 8)}` }), 'it is listed under the label its ad gives');
    assert.ok(st.listed.until > Math.floor(Date.now() / 1000), 'for as long as the ad stands');
    assert.equal(listeners.size, 1, 'it listens for the tab coming back while it runs');

    // away: no new bridges, and the ad that still stands is no longer one bridgers can use (the panel says paused)
    here = false; doc.hidden = true; listeners.forEach((f) => f());
    st = await provider.status();
    assert.equal(st.taking, false);
    // back: it posts at once, not at the next minute's post
    const before = w.posts.length;
    here = true; doc.hidden = false; listeners.forEach((f) => f());
    await wait(60);
    assert.equal(w.posts.length, before + 1, 'the ad is posted when the tab is back');
    assert.equal((await provider.status()).taking, true);

    // stopped: the ad left on the board is not claimed, and the listener is gone
    provider.stop();
    st = await provider.status();
    assert.deepEqual([st.running, st.taking, st.listed, st.adError], [false, false, null, null]);
    assert.equal(listeners.size, 0, 'nothing is listened for once it has stopped');

    // the board turns the ad away: the reason is kept for the panel, and nothing is listed
    refuse = true;
    await provider.start({ settings, accept: true });
    await wait(80);
    st = await provider.status();
    assert.equal(st.listed, null);
    assert.match(st.adError, /the board has all the ads it takes/);
    // it recovers on its own when a post is taken again (here, a tab coming back)
    refuse = false; listeners.forEach((f) => f());
    await wait(60);
    st = await provider.status();
    assert.equal(st.adError, null); assert.ok(st.listed);
  } finally { provider.stop(); delete globalThis.document; }
});

test('discovering providers: the ones that serve HTTP are checked against their pinned key, one entry for each key, an unreachable one left out', async () => {
  const claimA = '02' + 'aa'.repeat(32), claimB = '03' + 'bb'.repeat(32);
  const info = (claimPub) => ({ claimPub, btcAsset: TAC_ASSET, evmAsset: TAC_ASSET, minAmount: '1000000000', maxAmount: '5000000000', available: null, feeBps: 20, flatFee: '0', csvBlocks: 144, evmWindowSecs: 14400 });
  const fetchImpl = async (url) => {
    const u = String(url);
    if (u === 'https://a.example/info') return json(info(claimA));
    if (u === 'https://b.example/info') return json(info(claimB));
    if (u === 'https://liar.example/info') return json(info(claimB));
    return json({ error: 'down' }, 503);
  };
  const found = await discoverProviders({
    providers: [{ name: 'A', base: 'https://a.example', claimPub: claimA }, { name: 'Liar', base: 'https://liar.example', claimPub: claimA }, { name: 'Gone', base: 'https://gone.example' }, { name: 'B', base: 'https://b.example' }],
    boards: ['https://nowhere.example'], fetchImpl,
  });
  assert.deepEqual(found.map((p) => [p.name, p.ref.kind, p.terms.feeBps, p.terms.available]).sort(), [['A', 'http', 20, null], ['B', 'http', 20, null]]);
  assert.deepEqual(found.map((p) => p.id).sort(), [claimA, claimB].sort());
});

test('openReverse: the providers a key has asked are remembered and every one is tended, a swap asked for and not yet locked is listed, and a provider that fails costs the others nothing', async () => {
  const priv = key(21), pubHex = bytesToHex(secp.getPublicKey(priv, true));
  openWallet(priv);
  const mem = new Map();
  const storage = { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => { mem.set(k, String(v)); }, removeItem: (k) => { mem.delete(k); }, key: (i) => [...mem.keys()][i] ?? null, get length() { return mem.size; } };
  const uxR = { cfg: { pool: POOL }, chainBindingHex: () => '0x' + '11'.repeat(32), rpc: async () => '0x0', pool: {}, balance: async () => ({ byAsset: {} }) };
  const A = { id: '02' + 'aa'.repeat(32), name: 'Alpha', ref: { kind: 'mailbox', boardBase: 'https://b.example', gateway: '02' + 'a1'.repeat(32) } };
  const B = { id: '03' + 'bb'.repeat(32), name: 'Beta', ref: { kind: 'http', base: 'https://beta.example' } };
  const log = [];
  let betaDown = false;
  const recOf = (id, created, over = {}) => ({ id, phase: 'done', title: 'Done', ended: true, amount: '1000', receive: '990', created, ...over });
  const clients = {
    [A.id]: { quote: async (u) => { log.push(['quote', 'A', u]); return { id: 'qa', evmAmount: u }; }, start: async ({ quote }) => { log.push(['start', 'A', quote.id]); return { swapId: '11'.repeat(36) }; }, pump: async () => { log.push(['pump', 'A']); return [recOf('a1', 30)]; }, records: async () => [recOf('a1', 30)] },
    [B.id]: { quote: async () => ({}), start: async () => ({ swapId: '22'.repeat(36) }), pump: async () => { log.push(['pump', 'B']); if (betaDown) throw new Error('beta is down'); return [recOf('b1', 50)]; }, records: async () => [recOf('b1', 50)] },
  };
  const open = () => openReverse({ T, withKey: (fn) => fn(T), ux: uxR, priv, pubHex, hrp: 'tb', storage, now: () => 1000, clientOf: (p) => clients[p.id] });
  // The user's Bitcoin side must read the notes the provider locks (the chain adapter's note reader, which only `forNotes` builds): the Ethereum-locker machine
  // asks it whether the lock's notes cross lanes. The fakes here cannot show its absence, so the source is what is held to it.
  const wireSrc = (await import('node:fs')).readFileSync(new URL('../dapp/fast/wire.js', import.meta.url), 'utf8');
  assert.match(wireSrc.slice(wireSrc.indexOf('export async function openReverse')), /seedTag: 'tacit-fastbridge-user-reverse-seed', forNotes: true/, 'the key\'s Bitcoin side reads notes, as a provider\'s does');
  const r = await open();
  assert.equal(r.address, T.wallet.address());
  assert.deepEqual(await r.records(), [], 'a key that has asked no provider has nothing to show, and tends nothing');
  assert.deepEqual(await r.pump(), []); assert.equal(log.length, 0);
  const q = await r.quote({ provider: A, units: 500n });
  assert.deepEqual(log.at(-1), ['quote', 'A', 500n]);
  await r.start({ provider: A, quote: q });
  await r.start({ provider: A, quote: q });
  await r.start({ provider: B, quote: { id: 'qb' } });
  const kept = JSON.parse(mem.get(`tacit-fastbridge-reverse-v1:mainnet:${pubHex}:providers`));
  assert.deepEqual(kept.map((p) => [p.id, p.name, p.ref.kind]), [[A.id, 'Alpha', 'mailbox'], [B.id, 'Beta', 'http']], 'each provider asked is kept once, with how to reach it');
  // a page that opens again, from the same storage, tends both without being told of them
  const again = await open();
  log.length = 0;
  const recs = await again.pump();
  assert.deepEqual(log.map((l) => l.join(':')).sort(), ['pump:A', 'pump:B']);
  assert.deepEqual(recs.map((x) => [x.id, x.provider]), [['b1', 'Beta'], ['a1', 'Alpha']], 'newest first, each with the provider it is with');
  // one that fails shows what is kept for it, and the other still answers (a pass that throws, an explorer that refuses, must not empty the list while a swap goes on)
  betaDown = true;
  const during = await again.pump();
  assert.deepEqual(during.map((x) => x.id).sort(), ['a1', 'b1'], 'the failed provider\'s kept swaps are still listed, the other provider answers');
  assert.equal(during.find((x) => x.id === 'b1').provider, 'Beta');
  betaDown = false;

  // asked for, not yet locked: it is in the quote store only
  const quotesOfA = makeLocalStore(`tacit-fastbridge-reverse-v1:mainnet:${pubHex}:${A.id}:quotes:`, storage);
  const swapsOfA = makeLocalStore(`tacit-fastbridge-reverse-v1:mainnet:${pubHex}:${A.id}:swaps:`, storage);
  const waiting = { id: 'q1', swapId: 'cc'.repeat(36), evmAmount: '2000', btcValue: '1990', startedAt: 900 };
  await quotesOfA.put(waiting);
  await quotesOfA.put({ id: 'q2', evmAmount: '300', btcValue: '290' });                                              // quoted, never started: not listed
  await quotesOfA.put({ id: 'q3', swapId: 'dd'.repeat(36), evmAmount: '400', btcValue: '390', startedAt: 880, settled: true });   // its offer was taken: the swap's own record shows
  await quotesOfA.put({ id: 'q4', swapId: 'ee'.repeat(36), evmAmount: '500', btcValue: '490', startedAt: 850, settled: true, gaveUp: 'the provider never locked' });
  await quotesOfA.put({ id: 'q5', swapId: 'ff'.repeat(36), evmAmount: '600', btcValue: '590', startedAt: 1000 - 8 * 86400, settled: true, gaveUp: 'the lock is not by the provider\'s key' });   // long ago: not listed
  const shown = await again.records();
  const asks = shown.filter((x) => x.id.length === 72);
  assert.deepEqual(asks.map((x) => [x.id.slice(0, 2), x.phase, x.ended, x.amount, x.receive, x.provider]), [['cc', 'asked', false, '2000', '1990', 'Alpha'], ['ee', 'aborted', true, '500', '490', 'Alpha']], 'the one waiting, and the one the provider never locked for; not the unstarted, the taken, or the old');
  assert.match(asks.find((x) => x.phase === 'asked').detail, /Your TAC is not locked until it has/);
  assert.match(asks.find((x) => x.phase === 'aborted').detail, /^the provider never locked\. Nothing of yours was locked\.$/);
  // the provider locks and its offer is taken: the swap has a record, and the waiting line goes
  await swapsOfA.put({ id: waiting.swapId, phase: 'accepted' });
  assert.equal((await again.records()).filter((x) => x.id === waiting.swapId).length, 0, 'the waiting line is gone once the swap has a record of its own (the real client lists that one; this fake client has none)');

  // tended by one pass at a time, and stopped
  const seen = [];
  const stop = again.run({ everyMs: 15, onChange: (x) => seen.push(x.map((y) => y.id).join()) });
  await new Promise((res) => setTimeout(res, 120));
  stop();
  const n = log.filter((l) => l[0] === 'pump').length;
  await new Promise((res) => setTimeout(res, 80));
  assert.ok(seen.length >= 1 && seen.some((s) => /a1/.test(s)), 'the passes reported the swaps');
  assert.equal(log.filter((l) => l[0] === 'pump').length, n, 'and none ran after it was stopped');
});

test('discovering providers on a board: one that sells the other way too is listed with the terms of that direction, one that does not is listed as it always was', async () => {
  const { signAd } = await import('../dapp/fastbridge-board.js');
  const { gatewayOf } = await import('../dapp/fastbridge-mailbox.js');
  const T0 = Math.floor(Date.now() / 1000);
  const ad = (n, over = {}) => {
    const p = new Uint8Array(32).fill(n), gw = gatewayOf(p);
    return signAd({ claimPub: bytesToHex(secp.getPublicKey(p, true)), gateway: bytesToHex(gw.pub), btcAsset: TAC_ASSET, evmAsset: TAC_ASSET, minAmount: '1000000000', maxAmount: '5000000000', available: '2000000000', feeBps: 30, flatFee: '10000000', csvBlocks: 144, evmWindowSecs: 14400, name: 'p' + n, at: T0, until: T0 + 300, ...over }, p);
  };
  const reverse = { minAmount: '2000000000', maxAmount: '9000000000', available: null, feeBps: 45, flatFee: '20000000', csvBlocks: 72, evmWindowSecs: 14400 };
  const ads = [ad(3, { reverse }), ad(4)];
  const fetchImpl = async (url) => (String(url) === 'https://board.example/ads' ? json({ ads }) : json({ error: 'no' }, 404));
  const found = await discoverProviders({ providers: [], boards: ['https://board.example'], fetchImpl });
  const both = found.find((p) => p.id === ads[0].claimPub), one = found.find((p) => p.id === ads[1].claimPub);
  assert.deepEqual(both.reverse, { feeBps: 45, flatFee: 20000000n, minAmount: 2000000000n, maxAmount: 9000000000n, available: null, csvBlocks: 72, evmWindowSecs: 14400 }, 'its own terms, as numbers the page can compare (null: it could not say what it can take)');
  assert.equal(both.terms.feeBps, 30, 'the forward terms are the ad\'s own');
  assert.equal('reverse' in one, false, 'a provider that sells one way has no reverse entry');
  assert.equal(both.terms.available, 2000000000n);
});

test('the explorers the page reads: mempool.space first, then our own node, then blockstream and the mirrors, all allowed by the pages that read them', async () => {
  assert.deepEqual(EXPLORERS, ['https://mempool.space/api', 'https://tacit-node-gw.onrender.com/btc/api', 'https://blockstream.info/api', 'https://mempool.bitaroo.net/api', 'https://mempool.ninja/api', 'https://btcscan.org/api', 'https://mempool.emzy.de/api']);   // emzy last: it refuses connections from some networks
  const { readFileSync } = await import('node:fs');
  for (const page of ['dapp/index.html', 'dapp/fast/index.html', 'dapp/btc/index.html']) {
    const csp = (readFileSync(new URL(`../${page}`, import.meta.url), 'utf8').match(/connect-src[^;"]*/g) || []).join(' ');
    for (const e of EXPLORERS) assert.ok(csp.includes(new URL(e).origin), `${page} allows ${new URL(e).origin}`);
  }
  assert.equal(TAC_ASSET, 'f0bbe868af10c6c67652a99709bf32048d1aa7194efe3e9a1ef1bde43f94762b');
});

// ── a bridge no one provider can take, split across several ──

// three providers that take any TAC, with the room and rate each has; each is asked for a quote of its own part and the amounts asked are logged
function splitSession(heldTac, { down = new Set() } = {}) {
  const priv = key(14), pubHex = bytesToHex(secp.getPublicKey(priv, true));
  openWallet(priv);
  T._testSetScanHoldingsOverride(() => holdings([[TAC_ASSET, { utxos: heldTac.map((a, i) => ({ utxo: utxo(i + 1), amount: BigInt(a) * TAC, blinding: BigInt(7 + i) })) }]]));
  const claim = { a: '02' + 'aa'.repeat(32), b: '03' + 'bb'.repeat(32), c: '03' + 'cc'.repeat(32) };
  const asked = [];
  const quoteOf = (id, bps) => async (amount) => {
    asked.push([id, BigInt(amount) / TAC]);
    if (down.has(id)) throw new Error('the provider did not answer');
    const fee = (BigInt(amount) * BigInt(bps)) / 10000n;
    return { id: `q${id}${amount}`.slice(0, 32).padEnd(32, '0'), btcAsset: TAC_ASSET, btcValue: String(amount), evmAsset: '0x' + TAC_ASSET, evmAmount: String(BigInt(amount) - fee), claimPub: claim[id], csvBlocks: 144, evmWindowSecs: 14400, minConfs: id === 'c' ? 2 : 1, created: Math.floor(Date.now() / 1000), validUntil: Math.floor(Date.now() / 1000) + 600 };
  };
  const counters = { [claim.a]: { quote: quoteOf('a', 100) }, [claim.b]: { quote: quoteOf('b', 200) }, [claim.c]: { quote: quoteOf('c', 400) } };
  const terms = (cap, bps, any = true) => ({ feeBps: bps, flatFee: 0n, minAmount: 10n * TAC, maxAmount: 1000n * TAC, available: BigInt(cap) * TAC, anyTac: any });
  const providers = [{ id: claim.a, name: 'A', ref: { kind: 'http', claimPub: claim.a }, terms: terms(500, 100) }, { id: claim.b, name: 'B', ref: { kind: 'http', claimPub: claim.b }, terms: terms(400, 200) }, { id: claim.c, name: 'C', ref: { kind: 'http', claimPub: claim.c }, terms: terms(300, 400) }];
  const open = () => openFast({ T, withKey: (fn) => fn(T), ux: { cfg: { pool: POOL } }, priv, pubHex, hrp: 'tb', counterFor: (ref) => (ref ? counters[ref.claimPub] : {}) });
  return { open, providers, asked, claim };
}

test('a split bridge: the parts are planned across the providers, each is quoted by its own provider for its own amount, with notes of its own, and what the lot costs is added up', async () => {
  const w = splitSession([900, 300, 250, 100]);
  const s = await w.open();
  s.market.sweepCost = async ({ legs }) => ({ ok: true, legs: legs.map(() => ({ total: 1200, take: 546, fee: 654 })) });
  const o = await s.sweepOffer(w.providers, 1000n * TAC);
  assert.equal(o.ok, true);
  assert.deepEqual(o.legs.map((l) => [l.provider.name, l.amount / TAC]), [['A', 500n], ['B', 400n], ['C', 100n]], 'the cheapest rate is filled first, the dearest takes the rest');
  assert.deepEqual(w.asked.map(([id, a]) => `${id}${a}`).sort(), ['a500', 'b400', 'c100'], 'each provider was asked about its own part only');
  assert.equal(o.legs.reduce((sum, l) => sum + l.quote.btcValue, 0n), 1000n * TAC);
  const used = o.legs.flatMap((l) => l.notes.map((n) => n.txid));
  assert.equal(new Set(used).size, used.length, 'no note is in two parts');
  o.legs.forEach((l) => assert.ok(l.notes.reduce((sum, n) => sum + n.amount, 0n) >= l.amount, 'a part\'s notes cover it'));
  assert.equal(o.fee, 17n * TAC, '1% of 500, 2% of 400 and 4% of 100');
  assert.equal(o.receive, 983n * TAC);
  assert.equal(o.minConfs, 2, 'the slowest part sets the time');
  assert.deepEqual([o.cost.total, o.cost.take, o.cost.short], [3600, 1638, false]);
  assert.deepEqual(o.high, { fee: false, take: false });
  T._testSetScanHoldingsOverride(null);
});

test('a split bridge that cannot be had says why: the providers hold too little together, the notes cannot be shared out, or a provider did not quote and no other split is left', async () => {
  const w = splitSession([900, 300, 250, 100]);
  const s = await w.open();
  s.market.sweepCost = async ({ legs }) => ({ ok: true, legs: legs.map(() => ({ total: 1 })) });
  assert.deepEqual(await s.sweepOffer(w.providers, 1300n * TAC), { ok: false, why: 'size' }, 'A, B and C hold 1,200 together');
  // one note of 1,000 funds one lock: two parts cannot both draw on it
  const one = splitSession([1000]);
  const t = await one.open();
  const n = await t.sweepOffer(one.providers, 800n * TAC);
  assert.deepEqual([n.ok, n.why, n.parts, n.notes, n.held / TAC], [false, 'notes', 2, 1, 1000n]);
  assert.equal(n.fit, 500n * TAC, 'what the one note can carry: the most any one provider takes whole (A, 500)');
  assert.equal(await t.maxNow(one.providers), 500n * TAC, 'and Max says the same');
  // a provider that does not answer is left out and the split planned again over the rest; with none left it says so
  const down = splitSession([900, 300, 250, 100], { down: new Set(['c']) });
  const d = await down.open();
  d.market.sweepCost = async ({ legs }) => ({ ok: true, legs: legs.map(() => ({ total: 1 })) });
  const again = await d.sweepOffer(down.providers, 800n * TAC);
  assert.equal(again.ok, true, 'A and B can take 800 without C');
  assert.deepEqual(again.legs.map((l) => l.provider.name).sort(), ['A', 'B']);
  const stuck = await d.sweepOffer(down.providers, 1000n * TAC);
  assert.deepEqual([stuck.ok, stuck.why], [false, 'busy'], 'without C the two hold 900');
  assert.match(stuck.error.message, /did not answer/);
  // a provider the page was told to leave out is not asked
  down.asked.length = 0;
  const left = await d.sweepOffer(down.providers, 800n * TAC, { exclude: new Set([down.claim.b]) });
  assert.equal(left.ok, false);
  assert.ok(!down.asked.some(([id]) => id === 'b'));
  T._testSetScanHoldingsOverride(null);
});

test('starting a split bridge hands the market the parts as quoted, each with its own notes, and every note of the key', async () => {
  const w = splitSession([900, 300, 250, 100]);
  const s = await w.open();
  s.market.sweepCost = async ({ legs }) => ({ ok: true, legs: legs.map(() => ({ total: 1 })) });
  const o = await s.sweepOffer(w.providers, 1000n * TAC);
  let got = null;
  s.market.sweep = async (a) => { got = a; return { id: 'x', started: [], failed: [] }; };
  await s.startSweep(o);
  assert.deepEqual(got.legs.map((l) => [l.provider.name, l.quote.btcValue / TAC]), o.legs.map((l) => [l.provider.name, l.amount / TAC]));
  assert.deepEqual(got.legs.map((l) => l.notes), o.legs.map((l) => l.notes));
  assert.equal(got.notes.length, 4, 'every note of the key, so no lock funds itself from one');
  T._testSetScanHoldingsOverride(null);
});

test('hop budget: a note the regular bridge can still burn is not locked, a long history already past it still can be, and a followable note is not spent with one that is not', async () => {
  const priv = key(15), pubHex = bytesToHex(secp.getPublicKey(priv, true));
  openWallet(priv);
  T._testSetScanHoldingsOverride(() => holdings([[TAC_ASSET, { utxos: [
    { utxo: utxo(1), amount: 1000n, blinding: 1n }, { utxo: utxo(2), amount: 1000n, blinding: 2n },
    { utxo: utxo(3), amount: 600n, blinding: 3n }, { utxo: utxo(4), amount: 600n, blinding: 4n },
    { utxo: utxo(5), amount: 500n, blinding: 5n }, { utxo: utxo(6), amount: 900n, blinding: 6n },
    { utxo: utxo(7), amount: 50n, blinding: 7n },
  ] }]]));
  const vet = verdicts({
    1: { state: 'traced', hops: 255 }, 2: { state: 'traced', hops: 253 },
    3: { state: 'traced', hops: 200 }, 4: { state: 'traced', hops: 200 },
    5: { state: 'unprovable', through: 'shielded' }, 6: { state: 'tracked' },
    7: { state: 'long', hops: 300, max: 255 },
  });
  const s = await openFast({ T, withKey: (fn) => fn(T), ux: { cfg: { pool: POOL } }, priv, pubHex, hrp: 'tb', counterFor: () => ({}), vet });
  let got = null;
  s.market.start = async (o) => { got = o; return { rec: {} }; };
  const screen = { name: 'Screen', ref: { kind: 'http', claimPub: '02' + '11'.repeat(32) }, terms: { anyTac: false } };
  const open = { name: 'Open', ref: { kind: 'http', claimPub: '02' + '22'.repeat(32) }, terms: { anyTac: true } };
  const q = (provider, amount, evm) => ({ provider, quote: { btcValue: amount, evmAmount: evm } });
  const only = (...ns) => ns.map((n) => ({ txid: utxo(n).txid, vout: 0 }));

  const direct = await s.start({ quotes: [q(screen, 1000n, 990n), q(open, 1000n, 980n)], only: only(1) }).catch((e) => e);
  assert.equal(direct.code, 'hop_budget');
  assert.equal(direct.hop, 'direct');
  assert.equal(got, null, 'the 255-hop note was not locked, for a provider that screens or one that takes any TAC');

  await s.start({ quotes: [q(screen, 1000n, 990n)], only: only(2) });
  assert.deepEqual(got.notes.map((n) => n.txid[0]), ['2'], '253 hops still burns after the lock and the claim');

  got = null;
  const joined = await s.start({ quotes: [q(screen, 1000n, 990n)], only: only(3, 4) }).catch((e) => e);
  assert.equal(joined.hop, 'split');
  assert.equal(got, null, 'two 200-hop notes are not spent in one lock');
  await s.start({ quotes: [q(screen, 600n, 590n)], only: only(3) });
  assert.deepEqual(got.notes.map((n) => n.txid[0]), ['3'], 'one of them, on its own, is locked');

  got = null;
  const poison = await s.start({ quotes: [q(open, 1200n, 1190n)], only: only(5, 6) }).catch((e) => e);
  assert.equal(poison.hop, 'poison');
  assert.equal(got, null, 'the tracked note is not spent together with the pool exit');
  await s.start({ quotes: [q(open, 400n, 390n)], only: only(5) });
  assert.deepEqual(got.notes.map((n) => n.txid[0]), ['5'], 'the pool exit on its own is still taken by a provider that takes any TAC');

  await s.start({ quotes: [q(screen, 50n, 40n)], only: only(7) });
  assert.deepEqual(got.notes.map((n) => n.txid[0]), ['7'], 'a history already past 255 stays the provider\'s rule');

  assert.equal(await s.reach(1000n), 'all', 'the 253-hop note covers it once the 255-hop note is left out');
  T._testSetScanHoldingsOverride(() => holdings([[TAC_ASSET, { utxos: [{ utxo: utxo(1), amount: 1000n, blinding: 1n }] }]]));
  assert.equal(await s.reach(1000n), 'none', 'a 255-hop note is not a fast-bridge candidate');
  T._testSetScanHoldingsOverride(null);
});

let passed = 0, ran = 0;
for (const [name, fn] of tests) {
  ran++;
  try { await fn(); passed++; console.log(`  ok - ${name}`); } catch (e) { console.log(`  FAIL - ${name}\n${e.stack}`); process.exitCode = 1; }
}
if (fetched.length) { console.log('network reads attempted:', [...new Set(fetched)]); process.exitCode = 1; }
console.log(`\n${passed}/${ran} fast wiring checks passed`);
process.exit(process.exitCode || 0);
