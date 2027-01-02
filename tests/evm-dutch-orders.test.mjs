#!/usr/bin/env node
// dapp/evm-dutch-orders.js without a chain: the curve a typed price pair makes, the board's price formula, a real getListings answer decoded, which
// orders a wallet may see and take, and the best-price plan. (tests/evm-dutch-orders-fork.mjs runs the same module against the live contracts.)
//   node tests/evm-dutch-orders.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
register('./recover-loader.mjs', import.meta.url);   // the page's modules import each other by site address ('/evm-limit-orders.js?cb=…'), as the host serves them
const {
  E18, TAC_ERC20, WETH, ZERO_ADDR, curveLegs, buildPlaceCurve, buildDutchFill, buildDutchCancel, decListings, classifyDutch, priceAt, dutchRow, swapRow, unitAt,
  visibleTo, canTake, bestPlan, topOfBook, decTakeFor,
} = await import('../dapp/evm-dutch-orders.js');
const { niceSpan, horizonFor, pctFrom, durText, axisTicks, axisText, tagLayout } = await import('../dapp/trade/orders/curves.js');
const { kindOf, nameOf } = await import('../dapp/trade/orders/names.js');

let n = 0;
const t = (name, fn) => { fn(); n++; console.log('  ok   ' + name); };
const A = (i) => '0x' + i.toString(16).padStart(40, '0');

t('curveLegs: a sell falls, a bid climbs, and both round the maker\'s way', () => {
  const s = curveLegs({ side: 'sell', amount: 1000n * E18, fromE18: 10n ** 15n, toE18: 4n * 10n ** 14n });
  assert.deepEqual(s, { sell: 1000n * E18, startPrice: E18, endPrice: 4n * 10n ** 17n });
  const b = curveLegs({ side: 'buy', amount: 2n * E18, fromE18: 10n ** 15n, toE18: 2n * 10n ** 15n });
  assert.deepEqual(b, { sell: 2n * E18, startPrice: 2000n * E18, endPrice: 1000n * E18 });
  assert.throws(() => curveLegs({ side: 'sell', amount: E18, fromE18: 1n, toE18: 2n }), /falls/);
  assert.throws(() => curveLegs({ side: 'buy', amount: E18, fromE18: 2n, toE18: 1n }), /climbs/);
  assert.throws(() => curveLegs({ side: 'sell', amount: 0n, fromE18: 2n, toE18: 1n }), /amount/);
});

t('buildPlaceCurve refuses a free lot, a rising ask and an oversized one', () => {
  const base = { account: A(5), side: 'sell', sell: E18, startPrice: E18, endPrice: E18 / 2n, durationSecs: 3600, now: 1000 };
  assert.ok(buildPlaceCurve(base).data.startsWith('0xac9650d8'));
  assert.throws(() => buildPlaceCurve({ ...base, endPrice: 0n }), /give the lot away/);
  assert.throws(() => buildPlaceCurve({ ...base, endPrice: 2n * E18 }), /only fall/);
  assert.throws(() => buildPlaceCurve({ ...base, durationSecs: 0 }), /how long/);
  assert.throws(() => buildPlaceCurve({ ...base, startPrice: 1n << 96n }), /too large/);
  assert.throws(() => buildPlaceCurve({ ...base, account: 'nope' }), /wallet/);
});

t('buildPlaceCurve: a sell approves the router and sends no ETH; a bid sends the ETH and needs no approval', () => {
  const sell = buildPlaceCurve({ account: A(5), side: 'sell', sell: 7n * E18, startPrice: E18, endPrice: E18 / 2n, durationSecs: 3600, now: 1000 });
  assert.equal(sell.value, 0n); assert.deepEqual(sell.approval, { token: TAC_ERC20, spender: '0x000000000000FB114709235f1ccBFfb925F600e4', amount: 7n * E18 });
  const bid = buildPlaceCurve({ account: A(5), side: 'buy', sell: 3n * E18, startPrice: 900n * E18, endPrice: 600n * E18, durationSecs: 3600, expirySecs: 3600, now: 1000 });
  assert.equal(bid.value, 3n * E18); assert.equal(bid.approval, null); assert.equal(bid.expiry, 4600n);
});

