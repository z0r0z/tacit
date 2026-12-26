// What the shop has sold (worker/src/shop-sales.js): the Sold event decoded, kept in order with each block's time, the recent list, the totals, a card's own history,
// and what is never kept (who bought, where the card went). A node that will not give a range leaves what came before it.
//   node --test tests/shop-sales.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeShopSales, decodeSold, SOLD } from '../worker/src/shop-sales.js';

const SHOP = '0x0000000000013c24454e1172517f8aea9856711f', ZOMBI = '0x000000000000765241e6295cd414deabd647a1a1', ZORGZ = '0x00000000008835cef3e0d2333695f288ee6b63a6';
const w = (n) => BigInt(n).toString(16).padStart(64, '0'), ta = (a) => '0x' + a.slice(2).padStart(64, '0');
const E18 = 10n ** 18n;
// a Sold log: the listing, collection and token indexed; then order, recipient, eth, price, fee, shielded
const sold = ({ block, idx = 0, c = ZOMBI, id, eth = false, price, fee = 0n, buyer = '0x' + 'ab'.repeat(20), address = SHOP, removed = false }) => ({
  address, blockNumber: '0x' + block.toString(16), logIndex: '0x' + idx.toString(16), removed,
  topics: [SOLD, '0x' + w(id + 1000), ta(c), '0x' + w(id)],
  data: '0x' + w(1) + ta(buyer).slice(2) + w(eth ? 1 : 0) + w(price) + w(fee) + w(1),
});
const memKv = () => { const m = new Map(); return { m, get: async (k) => m.get(k) ?? null, put: async (k, v) => { m.set(k, v); } }; };
function chain({ head, logs, times = {}, refuse = () => false }) {
  const calls = [];
  return { calls, rpc: async (method, params) => {
    calls.push(method);
    if (method === 'eth_blockNumber') return '0x' + head.toString(16);
    if (method === 'eth_getLogs') { const q = params[0], from = Number(BigInt(q.fromBlock)), to = Number(BigInt(q.toBlock)); if (refuse(from, to)) throw new Error('range too wide'); return logs.filter((l) => { const b = Number(BigInt(l.blockNumber)); return b >= from && b <= to; }); }
    if (method === 'eth_getBlockByNumber') return { timestamp: '0x' + (times[Number(BigInt(params[0]))] ?? 1_800_000_000).toString(16) };
    throw new Error('no ' + method);
  } };
}
const make = (c, kv = memKv(), extra = {}) => ({ kv, s: makeShopSales({ kv, rpc: c.rpc, shop: SHOP, fromBlock: 100, confirm: 3, ...extra }) });

test('a Sold log decodes to the card, the currency, the price and the fee: and only that', () => {
  const d = decodeSold(sold({ block: 120, idx: 4, id: 266, price: 50n * E18, fee: E18 / 2n }), SHOP);
  assert.deepEqual(d, [120, 4, ZOMBI, '266', 0, (50n * E18).toString(), (E18 / 2n).toString(), '0'], 'a first-shop sale pays no royalty');
  const e = decodeSold(sold({ block: 121, c: ZORGZ, id: 3, eth: true, price: 3n * 10n ** 16n }), SHOP);
  assert.equal(e[4], 1); assert.equal(e[2], ZORGZ);
  assert.ok(!JSON.stringify(d).includes('abab'), 'the buyer is not kept');
});

