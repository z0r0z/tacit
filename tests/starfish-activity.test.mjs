// The Starfish card's pending rows, its earned figure and the scan cache: the pure parts, and then the wallet module itself over stubbed chain and
// node reads (the pinned wasm for the pool arithmetic, a stand-in for the wallet's notes).
//   node tests/starfish-activity.test.mjs
import { register } from 'node:module';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import * as A from '../dapp/starfish/wallet/activity.js';
import { makeScanCache } from '../dapp/starfish/wallet/scan-cache.js';

const tests = [], test = (name, f) => tests.push([name, f]);
const memStorage = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => void m.set(k, String(v)), removeItem: (k) => void m.delete(k), _m: m }; };
const h32 = (n) => n.toString(16).padStart(2, '0').repeat(32);
const seen = (o = {}) => ({ leaves: new Set(o.leaves), nullifiers: new Set(o.nullifiers), deposits: new Set(o.deposits) });
const dep = { id: 'd1', kind: 'deposit', asset: 1, units: '5000', txHash: '0xaa', marks: { body: h32(1), out: [h32(2), h32(3)], nf: [] }, state: 'open' };
const snd = { id: 's1', kind: 'send', asset: 3, units: '900', marks: { body: null, out: [h32(4), h32(5)], nf: [h32(6)] }, state: 'open' };
const settle = (rows, s, o = {}) => A.settleRows(rows, s, { txStatus: () => null, receipt: () => 'other', now: 1000, ...o });

test('marks read from posted bytes, with and without a deposit', () => {
  for (const deposit of [0, 1]) {
    const at = 65 + deposit * 48, p = new Uint8Array(at + 320 + 40);
    p[64] = deposit;
    if (deposit) p.fill(9, 81, 113);
    p.fill(3, at + 96, at + 128); p.fill(5, at + 160, at + 192); p.fill(6, at + 192, at + 224);
    assert.deepEqual(A.marksOf(p), { body: deposit ? h32(9) : null, out: [h32(5), h32(6)], nf: [h32(3)] });
  }
  assert.equal(A.marksOf(new Uint8Array(100)), null);
});
test('a deposit goes sent -> waiting for block -> landed', async () => {
  assert.equal((await settle([dep], seen()))[0].state, 'sent');
  assert.equal((await settle([dep], seen(), { txStatus: () => 'mined' }))[0].state, 'waiting');
  assert.equal((await settle([dep], seen({ deposits: [h32(1)] })))[0].state, 'landed');
});
test('the node cannot make a row landed; only a verified block can', async () => {
  assert.equal((await settle([snd], seen(), { receipt: () => 'landed' }))[0].state, 'waiting');
});
test('a send is landed by its own output, superseded by another spend of its notes', async () => {
  assert.equal((await settle([snd], seen({ leaves: [h32(4)], nullifiers: [h32(6)] })))[0].state, 'landed');
  assert.equal((await settle([snd], seen({ nullifiers: [h32(6)] })))[0].state, 'superseded');
});
test('refused send, reclaimable deposit, reverted transaction', async () => {
  assert.equal((await settle([snd], seen(), { receipt: () => 'refused' }))[0].state, 'refused');
  assert.equal((await settle([dep], seen(), { txStatus: () => 'mined', receipt: () => 'refused' }))[0].state, 'reclaimable');
  assert.equal((await settle([dep], seen(), { txStatus: () => 'reverted' }))[0].state, 'failed');
  assert.equal((await settle([{ ...dep, state: 'failed' }], seen(), { txStatus: () => null }))[0].state, 'failed');
});
test('a node that does not answer does not undo a refusal, and a block overrides one', async () => {
  const none = { receipt: () => Promise.reject(new Error('down')) };
  assert.equal((await settle([{ ...snd, state: 'refused' }], seen(), none))[0].state, 'refused');
  assert.equal((await settle([{ ...dep, mined: true, state: 'reclaimable' }], seen(), none))[0].state, 'reclaimable');
  assert.equal((await settle([{ ...snd, state: 'refused' }], seen({ leaves: [h32(5)] }), none))[0].state, 'landed');
});
test('a slow pass does not undo what another has since ruled: a deposit marked never made stays so', () => {
  const storage = memStorage();
  A.addRow(storage, 'x', { ...dep, state: 'open' });
  const before = A.readRows(storage, 'x');
  A.markNotMade(storage, 'x', 'd1', 5000);   // the leader's refusal, read while the slow pass was out
  const next = A.commitRows(storage, 'x', before, [{ ...before[0], state: 'reclaimable' }]);
  assert.deepEqual([next[0].state, next[0].endedAt], ['notmade', 5000]);
});

