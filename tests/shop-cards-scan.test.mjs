// The shop page keeps its scan of the shop's events from one visit to the next, so a return visit reads only the blocks after it instead of every event since the shop was deployed.
// compactCards drops what can never stand again; the property that matters is that the shelf read from the kept logs plus later ones is the same as from all of them.
//   node --test tests/shop-cards-scan.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CARD_TOPICS, listingWords, foldCards, compactCards, cardsScan, validCardsScan, CARDS_SCAN_VERSION, CARDS_SHOP, CARDS_SHOP_V2, CARDS_FROM_BLOCK, CARDS_V2_FROM_BLOCK, BOARDS } from '../dapp/shop/cards.js';

const E18 = 10n ** 18n, w32 = (n) => BigInt(n).toString(16).padStart(64, '0');
const SIG = '0x' + 'cc'.repeat(64) + '1b';
const ZOMBI = '0x000000000000765241E6295cd414DEaBd647A1a1';
const at = (block, idx = 0) => ({ blockNumber: '0x' + block.toString(16), logIndex: '0x' + idx.toString(16) });
const topicAddr = (a) => '0x' + a.slice(2).toLowerCase().padStart(64, '0');
const idOf = (n) => '0x' + w32(n);
const SELLERS = ['0x1111111111111111111111111111111111111111', '0x5555555555555555555555555555555555555555', '0x6666666666666666666666666666666666666666'];
const listing = (tok, seller, nonce, expiry, price = 50n) => ({ collection: ZOMBI, tokenId: BigInt(tok), seller, priceTac: price * E18, priceEth: 0n,
  tacCommit: '0x' + 'aa'.repeat(32), ethCommit: '0x' + 'bb'.repeat(32), payTo: '0x2222222222222222222222222222222222222222', expiry: BigInt(expiry), nonce: BigInt(nonce) });
const listedLog = (id, l, block, idx = 0) => ({ topics: [CARD_TOPICS.listed, id, topicAddr(l.collection), '0x' + w32(l.tokenId)],
  data: '0x' + listingWords(l) + w32(352) + w32(65) + SIG.slice(2) + '00'.repeat(31), ...at(block, idx) });
const soldLog = (id, block, idx = 0) => ({ topics: [CARD_TOPICS.sold, id, topicAddr(ZOMBI), '0x' + w32(1)], data: '0x' + '00'.repeat(32), ...at(block, idx) });
const calledLog = (id, block, idx = 0) => ({ topics: [CARD_TOPICS.called, id], data: '0x', ...at(block, idx) });
const belowLog = (seller, n, block, idx = 0) => ({ topics: [CARD_TOPICS.calledBelow, topicAddr(seller)], data: '0x' + w32(n), ...at(block, idx) });

// a small seeded generator, so a failure is the same failure next time
const rng = (seed) => () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };
// an id is the hash of its listing, so one id is always one listing: the listing is a function of the id here
const listingOf = (n, now) => listing(1 + (n % 6), SELLERS[n % 3], n % 7, now + ((n * 37) % 600) - 200, BigInt(10 + (n % 5)));
function randomLogs(r, n, now) {
  const logs = [], ids = [];
  let pos = 1000;                                                // positions are strictly increasing, as the chain's are
  for (let i = 0; i < n; i++) {
    pos += 1 + Math.floor(r() * 3); const block = Math.floor(pos / 4), idx = pos % 4, k = r();
    if (k < 0.5 || !ids.length) {
      const n = 1000 + Math.floor(r() * 25), id = idOf(n);
      ids.push(id); logs.push(listedLog(id, listingOf(n, now), block, idx));
    } else if (k < 0.68) logs.push(soldLog(ids[Math.floor(r() * ids.length)], block, idx));
    else if (k < 0.82) logs.push(calledLog(ids[Math.floor(r() * ids.length)], block, idx));
    else if (k < 0.95) logs.push(belowLog(SELLERS[Math.floor(r() * 3)], Math.floor(r() * 7), block, idx));
    else logs.push({ topics: ['0x' + 'ab'.repeat(32)], data: '0x', ...at(block, idx) });          // an event of no interest
  }
  return logs;
}
const sig = (list) => list.map((x) => `${x.id}:${x.listing.nonce}:${x.block}`).sort().join('|');

