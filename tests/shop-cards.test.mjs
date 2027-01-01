// The shop's cards (dapp/shop/cards.js): the calls the page makes to TacitShop against `cast calldata`, the shelf read from the shop's events, a listing as the
// wallet signs it, prices, names and the art a collection's tokenURI carries.
//   node --test tests/shop-cards.test.mjs
import { test } from 'node:test';
import { readFileSync, statSync, existsSync } from 'node:fs';
import assert from 'node:assert/strict';
import { CARD_TOPICS, TRANSMUTED, ZOMBI, ZORGZ, HYBRID_OFFSET, UNIT, listingWords, listingTyped, postData, buyData, buyWithTacData, fillData, cancelData, listingIdData, boxOfData, cancelBelowData,
  setApprovalForAllData, decodeListed, foldCards, listedAgain, noDearer, sortCards, filterCards, kindOf, cardName, feeOn, sellerGets, swapSaving, MILADY, AEON, FACE, HABIT, allowedData, collectionOf, KINDS, agoText, VANITY_MARKET, WIDE, vanitySvg, vanityArtUrl, leadingZeroBits, getTokenDataData, computeAddressData, staleListings, amountSafe, priceGuide, salesSummary, listingsFromApi, listingRows, DEFAULT_DAYS, LASTS, parsePrice, amountText, decodeString, parseTokenUri, scanIds, hybridIds, cardRefusal,
  untilText, expiryIn, NORMIES, WNS, GNS, sameAddress,
  CARD_TOPICS_V2, CARD_TOPICS_ALL, BOARDS, SELL_BOARD, SCAN_FROM, CARDS_SHOP, CARDS_SHOP_V2, CARDS_V2_FROM_BLOCK, CARDS_SCAN_VERSION, listingVersion, LISTING_FIELDS_V2, shopOf, boardOf, feeOnListing, royaltyOnListing,
  royaltyBpsFor, shareOn, pctText, feeBpsData, feeDueData, royaltyOnData, royaltyDueData, decodeRoyalty, zapOf, CARD_ZAP, CARD_ZAP_V2, compactCards, cardsScan, validCardsScan,
  MAX_FEE_BPS, MAX_ROYALTY_BPS, FEE_BPS } from '../dapp/shop/cards.js';

const G = Object.fromEntries(readFileSync(new URL('./fixtures/shop-cards-calldata.txt', import.meta.url), 'utf8').split('\n').filter((l) => l && !l.startsWith('#')).map((l) => l.split(' ')));
const E18 = 10n ** 18n, w32 = (n) => BigInt(n).toString(16).padStart(64, '0');
const L = { collection: '0x000000000000765241E6295cd414DEaBd647A1a1', tokenId: 1001410n, seller: '0x1111111111111111111111111111111111111111', priceTac: 50n * E18, priceEth: 2n * 10n ** 16n,
  tacCommit: '0x' + 'aa'.repeat(32), ethCommit: '0x' + 'bb'.repeat(32), payTo: '0x2222222222222222222222222222222222222222', expiry: 1800000000n, nonce: 3n };
const SIG = '0x' + 'cc'.repeat(64) + '1b';
const O = { listing: '0x' + 'dd'.repeat(32), recipient: '0x3333333333333333333333333333333333333333', eth: true, pay: 2n * 10n ** 16n, refundCommit: '0x' + 'ee'.repeat(32), refundTo: '0x4444444444444444444444444444444444444444', deadline: 1800003600n };
const TO = '0x3333333333333333333333333333333333333333';

test('the calls are what cast encodes', () => {
  assert.equal(postData(L, SIG), G.post);
  assert.equal(buyData(L, SIG, TO), G.buy);
  assert.equal(buyWithTacData(L, SIG, TO, { deadline: 1800000600, v: 28, r: '0x' + '12'.repeat(32), s: '0x' + '34'.repeat(32) }), G.buyWithTac);
  assert.equal(fillData(L, SIG, O), G.fill);
  assert.equal(cancelData(L), G.cancel);
  assert.equal(listingIdData(L), G.listingId);
  assert.equal(boxOfData(O), G.boxOf);
  assert.equal(cancelBelowData(4), G.cancelBelow);
  assert.equal(setApprovalForAllData('0x5555555555555555555555555555555555555555'), G.setApprovalForAll);
  assert.equal(buyWithTacData(L, SIG, TO).slice(10 + 64 * 12, 10 + 64 * 16), '0'.repeat(64 * 4), 'with no permit the four permit words are zero');
});

const at = (block, idx = 0) => ({ blockNumber: '0x' + block.toString(16), logIndex: '0x' + idx.toString(16) });
const topicAddr = (a) => '0x' + a.slice(2).toLowerCase().padStart(64, '0');
const listedLog = (id, l, block, idx = 0, data = null) => ({ topics: [CARD_TOPICS.listed, id, topicAddr(l.collection), '0x' + w32(l.tokenId)], data: data || '0x' + listingWords(l) + w32(352) + w32(65) + SIG.slice(2) + '00'.repeat(31), ...at(block, idx) });
const idOf = (n) => '0x' + w32(n);

test('a Listed log is read back to the listing and signature, and one that disagrees with itself is not', () => {
  const x = decodeListed(listedLog(idOf(1), L, 10, 0, G.listedData));
  assert.equal(x.id, idOf(1));
  assert.equal(x.sig, SIG);
  assert.equal(x.listing.collection, L.collection.toLowerCase());
  for (const k of ['tokenId', 'priceTac', 'priceEth', 'expiry', 'nonce']) assert.equal(x.listing[k], L[k], k);
  assert.equal(x.listing.payTo, L.payTo);
  const lying = listedLog(idOf(1), L, 10, 0, G.listedData); lying.topics[3] = '0x' + w32(7);
  assert.equal(decodeListed(lying), null, 'the indexed token id must be the listed one');
  assert.equal(decodeListed({ topics: [CARD_TOPICS.listed, idOf(1)], data: G.listedData }), null);
});

test('the shelf: posted and not sold, called back, under a raised nonce or ended; the newest listing of a card stands', () => {
  const now = 1700000000;
  const a = { ...L, tokenId: 1n }, b = { ...L, tokenId: 2n }, c = { ...L, tokenId: 3n }, d = { ...L, tokenId: 4n, nonce: 9n }, e = { ...L, tokenId: 5n, expiry: BigInt(now - 1) };
  const a2 = { ...a, priceTac: 40n * E18, nonce: 4n };
  const logs = [
    listedLog(idOf(1), a, 10), listedLog(idOf(2), b, 11), listedLog(idOf(3), c, 12), listedLog(idOf(4), d, 13), listedLog(idOf(5), e, 14), listedLog(idOf(6), a2, 20),
    { topics: [CARD_TOPICS.sold, idOf(2), topicAddr(ZOMBI), '0x' + w32(2)], data: '0x', ...at(30) },
    { topics: [CARD_TOPICS.called, idOf(3)], data: '0x', ...at(31) },
    { topics: [CARD_TOPICS.calledBelow, topicAddr(L.seller)], data: '0x' + w32(5), ...at(32) },
  ];
  // a2 has nonce 4 < 5 as well: everything of the seller's under 5 is gone, only d (nonce 9) stands
  assert.deepEqual(foldCards(logs, now).map((x) => x.id), [idOf(4)]);
  const noFloor = logs.slice(0, 8);
  assert.deepEqual(foldCards(noFloor, now).map((x) => x.id).sort(), [idOf(4), idOf(6)].sort(), 'a1 is replaced by its newer listing a2, b sold, c called back, e ended');
  assert.deepEqual(foldCards([...noFloor].reverse(), now).map((x) => x.id).sort(), [idOf(4), idOf(6)].sort(), 'in any order');
  const relisted = [{ topics: [CARD_TOPICS.called, idOf(1)], data: '0x', ...at(5) }, listedLog(idOf(1), a, 10)];
  assert.deepEqual(foldCards(relisted, now), [], 'an id called back stays gone even if its Listed is replayed later');
});

