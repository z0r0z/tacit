// A card's ownership history (worker/src/nft-history.js): the node's Transfer logs made whole and ordered, only supported collections, ranges, what is read once and kept, the
// newest blocks, the listed cards read together, and failures.
//   node --test tests/nft-history.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rowsOf, withSales, makeNftHistory, TRANSFER } from '../worker/src/nft-history.js';

const C = '0x5af0d9827e0c53e4799bb226655a1de152a425a5', D = '0x000000000000765241e6295cd414deabd647a1a1', Z = '0x' + '0'.repeat(40);
const a = (n) => '0x' + String(n).padStart(40, '0'), tx = (n) => '0x' + String(n).padStart(64, '0'), topic = (h) => '0x' + String(h).replace(/^0x/, '').padStart(64, '0');
const hx = (n) => '0x' + n.toString(16), timeOf = (block) => 1_700_000_000 + block * 12;
const log = (block, from, to, n, { id = 1n, c = C, i = 0, ...x } = {}) => ({ address: c, topics: [TRANSFER, topic(from), topic(to), topic(BigInt(id).toString(16))], data: '0x', blockNumber: hx(block), logIndex: hx(i), transactionHash: tx(n), blockTimestamp: hx(timeOf(block)), removed: false, ...x });

// A node that keeps `logs`, answers ranges of at most `max` blocks from `first` on, and counts what it is asked
function node({ logs = [], head = 1000, max = 100, first = 0, times = true } = {}) {
  const s = { logs, head, max, first, asked: [], down: false, blocks: 0 };
  s.rpc = async (m, p) => {
    if (s.down) throw new Error('HTTP 503');
    if (m === 'eth_blockNumber') return hx(s.head);
    if (m === 'eth_getBlockByNumber') { s.blocks++; return { timestamp: hx(timeOf(Number(p[0]))) }; }
    assert.equal(m, 'eth_getLogs');
    const [{ address, fromBlock, toBlock, topics }] = p, from = Number(fromBlock), to = Number(toBlock);
    if (to - from + 1 > s.max) throw new Error(`query exceeds max block range ${s.max}`);
    if (from < s.first) throw new Error(`eth_getLogs history on this node starts at block ${s.first}`);
    s.asked.push({ address, from, to, ids: topics[3].map((t) => BigInt(t).toString()) });
    return s.logs.filter((l) => l.address === address && Number(l.blockNumber) >= from && Number(l.blockNumber) <= to && topics[3].includes(l.topics[3])).map((l) => (times ? l : { ...l, blockTimestamp: undefined }));
  };
  return s;
}
const make = (n, o = {}) => makeNftHistory({ rpc: n.rpc, sets: [{ address: C, deployBlock: 500 }], floor: 0, span: 100, waitMs: 2000, sleep: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 20))), ...o });

