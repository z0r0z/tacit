// Market data per collection (worker/src/shop-market.js): the floor from the validated shelf, volume windows, the last sale, the hourly history, the edge cache, and that nobody's
// buyer appears in any answer.   node --test tests/shop-market.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeShopMarket, floors, salesStats, HIST_KEY } from '../worker/src/shop-market.js';
import { makeShopSales, SOLD } from '../worker/src/shop-sales.js';
import { makeShopListings } from '../worker/src/shop-listings.js';
import { edgeServe, edgeKey } from '../worker/src/edge-cache.js';
import { CARD_TOPICS, listingWords } from '../dapp/shop/cards.js';

const SHOP = '0x0000000000013c24454e1172517f8aea9856711f', ZOMBI = '0x000000000000765241e6295cd414deabd647a1a1', ZORGZ = '0x00000000008835cef3e0d2333695f288ee6b63a6', MILADY = '0x5af0d9827e0c53e4799bb226655a1de152a425a5';
const COLS = [{ address: ZOMBI, key: 'zombi', name: 'Project Zombi' }, { address: ZORGZ, key: 'zorgz', name: 'zOrgz' }, { address: MILADY, key: 'milady', name: 'Milady Maker' }];
const E18 = 10n ** 18n, H = 3600, D = 86400;
const NOW = 1_800_000_000 - (1_800_000_000 % H) + 1800;      // half past an hour
const memKv = () => { const m = new Map(); const k = { m, writes: 0, reads: 0, get: async (key) => { k.reads++; return m.get(key) ?? null; }, put: async (key, v) => { k.writes++; m.set(key, v); } }; return k; };

// ---- stubs for the unit tests: the sales rows and the validated shelf as the two modules hand them over
const row = (ts, c, id, price, eth = 0, i = 0) => [1000 + i, 0, ts, c, String(id), eth, String(price), '0', 'ee'.repeat(32)];
const L = (collection, tokenId, priceTac, priceEth = 0n, seller = '0x' + '11'.repeat(20)) => ({ id: '0x' + String(tokenId).padStart(64, '0'), collection, tokenId: String(tokenId), seller, priceTac: priceTac.toString(), priceEth: priceEth.toString(), sig: '0x' + 'cc'.repeat(65), payTo: seller, expiry: '4000000000', nonce: '0', tacCommit: '0x0', ethCommit: '0x0' });
function stubs(state) {
  return {
    sales: { rows: async () => (state.rows ? { rows: state.rows, block: 5000, ver: state.ver || 1 } : null) },
    listings: { validated: async () => (state.listings ? { at: 1, block: 5000, listings: state.listings } : null) },
  };
}
const mk = (state, kv = memKv(), extra = {}) => { const { sales, listings } = stubs(state); const clock = { t: NOW * 1000 }; return { kv, clock, m: makeShopMarket({ kv, sales, listings, collections: COLS, now: () => clock.t, ...extra }) }; };

test('floor: cheapest per currency; a listing priced in both counts in both; none gives nulls; every collection has a row', () => {
  const f = floors([L(ZOMBI, 1, 50n * E18), L(ZOMBI, 2, 30n * E18), L(ZOMBI, 3, 0n, 5n * E18), L(ZOMBI, 4, 90n * E18, 2n * E18), L(ZORGZ, 5, 0n, E18)], [ZOMBI, ZORGZ, MILADY]);
  assert.deepEqual(f[ZOMBI], { tac: 30n * E18, eth: 2n * E18, listed: 4 });
  assert.deepEqual(f[ZORGZ], { tac: null, eth: E18, listed: 1 });
  assert.deepEqual(f[MILADY], { tac: null, eth: null, listed: 0 });
  assert.equal(floors([L('0x' + '9'.repeat(40), 1, 1n)], [ZOMBI])[ZOMBI].listed, 0, 'a collection the shop does not sell is ignored');
});

