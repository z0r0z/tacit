// The shop shelf's snapshot (dapp/shop/shelf.js: shelfSnapshot, validSnapshot, logsFromSnapshot) and the tool that writes it (tools/vanity-shop-snapshot.mjs)
//   node --test tests/vanity-shop-snapshot.test.mjs
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { SHOP, FROM_BLOCK, TOPICS, foldShelf, sortShelf, soldTo, shelfSnapshot, validSnapshot, logsFromSnapshot, listingsData } from '../dapp/shop/shelf.js';
import { makeRpc, readLogs, buildSnapshot, checkSnapshot } from '../tools/vanity-shop-snapshot.mjs';

const w32 = (n) => BigInt(n).toString(16).padStart(64, '0');
const id = (n) => '0x' + SHOP.slice(2) + '00' + '5125' + n.toString(16).padStart(18, '0');
const vanityOf = (n) => '0x' + n.toString(16).padStart(40, '0');
const topicAddr = (a) => '0x' + a.slice(2).padStart(64, '0');
const B = FROM_BLOCK;
const listed = (n, nonce, price, block, idx = 0) => ({ topics: [TOPICS.listed, id(n), topicAddr(vanityOf(n))], data: '0x' + w32(nonce) + w32(price), blockNumber: '0x' + block.toString(16), logIndex: '0x' + idx.toString(16) });
const gone = (kind, n, block, idx = 0) => ({ topics: [TOPICS[kind], id(n)], data: '0x', blockNumber: '0x' + block.toString(16), logIndex: '0x' + idx.toString(16) });
const sold = (n, to, buyer, price, block, idx = 0) => ({ topics: [TOPICS.sold, id(n), topicAddr(to), topicAddr(buyer)], data: '0x' + w32(price), blockNumber: '0x' + block.toString(16), logIndex: '0x' + idx.toString(16) });
const A1 = '0x' + '11'.repeat(20), A2 = '0x' + '22'.repeat(20);
const key = (shelf) => JSON.stringify(sortShelf(shelf).map((x) => ({ ...x, price: x.price.toString() })));

// listed 1..6; 2 relisted dearer; 3 unlisted; 4 sold; 5 kept; 6 stays; all before the snapshot block, and 7 listed after it
const history = [
  listed(1, 0, 10n, B + 1), listed(2, 1, 20n, B + 1, 1), listed(3, 2, 30n, B + 2), listed(4, 3, 40n, B + 2, 1), listed(5, 4, 50n, B + 3), listed(6, 5, 60n, B + 3, 1),
  listed(2, 1, 25n, B + 10), gone('unlisted', 3, B + 11), sold(4, A1, A2, 40n, B + 12), gone('kept', 5, B + 13),
];
const TO = B + 100;
const later = [listed(7, 6, 70n, TO + 5), gone('unlisted', 1, TO + 6), sold(6, A2, A1, 60n, TO + 7)];

test('a snapshot keeps what is for sale and every sale, and nothing else, in a fixed order', () => {
  const s = shelfSnapshot(history, TO);
  assert.equal(s.v, 1); assert.equal(s.shop, SHOP); assert.equal(s.to, TO);
  assert.deepEqual(s.listed.map((x) => x.id), [id(1), id(2), id(6)].sort(), 'ids 3 (unlisted), 4 (sold) and 5 (kept) are gone');
  assert.equal(s.listed.find((x) => x.id === id(2)).price, '25', 'the last listing stands');
  assert.equal(s.listed.find((x) => x.id === id(2)).block, B + 10);
  assert.equal(s.sold.length, 1); assert.equal(s.sold[0].topics[1], id(4));
  assert.deepEqual(shelfSnapshot([...history].reverse(), TO), s, 'the order the logs arrive in does not matter');
  assert.deepEqual(validSnapshot(JSON.parse(JSON.stringify(s))), s, 'it survives JSON, and the page accepts it');
});

test('the logs a snapshot stands for fold to the same shelf, and the same sales, as the logs themselves', () => {
  const s = shelfSnapshot(history, TO), back = logsFromSnapshot(s);
  assert.equal(key(foldShelf(back)), key(foldShelf(history)));
  assert.deepEqual(soldTo(back, A2), soldTo(history, A2));
  // blocks after the snapshot read on top of it give what the whole history gives
  assert.equal(key(foldShelf([...back, ...later])), key(foldShelf([...history, ...later])));
  assert.deepEqual(soldTo([...back, ...later], A1), soldTo([...history, ...later], A1));
  // and a snapshot of the whole thing, made from a snapshot and the new blocks, equals one made from everything
  const to2 = TO + 50;
  assert.deepEqual(shelfSnapshot([...back, ...later], to2), shelfSnapshot([...history, ...later], to2));
});

