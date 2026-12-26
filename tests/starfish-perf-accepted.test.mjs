// The node's own `acceptedAt` is in seconds (a Unix time); every time the page keeps is in ms. A spend that came back with the node's seconds on top of the page's own
// clock was drawn as "29936428 min so far" with the way to force it open at once. The page's own time wins, and a time that still arrives in seconds is read as seconds.
//   node --test tests/starfish-perf-accepted.test.mjs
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
const store = new Map();
globalThis.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => { store.set(k, String(v)); }, removeItem: (k) => { store.delete(k); }, key: (i) => [...store.keys()][i] ?? null, get length() { return store.size; } };
const { window } = new JSDOM('<link data-v2-css><main id="card"></main><section id="acct"></section>');
globalThis.document = window.document;
Object.defineProperty(document.querySelector('link[data-v2-css]'), 'sheet', { value: {} });   // the sheet is taken as loaded: the card is drawn at once
const reply = (status, body) => ({ ok: status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });
const NODE_SECONDS = Math.floor(Date.now() / 1000);
(globalThis.__tacitV2 ||= {}).routeFetch = async (url, init = {}) => {
  if (String(url).includes('/receipt/')) return reply(200, { id: 'ab12', status: 'queued', acceptedAt: NODE_SECONDS, expectedHeight: 360 });
  if (String(url).endsWith('/spend')) return reply(200, { id: 'ab12', status: 'queued', acceptedAt: NODE_SECONDS, expectedHeight: 360 });
  return reply(404, {});
};
const wm = await import('../dapp/starfish/wallet/starfish-v2-wallet.js');
const ui = await import('../dapp/starfish/wallet/starfish-v2.js');
wm.configureV2Wallet({ chainId: 1 });
const T = wm.__test, U = ui.__uiTest;
const tick = () => new Promise((r) => setTimeout(r, 0));
const spent = { payload: () => new Uint8Array(400).fill(0xab) };

test('a spend posted to a leader comes back with the page\'s own time in ms, whatever the node said', async () => {
  const before = Date.now();
  const r = await T.announce(spent, { short: 'cafe', pending: { kind: 'send' } }, false);
  assert.equal(r.id, 'ab12');
  assert.ok(r.acceptedAt >= before && r.acceptedAt <= Date.now(), `ms of this page (${r.acceptedAt})`);
  assert.equal(r.pending.acceptedAt, r.acceptedAt, 'the same time the kept row has');
  assert.equal(r.acceptedAt, JSON.parse(store.get('tacit-v2-pending:cafe'))[0].acceptedAt);
  assert.equal(r.receipt, null, 'nothing else about the result changed');
});

test('a time that reaches the card in seconds is read as seconds', () => {
  const ms = Date.now();
  assert.equal(U.msOf(NODE_SECONDS), NODE_SECONDS * 1000);
  assert.equal(U.msOf(ms), ms);
  assert.equal(U.msOf('1700000000'), 1_700_000_000_000);
  assert.equal(U.msOf(0), 0);
  assert.equal(U.msOf(undefined), Number(undefined));
});

test('a press whose result carries the node\'s seconds shows a wait of seconds, not of 56 years', async () => {
  // the shape the wallet gave before: the node's `acceptedAt` (seconds) spread over the result
  let forces = 0;
  const wallet = { shortAddress: () => 'cafe', balances: async () => ({}), force: async () => { forces++; return '0x' + '11'.repeat(32); }, deposit: async () => ({ id: 'ab12', status: 'queued', acceptedAt: NODE_SECONDS, receipt: { status: 'queued', id: 'ab12', expectedHeight: 360 }, payload: '0x' + 'ab'.repeat(400), pending: { kind: 'deposit' } }) };
  const u = ui.createV2Ui({ getWallet: () => ({ v2Root: new Uint8Array(32) }), getBinding: () => wallet });
  const root = document.getElementById('card'), accountRoot = document.getElementById('acct');
  u.render({ root, accountRoot });
  u.state.mode = 'deposit'; u.state.amount = '1';
  u.render({ root, accountRoot });
  root.querySelector('[data-v2-go]').click(); await tick(); await tick(); await tick();
  const p = u.state.progress;
  assert.equal(p?.stage, 'accepted');
  assert.ok(Math.abs(p.acceptedAt - Date.now()) < 60_000, `in ms, a minute of now (${p.acceptedAt})`);
  assert.equal(p.forceReady, false, 'the way to force it is not open the moment it is taken');
  const shown = root.textContent;
  assert.doesNotMatch(shown, /\d{4,} min|over a day/, shown);
  // "Send it yourself" is held back for an hour from the page's own clock: pressed at once it says so, and posts nothing
  root.querySelector('[data-v2-force]').click(); await tick(); await tick();
  assert.match(u.state.status, /still on its way\. You can post it yourself an hour after it was sent/);
  assert.equal(forces, 0, 'nothing was posted to Ethereum');
});
