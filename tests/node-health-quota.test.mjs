// trade/rpc.js nodeHealth: readers that share a record learn a refusal once, a key that has used up its quota rests longer than a busy node, and the rest is
// carried to the next page; hedgedRpc rests a node that says its key's usage limit is reached.
//   node tests/node-health-quota.test.mjs

import assert from 'node:assert/strict';
import { nodeHealth, hedgedRpc, QUOTA } from '../dapp/trade/rpc.js';

let failed = 0;
const test = async (name, fn) => { try { await fn(); console.log('  ok - ' + name); } catch (e) { failed++; console.log('  FAIL - ' + name + '\n' + e.stack); } };
const A = 'https://a.example', B = 'https://b.example';
const mem = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), m }; };

await test('what counts as a used-up quota', () => {
  for (const msg of ['You have reached the maximum API usage limit of public. If you need more, upgrade', 'Daily limit exceeded', 'quota exhausted', 'API usage limit', 'Rate limit exceeded: 4,000 request units per hour for origin tacit.finance; retry in ~2000 s']) assert.ok(QUOTA.test(msg), msg);
  for (const msg of ['Too many requests in a short time for this IP; retry in 1 s', 'service temporarily unavailable', 'execution reverted', 'ranges over 10000 blocks are not supported', 'Archive requests require a personal token']) assert.ok(!QUOTA.test(msg), msg);
});

await test('readers that share a key have one record: a node one found refusing is asked last by the other', () => {
  let t = 1000; const now = () => t;
  const one = nodeHealth({ now, key: 'k-shared', shared: true }), two = nodeHealth({ now, key: 'k-shared', shared: true });
  assert.equal(one, two);
  one.fail(A, 'quota');
  assert.deepEqual(two.order([A, B]), [B, A]);
  const apart = nodeHealth({ now, key: 'k-apart' }), other = nodeHealth({ now, key: 'k-apart' });
  assert.notEqual(apart, other, 'without `shared`, each is its own (as before)');
  apart.fail(A, 'down');
  assert.deepEqual(other.order([A, B]), [A, B]);
  assert.notEqual(nodeHealth({ now, key: 'k-other', shared: true }), one, 'another key is another record');
});

await test('readers given the same fetch share a record, those given another do not (a page has one fetch; separate worlds stay apart)', () => {
  let t = 0; const now = () => t;
  const f1 = () => {}, f2 = () => {};
  const a = nodeHealth({ now, key: 'k-scope', shared: f1 }), b = nodeHealth({ now, key: 'k-scope', shared: f1 }), c = nodeHealth({ now, key: 'k-scope', shared: f2 });
  assert.equal(a, b);
  assert.notEqual(a, c);
  a.fail(A, 'down');
  assert.deepEqual(b.order([A, B]), [B, A]);
  assert.deepEqual(c.order([A, B]), [A, B]);
  assert.equal(nodeHealth({ now, key: 'k-scope', shared: true }), nodeHealth({ now, key: 'k-scope', shared: true }), 'true: the whole page');
  assert.notEqual(nodeHealth({ now, key: 'k-scope', shared: true }), a);
});

await test('a node whose quota is used up rests a minute, doubling to five; one that is merely busy rests less and never over two minutes', () => {
  let t = 0; const now = () => t;
  const h = nodeHealth({ now });
  h.fail(A, 'quota'); t = 59e3; assert.equal(h.order([A, B])[0], B, 'rests at 59 s'); t = 60e3; assert.equal(h.order([A, B])[0], A, 'rests a minute');
  t = 0; h.fail(A, 'quota'); t = 119e3; assert.equal(h.order([A, B])[0], B, 'two in a row: two minutes'); t = 120e3; assert.equal(h.order([A, B])[0], A);
  t = 0; h.fail(A, 'quota'); t = 239e3; assert.equal(h.order([A, B])[0], B); t = 240e3; assert.equal(h.order([A, B])[0], A, 'three in a row: four minutes');
  t = 0; h.fail(A, 'quota'); t = 299e3; assert.equal(h.order([A, B])[0], B); t = 300e3; assert.equal(h.order([A, B])[0], A, 'never over five minutes');
  const g = nodeHealth({ now }); t = 0;
  for (let i = 0; i < 6; i++) { t = 0; g.fail(A, 'limited'); }
  t = 119e3; assert.equal(g.order([A, B])[0], B); t = 120e3; assert.equal(g.order([A, B])[0], A, 'a busy node is still capped at two minutes');
  g.ok(A); assert.deepEqual(g.order([A, B]), [A, B], 'forgiven once it answers');
});

