// The shop's order book and shelf tools (dapp/shop/book-core.js), and the floor offers they are drawn from (dapp/shop/offers.js floorOffers).   node --test tests/shop-book.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { askLevels, bidLevels, spreadOf, pctOver, paysAt, meetsAt, placeOf, depthOf, depthAt, timelineOf, spanText, searchHit, facetsOf, passTraits, sortBy, cheapestWay, isLow, underText, SORTS, wholeRows, feedOf, salesIn, barsOf, routeOf, hashOf } from '../dapp/shop/book-core.js';
import { floorOffers, priceAt } from '../dapp/shop/offers.js';

const E = 10n ** 18n, T = (n) => BigInt(Math.round(n * 1e6)) * 10n ** 12n, NOW = 1_800_000_000;
const Z = '0x000000000000765241e6295cd414deabd647a1a1', TAC = '0xa1313eb9f3a445606d9583bcac3ebeb56a858279', WETH = '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2', ZERO = '0x' + '0'.repeat(40);
let seq = 0;
const ask = (tac, eth = 0, o = {}) => ({ id: `0x${(++seq).toString(16)}`, block: o.block ?? seq, listing: { collection: Z, tokenId: BigInt(o.id ?? seq), priceTac: T(tac), priceEth: T(eth), expiry: BigInt(o.expiry ?? NOW + 86400) } });
const offer = (start, end, o = {}) => ({ id: BigInt(++seq), eth: false, collection: Z, anyId: true, ids: [], start: NOW - 100, expiry: NOW + 900, remaining: 1n, startEach: T(start), endEach: T(end), pays: 0n, ...o });

test('asks: one level per price, cheapest first, the running count, and only the currency asked for', () => {
  const l = askLevels([ask(5), ask(3.8), ask(3.75), ask(3.8, 0.02), ask(0, 0.01)], 'tac');
  assert.deepEqual(l.map((x) => [x.price, x.n, x.total]), [[T(3.75), 1, 1], [T(3.8), 2, 3], [T(5), 1, 4]]);
  assert.deepEqual(askLevels([ask(5), ask(3.8, 0.02), ask(0, 0.01)], 'eth').map((x) => x.price), [T(0.01), T(0.02)]);
  assert.deepEqual(askLevels(null), []);
});

test('bids: best first; an offer that wants several cards counts for each it still wants', () => {
  const l = bidLevels([{ eth: false, pays: T(3), remaining: 1n }, { eth: false, pays: T(3.5), remaining: 4n }, { eth: false, pays: T(3), remaining: 1n }, { eth: true, pays: T(9), remaining: 1n }], 'tac');
  assert.deepEqual(l.map((x) => [x.price, x.n, x.total]), [[T(3.5), 4, 4], [T(3), 2, 6]]);
});

test('the spread, and a price against another', () => {
  assert.deepEqual(spreadOf(T(4), T(3)), { wei: T(1), pct: 25 });
  assert.deepEqual(spreadOf(T(4), T(5)), { wei: 0n, pct: 0 }, 'an offer over the listing is no gap, not a negative one');
  assert.equal(spreadOf(null, T(3)), null); assert.equal(spreadOf(T(3), null), null);
  assert.equal(pctOver(T(112), T(100)), '+12%'); assert.equal(pctOver(T(95.5), T(100)), '-4.5%'); assert.equal(pctOver(T(100), T(100)), '');
  assert.equal(pctOver(T(5000), T(1)), '+499,900%'); assert.equal(pctOver(T(1), null), ''); assert.equal(pctOver(T(1), 0n), '');
});

test('a rising offer pays what the board says it pays, second by second', () => {
  const o = offer(2, 6, { start: NOW, expiry: NOW + 1000 }), b = { startTime: NOW, duration: 1000, startPrice: T(2), endPrice: T(6) };
  for (const t of [NOW - 5, NOW, NOW + 1, NOW + 333, NOW + 999, NOW + 1000, NOW + 5000]) assert.equal(paysAt(o, t), priceAt(b, t), `at +${t - NOW}`);
});

test('when it reaches the cheapest listing: the first second that pays it, never before', () => {
  const o = offer(2, 6, { start: NOW, expiry: NOW + 1000 });
  for (const a of [2.0001, 3, 3.333333, 4, 5.99]) { const t = meetsAt(o, T(a), NOW); assert.ok(paysAt(o, t) >= T(a), `${a}: pays it at ${t - NOW}`); assert.ok(t === NOW || paysAt(o, t - 1) < T(a), `${a}: and not a second sooner`); }
  assert.equal(meetsAt(o, T(1), NOW + 10), NOW + 10, 'already over it: now');
  assert.equal(meetsAt(o, T(7), NOW), null, 'it stops short'); for (const a of [5.999, 6]) assert.equal(meetsAt(o, T(a), NOW), null, 'reached only as it ends: nobody could take it');
  assert.equal(meetsAt(offer(3, 3), T(4), NOW), null, 'a flat offer never climbs'); assert.equal(meetsAt(o, null, NOW), null); assert.equal(meetsAt(o, T(3), NOW + 1000), null, 'ended');
});