test('sorting, filtering and names', () => {
  const x = (id, collection, tokenId, priceTac, priceEth, block) => ({ id, block, listing: { ...L, collection, tokenId, priceTac, priceEth } });
  const list = [x('a', ZOMBI, 5n, 10n * E18, 0n, 1), x('b', ZOMBI, HYBRID_OFFSET + 7n, 0n, 10n ** 16n, 2), x('c', ZORGZ, 9n, 2n * E18, 0n, 3), x('d', ZORGZ, 10n, 2n * E18, 0n, 4)];
  assert.deepEqual(sortCards(list, { ethPerTac: 0.0001 }).map((y) => y.id), ['d', 'c', 'a', 'b'], 'cheapest first (0.01 ETH = 100 TAC here), newer first among equals');
  assert.deepEqual(sortCards(list).map((y) => y.id), ['d', 'c', 'a', 'b'], 'an ETH-only price with no rate goes last');
  assert.deepEqual(filterCards(list, 'zorgified').map((y) => y.id), ['b']);
  assert.deepEqual(filterCards(list, 'zombi').map((y) => y.id), ['a']);
  assert.deepEqual(filterCards(list, 'zorgz').map((y) => y.id), ['c', 'd']);
  assert.equal(kindOf(ZOMBI, HYBRID_OFFSET), 'zorgified');
  assert.equal(cardName(ZOMBI, 266n), 'Zombi #266');
  assert.equal(cardName(ZOMBI, HYBRID_OFFSET + 1410n), 'Zorgified #1410');
  assert.equal(cardName(ZORGZ, 0n), 'zOrg #0');
});

test('money: the fee is 1% rounded down to the grain, prices are whole grains', () => {
  assert.equal(feeOn(100n * E18), E18);
  assert.equal(sellerGets(100n * E18), 99n * E18);
  assert.equal(feeOn(UNIT * 99n), 0n, 'too small to take a grain of');
  assert.equal(feeOn(UNIT * 150n), UNIT, '1.5 grains is one');
  for (const p of [1n, 77n * UNIT + 5n * E18, 123456789n * UNIT]) assert.equal((p - feeOn(p)) % UNIT === 0n || p % UNIT !== 0n, true);
  assert.equal(parsePrice('50'), 50n * E18);
  assert.equal(parsePrice('0.02'), 2n * 10n ** 16n);
  assert.equal(parsePrice('0,5'), 5n * 10n ** 17n);
  assert.equal(parsePrice('.5'), 5n * 10n ** 17n);
  assert.equal(parsePrice('١٢'), 12n * E18, 'other scripts\' digits');
  assert.equal(parsePrice('0.00000001'), UNIT, 'eight decimals is the grain');
  assert.equal(parsePrice('0.000000001'), null, 'nine is finer than the shop takes');
  for (const bad of ['', '0', '-1', '1e3', 'abc', '1.2.3', '0.0']) assert.equal(parsePrice(bad), null, bad);
  assert.equal(amountText(1234567n * E18 + 5n * 10n ** 17n), '1,234,567.5');
  assert.equal(amountText(2n * 10n ** 16n), '0.02');
  assert.equal(amountText(UNIT, 8), '0.00000001');
});

test('time words', () => {
  const now = 1700000000;
  assert.equal(expiryIn(7, now), BigInt(now + 7 * 86400));
  assert.equal(untilText(now + 30, now), '1 min left');
  assert.equal(untilText(now + 5 * 3600, now), '5 h left');
  assert.equal(untilText(now + 10 * 86400, now), '10 days left');
  assert.equal(untilText(now - 1, now), 'ended');
});

test('a tokenURI: an ABI string, then a data: URL of JSON, base64 or not; only a data: image is shown', () => {
  const uri = 'data:application/json;base64,' + Buffer.from(JSON.stringify({ name: 'Project Zombi #1', image: 'data:image/svg+xml;base64,PHN2Zy8+', attributes: [{ trait_type: 'Era', value: 'Genesis' }] })).toString('base64');
  const bytes = Buffer.from(uri), abi = '0x' + w32(32) + w32(bytes.length) + bytes.toString('hex').padEnd(Math.ceil(bytes.length / 32) * 64, '0');
  assert.equal(decodeString(abi), uri);
  const m = parseTokenUri(uri);
  assert.equal(m.name, 'Project Zombi #1');
  assert.equal(m.image, 'data:image/svg+xml;base64,PHN2Zy8+');
  assert.equal(m.attributes[0].value, 'Genesis');
  assert.equal(m.description, null, 'no description given, none shown');
  assert.equal(parseTokenUri('data:application/json,' + encodeURIComponent(JSON.stringify({ description: 'x'.repeat(5000) }))).description.length, 1000, 'a description is cut at a thousand characters');
  assert.equal(parseTokenUri('data:application/json,' + encodeURIComponent(JSON.stringify({ name: 'x', image: 'https://evil.example/x.png' }))).image, null, 'a fetched image is not shown');
  assert.equal(parseTokenUri('https://example.com/1.json'), null);
  assert.equal(parseTokenUri('data:application/json;base64,!!!'), null);
});

test('a holder scan asks for every Zombi, every zOrg and the Zorgified ids the transmutations made', () => {
  const t = (zorg) => ({ topics: [TRANSMUTED, topicAddr(L.seller), '0x' + w32(1), '0x' + w32(zorg)] });
  const hy = hybridIds([t(1410), t(2907), t(1410), { topics: ['0x00'] }]);
  assert.deepEqual(hy, [HYBRID_OFFSET + 1410n, HYBRID_OFFSET + 2907n]);
  const z = scanIds(ZOMBI, hy);
  assert.equal(z.length, 10002); assert.equal(z[0], HYBRID_OFFSET + 1410n, 'the few Zorgified ids first'); assert.equal(z[1], HYBRID_OFFSET + 2907n); assert.equal(z[2], 1n); assert.equal(z[10001], 10000n);
  const g = scanIds(ZORGZ, hy);
  assert.equal(g.length, 10000); assert.equal(g[0], 0n); assert.equal(g[9999], 9999n);
  assert.deepEqual(scanIds('0x0000000000000000000000000000000000000001'), []);
});

test('the typed listing the wallet signs: the shop\'s domain, every field, numbers as decimal strings', () => {
  const t = listingTyped(L, '0x00000000000000000000000000000000000000aA', 1);
  assert.deepEqual(t.domain, { name: 'TacitShop', version: '1', chainId: 1, verifyingContract: '0x00000000000000000000000000000000000000aa' });
  assert.equal(t.primaryType, 'Listing');
  assert.deepEqual(t.types.Listing.map((f) => `${f.type} ${f.name}`), ['address collection', 'uint256 tokenId', 'address seller', 'uint256 priceTac', 'uint256 priceEth', 'bytes32 tacCommit', 'bytes32 ethCommit', 'address payTo', 'uint64 expiry', 'uint256 nonce']);
  assert.equal(t.message.priceTac, '50000000000000000000');
  assert.equal(t.message.tacCommit, '0x' + 'aa'.repeat(32));
  assert.equal(t.message.collection, L.collection.toLowerCase());
});

