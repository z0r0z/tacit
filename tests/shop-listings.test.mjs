// The shop's validated shelf (worker/src/shop-listings.js): events folded, each live listing checked against the chain, what is dropped for good, filters and pages,
// the cache, and a node that will not answer.
//   node --test tests/shop-listings.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeShopListings, prune } from '../worker/src/shop-listings.js';
import { CARD_TOPICS, listingWords } from '../dapp/shop/cards.js';

const SHOP = '0x0000000000013c24454e1172517f8aea9856711f', ZOMBI = '0x000000000000765241e6295cd414deabd647a1a1';
const S1 = '0x1111111111111111111111111111111111111111', S2 = '0x2222222222222222222222222222222222222222';
const E18 = 10n ** 18n, w = (n) => BigInt(n).toString(16).padStart(64, '0'), ta = (a) => '0x' + a.slice(2).toLowerCase().padStart(64, '0');
const SIG = '0x' + 'cc'.repeat(64) + '1b', idOf = (n) => '0x' + w(n);
const FAR = 4_000_000_000n;
const lst = (tokenId, o = {}) => ({ collection: ZOMBI, tokenId: BigInt(tokenId), seller: S1, priceTac: 50n * E18, priceEth: 0n, tacCommit: '0x' + '00'.repeat(32), ethCommit: '0x' + '00'.repeat(32), payTo: S1, expiry: FAR, nonce: 0n, ...o });
const at = (block, idx = 0) => ({ blockNumber: '0x' + block.toString(16), logIndex: '0x' + idx.toString(16), address: SHOP });
const listed = (n, l, block, idx = 0) => ({ topics: [CARD_TOPICS.listed, idOf(n), ta(l.collection), '0x' + w(l.tokenId)], data: '0x' + listingWords(l) + w(352) + w(65) + SIG.slice(2) + '00'.repeat(31), ...at(block, idx) });
const sold = (n, l, block) => ({ topics: [CARD_TOPICS.sold, idOf(n), ta(l.collection), '0x' + w(l.tokenId)], data: '0x', ...at(block) });
const called = (n, block) => ({ topics: [CARD_TOPICS.called, idOf(n)], data: '0x', ...at(block) });
const below = (who, n, block) => ({ topics: [CARD_TOPICS.calledBelow, ta(who)], data: '0x' + w(n), ...at(block) });

const memKv = () => { const m = new Map(); return { m, get: async (k) => m.get(k) ?? null, put: async (k, v) => { m.set(k, v); } }; };
// a Multicall3 aggregate3 call answered from `world`: owners[tokenId], approved[seller], done[id]
function answer(input, world) {
  const h = input.slice(10), word = (i) => BigInt('0x' + h.slice(64 * i, 64 * (i + 1))), n = Number(word(1)), res = [];
  for (let i = 0; i < n; i++) {
    const e = 2 + Number(word(2 + i)) / 32, to = '0x' + h.slice(64 * e + 24, 64 * (e + 1)), len = Number(word(e + 3)), data = h.slice(64 * (e + 4), 64 * (e + 4) + len * 2);
    const sel = data.slice(0, 8), arg0 = data.slice(8, 72);
    let out = null;
    if (sel === '6352211e') out = world.owners[BigInt('0x' + arg0).toString()] ? '0'.repeat(24) + world.owners[BigInt('0x' + arg0).toString()].slice(2) : null;
    else if (sel === 'e985e9c5') out = w(world.approved[('0x' + arg0.slice(24))] ? 1 : 0);
    else if (sel === '388a3cf5') out = w(world.done['0x' + arg0] ? 1 : 0);
    res.push(out);
  }
  const parts = res.map((o) => (o === null ? w(0) + w(64) + w(0) : w(1) + w(64) + w(o.length / 2) + o.padEnd(Math.ceil(o.length / 64) * 64, '0')));
  let off = n * 32, head = '', tail = '';
  for (const p of parts) { head += w(off); tail += p; off += p.length / 2; }
  return '0x' + w(32) + w(n) + head + tail;
}
function chain({ head = 1000, logs = [], world, refuse = () => false }) {
  const c = { head, logs, world, refuse, calls: [], checks: 0, failChecks: false };
  c.rpc = async (method, params) => {
    c.calls.push(method);
    if (method === 'eth_blockNumber') return '0x' + c.head.toString(16);
    if (method === 'eth_getLogs') { const q = params[0], from = Number(BigInt(q.fromBlock)), to = Number(BigInt(q.toBlock)); if (c.refuse(from, to)) throw new Error('range too wide'); return c.logs.filter((l) => { const b = Number(BigInt(l.blockNumber)); return b >= from && b <= to && q.topics[0].includes(l.topics[0]); }); }
    if (method === 'eth_call') { c.checks++; if (c.failChecks) throw new Error('node down'); return answer(params[0].data, c.world); }
    throw new Error('no ' + method);
  };
  return c;
}
const world = () => ({ owners: { 1: S1, 2: S1, 3: S2 }, approved: { [S1]: true, [S2]: true }, done: {} });
const make = (c, kv = memKv(), extra = {}) => ({ kv, s: makeShopListings({ kv, rpc: c.rpc, shop: SHOP, fromBlock: 100, confirm: 3, now: () => 1_800_000_000_000, ...extra }) });