test('where a new offer would stand', () => {
  const s = [{ eth: false, pays: T(3) }, { eth: false, pays: T(2) }, { eth: true, pays: T(50) }];
  assert.deepEqual(placeOf(s, T(4)), { place: 1, of: 3, best: true }); assert.deepEqual(placeOf(s, T(3)), { place: 2, of: 3, best: false }, 'an equal one that came first stands first');
  assert.deepEqual(placeOf(s, T(1)), { place: 3, of: 3, best: false }); assert.deepEqual(placeOf([], T(1)), { place: 1, of: 1, best: true });
});

test('depth: the picture near the floor leaves the far end out and says how much; the whole one holds it all', () => {
  const asks = askLevels([3.75, 3.8, 3.8, 5, 11, 25, 50000].map((p) => ask(p))), bids = bidLevels([{ eth: false, pays: T(3), remaining: 1n }, { eth: false, pays: T(0.1), remaining: 1n }]);
  const g = depthOf(asks, bids);
  assert.equal(g.moreAsks, 2); assert.equal(g.moreBids, 1); assert.equal(g.max, 5);
  assert.ok(g.lo < 3 && g.hi > 11 && g.hi < 12); assert.match(g.asks.d, /^M[\d.]+ 180V/); assert.ok(!/NaN|Infinity/.test(g.asks.area + g.bids.area));
  const all = depthOf(asks, bids, { near: false });
  assert.equal(all.moreAsks, 0); assert.equal(all.moreBids, 0); assert.ok(all.hi >= 50000 && all.lo < 0.1); assert.ok(Math.abs(all.price(all.x(25)) - 25) < 1e-6, 'a place across it reads back as its price');
  assert.deepEqual([depthAt(g, g.x(4)).side, depthAt(g, g.x(4)).total, depthAt(g, g.x(3.4)).side, depthAt(g, g.x(2.9)).side], ['ask', 3, 'gap', 'bid']);
  assert.equal(depthOf([], []), null);
});

test('depth: one side only, one listing only, and tiny ETH prices still draw', () => {
  for (const [a, b] of [[[ask(5)], []], [[], [{ eth: false, pays: T(3), remaining: 1n }]], [[ask(0.00001)], []]]) for (const near of [true, false]) {
    const g = depthOf(askLevels(a), bidLevels(b), { near });
    assert.ok(g && g.hi > g.lo && !/NaN|Infinity/.test(JSON.stringify([g.asks, g.bids, g.ticks])));
  }
});

test('price over time: each offer from what it pays now to where it ends, and where it crosses the floor', () => {
  const up = offer(2, 6, { start: NOW, expiry: NOW + 1000 }), flat = offer(3, 3, { start: NOW, expiry: NOW + 500 }), g = timelineOf([up, flat, offer(1, 9, { expiry: NOW - 1 })], T(4), NOW);
  assert.equal(g.lines.length, 2, 'an ended one is not drawn');
  const [u, f] = g.lines;
  assert.ok(u.climbs && u.y2 < u.y1 && u.x2 === 600); assert.ok(!f.climbs && f.y1 === f.y2 && f.x2 === 300 && f.meet === null);
  assert.equal(u.meet.at, NOW + 500); assert.equal(u.meet.y, g.askY); assert.equal(u.meet.x, 300);
  assert.equal(timelineOf([offer(5, 6, { start: NOW, expiry: NOW + 1000 })], T(4), NOW).lines[0].meet, null, 'one already over the price has no crossing to mark');
  assert.equal(timelineOf([], T(4), NOW), null); assert.ok(!/NaN/.test(JSON.stringify(timelineOf([offer(3, 3)], null, NOW), (k, v) => (typeof v === 'bigint' ? String(v) : v))));
});

test('time as the page says it', () => { assert.deepEqual([20, 2700, 3600 * 5 + 1200, 3600 * 30, 86400 * 3].map(spanText), ['1 min', '45 min', '5 h 20 min', '30 h', '3 days']); });

