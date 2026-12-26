// The market view's pure half (dapp/shop/market-core.js): floors and volumes as text with their nulls, the windows and points a chart takes, the chart's scale and path for 0, 1, 2
// and many points, numbers too big for a double, a card's sale. Nothing here may divide by zero or add TAC to ETH.   node --test tests/shop-market-view.test.mjs
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import * as M from '../dapp/shop/market-core.js';
import { amountText as pageAmountText } from '../dapp/shop/cards.js';

const E18 = 10n ** 18n, W = (n) => (BigInt(n) * E18).toString();
const NOW = 1_800_000_000, H = 3600, D = 86400;
const pt = (h, tac, eth = null, listed = 3, sales = 0) => ({ t: NOW - h * H, floorTac: tac === null ? null : W(tac), floorEth: eth === null ? null : (BigInt(eth * 1000) * 10n ** 15n).toString(), listed, sales });

test('amountText here is the page\'s amountText, over a spread of values', () => {
  for (const v of [0n, 1n, 10n ** 10n, 12_970_000_000_000_000_000n, 5n * E18 + 1n, 123_456_789n * E18, 10n ** 40n + 7n]) for (const dp of [2, 3, 4, 8]) assert.equal(M.amountText(v, dp), pageAmountText(v, dp));
});

test('priceText and volText: a dash for anything that is not a whole non-negative number; BigInt all the way', () => {
  assert.equal(M.priceText('12970000000000000000'), '12.97');
  assert.equal(M.priceText(12970000000000000000n), '12.97');
  assert.equal(M.priceText('5000000000000000', 4), '0.005');
  for (const bad of [null, undefined, '', 'abc', '-5', '1.5', 1.5, NaN, {}, '0x10']) assert.equal(M.priceText(bad), M.DASH, `${String(bad)} is a dash`);
  assert.equal(M.priceText('0'), '0', 'a real zero is shown as zero');
  assert.equal(M.priceText('10000000000000', 4), '0.00001', 'a tiny ETH price shows its digits, not 0 (the live canary offer was 0.00001 ETH)');
  assert.equal(M.priceText('5000000000', 4), '<0.00000001'); assert.equal(M.volText('40000000000000', true), '0.00004');
  assert.equal(M.volText('890968000000000000000'), '890.96');
  assert.equal(M.volText('1234567890000000000', true), '1.234', 'ETH volume has 3 decimals');
  assert.equal(M.volText(null), M.DASH);
  assert.equal(M.priceText('1' + '0'.repeat(40)), '10,000,000,000,000,000,000,000');   // 10^40 wei: exact, not 1e22 from a double
  assert.equal(M.priceText('9007199254740993000000000000000000'), '9,007,199,254,740,993', '2^53+1 whole units survive');
});

test('unitsOf and dollars: finite for huge strings, null for none, and no dollars without a price', () => {
  assert.equal(M.unitsOf(W(12)), 12);
  assert.equal(M.unitsOf(null), null);
  assert.equal(M.unitsOf('12345678901234567890'), 12.34567890, 'on the 1e-8 grain, from BigInt');
  assert.equal(M.unitsOf('1'), 0);
  assert.ok(Number.isFinite(M.unitsOf('1' + '0'.repeat(60))));
  assert.equal(M.dollars(W(10), 2.5), 25);
  assert.equal(M.dollars(W(10), 0), null);
  assert.equal(M.dollars(W(10), null), null);
  assert.equal(M.dollars(null, 3), null);
});

test('windowText: no sales is "none" with dashes, a missing window is dashes, volumes stay in their own currency', () => {
  assert.deepEqual(M.windowText({ count: 0, tac: '0', eth: '0' }), { count: '0', tac: M.DASH, eth: M.DASH, none: true });
  assert.deepEqual(M.windowText(null), { count: M.DASH, tac: M.DASH, eth: M.DASH, none: false });
  assert.deepEqual(M.windowText(undefined).none, false);
  assert.deepEqual(M.windowText({ count: 42, tac: '890968000000000000000', eth: '0' }), { count: '42', tac: '890.96', eth: M.DASH, none: false });
  assert.deepEqual(M.windowText({ count: 2, tac: '0', eth: '2500000000000000000' }), { count: '2', tac: M.DASH, eth: '2.5', none: false });
  assert.equal(M.windowText({ count: 'x', tac: '1' }).count, M.DASH);
});

