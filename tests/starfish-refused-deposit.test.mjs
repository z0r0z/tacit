// "Submission refused" fixes: the refusal's reason reaches the card; a deposit row whose deposit never reached Ethereum is dropped with one clear line;
// Reclaim and "Send it yourself" show only when the contract holds the deposit; a spend another leader's block took in reads as landed in block N.
//   node --test tests/starfish-refused-deposit.test.mjs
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
let receipt = null;
(globalThis.__tacitV2 ||= {}).routeFetch = async (url) => (String(url).includes('/receipt/') && receipt ? { ok: true, status: 200, json: async () => receipt } : { ok: false, status: 404, json: async () => ({}) });
const wm = await import('../dapp/starfish/wallet/starfish-v2-wallet.js');
const ui = await import('../dapp/starfish/wallet/starfish-v2.js');
const T = wm.__test, U = ui.__uiTest;
const w = (hex) => hex.padStart(64, '0');
// the chain: depositKey(...) -> a key; pending(key) -> (refund, madeAt, forced); `held` picks whether the contract holds it
let held = false;
const MADE = 1_766_000_000;
const answer = (to, data) => data.startsWith('0x0aea3f4f') ? '0x' + 'ee'.repeat(32) : data.startsWith('0x1808eeb8') ? '0x' + (held ? w('bb'.repeat(20)) + w(MADE.toString(16)) : w('') + w('')) + w('') : '0x' + w('');
wm.configureV2Wallet({ chainId: 1, read: async (to, data) => answer(to, data), readEach: async (to, data) => [answer(to, data), answer(to, data)], contracts: { chain: '0x' + 'aa'.repeat(20) } });
const wallet = { shortAddress: () => 'beef' };
const rows = () => JSON.parse(store.get('tacit-v2-pending:beef') || '[]');
const reclaim = { asset: '0x' + w('2'), shares: '5', amount: '7', body: '0x' + '12'.repeat(32), refund: '0x' + 'bb'.repeat(20) };
const depositRow = (id, body = '12', more = {}) => ({ id, kind: 'deposit', payload: '0x' + 'cd'.repeat(400), reclaim: { ...reclaim, body: '0x' + body.repeat(32) }, acceptedAt: Date.now() - 5000, status: 'queued', ...more });   // a body per test: the wallet keeps a chain read for a minute

