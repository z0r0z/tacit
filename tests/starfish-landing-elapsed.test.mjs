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
  const press = (attr) => handler({ target: { closest: (sel) => (sel === `[${attr}]` ? {} : null) } });
  const goDisabled = () => /data-v2-go\s+disabled/.test(root.innerHTML);
  return { ui, root, press, net, goDisabled, html: () => root.innerHTML, end: () => { globalThis.fetch = undefined; delete globalThis.__tacitV2; } };
}

const start = Date.now(), clock = Date.now;
const row = { id: 'a', kind: 'deposit', status: 'queued', acceptedAt: start, estimateSeconds: 300 };
const wallet = { v2Root: new Uint8Array(32).fill(1) };
const binding = { pending: async () => [row], pendingIncoming: async () => [{ asset: 1, value: '300000' }], send: async (_, amount, recipient, { onStage }) => { onStage('accepted', { id: 'b' }); return new Promise(() => {}); } };
const m = mount({ getWallet: () => wallet, getBinding: () => binding });
try {
  await m.ui.refresh();
  const card = m.ui.state.progress;
  assert.match(m.html(), /Accepted · less than 1 min so far/);
  assert.doesNotMatch(m.html(), /Accepted\.|Waiting for confirmation/, 'the card says it: no second line');
  assert.doesNotMatch(m.html(), /role="progressbar"/);
  const account = { innerHTML: '' };
  m.ui.render({ accountRoot: { querySelector: () => account, addEventListener: () => {} } });
  assert.match(account.innerHTML, /Incoming, waiting to land · 0\.003 ETH/);
  for (const seconds of [299, 300, 630, 2700]) {
    Date.now = () => start + seconds * 1000;
    m.ui.render();
    assert.equal(m.html().includes('Accepted. Waiting for a block'), seconds >= 300);
    assert.equal(m.html().includes('you do not need to resend'), seconds >= 300);
    assert.ok(m.html().includes(`${Math.floor(seconds / 60)} min so far`));
    assert.doesNotMatch(m.html(), /landing in ~|aria-valuenow="94"/);
  }
  // six minutes in the wallet prompt, then sent
  Date.now = clock;
  card.acceptedAt = start - 360_000; card.sentAt = Date.now();
  m.ui.render();
  assert.match(m.html(), /Accepted · less than 1 min so far/);
  assert.doesNotMatch(m.html(), /you do not need to resend/);
  delete card.sentAt; delete card.acceptedAt;
  m.ui.render();
  assert.match(m.html(), /Accepted, waiting to land/);
  // the same for a submission made on this page
  Date.now = clock;
  Object.assign(m.ui.state, { mode: 'send', amount: '0.003', recipient: '0x' + '11'.repeat(20) });
  m.press('data-v2-go'); await tick();
  assert.equal(m.ui.state.progress.id, 'b');
  assert.match(m.html(), /Accepted · less than 1 min so far/);
  assert.doesNotMatch(m.html(), /Accepted\.|Waiting for confirmation/);
} finally { Date.now = clock; m.ui.state.progress = null; m.ui.render(); m.end(); }

// The superseded send and the next recoverable row must both stay visible.
{
  const spent = { id: 'old', kind: 'send', status: 'queued', payload: '0x01' };
  const pending = { id: 'next', kind: 'send', status: 'queued', payload: '0x02', acceptedAt: Date.now() - 7200000 };
  let first = true;
  const original = { pending: async ({ onStage }) => {
    if (first) { first = false; onStage('superseded', spent); }
    return [pending];
  } };
  let active = original;
  const page = mount({ getWallet: () => wallet, getBinding: () => active });
  try {
    await page.ui.refresh();
    assert.equal(page.ui.state.progress.id, pending.id);
    assert.match(page.html(), /Input already spent/);
    assert.match(page.html(), /Send it yourself/);
    page.ui.state.readAt = 0; await page.ui.refresh();
    assert.match(page.html(), /Input already spent/);
    active = {};
    page.ui.render();
    assert.doesNotMatch(page.html(), /Input already spent/);
  } finally { page.end(); }
}

// The same scan can confirm the active send and supersede another one in either order.
for (const reverse of [false, true]) {
  const old = { id: 'old', kind: 'send', status: 'queued', acceptedAt: 1 };
  const current = { ...old, id: 'current', acceptedAt: 2 };
  let pass = 0;
  const source = { pending: async ({ onStage }) => {
    if (++pass === 1) return [old, current];
    if (pass === 2) {
      const events = [['superseded', old], ['landed', { ...current, seen: true, scannedSend: true }]];
      for (const [stage, row] of reverse ? events.reverse() : events) onStage(stage, row);
    }
    return [];
  } };
  let active = source;
  const page = mount({ getWallet: () => wallet, getBinding: () => active });
  try {
    await page.ui.refresh();
    assert.equal(page.ui.state.progress.id, current.id);
    for (let i = 0; i < 3; i++) {
      page.ui.state.readAt = 0;
      await page.ui.refresh();
      assert.match(page.html(), /Final on Ethereum/);
      assert.equal(page.html().match(/Input already spent/g)?.length, 1);
      assert.doesNotMatch(page.html(), /Send it yourself/);
    }
    active = {};
    page.ui.render();
    assert.doesNotMatch(page.html(), /Input already spent/);
  } finally { page.end(); }
}