test('vsFloor: the last sale against the floor of the same currency, BigInt basis points; null without one', () => {
  const floor = { tac: W(100), eth: '2000000000000000000' };
  assert.deepEqual(M.vsFloor({ price: W(103), eth: false }, floor), { eth: false, text: '+3% vs floor' });
  assert.equal(M.vsFloor({ price: (100n * E18 + 5n * 10n ** 17n).toString(), eth: false }, floor).text, '+0.5% vs floor');
  assert.equal(M.vsFloor({ price: W(80), eth: false }, floor).text, '-20% vs floor');
  assert.equal(M.vsFloor({ price: W(100), eth: false }, floor).text, 'at the floor');
  assert.equal(M.vsFloor({ price: (100n * E18 + 3n * 10n ** 15n).toString(), eth: false }, floor).text, 'at the floor', 'under 0.05% is at the floor');
  assert.equal(M.vsFloor({ price: '12990000000000000000', eth: false }, { tac: '12970000000000000000', eth: null }).text, '+0.2% vs floor', '0.154% rounds to 0.2');
  assert.equal(M.vsFloor({ price: W(11), eth: false }, { tac: W(10), eth: null }).text, '+10% vs floor');
  assert.equal(M.vsFloor({ price: W(300), eth: false }, floor).text, '+200% vs floor');
  assert.equal(M.vsFloor({ price: '3000000000000000000', eth: true }, floor).text, '+50% vs floor', 'ETH sale against the ETH floor, not the TAC one');
  assert.equal(M.vsFloor({ price: W(5), eth: true }, { tac: W(1), eth: null }), null, 'an ETH sale has no TAC floor to be compared with');
  assert.equal(M.vsFloor({ price: W(5), eth: false }, { tac: '0', eth: null }), null, 'no divide by zero');
  assert.equal(M.vsFloor(null, floor), null);
  assert.equal(M.vsFloor({ price: W(5), eth: false }, null), null);
  assert.equal(M.vsFloor({ price: 'x', eth: false }, floor), null);
});

test('rowFor and keyOfKind: Zorgified is Project Zombi, all is no row, an unknown kind is none', () => {
  const m = { collections: [{ key: 'zombi', name: 'Z' }, { key: 'zorgz', name: 'O' }] };
  assert.equal(M.rowFor(m, 'zombi').name, 'Z');
  assert.equal(M.rowFor(m, 'zorgified').name, 'Z');
  assert.equal(M.rowFor(m, 'zorgz').name, 'O');
  assert.equal(M.rowFor(m, 'all'), null);
  assert.equal(M.rowFor(m, 'milady'), null);
  assert.equal(M.rowFor(null, 'zombi'), null);
  assert.equal(M.keyOfKind('all'), null);
});

test('floorsFromList: the cheapest of each currency per collection, from the shelf; a listing in both counts in both', () => {
  const L = (c, tac, eth) => ({ listing: { collection: c, priceTac: BigInt(tac), priceEth: BigInt(eth) } });
  const f = M.floorsFromList([L('0xAA', 50, 0), L('0xaa', 30, 7), L('0xaa', 0, 3), L('0xbb', 0, 0)]);
  assert.deepEqual(f['0xaa'], { tac: 30n, eth: 3n, listed: 3 });
  assert.deepEqual(f['0xbb'], { tac: null, eth: null, listed: 1 });
  assert.deepEqual(M.floorsFromList(null), {});
});