test('the shelf from the kept logs plus later ones is the shelf from all the logs, over many random histories', () => {
  const now = 1_700_000_000;
  for (let seed = 1; seed <= 300; seed++) {
    const r = rng(seed), all = randomLogs(r, 10 + Math.floor(r() * 50), now), cut = Math.floor(r() * all.length);
    const prefix = all.slice(0, cut), suffix = all.slice(cut), kept = compactCards(prefix, now);
    for (const later of [now, now + 100, now + 10_000]) {
      for (const every of [false, true]) {
        assert.equal(sig(foldCards([...kept, ...suffix], later, { all: every })), sig(foldCards([...prefix, ...suffix], later, { all: every })), `seed ${seed} cut ${cut} now+${later - now} all:${every}`);
      }
    }
    assert.ok(kept.length <= prefix.length, 'never more than it was given');
  }
});

test('compacting twice changes nothing, and the kept logs are the same whatever order the node gave them in', () => {
  const now = 1_700_000_000, r = rng(77), all = randomLogs(r, 60, now);
  const once = compactCards(all, now);
  assert.equal(JSON.stringify(compactCards(once, now)), JSON.stringify(once));
  const key = (l) => `${l.blockNumber}:${l.logIndex}:${l.topics[0]}:${l.topics[1]}`;
  assert.equal(JSON.stringify(compactCards([...all].reverse(), now)), JSON.stringify(once));
});

test('what stands is kept in full; what ended is a bare mark; the rest is dropped', () => {
  const now = 1_700_000_000, S = SELLERS[0];
  const logs = [
    listedLog(idOf(1), listing(1, S, 3, now + 500), 10),          // stands
    listedLog(idOf(2), listing(2, S, 3, now + 500), 11), soldLog(idOf(2), 12),            // sold
    listedLog(idOf(3), listing(3, S, 3, now - 5), 13),            // past its expiry
    listedLog(idOf(4), listing(4, S, 1, now + 500), 14),          // under the raised nonce
    belowLog(S, 2, 15), belowLog(S, 1, 16),                       // the lower one is not needed
    { topics: ['0x' + 'ab'.repeat(32)], data: '0x', ...at(17) },  // of no interest
  ];
  const kept = compactCards(logs, now);
  const kinds = kept.map((l) => (l.topics[0] === CARD_TOPICS.listed ? 'listed:' + l.topics[1] : l.topics[0] === CARD_TOPICS.sold ? 'sold' : 'below:' + parseInt(l.data, 16))).sort();
  assert.deepEqual(kinds, ['below:2', 'listed:' + idOf(1), 'sold'].sort());
  assert.equal(kept.find((l) => l.topics[0] === CARD_TOPICS.sold).data, '0x', 'a sale is kept as a mark, without its data');
  assert.deepEqual(foldCards(kept, now).map((x) => x.id), [idOf(1)]);
});

// The shop ran on one contract before the royalty shop opened, so a browser (and our node's fold) can still hold a copy of that shop alone. It stays a head
// start for the blocks before the second shop existed; from the block it opened on, every shop is read again, so none of its listings can be skipped.
test('a copy from before the second shop opened is still a head start, up to the block that shop began at', () => {
  if (BOARDS.length < 2) return;
  const now = 1_700_000_000, SHOPS = BOARDS.map((b) => b.shop), FROM = CARDS_FROM_BLOCK;
  const early = CARDS_V2_FROM_BLOCK - 5000, late = CARDS_V2_FROM_BLOCK + 50;
  const logs = [listedLog(idOf(1), listing(1, SELLERS[0], 3, now + 500), early), listedLog(idOf(2), listing(2, SELLERS[0], 3, now + 500), late)];
  const saved = { v: 1, shop: CARDS_SHOP, from: FROM, to: late + 10, logs: compactCards(logs, now) };
  const back = validCardsScan(saved, SHOPS, FROM);
  // the same holds for a copy of this release's shape that still names one shop: a server that folds the first shop alone, because it has not been told the second
  const oneNew = validCardsScan({ ...saved, v: CARDS_SCAN_VERSION }, SHOPS, FROM);
  assert.ok(oneNew, 'a current copy of one shop alone is taken too');
  assert.equal(oneNew.to, back.to, 'and stops at the same block');
  assert.equal(validCardsScan({ ...saved, v: CARDS_SCAN_VERSION + 1 }, SHOPS, FROM), null, 'a shape from a later release is not guessed at');
  assert.equal(validCardsScan({ ...saved, logs: [{ ...saved.logs[0], address: CARDS_SHOP_V2 }] }, SHOPS, FROM), null, 'a log from a shop the copy does not name');
  assert.ok(back, 'the older copy is taken');
  assert.equal(back.to, CARDS_V2_FROM_BLOCK - 1 - 64, 'read to just before the royalty shop opened, less the rewind');
  assert.deepEqual(back.logs.map((l) => l.topics[1]), [idOf(1)], 'only what sits before that block is kept');
  assert.ok(back.logs.every((l) => l.address.toLowerCase() === CARDS_SHOP.toLowerCase()), 'and each log carries the shop that wrote it');
  assert.equal(validCardsScan({ ...saved, shop: '0x' + '12'.repeat(20) }, SHOPS, FROM), null, 'a copy of some other contract');
  assert.equal(validCardsScan({ ...saved, from: FROM + 1 }, SHOPS, FROM), null, 'another start block');
  assert.equal(validCardsScan({ ...saved, shop: CARDS_SHOP_V2 }, SHOPS, FROM).to, FROM - 1, 'a copy of the newer shop alone is no head start at all');
});