test('/shop/market view: one row per collection, floors, listed counts, windows, last sale; wei strings; TAC and ETH apart', async () => {
  const st = { listings: [L(ZOMBI, 1, 50n * E18), L(ZOMBI, 2, 30n * E18, E18 / 10n), L(ZORGZ, 7, 0n, 3n * E18)],
    rows: [row(NOW - 40 * D, ZOMBI, 1, 10n * E18), row(NOW - 3 * D, ZOMBI, 2, 20n * E18), row(NOW - 3600, ZOMBI, 3, 25n * E18), row(NOW - 100, ZOMBI, 4, E18 / 5n, 1), row(NOW - 2 * D, ZORGZ, 9, E18, 1)] };
  const { m } = mk(st);
  const v = await m.view();
  assert.deepEqual(Object.keys(v).sort(), ['at', 'block', 'collections', 'salesTruncated']);
  assert.equal(v.block, 5000); assert.equal(v.at, NOW); assert.equal(v.salesTruncated, false);
  assert.deepEqual(v.collections.map((x) => x.key), ['zombi', 'zorgz', 'milady']);
  const z = v.collections[0];
  assert.deepEqual(Object.keys(z).sort(), ['c', 'floor', 'key', 'last', 'listed', 'name', 'sales24h', 'sales7d', 'salesAll']);
  assert.deepEqual(z.floor, { tac: (30n * E18).toString(), eth: (E18 / 10n).toString() });
  assert.equal(z.listed, 2);
  assert.deepEqual(z.sales24h, { count: 2, tac: (25n * E18).toString(), eth: (E18 / 5n).toString() });
  assert.deepEqual(z.sales7d, { count: 3, tac: (45n * E18).toString(), eth: (E18 / 5n).toString() });
  assert.deepEqual(z.salesAll, { count: 4, tac: (55n * E18).toString(), eth: (E18 / 5n).toString() });
  assert.deepEqual(z.last, { price: (E18 / 5n).toString(), eth: true, at: NOW - 100, id: '4' });
  assert.deepEqual(v.collections[1].floor, { tac: null, eth: (3n * E18).toString() });
  assert.deepEqual(v.collections[2], { c: MILADY, key: 'milady', name: 'Milady Maker', floor: { tac: null, eth: null }, listed: 0, sales24h: { count: 0, tac: '0', eth: '0' }, sales7d: { count: 0, tac: '0', eth: '0' }, salesAll: { count: 0, tac: '0', eth: '0' }, last: null });
});

test('volume windows at their edges: a sale exactly 24 h / 7 d old is in, one second older is out', () => {
  const rows = [row(NOW - 7 * D - 1, ZOMBI, 1, 1n), row(NOW - 7 * D, ZOMBI, 2, 10n), row(NOW - D - 1, ZOMBI, 3, 100n), row(NOW - D, ZOMBI, 4, 1000n), row(NOW, ZOMBI, 5, 10000n)];
  const s = salesStats(rows, [ZOMBI], NOW)[ZOMBI];
  assert.deepEqual([s.d1.count, s.d1.tac], [2, 11000n]);
  assert.deepEqual([s.d7.count, s.d7.tac], [4, 11110n]);
  assert.deepEqual([s.all.count, s.all.tac], [5, 11111n]);
  assert.equal(s.last.id, '5');
  const other = salesStats([row(NOW, '0x' + '9'.repeat(40), 1, 5n), row(NOW, ZOMBI, 2, 1n)], [ZOMBI], NOW);
  assert.equal(other[ZOMBI].all.count, 1, 'a collection the shop does not sell is skipped, not a crash');
});

test('salesTruncated says when the index is full (older sales may be missing from salesAll)', async () => {
  const { m } = mk({ listings: [], rows: [row(NOW, ZOMBI, 1, 1n), row(NOW, ZOMBI, 2, 1n)] }, memKv(), { maxKeep: 2 });
  assert.equal((await m.view()).salesTruncated, true);
});

test('nothing before the first pass of the sales or the shelf', async () => {
  assert.equal(await mk({ rows: [] }).m.view(), null);
  assert.equal(await mk({ listings: [] }).m.view(), null);
  assert.equal(await mk({ rows: [], listings: [] }).m.history(ZOMBI, 1), null);
});