const ROW = (o) => ({ c: '0x' + '1'.repeat(40), key: 'zombi', name: 'Project Zombi', floor: { tac: W(13), eth: null }, listed: 49, sales24h: { count: 42, tac: W(890), eth: '0' }, sales7d: { count: 46, tac: W(929), eth: '0' }, salesAll: { count: 46, tac: W(929), eth: '0' }, last: { price: W(13), eth: false, at: NOW, id: '1106' }, ...o });
test('cleanMarket: bad rows are dropped, bad numbers become null, a zero floor is no floor, an error answer is null', () => {
  assert.equal(M.cleanMarket(null), null);
  assert.equal(M.cleanMarket({ ok: false }), null);
  assert.equal(M.cleanMarket({ ok: true, collections: 'x' }), null);
  const d = M.cleanMarket({ ok: true, block: 5, at: 9, collections: [ROW(), ROW({ c: 'nope' }), null, ROW({ key: 7 }), ROW({ key: 'milady', floor: { tac: '0', eth: 'junk' }, listed: 'x', last: { price: 'bad', at: 1 }, sales24h: null })] });
  assert.equal(d.collections.length, 2);
  const m = d.collections[1];
  assert.deepEqual(m.floor, { tac: null, eth: null });
  assert.equal(m.listed, null);
  assert.equal(m.last, null);
  assert.equal(m.sales24h, null);
  assert.equal(d.collections[0].floor.tac, W(13));
});

test('totals: counts add, and a volume adds within its own currency only', () => {
  const t = M.totals([ROW(), ROW({ sales24h: { count: 4, tac: W(10), eth: W(2) }, listed: 1 }), ROW({ sales24h: null, sales7d: undefined, listed: null })]);
  assert.equal(t.listed, 50);
  assert.deepEqual(t.sales24h, { count: 46, tac: W(900), eth: W(2) });
  assert.deepEqual(M.totals([]), { listed: 0, sales24h: { count: 0, tac: '0', eth: '0' }, sales7d: { count: 0, tac: '0', eth: '0' } });
  assert.equal(M.totals(null).listed, 0);
  assert.equal(M.totals([ROW({ sales24h: { count: 1, tac: '9'.repeat(40), eth: '0' } }), ROW({ sales24h: { count: 1, tac: '1', eth: '0' } })]).sales24h.tac, (BigInt('9'.repeat(40)) + 1n).toString(), 'beyond 2^53: exact');
});

test('marketLine: the last 24 h when anything sold, else the week, with each currency that traded; nothing sold is no line', () => {
  const day = M.marketLine({ listed: 111, sales24h: { count: 14, tac: W(241), eth: W(2) }, sales7d: { count: 20, tac: W(300), eth: '0' } });
  assert.deepEqual(day, { count: 14, when: 'in the last 24 h', volume: '241 TAC + 2 ETH' });
  const tacOnly = M.marketLine({ listed: 5, sales24h: { count: 1, tac: W(10), eth: '0' }, sales7d: { count: 1, tac: W(10), eth: '0' } });
  assert.deepEqual(tacOnly, { count: 1, when: 'in the last 24 h', volume: '10 TAC' }, 'a currency that did not trade is not named');
  const week = M.marketLine({ listed: 5, sales24h: { count: 0, tac: '0', eth: '0' }, sales7d: { count: 3, tac: W(50), eth: '0' } });
  assert.deepEqual(week, { count: 3, when: 'this week', volume: '50 TAC' });
  assert.equal(M.marketLine({ listed: 90, sales24h: { count: 0, tac: '0', eth: '0' }, sales7d: { count: 0, tac: '0', eth: '0' } }), null, 'a count of zero is not news');
  assert.equal(M.marketLine(null), null);
  assert.equal(M.marketLine({ listed: 1, sales24h: null, sales7d: undefined }), null, 'windows the API did not give say nothing');
});

test('activeRows: only the collections that sold in the last 7 d', () => {
  const rows = [ROW({ key: 'a', sales24h: { count: 2, tac: W(1), eth: '0' }, sales7d: { count: 2, tac: W(1), eth: '0' } }), ROW({ key: 'b', sales24h: { count: 0, tac: '0', eth: '0' }, sales7d: { count: 1, tac: W(1), eth: '0' } }),
    ROW({ key: 'c', listed: 40, sales24h: { count: 0, tac: '0', eth: '0' }, sales7d: { count: 0, tac: '0', eth: '0' } }), ROW({ key: 'd', sales24h: null, sales7d: null }), null];
  assert.deepEqual(M.activeRows(rows).map((r) => r.key), ['a', 'b'], 'listed alone is not activity here; a missing window is not a sale');
  assert.deepEqual(M.activeRows(undefined), []);
});

