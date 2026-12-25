// Offline wallet adapter with a stored intent. No signing, network, or real wallet.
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
const { __test: w } = await import('../dapp/starfish/wallet/starfish-v2-wallet.js');
const owner = 'synthetic', addr = '0x' + '12'.repeat(20), hash = '0x' + 'ab'.repeat(32);
const current = () => true;
function fixture(act) {
  const row = { escrow: addr, status: 'saved', intent: {
    asset: '03', amount: '1000', nonce: '5', bounty: '0', calls: [], minOuts: [], outTokens: [],
    to: addr, refund: addr, deadline: act === 'run' ? '9999999999' : '1',
  } };
  const f = { have: 1000, calls: 0, receipt: null, result: () => hash, saved: JSON.stringify([row]),
    read: () => w.intentsRead(owner)[0], submit: (r = f.read(), review = false, live = current) => w.settleIntent(owner, r, act, review, live) };
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: () => f.saved,
    setItem: (_, data) => { if (f.full) throw new Error('full'); f.saved = data; },
  } });
  w.configure({ exitAndCall: true,
    intentReads: async (to, data) => {
      const what = { '0x70a08231': 'have', '0xa7bd6f1b': 'owed', '0xabbdf9af': 'ran' }[data.slice(0, 10)];
      assert.ok(what, data);
      if (f.unread === what) return [null, null, null];
      return Array(3).fill('0x' + Number(f[what] || 0).toString(16).padStart(64, '0'));
    },
    intentReceipt: async h => { assert.equal(h, hash); return f.receipt; },
    sendTx: async ({ onWalletPhase }) => {
      onWalletPhase('prepare');
      if (f.preflight) throw new Error('cancelled');
      onWalletPhase('submit');
      f.calls++;
      assert.equal(f.read().status, 'pending');
      assert.equal(f.read().txHash, null);
      return f.result();
    },
  });
  return f;
}
for (const act of ['run', 'refund']) {
  const ready = act === 'run' ? 'ready' : 'refundable';
  test(act + ' needs a matching receipt and an empty escrow before completion', async () => {
    const f = fixture(act), original = f.read();
    assert.equal(await f.submit(), hash);
    const row = f.read();
    assert.equal(row.txHash, hash);
    assert.equal((await w.intentStatus(row)).review, true);
    await assert.rejects(f.submit(), /status changed/);
    await assert.rejects(f.submit(original), /swap changed/);
    for (const receipt of [{ status: '0x0' }, { transactionHash: hash, status: 'other' }, { transactionHash: '0x' + '00'.repeat(32), status: '0x1' }]) {
      f.receipt = receipt;
      await assert.rejects(w.intentStatus(row), /verify/);
    }
    f.receipt = { transactionHash: hash.toUpperCase(), status: '0x0' };
    assert.equal((await w.intentStatus(row)).state, ready);
    assert.equal((await w.intentStatus(row)).review, false);
    f.receipt.status = '0x1';
    assert.equal((await w.intentStatus(row)).review, true);
    f.have = 0;
    assert.equal((await w.intentStatus(row)).state, 'done');
    assert.equal(f.calls, 1);
  });
  test(act + ' restores the original row after WalletConnect rejection', async () => {
    const f = fixture(act), before = f.read();
    f.result = () => { throw Object.assign(Error('Rejected'), { code: 5000 }); };
    await assert.rejects(f.submit(), { code: 5000 });
    assert.deepEqual(f.read(), before);
  });
  test(act + ' preserves recovery after lost replies and failed storage', async () => {
    const f = fixture(act);
    f.full = true;
    await assert.rejects(f.submit(), /save/);
    f.full = false;
    await assert.rejects(f.submit(f.read(), false, () => false), /status changed/);
    assert.equal(f.calls, 0);
    f.result = () => { throw Object.assign(new Error('declined'), { code: 4001 }); };
    await assert.rejects(f.submit(), /declined/);
    assert.equal(f.read().status, 'saved');
    f.result = () => { throw new Error('lost'); };
    await assert.rejects(f.submit(), /may have sent/);
    assert.equal(f.read().status, 'pending');
    await assert.rejects(f.submit(), /status changed/);
    assert.equal(f.calls, 2);
    f.result = () => { f.full = true; return hash; };
    await assert.rejects(f.submit(f.read(), true), /save/);
    assert.equal(f.read().status, 'pending');
    assert.equal(f.read().txHash, null);
    assert.equal(f.calls, 3);
  });
  test(act + ' rechecks funded legacy rows', async () => {
    const f = fixture(act);
    const legacy = { ...f.read(), status: 'done' };
    assert.equal((await w.intentStatus(legacy)).state, ready);
    assert.equal((await w.intentStatus(legacy)).review, true);
    f.have = 0;
    assert.equal((await w.intentStatus(legacy)).state, 'done');
  });
}

