// A frozen chain with a deposit pending, and the reclaim's result: a frozen chain says so and offers "Take it back" at once (no "Send it yourself": a frozen
// chain refuses a forced entry); the pending rows carry whether the chain is frozen; a reclaim waits for Ethereum and takes the deposit's rows away only once it
// is mined; and a result the card has just shown is not overwritten by the card's own refresh.
//   node --test tests/starfish-frozen-reclaim.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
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
let onReclaimRead;
let frozen = false, receipts = [], sent = 0, queued = false;
let madeAt = 1_766_000_000;
const answer = (to, data) => data.startsWith('0x054f7d9c') ? '0x' + w(frozen ? '1' : '0')                         // frozen()
  : data.startsWith('0x0aea3f4f') ? '0x' + 'ee'.repeat(32)                                                      // depositKey(...)
  : data.startsWith('0x1808eeb8') ? '0x' + w('bb'.repeat(20)) + w(madeAt.toString(16)) + w('')                    // pending(key): held
  : '0x' + w('');
wm.configureV2Wallet({
  chainId: 1, pollMs: 1,
  read: async (to, data) => { if (data.startsWith('0x1daa57fb')) onReclaimRead?.(); if (data.startsWith('0x1daa57fb') && queued) throw Object.assign(new Error('execution reverted: 0x3c8046cf'), { revert: true }); return answer(to, data); },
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
  for (const onChain of [false, undefined]) {
    const unconfirmed = U.progressPanel('Deposit', { ...f, stage: 'forced', forced: true, onChain });
    assert.doesNotMatch(unconfirmed, /data-v2-reclaim|data-v2-force|data-v2-resend/);
  }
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

test('the real wallet adapter checks the session again after the reclaim read', async t => {
  const glue = await import('../dapp/starfish/wallet/tacit_wallet_v2.js');
  glue.initSync({ module: readFileSync(new URL('starfish/wallet/tacit_wallet_v2_bg.wasm', DAPP)) });
  const adapter = wm.v2WalletFactory().forRoot(new Uint8Array(32).fill(7));
  const key = 'tacit-v2-pending:' + await adapter.shortAddress();
  store.set(key, JSON.stringify([depositRow('d3')]));
  const before = sent;
  let current = true;
  onReclaimRead = () => { current = false; };
  t.after(() => { onReclaimRead = undefined; store.delete(key); });
  receipts = ['mined'];
  await assert.rejects(adapter.reclaim('d3', () => current), /Wallet changed/);
  assert.equal(current, false);
  assert.equal(sent, before);
  assert.equal(JSON.parse(store.get(key))[0].id, 'd3');
  assert.equal((await adapter.reclaim('d3', () => true)).outcome, 'mined');
  assert.equal(sent, before + 1);
});

test('an uncertain deposit can be recovered without clearing the proof or authorizing a retry', async t => {
  const glue = await import('../dapp/starfish/wallet/tacit_wallet_v2.js');
  glue.initSync({ module: readFileSync(new URL('starfish/wallet/tacit_wallet_v2_bg.wasm', DAPP)) });
  const adapter = wm.v2WalletFactory().forRoot(new Uint8Array(32).fill(9));
  const short = await adapter.shortAddress(), key = 'tacit-v2-pending:' + short;
  const row = { ...depositRow('unknown'), asset: 1, uncertain: true };
  store.set(key, JSON.stringify([row]));
  t.after(() => store.delete(key));
  const before = sent;
  const options = { refundAsset: 1, refundAddress: reclaim.refund };
  const [other] = await adapter.pending({ ...options, refundAsset: 3 });
  assert.ok(!other.reclaimNow);
  const different = '0x' + 'cc'.repeat(20);
  const [foreign] = await adapter.pending({ ...options, refundAddress: different });
  assert.equal(foreign.onChain, undefined);
  const [box] = await adapter.pending({ refundAsset: 1, refundAddresses: new Set([reclaim.refund]) });
  assert.equal(box.onChain, true);
  const [held] = await adapter.pending(options);
  assert.equal(held.onChain, true);
  assert.equal(held.reclaimNow, true);
  const expected = { asset: 1, account: reclaim.refund, body: reclaim.body, acceptedAt: row.acceptedAt, current: () => true };
  for (const change of [{ current: () => false }, { account: different }, { asset: 3 }, { body: 'different' }, { acceptedAt: 0 }]) {
    await assert.rejects(adapter.reviewDeposit(row.id, { ...expected, ...change }), /Refresh/);
  }
  assert.deepEqual(JSON.parse(store.get(key)), [row]);
  await adapter.reviewDeposit(row.id, expected);
  assert.deepEqual(JSON.parse(store.get(key)), [{ ...row, reviewed: true }]);
  await assert.rejects(adapter.reviewDeposit(row.id, expected), /Refresh/);
  const oldTime = madeAt;
  t.after(() => { madeAt = oldTime; frozen = false; });
  madeAt = Math.floor(Date.now() / 1000) - 60;
  assert.equal((await adapter.pending(options))[0].reclaimNow, false);
  frozen = true;
  assert.equal((await adapter.pending(options))[0].reclaimNow, true);
  assert.equal(sent, before);
});

test('only an identical refusal already displayed on a refused card is hidden', () => {
  const u = createUi({ shortAddress: () => 'beef' });
  const root = document.createElement('main');
  const refusal = 'The node refused this submission. Check your wallet history before sending again.';
  for (const [stage, suffix, count] of [['refused', '', 1], ['refused', ' Extra detail.', 2], ['accepted', '', 1]]) {
    u.state.progress = { id: 'a1', stage, kind: 'send', acceptedAt: Date.now() };
    u.state.status = 'error:' + refusal + suffix;
    u.render({ root });
    assert.equal(root.textContent.split(refusal).length - 1, count, stage + suffix);
    if (suffix) assert.ok(root.textContent.includes(refusal + suffix));
  }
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

test('forced deposits keep eligible refunds through real refresh and preflight', async t => {
  const route = globalThis.__tacitV2.routeFetch;
  t.after(() => { frozen = queued = false; globalThis.__tacitV2.routeFetch = route; });
  let posts = 0;
  for (const [i, mode] of ['early', 'due', 'explicit', 'frozen', 'reverted'].entries()) {
    posts = 0;
    frozen = mode === 'frozen';
    madeAt = Math.floor(Date.now() / 1000) - (mode === 'due' ? 8 * 86400 : 60);
    const row = { ...depositRow('aa44'), reclaim: { ...reclaim, body: '0x' + w(String(i + 1)) },
      forced: true, forcedTx: '0x' + '7'.repeat(64), forcedOutcome: mode === 'reverted' ? 'reverted' : mode === 'early' ? null : 'mined' };
    store = new Map([['tacit-v2-pending:beef', JSON.stringify([row])]]);
    globalThis.__tacitV2.routeFetch = async url => {
      if (url.endsWith('/spend')) { posts++; return { ok: true, json: async () => ({ id: row.id, status: 'queued' }) }; }
      if (url.endsWith('/receipt/aa44') && mode !== 'early') return { ok: true, json: async () =>
        mode === 'explicit' ? { status: 'refused', error: 'may be reclaimed now' } : { status: 'queued' } };
      return route(url);
    };
    const binding = { pending: opts => T.reconcilePending(wallet, opts), reclaim: id => T.reclaim(wallet, id) };
    const root = document.createElement('main'), u = createUi(binding);
    u.render({ root }); await u.refresh();
    if (mode === 'reverted') {
      assert.ok(root.querySelector('[data-v2-force]'));
      continue;
    }
    assert.equal(posts, mode === 'early' ? 1 : 0, 'an unresolved force still allows automatic leader recovery');
    assert.match(root.textContent, /Sent it yourself/);
    assert.ok(!root.querySelector('[data-v2-force],[data-v2-resend]'));
    assert.equal(u.state.progress.onChain, true);
    const button = root.querySelector('[data-v2-reclaim]');
    if (mode === 'early') {
      assert.ok(!button);
      await assert.rejects(T.resendNow(wallet, row.id), /changed or is already/);
      continue;
    }
    assert.ok(button, mode);
    if (frozen) {
      assert.match(root.textContent, /chain is frozen/);
      assert.doesNotMatch(root.textContent, /A block must now take it/);
    }
    const before = sent;
    queued = mode === 'due';
    receipts = ['mined'];
    button.click(); await tick();
    if (queued) {
      assert.equal(sent, before);
      assert.match(root.textContent, /forced entry for this deposit is queued/);
      assert.equal(rows().length, 1);
      queued = false;
      root.querySelector('[data-v2-reclaim]').click(); await tick();
    }
    assert.equal(sent, before + 1);
    assert.deepEqual(rows(), []);
    assert.match(root.textContent, /Taken back/);
    assert.ok(!root.querySelector('[data-v2-reclaim]'));
  }
});

test('frozen forced sends point to emergency exit, including paused withdrawals', async t => {
  t.after(() => { frozen = false; });
  for (const repeatSwap of [false, true]) {
    const row = { id: 'ab12', kind: 'send', payload: '0x01', status: 'queued', repeatSwap,
      forced: true, forcedTx: '0x' + '8'.repeat(64), forcedOutcome: null };
    store = new Map([['tacit-v2-pending:beef', JSON.stringify([row])]]);
    const root = document.createElement('main'), u = createUi({ pending: opts => T.reconcilePending(wallet, opts) });
    frozen = false;
    u.render({ root }); await u.refresh();
    assert.match(root.textContent, /A block must now take it/);
    frozen = true;
    u.state.keepStatus = Date.now() + 60000;
    u.state.readAt = 0; await u.refresh();
    assert.match(root.textContent, /Sent it yourself/);
    assert.match(root.textContent, /emergency exit/);
    assert.doesNotMatch(root.textContent, /A block must now take it/);
    assert.ok(!root.querySelector('[data-v2-force],[data-v2-resend],[data-v2-reclaim]'));
    assert.equal(!!root.querySelector('[data-v2-unlock]'), repeatSwap);
  }
});

test('manual resend keeps the refresh that finished during the POST', async t => {
  const route = globalThis.__tacitV2.routeFetch;
  t.after(() => { globalThis.__tacitV2.routeFetch = route; });
  const row = { ...depositRow('cc11'), onChain: false, reclaimAt: 0 };
  store = new Map([['tacit-v2-pending:beef', JSON.stringify([row])]]);
  globalThis.__tacitV2.routeFetch = async url => {
    if (!url.endsWith('/spend')) return route(url);
    await T.reconcilePending(wallet);
    assert.equal(rows()[0].onChain, true);
    T.pendingPut('beef', { id: row.id, leader: 'restarting', tries: 3, retryAt: 500 });
    return { ok: true, json: async () => ({ id: 'cc22', status: 'queued' }) };
  };
  assert.equal((await T.resendNow(wallet, row.id)).status, 'queued');
  assert.equal(rows().length, 1);
  assert.equal(rows()[0].id, 'cc22');
  assert.equal(rows()[0].seenHeld, true);
  assert.equal(rows()[0].onChain, true);
  assert.ok(rows()[0].reclaimAt > 0);
  assert.equal(rows()[0].tries, 0);
});

test('manual resend refuses changed attempt details even with the same payload', async t => {
  const route = globalThis.__tacitV2.routeFetch;
  t.after(() => { globalThis.__tacitV2.routeFetch = route; });
  for (const change of [{ status: 'landed' }, { receipt: { status: 'refused' } }, { uncertain: true },
    { reclaim: { ...reclaim, refund: '0x' + '11'.repeat(20) } }, { forced: true, forcedTx: '0x' + w('1') }]) {
    const row = depositRow('ff11');
    store = new Map([['tacit-v2-pending:beef', JSON.stringify([row])]]);
    let saved;
    globalThis.__tacitV2.routeFetch = async url => {
      if (!url.endsWith('/spend')) return route(url);
      T.pendingPut('beef', { id: row.id, ...change });
      saved = rows();
      return { ok: true, json: async () => ({ id: 'ff22', status: 'queued' }) };
    };
    await assert.rejects(T.resendNow(wallet, row.id), /spend changed/);
    assert.deepEqual(rows(), saved);
  }
});

test('refresh and receipt polling replay only the saved proof after an unresolved or failed force', async t => {
  const route = globalThis.__tacitV2.routeFetch;
  t.after(() => { frozen = false; globalThis.__tacitV2.routeFetch = route; });
  const before = sent, posted = [];
  globalThis.__tacitV2.routeFetch = async (url, init) => {
    if (!url.endsWith('/spend')) return route(url, init);
    posted.push(JSON.parse(init.body));
    return { ok: true, json: async () => ({ id: 'face', status: 'queued' }) };
  };
  for (const kind of ['send', 'deposit']) for (const path of ['refresh', 'poll']) {
    for (const outcome of [null, 'reverted', 'mined', 'frozen', 'changed']) {
      frozen = outcome === 'frozen';
      const row = { ...depositRow('face'), kind, announce: { tag: 'original' }, forced: true,
        forcedTx: '0x' + w('7'), forcedOutcome: frozen || outcome === 'changed' ? null : outcome };
      if (kind === 'send') delete row.reclaim;
      store = new Map([['tacit-v2-pending:beef', JSON.stringify([row])]]);
      posted.length = 0;
      const refresh = now => path === 'refresh' ? T.reconcilePending(wallet, { now })
        : T.waitReceipt({ ...row }, { short: 'beef', timeoutMs: 0 });
      const allowed = outcome === null || outcome === 'reverted';
      if (outcome === 'changed') T.pendingPut('beef', { id: row.id, uncertain: true });
      await refresh();
      await refresh();
      assert.deepEqual(posted, allowed ? [{ payload: row.payload, announce: row.announce }] : [], kind + ' ' + path + ' ' + outcome);
      if (allowed && path === 'refresh') {
        for (let i = 1; i < 10; i++) await refresh(Date.now() + i * 16000);
        assert.equal(posted.length, 10);
      }
      assert.equal(rows()[0].forcedTx, row.forcedTx);
      assert.equal(rows()[0].forcedOutcome, row.forcedOutcome);
      assert.equal(sent, before, 'a leader retry never asks Ethereum for another escrow');
    }
  }
});

test('a force confirmation follows the same proof after the leader changes its id', async t => {
  const route = globalThis.__tacitV2.routeFetch;
  t.after(() => { globalThis.__tacitV2.routeFetch = route; T.configure({ txStatus: async () => receipts.shift() ?? null }); });
  const row = { ...depositRow('aa11'), kind: 'send' };
  globalThis.__tacitV2.routeFetch = async url => url.endsWith('/spend')
    ? { ok: true, json: async () => ({ id: 'bb22', status: 'queued' }) } : route(url);
  for (const replaced of [false, true]) {
    store = new Map([['tacit-v2-pending:beef', JSON.stringify([row])]]);
    let resolve, started;
    const mined = new Promise(ok => { resolve = ok; });
    const reading = new Promise(ok => { started = ok; });
    T.configure({ txStatus: async () => { started(); return mined; } });
    const force = T.force(wallet, row.payload);
    await reading;
    await T.reconcilePending(wallet);
    assert.equal(rows()[0].id, 'bb22');
    if (replaced) T.pendingPut('beef', { id: 'bb22', forcedTx: '0x' + w('ffff') });
    resolve('mined');
    await force;
    assert.deepEqual(rows().map(x => x.id), ['bb22']);
    assert.equal(rows()[0].forcedOutcome, replaced ? null : 'mined');
    await assert.rejects(T.force(wallet, row.payload), /already forced/);
  }
});

test('a retry during the wallet prompt cannot detach the escrow from the proof', async t => {
  const route = globalThis.__tacitV2.routeFetch;
  t.after(() => {
    globalThis.__tacitV2.routeFetch = route;
    T.configure({ sendTx: async () => '0x' + w(String(++sent)) });
  });
  globalThis.__tacitV2.routeFetch = async url => url.endsWith('/spend')
    ? { ok: true, json: async () => ({ id: 'bb22', status: 'queued' }) } : route(url);
  const row = depositRow('aa11'), hash = '0x' + w('abcd');
  store = new Map([['tacit-v2-pending:beef', JSON.stringify([row])]]);
  T.configure({ sendTx: async () => { await T.reconcilePending(wallet); return hash; } });
  receipts = ['mined'];
  await T.force(wallet, row.payload);
  assert.deepEqual(rows().map(x => [x.id, x.forcedTx, x.forcedOutcome]), [['bb22', hash, 'mined']]);
  await assert.rejects(T.force(wallet, row.payload), /already forced/);
});

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

const forceRow = () => ({ id: 'fc11', payload: '0x' + 'cd'.repeat(400), acceptedAt: Date.now() - 7200000, kind: 'send', status: 'refused', forced: true,
  forcedTx: '0x' + w('1'), forcedAt: 1, forcedOutcome: 'reverted' });

for (const path of ['refresh', 'poll']) {
  const read = row => path === 'refresh' ? T.reconcilePending(wallet)
    : T.waitReceipt({ ...row }, { short: 'beef', timeoutMs: 0 });

  test(path + ': a delayed leader reply cannot restore a reverted force over a new escrow', async t => {
    const route = globalThis.__tacitV2.routeFetch;
    t.after(() => {
      globalThis.__tacitV2.routeFetch = route;
      T.configure({ sendTx: async () => '0x' + w(String(++sent)), txStatus: async () => receipts.shift() ?? null });
    });
    for (const status of ['refused', 'landed']) {
      const row = forceRow(), hash = '0x' + w('2');
      store = new Map([['tacit-v2-pending:beef', JSON.stringify([row])]]);
      const started = deferred(), reply = deferred(), submitted = deferred(), mined = deferred();
      let reading, sends = 0;
      globalThis.__tacitV2.routeFetch = async url => {
        if (!url.endsWith('/receipt/' + row.id)) return route(url);
        started.resolve();
        return reply.promise;
      };
      T.configure({
        sendTx: async () => {
          if (++sends > 1) throw Error('duplicate escrow');
          reading = read(row);
          await started.promise;
          return hash;
        },
        txStatus: async () => { submitted.resolve(); return mined.promise; },
      });
      const force = T.force(wallet, row.payload);
      await submitted.promise;
      const pending = rows()[0];
      assert.equal(pending.forcedTx, hash);
      reply.resolve({ ok: true, json: async () => ({ id: row.id, status }) });
      await reading;
      const afterReply = rows()[0];
      mined.resolve('mined');
      await force;
      await assert.rejects(T.force(wallet, row.payload), /already forced/);
      assert.equal(sends, 1);
      assert.equal(afterReply.status, status);
      assert.equal(afterReply.forcedTx, hash);
      assert.equal(afterReply.forcedAt, pending.forcedAt);
      assert.equal(afterReply.forcedOutcome, null);
      assert.equal(rows()[0].forcedOutcome, 'mined');
    }
  });

  test(path + ': a stale receipt preserves both final force outcomes', async t => {
    const route = globalThis.__tacitV2.routeFetch;
    t.after(() => { globalThis.__tacitV2.routeFetch = route; });
    for (const status of ['landed', 'refused']) for (const forcedOutcome of ['mined', 'reverted']) {
      const row = { ...forceRow(), forcedOutcome: null };
      store = new Map([['tacit-v2-pending:beef', JSON.stringify([row])]]);
      const started = deferred(), reply = deferred();
      globalThis.__tacitV2.routeFetch = async () => { started.resolve(); return reply.promise; };
      const reading = read(row);
      await started.promise;
      T.pendingPut('beef', { id: row.id, forcedOutcome });
      reply.resolve({ ok: true, json: async () => ({ id: row.id, status }) });
      await reading;
      assert.equal(rows()[0].status, status);
      assert.equal(rows()[0].forcedOutcome, forcedOutcome);
    }
  });

  test(path + ': only a missing provisional landing reopens an unresolved forced send', async t => {
    const route = globalThis.__tacitV2.routeFetch;
    t.after(() => { globalThis.__tacitV2.routeFetch = route; frozen = false; });
    for (const mode of ['positive', 'missing', 'mined', 'frozen', 'unreachable', 'evicted', 'backoff']) {
      const row = { ...forceRow(), status: 'landed', receipt: { id: 'fc11', status: 'landed' },
        forcedOutcome: mode === 'mined' ? 'mined' : null };
      if (mode === 'backoff') row.retryAt = Date.now() + 60000;
      store = new Map([['tacit-v2-pending:beef', JSON.stringify([row])]]);
      frozen = mode === 'frozen';
      const posts = [];
      globalThis.__tacitV2.routeFetch = async (url, init) => {
        if (url.endsWith('/spend')) {
          posts.push(JSON.parse(init.body));
          return { ok: true, json: async () => ({ id: row.id, status: 'queued' }) };
        }
        if (mode === 'evicted') return { ok: true, json: async () => ({ id: row.id, status: 'refused', error: 'mempool is full' }) };
        if (mode === 'positive') return { ok: true, json: async () => row.receipt };
        if (mode === 'unreachable') return { ok: false, status: 503 };
        return route(url, init);
      };
      await read(row);
      assert.deepEqual(posts, mode === 'missing' ? [{ payload: row.payload }] : [], mode);
      assert.equal(rows()[0].status, mode === 'missing' ? 'queued' : 'landed');
      assert.equal(rows()[0].forcedTx, row.forcedTx);
      await assert.rejects(T.resendNow(wallet, row.id), /changed or is already/);
    }
  });
}

test('late wallet and settlement replies cannot replace another hash or a final result', async t => {
  t.after(() => T.configure({ sendTx: async () => '0x' + w(String(++sent)), txStatus: async () => receipts.shift() ?? null }));
  for (const stage of ['prompt', 'settlement']) {
    const row = forceRow(), hash = '0x' + w('2'), other = '0x' + w('3');
    store = new Map([['tacit-v2-pending:beef', JSON.stringify([row])]]);
    T.configure({
      sendTx: async () => {
        if (stage === 'prompt') T.pendingPut('beef', { id: row.id, forcedTx: other, forcedOutcome: null });
        return hash;
      },
      txStatus: async () => {
        if (stage === 'settlement') T.pendingPut('beef', { id: row.id, forcedOutcome: 'reverted' });
        return 'mined';
      },
    });
    await T.force(wallet, row.payload);
    assert.equal(rows()[0].forcedTx, stage === 'prompt' ? other : hash);
    assert.equal(rows()[0].forcedOutcome, stage === 'prompt' ? null : 'reverted');
  }
});