test('rangeDays: 1, 7 and 30 only; anything else is 7', () => {
  assert.equal(M.rangeDays(1), 1); assert.equal(M.rangeDays('30'), 30); assert.equal(M.rangeDays(90), 7); assert.equal(M.rangeDays(undefined), 7); assert.equal(M.rangeDays(0), 7);
});

test('cleanPoints: valid ones, oldest first, floors null for zero or junk', () => {
  const ps = M.cleanPoints([pt(1, 5), null, { t: 'x' }, pt(3, 4), { t: NOW - 7200, floorTac: '0', floorEth: 'z', listed: 'n', sales: undefined }]);
  assert.deepEqual(ps.map((p) => p.t), [NOW - 3 * H, NOW - 2 * H, NOW - H]);
  assert.equal(ps[1].floorTac, null); assert.equal(ps[1].floorEth, null); assert.equal(ps[1].listed, null); assert.equal(ps[1].sales, 0);
  assert.deepEqual(M.cleanPoints(null), []); assert.deepEqual(M.cleanPoints({}), []);
});

test('pickPoints: the window by days, newest kept, thinned to max keeping the last of each bucket and the very last point', () => {
  const hourly = Array.from({ length: 24 * 40 }, (_, i) => pt(24 * 40 - 1 - i, 10 + (i % 7)));        // 40 days of hourly points, the last one at NOW
  assert.ok([24, 25].includes(M.pickPoints(hourly, 1, NOW, 1000).length), '1 d: a day of hourly points');
  assert.ok(M.pickPoints(hourly, 7, NOW, 1000).length >= 168 && M.pickPoints(hourly, 7, NOW, 1000).length <= 169);
  assert.ok(M.pickPoints(hourly, 30, NOW, 1000).length >= 720);
  const thin = M.pickPoints(hourly, 30, NOW, 100);
  assert.equal(thin.length, 100);
  assert.equal(thin[thin.length - 1].t, NOW, 'the newest point is always kept');
  assert.ok(thin.every((p, i) => !i || p.t > thin[i - 1].t), 'still ascending');
  assert.deepEqual(M.pickPoints([], 7, NOW), []);
  assert.deepEqual(M.pickPoints(null, 7, NOW), []);
  assert.equal(M.pickPoints([pt(0, 5)], 7, NOW).length, 1);
  assert.deepEqual(M.pickPoints([{ t: NOW - 40 * D, floorTac: W(1) }], 30, NOW), [], 'older than the window');
  assert.equal(M.pickPoints(hourly, 7, NOW, 1).length, 1, 'max below 2 gives the newest one');
});

test('lineFor: 0 points -> nothing; 1 point -> a dot in the middle, no line; 2 points -> one segment; flat -> middle height; nothing is NaN', () => {
  const none = M.lineFor([], 'floorTac');
  assert.deepEqual(none, { d: '', area: '', dots: [], lo: null, hi: null });
  assert.deepEqual(M.lineFor([pt(0, null)], 'floorTac').dots, [], 'a point without a floor draws nothing');
  const one = M.lineFor([pt(0, 5)], 'floorTac', { w: 600, h: 140 });
  assert.deepEqual(one.dots, [{ i: 0, x: 300, y: 70 }]); assert.equal(one.d, ''); assert.equal(one.lo, 5n * E18); assert.equal(one.hi, 5n * E18);
  const two = M.lineFor([pt(2, 10), pt(0, 20)], 'floorTac', { w: 600, h: 140, px: 6, py: 12 });
  assert.equal(two.d, 'M6 128L594 12', 'low floor at the bottom (h - py), high floor at the top (py), x from px to w - px');
  assert.match(two.area, /^M6 140L6 128L594 12L594 140Z$/);
  const flat = M.lineFor([pt(2, 7), pt(1, 7), pt(0, 7)], 'floorTac');
  assert.ok(flat.dots.every((q) => q.y === 70)); assert.equal(flat.lo, flat.hi);
  const sameTime = M.lineFor([{ ...pt(0, 5) }, { ...pt(0, 6) }], 'floorTac');                     // two points at one instant: span 0
  assert.ok(sameTime.dots.every((q) => Number.isFinite(q.x) && Number.isFinite(q.y)));
  assert.ok(!/NaN|Infinity/.test(JSON.stringify([none, one, two, flat, sameTime], (k, v) => (typeof v === 'bigint' ? v.toString() : v))));
});

