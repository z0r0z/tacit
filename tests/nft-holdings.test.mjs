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

// ── a collection served over http (Milady Maker): traits from its own server ──
const SET_HTTP = { key: 'milady', address: '0x' + '3'.repeat(40), ids: [0, 5], ranges: [[0, 5]], metaUrl: (id) => `https://m.example/json/${id}` };
const httpHolder = (httpJson, extra = {}) => {
  const owners = { 0: A, 1: A, 2: B, 3: B, 4: C, 5: C };
  const kv = memKv();
  return { kv, h: makeNftHoldings({ kv, rpc: (m, p) => node({ head: 500, owners }).rpc(m, p), sets: [SET_HTTP], confirm: 3, batch: 3, httpJson, httpGapMs: 0, sleep: async () => {}, ...extra }) };
};
const jsonOf = (id) => ({ attributes: [{ trait_type: 'Hat', value: id < 2 ? 'crown' : 'cap' }, { trait_type: 'Level', value: 3 }, { trait_type: 'Tier', value: 2, display_type: 'number' }] });

test('traits come from the collection\'s server (text ones only), and the group is ranked once every card has its traits', async () => {
  const asked = [];
  const { h, kv } = httpHolder(async (url) => { asked.push(url); return jsonOf(Number(url.split('/').pop())); });
  await h.tick();
  assert.equal(asked.length, 6); assert.ok(asked.every((u) => u.startsWith('https://m.example/json/')));
  assert.deepEqual(JSON.parse(kv.m.get('nft:traits:milady'))[0], [['Hat', 'crown']], 'the numeric traits are left out');
  const r = await h.ranks('milady');
  assert.equal(r.n, 6); assert.ok(r.ranks[0] < r.ranks[5], 'the rarer hat ranks higher (the crown is on 2 of 6, the cap on 4 of 6)');
});

test('a tick reads at most httpPerTick cards, and the next tick goes on from there without asking again', async () => {
  const asked = [];
  const { h } = httpHolder(async (url) => { asked.push(url); return jsonOf(Number(url.split('/').pop())); }, { httpPerTick: 4, httpConcurrency: 2 });
  await h.tick(); assert.equal(asked.length, 4); assert.equal(await h.ranks('milady'), null, 'not ranked while cards are missing');
  await h.tick(); assert.equal(asked.length, 6, 'only the two left were asked'); assert.equal((await h.ranks('milady')).n, 6);
});

test('a server that refuses is not counted against the cards, and a run of refusals ends the tick', async () => {
  let down = true, calls = 0;
  const { h, kv } = httpHolder(async (url) => { calls++; if (down) throw Object.assign(new Error('HTTP 429'), { transient: true }); return jsonOf(Number(url.split('/').pop())); }, { httpConcurrency: 1 });
  await h.tick();
  assert.ok(calls <= 9, `the tick stopped after a run of refusals (${calls} calls)`);
  assert.equal(kv.m.get('nft:traitfail:milady') ?? null, null, 'no card was marked as failing');
  down = false; await h.tick();
  assert.equal((await h.ranks('milady')).n, 6, 'once it answers, every card is read');
});

test('a card whose JSON is not usable fails a few times and is then left out of the ranking, not holding it up', async () => {
  const { h } = httpHolder(async (url) => { const id = Number(url.split('/').pop()); return id === 3 ? { name: 'no attributes' } : jsonOf(id); }, { maxFails: 2 });
  await h.tick(); assert.equal(await h.ranks('milady'), null, 'card 3 is not out yet');
  await h.tick(); assert.equal((await h.ranks('milady')).n, 5, 'after its second failure the other five are ranked');
});

test('a collection not read yet holds nothing back for the others: its wallet answer names it as pending', async () => {
  const cfg = { head: 500, owners: { 0: A, 2: B } };
  const NEW = { key: 'later', address: '0x' + '4'.repeat(40), ids: [0, 1], ranges: [[0, 1]] };
  let tick = 0;
  const rpc = async (m, p) => { if ((m === 'eth_call' && String(p?.[0]?.data || '').toLowerCase().includes(NEW.address.slice(2))) || (m === 'eth_getLogs' && p[0].address === NEW.address)) throw new Error('not yet'); return node(cfg).rpc(m, p); };
  const h = makeNftHoldings({ kv: memKv(), rpc, sets: [SET_SNAP, NEW], confirm: 3, batch: 2 });
  assert.equal(await h.holdings(A), null, 'nothing read at all yet');
  await h.tick(); void tick;
  const r = await h.holdings(A);
  assert.deepEqual(r.cards.map((c) => c.tokenId), ['0'], 'the collection that was read answers');
  assert.deepEqual(r.pending, ['later']);
  assert.equal(await h.heldBy(NEW.address, 0, A), null, 'and the unread one says it does not know');
});