const withdrawal = (over = {}) => ({ id: '0x' + '5a'.repeat(32), kind: 'send', asset: 3, amount: '1000', recipient: addr, status: 'open', payload: '0x01', ...over });
// The pending withdrawals and the saved swaps live under different keys: each keeps its own bytes here.
function withPending(f, list) {
  globalThis.localStorage.getItem = key => /pend/i.test(key) ? JSON.stringify(list) : f.saved;
}

test('what the core credited an escrow counts as funds, and an unread credit never reads as none', async () => {
  for (const act of ['run', 'refund']) {
    const f = fixture(act);
    f.have = 0; f.owed = 1000;
    assert.equal((await w.intentStatus(f.read())).state, act === 'run' ? 'ready' : 'refundable');
    f.owed = 0; f.unread = 'owed';
    await assert.rejects(w.intentStatus(f.read()), /endpoints agreed/, act + ' with nothing held');
    f.have = 1000;
    assert.equal((await w.intentStatus(f.read())).state, act === 'run' ? 'ready' : 'refundable', 'what is held already settles it');
  }
  const f = fixture('run');
  f.have = 999; f.owed = 1;
  assert.equal((await w.intentStatus(f.read())).state, 'ready');
  f.unread = 'owed';
  await assert.rejects(w.intentStatus(f.read()), /endpoints agreed/, 'part held is not called short on a failed read');
});

test('a swap the router ran elsewhere is done, and funds that land after it can only be refunded', async () => {
  const f = fixture('run');
  f.have = 0; f.ran = 1;
  assert.equal((await w.intentStatus(f.read())).state, 'done');
  f.have = 1000;
  const st = await w.intentStatus(f.read());
  assert.equal(st.state, 'refundable'); assert.equal(st.ran, true);
  await assert.rejects(f.submit(), /status changed/, 'the router would refuse a second run');
  assert.equal(f.calls, 0);
  f.unread = 'ran';
  await assert.rejects(w.intentStatus(f.read()), /endpoints agreed/, 'an unread router offers no action');
  f.unread = null;
  assert.equal(await w.settleIntent(owner, f.read(), 'refund', false, current), hash);
  assert.equal(f.calls, 1);
});

test('an empty expired swap stays listed while its withdrawal may still land, and is never rewritten on that alone', async () => {
  const f = fixture('refund');
  f.have = 0;
  withPending(f, [withdrawal()]);
  assert.equal((await w.refreshIntent(owner, f.read(), current)).state, 'waiting');
  withPending(f, [withdrawal({ recipient: '0x' + '34'.repeat(20) })]);
  assert.equal((await w.refreshIntent(owner, f.read(), current)).state, 'done', 'another escrow\'s withdrawal does not hold it');
  withPending(f, { broken: true });
  assert.equal((await w.refreshIntent(owner, f.read(), current)).state, 'history', 'an unreadable history hides nothing');
  f.ran = 1;
  assert.equal((await w.refreshIntent(owner, f.read(), current)).state, 'done', 'unless the router says it ran');
  f.ran = 0;
  withPending(f, []);
  f.saved = JSON.stringify([{ ...JSON.parse(f.saved)[0], status: 'pending', txHash: hash }]);
  assert.equal((await w.refreshIntent(owner, f.read(), current)).state, 'done');
  assert.equal(f.read().status, 'pending', 'an empty escrow is no proof the refund went through');
  f.ran = 1;
  assert.equal((await w.refreshIntent(owner, f.read(), current)).state, 'done');
  assert.equal(f.read().status, 'done', 'the router\'s own word is');
  f.have = 1000;
  assert.equal((await w.refreshIntent(owner, f.read(), current)).state, 'refundable', 'and funds that land later show again');
});

test('a finished row shows again while a withdrawal to it is still kept, until it runs or lands', async () => {
  for (const act of ['run', 'refund']) {
    const f = fixture(act), done = { ...f.read(), status: 'done' };
    f.have = 0;
    withPending(f, [withdrawal()]);
    assert.equal((await w.refreshIntent(owner, done, current)).state, 'waiting', act);
    f.unread = 'ran';
    await assert.rejects(w.refreshIntent(owner, done, current), /endpoints agreed/);
    f.unread = null; f.ran = 1;
    assert.equal((await w.refreshIntent(owner, done, current)).state, 'done');
    f.ran = 0;
    const id = withdrawal().id;
    withPending(f, [withdrawal({ receipt: { status: 'landed', id, matched: 'effects' } })]);
    assert.equal((await w.refreshIntent(owner, done, current)).state, 'waiting', 'an inexact receipt is not a landing');
    withPending(f, [withdrawal({ receipt: { status: 'landed', id } })]);
    assert.equal((await w.refreshIntent(owner, done, current)).state, 'done');
    withPending(f, { broken: true });
    assert.equal((await w.refreshIntent(owner, done, current)).state, 'done', 'its own evidence stands when the history is unreadable');
  }
});

