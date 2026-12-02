#!/usr/bin/env node
// dapp/lot-history.js: the slow answer for a lot the bridge has not reached. What a trace's words mean and which of them mark a lot, that it
// is asked one note at a time by one asker in the browser, never twice for a transaction, that a note with no answer does not hold up the
// rest, that it stays out of the way when it is limited, and that a verdict is kept.
//   node tests/lot-history.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { makeLotHistory, unprovable, withHistory, traceAsk, LOT_HISTORY_KEY, LOT_HISTORY_NEXT_KEY, LOT_HISTORY_GAP_MS, LOT_HISTORY_LIMITED_MS, LOT_HISTORY_RETRY_MS } from '../dapp/lot-history.js';

let n = 0, fails = 0;
const test = async (name, fn) => { try { await fn(); n++; console.log(`  ok - ${name}`); } catch (e) { fails++; console.log(`  FAIL - ${name}\n         ${String(e.message).split('\n')[0]}`); } };
const tx = (c) => c.repeat(64);
const POOL = "trace failed: burndep-live-tracer: 5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c:0 carries an envelope this module does not recognize as a resolvable leaf (opcode 0x6d) — a Bitcoin shielded-pool shield or exit: the reflection proof does not follow notes through the pool";
const no = { status: 502, json: { ok: false, error: POOL } };
const mem = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, v), m }; };

await test('what a failed trace says of the history', () => {
  assert.equal(unprovable(POOL), 'shielded');
  assert.equal(unprovable('resolvable leaf (opcode 0x6c)'), 'shielded');
  assert.equal(unprovable("input classified as 'crossout_mint'"), 'arrived');
  assert.equal(unprovable("input classified as 'swap_out'"), 'pool');
  assert.equal(unprovable("input classified as 'farm_harvest'"), 'pool');
  assert.equal(unprovable('resolvable leaf (opcode 0x41)'), 'other');
  assert.equal(unprovable('provenance exceeded maxDepth (256)'), 'long');
  assert.equal(unprovable('too many trace requests — retry in ~22s'), null, 'a limit says nothing of the history');
  assert.equal(unprovable('fetch failed'), null);
  assert.equal(unprovable(''), null);
});

await test('the words are the bridge\'s own: dapp/burndep-ux.js unprovableThrough, the whole of it', () => {
  const ux = readFileSync(new URL('../dapp/burndep-ux.js', import.meta.url), 'utf8'), mine = readFileSync(new URL('../dapp/lot-history.js', import.meta.url), 'utf8');
  const theirs = /\n  function unprovableThrough\(m\) \{\n([\s\S]*?)\n  \}\n/.exec(ux);
  assert.ok(theirs, 'burndep-ux.js has unprovableThrough');
  // its body as it was read on 2026-11-28. If this fails the bridge's reading of a trace has changed: read it again and bring lot-history.js in line.
  const body = [
    "    const kind = /classified as '([a-z_]+)'/.exec(m), op = /resolvable leaf \\(opcode 0x([0-9a-f]{2})\\)/i.exec(m);",
    "    if (kind) return kind[1] === 'crossout_mint' ? 'arrived' : /^(swap|lp_|harvest|protocol_fee|farm)/.test(kind[1]) ? 'pool' : 'other';",
    "    if (op) return /^6[cd]$/i.test(op[1]) ? 'shielded' : 'other';",
    "    if (/not produced by a known cxfer and not a supply leaf|non-confidential input at index|atomic settlement whose asset input/.test(m)) return 'other';",
    '    return null;',
  ];
  assert.equal(theirs[1], body.join('\n'), 'unprovableThrough is not as it was when lot-history.js was written from it');
  for (const line of body.slice(0, 4)) assert.ok(mine.includes(line.trim()), `lot-history.js has not: ${line.trim()}`);
});