test('a collection marked noRarity (FACE: each tokenURI costs about 7M gas) has its owners read from the logs and its traits never asked for; the same set without the mark is asked', async () => {
  const mk = (extra) => {
    const set = { key: 'f', address: '0x' + '3'.repeat(40), deployBlock: 100, ranges: [[1, 100000]], ...extra };
    const logs = [log(ZERO, A, 1, 101), log(ZERO, B, 2, 102)].map((l) => ({ ...l, address: set.address }));
    const n = node({ head: 120, logs }), asked = [];
    const rpc = async (m, p) => { if (m === 'eth_call') asked.push(p[0].data); return n.rpc(m, p); };
    return { h: makeNftHoldings({ kv: memKv(), rpc, sets: [set], confirm: 3 }), asked };
  };
  const marked = mk({ noRarity: true }), plain = mk({});
  await marked.h.tick(); await plain.h.tick();
  assert.deepEqual((await marked.h.holdings(B)).cards.map((c) => c.tokenId), ['2'], 'its cards are still found');
  assert.equal(marked.asked.filter((d) => d.includes('c87b56dd')).length, 0, 'no tokenURI is asked for');
  assert.ok(plain.asked.some((d) => d.includes('c87b56dd')), 'the control: the same set without the mark is asked for its tokenURIs');
});

test('FACE Contributors is in the set list: the sale contract, read from its deploy block, with no ranks', async () => {
  const { NFT_SETS } = await import('../worker/src/nft-holdings.js');
  const f = NFT_SETS.find((x) => x.key === 'face');
  assert.equal(f?.address, '0x000000effdc3c95de4385781007bb89467182050');
  assert.equal(f.deployBlock, 26388200); assert.equal(f.noRarity, true); assert.deepEqual(f.ranges, [[1, 100000]]);
  assert.equal(new Set(NFT_SETS.map((x) => x.address)).size, NFT_SETS.length, 'no address twice');
});

test('Bad Habits is in the set list: read from its deploy block, ids 1 to 1000, with no ranks', async () => {
  const { NFT_SETS } = await import('../worker/src/nft-holdings.js');
  const h = NFT_SETS.find((x) => x.key === 'habit');
  assert.equal(h?.address, '0xcbd7eee922ae52f536ac0589e0f8d768975e5649');
  assert.equal(h.deployBlock, 26699807); assert.equal(h.noRarity, true); assert.deepEqual(h.ranges, [[1, 1000]]);
});

// ── a collection older than our node's logs (the name registries, the vanity market) ──
test('blocks our node does not keep are read once from one that does, in its own steps, and the rest from ours', async () => {
  const set = { key: 'n', address: '0x' + '4'.repeat(40), deployBlock: 100 }, asked = [], big = (2n ** 255n + 9n).toString();
  const all = [log(ZERO, A, 7, 150), log(ZERO, B, big, 999), log(A, C, 7, 1000), log(ZERO, A, 8, 1400)].map((l) => ({ ...l, address: set.address }));
  let down = false;
  const from = (name) => async (m, p) => {
    if (m === 'eth_blockNumber') return '0x' + (1503).toString(16);
    const a = Number(BigInt(p[0].fromBlock)), b = Number(BigInt(p[0].toBlock));
    if (name === 'past' && down) throw new Error('busy');
    if (name === 'ours' && a < 1000) throw new Error('eth_getLogs history on this node starts at block 1000');
    asked.push([name, a, b]);
    return all.filter((l) => Number(BigInt(l.blockNumber)) >= a && Number(BigInt(l.blockNumber)) <= b);
  };
  const kv = memKv(), h = makeNftHoldings({ kv, rpc: from('ours'), sets: [set], past: { below: 1000, span: 400, rpc: from('past') } });
  down = true; await h.tick();
  assert.deepEqual(asked, []); assert.equal(JSON.parse(kv.m.get('nft:n')).block, 99, 'nothing given: it waits for the next tick where it was');
  down = false; await h.tick();
  assert.deepEqual(asked, [['past', 100, 499], ['past', 500, 899], ['past', 900, 999], ['ours', 1000, 1500]], 'never a range across the line, and never ours below it');
  assert.deepEqual((await h.holdings(C)).cards.map((c) => c.tokenId), ['7']); assert.deepEqual((await h.holdings(B)).cards.map((c) => c.tokenId), [big]); assert.deepEqual((await h.holdings(A)).cards.map((c) => c.tokenId), ['8']);
  asked.length = 0; await makeNftHoldings({ kv, rpc: from('ours'), sets: [set], past: { below: 1000, span: 400, rpc: from('past') } }).tick();
  assert.deepEqual(asked, [], 'a restart carries on from what was kept');
});