test('the card says why a refund is offered and what an unreadable history needs', async () => {
  const { readFileSync } = await import('node:fs');
  const { runInNewContext } = await import('node:vm');
  const { JSDOM } = await import('./_jsdom.mjs');
  const { window } = new JSDOM('<div id="sfc-swaps"></div>');
  const { document } = window, box = document.querySelector('div');
  const source = readFileSync(new URL('../dapp/starfish/card.js', import.meta.url), 'utf8');
  const section = source.slice(source.indexOf('let swapsAt ='), source.indexOf('let swapTimer ='));
  let f = fixture('run');
  const api = { intents: async () => w.intentsRead(owner), intentStatus: (r, live) => w.refreshIntent(owner, r, live) };
  const S = { root: {}, swaps: [], asset: { id: 3 }, tab: 'withdraw' };
  const panel = runInNewContext(section + '\n({refresh() { swapsAt = 0; swapsFetch(); }})', {
    S, PAYS_NAME: /[.]eth$/, wallet: () => api, document, $: id => document.getElementById(id), fmt: String,
  });
  const text = async () => { panel.refresh(); await new Promise(resolve => setTimeout(resolve, 20)); return box.textContent; };
  try {
    f.ran = 1;
    assert.match(await text(), /already run, take the DAI that arrived since back/);
    assert.equal(box.querySelector('[data-swap]').dataset.act, 'refund');
    f = fixture('refund');
    assert.match(await text(), /time ran out, take the DAI back/);
    f.have = 0;
    withPending(f, { broken: true });
    assert.match(await text(), /Saved withdrawals in this browser could not be read/);
    assert.doesNotMatch(box.textContent, /private route/);
    assert.equal(box.querySelector('[data-swap]'), null);
  } finally { window.close(); }
});

test('an empty escrow alone does not say whether the swap is pending or complete', async () => {
  const f = fixture('run');
  f.have = 0;
  assert.equal((await w.intentStatus(f.read())).state, 'waiting');
  for (const row of [{ ...f.read(), status: 'pending' }, { ...f.read(), status: 'pending', txHash: hash }]) {
    for (const receipt of [null, { transactionHash: hash, status: '0x0' }]) {
      f.receipt = receipt;
      assert.equal((await w.intentStatus(row)).state, 'empty');
    }
  }
  f.have = 1000;
  assert.equal((await w.intentStatus(f.read())).state, 'ready');
  assert.equal(f.calls, 0);
});

test('preflight failure and explicit rejection preserve the previous attempt, an ambiguous error does not', async () => {
  const f = fixture('refund');
  await f.submit();
  const previous = f.saved;
  for (const preflight of [true, false]) {
    f.preflight = preflight;
    f.result = () => { throw Object.assign(new Error('cancelled'), { code: 'ACTION_REJECTED' }); };
    await assert.rejects(f.submit(f.read(), true), /cancelled/);
    assert.equal(f.saved, previous);
  }
  f.result = () => { throw Object.assign(new Error('unknown'), { code: 4902, beforeSend: true }); };
  await assert.rejects(f.submit(f.read(), true), /may have sent/);
  assert.equal(f.read().txHash, null);
});

test('a busy Web Lock refuses a second tab before sending', async () => {
  const before = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const locks = { request(name, options, cb) {
    assert.equal(name, 'swap:' + addr);
    assert.equal(options.ifAvailable, true);
    return cb(null);
  } };
  const f = fixture('run');
  try {
    Object.defineProperty(globalThis, 'navigator', { value: { locks }, configurable: true });
    await assert.rejects(f.submit(), /another tab/);
    assert.equal(f.calls, 0);
    assert.equal(f.read().status, 'saved');
  } finally {
    if (before) Object.defineProperty(globalThis, 'navigator', before);
    else delete globalThis.navigator;
  }
});