await test('only a history through the shielded pool marks a lot; anything else the trace cannot prove is not the reflection\'s word', async () => {
  let t = 0;
  const answers = { a: no, b: { status: 502, json: { error: "input classified as 'crossout_mint'" } }, c: { status: 502, json: { error: "input classified as 'swap_out'" } },
    d: { status: 502, json: { error: 'provenance exceeded maxDepth (256)' } }, e: { status: 200, json: { ok: true, hops: 4 } }, f: { status: 200, json: { ok: true, hops: 256 } } };
  const h = makeLotHistory({ ask: async ({ txid }) => answers[txid[0]], now: () => t, gapMs: 0 });
  const got = {};
  for (const c of 'abcdef') got[c] = await h.step([{ txid: tx(c), vout: 0 }]);
  assert.deepEqual(got, { a: 'no', b: 'unsure', c: 'unsure', d: 'unsure', e: 'yes', f: 'unsure' });
  assert.equal(withHistory('new', tx('a'), h), 'untracked');
  for (const c of 'bcdef') assert.equal(withHistory('new', tx(c), h), 'new', `${c}: left as it was`);
  assert.equal(withHistory('new', tx('9'), h), 'new');
  assert.equal(withHistory('tracked', tx('a'), h), 'tracked'); assert.equal(withHistory('untracked', tx('e'), h), 'untracked');
  assert.equal(withHistory('new', tx('a'), null), 'new'); assert.equal(withHistory(undefined, tx('a'), h), undefined);
});

