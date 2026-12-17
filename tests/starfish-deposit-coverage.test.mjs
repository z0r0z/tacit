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
    assert.match(m.html(), /data-coverage>No pending deposits are saved in this browser/);
    indexOk = false;
    await refresh();
    assert.match(m.html(), /data-coverage>Could not check all pending deposits/);
    assert.doesNotMatch(m.html(), /No pending deposits are saved/);
    rows = [{ id: 'saved', kind: 'deposit', status: 'refused' }];
    await refresh();
    assert.match(m.html(), /data-coverage>Could not check all pending deposits/);
    indexOk = true;
    await refresh();
    assert.doesNotMatch(m.html(), /data-coverage/, 'a saved deposit and a successful read clear the notice');
  } finally { m.end(); }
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
    assert.match(m.html(), /data-coverage>No pending deposits are saved in this browser/);
    indexOk = false;
    await refresh();
    assert.match(m.html(), /data-coverage>Could not check all pending deposits/);
    assert.doesNotMatch(m.html(), /No pending deposits are saved/);
    rows = [{ id: 'saved', kind: 'deposit', status: 'refused' }];
    await refresh();
    assert.match(m.html(), /data-coverage>Could not check all pending deposits/);
    indexOk = true;
    await refresh();
    assert.doesNotMatch(m.html(), /data-coverage/, 'a saved deposit and a successful read clear the notice');
  } finally { m.end(); }
}
