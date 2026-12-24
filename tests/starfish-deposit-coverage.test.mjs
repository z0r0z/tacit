import assert from 'node:assert/strict';
import { createV2Ui } from '../dapp/starfish/wallet/starfish-v2.js';
const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));
const feeBody = { assets: [{ asset: 1, least: '1000', tip: '17168', fee: '18000', depositFee: '17200', pool: '250000000', shares: '250000000', cap: '1000000000' }] };
const stateBody = { height: 3, pools: [{ asset: 1, pool: '250000000', cap: '1000000000' }] };
function mount(options = {}, { nodeUp = true } = {}) {
  globalThis.__tacitV2 = { enabled: true, routeFetch: (url, opts) => globalThis.fetch(url.replace('https://api.tacit.finance/v2-beta', 'http://127.0.0.1:1'), opts) };
  const net = { up: nodeUp, reads: 0 };
  globalThis.fetch = async (url) => {
    net.reads++;
    if (!net.up) return { ok: false, status: 503 };
    const path = new URL(url).pathname;
    return { ok: true, json: async () => (path === '/fee' ? feeBody : path === '/state' ? stateBody : {}) };
  };
  let handler = null;
  const root = { innerHTML: '', querySelector: () => null, addEventListener: (t, f) => { if (t === 'click') handler = f; } };
  const ui = createV2Ui(options);
  ui.render({ root });
  const press = (attr, dataset = {}) => handler({ target: { closest: (sel) => (sel === `[${attr}]` ? { dataset } : null) } });
  const goDisabled = () => /data-v2-go\s+disabled/.test(root.innerHTML);
  return { ui, root, press, net, goDisabled, html: () => root.innerHTML, end: () => { globalThis.fetch = undefined; delete globalThis.__tacitV2; } };
}

// A local list can be empty even when Ethereum still holds a deposit.
{
  const wallet = { v2Root: new Uint8Array(32).fill(1) };
  let indexOk = true, rows = [];
  const binding = {
    pending: async () => rows,
    pendingIncoming: async ({ onDepositIndex }) => { onDepositIndex(indexOk); return []; },
  };
  const m = mount({ getWallet: () => wallet, getBinding: () => binding });
  const refresh = async () => { m.ui.state.readAt = 0; await m.ui.refresh(); };
  try {
    await m.ui.refresh();
    assert.match(m.html(), /data-coverage>No pending deposits were saved in this browser/);
    indexOk = false;
    await refresh();
    assert.match(m.html(), /data-coverage>Could not check all pending deposits/);
    assert.doesNotMatch(m.html(), /No pending deposits were saved/);
    rows = [{ id: 'saved', kind: 'deposit', status: 'refused' }];
    await refresh();
    assert.match(m.html(), /data-coverage>Could not check all pending deposits/);
    indexOk = true;
    await refresh();
    assert.doesNotMatch(m.html(), /data-coverage/, 'a saved deposit and a successful read clear the notice');
  } finally { m.end(); }
}