await test('one note at a time, the first not yet answered, and never twice for a transaction', async () => {
  let t = 1_000_000; const asked = [];
  const h = makeLotHistory({ ask: async (note) => { asked.push(`${note.txid.slice(0, 2)}:${note.vout}`); return no; }, now: () => t });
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

await test('a note whose trace gives no answer is left for a while, and the next lot is asked about', async () => {
  let t = 0; const asked = [];
  const answers = { a: { status: 502, json: { ok: false, error: 'the note does not resolve to a confidential transfer' } }, b: { status: 0, json: null }, c: { status: 200, json: { ok: false, pending: true, read: 40 } }, d: no };
  const h = makeLotHistory({ ask: async ({ txid }) => { asked.push(txid[0]); return answers[txid[0]]; }, now: () => t });
  const lots = ['a', 'b', 'c', 'd'].map((c) => ({ txid: tx(c), vout: 0 }));
  for (let i = 0; i < 4; i++) { await h.step(lots); t += LOT_HISTORY_GAP_MS; }
  assert.deepEqual(asked, ['a', 'b', 'c', 'd'], 'each is asked once, in order: none holds up the rest');
  assert.equal(h.verdict(tx('d')), 'no'); assert.equal(h.verdict(tx('a')), undefined);
  await h.step(lots); t += LOT_HISTORY_GAP_MS;
  assert.deepEqual(asked, ['a', 'b', 'c', 'd', 'c'], 'the one still being read is asked again first; the ones with no answer wait');
  t = LOT_HISTORY_RETRY_MS + 5 * LOT_HISTORY_GAP_MS;
  await h.step(lots);
  assert.equal(asked[asked.length - 1], 'a', 'and are asked again once their wait is over');
});

await test('refused for the limit, it stays out of the way for five minutes at least', async () => {
  let t = 5_000_000, answer = { status: 429, json: { ok: false, error: 'too many trace requests — retry in ~22s', retryAfter: 22 } }, calls = 0;
  const h = makeLotHistory({ ask: async () => { calls++; return answer; }, now: () => t });
  const lots = [{ txid: tx('c'), vout: 0 }];
  assert.equal(await h.step(lots), null);
  t += LOT_HISTORY_GAP_MS + 30_000; assert.equal(await h.step(lots), null); assert.equal(calls, 1, 'the gap alone is not enough after a refusal');
  t += LOT_HISTORY_LIMITED_MS; answer = no;
  assert.equal(await h.step(lots), 'no'); assert.equal(calls, 2);
  answer = { status: 429, json: { retryAfter: 900 } }; t += LOT_HISTORY_GAP_MS;
  await h.step([{ txid: tx('d'), vout: 0 }]); t += LOT_HISTORY_LIMITED_MS + 1000;
  assert.equal(await h.step([{ txid: tx('d'), vout: 0 }]), null); assert.equal(calls, 3, 'and as long as it was told to, when that is longer');
});

await test('the books of a page and the tabs of a browser ask as one: they share the pace and what each has learned', async () => {
  let t = 0; const s = mem(), asked = [];
  const mk = (name) => makeLotHistory({ ask: async ({ txid }) => { asked.push(name + txid[0]); return no; }, storage: s, now: () => t });
  const page = mk('page:'), popup = mk('popup:');
  const lots = [{ txid: tx('a'), vout: 0 }, { txid: tx('b'), vout: 0 }, { txid: tx('c'), vout: 0 }];
  assert.equal(await page.step(lots), 'no');
  assert.equal(await popup.step(lots), null, 'the other asker waits out the same gap');
  assert.ok(Number(s.m.get(LOT_HISTORY_NEXT_KEY)) === LOT_HISTORY_GAP_MS);
  t += LOT_HISTORY_GAP_MS;
  assert.equal(await popup.step(lots), 'no');
  assert.deepEqual(asked, ['page:a', 'popup:b'], 'and does not ask again about what the first learned');
  assert.deepEqual(JSON.parse(s.m.get(LOT_HISTORY_KEY)), { [tx('a')]: 'no', [tx('b')]: 'no' }, 'neither writes over the other');
  t += LOT_HISTORY_GAP_MS;
  assert.equal(await page.step(lots), 'no'); assert.equal(page.verdict(tx('b')), 'no', 'what the other learned is taken in at the next step');
  assert.deepEqual(Object.keys(JSON.parse(s.m.get(LOT_HISTORY_KEY))).sort(), [tx('a'), tx('b'), tx('c')]);
});

await test('two asks do not run at once', async () => {
  let release; const gate = new Promise((r) => { release = r; }); let calls = 0;
  const h = makeLotHistory({ ask: async () => { calls++; await gate; return no; }, now: () => 0, gapMs: 0 });
  const a = h.step([{ txid: tx('d'), vout: 0 }]), b = h.step([{ txid: tx('e'), vout: 0 }]);
  assert.equal(await b, null); assert.equal(h.busy, true);
  release(); assert.equal(await a, 'no'); assert.equal(calls, 1); assert.equal(h.busy, false);
});

await test('a verdict is kept in the browser, and bad entries there are not believed', async () => {
  const s = mem();
  const h = makeLotHistory({ ask: async () => no, storage: s, now: () => 0, gapMs: 0 });
  await h.step([{ txid: tx('f'), vout: 2 }]);
  assert.deepEqual(JSON.parse(s.m.get(LOT_HISTORY_KEY)), { [tx('f')]: 'no' });
  const again = makeLotHistory({ ask: async () => { throw new Error('not asked'); }, storage: s, now: () => 0, gapMs: 0 });
  assert.equal(again.verdict(tx('f')), 'no');
  assert.equal(await again.step([{ txid: tx('f'), vout: 2 }]), null, 'and it is not asked about again');
  s.setItem(LOT_HISTORY_KEY, JSON.stringify({ [tx('1')]: 'maybe', nonsense: 'no', [tx('2')]: 'yes', [tx('3')]: 'unsure' }));
  const odd = makeLotHistory({ storage: s });
  assert.equal(odd.verdict(tx('1')), undefined); assert.equal(odd.verdict('nonsense'), undefined); assert.equal(odd.verdict(tx('2')), 'yes'); assert.equal(odd.verdict(tx('3')), 'unsure');
  s.setItem(LOT_HISTORY_KEY, '{not json');
  assert.equal(makeLotHistory({ storage: s }).size(), 0);
  const blocked = makeLotHistory({ ask: async () => no, storage: { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); } }, now: () => 0, gapMs: 0 });
  assert.equal(await blocked.step([{ txid: tx('a'), vout: 0 }]), 'no', 'storage that cannot be read or written stops nothing');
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