test('a royalty shop sale decodes with what the creator was paid, and the address it went to is not kept', () => {
  const V2 = '0x19cf451f71edfb1c08dbeaa604bf378bc9eb3fb86cfd2227495bd479d37e3a97';
  const w = (x) => BigInt(x).toString(16).padStart(64, '0');
  const creator = '0xa68a225f62772e6158f2b5f8afc184adb69c3282';
  // Sold(order, recipient, eth, price, fee, royalty, royaltyTo, shielded): eight words
  const l = { address: SHOP, blockNumber: '0x' + (130).toString(16), logIndex: '0x1', topics: [V2, '0x' + w(1), '0x' + ZOMBI.slice(2).padStart(64, '0'), '0x' + w(7)],
    data: '0x' + w(0) + ('0x' + 'ab'.repeat(20)).slice(2).padStart(64, '0') + w(1) + w(E18) + w(E18 / 200n) + w(E18 / 20n) + creator.slice(2).padStart(64, '0') + w(0) };
  const d = decodeSold(l, SHOP);
  assert.deepEqual(d, [130, 1, ZOMBI, '7', 1, E18.toString(), (E18 / 200n).toString(), (E18 / 20n).toString()], '1 ETH: 0.005 fee, 0.05 to the creator');
  assert.ok(!JSON.stringify(d).includes('a68a'), 'the royalty receiver is not kept');
  assert.ok(!JSON.stringify(d).includes('abab'), 'the buyer is not kept');
  // a sale that claims to pay out more than its price is not one
  const bad = { ...l, data: '0x' + w(0) + ('0x' + 'ab'.repeat(20)).slice(2).padStart(64, '0') + w(1) + w(E18) + w(E18) + w(E18) + creator.slice(2).padStart(64, '0') + w(0) };
  assert.equal(decodeSold(bad, SHOP), null);
  // the first shop's six-word Sold is not read as the royalty shop's eight, nor the other way about
  assert.equal(decodeSold({ ...l, topics: [SOLD, ...l.topics.slice(1)] }, SHOP), null);
  // both shops at once: each is read at its own address
  assert.deepEqual(decodeSold(l, [SHOP, '0x' + '9'.repeat(40)])?.[7], (E18 / 20n).toString());
  assert.equal(decodeSold(l, ['0x' + '9'.repeat(40)]), null);
});

test('logs that are not this shop\'s sales are ignored: another contract, a reorged log, no price, a wrong shape', () => {
  assert.equal(decodeSold(sold({ block: 1, id: 1, price: 1n, address: '0x' + '9'.repeat(40) }), SHOP), null);
  assert.equal(decodeSold(sold({ block: 1, id: 1, price: 1n, removed: true }), SHOP), null);
  assert.equal(decodeSold(sold({ block: 1, id: 1, price: 0n }), SHOP), null);
  assert.equal(decodeSold({ ...sold({ block: 1, id: 1, price: 1n }), topics: [SOLD] }), null);
  assert.equal(decodeSold({ ...sold({ block: 1, id: 1, price: 1n }), data: '0x00' }), null);
  assert.equal(decodeSold(null, SHOP), null);
});

test('a pass keeps sales in order with each block\'s time; the view is newest first, with totals per currency and collection', async () => {
  const c = chain({ head: 200, times: { 120: 1_800_000_100, 130: 1_800_000_900 }, logs: [
    sold({ block: 130, idx: 2, id: 8, c: ZORGZ, eth: true, price: 2n * 10n ** 16n, fee: 2n * 10n ** 14n }),
    sold({ block: 120, idx: 1, id: 7, price: 40n * E18, fee: 4n * 10n ** 17n }),
    sold({ block: 130, idx: 1, id: 9, price: 10n * E18, fee: 10n ** 17n }),
  ] });
  const { s } = make(c);
  assert.equal(await s.view(), null, 'nothing before the first pass');
  await s.tick();
  const v = await s.view({ limit: 10 });
  assert.deepEqual(v.sales.map((x) => x.id), ['8', '9', '7'], 'newest first: by block, then log index');
  assert.deepEqual(v.sales[0], { c: ZORGZ, id: '8', eth: true, price: (2n * 10n ** 16n).toString(), fee: (2n * 10n ** 14n).toString(), at: 1_800_000_900 });
  assert.deepEqual(v.stats.tac, { count: 2, volume: (50n * E18).toString() });
  assert.deepEqual(v.stats.eth, { count: 1, volume: (2n * 10n ** 16n).toString() });
  assert.equal(v.stats.byCollection[ZOMBI].count, 2); assert.equal(v.stats.byCollection[ZORGZ].count, 1);
  assert.equal(v.block, 197, 'taken in up to a few blocks under the head');
});