test('1: the refusal reason stays on the row the card is given', async () => {
  store = new Map(); held = true;
  store.set('tacit-v2-pending:beef', JSON.stringify([{ id: 's1', kind: 'send', payload: '0x' + 'cd'.repeat(400), acceptedAt: Date.now(), status: 'queued' }]));
  receipt = { id: 's1', status: 'refused', error: 'its note is spent' };
  const out = await T.reconcilePending(wallet);
  assert.equal(out[0].receipt?.error, 'its note is spent');
  assert.equal(T.pendingInfo({ id: 'x', receipt: { error: 'kept' } }).receipt.error, 'kept', 'pendingInfo keeps a stored receipt');
});
test('2: a deposit the leader stopped waiting for, which the contract does not hold, leaves the card and is said once, and its record is kept', async () => {
  store = new Map(); held = false;
  store.set('tacit-v2-pending:beef', JSON.stringify([depositRow('d1')]));
  receipt = { id: 'd1', status: 'refused', error: 'its deposit was not made on Ethereum in time' };
  const said = [];
  const pass = () => T.reconcilePending(wallet, { onStage: (stage, info) => { if (stage === 'dropped') said.push(info.message); } });
  const out = await pass();
  assert.equal(out.length, 0, 'nothing is shown as waiting');
  assert.equal(rows().length, 1, 'the record is kept: it is all a take-back can be made from if the transaction lands after all');
  assert.equal(rows()[0].shelved, true);
  assert.ok(rows()[0].payload && rows()[0].reclaim, 'with its bytes and its deposit\'s terms');
  assert.equal(said.length, 1);
  assert.match(said[0], /Ethereum holds no deposit/);
  assert.match(said[0], /cancel it there before you deposit again/, 'the reader is not told to deposit again while the first transaction may still land');
  assert.doesNotMatch(said[0], /Press Deposit again/);
  assert.deepEqual([(await pass()).length, said.length], [0, 1], 'said once');
});
test('2: its transaction lands after all (left in the wallet for hours): the deposit comes back, and can be taken back', async () => {
  store = new Map(); held = false;
  store.set('tacit-v2-pending:beef', JSON.stringify([depositRow('d1late', 'a1', { txHash: '0x' + '22'.repeat(32) })]));
  receipt = { id: 'd1late', status: 'refused', error: 'its deposit was not made on Ethereum in time' };
  assert.equal((await T.reconcilePending(wallet)).length, 0);
  assert.equal(rows()[0].shelved, true);
  // the wallet keeps a chain read for a minute: the next pass is a later one
  held = true;
  const real = Date.now; Date.now = () => real() + 2 * 60_000;
  try {
    const out = await T.reconcilePending(wallet);
    assert.equal(out.length, 1, 'the deposit the contract now holds is shown again');
    assert.equal(rows()[0].shelved, false);
    assert.equal(out[0].onChain, true);
    assert.equal(out[0].reclaimAt, MADE + 7 * 24 * 3600, 'with when it can be taken back');
    assert.match(U.forceButtons({ stage: 'refused', kind: 'deposit', reclaim: rows()[0].reclaim, payload: rows()[0].payload, receipt, onChain: true, reclaimNow: true }), /data-v2-reclaim/);
  } finally { Date.now = real; }
});
test('2: a deposit the leader says may be reclaimed, which the contract no longer holds, was reclaimed: its row goes', async () => {
  store = new Map(); held = false;
  store.set('tacit-v2-pending:beef', JSON.stringify([depositRow('d1gone', 'a2')]));
  receipt = { id: 'd1gone', status: 'refused', error: 'its deposit may be reclaimed now' };
  const said = [];
  await T.reconcilePending(wallet, { onStage: (stage, info) => { if (stage === 'dropped') said.push(info.message); } });
  assert.equal(rows().length, 0);
  assert.deepEqual(said, ['The contract no longer holds this deposit: it was already reclaimed to its refund address.']);
});
test('2: a refused deposit the contract holds is kept, with when it can be reclaimed', async () => {
  store = new Map(); held = true;
  store.set('tacit-v2-pending:beef', JSON.stringify([depositRow('d2', '34')]));
  receipt = { id: 'd2', status: 'refused', error: 'its deposit was not made on Ethereum in time' };
  const out = await T.reconcilePending(wallet);
  assert.equal(rows().length, 1);
  assert.equal(out[0].onChain, true);
  assert.equal(out[0].reclaimAt, MADE + 7 * 24 * 3600);
});
test('3: Reclaim and "Send it yourself" show only for a deposit the contract holds', () => {
  const base = { stage: 'refused', kind: 'deposit', reclaim, payload: '0x00', receipt: { error: 'its deposit may be reclaimed now' } };
  assert.equal(U.forceButtons({ ...base, onChain: false }), '', 'not held: no force, no reclaim');
  assert.match(U.forceButtons({ ...base, onChain: true, reclaimNow: true }), /data-v2-reclaim/);
  assert.match(U.forceButtons({ ...base, onChain: true, reclaimNow: true }), /data-v2-force/);
  assert.doesNotMatch(U.forceButtons({ ...base, onChain: true, reclaimAt: Date.now() / 1000 + 3600 }), /data-v2-reclaim/, 'too soon: no reclaim button');
  assert.match(U.progressPanel('Deposit', { ...base, onChain: true, reclaimAt: Math.floor(Date.now() / 1000) + 3600 }), /take it back from/);
  assert.doesNotMatch(U.progressPanel('Deposit', { ...base, onChain: false }), /can reclaim|data-v2-reclaim/);
  assert.match(U.progressPanel('Deposit', { ...base, onChain: false }), /may be reclaimed now/, 'the reason is shown');
});
test('4: a spend another leader\'s block took in reads as landed in that block, once this wallet\'s scan has seen it', () => {
  const told = U.progressPanel('Send', { stage: 'landed', kind: 'send', receipt: { matched: 'effects', height: 412 } });
  assert.match(told, /The leader says block 412 took it\. Confirming on Ethereum/, 'a leader\'s word alone is not shown as final');
  const html = U.progressPanel('Send', { stage: 'landed', seen: true, kind: 'send', receipt: { matched: 'effects', height: 412 } });
  assert.match(html, /Landed in block 412 \(a block by another Starfish leader\)/);
  assert.doesNotMatch(html, /could not confirm/);
});