t('priceAt is the board\'s line: the start before and at the start, the end from the end on, straight between', () => {
  const l = { startTime: 1000n, duration: 100n, startPrice: 1000n, endPrice: 400n };
  assert.equal(priceAt(l, 500), 1000n); assert.equal(priceAt(l, 1000), 1000n);
  assert.equal(priceAt(l, 1050), 700n); assert.equal(priceAt(l, 1100), 400n); assert.equal(priceAt(l, 99999), 400n);
  assert.equal(priceAt(l, 1033.9), 1000n - (600n * 33n) / 100n, 'whole seconds, rounded down, as the chain counts');
});

t('decListings reads a real getListings answer from the Dutchboard (closed slots skipped)', () => {
  const rows = decListings(readFileSync(new URL('./fixtures/dutchboard-getlistings-2026-12-14.hex', import.meta.url), 'utf8').trim());
  assert.equal(rows.length, 2);
  const [a, b] = rows;
  assert.equal(a.id, 0n); assert.equal(a.seller, '0x1c0aa8ccd568d90d61659f060d1bfb1e6f855a20'); assert.equal(a.quote, ZERO_ADDR);
  assert.equal(a.startPrice, 2n * E18); assert.equal(a.endPrice, E18); assert.equal(a.initial, 1000n * E18); assert.equal(a.duration, 86400n);
  assert.equal(b.id, 2n); assert.equal(b.remaining, 11266022170241192248n); assert.equal(b.expiry, 1790851657n); assert.equal(b.takeable, false);
  assert.equal(classifyDutch(a), null, 'these two lists are not TAC, so they are not on the TAC book');
  assert.deepEqual(decListings('0x'), []); assert.deepEqual(decListings(''), []);
});

const listing = (over) => ({ id: 1n, seller: A(9), token: TAC_ERC20, quote: ZERO_ADDR, isNFT: false, startTime: 1000n, duration: 1000n, startPrice: 2n * E18, endPrice: E18, initial: 1000n * E18, remaining: 1000n * E18, expiry: 0n, price: 0n, takeable: true, ...over });

t('classifyDutch: TAC for ETH is an ask, WETH for TAC is a bid, everything else is not shown', () => {
  assert.equal(classifyDutch(listing()), 'sell');
  assert.equal(classifyDutch(listing({ token: WETH, quote: TAC_ERC20 })), 'buy');
  assert.equal(classifyDutch(listing({ quote: WETH })), null);
  assert.equal(classifyDutch(listing({ isNFT: true })), null);
  assert.equal(classifyDutch(listing({ remaining: 0n })), null);
});

t('dutchRow: an ask\'s unit price is ETH per TAC and falls; a bid\'s is the lot over the TAC asked and climbs', () => {
  const ask = dutchRow(listing(), 'sell', 1000);                       // 2 ETH for 1000 TAC at the start
  assert.equal(ask.priceNow, 2n * 10n ** 15n); assert.equal(ask.curve.to, 10n ** 15n);
  const mid = dutchRow(listing(), 'sell', 1500);
  assert.equal(mid.priceNow, 15n * 10n ** 14n); assert.equal(mid.eth, 15n * 10n ** 17n * 1000n / 1000n); assert.equal(mid.tac, 1000n * E18);
  const bid = dutchRow(listing({ token: WETH, quote: TAC_ERC20, initial: 2n * E18, remaining: 2n * E18, startPrice: 2000n * E18, endPrice: 1000n * E18 }), 'buy', 1000);
  assert.equal(bid.priceNow, 10n ** 15n); assert.equal(bid.curve.to, 2n * 10n ** 15n);
  const bmid = dutchRow(listing({ token: WETH, quote: TAC_ERC20, initial: 2n * E18, remaining: 2n * E18, startPrice: 2000n * E18, endPrice: 1000n * E18 }), 'buy', 1500);
  assert.equal(bmid.priceNow, (2n * E18 * E18) / (1500n * E18), 'half-way the TAC asked is 1500, so the price is 2/1500, not the midpoint of the two ends');
  assert.equal(unitAt(bmid, 2000), 2n * 10n ** 15n); assert.equal(unitAt(bmid, 99999), 2n * 10n ** 15n);
  assert.equal(ask.started, true); assert.equal(dutchRow(listing(), 'sell', 900).started, false);
});

