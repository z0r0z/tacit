// The NFT shop's rewards: the rules (dapp/shop/points-rules.js) and the day's tally made from them (worker/src/shop-points.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeShopPoints, parseDays } from '../worker/src/shop-points.js';
import { readFileSync } from 'node:fs';
import { buyPoints, listPoints, fairPrice, topPrice, asTac, BUY_PERCENT, BUY_MAX, BUY_NEW, BUY_NAME, BUY_ETH, LIST_MAX, LIST_NAME, BUY_HABIT, LIST_HABIT, LIST_DAY, LIST_PER_WALLET, HOLD_DAYS, REPEAT_DAYS } from '../dapp/shop/points-rules.js';
import { kindOf, ZOMBI, ZORGZ, MILADY, WNS, VANITY_MARKET, HYBRID_OFFSET } from '../dapp/shop/cards.js';
import { SOLD_TOPICS } from '../worker/src/shop-sales.js';
import { readTally, allocateMineDay } from '../worker-relay/src/lib/points-mine-service.js';

const DAY = 86400, T = 10n ** 18n, BUYER = '0x' + 'b'.repeat(40), SELLER = '0x' + '5'.repeat(40), OTHER = '0x' + 'd'.repeat(40);
const tac = (n) => BigInt(Math.round(n * 1000)) * 10n ** 15n, word = (a) => a.slice(2).padStart(64, '0'), num = (n) => BigInt(n).toString(16).padStart(64, '0');
const known = (n) => ({ wei: tac(n), known: true });

test('buying: 20% of the price back, counted up to one and a half times the usual price, up to 10 TAC a card', () => {
  assert.equal(buyPoints({ kind: 'zombi', price: tac(3.75), fair: known(3.75) }), 750);
  assert.equal(buyPoints({ kind: 'zombi', price: tac(1000), fair: known(4) }), 1200, 'a price made up between two wallets counts as 6 TAC');
  assert.equal(buyPoints({ kind: 'zorgified', price: tac(200), fair: known(190) }), BUY_MAX);
  assert.equal(buyPoints({ kind: 'milady', price: tac(1300), fair: null }), BUY_NEW, 'the first sales of a collection earn too');
  assert.equal(buyPoints({ kind: 'zombi', price: 0n, eth: true, fair: known(4) }), BUY_ETH);
  assert.equal(buyPoints({ kind: 'wns', price: tac(500), fair: known(400) }), BUY_NAME, 'a name earns less than registering one costs');
  for (const kind of ['vanity', 'other']) assert.equal(buyPoints({ kind, price: tac(50), fair: null }), 0);
});
test('listing: 1% of the usual price a day, up to half a TAC, the same at any price up to one and a half times it', () => {
  for (const price of [1, 3.75, 5.6]) assert.equal(listPoints({ kind: 'zombi', price: tac(price), fair: known(3.75) }), 37);
  assert.equal(listPoints({ kind: 'zorgz', price: tac(57), fair: known(38) }), 380);
  assert.equal(listPoints({ kind: 'zorgified', price: tac(200), fair: known(190) }), LIST_MAX);
  assert.equal(listPoints({ kind: 'zorgz', price: tac(57.01), fair: known(38) }), 0);
  assert.equal(listPoints({ kind: 'zombi', price: 0n, fair: known(4) }), 0, 'no TAC price');
  assert.equal(listPoints({ kind: 'wns', price: tac(25), fair: { wei: tac(25), known: false } }), LIST_NAME);
  assert.equal(listPoints({ kind: 'milady', price: tac(1300), fair: { wei: tac(1300), known: false } }), LIST_MAX, 'a collection with no sales yet goes by its cheapest listing');
});
test('Bad Habits pays more: the full 20% up to 35 TAC from its first sale, and up to 1 TAC a day listed', () => {
  assert.equal(buyPoints({ kind: 'habit', price: tac(175), fair: { wei: tac(175), known: false } }), BUY_HABIT);
  assert.equal(buyPoints({ kind: 'habit', price: tac(100), fair: null }), 20000, 'the full share with no sales yet');
  assert.equal(buyPoints({ kind: 'habit', price: tac(2000), fair: known(100) }), 30000, 'a price still counts as at most one and a half times the usual one');
  assert.equal(buyPoints({ kind: 'habit', price: 0n, eth: true, fair: known(175) }), BUY_ETH);
  assert.equal(listPoints({ kind: 'habit', price: tac(175), fair: known(175) }), LIST_HABIT);
  assert.equal(listPoints({ kind: 'habit', price: tac(66), fair: known(66) }), 660);
  assert.equal(listPoints({ kind: 'habit', price: tac(263), fair: known(175) }), 0, 'listed too high earns nothing');
});
test('the rewards page names the same figures', () => {
  assert.ok(readFileSync(new URL('../dapp/rewards/index.html', import.meta.url), 'utf8').includes(`<b>${BUY_PERCENT}%</b><small>back, up to ${asTac(BUY_MAX)} TAC</small>`));
});
test('the usual price: the middle of the last ten sales, or the cheapest listing before there are three', () => {
  assert.deepEqual(fairPrice(['1', '9', '5']), { wei: 5n, known: true });
  assert.deepEqual(fairPrice(['1', '9'], 7n), { wei: 7n, known: false });
  assert.equal(fairPrice([], null), null);
  assert.equal(topPrice({ wei: 10n }), 15n);
  assert.deepEqual([750, 37, 10_000, 500, 1125].map(asTac), ['0.75', '0.037', '10', '0.5', '1.13']);
  assert.deepEqual(parseDays('20817-20898'), [20817, 20898]);
  for (const bad of ['', undefined, '20817', '20898-20817', 'x-y']) assert.equal(parseDays(bad), null);
});