await test('the rest is kept for the next page, up to five minutes for a quota', () => {
  let t = 10_000; const now = () => t; const store = mem();
  const first = nodeHealth({ now, store, key: 'k-store' });
  first.fail(A, 'quota'); first.fail(A, 'quota'); first.fail(B, 'down');
  t = 12_000;
  const next = nodeHealth({ now, store, key: 'k-store' });
  assert.equal(next.order([A, 'https://c.example'])[0], 'https://c.example', 'the quota rest is still on');
  t = 10_000 + 119e3; assert.equal(nodeHealth({ now, store, key: 'k-store' }).order([A, 'https://c.example'])[0], 'https://c.example', 'two minutes in, still resting');
  t = 10_000 + 121e3; assert.equal(nodeHealth({ now, store, key: 'k-store' }).order([A, 'https://c.example'])[0], A, 'rested');
  // a stored quota rest longer than any is cut to five minutes, a stored rest of any other kind to two
  const base = t, long = mem(); long.setItem('k-long', JSON.stringify({ 'q!a.example': base + 3_600e3, 'b.example': base + 3_600e3 }));
  const cut = nodeHealth({ now, store: long, key: 'k-long' });
  t = base + 119e3; assert.deepEqual(cut.order([A, B, 'https://c.example']), ['https://c.example', A, B], 'both rest at 119 s');
  t = base + 121e3; assert.deepEqual(cut.order([A, B, 'https://c.example']), [B, 'https://c.example', A], 'B (any other kind) rested at two minutes; A (quota) still rests');
  t = base + 299e3; assert.equal(cut.order([A, 'https://c.example'])[0], 'https://c.example');
  t = base + 301e3; assert.equal(cut.order([A, 'https://c.example'])[0], A, 'the quota rest ends at five minutes');
  // what a quota rest is stored as, and that it is forgiven when the node answers
  const wrote = mem(); const w = nodeHealth({ now, store: wrote, key: 'k-w' }); t = base; w.fail(A, 'quota'); w.fail(B, 'down');
  assert.deepEqual(Object.keys(JSON.parse(wrote.getItem('k-w'))).sort(), ['b.example', 'q!a.example']);
  w.ok(A); assert.deepEqual(Object.keys(JSON.parse(wrote.getItem('k-w'))), ['b.example']);
});

await test('quotaRest says a node is resting because its quota is used up, and only that', () => {
  let t = 0; const now = () => t; const h = nodeHealth({ now });
  h.fail(A, 'quota'); h.fail(B, 'down');
  assert.equal(h.quotaRest(A), true);
  assert.equal(h.quotaRest(B), false, 'a node that is merely down may be tried again');
  assert.equal(h.quotaRest('https://c.example'), false);
  t = 61e3; assert.equal(h.quotaRest(A), false, 'the rest is over');
  h.fail(A, 'quota'); h.ok(A); assert.equal(h.quotaRest(A), false, 'forgiven once it answers');
});

await test('hedgedRpc rests a node that says its usage limit is reached, so the next calls ask the others first', async () => {
  let t = 0; const now = () => t; const health = nodeHealth({ now });
  const asked = [];
  const fetchImpl = async (url, init) => {
    asked.push(url); const body = JSON.parse(init.body);
    return url === A
      ? { status: 429, json: async () => ({ jsonrpc: '2.0', id: body.id, error: { code: -32005, message: 'You have reached the maximum API usage limit of public. If you need more, upgrade' } }) }
      : { status: 200, json: async () => ({ jsonrpc: '2.0', id: body.id, result: 'ok' }) };
  };
  assert.equal(await hedgedRpc([A, B], 'eth_blockNumber', [], { fetchImpl, hedgeMs: 0, health }), 'ok');
  assert.deepEqual(asked, [A, B], 'the first call was refused by A and answered by B');
  asked.length = 0;
  for (let i = 0; i < 3; i++) await hedgedRpc([A, B], 'eth_blockNumber', [], { fetchImpl, hedgeMs: 0, health });
  assert.deepEqual(asked, [B, B, B], 'A is not asked while it rests');
  t = 61e3; asked.length = 0;
  await hedgedRpc([A, B], 'eth_blockNumber', [], { fetchImpl, hedgeMs: 0, health });
  assert.deepEqual(asked, [A, B], 'a minute later it is asked again');
});

await test('the per-day wording is a used-up quota too, and a bare per-IP burst is not', () => {
  assert.ok(QUOTA.test('Rate limit exceeded: 40,000 request units per day for origin tacit.finance; retry in 51528 s'));
  assert.ok(!QUOTA.test('Too many requests in a short time for this IP; retry in 1 s'));
});