const swap = (over) => swapRow({ id: 7, maker: A(9), partial: true, expiry: 0n, nftA: false, nftB: false, counterparty: ZERO_ADDR, tA: TAC_ERC20, aA: 1000n * E18, tB: WETH, aB: E18, ...over }, 1000);

t('swapRow: a fixed order is one price; a counterparty makes it private', () => {
  const r = swap({});
  assert.equal(r.kind, 'sell'); assert.equal(r.priceNow, 10n ** 15n); assert.equal(r.curve, null); assert.equal(r.private, false);
  const p = swap({ counterparty: A(3) });
  assert.equal(p.private, true);
  assert.equal(swapRow({ id: 1, tA: A(1), tB: A(2), aA: 1n, aB: 1n, nftA: false, nftB: false }, 1), null, 'another pair is not ours');
});

t('visibleTo / canTake: a private order is for its maker and its one counterparty', () => {
  const p = swap({ counterparty: A(3) }), open = swap({});
  assert.equal(visibleTo(p, A(3)), true); assert.equal(visibleTo(p, A(9)), true); assert.equal(visibleTo(p, A(4)), false); assert.equal(visibleTo(p, null), false);
  assert.equal(canTake(p, A(3)), true); assert.equal(canTake(p, A(4)), false); assert.equal(canTake(p, A(9)), false);
  assert.equal(canTake(open, A(4)), true); assert.equal(canTake(open, A(9)), false, 'not your own');
  assert.equal(canTake(open, null), true, 'a wallet not yet connected is shown what is open to everyone');
  assert.equal(canTake({ ...open, live: false }, A(4)), false);
  assert.equal(canTake(dutchRow(listing(), 'sell', 900), A(4)), false, 'not before it starts');
});

t('bestPlan: cheapest ask first across both boards, a whole-only order whole or not at all', () => {
  const cheap = dutchRow(listing({ id: 1n, startPrice: E18, endPrice: E18 / 2n }), 'sell', 1000);           // 0.001 ETH per TAC, 1000 TAC = 1 ETH
  const mid = swap({ id: 2, aA: 500n * E18, aB: 6n * 10n ** 17n });                                          // 0.0012, 500 TAC = 0.6 ETH, partial
  const whole = swap({ id: 3, partial: false, aA: 100n * E18, aB: 11n * 10n ** 16n });                       // 0.0011, whole only
  const dear = swap({ id: 4, aA: 400n * E18, aB: 8n * 10n ** 17n });                                         // 0.002
  const rows = [dear, whole, mid, cheap];
  let p = bestPlan({ rows, side: 'buy', budget: 3n * 10n ** 17n });
  assert.equal(p.legs.length, 1); assert.equal(p.legs[0].row.key, 'd1'); assert.equal(p.got, 300n * E18); assert.equal(p.left, 0n); assert.equal(p.legs[0].whole, false);
  p = bestPlan({ rows, side: 'buy', budget: 11n * 10n ** 17n });                                             // all of the cheap one, then 0.1 ETH: too little for the whole-only 0.11, so the next partial one
  assert.deepEqual(p.legs.map((l) => l.row.key), ['d1', 's2']); assert.equal(p.legs[0].whole, true);
  assert.equal(p.legs[1].get, 83333333333333333333n);
  p = bestPlan({ rows, side: 'buy', budget: 12n * 10n ** 17n });                                             // 0.2 ETH after the cheap one: the whole-only fits
  assert.deepEqual(p.legs.map((l) => l.row.key), ['d1', 's3', 's2']); assert.equal(p.legs[1].whole, true);
  assert.equal(p.spent, 12n * 10n ** 17n);
  p = bestPlan({ rows, side: 'buy', budget: 100n * E18 });
  assert.equal(p.legs.length, 4); assert.ok(p.left > 0n, 'the rest of the budget is left over');
  assert.equal(bestPlan({ rows: [whole], side: 'buy', budget: 10n ** 16n }).legs.length, 0, 'a whole-only order bigger than the budget is not taken in part');
});