test('a listing is served once the seller holds the card, the shop is approved and it is not done', async () => {
  const c = chain({ logs: [listed(1, lst(1), 120), listed(2, lst(2), 121), listed(3, lst(3, { seller: S2, payTo: S2 }), 122)], world: world() });
  const { s } = make(c); await s.tick();
  const v = await s.view();
  assert.equal(v.total, 3); assert.equal(v.next, null);
  assert.deepEqual(v.listings.map((x) => x.tokenId), ['3', '2', '1'], 'newest first');
  const x = v.listings[2];
  assert.deepEqual(Object.keys(x).sort(), ['block', 'collection', 'ethCommit', 'expiry', 'id', 'nonce', 'payTo', 'priceEth', 'priceTac', 'seller', 'sig', 'tacCommit', 'tokenId']);
  assert.equal(x.id, idOf(1)); assert.equal(x.sig, SIG); assert.equal(x.priceTac, (50n * E18).toString()); assert.equal(x.seller, S1);
});

test('not served, each on its own: a card that moved, a shop without approval, a listing that is done', async () => {
  const run = async (mut) => { const wd = world(); wd.owners = { 1: S1, 2: S1, 3: S1 }; mut(wd); const c = chain({ logs: [listed(1, lst(1), 120), listed(2, lst(2), 121), listed(3, lst(3), 122)], world: wd }); const { s } = make(c); await s.tick(); return (await s.view()).listings.map((x) => x.tokenId).sort(); };
  assert.deepEqual(await run(() => {}), ['1', '2', '3']);
  assert.deepEqual(await run((wd) => { wd.owners[1] = S2; }), ['2', '3'], 'the card is no longer the seller\'s');
  assert.deepEqual(await run((wd) => { wd.approved[S1] = false; }), [], 'the shop is not approved for the collection');
  assert.deepEqual(await run((wd) => { wd.done[idOf(3)] = true; }), ['1', '2'], 'done');
  assert.deepEqual(await run((wd) => { delete wd.owners[2]; }), ['1', '3'], 'a card that answers nothing (burned)');
});

