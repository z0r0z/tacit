// What the portfolio's gallery is told beside each NFT (worker/src/nft-gallery.js): a name and when it runs out, a vanity token's address, the rank, the price asked, the lowest price of its kind.
//   node --test tests/nft-gallery.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { galleryCards, galleryFloors } from '../worker/src/nft-gallery.js';
import { MULTICALL3 } from '../dapp/trade/batch.js';
import { ZOMBI, ZORGZ, MILADY, FACE, NORMIES, WNS, GNS, VANITY_MARKET } from '../dapp/shop/cards.js';

const ME = '0x' + 'aB'.repeat(20), OTHER = '0x' + 'cd'.repeat(20), w = (n) => BigInt(n).toString(16).padStart(64, '0'), E = (n) => (BigInt(Math.round(n * 1e6)) * 10n ** 12n).toString();
const id = (n) => (2n ** 250n + BigInt(n)).toString();
const str = (t) => { const b = Buffer.from(t).toString('hex'); return '0x' + w(32) + w(b.length / 2) + b.padEnd(Math.ceil(b.length / 64) * 64, '0'); };
const nameUri = (name, expires) => str('data:application/json;base64,' + Buffer.from(JSON.stringify({ name, description: 'a name', image: 'data:image/svg+xml;base64,PHN2Zy8+', attributes: expires ? [{ trait_type: 'Expires', display_type: 'date', value: expires }] : [] })).toString('base64'));
function callsIn(data) { const h = data.slice(10), at = (i) => Number(BigInt('0x' + h.slice(64 * i, 64 * i + 64))), n = at(1); return Array.from({ length: n }, (_, k) => { const e = 2 + at(2 + k) / 32, len = at(e + 3); return { to: '0x' + h.slice(64 * e + 24, 64 * e + 64), data: '0x' + h.slice(64 * (e + 4), 64 * (e + 4) + 2 * len) }; }); }
function answers(out) { let head = '', tail = '', off = out.length * 32; for (const o of out) { const b = (o || '0x').slice(2), t = w(o ? 1 : 0) + w(64) + w(b.length / 2) + b.padEnd(Math.ceil(b.length / 64) * 64, '0'); head += w(off); tail += t; off += t.length / 2; } return '0x' + w(32) + w(out.length) + head + tail; }
function node(say) {
  const sent = [];
  return { sent, rpc: async (m, [c]) => { assert.equal(m, 'eth_call'); assert.equal(c.to, MULTICALL3); const list = callsIn(c.data); sent.push(list.length); return answers(list.map((x) => say(x.to, x.data.slice(0, 10), x.data.slice(10)))); } };
}

test('a name is shown by its name with the day it runs out, and only under its own registry\'s ending', async () => {
  const uris = { [w(id(1))]: nameUri('ross.wei', 1801440000), [w(id(2))]: nameUri('tim.id.gwei'), [w(id(3))]: nameUri('fake.gwei', 1801440000), [w(id(4))]: null };
  const n = node((to, sel, arg) => { assert.equal(sel, '0xc87b56dd'); return uris[arg]; });
  const cards = await galleryCards({ rpc: n.rpc, owner: ME, cards: [[WNS, 1], [GNS, 2], [WNS, 3], [GNS, 4]].map(([collection, k]) => ({ collection, tokenId: id(k) })) });
  assert.deepEqual(cards.map((c) => [c.kind, c.name, c.expires]), [['wns', 'ross.wei', 1801440000], ['gns', 'tim.id.gwei', undefined], ['wns', undefined, 1801440000], ['gns', undefined, undefined]]);
  assert.deepEqual(n.sent, [4], 'all of them in one call');
});

test('a vanity token is shown by the address it stands for, worked out by the market from its nonce; one the market does not know has none', async () => {
  const where = '0x' + '00'.repeat(4) + '77'.repeat(16);
  const n = node((to, sel, arg) => (sel === '0xb09afec1' ? (arg === w(id(1)) ? '0x' + w(1) + w(9) : '0x' + w(0) + w(0)) : sel === '0xe7139a09' && arg === w(id(1)) + w(9) ? '0x' + w(where) : null));
  const cards = await galleryCards({ rpc: n.rpc, owner: ME, cards: [{ collection: VANITY_MARKET, tokenId: id(1) }, { collection: VANITY_MARKET, tokenId: id(2) }] });
  assert.deepEqual(cards.map((c) => [c.kind, c.address]), [['vanity', where], ['vanity', undefined]]);
});