await test('a node that says when its allowance returns rests that long (a minute at least, an hour at most), is remembered under its own marker, and is forgiven when it answers', () => {
  let t = 0; const now = () => t; const wrote = mem();
  const h = nodeHealth({ now, store: wrote, key: 'k-told' });
  h.fail(A, 'quota', 51528e3);                       // 14 hours, as BuidlGuidl says
  t = 3599e3; assert.equal(h.order([A, B])[0], B, 'rests 59 minutes');
  t = 3600e3; assert.equal(h.order([A, B])[0], A, 'but never past an hour');
  h.ok(A);
  t = 0; h.fail(B, 'quota', 90e3); t = 89e3; assert.equal(h.order([B, A])[0], A, 'told 90 s: 90 s'); t = 90e3; assert.equal(h.order([B, A])[0], B);
  t = 0; h.fail(B, 'quota', 5e3); t = 59e3; assert.equal(h.order([B, A])[0], A, 'told 5 s: not less than a minute'); t = 60e3; assert.equal(h.order([B, A])[0], B);
  const plain = nodeHealth({ now, key: 'k-plain' }); t = 0; plain.fail(B, 'quota'); t = 59e3; assert.equal(plain.order([B, A])[0], A); t = 60e3; assert.equal(plain.order([B, A])[0], B, 'a quota that says nothing keeps the old minute');
  const stored = JSON.parse(wrote.getItem('k-told'));
  assert.ok(Object.keys(stored).some((k) => k.startsWith('t!')), 'a told rest is stored as its own kind: ' + Object.keys(stored));
  t = 1000; h.fail(A, 'quota', 51528e3);
  const next = nodeHealth({ now, store: wrote, key: 'k-told', shared: false });
  t = 1000 + 3599e3; assert.equal(next.order([A, B])[0], B, 'the next page still rests it');
  assert.equal(next.quotaRest(A), true);
  t = 1000 + 3601e3; assert.equal(next.order([A, B])[0], A, 'and not past the hour');
  t = 2000; h.fail(A, 'quota', 51528e3); h.ok(A); assert.equal(h.order([A, B])[0], A, 'forgiven when it answers');
  // a stored rest of the old kind is still cut to five minutes (the existing rule is unchanged)
  const old = mem(); old.setItem('k-old', JSON.stringify({ 'q!a.example': 3600e3 }));
  t = 0; const loaded = nodeHealth({ now, store: old, key: 'k-old' }); assert.equal(loaded.order([A, B])[0], B, 'resting at load'); t = 299e3; assert.equal(loaded.order([A, B])[0], B); t = 301e3; assert.equal(loaded.order([A, B])[0], A, 'cut to five minutes, not an hour');
});

await test('hedgedRpc believes the node: one answer saying "retry in 51528 s" takes it out for an hour, and other nodes carry the calls', async () => {
  let t = 0; const now = () => t; const health = nodeHealth({ now, key: 'k-hedge' }); const asked = [];
  const spent = { jsonrpc: '2.0', id: 1, error: { code: -32005, message: 'Rate limit exceeded: 40,000 request units per day for origin tacit.finance; retry in 51528 s', data: { retryAfter: 51528 } } };
  const fetchImpl = async (u) => { asked.push(u); return new Response(JSON.stringify(u === A ? spent : { jsonrpc: '2.0', id: 1, result: 'ok' }), { status: u === A ? 429 : 200, headers: { 'content-type': 'application/json' } }); };
  assert.equal(await hedgedRpc([A, B], 'eth_blockNumber', [], { fetchImpl, hedgeMs: 0, health }), 'ok');
  asked.length = 0; t = 30 * 60e3;
  for (let i = 0; i < 5; i++) await hedgedRpc([A, B], 'eth_blockNumber', [], { fetchImpl, hedgeMs: 0, health });
  assert.deepEqual(asked, [B, B, B, B, B], 'half an hour later A has not been asked once');
  t = 61 * 60e3; asked.length = 0; await hedgedRpc([A, B], 'eth_blockNumber', [], { fetchImpl, hedgeMs: 0, health });
  assert.deepEqual(asked, [A, B], 'past the hour it is asked again');
});

await test('in a page, a rest is kept for the next one only when this page stays a moment: the reads cancelled by leaving it are nobody\'s failure', () => {
  const real = [globalThis.setTimeout, globalThis.clearTimeout]; let due = null, clock = 0;
  const pass = (ms) => { clock += ms; if (due && due.at <= clock) { const f = due.f; due = null; f(); } };
  globalThis.document = {}; globalThis.setTimeout = (f, ms) => (due = { f, at: clock + ms }); globalThis.clearTimeout = (x) => { if (x && x === due) due = null; };
  try {
    const store = mem(), now = () => 5e5, kept = () => Object.keys(JSON.parse(store.getItem('k-leave') || '{}')), first = nodeHealth({ now, store, key: 'k-leave' });
    first.fail(A, 'down');
    assert.equal(first.order([A, B])[0], B, 'this page rests it at once');
    pass(2900); first.fail(B, 'down');
    assert.equal(store.getItem('k-leave'), null, 'a page left now leaves nothing behind');
    assert.equal(nodeHealth({ now, store, key: 'k-leave' }).order([A, B])[0], A, 'and the next one asks in the usual order');
    pass(200); assert.equal(kept().length, 2, 'a page that stayed tells the next');
    first.ok(A); pass(3100); assert.equal(kept().length, 1, 'and so does a node that answers again');
    for (let i = 0; i < 4; i++) { pass(1000); first.fail(A, 'down'); }
    assert.equal(kept().length, 2, 'and a page where nodes go on failing');
  } finally { delete globalThis.document; [globalThis.setTimeout, globalThis.clearTimeout] = real; }
});

if (failed) { console.log(`\n${failed} failed`); process.exit(1); }
console.log('\nall passed');