test('hourly snapshot: written on the first tick, idempotent within the hour (no KV write), changed floors rewrite that hour, a new hour adds a row', async () => {
  const st = { listings: [L(ZOMBI, 1, 50n * E18)], rows: [row(NOW - 600, ZOMBI, 1, 7n * E18)] };
  const { m, kv, clock } = mk(st);
  await m.tick();
  const h = JSON.parse(kv.m.get(HIST_KEY));
  const t0 = NOW - (NOW % H);
  assert.deepEqual(h.c[ZOMBI], [[t0, (50n * E18).toString(), null, 1, 1, (7n * E18).toString(), '0']]);
  assert.deepEqual(h.c[MILADY], [[t0, null, null, 0, 0, '0', '0']]);
  const w = kv.writes;
  await m.tick(); await m.tick(); clock.t += 600_000; await m.tick();
  assert.equal(kv.writes, w, 'nothing changed: no write');
  st.listings = [L(ZOMBI, 1, 40n * E18)]; await m.tick();
  assert.equal(kv.writes, w + 1);
  assert.equal(JSON.parse(kv.m.get(HIST_KEY)).c[ZOMBI].length, 1, 'same hour: the row is updated, not added');
  assert.equal(JSON.parse(kv.m.get(HIST_KEY)).c[ZOMBI][0][1], (40n * E18).toString());
  // the hour rolls; a sale landed in the old hour after the last tick of that hour
  st.rows = [...st.rows, row(NOW + 100, ZOMBI, 2, 3n * E18)];
  clock.t = (t0 + H + 5) * 1000; await m.tick();
  const z = JSON.parse(kv.m.get(HIST_KEY)).c[ZOMBI];
  assert.equal(z.length, 2);
  assert.equal(z[0][0], t0); assert.equal(z[1][0], t0 + H);
  assert.deepEqual([z[0][4], z[0][5]], [2, (10n * E18).toString()], 'the old hour got its final sales');
  assert.deepEqual([z[1][4], z[1][5]], [0, '0'], 'the new hour starts empty');
});

test('hour sales: only that hour, only that collection, TAC and ETH apart; edges are [t, t+1h)', async () => {
  const t0 = NOW - (NOW % H);
  const st = { listings: [], rows: [row(t0 - 1, ZOMBI, 1, 1n), row(t0, ZOMBI, 2, 10n), row(t0 + H - 1, ZOMBI, 3, 100n, 1), row(t0 + 5, ZORGZ, 4, 1000n), row(t0 + H, ZOMBI, 5, 7n)] };
  const { m, kv } = mk(st); await m.tick();
  assert.deepEqual(JSON.parse(kv.m.get(HIST_KEY)).c[ZOMBI][0].slice(4), [2, '10', '100']);
  assert.deepEqual(JSON.parse(kv.m.get(HIST_KEY)).c[ZORGZ][0].slice(4), [1, '1000', '0']);
});

test('restart safety: a new instance continues the same KV without losing or repeating a point', async () => {
  const st = { listings: [L(ZOMBI, 1, 50n * E18)], rows: [] };
  const a = mk(st); await a.m.tick();
  a.clock.t += H * 1000; await a.m.tick();
  const b = mk(st, a.kv); b.clock.t = a.clock.t;
  const w = a.kv.writes; await b.m.tick(); await b.m.tick();
  assert.equal(a.kv.writes, w, 'same hour, nothing changed: no write');
  b.clock.t += H * 1000; await b.m.tick();
  const ts = JSON.parse(a.kv.m.get(HIST_KEY)).c[ZOMBI].map((r) => r[0]);
  assert.equal(ts.length, 3); assert.deepEqual(ts, [...ts].sort((x, y) => x - y)); assert.equal(new Set(ts).size, 3);
  assert.ok(ts.every((t) => t % H === 0), 'hour aligned');
});

test('an unreadable history is never overwritten, a clock that went back adds nothing', async () => {
  const st = { listings: [], rows: [] };
  const { m, kv, clock } = mk(st);
  kv.m.set(HIST_KEY, '{not json'); await m.tick();
  assert.equal(kv.m.get(HIST_KEY), '{not json');
  kv.m.delete(HIST_KEY); await m.tick();
  const before = kv.m.get(HIST_KEY); clock.t -= 5 * H * 1000; await m.tick();
  assert.equal(kv.m.get(HIST_KEY), before);
});