test('a card\'s own history and one collection\'s totals are asked for by id and collection', async () => {
  const c = chain({ head: 200, logs: [sold({ block: 110, id: 7, price: 30n * E18 }), sold({ block: 120, id: 7, price: 45n * E18 }), sold({ block: 125, id: 8, price: 5n * E18 }), sold({ block: 126, c: ZORGZ, id: 7, eth: true, price: 10n ** 16n })] });
  const { s } = make(c); await s.tick();
  const card = await s.view({ c: ZOMBI, id: 7 });
  assert.deepEqual(card.sales.map((x) => x.price), [(45n * E18).toString(), (30n * E18).toString()], 'that card, newest first');
  assert.equal(card.stats.count, 2);
  const col = await s.view({ c: ZORGZ.toUpperCase().replace('0X', '0x') });
  assert.equal(col.sales.length, 1); assert.equal(col.stats.eth.count, 1);
  assert.equal((await s.view({ limit: 2 })).sales.length, 2, 'the limit holds');
  assert.equal((await s.view({ limit: 9999 })).sales.length, 4);
});

test('a second pass takes in only the new blocks, and a restart from the KV does not double a sale', async () => {
  const logs = [sold({ block: 110, id: 1, price: E18 })];
  const c1 = chain({ head: 200, logs }); const kv = memKv();
  const { s } = make(c1, kv); await s.tick(); await s.tick();
  assert.equal((await s.view()).sales.length, 1);
  logs.push(sold({ block: 210, id: 2, price: 2n * E18 }));
  const c2 = chain({ head: 220, logs });
  const { s: s2 } = make(c2, kv);                        // a restart: the lists come from the KV
  await s2.tick();
  assert.deepEqual((await s2.view()).sales.map((x) => x.id), ['2', '1']);
  assert.equal(c2.calls.filter((m) => m === 'eth_getLogs').length, 1, 'only the new range was read');
});

test('a range the node refuses keeps what came before it, and is read on the next pass', async () => {
  let refuse = true;
  const c = chain({ head: 40_000, logs: [sold({ block: 150, id: 1, price: E18 }), sold({ block: 25_000, id: 2, price: 2n * E18 })], refuse: (from) => refuse && from > 1000 });
  const { s, kv } = make(c, memKv(), { logSpan: 10_000 });
  await s.tick();
  assert.deepEqual((await s.view()).sales.map((x) => x.id), ['1']);
  assert.equal(JSON.parse(kv.m.get('shop:sales:state')).block, 10_099);
  refuse = false; await s.tick();
  assert.deepEqual((await s.view()).sales.map((x) => x.id), ['2', '1']);
});

test('only the newest maxKeep sales are kept', async () => {
  const logs = Array.from({ length: 8 }, (_, i) => sold({ block: 110 + i, id: i, price: E18 }));
  const { s } = make(chain({ head: 300, logs }), memKv(), { maxKeep: 5 }); await s.tick();
  assert.deepEqual((await s.view({ limit: 50 })).sales.map((x) => x.id), ['7', '6', '5', '4', '3']);
});

// The same guard as the shelf's: a sales index kept while one shop was read does not carry on past the block a second shop opened at, or every sale of the new shop before
// that block would be missing from the history for good.
test('a sales index kept for one shop is read again once a second shop is added', async () => {
  const SHOP2 = '0x0000000049db6f5269312ebd5f6c0eb7589fd1ef';
  const ranges = (c) => { const got = []; const rpc = c.rpc; c.rpc = async (m, p) => { if (m === 'eth_getLogs') got.push(Number(BigInt(p[0].fromBlock))); return rpc(m, p); }; return got; };
  const legacy = JSON.stringify({ block: 900, v: 2 });

  const kv1 = memKv(); kv1.m.set('shop:sales:state', legacy); kv1.m.set('shop:sales', '[]');
  const c1 = chain({ head: 1000, logs: [] }); const r1 = ranges(c1);
  await makeShopSales({ kv: kv1, rpc: c1.rpc, shop: SHOP, fromBlock: 100, confirm: 3 }).tick();
  assert.equal(r1[0], 901, 'one shop reads on from the block the state holds');

  const kv2 = memKv(); kv2.m.set('shop:sales:state', legacy); kv2.m.set('shop:sales', '[]');
  const c2 = chain({ head: 1000, logs: [] }); const r2 = ranges(c2);
  await makeShopSales({ kv: kv2, rpc: c2.rpc, shop: [SHOP, SHOP2], fromBlock: 100, confirm: 3 }).tick();
  assert.equal(r2[0], 100, 'two shops read again from the first of their blocks');
  assert.equal(JSON.parse(kv2.m.get('shop:sales:state')).shop, [SHOP, SHOP2].sort().join(','), 'and the state says which shops it covers');
});