test('never double counted: only rows still on their way add to arriving or leaving', () => {
  const t = (state) => A.totalsOf([{ ...dep, state }, { ...snd, state }]);
  for (const state of ['open', 'sent', 'waiting', 'restarting', 'resending', 'stalled']) {
    assert.deepEqual(t(state), { 1: { arriving: 5000n, leaving: 0n }, 3: { arriving: 0n, leaving: 900n } });
    const combine = { ...snd, state, kind: 'combine' };
    assert.deepEqual(A.totalsOf([combine]), {});
    assert.deepEqual(A.totalsOf([combine, { ...dep, state }, { ...snd, state }]), t(state));
  }
  for (const s of ['landed', 'refused', 'held', 'reclaimable', 'failed', 'superseded', 'notmade', 'paused']) assert.deepEqual(t(s), {});
  assert.deepEqual(A.totalsOf([], [{ asset: 2, units: 7n }, { asset: 2, units: 0n }]), { 2: { arriving: 7n, leaving: 0n } });
});
test('incoming leaves leave out landed notes and the change of this wallet\'s own sends', () => {
  assert.deepEqual(A.newLeaves([h32(4), h32(7), '0x' + h32(8), h32(5)], new Set([h32(8)]), [snd]), [1]);
});
test('a landed row is shown for a while and then goes', async () => {
  const s = seen({ deposits: [h32(1)] });
  assert.equal((await settle([{ ...dep, landedAt: 1000 }], s, { now: 1000 + A.LANDED_SHOWN_MS - 1 })).length, 1);
  assert.equal((await settle([{ ...dep, landedAt: 1000 }], s, { now: 1000 + A.LANDED_SHOWN_MS })).length, 0);
});
test('rows survive a reload; one added or dismissed during a read is respected', async () => {
  const st = memStorage();
  A.addRow(st, 'w', dep); A.addRow(st, 'w', dep);
  assert.equal(A.readRows(st, 'w').length, 1);
  assert.equal(A.readRows(st, 'other').length, 0);
  const before = A.readRows(st, 'w'), settled = await settle(before, seen());
  A.addRow(st, 'w', snd);
  assert.deepEqual(A.commitRows(st, 'w', before, settled).map((r) => [r.id, r.state]), [['d1', 'sent'], ['s1', 'open']]);
  const again = A.readRows(st, 'w');
  A.dropRow(st, 'w', 'd1');
  assert.deepEqual(A.commitRows(st, 'w', again, await settle(again, seen())).map((r) => r.id), ['s1']);
  A.renameRow(st, 'w', 's1', 's2');
  assert.equal(A.readRows(st, 'w')[0].id, 's2');
});

// earned: worth = held * pool / shares, rounded down
const worth = (p, s, x) => BigInt(x) * BigInt(p) / BigInt(s);
const at = (m) => (h) => (m[h] ? { pool: m[h][0], shares: m[h][1] } : null);
const note = (value, made, spent = null, asset = 1) => ({ asset, value: String(value), made, spent });
const earned = (notes, pools, now) => A.earnedFor(notes, 1, at(pools), { pool: now[0], shares: now[1] }, worth);
test('earned: a deposit held while the rate rises', () => {
  assert.equal(earned([note(1000, 2)], { 2: [100, 100] }, [110, 100]), 100n);
  assert.equal(earned([note(1000, 2)], { 2: [100, 100] }, [100, 100]), 0n);
});
test('earned: a second deposit costs the rate of its own block', () => {
  assert.equal(earned([note(1000, 2), note(1000, 5)], { 2: [100, 100], 5: [120, 100] }, [130, 100]), 2600n - 2200n);
});
test('earned: a received note starts from the rate it arrived at', () => {
  assert.equal(earned([note(500, 9)], { 9: [200, 100] }, [210, 100]), 50n);
});
test('earned: a send with change keeps the average cost of what stays', () => {
  assert.equal(earned([note(1000, 2, 7), note(400, 7)], { 2: [100, 100], 7: [150, 100] }, [150, 100]), 600n - 400n);
});
test('earned: after everything left, a new deposit starts from nothing', () => {
  assert.equal(earned([note(1000, 2, 7), note(300, 9)], { 2: [100, 100], 9: [180, 100] }, [180, 100]), 0n);
  assert.equal(earned([note(1000, 2, 7)], { 2: [100, 100] }, [180, 100]), null);
});
test('earned: two notes merged in one spend, and other assets ignored', () => {
  assert.equal(earned([note(600, 2, 8), note(400, 3, 8), note(1000, 8), note(9999, 4, null, 2)], { 2: [100, 100], 3: [100, 100], 8: [120, 100] }, [120, 100]), 200n);
});
test('earned: nothing is told when a height has no verified rate or the history is impossible', () => {
  assert.equal(earned([note(1000, 2)], {}, [110, 100]), null);
  assert.equal(earned([note(1000, 2), { asset: 1, value: '5' }], { 2: [100, 100] }, [110, 100]), null);
  assert.equal(earned([note(100, 5, 2)], { 5: [100, 100] }, [110, 100]), null);
});