// The notice is judged when the card is drawn: what this page has sent since the last read counts.
{
  const row = { id: 'own', kind: 'deposit', asset: 1, amount: '300000', acceptedAt: 1700000000000, uncertain: true, reclaim: {}, payload: '0x01', status: 'queued' };
  const none = /No pending deposits were saved/;
  let stored, next, reply, gate;
  const binding = {
    pending: async () => { const rows = stored.map(r => ({ ...r })); if (gate) await gate; return rows; },
    pendingIncoming: async ({ onDepositIndex }) => { onDepositIndex(true); return []; },
    deposit: async (_, amount, options) => {
      if (next) return next();
      stored = [...stored, row];
      options.onStage('wallet', row);
      await new Promise((ok, no) => { reply = { ok, no }; });
      stored = stored.map(r => ({ ...r, uncertain: false }));
      options.onStage('accepted', { ...row, uncertain: false });
      return new Promise(r => { reply.land = () => { stored = []; const receipt = { status: 'landed', id: 'own', height: 8 }; options.onStage('landed', { ...row, receipt }); r({ receipt }); }; });
    },
    freeze: async () => {}, // enables Deposit again when it ends
  };
  const open = async (rows = [], wait = null) => {
    stored = rows; next = null; gate = wait;
    const m = mount({ getWallet: () => ({ v2Root: new Uint8Array(32) }), getBinding: () => binding });
    if (!wait) await m.ui.refresh();
    m.go = async () => { m.ui.state.amount = '0.003'; m.press('data-v2-go'); await tick(); };
    return m;
  };
  const cancelled = (more = {}) => Object.assign(new Error('You cancelled.'), { said: true, ...more });

  // Sent, then landed. No read runs in between.
  let m = await open();
  assert.match(m.html(), none);
  await m.go();
  assert.doesNotMatch(m.html(), none, 'during the prompt');
  reply.ok(); await tick();
  assert.match(m.html(), /over a day so far/);
  assert.doesNotMatch(m.html(), none, 'after it is sent');
  // A repeat that is cancelled clears the card. The first deposit is still pending.
  next = async () => { throw cancelled(); };
  await m.go();
  assert.match(m.html(), /You cancelled/);
  assert.doesNotMatch(m.html(), none, 'after a cancelled repeat');
  reply.land(); await tick();
  assert.match(m.html(), none, 'after it lands');
  m.end();

  // A lost reply.
  m = await open();
  await m.go();
  reply.no(Object.assign(new Error('Your deposit may have been sent.'), { said: true, uncertain: row })); await tick();
  assert.match(m.html(), /Deposit unconfirmed/);
  assert.doesNotMatch(m.html(), none, 'after a lost reply');
  m.end();

  // Cancelled in the wallet: nothing was sent, so nothing is pending.
  m = await open();
  await m.go();
  stored = []; reply.no(cancelled({ dropped: true, droppedId: 'own' })); await tick();
  assert.match(m.html(), none, 'after a cancelled deposit');
  m.end();

  // The first read is overtaken by a cancelled deposit. Its rows are not shown, so it does not say there are none.
  const before = { ...row, id: 'before', uncertain: false };
  let answer;
  m = await open([before], new Promise(r => { answer = r; }));
  const read = m.ui.refresh();
  await m.go();
  stored = [before]; reply.no(cancelled({ dropped: true, droppedId: 'own' })); await tick();
  const drawn = []; const root = m.root; let html = root.innerHTML;
  Object.defineProperty(root, 'innerHTML', { get: () => html, set: v => { html = v; drawn.push(v); } });
  gate = null; answer(); await read; await tick();
  assert.ok(drawn.length);
  for (const v of drawn) assert.doesNotMatch(v, none, 'an out-of-date read');
  assert.match(m.html(), /over a day so far/);
  m.end();
}

// Only a signed-in Deposit card carries the notice.
{
  let wallet = { v2Root: new Uint8Array(32) };
  const binding = { pending: async () => [], pendingIncoming: async ({ onDepositIndex }) => { onDepositIndex(false); return []; } };
  const m = mount({ getWallet: () => wallet, getBinding: () => binding });
  await m.ui.refresh();
  assert.match(m.html(), /data-coverage/);
  m.ui.state.mode = 'send'; m.ui.render();
  assert.doesNotMatch(m.html(), /data-coverage/);
  m.ui.state.mode = 'deposit'; wallet = null; m.ui.render();
  assert.doesNotMatch(m.html(), /data-coverage/);
  m.end();
}

// Each way the check can end.
{
  const list = async () => [], none = /No pending deposits were saved in this browser at the last check/, failed = /Could not check all pending deposits/;
  const index = (ok, after = list) => async ({ onDepositIndex }) => { onDepositIndex(ok); return after(); };
  const down = async () => { throw new Error('down'); };
  for (const [name, pending, pendingIncoming, want] of [
    ['a saved private send is not a deposit', async () => [{ id: 's', kind: 'send', asset: 1, status: 'queued', acceptedAt: 1 }], index(true), none],
    ['the rates fail after the check', list, index(true, down), none],
    ['the scan fails before the check', list, down, failed],
    ['the saved rows fail', down, index(true), failed],
    ['no result', list, list, null],
  ]) {
    const binding = { pending, pendingIncoming };
    const m = mount({ getWallet: () => ({ v2Root: new Uint8Array(32) }), getBinding: () => binding });
    await m.ui.refresh();
    if (want) assert.match(m.html(), want, name); else assert.doesNotMatch(m.html(), /data-coverage/, name);
    m.end();
  }
}

// A read for one account says nothing about the next.
{
  let current, answer;
  const first = { pending: async () => [], pendingIncoming: ({ onDepositIndex }) => new Promise(r => { answer = () => { onDepositIndex(true); r([]); }; }) };
  current = first;
  const m = mount({ getWallet: () => ({ v2Root: new Uint8Array(32) }), getBinding: () => current });
  const read = m.ui.refresh(); await tick();
  current = { pending: async () => [], pendingIncoming: async () => [] };
  answer(); await read;
  assert.doesNotMatch(m.html(), /data-coverage/);
  m.end();
}