// a shop with one sale to look at (`sale`), made HOLD_DAYS before the day tallied, and the shelf given
const today = 21000, day = today - 1, soldAt = (day - HOLD_DAYS) * DAY + 100;
const row = (o = {}) => { const s = { block: 1, li: 5, ts: soldAt, c: ZOMBI, id: '9', eth: 0, price: tac(4), tx: 'a'.repeat(64), ...o }; return [s.block, s.li, s.ts, s.c, String(s.id), s.eth, String(s.price), '0', s.tx, '0']; };
const past = (c, prices, idOf = (i) => 100 + i) => prices.map((p, i) => row({ c, id: idOf(i), price: tac(p), ts: soldAt - (60 - i) * DAY, tx: 'e'.repeat(64) }));
const listing = (o = {}) => ({ collection: ZOMBI, tokenId: '20', seller: SELLER, priceTac: String(tac(4)), block: 1, expiry: String((day + 30) * DAY), ...o });
function shop({ rows = [...past(ZOMBI, [4, 4, 4]), row()], shelf = [], owner = BUYER, seller = SELLER, parent = 0, fail = null, exclude = [], days = [day - 40, day + 40], at = today * DAY + 3600 } = {}) {
  const store = new Map(), calls = [];
  const rpc = async (method, params) => {
    calls.push(method);
    if (fail) { const e = fail(method, params); if (e) throw new Error(e); }
    if (method === 'eth_blockNumber') return '0x' + (10_000_000).toString(16);
    if (method === 'eth_call') return params[0].data.startsWith('0x34461067') ? '0x' + num(160) + num(parent) + num(0).repeat(3) : '0x' + word(owner);
    const s = rows.find((r) => '0x' + r[8] === params[0]);
    return { logs: [{ logIndex: '0x4', address: s[3], topics: ['0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef', '0x' + word(seller), '0x' + word(BUYER), '0x' + num(s[4])], data: '0x' },
      { logIndex: '0x5', address: '0x' + 'e'.repeat(40), topics: [SOLD_TOPICS[1]], data: '0x' + num(0) + word(BUYER) }] };
  };
  const p = makeShopPoints({ kv: { get: async (k) => store.get(k) ?? null, put: async (k, v) => store.set(k, v) }, sales: { rows: async () => ({ rows }) }, listings: { validated: async () => ({ listings: shelf }) },
    pin: async () => rpc, kindOf, days, exclude, now: () => at * 1000, pause: 1 });
  return { p, calls, store };
}
const pts = (t, who) => t.miners.find((m) => m.miner === who)?.points ?? 0;

