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
const depositRow = (id, body = '12') => ({ id, kind: 'deposit', payload: '0x' + 'cd'.repeat(400), reclaim: { ...reclaim, body: '0x' + body.repeat(32) }, acceptedAt: Date.now() - 5000, status: 'queued' });   // a body per test: the wallet keeps a chain read for a minute

test('1: the refusal reason stays on the row the card is given', async () => {
  store = new Map(); held = true;
  store.set('tacit-v2-pending:beef', JSON.stringify([{ id: 's1', kind: 'send', payload: '0x' + 'cd'.repeat(400), acceptedAt: Date.now(), status: 'queued' }]));
  receipt = { id: 's1', status: 'refused', error: 'its note is spent' };
  const out = await T.reconcilePending(wallet);
  assert.equal(out[0].receipt?.error, 'its note is spent');
  assert.equal(T.pendingInfo({ id: 'x', receipt: { error: 'kept' } }).receipt.error, 'kept', 'pendingInfo keeps a stored receipt');
});
test('2: a refused deposit the contract does not hold is dropped and said once', async () => {
  store = new Map(); held = false;
  store.set('tacit-v2-pending:beef', JSON.stringify([depositRow('d1')]));
  receipt = { id: 'd1', status: 'refused', error: 'its deposit was not made on Ethereum in time' };
  const said = [];
  const out = await T.reconcilePending(wallet, { onStage: (stage, info) => { if (stage === 'dropped') said.push(info.message); } });
  assert.equal(rows().length, 0);
  assert.equal(out.length, 0);
  assert.deepEqual(said, ['Your deposit transaction never reached Ethereum, so nothing was taken. Press Deposit again.']);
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

test('an unconfirmed repeat withdrawal offers review before direct recovery, never an automatic resend', () => {
  const row = { stage: 'paused', kind: 'send', repeatSwap: true, payload: '0x01' };
  const panel = U.progressPanel('Withdrawal', row);
  assert.match(panel, /Check both withdrawals/);
  assert.doesNotMatch(panel, /data-v2-resend|data-v2-force|deposit is safe|Nothing has been sent/);
  assert.match(U.progressPanel('Withdrawal', { ...row, forceReady: true }), /data-v2-force/);
  assert.doesNotMatch(U.progressPanel('Withdrawal', { ...row, stage: 'restarting' }), /data-v2-resend|resent automatically/);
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

test('an old uncertain deposit keeps its warning and recovery data beyond the shelving timeout', async () => {
  store = new Map(); held = false; receipt = { id: 'unknown', status: 'missing' };
  const row = oldRow('unknown', '5b', { uncertain: true });
  store.set('tacit-v2-pending:beef', JSON.stringify([row]));
  const { out, seen } = await stages();
  assert.equal(out[0].uncertain, true);
  assert.deepEqual(rows()[0].reclaim, row.reclaim);
  assert.ok(!rows()[0].shelved);
  assert.deepEqual(seen, []);
});

test('a background pass leaves the warning for the first interested panel, exactly once', async () => {
  store = new Map(); held = false; receipt = { id: 'silent', status: 'queued' };
  const row = oldRow('silent', '63', { txHash: '0x' + '01'.repeat(32) });
  store.set('tacit-v2-pending:beef', JSON.stringify([row]));
  T.configure({ txStatus: async () => 'pending' });
  try {
    assert.deepEqual(await T.reconcilePending(wallet), []);
    assert.equal(rows()[0].shelved, true);
    await T.reconcilePending(wallet, { onStage: () => false });
    const warnings = [];
    const show = () => T.reconcilePending(wallet, { onStage: (stage, info) => warnings.push([stage, info]) });
    await show(); await show();
    assert.equal(warnings.length, 1);
    assert.equal(warnings[0][0], 'dropped');
    assert.equal(warnings[0][1].shelved, true);
    assert.match(warnings[0][1].message, /pending transactions/);
    assert.deepEqual(rows()[0].reclaim, row.reclaim);
  } finally { T.configure({ txStatus: undefined }); }
});

test('a transaction lookup cannot shelve a changed deposit or recreate a removed one', async () => {
  const key = 'tacit-v2-pending:beef';
  const changes = [null, { uncertain: true }, { revertedTx: 'failed' }, { payload: '0x12' },
    { txHash: '0x' + '03'.repeat(32) }, { forced: true }, { status: 'landed' }];
  try {
    for (const change of changes) {
      store = new Map(); held = false; receipt = { id: 'race', status: 'queued' };
      const row = oldRow('race', '64', { txHash: '0x' + '02'.repeat(32) });
      const next = change ? [{ ...row, ...change }] : [];
      store.set(key, JSON.stringify([row]));
      T.configure({ txStatus: async () => { store.set(key, JSON.stringify(next)); return 'pending'; } });
      const { out, seen } = await stages();
      assert.deepEqual(JSON.parse(store.get(key)), next);
      assert.equal(out.length, next.length);
      assert.deepEqual(seen, []);
    }
  } finally { T.configure({ txStatus: undefined }); }
});

test('a new refusal does not delay restoration or shelving', async () => {
  for (const restore of [true, false]) {
    store = new Map(); held = restore;
    receipt = { id: 'fresh', status: 'refused', error: 'leader declined' };
    const row = oldRow('fresh', restore ? 'e1' : 'e2', { shelved: restore });
    store.set('tacit-v2-pending:beef', JSON.stringify([row]));
    const out = await T.reconcilePending(wallet);
    assert.equal(out.length, Number(restore));
    assert.equal(rows()[0].shelved, !restore);
    assert.equal(rows()[0].receipt.error, receipt.error);
  }
});

test('review a declined shelf notice only for the unchanged saved deposit', async () => {
  store = new Map(); held = false; receipt = { id: 'owed', status: 'queued' };
  const row = oldRow('owed', 'e3', { asset: 1 });
  const key = 'tacit-v2-pending:beef';
  store.set(key, JSON.stringify([row]));
  await T.reconcilePending(wallet, { onStage: () => false });
  const saved = rows()[0];
  const expected = { shelf: JSON.stringify(saved), current: () => true };
  assert.throws(() => T.reviewDeposit(wallet, row.id, { ...expected, current: () => false }));
  for (const change of [{ shelved: false }, { payload: '0x88' }, { uncertain: true }]) {
    store.set(key, JSON.stringify([{ ...saved, ...change }]));
    assert.throws(() => T.reviewDeposit(wallet, row.id, expected));
  }
  store.set(key, JSON.stringify([saved]));
  T.reviewDeposit(wallet, row.id, expected);
  assert.deepEqual(rows(), [{ ...saved, shelfNotified: true }]);
  assert.throws(() => T.reviewDeposit(wallet, row.id, expected));
});

test('reviewing a late revert retires only that deposit’s shelving warning', async () => {
  store = new Map(); held = false; receipt = { id: 'late-revert', status: 'queued' };
  const key = 'tacit-v2-pending:beef', hash = '0x' + '45'.repeat(32);
  const row = oldRow(receipt.id, 'e4', { asset: 1, amount: '42', txHash: hash, depositTx: hash });
  store.set(key, JSON.stringify([row]));
  T.configure({ txStatus: async () => 'pending', depositReceipt: async () => null });
  try {
    await T.reconcilePending(wallet, { onStage: () => false });
    assert.equal(rows()[0].shelved, true);
    assert.equal(T.uncertainDeposit(wallet, 1).amount, '42');
    T.configure({ depositReceipt: async () => ({
      transactionHash: hash, status: '0x0', blockHash: '0x' + '12'.repeat(32),
    }) });
    await T.reconcilePending(wallet);
    const [failed] = rows();
    assert.equal(failed.revertedTx, hash);
    assert.equal(T.uncertainDeposit(wallet, 1).amount, '42');
    T.reviewDeposit(wallet, row.id);
    assert.deepEqual(rows(), [{ ...failed, reviewed: true }]);
    assert.equal(T.uncertainDeposit(wallet, 1), undefined);
    const other = oldRow('other', 'e5', { asset: 1, amount: '17', shelved: true, reviewed: true });
    store.set(key, JSON.stringify([other, ...rows()]));
    assert.equal(T.uncertainDeposit(wallet, 1).amount, '17');
  } finally { T.configure({ txStatus: undefined, depositReceipt: undefined }); }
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
const NEVER = 'Your deposit transaction never reached Ethereum, so nothing was taken. Press Deposit again.';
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
    assert.deepEqual(said, [message]);
  }
  assert.equal(T.standing({ id: 'x', kind: 'deposit', state: 'reclaimable' }, { onChain: false, seenHeld: true }).state, 'waiting');
  assert.equal(T.standing({ id: 'x', kind: 'deposit', state: 'reclaimable' }, { onChain: false }).state, 'notmade');
});

test('a late return lookup cannot retire a replacement deposit or announce a refund', async (t) => {
  t.after(() => withTx(undefined));
  for (const [body, result] of [['71', 'mined'], ['72', null]]) {
    store = new Map(); held = false;
    const id = 'replacement', key = 'tacit-v2-pending:beef';
    const original = { ...depositRow(id, body), txHash: '0x' + body.repeat(32) };
    const replacement = { ...original, payload: '0x' + 'ef'.repeat(400), uncertain: true };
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
  const replacement = { ...original, payload: '0x' + 'ef'.repeat(400), uncertain: true };
  store.set(key, JSON.stringify([{ ...original, pastTaking: true }]));
  t.after(() => { T.configure({ staleReclaim: false }); withTx(undefined); });
  T.configure({
    staleReclaim: true,
    readEach: async (to, data) => {
      // Another tab replaces the proof while the pending-deposit read is in flight.
      if (data.startsWith('0x1808eeb8')) store.set(key, JSON.stringify([replacement]));
      return [answer(to, data), answer(to, data)];
    },
  });
  const { out, seen } = await stages();
  assert.deepEqual(rows(), [replacement]);
  assert.deepEqual(out.map(r => r.payload), [replacement.payload]);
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
