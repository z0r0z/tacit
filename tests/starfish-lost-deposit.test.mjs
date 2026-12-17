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

// Losing a wallet response must not turn a pre-announced proof into a success card.
{
  const row = { id: 'lost', kind: 'deposit', asset: 3, amount: '30000000000', acceptedAt: 1700000000000, uncertain: true, payload: '0x01', status: 'queued' };
  let rows = [], landed = false;
  const binding = {
    pending: async options => {
      if (landed) options.onStage('landed', { ...row, receipt: { status: 'landed', id: row.id, height: 7 } });
      return rows;
    },
    deposit: async (_, amount, options) => {
      options.onStage('wallet', row);
      rows = [row];
      throw Object.assign(new Error('Your deposit may have been sent.'), { said: true, uncertain: row });
    },
  };
  const open = () => mount({ getWallet: () => ({ v2Root: new Uint8Array(32) }), getBinding: () => binding });
  const m = open();
  await m.ui.refresh();
  m.ui.state.amount = '1';
  m.press('data-v2-go'); await tick(30);
  assert.match(m.html(), /Deposit unconfirmed/);
  m.end();
  const n = open();
  await n.ui.refresh();
  assert.match(n.html(), /300 DAI deposit started at/);
  assert.ok(n.html().includes(new Date(row.acceptedAt).toLocaleString()));
  assert.match(n.html(), /Check your wallet activity/);
  assert.doesNotMatch(n.html(), /Accepted, landing|Send it yourself|Nothing was sent/);
  rows = []; landed = true;
  n.ui.state.readAt = 0; await n.ui.refresh();
  assert.match(n.html(), /Final on Ethereum in block 7/);
  n.end();
  const cold = open();
  await cold.ui.refresh();
  assert.match(cold.html(), /Final on Ethereum in block 7/, 'already landed when the tab reopens');
  cold.end();
}