test('rowsOf: oldest first by block then log index, mint and burn named, each id apart; what is not whole is left out', () => {
  const r = rowsOf([log(30, a(2), a(3), 3), log(10, Z, a(2), 1), log(30, a(3), Z, 4, { i: 2 }), log(20, Z, a(9), 5, { id: 7n }), { blockNumber: '0x5' }, log(40, a(1), a(2), 6, { removed: true }), log(41, a(1), a(2), 6, { c: D }), log(42, a(1), a(2), 6, { transactionHash: '0x12' })], C);
  assert.deepEqual(r.get('1').map((x) => [x.block, x.kind]), [[10, 'mint'], [30, 'transfer'], [30, 'burn']]);
  assert.equal(r.get('1')[0].to, a(2)); assert.equal(r.get('1')[0].tx, tx(1)); assert.equal(r.get('1')[0].at, timeOf(10));
  assert.deepEqual([...r.keys()].sort(), ['1', '7']);
  assert.equal(rowsOf(null, C).size, 0);
});
test('only a collection the shop sells and an id that fits a uint256 are asked about', async () => {
  const n = node(), h = make(n);
  assert.equal((await h(a(9), '1')).status, 400);
  for (const id of ['1x', '', '1'.repeat(79), String(1n << 256n)]) assert.equal((await h(C, id)).status, 400);
  assert.equal(n.asked.length, 0);
});
test('a card is read from its collection\'s deploy block to the head in ranges the node allows, once; then only the blocks since', async () => {
  const n = node({ logs: [log(510, Z, a(2), 1), log(700, a(2), a(3), 2)] }); let t = 1e6;
  const h = make(n, { now: () => t });
  const r = await h(C.toUpperCase().replace('0X', '0x'), '1');
  assert.equal(r.ok, true); assert.equal(r.more, false); assert.deepEqual(r.transfers.map((x) => x.kind), ['mint', 'transfer']);
  assert.deepEqual(Object.keys(r.transfers[0]).sort(), ['at', 'block', 'from', 'kind', 'to', 'tx']);
  assert.equal(Math.min(...n.asked.map((x) => x.from)), 500); assert.equal(Math.max(...n.asked.map((x) => x.to)), 1000);
  const before = n.asked.length;
  await h(C, '1'); assert.equal(n.asked.length, before, 'asked again within the ttl: nothing is read');
  t += 60000; n.head = 1010; n.logs.push(log(1005, a(3), a(4), 3));
  assert.equal((await h(C, '1')).transfers.at(-1).to, a(4));
  assert.equal(n.asked.length, before + 1); assert.ok(n.asked.at(-1).from >= 990, 'only the newest blocks');
});
test('a transfer in the last blocks shows at once, and one taken back by a reorg goes away', async () => {
  const n = node({ logs: [log(510, Z, a(2), 1), log(999, a(2), a(3), 2)] }); let t = 1e6;
  const h = make(n, { now: () => t });
  assert.equal((await h(C, '1')).transfers.length, 2);
  n.logs.pop(); n.head = 1001; t += 60000;
  assert.equal((await h(C, '1')).transfers.length, 1);
});
test('a card older than what the node keeps says so, with the time the record starts; one whose mint is in it does not', async () => {
  const n = node({ logs: [log(700, a(2), a(3), 2), log(710, Z, a(5), 3, { id: 9n })], first: 600 }), h = make(n, { sets: [{ address: C }], floor: 600 });
  const r = await h(C, '1'); assert.equal(r.more, true); assert.equal(r.since, timeOf(600)); assert.equal(r.transfers.length, 1);
  const y = await h(C, '9'); assert.equal(y.more, false); assert.ok(!('since' in y));
  const none = await h(C, '3'); assert.equal(none.ok, true); assert.deepEqual(none.transfers, []); assert.equal(none.more, true);
});
test('a node that has dropped more of its oldest blocks is read from where it starts', async () => {
  const n = node({ logs: [log(700, a(2), a(3), 2)], first: 650 }), h = make(n, { sets: [{ address: C }], floor: 500 });
  const r = await h(C, '1'); assert.equal(r.ok, true); assert.equal(r.transfers.length, 1); assert.equal(r.more, true);
});
test('a node that gives no times with its logs is asked for the blocks\'', async () => {
  const n = node({ logs: [log(510, Z, a(2), 1)], times: false }), h = make(n);
  assert.equal((await h(C, '1')).transfers[0].at, timeOf(510)); assert.equal(n.blocks, 1);
});
test('a slow read answers `pending` and is there next time; cards asked for meanwhile share its queries', async () => {
  const n = node({ logs: [log(510, Z, a(2), 1), log(520, Z, a(3), 2, { id: 2n })] }); let open; const gate = new Promise((r) => { open = r; });
  const slow = async (m, p) => { if (m === 'eth_getLogs') await gate; return n.rpc(m, p); };
  const h = make(n, { rpc: slow, waitMs: 1 });
  const r = await h(C, '1'); assert.deepEqual([r.ok, r.pending, r.transfers.length], [true, true, 0]);
  await Promise.all([h(C, '2'), h(C, '3')]);
  open(); await h._idle();
  assert.equal((await h(C, '1')).transfers[0].kind, 'mint'); assert.equal((await h(C, '2')).transfers[0].to, a(3));
  assert.ok(n.asked.some((x) => x.ids.join() === '2,3'), 'the two asked for during the first read went together');
});
test('a node that fails is a 502 and is not kept; a card already read is still answered', async () => {
  const n = node({ logs: [log(510, Z, a(2), 1)] }); let t = 1e6;
  const h = make(n, { now: () => t });
  n.down = true; assert.equal((await h(C, '1')).status, 502);
  n.down = false; assert.equal((await h(C, '1')).transfers.length, 1);
  n.down = true; t += 60000; const r = await h(C, '1'); assert.equal(r.ok, true); assert.equal(r.transfers.length, 1);
});
test('the cron reads the listed cards of a collection together, keeps them, and starts from the kept copy', async () => {
  const store = new Map(), kv = { get: async (k) => store.get(k) || null, put: async (k, v) => { store.set(k, v); } };
  const n = node({ logs: [log(510, Z, a(2), 1), log(520, Z, a(3), 2, { id: 2n }), log(530, Z, a(4), 3, { id: 3n })] }), listed = async () => [{ collection: C, tokenId: '1' }, { collection: C, tokenId: '2' }, { collection: a(9), tokenId: '5' }];
  const h = make(n, { kv, listed });
  await h.tick(); await h._idle(); await new Promise((r) => setTimeout(r, 5));
  assert.ok(n.asked.every((x) => x.address === C && x.ids.join() === '1,2'), 'one set of queries for both, none for a collection the shop does not sell');
  const k = JSON.parse(store.get('nft:hist')); assert.deepEqual(Object.keys(k.cards), [`${C}:1`, `${C}:2`]);
  const m = node({ logs: n.logs, head: 1040 }), h2 = make(m, { kv, listed });
  assert.equal((await h2(C, '2')).transfers[0].to, a(3));
  assert.ok(m.asked.every((x) => x.from > 990), 'after a restart only the blocks since are read');
  n.head = 1003; n.logs.push(log(1000, a(2), a(7), 9)); await h.tick();
  assert.equal(JSON.parse(store.get('nft:hist')).cards[`${C}:1`][1].length, 2, 'a new transfer is kept');
});
test('a card asked for does not wait behind the listed ones', async () => {
  const n = node({ logs: [log(510, Z, a(2), 1, { id: 5n })] }); let open; const gate = new Promise((r) => { open = r; });
  const rpc = async (m, p) => { if (m === 'eth_getLogs' && p[0].topics[3].length > 1) await gate; return n.rpc(m, p); };
  const h = make(n, { rpc, listed: async () => [{ collection: C, tokenId: '1' }, { collection: C, tokenId: '2' }] });
  await h.tick();
  assert.equal((await h(C, '5')).transfers.length, 1); open(); await h._idle();
});
test('a vanity-market id (77 digits) is asked about whole', async () => {
  const BIG = '30942105482079741952279365847530942105482079741952279365847512343094210548207', n = node({ logs: [log(510, Z, a(2), 1, { id: BigInt(BIG) })] });
  const r = await make(n)(C, BIG); assert.equal(r.transfers.length, 1); assert.deepEqual(n.asked[0].ids, [BIG]);
});