// The page can paint a balance before recovery finishes. An older binding's
// balance, spend limit and callbacks must not populate the newly opened wallet.
for (const early of [false, true]) {
  let current, releaseBalance, releaseRows, readCount = 0;
  const first = {
    spendBalances: () => new Promise(resolve => { releaseBalance = () => resolve({ balances: { 1: '400000' }, limits: { 1: '300000' } }); }),
    pending: ({ onStage }) => new Promise(resolve => { releaseRows = () => {
      onStage('landed', { id: 'old', kind: 'deposit', seen: true, scannedDeposit: true });
      resolve([{ id: 'old', kind: 'deposit', uncertain: true }]);
    }; }),
    pendingIncoming: async ({ onDepositIndex }) => { onDepositIndex(false); return [{ asset: 1, value: '100000' }]; },
  };
  const second = {
    spendBalances: async (quote) => {
      readCount++;
      assert.deepEqual(await quote, feeBody);
      return { balances: { 1: '220000' }, limits: { 1: '200000' } };
    },
    pending: async () => [],
    pendingIncoming: async ({ onDepositIndex }) => { onDepositIndex(true); return []; },
  };
  current = first;
  const m = mount({ getWallet: () => ({ v2Root: new Uint8Array(32) }), getBinding: () => current });
  try {
    const reading = m.ui.refresh();
    if (early) {
      releaseBalance(); await tick();
      assert.equal(m.ui.state.balances[1], '400000');
      assert.equal(m.ui.state.limits[1], '300000');
    }
    current = second;
    m.ui.render();
    assert.equal(m.ui.state.balances, null);
    assert.equal(m.ui.state.limits, undefined);
    if (!early) {
      releaseBalance(); await tick();
      assert.equal(m.ui.state.balances, null);
    }
    releaseRows(); await reading;
    assert.equal(readCount, 1);
    assert.equal(m.ui.state.balances[1], '220000');
    assert.equal(m.ui.state.limits[1], '200000');
    assert.equal(m.ui.state.depositIndex, 'ok');
    assert.deepEqual(m.ui.state.incoming, []);
    assert.deepEqual(m.ui.state.pending, []);
    assert.equal(m.ui.state.landed.has('old'), false);
    assert.doesNotMatch(m.html(), /Deposit unconfirmed/);
  } finally { m.end(); }
}

// The next wallet can change again before the first follow-up finishes.
{
  const reads = [], release = [];
  const account = id => ({
    spendBalances: async () => {
      reads.push(id);
      return { balances: { 1: id }, limits: { 1: id } };
    },
    pending: ({ onStage }) => new Promise(resolve => {
      if (id === '3') return resolve([]);
      release.push(() => {
        onStage('landed', { id, kind: 'deposit', seen: true, scannedDeposit: true });
        resolve([{ id, kind: 'deposit', uncertain: true }]);
      });
    }),
    pendingIncoming: async ({ onDepositIndex }) => {
      onDepositIndex(id === '3');
      return id === '3' ? [] : [{ asset: 1, value: id }];
    },
  });
  let current = account('1');
  const m = mount({ getWallet: () => ({ v2Root: new Uint8Array(32) }), getBinding: () => current });
  try {
    const reading = m.ui.refresh();
    for (const id of ['2', '3']) {
      await tick();
      current = account(id);
      m.ui.render();
      assert.equal(m.ui.state.balances, null);
      release.shift()();
    }
    await reading;
    assert.deepEqual(reads, ['1', '2', '3']);
    assert.equal(m.ui.state.balances[1], '3');
    assert.equal(m.ui.state.limits[1], '3');
    assert.equal(m.ui.state.depositIndex, 'ok');
    assert.equal(m.ui.state.landed.size, 0);
    assert.deepEqual(m.ui.state.incoming, []);
    assert.deepEqual(m.ui.state.pending, []);
    assert.doesNotMatch(m.html(), /Deposit unconfirmed|Final on Ethereum/);
  } finally { m.end(); }
}

// A failed start belongs to that sign-in, even if it rejects after a switch.
{
  let rejectStart, current = 1, reads = 0;
  const first = { ready: new Promise((_, reject) => { rejectStart = reject; }) };
  const second = { balances: async () => { reads++; return { 1: '22' }; } };
  const m = mount({
    getWallet: () => ({ v2Root: new Uint8Array(32).fill(current) }),
    getBinding: () => current === 1 ? first : second,
  });
  try {
    const reading = m.ui.refresh();
    current = 2;
    m.ui.render();
    rejectStart(new Error('previous wallet failed'));
    await reading;
    assert.equal(reads, 1);
    assert.equal(m.ui.state.balances[1], '22');
    assert.doesNotMatch(m.html(), /Trying again/);
  } finally { m.end(); }
}

