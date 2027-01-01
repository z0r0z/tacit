// The Starfish card (dapp/starfish/card.js) on a withdrawal to an Ethereum address that runs code. ETH is paid as its block lands with a little gas, so
// code that does not take it leaves the amount held by the Starfish contract for that address: the question before the withdrawal says so, and the
// Withdraw tab then lists what is held, for the connected account and (a while after) the addresses this visit withdrew to, with a button that sends it on
// (`withdraw(asset, address)`). An address that is typed is asked about only by a press, on its own: asked with the account's it would be tied to it.
// A withdrawal as another coin says its own note. Nothing is added for an address without code, or for a token.
// Real card.js and card markup in jsdom, opened through the real connect with a test key; the wallet behind it is a stub.
//   node --test tests/starfish-card-held-payout.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { readFileSync } from 'node:fs';
import { JSDOM } from './_jsdom.mjs';

const DAPP = new URL('../dapp/', import.meta.url).href;
// The private route, standing: what it carries is answered by the `fetch` below. With `__roadDown` the page's own module decides, and no forwarder answers here.
const ROAD = 'data:text/javascript,' + encodeURIComponent(`import { walletRpcFetch as real } from ${JSON.stringify(DAPP + 'private-route.js')};
export * from ${JSON.stringify(DAPP + 'private-route.js')};
export const walletRpcFetch = (chain, opts) => { const road = real(chain, opts); return (u, i) => (globalThis.__roadDown ? road(u, i) : fetch(u, i)); };`);
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, next) {
  if (s.includes('private-route.js') && !String(c.parentURL).startsWith('data:')) return { url: ${JSON.stringify(ROAD)}, format: 'module', shortCircuit: true };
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
      if (c.method === 'eth_getBalance') return word(100n * 10n ** 18n);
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
let cur = null;
const stub = {
  view: async () => ({ ...held, balances: { ...held.balances }, rows: [], totals: {} }),
  pending: async () => [],
  dismiss: async () => {},
  intents: async () => [],
  address: () => 'tacit2:long', shortAddress: () => 'tacit2:short',
  send: (id, amount, to, options) => new Promise((done, fail) => { cur = { id, amount, to, options, done, fail }; }),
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
const findTool = () => document.querySelector('[data-swap-tool="owed"]');
// the card's clock, moved forward: what it waits a minute for does not hold the test
const realNow = Date.now.bind(Date);
let ahead = 0;
Date.now = () => realNow() + ahead;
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

test('open on Withdraw: nothing is held, so the list shows no row', async () => {
  globalThis.__tacitV2Wallet.forRoot = () => stub;
  press();
  await eventually(() => assert.equal($('sfc-go').textContent, 'Deposit', `the card says: ${$('sfc-say').textContent}`));
  click(document.querySelector('[data-tab="withdraw"]'));
  await eventually(() => assert.ok(looked.includes(ACCOUNT), 'the connected account was looked up'));
  assert.equal(swapRows().length, 0);
});

test('ETH to an address with no code, and DAI to one with code: the question is as it was, and nothing is watched', async () => {
  let d = await start('eth', '0.5', PLAIN);
  assert.equal(d.options.ethereum, true);
  let q = await question(d, { kind: 'send', exit: true, asset: 'ETH', amount: '50000000', fee: '10000', exitProceeds: '49950000', recipient: PLAIN });
  assert.equal(q.said, false, 'the answer is the reader\'s');
  assert.match(q.text, /^Withdraw 0\.5 ETH to Ethereum\n/);
  assert.match(q.text, new RegExp(`To: ${PLAIN}`));
  assert.doesNotMatch(q.text, /runs code/);
  assert.ok(codeReads.includes(PLAIN), 'its code was read');
  codeReads.length = 0;
  d = await start('dai', '100', CODE);
  q = await question(d, { kind: 'send', exit: true, asset: 'DAI', amount: '10000000000', fee: '100000000', exitProceeds: '9990000000', recipient: CODE });
  assert.doesNotMatch(q.text, /runs code/, 'a token is not pushed with a gas limit: no note');
  assert.equal(codeReads.length, 0, 'and its code is not read');
  looked.length = 0;
  click(document.querySelector('[data-tab="deposit"]')); click(document.querySelector('[data-tab="withdraw"]'));
  await sleep(600);
  assert.ok(!looked.includes(CODE), 'an address that was not withdrawn to with the note is not looked up');
});

test('a recipient is not asked about while it is typed, flipped or left in place: no read names it', async () => {
  looked.length = 0; codeReads.length = 0; ahead += 3_600_000;
  typeTo(PLAIN);
  await sleep(700);
  click(document.querySelector('[data-tab="send"]')); click(document.querySelector('[data-tab="withdraw"]'));
  typeTo(PLAIN);
  await sleep(700);
  assert.ok(!looked.includes(PLAIN), `looked up: ${looked}`);
  assert.equal(codeReads.length, 0);
  assert.deepEqual([...new Set(looked)], [ACCOUNT], 'only the connected account is asked about by itself');
  typeTo('');
});

test('ETH to an address that runs code: the question says the contract may hold it, and where this page sends it on', async () => {
  const d = await start('eth', '0.5', CODE);
  const q = await question(d, { kind: 'send', exit: true, asset: 'ETH', amount: '50000000', fee: '10000', exitProceeds: '49950000', recipient: CODE, note: 'Lands with the next block.' });
  assert.match(q.text, /^Withdraw 0\.5 ETH to Ethereum\n/);
  assert.ok(q.text.includes(`Lands with the next block. ${CARD_CODE_NOTE}`), q.text);
  assert.match(CARD_CODE_NOTE, /the Starfish contract holds the amount for it: with that address typed as the recipient, “Find a withdrawal that did not arrive” on the Withdraw tab finds it and sends it on\./);
  assert.equal(findTool().textContent, 'Find a withdrawal that did not arrive', 'the button the question names is on the tab');
  assert.match(q.text, /\n\nContinue\?$/);
  assert.equal(q.said, false);
});

test('with the private route down, the code of who is paid is not read in the open: the question is put without the note', async () => {
  const OTHER = '0x' + '5a'.repeat(20);
  codeReads.length = 0; globalThis.__roadDown = true;
  try {
    const d = await start('eth', '0.5', OTHER);
    const q = await question(d, { kind: 'send', exit: true, asset: 'ETH', amount: '50000000', fee: '10000', exitProceeds: '49950000', recipient: OTHER });
    assert.match(q.text, new RegExp(`To: ${OTHER}`));
    assert.deepEqual(codeReads, [], 'no node is asked who is about to be paid');
  } finally { globalThis.__roadDown = false; }
});

test('a withdrawal as another coin to an address that runs code says what a swap pays reaches it whatever its code does', async () => {
  const d = await start('eth', '0.5', CODE);
  const info = { kind: 'exit-and-call', asset: 'DAI', amount: '10000000000', exitProceeds: '9990000000', to: CODE, refund: CODE, swap: { key: 'usdc', floor: '99000000', quoted: '99500000' } };
  let q = await question(d, info, true);
  assert.equal(q.said, true);
  assert.ok(q.text.includes(SWAP_CODE_NOTE), q.text);
  assert.match(q.text, /press Finish swap to run it from your wallet\.\n\nThis address runs code/);
  const e = await start('eth', '0.5', PLAIN);
  q = await question(e, { ...info, to: PLAIN, refund: PLAIN });
  assert.doesNotMatch(q.text, /runs code/);
});

test('what the contract holds for an address this visit withdrew to is listed on Withdraw, and "Send it on" sends it there', async () => {
  owed.set(CODE, [{ asset: 1, amount: 5n * 10n ** 17n }]);
  looked.length = 0;
  typeTo('');
  // (the account was asked about a moment ago: the next address waits a minute, so the two are not read as one person's)
  click(document.querySelector('[data-tab="deposit"]')); click(document.querySelector('[data-tab="withdraw"]'));
  await sleep(300);
  assert.deepEqual(looked, [], 'nothing is asked right after another look');
  ahead += 61_000;
  click(document.querySelector('[data-tab="deposit"]')); click(document.querySelector('[data-tab="withdraw"]'));
  await eventually(() => assert.ok(looked.includes(CODE), 'the address withdrawn to (with code) is looked up without being typed'));
  assert.deepEqual(looked, [CODE], 'alone');
  await eventually(() => assert.equal(swapRows().length, 1));
  const row = swapRows()[0];
  assert.equal(row.querySelector('span').textContent, `0.5 ETH is held by the Starfish contract for ${CODE.slice(0, 6)}…${CODE.slice(-4)}: a withdrawal it could not deliver`);
  assert.equal(row.querySelector('button').textContent, 'Send it on');
  assert.equal($('sfc-swaps').hidden, false);
  // a no sends nothing
  asks.length = 0; answer = false;
  click(row.querySelector('button'));
  await eventually(() => assert.equal(asks.length, 1));
  assert.match(asks[0], new RegExp(`^Send on 0\\.5 ETH\\nTo: ${CODE}\\n`));
  assert.match(asks[0], /Your wallet pays the Ethereum fee, and the ETH goes to that address only\. This time the ETH is delivered even if the address refuses it: into a contract that has no way to move ETH out, it stays there for good\./);
  await sleep(100);
  assert.equal(collected.length, 0);
  // a yes sends it on, to that address, and the row goes once the contract holds nothing for it
  answer = true;
  click(swapRows()[0].querySelector('button'));
  await eventually(() => assert.deepEqual(collected, [[1, CODE]]));
  await eventually(() => assert.match($('sfc-say').textContent, /^Sent on\. The ETH is at 0xc0de…c0de\.$/));
  await eventually(() => assert.equal(swapRows().length, 0));
});

test('an address typed as the recipient is looked up by a press, alone, and a held token is sent on without the ETH warning', async () => {
  const OTHER = '0x' + '77'.repeat(20);
  owed.set(OTHER, [{ asset: 3, amount: 25n * 10n ** 18n }]);
  looked.length = 0;
  typeTo(OTHER);
  await sleep(600);
  assert.equal(swapRows().length, 0);
  assert.deepEqual(looked, [], 'typing it asks nothing');
  click(findTool());
  await eventually(() => assert.equal(swapRows().length, 1));
  assert.deepEqual(looked, [OTHER]);
  assert.equal($('sfc-say').textContent, '');
  assert.match(swapRows()[0].textContent, /^25 DAI is held by the Starfish contract for 0x7777…7777/);
  asks.length = 0; answer = false;
  click(swapRows()[0].querySelector('button'));
  await eventually(() => assert.equal(asks.length, 1));
  assert.doesNotMatch(asks[0], /delivered even if the address refuses it/);
  answer = true;
});

test('the press says when nothing is held, and asks for an address when none is typed', async () => {
  const NONE = '0x' + '78'.repeat(20);
  typeTo(NONE);
  click(findTool());
  await eventually(() => assert.match($('sfc-say').textContent, /^The contract holds nothing for 0x7878…7878\. A withdrawal to it has been paid, or still waits for its block\.$/));
  for (const bad of ['', 'tacit2:nobody', '0x1234']) {
    looked.length = 0; typeTo(bad);
    click(findTool());
    await eventually(() => assert.match($('sfc-say').textContent, /^Type the Ethereum address or name the withdrawal was for, then look again\.$/, bad));
    assert.deepEqual(looked, [], bad);
    await eventually(() => assert.equal($('sfc-go').textContent, 'Withdraw'));
  }
});

test('the account leaves while "Send it on" is asked: a yes does nothing, and the card is free again', async () => {
  const OTHER = '0x' + '77'.repeat(20);
  typeTo(OTHER);
  click(findTool());
  await eventually(() => assert.equal(swapRows().length, 1));
  collected.length = 0; asks.length = 0;
  const was = globalThis.confirm;
  globalThis.confirm = (text) => { asks.push(String(text)); window.dispatchEvent(new window.CustomEvent('tacit:evm-accounts', { detail: { accounts: [] } })); return true; };
  click(swapRows()[0].querySelector('button'));
  await eventually(() => assert.equal(asks.length, 1));
  globalThis.confirm = was;
  await sleep(300);
  assert.equal(collected.length, 0, 'nothing is sent from a wallet that has gone');
  assert.equal($('sfc-go').disabled, false, `the button reads ${$('sfc-go').textContent}`);
  assert.equal($('sfc-go').textContent, 'Connect wallet');
  assert.equal(swapRows().length, 0);
});
