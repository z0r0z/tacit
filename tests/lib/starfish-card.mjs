// The real Starfish card (dapp/starfish/card.js) and its real markup in jsdom, with Ethereum, the leader, the relay, the points service and the wallet behind it answered here: nothing leaves the process.
//   const p = await open({ query, relay, wallet }); await p.signIn(); p.tab('send'); p.type('sfc-amt', '1'); p.press();
import { register } from 'node:module';
import { readFileSync } from 'node:fs';
import { JSDOM } from '../_jsdom.mjs';

const DAPP = new URL('../../dapp/', import.meta.url).href;
// (the private route, standing: what it carries is answered by the `fetch` below)
const ROAD = 'data:text/javascript,' + encodeURIComponent(`export * from ${JSON.stringify(DAPP + 'private-route.js')};
export const walletRpcFetch = () => (u, i) => fetch(u, i);`);
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, next) {
  if (s.includes('private-route.js') && !String(c.parentURL).startsWith('data:')) return { url: ${JSON.stringify(ROAD)}, format: 'module', shortCircuit: true };
  if (s.startsWith('/') && s.includes('?cb=')) return { url: new URL('.' + s.split('?')[0], ${JSON.stringify(DAPP)}).href, format: 'module', shortCircuit: true };
  if (s.startsWith('/') && s.endsWith('.js')) return { url: new URL('.' + s, ${JSON.stringify(DAPP)}).href, format: 'module', shortCircuit: true };
  const r = await next(s, c);
  return r.url.startsWith(${JSON.stringify(DAPP)}) && r.url.endsWith('.js') ? { ...r, format: 'module' } : r;
}`));

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const word = (n) => '0x' + BigInt(n).toString(16).padStart(64, '0');
export const until = async (check, ms = 15000) => { const end = Date.now() + ms; for (;;) { const v = await check(); if (v) return v; if (Date.now() > end) return null; await sleep(25); } };

/// query: the page's own. relay(path, init): what the relay answers (null: 404). points: the points service's answer. wallet: what to change on the wallet stub.
export async function open({ query = '', points = { enabled: true, accounts: [], totals: { eth: 0 }, terms: {} }, relay = () => null, wallet = {} } = {}) {
  const dom = new JSDOM(readFileSync(new URL('../../dapp/starfish/index.html', import.meta.url), 'utf8'), { url: `https://tacit.finance/starfish/${query}`, pretendToBeVisual: true });
  const { window } = dom;
  for (const k of ['document', 'location', 'history', 'localStorage', 'sessionStorage', 'Event', 'CustomEvent', 'HTMLElement', 'URL']) {
    try { Object.defineProperty(globalThis, k, { value: window[k] ?? globalThis[k], configurable: true, writable: true }); } catch { /* already there */ }
  }
  globalThis.window = window;
  window.scrollBy = () => {}; globalThis.scrollBy = () => {};
  window.HTMLElement.prototype.scrollIntoView = () => {};
  globalThis.matchMedia = () => ({ matches: true, addEventListener() {} });
  globalThis.requestAnimationFrame = (f) => setTimeout(f, 0);
  globalThis.IntersectionObserver = class { observe() {} disconnect() {} };
  const asks = [], env = { answer: () => true };
  globalThis.confirm = (text) => { asks.push(String(text)); return env.answer(String(text)); };
  globalThis.indexedDB = { open() { const r = { error: new Error('no IndexedDB in this test') }; setTimeout(() => r.onerror?.(), 0); return r; } };
  globalThis.WebSocket = class { constructor() { throw new Error('no sockets in this test'); } };
  Object.defineProperty(globalThis, 'navigator', { value: { userAgent: 'node', language: 'en', clipboard: { writeText: async () => {} } }, configurable: true, writable: true });
  const feeOf = (id) => ({ asset: id, pool: '250000000000', shares: '250000000000', depositFee: '10011', least: '1000', tip: '10000', fee: '10011', cap: '18446744073709551615', depositRoom: '1' });
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url), json = (v, status = 200) => ({ ok: status < 300, status, headers: new Map(), json: async () => v, text: async () => JSON.stringify(v), arrayBuffer: async () => new ArrayBuffer(0) });
    if (u.includes('/starfish-move/')) { const v = await relay(u.slice(u.indexOf('/starfish-move/')), init); return v ? json(v) : json({ error: 'no' }, 404); }
    if (u.endsWith('/fee')) return json({ assets: [1, 2, 3, 4].map(feeOf), height: 7, feeTo: '0x' + '11'.repeat(20), estimateSeconds: 300 });
    if (u.endsWith('/state')) return json({ height: 7, pending: 2, pools: [1, 2, 3, 4].map((a) => ({ asset: a, cap: '18446744073709551615', pool: '250000000000', shares: '250000000000' })) });
    if (u.includes('tacit-points.onrender.com')) return json(points);
    if (!init.body) return json({}, 404);
    let b; try { b = JSON.parse(init.body); } catch { return json({}, 404); }
    const one = (c) => {
      if (env.chain) { const v = env.chain(c); if (v !== undefined) return v; }
      if (c.method === 'eth_getBalance') return word(100n * 10n ** 18n);
      if (c.method === 'eth_getLogs') return [];
      if (c.method === 'eth_getCode') return '0x';
      if (c.method === 'eth_getBlockByNumber') return { number: '0x1', timestamp: '0x1' };
      if (c.method !== 'eth_call') return '0x1';
      const d = String(c.params[0].data);
      if (d.startsWith('0x20a67ade')) return word(BigInt('0x' + d.slice(-64)) * 12n * 10n ** 9n);                        // what that much wstETH costs, in wei
      if (d.startsWith('0xcdca1753')) return word(BigInt('0x' + d.slice(10 + 64, 10 + 128)) * 3000n);                   // Uniswap's quoteExactInput
      if (d.startsWith('0xbae667bc')) return word(BigInt('0x' + d.slice(-64)));                                         // the chain's tokenOf
      if (d.startsWith('0x70a08231')) return word(10n ** 24n);                                                          // balanceOf
      return word(0);
    };
    const calls = Array.isArray(b) ? b : [b], out = calls.map((c) => ({ jsonrpc: '2.0', id: c.id, result: one(c) }));
    return json(Array.isArray(b) ? out : out[0]);
  };
  (globalThis.__tacitV2 ||= {}).routeFetch = globalThis.fetch;
  globalThis.__tacitV2.moveFetch = globalThis.fetch;
  const wasmJs = await import(DAPP + 'starfish/wallet/tacit_wallet_v2.js');
  wasmJs.initSync({ module: readFileSync(new URL('../../dapp/starfish/wallet/tacit_wallet_v2_bg.wasm', import.meta.url)) });
  const deps = await import(DAPP + 'vendor/tacit-deps.min.js');
  await import(DAPP + 'starfish/wallet/starfish-v2-wallet.js');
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
  const held = { height: 7, balances: { 1: '500000000', 2: '1000000000', 3: '500000000000', 4: '500000000' }, earned: {}, rows: [], totals: {}, noteSplit: {}, noteCounts: {} };
  const calls = [];   // what the wallet was asked to do
  const stub = {
    view: async () => ({ ...held, balances: { ...held.balances }, rows: [], totals: {} }),
    pending: async () => [], dismiss: async () => {}, intents: async () => [], address: () => 'tacit2:long', shortAddress: () => 'tacit2:short',
    deposit: (id, amount, o) => { calls.push({ what: 'deposit', id, amount: String(amount), kind: o.kind ?? null }); return new Promise(() => {}); },
    send: (id, amount, to) => { calls.push({ what: 'send', id, amount: String(amount), to }); return new Promise(() => {}); },
    ...wallet,
  };
  const $ = (x) => document.getElementById(x);
  const click = (el) => el.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }));
  const type = (id, v) => { const el = $(id); el.value = v; el.dispatchEvent(new window.Event('input', { bubbles: true })); };
  const press = () => $('sfc-form').dispatchEvent(new window.Event('submit', { cancelable: true, bubbles: true }));
  const tab = (t) => click(document.querySelector(`#sfc-tabs [data-tab="${t}"]`));
  const coin = () => document.querySelector('#sfc-coins [aria-checked="true"]').dataset.asset;
  const signIn = async () => {
    globalThis.__tacitV2Wallet.forRoot = () => stub;
    // (a move panel covers the card's own button: it has one of its own)
    const panel = [$('sfc-move'), $('sfc-tornado')].find((x) => x && !x.hidden);
    if (panel) click(await until(() => [...panel.querySelectorAll('button')].find((b) => /^(Connect wallet|Sign to open)$/.test(b.textContent)))); else press();
    if (!(await until(() => document.querySelector('#sfc-bal [data-bal="1"] b')))) throw new Error(`the card did not open: ${$('sfc-go').textContent} ${$('sfc-say').textContent}`);
  };
  /// Enter pressed in a field, as a browser takes it (HTML, "implicit submission"): a click on the form's first submit button, hidden or not, unless it is disabled.
  const enterIn = (field) => {
    if (!field.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))) return;
    const go = [...field.form.elements].find((x) => x.type === 'submit');
    if (go && !go.disabled) go.click();
  };
  const key = (el, k) => el.dispatchEvent(new window.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
  await import(DAPP + 'starfish/card.js');
  await sleep(700);
  return { window, $, click, type, press, tab, coin, signIn, enterIn, key, calls, asks, env, stub, held, ACCOUNT, said: () => $('sfc-say').textContent };
}