test('the shop\'s refusals in words', () => {
  assert.match(cardRefusal('0x9f9fb434'), /sold or called back/);
  assert.match(cardRefusal('0x1d99ddbf0000'), /not for sale/);
  assert.equal(cardRefusal('0x12345678'), null);
});

import { pinFee, pickNote, privateOrder, boardEntry, ZERO32, ORDER_TTL } from '../dapp/shop/cards.js';
test('a private buy: the relay fee pinned so the box gets exactly the price, the note that pays, the order and the board entry', () => {
  // 0.3% with a floor of 20,000 units: the fee is quoted on what the unwrap spends (price + fee)
  const quote = (u) => { const f = (BigInt(u) * 30n) / 10000n; return f > 20000n ? f : 20000n; };
  const units = 2000000n;                       // 0.02 ETH
  const fee = pinFee(units, quote);
  assert.equal(fee, 20000n, 'under the floor the floor is the fee');
  const big = 100000000n, fb = pinFee(big, quote);
  assert.ok(fb >= quote(big + fb) && fb - 1n < quote(big + fb - 1n), 'the smallest fee that covers its own quote');
  assert.throws(() => pinFee(1n, (u) => BigInt(u) * 2n), /did not settle/);
  const notes = [{ value: '5000000' }, { value: '2020000' }, { value: '1000' }];
  assert.equal(pickNote(notes, units + fee).value, '2020000', 'the smallest note that covers price and fee');
  assert.equal(pickNote(notes, 6000000n), null);
  const o = privateOrder({ id: '0x' + 'dd'.repeat(32), recipient: '0xAbC0000000000000000000000000000000000001', price: 2n * 10n ** 16n, now: 1700000000 });
  assert.deepEqual(o, { listing: '0x' + 'dd'.repeat(32), recipient: '0xabc0000000000000000000000000000000000001', eth: true, pay: 2n * 10n ** 16n, refundCommit: ZERO32, refundTo: '0xabc0000000000000000000000000000000000001', deadline: BigInt(1700000000 + ORDER_TTL) });
  const e = boardEntry(L, SIG, o);
  assert.equal(e.listing.priceEth, '20000000000000000'); assert.equal(e.order.deadline, String(1700000000 + ORDER_TTL)); assert.equal(e.order.eth, true); assert.equal(e.sig, SIG);
});

import { boxAddress, orderKeyOf, probeOrder, recipientProblem, pickPrivateNote, coarseDeadline, BOX_INIT_HASH } from '../dapp/shop/cards.js';
import { keccak_256 } from '@noble/hashes/sha3';
test('private buy: the box worked out here, the recipient rules, the note that pays, the coarse deadline', () => {
  // orderKey against the worker's (itself checked against cast keccak) and the box as CREATE2 of the shop
  assert.equal(orderKeyOf(O, keccak_256), '0xd660619d0d547bfe52889f0c49d94bfa0195b9c8db72f4c8154dc5d8c3decc12');
  const box = boxAddress('0x0000000000013C24454E1172517f8aEa9856711f', O, keccak_256);
  assert.match(box, /^0x[0-9a-f]{40}$/);
  assert.notEqual(box, boxAddress('0x0000000000013C24454E1172517f8aEa9856711f', { ...O, recipient: '0x' + '9'.repeat(40) }, keccak_256), 'another recipient, another box');
  assert.match(BOX_INIT_HASH, /^0x[0-9a-f]{64}$/);
  const p = probeOrder(); assert.match(p.recipient, /^0x[0-9a-f]{40}$/); assert.match(p.listing, /^0x[0-9a-f]{64}$/);
  const shop = '0x0000000000013C24454E1172517f8aEa9856711f', me = '0x' + 'a'.repeat(40), keyW = '0x' + 'b'.repeat(40), fresh = '0x' + 'c'.repeat(40);
  assert.match(recipientProblem('', { shop }), /Name the address/);
  assert.match(recipientProblem(me.toUpperCase().replace('0X', '0x'), { shop, connected: [me] }), /wallet connected here/);
  assert.match(recipientProblem(keyW, { shop, keyAddress: keyW }), /Tacit key was opened/);
  assert.match(recipientProblem(fresh, { shop, used: [fresh] }), /already received an NFT/);
  assert.match(recipientProblem(shop, { shop }), /cannot go to the shop/);
  assert.equal(recipientProblem(fresh, { shop, connected: [me], keyAddress: keyW, used: [] }), null);
  const notes = [{ value: '3020000', leafIndex: 50 }, { value: '9000000', leafIndex: 10 }, { value: '5000000', leafIndex: 5 }, { value: '3020000', leafIndex: 1 }];
  assert.equal(pickPrivateNote(notes, 3020000n).leafIndex, 5, 'the oldest that covers it, never one worth exactly the spend');
  assert.equal(pickPrivateNote([{ value: '3020000', leafIndex: 1 }], 3020000n), null);
  assert.equal(coarseDeadline(1700000001, 7200) % 600n, 0n);
  assert.ok(coarseDeadline(1700000001, 7200) >= 1700000001n + 7200n);
});

import { zapBuyData } from '../dapp/shop/cards.js';
test('CardZap buyWithEth calldata is what cast encodes, and "1,000" is not read as one', () => {
  assert.equal(zapBuyData('0x1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef12345678', L, SIG, TO), G.zapBuy);
  assert.equal(parsePrice('1,000'), null, 'a thousand or one: refused, not guessed');
  assert.equal(parsePrice('1,000.5'), 10005n * 10n ** 17n, 'grouping with a decimal point');
  assert.equal(parsePrice('1,000,000'), 10n ** 24n, 'grouping in threes, twice');
  assert.equal(parsePrice('0,5'), 5n * 10n ** 17n, 'a decimal comma');
  assert.equal(parsePrice('12,34'), 1234n * 10n ** 16n, 'a decimal comma with two places');
});

test('a card priced in both: the swap path is suggested only when it saves 3% or more against the ETH price', () => {
  const E = 10n ** 18n;
  assert.equal(swapSaving(E / 50n, E / 100n), 50, 'half the price');
  assert.equal(swapSaving(E / 50n, (E / 50n) * 97n / 100n), 3, 'exactly 3% less counts');
  assert.equal(swapSaving(E / 50n, (E / 50n) * 98n / 100n), null, '2% less is not worth saying');
  assert.equal(swapSaving(E / 50n, E / 40n), null, 'dearer by swap: the ETH price stands');
  assert.equal(swapSaving(E / 50n, E / 50n), null);
  assert.equal(swapSaving(0n, E), null); assert.equal(swapSaving(E, 0n), null);
});

test('Milady Maker is a collection like the others: its kind, name, ids and the shop\'s allow check', () => {
  assert.equal(kindOf(MILADY, 0), 'milady'); assert.equal(kindOf(MILADY.toLowerCase(), 9999), 'milady');
  assert.equal(cardName(MILADY, 0), 'Milady #0'); assert.equal(cardName(MILADY, 4321), 'Milady #4321');
  assert.equal(collectionOf(MILADY)?.name, 'Milady Maker');
  assert.deepEqual(scanIds(MILADY).slice(0, 2), [0n, 1n]); assert.equal(scanIds(MILADY).length, 10000);
  assert.ok(KINDS.some(([k]) => k === 'milady'));
  assert.equal(allowedData(MILADY), '0xd63a8e11' + '0'.repeat(24) + MILADY.slice(2).toLowerCase());
  assert.equal(kindOf('0x' + '9'.repeat(40), 1), 'other');
});

