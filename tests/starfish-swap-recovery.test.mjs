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
    intentReads: async () => Array(3).fill('0x' + f.have.toString(16).padStart(64, '0')),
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

test('an empty escrow alone does not say whether the swap is pending or complete', async () => {
  const f = fixture('run');
  f.have = 0;
  for (const row of [f.read(), { ...f.read(), status: 'pending' }, { ...f.read(), status: 'pending', txHash: hash }]) {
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
    S, wallet: () => api, document, $: id => document.getElementById(id), fmt: String,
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