// ---- the shop's sales put on a card's transfers (withSales)
const rows = (...l) => (rowsOf(l, C).get('1') || []).map(({ i, ...x }) => x);
test('a transfer in a sale transaction gets `sale: { price, eth, via }`; the others have no `sale` key', () => {
  const t = rows(log(10, Z, a(2), 1), log(20, a(2), a(3), 2), log(30, a(3), a(4), 3));
  const r = withSales(t, [{ tx: tx(2), price: '5000', eth: true }]);
  assert.deepEqual(r[1].sale, { price: '5000', eth: true, via: 'shop' });
  assert.ok(!('sale' in r[0]) && !('sale' in r[2]));
  assert.ok(!('sale' in t[1]), 'the input is not changed');
});
test('a mint or burn in the same transaction is never marked; no sales leaves the rows as they were', () => {
  const t = rows(log(10, Z, a(2), 1));
  assert.equal(withSales(t, [{ tx: tx(1), price: '1', eth: false }])[0].sale, undefined);
  assert.equal(withSales(t, []), t); assert.equal(withSales(t, null), t);
});
test('two sales of one card in one transaction go to its two transfers in order; a third transfer has none', () => {
  const t = rows(log(10, a(1), a(2), 7, { i: 1 }), log(10, a(2), a(1), 7, { i: 2 }), log(10, a(1), a(5), 7, { i: 3 }));
  const r = withSales(t, [{ tx: tx(7), price: '10', eth: false }, { tx: tx(7), price: '20', eth: true }]);
  assert.deepEqual(r.map((x) => x.sale?.price), ['10', '20', undefined]); assert.equal(r[1].sale.eth, true);
});
test('history() joins the sales per request: a sale that came in later is on the kept rows, and a failing lookup leaves them plain', async () => {
  let known = [{ tx: tx(2), price: '99', eth: false }];
  const n = node({ logs: [log(510, Z, a(2), 1), log(520, a(2), a(171), 2)] }), h = make(n, { sales: async (c, id) => { assert.equal(c, C); assert.equal(id, '1'); return known; } });
  assert.equal((await h(C, '1')).transfers[1].sale.price, '99');
  const before = n.asked.length; known = [];
  assert.equal((await h(C, '1')).transfers[1].sale, undefined); assert.equal(n.asked.length, before);
  assert.equal((await make(n, { sales: async () => { throw new Error('x'); } })(C, '1')).transfers[1].sale, undefined);
});