// Run the compact card's swap panel in isolation with the same DOM methods it uses in a browser.
test('funded rows precede legacy history, page reads stay bounded and retries need consent', async () => {
  const { readFileSync } = await import('node:fs');
  const { runInNewContext } = await import('node:vm');
  const { JSDOM } = await import('./_jsdom.mjs');
  const { window } = new JSDOM('<div id="sfc-swaps"></div>');
  const { document } = window, box = document.querySelector('div');
  const source = readFileSync(new URL('../dapp/starfish/card.js', import.meta.url), 'utf8');
  const section = source.slice(source.indexOf('let swapsAt ='), source.indexOf('let swapTimer ='));
  const S = { root: {}, swaps: [], tab: 'deposit' };
  const rows = Array.from({ length: 13 }, (_, i) => ({ escrow: String(i), note: 'row ' + i, status: i ? 'done' : 'saved', intent: { amount: 10n ** 10n } }));
  let reads = 0, sends = 0, consent = false, release;
  const api = {
    intents: async () => rows.slice(),
    intentStatus: async r => {
      reads++;
      if (r.escrow === '0') return { state: 'ready' };
      if (r.escrow === '7') return { state: 'refundable', review: true };
      if (r.escrow === '6') throw Error('offline');
      if (r.escrow === '5') return { state: 'empty' };
      return { state: 'done' };
    },
    settleIntent: async (row, act, reviewed) => { sends++; assert.equal(row.escrow, '7'); assert.equal(act, 'refund'); assert.equal(reviewed, true); },
  };
  const panel = runInNewContext(section + '\n({paintSwaps, runSwap, refresh() { swapsAt = 0; swapsFetch(); }})', {
    S, PAYS_NAME: /[.]eth$/, wallet: () => api, document, $: id => document.getElementById(id), fmt: String,
    confirm: () => consent, say() {}, paint() {},
  });
  const flush = () => new Promise(resolve => setImmediate(resolve));
  const button = text => Array.from(box.querySelectorAll('button')).find(b => b.textContent === text);
  try {
    panel.paintSwaps(); await flush();
    assert.equal(reads, 6);
    assert.ok(button('Finish swap'));
    assert.match(box.textContent, /may still need to finish or refund/);
    button('More swaps').click(); await flush();
    assert.equal(reads, 12);
    assert.ok(button('Review refund'));
    assert.match(box.textContent, /private route/);
    assert.match(box.textContent, /escrow empty/);
    await panel.runSwap('7', 'refund');
    assert.equal(sends, 0);
    const saved = api.intentStatus;
    api.intentStatus = () => new Promise(resolve => { release = resolve; });
    panel.refresh(); await flush();
    assert.equal(button('Previous swaps').disabled, true);
    assert.equal(button('More swaps').disabled, true);
    api.intentStatus = saved;
    release({ state: 'refundable', review: true }); await flush();
    assert.equal(button('Previous swaps').disabled, false);
    consent = true;
    await panel.runSwap('7', 'refund');
    assert.equal(sends, 1);
  } finally { window.close(); }
});

test('the card marks preparation and actual dispatch, including a lost provider reply', async () => {
  const { readFileSync } = await import('node:fs');
  const { runInNewContext } = await import('node:vm');
  const source = readFileSync(new URL('../dapp/starfish/card.js', import.meta.url), 'utf8');
  const start = source.indexOf('sendTx: async');
  const sender = source.slice(start, source.indexOf('// the wallet takes', start));
  // Also run the session guard when combined with the wallet reliability changes.
  const helpers = source.includes('function requirePromptGuard()')
    ? source.slice(source.indexOf('function requirePromptGuard()'), source.indexOf('function load()')) : '';
  const events = [];
  const p = { request: async ({ method }) => {
    events.push(method);
    if (method === 'eth_chainId') return '0x1';
    throw Error('lost');
  } };
  const sendTx = runInNewContext(helpers + '\n({' + sender + '}).sendTx', {
    S: { address: addr, root: {}, provider: p }, provider: () => p, reads: {},
    walletPrompts: { checkedPrompt(provider, args, check) { check(); return provider.request(args); } },
  });
  const f = fixture('run');
  w.configure({ sendTx: tx => sendTx({ ...tx, onWalletPhase(phase) {
    events.push(phase); tx.onWalletPhase(phase);
  } }) });
  await assert.rejects(f.submit(), /may have sent/);
  assert.deepEqual(events, ['prepare', 'eth_chainId', 'submit', 'eth_sendTransaction']);
  assert.equal(f.read().status, 'pending');
});

