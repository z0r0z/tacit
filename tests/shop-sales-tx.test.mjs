// The sales index keeps each sale's transaction hash (for the card history's `sale`), moves old rows over safely, and writes the KV only when there is something to write.
//   node --test tests/shop-sales-tx.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeShopSales, SOLD, VERSION } from '../worker/src/shop-sales.js';

const SHOP = '0x0000000000013c24454e1172517f8aea9856711f', ZOMBI = '0x000000000000765241e6295cd414deabd647a1a1';
const w = (n) => BigInt(n).toString(16).padStart(64, '0'), ta = (a) => '0x' + a.slice(2).padStart(64, '0');
const E18 = 10n ** 18n, BUYER = '0x' + 'ab'.repeat(20);
const txh = (n) => '0x' + n.toString(16).padStart(64, '0');
const sold = ({ block, idx = 0, id, eth = false, price = E18, tx = block * 100 + idx + 1 }) => ({
  address: SHOP, blockNumber: '0x' + block.toString(16), logIndex: '0x' + idx.toString(16), removed: false, transactionHash: txh(tx),
  topics: [SOLD, '0x' + w(id + 1000), ta(ZOMBI), '0x' + w(id)],
  data: '0x' + w(1) + ta(BUYER).slice(2) + w(eth ? 1 : 0) + w(price) + w(0) + w(1),
});
// a KV that counts its own traffic
const memKv = () => { const m = new Map(); const k = { m, reads: 0, writes: 0, writeBytes: 0, get: async (key) => { k.reads++; return m.get(key) ?? null; }, put: async (key, v) => { k.writes++; k.writeBytes += v.length; m.set(key, v); } }; return k; };
function chain({ head, logs, refuse = () => false }) {
  const c = { head, logs, calls: [], rpc: async (method, params) => {
    c.calls.push(method);
    if (method === 'eth_blockNumber') return '0x' + c.head.toString(16);
    if (method === 'eth_getLogs') { const q = params[0], from = Number(BigInt(q.fromBlock)), to = Number(BigInt(q.toBlock)); if (refuse(from, to)) throw new Error('range too wide'); return c.logs.filter((l) => { const b = Number(BigInt(l.blockNumber)); return b >= from && b <= to; }); }
    if (method === 'eth_getBlockByNumber') return { timestamp: '0x' + (1_800_000_000 + Number(BigInt(params[0]))).toString(16) };
    throw new Error('no ' + method);
  } };
  return c;
}
const make = (c, kv = memKv(), extra = {}) => ({ kv, s: makeShopSales({ kv, rpc: c.rpc, shop: SHOP, fromBlock: 100, confirm: 3, ...extra }) });

test('each sale keeps its transaction hash, compact (64 hex, no 0x), and the buyer is nowhere in the KV or the views', async () => {
  const c = chain({ head: 200, logs: [sold({ block: 120, id: 7, tx: 5 }), sold({ block: 121, id: 8, tx: 6 })] });
  const { s, kv } = make(c); await s.tick();
  const rows = JSON.parse(kv.m.get('shop:sales'));
  assert.equal(rows[0].length, 9);
  assert.equal(rows[0][8], txh(5).slice(2));
  assert.deepEqual(JSON.parse(kv.m.get('shop:sales:state')), { block: 197, v: VERSION, shop: SHOP });   // the state says which shops its block covers
  for (const blob of [kv.m.get('shop:sales'), JSON.stringify(await s.view()), JSON.stringify(await s.rows()), JSON.stringify(await s.ofCard(ZOMBI, 7))]) {
    assert.ok(!/abab/i.test(blob), 'no buyer / recipient');
    assert.ok(!/shielded|recipient|buyer/i.test(blob));
  }
  assert.deepEqual(await s.ofCard(ZOMBI, 7), [{ tx: txh(5), block: 120, logIndex: 0, price: E18.toString(), eth: false }]);
  assert.deepEqual(await s.ofCard(ZOMBI, 999), []);
});

