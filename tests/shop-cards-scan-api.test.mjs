// GET /shop/cards-scan: the shop's folded events (worker/src/shop-listings.js scan()) as the cards page's own scan, so a first visit starts from them. What it gives is exactly what the page
// takes (validCardsScan), a listing that ended is not in it, and it is a head start only: the page still checks each listing against the chain.
//   node --test tests/shop-cards-scan-api.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeShopListings } from '../worker/src/shop-listings.js';
import worker, { _pollBucketsClear as clear } from '../worker/src/index.js';
import { CARD_TOPICS, listingWords, foldCards, validCardsScan, CARDS_SCAN_VERSION } from '../dapp/shop/cards.js';
import { createKVNamespace } from '../server/kv-store.mjs';
import { createMemDriver } from '../server/driver-mem.mjs';

const SHOP = '0x0000000000013c24454e1172517f8aea9856711f', ZOMBI = '0x000000000000765241e6295cd414deabd647a1a1', FROM = 26526996;
const S1 = '0x1111111111111111111111111111111111111111';
const E18 = 10n ** 18n, w = (n) => BigInt(n).toString(16).padStart(64, '0'), ta = (a) => '0x' + a.slice(2).toLowerCase().padStart(64, '0');
const SIG = '0x' + 'cc'.repeat(64) + '1b', idOf = (n) => '0x' + w(n), FAR = 4_000_000_000n;
const lst = (tokenId, o = {}) => ({ collection: ZOMBI, tokenId: BigInt(tokenId), seller: S1, priceTac: 50n * E18, priceEth: 0n, tacCommit: '0x' + '00'.repeat(32), ethCommit: '0x' + '00'.repeat(32), payTo: S1, expiry: FAR, nonce: 1n, ...o });
const at = (block, idx = 0) => ({ blockNumber: '0x' + block.toString(16), logIndex: '0x' + idx.toString(16) });
const listed = (n, l, block) => ({ topics: [CARD_TOPICS.listed, idOf(n), ta(l.collection), '0x' + w(l.tokenId)], data: '0x' + listingWords(l) + w(352) + w(65) + SIG.slice(2) + '00'.repeat(31), ...at(block) });
const stateKv = (state) => ({ get: async (k) => (k === 'shop:listings' && state ? JSON.stringify(state) : null), put: async () => {} });
const make = (state) => makeShopListings({ kv: stateKv(state), rpc: async () => { throw new Error('no node needed'); }, shop: SHOP, fromBlock: FROM });

test('scan: the state the cron keeps, in the shape the page validates, with no node asked', async () => {
  const logs = [listed(1, lst(1), FROM + 10), listed(2, lst(2), FROM + 20)];
  const s = await make({ block: FROM + 500, logs }).scan();
  assert.equal(s.v, CARDS_SCAN_VERSION); assert.equal(s.shop, SHOP); assert.equal(s.from, FROM); assert.equal(s.to, FROM + 500);
  const page = validCardsScan(JSON.parse(JSON.stringify(s)), SHOP, FROM);
  assert.ok(page, 'the page takes it');
  assert.equal(page.to, FROM + 436, 'and reads the last 64 blocks again');
  assert.deepEqual(foldCards(page.logs).map((x) => x.id).sort(), [idOf(1), idOf(2)].sort());
});

test('scan: nothing yet, or a state the page would not take, is null (a 503, and the page reads the chain)', async () => {
  assert.equal(await make(null).scan(), null);
  assert.equal(await make({ block: FROM + 5, logs: [{ ...listed(1, lst(1), FROM + 10) }] }).scan(), null, 'a log past the block it was read to');
  assert.equal(await make({ block: FROM + 50, logs: [{ topics: ['0x' + 'ab'.repeat(32)], data: '0x', ...at(FROM + 9) }] }).scan(), null, 'a topic that is not the shop\'s');
});

// the route
const envWith = async (state, extra = {}) => {
  const kv = createKVNamespace(createMemDriver());
  if (state) await kv.put('shop:listings', JSON.stringify(state));
  return { REGISTRY_KV: kv, SHOP_ADDR: SHOP, ...extra };
};
const get = (e, ip = '8.8.8.8', method = 'GET') => worker.fetch(new Request('https://api.test/shop/cards-scan', { method, headers: { 'CF-Connecting-IP': ip } }), e, { waitUntil() {} });

test('route: 200 with the scan and a minute of caching, the limit in memory, 405 and 404', async () => {
  clear();
  const e = await envWith({ block: FROM + 500, logs: [listed(1, lst(1), FROM + 10)] });
  const r = await get(e);
  assert.equal(r.status, 200);
  assert.match(r.headers.get('cache-control'), /max-age=60/);
  const j = await r.json();
  assert.ok(validCardsScan(j, SHOP, FROM));
  for (let i = 0; i < 9; i++) assert.equal((await get(e)).status, 200);
  const no = await get(e);
  assert.equal(no.status, 429); assert.ok(Number(no.headers.get('retry-after')) >= 1);
  assert.equal((await get(e, '8.8.4.4')).status, 200, 'another address is untouched');
  assert.equal((await get(e, '8.8.4.5', 'POST')).status, 405);
  assert.equal((await get({ ...(await envWith(null)), SHOP_ADDR: '' }, '8.8.4.6')).status, 404, 'the shop is not live');
});
