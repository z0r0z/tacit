// A card's ownership history (worker/src/nft-history.js): Blockscout's items made whole and ordered, only supported collections, paging, caching, failures.
//   node --test tests/nft-history.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalize, makeNftHistory } from '../worker/src/nft-history.js';

const C = '0x5af0d9827e0c53e4799bb226655a1de152a425a5', Z = '0x' + '0'.repeat(40);
const a = (n) => '0x' + String(n).padStart(40, '0'), tx = (n) => '0x' + String(n).padStart(64, '0');
const item = (block, from, to, n, extra = {}) => ({ block_number: block, timestamp: `2025-01-0${n}T00:00:00.000000Z`, from: { hash: from }, to: { hash: to }, transaction_hash: tx(n), ...extra });

test('normalize: oldest first, mint and burn named, bad items dropped', () => {
  const r = normalize([item(30, a(2), a(3), 3), item(10, Z, a(2), 1), item(40, a(3), Z, 4), { block_number: 5 }, item(20, a(2), 'nope', 2)]);
  assert.deepEqual(r.map((x) => [x.block, x.kind]), [[10, 'mint'], [30, 'transfer'], [40, 'burn']]);
  assert.equal(r[0].to, a(2)); assert.equal(r[0].tx, tx(1));
});
test('normalize: same block ordered by log index; non-list gives []', () => {
  const r = normalize([item(10, a(1), a(2), 2, { log_index: 5 }), item(10, a(2), a(3), 3, { log_index: 1 })]);
  assert.deepEqual(r.map((x) => x.to), [a(3), a(2)]);
  assert.deepEqual(normalize(null), []);
});
test('only a supported collection and a numeric id are asked about', async () => {
  let n = 0; const h = makeNftHistory({ collections: [C], fetchJson: async () => { n++; return { items: [] }; } });
  assert.equal((await h(a(9), '1')).status, 400);
  assert.equal((await h(C, '1x')).status, 400);
  assert.equal((await h(C, '')).status, 400);
  assert.equal(n, 0);
});
test('pages are followed to the limit and flagged `more`; the answer is kept for the ttl', async () => {
  const urls = []; let t = 0;
  const fetchJson = async (u) => { urls.push(u); return { items: [item(urls.length, a(1), a(2), 1)], next_page_params: { block_number: urls.length, index: 0 } }; };
  const h = makeNftHistory({ collections: [C.toUpperCase().replace('0X', '0x')], fetchJson, pages: 3, ttl: 1000, now: () => t });
  const r = await h(C, '7');
  assert.equal(r.ok, true); assert.equal(r.more, true); assert.equal(r.transfers.length, 3); assert.equal(urls.length, 3);
  assert.match(urls[0], /\/instances\/7\/transfers$/); assert.match(urls[1], /block_number=1&index=0$/);
  await h(C, '7'); assert.equal(urls.length, 3);
  t = 1500; await h(C, '7'); assert.equal(urls.length, 6);
});
test('the last page ends it: not `more`', async () => {
  const h = makeNftHistory({ collections: [C], fetchJson: async () => ({ items: [item(1, Z, a(2), 1)], next_page_params: null }) });
  const r = await h(C, '1'); assert.equal(r.more, false); assert.equal(r.transfers[0].kind, 'mint');
});
test('an upstream failure or a bad answer is a 502 and is not kept', async () => {
  let bad = true, n = 0;
  const h = makeNftHistory({ collections: [C], fetchJson: async () => { n++; if (bad) throw new Error('HTTP 429'); return { items: [item(1, Z, a(2), 1)] }; } });
  assert.equal((await h(C, '1')).status, 502);
  const h2 = makeNftHistory({ collections: [C], fetchJson: async () => ({ nope: 1 }) });
  assert.equal((await h2(C, '1')).status, 502);
  bad = false; assert.equal((await h(C, '1')).ok, true); assert.equal(n, 2);
});

