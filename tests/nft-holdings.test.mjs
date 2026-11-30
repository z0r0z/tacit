// Who holds each card (worker/src/nft-holdings.js): a collection replayed from its Transfer logs, one read from a snapshot then followed, the order logs are taken in,
// mints and burns, a log range the node refuses (kept for the next tick), and a wallet's lookup.
//   node --test tests/nft-holdings.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeNftHoldings, TRANSFER } from '../worker/src/nft-holdings.js';

const w = (n) => BigInt(n).toString(16).padStart(64, '0');
const ta = (a) => '0x' + a.slice(2).toLowerCase().padStart(64, '0');
const ZERO = '0x0000000000000000000000000000000000000000', A = '0x' + 'a'.repeat(40), B = '0x' + 'b'.repeat(40), C = '0x' + 'c'.repeat(40);
const log = (from, to, id, block, idx = 0) => ({ topics: [TRANSFER, ta(from), ta(to), '0x' + w(id)], blockNumber: '0x' + block.toString(16), logIndex: '0x' + idx.toString(16) });
const memKv = () => { const m = new Map(); return { m, get: async (k) => m.get(k) ?? null, put: async (k, v) => { m.set(k, v); } }; };
const SET_LOGS = { key: 'z', address: '0x' + '1'.repeat(40), deployBlock: 100 };
const SET_SNAP = { key: 'g', address: '0x' + '2'.repeat(40), ids: [0, 3] };

// a node: a head, logs by block, owners for the snapshot (an aggregate3 answer built for the ids asked), and ranges it refuses
function node({ head, logs = [], owners = {}, refuse = () => false }) {
  const calls = [];
  const rpc = async (method, params) => {
    calls.push(method);
    if (method === 'eth_blockNumber') return '0x' + head.toString(16);
    if (method === 'eth_getLogs') {
      const q = params[0], from = Number(BigInt(q.fromBlock)), to = Number(BigInt(q.toBlock));
      if (refuse(from, to)) throw new Error('range too wide');
      return logs.filter((l) => l.address === q.address && Number(BigInt(l.blockNumber)) >= from && Number(BigInt(l.blockNumber)) <= to);
    }
    if (method === 'eth_call') {
      const data = params[0].data.slice(10), n = Number(BigInt('0x' + data.slice(64, 128)));
      const ids = [];
      for (let i = 0; i < n; i++) { const off = Number(BigInt('0x' + data.slice(128 + 64 * i, 192 + 64 * i))) * 2; const body = data.slice(128 + off); ids.push(Number(BigInt('0x' + body.slice(64 * 4 + 8, 64 * 4 + 8 + 64)))); }
      let head2 = '', tail = '', off = n * 32;
      for (const id of ids) { const o = owners[id]; const r = o ? w(1) + w(64) + w(32) + w(BigInt(o)) : w(0) + w(64) + w(0); head2 += w(off); tail += r; off += r.length / 2; }
      return '0x' + w(32) + w(n) + head2 + tail;
    }
    throw new Error('no ' + method);
  };
  return { rpc, calls };
}

test('a collection whose history the node keeps is replayed from its deploy block, in log order, mints and burns included', async () => {
  const logs = [log(ZERO, A, 1, 101), log(ZERO, A, 2, 101, 1), log(A, B, 1, 105), log(B, C, 1, 105, 3), log(A, ZERO, 2, 107), log(ZERO, B, 1000001, 108)].map((l) => ({ ...l, address: SET_LOGS.address }));
  const n = node({ head: 120, logs: [...logs].reverse() });
  const h = makeNftHoldings({ kv: memKv(), rpc: n.rpc, sets: [SET_LOGS], confirm: 3 });
  await h.tick();
  assert.deepEqual((await h.holdings(C)).cards.map((c) => c.tokenId), ['1'], 'id 1 went A -> B -> C (the same block, by log index)');
  assert.deepEqual((await h.holdings(B)).cards.map((c) => c.tokenId), ['1000001'], 'a Zorgified mint');
  assert.deepEqual((await h.holdings(A)).cards, [], 'id 2 was burned');
  assert.equal((await h.holdings(A)).blocks.z, 117, 'a few blocks under the head');
});

test('an older collection starts from a snapshot of its owners, then follows its logs', async () => {
  const cfg = { head: 500, owners: { 0: A, 2: B, 3: A }, logs: [{ ...log(A, C, 3, 499), address: SET_SNAP.address }] };
  const h = makeNftHoldings({ kv: memKv(), rpc: (m, p) => node(cfg).rpc(m, p), sets: [SET_SNAP], confirm: 3, batch: 2 });
  await h.tick();
  assert.deepEqual((await h.holdings(A)).cards.map((c) => c.tokenId), ['0', '3'], 'the snapshot at block 497: A holds 0 and 3 (the transfer at 499 is above the confirmed head)');
  assert.deepEqual((await h.holdings(B)).cards.map((c) => c.tokenId), ['2']);
  cfg.head = 510;
  await h.tick();
  assert.deepEqual((await h.holdings(A)).cards.map((c) => c.tokenId), ['0'], 'once confirmed, the transfer is taken in');
  assert.deepEqual((await h.holdings(C)).cards.map((c) => c.tokenId), ['3']);
});