test('a late completion read cannot mark another attempt or a disconnected wallet done', async () => {
  const f = fixture('run');
  await f.submit();
  f.have = 0;
  f.receipt = { transactionHash: hash, status: '0x1' };
  const row = f.read();
  await w.refreshIntent(owner, row, () => false);
  assert.equal(f.read().status, 'pending');
  f.full = true;
  assert.equal((await w.refreshIntent(owner, row, current)).state, 'unsaved');
  assert.equal(f.read().status, 'pending');
  f.full = false;
  f.saved = JSON.stringify([{ ...JSON.parse(f.saved)[0], attempt: 'new' }]);
  assert.equal((await w.refreshIntent(owner, row, current)).state, 'changed');
  assert.equal(f.read().attempt, 'new');
  assert.equal(f.read().status, 'pending');
});

test('saved swaps lead pending receipts, confirming a page never skips older funded rows', async () => {
  const { readFileSync } = await import('node:fs');
  const { runInNewContext } = await import('node:vm');
  const { JSDOM } = await import('./_jsdom.mjs');
  const { window } = new JSDOM('<div id="sfc-swaps"></div>');
  const { document } = window, box = document.querySelector('div');
  const source = readFileSync(new URL('../dapp/starfish/card.js', import.meta.url), 'utf8');
  const section = source.slice(source.indexOf('let swapsAt ='), source.indexOf('let swapTimer ='));
  const S = { root: {}, swaps: [], tab: 'deposit' };
  const f = fixture('run'), [original] = JSON.parse(f.saved);
  const rows = Array.from({ length: 15 }, (_, i) => ({
    ...original, escrow: '0x' + (i + 1).toString(16).padStart(40, '0'), note: 'swap ' + i,
    ...(i >= 2 ? { status: 'pending', txHash: hash } : {}),
  }));
  f.saved = JSON.stringify(rows);
  f.receipt = { transactionHash: hash, status: '0x1' };
  let reads = 0;
  const api = {
    intents: async () => w.intentsRead(owner),
    intentStatus: async (r, live) => {
      reads++;
      f.have = ['swap 0', 'swap 2'].includes(r.note) ? 1000 : 0;
      return w.refreshIntent(owner, r, live);
    },
  };
  const panel = runInNewContext(section + '\n({paintSwaps, refresh() { swapsAt = 0; swapsFetch(); }})', {
    S, PAYS_NAME: /[.]eth$/, wallet: () => api, document, $: id => document.getElementById(id), fmt: String,
  });
  const flush = () => new Promise(resolve => setImmediate(resolve));
  const button = text => Array.from(box.querySelectorAll('button')).find(b => b.textContent === text);
  try {
    panel.paintSwaps(); await flush();
    assert.equal(reads, 6);
    assert.ok(button('Finish swap'));
    assert.match(box.textContent, /waiting for its block to land/);
    assert.doesNotMatch(box.textContent, /wallet activity/);
    button('More swaps').click(); await flush();
    assert.equal(reads, 12);
    button('More swaps').click(); await flush();
    assert.equal(reads, 15);
    assert.ok(button('Review swap'));
    const kept = JSON.parse(f.saved);
    assert.equal(kept.length, rows.length);
    assert.equal(kept.filter(r => r.status === 'done').length, 12);
    assert.deepEqual(kept[14].intent, { ...original.intent, canceller: '0x' + '00'.repeat(20) });
    button('Previous swaps').click(); await flush();
    button('Previous swaps').click(); await flush();
    assert.ok(button('Review swap'));
    assert.equal(f.calls, 0);
  } finally { window.close(); }
});