test('sold, called back, floored and ended listings are dropped, and the kept state is the size of the shelf', async () => {
  const now = 1_800_000_000;
  const logs = [listed(1, lst(1), 120), listed(2, lst(2), 121), listed(3, lst(3), 122), listed(4, lst(4, { expiry: BigInt(now - 5) }), 123), listed(5, lst(5, { seller: S2, payTo: S2 }), 124),
    sold(1, lst(1), 130), called(2, 131), below(S2, 1n, 132)];
  const c = chain({ logs, world: { ...world(), owners: { 3: S1, 5: S2 } } });
  const { s, kv } = make(c); await s.tick();
  assert.deepEqual((await s.view()).listings.map((x) => x.tokenId), ['3']);
  const kept = JSON.parse(kv.m.get('shop:listings'));
  assert.equal(kept.block, 997);
  assert.equal(kept.logs.filter((l) => l.topics[0] === CARD_TOPICS.listed).length, 1, 'only the live listing is kept');
  assert.equal(kept.logs.filter((l) => l.topics[0] === CARD_TOPICS.calledBelow).length, 1, 'and the seller floor');
  assert.equal(prune(logs, now).length, 2);
});

test('only the shop\'s own logs count, and a removed log does not', async () => {
  const other = listed(1, lst(1), 120); other.address = '0x' + '99'.repeat(20);
  const gone = listed(2, lst(2), 121); gone.removed = true;
  const c = chain({ logs: [other, gone, listed(3, lst(3), 122)], world: { ...world(), owners: { 1: S1, 2: S1, 3: S1 } } });
  const { s } = make(c); await s.tick();
  assert.deepEqual((await s.view()).listings.map((x) => x.tokenId), ['3']);
});

test('filters by collection, seller and card, and pages with a cursor', async () => {
  const logs = [1, 2, 3, 4, 5].map((n) => listed(n, lst(n, n === 5 ? { seller: S2, payTo: S2 } : {}), 120 + n));
  const c = chain({ logs, world: { ...world(), owners: { 1: S1, 2: S1, 3: S1, 4: S1, 5: S2 } } });
  const { s } = make(c); await s.tick();
  assert.equal((await s.view({ seller: S2 })).total, 1);
  assert.equal((await s.view({ seller: S1.toUpperCase().replace('0X', '0x') })).total, 4);
  assert.equal((await s.view({ c: '0x' + '77'.repeat(20) })).total, 0);
  assert.deepEqual((await s.view({ id: 3 })).listings.map((x) => x.tokenId), ['3']);
  const p1 = await s.view({ limit: 2 }); assert.equal(p1.listings.length, 2); assert.equal(p1.next, '2');
  const p2 = await s.view({ limit: 2, cursor: p1.next }); assert.deepEqual(p2.listings.map((x) => x.tokenId), ['3', '2']); assert.equal(p2.next, '4');
  assert.equal((await s.view({ seller: S1, limit: 2, cursor: 2 })).next, null, 'the last full page has no next');
  const p3 = await s.view({ limit: 2, cursor: p2.next }); assert.equal(p3.listings.length, 1); assert.equal(p3.next, null);
  assert.equal((await s.view({ limit: 9999 })).listings.length, 5);
});

test('the chain check is cached, rerun when its time is up or a block came in, and a failing check serves the last good one', async () => {
  let t = 1_800_000_000_000;
  const c = chain({ logs: [listed(1, lst(1), 120)], world: { ...world(), owners: { 1: S1 } } });
  const { s } = make(c, memKv(), { now: () => t, checkEvery: 30000 });
  await s.tick();
  await s.view(); await s.view(); assert.equal(c.checks, 1);
  t += 31000; await s.view(); assert.equal(c.checks, 2);
  c.failChecks = true; t += 31000;
  const v = await s.view(); assert.equal(v.listings.length, 1, 'the last good check');
  c.head = 1010; c.logs.push(listed(2, lst(2), 1005)); c.world.owners[2] = S1; c.failChecks = false;
  await s.tick(); assert.equal((await s.view()).total, 2, 'a new block is checked at once');
});

