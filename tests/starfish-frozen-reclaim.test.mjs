// A frozen chain with a deposit pending, and the reclaim's result: a frozen chain says so and offers "Take it back" at once (no "Send it yourself": a frozen
// chain refuses a forced entry); the pending rows carry whether the chain is frozen; a reclaim waits for Ethereum and takes the deposit's rows away only once it
// is mined; and a result the card has just shown is not overwritten by the card's own refresh.
//   node --test tests/starfish-frozen-reclaim.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { JSDOM } from './_jsdom.mjs';

const DAPP = new URL('../dapp/', import.meta.url).href;
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, next) {
  if (s.startsWith('/') && s.includes('?cb=')) return { url: new URL('.' + s.split('?')[0], ${JSON.stringify(DAPP)}).href, format: 'module', shortCircuit: true };
  if (s.startsWith('/') && s.endsWith('.js')) return { url: new URL('.' + s, ${JSON.stringify(DAPP)}).href, format: 'module', shortCircuit: true };
  const r = await next(s, c);
  return r.url.startsWith(${JSON.stringify(DAPP)}) && r.url.endsWith('.js') ? { ...r, format: 'module' } : r;
}`));
let store = new Map();
globalThis.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => { store.set(k, String(v)); }, removeItem: (k) => { store.delete(k); }, key: (i) => [...store.keys()][i] ?? null, get length() { return store.size; } };
const { window } = new JSDOM('<link data-v2-css><main id="card"></main><section id="acct"></section>');
globalThis.document = window.document;
Object.defineProperty(document.querySelector('link[data-v2-css]'), 'sheet', { value: {} });   // the sheet is taken as loaded: the card is drawn at once
(globalThis.__tacitV2 ||= {}).routeFetch = async () => ({ ok: false, status: 404, json: async () => ({}), text: async () => '{}' });
const wm = await import('../dapp/starfish/wallet/starfish-v2-wallet.js');
const ui = await import('../dapp/starfish/wallet/starfish-v2.js');
const T = wm.__test, U = ui.__uiTest;
const w = (hex) => hex.padStart(64, '0');
let frozen = false, receipts = [], sent = 0, queued = false;
const MADE = 1_766_000_000;
const answer = (to, data) => data.startsWith('0x054f7d9c') ? '0x' + w(frozen ? '1' : '0')                         // frozen()
  : data.startsWith('0x0aea3f4f') ? '0x' + 'ee'.repeat(32)                                                      // depositKey(...)
  : data.startsWith('0x1808eeb8') ? '0x' + w('bb'.repeat(20)) + w(MADE.toString(16)) + w('')                    // pending(key): held
  : '0x' + w('');
wm.configureV2Wallet({
  chainId: 1, pollMs: 1,
  read: async (to, data) => { if (data.startsWith('0x1daa57fb') && queued) throw Object.assign(new Error('execution reverted: 0x3c8046cf'), { revert: true }); return answer(to, data); },
  readEach: async (to, data) => [answer(to, data), answer(to, data)],
  sendTx: async () => { sent++; return '0x' + String(sent).padStart(64, '0'); },
  txStatus: async () => receipts.shift() ?? null,
  contracts: { chain: '0x' + 'aa'.repeat(20) },
});
const wallet = { shortAddress: () => 'beef' };
const rows = () => JSON.parse(store.get('tacit-v2-pending:beef') || '[]');
const reclaim = { asset: '0x' + w('1'), shares: '5', amount: '1150000', body: '0x' + '12'.repeat(32), refund: '0x' + 'bb'.repeat(20) };
const depositRow = (id) => ({ id, kind: 'deposit', payload: '0x' + 'cd'.repeat(400), reclaim, acceptedAt: Date.now() - 5000, status: 'queued' });

test('the pending rows carry whether the chain is frozen', async () => {
  store = new Map([['tacit-v2-pending:beef', JSON.stringify([{ id: 'local:s1', kind: 'send', payload: '0x' + 'cd'.repeat(400), acceptedAt: Date.now(), status: 'unsent' }])]]);
  frozen = false; assert.equal((await T.reconcilePending(wallet))[0].frozen, false);
  frozen = true; assert.equal((await T.reconcilePending(wallet))[0].frozen, true);
  frozen = false;
});

test('a frozen chain: the card says so, "Take it back" is offered at once, and "Send it yourself" is not', () => {
  const row = { stage: 'accepted', kind: 'deposit', reclaim, payload: '0x00', onChain: true, reclaimAt: Math.floor(Date.now() / 1000) + 7 * 86400, acceptedAt: Date.now() - 5000, estimateSeconds: 300 };
  // not frozen: as before (a week to wait for a reclaim, a forced send offered)
  assert.doesNotMatch(U.forceButtons(row), /data-v2-reclaim/);
  assert.match(U.forceButtons(row), /data-v2-force/);
  assert.match(U.progressPanel('Deposit', row), /Accepted · less than 1 min so far/);
  // frozen
  const f = { ...row, frozen: true };
  assert.match(U.forceButtons(f), /data-v2-reclaim/);
  assert.doesNotMatch(U.forceButtons(f), /data-v2-force/, 'a frozen chain refuses a forced entry');
  const card = U.progressPanel('Deposit', f);
  assert.match(card, /The chain is frozen/);
  assert.doesNotMatch(card, /Accepted ·|Landing in about/);
  assert.match(card, /take it back below/);
  for (const stage of ['retrying', 'restarting', 'refused']) {
    const recovery = U.progressPanel('Deposit', { ...f, stage });
    assert.match(recovery, /data-v2-reclaim/);
    assert.doesNotMatch(recovery, /data-v2-resend|data-v2-force|take it back from/);
  }
  // a spend that is not a deposit has nothing to take back: it points to the emergency exit
  const s = { stage: 'accepted', kind: 'send', payload: '0x00', frozen: true, acceptedAt: Date.now() - 5000 };
  assert.doesNotMatch(U.forceButtons(s), /data-v2-force|data-v2-reclaim/);
  assert.match(U.progressPanel('Send', s), /emergency exit/);
  const paused = U.progressPanel('Send', { ...s, stage: 'paused', leader: 'paused', forceReady: false });
  assert.match(paused, /emergency exit/);
  assert.match(paused, /data-v2-unlock/);
  assert.doesNotMatch(paused, /data-v2-force/);
});

test('a reclaim waits for Ethereum: a refusal throws, a mined one drops the deposit\'s rows and says what came back', async () => {
  store = new Map([['tacit-v2-pending:beef', JSON.stringify([depositRow('d1')])]]);
  queued = false; sent = 0;
  receipts = ['reverted', 'reverted'];
  await assert.rejects(T.reclaim(wallet, 'd1'), /refused the reclaim.*still held/);
  assert.equal(rows().length, 1, 'a refused reclaim keeps the row');
  receipts = ['mined'];
  const r = await T.reclaim(wallet, 'd1');
  assert.equal(r.outcome, 'mined'); assert.equal(r.asset, 1); assert.equal(r.amount, '1150000'); assert.equal(r.refund, reclaim.refund);
  assert.equal(rows().length, 0, 'a mined reclaim takes the row away');
});

test('the card: a refusal stays readable through the card\'s own refresh, and a mined reclaim clears the card and says what came back', async () => {
  const row = { ...depositRow('d2'), onChain: true, reclaimNow: true, status: 'queued', estimateSeconds: 300 };
  let pendingNow = [row], reclaimResult = Object.assign(new Error('A forced entry for this deposit is queued, so it cannot be taken back now.'), { said: true });
  const binding = { shortAddress: () => 'beef', balances: async () => ({}), pendingIncoming: async () => [], pending: async () => pendingNow, reclaim: async () => { if (reclaimResult instanceof Error) throw reclaimResult; return reclaimResult; } };
  const u = createUi(binding);
  const root = document.getElementById('card'), accountRoot = document.getElementById('acct');
  u.render({ root, accountRoot }); await u.refresh(); await tick();
  assert.ok(root.querySelector('[data-v2-reclaim]'), 'the deposit can be taken back');
  root.querySelector('[data-v2-reclaim]').click(); await tick(); await tick();
  assert.match(root.textContent, /forced entry for this deposit is queued/);
  // the card's refresh runs again while the row is still pending: it must not write its waiting line over the refusal
  u.state.readAt = 0; await u.refresh(); await tick();
  assert.match(root.textContent, /forced entry for this deposit is queued/, 'the refusal is still there after a refresh');
  // the next action clears it: the reclaim now goes through
  reclaimResult = { txHash: '0x' + '9'.repeat(64), outcome: 'mined', asset: 1, amount: '1150000', refund: reclaim.refund };
  root.querySelector('[data-v2-reclaim]').click(); await tick(); await tick();
  pendingNow = [{ ...row, id: 'other', uncertain: true, frozen: true }];
  assert.match(root.textContent, /Taken back: 0\.0115 ETH returned to 0xbbbb…bbbb/);
  assert.ok(!root.querySelector('[data-v2-reclaim]') && !root.querySelector('[data-v2-force]'), 'the card and its buttons are gone');
  u.state.readAt = 0; await u.refresh(); await tick();
  assert.match(root.textContent, /Taken back: 0\.0115 ETH/, 'the result stays alongside another recovery');
  assert.match(root.textContent, /Deposit unconfirmed/);
  assert.match(root.textContent, /reclaim it now because the chain is frozen/);
});

test('a spend forced onto Ethereum stays "Sent it yourself" through the card\'s refresh; a forced entry that reverted offers the button again', async () => {
  const row = { ...depositRow('d3'), onChain: true, status: 'queued', estimateSeconds: 300, forced: true, forcedTx: '0x' + '7'.repeat(64), forcedOutcome: null };
  let now = [row];
  const binding = { shortAddress: () => 'beef', balances: async () => ({}), pendingIncoming: async () => [], pending: async () => now };
  const u = createUi(binding);
  const root = document.getElementById('card'), accountRoot = document.getElementById('acct');
  u.render({ root, accountRoot }); await u.refresh(); await tick();
  assert.match(root.textContent, /Sent it yourself/);
  assert.match(root.textContent, /A block must now take it/);
  assert.ok(!root.querySelector('[data-v2-force]'), 'no second force button while the first is out');
  u.state.readAt = 0; await u.refresh(); await tick();
  assert.match(root.textContent, /Sent it yourself/, 'and the next refresh does not take it back to "Accepted"');
  now = [{ ...row, kind: 'send', repeatSwap: true, leader: 'paused', forceReady: true }];
  u.state.readAt = 0; await u.refresh();
  assert.match(root.textContent, /Sent it yourself/);
  assert.ok(root.querySelector('[data-v2-unlock]'));
  assert.ok(!root.querySelector('[data-v2-force]'));
  now = [{ ...row, forcedOutcome: 'reverted' }];
  u.state.progress = null; u.state.readAt = 0; await u.refresh(); await tick();
  assert.ok(root.querySelector('[data-v2-force]'), 'a reverted forced entry can be tried again');
});

function createUi(binding) { return ui.createV2Ui({ getWallet: () => ({ v2Root: new Uint8Array(32) }), getBinding: () => binding }); }
function tick() { return new Promise((r) => setTimeout(r, 0)); }

test('a late resend can only update its original live deposit', async t => {
  const route = globalThis.__tacitV2.routeFetch;
  t.after(() => { globalThis.__tacitV2.routeFetch = route; });
  for (const path of ['refresh', 'manual', 'poll']) {
    for (const action of ['reclaim', 'replace', 'refused', 'offline', 'live']) {
      const row = depositRow('aa11');
      const other = { ...depositRow('local:other'), payload: '0x1234' };
      store = new Map([['tacit-v2-pending:beef', JSON.stringify([row, other])]]);
      let start, finish;
      const started = new Promise(resolve => { start = resolve; });
      const reply = new Promise(resolve => { finish = resolve; });
      globalThis.__tacitV2.routeFetch = async url => {
        if (!url.endsWith('/spend')) return route(url);
        start();
        return reply;
      };
      const task = path === 'refresh' ? T.reconcilePending(wallet) : path === 'manual' ? T.resendNow(wallet, row.id)
        : T.waitReceipt(row, { short: 'beef', timeoutMs: 0 });
      await started;
      if (['reclaim', 'refused', 'offline'].includes(action)) {
        receipts = ['mined'];
        assert.equal((await T.reclaim(wallet, row.id)).outcome, 'mined');
      } else if (action === 'replace') {
        T.pendingPut('beef', { id: row.id, payload: '0x5678', uncertain: true });
      }
      const saved = rows();
      const status = action === 'refused' ? 400 : action === 'offline' ? 503 : 200;
      finish({ ok: status === 200, status, json: async () => ({ id: 'bb22', status: 'queued' }) });
      if (path === 'manual' && action !== 'live') await assert.rejects(task, /spend changed/);
      else await task;
      if (action === 'live') {
        assert.deepEqual(rows().map(x => x.id), [other.id, 'bb22']);
        assert.deepEqual(rows()[1].reclaim, reclaim);
      } else assert.deepEqual(rows(), saved, path + ' ' + action);
      assert.deepEqual(rows().find(x => x.id === other.id), other);
    }
  }
});