// A signed-out public read between sign-ins must not restart the wait.
{
  const session = { v2Root: new Uint8Array(32).buffer };
  let active = session, binding = { ready: Promise.reject(new Error('start failed')) };
  const m = mount({ getWallet: () => active, getBinding: () => binding });
  try {
    await m.ui.refresh();
    assert.match(m.html(), /Trying again/);
    active = null;
    m.ui.render();
    await m.ui.refresh();
    assert.doesNotMatch(m.html(), /Trying again/);
    assert.match(m.html(), /Connect an Ethereum wallet/);
    active = session;
    binding = { balances: async () => ({ 1: '33' }) };
    await m.ui.refresh();
    assert.equal(m.ui.state.balances[1], '33');
  } finally { m.end(); }
}

// An unstable provider must not spin on ever-changing adapters. Refresh
// should still work as soon as a stable adapter becomes available.
{
  let reads = 0, stable = false;
  const wallet = { balances: async () => ({ 1: '42' }) };
  const getBinding = () => stable || reads >= 5 ? wallet : {
    balances: async () => { reads++; return { 1: '99' }; },
  };
  const m = mount({ getWallet: () => ({ v2Root: new Uint8Array(32) }), getBinding });
  try {
    await m.ui.refresh();
    assert.equal(reads, 2, 'one immediate follow-up, then back off');
    assert.match(m.html(), /Trying again/);
    assert.equal(m.ui.state.balances, null);
    stable = true;
    m.press('data-v2-refresh');
    await tick();
    assert.equal(m.ui.state.balances[1], '42');
    assert.doesNotMatch(m.html(), /Trying again/);
  } finally { m.end(); }
}

// The same open card must recover a deposit mined after its waiting period.
{
  const wallet = { v2Root: new Uint8Array(32).fill(1) };
  const row = { id: 'late', kind: 'deposit', asset: 1, amount: '300000', acceptedAt: 1,
    reclaim: {}, payload: '0x01', status: 'queued' };
  let phase = 0;
  const binding = { pending: async ({ onStage }) => {
    if (!phase) return [row];
    if (phase === 1) {
      onStage('dropped', { ...row, shelved: true, message: 'Check pending wallet transactions.' });
      return [];
    }
    return [{ ...row, status: 'refused', shelved: false, onChain: true, reclaimNow: true }];
  } };
  const m = mount({ getWallet: () => wallet, getBinding: () => binding });
  const refresh = async () => { m.ui.state.readAt = 0; await m.ui.refresh(); };
  try {
    await refresh();
    assert.equal(m.ui.state.pending[0].id, row.id);
    phase = 1; await refresh();
    assert.equal(m.ui.state.pending.length, 0);
    assert.match(m.html(), /Check pending wallet transactions/);
    phase = 2; await refresh();
    assert.equal(m.ui.state.pending[0].id, row.id);
    assert.match(m.html(), /data-v2-reclaim/);
  } finally { m.end(); }
}

// A stale refresh must not consume the notice. A newer payment can still show progress.
{
  const wallet = { v2Root: new Uint8Array(32).fill(1) };
  let reads = 0, reviewed;
  const confirm = globalThis.confirm;
  const binding = { reviewDeposit: async (id, expected) => {
    reviewed = [id, expected.shelf, expected.current()];
  }, pending: async ({ onStage }) => {
    if (++reads === 1) m.ui.state.rowsSeq++;
    if (!reviewed) assert.equal(onStage('dropped', { id: 'old', shelved: true, message: 'Check old transaction.' }, 'snapshot'), false);
    return [{ id: 'new', kind: 'deposit', status: 'queued', acceptedAt: 2 }];
  } };
  const m = mount({ getWallet: () => wallet, getBinding: () => binding });
  try {
    await m.ui.refresh();
    m.ui.state.readAt = 0; await m.ui.refresh();
    assert.ok(reads >= 2);
    assert.match(m.html(), /Check old transaction/);
    assert.match(m.html(), /Accepted. Waiting for/);
    assert.match(m.html(), /data-v2-review-shelf="old"/);
    globalThis.confirm = () => false;
    m.press('data-v2-review-shelf', { v2ReviewShelf: 'old' });
    assert.equal(reviewed, undefined);
    globalThis.confirm = () => true;
    m.press('data-v2-review-shelf', { v2ReviewShelf: 'old' });
    await tick();
    assert.deepEqual(reviewed, ['old', 'snapshot', true]);
    assert.doesNotMatch(m.html(), /Check old transaction/);
    assert.equal(m.ui.state.progress.id, 'new');
  } finally { globalThis.confirm = confirm; m.end(); }
}