test('mixed histories keep the latest attempt visible and new withdrawals supersede old pages', async () => {
  const { readFileSync } = await import('node:fs');
  const { runInNewContext } = await import('node:vm');
  const { JSDOM } = await import('./_jsdom.mjs');
  const { window } = new JSDOM('<div id="sfc-swaps"></div><input id="sfc-amt">');
  const { document } = window, box = document.querySelector('div');
  const source = readFileSync(new URL('../dapp/starfish/card.js', import.meta.url), 'utf8');
  const section = source.slice(source.indexOf('let swapsAt ='), source.indexOf('let swapTimer ='));
  const accepted = source.indexOf('When its block lands');
  const stage = source.slice(source.lastIndexOf('const onStage =', accepted), source.indexOf('    };', accepted) + 6);
  const S = { root: {}, swaps: [], asset: { id: 3 }, tab: 'withdraw' };
  const rows = Array.from({ length: 9 }, (_, i) => ({ escrow: String(i), note: 'row ' + i, status: i === 8 ? 'pending' : 'saved', intent: { amount: 10n ** 10n } }));
  let release, stall = false;
  const api = {
    intents: async () => rows.slice(),
    intentStatus: async r => {
      if (stall) return new Promise(resolve => { release = resolve; });
      return { state: r.status === 'pending' ? 'ready' : r.escrow === '5' ? 'unsaved' : r.escrow === '4' ? 'changed' : 'waiting' };
    },
  };
  const panel = runInNewContext(section + '\n' + stage + '\n({paintSwaps, onStage, refresh() { swapsAt = 0; swapsFetch(); }})', {
    S, PAYS_NAME: /[.]eth$/, wallet: () => api, document, $: id => document.getElementById(id), fmt: String,
    t: 'withdraw', fl: null, mine: 1, flow: 1, flowDone: false, stale: () => false, swapRoot: S.root, so: {}, stableOutPick: () => ({}),
    say() {}, balances() {}, free() { panel.paintSwaps(); },
  });
  const flush = () => new Promise(resolve => setImmediate(resolve));
  const button = text => Array.from(box.querySelectorAll('button')).find(b => b.textContent === text);
  const add = (id, status = 'saved') => rows.push({ ...rows[0], escrow: id, note: id, status });
  try {
    panel.paintSwaps(); await flush();
    assert.match(box.querySelector('span').textContent, /^row 7/);
    assert.ok(button('Finish swap'));
    assert.match(box.textContent, /browser storage/);
    assert.match(box.textContent, /status changed in this browser/);
    assert.doesNotMatch(box.textContent, /private route/);
    button('More swaps').click(); await flush();
    assert.ok(button('Previous swaps'));
    const previousRoot = S.root, pageTwo = box.textContent;
    S.root = {};
    panel.onStage('accepted'); await flush();
    assert.ok(button('Previous swaps'));
    assert.equal(box.textContent, pageTwo);
    S.root = previousRoot;
    add('other tab');
    panel.refresh(); await flush();
    assert.match(box.querySelector('span').textContent, /^other tab/);
    assert.ok(!button('Previous swaps'));
    button('More swaps').click(); await flush();
    assert.ok(button('Previous swaps'));
    add('published withdrawal', 'announced');
    panel.refresh(); await flush();
    assert.match(box.querySelector('span').textContent, /^published withdrawal/);
    assert.ok(!button('Previous swaps'));
    stall = true;
    button('More swaps').click(); await flush();
    assert.equal(typeof release, 'function');
    stall = false;
    add('this tab');
    panel.onStage('accepted'); await flush();
    assert.match(box.querySelector('span').textContent, /^this tab/);
    release({ state: 'ready' }); await flush();
    assert.match(box.querySelector('span').textContent, /^this tab/);
    assert.ok(!button('Previous swaps'));
  } finally { window.close(); }
});

test('real wallet adapter only persists verified completion for a current card read', async () => {
  const { readFileSync } = await import('node:fs');
  const glue = await import('../dapp/starfish/wallet/tacit_wallet_v2.js');
  glue.initSync({ module: readFileSync(new URL('../dapp/starfish/wallet/tacit_wallet_v2_bg.wasm', import.meta.url)) });
  const { v2WalletFactory } = await import('../dapp/starfish/wallet/starfish-v2-wallet.js');
  const f = fixture('run');
  await f.submit();
  f.have = 0;
  f.receipt = { transactionHash: hash, status: '0x1' };
  const address = b => '0x' + b.repeat(20);
  w.configure({
    chainId: 1, owner: () => addr,
    contracts: { chain: address('aa'), zap: address('a1'), boxes: address('a2'), registry: address('a3'), tac: null, switchedTac: null, dai: null, wsteth: null, boxHash: null },
    read: async () => '0x' + '00'.repeat(12) + '11'.repeat(20),
  });
  const wallet = v2WalletFactory().forRoot(new Uint8Array(32).fill(7));
  const [row] = await wallet.intents();
  await wallet.intentStatus(row, () => false);
  assert.equal(f.read().status, 'pending');
  f.full = true;
  assert.equal((await wallet.intentStatus(row, current)).state, 'unsaved');
  assert.equal(f.read().status, 'pending');
  f.full = false;
  assert.equal((await wallet.intentStatus(row, current)).state, 'done');
  assert.equal(f.read().status, 'done');
  assert.deepEqual(f.read().intent, row.intent);
  // without `current` it only reads, and still knows this wallet's own withdrawals
  const late = { ...row, status: 'saved', intent: { ...row.intent, deadline: 1n } };
  withPending(f, [withdrawal()]);
  assert.equal((await wallet.intentStatus(late)).state, 'waiting');
  withPending(f, []);
  assert.equal((await wallet.intentStatus(late)).state, 'done');
  // execute and refund hand the page the hash as soon as the wallet gives one
  w.configure({ sendTx: async () => hash, depositReceipt: async () => ({ transactionHash: hash, blockHash: hash, status: '0x1' }) });
  const sent = [];
  await wallet.executeIntent(row.intent, h => sent.push(['run', h]));
  await wallet.refundIntent(row.intent, undefined, h => sent.push(['refund', h]));
  assert.deepEqual(sent, [['run', hash], ['refund', hash]]);
});