const HOUR = 3600_000;
const oldRow = (id, body, more = {}) => ({ ...depositRow(id, body), acceptedAt: Date.now() - 30 * HOUR, ...more });
const stages = async () => { const seen = []; const out = await T.reconcilePending(wallet, { onStage: (stage) => seen.push(stage) }); return { out, seen }; };
test('3: an old deposit that never reached Ethereum stops waiting, whatever the leader says, and is not posted again', async () => {
  for (const [n, said] of [[null, 'missing'], [{ id: 'u', status: 'queued' }, 'queued']]) {
    store = new Map(); held = false; receipt = n && { ...n, id: said };
    store.set('tacit-v2-pending:beef', JSON.stringify([oldRow(said, said === 'missing' ? '56' : '57')]));
    const first = await stages();
    assert.deepEqual(first.seen, ['dropped'], said);
    assert.equal(first.out.length, 0, said);
    assert.equal(rows()[0].shelved, true, 'the bytes are kept');
    const next = await stages();
    assert.deepEqual([next.seen, next.out.length], [[], 0], 'said once, and never reposted');
  }
});
test('3: a shelved deposit comes back once the contract holds it', async () => {
  store = new Map(); held = true; receipt = { id: 'late', status: 'queued' };
  store.set('tacit-v2-pending:beef', JSON.stringify([oldRow('late', '58', { shelved: true })]));
  const { out } = await stages();
  assert.equal(out.length, 1);
  assert.equal(rows()[0].shelved, false);
});
test('3: a deposit younger than the wait is left alone', async () => {
  store = new Map(); held = false; receipt = { id: 'new', status: 'queued' };
  store.set('tacit-v2-pending:beef', JSON.stringify([depositRow('new', '59')]));
  const { out, seen } = await stages();
  assert.deepEqual([out.length, seen], [1, []]);
});
test('3: a sent deposit is not shelved where its transaction cannot be looked up', async () => {
  store = new Map(); held = false; receipt = { id: 'sent', status: 'queued' };
  store.set('tacit-v2-pending:beef', JSON.stringify([oldRow('sent', '5a', { txHash: '0x' + '11'.repeat(32) })]));
  const { out, seen } = await stages();
  assert.deepEqual([out.length, seen], [1, []]);
});

test('4: the note is said by the first pass with a listener, even after a silent one shelved the row, and only once', async () => {
  store = new Map(); held = false; receipt = { id: 'q', status: 'queued' };
  store.set('tacit-v2-pending:beef', JSON.stringify([oldRow('q', '5b')]));
  await T.reconcilePending(wallet);                                              // as the wallet opens: nobody listens
  assert.equal(rows()[0].shelved, true);
  assert.deepEqual((await stages()).seen, ['dropped']);
  assert.deepEqual((await stages()).seen, []);
});
test('4: a card row for a shelved deposit is over: not arriving, and dismissible', () => {
  const row = { id: 'q', kind: 'deposit', asset: 2, units: '5', state: 'sent', marks: {} };
  assert.equal(T.standing(row, { shelved: true, onChain: false }).state, 'gone');
  assert.equal(T.standing({ ...row, state: 'reclaimable' }, undefined).state, 'gone', 'no record to take it back with');
  assert.equal(T.standing({ ...row, state: 'reclaimable', mined: true }, undefined).state, 'reclaimable');
  assert.equal(T.standing(row, undefined).state, 'sent');
  assert.equal(T.standing({ ...row, state: 'landed' }, { shelved: true }).state, 'landed');
});
test('4: a wait with no transaction and no deposit on the contract is not said to be in line', () => {
  const card = U.progressPanel('', { stage: 'accepted', kind: 'deposit', onChain: false, acceptedAt: Date.now() - 60_000, estimateSeconds: 600 }, { state: {}, fee: {} });
  assert.match(card, /Waiting for your deposit on Ethereum/);
  assert.doesNotMatch(card, /in line|Landing in about/);
});