test('a log after the snapshot block is not in it', () => {
  const s = shelfSnapshot([...history, ...later], TO);
  assert.ok(!s.listed.some((x) => x.id === id(7)), 'id 7 was listed after the block');
  assert.ok(s.listed.some((x) => x.id === id(1)), 'id 1 was still listed at the block');
  assert.equal(s.sold.length, 1);
});

test('a snapshot that is not well formed is refused whole', () => {
  const good = () => JSON.parse(JSON.stringify(shelfSnapshot(history, TO)));
  assert.ok(validSnapshot(good()));
  const bad = (f) => { const s = good(); f(s); return validSnapshot(s); };
  assert.equal(validSnapshot(null), null); assert.equal(validSnapshot('x'), null); assert.equal(validSnapshot({}), null);
  assert.equal(bad((s) => { s.v = 2; }), null, 'another version');
  assert.equal(bad((s) => { s.shop = '0x' + '00'.repeat(20); }), null, 'another shop');
  assert.equal(bad((s) => { s.to = FROM_BLOCK - 2; }), null, 'a block before the shop existed');
  assert.equal(bad((s) => { s.to = 1.5; }), null);
  assert.equal(bad((s) => { s.listed[0].price = '0'; }), null, 'a zero price is not a listing');
  assert.equal(bad((s) => { s.listed[0].price = '-5'; }), null);
  assert.equal(bad((s) => { s.listed[0].price = '1e18'; }), null);
  assert.equal(bad((s) => { s.listed[0].nonce = 255; }), null, 'the shop never lists nonce 255');
  assert.equal(bad((s) => { s.listed[0].id = '0x12'; }), null);
  assert.equal(bad((s) => { s.listed[0].vanity = 'nope'; }), null);
  assert.equal(bad((s) => { s.listed[0].block = TO + 1; }), null, 'a listing after the snapshot block');
  assert.equal(bad((s) => { s.listed[1].id = s.listed[0].id; }), null, 'an id twice');
  assert.equal(bad((s) => { s.sold[0].topics[0] = TOPICS.listed; }), null, 'a sale that is not a Sold event');
  assert.equal(bad((s) => { s.sold[0].topics.pop(); }), null);
  assert.equal(bad((s) => { s.sold[0].blockNumber = 'zz'; }), null);
  assert.equal(bad((s) => { s.listed = new Array(5001).fill(s.listed[0]); }), null, 'too many to be the shop\'s');
  assert.equal(bad((s) => { s.sold = {}; }), null);
});

// ── the tool ──
// a node holding `logs`, answering eth_blockNumber and eth_getLogs, refusing a range longer than `max` blocks the way a public node does
const fakeNode = (logs, head, max = Infinity) => {
  const calls = [];
  const rpc = async (method, params) => {
    calls.push({ method, params });
    if (method === 'eth_blockNumber') return '0x' + head.toString(16);
    if (method === 'eth_getLogs') {
      const f = Number(BigInt(params[0].fromBlock)), t = Number(BigInt(params[0].toBlock));
      if (t - f + 1 > max) throw Object.assign(new Error('eth_getLogs: range too large'), { rpcError: true });
      return logs.filter((l) => { const b = Number(BigInt(l.blockNumber)); return b >= f && b <= t; });
    }
    throw new Error('unexpected ' + method);
  };
  return { rpc, calls };
};

test('the tool reads from the shop\'s first block, to the head less the lag, and gets what the logs fold to', async () => {
  const all = [...history, ...later], head = TO + 64;
  const { rpc, calls } = fakeNode(all, head);
  const s = await buildSnapshot({ rpc, lag: 64, chunk: 40 });
  assert.equal(s.to, TO);
  assert.deepEqual(s, shelfSnapshot(all, TO));
  const reads = calls.filter((c) => c.method === 'eth_getLogs').map((c) => [Number(BigInt(c.params[0].fromBlock)), Number(BigInt(c.params[0].toBlock))]);
  assert.equal(reads[0][0], FROM_BLOCK); assert.equal(reads.at(-1)[1], TO);
  for (let i = 1; i < reads.length; i++) assert.equal(reads[i][0], reads[i - 1][1] + 1, 'no gap and no overlap between ranges');
  for (const c of calls.filter((x) => x.method === 'eth_getLogs')) { assert.equal(c.params[0].address, SHOP); assert.deepEqual(c.params[0].topics[0].slice().sort(), Object.values(TOPICS).sort()); }
});

