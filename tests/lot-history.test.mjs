#!/usr/bin/env node
// dapp/lot-history.js: the slow answer for a lot the bridge has not reached. What a trace's words mean, that it is asked one note at a
// time and never twice for a transaction, that it waits when it is limited, and that a verdict is kept.
//   node tests/lot-history.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { makeLotHistory, unprovable, withHistory, traceAsk, LOT_HISTORY_KEY, LOT_HISTORY_GAP_MS } from '../dapp/lot-history.js';

let n = 0, fails = 0;
const test = async (name, fn) => { try { await fn(); n++; console.log(`  ok - ${name}`); } catch (e) { fails++; console.log(`  FAIL - ${name}\n         ${String(e.message).split('\n')[0]}`); } };
const tx = (c) => c.repeat(64);
const POOL = "trace failed: burndep-live-tracer: 5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c:0 carries an envelope this module does not recognize as a resolvable leaf (opcode 0x6d) — a Bitcoin shielded-pool shield or exit: the reflection proof does not follow notes through the pool";
const mem = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, v), m }; };

await test('what a failed trace says of the history', () => {
  assert.equal(unprovable(POOL), 'shielded');
  assert.equal(unprovable("input classified as 'crossout_mint'"), 'arrived');
  assert.equal(unprovable("input classified as 'swap_out'"), 'pool');
  assert.equal(unprovable("input classified as 'farm_harvest'"), 'pool');
  assert.equal(unprovable('resolvable leaf (opcode 0x41)'), 'other');
  assert.equal(unprovable('provenance exceeded maxDepth (256)'), 'long');
  assert.equal(unprovable('too many trace requests — retry in ~22s'), null, 'a limit says nothing of the history');
  assert.equal(unprovable('fetch failed'), null);
  assert.equal(unprovable(''), null);
});

await test('the words are the bridge\'s own (dapp/burndep-ux.js unprovableThrough)', () => {
  const ux = readFileSync(new URL('../dapp/burndep-ux.js', import.meta.url), 'utf8'), mine = readFileSync(new URL('../dapp/lot-history.js', import.meta.url), 'utf8');
  for (const piece of ["/classified as '([a-z_]+)'/", '/resolvable leaf \\(opcode 0x([0-9a-f]{2})\\)/i', "kind[1] === 'crossout_mint' ? 'arrived'", '/^(swap|lp_|harvest|protocol_fee|farm)/', '/^6[cd]$/i',
    '/not produced by a known cxfer and not a supply leaf|non-confidential input at index|atomic settlement whose asset input/']) {
    assert.ok(ux.includes(piece), `burndep-ux.js no longer has ${piece}: read unprovableThrough again and bring lot-history.js in line`);
    assert.ok(mine.includes(piece), `lot-history.js has not ${piece}`);
  }
});

await test('one note at a time, the first not yet answered, and never twice for a transaction', async () => {
  let t = 1_000_000; const asked = [];
  const h = makeLotHistory({ ask: async (note) => { asked.push(`${note.txid.slice(0, 2)}:${note.vout}`); return { status: 502, json: { ok: false, error: POOL } }; }, now: () => t });
  const lots = [{ txid: tx('a'), vout: 0 }, { txid: tx('a'), vout: 1 }, { txid: tx('b'), vout: 0 }];
  assert.equal(h.verdict(tx('a')), undefined);
  assert.equal(await h.step(lots), 'no');
  assert.equal(h.verdict(tx('a')), 'no'); assert.equal(h.verdict(tx('A')), 'no', 'whatever the case of the id');
  assert.equal(await h.step(lots), null, 'the gap has not passed');
  t += LOT_HISTORY_GAP_MS;
  assert.equal(await h.step(lots), 'no');
  assert.deepEqual(asked, ['aa:0', 'bb:0'], 'the second note of the same transaction was not asked about');
  t += LOT_HISTORY_GAP_MS;
  assert.equal(await h.step(lots), null, 'nothing is left to ask');
  assert.equal(asked.length, 2);
});

await test('a trace that is busy, limited or failed for another reason leaves no verdict', async () => {
  let t = 5_000_000, answer = { status: 429, json: { ok: false, error: 'too many trace requests — retry in ~200s', retryAfter: 200 } }, calls = 0;
  const h = makeLotHistory({ ask: async () => { calls++; return answer; }, now: () => t });
  const lots = [{ txid: tx('c'), vout: 0 }];
  assert.equal(await h.step(lots), null);
  t += LOT_HISTORY_GAP_MS; assert.equal(await h.step(lots), null); assert.equal(calls, 1, 'limited: it waits as long as it was told, past the gap');
  t += 200_000;
  answer = { status: 200, json: { ok: false, pending: true, read: 40 } };
  assert.equal(await h.step(lots), null); assert.equal(calls, 2);
  t += LOT_HISTORY_GAP_MS; answer = { status: 0, json: null };
  assert.equal(await h.step(lots), null); assert.equal(calls, 3);
  t += LOT_HISTORY_GAP_MS; answer = { status: 502, json: { ok: false, error: 'upstream timed out' } };
  assert.equal(await h.step(lots), null); assert.equal(h.verdict(tx('c')), undefined);
  t += LOT_HISTORY_GAP_MS; answer = { status: 200, json: { ok: true, hops: 3, bundle: {} } };
  assert.equal(await h.step(lots), 'yes'); assert.equal(h.verdict(tx('c')), 'yes');
});