test('search: an id from its first digits, a name, a trait, and every word has to be somewhere', () => {
  const c = { name: 'Zombi #884', id: '884', collection: 'Project Zombi', attributes: [{ trait_type: 'Eyes', value: 'Dead' }, { trait_type: 'Tier', value: 9 }] };
  for (const q of ['', '884', '#884', '88', 'zombi', 'dead', 'eyes dead', 'zombi 884', '9']) assert.ok(searchHit(q, c), q);
  for (const q of ['885', '#84', 'dead 12', 'milady', '#9']) assert.ok(!searchHit(q, c), q);
  assert.ok(searchHit('z.wei', { name: 'z.wei', id: '123' }));
});

test('traits: counted, with the cheapest card of each value; a trait nobody shares is left out', () => {
  const rows = [['Dead', 5], ['Dead', 3], ['Wide', 9], ['Wide', 9], ['Odd', 1]].map(([e, p], i) => ({ x: ask(p), attributes: [{ trait_type: 'Eyes', value: e }, { trait_type: 'Serial', value: i }, { trait_type: 'Same', value: 'x' }] }));
  const f = facetsOf([...rows, { x: ask(1), attributes: null }]);
  assert.deepEqual(f.map((x) => x.trait), ['Eyes']);
  assert.deepEqual(f[0].values, [{ value: 'Dead', n: 2, floor: T(3) }, { value: 'Wide', n: 2, floor: T(9) }, { value: 'Odd', n: 1, floor: T(1) }]);
  const a = [{ trait_type: 'Eyes', value: 'Dead' }, { trait_type: 'Tier', value: 9 }];
  assert.ok(passTraits(a, {}) && passTraits(a, { Eyes: ['Wide', 'Dead'], Tier: ['9'] }) && passTraits(a, { Eyes: [] })); assert.ok(!passTraits(a, { Eyes: ['Dead'], Tier: ['8'] }) && !passTraits(undefined, { Eyes: ['Dead'] }));
});

test('the orders of the shelf keep the cheaper first among equals', () => {
  const l = [ask(1, 0, { id: 1, block: 5, expiry: NOW + 30 }), ask(2, 0, { id: 2, block: 9, expiry: NOW + 10 }), ask(3, 0, { id: 3, block: 9, expiry: NOW + 30 })], ids = (a) => a.map((x) => Number(x.listing.tokenId));
  assert.deepEqual(ids(sortBy(l, 'cheap')), [1, 2, 3]); assert.deepEqual(ids(sortBy(l, 'dear')), [3, 2, 1]); assert.deepEqual(ids(sortBy(l, 'new')), [2, 3, 1]); assert.deepEqual(ids(sortBy(l, 'soon')), [2, 1, 3]);
  assert.deepEqual(ids(sortBy(l, 'rare', { share: (x) => ({ 1: Infinity, 2: 0.5, 3: 0.1 })[Number(x.listing.tokenId)] })), [3, 2, 1]);
  assert.deepEqual(ids(sortBy(l, 'rare')), [1, 2, 3], 'before the ranks are read: as they were'); assert.deepEqual(ids(l), [1, 2, 3], 'the list given is not touched');
  assert.deepEqual(ids(sortBy([l[2], l[0], l[1]], 'num')), [1, 2, 3], 'by number'); assert.ok(SORTS.some(([k]) => k === 'num'));
});

test('a whole collection: every card in its place by rarity or number, the ones for sale first by price', () => {
  const l = [ask(3, 0, { id: 12 }), ask(5, 0, { id: 2 })], ids = ['1', '2', '3', '12', '100'], rank = (n) => ({ 1: 4, 2: 1, 3: 2, 12: 5, 100: 2 })[n] ?? null, keep = new Map();
  const nums = (rows) => rows.map((r) => (r.bare ? `${r.t}` : `${r.listing.tokenId}*`));
  assert.deepEqual(nums(wholeRows(ids, l, { c: Z, how: 'num', rank, keep })), ['1', '2*', '3', '12*', '100'], 'by number, as numbers and not as text');
  assert.deepEqual(nums(wholeRows(ids, l, { c: Z, how: 'rare', rank, keep })), ['2*', '3', '100', '1', '12*'], 'rarest first, equal ranks by number');
  assert.deepEqual(nums(wholeRows(ids, l, { c: Z, how: 'cheap', rank, keep })), ['12*', '2*', '3', '100', '1'], 'for sale first as the shelf had them, the rest rarest first');
  assert.deepEqual(nums(wholeRows(ids, l, { c: Z, how: 'dear', rank: () => null, keep })), ['12*', '2*', '1', '3', '100'], 'before the ranks are read: the rest by number');
  const a = wholeRows(ids, l, { c: Z.toUpperCase().replace('0X', '0x'), how: 'num', rank, keep }), b = wholeRows(ids, [], { c: Z, how: 'num', rank, keep });
  assert.equal(a[0], b[0], 'a card is the same row at every drawing'); assert.deepEqual(a[0], { id: `${Z}:1`, bare: true, c: Z, t: '1' }); assert.equal(a[1], l[1], 'a card for sale is its listing');
  assert.equal(b[1].bare, true, 'and a bare row again once it is not'); assert.equal(b.length, 5);
  assert.deepEqual(nums(wholeRows(['1'], [ask(1, 0, { id: 7 })], { c: Z, how: 'num' })), ['1', '7*'], 'a card for sale the table does not know is still there');
  assert.deepEqual(wholeRows([], [], { c: Z }), []); assert.deepEqual(wholeRows(null, null, { c: Z, how: 'rare' }), []);
});