test('an update reads only the blocks after the last snapshot, and equals a fresh read', async () => {
  const all = [...history, ...later];
  const first = await buildSnapshot({ rpc: fakeNode(all, TO + 64).rpc, lag: 64 });
  const head2 = TO + 64 + 30;
  const { rpc, calls } = fakeNode(all, head2);
  const second = await buildSnapshot({ rpc, prev: first, lag: 64 });
  assert.equal(second.to, TO + 30);
  assert.equal(Number(BigInt(calls.find((c) => c.method === 'eth_getLogs').params[0].fromBlock)), first.to + 1);
  assert.deepEqual(second, shelfSnapshot(all, TO + 30));
  assert.deepEqual(await buildSnapshot({ rpc: fakeNode(all, head2).rpc, prev: second, lag: 64 }), second, 'nothing new: the same snapshot, no logs read');
  const idle = fakeNode(all, head2); await buildSnapshot({ rpc: idle.rpc, prev: second, lag: 64 });
  assert.equal(idle.calls.filter((c) => c.method === 'eth_getLogs').length, 0);
});

test('a node that refuses a long range is asked for half of it, and the result is the same', async () => {
  const all = [...history, ...later];
  const { rpc, calls } = fakeNode(all, TO + 64, 100);
  const s = await buildSnapshot({ rpc, lag: 64, chunk: 9999 });
  assert.deepEqual(s, shelfSnapshot(all, TO));
  const spans = calls.filter((c) => c.method === 'eth_getLogs').map((c) => Number(BigInt(c.params[0].toBlock)) - Number(BigInt(c.params[0].fromBlock)) + 1);
  assert.ok(spans[0] > 100, 'the first ask was the long range, which the node refused');
  assert.ok(spans.filter((n) => n <= 100).length >= 2, 'it was then asked for shorter ones');
  assert.equal((await readLogs(fakeNode(all, TO, 100).rpc, FROM_BLOCK, TO, 9999)).length, all.filter((l) => Number(BigInt(l.blockNumber)) <= TO).length, 'every log came back once');
});

test('a range the node keeps refusing, down to a few blocks, fails the run, and an outage is not answered by splitting ranges', async () => {
  await assert.rejects(readLogs(fakeNode(history, TO, 10).rpc, FROM_BLOCK, FROM_BLOCK + 5000, 9999), /range too large/);
  let n = 0;
  const flaky = async () => { n++; throw new Error('eth_getLogs: no usable reply from the node (x)'); };
  await assert.rejects(readLogs(flaky, FROM_BLOCK, FROM_BLOCK + 5000, 9999));
  assert.equal(n, 1, 'one failed read, not a tree of them');
});

test('a reply that is not JSON is tried again, and gives up after a few tries', async () => {
  const waits = [];
  let n = 0;
  const html = { json: async () => { throw new SyntaxError('Unexpected token <'); } };
  const ok = { json: async () => ({ result: '0x1234' }) };
  const rpc = makeRpc('http://node', async () => (++n < 3 ? html : ok), async (ms) => { waits.push(ms); });
  assert.equal(await rpc('eth_blockNumber', []), '0x1234'); assert.equal(n, 3); assert.deepEqual(waits, [1500, 3000]);
  let m = 0;
  await assert.rejects(makeRpc('http://node', async () => { m++; return html; }, async () => {})('eth_blockNumber', []), /no usable reply/);
  assert.equal(m, 5);
  // a node's own error is not retried
  let k = 0;
  await assert.rejects(makeRpc('http://node', async () => { k++; return { json: async () => ({ error: { message: 'range too large' } }) }; }, async () => {})('eth_getLogs', []), (e) => e.rpcError === true && /range too large/.test(e.message));
  assert.equal(k, 1);
});

test('the check compares each listing with the shop at the snapshot block and names the ones that differ', async () => {
  const s = shelfSnapshot(history, TO);
  const shop = new Map(s.listed.map((x) => [x.id, { price: BigInt(x.price), nonce: x.nonce }]));
  const asked = [];
  const rpc = async (method, params) => {
    assert.equal(method, 'eth_call'); asked.push(params[1]);
    const call = params[0]; assert.equal(call.to, SHOP);
    const l = shop.get(s.listed.find((x) => listingsData(x.id) === call.data).id);
    return '0x' + w32(l.price) + w32(l.nonce);
  };
  assert.deepEqual(await checkSnapshot(rpc, s), []);
  assert.ok(asked.every((t) => t === '0x' + TO.toString(16)), 'asked at the snapshot block, not the head');
  shop.set(id(2), { price: 26n, nonce: 1 }); shop.set(id(6), { price: 60n, nonce: 9 });
  assert.deepEqual((await checkSnapshot(rpc, s)).sort(), [id(2), id(6)].sort());
});

test('the file the site serves is one the page takes, and is not behind the shop\'s first block', () => {
  const s = JSON.parse(readFileSync(new URL('../dapp/shop/shelf-snapshot.json', import.meta.url), 'utf8'));
  assert.ok(validSnapshot(s), 'dapp/shop/shelf-snapshot.json is a snapshot the page accepts');
  assert.ok(s.to > FROM_BLOCK && s.listed.length > 0);
  assert.deepEqual(shelfSnapshot(logsFromSnapshot(s), s.to), s, 'folding it again changes nothing');
});