test('a log without a usable hash (not 64 hex digits) is kept with no tx and never joins', async () => {
  const bad = sold({ block: 120, id: 7 }); bad.transactionHash = '0x1234';
  const { s } = make(chain({ head: 200, logs: [bad] })); await s.tick();
  assert.equal((await s.view()).sales.length, 1);
  assert.deepEqual(await s.ofCard(ZOMBI, 7), []);
});

test('old rows (8 fields, state without v) get their hash from one re-read of the blocks they cover; nothing is lost or doubled', async () => {
  const logs = [sold({ block: 110, id: 1, tx: 11 }), sold({ block: 150, id: 2, tx: 12 }), sold({ block: 150, idx: 3, id: 3, tx: 12 })];
  const kv = memKv();
  // what the old code wrote: 8-field rows, a state without v
  kv.m.set('shop:sales', JSON.stringify([[110, 0, 1_800_000_110, ZOMBI, '1', 0, E18.toString(), '0'], [150, 0, 1_800_000_150, ZOMBI, '2', 0, E18.toString(), '0'], [150, 3, 1_800_000_150, ZOMBI, '3', 0, E18.toString(), '0'], [180, 9, 1_800_000_180, ZOMBI, '4', 1, '5', '0']]));
  kv.m.set('shop:sales:state', JSON.stringify({ block: 190 }));
  const c = chain({ head: 200, logs });
  const { s } = make(c, kv); await s.tick();
  const rows = JSON.parse(kv.m.get('shop:sales'));
  assert.equal(rows.length, 4, 'no sale lost');
  assert.deepEqual(rows.map((r) => r[8]), [txh(11).slice(2), txh(12).slice(2), txh(12).slice(2), ''], 'the one not found on chain (reorged away) keeps an empty hash');
  assert.equal(JSON.parse(kv.m.get('shop:sales:state')).v, VERSION);
  assert.equal(JSON.parse(kv.m.get('shop:sales:state')).block, 197, 'and the pass went on to the head');
  assert.equal((await s.view({ limit: 50 })).sales.length, 4);
  assert.deepEqual((await s.ofCard(ZOMBI, 2)).map((x) => x.tx), [txh(12)], 'served from memory at once, not only after a reload');
  // a second tick, or a restart, migrates nothing again and counts nothing twice
  const reads = c.calls.filter((m) => m === 'eth_getLogs').length;
  await s.tick(); const s2 = make(c, kv).s; await s2.tick();
  assert.equal(c.calls.filter((m) => m === 'eth_getLogs').length, reads, 'no second re-read');
  assert.equal((await s2.view({ limit: 50 })).stats.count, 4);
});

test('a row that already has a hash keeps it even if its log is not found on chain any more', async () => {
  const kv = memKv(), keep = 'ab'.repeat(32);
  kv.m.set('shop:sales', JSON.stringify([[110, 0, 1_800_000_110, ZOMBI, '1', 0, E18.toString(), '0', keep], [120, 0, 1_800_000_120, ZOMBI, '2', 0, E18.toString(), '0']]));
  kv.m.set('shop:sales:state', JSON.stringify({ block: 190 }));
  const { s } = make(chain({ head: 200, logs: [sold({ block: 120, id: 2, tx: 9 })] }), kv); await s.tick();
  assert.deepEqual(JSON.parse(kv.m.get('shop:sales')).map((r) => r[8]), [keep, txh(9).slice(2)]);
});

test('the totals of one ask are added up once per set of rows', async () => {
  const { s } = make(chain({ head: 200, logs: [sold({ block: 120, id: 1 })] })); await s.tick();
  const a = await s.view({ c: ZOMBI }), b = await s.view({ c: ZOMBI, limit: 3 });
  assert.equal(a.stats, b.stats);
});

