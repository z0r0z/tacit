// The shop's offers through zSwap's Floorboard (dapp/shop/offers.js): the calls against what `cast` encodes, the board's list decoded (a real mainnet answer and one made with
// ids), the climb as the board computes it, and what a card's page shows of the bids.
//   node --test tests/shop-offers.test.mjs
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { FLOOR, WETH, bidData, hitNftData, cancelBidData, getBidsData, nextIdData, decodeBids, priceAt, proceedsFor, isLive, offersFor, floorBest, liveOffers, mineOpen, offerTerms, MAX_U96 } from '../dapp/shop/offers.js';

const G = Object.fromEntries(readFileSync(new URL('./fixtures/floorboard-calldata.txt', import.meta.url), 'utf8').split('\n').filter((l) => l && !l.startsWith('#')).map((l) => l.split(' ')));
const MAINNET = readFileSync(new URL('./fixtures/floorboard-getbids-mainnet.txt', import.meta.url), 'utf8').trim();
const E18 = 10n ** 18n, ZERO = '0x0000000000000000000000000000000000000000';
const Z = '0x000000000000765241E6295cd414DEaBd647A1a1', TAC = '0xA1313eb9f3A445606D9583bcAc3ebeB56a858279', ZORGZ = '0x00000000008835ceF3E0D2333695f288Ee6b63A6', B = '0x1111111111111111111111111111111111111111';
const sells = (c) => [Z, ZORGZ].some((x) => x.toLowerCase() === String(c).toLowerCase());

test('the calls are what cast encodes', () => {
  assert.equal(bidData({ token: Z, quote: TAC, want: 1n, startPrice: 8n * E18, endPrice: 12n * E18, startTime: 0n, duration: 86400n, isNFT: true, ids: [] }), G.bidFloorTac);
  assert.equal(bidData({ token: Z, quote: ZERO, want: 1n, startPrice: 4n * 10n ** 15n, endPrice: 6n * 10n ** 15n, startTime: 0n, duration: 259200n, isNFT: true, ids: [1177n] }), G.bidEthOneCard);
  assert.equal(hitNftData(7n, [1177n], 9n * E18, false), G.hitOne);
  assert.equal(hitNftData(7n, [1177n, 2n, 3n], 0n, true), G.hitThreeUnwrap);
  assert.equal(cancelBidData(7n), G.cancel);
  assert.equal(cancelBidData(7n, false), G.cancel);
  assert.equal(cancelBidData(7n, true), G.cancelUnwrap, 'an ETH bid is cancelled with cancelUnwrap, or the escrow comes back as WETH');
  assert.equal(getBidsData(0, 100), G.getBids);
  assert.equal(nextIdData(), '0x61b8ce8c');
  assert.equal(FLOOR, '0x00000080198137F790DA4C52bb902cf87c276748');
});

test('the board\'s real list on mainnet decodes: six bids made by hand, all closed now', () => {
  const rows = decodeBids(MAINNET);
  assert.equal(rows.length, 10);
  assert.equal(rows[0].id, 0n); assert.equal(rows[0].bidder, '0x1c0aa8ccd568d90d61659f060d1bfb1e6f855a20'); assert.equal(rows[0].token, ZORGZ.toLowerCase()); assert.equal(rows[0].quote, WETH.toLowerCase());
  assert.equal(rows[0].isNFT, true); assert.equal(rows[0].startTime, 1786615799); assert.equal(rows[0].duration, 86400);
  assert.equal(rows[0].startPrice, 10n ** 15n); assert.equal(rows[0].endPrice, 3330000000000000n); assert.equal(rows[0].initial, 1n); assert.deepEqual(rows[0].ids, []);
  assert.equal(rows[2].bidder, ZERO, 'a closed slot has no bidder'); assert.equal(rows[2].initial, 5n);
  assert.equal(rows[3].isNFT, false, 'a bid for a token is not a card bid');
  assert.ok(rows.every((r) => r.takeable === false));
});

test('a list with ids decodes: a named-card bid and a floor bid', () => {
  const rows = decodeBids(G.synthetic);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0].ids, [1177n, 2n]); assert.equal(rows[0].startPrice, 8n * E18); assert.equal(rows[0].endPrice, 12n * E18); assert.equal(rows[0].takeable, true); assert.equal(rows[0].quote, TAC.toLowerCase());
  assert.deepEqual(rows[1].ids, []); assert.equal(rows[1].quote, WETH.toLowerCase()); assert.equal(rows[1].initial, 2n); assert.equal(rows[1].duration, 3600);
});