test('nothing is served before the first pass, and a node that refuses a range keeps what came before', async () => {
  const logs = [listed(1, lst(1), 120), listed(2, lst(2), 30500)];
  const c = chain({ head: 40000, logs, world: { ...world(), owners: { 1: S1, 2: S1 } }, refuse: (from) => from >= 20100 });
  const { s, kv } = make(c);
  assert.equal(await s.view(), null);
  await s.tick();
  assert.deepEqual((await s.view()).listings.map((x) => x.tokenId), ['1']);
  assert.equal(JSON.parse(kv.m.get('shop:listings')).block, 20099, 'one range of 20000 blocks was taken in');
  c.refuse = () => false; await s.tick();
  assert.equal((await s.view()).total, 2);
});

test('a restart picks the folded logs up from storage and reads only newer blocks', async () => {
  const c = chain({ logs: [listed(1, lst(1), 120)], world: { ...world(), owners: { 1: S1 } } });
  const a = make(c); await a.s.tick();
  const reads = () => c.calls.filter((m) => m === 'eth_getLogs').length, before = reads();
  const b = make(c, a.kv);
  assert.equal((await b.s.view()).total, 1);
  await b.s.tick(); assert.equal(reads(), before, 'already at the head: nothing is read again');
});

test('a vanity-market token (a 77-digit id) is a listing like any other', async () => {
  const MARKET = '0x000000000000b361194cfe6312ee3210d53c15aa', BIG = 309421054820797419522793658475n * 10n ** 47n + 12345n;
  const l = lst(BIG, { collection: MARKET });
  const c = chain({ logs: [listed(1, l, 120)], world: { ...world(), owners: { [BIG.toString()]: S1 } } });
  const { s } = make(c); await s.tick();
  const v = await s.view({ c: MARKET, id: BIG.toString() });
  assert.equal(v.total, 1); assert.equal(v.listings[0].tokenId, BIG.toString());
});

// ---- backend cost: what a tick writes and what a check asks
const countingKv = () => { const k = memKv(); const put = k.put; k.writes = 0; k.put = async (a, b) => { k.writes++; return put(a, b); }; return k; };
test('one approval question per (collection, seller), not per card; the answers still line up with the cards', async () => {
  let calls = 0;
  const c = chain({ logs: [1, 2, 3, 4, 5, 6].map((n) => listed(n, lst(n, n > 4 ? { seller: S2, payTo: S2 } : {}), 120 + n)), world: { ...world(), owners: { 1: S1, 2: S1, 3: S1, 4: S1, 5: S2, 6: S1 }, approved: { [S1]: true, [S2]: false } } });
  const rpc = c.rpc; c.rpc = async (m, p) => { if (m === 'eth_call') calls = Number(BigInt('0x' + p[0].data.slice(10).slice(64, 128))); return rpc(m, p); };
  const { s } = make(c, memKv(), { rpc: c.rpc }); await s.tick();
  const v = await s.view();
  assert.equal(calls, 6 * 2 + 2, '6 cards x (owner, done) + 2 approvals (was 6 x 3 = 18)');
  assert.deepEqual(v.listings.map((x) => x.tokenId).sort(), ['1', '2', '3', '4'], 'S2 is not approved: its two cards are out; a card of S2 that moved is out too');
});
test('a tick with no change does not rewrite the shelf; the block is saved again once it is persistLag behind; a change writes at once', async () => {
  const kv = countingKv();
  const c = chain({ logs: [listed(1, lst(1), 120)], world: { ...world(), owners: { 1: S1, 2: S1 } } });
  const { s } = make(c, kv, { persistLag: 300 }); await s.tick();
  assert.equal(kv.writes, 1);
  for (let i = 0; i < 5; i++) { c.head += 10; await s.tick(); }
  assert.equal(kv.writes, 1, 'quiet ticks write nothing');
  assert.equal((await s.view()).block, 1047, 'the view still says how far the node was read');
  c.head += 400; await s.tick(); assert.equal(kv.writes, 2, 'persistLag reached');
  c.logs.push(listed(2, lst(2), c.head - 2)); c.head += 5; await s.tick(); assert.equal(kv.writes, 3, 'a new listing is written at once');
  // a restart after quiet ticks re-reads the blocks since the last write and does not double a listing
  const b = make(c, kv); await b.s.tick();
  assert.equal((await b.s.view()).total, 2);
});