test('a range the node refuses keeps what came before it, and is taken in on the next tick', async () => {
  let refuse = true;
  const logs = [log(ZERO, A, 1, 150), log(ZERO, B, 2, 5000)].map((l) => ({ ...l, address: SET_LOGS.address }));
  const n = node({ head: 6000, logs, refuse: (from) => refuse && from > 1000 });
  const kv = memKv();
  const h = makeNftHoldings({ kv, rpc: n.rpc, sets: [SET_LOGS], confirm: 3, logSpan: 1000 });
  await h.tick();
  assert.deepEqual((await h.holdings(A)).cards.map((c) => c.tokenId), ['1']);
  assert.deepEqual((await h.holdings(B)).cards, [], 'the range with id 2 was refused');
  assert.equal(JSON.parse(kv.m.get('nft:z')).block, 1099, 'progress kept to the last range given');
  refuse = false;
  await h.tick();
  assert.deepEqual((await h.holdings(B)).cards.map((c) => c.tokenId), ['2'], 'taken in on the next tick');
});

test('no answer before a collection has been read; ticks are not doubled', async () => {
  const n = node({ head: 120 });
  const h = makeNftHoldings({ kv: memKv(), rpc: n.rpc, sets: [SET_LOGS] });
  assert.equal(await h.holdings(A), null);
  await Promise.all([h.tick(), h.tick()]);
  assert.equal(n.calls.filter((c) => c === 'eth_blockNumber').length, 1, 'a tick already running is joined');
});

import { rarityRanks, textTraits, groupOf } from '../worker/src/nft-holdings.js';
test('OpenRarity: a one-of-one trait ranks first, rarer values rank higher, a missing trait counts as none, equal scores share a rank', () => {
  const t = {};
  for (let i = 1; i <= 96; i++) t[i] = [['Era', i <= 10 ? 'Genesis' : 'Horde'], ['Eyes', i % 2 ? 'Dead' : 'Hollow']];
  t[97] = [['Era', 'Final Zombi'], ['Eyes', 'Dead']];
  t[98] = [['Era', 'Horde'], ['Eyes', 'Dead'], ['Hat', 'Crown']];             // the only one with a hat: two rare facts (the hat, and having three traits)
  t[99] = [['Era', 'Horde'], ['Eyes', 'Dead']];
  t[100] = [['Era', 'Horde'], ['Eyes', 'Dead']];
  const r = rarityRanks(t);
  assert.ok(r[98] <= 2 && r[97] <= 2, `the one-of-one era and the only hat are the two rarest (${r[97]}, ${r[98]})`);
  assert.ok(r[1] < r[50], 'a Genesis card outranks a Horde card with the same eyes');
  assert.equal(r[99], r[100], 'equal traits share a rank');
  assert.equal(Object.keys(r).length, 100);
  assert.equal(Math.max(...Object.values(r)) <= 100, true);
});

test('text traits only (numeric ones left out, as OpenRarity), and the groups ranked apart', () => {
  const uri = 'data:application/json;base64,' + Buffer.from(JSON.stringify({ attributes: [{ trait_type: 'Era', value: 'Genesis' }, { trait_type: 'Tier', value: 1 }, { trait_type: 'Level', value: 3, display_type: 'number' }, { trait_type: 'TAC held at mint', value: 'at least 1 TAC' }] })).toString('base64');
  assert.deepEqual(textTraits(uri), [['Era', 'Genesis'], ['TAC held at mint', 'at least 1 TAC']]);
  assert.equal(textTraits('https://x'), null);
  assert.equal(groupOf('zombi', 266), 'zombi'); assert.equal(groupOf('zombi', 1001410), 'zorgified'); assert.equal(groupOf('zorgz', 5), 'zorgz');
});

test('logs from another contract, removed by a reorg, or for an id out of the collection\'s range are not taken in', async () => {
  const set = { key: 'z', address: '0x' + '1'.repeat(40), deployBlock: 100, ranges: [[1, 10]] };
  const ok = { ...log(ZERO, A, 3, 101), address: set.address };
  const other = { ...log(ZERO, A, 4, 101, 1), address: '0x' + '9'.repeat(40) };
  const removed = { ...log(ZERO, A, 5, 101, 2), address: set.address, removed: true };
  const far = { ...log(ZERO, A, 999999, 101, 3), address: set.address };
  const n = node({ head: 120, logs: [ok, removed, far] });
  // a node that also hands back a log of another contract, as a broken one might
  const rpc = async (m, p) => (m === 'eth_getLogs' ? [...(await n.rpc(m, p)), other] : n.rpc(m, p));
  const h = makeNftHoldings({ kv: memKv(), rpc, sets: [set], confirm: 3 });
  await h.tick();
  assert.deepEqual((await h.holdings(A)).cards.map((c) => c.tokenId), ['3']);
});