test('5: a deposit the contract holds, whose row was never drawn, gets its card row from the saved spend', async () => {
  const activity = () => JSON.parse(store.get('tacit-v2-activity:beef') || '[]');
  const saved = { ...depositRow('r1', '9a'), payload: '0x' + 'cd'.repeat(500), asset: 2, amount: '900', lands: '880' };
  store = new Map(); held = false; receipt = { id: 'r1', status: 'queued' };
  store.set('tacit-v2-pending:beef', JSON.stringify([saved]));
  await T.reconcilePending(wallet);
  assert.equal(activity().length, 0, 'not on Ethereum yet: no row');
  store = new Map(); held = true;
  store.set('tacit-v2-pending:beef', JSON.stringify([{ ...saved, reclaim: { ...saved.reclaim, body: '0x' + '9b'.repeat(32) } }]));
  await T.reconcilePending(wallet);
  await T.reconcilePending(wallet);
  assert.deepEqual(activity().map((r) => [r.id, r.kind, r.asset, r.units, r.mined, r.txHash]), [['r1', 'deposit', 2, '880', true, null]], 'one row, with what lands private');
  const own = [{ ...activity()[0], txHash: '0x' + '34'.repeat(32), units: '881' }];
  store.set('tacit-v2-activity:beef', JSON.stringify(own));
  await T.reconcilePending(wallet);
  assert.deepEqual(activity(), own, 'a row the page drew itself is left as it is');
});

const activity = () => JSON.parse(store.get('tacit-v2-activity:beef') || '[]');
const actRow = (id, body) => ({ id, kind: 'deposit', asset: 2, units: '7', state: 'reclaimable', marks: { body: body.repeat(32), out: [], nf: [] } });
const SENT_BACK = 'No block took this deposit in, so it was sent back to its refund address.';
const NEVER = /^Ethereum holds no deposit for the one you started.*cancel it there before/;
const later = async (fn) => { const now = Date.now; Date.now = () => now() + 120_000; try { return await fn(); } finally { Date.now = now; } };   // past the minute a chain read is kept
const pass = async (said) => T.reconcilePending(wallet, { onStage: (stage, info) => { if (stage === 'dropped') said.push(info.message); } });

test('5: a deposit the contract held and holds no more was sent back, and is never said not to have been made', async () => {
  const reasons = ['its deposit is no longer pending on Ethereum, or its refund address may reclaim it before a block lands', 'its deposit was not made on Ethereum in time',
    'its deposit may be reclaimed now, so no block takes it in', 'the amount is missing, of nothing, or less than its value'];
  for (const [i, error] of reasons.entries()) {
    const id = `r${i}`, body = `5${i}`;
    store = new Map(); held = true;
    store.set('tacit-v2-pending:beef', JSON.stringify([depositRow(id, body)]));
    store.set('tacit-v2-activity:beef', JSON.stringify([actRow(id, body)]));
    receipt = { id, status: 'refused', error };
    await pass([]);
    assert.equal(rows()[0].seenHeld, true, error);
    held = false;
    const said = [];
    await later(() => pass(said));
    assert.deepEqual([rows().length, said], [0, [SENT_BACK]], error);
    assert.equal(activity()[0].state, 'returned', error);
    assert.equal(T.standing(activity()[0], undefined).state, 'returned');
  }
});
const txs = new Map();
const withTx = (txStatus) => wm.configureV2Wallet({ txStatus, chainId: 1, read: async (to, data) => answer(to, data), readEach: async (to, data) => [answer(to, data), answer(to, data)], contracts: { chain: '0x' + 'aa'.repeat(20) } });
test('5: one never seen held whose transaction ran was sent back too; one whose transaction never ran never reached Ethereum', async (t) => {
  withTx(async (hash) => txs.get(hash) ?? null);
  t.after(() => withTx(undefined));
  for (const [id, body, status, message] of [['t1', '61', 'mined', SENT_BACK], ['t2', '62', null, NEVER]]) {
    store = new Map(); held = false;
    const txHash = '0x' + body.repeat(32);
    txs.set(txHash, status);
    store.set('tacit-v2-pending:beef', JSON.stringify([{ ...depositRow(id, body), txHash }]));
    receipt = { id, status: 'refused', error: 'its deposit was not made on Ethereum in time' };
    const said = [];
    await pass(said);
    assert.equal(said.length, 1);
    if (message instanceof RegExp) assert.match(said[0], message);
    else assert.equal(said[0], message);
  }
  assert.equal(T.standing({ id: 'x', kind: 'deposit', state: 'reclaimable' }, { onChain: false, seenHeld: true }).state, 'waiting');
  assert.equal(T.standing({ id: 'x', kind: 'deposit', state: 'reclaimable' }, { onChain: false }).state, 'notmade');
});