test('page one rotates stale rows fairly and keeps observed funded swaps in view', async () => {
  const { readFileSync } = await import('node:fs');
  const { runInNewContext } = await import('node:vm');
  const { JSDOM } = await import('./_jsdom.mjs');
  const { window } = new JSDOM('<div id="sfc-swaps"></div>');
  const { document } = window, box = document.querySelector('div');
  const source = readFileSync(new URL('../dapp/starfish/card.js', import.meta.url), 'utf8');
  const section = source.slice(source.indexOf('let swapsAt ='), source.indexOf('let swapTimer ='));
  const S = { root: {}, swaps: [], asset: { id: 3 }, tab: 'withdraw' };
  let rows, funded, reads, unread, delayed, release;
  const api = {
    intents: async () => rows.slice(),
    intentStatus: async r => {
      reads.push(r.escrow);
      if (r.escrow === unread) throw Error('temporarily unavailable');
      if (r.escrow === delayed) return new Promise(resolve => { release = resolve; });
      return { state: funded.has(r.escrow) ? (r.escrow === '29' || r.intent.deadline === 1n ? 'refundable' : 'ready') : r.status === 'saved' ? 'waiting' : 'empty' };
    },
  };
  const panel = runInNewContext(section + '\n({resetSwaps, hintCount: () => swapChecks.size, refresh() { swapsAt = 0; swapsFetch(); }})', {
    S, PAYS_NAME: /[.]eth$/, wallet: () => api, document, $: id => document.getElementById(id), fmt: String,
  });
  async function refresh() {
    reads = [];
    panel.refresh(); await new Promise(resolve => setImmediate(resolve));
    assert.equal(reads.length, 6);
    assert.equal(new Set(reads).size, 6);
    return [...box.querySelectorAll('button[data-swap]')].map(b => b.dataset.swap);
  }
  function history(saved, pending) {
    panel.resetSwaps();
    rows = Array.from({ length: saved + pending }, (_, i) => ({
      escrow: String(i), status: i < saved ? 'saved' : 'pending', intent: { amount: 10n ** 10n },
    }));
  }
  try {
    history(60, 0);
    rows[0].intent.deadline = 1n;
    funded = new Set(['0']);
    assert.deepEqual(await refresh(), ['0']);
    assert.equal(box.querySelector('[data-swap="0"]').dataset.act, 'refund');
    // A newer empty attempt, an older last retry, and the oldest saved withdrawal.
    for (const [pending, target, both] of [[2, '6', false], [2, '6', true], [1, '0', false]]) {
      history(6, pending);
      funded = new Set(both ? [target, '7'] : [target]);
      if (both) rows[6].attempt = 'newer';
      await refresh();
      assert.deepEqual(reads.slice(0, 2), ['5', String(5 + pending)]);
      for (let i = 0; i < 4; i++) assert.deepEqual(new Set(await refresh()), funded);
    }
    // Both newest rows must remain visible while their escrows await funding.
    for (const older of [7, 13, 30]) {
      history(older + 1, 1);
      const newest = [String(older), String(older + 1)];
      funded = new Set();
      await refresh();
      funded = new Set(newest);
      assert.deepEqual(await refresh(), newest);
      assert.deepEqual(reads.slice(0, 2), newest);
    }
    history(31, 1);
    funded = new Set(['29', '28', '27', '26', '25']);
    await refresh();
    funded.add('30');
    funded.add('31');
    assert.deepEqual((await refresh()).slice(0, 2), ['30', '31']);
    // A failed read hides the action without evicting the scheduling hint.
    unread = '29';
    assert.ok(!(await refresh()).includes(unread));
    unread = undefined;
    assert.ok((await refresh()).includes('29'));
    // Reset during the read must not populate the next session's hints.
    delayed = '30';
    reads = [];
    panel.refresh(); await new Promise(resolve => setImmediate(resolve));
    panel.resetSwaps();
    release({ state: 'refundable' }); await new Promise(resolve => setImmediate(resolve));
    assert.equal(panel.hintCount(), 0);
    delayed = undefined;
    history(16, 1);
    funded = new Set(['16', '15', '14', '13', '12']);
    const seen = new Set();
    for (let i = 0; i < 12; i++) {
      assert.deepEqual(new Set(await refresh()), funded);
      reads.forEach(x => seen.add(x));
    }
    assert.equal(seen.size, 17);
    // A previously empty escrow can still fill while the page is open.
    funded.delete('12');
    funded.add('11');
    for (let i = 0; i < 12; i++) await refresh();
    assert.deepEqual(new Set(await refresh()), funded);
  } finally { window.close(); }
});

