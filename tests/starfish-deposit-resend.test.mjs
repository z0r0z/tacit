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
(globalThis.__tacitV2 ||= {}).routeFetch = async (url) => {
  if (String(url).includes('/receipt/')) return leader.receipt();
  if (String(url).endsWith('/spend')) { posts++; return leader.spend(); }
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

test('a send refused when it is sent again is over: said so, and never posted again by the page (its owner may have paid another way)', async () => {
  for (const later of [() => reply(404, {}), () => reply(200, { id: 'f1', status: 'refused', error: 'the mempool is full, and a spend worth more to the leader took its place' })]) {
    store = new Map(); posts = 0;
    store.set('tacit-v2-pending:d00d', JSON.stringify([{ id: 'f1', kind: 'send', payload: '0x' + 'cd'.repeat(400), acceptedAt: Date.now() - 60_000, status: 'queued' }]));
    let up = false;
    leader = { receipt: later, spend: () => (up ? reply(200, { id: 'f1', status: 'queued' }) : reply(400, { error: 'the mempool is full' })) };
    await T.reconcilePending(wallet);
    assert.equal(posts, 1, 'lost or put out by a leader that had it: sent again, and refused');
    assert.equal(T.standing({ kind: 'send', state: 'waiting' }, rows()[0]).state, 'refused');
    up = true;
    for (const h of [1, 2, 24, 24 * 20]) await T.reconcilePending(wallet, { now: Date.now() + h * 3_600_000 });
    assert.equal(posts, 1, 'not again');
    assert.equal(rows()[0].status, 'refused');
    await T.resendNow(wallet, 'f1');   // (its owner may still ask)
    assert.deepEqual([posts, rows()[0].status, rows()[0].refusedAt], [2, 'queued', 0]);
  }
});

test('a deposit refused when it is sent again: said as refused, tried ever less often, and back in line once a leader takes it', async () => {
  store = new Map(); posts = 0;
  store.set('tacit-v2-pending:d00d', JSON.stringify([{ id: 'f1', kind: 'deposit', payload: '0x' + 'cd'.repeat(400), acceptedAt: Date.now() - 60_000, status: 'queued' }]));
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


// The one-file page's private route: when it carries nothing and the reader has not allowed a straight request, the leader was never asked. That is
// not a leader restarting, the card must say which it is, and a reader's "Not now" is an answer: the same spend is not pushed at them again.
const ROUTE = 'The private route to the house leader is not answering, so nothing was sent to it straight. Try again in a minute, or use another leader (Settings → Leaders).';
const noRoute = () => reply(502, { error: ROUTE, routeDown: true });

test('a receipt the private route cannot carry marks the row as waiting for the route, and the mark goes once the leader is read', async () => {
  store = new Map(); posts = 0;
  store.set('tacit-v2-pending:d00d', JSON.stringify([row('w1')]));
  leader = { receipt: noRoute, spend: noRoute };
  await T.reconcilePending(wallet);
  assert.equal(posts, 0, 'a receipt that cannot be read posts nothing');
  assert.equal(rows()[0].leader, 'restarting');
  assert.equal(rows()[0].routeDown, true);
  // "Resend now" while the route is still down: the card is told it was the route
  assert.deepEqual(await T.resendNow(wallet, 'w1'), { status: 'restarting', routeDown: true });
  leader = { receipt: () => reply(200, { id: 'w1', status: 'queued' }), spend: () => reply(200, { id: 'w1', status: 'queued' }) };
  await T.reconcilePending(wallet, { now: Date.now() + 120_000 });
  assert.equal(rows()[0].leader, null);
  assert.equal(rows()[0].routeDown, false);
});
test('a leader that is really restarting is not called a route fault', async () => {
  store = new Map(); posts = 0;
  store.set('tacit-v2-pending:d00d', JSON.stringify([row('w2')]));
  leader = { receipt: () => reply(503, { error: 'starting' }), spend: () => reply(503, { error: 'starting' }) };
  await T.reconcilePending(wallet);
  assert.equal(rows()[0].leader, 'restarting');
  assert.equal(rows()[0].routeDown, false);
  assert.deepEqual(await T.resendNow(wallet, 'w2'), { status: 'restarting' });
});
test('a reader who said "Not now" is answered: the spend is tried once, and a deposit says nothing was taken', async () => {
  store = new Map(); posts = 0;
  leader = { receipt: noRoute, spend: noRoute };
  const spent = { payload: () => new Uint8Array(400).fill(0xab) };
  const t0 = Date.now();
  const dep = await T.announce(spent, { short: 'd00d', pending: { kind: 'deposit' }, postDelayMs: 1, postWindowMs: 60_000 }, false).then(() => null, (x) => x);
  assert.equal(posts, 1, 'not tried again');
  assert.ok(Date.now() - t0 < 5_000);
  assert.equal(dep.message, `${ROUTE} Nothing was taken from your wallet.`);
  assert.equal(rows().length, 0, 'a deposit keeps no row before its Ethereum transaction');
  posts = 0;
  const send = await T.announce(spent, { short: 'd00d', pending: { kind: 'send' }, postDelayMs: 1, postWindowMs: 60_000 }, false).then(() => null, (x) => x);
  assert.equal(posts, 1);
  assert.ok(send.message.startsWith(ROUTE), send.message);
  assert.equal(send.unanswered, true);
  assert.equal(rows().length, 1, 'the proven spend is kept, to send again or post to Ethereum');
  assert.equal(rows()[0].status, 'unsent');
});

test('manual and background recovery share one retry and retain a replacement proof', async () => {
  const key = 'tacit-v2-pending:d00d', original = row('ab12');
  store = new Map([[key, JSON.stringify([original])]]); posts = 0;
  let started, finish;
  const sending = new Promise(resolve => { started = resolve; });
  leader = { receipt: () => reply(404, {}), spend: () => new Promise(resolve => { finish = resolve; started(); }) };
  const first = T.resendNow(wallet, original.id);
  await sending;
  await assert.rejects(T.resendNow(wallet, original.id), /already being sent/);
  await T.reconcilePending(wallet);
  assert.equal(posts, 1);
  const newer = { ...original, payload: '0x' + 'ab'.repeat(400) };
  store.set(key, JSON.stringify([newer]));
  finish(reply(200, { id: 'beef', status: 'queued' }));
  await assert.rejects(first, /changed/);
  assert.deepEqual(rows(), [newer]);
});

test('a receipt read cannot revive a cleared proof or trigger a stale retry', async () => {
  for (const status of [404, 200]) {
    const key = 'tacit-v2-pending:d00d';
    store = new Map([[key, JSON.stringify([row('ab12')])]]); posts = 0;
    leader = { receipt: () => { store.delete(key); return reply(status, { id: 'ab12', status: 'landed' }); },
      spend: () => reply(200, { id: 'beef', status: 'queued' }) };
    await T.reconcilePending(wallet);
    assert.equal(posts, 0);
    assert.deepEqual(rows(), []);
  }
});

test('retry does not overwrite another proof or lose the original if storage fills', async t => {
  const key = 'tacit-v2-pending:d00d', original = row('a1');
  const write = localStorage.setItem;
  t.after(() => { localStorage.setItem = write; });
  leader = { spend: () => reply(200, { id: 'b2', status: 'queued' }) };
  const both = [original, row('b2', { payload: '0x1234' })];
  store = new Map([[key, JSON.stringify(both)]]);
  await assert.rejects(T.resendNow(wallet, 'a1'), /changed/);
  const [kept, other] = rows();
  assert.deepEqual(other, both[1]);
  assert.equal(kept.payload, original.payload);
  assert.ok(kept.retryAt > Date.now());
  store.set(key, JSON.stringify([original]));
  localStorage.setItem = () => { throw Error('full'); };
  await assert.rejects(T.resendNow(wallet, 'a1'), /could not be saved/);
  assert.deepEqual(rows(), [original]);
});

test('reverts require matching transaction and block from two readers, with success preferred', async () => {
  const hash = '0x' + 'ab'.repeat(32), blockHash = '0x' + 'cd'.repeat(32);
  const reader = patch => async () => ({ transactionHash: hash, blockHash, status: '0x0', ...patch });
  const a = reader(), b = reader();
  const check = (...readers) => wm.receiptStatus(readers, hash);
  assert.equal(await check(a, b), 'reverted');
  assert.equal(await check(a, a), null);
  assert.equal(await check(a, reader({ blockHash: hash })), null);
  assert.equal(await check(a, reader({ transactionHash: blockHash })), null);
  assert.equal(await check(a, reader({ status: undefined })), null);
  assert.equal(await check(a, b, reader({ status: '0x1' })), 'mined');
});

test('a lost leader receipt still permits recovery after reported landing or a forced post', async () => {
  for (const extra of [{ status: 'landed' }, { forcedTx: '0x1234' }, { forcedTx: '0x1234', forcedOutcome: 'mined' }]) {
    const saved = row('abc1', extra);
    store = new Map([['tacit-v2-pending:d00d', JSON.stringify([saved])]]); posts = 0;
    let during;
    leader = { receipt: () => reply(404, {}), spend: () => {
      during = rows()[0].leader;
      return reply(200, { id: saved.id, status: 'queued' });
    } };
    await T.reconcilePending(wallet);
    assert.equal(posts, 1);
    assert.equal(during, 'resending');
    assert.equal(rows()[0].payload, saved.payload);
    assert.equal(rows()[0].forcedTx, saved.forcedTx);
    store.set('tacit-v2-pending:d00d', JSON.stringify([saved]));
    await T.resendNow(wallet, saved.id);
    assert.equal(posts, 2);
  }
});

test('a cut-off spend with no returned id stays saved and backs off', async () => {
  const saved = row('local:abc2', { posting: true, acceptedAt: Date.now() });
  store = new Map([['tacit-v2-pending:d00d', JSON.stringify([saved])]]); posts = 0;
  leader = { receipt: () => reply(404, {}), spend: () => reply(200, { status: 'queued' }) };
  await T.reconcilePending(wallet);
  await T.reconcilePending(wallet);
  assert.equal(posts, 1);
  assert.equal(rows()[0].payload, saved.payload);
  assert.ok(rows()[0].retryAt > Date.now());
});

test('a delayed refusal cannot mark a replacement proof refused', async () => {
  const key = 'tacit-v2-pending:d00d', saved = row('abc3'), replacement = { ...saved, payload: '0xabcd' };
  store = new Map([[key, JSON.stringify([saved])]]);
  leader = { spend: () => {
    store.set(key, JSON.stringify([replacement]));
    return reply(400, { error: 'refused' });
  } };
  await assert.rejects(T.resendNow(wallet, saved.id), /changed/);
  assert.deepEqual(rows(), [replacement]);
});

test('a delayed forced transaction outcome cannot attach to a replacement proof', async t => {
  const key = 'tacit-v2-pending:d00d', saved = row('abc4', { forcedTx: '0x' + 'ab'.repeat(32) });
  const replacement = { ...saved, payload: '0xabcd' };
  store = new Map([[key, JSON.stringify([saved])]]);
  wm.configureV2Wallet({ txStatus: async () => {
    store.set(key, JSON.stringify([replacement]));
    return 'mined';
  } });
  t.after(() => wm.configureV2Wallet({ txStatus: undefined }));
  await T.reconcilePending(wallet);
  assert.deepEqual(rows(), [replacement]);
});

test('a late receipt read shows the live retry only for the same proof', async () => {
  const key = 'tacit-v2-pending:d00d', saved = row('abcd');
  for (const change of ['same', 'replace', 'clear']) {
    store = new Map([[key, JSON.stringify([saved])]]); posts = 0;
    let releaseRead, releasePost, reading, posting;
    const readStarted = new Promise(resolve => { reading = resolve; });
    const postStarted = new Promise(resolve => { posting = resolve; });
    leader = {
      receipt: () => new Promise(resolve => { releaseRead = resolve; reading(); }),
      spend: () => new Promise(resolve => { releasePost = resolve; posting(); }),
    };
    const delayed = T.reconcilePending(wallet);
    await readStarted;
    leader.receipt = () => reply(404, {});
    const sending = T.reconcilePending(wallet);
    await postStarted;
    if (change === 'replace') store.set(key, JSON.stringify([{ ...saved, payload: '0x1234' }]));
    if (change === 'clear') store.delete(key);
    releaseRead(reply(404, {}));
    const visible = await delayed;
    releasePost(reply(200, { id: saved.id, status: 'queued' }));
    await sending;
    assert.equal(posts, 1);
    assert.deepEqual(visible.map(r => [r.id, r.payload, r.leader]),
      change === 'same' ? [[saved.id, saved.payload, 'resending']] : []);
  }
});

test('a recovered swap enters activity once, only after its receipt is saved', async () => {
  for (const manual of [false, true]) {
    const saved = row('local:abc9', { kind: 'swap', posting: true, payload: '0x' + '00'.repeat(400),
      act: { kind: 'swap', asset: 1, units: '123' } });
    store = new Map([['tacit-v2-pending:d00d', JSON.stringify([saved])]]);
    const activity = () => JSON.parse(store.get('tacit-v2-activity:d00d') || '[]');
    leader = { spend: () => reply(200, { status: 'queued' }) };
    await assert.rejects(T.resendNow(wallet, saved.id), /No receipt id/);
    assert.deepEqual(activity(), []);
    assert.deepEqual(rows()[0].act, saved.act);
    store.set('tacit-v2-pending:d00d', JSON.stringify([{ ...rows()[0], retryAt: 0 }]));
    leader = { receipt: () => reply(404, {}), spend: () => reply(200, { id: 'abc9', status: 'queued' }) };
    if (manual) await T.resendNow(wallet, saved.id);
    else await T.reconcilePending(wallet);
    assert.equal(rows()[0].act, null);
    assert.deepEqual(activity().map(r => [r.id, r.kind, r.units]), [['abc9', 'swap', '123']]);
  }
});

test('a failed receipt save keeps the swap proof without publishing activity', async t => {
  const key = 'tacit-v2-pending:d00d';
  const saved = row('local:abc8', { kind: 'swap', posting: true, payload: '0x' + '00'.repeat(400),
    act: { kind: 'swap', asset: 1, units: '123' } });
  store = new Map([[key, JSON.stringify([saved])]]);
  leader = { spend: () => reply(200, { id: 'abc8', status: 'queued' }) };
  const write = localStorage.setItem;
  t.after(() => { localStorage.setItem = write; });
  // Only pending storage fails. An early activity write must remain observable.
  localStorage.setItem = (k, v) => {
    if (k === key) throw Error('full');
    write.call(localStorage, k, v);
  };
  await assert.rejects(T.resendNow(wallet, saved.id), /could not be saved/);
  assert.deepEqual(rows(), [saved]);
  assert.equal(store.has('tacit-v2-activity:d00d'), false);

  localStorage.setItem = write;
  await T.resendNow(wallet, saved.id);
  assert.equal(rows()[0].id, 'abc8');
  assert.deepEqual(JSON.parse(store.get('tacit-v2-activity:d00d')).map(r => r.id), ['abc8']);
});

test('a failed first post can be retried on this page, but never while still posting', async () => {
  for (const answer of [reply(503, { error: 'starting' }), reply(400, { error: 'refused' }), reply(200, { status: 'queued' })]) {
    store = new Map(); posts = 0;
    let start, finish;
    const started = new Promise(resolve => { start = resolve; });
    leader = { spend: () => new Promise(resolve => { finish = resolve; start(); }) };
    const spent = { payload: () => new Uint8Array(400).fill(0xcd) };
    const first = T.announce(spent, { short: 'd00d', pending: { kind: 'send' }, postTries: 0 }, false);
    await started;
    const [saved] = rows();
    await assert.rejects(T.resendNow(wallet, saved.id), /already being sent/);
    await T.reconcilePending(wallet);
    assert.equal(posts, 1);
    finish(answer);
    await assert.rejects(first);
    assert.equal(rows()[0].posting, false);
    assert.equal(rows()[0].payload, saved.payload);
    leader = { spend: () => reply(200, { id: 'beef', status: 'queued' }) };
    await T.reconcilePending(wallet);
    assert.equal(posts, 1, 'the failed post waits for a manual retry');
    await T.resendNow(wallet, rows()[0].id);   // (one that was not answered goes by the leader's name for it now)
    assert.equal(posts, 2);
    assert.deepEqual(rows().map(r => [r.id, r.payload]), [['beef', saved.payload]]);
  }
});

for (const failure of ['writes', 'reads and writes', 'reads']) test(`failed ${failure} after refusal cannot trigger an automatic repost`, async t => {
  store = new Map(); posts = 0;
  const write = localStorage.setItem, read = localStorage.getItem;
  const restore = () => { localStorage.setItem = write; localStorage.getItem = read; };
  t.after(restore);
  leader = { spend: () => {
    if (failure.includes('reads')) localStorage.getItem = () => { throw Error('unavailable'); };
    if (failure.includes('writes')) localStorage.setItem = () => { throw Error('full'); };
    return reply(400, { error: 'refused' });
  } };
  const spent = { payload: () => new Uint8Array(400).fill(0xab) };
  await assert.rejects(T.announce(spent, { short: 'd00d', pending: { kind: 'send' }, postTries: 0 }, false));
  restore();
  const [saved] = rows();
  assert.ok(saved?.payload);
  assert.equal(saved.posting, true, 'the original flag is still on disk');
  leader = { spend: () => reply(200, { id: 'beef', status: 'queued' }) };
  await T.reconcilePending(wallet);
  assert.equal(posts, 1);
  await T.resendNow(wallet, saved.id);
  assert.equal(posts, 2);
  assert.equal(rows()[0].id, 'beef');
});

test('the initial post keeps its lock while waiting between attempts', async () => {
  store = new Map(); posts = 0;
  leader = { spend: () => posts === 1 ? reply(503, { error: 'starting' }) : reply(200, { id: 'beef', status: 'queued' }) };
  let waiting;
  const backoff = new Promise(resolve => { waiting = resolve; });
  const first = T.announce({ payload: () => new Uint8Array(400).fill(0xcd) }, {
    short: 'd00d', pending: { kind: 'send' }, postDelayMs: 10, postTries: 1,
    onStage: stage => { if (stage === 'restarting') waiting(); },
  }, false);
  // This continuation runs before the retry timer, regardless of scheduler load.
  await Promise.race([backoff, first.then(() => assert.fail('expected backoff'))]);
  await assert.rejects(T.resendNow(wallet, rows()[0].id), /already being sent/);
  assert.equal(posts, 1);
  assert.equal((await first).id, 'beef');
  assert.equal(posts, 2);
});

test('a failed first save retries with the whole proof when storage recovers', async t => {
  const key = 'tacit-v2-pending:d00d', other = row('other'), read = localStorage.getItem;
  t.after(() => { localStorage.getItem = read; });
  for (const response of [reply(503, {}), reply(400, {}), reply(200, {})]) {
    store = new Map([[key, JSON.stringify([other])]]);
    localStorage.getItem = () => { throw Error('offline'); };
    leader = { spend: () => { localStorage.getItem = read; return response; } };
    const spent = { payload: () => new Uint8Array(400).fill(0xab) };
    await assert.rejects(T.announce(spent, { short: 'd00d', pending: { kind: 'send' }, postTries: 0 }, false));
    assert.deepEqual(rows()[0], other);
    assert.equal(rows()[1]?.payload, '0x' + 'ab'.repeat(400));
    assert.equal(rows()[1].posting, false);
  }
});

test('a new proof can replace malformed storage only after a verified backup', () => {
  const key = 'tacit-v2-pending:d00d';
  for (const bad of ['{broken', '{}', '']) {
    store = new Map([[key, bad]]);
    const fresh = row('new');
    T.pendingPut('d00d', fresh);
    assert.deepEqual(rows(), [fresh]);
    assert.equal(store.get(key + ':corrupt'), bad);
    store.set(key, '{another');
    T.pendingPut('d00d', row('later'));
    assert.equal(store.get(key + ':corrupt'), bad);
    assert.equal(store.get(key), '{another');
  }
});

test('dropping a pending row cannot erase the journal during a read outage', t => {
  const key = 'tacit-v2-pending:d00d', before = JSON.stringify([row('keep'), row('drop')]);
  store = new Map([[key, before]]);
  const read = localStorage.getItem;
  t.after(() => { localStorage.getItem = read; });
  localStorage.getItem = () => { throw Error('offline'); };
  T.pendingDrop('d00d', 'drop');
  assert.equal(store.get(key), before);
  localStorage.getItem = read;
  T.pendingDrop('d00d', 'drop');
  assert.deepEqual(rows().map(r => r.id), ['keep']);
});

test('a transient journal read failure on deposit acceptance retries only storage', async t => {
  const key = 'tacit-v2-pending:d00d', other = row('other'), read = localStorage.getItem;
  store = new Map([[key, JSON.stringify([other])]]); posts = 0;
  t.after(() => { localStorage.getItem = read; });
  leader = { spend: () => {
    localStorage.getItem = () => { localStorage.getItem = read; throw Error('offline'); };
    return reply(200, { id: 'beef', status: 'queued' });
  } };
  await T.announce({ payload: () => new Uint8Array(400).fill(0xab) }, { short: 'd00d', pending: { kind: 'deposit' } }, false);
  assert.equal(posts, 1);
  assert.deepEqual(rows()[0], other);
  assert.equal(rows()[1].id, 'beef');
  assert.equal(rows()[1].payload, '0x' + 'ab'.repeat(400));
});

test('a silent backup write failure leaves malformed storage untouched', t => {
  const key = 'tacit-v2-pending:d00d', write = localStorage.setItem;
  store = new Map([[key, '{broken']]);
  t.after(() => { localStorage.setItem = write; });
  localStorage.setItem = (k, v) => { if (k === key) write(k, v); };
  T.pendingPut('d00d', row('new'));
  assert.equal(store.get(key), '{broken');
});
