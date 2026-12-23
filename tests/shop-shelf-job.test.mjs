// The cron that keeps the vanity shop's shelf folded (worker/src/shop-shelf.js): a first pass from the shop's first block, passes that read only the new blocks, a node that will not
// give a range, a store with garbage in it, an instance that never runs the cron, and that what it stores is exactly what the page's own fold gives.
//   node --test tests/shop-shelf-job.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeShopShelf } from '../worker/src/shop-shelf.js';
import { SHOP, FROM_BLOCK, TOPICS, shelfSnapshot, validSnapshot, foldShelf } from '../dapp/shop/shelf.js';

const w32 = (n) => BigInt(n).toString(16).padStart(64, '0');
const id = (n) => '0x' + SHOP.slice(2) + '00' + '5125' + n.toString(16).padStart(18, '0');
const vanityOf = (n) => '0x' + n.toString(16).padStart(40, '0');
const ta = (a) => '0x' + a.slice(2).padStart(64, '0');
const B = FROM_BLOCK;
const log = (topics, data, block, idx = 0, extra = {}) => ({ address: SHOP, topics, data, blockNumber: '0x' + block.toString(16), logIndex: '0x' + idx.toString(16), removed: false, ...extra });
const listed = (n, nonce, price, block, idx = 0, extra = {}) => log([TOPICS.listed, id(n), ta(vanityOf(n))], '0x' + w32(nonce) + w32(price), block, idx, extra);
const gone = (kind, n, block, idx = 0) => log([TOPICS[kind], id(n)], '0x', block, idx);
const sold = (n, to, buyer, price, block, idx = 0) => log([TOPICS.sold, id(n), ta(to), ta(buyer)], '0x' + w32(price), block, idx);
const A1 = '0x' + '11'.repeat(20), A2 = '0x' + '22'.repeat(20);
const memKv = (init = {}) => { const m = new Map(Object.entries(init)); return { m, puts: 0, get: async (k) => m.get(k) ?? null, put: async function (k, v) { this.puts++; m.set(k, v); } }; };
function chain({ head, logs, refuse = () => false }) {
  const asks = [], heads = { n: 0 };
  return { asks, heads, rpc: async (method, params) => {
    if (method === 'eth_blockNumber') { heads.n++; return '0x' + head().toString(16); }
    if (method === 'eth_getLogs') {
      const q = params[0], from = Number(BigInt(q.fromBlock)), to = Number(BigInt(q.toBlock));
      asks.push([from, to, q.address, q.topics]);
      if (refuse(from, to)) throw new Error('range too wide');
      return logs.filter((l) => { const b = Number(BigInt(l.blockNumber)); return b >= from && b <= to; });
    }
    throw new Error('no ' + method);
  } };
}
const history = [listed(1, 0, 10n, B + 5), listed(2, 1, 20n, B + 6), listed(3, 2, 30n, B + 7), listed(2, 1, 25n, B + 30), gone('unlisted', 3, B + 31), sold(1, A1, A2, 10n, B + 32), listed(4, 3, 40n, B + 60)];
const make = (c, kv = memKv(), extra = {}) => ({ kv, s: makeShopShelf({ kv, rpc: c.rpc, shop: SHOP, fromBlock: FROM_BLOCK, confirm: 12, logSpan: 50, every: 0, ...extra }) });
const stored = (kv) => JSON.parse(kv.m.get('vanity:shelf'));

test('nothing is kept before the first pass: the view is null', async () => {
  const { s } = make(chain({ head: () => B + 100, logs: history }));
  assert.equal(await s.view(), null);
});

test('the first pass reads from the shop\'s first block to the head less the confirmations, in ranges, and keeps what the page\'s own fold gives', async () => {
  const c = chain({ head: () => B + 112, logs: history });
  const { s, kv } = make(c);
  await s.tick();
  const to = B + 100;
  assert.deepEqual(c.asks.map((a) => [a[0], a[1]]), [[B, B + 49], [B + 50, B + 99], [B + 100, B + 100]], 'ranges of the span, from the first block, no gap and no overlap, ending at head - 12');
  for (const a of c.asks) { assert.equal(a[2], SHOP); assert.deepEqual(a[3][0].slice().sort(), Object.values(TOPICS).sort(), 'the shop\'s four events, as one set'); }
  const snap = stored(kv);
  assert.deepEqual(snap, shelfSnapshot(history, to), 'exactly the snapshot the page folds from the same logs');
  assert.ok(validSnapshot(snap));
  assert.deepEqual(snap.listed.map((x) => x.id).sort(), [id(2), id(4)].sort(), '1 sold, 3 unlisted: 2 (relisted at 25) and 4 are for sale');
  assert.equal(snap.listed.find((x) => x.id === id(2)).price, '25');
  assert.equal(snap.sold.length, 1);
  assert.deepEqual(await s.view(), snap);
});

