// The real swap card (dapp/swap/card.js) in jsdom, over a stand-in chain: nothing leaves the process. One card a process, as on the page.
//   const p = await openCard({ call, balance, gasPrice }); p.card.load(new URLSearchParams('from=ETH&to=USDC')); p.type('#amt', '1'); p.$('#go').click();
import { register } from 'node:module';
import { JSDOM } from '../_jsdom.mjs';

const DAPP = new URL('../../dapp/', import.meta.url).href;
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, next) {
  if (s.startsWith('/') && !s.startsWith('//')) return { url: new URL('.' + s.split('?')[0], ${JSON.stringify(DAPP)}).href, format: 'module', shortCircuit: true };
  const r = await next(s, c);
  return r.url.startsWith(${JSON.stringify(DAPP)}) && r.url.endsWith('.js') ? { ...r, format: 'module' } : r;
}`));

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const until = async (check, ms = 15000) => { const end = Date.now() + ms; for (;;) { const v = await check(); if (v) return v; if (Date.now() > end) return null; await sleep(25); } };
export const word = (v) => BigInt(v).toString(16).padStart(64, '0');
const strip = (h) => String(h).replace(/^0x/, ''), MC3 = '0xca11bde05977b3631167028862be2a173976ca11';
// Multicall3's aggregate3: its calls, and its answer (null: that call failed)
function calls3(data) {
  const h = strip(data).slice(8), at = (i) => Number(BigInt('0x' + h.slice(i * 64, (i + 1) * 64))), out = [];
  for (let i = 0; i < at(1); i++) { const e = 2 + at(2 + i) / 32, d = e + at(e + 2) / 32, len = at(d); out.push({ to: '0x' + h.slice(e * 64 + 24, (e + 1) * 64), data: '0x' + h.slice((d + 1) * 64, (d + 1) * 64 + len * 2) }); }
  return out;
}
function answer3(rs) {
  let head = '', tail = '', off = rs.length * 32;
  for (const r of rs) { const d = r == null ? '' : strip(r), body = word(r == null ? 0 : 1) + word(64) + word(d.length / 2) + d.padEnd(Math.ceil(d.length / 64) * 64, '0'); head += word(off); tail += body; off += body.length / 2; }
  return '0x' + word(32) + word(rs.length) + head + tail;
}
const ETH_USD = '0x5f4ec3df9cbd43714fe2740f5e3616155c5b8419', BTC_USD = '0xf4030086522a5beea4988f8ca5b36dbc97bee88c';   // Chainlink's feeds

/// call(to, data, node): what a contract answers, or null for a revert. balance(address, node): its ETH, in wei. http(url): an answer of another service. before(): run once the page's storage is there.
export async function openCard({ url = 'https://tacit.finance/swap', call = () => null, balance = () => 10n * 10n ** 18n, gasPrice = 10n ** 9n, http = () => undefined, account = '0x' + '11'.repeat(20), wallet = {}, host = {}, before = null } = {}) {
  const dom = new JSDOM('<!doctype html><html><head></head><body><main><div id="card"></div></main></body></html>', { url, pretendToBeVisual: true }), w = dom.window;
  for (const k of ['window', 'document', 'localStorage', 'sessionStorage', 'location', 'history', 'HTMLElement', 'Element', 'Node', 'Event', 'KeyboardEvent', 'MouseEvent', 'CustomEvent', 'MutationObserver', 'getComputedStyle', 'DOMParser', 'customElements', 'HTMLDialogElement', 'HTMLInputElement', 'StorageEvent', 'requestAnimationFrame', 'cancelAnimationFrame']) {
    const v = k === 'window' ? w : w[k];
    Object.defineProperty(globalThis, k, { value: /^(getComputedStyle|requestAnimationFrame|cancelAnimationFrame)$/.test(k) ? v.bind(w) : v, writable: true, configurable: true });
  }
  Object.defineProperty(globalThis, 'navigator', { value: w.navigator, configurable: true, writable: true });
  for (const k of ['addEventListener', 'removeEventListener', 'dispatchEvent']) globalThis[k] = w[k].bind(w);
  globalThis.matchMedia = w.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  globalThis.IntersectionObserver = w.IntersectionObserver = globalThis.ResizeObserver = w.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
  globalThis.WebSocket = class { constructor() { throw new Error('no sockets in this test'); } };
  w.HTMLElement.prototype.scrollIntoView = () => {};
  const asked = [], sent = [];   // every request made, and every transaction the wallet was asked for
  const one = (to, data, node) => {
    const t = to.toLowerCase(), now = Math.floor(Date.now() / 1000), sel = data.slice(0, 10);
    if (t === MC3 && sel === '0x0f28c97d') return '0x' + word(now);
    if (t === MC3 && sel === '0x4d2301cc') return '0x' + word(balance('0x' + data.slice(34, 74), node));
    if (sel === '0xfeaf968c' && (t === ETH_USD || t === BTC_USD)) return '0x' + word(1) + word((t === ETH_USD ? 3000n : 90000n) * 10n ** 8n) + word(now - 60) + word(now - 60) + word(1);
    return call(t, data, node);
  };
  globalThis.fetch = w.fetch = async (to, init = {}) => {
    let body = null; try { body = init.body ? JSON.parse(init.body) : null; } catch { /* not JSON */ }
    asked.push({ url: String(to), body });
    const json = (j, status = 200) => ({ ok: status < 400, status, headers: { get: () => null }, json: async () => j, text: async () => JSON.stringify(j) });
    if (!body?.method) { const m = http(String(to), body); return m === undefined ? json({}, 404) : json(m); }
    const ok = (result) => json({ jsonrpc: '2.0', id: body.id, result }), no = () => json({ jsonrpc: '2.0', id: body.id, error: { code: 3, message: 'execution reverted' } });
    switch (body.method) {
      case 'eth_chainId': return ok('0x1');
      case 'eth_gasPrice': return ok('0x' + gasPrice.toString(16));
      case 'eth_blockNumber': return ok('0x1800000');
      case 'eth_getBalance': return ok('0x' + BigInt(balance(body.params[0], String(to))).toString(16));
      case 'eth_getBlockByNumber': return ok({ number: '0x1800000', timestamp: '0x' + Math.floor(Date.now() / 1000).toString(16), baseFeePerGas: '0x' + gasPrice.toString(16) });
      case 'eth_call': {
        const { to: at, data } = body.params[0];
        if (at.toLowerCase() === MC3 && data.startsWith('0x82ad56cb')) { const rs = []; for (const c of calls3(data)) rs.push(await one(c.to, c.data, String(to))); return ok(answer3(rs)); }
        const r = await one(at, data, String(to));
        return r == null ? no() : ok(r);
      }
      default: return no();
    }
  };
  before?.();
  const { mountSwapCard } = await import(DAPP + 'swap/card.js');
  const $ = (s) => w.document.querySelector(s);
  const card = mountSwapCard($('#card'), { W: { account, prov: null }, moves: { key: () => null, chain: 1 }, copy: async () => true, connect: async () => {}, getUx: async () => { throw new Error('no pool here'); }, recent: false,
    wallet: { available: () => [], ensureMainnet: async () => {}, sendTx: async (tx) => { sent.push(tx); return '0x' + 'ab'.repeat(32); }, receipt: async () => ({ status: '0x1', logs: [] }), ...wallet }, ...host });
  const type = (s, v) => { const el = $(s); el.value = v; el.dispatchEvent(new w.Event('input', { bubbles: true })); };
  return { w, $, card, type, asked, sent, go: () => $('#go'), said: () => $('.act .q')?.textContent || '', bar: () => w.location.pathname + w.location.search };
}