test('lineFor: a null floor breaks the line (a gap), the ETH line has its own scale, many points stay inside the box', () => {
  const ps = [pt(5, 10, 1), pt(4, 12, 1.5), pt(3, null, null), pt(2, 11, 2), pt(1, 15, 2.5), pt(0, 14, null)];
  const t = M.lineFor(ps, 'floorTac', { w: 600, h: 140 }), e = M.lineFor(ps, 'floorEth', { w: 600, h: 140 });
  assert.equal((t.d.match(/M/g) || []).length, 2, 'a gap makes two runs');
  assert.deepEqual(t.dots.map((q) => q.i), [0, 1, 3, 4, 5]);
  assert.deepEqual(e.dots.map((q) => q.i), [0, 1, 3, 4]);
  assert.equal(t.lo, 10n * E18); assert.equal(t.hi, 15n * E18);
  assert.equal(e.lo, 10n ** 18n); assert.equal(e.hi, 25n * 10n ** 17n);
  const lowest = t.dots.find((q) => q.i === 0), highest = t.dots.find((q) => q.i === 4);
  assert.ok(highest.y < lowest.y, 'a higher floor is drawn higher (smaller y)');
  const many = Array.from({ length: 500 }, (_, i) => pt(500 - i, 10 + ((i * 37) % 23)));
  const g = M.lineFor(many, 'floorTac');
  assert.equal(g.dots.length, 500);
  assert.ok(g.dots.every((q) => q.x >= 6 && q.x <= 594 && q.y >= 12 && q.y <= 128));
  assert.ok(g.dots.every((q, i) => !i || q.x >= g.dots[i - 1].x));
});

test('lineFor: floors beyond 2^53 wei and ones a unit apart are scaled in BigInt, not lost', () => {
  const big = 10n ** 30n;
  const ps = [{ t: 1, floorTac: (big).toString() }, { t: 2, floorTac: (big + 1n).toString() }, { t: 3, floorTac: (big + 2n).toString() }];
  const g = M.lineFor(ps, 'floorTac', { w: 600, h: 140 });
  assert.deepEqual(g.dots.map((q) => q.y), [128, 70, 12], 'the three levels are 1 wei apart and still told apart');
  assert.equal(g.hi - g.lo, 2n);
});

test('nearest: the closest x, ties to the first, -1 for none or a bad x', () => {
  assert.equal(M.nearest([0, 100, 200], 120), 1);
  assert.equal(M.nearest([0, 100, 200], 1000), 2);
  assert.equal(M.nearest([0, 100, 200], -50), 0);
  assert.equal(M.nearest([50, 150], 100), 0);
  assert.equal(M.nearest([], 5), -1);
  assert.equal(M.nearest([1], NaN), -1);
  assert.equal(M.nearest([7], 7), 0);
});

