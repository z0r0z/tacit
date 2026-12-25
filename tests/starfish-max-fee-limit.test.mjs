// Max is what the wallet holds, with the fee taken out of it; an amount the page's fee limit would refuse is said before the press; and a Max send is
// held to what goes now, so a fee that rose since Max was pressed does not refuse it.   node --test tests/starfish-max-fee-limit.test.mjs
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

// the fee the screenshot of the report showed: 2.58 TAC, with a wallet holding 2.668232 TAC
const FEE = { asset: 2, tip: '258419909', least: '1000000', fee: '258500000', depositFee: '258500000' };
(globalThis.__tacitV2 ||= {}).routeFetch = async () => ({ ok: true, status: 200, json: async () => ({ assets: [FEE], pools: [], height: 1 }) });
const ui = await import('../dapp/starfish/wallet/starfish-v2.js');
const lib = await import('../dapp/starfish/wallet/starfish-v2-wallet.js');

// a card listens on its element, so each card here gets a fresh one
let root = document.getElementById('card');
const accountRoot = document.getElementById('acct');
const settle = () => new Promise((r) => setTimeout(r, 30));
const calls = [];
let held = 266823205n, private_ = 20_000_000_000n, sendNow = null;
const wallet = {
  balances: async () => ({ 2: String(private_) }), pending: async () => [], pendingIncoming: async () => [],
  held: async () => ({ have: String(held * 10n ** 10n), decimals: 18, symbol: 'TAC' }),
  feeLimit: (asset, amount) => lib.feeCap(asset, amount), feeMinimum: (asset, units) => lib.feeMinimum(asset, units),
  deposit: async (asset, amount, options) => { calls.push(['deposit', amount, options.landsExact]); return { receipt: { status: 'queued' } }; },
  send: async (asset, amount, to, options) => { calls.push(['send', amount, to]); return { receipt: { status: 'queued' } }; },
  sendable: async () => (sendNow == null ? null : { send: sendNow, partial: false }),
};
let signer = 0;
const open = async () => {
  const held = { v2Root: new Uint8Array(32).fill(1), address: `0x${String(++signer).padStart(40, '0')}` };
  const card = ui.createV2Ui({ getWallet: () => held, getBinding: () => ({ forRoot: () => wallet }) });
  const next = document.createElement('main');
  root.replaceWith(next); root = next;
  card.render({ root, accountRoot });
  await settle(); await settle();
  await press('[data-v2-asset="tac"]');
  await settle();
  return card;
};
const press = async (selector) => { root.querySelector(selector).dispatchEvent(new window.Event('click', { bubbles: true })); await settle(); };
const type = async (text) => { const el = root.querySelector('#v2-amount'); el.value = text; el.dispatchEvent(new window.Event('input', { bubbles: true })); await settle(); };
const go = () => root.querySelector('[data-v2-go]');

test('the fee limit: 5% of an amount, the coin floor, and the smallest amount a fee passes on', () => {
  assert.equal(lib.feeCap(2, 267_759_680n), 13_387_984n);   // the figure in the report
  assert.equal(lib.feeCap(1, 1_000n), 500_000n);
  assert.equal(lib.feeMinimum(1, 60_000n), 0n);              // under the ETH floor: any amount
  const least = lib.feeMinimum(2, 258_419_909n);
  assert.equal(least, 5_170_000_000n);
  assert.ok(lib.feeCap(2, least) >= 258_419_909n);
});

test('a balance too small for the fee says so, offers no Max and takes no press', async () => {
  held = 266823205n;
  await open();
  assert.equal(root.querySelector('[data-v2-max]'), null);
  assert.match(root.textContent, /this needs at least 51\.7 TAC/);
  assert.equal(go().textContent, 'Not enough TAC for the fee');
  assert.equal(go().disabled, true);
});

test('Max on a deposit is the whole balance with the fee taken out of it', async () => {
  held = 20_000_000_000n; calls.length = 0;
  await open();
  await press('[data-v2-max]');
  assert.equal(root.querySelector('#v2-amount').value, '200');
  assert.match(root.textContent, /taken out of it/);
  assert.equal(go().disabled, false, go().textContent);
  await press('[data-v2-go]');
  assert.deepEqual(calls, [['deposit', 20_000_000_000n, false]]);
});

test('a typed amount under the limit names the least, and one over it is deposited with the fee on top', async () => {
  held = 20_000_000_000n; calls.length = 0;
  await open();
  await type('10');
  assert.equal(go().textContent, 'Deposit at least 49.2 TAC');
  assert.equal(go().disabled, true);
  await type('100');
  assert.equal(go().disabled, false, go().textContent);
  assert.match(root.textContent, /added on top/);
  await press('[data-v2-go]');
  assert.deepEqual(calls, [['deposit', 10_000_000_000n, true]]);
});

test('a Max send is held to what goes now, when the fee rose after Max was pressed', async () => {
  calls.length = 0; private_ = 20_000_000_000n;
  await open();
  await press('[data-v2-mode="send"]');
  const to = root.querySelector('#v2-recipient');
  to.value = 'alice.wei'; to.dispatchEvent(new window.Event('input', { bubbles: true })); await settle();
  await press('[data-v2-max]');
  sendNow = 19_700_000_000n;   // the fee moved up since the card was drawn
  await press('[data-v2-go]');
  assert.deepEqual(calls, [['send', 19_700_000_000n, 'alice.wei']]);
});