test('the feed: sales, listings and offers together, newest first; a listing with no block yet has no time to be told at', () => {
  const list = [ask(5, 0, { id: 7, block: 990 }), ask(6, 0, { id: 8, block: 0 }), ask(6, 0, { id: 9, block: Number.MAX_SAFE_INTEGER })];
  const f = feedOf({ sales: [{ c: Z, id: '1', price: '5', eth: false, at: NOW - 60 }], list, offers: [offer(1, 2, { pays: T(1), climbs: true, start: NOW - 10 })], head: { block: 1000, at: NOW } });
  assert.deepEqual(f.map((e) => [e.kind, NOW - e.at]), [['offer', 10], ['sale', 60], ['list', 120]]);
  assert.deepEqual(feedOf({ sales: [{ c: Z, id: '1', price: '5', at: NOW }], list, only: 'sale' }).map((e) => e.kind), ['sale']); assert.deepEqual(feedOf(), []);
});

test('what traded: one currency at a time, and the bars add up to the points', () => {
  const s = [[4, 0], [2, 0], [9, 0], [1, 1]].map(([p, eth], i) => ({ price: String(T(p)), eth: !!eth, at: NOW - i }));
  assert.deepEqual(salesIn(s), { n: 3, volume: T(15), lo: T(2), hi: T(9), median: T(4) }); assert.equal(salesIn(s, { from: NOW + 1 }), null); assert.equal(salesIn(s, { eth: true }).n, 1);
  const ps = Array.from({ length: 200 }, (_, i) => ({ t: NOW + i * 3600, sales: i % 3 === 0 ? 1 : 0, volTac: i % 3 === 0 ? String(T(2)) : '0' })), b = barsOf(ps);
  assert.equal(b.length, 40); assert.equal(b.reduce((n, x) => n + x.n, 0), 67); assert.equal(b.reduce((n, x) => n + x.vol, 0n), T(134)); assert.deepEqual(barsOf([]), []);
});

test('the address of a view reads back as the view', () => {
  const kinds = ['all', 'zombi', 'wns', 'vanity'];
  for (const v of [{ kind: 'all', pane: 'items', id: null }, { kind: 'zombi', pane: 'book', id: null }, { kind: 'all', pane: 'book', id: null }, { kind: 'zombi', pane: 'items', id: '884' }, { kind: 'all', pane: 'yours', id: null }, { kind: 'wns', pane: 'items', id: null }, { kind: 'vanity', pane: 'items', id: null }, { kind: 'zombi', pane: 'items', id: null, whole: true }]) assert.deepEqual(routeOf(hashOf(v), kinds), { whole: false, ...v }, hashOf(v) || '(none)');
  assert.equal(hashOf({ kind: 'zombi', whole: true }), '#zombi/all'); assert.equal(hashOf({ kind: 'zombi', pane: 'book', whole: true }), '#zombi/book', 'the whole collection is a way to see its cards, not its book');
  assert.equal(hashOf({ kind: 'all', whole: true }), '', 'and of one collection only'); assert.equal(routeOf('#all/all', kinds).whole, false); assert.equal(hashOf({ kind: 'zombi', id: '884', whole: true }), '#zombi/884');
  assert.equal(hashOf({ kind: 'vanity', pane: 'items', id: null }), '#vanity/items', 'plain #vanity is the Addresses tab');
  for (const h of ['', '#cards', '#nonsense', '#zombi/nonsense', '#all/884', '#%E0%A4%A']) { const r = routeOf(h, kinds); assert.equal(r.id, null, h); assert.equal(r.pane, 'items', h); }
});