// A spend's notes spent in a checked block is that spend landing only when the block holds what the spend makes. Spent by another spend of the same
// wallet (made after a leader refused or lost the first), the first was never taken: it leaves the card, and is not said to have landed.
test('a spend whose notes a later spend used is not said to have landed; one whose own output is in a block is', async () => {
  const hx = (b, n = 32) => b.repeat(n);
  // a send's bytes: header (anchor, asset, flags 0), then public words; 3 and 4 are its two inputs' nullifiers, 5 and 6 its two outputs
  const spend = (nfs, outs) => '0x' + hx('00', 64) + '00' + hx('00', 96) + hx(nfs[0]) + hx(nfs[1]) + hx(outs[0]) + hx(outs[1]) + hx('00', 96) + hx('cd', 200);
  const scanner = { shortAddress: () => 'beef', scan: () => {} };
  const block = (height, nullifiers, leaves) => ({ height, leaves: leaves.map((l) => '0x' + hx(l)), memos: [], nullifiers: nullifiers.map((n) => '0x' + hx(n)), deposits: [], noteRoot: '0x' + hx('00') });
  const first = spend(['a1', 'a2'], ['b1', 'b2']), later = spend(['a1', 'a3'], ['c1', 'c2']);
  store = new Map(); receipt = null;
  store.set('tacit-v2-pending:beef', JSON.stringify([{ id: 'first', kind: 'send', payload: first, acceptedAt: Date.now() - 60_000, status: 'refused' }, { id: 'later', kind: 'send', payload: later, acceptedAt: Date.now() - 5000, status: 'queued' }]));
  // the block holds the later spend: its nullifiers (one of them the first spend's too) and its outputs
  T.takeBlocks(scanner, [block(7, ['a1', 'a3'], ['c1', 'c2'])], new Map());
  const stages = [];
  await T.reconcilePending(scanner, { onStage: (stage, info) => stages.push([stage, info.id, info.message || '']) });
  assert.deepEqual(stages.map((x) => x.slice(0, 2)), [['dropped', 'first'], ['landed', 'later']]);
  assert.match(stages[0][2], /A later spend of yours used the same funds, so this one was never taken\. It moved nothing/);
  assert.equal(rows().length, 0, 'neither row waits any more');
});
test('a late return lookup cannot retire a replacement deposit or announce a refund', async (t) => {
  t.after(() => withTx(undefined));
  for (const [body, result] of [['71', 'mined'], ['72', null]]) {
    store = new Map(); held = false;
    const id = 'replacement', key = 'tacit-v2-pending:beef';
    const original = { ...depositRow(id, body), txHash: '0x' + body.repeat(32) };
    const replacement = { ...original, payload: '0x' + 'ef'.repeat(400) };
    store.set(key, JSON.stringify([original]));
    receipt = { id, status: 'refused', error: 'its deposit was not made on Ethereum in time' };
    withTx(async () => { store.set(key, JSON.stringify([replacement])); return result; });
    const said = [];
    await pass(said);
    assert.deepEqual(rows(), [replacement]);
    assert.deepEqual(said, []);
  }
});