test('ranks come from the card\'s own group, and prices from the wallet\'s own live listings only, the lowest of each kind of money', async () => {
  const asked = [];
  const ranks = async (g, ids) => { asked.push([g, ids]); return g === 'zorgified' ? { n: 420, ranks: { 1000007: 3 } } : g === 'milady' ? null : { n: 9000, ranks: { 12: 800 } }; };
  const row = (collection, tokenId, seller, tac, eth) => ({ collection, tokenId: String(tokenId), seller, priceTac: E(tac), priceEth: E(eth) });
  const listings = [row(ZOMBI.toLowerCase(), 12, ME.toLowerCase(), 5, 0), row(ZOMBI.toLowerCase(), 12, ME.toLowerCase(), 4, 0.02), row(ZOMBI.toLowerCase(), 12, OTHER, 1, 0), row(ZORGZ.toLowerCase(), 3, ME.toLowerCase(), 0, 0)];
  const cards = await galleryCards({ rpc: async () => { throw new Error('nothing here needs the chain'); }, owner: ME, ranks, listings, cards: [[ZOMBI, 12], [ZOMBI, 1000007], [ZORGZ, 3], [MILADY, 8], [NORMIES, 5], [FACE, 1]].map(([collection, tokenId]) => ({ collection, tokenId: String(tokenId) })) });
  assert.deepEqual(cards.map((c) => [c.kind, c.rank, c.of]), [['zombi', 800, 9000], ['zorgified', 3, 420], ['zorgz', undefined, undefined], ['milady', undefined, undefined], ['normies', undefined, undefined], ['face', undefined, undefined]]);
  assert.deepEqual(asked.map(([g]) => g).sort(), ['milady', 'zombi', 'zorgified', 'zorgz'], 'kinds without ranks are not asked about');
  assert.deepEqual(cards[0].sale, { tac: E(4), eth: E(0.02) }, 'the lowest of its two listings, and never another seller\'s');
  assert.ok(cards.slice(1).every((c) => !c.sale), 'a listing with no price is not a price');
});

test('what could not be read is left out, and every NFT is still there', async () => {
  const cards = [[WNS, id(1)], [VANITY_MARKET, id(2)], [ZOMBI, '12']].map(([collection, tokenId]) => ({ collection, tokenId }));
  const got = await galleryCards({ rpc: async () => { throw new Error('no node answered'); }, owner: ME, cards, ranks: async () => { throw new Error('not yet'); }, listings: null });
  assert.deepEqual(got, [{ collection: WNS, tokenId: id(1), kind: 'wns' }, { collection: VANITY_MARKET, tokenId: id(2), kind: 'vanity' }, { collection: ZOMBI, tokenId: '12', kind: 'zombi' }]);
});

test('a wallet with more names than one answer should read still gets all of them, the rest without a name', async () => {
  const n = node(() => nameUri('a.wei')), cards = Array.from({ length: 12 }, (_, i) => ({ collection: WNS, tokenId: id(i) }));
  const got = await galleryCards({ rpc: n.rpc, owner: ME, cards, most: 5 });
  assert.equal(got.length, 12); assert.equal(got.filter((c) => c.name).length, 5);
});

test('every name of a wallet with hundreds of them is read, a hundred to a call', async () => {
  const n = node((to, sel, arg) => nameUri(`n${BigInt('0x' + arg) - 2n ** 250n}.gwei`, 1801440000)), cards = Array.from({ length: 565 }, (_, i) => ({ collection: GNS, tokenId: id(i) }));
  const got = await galleryCards({ rpc: n.rpc, owner: ME, cards });
  assert.deepEqual(got.map((c) => c.name), cards.map((_, i) => `n${i}.gwei`), 'each by its own'); assert.ok(got.every((c) => c.expires === 1801440000)); assert.deepEqual(n.sent, [100, 100, 100, 100, 100, 65]);
});

test('the lowest price others ask for each kind held, a Zorgified Zombi\'s apart from a Zombi\'s: never the wallet\'s own price, and nothing for a kind nobody else sells', () => {
  const row = (collection, tokenId, seller, tac, eth) => ({ collection: collection.toLowerCase(), tokenId: String(tokenId), seller: seller.toLowerCase(), priceTac: E(tac), priceEth: E(eth) });
  const listings = [row(ZOMBI, 1, OTHER, 3.7, 0.02), row(ZOMBI, 2, OTHER, 5, 0.01), row(ZOMBI, 3, ME, 1, 0.001), row(ZOMBI, 1000007, OTHER, 40, 0), row(ZORGZ, 3, OTHER, 34, 0.37), row(MILADY, 8, OTHER, 0, 0), row(WNS, id(1), OTHER, 0, 0.5), row(FACE, 1, ME, 0, 9000)];
  const held = ['zombi', 'zorgified', 'milady', 'wns', 'face'].map((kind) => ({ kind }));
  assert.deepEqual(galleryFloors(listings, held, ME), { zombi: { tac: E(3.7), eth: E(0.01) }, zorgified: { tac: E(40) }, wns: { eth: E(0.5) } });
  assert.deepEqual(galleryFloors(null, held, ME), {}, 'the listings not read yet');
});