test('the floor offers of one collection: live, for any card of it, in TAC or ETH, best first; what one card is paid is its share', () => {
  const b = (id, o = {}) => ({ id: BigInt(id), bidder: '0x' + '1'.repeat(40), token: Z, quote: TAC, isNFT: true, startTime: NOW - 10, duration: 1000, startPrice: T(3), endPrice: T(3), initial: 1n, remaining: 1n, ids: [], ...o });
  const ctx = { now: NOW, tac: TAC, sells: () => true };
  const l = floorOffers([b(1), b(2, { startPrice: T(8), endPrice: T(12), initial: 2n, remaining: 2n }), b(3, { ids: [5n] }), b(4, { duration: 5 }), b(5, { quote: WETH, startPrice: T(9), endPrice: T(9) }), b(6, { bidder: ZERO }), b(7, { token: '0x' + '2'.repeat(40) })], Z.toUpperCase().replace('0X', '0x'), ctx);
  assert.deepEqual(l.map((o) => Number(o.id)), [2, 1, 5]);
  assert.equal(l[0].startEach, T(4)); assert.equal(l[0].endEach, T(6)); assert.equal(l[0].pays, T(4.02), 'two cards for 8.04 now: 4.02 each');
  assert.deepEqual(floorOffers(null, Z, ctx), []);
});

test('the mix: one of each collection in turn, each from its cheapest up, the fullest first, none lost and the list untouched', () => {
  const l = ['a1', 'b1', 'a2', 'a3', 'c1', 'b2'], got = sortBy(l, 'mix', { kind: (x) => x[0] });
  assert.deepEqual(got, ['a1', 'b1', 'c1', 'a2', 'b2', 'a3']); assert.deepEqual(l, ['a1', 'b1', 'a2', 'a3', 'c1', 'b2']); assert.deepEqual(sortBy([], 'mix'), []);
});

test('an offer for any card is measured against the cheapest way to get one: a listing in either currency, or the vault', () => {
  const E = 10n ** 18n, rate = 0.0005;
  assert.deepEqual(cheapestWay({ tac: 65n * E, vault: 96564n * 10n ** 14n, rate }), { price: 96564n * 10n ** 14n, by: 'vault' });
  assert.deepEqual(cheapestWay({ tac: 65n * E, eth: E / 100n, rate }), { price: 20n * E, by: 'other' }); assert.deepEqual(cheapestWay({ tac: 4n * E, eth: E / 100n, vault: 2n * E, cur: 'eth', rate }), { price: E / 1000n, by: 'vault' });
  assert.deepEqual(cheapestWay({ tac: 5n * E, eth: E, vault: 9n * E, rate }), { price: 5n * E, by: 'floor' });
  assert.deepEqual(cheapestWay({ tac: 5n * E, eth: 1n, vault: 4n * E }), { price: 4n * E, by: 'vault' }, 'no rate yet: only what is priced in this currency'); assert.equal(cheapestWay({}), null); assert.deepEqual(cheapestWay({ eth: E, vault: E, cur: 'eth' }), { price: E, by: 'floor' });
});

test('an offer under half the floor is a low one, and what is said of it', () => {
  assert.equal(isLow(11n, 260n), true); assert.equal(isLow(130n, 260n), false); assert.equal(isLow(129n, 260n), true); assert.equal(isLow(1n, null), false); assert.equal(isLow(1n, 0n), false);
  assert.equal(underText(11n, 260n), '96% under the floor'); assert.equal(underText(312n, 260n), '20% over the floor'); assert.equal(underText(260n, 260n), 'at the floor');
});

test('the page carries the same orders as the module, so the first paint and the drawn page agree', () => {
  const page = readFileSync(new URL('../dapp/shop/index.html', import.meta.url), 'utf8'), at = page.indexOf('<select id="csort"');
  assert.deepEqual([...page.slice(at, page.indexOf('</select>', at)).matchAll(/<option value="(\w+)">([^<]+)</g)].map((m) => [m[1], m[2]]), SORTS);
  // the listings and the market are asked for from the head, at the very addresses the page's modules read: a preload nobody uses would be a second download
  const app = readFileSync(new URL('../dapp/shop/cards.js', import.meta.url), 'utf8'), core = readFileSync(new URL('../dapp/shop/market-core.js', import.meta.url), 'utf8');
  const pre = [...page.matchAll(/<link rel="preload" as="fetch" crossorigin="anonymous" href="([^"]+)">/g)].map((m) => m[1].replace(/&amp;/g, '&'));
  const api = /LISTINGS_API = '([^']+)'/.exec(app)[1], market = /MARKET_API = '([^']+)'/.exec(core)[1];
  assert.deepEqual(pre, [`${api}?limit=500&cursor=0`, `${/SALES_API = '([^']+)'/.exec(app)[1]}?limit=50`, market]);
});
