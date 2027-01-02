// The Starfish wallet where an answer is late, lost or old: a post the wallet app never answered for, a deposit mined after the leader gave it up, a leader that has just
// started, a review left open, a swap whose spend was refused, a list of swaps two tabs write to. Real wallet code and WASM arithmetic over a fake chain and leader; no network.
//   node --test tests/starfish-wallet-edges.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { W, land, makeWallet, answer, queue, leader, reply, state, mem, rowsOf, spends, w32, sel, OWNER } from './lib/starfish-fake.mjs';

const real = Date.now;
let ahead = 0;
Date.now = () => real() + ahead;
const hex = (b) => '0x' + Buffer.from(b).toString('hex');
const TO = '0x' + 'dd'.repeat(20), OTHER = '0x' + 'ee'.repeat(20);
for (let i = 0; i < 20; i++) land();
const states = async (w) => (await W.view(w)).rows.map((r) => [r.kind, r.state, !!r.post]);

test('a post the wallet app never answered for is never followed by a second payment', async () => {
  const w = makeWallet([{ asset: 1, value: 500_000_000n, nf: 'ab'.repeat(32), at: 5 }, { asset: 1, value: 700_000_000n, nf: 'cd'.repeat(32), at: 6 }], 'a001');
  let sent = [], reaches = true;
  W.configure({ sendTx: async (tx) => { sent.push(tx); if (reaches) queue.post(Buffer.from(tx.data.slice(2 + 8 + 128), 'hex').subarray(0, Number(BigInt('0x' + tx.data.slice(2 + 8 + 64, 2 + 8 + 128)))).toString('hex')); throw Object.assign(new Error('Request expired. Please try again.'), { code: -32000 }); } });
  const asked = [];
  const press = async (to = TO) => { const r = await W.send(w, 1, 100_000_000n, to, { ethereum: true, direct: true, confirm: async () => true }); return W.force(w, r.payload, { direct: true, confirmPost: async (i) => { asked.push(!!i.again); return true; } }); };
  // it went out, and the answer was lost
  const e = await press().then(() => null, (x) => x);
  assert.equal(e.unsure, true);
  assert.match(e.message, /cannot tell whether the spend was posted/);
  assert.equal(sent.length, 1);
  assert.deepEqual(await states(w), [['withdraw', 'unanswered', true]]);
  // another payment waits, by either road; the same one is found in the contract's queue and not posted again
  await assert.rejects(W.send(w, 1, 50_000_000n, OTHER, { ethereum: true, confirm: async () => true }), /may be on its way|still landing/);
  await assert.rejects(press(), /already forced on Ethereum \(number 0 in the chain's queue\)|still landing/);
  assert.equal(sent.length, 1);
  assert.equal(rowsOf(w).length, 1);
  assert.equal(rowsOf(w)[0].forcedIn, 0);
  assert.deepEqual(await states(w), [['withdraw', 'waiting', false]]);
  assert.equal(new Set([...spends.values()].map((x) => x.nf)).size, 1, 'one spend was ever made');
  // a block takes it: done, and paid once
  const o = [...spends.values()][0];
  land({ nullifiers: [o.nf], leaves: [o.leaf], memos: ['00'.repeat(1152)] });
  await W.scanWallet(w); await W.reconcilePending(w);
  assert.equal(rowsOf(w).length, 0);

  // one that never went: the same payment asks first (it may be posted already), and half an hour without it in the queue frees the next
  reaches = false; sent = []; asked.length = 0;
  const e2 = await press().then(() => null, (x) => x);
  assert.equal(e2.unsure, true);
  await assert.rejects(press(OTHER), /may be on its way/);
  await assert.rejects(press(), /cannot tell whether/);
  assert.deepEqual(asked, [false, true], 'the second post of it says what it may cost');
  assert.equal(rowsOf(w).length, 1, 'the same spend, not a second one beside it');
  ahead += 31 * 60_000;
  await W.reconcilePending(w);
  assert.equal(rowsOf(w)[0].forcedLost, false);
  assert.ok((await states(w)).some((x) => x.join() === 'withdraw,unsent,true'), 'its row says it did not go out');
  await W.clearToSpend(w);
  W.dismissRow(w.shortAddress(), rowsOf(w)[0].id);
  assert.equal(rowsOf(w).length, 0);
});

test('a wallet app that says no is taken at its word', async () => {
  const w = makeWallet([{ asset: 1, value: 500_000_000n, nf: 'a2'.repeat(32), at: 5 }], 'a002');
  W.configure({ sendTx: async () => { throw Object.assign(new Error('User rejected the request.'), { code: 4001 }); } });
  const r = await W.send(w, 1, 100_000_000n, TO, { ethereum: true, direct: true, confirm: async () => true });
  await assert.rejects(W.force(w, r.payload, { direct: true }), /User rejected/);
  assert.ok(!rowsOf(w)[0].forcedLost);
  await W.clearToSpend(w);
});

// ── deposits ──
const ID = 'ab'.repeat(32), TX = '0x' + '22'.repeat(32), REFUND = '0x' + '11'.repeat(20);
const depositRow = (short, over = {}) => {
  const p = new Uint8Array(900); p[64] = 1; p.fill(9, 81, 113);
  const row = { id: ID, payload: hex(p), kind: 'deposit', asset: 1, amount: '100000000', acceptedAt: Date.now() - 61 * 60_000, short, txHash: TX, status: 'queued', reclaim: { asset: '0x' + w32(1), shares: '99000000', amount: '100000000', body: '0x' + '09'.repeat(32), refund: REFUND }, ...over };
  mem.set('tacit-v2-pending:' + short, JSON.stringify([row]));
  return row;
};
const contract = { held: false, mined: false, looks: 0 };
const readDeposit = (to, data) => {
  const s = data.slice(2, 10);
  if (s === '0aea3f4f') return '0x' + w32(7);
  if (s === '1808eeb8') { contract.looks++; return '0x' + (contract.held ? w32(BigInt(REFUND)) + w32(Math.floor(Date.now() / 1000)) + w32(0) : w32(0) + w32(0) + w32(0)); }
  return answer(to, data);
};
const onDeposits = () => W.configure({ read: async (to, d) => readDeposit(to, d), readEach: async (to, d) => [readDeposit(to, d), readDeposit(to, d)], txStatus: async () => (contract.mined ? 'mined' : null) });
const offDeposits = () => W.configure({ read: async (to, d) => answer(to, d), readEach: async (to, d) => [answer(to, d), answer(to, d), answer(to, d)], txStatus: async () => null });

test('a deposit mined just after it was read as not there keeps the only record it can be taken back with, and is handed to the leader again', async () => {
  const short = 'd001', w = { shortAddress: () => short };
  Object.assign(contract, { held: false, mined: false });
  onDeposits();
  const posts = [];
  leader.receipt = (id) => reply(200, { id, status: 'refused', error: 'its deposit was not made on Ethereum in time' });
  leader.spend = (b) => { posts.push(b.payload); return reply(200, { id: ID, status: 'queued' }); };
  const row = depositRow(short), said = [];
  await W.reconcilePending(w, { onStage: (s, i) => said.push(i.message || s) });
  assert.equal(W.pendingRead(short)[0].shelved, true);
  assert.match(said[0], /Ethereum holds no deposit/);
  contract.held = contract.mined = true;       // mined now: the next pass is seconds later
  said.length = 0;
  await W.reconcilePending(w, { onStage: (s, i) => said.push(i.message || s) });
  assert.equal(W.pendingRead(short).length, 1, 'kept');
  assert.equal(W.pendingRead(short)[0].payload, row.payload);
  assert.ok(!said.some((x) => /sent back/.test(x)), said.join(' | '));
  ahead += 61_000;
  await W.reconcilePending(w);
  const now = W.pendingRead(short)[0];
  assert.equal(now.onChain, true);
  assert.deepEqual([...new Set(posts)], [row.payload], 'the same bytes go to the leader again');
  // and one that really went back is still let go of
  contract.held = false; ahead += 61_000;
  W.pendingPut(short, { id: ID, seenHeld: true });
  said.length = 0;
  await W.reconcilePending(w, { onStage: (s, i) => said.push(i.message || s) });
  assert.equal(W.pendingRead(short).length, 0);
  assert.match(said.join(' '), /sent back to its refund address/);
  offDeposits(); leader.receipt = null;
});

test('a deposit whose post is queued says so, wherever the node put the reason', async () => {
  const revert = () => { throw Object.assign(new Error('execution reverted'), { rpc: { code: 3, message: 'execution reverted', data: '0x3c8046cf' } }); };
  W.configure({ read: async () => revert(), sendTx: async () => assert.fail('nothing is sent') });
  await assert.rejects(W.takeBackDeposit({ asset: '0x' + w32(1), shares: '99', amount: '100', body: '0x' + '09'.repeat(32), refund: REFUND }), /waiting for a block, so it cannot be taken back now/);
  depositRow('d002');
  await assert.rejects(W.reclaim({ shortAddress: () => 'd002' }, ID), /forced entry for this deposit is queued/);
  offDeposits();
});

test('a block the leader is building is shown while it is, and not kept with the row', async () => {
  const short = 'd003';
  mem.set('tacit-v2-pending:' + short, JSON.stringify([{ id: ID, payload: '0x' + '00'.repeat(900), kind: 'send', asset: 1, amount: '1', acceptedAt: Date.now(), status: 'queued' }]));
  leader.receipt = (id) => reply(200, { id, status: 'building', height: 620 });
  const [row] = await W.reconcilePending({ shortAddress: () => short });
  assert.deepEqual([row.status, row.receipt?.status, row.receipt?.height], ['queued', 'building', 620]);
  assert.ok(!W.pendingRead(short)[0].receipt);
  leader.receipt = null;
});

test('a leader that is reading its blocks again is waited for, never taken for an empty wallet', async () => {
  const w = makeWallet([{ asset: 1, value: 500_000_000n, nf: 'a5'.repeat(32), at: 5 }], 'a005');
  W.configure({ syncWaitMs: 60 });
  state.height = 3; state.extra = { starting: true, retryMs: 10 };
  await assert.rejects(W.scanWallet(w), (e) => e.syncing === true && /has just started/.test(e.message));
  state.height = null; state.extra = { starting: false };
  await W.scanWallet(w);
  assert.ok(w.balance(1) > 0n);
  W.configure({ syncWaitMs: 0 }); state.extra = {};
});

// ── swaps ──
const CALLS = '0x' + 'c1'.repeat(20), IMPL = '0x' + 'e1'.repeat(20);
const readSwap = (to, data) => {
  const s = data.slice(2, 10), a = String(to).toLowerCase();
  if (a === CALLS && s === sel('BOX_IMPL()')) return '0x' + w32(BigInt(IMPL));
  if (a === CALLS && s === W.CALLS_SEL.escrowOf) return '0x' + w32(BigInt(W.escrowLocal(CALLS, IMPL, data.slice(10 + 64))));
  if (a === CALLS && s === 'abbdf9af') return '0x' + w32(0);
  if (s === '70a08231' || s === '4d2301cc' || s === 'a7bd6f1b') return '0x' + w32(0);
  if (s === '5e0d443f') return '0x' + w32(BigInt('0x' + data.slice(10 + 128, 10 + 192)) * 9_999n / 10_000n / 10n ** 12n);
  return answer(to, data);
};
const onSwaps = (more = {}) => W.configure({ exitAndCall: true, contracts: { calls: CALLS }, read: async (to, d) => readSwap(to, d), readEach: async (to, d) => [readSwap(to, d), readSwap(to, d), readSwap(to, d)], ...more });
const toStable = (w, o = {}) => W.exitToStable(w, 100_000_000_000n, 'usdc', TO, { announce: false, ...o });

test('a swap out says its fee, is held to it, and does not go out at a price from before a long wait', async () => {
  const w = makeWallet([{ asset: 3, value: 400_000_000_000n, nf: 'a6'.repeat(32), at: 2 }], 'a006');
  onSwaps();
  let sent = null, shown = null;
  W.setSpender(async (_w, asset, value, escrow, o) => { await o.beforePost?.(); sent = { value, escrow, maxTip: o.maxTip }; return { id: 'x' }; });
  await toStable(w, { confirm: async (info) => { shown = info; return true; } });
  assert.ok(BigInt(shown.fee) > 0n);
  assert.ok(sent.maxTip >= BigInt(shown.fee) && sent.maxTip <= BigInt(shown.fee) * 2n, 'a fee that rose since is not paid unseen');
  const kept = W.intentsRead(w.shortAddress()).length;
  sent = null;
  await assert.rejects(toStable(w, { confirm: async () => { ahead += 30 * 60_000; return true; } }), /left open for a while/);
  assert.equal(sent, null);
  assert.equal(W.intentsRead(w.shortAddress()).length, kept, 'no row for a swap that did not start');
});

test('a swap whose spend the leader refused did not start, and says so', async () => {
  const w = makeWallet([{ asset: 3, value: 400_000_000_000n, nf: 'a7'.repeat(32), at: 2 }], 'a007'), short = w.shortAddress();
  onSwaps();
  W.setSpender((...a) => W.send(...a));
  leader.spend = () => reply(400, { error: 'no' });
  await assert.rejects(toStable(w, { confirm: async () => true }), /did not take this/);
  const [row] = W.intentsRead(short), [spend] = rowsOf(w);
  assert.equal(String(spend.recipient).toLowerCase(), row.escrow.toLowerCase());
  assert.deepEqual([(await W.intentStands(short, row)).state, (await W.intentStands(short, row)).unsent], ['waiting', true]);
  // dismissed: the same answer, with the spend's bytes gone
  W.dismissRow(short, spend.id);
  assert.equal(rowsOf(w).length, 0);
  assert.equal((await W.intentStands(short, W.intentsRead(short)[0])).unsent, true);
  // one whose answer was lost may have gone: it is not said to have stayed
  const u = makeWallet([{ asset: 3, value: 400_000_000_000n, nf: 'a8'.repeat(32), at: 2 }], 'a008');
  leader.spend = () => { throw new TypeError('Failed to fetch'); };
  await assert.rejects(toStable(u, { confirm: async () => true, postTries: 0 }), (e) => e.unanswered === true);
  assert.ok(!(await W.intentStands(u.shortAddress(), W.intentsRead(u.shortAddress())[0])).unsent);
  leader.spend = () => reply(200, { id: ID, status: 'queued' });
});

test('swaps found again on Ethereum are added to the list as it is then: one made in another tab meanwhile stays, and one marked done is looked at again', async () => {
  const from = makeWallet([{ asset: 3, value: 400_000_000_000n, nf: 'a9'.repeat(32), at: 2 }], 'a009'), into = makeWallet([], 'a010'), short = into.shortAddress();
  onSwaps();
  W.setSpender(async (_w, _a, _v, _e, o) => { await o.beforePost?.(); return { id: 'x' }; });
  await toStable(from, { confirm: async () => true });
  await toStable(from, { confirm: async () => true });
  const [one, two] = W.intentsRead(from.shortAddress()), key = [...mem.keys()].find((k) => k.endsWith(from.shortAddress()) && /intent/.test(k)), mineKey = key.replace(from.shortAddress(), short);
  const stored = JSON.parse(mem.get(key));
  mem.set(mineKey, JSON.stringify([{ ...stored[1], status: 'done' }]));
  const log = (r) => ({ topics: ['0x0', '0x' + w32(BigInt(r.escrow))], data: '0x' + w32(32) + W.encodeIntent(r.intent) });
  W.configure({ getLogs: async () => [log(one), log(two)] });
  const found = await W.recoverIntents(into, { addresses: [TO], only: async () => {
    const now = JSON.parse(mem.get(mineKey));
    if (now.length === 1) mem.set(mineKey, JSON.stringify([...now, { ...stored[0], escrow: '0x' + '77'.repeat(20), note: 'made in another tab' }]));
    return true;
  } });
  assert.equal(found.length, 2);
  const rows = JSON.parse(mem.get(mineKey));
  assert.deepEqual(rows.map((r) => [r.escrow.toLowerCase(), r.status]).sort(), [[one.escrow.toLowerCase(), 'saved'], [two.escrow.toLowerCase(), 'saved'], ['0x' + '77'.repeat(20), stored[0].status]].sort());
  // and a file adds its own beside them, each once
  assert.equal(await W.importIntents(into, W.exportIntents(from)), 0);
});

test('the coin a deposit is paid with is priced by endpoints that agree', async () => {
  const c = { chain: '0x' + '01'.repeat(20), usdc: '0x' + '02'.repeat(20), stableZap: '0x' + '03'.repeat(20), stableZap2: '0x' + '03'.repeat(20) };
  const say = (...xs) => W.configure({ read: async () => '0x' + w32(xs[0]), readEach: async () => xs.map((x) => '0x' + w32(x)) });
  say(1_000_000n, 1_000_000n, 2_000_000n);
  assert.equal(await W.stableOut(c, 'usdc', 1n), 1_000_000n);
  say(900_000n, 1_000_000n);
  await assert.rejects(W.stableOut(c, 'usdc', 1n), /disagree/);
  offDeposits();
});