test('90 days kept, older trimmed, size capped', async () => {
  const st = { listings: [], rows: [] };
  const { m, kv, clock } = mk(st);
  const t0 = NOW - (NOW % H);
  const old = []; for (let i = 0; i < 95 * 24; i++) old.push([t0 - (95 * 24 - i) * H, null, null, 0, 0, '0', '0']);
  kv.m.set(HIST_KEY, JSON.stringify({ v: 1, c: { [ZOMBI]: old, [MILADY]: [] } }));
  await m.tick();
  const z = JSON.parse(kv.m.get(HIST_KEY)).c[ZOMBI];
  assert.ok(z[0][0] >= NOW - 90 * D, 'nothing older than 90 days');
  assert.ok(z.length > 80 * 24, 'what is inside the 90 days is kept');
  assert.ok(z.length <= 90 * 24 + 2);
  assert.equal(z[z.length - 1][0], t0);
  void clock;
});

test('rows beyond the size cap are cut from the old end', async () => {
  const { m, kv } = mk({ listings: [], rows: [] });
  const t0 = NOW - (NOW % H), many = []; for (let i = 0; i < 2300; i++) many.push([t0 - (2300 - i) * 1800 + 1800, null, null, 0, 0, '0', '0']);
  kv.m.set(HIST_KEY, JSON.stringify({ v: 1, c: { [ZOMBI]: many } }));
  await m.tick();
  const z = JSON.parse(kv.m.get(HIST_KEY)).c[ZOMBI];
  assert.equal(z.length, 90 * 24 + 2); assert.equal(z[z.length - 1][0], t0);
});

test('history(): oldest first, days bounded, named fields, unknown collection refused', async () => {
  const st = { listings: [L(ZOMBI, 1, 50n * E18)], rows: [] };
  const { m, kv, clock } = mk(st);
  const t0 = NOW - (NOW % H);
  kv.m.set(HIST_KEY, JSON.stringify({ v: 1, c: { [ZOMBI]: [[t0 - 3 * D, '1', null, 1, 0, '0', '0'], [t0 - 2 * H, '2', '3', 2, 1, '5', '6'], [t0, '4', null, 3, 0, '0', '0']] } }));
  const one = await m.history(ZOMBI, 1);
  assert.deepEqual(one.points, [{ t: t0 - 2 * H, floorTac: '2', floorEth: '3', listed: 2, sales: 1, volTac: '5', volEth: '6' }, { t: t0, floorTac: '4', floorEth: null, listed: 3, sales: 0, volTac: '0', volEth: '0' }]);
  assert.equal((await m.history(ZOMBI, 7)).points.length, 3);
  assert.equal((await m.history(ZOMBI, 7)).points[0].t, t0 - 3 * D, 'oldest first');
  assert.equal((await m.history(ZOMBI, 100000)).points.length, 3, 'days is capped at 90');
  assert.equal((await m.history(ZORGZ, 7)).points.length, 0, 'a collection with no points yet');
  kv.m.set(HIST_KEY, JSON.stringify({ v: 1, c: { [ZOMBI]: [[t0 - 100 * D, '9', null, 1, 0, '0', '0'], [t0 - 89 * D, '8', null, 1, 0, '0', '0'], [t0, '4', null, 3, 0, '0', '0']] } }));
  const m2 = mk(st, kv).m;
  assert.deepEqual((await m2.history(ZOMBI, 1000)).points.map((p) => p.floorTac), ['8', '4'], 'days above 90 is 90: nothing older');
  assert.equal((await m2.history(ZOMBI)).points.length, 1, 'days defaults to 7');
  assert.ok((await m.history('0x' + '9'.repeat(40), 7)).error);
  assert.ok((await m.history('nope', 7)).error);
  void clock;
});