test('Project AEON is a collection like the others: its kind, name, ids and the shop\'s allow check', () => {
  assert.equal(kindOf(AEON, 1), 'aeon'); assert.equal(kindOf(AEON.toLowerCase(), 3333), 'aeon');
  assert.equal(cardName(AEON, 1), 'AEON #1'); assert.equal(cardName(AEON, 3333), 'AEON #3333');
  assert.equal(collectionOf(AEON)?.name, 'Project AEON');
  assert.deepEqual(scanIds(AEON).slice(0, 2), [1n, 2n]); assert.equal(scanIds(AEON).length, 3333);
  assert.ok(KINDS.some(([k]) => k === 'aeon'));
  assert.equal(allowedData(AEON), '0xd63a8e11' + '0'.repeat(24) + AEON.slice(2).toLowerCase());
});

test('how long ago a sale was, in a short phrase', () => {
  const now = 1_800_000_000;
  assert.equal(agoText(now - 30, now), 'just now'); assert.equal(agoText(now - 600, now), '10 min ago'); assert.equal(agoText(now - 3 * 3600, now), '3 h ago');
  assert.equal(agoText(now - 2 * 86400, now), '2 days ago'); assert.equal(agoText(now - 86400, now), '1 day ago'); assert.match(agoText(now - 30 * 86400, now), /^[A-Z][a-z]{2} \d{1,2}$/);
  assert.equal(agoText(0, now), ''); assert.equal(agoText(now + 500, now), 'just now', 'a clock a little ahead is not a negative time');
});

test('staleListings: only the wallet\'s own listings for cards it no longer holds; nothing until the cards are known', () => {
  const me = '0x' + '1'.repeat(40), you = '0x' + '2'.repeat(40), c = MILADY.address ?? MILADY;
  const L = (seller, id) => ({ id: '0x' + String(id).padStart(64, '0'), listing: { seller, collection: typeof c === 'string' ? c : MILADY, tokenId: BigInt(id) } });
  const live = [L(me, 1), L(me, 2), L(you, 3)];
  assert.deepEqual(staleListings(live, me, null), []);
  assert.deepEqual(staleListings(live, null, []), []);
  assert.deepEqual(staleListings(live, me, [{ collection: live[0].listing.collection, tokenId: 1 }]).map((y) => y.listing.tokenId), [2n]);
  assert.deepEqual(staleListings(live, me.toUpperCase().replace('0X', '0x'), []).map((y) => y.listing.tokenId), [1n, 2n]);
});
test('listings start short: a three day default, and no life over thirty days', () => {
  assert.equal(DEFAULT_DAYS, 3); assert.ok(LASTS.some(([d]) => d === DEFAULT_DAYS)); assert.ok(Math.max(...LASTS.map(([d]) => d)) <= 30);
});

test('FACE Contributors is a collection like the others: its kind, name, ids and the shop\'s allow check', () => {
  assert.equal(FACE, '0x000000EfFDC3c95de4385781007BB89467182050');
  assert.equal(kindOf(FACE, 1), 'face'); assert.equal(kindOf(FACE.toLowerCase(), 93), 'face');
  assert.equal(cardName(FACE, 1), 'FACE #1'); assert.equal(cardName(FACE, 93), 'FACE #93');
  assert.equal(collectionOf(FACE)?.name, 'FACE Contributors');
  assert.deepEqual(scanIds(FACE).slice(0, 2), [1n, 2n]); assert.equal(scanIds(FACE).length, 1000);
  assert.ok(KINDS.some(([k]) => k === 'face'));
  assert.equal(allowedData(FACE), '0xd63a8e11' + '0'.repeat(24) + FACE.slice(2).toLowerCase());
  assert.equal(kindOf('0x' + '9'.repeat(40), 1), 'other', 'any other collection is still not one of ours');
});

test('the vanity market: its tokens are cards, named and drawn from the address, with calldata cast agrees with', () => {
  assert.equal(collectionOf(VANITY_MARKET).key, 'vanity'); assert.equal(WIDE[0].key, 'vanity', 'the vanity market stays first');
  assert.equal(kindOf(VANITY_MARKET, 309421054820797419522793658475n), 'vanity');
  assert.equal(cardName(VANITY_MARKET, 5n), 'Vanity address');
  assert.ok(KINDS.some(([k]) => k === 'vanity'));
  assert.equal(getTokenDataData(309421054820797419522793658475n), '0xb09afec10000000000000000000000000000000000000003e7cb19007926ac53b023d86b');
  assert.equal(computeAddressData(309421054820797419522793658475n, 7), '0xe7139a090000000000000000000000000000000000000003e7cb19007926ac53b023d86b0000000000000000000000000000000000000000000000000000000000000007');
  assert.equal(leadingZeroBits('0x000000000000b361194cfe6312EE3210d53C15AA'), 48);
  assert.equal(leadingZeroBits('0x0000000000013C24454E1172517f8aEa9856711f'), 47);
  assert.equal(leadingZeroBits('0xf000000000000000000000000000000000000000'), 0);
  assert.equal(leadingZeroBits('0x0000000000000000000000000000000000000000'), 160);
  assert.equal(leadingZeroBits('nonsense'), 0);
  const svg = vanitySvg('0x000000000000b361194cfe6312EE3210d53C15AA');
  assert.match(svg, /^<svg /); assert.match(svg, /12 zeros · 48 bits/); assert.match(svg, /<tspan fill="#ffc533">0000000000<\/tspan>/); assert.match(svg, /<tspan fill="#ffc533">00<\/tspan><tspan fill="#f1eadb">b361194c<\/tspan>/, 'the zeros that end inside a row');
  for (const bad of ['', 'nope', '0x12', '0x' + 'g'.repeat(40), '<script>']) assert.equal(vanitySvg(bad), '', bad);
  assert.ok(!/<script|onload|href=/i.test(svg), 'nothing but drawing');
});

test('the vanity picture is an image address a browser can read: UTF-8, no base64 (the middle dot would break it)', () => {
  const a = '0x000000000000b361194cfe6312EE3210d53C15AA', url = vanityArtUrl(a);
  assert.match(url, /^data:image\/svg\+xml;charset=utf-8,%3Csvg/);
  assert.equal(decodeURIComponent(url.slice(url.indexOf(',') + 1)), vanitySvg(a));
  assert.ok(!/base64/.test(url)); assert.equal(vanityArtUrl('nope'), '');
});

test('the API shelf becomes the page\'s listings and back, and a row that is not whole is left out', () => {
  const x = { id: idOf(1), listing: { ...L, tokenId: 7n, expiry: 1900000000n }, sig: SIG, block: 5 };
  const rows = listingRows([x]);
  assert.deepEqual(Object.keys(rows[0]).sort(), ['block', 'collection', 'ethCommit', 'expiry', 'id', 'nonce', 'payTo', 'priceEth', 'priceTac', 'seller', 'sig', 'tacCommit', 'tokenId']);
  assert.equal(rows[0].tokenId, '7'); assert.equal(typeof rows[0].priceTac, 'string');
  const back = listingsFromApi(JSON.parse(JSON.stringify(rows)));
  assert.equal(back.length, 1); assert.equal(back[0].id, x.id); assert.equal(back[0].sig, SIG);
  for (const k of ['tokenId', 'priceTac', 'priceEth', 'expiry', 'nonce']) assert.equal(back[0].listing[k], x.listing[k], k);
  for (const k of ['collection', 'seller', 'payTo', 'tacCommit', 'ethCommit']) assert.equal(back[0].listing[k].toLowerCase(), x.listing[k].toLowerCase(), k);
  const bad = (m) => listingsFromApi([{ ...rows[0], ...m }]).length;
  assert.equal(bad({}), 1);
  assert.equal(bad({ id: '0x12' }), 0); assert.equal(bad({ collection: '0x' + '77'.repeat(20) }), 0, 'not a collection the shop shows');
  assert.equal(bad({ tokenId: '1.5' }), 0); assert.equal(bad({ priceTac: '-1' }), 0); assert.equal(bad({ sig: '0x1234' }), 0); assert.equal(bad({ seller: 'nope' }), 0);
  assert.deepEqual(listingsFromApi(null), []); assert.deepEqual(listingsFromApi([null, 5]), []);
});