test('a later pass reads only the blocks after the last one, and ends where a read from the start would', async () => {
  let head = B + 112;
  const logs = [...history];
  const c = chain({ head: () => head, logs });
  const { s, kv } = make(c);
  await s.tick();
  c.asks.length = 0;
  await s.tick();
  assert.equal(c.asks.length, 0, 'no new block: no logs asked for');
  logs.push(listed(5, 4, 50n, B + 120), gone('unlisted', 4, B + 125), sold(2, A2, A1, 25n, B + 130));
  head = B + 150;
  await s.tick();
  assert.deepEqual(c.asks.map((a) => [a[0], a[1]]), [[B + 101, B + 138]], 'from the block after the last, to the new head less 12');
  const fresh = make(chain({ head: () => head, logs }));
  await fresh.s.tick();
  assert.deepEqual(stored(kv), stored(fresh.kv), 'the same as reading everything in one go');
  assert.deepEqual(stored(kv).listed.map((x) => x.id), [id(5)].sort(), 'only 5 is left (2 sold, 4 unlisted)');
});

test('a node that will not give a range leaves what came before it, and the next pass goes on from there', async () => {
  let refuse = (from) => from >= B + 50;
  const c = chain({ head: () => B + 112, logs: history, refuse: (f, t) => refuse(f, t) });
  const logLines = [];
  const { s, kv } = make(c, memKv(), { log: (m) => logLines.push(m) });
  await s.tick();
  assert.equal(stored(kv).to, B + 49, 'the first range is kept');
  assert.ok(logLines.some((l) => /not given/.test(l)));
  assert.deepEqual(stored(kv).listed.map((x) => x.id), [id(2)], 'what the first range held: 1 was sold and 3 unlisted inside it, so only 2 (at its relisted price) is left');
  assert.equal(stored(kv).listed[0].price, '25');
  refuse = () => false;
  await s.tick();
  assert.deepEqual(stored(kv), shelfSnapshot(history, B + 100), 'once the node answers, the rest comes in and the result is the whole');
});

test('what is stored is believed only if it is a snapshot of this shop; anything else starts again from the first block', async () => {
  for (const junk of ['not json', '{}', JSON.stringify({ v: 1, shop: '0x' + '00'.repeat(20), to: B + 10, listed: [], sold: [] }), JSON.stringify({ v: 1, shop: SHOP, to: 5, listed: [], sold: [] })]) {
    const c = chain({ head: () => B + 112, logs: history });
    const { s, kv } = make(c, memKv({ 'vanity:shelf': junk }));
    await s.tick();
    assert.equal(c.asks[0][0], FROM_BLOCK, `junk (${junk.slice(0, 20)}) is not built on`);
    assert.deepEqual(stored(kv), shelfSnapshot(history, B + 100));
  }
  // a good one is built on
  const first = chain({ head: () => B + 112, logs: history }), a = make(first);
  await a.s.tick();
  const c = chain({ head: () => B + 112, logs: history }), b = make(c, memKv({ 'vanity:shelf': a.kv.m.get('vanity:shelf') }));
  await b.s.tick();
  assert.equal(c.asks.length, 0, 'a restart goes on from the stored block: nothing to read');
});

test('logs that are not the shop\'s, or that a reorg took back, are not folded in', async () => {
  const logs = [listed(1, 0, 10n, B + 5), listed(2, 1, 20n, B + 6, 0, { removed: true }), listed(3, 2, 30n, B + 7, 0, { address: '0x' + '9'.repeat(40) })];
  const { s, kv } = make(chain({ head: () => B + 112, logs }));
  await s.tick();
  assert.deepEqual(stored(kv).listed.map((x) => x.id), [id(1)], 'only the real one');
});