const memStore = () => { const m = new Map(); return { m, get: async (k) => m.get(k), put: async (k, v) => void m.set(k, v), del: async (k) => void m.delete(k) }; };
const root = new Uint8Array(32).fill(7);
const blk = (height) => ({ height, noteRoot: h32(height), leaves: [], memos: [], nullifiers: [], deposits: [] });
const cacheOf = (store, o = {}) => makeScanCache({ root, chainId: 1, core: '0xabc', short: 'tacit2:aa', store, ...o });
test('scan cache: sealed, and opened again by the same wallet', async () => {
  const store = memStore();
  await (await cacheOf(store)).save([blk(1), blk(2)]);
  const rec = [...store.m.values()][0];
  assert.ok(!Buffer.from(rec.data).toString('latin1').includes('noteRoot'));
  assert.deepEqual(await (await cacheOf(store)).load(), [blk(1), blk(2)]);
});
test('scan cache: scoped by root, chain, landing contract and wallet', async () => {
  const store = memStore(), mine = await cacheOf(store);
  await mine.save([blk(1)]);
  for (const o of [{ root: new Uint8Array(32).fill(8) }, { chainId: 2 }, { core: '0xdef' }, { short: 'tacit2:bb' }]) {
    const other = await cacheOf(store, o);
    assert.notEqual(other.id, mine.id);
    assert.deepEqual(await other.load(), []);
  }
  assert.equal(store.m.size, 1);
});
test('scan cache: a record that was altered is dropped', async () => {
  const store = memStore(), c = await cacheOf(store);
  await c.save([blk(1)]);
  new Uint8Array(store.m.get(c.id).data)[3] ^= 1;
  assert.deepEqual(await c.load(), []);
  assert.equal(store.m.size, 0);
});

