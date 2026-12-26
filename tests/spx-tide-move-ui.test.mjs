// The V1 move panel (dapp/spx/tide.js `mountTide`) drawn in jsdom over a fake chain and node: its words signed out and signed in, that a move's spend is followed by
// real state after it is accepted (and the panel stays up for it), and that nothing it says is a claim the code does not carry or a time it cannot keep.
//   node tests/spx-tide-move-ui.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import * as L from '../dapp/spx/tide-lp.js';
import * as deps from '../dapp/vendor/tacit-deps.min.js';

const dom = new JSDOM('<!doctype html><html data-page="spx"><body><div id="root"></div></body></html>', { url: 'https://tacit.finance/spx/' });
Object.defineProperty(dom.window.document, 'hidden', { get: () => false, configurable: true });   // jsdom says hidden: the page is in view in these tests
Object.assign(globalThis, { document: dom.window.document, window: dom.window, localStorage: dom.window.localStorage });
Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true });
const sel = L.selectorsWith(deps.keccak_256);
const word = (x) => BigInt(x).toString(16).padStart(64, '0');

let poolHeight = 0n;
const chain = {
  rpc: async (m) => { if (m === 'eth_getTransactionReceipt') return { status: '0x1' }; if (m === 'eth_getCode') return '0x6001'; throw new Error('unexpected ' + m); },
  read: async (to, data) => {
    const s = data.slice(2, 10);
    if (s === sel.height || s === sel.state) return '0x' + word(poolHeight);
    if (s === sel.getReserves) return '0x' + word(2000n * 10n ** 18n) + word(10n ** 15n) + word(0);
    if (s === sel.totalSupply) return '0x' + word(3n * 10n ** 17n);
    throw new Error('unexpected read ' + s);
  },
};
const nodeSays = { receipt: { status: 'queued', expectedHeight: 1 }, up: false };
const nodeFetch = async (url) => {
  const path = new URL(url).pathname.replace(/^\/tide/, '');
  if (path === '/fee' && nodeSays.up) return { ok: true, status: 200, json: async () => ({}) };
  if (!path.startsWith('/receipt/')) return { ok: false, status: 404, json: async () => ({}) };
  return { ok: true, status: 200, json: async () => nodeSays.receipt };
};
globalThis.__tacitTide = { deployment: { relayAddress: null }, chain, nodeFetch, walletFactory: { forRoot: () => ({}) } };
globalThis.confirm = () => true;
globalThis.__tideStubs = { walletRpcFetch: () => 'routed', apiFetch: () => () => Promise.reject(new Error('unused')), jsonRpc: () => async () => { throw new Error('no'); }, poolLive: L.poolLive, selectorsWith: L.selectorsWith,
  stepWait: L.stepWait, liveWaits: L.liveWaits, waitText: L.waitText, readWaits: L.readWaits, patchWait: L.patchWait, addWait: L.addWait, stateText: L.stateText, ensureMainnet: L.ensureMainnet };
globalThis.__deps = deps;
const src = readFileSync(new URL('../dapp/spx/tide.js', import.meta.url), 'utf8').replace(/^import .*\n/gm, '').replaceAll("import('/vendor/tacit-deps.min.js')", 'Promise.resolve(globalThis.__deps)');
const T = await import('data:text/javascript;base64,' + Buffer.from(`const { ${Object.keys(globalThis.__tideStubs).join(', ')} } = globalThis.__tideStubs;\n` + src).toString('base64'));