// A kept fold says which shops its block covers. A second shop opens at a block the fold is already past, so carrying on from that block would skip every listing of the new
// shop up to it: a fold of other shops than the ones read now is dropped and the blocks are read again from the first of theirs.
test('a fold kept for one shop is not carried on once a second shop is read', async () => {
  const SHOP2 = '0x0000000049db6f5269312ebd5f6c0eb7589fd1ef';
  const ranges = (c) => { const got = []; const rpc = c.rpc; c.rpc = async (m, p) => { if (m === 'eth_getLogs') got.push(Number(BigInt(p[0].fromBlock))); return rpc(m, p); }; return got; };

  // the copy a cron kept while one shop was read: no `shop` field, already at block 900
  const legacy = JSON.stringify({ block: 900, logs: [] });
  const kv1 = memKv(); kv1.m.set('shop:listings', legacy);
  const c1 = chain({ logs: [], world: world() }); const r1 = ranges(c1);
  await makeShopListings({ kv: kv1, rpc: c1.rpc, shop: SHOP, fromBlock: 100, confirm: 3, now: () => 1_800_000_000_000 }).tick();
  assert.equal(r1[0], 901, 'one shop still reads on from the block the copy holds');

  const kv2 = memKv(); kv2.m.set('shop:listings', legacy);
  const c2 = chain({ logs: [], world: world() }); const r2 = ranges(c2);
  await makeShopListings({ kv: kv2, rpc: c2.rpc, shop: [SHOP, SHOP2], fromBlock: 100, confirm: 3, now: () => 1_800_000_000_000 }).tick();
  assert.equal(r2[0], 100, 'two shops read again from the first of their blocks');
  assert.equal(JSON.parse(kv2.m.get('shop:listings')).shop, `${SHOP},${SHOP2}`, 'and what is written says which shops it covers');

  // and a fold of these two shops is carried on as before
  const kv3 = memKv(); kv3.m.set('shop:listings', JSON.stringify({ block: 900, shop: `${SHOP},${SHOP2}`, logs: [] }));
  const c3 = chain({ logs: [], world: world() }); const r3 = ranges(c3);
  await makeShopListings({ kv: kv3, rpc: c3.rpc, shop: [SHOP, SHOP2], fromBlock: 100, confirm: 3, now: () => 1_800_000_000_000 }).tick();
  assert.equal(r3[0], 901, 'its own copy is a head start');
});
test('a page opening does not wait for a check made only because blocks went by; one about an NFT does, and so does one that is too old', async () => {
  const c = chain({ logs: [listed(1, lst(1), 120)], world: { ...world(), owners: { 1: S1 } } }); let calls = 0, hold = null;
  const rpc = c.rpc; c.rpc = async (m, p) => { if (m === 'eth_call') { calls++; await hold; } return rpc(m, p); };
  let clock = 1_000_000_000_000; const { s } = make(c, memKv(), { rpc: c.rpc, now: () => clock }); await s.tick(); await s.view(); const first = calls;
  c.head += 5; await s.tick(); let go; hold = new Promise((r) => { go = r; });
  assert.equal((await s.view({ limit: 500 })).total, 1, 'answered while the node is still being asked'); assert.equal(calls, first + 1, 'and it is being asked');
  const one = s.view({ id: '1' }); assert.equal(await Promise.race([one, new Promise((r) => setTimeout(r, 20, 'waits'))]), 'waits'); go(); hold = null; assert.equal((await one).total, 1);
  clock += 200_000; hold = new Promise((r) => { go = r; }); const old = s.view(); assert.equal(await Promise.race([old, new Promise((r) => setTimeout(r, 20, 'waits'))]), 'waits'); go(); await old;
});