test('a stale Tide deposit read cannot retire a replacement proof as refunded', async t => {
  store = new Map(); held = false; receipt = null;
  const key = 'tacit-v2-pending:beef';
  const original = depositRow('stale', '73');
  const replacement = { ...original, payload: '0x' + 'ef'.repeat(400) };
  store.set(key, JSON.stringify([{ ...original, pastTaking: true }]));
  t.after(() => { wm.configureV2Wallet({ staleReclaim: false }); withTx(undefined); });
  wm.configureV2Wallet({
    staleReclaim: true,
    readEach: async (to, data) => {
      // Another tab replaces the proof while the pending-deposit read is in flight.
      if (data.startsWith('0x1808eeb8')) store.set(key, JSON.stringify([replacement]));
      return [answer(to, data), answer(to, data)];
    },
  });
  const { out, seen } = await stages();
  assert.deepEqual(rows(), [replacement]);
  assert.ok(!out.some(r => r.payload === original.payload));
  assert.ok(!seen.includes('dropped'));
});

test('a missing receipt cannot shelve an old deposit previously held on chain', async () => {
  store = new Map(); held = false; receipt = null;
  const row = oldRow('previously-held', '74', { seenHeld: true, retryAt: Date.now() + HOUR });
  store.set('tacit-v2-pending:beef', JSON.stringify([row]));
  const { out, seen } = await stages();
  assert.deepEqual(out.map(r => r.id), [row.id]);
  assert.equal(rows()[0].payload, row.payload);
  assert.equal(rows()[0].onChain, false);
  assert.ok(!rows()[0].shelved);
  assert.ok(!seen.includes('dropped'));
});

test('a failed transaction lookup leaves the saved deposit visible', async t => {
  store = new Map(); held = false; receipt = { id: 'lookup', status: 'queued' };
  withTx(async () => { throw new Error('offline'); });
  t.after(() => withTx(undefined));
  store.set('tacit-v2-pending:beef', JSON.stringify([oldRow('lookup', '75', { txHash: '0x' + '75'.repeat(32) })]));
  const { out, seen } = await stages();
  assert.deepEqual([out.length, seen], [1, []]);
  assert.ok(!rows()[0].shelved);
});

test('a retry started during the deposit read stays visible without applying the late result', async t => {
  const saved = depositRow('midread', '76');
  store = new Map([['tacit-v2-pending:beef', JSON.stringify([saved])]]);
  held = true;
  const original = globalThis.__tacitV2.routeFetch;
  t.after(() => { globalThis.__tacitV2.routeFetch = original; withTx(undefined); held = false; });
  let sending, finish, posts = 0;
  globalThis.__tacitV2.routeFetch = async url => {
    if (String(url).endsWith('/spend')) {
      posts++;
      await new Promise(resolve => { finish = resolve; });
    }
    return { ok: true, status: 200, json: async () => ({ id: saved.id, status: 'queued' }) };
  };
  wm.configureV2Wallet({ readEach: async (to, data) => {
    if (data.startsWith('0x1808eeb8') && !sending) sending = T.resendNow(wallet, saved.id);
    return [answer(to, data), answer(to, data)];
  } });
  const visible = await T.reconcilePending(wallet);
  const beforeReply = rows();
  finish();
  await sending;
  assert.equal(posts, 1);
  assert.deepEqual(beforeReply, [saved]);
  assert.deepEqual(visible.map(r => r.payload), [saved.payload]);
});

test('a refused deposit the contract holds stays on the card when the browser refuses writes', async (t) => {
  const saved = depositRow('quota', '77', { onChain: true, seenHeld: true });
  store = new Map([['tacit-v2-pending:beef', JSON.stringify([saved])]]);
  held = true;
  receipt = { id: saved.id, status: 'refused', error: 'its deposit was not made on Ethereum in time' };
  const write = globalThis.localStorage.setItem;
  globalThis.localStorage.setItem = () => { throw new Error('QuotaExceededError'); };
  t.after(() => { globalThis.localStorage.setItem = write; held = false; });
  const visible = await T.reconcilePending(wallet);
  assert.deepEqual(visible.map((r) => r.id), [saved.id]);
});
