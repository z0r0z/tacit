// The wallet page shows what this device last saw, marked, until the first scan is back. It is for showing only: no amount is offered or checked against it.
//   node --test tests/starfish-wallet-last-seen.test.mjs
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
const store = new Map();
globalThis.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => { store.set(k, String(v)); }, removeItem: (k) => { store.delete(k); }, key: (i) => [...store.keys()][i] ?? null, get length() { return store.size; } };
const { window } = new JSDOM('<link data-v2-css><main id="card"></main><section id="acct"></section>');
globalThis.document = window.document;
Object.defineProperty(document.querySelector('link[data-v2-css]'), 'sheet', { value: {} });
(globalThis.__tacitV2 ||= {}).routeFetch = async () => ({ ok: true, status: 200, json: async () => ({ assets: [], pools: [], height: 1 }) });
const { createV2Ui } = await import('../dapp/starfish/wallet/starfish-v2.js');

const root = document.getElementById('card'), accountRoot = document.getElementById('acct');
const settle = () => new Promise((r) => setTimeout(r, 30));
const values = () => [...accountRoot.querySelectorAll('.v2-account-value')].map((x) => (x.hasAttribute('data-last') ? '~' : '') + x.textContent);
const kicker = () => accountRoot.querySelector('.v2-kicker').textContent;
const make = (key, opts = {}) => {
  let answer; const read = new Promise((ok) => { answer = ok; }), kept = [];
  const w = { balances: () => read, pending: async () => [], pendingIncoming: async () => [] };
  const card = createV2Ui({ getWallet: () => key, getBinding: () => ({ forRoot: () => w }), onBalances: (v) => kept.push(v), ...opts });
  return { card, answer, kept };
};
const open = { v2Root: new Uint8Array(32) };

test('the last seen figures show at once, marked, and the first scan replaces them', async () => {
  const { card, answer, kept } = make(open, { lastSeen: () => ({ 1: '152340000', 2: '0', 3: 'x' }) });
  card.render({ root, accountRoot }); await settle();
  assert.deepEqual(values(), ['~1.5234', '~0', 'Scanning…', 'Scanning…']);
  assert.match(kicker(), /Last seen, updating/);
  assert.equal(card.state.balances, null, 'never taken for the balance');
  assert.deepEqual(kept, [], 'and never kept again as if it had been read');
  answer({ 1: 100000000n, 2: 0n, 3: 0n, 4: 0n }); await settle(); await settle();
  assert.deepEqual(values(), ['1', '0', '0', '0']);
  assert.equal(kicker(), 'Account');
  assert.equal(kept[0][1], 100000000n, 'the host is given what was read');
});

test('Send offers no amount from a last seen figure', async () => {
  const seen = make(open, { lastSeen: () => ({ 1: '152340000' }) }), none = make(open);
  const form = async ({ card }) => { card.state.mode = 'send'; card.render({ root, accountRoot }); await settle(); return root.innerHTML; };
  assert.equal(await form(seen), await form(none));
});

test('a wallet that is not open is shown nothing', async () => {
  const { card } = make({}, { lastSeen: () => ({ 1: '152340000' }) });
  card.render({ root, accountRoot }); await settle();
  assert.ok(!accountRoot.innerHTML.includes('1.5234'));
});

test('the page neither keeps nor shows them on the alpha, which is another chain', () => {
  const page = readFileSync(new URL('../dapp/starfish/wallet/page.js', import.meta.url), 'utf8');
  assert.match(page, /if \(V2_ALPHA \|\| !at \|\| !S\.key\?\.v2Root\) return;/);
  assert.match(page, /if \(!V2_ALPHA\) S\.last = got\.seen\?\.balances \|\| null;/);
});

test('a wallet opened while the signed-out card is still reading, or just after, is read at once', async () => {
  for (const wait of [0, 60]) {
    let key = null, asked = 0;
    const w = { balances: async () => { asked++; return { 1: 200000000n }; }, pending: async () => [], pendingIncoming: async () => [] };
    const card = createV2Ui({ getWallet: () => key, getBinding: () => ({ forRoot: () => w }) });
    card.render({ root, accountRoot }); if (wait) { await settle(); await settle(); }
    key = { v2Root: new Uint8Array(32) };
    const get = Object.getOwnPropertyDescriptor(key, 'v2Root').value;
    Object.defineProperty(key, 'v2Root', { get: () => new Uint8Array(get) });   // a fresh copy each time is still the same wallet
    card.render({ root, accountRoot }); await settle(); await settle();
    assert.equal(values()[0], '2');
    card.render({ root, accountRoot }); await settle();
    assert.equal(asked, 1, 'and read once');
  }
});
