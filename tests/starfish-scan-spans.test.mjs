// How the Starfish wallet reads the chain on a host whose `getLogs` reads a named range (`logSpans`): a first scan reads where each block landed, and its record's hash, from the
// contract's small `Landed` logs, and makes each record again from the node's block, the queue's hash as the contract gives it and the caps it was set to; a
// return visit holds the blocks it kept to the last one's record. A block the chain does not bear out is never taken. The wallet module itself, over a chain and a node made here (public values with the contract's own hashes in them).
//   node --test tests/starfish-scan-spans.test.mjs
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { makeScanCache } from '../dapp/starfish/wallet/scan-cache.js';

const DAPP = new URL('../dapp/', import.meta.url).href;
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, next) {
  if (s.startsWith('/') && s.includes('?cb=')) return { url: new URL('.' + s.split('?')[0], ${JSON.stringify(DAPP)}).href, format: 'module', shortCircuit: true };
  const r = await next(s, c);
  return r.url.startsWith(${JSON.stringify(DAPP)}) && r.url.endsWith('.js') ? { ...r, format: 'module' } : r;
}`));
const glue = await import('../dapp/starfish/wallet/tacit_wallet_v2.js');
glue.initSync({ module: readFileSync(new URL('../dapp/starfish/wallet/tacit_wallet_v2_bg.wasm', import.meta.url)) });
const { __test: W } = await import('../dapp/starfish/wallet/starfish-v2-wallet.js');

const PUBLISHED = '0x48e8ae899223da1e5ce9475cb52ee864ebe68cc2f92e86ed0c97fe7af17be6e4', LANDED = '0x6b81a6ace4698ebd504b19c51c29db008487debb3ffbbd02be075388d6289742', CAPS = '0x671ccc26759fa8657325ee311832bf149522d2584958b96aca587e0a313db5d2';
const BORN = 1000, GAP = 40;   // the deployment, and the Ethereum blocks between two landings
const un = (x) => Buffer.from(String(x).replace(/^0x/, ''), 'hex'), w32 = (n) => BigInt(n).toString(16).padStart(64, '0');
const sha = (...xs) => createHash('sha256').update(Buffer.concat(xs.map((x) => Buffer.from(x)))).digest();
const u64 = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(n)); return b; };
const list = (tag, xs) => sha('tacit-v2-list', [tag], u64(xs.length), ...xs);
const h32 = (what, h) => sha(what, u64(h)).toString('hex');

// the block of a height, as the node serves it, and its public values, as the contract published them
// (the caps change at 70 and at 150, and a queued spend is taken at 100 and at 101)
const queueAt = (h) => (h < 100 ? 0 : h === 100 ? 1 : 2), capsAt = (h) => (h < 70 ? 'a' : h < 150 ? 'b' : 'c');
const blockOf = (h, fork = '') => ({ height: h, state: h32('state' + fork, h), time: 1_797_000_000 + h, feeTo: '0x' + '4d'.repeat(20), queue: queueAt(h), anchors: h % 7 ? [] : [h32('anchor', h)], exits: h % 4 ? [] : [h32('exit', h).repeat(3)],
  migrations: h === 40 ? [h32('move', h).slice(0, 40) + '00'.repeat(32)] : [], migrationTotals: h === 40 ? [h32('total', h).repeat(3)] : [], pools: [0, 1, 2, 3].map((a) => ({ pool: String(1000 * a + h), shares: String(1000 + a) })), noteRoot: h32('root' + fork, h), leaves: [h32('leaf' + fork, h)], memos: [h32('memo', h).repeat(36)], nullifiers: h % 3 ? [] : [h32('nf' + fork, h)], deposits: h % 5 ? [] : [h32('dep', h).repeat(4)] });
function valuesOf(b, fork = '', before = fork) {
  const pv = Buffer.alloc(18 * 32), put = (i, x) => un(x).copy(pv, 32 * i);
  put(0, h32('state' + before, b.height - 1)); put(1, h32('state' + fork, b.height)); put(2, h32('root' + before, b.height - 1)); put(3, b.noteRoot);
  list(1, b.leaves.map((l, i) => Buffer.concat([un(l), sha('tacit-v2-memo', un(b.memos[i]))]))).copy(pv, 4 * 32);
  list(2, b.nullifiers.map(un)).copy(pv, 5 * 32); list(3, b.anchors.map(un)).copy(pv, 6 * 32); list(4, b.deposits.map(un)).copy(pv, 7 * 32); list(5, b.exits.map(un)).copy(pv, 8 * 32);
  put(9, h32('relation', 0)); u64(b.queue).copy(pv, 10 * 32 + 24); if (b.queue) put(11, h32('queue', b.queue)); un(b.feeTo).copy(pv, 12 * 32 + 4); u64(b.time).copy(pv, 12 * 32 + 24);
  b.pools.forEach((p, i) => { u64(p.pool).copy(pv, 13 * 32 + 16 * i); u64(p.shares).copy(pv, 13 * 32 + 16 * i + 8); });
  list(6, b.migrations.map(un)).copy(pv, 15 * 32); list(7, b.migrationTotals.map(un)).copy(pv, 16 * 32); put(17, h32('caps' + capsAt(b.height), 0));
  return '0x' + pv.toString('hex');
}

// ── the chain and the node, over which each test makes its own changes
let chain, node, height, logs, asked, calls, capsSet;
const l1Of = (h) => BORN + GAP * h;
beforeEach(() => {
  chain = new Map(); node = new Map(); height = 230; logs = []; asked = []; calls = []; capsSet = [[1, 'a'], [70, 'b'], [150, 'c']];
  for (let h = 1; h <= height; h++) { const b = blockOf(h); node.set(h, b); chain.set(h, { l1: l1Of(h), pv: valuesOf(b) }); }
  W.configure({ logSpans: true, getLogs, read, v2FromBlock: '0x' + BORN.toString(16) });
});
globalThis.__tacitV2 = { routeFetch: async (url) => {
  const p = url.replace(/^.*\/v2-beta/, ''), ok = (v) => ({ ok: true, json: async () => structuredClone(v) });
  if (p === '/state') return ok({ height });
  if (p.startsWith('/blocks')) {
    const from = Number(/from=(\d+)/.exec(p)[1]), limit = Number(/limit=(\d+)/.exec(p)[1]), out = [];
    asked.push([from, limit]);
    for (let h = from; h < from + Math.min(limit, 17) && node.has(h); h++) out.push(node.get(h));   // a node answers fewer than it is asked for when they are large
    return ok({ blocks: out });
  }
  if (p === '/deposits') return ok({ deposits: [] });
  if (p === '/pending-notes') return ok({ leaves: [], memos: [] });
  return { ok: false, status: 404 };
} };
// the contract's queue hash at a count: `queueHash(uint256)`
async function read(to, data) { calls.push(data); assert.match(data, /^0x22281024[0-9a-f]{64}$/); const n = Number(BigInt('0x' + data.slice(10))); return '0x' + (n && n <= 2 ? h32('queue', n) : '00'.repeat(32)); }
async function getLogs(f) {
  const from = Number(BigInt(f.fromBlock)), to = f.toBlock === 'latest' ? Infinity : Number(BigInt(f.toBlock)), only = f.topics[1] && f.topics[1].map((t) => Number(BigInt(t)));
  const hit = [...chain].filter(([h, c]) => c.l1 >= from && c.l1 <= to && (!only || only.includes(h)));
  const both = Array.isArray(f.topics[0]); if (both) assert.deepEqual(f.topics, [[LANDED, CAPS]]); else assert.equal(f.topics[0], PUBLISHED);
  logs.push({ what: both ? 'landed' : 'published', from, to, got: hit.map(([h]) => h) });
  const caps = both ? capsSet.map(([h, c]) => ({ blockNumber: '0x' + (l1Of(h) - 1).toString(16), topics: [CAPS], data: '0x' + h32('caps' + c, 0) + w32(h) })).filter((l) => Number(l.blockNumber) >= from) : [];
  return caps.concat(hit.map(([h, c]) => ({ blockNumber: '0x' + c.l1.toString(16), topics: [both ? LANDED : PUBLISHED, '0x' + w32(h)], data: both ? '0x' + c.pv.slice(66, 130) + c.pv.slice(2 + 192, 2 + 256) + sha(un(c.pv)).toString('hex') : '0x' + w32(32) + w32(un(c.pv).length) + c.pv.slice(2) })));
}
const published = () => logs.filter((l) => l.what === 'published'), landed = () => logs.filter((l) => l.what === 'landed');

const memStore = () => { const m = new Map(); return { m, get: async (k) => m.get(k), put: async (k, v) => void m.set(k, v), del: async (k) => void m.delete(k) }; };
const cacheOf = (store) => makeScanCache({ root: new Uint8Array(32).fill(7), chainId: 1, core: '0xabc', short: 'tacit2:aa', store });
async function wallet(store = null) {
  let h = 0; const w = { roots: [], height: () => BigInt(h), shortAddress: () => 'tacit2:test', scan(leaves, memos, nfs, deposits, root) { h++; this.roots.push(Buffer.from(root).toString('hex')); }, notes: () => '[]', balance: () => '0' };
  if (store) W.scanOf(w).cache = await cacheOf(store);
  return w;
}
const rootsTo = (n, fork = '') => Array.from({ length: n }, (_, i) => h32('root' + (i + 1 >= 229 ? fork : ''), i + 1));
const visit = async (store) => { const w = await wallet(store); logs = []; asked = []; await W.scanWallet(w); return w; };

test('a first scan takes every block in order, with one read of where they are, and reads the first record alone', async () => {
  const w = await visit(null);
  assert.deepEqual(w.roots, rootsTo(230));
  assert.equal(landed().length, 1); assert.equal(landed()[0].from, BORN);
  assert.deepEqual(published(), [{ what: 'published', from: l1Of(1), to: l1Of(1), got: [1] }]);
  assert.equal(calls.length, 3, 'the queue hash at each count the blocks name, once');
  assert.ok(asked.every(([from, limit]) => from + limit - 1 <= 230), 'the node is asked for no block past its height');
});
test('the next scan of the same wallet reads from where the last one ended', async () => {
  const all = height; height = 200; const w = await visit(null);
  height = all; logs = []; await W.scanWallet(w);
  assert.deepEqual(w.roots, rootsTo(230));
  assert.equal(landed().length, 1); assert.ok(landed()[0].from > l1Of(190) && landed()[0].from <= l1Of(200));
  assert.deepEqual(published(), []);
});
test('a node that has fewer blocks than it says: those it has are taken, up to the first that is missing', async () => {
  for (let h = 121; h <= 150; h++) node.delete(h);
  assert.deepEqual((await visit(null)).roots, rootsTo(120));
});
for (const [what, spoil] of [
  ['spent mark hidden', (b) => { b.nullifiers = []; }], ['output changed', (b) => { b.leaves = [h32('other', 1)]; }], ['memo changed', (b) => { b.memos = ['11'.repeat(1152)]; }],
  ['note root changed', (b) => { b.noteRoot = h32('other', 2); }], ['deposit invented', (b) => { b.deposits = ['22'.repeat(128)]; }]]) {
  test(`a block with its ${what} is refused, and the wallet takes none`, async () => {
    spoil(node.get(171));
    const w = await wallet(memStore());
    await assert.rejects(W.scanWallet(w), /block 171 does not match the landing contract's record/);
    assert.deepEqual(w.roots, []);
  });
}
test('a block the chain has no record of is refused', async () => {
  chain.delete(230);
  const w = await wallet();
  await assert.rejects(W.scanWallet(w), /no record of block 230/); assert.deepEqual(w.roots, []);
});

test('a return visit takes the kept blocks with one small read, and no record and no block is read again', async () => {
  const store = memStore(); await visit(store);
  const w = await visit(store);
  assert.deepEqual(w.roots, rootsTo(230));
  assert.deepEqual(asked, []); assert.deepEqual(published(), []);
  assert.equal(landed().length, 1); assert.ok(landed()[0].from >= l1Of(230) - 64);
});
test('a return visit after new blocks reads those alone', async () => {
  const store = memStore(); height = 225; await visit(store);
  height = 230; const w = await visit(store);
  assert.deepEqual(w.roots, rootsTo(230));
  assert.deepEqual(asked, [[226, 5]]); assert.deepEqual(published(), []);
  logs = []; assert.deepEqual((await visit(store)).roots, rootsTo(230)); assert.deepEqual(published(), [], 'the new ones are kept as well');
});
test('kept blocks the chain replaced since are thrown away, and all of them are read again', async () => {
  const store = memStore(); await visit(store);
  for (const h of [229, 230]) { const b = blockOf(h, 'B'); node.set(h, b); chain.set(h, { l1: l1Of(h) + 3, pv: valuesOf(b, 'B', h === 229 ? '' : 'B') }); }
  const w = await visit(store);
  assert.deepEqual(w.roots, rootsTo(230, 'B'));
  assert.deepEqual((await visit(store)).roots, rootsTo(230, 'B')); assert.deepEqual(asked, []);
});
test('the last kept block landed again far earlier than it was seen: it is found, and the kept blocks stand', async () => {
  const store = memStore(); await visit(store);
  chain.get(230).l1 = l1Of(229) + 1; for (const c of chain.values()) c.l1 -= 100;
  const w = await visit(store);
  assert.deepEqual(w.roots, rootsTo(230)); assert.equal(landed().length, 2); assert.deepEqual(asked, []);
});
for (const [what, spoil] of [
  ['a list that is not its record\'s', (b) => { b[99].nullifiers = [h32('x', 1)]; }],
  ['a record that does not follow from the one before it', (b) => { const f = blockOf(100, 'C'); Object.assign(b[99], f, { pv: valuesOf(f, 'C').slice(2) }); }],
  ['a last record that is not the chain\'s', (b) => { const f = blockOf(230, 'C'); Object.assign(b[229], f, { pv: valuesOf(f, 'C', '').slice(2) }); }]]) {
  test(`kept blocks with ${what} are thrown away`, async () => {
    const store = memStore(); await visit(store);
    const kept = await (await cacheOf(store)).load(); spoil(kept);
    store.m.clear(); await (await cacheOf(store)).save(kept);
    const w = await visit(store);
    assert.deepEqual(w.roots, rootsTo(230)); assert.deepEqual(asked.length > 0, true);
    assert.deepEqual((await (await cacheOf(store)).load()).map((b) => b.noteRoot), rootsTo(230));
  });
}
test('blocks kept before their records were: they are read again once, and kept with their records from then on', async () => {
  const store = memStore(); await visit(store);
  const old = (await (await cacheOf(store)).load()).map(({ pv, l1, ...b }) => b);
  store.m.clear(); await (await cacheOf(store)).save(old);
  const w = await visit(store);
  assert.deepEqual(w.roots, rootsTo(230)); assert.ok(asked.length > 0);
  await visit(store); assert.deepEqual(published(), []); assert.deepEqual(asked, []);
});
test('a chain that cannot be read leaves the kept blocks for the next scan of the same wallet', async () => {
  const store = memStore(); await visit(store);
  const w = await wallet(store);
  W.configure({ getLogs: async () => { throw new Error('fetch failed'); } });
  await assert.rejects(W.scanWallet(w), /fetch failed/); assert.deepEqual(w.roots, []); assert.equal(store.m.size, 1);
  W.configure({ getLogs }); asked = []; await W.scanWallet(w);
  assert.deepEqual(w.roots, rootsTo(230)); assert.deepEqual(asked, []);
});

test('a node whose blocks do not make their records (an older one, without the queue count or the lists): the records are read, a part at a time, and the blocks are held to them', async () => {
  for (const b of node.values()) for (const k of ['state', 'time', 'feeTo', 'queue', 'anchors', 'exits', 'migrations', 'migrationTotals', 'pools']) delete b[k];
  assert.deepEqual((await visit(null)).roots, rootsTo(230));
  assert.ok(published().length <= 12, `${published().length} reads`);
  node.get(60).nullifiers = [];
  const w = await wallet(); await assert.rejects(W.scanWallet(w), /block 60 does not match/); assert.deepEqual(w.roots, []);
});
for (const [what, spoil] of [['state', (b) => { b.state = h32('x', 1); }], ['time', (b) => { b.time++; }], ['pools', (b) => { b.pools[0].pool = '7'; }], ['queue count', (b) => { b.queue = 9; }]]) {
  test(`a node that names a wrong ${what} for a block changes nothing: its record is read, and the lists stand by it`, async () => {
    spoil(node.get(120));
    assert.deepEqual((await visit(null)).roots, rootsTo(230)); assert.ok(published().some((l) => l.got.includes(120)));
  });
}
test('caps set since the last scan are found with the new blocks', async () => {
  const all = height; height = 145; const w = await visit(null);
  height = all; logs = []; await W.scanWallet(w);
  assert.deepEqual(w.roots, rootsTo(230)); assert.deepEqual(published(), []);
});
test('no queue hash, or no word of a caps change: the records that needed it are read', async () => {
  W.configure({ read: async () => { throw new Error('fetch failed'); } });
  assert.deepEqual((await visit(null)).roots, rootsTo(230)); assert.equal(new Set(published().flatMap((l) => l.got)).size, 230);
  W.configure({ read }); capsSet = [[1, 'a'], [70, 'b']];
  assert.deepEqual((await visit(null)).roots, rootsTo(230));
  assert.deepEqual(published().flatMap((l) => l.got).sort((a, b) => a - b), [1, ...Array.from({ length: 81 }, (_, i) => 150 + i)]);
});
test('a host that reads no named range is asked as before: a hundred heights at a time, since the deployment', async () => {
  W.configure({ logSpans: false });
  assert.deepEqual((await visit(null)).roots, rootsTo(230));
  assert.deepEqual(landed(), []); assert.deepEqual(published().map((l) => [l.from, l.to, l.got.length]), [[BORN, Infinity, 100], [BORN, Infinity, 100], [BORN, Infinity, 30]]);
});