// ---- the real modules on a fake chain: the floor follows the validated shelf, and nothing about a buyer is anywhere
const w = (n) => BigInt(n).toString(16).padStart(64, '0'), ta = (a) => '0x' + a.slice(2).toLowerCase().padStart(64, '0');
const S1 = '0x1111111111111111111111111111111111111111', BUYER = '0x' + 'ab'.repeat(20);
const SIG = '0x' + 'cc'.repeat(64) + '1b', idOf = (n) => '0x' + w(n);
const lst = (collection, tokenId, o = {}) => ({ collection, tokenId: BigInt(tokenId), seller: S1, priceTac: 50n * E18, priceEth: 0n, tacCommit: '0x' + '00'.repeat(32), ethCommit: '0x' + '00'.repeat(32), payTo: S1, expiry: 4_000_000_000n, nonce: 0n, ...o });
const at = (block, idx = 0) => ({ blockNumber: '0x' + block.toString(16), logIndex: '0x' + idx.toString(16), address: SHOP, transactionHash: '0x' + block.toString(16).padStart(64, '0') });
const listed = (n, l, block) => ({ topics: [CARD_TOPICS.listed, idOf(n), ta(l.collection), '0x' + w(l.tokenId)], data: '0x' + listingWords(l) + w(352) + w(65) + SIG.slice(2) + '00'.repeat(31), ...at(block) });
const soldEv = (n, l, block, { eth = false, price = 50n * E18 } = {}) => ({ topics: [SOLD, idOf(n), ta(l.collection), '0x' + w(l.tokenId)], data: '0x' + w(1) + ta(BUYER).slice(2) + w(eth ? 1 : 0) + w(price) + w(0) + w(1), removed: false, ...at(block) });
const called = (n, block) => ({ topics: [CARD_TOPICS.called, idOf(n)], data: '0x', ...at(block) });
function answer(input, world) {
  const h = input.slice(10), word = (i) => BigInt('0x' + h.slice(64 * i, 64 * (i + 1))), n = Number(word(1)), res = [];
  for (let i = 0; i < n; i++) {
    const e = 2 + Number(word(2 + i)) / 32, len = Number(word(e + 3)), data = h.slice(64 * (e + 4), 64 * (e + 4) + len * 2), sel = data.slice(0, 8), arg0 = data.slice(8, 72);
    let out = null;
    if (sel === '6352211e') out = world.owners[BigInt('0x' + arg0).toString()] ? '0'.repeat(24) + world.owners[BigInt('0x' + arg0).toString()].slice(2) : null;
    else if (sel === 'e985e9c5') out = w(1);
    else if (sel === '388a3cf5') out = w(world.done['0x' + arg0] ? 1 : 0);
    res.push(out);
  }
  const parts = res.map((o) => (o === null ? w(0) + w(64) + w(0) : w(1) + w(64) + w(o.length / 2) + o.padEnd(Math.ceil(o.length / 64) * 64, '0')));
  let off = n * 32, head = '', tail = '';
  for (const p of parts) { head += w(off); tail += p; off += p.length / 2; }
  return '0x' + w(32) + w(n) + head + tail;
}
function liveChain(logs, owners) {
  const c = { head: 1000, logs, world: { owners, done: {} }, calls: [], rpc: async (method, params) => {
    c.calls.push(method);
    if (method === 'eth_blockNumber') return '0x' + c.head.toString(16);
    if (method === 'eth_getLogs') { const q = params[0], from = Number(BigInt(q.fromBlock)), to = Number(BigInt(q.toBlock)); const top = [].concat(q.topics[0]); return c.logs.filter((l) => { const b = Number(BigInt(l.blockNumber)); return b >= from && b <= to && top.includes(l.topics[0]); }); }
    if (method === 'eth_getBlockByNumber') return { timestamp: '0x' + (NOW - 600).toString(16) };
    if (method === 'eth_call') return answer(params[0].data, c.world);
    throw new Error('no ' + method);
  } };
  return c;
}
async function real(logs, owners) {
  const c = liveChain(logs, owners), kv = memKv(), clock = { t: NOW * 1000 };
  const sales = makeShopSales({ kv, rpc: c.rpc, shop: SHOP, fromBlock: 100, now: () => clock.t });
  const listings = makeShopListings({ kv, rpc: c.rpc, shop: SHOP, fromBlock: 100, now: () => clock.t });
  const m = makeShopMarket({ kv, sales, listings, collections: COLS, now: () => clock.t });
  const run = async () => { await sales.tick(); await listings.tick(); await m.tick(); };
  return { c, kv, clock, m, run, sales, listings };
}

