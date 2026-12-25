// One card shows the newest spend; every other one still waiting is listed under it and opens into the card, so an older deposit that can be taken back
// (or a spend to post yourself) is never out of reach.   node --test tests/starfish-waiting-list.test.mjs
import test from 'node:test';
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
Object.defineProperty(document.querySelector('link[data-v2-css]'), 'sheet', { value: {} });
(globalThis.__tacitV2 ||= {}).routeFetch = async () => ({ ok: true, status: 200, json: async () => ({ assets: [], pools: [], height: 1 }) });
const ui = await import('../dapp/starfish/wallet/starfish-v2.js');

const root = document.getElementById('card'), accountRoot = document.getElementById('acct');
const settle = () => new Promise((r) => setTimeout(r, 30));
const now = Date.now();
const rows = [
  { id: 'old', kind: 'deposit', asset: 2, amount: '500000000', status: 'queued', acceptedAt: now - 5 * 86400e3, onChain: true, reclaimAt: Math.floor(now / 1000) - 10, reclaim: 'x', payload: '0x01' },
  { id: 'new', kind: 'send', asset: 1, amount: '1000000', status: 'queued', acceptedAt: now - 60e3, payload: '0x02' },
];
const reclaimed = [];
const wallet = { balances: async () => ({ 1: '5' }), pending: async () => rows, pendingIncoming: async () => [], reclaim: async (id) => { reclaimed.push(id); return { outcome: 'sent' }; } };
const card = ui.createV2Ui({ getWallet: () => ({ v2Root: new Uint8Array(32) }), getBinding: () => ({ forRoot: () => wallet }) });
const listed = () => [...root.querySelectorAll('.v2-waiting li')].map((li) => li.textContent);
const press = async (selector) => { root.querySelector(selector).dispatchEvent(new window.Event('click', { bubbles: true })); await settle(); };

test('the newest spend has the card, and the older deposit that can be taken back is listed under it', async () => {
  card.render({ root, accountRoot });
  await settle(); await settle();
  assert.ok(!root.querySelector('[data-v2-reclaim]'), 'the newest is a send');
  assert.deepEqual(listed(), ['Deposit 5 TAC · you can take it backOpen']);
});

test('Open brings the deposit up, it stays through a refresh, and Take it back goes to it', async () => {
  await press('[data-v2-open="old"]');
  assert.ok(root.querySelector('[data-v2-reclaim]'));
  assert.deepEqual(listed(), ['Send 0.01 ETH · waiting for a blockOpen']);
  card.state.readAt = 0;
  await card.refresh(); await settle();
  assert.ok(root.querySelector('[data-v2-reclaim]'), 'a refresh does not hand the card back to the newest');
  await press('[data-v2-reclaim]');
  assert.deepEqual(reclaimed, ['old']);
});

test('show() does the same for a caller outside the card', async () => {
  card.show('new'); await settle();
  assert.ok(!root.querySelector('[data-v2-reclaim]'));
  assert.deepEqual(listed(), ['Deposit 5 TAC · you can take it backOpen']);
});

test('a frozen chain is said on the card, and no deposit or spend is offered', async () => {
  const frozenWallet = { ...wallet, pending: async () => [], frozen: async () => true };
  const frozen = ui.createV2Ui({ getWallet: () => ({ v2Root: new Uint8Array(32).fill(1) }), getBinding: () => ({ forRoot: () => frozenWallet }) });
  frozen.render({ root, accountRoot });
  await settle(); await settle();
  assert.match(root.textContent, /The chain is frozen: no block will take/);
  assert.equal(root.querySelector('[data-v2-go]').disabled, true);
});