t('bestPlan on the sell side takes the dearest bid first and never your own or a stranger\'s private order', () => {
  const lo = swap({ id: 1, tA: WETH, tB: TAC_ERC20, aA: 5n * 10n ** 17n, aB: 1000n * E18 });            // a bid: 0.0005 ETH per TAC
  const hi = swap({ id: 2, tA: WETH, tB: TAC_ERC20, aA: 6n * 10n ** 17n, aB: 1000n * E18 });            // 0.0006
  const mine = swap({ id: 3, maker: A(4), tA: WETH, tB: TAC_ERC20, aA: 9n * 10n ** 17n, aB: 1000n * E18 });
  const priv = swap({ id: 4, counterparty: A(8), tA: WETH, tB: TAC_ERC20, aA: 9n * 10n ** 17n, aB: 1000n * E18 });
  const p = bestPlan({ rows: [lo, hi, mine, priv], side: 'sell', budget: 600n * E18, me: A(4) });
  assert.deepEqual(p.legs.map((l) => l.row.key), ['s2']); assert.equal(p.got, 36n * 10n ** 16n);
  assert.deepEqual(topOfBook([lo, hi, mine, priv], A(4)), { ask: null, bid: 6n * 10n ** 14n });
});

t('buildDutchFill: an ask is paid in ETH with the cost as the cap, a bid in TAC after an allowance; more than is left is refused', () => {
  const ask = dutchRow(listing(), 'sell', 1000), bid = dutchRow(listing({ token: WETH, quote: TAC_ERC20, initial: 2n * E18, remaining: 2n * E18 }), 'buy', 1000);
  const f = buildDutchFill({ row: ask, take: 10n * E18, maxCost: 2n * 10n ** 16n, to: A(4) });
  assert.equal(f.value, 2n * 10n ** 16n); assert.equal(f.approval, null); assert.ok(f.data.startsWith('0xae7a8260'));
  const g = buildDutchFill({ row: bid, take: E18, maxCost: 500n * E18, to: A(4) });
  assert.equal(g.value, 0n); assert.equal(g.approval.spender, '0x000000a213b430D14Bae6062c176289B05e04489'); assert.equal(g.approval.amount, 500n * E18);
  assert.throws(() => buildDutchFill({ row: ask, take: 2000n * E18, maxCost: 1n, to: A(4) }), /more than/);
  assert.throws(() => buildDutchFill({ row: ask, take: 0n, maxCost: 1n, to: A(4) }), /nothing/);
  assert.equal(buildDutchCancel({ id: 1n, row: ask }).unwrap, false); assert.equal(buildDutchCancel({ id: 1n, row: bid }).unwrap, true);
  assert.equal(decTakeFor('0x' + '0'.repeat(128)), null);
});