test('a short, empty or broken answer decodes to nothing and never throws', () => {
  for (const x of ['0x', '', null, '0x00', '0x' + '00'.repeat(64), MAINNET.slice(0, 400)]) assert.doesNotThrow(() => decodeBids(x));
  assert.deepEqual(decodeBids('0x'), []);
  assert.deepEqual(decodeBids(null), []);
  const huge = '0x' + (32).toString(16).padStart(64, '0') + (10 ** 9).toString(16).padStart(64, '0');
  assert.deepEqual(decodeBids(huge), [], 'a count that cannot be real');
});

const bid = (o = {}) => ({ id: 1n, bidder: B, token: Z, quote: TAC, isNFT: true, startTime: 1000, duration: 86400, startPrice: 8n * E18, endPrice: 12n * E18, locked: 12n * E18, initial: 1n, remaining: 1n, ids: [], price: 8n * E18, takeable: true, ...o });

test('the climb is the board\'s: linear, rounded down, flat before the start and after the end', () => {
  const b = bid();
  assert.equal(priceAt(b, 500), 8n * E18); assert.equal(priceAt(b, 1000), 8n * E18);
  assert.equal(priceAt(b, 1000 + 43200), 10n * E18); assert.equal(priceAt(b, 1000 + 86400), 12n * E18); assert.equal(priceAt(b, 9e9), 12n * E18);
  assert.equal(priceAt(bid({ startPrice: 1n, endPrice: 2n }), 1000 + 43200), 1n, 'rounded down');
  assert.equal(proceedsFor(bid({ initial: 4n, remaining: 4n }), 1000, 1n), 2n * E18, 'a lot of four pays a quarter of the price for one card');
});

test('live: inside its window, with something still wanted, from a bidder', () => {
  const b = bid();
  assert.equal(isLive(b, 1000), true); assert.equal(isLive(b, 999), false); assert.equal(isLive(b, 1000 + 86400), false);
  assert.equal(isLive(bid({ remaining: 0n }), 2000), false); assert.equal(isLive(bid({ bidder: ZERO }), 2000), false);
});

test('a card\'s offers: bids on its id and floor bids of its collection, best first; others are not shown', () => {
  const now = 1000 + 43200;
  const list = [
    bid({ id: 1n }),                                                       // floor bid on Zombis, 10 now
    bid({ id: 2n, ids: [1177n, 5n], startPrice: 11n * E18, endPrice: 11n * E18 }),   // names 1177: 11
    bid({ id: 3n, ids: [999n] }),                                          // names another card
    bid({ id: 4n, token: ZORGZ }),                                         // another collection
    bid({ id: 5n, quote: WETH, startPrice: 4n * 10n ** 15n, endPrice: 4n * 10n ** 15n }),   // paid in ETH
    bid({ id: 6n, quote: '0x2222222222222222222222222222222222222222' }),  // some other token: not shown
    bid({ id: 7n, token: '0x3333333333333333333333333333333333333333' }),   // a collection the shop does not sell
    bid({ id: 8n, startTime: 1000, duration: 100 }),                       // over
    bid({ id: 9n, isNFT: false }),                                         // a bid for tokens
    bid({ id: 10n, quote: WETH, startPrice: 50n * E18, endPrice: 50n * E18 }),   // ETH, a bigger number of wei than any TAC offer: still listed after them
    bid({ id: 11n, initial: 10n, remaining: 10n, startPrice: 5n, endPrice: 5n }),   // pays nothing for one card (rounds to zero): not shown
  ];
  const r = offersFor(list, { collection: Z, tokenId: 1177n, now, tac: TAC, sells });
  assert.deepEqual(r.map((o) => [o.id, o.eth, o.pays]), [[2n, false, 11n * E18], [1n, false, 10n * E18], [10n, true, 50n * E18], [5n, true, 4n * 10n ** 15n]], 'TAC offers first, the best first; then ETH ones (50 ETH is not ranked above 11 TAC) and a bid that pays nothing is left out');
  assert.equal(r.find((o) => o.id === 2n).anyId, false); assert.equal(r.find((o) => o.id === 1n).anyId, true); assert.equal(r.find((o) => o.id === 1n).climbs, true);
  assert.deepEqual(offersFor(list, { collection: Z, tokenId: 31337n, now, tac: TAC, sells }).map((o) => o.id), [1n, 10n, 5n], 'a card nobody named: only the floor bids');
});

