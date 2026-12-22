// Money-path guards of the Starfish wallet: a leader answering 200 with no id does not erase the only copy of a proven send; a swap is marked done only once
// its run is mined, and a row marked done whose escrow still holds DAI shows again; a forced entry is waited for and not paid twice; one "reverted" is read again.
//   node --test tests/starfish-wallet-safety.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { createHash } from 'node:crypto';

const DAPP = new URL('../dapp/', import.meta.url).href;
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, next) {
  if (s.startsWith('/') && s.includes('?cb=')) return { url: new URL('.' + s.split('?')[0], ${JSON.stringify(DAPP)}).href, format: 'module', shortCircuit: true };
  if (s.startsWith('/') && s.endsWith('.js')) return { url: new URL('.' + s, ${JSON.stringify(DAPP)}).href, format: 'module', shortCircuit: true };
  const r = await next(s, c);
  return r.url.startsWith(${JSON.stringify(DAPP)}) && r.url.endsWith('.js') ? { ...r, format: 'module' } : r;
}`));
let store = new Map();
globalThis.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => { store.set(k, String(v)); }, removeItem: (k) => { store.delete(k); }, key: (i) => [...store.keys()][i] ?? null, get length() { return store.size; } };
let answer = { spend: null, forced: null };
const reply = (status, body) => ({ ok: status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });
(globalThis.__tacitV2 ||= {}).routeFetch = async (url) => {
  if (String(url).endsWith('/spend')) return answer.spend();
  if (String(url).endsWith('/forced')) return answer.forced ? answer.forced() : reply(200, { status: 'ok' });
  return reply(404, {});
};
const { __test: T } = await import('../dapp/starfish/wallet/starfish-v2-wallet.js');
const rows = () => JSON.parse(store.get('tacit-v2-pending:cafe') || '[]');
const word = (n) => BigInt(n).toString(16).padStart(64, '0');

test('a leader that answers 200 with no id leaves the proven send kept (unsent), not erased', async () => {
  store = new Map();
  answer = { spend: () => reply(200, { status: 'queued' }) };
  const spent = { payload: () => new Uint8Array(400).fill(0xab) };
  await assert.rejects(T.announce(spent, { short: 'cafe', pending: { kind: 'send' } }, false), /did not take the spend/);
  assert.equal(rows().length, 1);
  assert.ok(String(rows()[0].id).startsWith('local:'));
  assert.equal(rows()[0].status, 'unsent');
});

const intent = { asset: '0x' + word(3), amount: 5n * 10n ** 18n, bounty: 0n, calls: [], outTokens: [], minOuts: [], to: '0x' + 'ee'.repeat(20), refund: '0x' + 'ee'.repeat(20), deadline: 4_000_000_000n, nonce: 7n, canceller: '0x' + '00'.repeat(20) };
let receipts = [], sent = 0, escrowDai = 0n, ranV = 0n, owedV = 0n, readFails = null, sendFails = null;
T.configure({
  exitAndCall: true, pollMs: 1,
  sendTx: async () => { if (sendFails) throw sendFails; sent++; return '0x' + String(sent).padStart(64, '0'); },
  txStatus: async () => receipts.shift() ?? null,
  read: async (to, data) => { if (readFails && data.startsWith(readFails.sel)) throw readFails.err; return '0x' + word(data.startsWith('0x70a08231') ? escrowDai : data.startsWith('0xabbdf9af') ? ranV : data.startsWith('0xa7bd6f1b') ? owedV : 0n); },
});

test('a swap run that Ethereum refuses throws (it is not marked done); a mined one says so', async () => {
  receipts = ['reverted', 'reverted'];
  await assert.rejects(T.executeIntent(intent), /refused the swap/);
  receipts = ['mined'];
  assert.equal((await T.executeIntent(intent)).outcome, 'mined');
  receipts = ['reverted', 'mined'];
  assert.equal((await T.refundIntent(intent)).outcome, 'mined', 'one endpoint\'s "reverted" is read again');
});

test('a row marked done whose escrow still holds DAI is not shown as done', async () => {
  escrowDai = 5n * 10n ** 18n;
  const st = await T.intentStatusOf({ escrow: '0x' + '44'.repeat(20), status: 'done', intent });
  assert.equal(st.state, 'ready');
  escrowDai = 0n;
  assert.equal((await T.intentStatusOf({ escrow: '0x' + '44'.repeat(20), status: 'done', intent })).state, 'done');
});

test('an empty escrow whose intent ran shows as done, even from another browser (no done mark); one that has not run waits', async () => {
  escrowDai = 0n; owedV = 0n;
  ranV = 1n;
  assert.equal((await T.intentStatusOf({ escrow: '0x' + '45'.repeat(20), intent })).state, 'done');
  ranV = 0n;
  assert.equal((await T.intentStatusOf({ escrow: '0x' + '45'.repeat(20), intent })).state, 'waiting');
});

test('what the core credited the escrow counts toward it: a swap the core paid by credit is ready', async () => {
  escrowDai = 0n; ranV = 0n; owedV = 5n * 10n ** 18n;
  assert.equal((await T.intentStatusOf({ escrow: '0x' + '46'.repeat(20), intent })).state, 'ready');
  owedV = 0n;
});

test('an empty escrow past its deadline has nothing left to press and is done; one that holds funds then is to refund', async () => {
  const late = { ...intent, deadline: 1000n };
  escrowDai = 0n; ranV = 0n; owedV = 0n;
  assert.equal((await T.intentStatusOf({ escrow: '0x' + '47'.repeat(20), intent: late })).state, 'done');
  escrowDai = 2n;
  assert.equal((await T.intentStatusOf({ escrow: '0x' + '47'.repeat(20), intent: late })).state, 'refundable');
  escrowDai = 0n;
});

test('a forced entry is waited for, recorded, and a second press does not pay again', async () => {
  store = new Map();
  const payload = '0x' + '00'.repeat(64) + '00' + 'cd'.repeat(600);
  store.set('tacit-v2-pending:cafe', JSON.stringify([{ id: 'local:x', kind: 'send', payload, acceptedAt: 0, status: 'unsent' }]));
  const wallet = { shortAddress: () => 'cafe' };
  receipts = ['mined'];
  const before = sent;
  const r = await T.force(wallet, payload);
  assert.equal(r.outcome, 'mined');
  assert.equal(sent, before + 1);
  assert.ok(rows()[0].forcedTx, 'the forced transaction is kept with the row');
  await assert.rejects(T.force(wallet, payload), /already forced/);
  assert.equal(sent, before + 1, 'no second transaction');
});

test('one endpoint that gives another value for a contract setting does not stop the wallet; a tie does', async () => {
  const w = (n) => '0x' + word(n);
  T.configure({ readEach: async () => [w(7), w(7), w(9)] });
  assert.equal(await T.readWordQuorum('0x' + '11'.repeat(20), 'abcdef01'), word(7));
  T.configure({ readEach: async () => [w(7), w(9)] });
  await assert.rejects(T.readWordQuorum('0x' + '11'.repeat(20), 'abcdef01'), /Too few Ethereum endpoints agreed/);
  T.configure({ readEach: async () => [w(7), null, w(7)] });
  assert.equal(await T.readWordQuorum('0x' + '11'.repeat(20), 'abcdef01'), word(7));
});

test('a forced post asks the page for a review first, and a "no" posts nothing', async () => {
  store = new Map();
  const payload = '0x' + '00'.repeat(64) + '00' + 'cd'.repeat(600);
  store.set('tacit-v2-pending:cafe', JSON.stringify([{ id: 'local:y', kind: 'send', payload, acceptedAt: 0, status: 'unsent' }]));
  const wallet = { shortAddress: () => 'cafe' };
  const before = sent; let shown = null;
  await assert.rejects(T.force(wallet, payload, { confirmPost: async (x) => { shown = x; return false; } }), /Nothing was posted/);
  assert.equal(sent, before, 'nothing was sent');
  assert.ok(shown && shown.bytes > 600, 'the sheet is told how much is posted');
  receipts = ['mined'];
  const r = await T.force(wallet, payload, { confirmPost: async () => true });
  assert.equal(r.outcome, 'mined');
  assert.equal(sent, before + 1);
});

test('a changed or already forced row cannot pay escrow after review', async () => {
  const wallet = { shortAddress: () => 'cafe' }, before = sent;
  const payload = '0x' + '00'.repeat(65) + 'cd'.repeat(600);
  for (const patch of [{ forcedTx: '0x' + word(1), forcedOutcome: 'mined' }, { payload: '0x12' }, { status: 'landed' },
    { receipt: { status: 'refused' } }, { uncertain: true }, { reclaim: { refund: '0x01' } }, { leader: 'paused' }]) {
    store = new Map();
    T.pendingPut('cafe', { id: 'old', payload, kind: 'send', status: 'queued' });
    receipts = ['mined'];
    await assert.rejects(T.force(wallet, payload, { confirmPost: async () => {
      T.pendingPut('cafe', { id: 'old', ...patch });
      return true;
    } }), patch.forcedTx ? /already forced/ : /spend changed/);
    assert.equal(sent, before);
  }
});

test('force accepts refresh bookkeeping without undoing the new chain read', async () => {
  store = new Map();
  const payload = '0x' + '00'.repeat(400), id = 'old', before = sent;
  T.pendingPut('cafe', { id, payload, kind: 'deposit', status: 'queued' });
  receipts = ['mined'];
  await T.force({ shortAddress: () => 'cafe' }, payload, { confirmPost: async () => {
    T.pendingPut('cafe', { id, tries: 2, retryAt: 500, leader: 'restarting', onChain: true, reclaimAt: 123 });
    return true;
  } });
  assert.equal(sent, before + 1);
  assert.equal(rows()[0].forcedOutcome, 'mined');
  assert.equal(rows()[0].reclaimAt, 123);
});

test('a reclaim the contract would refuse (DepositQueued) is not sent', async () => {
  store = new Map();
  const row = { id: 'local:r', kind: 'deposit', payload: '0x' + 'ab'.repeat(40), reclaim: { asset: '0x' + word(3), shares: 5n, amount: 5n, body: '0x' + '11'.repeat(40), refund: '0x' + 'ee'.repeat(20) } };
  store.set('tacit-v2-pending:cafe', JSON.stringify([{ ...row, reclaim: { ...row.reclaim, shares: '5', amount: '5' } }]));
  const wallet = { shortAddress: () => 'cafe' };
  const before = sent;
  readFails = { sel: '0x', err: Object.assign(new Error('execution reverted: 0x3c8046cf'), { revert: true }) };
  await assert.rejects(T.reclaim(wallet, 'local:r'), /forced entry for this deposit is queued/);
  assert.equal(sent, before);
  readFails = null;
  receipts = ['mined'];
  const r = await T.reclaim(wallet, 'local:r');
  assert.equal(r.outcome, 'mined');
  assert.ok(r.txHash); assert.equal(sent, before + 1);
});

test('a refused wallet prompt on the emergency exit does not lock the payout address', async () => {
  store = new Map();
  T.configure({ keccak: (b) => createHash('sha256').update(b).digest() });
  const TO = '0x' + 'ee'.repeat(20);
  const wallet = { shortAddress: () => 'beef', exodusCommitCalls: (to, elsewhere) => JSON.stringify(Array.from({ length: elsewhere.length + 1 }, () => ({ to: '0x' + '11'.repeat(20), data: '0x' + 'aa'.repeat(36) }))) };
  sendFails = Object.assign(new Error('User rejected the request.'), { code: 4001 });
  await assert.rejects(T.exodus(wallet, TO, { pollMs: 1 }), /rejected|cancel/i);
  assert.equal(store.get('tacit-v2-exodus-payout:beef'), undefined, 'a refused prompt locks nothing');
  sendFails = null;
});

test('a refused spend crossing the one-hour threshold during review still posts once', async t => {
  const clock = Date.now, route = globalThis.__tacitV2.routeFetch;
  let now = clock();
  Date.now = () => now;
  t.after(() => { Date.now = clock; globalThis.__tacitV2.routeFetch = route; });
  const wallet = { shortAddress: () => 'cafe' }, id = 'aa55', payload = '0x' + '00'.repeat(400);
  const receipt = { id, status: 'refused', error: 'invalid fee' };
  globalThis.__tacitV2.routeFetch = async url => url.endsWith('/receipt/' + id) ? reply(200, receipt) : route(url);
  store = new Map();
  T.pendingPut('cafe', T.pendingInfo({ id, kind: 'send', payload, short: 'cafe', acceptedAt: now - 3599000 }, receipt));
  assert.equal(rows()[0].forceReady, false);
  const before = sent;
  receipts = ['mined'];
  await T.force(wallet, payload, { refusal: receipt.error, confirmAnyway: () => true, confirmPost: async () => {
    now += 5000;
    await T.reconcilePending(wallet);
    assert.equal(rows()[0].forceReady, true);
    return true;
  } });
  assert.equal(sent, before + 1);
  await assert.rejects(T.force(wallet, payload), /already forced/);
  assert.equal(sent, before + 1);
});
