// A deposit on Ethereum whose spend the leader lost (receipt 404) or could not take (restarting: 503) is resent by itself, calmly, on a backoff;
// a refused deposit offers "Take it back" only from its reclaimAt, and never for one whose transaction never mined.
//   node --test tests/starfish-deposit-resend.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

const DAPP = new URL('../dapp/', import.meta.url).href;
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, next) {
  if (s.startsWith('/') && s.includes('?cb=')) return { url: new URL('.' + s.split('?')[0], ${JSON.stringify(DAPP)}).href, format: 'module', shortCircuit: true };
  if (s.startsWith('/') && s.endsWith('.js')) return { url: new URL('.' + s, ${JSON.stringify(DAPP)}).href, format: 'module', shortCircuit: true };
  const r = await next(s, c);
  return r.url.startsWith(${JSON.stringify(DAPP)}) && r.url.endsWith('.js') ? { ...r, format: 'module' } : r;
}`));
let store = new Map();
globalThis.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => { store.set(k, String(v)); }, removeItem: (k) => { store.delete(k); }, key: (i) => [...store.keys()][i] ?? null, get length() { return store.size; } };
const reply = (status, body) => ({ ok: status < 300, status, json: async () => body });
let leader = { receipt: () => reply(404, {}), spend: () => reply(200, { id: 'new1', status: 'queued' }) }, posts = 0;
(globalThis.__tacitV2 ||= {}).routeFetch = async (url, init) => {
  if (String(url).includes('/receipt/')) return leader.receipt();
  if (String(url).endsWith('/spend')) { posts++; return leader.spend(init); }
  return reply(404, {});
};
const wm = await import('../dapp/starfish/wallet/starfish-v2-wallet.js');
const T = wm.__test;
wm.configureV2Wallet({ chainId: 1 });
const wallet = { shortAddress: () => 'd00d' };
const rows = () => JSON.parse(store.get('tacit-v2-pending:d00d') || '[]');
const row = (id, extra = {}) => ({ id, kind: 'deposit', payload: '0x' + 'cd'.repeat(400), acceptedAt: Date.now() - 60_000, status: 'queued', txHash: '0x' + '11'.repeat(32), ...extra });

test('receipt 404 on a mined deposit: the kept spend is resent and the row follows the new id', async () => {
  store = new Map(); posts = 0;
  store.set('tacit-v2-pending:d00d', JSON.stringify([row('old1')]));
  leader = { receipt: () => reply(404, {}), spend: () => reply(200, { id: 'new1', status: 'queued' }) };
  const stages = [];
  await T.reconcilePending(wallet, { onStage: (s) => stages.push(s) });
  assert.equal(posts, 1, 'sent once');
  assert.ok(stages.includes('retrying'));
  assert.deepEqual(rows().map((r) => r.id), ['new1']);
  assert.ok(!rows()[0].leader, 'back to waiting for a block');
  assert.equal(T.standing({ kind: 'deposit', state: 'waiting', mined: true, at: Date.now() }, { receipt: { status: 'missing' } }).state, 'resending', 'shown as resending while the receipt is missing');
});
test('leader restarting (503): kept, retried on a backoff, then accepted', async () => {
  store = new Map(); posts = 0;
  store.set('tacit-v2-pending:d00d', JSON.stringify([row('r1')]));
  let up = false;
  leader = { receipt: () => reply(404, {}), spend: () => (up ? reply(200, { id: 'r1', status: 'queued' }) : reply(503, { error: 'starting' })) };
  await T.reconcilePending(wallet);
  assert.equal(posts, 1);
  assert.equal(rows().length, 1, 'never dropped');
  assert.equal(rows()[0].leader, 'restarting');
  assert.equal(rows()[0].tries, 1);
  assert.ok(rows()[0].retryAt > Date.now() + 10_000 && rows()[0].retryAt <= Date.now() + 15_000, 'next try in 15 s');
  assert.notEqual(rows()[0].status, 'refused', 'never shown as refused');
  assert.equal(T.standing({ kind: 'deposit', state: 'waiting', mined: true, at: Date.now() }, rows()[0]).state, 'restarting');
  await T.reconcilePending(wallet);
  assert.equal(posts, 1, 'not before its time');
  await T.reconcilePending(wallet, { now: Date.now() + 16_000 });
  assert.equal(posts, 2);
  assert.equal(rows()[0].tries, 2);
  assert.ok(rows()[0].retryAt > Date.now() + 25_000, 'then 30 s');
  assert.deepEqual([1, 2, 3, 4, 9].map(T.resendDelay), [15_000, 30_000, 60_000, 120_000, 120_000], 'capped at 2 minutes');
  up = true;
  await T.reconcilePending(wallet, { now: Date.now() + 40_000 });
  assert.equal(posts, 3);
  assert.equal(rows()[0].leader, null);
  assert.equal(rows()[0].tries, 0);
});
test('a leader that does not answer the receipt read shows as restarting, not refused', async () => {
  store = new Map(); posts = 0;
  store.set('tacit-v2-pending:d00d', JSON.stringify([row('u1')]));
  leader = { receipt: () => reply(503, {}), spend: () => reply(503, {}) };
  await T.reconcilePending(wallet);
  assert.equal(rows()[0].leader, 'restarting');
  assert.equal(posts, 0, 'a receipt that could not be read is not a lost spend');
});
test('a mined deposit with no live receipt after 15 minutes: safe, with Resend now', async () => {
  const r = { kind: 'deposit', state: 'waiting', mined: true, at: Date.now() - 16 * 60_000 };
  assert.equal(T.standing(r, { receipt: { status: 'missing' } }).state, 'stalled');
  assert.equal(T.standing(r, { receipt: { status: 'queued' } }).state, 'waiting', 'a live receipt is just waiting');
  store = new Map(); posts = 0;
  store.set('tacit-v2-pending:d00d', JSON.stringify([row('s1', { retryAt: Date.now() + 100_000, tries: 3 })]));
  leader = { receipt: () => reply(404, {}), spend: () => reply(200, { id: 's1', status: 'queued' }) };
  await T.resendNow(wallet, 's1');
  assert.equal(posts, 1, 'Resend now does not wait for the backoff');
  assert.equal(rows()[0].tries, 0);
  assert.equal(rows()[0].retryAt, 0);
  assert.equal(rows()[0].leader, null);
});
test('Take it back: only from reclaimAt, and never for a deposit that never mined', () => {
  const refused = { kind: 'deposit', state: 'reclaimable' }, now = Date.now();
  assert.equal(T.standing(refused, { onChain: true, reclaimAt: now / 1000 + 3600 }).state, 'held');
  assert.equal(T.standing(refused, { onChain: true, reclaimAt: now / 1000 + 3600 }).reclaimAt > 0, true, 'with the date it can be taken back');
  assert.equal(T.standing(refused, { onChain: true, reclaimAt: now / 1000 - 1 }).state, 'reclaimable');
  assert.equal(T.standing(refused, { onChain: true, reclaimAt: now / 1000 + 3600, reclaimNow: true }).state, 'reclaimable', 'the node says it may be reclaimed now');
  assert.equal(T.standing(refused, { onChain: false }).state, 'notmade');
  assert.equal(T.standing(refused, {}).state, 'held', 'not yet read: no offer');
});

test('manual resend checks for a mined revert and rechecks the row after the read', async () => {
  const hash = '0x' + 'ab'.repeat(32), key = 'tacit-v2-pending:d00d';
  for (const removed of [false, true]) {
    store = new Map(); posts = 0;
    store.set(key, JSON.stringify([row('dead', { depositTx: hash })]));
    T.configure({ depositReceipt: async () => {
      if (removed) store.delete(key);
      return { transactionHash: hash, status: '0x0', blockHash: '0x' + '12'.repeat(32) };
    } });
    await assert.rejects(T.resendNow(wallet, 'dead'), removed ? /changed/ : /Check this deposit/);
    assert.equal(posts, 0);
    if (removed) assert.deepEqual(rows(), []);
    else assert.equal(rows()[0].revertedTx, hash);
  }
});

test('two refreshes and a poll share one resend while the receipt stays missing', async () => {
  store = new Map(); posts = 0;
  const saved = row('abcd');
  store.set('tacit-v2-pending:d00d', JSON.stringify([saved]));
  leader = { receipt: () => reply(404, {}), spend: () => reply(200, { id: saved.id, status: 'queued' }) };
  await Promise.all([T.reconcilePending(wallet), T.reconcilePending(wallet)]);
  assert.equal(posts, 1);
  await T.waitReceipt(saved, { short: 'd00d', timeoutMs: 0 });
  assert.equal(posts, 1);
  await T.reconcilePending(wallet, { now: Date.now() + 16_000 });
  assert.equal(posts, 2);
});

test('a queued reply followed by repeated 404s does not post every second', async () => {
  store = new Map(); posts = 0;
  const saved = row('abcd'), clock = Date.now;
  store.set('tacit-v2-pending:d00d', JSON.stringify([saved]));
  let now = clock();
  Date.now = () => now;
  leader = { receipt: () => { now += 3000; return reply(404, {}); }, spend: () => reply(200, { id: saved.id, status: 'queued' }) };
  try { await T.waitReceipt(saved, { short: 'd00d', timeoutMs: 6000 }); }
  finally { Date.now = clock; }
  assert.equal(posts, 1);
});

test('a contradicted landing only reopens when the contract still holds the deposit', async () => {
  const word = value => BigInt(value).toString(16).padStart(64, '0');
  const reclaim = { asset: word(1), shares: '123', amount: '123', body: word(2), refund: '11'.repeat(20) };
  for (const action of ['missing', 'refused', 'manual', 'frozen', 'absent', 'offline']) {
    store = new Map(); posts = 0;
    const receipt = { id: 'aa11', status: 'landed' };
    T.pendingPut('d00d', row('aa11', { reclaim, receipt, status: 'landed' }));
    T.configure({ read: async (_, data) => {
      if (action === 'offline') throw Error('offline');
      if (data === '0x054f7d9c') return '0x' + word(action === 'frozen' ? 1 : 0);
      return '0x' + (data.startsWith('0x1808eeb8') ? word(action === 'absent' ? 0 : 1) + word(1) + word(0) : word(2));
    } });
    leader = { receipt: () => action === 'refused' ? reply(200, { id: 'aa11', status: 'refused', error: 'not takeable now' }) : reply(404, {}),
      spend: () => reply(200, { id: 'aa11', status: 'queued' }) };
    const stages = [];
    if (action === 'manual') await T.resendNow(wallet, 'aa11');
    else await T.reconcilePending(wallet, { onStage: stage => stages.push(stage) });
    assert.equal(posts, ['missing', 'manual'].includes(action) ? 1 : 0, action);
    assert.equal(rows()[0].status, posts ? 'queued' : action === 'refused' ? 'refused' : action === 'frozen' ? 'missing' : 'landed', action);
    assert.equal(stages.includes('held'), ['missing', 'refused', 'frozen'].includes(action));
    assert.deepEqual(rows()[0].reclaim, reclaim);
    assert.equal(rows()[0].payload, row('aa11').payload);
    assert.equal(rows()[0].frozen, undefined, 'freeze state is read afresh');
  }
});

test('automatic deposit retry respects own-node trust when the leader loses a landing', async t => {
  const word = n => n.toString(16).padStart(64, '0');
  const held = '0x' + word(1) + word(123) + word(0);
  const absent = '0x' + word(0).repeat(3);
  const own = () => 1;
  const original = leader;
  t.after(() => {
    leader = original;
    T.configure({ quorum: undefined, readEach: undefined, read: undefined, sendTx: undefined });
  });

  for (const [label, quorum, answers, retry, flags] of [
    ['own node confirms held', own, [held], true],
    ['default needs two pending answers', undefined, [held, null], false],
    ['default quorum agrees', undefined, [held, held], true],
    ['own node reports absent', own, [absent], false],
    ['conflicting answers', own, [held, absent], false],
    ['uncertain deposit', own, [held], false, { uncertain: true }],
    ['reverted deposit', own, [held], false, { revertedTx: '0x' + '11'.repeat(32) }],
  ]) {
    store = new Map(); posts = 0;
    const id = 'aa11', receipt = { id, status: 'landed' };
    const reclaim = { asset: word(1), shares: '123', amount: '123', body: word(3), refund: '11'.repeat(20) };
    const saved = row(id, { reclaim, receipt, status: 'landed', ...flags });
    T.pendingPut('d00d', saved);
    const spends = [], transactions = [];
    let pendingReads = 0;
    leader = { receipt: () => reply(404, {}), spend: init => {
      spends.push(JSON.parse(init.body).payload);
      return reply(200, { id, status: 'queued' });
    } };
    T.configure({
      quorum, read: async () => '0x' + word(0),
      readEach: async (_, data) => {
        // Agree on the key even when only one reader answers pending(key).
        if (data === '0x1808eeb8' + word(2)) { pendingReads++; return answers; }
        return answers.map(() => '0x' + word(data.startsWith('0x0aea3f4f') ? 2 : 0));
      },
      sendTx: async tx => { transactions.push(tx); },
    });
    await T.reconcilePending(wallet);
    if (!flags) assert.ok(pendingReads > 0, label);
    assert.equal(posts, retry ? 1 : 0, label);
    assert.deepEqual(spends, retry ? [saved.payload] : [], label);
    assert.deepEqual(transactions, [], label);
    assert.equal(rows()[0].status, retry ? 'queued' : 'landed', label);
    assert.deepEqual(rows()[0].reclaim, reclaim, label);
  }
});

test('a matching failed receipt needs two agreeing readers and no successful one', async () => {
  const hash = '0x' + 'ab'.repeat(32);
  const failed = { transactionHash: hash, blockHash: '0x' + 'cd'.repeat(32), status: '0x0' };
  const success = { ...failed, status: '0x1' };
  const read = (...rows) => wm.depositReceiptFrom(rows.map(row => async () => {
    if (!row) throw Error('offline');
    return row;
  }), hash);
  assert.equal(await read(failed, null), null);
  assert.equal(await read(failed, { ...failed, blockHash: hash }), null);
  assert.equal(await read(failed, { ...failed, transactionHash: failed.blockHash }), null);
  assert.equal(await read(failed, failed, null), failed);
  assert.equal(await read(failed, failed, success), success);
});

test('home activity explains a forced entry without offering a blocked manual resend', async () => {
  const { readFileSync } = await import('node:fs');
  const { runInNewContext } = await import('node:vm');
  const source = readFileSync(new URL('../dapp/starfish/card.js', import.meta.url), 'utf8');
  const calmLine = runInNewContext(source.slice(source.indexOf('const utcDate ='), source.indexOf('function paintActs(')) + '; calmLine', { S: {} });
  const activity = { kind: 'deposit', id: 'ab12', state: 'waiting', at: Date.now() - 20 * 60_000, mined: true };
  const pending = { leader: 'restarting', forced: true, onChain: true };
  for (const forcedOutcome of [null, 'mined']) {
    const saved = { ...pending, forcedOutcome };
    const html = calmLine(T.standing(activity, saved));
    assert.doesNotMatch(html, /data-resend|will be resent/);
    assert.match(html, forcedOutcome ? /confirmed the forced entry/ : /unconfirmed/);
    const due = T.standing({ ...activity, state: 'reclaimable' }, { ...saved, reclaimNow: true, error: 'not takeable now' });
    assert.match(calmLine(due), /data-reclaim/);
    assert.doesNotMatch(calmLine(due), /data-resend/);
  }
  assert.match(calmLine(T.standing(activity, { ...pending, forcedOutcome: 'reverted' })), /data-resend/);
  const paused = T.standing({ ...activity, kind: 'send' }, { ...pending, leader: 'paused' });
  assert.match(calmLine(paused), /Automatic retries paused/);
  const local = row('local:freeze');
  store = new Map([['tacit-v2-pending:d00d', JSON.stringify([local])]]);
  T.configure({ read: async () => '0x' + '1'.padStart(64, '0') });
  assert.equal((await T.reconcilePending(wallet))[0].frozen, true);
  assert.match(calmLine(T.standing(activity, pending)), /data-reclaim/);
  for (const onChain of [false, undefined]) {
    const frozen = calmLine(T.standing(activity, { ...pending, onChain }));
    assert.match(frozen, /chain is frozen/);
    assert.doesNotMatch(frozen, /data-reclaim|data-resend/);
  }
});


test('a spend refused when it is sent again: said as refused, tried ever less often, and back in line once a leader takes it', async () => {
  store = new Map(); posts = 0;
  T.configure({ read: async () => '0x' + '0'.repeat(64) });
  store.set('tacit-v2-pending:d00d', JSON.stringify([{ id: 'f1', kind: 'send', payload: '0x' + 'cd'.repeat(400), acceptedAt: Date.now() - 60_000, status: 'queued' }]));
  let up = false;
  leader = { receipt: () => reply(404, {}), spend: () => (up ? reply(200, { id: 'f1', status: 'queued' }) : reply(400, { error: 'its anchor is too old' })) };
  await T.reconcilePending(wallet);
  assert.equal(posts, 1);
  assert.equal(rows()[0].status, 'refused');
  assert.ok(rows()[0].retryAt > Date.now() + 50_000, 'a minute before it is tried again');
  assert.equal(T.standing({ kind: 'send', state: 'waiting' }, rows()[0]).state, 'refused', 'not shown as in line');
  await T.reconcilePending(wallet);
  await T.reconcilePending(wallet, { now: Date.now() + 30_000 });
  assert.equal(posts, 1, 'not before its time');
  await T.reconcilePending(wallet, { now: Date.now() + 61_000 });
  assert.equal(posts, 2);
  assert.equal(rows()[0].refusals, 2);
  assert.ok(rows()[0].retryAt > Date.now() + 110_000, 'then two minutes');
  up = true;
  await T.reconcilePending(wallet, { now: Date.now() + 125_000 });
  assert.equal(posts, 3);
  assert.deepEqual([rows()[0].status, rows()[0].refusals, rows()[0].refusedAt], ['queued', 0, 0]);
  assert.equal(T.standing({ kind: 'send', state: 'waiting' }, rows()[0]).state, 'waiting');
  const deposit = { kind: 'deposit', state: 'waiting', mined: true, at: Date.now() };
  assert.equal(T.standing(deposit, { refusedAt: 1, onChain: true, reclaimAt: Date.now() / 1000 + 3600 }).state, 'held', 'a deposit the contract holds says it is safe and waiting');
  assert.notEqual(T.standing(deposit, { refusedAt: 1, onChain: false }).state, 'notmade', 'one not on Ethereum yet is not called failed');
});