test('real shelf + real sales: the floor follows listings, a sold or cancelled one leaves it, and no buyer is in any answer', async () => {
  const a = lst(ZOMBI, 1, { priceTac: 50n * E18 }), b = lst(ZOMBI, 2, { priceTac: 30n * E18 }), e = lst(ZOMBI, 3, { priceTac: 0n, priceEth: E18 }), z = lst(ZORGZ, 4, { priceTac: 10n * E18, priceEth: 2n * E18 });
  const r = await real([listed(1, a, 120), listed(2, b, 121), listed(3, e, 122), listed(4, z, 123)], { 1: S1, 2: S1, 3: S1, 4: S1 });
  await r.run();
  let v = await r.m.view();
  assert.deepEqual(v.collections[0].floor, { tac: (30n * E18).toString(), eth: E18.toString() }); assert.equal(v.collections[0].listed, 3);
  assert.deepEqual(v.collections[1].floor, { tac: (10n * E18).toString(), eth: (2n * E18).toString() });
  assert.deepEqual(v.collections[2].floor, { tac: null, eth: null });
  // card 2 is sold (a Sold log) and card 3 is called back
  r.c.logs.push(soldEv(2, b, 1005, { price: 30n * E18 }), called(3, 1006)); r.c.head = 1010; r.c.world.owners[2] = BUYER;
  r.clock.t += 40_000; await r.run();
  v = await r.m.view();
  assert.deepEqual(v.collections[0].floor, { tac: (50n * E18).toString(), eth: null }, 'the sold card and the called one are gone from the floor');
  assert.equal(v.collections[0].listed, 1);
  assert.equal(v.collections[0].sales24h.count, 1); assert.equal(v.collections[0].last.id, '2');
  for (const blob of [JSON.stringify(v), JSON.stringify(await r.m.history(ZOMBI, 1)), JSON.stringify(await r.sales.view()), r.kv.m.get(HIST_KEY), r.kv.m.get('shop:sales')]) {
    assert.ok(!/abab/i.test(blob), 'no buyer / recipient');
    assert.ok(!/buyer|recipient|shielded/i.test(blob), 'no such field');
  }
  assert.ok(!/buyer|recipient|shielded/i.test(JSON.stringify(v)));
  assert.ok(!/seller|payTo|sig/.test(JSON.stringify(v)), 'the market answer carries no seller or signature either');
});