test('pointText and summaryText say the time, the floors in their own currency, and dash a missing floor', () => {
  const p = { t: 1_796_140_800, floorTac: W(13), floorEth: '5000000000000000', listed: 49 };
  // the chart draws one currency at a time (two units cannot share a vertical scale), so the readout says that one and not the other
  assert.equal(M.pointText(p), '2026-12-01 16:00 UTC · TAC floor 13 TAC · 49 listed');
  assert.equal(M.pointText(p, 'eth'), '2026-12-01 16:00 UTC · ETH floor 0.005 ETH · 49 listed');
  assert.equal(M.pointText({ t: 1_796_140_800, floorTac: null, floorEth: null, listed: 0 }), '2026-12-01 16:00 UTC · TAC floor – · 0 listed');
  assert.equal(M.pointText({ t: 1_796_140_800, floorTac: null, floorEth: null, listed: 0 }, 'eth'), '2026-12-01 16:00 UTC · ETH floor – · 0 listed');
  assert.equal(M.pointText(null), '');
  const ps = [pt(2, 10), pt(1, 13), pt(0, 12)];
  assert.equal(M.summaryText(ps, 7), 'Floor over the last 7 d: TAC floor 10 then 12, low 10, high 13.');
  assert.match(M.summaryText([pt(1, 10, 1), pt(0, 12, 2)], 1), /^Floor over the last 1 d: TAC floor 10 then 12, low 10, high 12; ETH floor 1 then 2, low 1, high 2\.$/);
  assert.equal(M.summaryText([pt(0, null)], 30), 'Nothing was listed in the last 30 d.');
  assert.equal(M.summaryText([], 7), '');
});

test('hoursCovered and FEW: the chart says it is filling while there are few points', () => {
  assert.equal(M.hoursCovered([pt(5, 1), pt(0, 1)]), 5);
  assert.equal(M.hoursCovered([pt(0, 1)]), 0); assert.equal(M.hoursCovered([]), 0); assert.equal(M.hoursCovered(null), 0);
  assert.equal(M.FEW, 6);
});

test('saleOf and saleText: a shop sale shows its price in its currency; nothing else does; no buyer anywhere', () => {
  assert.deepEqual(M.saleOf({ sale: { price: W(12), eth: false, via: 'shop' } }), { price: 12n * E18, eth: false });
  assert.deepEqual(M.saleOf({ sale: { price: '5000000000000000', eth: true, via: 'shop' } }), { price: 5n * 10n ** 15n, eth: true });
  for (const x of [{}, null, undefined, { sale: null }, { sale: { price: W(1), via: 'other' } }, { sale: { price: '0', via: 'shop' } }, { sale: { price: 'x', via: 'shop' } }, { sale: { price: '-4', via: 'shop' } }, { sale: { price: '1.5', via: 'shop' } }, { kind: 'transfer' }]) assert.equal(M.saleOf(x), null, JSON.stringify(x));
  assert.equal(M.saleText({ price: 12n * E18, eth: false }), 'Sold for 12 TAC');
  assert.equal(M.saleText({ price: 5n * 10n ** 15n, eth: true }), 'Sold for 0.005 ETH');
  assert.equal(M.saleText({ price: 12_345_670_000_000_000_000n, eth: false }), 'Sold for 12.34567 TAC');
  assert.ok(!/buyer|bought/i.test(readFileSync(new URL('../dapp/shop/market-core.js', import.meta.url), 'utf8').replace(/\/\/.*$/gm, '').replace(/Never show[^\n]*/g, '')), 'the module never names or reads a buyer');
});

test('nextIndex: an on-screen picture before the ones found earlier; the first when none is on screen or the queue is empty', () => {
  const q = [{ k: 'a' }, { k: 'b' }, { k: 'c' }, { k: 'd' }];
  assert.equal(M.nextIndex(q, new Set(['c', 'd'])), 2);
  assert.equal(M.nextIndex(q, new Set(['a'])), 0);
  assert.equal(M.nextIndex(q, new Set(['zz'])), 0);
  assert.equal(M.nextIndex(q, new Set()), 0);
  assert.equal(M.nextIndex([], new Set(['a'])), 0);
  assert.equal(M.nextIndex(null, new Set(['a'])), 0);
});