test('old blocks a node will not give so many of at once are asked for in halves, and no range is skipped', async () => {
  const set = { key: 'n', address: '0x' + '4'.repeat(40), deployBlock: 100 }, asked = [];
  const all = [log(ZERO, A, 1, 101), log(ZERO, B, 2, 433), log(ZERO, A, 3, 999)].map((l) => ({ ...l, address: set.address }));
  let most = 120;
  const past = async (m, p) => { const a = Number(BigInt(p[0].fromBlock)), b = Number(BigInt(p[0].toBlock)); asked.push([a, b]); if (b - a + 1 > most) throw new Error('timeout'); return all.filter((l) => Number(BigInt(l.blockNumber)) >= a && Number(BigInt(l.blockNumber)) <= b); };
  const ours = async (m) => (m === 'eth_blockNumber' ? '0x' + (1003).toString(16) : []);
  const kv = memKv(), h = makeNftHoldings({ kv, rpc: ours, sets: [set], past: { below: 1000, span: 400, least: 50, rpc: past } });
  await h.tick();
  assert.deepEqual(asked.slice(0, 4), [[100, 499], [100, 299], [100, 199], [200, 299]], 'halved until it is given, then on at that width');
  const given = asked.slice(2); assert.ok(given.every(([a], i) => a === (i ? given[i - 1][1] + 1 : 100)) && given.at(-1)[1] === 999, 'every block once');
  assert.deepEqual((await h.holdings(A)).cards.map((c) => c.tokenId), ['1', '3']); assert.deepEqual((await h.holdings(B)).cards.map((c) => c.tokenId), ['2']);
  most = 10; asked.length = 0; await makeNftHoldings({ kv: memKv(), rpc: ours, sets: [set], past: { below: 1000, span: 400, least: 50, rpc: past } }).tick();
  assert.deepEqual(asked, [[100, 499], [100, 299], [100, 199], [100, 149]], 'not even the least given: it stops there until the next tick');
});

test('a long catch-up is kept now and then, not after every range, and always where it stops', async () => {
  const set = { key: 'n', address: '0x' + '4'.repeat(40), deployBlock: 100 }, all = [log(ZERO, A, 1, 101), log(ZERO, B, 2, 950)].map((l) => ({ ...l, address: set.address }));
  let puts = 0, stop = Infinity;
  const rpc = async (m, p) => { if (m === 'eth_blockNumber') return '0x' + (1003).toString(16); const a = Number(BigInt(p[0].fromBlock)), b = Number(BigInt(p[0].toBlock)); if (a >= stop) throw new Error('busy'); return all.filter((l) => Number(BigInt(l.blockNumber)) >= a && Number(BigInt(l.blockNumber)) <= b); };
  const run = async (o) => { const kv = memKv(), put = kv.put; puts = 0; kv.put = (k, v) => { puts++; return put(k, v); }; await makeNftHoldings({ kv, rpc, sets: [set], logSpan: 10, ...o }).tick(); return JSON.parse(kv.m.get('nft:n')); };
  assert.equal((await run({})).block, 1000); assert.equal(puts, 2, 'ninety ranges: the start, and the end');
  assert.equal((await run({ keepMs: 0 })).block, 1000); assert.equal(puts, 92, 'or after each when asked to');
  stop = 500; const st = await run({}); assert.equal(st.block, 499, 'stopped part of the way, it is kept there'); assert.deepEqual(Object.keys(st.owners), ['1']);
});

test('tokens known from before our logs are asked who holds them, then followed', async () => {
  const cfg = { head: 500, owners: { 5: A, 6: B }, logs: [{ ...log(A, C, 5, 300), address: '0x' + '5'.repeat(40) }, { ...log(ZERO, B, 9, 301), address: '0x' + '5'.repeat(40) }] };
  const h = makeNftHoldings({ kv: memKv(), rpc: (m, p) => node(cfg).rpc(m, p), sets: [{ key: 'v', address: '0x' + '5'.repeat(40), deployBlock: 200, older: ['0x' + w(5), '0x' + w(6), '0x' + w(7)] }] });
  await h.tick();
  assert.deepEqual((await h.holdings(B)).cards.map((c) => c.tokenId), ['6', '9'], 'one from before, one minted since'); assert.deepEqual((await h.holdings(C)).cards.map((c) => c.tokenId), ['5'], 'moved since');
  assert.deepEqual((await h.holdings(A)).cards, []); assert.equal(JSON.stringify(await h.holdings(A)).includes('"7"'), false, 'one nobody holds any more is left out');
});

import { NFT_SETS, NFT_WIDE } from '../worker/src/nft-holdings.js';
import { COLLECTIONS, WIDE } from '../dapp/shop/cards.js';
test('the two indexes together are every collection the shop sells, once each', () => {
  const at = (xs) => xs.map((x) => x.address.toLowerCase()).sort();
  assert.deepEqual(at([...NFT_SETS, ...NFT_WIDE]), at([...COLLECTIONS, ...WIDE]));
  assert.deepEqual(NFT_WIDE.map((s) => s.key).sort(), WIDE.map((c) => c.key).sort(), 'under the shop\'s own names for them');
  const older = NFT_WIDE.find((s) => s.key === 'vanity').older;
  assert.equal(new Set(older).size, older.length); assert.ok(older.every((x) => /^0x[0-9a-f]{64}$/.test(x)));
});