test('price guidance: the floor and the last sale of the same kind of card, in the currency asked, with one-tap prices', () => {
  const Z = ZOMBI, hyb = BigInt(HYBRID_OFFSET) + 5n;
  const mk = (id, tac, eth, coll = Z, sid = 1) => ({ id: idOf(sid), listing: { ...L, collection: coll, tokenId: BigInt(id), priceTac: BigInt(tac), priceEth: BigInt(eth) } });
  const list = [mk(1, 12n * E18, 0, Z, 1), mk(2, 10n * E18, 0, Z, 2), mk(3, 0, 5n * 10n ** 16n, Z, 3), mk(Number(hyb), 90n * E18, 0, Z, 4), mk(7, 3n * E18, 0, ZORGZ, 5)];
  const sales = [{ c: Z, id: '9', eth: false, price: String(11n * E18), at: 100 }, { c: Z, id: '8', eth: false, price: String(9n * E18), at: 300 }, { c: Z, id: '8', eth: true, price: String(4n * 10n ** 16n), at: 400 }, { c: ZORGZ, id: '1', eth: false, price: String(2n * E18), at: 500 }];
  const g = priceGuide({ list, sales, collection: Z, tokenId: 5n });
  assert.equal(g.kind, 'zombi'); assert.equal(g.floor, 10n * E18, 'the Zorgified 90 and the zOrg 3 are other kinds'); assert.equal(g.last.price, 9n * E18); assert.equal(g.last.at, 300);
  assert.deepEqual(g.fills.map(([t, v]) => [t, v]), [['Match the cheapest', 10n * E18], ['5% under', 95n * E18 / 10n], ['Last sale', 9n * E18]]);
  assert.ok(g.fills.every(([, v]) => v % UNIT === 0n), 'every one-tap price is a whole number of units');
  assert.equal(priceGuide({ list, sales, collection: Z, tokenId: 5n, own: idOf(2) }).floor, 12n * E18, 'this card\'s own listing is not the floor');
  const e = priceGuide({ list, sales, collection: Z, tokenId: 5n, eth: true });
  assert.equal(e.floor, 5n * 10n ** 16n); assert.equal(e.last.price, 4n * 10n ** 16n);
  assert.equal(priceGuide({ list: [], sales: [], collection: Z, tokenId: 5n }), null);
  assert.equal(priceGuide({ list, sales, collection: VANITY_MARKET, tokenId: 5n }), null, 'a vanity address is priced by its zeros');
  const tiny = priceGuide({ list: [mk(1, UNIT, 0)], sales: [], collection: Z, tokenId: 5n });
  assert.deepEqual(tiny.fills.map(([t]) => t), ['Match the cheapest'], '5% under a one-unit floor would be zero: not offered');
  const v = mk(1, 5n * E18, 0, VANITY_MARKET);
  assert.equal(priceGuide({ list: [v], sales: [{ c: VANITY_MARKET, id: '1', eth: false, price: String(5n * E18), at: 1 }], collection: VANITY_MARKET, tokenId: 1n }), null, 'even with vanity listings and sales on the page');
  const onlySale = priceGuide({ list: [], sales, collection: ZORGZ, tokenId: 4n });
  assert.equal(onlySale.floor, null); assert.deepEqual(onlySale.fills.map(([t]) => t), ['Last sale']);
  const same = priceGuide({ list: [mk(1, 10n * E18, 0)], sales: [{ c: Z, id: '9', eth: false, price: String(10n * E18), at: 1 }], collection: Z, tokenId: 5n });
  assert.deepEqual(same.fills.map(([t]) => t), ['Match the cheapest', '5% under'], 'the last sale is not offered when it equals the floor');
});

test('the sales as a price guide: median, range, count and sum for each currency, of one kind or all', () => {
  const Z = ZOMBI, rows = [
    { c: Z, id: '1', eth: false, price: String(10n * E18), at: 500 }, { c: Z, id: '2', eth: false, price: String(12n * E18), at: 400 }, { c: Z, id: '3', eth: false, price: String(9n * E18), at: 300 },
    { c: Z, id: '4', eth: true, price: String(2n * 10n ** 16n), at: 450 }, { c: ZORGZ, id: '5', eth: false, price: String(3n * E18), at: 600 }];
  const all = salesSummary(rows);
  assert.equal(all.n, 5); assert.equal(all.last.id, '5');
  assert.equal(all.tac.n, 4); assert.equal(all.tac.min, 3n * E18); assert.equal(all.tac.max, 12n * E18); assert.equal(all.tac.volume, 34n * E18); assert.equal(all.tac.median, 19n * E18 / 2n, 'even count: the middle two averaged');
  assert.equal(all.eth.n, 1); assert.equal(all.eth.median, 2n * 10n ** 16n);
  const z = salesSummary(rows, 'zombi');
  assert.equal(z.n, 4); assert.equal(z.tac.n, 3); assert.equal(z.tac.median, 10n * E18, 'odd count: the middle one'); assert.equal(z.last.id, '1'); assert.equal(z.tac.min, 9n * E18);
  assert.equal(salesSummary(rows, 'milady'), null);
  assert.equal(salesSummary([]), null); assert.equal(salesSummary(null), null);
  assert.equal(salesSummary([{ c: Z, id: '1', eth: false, price: '0', at: 1 }, { c: Z, id: '2', eth: false, price: 'x', at: 1 }, null]), null, 'a zero or bad price is not a sale');
  assert.equal(salesSummary([{ c: Z, id: '1', eth: true, price: '5', at: 1 }]).tac, null, 'no TAC sale: no TAC figures');
});

test('cards-app.js: nothing indented is declared before the component starts (a function pasted above it cannot see the page state)', () => {
  const src = readFileSync(new URL('../dapp/shop/cards-app.js', import.meta.url), 'utf8').split('\n');
  const at = src.findIndex((l) => l.startsWith('export function mountCards'));
  assert.ok(at > 0, 'the component is there');
  const stray = src.slice(0, at).filter((l) => /^\s+(async\s+)?(function|const|let)\s/.test(l));
  assert.deepEqual(stray, [], 'only imports, comments and top-level declarations above mountCards');
  assert.ok(src.slice(at).some((l) => l.startsWith('  function salesStats')) && src.slice(at).some((l) => l.startsWith('  function justSoldHtml')), 'the sales summary and the just-sold line live inside it');
});