test('a vanity-market id (77 digits) is asked about whole', async () => {
  const M = '0x000000000000b361194cfe6312ee3210d53c15aa', BIG = '3094210548207974195227936584753094210548207974195227936584751234'; let asked = '';
  const h = makeNftHistory({ collections: [M], fetchJson: async (u) => { asked = u; return { items: [] }; } });
  assert.equal((await h(M, BIG)).ok, true); assert.match(asked, new RegExp(`/instances/${BIG}/transfers$`));
  assert.equal((await h(M, '1'.repeat(79))).status, 400);
});

// ---- the shop's sales put on a card's transfers (withSales)
import { withSales } from '../worker/src/nft-history.js';
const BUYER = a(0xabab);
test('a transfer in a sale transaction gets `sale: { price, eth, via }`; the others have no `sale` key', () => {
  const t = normalize([item(10, Z, a(2), 1), item(20, a(2), a(3), 2), item(30, a(3), a(4), 3)]);
  const r = withSales(t, [{ tx: tx(2), price: '5000', eth: true }]);
  assert.deepEqual(r[1].sale, { price: '5000', eth: true, via: 'shop' });
  assert.deepEqual(Object.keys(r[1].sale).sort(), ['eth', 'price', 'via']);
  assert.ok(!('sale' in r[0]) && !('sale' in r[2]));
  assert.ok(!('sale' in t[1]), 'the input is not changed');
  assert.ok(!JSON.stringify(r.map((x) => x.sale)).includes('abab'));
});
test('a mint or burn in the same transaction is never marked; no sales leaves the rows as they were', () => {
  const t = normalize([item(10, Z, a(2), 1)]);
  assert.equal(withSales(t, [{ tx: tx(1), price: '1', eth: false }])[0].sale, undefined);
  assert.equal(withSales(t, []), t); assert.equal(withSales(t, null), t);
});
test('two sales of one card in one transaction go to its two transfers in order; a third transfer has none', () => {
  const t = normalize([{ ...item(10, a(1), a(2), 7), log_index: 1 }, { ...item(10, a(2), a(1), 7), log_index: 2 }, { ...item(10, a(1), a(5), 7), log_index: 3 }]);
  const r = withSales(t, [{ tx: tx(7), price: '10', eth: false }, { tx: tx(7), price: '20', eth: true }]);
  assert.deepEqual(r.map((x) => x.sale?.price), ['10', '20', undefined]);
  assert.equal(r[1].sale.eth, true);
});
test('history() joins the sales per request: the cached Blockscout answer is not touched, and a failing lookup leaves the rows plain', async () => {
  let n = 0, known = [{ tx: tx(2), price: '99', eth: false }];
  const fetchJson = async () => { n++; return { items: [item(10, Z, a(2), 1), item(20, a(2), BUYER, 2)] }; };
  const h = makeNftHistory({ collections: [C], fetchJson, sales: async (c, id) => { assert.equal(c, C); assert.equal(id, '5'); return known; } });
  const r1 = await h(C, '5'); assert.equal(r1.transfers[1].sale.price, '99');
  known = [];
  const r2 = await h(C, '5'); assert.equal(n, 1, 'one upstream read'); assert.equal(r2.transfers[1].sale, undefined, 'sales are looked up again every answer');
  known = [{ tx: tx(2), price: '7', eth: true }];
  const r3 = await h(C, '5'); assert.equal(n, 1); assert.deepEqual(r3.transfers[1].sale, { price: '7', eth: true, via: 'shop' }, 'a sale that came in after the answer was cached is on the cached answer');
  const h2 = makeNftHistory({ collections: [C], fetchJson, sales: async () => { throw new Error('x'); } });
  assert.equal((await h2(C, '5')).transfers[1].sale, undefined);
  const plain = await makeNftHistory({ collections: [C], fetchJson })(C, '5'); assert.equal(plain.transfers[1].sale, undefined);
});
