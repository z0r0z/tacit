// The Starfish card (dapp/starfish/card.js) getting money back: "Find a deposit" for one no block took, and the look at earlier deposit addresses when the
// one shown is empty. Real card.js and card markup in jsdom; the wallet behind it is a stub.
//   node --test tests/starfish-card-recover.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { readFileSync } from 'node:fs';
import { JSDOM } from './_jsdom.mjs';

const DAPP = new URL('../dapp/', import.meta.url).href;
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, next) {
  if (s.startsWith('/') && s.includes('?cb=')) return { url: new URL('.' + s.split('?')[0], ${JSON.stringify(DAPP)}).href, format: 'module', shortCircuit: true };
  if (s.startsWith('/') && s.endsWith('.js')) return { url: new URL('.' + s, ${JSON.stringify(DAPP)}).href, format: 'module', shortCircuit: true };
  const r = await next(s, c);
  return r.url.startsWith(${JSON.stringify(DAPP)}) && r.url.endsWith('.js') ? { ...r, format: 'module' } : r;
}`));

const dom = new JSDOM(readFileSync(new URL('../dapp/starfish/index.html', import.meta.url), 'utf8'), { url: 'https://tacit.finance/starfish/', pretendToBeVisual: true });
const { window } = dom;
for (const k of ['document', 'location', 'history', 'localStorage', 'sessionStorage', 'Event', 'CustomEvent', 'HTMLElement', 'URL']) {
  try { Object.defineProperty(globalThis, k, { value: window[k] ?? globalThis[k], configurable: true, writable: true }); } catch { /* already there */ }
}
globalThis.window = window;
globalThis.matchMedia = () => ({ matches: true, addEventListener() {} });
globalThis.requestAnimationFrame = (f) => setTimeout(f, 0);
globalThis.IntersectionObserver = class { observe() {} disconnect() {} };
const asks = [];   // every question the card put, with the answer it was given
let answer = true;
globalThis.confirm = (text) => { asks.push(String(text)); return answer; };
globalThis.indexedDB = { open() { const r = { error: new Error('no IndexedDB in this test') }; setTimeout(() => r.onerror?.(), 0); return r; } };
globalThis.WebSocket = class { constructor() { throw new Error('no sockets in this test'); } };
Object.defineProperty(globalThis, 'navigator', { value: { userAgent: 'node', language: 'en', clipboard: { writeText: async () => {} } }, configurable: true, writable: true });

const CODE = '0x' + 'c0de'.repeat(10), PLAIN = '0x' + 'ab'.repeat(20);
const codeReads = [];
// Ethereum and the node: a quiet beta, a wallet that holds plenty of every coin, 1 wstETH = 1.2 ETH, a stablecoin at par less 0.014%
const word = (n) => '0x' + BigInt(n).toString(16).padStart(64, '0');
const feeOf = (id) => ({ asset: id, pool: '250000000000', shares: '250000000000', depositFee: '10010011', least: '1000', tip: '10000000', fee: '10000000', cap: '1000000000000000', depositRoom: '1' });
globalThis.fetch = async (url, init = {}) => {
  const u = String(url);
  const json = (v, status = 200) => ({ ok: status < 300, status, headers: new Map(), json: async () => v, text: async () => JSON.stringify(v) });
  if (u.endsWith('/fee')) return json({ assets: [1, 2, 3, 4].map(feeOf), height: 7, feeTo: '0x' + '11'.repeat(20), estimateSeconds: 300 });
  if (u.endsWith('/state')) return json({ height: 7, pending: 2, pools: [1, 2, 3, 4].map((a) => ({ asset: a, cap: '1000000000000000', pool: '250000000000', shares: '250000000000' })) });
  if (u.includes('tacit-points.onrender.com')) return json({ enabled: true, accounts: [], totals: { eth: 0 }, terms: {} });
  if (init.body) {
    let b; try { b = JSON.parse(init.body); } catch { return json({}, 404); }
    const one = (c) => {
      if (c.method === 'eth_getBalance') return word(String(c.params[0]).toLowerCase() === '0x' + '00'.repeat(19) + '01' ? 0n : (globalThis.__wei ?? 100n * 10n ** 18n));
      if (c.method === 'eth_getLogs') return [];
      if (c.method === 'eth_getBlockByNumber') return { number: '0x1', timestamp: '0x1' };
      if (c.method === 'eth_getCode') { codeReads.push(String(c.params[0]).toLowerCase()); return String(c.params[0]).toLowerCase() === CODE ? '0x6080604052' : '0x'; }
      if (c.method !== 'eth_call') return '0x1';
      const d = String(c.params[0].data);
      if (d.startsWith('0x20a67ade')) return word(BigInt('0x' + d.slice(-64)) * 12n * 10n ** 9n);                       // what that much wstETH costs, in wei
      if (d.startsWith('0x8f79306e')) return word(BigInt('0x' + d.slice(-64)) * 10n ** 12n * 99_986n / 100_000n);      // the DAI a 6-decimal coin buys
      if (d.startsWith('0x70a08231')) return word(10n ** 24n);                                                         // balanceOf
      return word(0);
    };
    const calls = Array.isArray(b) ? b : [b], out = calls.map((c) => ({ jsonrpc: '2.0', id: c.id, result: one(c) }));
    return json(Array.isArray(b) ? out : out[0]);
  }
  return json({}, 404);
};
(globalThis.__tacitV2 ||= {}).routeFetch = globalThis.fetch;

const wasmJs = await import('../dapp/starfish/wallet/tacit_wallet_v2.js');
wasmJs.initSync({ module: readFileSync(new URL('../dapp/starfish/wallet/tacit_wallet_v2_bg.wasm', import.meta.url)) });
const deps = await import('../dapp/vendor/tacit-deps.min.js');
const wm = await import('../dapp/starfish/wallet/starfish-v2-wallet.js');

const KEY = new Uint8Array(32).fill(0x42);
const ACCOUNT = '0x' + deps.bytesToHex(deps.keccak_256(deps.secp.getPublicKey(KEY, false).slice(1)).slice(12));
window.ethereum = {
  on() {}, removeListener() {},
  async request({ method, params }) {
    if (method === 'eth_requestAccounts' || method === 'eth_accounts') return [ACCOUNT];
    if (method === 'eth_chainId') return '0x1';
    if (method === 'personal_sign') {
      const m = deps.hexToBytes(params[0].slice(2)), pre = new TextEncoder().encode(`\x19Ethereum Signed Message:\n${m.length}`);
      const s = await deps.secp.signAsync(deps.keccak_256(new Uint8Array([...pre, ...m])), KEY);
      return '0x' + s.toCompactHex() + (27 + s.recovery).toString(16);
    }
    if (method === 'eth_getCode') return '0x';
    throw Object.assign(new Error(`${method} is not in this test`), { code: 4200 });
  },
};
const { CARD_CODE_NOTE, SWAP_CODE_NOTE } = await import('../dapp/starfish/wallet/code-note.js');

// ---- the wallet behind the card: it holds 2 ETH and 500 DAI; a withdrawal waits for the test; `owed` is what the contract holds, by address ----
const held = { height: 7, balances: { 1: '200000000', 2: '0', 3: '50000000000', 4: '0' }, earned: {}, rows: [], totals: {}, noteSplit: {}, noteCounts: {} };
const owed = new Map(), looked = [], collected = [];
const deposits = [], lookedDeposits = [], taken = [];
const FIRST = '0x' + '00'.repeat(19) + '01', EARLIER = '0x' + 'ea'.repeat(20);
let cur = null;
const stub = {
  view: async () => ({ ...held, balances: { ...held.balances }, rows: [], totals: {} }),
  pending: async () => [],
  dismiss: async () => {},
  intents: async () => [],
  address: () => 'tacit2:long', shortAddress: () => 'tacit2:short',
  send: (id, amount, to, options) => new Promise((done, fail) => { cur = { id, amount, to, options, done, fail }; }),
  heldDeposits: async (a) => { lookedDeposits.push(String(a).toLowerCase()); return deposits.slice(); },
  takeBackDeposit: async (r) => { taken.push(r); deposits.splice(deposits.indexOf(r), 1); return { outcome: 'mined' }; },
  newBox: async () => FIRST,
  boxAt: async (i) => (i === 3 ? EARLIER : '0x' + String(i + 1).padStart(40, '0')),
  boxHeld: async (asset, a) => ({ have: a === EARLIER ? 2n * 10n ** 18n : 0n }),
  owedTo: async (a) => { looked.push(String(a).toLowerCase()); return owed.get(String(a).toLowerCase()) || []; },
  collectOwed: async (asset, to) => { collected.push([asset, to]); const had = (owed.get(to) || []).some((r) => r.asset === asset); owed.delete(to); return { asset, to, amount: 0n, tx: had ? '0x' + 'ee'.repeat(32) : null }; },
};

const $ = (x) => document.getElementById(x);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const eventually = async (check, ms = 15000) => {
  const end = Date.now() + ms;
  for (;;) { try { return await check(); } catch (e) { if (Date.now() >= end) throw e; await sleep(30); } }
};
const click = (el) => el.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
const type = (v) => { const el = $('sfc-amt'); el.value = v; el.dispatchEvent(new window.Event('input', { bubbles: true })); };
const typeTo = (v) => { const el = $('sfc-to'); el.value = v; el.dispatchEvent(new window.Event('input', { bubbles: true })); };
const press = () => $('sfc-form').dispatchEvent(new window.Event('submit', { cancelable: true }));
const swapRows = () => [...$('sfc-swaps').children].filter((x) => !x.classList.contains('sfc-swaps-tools'));
// one press of Withdraw, up to the wallet being asked: → what it was asked
const start = async (asset, amount, to) => {
  cur = null;
  click(document.querySelector(`[data-asset="${asset}"]`));
  type(amount); typeTo(to); await sleep(20); press();
  return eventually(() => { assert.ok(cur, `the wallet was not asked: ${$('sfc-say').textContent}`); return cur; });
};
// the wallet's question for that withdrawal, answered `yes`; then the withdrawal is cancelled, so the form is free again
const question = async (d, info, yes = false) => {
  asks.length = 0; answer = yes;
  const said = await d.options.confirm(info);
  answer = true;
  d.fail(Object.assign(new Error('Cancelled. Nothing was changed.'), { code: 4001 }));
  await eventually(() => assert.equal($('sfc-go').disabled, false));
  return { said, text: asks.join('\n---\n') };
};

await import('../dapp/starfish/card.js');
await sleep(1200);   // the card's first reads
after(() => { setTimeout(() => process.exit(process.exitCode ?? 0), 50).unref?.(); });

test('"Find a deposit" reads the contract for the connected account, lists what it holds and takes back what can be taken now', async () => {
  globalThis.__tacitV2Wallet.forRoot = () => stub;
  press();
  await eventually(() => assert.equal($('sfc-go').textContent, 'Deposit', `the card says: ${$('sfc-say').textContent}`));
  click(document.querySelector('[data-tab="deposit"]'));
  const find = () => $('sfc-swaps').querySelector('[data-swap-tool="held"]');
  await eventually(() => assert.equal(find().textContent, 'Find a deposit that did not arrive'));
  click(find());
  await eventually(() => assert.match($('sfc-say').textContent, /The contract holds no deposit that returns to/));
  assert.deepEqual(lookedDeposits, [ACCOUNT]);
  const row = { asset: '0x' + '1'.padStart(64, '0'), shares: '50000000', amount: '50000000', body: '0x' + 'bb'.repeat(32), refund: ACCOUNT, madeAt: 1_800_000_000, reclaimAt: 1_800_086_400, now: true };
  deposits.push(row, { ...row, body: '0x' + 'cc'.repeat(32), now: false });
  click(find());
  await eventually(() => assert.equal(swapRows().length, 2));
  assert.match(swapRows()[0].querySelector('span').textContent, /^0\.5 ETH deposited .*, held by the contract\. It can be taken back now\.$/);
  assert.match(swapRows()[1].querySelector('span').textContent, /If none does, it can be taken back from /);
  assert.equal(swapRows()[1].querySelector('button'), null, 'one that cannot be taken yet has no button');
  answer = false; asks.length = 0;
  click(swapRows()[0].querySelector('button'));
  await sleep(100);
  assert.match(asks[0], /^Take back 0\.5 ETH\n/);
  assert.equal(taken.length, 0, 'a no sends nothing');
  answer = true;
  click(swapRows()[0].querySelector('button'));
  await eventually(() => assert.match($('sfc-say').textContent, /^Taken back: 0\.5 ETH went to /));
  assert.equal(taken.length, 1);
  assert.equal(swapRows().length, 1);
});

test('Receive: an empty deposit address offers to look at earlier ones, and shows the one that holds coins', async () => {
  click(document.querySelector('[data-asset="eth"]'));
  click(document.querySelector('[data-tab="receive"]'));
  press();
  await eventually(() => assert.equal($('sfc-box-addr').textContent, FIRST));
  await eventually(() => assert.equal($('sfc-box-find').hidden, false));
  click($('sfc-box-find'));
  await eventually(() => assert.equal($('sfc-box-addr').textContent, EARLIER));
  assert.match($('sfc-say').textContent, /earlier deposit address/);
  assert.equal($('sfc-box-has').textContent, '2 ETH arrived');
  assert.equal($('sfc-box-find').hidden, true);
  assert.deepEqual(JSON.parse(localStorage.getItem('tacit-v2-box:tacit2:short:1')), { v: 1, asset: 1, index: 3, address: EARLIER });
});

test('Max on a deposit reads the wallet balance again, so it does not offer what has since been spent', async () => {
  click(document.querySelector('[data-tab="deposit"]'));
  const max = () => document.querySelector('[data-pct="100"]');
  await sleep(200);
  click(max());
  await eventually(() => assert.ok(Number($('sfc-amt').value) > 0));
  globalThis.__wei = 2n * 10n ** 18n;
  click(max());
  await eventually(() => assert.ok(Number($('sfc-amt').value) > 0 && Number($('sfc-amt').value) < 2, $('sfc-amt').value));
});

test('a manual retry without a receipt never promises an automatic resend', async () => {
  const button = document.createElement('button');
  button.type = 'button';
  button.dataset.resend = 'local:abc';
  $('sfc-form').append(button);
  const ids = [];
  stub.resend = async id => { ids.push(id); return { status: 'restarting' }; };
  try {
    click(button);
    await eventually(() => assert.match($('sfc-say').textContent, /Resend now/), 1500);
    assert.deepEqual(ids, ['local:abc']);
    assert.doesNotMatch($('sfc-say').textContent, /automatically/);
  } finally { button.remove(); delete stub.resend; }
});

test('a saved local row offers a retry without promising or requiring one', () => {
  const src = readFileSync(new URL('../dapp/starfish/card.js', import.meta.url), 'utf8');
  const line = new Function(src.slice(src.indexOf('const rowId ='), src.indexOf('async function take(')) + '\nreturn calmLine;')();
  const html = line({ state: 'restarting', kind: 'send', id: 'local:abc' });
  assert.match(html, /No receipt yet/);
  assert.match(html, /data-resend="local:abc"/);
  assert.doesNotMatch(html, /by itself|automatically|needed/);
});