test('Withdraw can restore an empty browser, page seven swaps and ignore a late recovery', async () => {
  const { readFileSync } = await import('node:fs');
  const { runInNewContext } = await import('node:vm');
  const { JSDOM } = await import('./_jsdom.mjs');
  const { window } = new JSDOM('<div id="sfc-swaps"></div>');
  const { document } = window, box = document.querySelector('div');
  const source = readFileSync(new URL('../dapp/starfish/card.js', import.meta.url), 'utf8');
  const section = source.slice(source.indexOf('let swapsAt ='), source.indexOf('let swapTimer ='));
  const S = { root: {}, swaps: [], asset: { id: 3 }, tab: 'withdraw' };
  const rows = [], messages = [];
  let picker, release;
  window.HTMLInputElement.prototype.click = function () { picker = this; };
  const api = {
    intents: async () => rows.slice(),
    intentStatus: async () => ({ state: 'ready' }),
    importIntents: async text => {
      assert.equal(text, 'backup');
      rows.push(...Array.from({ length: 7 }, (_, i) => ({ escrow: String(i), status: 'saved', intent: { amount: 10n ** 10n } })));
      return rows.length;
    },
    recoverIntents: () => new Promise(resolve => { release = resolve; }),
  };
  const panel = runInNewContext(section + '\n({paintSwaps, swapTool, resetSwaps})', {
    S, PAYS_NAME: /[.]eth$/, wallet: () => api, document, $: id => document.getElementById(id), fmt: String, plain: String,
    say: text => messages.push(text),
  });
  const flush = () => new Promise(resolve => setImmediate(resolve));
  try {
    panel.paintSwaps(); await flush();
    assert.equal(box.hidden, false);
    assert.deepEqual([...box.querySelectorAll('[data-swap-tool]')].map(b => b.dataset.swapTool), ['recover', 'backup', 'restore']);
    await panel.swapTool('restore');
    Object.defineProperty(picker, 'files', { value: [{ text: async () => 'backup' }] });
    await picker.onchange(); await flush();
    assert.equal(messages.at(-1), 'Restored 7 swaps.');
    assert.equal(box.querySelectorAll('[data-swap]').length, 6);
    [...box.querySelectorAll('button')].find(b => b.textContent === 'More swaps').click(); await flush();
    assert.equal(box.querySelector('[data-swap]').dataset.swap, '0');
    const pending = panel.swapTool('recover');
    S.root = null; panel.resetSwaps(); panel.paintSwaps();
    assert.equal(box.hidden, true);
    messages.length = 0;
    release(['0']); await pending;
    assert.deepEqual(messages, []);
  } finally { window.close(); }
});

test('withdrawal card passes consent and saves the local backup before a lost reply', async () => {
  const { readFileSync } = await import('node:fs');
  const { runInNewContext } = await import('node:vm');
  const source = readFileSync(new URL('../dapp/starfish/card.js', import.meta.url), 'utf8');
  const start = source.indexOf('const current = () => swapRoot === S.root');
  const code = source.slice(start, source.indexOf('if (stale()) return;', start));
  const S = { root: {} }, recorded = [];
  assert.ok(start >= 0 && code.includes('w.exitToStable('));
  const context = { S, swapRoot: S.root, stale: () => false, t: 'withdraw', so: {key:'bold'},
    kind: 'send', direct: false, onStage() {}, fl: null, sp: null,
    amount: 1n, to: 'recipient', publishIntent: () => false, saveSwapsFile: text => recorded.push(text),
    w: { async exitToStable(amount, key, to, options) {
      assert.equal(options.current(), true);
      assert.equal(await options.publishIntent({to}), false);
      options.backupIntent('backup');
      S.root = {};
      assert.equal(options.current(), false);
      assert.throws(() => options.backupIntent('late'), /Wallet changed/);
      assert.throws(() => options.publishIntent({to}), /Wallet changed/);
      throw Error('lost reply');
    } },
  };
  await assert.rejects(runInNewContext('(async()=>{'+code+'})()', context), /lost reply/);
  assert.deepEqual(recorded, ['backup']);
});