// ---- the edge cache: a hit skips the handler (so the rate-limit KV ops), only a public 200 is stored, the key ignores parameter order
function fakeCache() {
  const m = new Map(); const c = { m, puts: 0, match: async (k) => { const r = m.get(k.url); return r ? r.clone() : undefined; }, put: async (k, r) => { c.puts++; m.set(k.url, r); } };
  return c;
}
const U = (s) => new URL('https://api.example' + s);
test('edge cache: second GET is a hit and the handler is not run; key ignores param order; non-GET and errors are never stored', async () => {
  const cache = fakeCache(); let runs = 0;
  const produce = (status = 200, cc = 'public, max-age=20') => async () => { runs++; return new Response(JSON.stringify({ ok: true }), { status, headers: { 'Cache-Control': cc, 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' } }); };   // (the handler's answer carries the CORS headers, and so does the stored copy)
  const cors = { 'Access-Control-Allow-Origin': '*' };
  const go = (u, method = 'GET', p = produce()) => edgeServe(cache, new Request(u.href, { method }), u, cors, p);
  const r1 = await go(U('/shop/sales?c=a&id=1')); assert.equal(runs, 1); assert.equal(r1.headers.get('X-Edge-Cache'), null);
  const r2 = await go(U('/shop/sales?id=1&c=a')); assert.equal(runs, 1, 'a hit: the handler (and its rate limit) did not run');
  assert.equal(r2.headers.get('X-Edge-Cache'), 'hit'); assert.equal(r2.headers.get('Access-Control-Allow-Origin'), '*', 'one value, not `*, *` (a browser refuses two)'); assert.deepEqual(await r2.json(), { ok: true });
  await go(U('/shop/sales?id=2&c=a')); assert.equal(runs, 2, 'another query is another entry');
  await go(U('/shop/x'), 'GET', produce(503)); await go(U('/shop/x'), 'GET', produce(503)); assert.equal(runs, 4, 'a 503 is not stored');
  await go(U('/shop/y'), 'GET', produce(200, 'no-store')); await go(U('/shop/y'), 'GET', produce(200, 'no-store')); assert.equal(runs, 6, 'no-store is not stored');
  await go(U('/shop/w'), 'GET', produce(200, 'private, max-age=20')); await go(U('/shop/w'), 'GET', produce(200, 'private, max-age=20')); assert.equal(runs, 6 + 2, 'private is not stored');
  await go(U('/shop/z'), 'POST'); await go(U('/shop/z'), 'POST'); assert.equal(runs, 10);
  assert.equal(await edgeServe(null, new Request(U('/a').href), U('/a'), cors, produce()).then((r) => r.status), 200, 'no cache available: straight through');
  assert.equal(edgeKey(U('/p?b=2&a=1')).url, edgeKey(U('/p?a=1&b=2')).url);
  assert.equal(edgeKey(U('/p?a=2&a=1')).url, edgeKey(U('/p?a=1&a=2')).url);
  assert.notEqual(edgeKey(U('/p?a=1')).url, edgeKey(U('/p?a=2')).url);
});

test('groups inside a collection (Zombis and Zorgified): figures and an hourly history of their own, the collection\'s as they were', async () => {
  const HY = 1_000_000, GROUPS = [{ key: 'zombi', name: 'Zombis', has: (id) => Number(id) < HY }, { key: 'zorgified', name: 'Zorgified', has: (id) => Number(id) >= HY }];
  const cols = COLS.map((c) => (c.address === ZOMBI ? { ...c, groups: GROUPS } : c));
  const st = { listings: [L(ZOMBI, 1, 4n * E18), L(ZOMBI, HY + 7, 102n * E18), L(ZOMBI, HY + 8, 0n, E18), L(ZORGZ, 7, 69n * E18)],
    rows: [row(NOW - 40 * D, ZOMBI, HY + 9, E18 / 20n, 1), row(NOW - 3 * D, ZOMBI, 2, 5n * E18), row(NOW - 3600, ZOMBI, 3, 3n * E18), row(NOW - 200, ZORGZ, 9, 60n * E18), row(NOW - 100, ZOMBI, 4, 4n * E18)] };
  const plain = await mk(st).m.view(), t = mk(st, memKv(), { collections: cols }), v = await t.m.view(), z = v.collections[0];
  const { groups, ...whole } = z;
  assert.deepEqual(whole, plain.collections[0], 'the collection as a whole reads as it did');
  assert.ok(!('groups' in v.collections[1]) && !('groups' in plain.collections[0]));
  assert.deepEqual(groups.map((g) => [g.key, g.name, g.listed, g.floor.tac, g.floor.eth, g.salesAll.count, g.sales7d.count, g.last.id]),
    [['zombi', 'Zombis', 1, (4n * E18).toString(), null, 3, 3, '4'], ['zorgified', 'Zorgified', 2, (102n * E18).toString(), E18.toString(), 1, 0, String(HY + 9)]]);
  assert.equal(groups[0].salesAll.count + groups[1].salesAll.count, z.salesAll.count, 'every sale is in one group');
  await t.m.tick();
  const h = await t.m.history(ZOMBI, 7), g = await t.m.history(ZOMBI, 7, 'zorgified');
  assert.equal(h.points.at(-1).floorTac, (4n * E18).toString()); assert.equal(h.points.at(-1).listed, 3); assert.equal(h.points.at(-1).sales, 1, 'this hour\'s sales are all counted, with a group\'s copies beside them');
  assert.deepEqual([g.g, g.points.at(-1).floorTac, g.points.at(-1).listed, g.points.at(-1).sales], ['zorgified', (102n * E18).toString(), 2, 0]);
  assert.match((await t.m.history(ZOMBI, 7, 'nope')).error, /not a group/); assert.match((await t.m.history(ZORGZ, 7, 'zorgified')).error, /not a group/);
});