// ── the wallet module, over stubs
const DAPP = new URL('../dapp/', import.meta.url).href;
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, next) {
  if (s.startsWith('/') && s.includes('?cb=')) return { url: new URL('.' + s.split('?')[0], ${JSON.stringify(DAPP)}).href, format: 'module', shortCircuit: true };
  const r = await next(s, c);
  return r.url.startsWith(${JSON.stringify(DAPP)}) && r.url.endsWith('.js') ? { ...r, format: 'module' } : r;
}`));
const glue = await import('../dapp/starfish/wallet/tacit_wallet_v2.js');
glue.initSync({ module: readFileSync(new URL('../dapp/starfish/wallet/tacit_wallet_v2_bg.wasm', import.meta.url)) });
const { __test: W } = await import('../dapp/starfish/wallet/starfish-v2-wallet.js');

const sha = (...xs) => createHash('sha256').update(Buffer.concat(xs.map((x) => Buffer.from(x)))).digest();
const u64 = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(n)); return b; };
const list = (tag, n, items) => sha('tacit-v2-list', [tag], u64(n), items);
const w32 = (n) => BigInt(n).toString(16).padStart(64, '0');
function chainOf(blocks, pools) {
  const logs = blocks.map((b, i) => {
    const pv = Buffer.alloc(18 * 32);
    Buffer.from(b.noteRoot, 'hex').copy(pv, 96);
    const leaves = b.leaves.map((l, j) => Buffer.concat([Buffer.from(l, 'hex'), sha('tacit-v2-memo', Buffer.from(b.memos[j], 'hex'))]));
    list(1, b.leaves.length, Buffer.concat(leaves)).copy(pv, 4 * 32);
    list(2, b.nullifiers.length, Buffer.concat(b.nullifiers.map((x) => Buffer.from(x, 'hex')))).copy(pv, 5 * 32);
    list(4, b.deposits.length, Buffer.concat(b.deposits.map((x) => Buffer.from(x, 'hex')))).copy(pv, 7 * 32);
    u64(pools[i][0]).copy(pv, 13 * 32); u64(pools[i][1]).copy(pv, 13 * 32 + 8);
    return { topics: ['', '0x' + w32(b.height)], data: '0x' + w32(32) + w32(pv.length) + pv.toString('hex') };
  });
  return async (f) => logs.filter((l) => f.topics[1].includes(l.topics[1]));
}
const body = h32(1);
const blocks = [
  { height: 1, noteRoot: h32(11), leaves: [h32(2)], memos: ['00'.repeat(1152)], nullifiers: [], deposits: ['00'.repeat(64) + body + '00'.repeat(32)] },
  { height: 2, noteRoot: h32(12), leaves: [h32(4)], memos: ['00'.repeat(1152)], nullifiers: [h32(6)], deposits: [] },
];
const poolAt = [[10n ** 9n, 10n ** 9n], [12n * 10n ** 8n, 10n ** 9n]];
let height = 0, served = [], receipts = {}, index = { deposits: [] };
globalThis.__tacitV2 = { routeFetch: async (url) => {
  const p = url.replace(/^.*\/v2-beta/, ''), ok = (v) => ({ ok: true, json: async () => v });
  if (p === '/state') return ok({ height });
  if (p.startsWith('/blocks')) { const from = Number(/from=(\d+)/.exec(p)[1]); served.push(from); return ok({ blocks: blocks.slice(from - 1, height) }); }
  if (p === '/deposits') return index ? ok(index) : { ok: false, status: 503 };
  if (p === '/pending-notes') return ok({ leaves: [], memos: [] });
  if (p.startsWith('/receipt/')) return ok({ status: receipts[p.slice(9)] || 'queued' });
  return { ok: false, status: 404 };
} };
let now = poolAt[1];
const readChain = async (to, data) => data === '0x054f7d9c' ? '0x' + w32(0) : (data.startsWith('0xb5217bb4') ? '0x' + w32(now[0]) + w32(now[1]) : '0x' + w32((1n << 64n) - 1n));
W.configure({
  getLogs: chainOf(blocks, poolAt), txStatus: async () => 'mined',
  read: readChain,
});
function stubWallet() {
  const notes = []; let h = 0;
  return {
    taken: [],
    height: () => BigInt(h), shortAddress: () => 'tacit2:test',
    scan(leaves, memos, nfs, deposits, r) { h++; this.taken.push(h); if (h === 1) notes.push({ asset: 1, value: '100000000', made: 1, spent: null }); },
    notes: () => JSON.stringify(notes),
    balance: (a) => String(a === 1 ? notes.reduce((n, x) => n + BigInt(x.value), 0n) : 0n),
  };
}
test('wallet: a pending deposit is arriving until its block is scanned, then in the balance and no longer arriving', async () => {
  globalThis.localStorage = memStorage();
  A.addRow(localStorage, 'tacit2:test', dep);
  const w = stubWallet();
  height = 0;
  let v = await W.view(w);
  assert.equal(v.rows[0].state, 'waiting');
  assert.equal(v.totals[1].arriving, 5000n);
  assert.equal(v.balances[1], '0');
  height = 2;
  v = await W.view(w);
  assert.equal(v.rows[0].state, 'landed');
  assert.equal(v.totals[1], undefined);
  assert.ok(BigInt(v.balances[1]) > 0n);
  assert.ok(BigInt(v.earned[1]) > 0n, 'the rate rose after the note was made');
  assert.equal(v.earned[2], undefined);
});
test('wallet: a verified deposit clears a lost-reply warning without a leader receipt', async () => {
  const { createV2Ui } = await import('../dapp/starfish/wallet/starfish-v2.js');
  globalThis.localStorage = memStorage();
  const w = stubWallet(), short = w.shortAddress();
  const payload = '0x' + '00'.repeat(64) + '01' + '00'.repeat(16) + body + '00'.repeat(320);
  W.pendingPut(short, { id: 'abcd', asset: 1, kind: 'deposit', uncertain: true, payload,
    amount: '300000', acceptedAt: Date.now(), reclaim: {} });
  const binding = { pending: options => W.reconcilePending(w, options) };
  const ui = createV2Ui({ getWallet: () => ({ v2Root: new Uint8Array(32) }), getBinding: () => binding });
  const root = { innerHTML: '', querySelector: () => null, addEventListener() {} };
  ui.render({ root });
  await ui.refresh();
  assert.match(root.innerHTML, /Deposit unconfirmed/);
  height = 1;
  await W.scanWallet(w);
  ui.state.readAt = 0;
  await ui.refresh();
  assert.deepEqual(W.pendingRead(short), []);
  assert.doesNotMatch(root.innerHTML, /Deposit unconfirmed|may have been sent/);
  assert.match(root.innerHTML, /Final on Ethereum/);
});
test('wallet: concurrent reads scan each block once', async () => {
  const w = stubWallet();
  height = 2;
  await Promise.all([W.view(w), W.view(w), W.scanWallet(w)]);
  assert.deepEqual(w.taken, [1, 2]);
});
test('wallet: a return visit resumes from the kept blocks', async () => {
  const store = memStore(), first = stubWallet();
  W.scanOf(first).cache = await cacheOf(store);
  height = 2; served = [];
  await W.scanWallet(first);
  assert.deepEqual(served, [1]);
  const second = stubWallet();
  W.scanOf(second).cache = await cacheOf(store);
  served = [];
  await W.scanWallet(second);
  assert.deepEqual(served, []);
  assert.deepEqual(second.taken, [1, 2]);
});
test('wallet: kept blocks whose note root the chain does not record are thrown away', async () => {
  const store = memStore();
  await (await cacheOf(store)).save([{ ...blocks[0], noteRoot: h32(99) }]);
  const w = stubWallet();
  W.scanOf(w).cache = await cacheOf(store);
  height = 2; served = [];
  await W.scanWallet(w);
  assert.equal(served.at(-1), 1, 'the node is asked for all of them');
  assert.deepEqual(w.taken, [1, 2]);
  assert.deepEqual(await (await cacheOf(store)).load(), blocks);
});
test('wallet: kept blocks are not taken, and not thrown away, when the chain cannot be read', async () => {
  const store = memStore();
  await (await cacheOf(store)).save(blocks);
  const w = stubWallet();
  W.scanOf(w).cache = await cacheOf(store);
  W.configure({ getLogs: async () => { throw new Error('fetch failed'); } });
  height = 2;
  await assert.rejects(W.scanWallet(w));
  assert.deepEqual(w.taken, []);
  assert.equal(store.m.size, 1);
  W.configure({ getLogs: chainOf(blocks, poolAt) });
});
test('wallet: the deposit index counts as checked only when every record is read', async () => {
  const good = { record: '00'.repeat(128) }, read = [];
  const check = async (answer) => {
    const w = stubWallet(), said = [];
    w.pending = (r) => { if (r[0]) throw new Error('not a deposit'); read.push(r.length); };
    index = answer;
    try { await W.scanWallet(w, (ok) => said.push(ok)); } finally { index = { deposits: [] }; }
    return said;
  };
  height = 0;
  assert.deepEqual(await check({ deposits: [] }), [true]);
  assert.deepEqual(await check({ deposits: [good] }), [true]);
  read.length = 0;
  assert.deepEqual(await check({ deposits: [{ record: 'ff'.repeat(128) }, { record: 'zz' }, good] }), [false]);
  assert.deepEqual(read, [128], 'a bad record does not stop the next one');
  assert.deepEqual(await check({}), [false]);
  assert.deepEqual(await check(null), [false]);
});
test('wallet: reopening checks only unresolved deposits and leaves recovery for the wallet page', async () => {
  const { v2WalletFactory } = await import('../dapp/starfish/wallet/starfish-v2-wallet.js');
  const store = globalThis.localStorage = memStorage();
  const root = new Uint8Array(32).fill(8);
  const factory = v2WalletFactory(), a = factory.forRoot(root), other = factory.forRoot(new Uint8Array(32).fill(9));
  const key = 'tacit-v2-pending:' + await a.shortAddress();
  await other.ready;
  const row = { kind: 'deposit', id: h32(99), payload: 'aa', uncertain: true };
  const save = (...rows) => store.setItem(key, JSON.stringify(rows));
  const original = globalThis.__tacitV2.routeFetch;
  const calls = [];
  let reply;
  globalThis.__tacitV2.routeFetch = async (url, options) => {
    calls.push([options.method || 'GET', url.split('/').at(-1)]);
    return reply ? { ok: true, json: async () => reply } : { ok: false, status: 503 };
  };
  try {
    save({ ...row, uncertain: false }, { ...row, reviewed: true }, { ...row, kind: 'send' });
    assert.equal(await a.hasUncertainDeposit(), false);
    save(row);
    assert.equal(await other.hasUncertainDeposit(), false);
    assert.deepEqual(calls, []);
    const reopened = v2WalletFactory().forRoot(root);
    await reopened.ready;
    assert.deepEqual(calls, [], 'startup preserves uncertain rows for the first visible refresh');
    for (reply of [null, { status: 'queued' }, { status: 'landed', id: h32(98) },
      { status: 'landed', id: row.id, matched: 'effects' }]) {
      assert.equal(await reopened.hasUncertainDeposit(), true);
    }
    reply = { status: 'landed', id: row.id };
    assert.equal(await reopened.hasUncertainDeposit(), false);
    assert.equal(store.getItem(key), JSON.stringify([row]));
    assert.deepEqual(calls, Array(5).fill(['GET', row.id]));
    save(row, { ...row, id: h32(98) });
    assert.equal(await reopened.hasUncertainDeposit(), true, 'another deposit remains unresolved');
    save(row);
    globalThis.__tacitV2.routeFetch = async () => {
      save({ ...row, payload: 'bb' });
      return { ok: true, json: async () => reply };
    };
    assert.equal(await reopened.hasUncertainDeposit(), true, 'a replacement record was not checked');
    globalThis.__tacitV2.routeFetch = () => new Promise(() => {});
    const timer = globalThis.setTimeout;
    globalThis.setTimeout = (fn, ms, ...args) => timer(fn, ms === 5000 ? 1 : ms, ...args);
    try {
      assert.equal(await reopened.hasUncertainDeposit(), true, 'a silent node cannot suppress the warning');
    } finally { globalThis.setTimeout = timer; }
  } finally { globalThis.__tacitV2.routeFetch = original; }
});

test('wallet: the page is told through the adapter, and unreadable saved rows are not "none"', async () => {
  const { v2WalletFactory } = await import('../dapp/starfish/wallet/starfish-v2-wallet.js');
  const store = globalThis.localStorage = memStorage();
  height = 0;
  const a = v2WalletFactory().forRoot(new Uint8Array(32).fill(5)), key = 'tacit-v2-pending:' + await a.shortAddress();
  const check = async () => { const said = []; await a.pendingIncoming({ onDepositIndex: (ok) => said.push(ok) }); return said; };
  assert.deepEqual(await check(), [true]);
  store.setItem(key, '{oops');
  assert.deepEqual(await check(), [false], 'damaged');
  store.setItem(key, '[]');
  assert.deepEqual(await check(), [true]);
  globalThis.localStorage = { ...store, getItem: () => { throw new Error('blocked'); } };
  try { assert.deepEqual(await check(), [false], 'blocked'); } finally { globalThis.localStorage = store; }
});

test('wallet: Tide reads and updates its own pending history even with a matching Starfish account and job', async () => {
  const { v2WalletFactory } = await import('../dapp/starfish/wallet/starfish-v2-wallet.js');
  const store = globalThis.localStorage = memStorage();
  height = 0;
  // Use a subset so a hardcoded scan of the four beta assets cannot pass.
  const asked = [];
  W.configure({ storeTag: 'tide', assets: [{ id: 2 }, { id: 4 }], read: (to, data) => {
    if (data.startsWith('0xb5217bb4')) asked.push(Number('0x' + data.slice(10)));
    return readChain(to, data);
  } });
  try {
    const w = v2WalletFactory().forRoot(new Uint8Array(32).fill(7)), short = await w.shortAddress();
    const key = 'tacit-v2-pending:' + short, tide = 'tide|' + key;
    const beta = JSON.stringify([{ id: 'same', payload: 'aa' }]);
    store.setItem(key, beta);
    store.setItem(tide, JSON.stringify([{ id: 'same', payload: 'bb' }, { id: 'other', payload: 'cc' }]));
    const check = async () => {
      const reports = [];
      asked.length = 0;
      await w.pendingIncoming({ onDepositIndex: ok => reports.push(ok) });
      assert.deepEqual(asked.sort(), [2, 4]);
      return reports;
    };
    assert.deepEqual(Object.keys(await w.balances()), ['2', '4']);
    asked.length = 0;
    const valued = [];
    const view = await W.view({ ...stubWallet(), balance(id) { valued.push(id); return 0n; } });
    assert.deepEqual(asked.sort(), [2, 4]);
    assert.deepEqual(valued, [2, 4]);
    assert.deepEqual(Object.keys(view.balances), ['2', '4']);
    assert.deepEqual(Object.keys(view.noteCounts), ['2', '4']);
    // Only configured slots participate in recovery of the shared box counter.
    const boxKey = (id) => `tide|tacit-v2-box:${short}:${id}`;
    store.setItem(boxKey(1), '{unrelated');
    const address = await w.newBox(2);
    assert.equal(JSON.parse(store.getItem(boxKey(2))).address, address);
    assert.equal(store.getItem(boxKey(1)), '{unrelated');
    store.setItem(boxKey(4), '{unreadable');
    await assert.rejects(w.newBox(2), /could not save the migration address/);
    assert.deepEqual(await check(), [true]);
    assert.equal(W.pendingPut(short, { id: 'same', status: 'queued' }), true);
    const updated = [{ id: 'same', payload: 'bb', status: 'queued' }, { id: 'other', payload: 'cc' }];
    assert.deepEqual(JSON.parse(store.getItem(tide)), updated);
    assert.deepEqual(W.pendingRead(short), updated);
    store.setItem(tide, '{unreadable');
    assert.deepEqual(await check(), [false]);
    assert.equal(W.pendingPut(short, { id: 'new', payload: 'dd' }), false);
    assert.equal(store.getItem(tide), '{unreadable');
    assert.equal(store.getItem(key), beta);
  } finally { W.configure({ storeTag: undefined, assets: undefined, read: readChain }); }
});

test('wallet: a leader landing retains recovery until a matching deposit body is scanned', async () => {
  const { createV2Ui } = await import('../dapp/starfish/wallet/starfish-v2.js');
  globalThis.localStorage = memStorage();
  const w = stubWallet(), short = w.shortAddress(), original = globalThis.__tacitV2.routeFetch;
  const payload = '0x' + '00'.repeat(64) + '01' + '00'.repeat(16) + body + '00'.repeat(320);
  const row = { id: 'abcd', asset: 1, kind: 'deposit', payload, amount: '300000',
    acceptedAt: Date.now() - 8 * 86400000, reclaim: {}, onChain: true, reclaimNow: true };
  const binding = { pending: options => W.reconcilePending(w, options) };
  const open = async () => {
    const ui = createV2Ui({ getWallet: () => ({ v2Root: new Uint8Array(32) }), getBinding: () => binding });
    const root = { innerHTML: '', querySelector: () => null, addEventListener() {} };
    ui.render({ root });
    await ui.refresh();
    assert.match(root.innerHTML, /Confirming on Ethereum/);
    assert.match(root.innerHTML, /Send it yourself/);
    assert.match(root.innerHTML, /Take it back/);
    assert.equal(W.pendingRead(short)[0].payload, payload);
    return { ui, root };
  };
  try {
    height = 0;
    W.pendingPut(short, row);
    globalThis.__tacitV2.routeFetch = async (url, opts) => url.endsWith('/receipt/abcd')
      ? { ok: true, json: async () => ({ id: row.id, status: 'landed', height: 7 }) } : original(url, opts);
    await open();
    const { ui, root } = await open();
    height = 1;
    await W.scanWallet(w);
    ui.state.readAt = 0;
    await ui.refresh();
    assert.deepEqual(W.pendingRead(short), []);
    assert.match(root.innerHTML, /Final on Ethereum/);
    assert.doesNotMatch(root.innerHTML, /Confirming on Ethereum|Send it yourself|Take it back/);
  } finally { globalThis.__tacitV2.routeFetch = original; }
});

for (const matches of [false, true]) test('wallet: spent input with matching output = ' + matches, async () => {
  const { createV2Ui } = await import('../dapp/starfish/wallet/starfish-v2.js');
  globalThis.localStorage = memStorage();
  const w = stubWallet(), short = w.shortAddress();
  const payload = '0x' + '00'.repeat(65 + 3 * 32) + h32(6) + h32(0) + h32(matches ? 4 : 8) + h32(9) + '00'.repeat(96);
  W.pendingPut(short, { id: 'feed', kind: 'send', payload, asset: 1, amount: '300000', acceptedAt: Date.now() });
  const binding = { pending: options => W.reconcilePending(w, options) };
  const ui = createV2Ui({ getWallet: () => ({ v2Root: new Uint8Array(32) }), getBinding: () => binding });
  const root = { innerHTML: '', querySelector: () => null, addEventListener() {} };
  height = 0;
  ui.render({ root });
  await ui.refresh();
  assert.equal(ui.state.progress.id, 'feed');
  height = 2;
  await W.scanWallet(w);
  ui.state.busy = true;
  ui.state.readAt = 0;
  await ui.refresh();
  ui.state.busy = false;
  ui.render();
  assert.deepEqual(W.pendingRead(short), []);
  assert.match(root.innerHTML, matches ? /Final on Ethereum/ : /Input already spent/);
  if (!matches) assert.doesNotMatch(root.innerHTML, /Final on Ethereum|Send it yourself/);
});

test('force rechecks the verified scan after escrow review', async () => {
  globalThis.localStorage = memStorage();
  const wallet = stubWallet();
  const payload = '0x' + '00'.repeat(65 + 3 * 32) + h32(6) + '00'.repeat(192);
  let sends = 0;
  W.configure({ read: async () => '0x' + w32(0), sendTx: async () => { sends++; throw Error('unexpected send'); } });
  height = 2;
  await assert.rejects(W.force(wallet, payload, { confirmPost: async () => {
    await W.scanWallet(wallet);
    return true;
  } }), /already spent/);
  assert.equal(sends, 0);
});

test('an input seen during post review cannot be unlocked by the old confirmation', async () => {
  globalThis.localStorage = memStorage();
  const w = stubWallet(), short = w.shortAddress();
  const payload = '0x' + '00'.repeat(65 + 3 * 32) + h32(6) + '00'.repeat(192);
  const row = { short, id: 'local:check', kind: 'send', status: 'unsent', payload, direct: true, forced: true, forcedOutcome: 'unknown' };
  W.pendingPut(short, row);
  height = 2;
  await assert.rejects(W.reviewForce(w, row, async () => {
    await W.scanWallet(w);
    return true;
  }), /post changed/);
  assert.deepEqual(W.pendingRead(short), [row]);
  await W.reconcilePending(w);
  assert.deepEqual(W.pendingRead(short), []);
});

test('wallet: a saved TAC row without submission evidence stays unverified across reloads', async () => {
  globalThis.localStorage = memStorage();
  const short = stubWallet().shortAddress();
  height = 0;
  const old = { ...dep, asset: 2, txHash: null, at: Date.now() - 86400000 };
  A.addRow(localStorage, short, old);
  for (let i = 0; i < 2; ++i) {
    const v = await W.view(stubWallet());
    assert.equal(v.rows[0].state, 'unverified');
    assert.equal(v.totals[2], undefined);
    assert.equal(v.balances[2], '0');
    assert.equal(A.readRows(localStorage, short)[0].state, 'waiting');
  }
  // A verified scan can still settle the original row.
  height = 1;
  assert.equal((await W.view(stubWallet())).rows[0].state, 'landed');
  height = 0;
  A.addRow(localStorage, short, { ...old, mined: true });
  const held = await W.view(stubWallet());
  assert.equal(held.rows[0].state, 'waiting');
  assert.equal(held.totals[2].arriving, 5000n);
});

test('wallet: a waiting TAC deposit with only a transaction hash still counts as arriving', () => {
  // Test the saved row directly. A fresh settlement pass would change it to sent or mark it mined.
  const row = { ...dep, asset: 2, state: 'waiting', mined: false, txHash: '0x' + h32(77) };
  const shown = W.standing(row, undefined);
  assert.equal(shown.state, 'waiting');
  assert.equal(A.totalsOf([shown])[2].arriving, 5000n);
});

test('wallet: a waiting TAC deposit with only a recovery record still counts as arriving', async () => {
  globalThis.localStorage = memStorage();
  const w = stubWallet(), short = w.shortAddress();
  height = 0;
  A.addRow(localStorage, short, { ...dep, asset: 2, txHash: null, at: Date.now() - 86400000 });
  const pending = { id: dep.id, kind: 'deposit', asset: 2, payload: '0x' + h32(77) };
  W.pendingPut(short, pending);
  const v = await W.view(w);
  assert.equal(v.rows[0].state, 'waiting');
  assert.equal(v.totals[2].arriving, 5000n);
  assert.equal(v.balances[2], '0');
  assert.deepEqual(W.pendingRead(short), [pending]);
});

test('wallet: a known revert survives stale activity reads without suppressing a replacement', async () => {
  globalThis.localStorage = memStorage();
  const w = stubWallet(), short = w.shortAddress(), txHash = '0x' + h32(77);
  W.configure({ txStatus: async () => null });
  height = 0;
  W.pendingPut(short, { id: dep.id, payload: '0x' + h32(77), kind: 'deposit', depositTx: txHash, revertedTx: txHash });
  A.addRow(localStorage, short, { ...dep, txHash });
  W.pendingPut(short, { id: dep.id, receipt: { id: dep.id, status: 'landed' } });
  assert.notEqual((await W.view(w)).rows[0].state, 'failed', 'an exact landing takes precedence');
  W.pendingPut(short, { id: dep.id, receipt: null });
  const before = A.readRows(localStorage, short);
  const v = await W.view(w);
  assert.equal(v.rows[0].state, 'failed');
  assert.deepEqual(v.totals, {});
  assert.equal(W.pendingRead(short)[0].revertedTx, txHash);
  assert.equal(A.commitRows(localStorage, short, before, before)[0].state, 'failed');
  A.addRow(localStorage, short, { ...dep, txHash: '0x' + h32(78) });
  assert.equal(A.commitRows(localStorage, short, before, v.rows)[0].state, 'open');
  assert.equal((await W.view(w)).totals[1].arriving, 5000n);
  const latest = A.readRows(localStorage, short);
  const landed = await settle(latest, seen({ deposits: [dep.marks.body] }));
  A.commitRows(localStorage, short, latest, landed);
  assert.equal(A.commitRows(localStorage, short, latest, latest)[0].state, 'landed');
  W.configure({ txStatus: async () => 'mined' });
});

test('wallet: a reverted direct post no longer leaves the balance, even with a stale activity record', async () => {
  globalThis.localStorage = memStorage();
  const w = stubWallet(), short = w.shortAddress();
  const payload = '0x' + '00'.repeat(65 + 3 * 32) + h32(6) + h32(0) + h32(4) + h32(9) + '00'.repeat(96);
  const id = 'local:revert', tx = '0x' + h32(3);
  height = 0;
  const row = { id, payload, kind: 'send', status: 'unsent', direct: true, forced: true, forcedTx: tx, forcedOutcome: 'reverted' };
  W.pendingPut(short, row);
  A.addRow(localStorage, short, { id, kind: 'withdraw', asset: 1, units: '123', marks: A.marksOf(Buffer.from(payload.slice(2), 'hex')) });
  let view = await W.view(w);
  assert.deepEqual(view.rows, []);
  assert.deepEqual(view.totals, {});
  assert.equal(W.sendLocked(w), false);
  W.pendingPut(short, { id, forcedOutcome: 'reviewed' });
  view = await W.view(w);
  assert.deepEqual(view.rows, []);
  assert.deepEqual(view.totals, {});
  W.pendingPut(short, { id, forcedTx: '0x' + h32(5), forcedOutcome: 'mined' });
  view = await W.view(w);
  assert.equal(view.totals[1].leaving, 123n);
  assert.equal(W.sendLocked(w), true);
  height = 2;
  await W.scanWallet(w);
  await W.reconcilePending(w);
  assert.equal(W.sendLocked(w), false);
  view = await W.view(w);
  assert.equal(view.rows[0].state, 'landed');
  assert.equal(view.totals[1], undefined);
});

test('card: the round dismiss style is for the dismiss button only, never "Resend now" or "Take it back" inside a row', () => {
  const css = readFileSync(new URL('../dapp/starfish/index.html', import.meta.url), 'utf8');
  const round = [...css.matchAll(/^(\.sfc-acts[^{\n]*button[^{\n]*)\{/gm)].map((m) => m[1].trim());
  assert.ok(round.length > 0);
  for (const selector of round) assert.match(selector, /button\[data-dismiss\]/, selector);
});

let failed = 0;
for (const [name, f] of tests) {
  try { await f(); console.log('  ok  ' + name); } catch (e) { failed++; console.log('FAIL  ' + name + '\n', e); }
}
console.log(`\n${tests.length - failed}/${tests.length} passed`);
process.exit(failed ? 1 : 0);