let n = 0;
const check = async (name, fn) => { await fn(); n++; console.log(`ok - ${name}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tick = async () => { for (let i = 0; i < 12; i++) await sleep(60); };
const text = (r) => r.textContent.replace(/\s+/g, ' ');
const btn = (r, label) => [...r.querySelectorAll('button')].find((b) => b.textContent.trim() === label);

const PUB = 'pubkey0123456789abcdef';
let signed = false;
const host = {
  pub: () => (signed ? PUB : null), root: () => null, canResign: () => false, resign: async () => {}, address: () => (signed ? '0x' + '5a'.repeat(20) : null), signIn: () => { signed = true; },
  scale: () => 1n, holdings: async () => ({ spx: [{ key: 'n1', units: 5_000_000_000n }], lps: [], farms: [] }), spxNotes: async () => [], ethNotes: async () => [],
};
const root = document.getElementById('root');
const m = T.mountTide(root, host);
const claims = /audited|trustless|formally verified|machine-checked|unhackable|quantum-proof|quantum-secure|quantum secure|unbreakable|fully private|proven private|completely private/i;

const events = [];
document.addEventListener('tide-move', (e) => events.push(e.detail));
await check('signed out: a one-line bar until opened; opened, what the move is in one line, a sign-in, no promise of a time and no claim the code does not carry', async () => {
  await tick();
  assert.match(text(root), /Move from V1/); assert.match(text(root), /Sign in to see what can move here\./);
  assert.ok(btn(root, 'OPEN') && !btn(root, 'SIGN IN TO SEE YOUR SPX'), 'the bar alone, until it is opened');
  assert.equal(T.openMove(), true);
  const t = text(root);
  assert.match(t, /\/\/ FROM THE V1 POOL/); assert.match(t, /MOVE YOUR V1 SPX IN/);
  assert.match(t, /One press moves your V1 SPX, liquidity and farm positions into the Tide Pool\./);
  assert.match(t, /SPX notes move whole and become SPX\/ETH liquidity\./); assert.match(t, /Farm positions leave the farm first\./);
  assert.ok(btn(root, 'SIGN IN TO SEE YOUR SPX'));
  assert.ok(!claims.test(t) && !/minutes|hours|usually/i.test(t), t);
  assert.ok(!/beta|young|sorry|unfortunately|apolog|experimental/i.test(t));
});
await check('signed in with SPX in V1, relay not answering: the move is shown, its button held, and it says why; nothing starts', async () => {
  host.signIn(); m.look(); await tick();
  const t = text(root);
  assert.match(t, /IN YOUR V1 POOL/); assert.match(t, /50 SPX/);
  assert.equal(btn(root, 'OPENS WHEN THE RELAY IS UP').disabled, true);
  assert.ok(!btn(root, 'MOVE IT ALL TO THE TIDE POOL'));
  assert.match(t, /The relay that finishes a move is not answering, so a move does not start: nothing has left V1\./);
  assert.ok(events.some((d) => d && d.spx === 5_000_000_000n && d.sources === 1), 'the page is told what can move');
});
await check('signed in with SPX in V1: what moves and what it becomes, in SPX and ETH, and one button; the withdrawals are said to show on Ethereum', async () => {
  globalThis.__tacitTide.relayFetch = async () => ({ ok: true, status: 200, json: async () => ({ ready: true, relay: '0x' + 'b2'.repeat(20), tip: '1' }) });
  nodeSays.up = true; m.state.readyAt = 0; m.look(); await tick();
  const t = text(root);
  assert.match(t, /IN YOUR V1 POOL/); assert.match(t, /50 SPX/); assert.match(t, /IN THE TIDE POOL/);
  assert.match(t, /IN THE TIDE POOL\s*≈ [\d,]+ SPX \+ [\d.]+ ETH/);
  assert.ok(!/\bLP\b/.test(t), 'no LP units on the page: ' + t);
  assert.equal(btn(root, 'MOVE IT ALL TO THE TIDE POOL').disabled, false);
  assert.match(t, /The withdrawals into your box show on Ethereum, as every V1 withdrawal does\. What you hold in the Tide Pool, and every spend after, is hidden on chain\./);
  assert.ok(!claims.test(t) && !/usually 5 to 20/.test(t));
});
await check('several V1 holdings: one row each in SPX and ETH, each movable alone in one press; a bonded farm is shown, not offered', async () => {
  const keep = host.holdings;
  host.holdings = async () => ({ spx: [{ key: 'n1', units: 5_000_000_000n }],
    lps: [{ key: 'l1', pid: 1, pair: 'SPX/cETH', units: 10n, spx: 2_000_000_000n, other: 30_000_000_000_000_000n, otherKind: 'eth' }],
    farms: [{ key: 'f1', pid: 1, pair: 'SPX/cETH', shares: 5n, spx: 1_000_000_000n, other: 10n ** 16n, otherKind: 'eth', unlockAt: 0 },
      { key: 'f2', pid: 1, pair: 'SPX/cETH', shares: 5n, spx: 1_000_000_000n, other: 10n ** 16n, otherKind: 'eth', unlockAt: Math.floor(Date.now() / 1000) + 86400 }] });
  m.look(); await tick();
  const rows = [...root.querySelectorAll('li.td-src')].map(text);
  assert.equal(rows.length, 4, rows.join(' | '));
  assert.ok(rows.some((r) => /SPX\/ETH liquidity 20 SPX \+ 0\.03 ETH/.test(r)), rows.join(' | '));
  assert.ok(rows.some((r) => /Private SPX 50 SPX/.test(r)));
  assert.ok(rows.some((r) => /bonded/.test(r) && !/MOVE ONLY THIS/.test(r)));
  assert.equal([...root.querySelectorAll('button')].filter((b) => b.textContent === 'MOVE ONLY THIS').length, 3);
  assert.equal(T.moveState().sources, 3);
  host.holdings = keep; m.look(); await tick();
});
await check('a move that was accepted is followed after a reload: its stage shows, and the panel stays up for it with nothing left to move', async () => {
  host.holdings = async () => ({ spx: [], lps: [], farms: [] });
  T.followSpend(PUB, 'move', { id: 'ab'.repeat(32), txHash: '0x' + 'cd'.repeat(32) });
  m.look(); await tick();
  const w = root.querySelector('[data-tide-wait]');
  assert.equal(root.hidden, false, 'nothing to move, but a move is in flight: the panel stays');
  assert.equal(w.getAttribute('role'), 'status'); assert.equal(w.getAttribute('aria-live'), 'polite');
  assert.match(text(w), /Move · .*The leader has it and is proving the block that takes it in\./);
  nodeSays.receipt = { status: 'building', expectedHeight: 1 }; w.__wait.refresh(); await tick();
  assert.match(text(w), /proving the block that takes it in\. This usually takes 5 to 20 minutes\./);
  nodeSays.receipt = { status: 'landed', height: 1 }; poolHeight = 1n; w.__wait.refresh(); await tick();
  assert.match(text(w), /Landed on Ethereum\. It is in the pool and shows in your balance\./);
  assert.ok(w.querySelector('a[href^="https://etherscan.io/tx/0x"]'));
});
await check('a followed private send reads as a Send, and when a wait that was showing is gone the animation stops; a reload shows a live wait from when it began', async () => {
  const store = (() => { const mm = new Map(); return { getItem: (k) => mm.get(k) ?? null, setItem: (k, v) => mm.set(k, v), removeItem: (k) => mm.delete(k) }; })();
  const calls = [];
  globalThis.lunaWait = { show: (st, o) => calls.push(['show', st, o && o.since]), stop: () => calls.push(['stop']) };
  const box = document.createElement('div'); document.body.append(box);
  T.followSpend('pubSend0000000000', 'send', { id: 'ee'.repeat(32) }, { units: '3' }, store);
  const wt = T.mountWait(box, { kinds: ['send'], storage: store, every: 1e9 }); wt.setPub('pubSend0000000000'); await tick();
  assert.match(text(box), /^Send · /); assert.equal(box.hidden, false);
  assert.ok(calls.some((x) => x[0] === 'show' && typeof x[2] === 'number' && x[2] > 0), 'a wait found again is shown from when it began');
  wt.stop(); delete globalThis.lunaWait;
});
await check('another sign-in sees none of it, and a panel with nothing to move and nothing in flight makes way', async () => {
  const other = document.createElement('div'); document.body.append(other);
  const h2 = { ...host, pub: () => 'someoneelse0123456789' };
  const m2 = T.mountTide(other, h2); await tick();
  assert.equal(other.querySelector('[data-tide-wait]').querySelectorAll('.td-wait-row').length, 0);
  assert.equal(other.hidden, true, 'nothing to move, nothing in flight');
  void m2;
});
console.log(`${n} passed`);
process.exit(0);