test('withFloors: the hours before the first listing and after the last are cut, so the line fills the chart; no floor anywhere leaves the points whole', () => {
  // the shape of a real new collection: seven empty hours, then a floor
  const ps = [pt(14, null, null, 0), pt(13, null, null, 0), pt(12, null, null, 0), pt(6, 240, null, 5), pt(5, 240, null, 5), pt(4, 240, 1.04, 6), pt(3, 240, 1.04, 6), pt(1, null, null, 0)];
  const cut = M.withFloors(ps);
  assert.deepEqual(cut.map((p) => p.t), [NOW - 6 * H, NOW - 5 * H, NOW - 4 * H, NOW - 3 * H], 'first to last point with a floor in either currency');
  const g = M.lineFor(cut, 'floorTac', { w: 600, h: 140, px: 6, py: 12 });
  assert.equal(g.dots[0].x, 6); assert.equal(g.dots[g.dots.length - 1].x, 594, 'the line runs from edge to edge');
  const ge = M.lineFor(cut, 'floorEth', { w: 600, h: 140, px: 6, py: 12 });
  assert.equal(ge.dots[0].i, 2, 'the ETH floor starts where it started');
  assert.equal(M.withFloors([pt(2, null), pt(1, null)]).length, 2, 'nothing listed: the points are left as they were');
  assert.deepEqual(M.withFloors([]), []); assert.deepEqual(M.withFloors(null), []);
});

test('lineFor: a level floor is a line in the middle with no shaded block under it; a floor that moved is shaded', () => {
  const flat = M.lineFor([pt(3, 240), pt(2, 240), pt(1, 240)], 'floorTac', { w: 600, h: 140 });
  assert.ok(flat.d.startsWith('M')); assert.equal(flat.area, '', 'nothing to shade for a level floor');
  assert.ok(flat.dots.every((q) => q.y === 70));
  const moved = M.lineFor([pt(3, 240), pt(2, 300), pt(1, 280)], 'floorTac', { w: 600, h: 140 });
  assert.ok(moved.area.startsWith('M') && moved.area.endsWith('Z'));
});

test('axisEnds: the first and last time of the points in UTC, nothing for no points; lineFor puts a level line where it is asked to', () => {
  assert.deepEqual(M.axisEnds([]), []); assert.deepEqual(M.axisEnds(null), []);
  assert.deepEqual(M.axisEnds([{ t: 1797840000 }, { t: 1797868800 + 60 }]), ['Dec 21 08:00', 'Dec 21 16:01']);
  const lo = M.lineFor([pt(2, 5), pt(1, 5)], 'floorTac', { w: 600, h: 100, flatAt: 0.4 });
  assert.ok(lo.dots.every((q) => q.y === 40), 'flatAt sets the height of a level line');
});

test('a group inside a collection (Zorgified beside Zombis): its own row, its own figures, and a table line for each', () => {
  const g = (key, name, tac, n) => ({ key, name, floor: { tac: W(tac), eth: null }, listed: n, sales24h: { count: 0, tac: '0', eth: '0' }, sales7d: { count: n, tac: W(n), eth: '0' }, salesAll: { count: n, tac: W(n), eth: '0' }, last: null });
  const d = M.cleanMarket({ ok: true, collections: [ROW({ groups: [g('zombi', 'Zombis', 4, 40), g('zorgified', 'Zorgified', 102, 9), null, { key: 7 }] }), ROW({ c: '0x' + '2'.repeat(40), key: 'zorgz', name: 'zOrgz' })] });
  assert.equal(d.collections[0].groups.length, 2, 'a bad group is dropped');
  const zo = M.rowFor(d, 'zorgified'), zi = M.rowFor(d, 'zombi');
  assert.deepEqual([zo.key, zo.name, zo.c, zo.floor.tac, zo.listed, zo.salesAll.count, zo.group, zo.part], ['zorgified', 'Zorgified', '0x' + '1'.repeat(40), W(102), 9, 9, 'zorgified', true]);
  assert.deepEqual([zi.key, zi.floor.tac, zi.salesAll.count, zi.part], ['zombi', W(4), 40, false], 'the main group keeps the collection\'s own history');
  assert.deepEqual(M.tableRows(d.collections).map((r) => [r.key, r.name, !!r.part]), [['zombi', 'Zombis', false], ['zorgified', 'Zorgified', true], ['zorgz', 'zOrgz', false]]);
  const old = M.cleanMarket({ ok: true, collections: [ROW()] });
  assert.deepEqual([M.rowFor(old, 'zorgified').key, M.rowFor(old, 'zorgified').group], ['zombi', undefined], 'an answer without groups: the collection\'s row, as before');
  assert.equal(M.totals(d.collections).listed, 98, 'the totals count each collection once, not its groups again');
});