await test('two asks do not run at once', async () => {
  let release; const gate = new Promise((r) => { release = r; }); let calls = 0;
  const h = makeLotHistory({ ask: async () => { calls++; await gate; return { status: 502, json: { error: POOL } }; }, now: () => 0, gapMs: 0 });
  const a = h.step([{ txid: tx('d'), vout: 0 }]), b = h.step([{ txid: tx('e'), vout: 0 }]);
  assert.equal(await b, null); assert.equal(h.busy, true);
  release(); assert.equal(await a, 'no'); assert.equal(calls, 1); assert.equal(h.busy, false);
});

await test('a verdict is kept in the browser, and bad entries there are not believed', async () => {
  const s = mem();
  const h = makeLotHistory({ ask: async () => ({ status: 502, json: { error: POOL } }), storage: s, now: () => 0, gapMs: 0 });
  await h.step([{ txid: tx('f'), vout: 2 }]);
  assert.deepEqual(JSON.parse(s.m.get(LOT_HISTORY_KEY)), { [tx('f')]: 'no' });
  const again = makeLotHistory({ ask: async () => { throw new Error('not asked'); }, storage: s, now: () => 0, gapMs: 0 });
  assert.equal(again.verdict(tx('f')), 'no');
  assert.equal(await again.step([{ txid: tx('f'), vout: 2 }]), null, 'and it is not asked about again');
  s.setItem(LOT_HISTORY_KEY, JSON.stringify({ [tx('1')]: 'maybe', nonsense: 'no', [tx('2')]: 'yes' }));
  const odd = makeLotHistory({ storage: s });
  assert.equal(odd.verdict(tx('1')), undefined); assert.equal(odd.verdict('nonsense'), undefined); assert.equal(odd.verdict(tx('2')), 'yes');
  s.setItem(LOT_HISTORY_KEY, '{not json');
  assert.equal(makeLotHistory({ storage: s }).size(), 0);
  assert.equal(makeLotHistory({ storage: { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); } } }).size(), 0, 'storage that cannot be read stops nothing');
});

await test('a new lot whose history cannot be proven reads as untracked; nothing else changes', async () => {
  const h = makeLotHistory({ ask: async ({ txid }) => (txid === tx('a') ? { status: 502, json: { error: POOL } } : { status: 200, json: { ok: true, hops: 1 } }), now: () => 0, gapMs: 0 });
  await h.step([{ txid: tx('a'), vout: 0 }]); await h.step([{ txid: tx('b'), vout: 0 }]);
  assert.equal(withHistory('new', tx('a'), h), 'untracked');
  assert.equal(withHistory('new', tx('b'), h), 'new', 'a history that can be proven still waits for the reflection');
  assert.equal(withHistory('new', tx('c'), h), 'new');
  assert.equal(withHistory('tracked', tx('a'), h), 'tracked'); assert.equal(withHistory('untracked', tx('b'), h), 'untracked');
  assert.equal(withHistory('new', tx('a'), null), 'new'); assert.equal(withHistory(undefined, tx('a'), h), undefined);
});

await test('the ask sends the bridge\'s own request and never throws', async () => {
  let seen = null;
  const ok = traceAsk('https://api.example', { fetchImpl: async (url, init) => { seen = { url, init }; return { status: 502, json: async () => ({ ok: false, error: POOL }) }; } });
  const r = await ok({ txid: tx('a'), vout: 1 });
  assert.equal(seen.url, 'https://api.example/reflection/burndep/trace?network=mainnet'); assert.equal(seen.init.method, 'POST');
  assert.deepEqual(JSON.parse(seen.init.body), { note: { txid: tx('a'), vout: 1 }, assetId: 'f0bbe868af10c6c67652a99709bf32048d1aa7194efe3e9a1ef1bde43f94762b', maxDepth: 256 });
  assert.equal(r.status, 502); assert.equal(unprovable(r.json.error), 'shielded');
  const down = traceAsk('https://api.example', { fetchImpl: async () => { throw new Error('offline'); } });
  assert.deepEqual(await down({ txid: tx('a'), vout: 0 }), { status: 0, json: null });
});

console.log(fails ? `\n${fails} of ${n + fails} lot-history checks FAILED` : `\n${n} lot-history checks passed`);
process.exit(fails ? 1 : 0);