test('the NFTs tab does not pay for the Addresses tab or the swap code: they load on demand', () => {
  const app = readFileSync(new URL('../dapp/shop/app.js', import.meta.url), 'utf8'), html = readFileSync(new URL('../dapp/shop/index.html', import.meta.url), 'utf8'), cards = readFileSync(new URL('../dapp/shop/cards-app.js', import.meta.url), 'utf8');
  assert.ok(!/^import .*evm-trade-venues/m.test(app) && !/from '\/evm-trade-venues/.test(app), 'the swap code is not a static import');
  assert.match(app, /import\('\/evm-trade-venues\.js\?cb=[0-9a-f]{8}'\)/, 'it is imported when first asked for');
  assert.match(html, /<template id="warm">[\s\S]*\/evm-trade-venues\.js[\s\S]*\/zrouter-guard\.js[\s\S]*<\/template>/, 'its links are in the lazy template, not the head');
  assert.ok(!/<link rel="modulepreload" href="\/evm-trade-venues/.test(html.split('<template id="warm">')[0]), 'and not preloaded at startup');
  assert.ok(!/^readShelf\(\);$/m.test(app), 'the Addresses shelf is not read on load');
  assert.match(app, /addEventListener\('shop-tab'/); assert.match(cards, /dispatchEvent\(new CustomEvent\('shop-tab'/);
  assert.match(app, /setInterval\(\(\) => \{ if \(vanityOn && vanityTab === 'addresses'[^\n]*readShelf\(\)/, 'the 60 s refresh runs only while that tab is showing');
});

test('a tiny amount shows its digits and is never "0"', () => {
  assert.equal(amountSafe(10n ** 13n, 4), '0.00001', '0.00001 ETH at four decimals would read 0');
  assert.equal(amountSafe(12340000000000n, 4), '0.00001234');
  assert.equal(amountSafe(5n * 10n ** 9n, 4), '<0.00000001', 'below the smallest unit it says so');
  assert.equal(amountSafe(10n * E18, 4), '10'); assert.equal(amountSafe(8660000000000000000n, 2), '8.66');
  assert.equal(amountSafe(0n, 4), '0', 'nothing is nothing');
  assert.equal(amountSafe(10n ** 15n, 4), '0.001');
});

test('Normies, Wei Name Service and Gwei Name Service are shop collections that are not scanned by id: kind, name, the shop\'s allow check, and a static chip picture each', () => {
  assert.equal(NORMIES, '0x9eb6e2025b64f340691e424b7fe7022ffde12438');
  assert.equal(WNS, '0x0000000000696760e15f265e828db644a0c242eb');
  assert.equal(GNS, '0x9d51d507bc7264d4fe8ad1cf7fe191933a0a81d6');
  for (const [a, kind] of [[NORMIES, 'normies'], [WNS, 'wns'], [GNS, 'gns']]) {
    assert.equal(kindOf(a, 1), kind); assert.equal(kindOf(a.toUpperCase().replace('0X', '0x'), 5n), kind, 'any letter case');
    assert.ok(KINDS.some(([k]) => k === kind), `${kind} has a chip`);
    assert.equal(collectionOf(a)?.key, kind); assert.ok(WIDE.some((c) => c.key === kind && sameAddress(c.address, a)));
    assert.equal(allowedData(a), '0xd63a8e11' + '0'.repeat(24) + a.slice(2), 'the allow check the page asks the shop');
    assert.ok(!existsSync(new URL(`../dapp/shop/chips/${kind}.webp`, import.meta.url)), `${kind}: its chip is drawn in the page, not fetched as a picture`);
  }
  assert.equal(cardName(NORMIES, 6829), 'Normie #6829');
  assert.equal(new Set(WIDE.map((c) => c.address.toLowerCase())).size, WIDE.length, 'no collection twice');
  assert.equal(kindOf('0x' + '9'.repeat(40), 1), 'other', 'any other collection is still not one of ours');
});


// ── the royalty shop (TacitShopV2), open beside the first one ──
const L2 = { ...L, feeBps: 50n, royaltyBps: 500n };
const listedLog2 = (id, l, block, idx = 0, shop = CARDS_SHOP_V2) => ({ address: shop, topics: [CARD_TOPICS_V2.listed, id, topicAddr(l.collection), '0x' + w32(l.tokenId)],
  data: '0x' + listingWords(l) + w32((LISTING_FIELDS_V2.length + 1) * 32) + w32(65) + SIG.slice(2) + '00'.repeat(31), ...at(block, idx) });

test('a royalty listing is encoded for the royalty shop: cast calldata, its own selectors, and the first shop untouched', () => {
  assert.equal(listingVersion(L), '1');
  assert.equal(listingVersion(L2), '2');
  assert.equal(postData(L2, SIG), G.post2);
  assert.equal(buyData(L2, SIG, TO), G.buy2);
  assert.equal(buyWithTacData(L2, SIG, TO, { deadline: 1800000600, v: 28, r: '0x' + '12'.repeat(32), s: '0x' + '34'.repeat(32) }), G.buyWithTac2);
  assert.equal(fillData(L2, SIG, O), G.fill2);
  assert.equal(cancelData(L2), G.cancel2);
  assert.equal(listingIdData(L2), G.listingId2);
  // the two shops never share a call: a listing of one cannot be sent to the other by mistake
  for (const k of ['post', 'buy', 'buyWithTac', 'fill', 'cancel', 'listingId']) assert.notEqual(G[k].slice(0, 10), G[`${k}2`].slice(0, 10), k);
  assert.equal(postData(L, SIG), G.post, 'the first shop encodes exactly as before');
  // the signature's own offset moved by the two rates' words, and the words themselves are the last two
  assert.equal(listingWords(L2).length / 64, 12);
  assert.equal(listingWords(L2).slice(64 * 10, 64 * 12), w32(50) + w32(500));
  assert.equal(feeBpsData(), G.feeBps2);
  assert.equal(royaltyOnData(NORMIES, 7, E18), G.royaltyOn2);
  assert.equal(royaltyDueData(E18, 500), G.royaltyDue2);
  assert.equal(feeDueData(E18, 50), G.feeDue2);
});

test('a royalty listing is signed for the royalty shop, and the two domains keep the shops apart', () => {
  const t1 = listingTyped(L), t2 = listingTyped(L2);
  assert.equal(t1.domain.version, '1');
  assert.equal(t2.domain.version, '2');
  assert.equal(t1.domain.verifyingContract, CARDS_SHOP);
  assert.equal(t2.domain.verifyingContract, CARDS_SHOP_V2);
  assert.equal(t2.types.Listing.length, 12);
  assert.deepEqual(t2.types.Listing.slice(-2), [{ name: 'feeBps', type: 'uint16' }, { name: 'royaltyBps', type: 'uint16' }]);
  assert.equal(t2.message.royaltyBps, '500');
  assert.equal(t1.types.Listing.length, 10, 'the first shop signs the same ten fields it always did');
  assert.equal(shopOf('2'), CARDS_SHOP_V2);
  assert.equal(SELL_BOARD.shop, CARDS_SHOP_V2, 'a new listing goes to the royalty shop');
  assert.equal(boardOf(CARDS_SHOP).version, '1');
  assert.equal(SCAN_FROM, Math.min(...BOARDS.map((b) => b.fromBlock)));
});

test('the shelf holds both shops at once, each listing read in its own shop\'s layout', () => {
  const now = 1700000000;
  const a = { ...L, tokenId: 1n }, b = { ...L2, tokenId: 2n };
  const logs = [{ ...listedLog(idOf(1), a, 10), address: CARDS_SHOP }, listedLog2(idOf(2), b, 11)];
  const shelf = foldCards(logs, now);
  assert.deepEqual(shelf.map((x) => x.id).sort(), [idOf(1), idOf(2)].sort(), 'both shops are on one shelf');
  const one = shelf.find((x) => x.id === idOf(1)), two = shelf.find((x) => x.id === idOf(2));
  assert.equal(one.version, '1');
  assert.equal(one.listing.royaltyBps, undefined);
  assert.equal(one.shop, CARDS_SHOP);
  assert.equal(two.version, '2');
  assert.equal(two.listing.royaltyBps, 500n);
  assert.equal(two.listing.feeBps, 50n);
  assert.equal(two.shop, CARDS_SHOP_V2);
  // and each is encoded back for the shop it came from
  assert.equal(cancelData(two.listing).slice(0, 10), G.cancel2.slice(0, 10));
  assert.equal(cancelData(one.listing).slice(0, 10), G.cancel.slice(0, 10));
});

// An NFT vault's sale posts each lower price as a listing of its own, signed with bytes that begin with that price. All of them stay good, and anyone can post an old one again.
const falling = (id, priceEth, block, idx = 0, l = L2) => {
  const x = listedLog2(id, { ...l, priceTac: 0n, priceEth }, block, idx);
  return { ...x, data: x.data.replace(SIG.slice(2), w32(priceEth) + '00'.repeat(33)) };
};
test('a price that falls: the lowest one posted stands, whichever was posted last', () => {
  const now = 1700000000, E16 = 10n ** 16n, ids = (logs) => foldCards(logs, now).map((x) => x.id);
  const first = falling(idOf(1), 5n * E16, 10), lower = falling(idOf(2), 4n * E16, 20);
  assert.equal(decodeListed(first).sig, '0x' + w32(5n * E16) + '00'.repeat(33));
  assert.deepEqual(ids([first, lower]), [idOf(2)], 'the lower one takes the place of the first');
  const again = falling(idOf(1), 5n * E16, 30);
  assert.deepEqual(ids([first, lower, again]), [idOf(2)], 'posting the dearer one again changes nothing');
  assert.deepEqual(ids([again, lower, first]), [idOf(2)], 'in any order');
  assert.deepEqual(ids([falling(idOf(1), 5n * E16, 20, 1), falling(idOf(2), 4n * E16, 20, 0)]), [idOf(2)], 'and within one block');
  assert.deepEqual(ids(compactCards([first, lower, again], now)), [idOf(2)], 'from a kept scan too');
  assert.deepEqual(foldCards([first, lower, again], now, { all: true }).map((x) => x.id).sort(), [idOf(1), idOf(2)], 'both can still be bought');
  const sold = { address: CARDS_SHOP_V2, topics: [CARD_TOPICS_V2.sold, idOf(2), topicAddr(ZOMBI), '0x' + w32(L2.tokenId)], data: '0x', ...at(40) };
  assert.deepEqual(ids([first, lower, sold]), [idOf(1)], 'one that was sold is out of the count');
});

test('only a sale that signs its own price counts as falling: a wallet\'s newer listing stands, dearer or not', () => {
  const now = 1700000000, E16 = 10n ** 16n, ids = (logs) => foldCards(logs, now).map((x) => x.id);
  const plain = (id, priceEth, block) => listedLog2(id, { ...L2, priceTac: 0n, priceEth }, block);
  assert.deepEqual(ids([plain(idOf(1), 4n * E16, 10), plain(idOf(2), 5n * E16, 20)]), [idOf(2)], 'a seller who raised the price');
  assert.deepEqual(ids([falling(idOf(1), 4n * E16, 10), plain(idOf(2), 5n * E16, 20)]), [idOf(2)], 'signed by a wallet after');
  assert.deepEqual(ids([plain(idOf(1), 4n * E16, 10), falling(idOf(2), 5n * E16, 20)]), [idOf(2)], 'signed by a wallet before');
  // and another card or seller is another line of the shelf
  assert.deepEqual(ids([falling(idOf(1), 4n * E16, 10), falling(idOf(2), 5n * E16, 20, 0, { ...L2, tokenId: 9n })]).sort(), [idOf(1), idOf(2)]);
});

test('an open card finds the listing that took its place, and moves a buy only to a price no higher', () => {
  const x = (id, o = {}) => ({ id: idOf(id), listing: { ...L2, ...o } }), was = x(1);
  assert.equal(listedAgain(was, [x(2), x(1)]), null, 'still on the shelf');
  assert.equal(listedAgain(was, []), null, 'sold or taken off sale');
  assert.equal(listedAgain(was, [x(2, { tokenId: 9n }), x(3, { seller: ZOMBI }), x(4, { collection: ZORGZ })]), null, 'another card, seller or collection');
  assert.equal(listedAgain(was, [x(5, { tokenId: 9n }), x(2, { seller: L2.seller.toUpperCase().replace('0X', '0x'), collection: L2.collection.toLowerCase() })]).id, idOf(2));
  const to = (priceTac, priceEth) => noDearer(x(2, { priceTac, priceEth }), x(1, { priceTac: 50n, priceEth: 20n }));
  assert.equal(to(50n, 20n), true, 'the same price');
  assert.equal(to(49n, 19n), true);
  assert.equal(to(51n, 10n), false, 'dearer in TAC');
  assert.equal(to(10n, 21n), false, 'dearer in ETH');
  assert.equal(to(0n, 20n), false, 'no longer sold for TAC');
  assert.equal(noDearer(x(2, { priceTac: 9n, priceEth: 4n }), x(1, { priceTac: 0n, priceEth: 5n })), true, 'a TAC price that was not there takes nothing away');
});

test('a nonce called back at one shop does not reach the other shop\'s listings', () => {
  const now = 1700000000;
  const a = { ...L, tokenId: 1n, nonce: 3n }, b = { ...L2, tokenId: 2n, nonce: 3n };
  const logs = [
    { ...listedLog(idOf(1), a, 10), address: CARDS_SHOP }, listedLog2(idOf(2), b, 11),
    { address: CARDS_SHOP, topics: [CARD_TOPICS.calledBelow, topicAddr(L.seller)], data: '0x' + w32(9), ...at(20) },
  ];
  assert.deepEqual(foldCards(logs, now).map((x) => x.id), [idOf(2)], 'the first shop\'s listing is called back, the royalty shop\'s stands');
  const both = [...logs, { address: CARDS_SHOP_V2, topics: [CARD_TOPICS.calledBelow, topicAddr(L.seller)], data: '0x' + w32(9), ...at(21) }];
  assert.deepEqual(foldCards(both, now), [], 'called back at both: nothing stands');
  // and a kept scan says which shop each log came from, so a later fold of it agrees
  const kept = compactCards(logs, now);
  assert.deepEqual(foldCards(kept, now).map((x) => x.id), [idOf(2)]);
  assert.equal(kept.every((l) => l.address), true, 'every kept log keeps its shop');
});

test('a scan kept in the browser covers both shops, and one of fewer shops is a capped head start', () => {
  const b0 = SCAN_FROM + 1;                                  // a scan only keeps logs from its own start block on
  const logs = [{ ...listedLog(idOf(1), L, b0), address: CARDS_SHOP }, listedLog2(idOf(2), L2, b0 + 1)];
  const both = BOARDS.map((b) => b.shop);
  const s = cardsScan(both, SCAN_FROM, b0 + 200, logs);
  assert.equal(validCardsScan(JSON.parse(JSON.stringify(s)), both, SCAN_FROM)?.logs.length, 2);
  assert.equal(validCardsScan(JSON.parse(JSON.stringify(s)), [CARDS_SHOP], SCAN_FROM), null, 'a scan of both shops is not a scan of one');
  // a copy of the first shop alone -- kept before the second opened, or folded by a server not yet told of it -- still saves the blocks before the second shop existed
  const one = { v: 2, shop: CARDS_SHOP, from: SCAN_FROM, to: b0 + 200, logs: [{ ...listedLog(idOf(1), L, b0), address: CARDS_SHOP }] };
  const capped = validCardsScan(JSON.parse(JSON.stringify(one)), both, SCAN_FROM);
  assert.ok(capped, 'it is taken');
  assert.equal(capped.to, b0 + 200 - 64, 'ending where it ends, less the rewind, when that is before the royalty shop opened');
  // one that runs past the block the royalty shop opened at stops there instead, so that shop's own blocks are all read again
  const far = validCardsScan({ ...JSON.parse(JSON.stringify(one)), to: CARDS_V2_FROM_BLOCK + 5000 }, both, SCAN_FROM);
  assert.equal(far.to, CARDS_V2_FROM_BLOCK - 1 - 64, 'it stops just before the royalty shop opened, less the rewind');
  assert.equal(validCardsScan({ ...JSON.parse(JSON.stringify(s)), v: CARDS_SCAN_VERSION + 1 }, both, SCAN_FROM), null, 'a shape from a later release is not guessed at');
});

test('what a sale pays: the listing fixes both shares, and the seller is left with the rest', () => {
  // the real Normies case, checked on a mainnet fork against the deployed shop: 1 ETH -> 0.05 to the creator, 0.005 to the shop, 0.945 to the seller
  assert.equal(royaltyOnListing(L2, E18), E18 * 5n / 100n);
  assert.equal(feeOnListing(L2, E18), E18 * 5n / 1000n);
  assert.equal(sellerGets(E18, L2), 945n * E18 / 1000n);
  // the first shop is unchanged: 1% and no royalty
  assert.equal(feeOnListing(L, E18), E18 / 100n);
  assert.equal(royaltyOnListing(L, E18), 0n);
  assert.equal(sellerGets(E18, L), 99n * E18 / 100n);
  assert.equal(sellerGets(E18), 99n * E18 / 100n, 'with no listing it is still the first shop\'s fee');
  // every share is a whole number of the pool's grain, as the shop rounds it
  for (const p of [1n, 7n * UNIT + 13n, 777n * 10n ** 15n, 123456789n * UNIT]) {
    assert.equal(shareOn(p, 500n) % UNIT, 0n);
    assert.equal(sellerGets(p, L2) + feeOnListing(L2, p) + royaltyOnListing(L2, p), p, 'nothing is lost or made up');
  }
  assert.equal(pctText(50n), '0.5%');
  assert.equal(pctText(500n), '5%');
});

test('the rate a listing must sign to cover what a collection asks', () => {
  assert.equal(royaltyBpsFor([{ price: E18, asked: E18 * 5n / 100n }]), 500n);
  assert.equal(royaltyBpsFor([{ price: E18, asked: 0n }]), 0n, 'a collection that asks nothing');
  assert.equal(royaltyBpsFor([{ price: 0n, asked: 0n }]), 0n, 'a price not set');
  // two prices on one listing: the rate must cover the heavier of them
  assert.equal(royaltyBpsFor([{ price: E18, asked: E18 * 3n / 100n }, { price: 50n * E18, asked: 50n * E18 * 5n / 100n }]), 500n);
  // what the shop itself would pay at that rate always covers what was asked, at any price
  for (const [p, bps] of [[E18, 500n], [777n * 10n ** 15n, 500n], [3n * 10n ** 17n, 250n], [7n * UNIT, 1000n], [12345n * UNIT, 333n]]) {
    const asked = p * bps / 10000n;
    const got = royaltyBpsFor([{ price: p, asked }]);
    assert.notEqual(got, null);
    assert.equal(shareOn(p, got) >= asked - (asked % UNIT), true, `${p} at ${bps}`);
  }
  assert.equal(royaltyBpsFor([{ price: E18, asked: E18 * 15n / 100n }]), null, 'above the shop\'s ceiling: it cannot be listed');
  assert.equal(MAX_ROYALTY_BPS, 1000n);
  assert.equal(MAX_FEE_BPS, 500n);
  assert.equal(FEE_BPS, 100n, 'the first shop\'s fee is fixed at 1% for good');
});

test('royaltyOn\'s answer is read back, and a listing with no royalty receiver is not made', () => {
  const who = '0xA68A225f62772E6158f2B5f8afC184AdB69c3282';
  const data = '0x' + who.slice(2).toLowerCase().padStart(64, '0') + w32(E18 * 5n / 100n);
  assert.deepEqual(decodeRoyalty(data), { to: who.toLowerCase(), amount: E18 * 5n / 100n });
  assert.equal(decodeRoyalty('0x'), null);
  assert.equal(decodeRoyalty('0x' + w32(0) + w32(0)).amount, 0n);
});

test('each shop has its own zap, and a royalty listing is encoded for the royalty shop\'s', () => {
  assert.equal(zapOf(L2), CARD_ZAP_V2);
  assert.equal(zapOf(L), CARD_ZAP);
  assert.notEqual(CARD_ZAP_V2, CARD_ZAP, 'a zap holds its shop for good, so they cannot be the same contract');
  assert.equal(zapBuyData('0x1234', L2, SIG, TO), G.zapbuy2, 'byte for byte what cast builds for the 12-field listing');
  assert.ok(G.zapbuy2.startsWith('0xb0524505'), 'its own selector, not the first zap\'s');
  assert.ok(zapBuyData('0x1234', L, SIG, TO).startsWith('0x3e2a9095'), 'and the first shop\'s is untouched');
});

test('a listing from the API keeps its shop and rates, and one that does not add up is dropped', () => {
  const rows = listingRows([{ id: idOf(1), listing: L2, sig: SIG }, { id: idOf(2), listing: L, sig: SIG }]);
  assert.equal(rows[0].version, '2');
  assert.equal(rows[0].royaltyBps, 500);
  assert.equal(rows[0].feeBps, 50);
  assert.equal(rows[0].shop, CARDS_SHOP_V2);
  assert.equal(rows[1].version, undefined, 'a first-shop row is the same row it always was');
  const back = listingsFromApi(rows);
  assert.equal(back.length, 2);
  assert.equal(back[0].listing.royaltyBps, 500n);
  assert.equal(back[0].shop, CARDS_SHOP_V2);
  assert.equal(listingVersion(back[0].listing), '2');
  assert.equal(listingVersion(back[1].listing), '1');
  assert.equal(listingsFromApi([{ ...rows[0], royaltyBps: 1001 }]).length, 0, 'a royalty above the shop\'s ceiling');
  assert.equal(listingsFromApi([{ ...rows[0], feeBps: 501 }]).length, 0, 'a fee above the shop\'s ceiling');
  assert.equal(listingsFromApi([{ ...rows[0], shop: CARDS_SHOP }]).length, 0, 'a royalty listing said to be the first shop\'s');
  assert.equal(listingsFromApi([{ ...rows[0], royaltyBps: undefined, feeBps: undefined }]).length, 0, 'said to be version 2 with no rates');
  assert.equal(CARD_TOPICS_ALL.length, 6, 'both shops\' Listed and Sold, and the two they share');
});

test('Bad Habits is a collection like the others: its kind, name, ids and the shop\'s allow check', () => {
  assert.equal(HABIT, '0xcbd7eee922ae52f536ac0589e0f8d768975e5649');
  assert.equal(kindOf(HABIT, 5), 'habit'); assert.equal(cardName(HABIT, 5), 'Bad Habits #5');
  assert.equal(collectionOf(HABIT)?.name, 'Bad Habits');
  assert.equal(scanIds(HABIT).length, 1000); assert.equal(scanIds(HABIT)[0], 1n);
  assert.ok(KINDS.some(([k]) => k === 'habit'));
  assert.equal(allowedData(HABIT), '0xd63a8e11' + '0'.repeat(24) + HABIT.slice(2));
});