test('an instance that never runs the cron serves what the store holds, asking again after a while, and keeps what it had when the store goes bad', async () => {
  const kv = memKv(); let t = 1_000_000;
  const writer = make(chain({ head: () => B + 112, logs: history }), kv);
  const reader = makeShopShelf({ kv, rpc: async () => { throw new Error('this instance reads no chain'); }, shop: SHOP, fromBlock: FROM_BLOCK, reread: 15000, now: () => t });
  assert.equal(await reader.view(), null, 'nothing stored yet');
  await writer.s.tick();
  t += 5000;
  assert.equal((await reader.view()), null, 'inside the wait it does not look again');
  t += 15000;
  const v = await reader.view();
  assert.equal(v.to, B + 100, 'after the wait it sees what the cron stored');
  kv.m.set('vanity:shelf', 'garbage'); t += 20000;
  assert.equal((await reader.view()).to, B + 100, 'a store gone bad leaves the copy it has');
  kv.m.set('vanity:shelf', JSON.stringify(shelfSnapshot(history, B + 40))); t += 20000;
  assert.equal((await reader.view()).to, B + 100, 'and an older snapshot does not replace a newer one');
});

test('two ticks at once are one pass', async () => {
  const c = chain({ head: () => B + 112, logs: history });
  const { s } = make(c);
  const [a, b] = [s.tick(), s.tick()];
  await Promise.all([a, b]);
  assert.equal(c.asks.length, 3, 'three ranges, once');
});

test('what the page folds from the stored snapshot is the shelf the shop shows', async () => {
  const { s } = make(chain({ head: () => B + 112, logs: history }));
  await s.tick();
  const snap = await s.view();
  const shelf = foldShelf([...snap.listed.map((x) => ({ topics: [TOPICS.listed, x.id, ta(x.vanity)], data: '0x' + w32(x.nonce) + w32(x.price), blockNumber: '0x' + x.block.toString(16), logIndex: '0x0' }))]);
  assert.deepEqual(shelf.map((x) => [x.id, x.price]).sort(), foldShelf(history).map((x) => [x.id, x.price]).sort());
});

test('once caught up the job waits hours between passes however often the cron calls, and reads nothing inside the wait', async () => {
  const HOUR = 3600 * 1000;
  let t = 5_000_000, head = B + 112;
  const c = chain({ head: () => head, logs: [...history, listed(9, 5, 90n, B + 250)] });
  const { s, kv } = make(c, memKv(), { every: 6 * HOUR, now: () => t });
  await s.tick();
  const reads = c.asks.length, heads = c.heads.n;
  assert.equal(stored(kv).to, B + 100);
  head = B + 300;
  for (let i = 0; i < 12; i++) { t += 5 * 60 * 1000; await s.tick(); }          // an hour of cron ticks, five minutes apart
  assert.equal(c.asks.length, reads, 'no logs asked for inside the wait');
  assert.equal(c.heads.n, heads, 'not even the head: the chain is not touched');
  assert.equal(stored(kv).to, B + 100, 'the stored shelf stands');
  t += 6 * HOUR;
  await s.tick();
  assert.ok(c.asks.length > reads, 'after the wait the next pass reads the new blocks');
  assert.equal(stored(kv).to, B + 288);
  assert.ok(stored(kv).listed.some((x) => x.id === id(9)), 'and has what was listed meanwhile');
});

test('a pass a node cut short does not start the wait: the next tick goes on from there', async () => {
  let t = 5_000_000, refuse = (from) => from >= B + 50;
  const c = chain({ head: () => B + 112, logs: history, refuse: (f, to) => refuse(f, to) });
  const { s, kv } = make(c, memKv(), { every: 6 * 3600 * 1000, now: () => t });
  await s.tick();
  assert.equal(stored(kv).to, B + 49);
  refuse = () => false; t += 5 * 60 * 1000;
  await s.tick();
  assert.equal(stored(kv).to, B + 100, 'five minutes later, not six hours');
});

test('the first pass after a restart is not made to wait', async () => {
  const c1 = chain({ head: () => B + 112, logs: history }), a = make(c1, memKv(), { every: 6 * 3600 * 1000, now: () => 5_000_000 });
  await a.s.tick();
  const c2 = chain({ head: () => B + 212, logs: history }), b = make(c2, memKv({ 'vanity:shelf': a.kv.m.get('vanity:shelf') }), { every: 6 * 3600 * 1000, now: () => 5_000_001 });
  await b.s.tick();
  assert.ok(c2.heads.n > 0 && stored(b.kv).to === B + 200, 'a fresh process looks at the chain at once (the wait is kept in memory only)');
});