test('a migration whose node refuses a range writes nothing and finishes on a later tick', async () => {
  const kv = memKv();
  kv.m.set('shop:sales', JSON.stringify([[110, 0, 1_800_000_110, ZOMBI, '1', 0, E18.toString(), '0']]));
  kv.m.set('shop:sales:state', JSON.stringify({ block: 190 }));
  let refuse = true;
  const c = chain({ head: 200, logs: [sold({ block: 110, id: 1, tx: 11 })], refuse: () => refuse });
  const { s } = make(c, kv); await s.tick();
  assert.equal(kv.writes, 0, 'nothing written half way');
  assert.equal(JSON.parse(kv.m.get('shop:sales'))[0].length, 8);
  assert.equal((await s.view()).sales.length, 1, 'the old rows are still served');
  refuse = false; await s.tick();
  assert.equal(JSON.parse(kv.m.get('shop:sales'))[0][8], txh(11).slice(2));
});

test('a crash between the two migration writes (rows patched, state not) is repaired by the next pass without doubling', async () => {
  const kv = memKv();
  kv.m.set('shop:sales', JSON.stringify([[110, 0, 1_800_000_110, ZOMBI, '1', 0, E18.toString(), '0', txh(11).slice(2)]]));
  kv.m.set('shop:sales:state', JSON.stringify({ block: 190 }));
  const { s } = make(chain({ head: 200, logs: [sold({ block: 110, id: 1, tx: 11 })] }), kv); await s.tick();
  assert.equal(JSON.parse(kv.m.get('shop:sales')).length, 1);
  assert.equal(JSON.parse(kv.m.get('shop:sales:state')).v, VERSION);
});

test('a range read again after a restart does not double the sales it holds', async () => {
  const kv = memKv();
  const logs = [sold({ block: 150, id: 1 }), sold({ block: 150, idx: 1, id: 2 })];
  const c = chain({ head: 200, logs });
  await make(c, kv).s.tick();
  kv.m.set('shop:sales:state', JSON.stringify({ block: 140, v: VERSION }));       // the state write was lost
  const { s } = make(c, kv); await s.tick();
  assert.equal(JSON.parse(kv.m.get('shop:sales')).length, 2);
  assert.equal((await s.view()).stats.count, 2);
});

test('KV traffic: the big sales value is written only when a sale came in, the state each moving tick, and a request reads nothing inside the ttl', async () => {
  const logs = Array.from({ length: 300 }, (_, i) => sold({ block: 110 + (i % 50), idx: Math.floor(i / 50), id: i }));
  const c = chain({ head: 200, logs });
  let t = 1_000_000;
  const { s, kv } = make(c, memKv(), { now: () => t });
  await s.tick();
  const bigAfterFirst = kv.writes;
  for (let i = 0; i < 5; i++) { c.head += 5; await s.tick(); }                    // five ticks, new blocks, no new sale
  assert.equal(kv.writes - bigAfterFirst, 5, 'one small state write per tick, no rewrite of the sales');
  const r0 = kv.reads;
  for (let i = 0; i < 50; i++) await s.view({ c: ZOMBI });
  assert.equal(kv.reads, r0, 'requests inside the ttl read no KV');
  t += 31_000; await s.view(); assert.equal(kv.reads - r0, 1, 'after the ttl the state is read (the rows only if the state moved)');
  c.logs.push(sold({ block: 250, id: 999 })); c.head = 300; const w0 = kv.writes; await s.tick();
  assert.equal(kv.writes - w0, 2, 'a new sale writes the rows and the state');
});

test('a second isolate takes over rows another one wrote (the state moved), not before', async () => {
  const kv = memKv(); let t = 1_000_000;
  const logs = [sold({ block: 120, id: 1 })];
  const c = chain({ head: 200, logs });
  const reader = make(c, kv, { now: () => t }).s;
  assert.equal(await reader.view(), null, 'nothing yet');
  const writer = make(c, kv).s; await writer.tick();
  t += 31_000;
  assert.equal((await reader.view()).sales.length, 1);
  c.logs.push(sold({ block: 210, id: 2 })); c.head = 220; await writer.tick();
  t += 31_000;
  assert.equal((await reader.view()).sales.length, 2);
});
