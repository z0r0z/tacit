// The BOLD page's panel (dapp/bold/bold.js mountBold) drawn in jsdom over a fake chain, a fake leader and a fake wallet that sends nothing: what the pool holds is drawn as soon as it is read,
// without waiting for the yield's history or the reader's own balance, and a balance that arrives after another wallet took over is never drawn.
//   node tests/bold-panel.test.mjs
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { JSDOM } from 'jsdom';

const DAPP = new URL('../dapp/', import.meta.url).href;
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, next) {
  if (s.startsWith('/') && s.split('?')[0].endsWith('.js')) return { url: new URL('.' + s.split('?')[0], ${JSON.stringify(DAPP)}).href, format: 'module', shortCircuit: true };
  const r = await next(s, c);
  return r.url.startsWith(${JSON.stringify(DAPP)}) && r.url.endsWith('.js') ? { ...r, format: 'module' } : r;
}`));
const dom = new JSDOM('<!doctype html><html data-page="bold"><body><section id="bold-tide"></section></body></html>', { url: 'https://tacit.finance/bold/' });
Object.defineProperty(dom.window.document, 'hidden', { get: () => false, configurable: true });
Object.assign(globalThis, { document: dom.window.document, window: dom.window, localStorage: dom.window.localStorage, location: dom.window.location, history: dom.window.history });
Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true });

const word = (x) => BigInt(x).toString(16).padStart(64, '0');
const held = [];      // the yield's reads (a head, a past block): kept waiting until let go
let holdYield = true;
const waitTurn = () => (holdYield ? new Promise((ok) => held.push(ok)) : Promise.resolve());
const chain = {
  rpc: async (m) => { await waitTurn(); if (m === 'eth_blockNumber') return '0xf4240'; if (m === 'eth_getBlockByNumber') return { timestamp: '0x' + word(1_800_000_000) }; return '0x' + word(1) + word(1); },
  read: async (to, data) => (data.slice(2, 10) === 'b5217bb4' ? '0x' + word(135_000_000n) + word(135_000_000n) : data.slice(2, 10) === '70a08231' ? '0x' + word(7n * 10n ** 18n) : '0x' + word(4)),
};
const gate = {};
let who = null;
const wallet = {
  balances: () => { const mine = who; return new Promise((ok) => { (gate[mine] ||= []).push(() => ok({ 3: mine === 'first' ? '77700000000' : '30000000000' })); }); },
  sendable: async () => ({ send: 100_000_000n }), pending: async () => [], boxAt: null,
};
globalThis.__tacitTide = { deployment: {}, chain, nodeFetch: async () => ({ ok: true, status: 200, json: async () => ({ height: 4, deposits: 2 }) }), walletFactory: { forRoot: () => wallet } };
const B = await import('../dapp/bold/bold.js');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms)), tick = () => sleep(150);
const root = document.getElementById('bold-tide'), text = () => root.textContent.replace(/\s+/g, ' ');
const host = { pub: () => who, root: () => (who ? new Uint8Array(32).fill(who.length) : null), canResign: () => false, resign: async () => {}, signIn: () => {}, address: () => (who ? '0x' + (who === 'first' ? '5a' : '6b').repeat(20) : null), provider: () => null };
let n = 0;
const check = async (name, fn) => { await fn(); n++; console.log(`ok - ${name}`); };
const go = async (k) => { for (const f of gate[k]?.splice(0) || []) f(); await tick(); };

const m = B.mountBold(root, host);
await check('what the pool holds is drawn while the yield is still being read', async () => {
  for (let i = 0; i < 40 && !held.length; i++) await tick();
  await tick();
  assert.ok(held.length, 'the yield is waiting for its history');
  assert.match(text(), /In the pool1\.35 BOLD/); assert.match(text(), /Block 4 landed · 2 deposits waiting/);
  holdYield = false; held.splice(0).forEach((f) => f()); await tick();
  assert.doesNotMatch(text(), /could not be reached/);
});
await check('a balance that arrives after another wallet took over is never drawn', async () => {
  const seen = [], eye = new dom.window.MutationObserver(() => seen.push(text())); eye.observe(root, { childList: true, subtree: true, characterData: true });
  who = 'first'; m.look(); for (let i = 0; i < 20 && !gate.first?.length; i++) await tick();
  who = 'other'; m.look(); for (let i = 0; i < 20 && !gate.other?.length; i++) await tick();
  assert.ok(gate.first?.length && gate.other?.length, 'both looks are waiting for a balance');
  await go('first'); m.look(); await tick();
  assert.ok(![text(), ...seen].some((t) => /777/.test(t)), 'the last wallet\'s BOLD is not on the panel, not even for a moment');
  await go('other');
  assert.match(text(), /Yours, privately300 BOLD/, 'the wallet that is here sees its own');
  eye.disconnect();
});
await check('a lock takes the last figures off the panel at once', async () => {
  who = null; m.look(); assert.doesNotMatch(text(), /300 BOLD/); await tick(); assert.doesNotMatch(text(), /300 BOLD/);
});
await check('an amount handed over in the address opens Enter with it typed, after the # or (an older link) in the query, and is taken off the address; one that is no amount is not typed', async () => {
  for (const [from, amount, left] of [['#enter=12.5', '12.5', ''], ['?enter=12.5', '12.5', ''], ['?a=1#enter=7', '7', '?a=1'], ['#enter=-3', '', ''], ['#portfolio', '', '#portfolio']]) {
    history.replaceState(null, '', '/bold/' + from);
    const box = document.createElement('div'); document.body.append(box);
    B.mountBold(box, host); await tick();
    assert.equal(box.querySelector('input[aria-label="BOLD to deposit"]').value, amount, `${from}: the amount`);
    assert.equal(location.pathname + location.search + location.hash, '/bold/' + left, `${from}: what is left of the address`);
    box.remove();
  }
});
console.log(`${n} passed`);
process.exit(0);