test('the best floor bid of each collection, in each currency', () => {
  const now = 1000 + 43200;
  const list = [bid({ id: 1n }), bid({ id: 2n, startPrice: 9n * E18, endPrice: 9n * E18 }), bid({ id: 3n, ids: [1n], startPrice: 100n * E18, endPrice: 100n * E18 }), bid({ id: 6n, token: '0x3333333333333333333333333333333333333333', startPrice: 500n * E18, endPrice: 500n * E18 }), bid({ id: 4n, quote: WETH, startPrice: 5n, endPrice: 5n * 10n ** 15n }), bid({ id: 5n, token: ZORGZ, startPrice: 2n * E18, endPrice: 2n * E18 })];
  const f = floorBest(list, { now, tac: TAC, sells });
  assert.equal(f[Z.toLowerCase()].tac.id, 1n, 'the better one: 10 against 9');
  assert.equal(f[Z.toLowerCase()].tac.pays, 10n * E18); assert.equal(f[Z.toLowerCase()].eth.id, 4n);
  assert.equal(f[ZORGZ.toLowerCase()].tac.pays, 2n * E18); assert.equal(f[ZORGZ.toLowerCase()].eth, null);
  assert.equal(f['0x3333333333333333333333333333333333333333'], undefined, 'a collection the shop does not sell has no floor here');
});

test('every live offer, one that names a single NFT too: the floor figures leave it out, the list of offers does not', () => {
  const now = 2000, list = [bid({ id: 1n, ids: [7n] }), bid({ id: 2n }), bid({ id: 3n, ids: [8n], duration: 10 }), bid({ id: 4n, token: '0x3333333333333333333333333333333333333333', ids: [1n] })];
  assert.deepEqual(liveOffers(list, { now, tac: TAC, sells }).map((o) => o.id).sort(), [1n, 2n], 'an ended one and a collection the shop does not sell are left out');
  assert.deepEqual(Object.values(floorBest([list[0]], { now, tac: TAC, sells })), []);
  assert.deepEqual(liveOffers(null, { now, tac: TAC, sells }), []);
});

test('what a wallet has open: its own card bids not yet closed, ended ones too, newest first', () => {
  const now = 2000, me = '0xAbCdEf0000000000000000000000000000000001';
  const list = [bid({ id: 1n, bidder: me }), bid({ id: 2n, bidder: me.toLowerCase() }), bid({ id: 3n }), bid({ id: 4n, bidder: me, duration: 10 }), bid({ id: 5n, bidder: me, isNFT: false }), bid({ id: 6n, bidder: me, remaining: 0n })];
  assert.deepEqual(mineOpen(list, me, now).map((b) => b.id), [4n, 2n, 1n]);
});

test('making an offer: the terms the board takes, checked the way the board checks them', () => {
  const ok = offerTerms({ collection: Z, tokenId: 1177, tac: TAC, startPrice: 8n * E18, endPrice: 12n * E18, seconds: 86400 });
  assert.deepEqual(ok.terms, { token: Z, quote: TAC, want: 1n, startPrice: 8n * E18, endPrice: 12n * E18, startTime: 0n, duration: 86400n, isNFT: true, ids: [1177n] });
  assert.equal(ok.escrow, 12n * E18, 'the ceiling is what is locked');
  const floor = offerTerms({ collection: Z, eth: true, tac: TAC, startPrice: 10n ** 16n, seconds: 3 * 86400 });
  assert.equal(floor.terms.quote, ZERO); assert.deepEqual(floor.terms.ids, []); assert.equal(floor.terms.endPrice, 10n ** 16n, 'no ceiling named: a flat offer');
  assert.match(offerTerms({ collection: Z, tac: TAC, startPrice: 0n, seconds: 86400 }).error, /price/i);
  assert.match(offerTerms({ collection: Z, tac: TAC, startPrice: 9n * E18, endPrice: 8n * E18, seconds: 86400 }).error, /at least/);
  assert.ok(offerTerms({ collection: Z, tac: TAC, startPrice: MAX_U96, endPrice: MAX_U96 + 10n ** 10n, seconds: 86400 }).error);
  assert.ok(offerTerms({ collection: Z, tac: TAC, startPrice: 12345n, seconds: 86400 }).error, 'a price that is not a whole number of units');
  assert.ok(offerTerms({ collection: Z, tac: TAC, startPrice: E18, endPrice: E18 + 5n, seconds: 86400 }).error, 'nor a ceiling');
  assert.ok(offerTerms({ collection: Z, tac: TAC, startPrice: E18 + 5n, endPrice: 2n * E18, seconds: 86400 }).error, 'nor a start');
  assert.ok(offerTerms({ collection: Z, tac: TAC, startPrice: E18, seconds: 60 }).error); assert.ok(offerTerms({ collection: Z, tac: TAC, startPrice: E18, seconds: 40 * 86400 }).error);
  assert.ok(offerTerms({ collection: Z, tokenId: 'x1', tac: TAC, startPrice: E18, seconds: 86400 }).error);
  // and the call built from them is the one cast makes
  assert.equal(bidData(ok.terms).slice(0, 10), '0x3d8d260b');
});