t('the curve drawing helpers', () => {
  assert.equal(niceSpan([3, -4]), 10, 'the floor of 5 plus headroom rounds up to the next step'); assert.equal(niceSpan([11]), 15); assert.equal(niceSpan([-48]), 75); assert.equal(niceSpan([]), 10); assert.equal(niceSpan([1], 2), 5);
  assert.equal(horizonFor([{ fixed: true }]), 2 * 3600, 'an hour plus headroom steps up to two'); assert.equal(horizonFor([{ fixed: false, t1: 80000 }]), 2 * 86400, 'a day less a little plus headroom steps up to two days'); assert.equal(horizonFor([{ fixed: false, t1: 3000 }]), 3600 * 2);
  for (const [s] of [['3600'], ['21600'], ['86400'], ['259200'], ['604800']]) { const h = horizonFor([{ fixed: false, t1: Number(s) }]); assert.ok(Number(s) / h >= 0.5 && Number(s) / h < 0.9, `a slide of ${s}s takes at least half of the map's width and ends inside it (${Number(s) / h})`); }
  assert.equal(horizonFor([{ fixed: false, t1: 86400 * 40 }]), 30 * 86400);
  assert.equal(Math.round(pctFrom(1.1, 1)), 10); assert.equal(pctFrom(1, 0), 0);
  assert.deepEqual(axisTicks(6 * 3600).map(axisText), ['now', '+2h', '+4h', '+6h'], 'a six-hour axis is read in round steps (its quarters, 1h 30m and 4h 30m, used to read +2h and +5h)');
  assert.deepEqual(axisTicks(3600).map(axisText), ['now', '+15m', '+30m', '+45m', '+1h']); assert.deepEqual(axisTicks(3 * 86400).map(axisText), ['now', '+1d', '+2d', '+3d']);
  for (const h of [3600, 2 * 3600, 6 * 3600, 12 * 3600, 86400, 2 * 86400, 3 * 86400, 4 * 86400, 7 * 86400, 8 * 86400, 14 * 86400, 30 * 86400]) { const t = axisTicks(h); assert.ok(t.length >= 3 && t.length <= 5 && t[0] === 0 && t.every((x, i) => x <= h && (i === 0 || x > t[i - 1])), `the axis of ${h}s has 3 to 5 ticks inside it`); assert.ok(t.every((x) => !/ /.test(axisText(x))), 'and every label is one number and one unit'); }
  // the words at the end of the lines: each at its line, moved apart where two would touch, never past the edges, the smallest left out when there is no room
  assert.deepEqual(tagLayout([{ y: 20, size: 5 }, { y: 100, size: 9 }], 10, 200), [20, 100], 'with room each one is at its own line');
  { const a = tagLayout([{ y: 100, size: 1 }, { y: 102, size: 2 }, { y: 101, size: 3 }], 10, 200), o = [...a].sort((x, y) => x - y); assert.ok(o[1] - o[0] >= 13 && o[2] - o[1] >= 13 && a[0] < a[2] && a[2] < a[1], 'three on one spot are spread, in the order of their lines'); }
  { const a = tagLayout([{ y: 198, size: 1 }, { y: 199, size: 2 }], 10, 200); assert.ok(Math.max(...a) <= 200 && Math.abs(a[0] - a[1]) >= 13, 'at the bottom edge they are pushed up, not out'); }
  { const a = tagLayout(Array.from({ length: 30 }, (_, i) => ({ y: 10 + i, size: i })), 10, 100); assert.equal(a.filter((x) => x != null).length, 7, 'with room for seven the seven largest are written'); assert.ok(a.slice(0, 23).every((x) => x === null) && a.slice(23).every((x) => x >= 10 && x <= 100)); }
  assert.deepEqual(tagLayout([], 0, 100), []);
  assert.equal(durText(45), '45s'); assert.equal(durText(3 * 3600), '3h'); assert.equal(durText(3 * 86400), '3d');
});

t('the recipient field: an address, a name with or without .wei, or nonsense', () => {
  assert.equal(kindOf(''), 'empty'); assert.equal(kindOf('  '), 'empty');
  assert.equal(kindOf('0x' + 'a'.repeat(40)), 'address'); assert.equal(kindOf('0x12'), 'bad');
  assert.equal(kindOf('zfi.wei'), 'name'); assert.equal(kindOf('zfi'), 'name'); assert.equal(kindOf('bad name!'), 'bad'); assert.equal(kindOf('a.b.eth'), 'name');
  assert.equal(nameOf('ZFI'), 'zfi.wei'); assert.equal(nameOf('zfi.wei'), 'zfi.wei');
});

console.log(`\nall ${n} checks passed`);