test('a card kept three days pays its buyer', async () => {
  assert.equal(pts(await shop().p.credits(day), BUYER), 800);
});
test('nothing for a card moved on, bought from the same wallet, sold again too soon, or traded with an excluded wallet', async () => {
  const again = [...past(ZOMBI, [4, 4, 4]), row({ ts: soldAt - (REPEAT_DAYS - 1) * DAY, tx: 'e'.repeat(64) }), row()];
  for (const [why, o] of Object.entries({ moved: { owner: OTHER }, self: { seller: BUYER }, again: { rows: again }, buyerOut: { exclude: [BUYER.toUpperCase().replace('0X', '0x')] }, sellerOut: { exclude: [SELLER] } })) assert.equal(pts(await shop(o).p.credits(day), BUYER), 0, why);
  const later = [...past(ZOMBI, [4, 4, 4]), row({ ts: soldAt - (REPEAT_DAYS + 1) * DAY, tx: 'e'.repeat(64) }), row()];
  assert.equal(pts(await shop({ rows: later }).p.credits(day), BUYER), 800, 'after 30 days the card earns again');
});
test('Zombis and Zorgified share a contract and are priced apart', async () => {
  const hybrid = (i) => HYBRID_OFFSET + BigInt(i), rows = [...past(ZOMBI, [4, 4, 4]), ...past(ZOMBI, [190, 200, 180], (i) => hybrid(i))];
  assert.equal(pts(await shop({ rows: [...rows, row({ id: hybrid(50), price: tac(40) })] }).p.credits(day), BUYER), 8000);
  assert.equal(pts(await shop({ rows: [...rows, row({ price: tac(190) })] }).p.credits(day), BUYER), 1200, 'a Zombi at a Zorgified price counts as a Zombi');
  const t = await shop({ rows, shelf: [listing({ tokenId: String(hybrid(60)), priceTac: String(tac(200)) }), listing({ seller: OTHER, priceTac: String(tac(200)) })] }).p.credits(day);
  assert.deepEqual([pts(t, SELLER), pts(t, OTHER)], [LIST_MAX, 0]);
});
test('names earn, names under a name and vanity addresses do not', async () => {
  const name = (o) => shop({ rows: [row({ c: WNS, price: tac(50) })], shelf: [listing({ collection: WNS, tokenId: '77', priceTac: String(tac(25)) })], ...o }).p.credits(day);
  const top = await name({}), sub = await name({ parent: 5 });
  assert.deepEqual([pts(top, BUYER), pts(top, SELLER)], [BUY_NAME, LIST_NAME]);
  assert.deepEqual(sub.miners, []);
  assert.deepEqual((await shop({ rows: [row({ c: VANITY_MARKET, price: tac(50) })], shelf: [listing({ collection: VANITY_MARKET })] }).p.credits(day)).miners, []);
});
test('a listing earns for a full day on sale: not one posted during it, nor one that ends in it, nor a dear one; ten cards a wallet', async () => {
  const one = async (o) => pts(await shop({ rows: past(ZOMBI, [4, 4, 4]), shelf: [listing(o)] }).p.credits(day), SELLER);
  assert.equal(await one({}), 40);
  assert.equal(await one({ block: 9_999_990 }), 0);
  assert.equal(await one({ expiry: String((day + 1) * DAY - 1) }), 0);
  assert.equal(await one({ priceTac: String(tac(6.01)) }), 0);
  const many = Array.from({ length: 14 }, (_, i) => listing({ tokenId: String(200 + i) }));
  assert.equal(pts(await shop({ rows: past(ZOMBI, [4, 4, 4]), shelf: [...many, ...many] }).p.credits(day), SELLER), LIST_PER_WALLET * 40);
});
test('all listings together take no more than their part of the day, and the buyer is paid in full beside them', async () => {
  const shelf = Array.from({ length: 60 }, (_, i) => listing({ collection: ZORGZ, tokenId: String(i), seller: '0x' + String(i).padStart(40, '7'), priceTac: String(tac(60)) }));
  const t = await shop({ rows: [...past(ZORGZ, [60, 60, 60]), ...past(ZOMBI, [4, 4, 4]), row()], shelf }).p.credits(day);
  assert.equal(t.miners.filter((m) => m.miner !== BUYER).reduce((n, m) => n + m.points, 0), LIST_DAY);
  assert.equal(pts(t, BUYER), 800);
});
test('a burned card is no reason to stop the day; a node that fails is, and the day is made when it answers', async () => {
  const burned = await shop({ fail: (m, p) => m === 'eth_call' && p[0].to === ZOMBI && 'execution reverted: TokenDoesNotExist()', shelf: [listing({ collection: MILADY, priceTac: String(tac(1300)) })] }).p.credits(day);
  assert.deepEqual([pts(burned, BUYER), pts(burned, SELLER)], [0, LIST_MAX]);
  let down = true;
  const w = shop({ fail: () => down && 'HTTP 503' });
  await assert.rejects(w.p.credits(day)); assert.equal(w.store.size, 0);
  down = false;
  assert.equal(pts(await w.p.credits(day), BUYER), 800);
});
test('a node that asks for a pause is asked again', async () => {
  let n = 0;
  assert.equal(pts(await shop({ fail: () => n++ % 3 < 2 && 'rate limit exceeded; retry in 1s' }).p.credits(day), BUYER), 800);
});
test('a tally is made once and kept; only days that are over and the rewards\' own', async () => {
  const w = shop(), a = await w.p.credits(day), n = w.calls.length;
  assert.deepEqual(await w.p.credits(day), a); assert.equal(w.calls.length, n);
  assert.equal(await w.p.credits(today), null);
  const last = shop({ days: [day - 40, day - HOLD_DAYS], shelf: [listing()] });
  const t = await last.p.credits(day);
  assert.deepEqual([pts(t, BUYER), pts(t, SELLER)], [800, 0], 'a card bought on the last day is still paid; a listing after it is not');
  assert.equal(await shop({ days: [day - 40, day - HOLD_DAYS - 1] }).p.credits(day), null);
  assert.equal(await shop({ days: [day + 1, day + 9] }).p.credits(day), null);
  assert.deepEqual((await shop({ days: [day, day + 9] }).p.credits(day)).miners, [], 'a card bought before the first day earns nothing');
});
test('what the page is told: on or off, the usual prices, and the cards that sold lately', async () => {
  assert.deepEqual(await shop({ days: [today + 1, today + 5] }).p.view(), { on: false });
  const v = await shop({ shelf: [listing({ collection: MILADY, tokenId: '3', priceTac: String(tac(1300)) })] }).p.view();
  assert.deepEqual([v.on, v.fair, v.recent], [true, { zombi: { wei: String(tac(4)), known: true }, milady: { wei: String(tac(1300)), known: false } }, [`${ZOMBI}:9`]]);
});
test('the points service takes the tally as it is: a point is a thousandth of a TAC, and a day over its pot is shared', async () => {
  const tally = readTally(await shop({ shelf: [listing()] }).p.credits(day), day), cap = 10n ** 15n;
  const pay = (dailyWei) => Object.fromEntries(allocateMineDay({ tally, dailyWei, capWeiPerPoint: cap }).map((a) => [a.address, a.wei]));
  assert.deepEqual(pay(150n * T), { [BUYER]: tac(0.8), [SELLER]: tac(0.04) });
  const small = pay(tac(0.42)); assert.equal(small[BUYER], tac(0.4)); assert.equal(small[SELLER], tac(0.02));
});