test('a scan kept and read back starts the next read 64 blocks early, and only from this shop and start block', () => {
  const now = 1_700_000_000, SHOP = '0x0000000000013c24454e1172517f8aea9856711f', FROM = 100;
  const logs = [listedLog(idOf(1), listing(1, SELLERS[0], 3, now + 500), 150), listedLog(idOf(2), listing(2, SELLERS[0], 3, now + 500), 990)];
  const saved = JSON.parse(JSON.stringify(cardsScan(SHOP.toUpperCase().replace('0X', '0x'), FROM, 1000, logs, now)));
  assert.equal(saved.v, CARDS_SCAN_VERSION);
  const back = validCardsScan(saved, SHOP, FROM);
  assert.equal(back.to, 936, '1000 - 64: the newest blocks are read again');
  assert.deepEqual(back.logs.map((l) => l.topics[1]), [idOf(1)], 'and a log inside them is left to that read');
  assert.equal(validCardsScan(saved, '0x' + '12'.repeat(20), FROM), null, 'another shop');
  assert.equal(validCardsScan(saved, SHOP, FROM - 1), null, 'another start block');
  assert.equal(validCardsScan({ ...saved, v: CARDS_SCAN_VERSION + 1 }, SHOP, FROM), null, 'a newer version');
  assert.ok(validCardsScan({ ...saved, v: CARDS_SCAN_VERSION - 1 }, SHOP, FROM), 'a copy in the shape of the release before is still this shop\'s, and still a head start');
  assert.equal(validCardsScan({ ...saved, v: CARDS_SCAN_VERSION - 2 }, SHOP, FROM), null, 'a shape no release used');
  assert.equal(validCardsScan(null, SHOP, FROM), null);
  assert.equal(validCardsScan('x', SHOP, FROM), null);
  assert.equal(validCardsScan({ ...saved, to: 50 }, SHOP, FROM), null, 'a block before the shop existed');
  assert.equal(validCardsScan({ ...saved, to: 1.5 }, SHOP, FROM), null);
  assert.equal(validCardsScan({ ...saved, logs: [{ ...saved.logs[0], blockNumber: '0x5000' }] }, SHOP, FROM), null, 'a log past the block it says it was read to');
  assert.equal(validCardsScan({ ...saved, logs: [{ ...saved.logs[0], topics: ['0x' + 'ab'.repeat(32), idOf(1)] }] }, SHOP, FROM), null, 'a topic that is not the shop\'s');
  assert.equal(validCardsScan({ ...saved, logs: [{ ...saved.logs[0], data: 'zz' }] }, SHOP, FROM), null);
  assert.equal(validCardsScan({ ...saved, logs: 'no' }, SHOP, FROM), null);
  const young = validCardsScan({ ...saved, to: 120, logs: [] }, SHOP, FROM);
  assert.equal(young.to, FROM - 1, 'rewinding never goes before the first block');
});
