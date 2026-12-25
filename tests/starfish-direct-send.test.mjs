// "Skip leaders": the card posts a send or a withdraw straight to Ethereum from the start, through the same `force` path as "Send it yourself".
// The wording says forcing is for leaders that are down AND for leaders that are up but refuse or ignore a spend.
//   node --test tests/starfish-direct-send.test.mjs
import test from 'node:test';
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
Object.defineProperty(document.querySelector('link[data-v2-css]'), 'sheet', { value: {} });
const reply = (status, body) => ({ ok: status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });
(globalThis.__tacitV2 ||= {}).routeFetch = async () => reply(404, {});
const ui = await import('../dapp/starfish/wallet/starfish-v2.js');
const wm = await import('../dapp/starfish/wallet/starfish-v2-wallet.js');
const tick = () => new Promise((r) => setTimeout(r, 0));
const fresh = () => { const root = document.createElement('main'), accountRoot = document.createElement('section'); document.body.append(root, accountRoot); return { root, accountRoot }; };
const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');

test('the shown wording is for leaders that are down or that refuse, and no shown string says only "if the node is down"', () => {
  const app = read('../build/tacit-v2-dapp/src/app.js'), wallet = read('../dapp/starfish/wallet/starfish-v2.js');
  assert.match(app, /row\('Post a spend yourself if leaders are down or won\\'t take it'/);
  assert.match(app, /when leaders are down, or when they are up but refuse or ignore it/);
  assert.doesNotMatch(app, /Force a spend if the node is down/);
  for (const [name, src] of [['app.js', app], ['starfish-v2.js', wallet], ['self-host doc', read('../docs/STARFISH-SELF-HOST.md')], ['docs page', read('../dapp/starfish/docs/index.html')]]) {
    assert.doesNotMatch(src, /if the node is down/i, name);
  }
  // the per-spend text, for each way a spend can be offered
  for (const stage of ['refused', 'accepted']) {
    const html = ui.__uiTest.forceButtons({ stage, payload: '0x00', acceptedAt: 1 });
    assert.match(html, /post it to Ethereum yourself/);
    assert.match(html, /gas and an ETH escrow \(at least 0\.001 ETH, paid to the leader whose block takes it\)/);
    assert.match(html, /public and linked to your address/);
    assert.match(html, /blocks must take it in order/);
  }
  assert.match(ui.__uiTest.forceButtons({ stage: 'refused', payload: '0x00' }), /A leader refused this, or none answered/);
  assert.match(ui.__uiTest.forceButtons({ stage: 'accepted', payload: '0x00' }), /If a leader took this and no block has taken it after an hour/);
});

test('the direct control is for a send or a withdraw only, and not on the alpha or a frozen chain', () => {
  assert.equal(ui.directAvailable({ mode: 'send' }), true);
  assert.equal(ui.directAvailable({ mode: 'deposit' }), false);
  assert.equal(ui.directAvailable({ mode: 'move' }), false);
  assert.equal(ui.directAvailable({ mode: 'send', alpha: true }), false);
  assert.equal(ui.directAvailable({ mode: 'send', frozen: true }), false);
  assert.equal(ui.DIRECT_LABEL, 'Skip leaders: post it to Ethereum yourself');
});

test('the confirm says the gas, the escrow read from the chain, public and linked, and the order', () => {
  const t = ui.directConfirmText({ fee: 1_300_000_000_000_000n, bytes: 70000 });
  assert.match(t, /Gas: you pay Ethereum gas/);
  assert.match(t, /Escrow: 0\.0013 ETH, read from the chain/);
  assert.match(t, /goes to the leader whose block takes the spend/);
  assert.match(t, /Public: the spend is then public and linked to your Ethereum address/);
  assert.match(t, /Order: blocks must take posted spends in order\. Any leader may land it after one hour/);
});

const open = (binding, { confirmPost } = {}) => {
  const u = ui.createV2Ui({ getWallet: () => ({ v2Root: new Uint8Array(32) }), getBinding: () => binding, getAddress: async () => '0x' + '11'.repeat(20), confirmSpend: () => true, confirmPost });
  u.enableForPreview?.();
  const { root, accountRoot } = fresh();
  u.render({ root, accountRoot });
  return { u, root, accountRoot };
};

test('on the card: shown under Send, absent under Deposit, absent once the chain is frozen', async () => {
  const b = { shortAddress: () => 'cafe', exodus: async () => ({}), frozen: async () => false };
  const { u, root } = open(b);
  u.state.mode = 'send'; u.render({ root, accountRoot: document.getElementById('acct') });
  assert.ok(root.querySelector('[data-v2-direct]'), 'Send has the control');
  assert.match(root.querySelector('[data-v2-direct]').textContent, /Skip leaders: post it to Ethereum yourself/);
  u.state.mode = 'deposit'; u.render({ root, accountRoot: document.getElementById('acct') });
  assert.ok(!root.querySelector('[data-v2-direct]'), 'Deposit does not');
  u.state.mode = 'send'; u.state.chainFrozen = true; u.render({ root, accountRoot: document.getElementById('acct') });
  assert.ok(!root.querySelector('[data-v2-direct]'), 'a frozen chain does not');
});

test('pressing it proves, asks no leader, and goes to the existing force path with the direct confirm', async () => {
  const calls = { send: [], force: [] };
  const b = {
    shortAddress: () => 'cafe', exodus: async () => ({}), frozen: async () => false,
    send: async (asset, amount, recipient, options) => { calls.send.push(options); return { direct: true, id: 'local:x', payload: '0x' + 'ab'.repeat(70000), pending: { kind: 'send', asset, amount: String(amount), recipient, id: 'local:x', status: 'unsent' } }; },
    force: async (payload, options) => { calls.force.push({ payload, ...options }); return { txHash: '0x' + '9'.repeat(64), outcome: 'mined' }; },
  };
  const { u, root } = open(b);
  u.state.mode = 'send'; u.state.amount = '1'; u.state.recipient = '0x' + '22'.repeat(20);
  u.render({ root, accountRoot: document.getElementById('acct') });
  root.querySelector('[data-v2-direct]').click();
  for (let i = 0; i < 10; i++) await tick();
  assert.equal(calls.send.length, 1);
  assert.equal(calls.send[0].direct, true, 'the wallet is told to skip leaders');
  assert.equal(calls.force.length, 1, 'then the same force call as "Send it yourself"');
  assert.equal(calls.force[0].direct, true);
  assert.equal(typeof calls.force[0].confirmPost, 'function', 'a confirm is asked before the transaction');
  assert.equal(calls.force[0].refusal, undefined);
  assert.equal(u.state.progress.stage, 'forced');
  assert.match(root.textContent, /Sent it yourself/);
});

test('declining the confirm leaves a saved spend that can still be posted, with the direct copy', async () => {
  let n = 0;
  const b = {
    shortAddress: () => 'cafe', exodus: async () => ({}), frozen: async () => false,
    send: async () => ({ direct: true, id: 'local:x', payload: '0x' + 'ab'.repeat(70000), pending: { kind: 'send', id: 'local:x', status: 'unsent' } }),
    force: async (p, o) => { n++; if (n === 1) throw new Error('Cancelled. Nothing was posted.'); return { txHash: '0x' + '8'.repeat(64) }; },
  };
  const { u, root } = open(b);
  u.state.mode = 'send'; u.state.amount = '1'; u.state.recipient = '0x' + '22'.repeat(20);
  u.render({ root, accountRoot: document.getElementById('acct') });
  root.querySelector('[data-v2-direct]').click();
  for (let i = 0; i < 10; i++) await tick();
  assert.equal(u.state.progress.stage, 'direct');
  assert.match(root.textContent, /Ready to post/);
  assert.match(root.textContent, /proven and saved on this device/);
  root.querySelector('[data-v2-force]').click();
  for (let i = 0; i < 10; i++) await tick();
  assert.equal(n, 2);
  assert.equal(u.state.progress.stage, 'forced');
});

test('a frozen chain stops it before anything is proven', async () => {
  let sent = 0;
  const b = { shortAddress: () => 'cafe', exodus: async () => ({}), frozen: async () => true, send: async () => { sent++; return {}; } };
  const { u, root } = open(b);
  u.state.mode = 'send'; u.state.amount = '1'; u.state.recipient = '0x' + '22'.repeat(20);
  u.render({ root, accountRoot: document.getElementById('acct') });
  root.querySelector('[data-v2-direct]').click();
  for (let i = 0; i < 10; i++) await tick();
  assert.equal(sent, 0);
  assert.match(root.textContent, /The chain is frozen, so no spend can be posted to it/);
  assert.ok(!root.querySelector('[data-v2-direct]'), 'and the control goes');
});

test('wallet: a direct announce saves the spend and asks no leader', async () => {
  let posted = 0;
  globalThis.__tacitV2.routeFetch = async () => { posted++; return reply(200, { id: 'x' }); };
  const payload = new Uint8Array(70000).fill(7);
  const spent = { payload: () => payload };
  const r = await wm.__test.announce(spent, { direct: true, short: 'dd01', pending: { kind: 'send', asset: 1, amount: '5', recipient: '0x' + '22'.repeat(20) } });
  assert.equal(r.direct, true);
  assert.equal(posted, 0, 'no leader was asked');
  const rows = wm.__test.pendingRead('dd01');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, 'unsent');
  assert.equal(rows[0].payload.toLowerCase(), '0x' + '07'.repeat(70000));
  await assert.rejects(wm.__test.announce(spent, { direct: true, pending: { kind: 'send' } }), /could not save the spend/);
});

test('main-site card: a quiet hidden link, shown only for Send and Withdraw to an address, and it uses the wallet\'s own force call', () => {
  const html = read('../dapp/starfish/index.html'), card = read('../dapp/starfish/card.js');
  assert.match(html, /<button type="button" class="sfc-v1" id="sfc-direct" hidden>Skip leaders: post it to Ethereum yourself<\/button>/);
  // shown by the shared rule: a send or withdraw to an address, not a swap out, not a move, not the alpha, not a frozen chain
  assert.match(card, /function directOn\(\) \{ return !S\.move && directAvailable\(\{ mode: \(S\.tab === 'send' \|\| S\.tab === 'withdraw'\) && !stableOutPick\(\) \? 'send' : S\.tab, alpha: V2_ALPHA, frozen: S\.frozen === true \}\); \}/);
  assert.match(card, /\$\('sfc-direct'\)\.hidden = !\(S\.root && directOn\(\)\)/);
  // the same wallet calls as the existing path: send (told to skip leaders), then `force` with the direct confirm
  assert.match(card, /const current = \(\) => swapRoot === S.root && !stale\(\)/);
  assert.match(card, /const approve = async info => current\(\) && \(await confirmSpend\(info\)\) === true && current\(\)/);
  assert.match(card, /options = \{ kind, onStage, confirm: approve, \.\.\.\(direct === true \? \{ direct: true \} : \{\}\) \}/);
  assert.match(card, /await w\.force\(r\.payload, \{ direct: true, confirmPost: async info => current\(\) && \(await askYes\(directConfirmText\(info\)\)\) === true && current\(\) \}\)/);
  assert.match(card, /w\.frozen\?\.\(\)/);
});

test('reopening a cancelled direct post keeps the same proof off leaders and requires a fresh decision', async () => {
  const T = wm.__test, wallet = { shortAddress: () => 'dd02' };
  const calls = [], sent = [], reviews = [];
  globalThis.__tacitV2.routeFetch = async (url, opts) => {
    if (opts?.method === 'POST') calls.push(url);
    return reply(404, {});
  };
  T.configure({
    read: async () => '0x' + '0'.repeat(64),
    sendTx: async tx => { sent.push(tx); return '0x' + '44'.repeat(32); },
    txStatus: async () => 'mined',
  });
  const spent = { payload: () => new Uint8Array(700).fill(0xab) };
  const saved = await T.announce(spent, { short: 'dd02', direct: true, pending: { kind: 'send', asset: 1, amount: '9' } });
  await assert.rejects(T.force(wallet, saved.payload, { direct: true, confirmPost: () => false }), /Cancelled/);
  const b = {
    ...wallet, pending: opts => T.reconcilePending(wallet, opts),
    force: (payload, opts) => T.force(wallet, payload, opts),
  };
  const { u, root } = open(b, { confirmPost: info => { reviews.push(info); return reviews.length === 2; } });
  await u.refresh();
  assert.equal(u.state.progress.stage, 'direct');
  assert.equal(u.state.progress.payload, saved.payload);
  const steps = ui.progressSteps(u.state.progress);
  assert.equal(steps.labels[steps.at], 'Ethereum');
  assert.ok(!steps.labels.includes('Leader'));
  assert.match(root.textContent, /Ready to post/);
  await assert.rejects(T.resendNow(wallet, saved.id), /direct/i);
  await assert.rejects(T.force(wallet, saved.payload), /direct/i);
  await assert.rejects(T.force(wallet, saved.payload, { direct: true }), /confirm/i);
  for (let i = 1; i <= 2; i++) {
    root.querySelector('[data-v2-force]').click();
    for (let j = 0; j < 10 && u.state.busy; j++) await tick();
    assert.equal(reviews.length, i);
    assert.equal(reviews[i - 1].bytes, 700);
    assert.equal(sent.length, i - 1);
    assert.equal(u.state.progress.stage, i === 1 ? 'direct' : 'forced');
  }
  assert.equal(T.pendingRead('dd02')[0].forcedOutcome, 'mined');
  assert.equal(ui.progressSteps(u.state.progress).at, 2);
  assert.equal(ui.progressSteps({ ...u.state.progress, forcedOutcome: null }).at, 1);
  await assert.rejects(T.force(wallet, saved.payload, { direct: true, confirmPost: () => true }), /already forced/);
  assert.equal(sent.length, 1);
  assert.deepEqual(calls, []);
});

const postHash = '0x' + '5a'.repeat(32);
async function directDraft(t, short) {
  const T = wm.__test, wallet = { shortAddress: () => short };
  const storage = globalThis.localStorage;
  t.after(() => { globalThis.localStorage = storage; });
  T.configure({
    read: async () => '0x' + '0'.repeat(64), pollMs: 0,
    sendTx: async () => postHash, txStatus: async () => 'mined', depositReceipt: undefined,
  });
  const data = new Uint8Array(640).fill(0x32);
  const { id, payload } = await T.announce({ payload: () => data }, {
    short, direct: true, pending: { kind: 'send', asset: 1, amount: '12' },
    activity: { kind: 'withdraw', asset: 1, units: '13' },
  });
  const post = () => T.force(wallet, payload, { direct: true, confirmPost: () => true });
  const row = () => T.pendingRead(short).find(r => r.id === id);
  const activity = () => JSON.parse(store.get('tacit-v2-activity:' + short) || '[]');
  return { T, wallet, id, payload, post, row, activity };
}

test('a hash write lost after dispatch cannot collect a second escrow, even after reopening', async t => {
  const short = 'da01', { T, wallet, post, payload } = await directDraft(t, short);
  const storage = globalThis.localStorage;
  let sends = 0;
  T.configure({ sendTx: async () => {
    sends++;
    globalThis.localStorage = { ...storage, setItem(k, v) {
      if (k === 'tacit-v2-pending:' + short) throw Error('quota');
      storage.setItem(k, v);
    } };
    return postHash;
  } });
  await assert.rejects(post(), e => e.said && e.txHash === postHash && /save/i.test(e.message));
  globalThis.localStorage = storage;
  const freshWallet = (await import('../dapp/starfish/wallet/starfish-v2-wallet.js?reopen')).__test;
  freshWallet.configure({ read: async () => '0x' + '0'.repeat(64), sendTx: async () => { sends++; return postHash; }, txStatus: async () => 'mined' });
  assert.equal(freshWallet.sendLocked(wallet), true);
  await assert.rejects(freshWallet.force(wallet, payload, { direct: true, confirmPost: () => true }), /wallet|already forced/i);
  assert.equal(sends, 1);
});

test('outstanding posts lock subsequent sends despite a draft or refusal until a confirmed revert', async t => {
  const { T, wallet, id, post, row } = await directDraft(t, 'da02');
  assert.equal(T.sendLocked(wallet), false);
  let finish;
  const waiting = new Promise(resolve => { finish = resolve; });
  T.configure({ txStatus: async () => waiting });
  const sent = post();
  await tick();
  const pending = T.sendLocked(wallet);
  finish('mined');
  await sent;
  assert.equal(pending, true);
  assert.equal(row().status, 'unsent');
  assert.equal(T.sendLocked(wallet), true);
  assert.equal(T.sendLocked({ shortAddress: () => 'another' }), false);
  T.pendingPut('da02', { id, status: 'refused' });
  assert.equal(T.sendLocked(wallet), true);
  T.pendingPut('da02', { id, forcedOutcome: 'reverted' });
  assert.equal(T.sendLocked(wallet), false);
});

test('a reverted direct post stops counting as leaving, keeps the proof and permits one confirmed retry', async t => {
  const { T, wallet, post, row, activity, payload } = await directDraft(t, 'da03');
  let sends = 0;
  T.configure({ sendTx: async () => '0x' + String(++sends).padStart(64, '0'), txStatus: async () => sends === 1 ? 'reverted' : 'mined' });
  await assert.rejects(post(), /Ethereum refused/);
  assert.equal(row().payload, payload);
  assert.equal(row().forcedOutcome, 'reverted');
  assert.equal(T.sendLocked(wallet), false);
  assert.deepEqual(activity(), []);
  await post();
  assert.equal(row().forcedOutcome, 'mined');
  assert.equal(activity().length, 1);
  assert.equal(activity()[0].units, '13');
  await assert.rejects(post(), /already forced/);
  assert.equal(sends, 2);
});

test('no wallet request without a writable reservation, including silent storage failure', async t => {
  const { T, wallet, post } = await directDraft(t, 'da04');
  const storage = globalThis.localStorage;
  let requests = 0;
  T.configure({ sendTx: async () => { requests++; return postHash; } });
  globalThis.localStorage = { ...storage, setItem() {} };
  await assert.rejects(post(), /save.*Nothing was posted/);
  assert.equal(requests, 0);
  globalThis.localStorage = { ...storage, getItem() { throw Error('denied'); } };
  assert.throws(() => T.sendLocked(wallet), /storage/);
  globalThis.localStorage = storage;
  assert.equal(T.sendLocked(wallet), false);
});

test('a wallet prompt holds the reservation, cancellation releases it and a lost reply does not', async t => {
  const { T, wallet, post, row, activity } = await directDraft(t, 'da05');
  let requests = 0, rejectPrompt, prompted;
  const opened = new Promise(resolve => { prompted = resolve; });
  T.configure({ sendTx: async ({ onWalletPhase }) => {
    onWalletPhase('prepare');
    onWalletPhase('submit');
    requests++;
    return new Promise((_ok, reject) => { rejectPrompt = reject; prompted(); });
  } });
  const first = post();
  await opened;
  assert.equal(T.sendLocked(wallet), true);
  await assert.rejects(T.reviewForce(wallet, row(), () => true), /open wallet request/);
  await assert.rejects(post(), /wallet|already forced/i);
  assert.equal(requests, 1);
  rejectPrompt(Object.assign(Error('rejected'), { code: 4001 }));
  await assert.rejects(first, /Nothing was posted/);
  assert.equal(T.sendLocked(wallet), false);
  assert.ok(!row().forced);
  assert.deepEqual(activity(), []);
  T.configure({ sendTx: async ({ onWalletPhase }) => { onWalletPhase('prepare'); throw Error('no connection'); } });
  await assert.rejects(post(), /Nothing was posted/);
  assert.equal(T.sendLocked(wallet), false);
  T.configure({ sendTx: async ({ onWalletPhase }) => {
    onWalletPhase('prepare'); onWalletPhase('submit'); requests++;
    throw Error('cancelled after network timeout');
  } });
  await assert.rejects(post(), /may have been sent/);
  assert.equal(T.sendLocked(wallet), true);
  await assert.rejects(post(), /Do not post/);
  assert.equal(requests, 2);
  assert.deepEqual(activity(), []);
});

test('unknown wallet result survives refresh without offering a second post or claiming success', async t => {
  const { T, wallet, row } = await directDraft(t, 'da06');
  let calls = 0;
  T.configure({ sendTx: async () => { calls++; return { hash: 'not-a-transaction' }; } });
  const binding = { ...wallet, pending: opts => T.reconcilePending(wallet, opts),
    force: (payload, opts) => T.force(wallet, payload, opts) };
  const { u, root } = open(binding, { confirmPost: () => true });
  await u.refresh();
  root.querySelector('[data-v2-force]').click();
  for (let j = 0; j < 20 && u.state.busy; j++) await tick();
  assert.equal(calls, 1);
  assert.equal(row().forcedOutcome, 'unknown');
  for (const card of [{ u, root }, open(binding)]) {
    card.u.state.readAt = 0;
    await card.u.refresh();
    assert.match(card.root.textContent, /Post unconfirmed/);
    assert.match(card.root.textContent, /Do not post this spend again/);
    assert.doesNotMatch(card.root.textContent, /Sent it yourself|Posted to Ethereum|Ready to post/);
    assert.ok(!card.root.querySelector('[data-v2-force]'));
  }
  assert.equal(calls, 1);
});

test('a transient storage failure recovers the original hash on refresh without another dispatch', async t => {
  const { T, post, wallet, activity, row } = await directDraft(t, 'da07');
  const storage = globalThis.localStorage;
  let calls = 0;
  T.configure({ sendTx: async () => {
    calls++;
    globalThis.localStorage = { ...storage, setItem() { throw Error('denied'); } };
    return { transactionHash: postHash };
  } });
  await assert.rejects(post(), /save/);
  globalThis.localStorage = storage;
  await assert.rejects(T.reviewForce(wallet, row(), () => true), /changed/);
  await T.reconcilePending(wallet);
  assert.equal(row().forcedTx, postHash);
  assert.equal(row().forcedOutcome, 'mined');
  assert.equal(T.sendLocked(wallet), true);
  assert.equal(activity().length, 1);
  assert.equal(calls, 1);
});

// These are separate tabs over the same storage, with independent in-memory reservations.
async function reviewElsewhere(wallet) {
  const other = (await import('../dapp/starfish/wallet/starfish-v2-wallet.js?otherReviewer')).__test;
  other.configure({ read: async () => '0x' + '0'.repeat(64), txStatus: async () => null, pollMs: 0 });
  const [pending] = await other.reconcilePending(wallet);
  assert.equal(await other.reviewForce(wallet, pending, () => true), true);
  return other;
}

test('a wallet reply after review in another tab saves the hash for that attempt without Web Locks', async t => {
  const { T, wallet, post, row, activity } = await directDraft(t, 'de01');
  let sends = 0, at;
  T.configure({ sendTx: async ({ onWalletPhase }) => {
    onWalletPhase('submit');
    sends++;
    at = row().forcedAt;
    await reviewElsewhere(wallet);
    assert.equal(row().forcedOutcome, 'reviewed');
    return postHash;
  } });
  assert.equal((await post()).txHash, postHash);
  assert.equal(row().forcedTx, postHash);
  assert.equal(row().forcedAt, at);
  assert.equal(row().forcedOutcome, 'mined');
  assert.equal(T.sendLocked(wallet), true);
  await T.reconcilePending(wallet);
  await assert.rejects(post(), /already forced/);
  assert.equal(activity().length, 1);
  assert.equal(sends, 1);
});

test('a review in a different tab cannot clear an unsaved hash or allow another escrow', async t => {
  const { T, wallet, post, row, activity } = await directDraft(t, 'de02');
  const storage = globalThis.localStorage;
  let held = false, sends = 0, reads = 0;
  installLocks(t, async (name, options, run) => {
    assert.equal(options.ifAvailable, true);
    if (held) return run(null);
    held = true;
    try { return await run({ name }); } finally { held = false; }
  });
  const unwritable = { ...storage, setItem() { throw Error('quota'); } };
  T.configure({
    sendTx: async () => { assert.ok(held); ++sends; globalThis.localStorage = unwritable; return postHash; },
    txStatus: async hash => { assert.equal(hash, postHash); reads++; return 'mined'; },
  });
  await assert.rejects(post(), e => e.txHash === postHash && e.forceUncertain);
  globalThis.localStorage = storage;
  const at = row().forcedAt;
  await reviewElsewhere(wallet);
  assert.equal(row().forcedOutcome, 'reviewed');
  assert.equal(row().forcedTx, null);
  assert.equal(T.sendLocked(wallet), true);
  await assert.rejects(post(), /refresh|do not post/i);
  globalThis.localStorage = unwritable;
  const [pendingPost] = await T.reconcilePending(wallet);
  assert.equal(pendingPost.forcedOutcome, 'unknown');
  assert.equal(row().forcedTx, null);
  assert.equal(T.sendLocked(wallet), true);
  globalThis.localStorage = storage;
  await T.reconcilePending(wallet);
  assert.equal(row().forcedTx, postHash);
  assert.equal(row().forcedAt, at);
  assert.equal(row().forcedOutcome, 'mined');
  assert.equal(T.sendLocked(wallet), true);
  await assert.rejects(post(), /already forced/);
  assert.equal(activity().length, 1);
  assert.equal(reads, 1);
  assert.equal(sends, 1);
});

test('review before wallet submission cannot authorize the prompt to proceed', async t => {
  const { T, wallet, post, row } = await directDraft(t, 'de03');
  let sends = 0;
  T.configure({ sendTx: async ({ onWalletPhase }) => {
    onWalletPhase('prepare');
    await reviewElsewhere(wallet);
    onWalletPhase('submit');
    sends++;
    return postHash;
  } });
  await assert.rejects(post(), /nothing was posted/i);
  assert.equal(sends, 0);
  assert.equal(row().forcedOutcome, 'reviewed');
  assert.equal(row().forcedTx, null);
});

test('an in-memory hash cannot be attached to a replacement attempt with the same payload', async t => {
  const { T, wallet, id, row, post } = await directDraft(t, 'de04');
  const storage = globalThis.localStorage;
  T.configure({ sendTx: async () => {
    globalThis.localStorage = { ...storage, setItem() { throw Error('quota'); } };
    return postHash;
  } });
  await assert.rejects(post(), e => e.txHash === postHash && e.forceUncertain);
  globalThis.localStorage = storage;
  assert.ok(T.pendingPut('de04', { id, forcedAt: row().forcedAt + 1, forcedOutcome: 'reviewed' }));
  const replacement = row();
  await T.reconcilePending(wallet);
  assert.deepEqual(row(), replacement);
  assert.equal(T.sendLocked(wallet), false);
});

// A user can review a post whose wallet reply hasn't reached storage yet.
// The retry has its own hash. Its receipt cannot settle the first payment.
for (const [short, lostWrite, retryResult] of [
  ['ef01', false, 'reverted'], ['ef02', true, 'reverted'], ['ef03', false, 'mined'], ['ef04', true, 'mined'],
]) test('a late ' + (lostWrite ? 'unsaved hash' : 'wallet reply') + ' survives a ' + retryResult + ' retry in another tab', async t => {
  const { T, wallet, post, row, payload, activity } = await directDraft(t, short);
  const storage = globalThis.localStorage, second = '0x' + 'b8'.repeat(32);
  const minedBeforeRefresh = lostWrite && retryResult === 'mined';
  let held = false, sends = 0, firstAt;
  if (lostWrite) installLocks(t, async (name, options, run) => {
    if (held) return run(null);
    held = true;
    try { return await run({ name }); } finally { held = false; }
  });
  const retry = async () => {
    const other = await reviewElsewhere(wallet);
    other.configure({ txStatus: minedBeforeRefresh ? async () => 'mined' : undefined, sendTx: async () => { sends++; return second; } });
    await other.force(wallet, payload, { direct: true, confirmPost: () => true });
    assert.equal(row().forcedTx, second);
    assert.ok(row().forcedAt > firstAt);
  };
  T.configure({ sendTx: async ({ onWalletPhase }) => {
    onWalletPhase('submit');
    sends++;
    firstAt = row().forcedAt;
    if (lostWrite) globalThis.localStorage = { ...storage, setItem() { throw Error('quota'); } };
    else await retry();
    return postHash;
  }, txStatus: undefined });
  if (lostWrite) {
    await assert.rejects(post(), e => e.txHash === postHash && e.forceUncertain);
    globalThis.localStorage = storage;
    await retry();
  } else await post();
  await T.reconcilePending(wallet);
  assert.equal(row().forcedTx, second);
  assert.equal(row().forcedOutcome, minedBeforeRefresh ? 'mined' : null);
  assert.ok(row().reviewedPosts?.some(p => p.at === firstAt && p.hash === postHash));
  await assert.rejects(post(), /already forced/);
  assert.equal(sends, 2);

  // Even a fresh tab with no memory of the first post must keep its hold.
  const fresh = (await import('../dapp/starfish/wallet/starfish-v2-wallet.js?late-reply')).__test;
  let firstResult = null;
  fresh.configure({ read: async () => '0x' + '0'.repeat(64), pollMs: 0,
    txStatus: async hash => hash === second ? retryResult : firstResult });
  await fresh.reconcilePending(wallet);
  assert.equal(fresh.sendLocked(wallet), true);
  await assert.rejects(post(), /already forced/);
  firstResult = 'mined';
  await fresh.reconcilePending(wallet);
  assert.equal(row().forcedTx, retryResult === 'mined' ? second : postHash);
  if (retryResult === 'reverted') assert.equal(row().forcedAt, firstAt);
  assert.equal(row().forcedOutcome, 'mined');
  assert.equal(activity().length, 1);
  await assert.rejects(post(), /already forced/);
  assert.equal(sends, 2);
});

test('declining after a review in another tab reports the refusal and leaves the review intact', async t => {
  const { T, wallet, post, row } = await directDraft(t, 'ef05');
  let reviewed;
  T.configure({ sendTx: async ({ onWalletPhase }) => {
    onWalletPhase('submit');
    await reviewElsewhere(wallet);
    reviewed = row();
    throw Object.assign(Error('declined'), { code: 4001 });
  } });
  await assert.rejects(post(), e => /declined/i.test(e.message) && !e.forceUncertain && !/storage/i.test(e.message));
  assert.deepEqual(row(), reviewed);
  assert.equal(row().forcedOutcome, 'reviewed');
  assert.equal(T.sendLocked(wallet), false);
});

test('an unsaved first hash still holds the proof after the other tab’s retry reverted', async t => {
  const { T, wallet, post, payload, row } = await directDraft(t, 'ef06');
  const storage = globalThis.localStorage, second = '0x' + 'ac'.repeat(32);
  const full = { ...storage, setItem() { throw Error('quota'); } };
  let sends = 0;
  T.configure({ sendTx: async () => { ++sends; globalThis.localStorage = full; return postHash; } });
  await assert.rejects(post(), e => e.forceUncertain && e.txHash === postHash);
  globalThis.localStorage = storage;
  const other = await reviewElsewhere(wallet);
  other.configure({ sendTx: async () => { ++sends; return second; }, txStatus: async () => 'reverted' });
  await assert.rejects(other.force(wallet, payload, { direct: true, confirmPost: () => true }),
    e => /revert/i.test(e.message) && !/you can try again/i.test(e.message));
  assert.equal(row().forcedOutcome, 'reverted');
  globalThis.localStorage = full;
  await T.reconcilePending(wallet);
  assert.equal(T.sendLocked(wallet), true);
  await assert.rejects(post(), /do not post/i);
  globalThis.localStorage = storage;
  await T.reconcilePending(wallet);
  assert.equal(row().forcedTx, postHash);
  assert.equal(row().forcedOutcome, 'mined');
  assert.equal(sends, 2);
});

test('a late reply stops a retry still preparing at the wallet and survives its cancellation', async t => {
  const { T, wallet, post, payload, row } = await directDraft(t, 'ef07');
  let submit, ready, sends = 0;
  const started = new Promise(resolve => { ready = resolve; });
  T.configure({ sendTx: async () => { sends++; ready(); return new Promise(resolve => { submit = resolve; }); } });
  const first = post();
  await started;
  const other = await reviewElsewhere(wallet);
  other.configure({ sendTx: async ({ onWalletPhase }) => {
    onWalletPhase('prepare');
    submit(postHash);
    await first;
    onWalletPhase('submit');
    sends++;
    return '0x' + 'ac'.repeat(32);
  }, txStatus: async () => 'mined' });
  await assert.rejects(other.force(wallet, payload, { direct: true, confirmPost: () => true }), /nothing was posted/i);
  await other.reconcilePending(wallet);
  assert.equal(row().forcedTx, postHash);
  assert.equal(row().forcedOutcome, 'mined');
  assert.equal(sends, 1);
});

test('two confirmed reverts release the proof for a new confirmed post', async t => {
  const { T, wallet, post, row, payload, activity } = await directDraft(t, 'ef08');
  const second = '0x' + 'ac'.repeat(32);
  let sends = 0;
  T.configure({ txStatus: undefined, sendTx: async () => {
    sends++;
    const other = await reviewElsewhere(wallet);
    other.configure({ sendTx: async () => { sends++; return second; }, txStatus: undefined });
    await other.force(wallet, payload, { direct: true, confirmPost: () => true });
    return postHash;
  } });
  await post();
  const reads = [];
  T.configure({ txStatus: async hash => { reads.push(hash); return 'reverted'; } });
  await T.reconcilePending(wallet);
  assert.deepEqual(reads, [second, second, postHash, postHash]);
  assert.equal(T.sendLocked(wallet), false);
  assert.equal(row().forcedOutcome, 'reverted');
  assert.equal(activity().length, 0);
  assert.equal(sends, 2);
  T.configure({ sendTx: async () => { sends++; return '0x' + 'ad'.repeat(32); }, txStatus: async hash => hash.endsWith('ad') ? 'mined' : 'reverted' });
  await post();
  assert.equal(row().forcedOutcome, 'mined');
  assert.equal(sends, 3);
});

test('reviewing a retry keeps the first late hash under a separate hold', async t => {
  const { T, wallet, post, row, payload } = await directDraft(t, 'ef09');
  const second = '0x' + 'ac'.repeat(32);
  T.configure({ txStatus: undefined, sendTx: async () => {
    const other = await reviewElsewhere(wallet);
    other.configure({ sendTx: async () => second, txStatus: undefined });
    await other.force(wallet, payload, { direct: true, confirmPost: () => true });
    return postHash;
  } });
  await post();
  const [retry] = await T.reconcilePending(wallet);
  assert.equal(retry.forcedTx, second);
  await assert.rejects(T.reviewForce(wallet, retry, () => true), /review saved.*earlier wallet reply/i);
  assert.equal(row().forcedTx, postHash);
  assert.equal(row().reviewedPosts[0].hash, second);
  assert.equal(T.sendLocked(wallet), true);
  await assert.rejects(post(), /already forced/);
  await assert.rejects(T.reviewForce(wallet, retry, () => true), /changed/);
});

test('late receipt must match the post and agree twice before releasing its proof', async t => {
  const { T, wallet, post, row, activity } = await directDraft(t, 'da08');
  T.configure({ txStatus: undefined });
  await post();
  const reverted = { transactionHash: postHash, blockHash: '0x' + 'fe'.repeat(32), status: '0x0' };
  for (const answers of [[null], [{ ...reverted, transactionHash: reverted.blockHash }], [reverted, null], [reverted, reverted]]) {
    const final = answers[1] === reverted;
    T.configure({ depositReceipt: async () => answers.shift() });
    await T.reconcilePending(wallet, { startup: true });
    assert.equal(row().forcedOutcome, final ? 'reverted' : null);
    assert.equal(T.sendLocked(wallet), !final);
    assert.equal(activity().length, final ? 0 : 1);
  }
});

test('an older revert cannot remove the new post or its activity', async t => {
  const { T, wallet, post, id, row, activity } = await directDraft(t, 'da09');
  T.configure({ txStatus: undefined });
  await post();
  const other = '0x' + 'ee'.repeat(32);
  let reads = 0;
  T.configure({ txStatus: async () => {
    if (++reads === 1) T.pendingPut('da09', { id, forcedTx: other });
    return 'reverted';
  } });
  await T.reconcilePending(wallet);
  assert.equal(reads, 2);
  assert.equal(row().forcedTx, other);
  assert.equal(row().forcedOutcome, null);
  assert.equal(T.sendLocked(wallet), true);
  assert.equal(activity().length, 1);
});

test('a lost cancellation write is repaired without opening the Ethereum wallet again', async t => {
  const { T, wallet, post, row, activity } = await directDraft(t, 'da10');
  const storage = globalThis.localStorage;
  let sends = 0;
  T.configure({ sendTx: async () => {
    sends++;
    globalThis.localStorage = { ...storage, setItem() { throw Error('quota'); } };
    throw Object.assign(Error('declined'), { code: 4001 });
  } });
  await assert.rejects(post(), /could not save the cancellation/);
  globalThis.localStorage = storage;
  assert.equal(T.sendLocked(wallet), true);
  const [restored] = await T.reconcilePending(wallet);
  assert.ok(!restored.forced, 'the first refresh must render the repaired draft');
  assert.equal(T.sendLocked(wallet), false);
  assert.ok(!row().forced);
  assert.equal(row().direct, true);
  assert.deepEqual(activity(), []);
  assert.equal(sends, 1);
});

test('a forced spend from a leader refusal also locks sending, without deleting the original activity', async t => {
  const { T, wallet, id, payload, row, activity } = await directDraft(t, 'da11');
  const original = { id, kind: 'send', units: '13', state: 'refused' };
  store.set('tacit-v2-activity:da11', JSON.stringify([original]));
  T.pendingPut('da11', { id, direct: false, status: 'refused', activity: undefined });
  const force = () => T.force(wallet, payload, { refusal: 'refused', confirmAnyway: () => true, confirmPost: () => true });
  let calls = 0;
  T.configure({ sendTx: async () => { calls++; return postHash; }, txStatus: async () => 'reverted' });
  await assert.rejects(force(), /Ethereum refused/);
  assert.equal(T.sendLocked(wallet), false);
  assert.deepEqual(activity(), [original]);
  T.configure({ txStatus: async () => 'mined' });
  await force();
  assert.equal(T.sendLocked(wallet), true);
  assert.equal(row().status, 'refused');
  await assert.rejects(force(), /already forced/);
  assert.equal(calls, 2);
});

test('a second saved draft cannot bypass a pending direct post', async t => {
  const { T, wallet, post } = await directDraft(t, 'da12');
  const next = await T.announce({ payload: () => new Uint8Array(640).fill(0x34) },
    { short: 'da12', direct: true, pending: { kind: 'send' } });
  let sends = 0;
  T.configure({ sendTx: async () => { sends++; return postHash; } });
  await post();
  let reviews = 0;
  await assert.rejects(T.force(wallet, next.payload, { direct: true, confirmPost: () => { reviews++; return true; } }), /earlier post/);
  assert.equal(reviews, 0, 'do not offer to post a spend that is already blocked');
  assert.equal(sends, 1);
});

function installLocks(t, request) {
  const before = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', { value: { locks: { request } }, configurable: true });
  t.after(() => {
    if (before) Object.defineProperty(globalThis, 'navigator', before);
    else delete globalThis.navigator;
  });
}

test('two tabs cannot queue wallet prompts for the same spend, and receipt polling runs outside the lock', async t => {
  const { T, wallet, payload, row } = await directDraft(t, 'da13');
  let held = false, prompts = 0, sends = 0, allow;
  const decision = new Promise(resolve => { allow = resolve; });
  const events = [];
  installLocks(t, async (name, options, run) => {
    assert.equal(name, 'tacit-v2-pending:da13');
    assert.deepEqual(options, { ifAvailable: true });
    if (held) return run(null);
    held = true;
    try { return await run({ name }); }
    finally { events.push(['unlock', row().forcedTx]); held = false; }
  });
  T.configure({
    sendTx: async () => { events.push(['wallet', held]); sends++; return postHash; },
    txStatus: async () => { events.push(['receipt', held]); return 'mined'; },
  });
  const post = () => T.force(wallet, payload, { direct: true, confirmPost: () => ++prompts === 1 ? decision : true });
  const first = post();
  await tick();
  try { await assert.rejects(post(), /another tab/i); }
  finally { allow(true); }
  await first;
  assert.equal(prompts, 1);
  assert.equal(sends, 1);
  assert.deepEqual(events, [['wallet', true], ['unlock', postHash], ['receipt', false]]);
});

test('lock errors and a changed spend at lock grant stop the post before confirmation', async t => {
  const { T, wallet, payload, id } = await directDraft(t, 'da14');
  let denied = true, prompts = 0, sends = 0;
  installLocks(t, async (name, _options, run) => {
    if (denied) throw new Error('Lock denied');
    T.pendingPut('da14', { id, direct: false });
    return run({ name });
  });
  T.configure({ sendTx: async () => { sends++; return postHash; } });
  const post = () => T.force(wallet, payload, { direct: true, confirmPost: () => { prompts++; return true; } });
  await assert.rejects(post(), /Lock denied/);
  denied = false;
  await assert.rejects(post(), /changed/i);
  assert.equal(prompts, 0);
  assert.equal(sends, 0);
});

test('a prior swap unlock cannot release a later Ethereum post', async t => {
  const short = 'da15';
  const { T, wallet, id, payload, row } = await directDraft(t, short);
  T.pendingPut(short, { id, direct: false, status: 'missing', leader: 'paused', repeatSwap: true, recipient: '0x' + 'ef'.repeat(20) });
  const prior = { ...row(), short };
  assert.equal(T.releaseWithdrawal(wallet, prior, () => true), true);
  assert.equal(T.sendLocked(wallet), false);
  await T.force(wallet, payload, { confirmAnyway: () => true, confirmPost: () => true });
  assert.equal(row().forcedOutcome, 'mined');
  assert.equal(T.sendLocked(wallet), true);
  const [active] = await T.reconcilePending(wallet);
  assert.equal(active.released, false);
  const panel = r => ui.__uiTest.progressPanel('Withdraw', { ...r, stage: 'paused' });
  assert.match(panel(active), /data-v2-unlock/);
  assert.doesNotMatch(panel(active), /Sending is unlocked/);
  assert.throws(() => T.releaseWithdrawal(wallet, prior, () => true), /changed/i);
  assert.equal(T.releaseWithdrawal(wallet, active, () => true), true);
  assert.equal(T.sendLocked(wallet), false);
  assert.equal(row().releasedForTx, postHash);
  await assert.rejects(T.force(wallet, payload, { confirmAnyway: () => true, confirmPost: () => true }), /already forced/);
  const other = await T.announce({ payload: () => new Uint8Array(640).fill(0x36) },
    { short, direct: true, pending: { kind: 'send' } });
  T.configure({ txStatus: async () => 'reverted', sendTx: async () => '0x' + 'ab'.repeat(32) });
  await assert.rejects(T.force(wallet, other.payload, { direct: true, confirmPost: () => true }), /Ethereum refused/);
  T.pendingPut(short, { id, forcedTx: null, forcedOutcome: 'unknown' });
  const [unconfirmed] = await T.reconcilePending(wallet);
  assert.doesNotMatch(panel(unconfirmed), /Sending is unlocked|data-v2-unlock/);
  assert.throws(() => T.releaseWithdrawal(wallet, unconfirmed, () => true), /changed/i);
  assert.equal(T.sendLocked(wallet), true);
  T.pendingPut(short, { id, forcedOutcome: 'reverted' });
  assert.equal(T.sendLocked(wallet), false);
});

test('a saved hash alone blocks both the forced post button and a second wallet call', async t => {
  const { T, wallet, id, row, post } = await directDraft(t, 'da16');
  T.pendingPut('da16', { id, forcedTx: postHash, forcedOutcome: null });
  assert.equal(T.sendLocked(wallet), true);
  const buttons = () => ui.__uiTest.forceButtons({ ...row(), stage: 'refused' });
  assert.doesNotMatch(buttons(), /data-v2-force/);
  await assert.rejects(post(), /already forced/);
  T.pendingPut('da16', { id, forcedOutcome: 'reverted' });
  assert.equal(T.sendLocked(wallet), false);
  assert.match(buttons(), /data-v2-force/);
});

test('an abandoned wallet prompt can be reviewed after reopening without reposting or losing the proof', async t => {
  const { T, wallet, payload, row, post, activity } = await directDraft(t, 'db01');
  let calls = 0, started;
  const openPrompt = new Promise(resolve => { started = resolve; });
  T.configure({ sendTx: async ({ onWalletPhase }) => {
    ++calls; onWalletPhase('prepare'); onWalletPhase('submit'); started();
    return new Promise(() => {});
  } });
  void post().catch(() => {});
  await openPrompt;
  const fresh = (await import('../dapp/starfish/wallet/starfish-v2-wallet.js?lost-prompt')).__test;
  fresh.configure({
    read: async () => '0x' + '0'.repeat(64), pollMs: 0, txStatus: async () => null,
    sendTx: async () => { calls++; return postHash; },
  });
  const binding = {
    ...wallet, pending: opts => fresh.reconcilePending(wallet, opts),
    reviewForce: (...args) => fresh.reviewForce(wallet, ...args),
  };
  const { u, root } = open(binding);
  await u.refresh();
  assert.equal(fresh.sendLocked(wallet), true);
  assert.equal(root.querySelector('[data-v2-force]'), null);
  const review = () => root.querySelector('[data-v2-check-post]');
  assert.ok(review(), 'the saved reservation needs a recovery action');
  const prior = globalThis.confirm;
  t.after(() => { globalThis.confirm = prior; });
  const questions = [];
  globalThis.confirm = text => { questions.push(text); return questions.length === 2; };
  review().click(); await tick();
  assert.equal(fresh.sendLocked(wallet), true);
  assert.equal(row().forcedOutcome, 'unknown');
  review().click(); await tick();
  assert.equal(questions.length, 2);
  assert.match(questions[0], /Ethereum wallet/);
  assert.match(questions[0], /never sent|not sent/);
  assert.match(questions[0], /second escrow/);
  assert.equal(fresh.sendLocked(wallet), false);
  assert.equal(row().forcedOutcome, 'reviewed');
  assert.equal(row().payload, payload);
  assert.equal(row().direct, true);
  assert.equal(review(), null);
  assert.deepEqual(activity(), []);
  assert.equal(calls, 1);
  u.state.readAt = 0;
  await u.refresh();
  assert.ok(root.querySelector('[data-v2-force]'), 'retry requires its own explicit confirmation');
  assert.equal(calls, 1);
});

test('a saved direct draft cannot use notes reserved by another leader submission', async t => {
  const { T, post } = await directDraft(t, 'db02');
  T.pendingPut('db02', { id: 'leader', payload: '0x13', kind: 'send', status: 'queued' });
  let sends = 0;
  T.configure({ sendTx: async () => { ++sends; return postHash; } });
  await assert.rejects(post(), /earlier spend/i);
  assert.equal(sends, 0);
  T.pendingPut('db02', { id: 'leader', status: 'refused' });
  await post();
  assert.equal(sends, 1);
});

test('ambiguous wallet errors require an explicit decision for each new post', async t => {
  const { T, wallet, post, row, payload } = await directDraft(t, 'db03');
  let calls = 0, prior;
  for (const code of [undefined, -32603, -32000, -32002, -32602]) {
    T.configure({ sendTx: async ({ onWalletPhase }) => {
      calls++; onWalletPhase('submit'); throw Object.assign(Error('missing reply'), { code });
    } });
    await assert.rejects(post(), /may have been sent/);
    const [saved] = await T.reconcilePending(wallet);
    if (prior) await assert.rejects(T.reviewForce(wallet, prior, () => true), /changed/);
    for (const reply of [undefined, false, 'yes']) {
      assert.equal(await T.reviewForce(wallet, saved, () => reply), false);
      assert.equal(T.sendLocked(wallet), true);
    }
    assert.equal(await T.reviewForce(wallet, saved, () => true), true);
    assert.equal(row().payload, payload);
    assert.equal(T.sendLocked(wallet), false);
    prior = saved;
  }
  assert.equal(calls, 5);
});

test('post review is scoped to one live wallet, saved proof and attempt, even across a storage failure', async t => {
  const short = 'db04', { T, wallet, post, row, id } = await directDraft(t, short);
  T.configure({ sendTx: async () => null });
  await assert.rejects(post(), /may have been sent/);
  const saved = row();
  const review = (confirm, current) => T.reviewForce(wallet, saved, confirm, current);
  let live = true;
  await assert.rejects(review(() => { live = false; return true; }, () => live), /changed/);
  await assert.rejects(review(() => { wallet.shortAddress = () => 'other'; return true; }), /changed/);
  wallet.shortAddress = () => short;
  for (const change of [{ payload: '0xdead' }, { forcedTx: postHash, forcedOutcome: null }, { forcedAt: 123 },
    { status: 'landed' }, { direct: false }, { amount: '40' }]) {
    await assert.rejects(review(() => T.pendingPut(short, { id, ...change })), /changed/);
    assert.deepEqual(row(), { ...saved, ...change });
    T.pendingPut(short, saved);
  }
  const storage = globalThis.localStorage;
  globalThis.localStorage = { ...storage, setItem() {} };
  await assert.rejects(review(() => true), /storage/);
  globalThis.localStorage = storage;
  assert.deepEqual(row(), saved);
  assert.equal(T.sendLocked(wallet), true);
  assert.equal(await review(() => T.pendingPut(short, { id: 'other', kind: 'send', payload: '0xab', status: 'queued' })), true);
  assert.equal(row().forcedOutcome, 'reviewed');
  assert.equal(T.sendLocked(wallet), true, 'a different spend still holds its notes');
});

test('a known hash survives review and a late receipt supersedes the decision', async t => {
  const { T, wallet, post, row, activity } = await directDraft(t, 'db05');
  let calls = 0, result = null;
  T.configure({ txStatus: undefined, sendTx: async () => { calls++; return postHash; } });
  await post();
  T.configure({ txStatus: async hash => { assert.equal(hash, postHash); return result; } });
  const [pending] = await T.reconcilePending(wallet);
  assert.equal(T.sendLocked(wallet), true);
  assert.equal(await T.reviewForce(wallet, pending, () => true), true);
  assert.equal(row().forcedTx, postHash);
  assert.equal(row().forcedOutcome, 'reviewed');
  assert.equal(T.sendLocked(wallet), false);
  await T.reconcilePending(wallet);
  assert.equal(row().forcedOutcome, 'reviewed');
  result = 'mined';
  await T.reconcilePending(wallet);
  assert.equal(row().forcedOutcome, 'mined');
  assert.equal(T.sendLocked(wallet), true);
  await assert.rejects(T.reviewForce(wallet, row(), () => true), /changed/);
  await assert.rejects(post(), /already forced/);
  assert.equal(activity().length, 1);
  assert.equal(calls, 1);
});

test('mining during review or a later retry confirmation wins before another wallet request', async t => {
  for (const review of [true, false]) {
    const { T, wallet, payload, post, row } = await directDraft(t, review ? 'db06' : 'db07');
    let calls = 0, result = null;
    T.configure({ txStatus: undefined, sendTx: async () => { calls++; return postHash; } });
    await post();
    T.configure({ txStatus: async () => result });
    const confirm = () => { result = 'mined'; return true; };
    if (review) await assert.rejects(T.reviewForce(wallet, row(), confirm), /Ethereum result/);
    else {
      await T.reviewForce(wallet, row(), () => true);
      await assert.rejects(T.force(wallet, payload, { direct: true, confirmPost: confirm }), /Ethereum result/);
    }
    assert.equal(row().forcedOutcome, 'mined');
    assert.equal(T.sendLocked(wallet), true);
    assert.equal(calls, 1);
  }
});

test('reviewing a post cannot cancel or unlock the original leader submission', async t => {
  const short = 'db08', { T, wallet, row, id, payload } = await directDraft(t, short);
  T.pendingPut(short, { id, status: 'queued', direct: false, forced: true, forcedOutcome: 'unknown' });
  assert.equal(await T.reviewForce(wallet, row(), () => true), true);
  assert.equal(T.sendLocked(wallet), true);
  assert.equal(row().status, 'queued');
  assert.equal(row().payload, payload);
  T.pendingPut(short, { id, status: 'refused' });
  assert.equal(T.sendLocked(wallet), false);
});

test('an older post is reachable only on its own account and only with fresh confirmation', async t => {
  const short = 'db09', { T, wallet, post, row } = await directDraft(t, short);
  T.configure({ sendTx: async () => null });
  await assert.rejects(post(), /may have been sent/);
  const next = await T.announce({ payload: () => new Uint8Array(640).fill(0x44) },
    { short, direct: true, pending: { kind: 'send', asset: 1, amount: '40' } });
  T.pendingPut(short, { id: next.id, acceptedAt: row().acceptedAt + 1 });
  const binding = { pending: opts => T.reconcilePending(wallet, opts), reviewForce: (...args) => T.reviewForce(wallet, ...args) };
  let active = binding;
  const u = ui.createV2Ui({ getWallet: () => ({ v2Root: new Uint8Array(32) }), getBinding: () => active });
  const { root, accountRoot } = fresh();
  u.render({ root, accountRoot });
  await u.refresh();
  assert.equal(u.state.progress.id, next.id);
  const button = root.querySelector('[data-v2-check-post]');
  assert.equal(button.dataset.v2CheckPost, row().id);
  const prior = globalThis.confirm;
  t.after(() => { globalThis.confirm = prior; });
  globalThis.confirm = () => { active = {}; return true; };
  button.click();
  await tick();
  assert.equal(row().forcedOutcome, 'unknown');
  assert.equal(T.sendLocked(wallet), true);
  assert.equal(u.state.busy, false);
  assert.equal(root.querySelector('[data-v2-check-post]'), null);
  assert.doesNotMatch(root.textContent, /Review saved|No transaction hash/);
});

test('the post review and the wallet prompt share the same non-queuing lock', async t => {
  const short = 'db10', { T, wallet, post, row } = await directDraft(t, short);
  T.configure({ sendTx: async () => null });
  await assert.rejects(post(), /may have been sent/);
  let prompts = 0;
  installLocks(t, async (key, options, run) => {
    assert.equal(key, 'tacit-v2-pending:' + short);
    assert.equal(options.ifAvailable, true);
    return run(null);
  });
  await assert.rejects(T.reviewForce(wallet, row(), () => { prompts++; return true; }), /another tab/i);
  assert.equal(prompts, 0);
  assert.equal(T.sendLocked(wallet), true);
});

test('a leader reservation arriving during wallet preparation stops dispatch and restores the draft', async t => {
  const short = 'db11', { T, wallet, row, post } = await directDraft(t, short);
  let sends = 0;
  T.configure({ sendTx: async ({ onWalletPhase }) => {
    onWalletPhase('prepare');
    T.pendingPut(short, { id: 'late', payload: '0x13', kind: 'send', status: 'queued' });
    onWalletPhase('submit');
    sends++;
    return postHash;
  } });
  await assert.rejects(post(), /Nothing was posted/);
  assert.equal(sends, 0);
  assert.equal(row().direct, true);
  assert.ok(!row().forced);
  assert.equal(T.sendLocked(wallet), true);
});

// A second tab may post the saved local proof while the leader is restarting.
async function leaderDraft(t, short) {
  const T = (await import('../dapp/starfish/wallet/starfish-v2-wallet.js?leader-tab')).__test;
  const fetch = globalThis.__tacitV2.routeFetch;
  t.after(() => { globalThis.__tacitV2.routeFetch = fetch; });
  const id = 'ee'.repeat(32);
  let entered, accept, attempts = 0;
  const ready = new Promise(resolve => { entered = resolve; });
  const gate = new Promise(resolve => { accept = resolve; });
  globalThis.__tacitV2.routeFetch = async url => {
    if (url.endsWith('/spend')) {
      if (++attempts === 1) return reply(503, { error: 'starting' });
      entered();
      await gate;
      return reply(200, { id, status: 'queued' });
    }
    if (url.endsWith('/receipt/' + id)) return reply(200, { id, status: 'refused' });
    return reply(404, {});
  };
  const sent = T.announce({ payload: () => new Uint8Array(640).fill(0x54) }, {
    short, pending: { kind: 'send', asset: 1, amount: '9' }, postDelayMs: 0, postTries: 1,
  }, false);
  await ready;
  const local = T.pendingRead(short).find(r => !r.direct);
  const finish = async () => { accept(); return sent; };
  return { id, local, finish };
}

for (const during of [false, true]) test('first leader acceptance retains the Ethereum attempt ' +
  (during ? 'while the wallet is open' : 'after the hash was saved'), async t => {
  const short = during ? 'dc01' : 'dc02', wallet = { shortAddress: () => short }, T = wm.__test;
  const { id, local, finish } = await leaderDraft(t, short);
  // Simulate a late reply from an older tab without Web Locks after
  // the draft's usual retry window. The same proof can now be posted.
  T.pendingPut(short, { id: local.id, acceptedAt: Date.now() - 3600_000 });
  let requests = 0, postedAt;
  T.configure({ read: async () => '0x' + '0'.repeat(64), depositReceipt: undefined, txStatus: async () => 'mined',
    sendTx: async ({ onWalletPhase }) => {
      onWalletPhase('prepare'); onWalletPhase('submit'); requests++;
      postedAt = T.pendingRead(short)[0].forcedAt;
      if (during) await finish();
      return postHash;
    } });
  const post = () => T.force(wallet, local.payload, { confirmAnyway: () => true, confirmPost: () => true });
  try { assert.equal((await post()).outcome, 'mined'); } finally { await finish(); }
  const [accepted] = T.pendingRead(short);
  assert.equal(T.pendingRead(short).length, 1);
  assert.equal(accepted.id, id);
  assert.equal(accepted.payload, local.payload);
  assert.equal(accepted.forcedAt, postedAt);
  assert.equal(accepted.forcedTx, postHash);
  assert.equal(accepted.forcedOutcome, 'mined');
  const { u, root } = open({ ...wallet, pending: opts => T.reconcilePending(wallet, opts), force: post });
  await u.refresh();
  assert.equal(T.pendingRead(short)[0].status, 'refused');
  assert.equal(T.sendLocked(wallet), true);
  assert.equal(root.querySelector('[data-v2-force]'), null);
  await assert.rejects(post(), /already forced/);
  assert.equal(requests, 1);
});

test('a refused leader spend waits for a competing leader hold before paying an escrow', async t => {
  const short = 'de05', { T, wallet, id, payload } = await directDraft(t, short);
  T.pendingPut(short, { id, direct: false, status: 'refused' });
  T.pendingPut(short, { id: 'other', kind: 'send', status: 'queued', payload: '0x33' });
  let sends = 0;
  T.configure({ sendTx: async () => { sends++; return postHash; } });
  const post = () => T.force(wallet, payload, { refusal: 'refused', confirmAnyway: () => true, confirmPost: () => true });
  await assert.rejects(post(), /earlier spend/);
  assert.equal(sends, 0);
  T.pendingPut(short, { id: 'other', status: 'refused' });
  await post();
  assert.equal(sends, 1);
});

test('a direct draft waits for another tab to finish asking a leader, including the retry', async t => {
  const short = 'dc03', { T, post } = await directDraft(t, short);
  const { local, finish } = await leaderDraft(t, short);
  assert.equal(local.status, 'unsent');
  let sends = 0;
  T.configure({ sendTx: async () => { sends++; return postHash; } });
  try { await assert.rejects(post(), /earlier spend|leader/i); }
  finally { await finish(); }
  await assert.rejects(post(), /earlier spend/i);
  assert.equal(sends, 0);
});

test('a live leader request excludes a direct post even beyond the retry window, then releases the guard', async t => {
  const short = 'dc04', { T, post } = await directDraft(t, short);
  let asking = false, sends = 0;
  installLocks(t, async (key, options, run) => {
    assert.equal(key, 'tacit-v2-pending:' + short);
    assert.deepEqual(options, { ifAvailable: true });
    if (asking) return run(null);
    asking = true;
    try { return await run({ name: key }); } finally { asking = false; }
  });
  const { local, id, finish } = await leaderDraft(t, short);
  T.pendingPut(short, { id: local.id, acceptedAt: Date.now() - 3600_000 });
  T.configure({ sendTx: async () => { sends++; return postHash; } });
  try {
    assert.equal(asking, true);
    await assert.rejects(post(), /leader/);
    assert.equal(sends, 0);
  } finally { await finish(); }
  assert.equal(asking, false);
  await assert.rejects(post(), /earlier spend/);
  T.pendingPut(short, { id, status: 'refused' });
  await post();
  assert.equal(sends, 1);
});

test('an abandoned unsent draft does not hold an unrelated direct draft forever', async t => {
  const short = 'dc05', { T, post } = await directDraft(t, short);
  const id = 'local:closed';
  T.pendingPut(short, { id, payload: '0x31', kind: 'send', status: 'unsent', acceptedAt: Date.now() });
  await assert.rejects(post(), /earlier spend/);
  T.pendingPut(short, { id, acceptedAt: Date.now() - 3600_000 });
  await post();
  assert.equal(T.pendingRead(short).find(x => x.id === id).payload, '0x31');
});

test('a fresh leader draft stops payment for that same proof before confirmation', async t => {
  const short = 'dc06', T = wm.__test, wallet = { shortAddress: () => short };
  const { local, finish } = await leaderDraft(t, short);
  let prompts = 0, requests = 0;
  T.configure({ read: async () => '0x' + '0'.repeat(64), sendTx: async () => { requests++; return postHash; } });
  try {
    await assert.rejects(T.force(wallet, local.payload, { confirmAnyway: () => true, confirmPost: () => ++prompts > 0 }), /leader/);
    assert.equal(prompts, 0);
    assert.equal(requests, 0);
  } finally { await finish(); }
});

test('first leader acceptance cannot overwrite a replacement, a different id owner or a scanned draft', async t => {
  const T = wm.__test;
  for (const short of ['dc07', 'dc08', 'dc09']) {
    const { id, local, finish } = await leaderDraft(t, short);
    if (short === 'dc07') T.pendingPut(short, { id: local.id, payload: '0x99' });
    if (short === 'dc08') T.pendingPut(short, { id, kind: 'send', payload: '0x11', forced: true, forcedTx: postHash });
    if (short === 'dc09') store.delete('tacit-v2-pending:' + short);
    const before = T.pendingRead(short);
    await assert.rejects(finish(), /saved proof changed/);
    assert.deepEqual(T.pendingRead(short), before);
  }
});

test('a failed leader rename leaves the original proof, hash and spend lock together', async t => {
  const short = 'dc0a', T = wm.__test;
  const { local, finish } = await leaderDraft(t, short);
  T.pendingPut(short, { id: local.id, forced: true, forcedTx: postHash, forcedAt: Date.now(), forcedOutcome: 'mined' });
  const before = T.pendingRead(short), storage = globalThis.localStorage;
  globalThis.localStorage = { ...storage, setItem() { throw Error('quota'); } };
  try { await finish(); } finally { globalThis.localStorage = storage; }
  assert.deepEqual(T.pendingRead(short), before);
  assert.equal(T.sendLocked({ shortAddress: () => short }), true);
});

for (const mined of ['on revert', 'on refresh', 'during confirmation']) test('a late reviewed hash still protects the proof after a reverted retry, ' + mined, async t => {
  const short = ({ 'on revert': 'dd81', 'on refresh': 'dd82', 'during confirmation': 'dd83' })[mined];
  const { T, wallet, post, payload, row, activity } = await directDraft(t, short);
  const second = '0x' + 'b8'.repeat(32);
  let firstResult = null, sends = 0;
  T.configure({ txStatus: undefined, sendTx: async () => { sends++; return postHash; } });
  await post();
  const at = row().forcedAt;
  T.configure({
    txStatus: async hash => hash === postHash ? firstResult : 'reverted',
    sendTx: async () => { sends++; if (mined === 'on revert') firstResult = 'mined'; return second; },
  });
  await T.reviewForce(wallet, row(), () => true);
  await assert.rejects(post(), /revert|refused/i);
  if (mined === 'on revert') {
    assert.equal(row().forcedTx, postHash, 'the original hold returns before the next refresh');
    assert.equal(row().forcedOutcome, 'mined');
    assert.equal(T.sendLocked(wallet), true);
  } else {
    assert.equal(row().forcedOutcome, 'reverted');
    assert.equal(activity().length, 0);
    assert.equal(T.sendLocked(wallet), false);
    if (mined === 'on refresh') firstResult = 'mined';
    else await assert.rejects(T.force(wallet, payload, { direct: true, confirmPost: () => {
      firstResult = 'mined'; return true;
    } }), /earlier post|Ethereum result/);
  }
  await T.reconcilePending(wallet);
  assert.equal(row().forcedTx, postHash);
  assert.equal(row().forcedAt, at);
  assert.equal(row().forcedOutcome, 'mined');
  assert.equal(T.sendLocked(wallet), true);
  await assert.rejects(post(), /already forced/);
  assert.equal(activity().length, 1);
  assert.equal(sends, 2);
});

test('reviewing a second uncertain post cannot unlock a mined first attempt or discard the second hash', async t => {
  const { T, wallet, post, row } = await directDraft(t, 'dd84');
  const second = '0x' + 'cc'.repeat(32);
  T.configure({ txStatus: undefined });
  await post();
  await T.reviewForce(wallet, row(), () => true);
  T.configure({ sendTx: async () => second });
  await post();
  T.configure({ txStatus: async hash => hash === postHash ? 'mined' : null });
  await assert.rejects(T.reviewForce(wallet, row(), () => true), /earlier post/);
  assert.equal(T.sendLocked(wallet), true);
  assert.equal(row().forcedTx, second);
  assert.equal(row().reviewedPosts[0].hash, postHash);
});

test('declining a retry restores the original reviewed hash without creating history', async t => {
  const { T, wallet, post, row } = await directDraft(t, 'dd85');
  T.configure({ txStatus: undefined });
  await post();
  await T.reviewForce(wallet, row(), () => true);
  const before = row();
  T.configure({ sendTx: async () => { throw Object.assign(new Error('no'), { code: 4001 }); } });
  await assert.rejects(post(), /declined/);
  assert.deepEqual(row(), before);
});

test('changing accounts while acquiring the post lock stops the publication hook', async t => {
  const T = wm.__test, short = 'de06';
  let current = short, published = 0;
  installLocks(t, (name, options, run) => {
    assert.equal(name, 'tacit-v2-pending:' + short);
    current = 'de07';
    return run({ name });
  });
  await assert.rejects(T.announce({ payload: () => new Uint8Array(640) }, {
    short, pending: { kind: 'send' }, beforePost: async () => { published++; },
  }, false, { shortAddress: () => current }), /wallet changed/i);
  assert.equal(published, 0);
  assert.deepEqual(T.pendingRead(short), []);
  assert.deepEqual(T.pendingRead(current), []);
});

test('the spend lock is checked again after acquiring the leader submission lock', async t => {
  const short = 'dd86', T = wm.__test;
  let calls = 0;
  const fetch = globalThis.__tacitV2.routeFetch;
  t.after(() => { globalThis.__tacitV2.routeFetch = fetch; });
  globalThis.__tacitV2.routeFetch = async () => { calls++; return reply(400, {}); };
  installLocks(t, (name, options, run) => {
    assert.equal(options.ifAvailable, true);
    T.pendingPut(short, { id: 'from-other-tab', kind: 'send', payload: '0x42', forced: true, status: 'unsent' });
    return run({ name });
  });
  await assert.rejects(T.announce({ payload: () => new Uint8Array(640) }, {
    short, pending: { kind: 'send', amount: '9', asset: 1 },
  }, false), /earlier spend/);
  assert.equal(calls, 0);
  assert.deepEqual(T.pendingRead(short).map(r => r.id), ['from-other-tab']);
});

test('a different wallet taking over during the direct readiness check stops the old send', async () => {
  let release, sends = 0;
  const b = {
    frozen: () => new Promise(resolve => { release = resolve; }),
    send: async () => { sends++; },
  };
  let active = b;
  const u = ui.createV2Ui({ getWallet: () => ({ v2Root: new Uint8Array(32) }), getBinding: () => active });
  u.enableForPreview?.();
  const { root, accountRoot } = fresh();
  Object.assign(u.state, { mode: 'send', amount: '1', recipient: '0x' + '22'.repeat(20) });
  u.render({ root, accountRoot });
  root.querySelector('[data-v2-direct]').click();
  active = {};
  release(false);
  await tick();
  assert.equal(sends, 0);
  assert.equal(u.state.busy, false);
});

test('a wallet change during direct confirmation clears the old proof and cancels the post', async () => {
  let decide, submitted = 0;
  const saved = { id: 'local:old', kind: 'send', amount: '100', asset: 1, status: 'unsent', direct: true, recipient: '0x' + 'cc'.repeat(20), payload: '0x1234' };
  let active = {
    pending: async () => [saved],
    force: async (payload, opts) => {
      if (await opts.confirmPost({ bytes: 70000, fee: 0n })) submitted++;
      else throw Error('Cancelled');
    },
  };
  const u = ui.createV2Ui({
    getWallet: () => ({ v2Root: new Uint8Array(32) }), getBinding: () => active,
    confirmPost: () => new Promise(resolve => { decide = resolve; }),
  });
  const { root, accountRoot } = fresh();
  u.enableForPreview?.();
  u.render({ root, accountRoot });
  await u.refresh();
  assert.ok(root.textContent.includes(saved.recipient));
  root.querySelector('[data-v2-force]').click();
  assert.equal(typeof decide, 'function');
  active = { pending: async () => [] };
  u.sync();
  decide(true);
  await tick();
  assert.equal(submitted, 0);
  assert.equal(u.state.busy, false);
  assert.ok(!root.textContent.includes(saved.recipient));
  assert.ok(!root.querySelector('[data-v2-force]'));
  assert.ok(!u.state.pending.some(r => r.id === saved.id));
});
