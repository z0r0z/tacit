// A deposit on the Starfish card (dapp/starfish/card.js) has one row from the press to "Done": it says the step in hand by what the wallet reports, it counts
// into the balance as arriving from the moment its Ethereum transaction is out, and the wallet's own row takes its place in the same element, so its bar is
// never started again and the figure does not jump when the block lands. Nothing counts before the transaction is out, and one that is cancelled or refused
// leaves no row and no figure behind. What the card asks the wallet to deposit (asset, amount, kind, pay coin) is checked for each way of paying.
// Real card.js and card markup in jsdom, opened through the real connect with a test key; the wallet behind it is a stub the test steps through its stages.
//   node --test tests/starfish-card-optimistic.test.mjs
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
globalThis.confirm = () => true;
globalThis.indexedDB = { open() { const r = { error: new Error('no IndexedDB in this test') }; setTimeout(() => r.onerror?.(), 0); return r; } };
globalThis.WebSocket = class { constructor() { throw new Error('no sockets in this test'); } };
Object.defineProperty(globalThis, 'navigator', { value: { userAgent: 'node', language: 'en', clipboard: { writeText: async () => {} } }, configurable: true, writable: true });

// Ethereum and the node: a quiet beta, a wallet that holds plenty of every coin, 1 wstETH = 1.2 ETH, a stablecoin at par less 0.014%
const word = (n) => '0x' + BigInt(n).toString(16).padStart(64, '0');
const feeOf = (id) => ({ asset: id, pool: '250000000000', shares: '250000000000', depositFee: '10010011', least: '1000', tip: '10000000', fee: '10000000', cap: '1000000000000000', depositRoom: '1' });
let noWsteth = false;   // the wallet holds plenty of every coin but this one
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
      if (c.method !== 'eth_call') return '0x1';
      const d = String(c.params[0].data);
      if (d.startsWith('0x20a67ade')) return word(BigInt('0x' + d.slice(-64)) * 12n * 10n ** 9n);                       // what that much wstETH costs, in wei
      if (d.startsWith('0x8f79306e')) return word(BigInt('0x' + d.slice(-64)) * 10n ** 12n * 99_986n / 100_000n);      // the DAI a 6-decimal coin buys
      if (d.startsWith('0xbae667bc')) return word(BigInt('0x' + d.slice(-64)));                                        // an asset's token: here, the asset's number
      if (d.startsWith('0x70a08231')) return word(noWsteth && BigInt(c.params[0].to) === 4n ? 0n : 10n ** 24n);        // balanceOf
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
let requestOverride;
window.ethereum = {
  on() {}, removeListener() {},
  async request({ method, params }) {
    if (requestOverride) return requestOverride({ method, params });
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

// ---- the wallet behind the card: what it holds is `held`; a deposit waits for the test to step it ----
const held = { height: 7, balances: { 1: '50000000', 2: '0', 3: '0', 4: '0' }, earned: {}, rows: [], totals: {}, noteSplit: {}, noteCounts: {} };
const asked = [];   // every deposit the card asked the wallet for
let cur = null, views = 0;
const stub = {
  view: async () => { views++; return { ...held, balances: { ...held.balances }, rows: held.rows.map((r) => ({ ...r })), totals: { ...held.totals } }; },
  pending: async () => [],
  dismiss: async () => {},
  address: () => 'tacit2:long', shortAddress: () => 'tacit2:short',
  deposit: (id, amount, options) => new Promise((done, fail) => {
    asked.push({ id, amount: String(amount), kind: options.kind ?? null, payToken: options.payToken ?? null, payExact: options.payExact != null ? String(options.payExact) : null, direct: options.direct === true });
    cur = { options, done, fail, stage: (name, info) => options.onStage(name, info) };
  }),
};

const $ = (x) => document.getElementById(x);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const eventually = async (check, ms = 15000) => {
  const end = Date.now() + ms;
  for (;;) { try { return await check(); } catch (e) { if (Date.now() >= end) throw e; await sleep(30); } }
};
const click = (el) => el.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
const type = (v) => { const el = $('sfc-amt'); el.value = v; el.dispatchEvent(new window.Event('input', { bubbles: true })); };
const press = () => $('sfc-form').dispatchEvent(new window.Event('submit', { cancelable: true }));
const rows = () => [...$('sfc-acts').children];
const figure = (id) => document.querySelector(`#sfc-bal [data-bal="${id}"] b`).textContent;
const under = (id) => [...document.querySelectorAll(`#sfc-bal [data-bal="${id}"] small`)].map((x) => x.textContent);
const steps = (li) => [...li.querySelectorAll('ol li')].map((x) => `${x.hasAttribute('data-done') ? '+' : x.hasAttribute('aria-current') ? '>' : ' '}${x.textContent}`).join(' ');
// one press of Deposit, up to the wallet being asked: → the deposit to step
const start = async (amount) => {
  cur = null; type(amount); await sleep(20); press();
  return eventually(() => { assert.ok(cur, `the wallet was not asked: ${$('sfc-say').textContent}`); return cur; });
};
const read = async () => { const n = views; cur.stage('landed', {}); await eventually(() => assert.ok(views > n)); await sleep(30); };

const { actsHtml } = await import('../dapp/starfish/card.js');
test('unverified TAC activity has guidance instead of a credit or a progress timer', () => {
  const html = actsHtml([{ id: 'old', kind: 'deposit', asset: 2, units: '5000', state: 'unverified' }]);
  assert.match(html, /could not verify this deposit/);
  assert.match(html, /Check your Ethereum wallet activity and private balance/);
  assert.match(html, /TAC/);
  assert.doesNotMatch(html, /sfc-prog|data-t0|data-dismiss|data-resend|data-reclaim|\+/);
});
await sleep(1200);   // the card's first reads
after(() => { setTimeout(() => process.exit(process.exitCode ?? 0), 50).unref?.(); });

test('open: the card holds 0.5 ETH, nothing is under way', async () => {
  globalThis.__tacitV2Wallet.forRoot = () => stub;   // the card asks the wallet module for its wallet each time it uses it
  press();
  await eventually(() => assert.equal($('sfc-go').textContent, 'Deposit', `the card says: ${$('sfc-say').textContent}`));
  await eventually(() => assert.equal(figure(1), '0.5'));
  assert.equal($('sfc-acts').hidden, true);
  assert.deepEqual(under(1), []);
});

test('a returned revert clears only its own arrival even if a scan fails or returns stale activity', async () => {
  const id = 'reverted', txHash = '0x' + 'ea'.repeat(32);
  const a = await start('0.3');
  a.stage('sent', { id, txHash });
  held.rows = [{ kind: 'deposit', id, txHash, state: 'sent', asset: 1, units: '29870000', at: Date.now() }];
  held.totals = { 1: { arriving: 29870000n, leaving: 0n } };
  await read();
  assert.equal(figure(1), '0.7987');
  const view = stub.view;
  stub.view = async () => { throw Error('offline'); };
  a.done({ txHash, receipt: { id, status: 'reverted' } });
  await eventually(() => assert.equal(figure(1), '0.5'));
  assert.match($('sfc-say').textContent, /reverted/);
  assert.equal($('sfc-amt').value, '0.3');
  stub.view = view;
  await read();
  assert.equal(figure(1), '0.5');
  assert.equal(rows()[0].dataset.state, 'failed');
  held.rows[0].state = 'landed';
  held.totals = {};
  await read();
  assert.equal(rows()[0].dataset.state, 'landed');
  held.rows[0].state = 'sent';
  held.totals = { 1: { arriving: 29870000n, leaving: 0n } };
  held.rows[0].txHash = '0x' + 'eb'.repeat(32);
  await read();
  assert.equal(figure(1), '0.7987', 'a replacement is independent');
  held.rows = []; held.totals = {};
  await read();
  const b = await start('0.3');
  b.stage('sent', { id: 'unseen', txHash });
  a.stage('accepted', { id });
  assert.ok(under(1).some(x => x.includes('arriving')));
  b.done({ txHash, receipt: { id: 'unseen', status: 'reverted' } });
  await eventually(() => assert.equal(figure(1), '0.5'));
  assert.equal(rows().length, 0);
  asked.length = 0;
});

test('a returned revert leaves an accepted form empty and preserves a newly typed amount', async () => {
  for (const accepted of [true, false]) {
    const id = accepted ? 'already-accepted' : 'edited', txHash = '0x' + 'ad'.repeat(32);
    const a = await start('0.3');
    a.stage('sent', { id, txHash });
    if (accepted) a.stage('accepted', { id, txHash });
    else type('0.17');
    a.done({ txHash, receipt: { id, status: 'reverted' } });
    await eventually(() => assert.equal(figure(1), '0.5'));
    assert.equal($('sfc-amt').value, accepted ? '' : '0.17');
  }
  asked.length = 0;
});

test('a late revert corrects only the reopened wallet, without changing its form or starting stale reads', async () => {
  const other = { ...stub };
  for (const { target, visible = true, midPrompt, replacement } of [
    { target: stub, visible: false }, { target: stub }, { target: other },
    { target: stub, midPrompt: true }, { target: other, midPrompt: true },
    { target: stub, midPrompt: true, replacement: true },
  ]) {
    globalThis.__tacitV2Wallet.forRoot = () => stub;
    const id = 'reopen', txHash = '0x' + 'ac'.repeat(32);
    const a = await start('0.3');
    a.stage('wallet', { id });
    if (!midPrompt) a.stage('sent', { id, txHash });
    window.dispatchEvent(new window.CustomEvent('tacit:evm-accounts', { detail: { accounts: ['0x' + 'ee'.repeat(20)] } }));
    await eventually(() => assert.equal(rows().length, 0));
    if (midPrompt) a.stage('sent', { id, txHash });
    a.stage('accepted', { id });
    globalThis.__tacitV2Wallet.forRoot = () => target;
    if (visible) {
      const hash = replacement ? '0x' + 'bc'.repeat(32) : txHash;
      held.rows = [{ kind: 'deposit', id, txHash: hash, state: 'sent', asset: 1, units: '29870000', at: Date.now() }];
      held.totals = { 1: { arriving: 29870000n, leaving: 0n } };
    }
    press();
    await eventually(() => assert.equal($('sfc-go').textContent, 'Deposit'));
    await sleep(80);
    assert.equal(figure(1), visible ? '0.7987' : '0.5', 'unseen flights are cleared on lock');
    const n = views, view = target.view;
    a.stage('landed', {});
    await sleep(60);
    assert.equal(views, n);
    target.view = async () => { throw Error('offline'); };
    type('');
    a.done({ txHash, receipt: { id, status: 'reverted' } });
    await sleep(80);
    assert.equal(figure(1), target === stub && !replacement ? '0.5' : '0.7987');
    assert.equal($('sfc-amt').value, '');
    target.view = view;
    held.rows = []; held.totals = {};
    const b = await start('0.2');
    await read();
    assert.equal(figure(1), '0.5', 'no flight inherited from the previous session');
    b.fail(Error('cancelled'));
    await sleep(60);
  }
  globalThis.__tacitV2Wallet.forRoot = () => stub;
  asked.length = 0;
});

test('ETH: one row from the press to Done, counted as arriving once sent, the same element and the same bar throughout', async (t) => {
  const d = await start('0.3');
  // the press: a row at once, with the figure the form showed, the first step in hand and a bar that is busy (no time is promised yet)
  await eventually(() => assert.equal(rows().length, 1));
  const li = rows()[0];
  assert.equal(li.dataset.state, 'flight');
  assert.match(li.textContent, /^Deposit\+0\.19895 ETH/, 'what the line under the form said lands: 0.3 less the 0.1 fee, the reserve and the exit fee');
  assert.equal(steps(li), '>Proof  Wallet  Ethereum  Block');
  assert.ok(li.querySelector('.sfc-prog[data-busy]') && !li.querySelector('[data-t0]'), 'a busy bar, with no clock');
  assert.equal(li.querySelector('.sfc-prog span').textContent, 'Proving on this device');
  assert.equal($('sfc-go').textContent, 'Proving…');
  assert.equal($('sfc-go').disabled, true);
  assert.equal(figure(1), '0.5', 'nothing counts before anything is sent');
  assert.deepEqual(under(1), []);

  // the wallet's own figure, before it proves
  assert.equal(await d.options.confirm({ kind: 'deposit', asset: 'ETH', amount: '30000000', fee: '10010011', lands: '29870000' }), true);
  assert.match(li.textContent, /^Deposit\+0\.2987 ETH/);

  d.stage('proof', { attempt: 1, of: 3, fits: true });
  assert.equal(steps(li), '+Proof >Wallet  Ethereum  Block');
  d.stage('wallet', { id: 'n1' });
  assert.equal(li.querySelector('.sfc-prog span').textContent, 'Confirm in your wallet');
  assert.equal($('sfc-go').textContent, 'Confirm in your wallet…');
  assert.equal(rows()[0], li, 'the same element');
  assert.equal(li.dataset.key, 'n1', 'it carries the node\'s id from here: the wallet\'s own row will be this one');
  assert.equal(figure(1), '0.5', 'still nothing counted: the wallet has not sent it');

  // the transaction is out
  const before = Date.now();
  d.stage('sent', { id: 'n1', txHash: '0x' + 'ab'.repeat(32) });
  assert.equal(rows()[0], li);
  assert.equal(li.dataset.state, 'sent');
  assert.equal(steps(li), '+Proof +Wallet >Ethereum  Block');
  const bar = li.querySelector('.sfc-prog'), t0 = Number(bar.dataset.t0);
  assert.ok(!bar.hasAttribute('data-busy') && bar.hasAttribute('data-sent') && t0 >= before && t0 <= Date.now(), 'the bar runs from when it was sent');
  assert.equal(bar.querySelector('span').textContent, 'Waiting for Ethereum to confirm');
  assert.equal(figure(1), '0.7987', 'counted into the balance at once');
  assert.deepEqual(under(1), ['0.2987 arriving']);
  assert.equal($('sfc-amt').value, '', 'the amount is done with');
  assert.equal($('sfc-say').textContent, 'Deposit sent. Waiting for Ethereum to confirm it.');
  assert.equal($('sfc-go').textContent, 'Confirming on Ethereum…');
  assert.equal($('sfc-go').disabled, true, 'no second deposit before Ethereum has run this one');
  assert.match(li.querySelector('.sfc-more a').href, /etherscan\.io\/tx\/0xabab/);

  // Ethereum ran it; the wallet reads it back as its own row, with what it counts as arriving
  held.rows = [{ id: 'n1', kind: 'deposit', asset: 1, units: '29870000', state: 'waiting', at: Date.now(), mined: true, txHash: '0x' + 'ab'.repeat(32) }];
  held.totals = { 1: { arriving: 29870000n, leaving: 0n } };
  const n = views;
  d.stage('accepted', { id: 'n1' });
  assert.equal($('sfc-say').textContent, 'Deposit sent. You can close this page.');
  assert.equal($('sfc-go').textContent, 'Deposit');
  assert.equal($('sfc-go').disabled, false);
  await eventually(() => assert.ok(views > n));
  await sleep(30);
  assert.deepEqual(rows(), [li], 'one row, the same element');
  assert.equal(li.querySelector('.sfc-prog'), bar, 'the same bar');
  assert.equal(Number(bar.dataset.t0), t0, 'going on from when it was sent, not started again');
  assert.equal(li.dataset.state, 'waiting');
  assert.equal(steps(li), '+Proof +Wallet +Ethereum >Block');
  assert.equal(bar.querySelector('span').textContent, 'In the queue for a block (block 8 · 2 waiting)');
  assert.equal(figure(1), '0.7987', 'counted once: in the wallet\'s own count now, not twice');
  assert.deepEqual(under(1), ['0.2987 arriving']);

  // Send and Withdraw say what can be spent now
  click(document.querySelector('#sf-card [data-tab="send"]'));
  assert.equal($('sfc-avail').textContent, 'Spendable now 0.5 ETH · 0.2987 still arriving');
  type('0.6');
  assert.equal($('sfc-line').textContent, 'That is more than you can spend yet\n0.5 ETH is spendable now, 0.2987 is still arriving');
  type('');
  click(document.querySelector('#sf-card [data-tab="deposit"]'));

  // its block lands: the figure stays where it is, and the row is done
  held.balances = { ...held.balances, 1: '79870000' };
  held.rows = [{ ...held.rows[0], state: 'landed', landedAt: Date.now() }];
  held.totals = {};
  await read();
  assert.deepEqual(rows(), [li]);
  assert.equal(li.dataset.state, 'landed');
  assert.equal(li.querySelector('.sfc-prog'), bar);
  assert.ok(bar.hasAttribute('data-done') && !bar.hasAttribute('data-t0'));
  assert.equal(bar.querySelector('span').textContent, 'Done');
  assert.equal(bar.querySelector('i').style.transform, '', 'the bar is full by its style, with no width left on it');
  assert.equal(li.querySelector('ol'), null);
  assert.equal(figure(1), '0.7987', 'no jump when it lands');
  assert.equal(document.querySelector('#sfc-bal [data-bal="1"] b').hasAttribute('data-moved'), false);
  assert.deepEqual(under(1), []);
  assert.ok(li.querySelector('[data-dismiss]'), 'done, so it can be dismissed');
  d.done({ receipt: { status: 'landed' } });
  await sleep(30);
  assert.deepEqual(asked, [{ id: 1, amount: '30000000', kind: null, payToken: null, payExact: null, direct: false }]);
});

test('TAC, cancelled in the wallet: the row goes, nothing was counted, the amount stays typed', async () => {
  asked.length = 0; held.rows = []; held.totals = {};
  click(document.querySelector('#sf-card [data-asset="tac"]'));
  const d = await start('250');
  await eventually(() => assert.equal(rows().length, 2));
  const li = rows()[1];
  assert.match(li.textContent, /^Deposit\+249\.\d+ TAC/);
  d.stage('proof', { attempt: 1, of: 3, fits: true });
  assert.equal(li.querySelector('.sfc-prog span').textContent, 'Sign the TAC permit in your wallet');
  assert.equal($('sfc-go').textContent, 'Sign in your wallet…');
  d.fail(Object.assign(new Error('User rejected the request.'), { code: 4001 }));
  await eventually(() => assert.equal($('sfc-say').textContent, 'Cancelled. Nothing was sent.'));
  assert.equal(rows().length, 1);
  assert.equal(li.isConnected, false);
  assert.equal(figure(2), '0');
  assert.deepEqual(under(2), []);
  assert.equal($('sfc-amt').value, '250');
  assert.equal($('sfc-go').textContent, 'Deposit');
  assert.deepEqual(asked, [{ id: 2, amount: '25000000000', kind: null, payToken: null, payExact: null, direct: false }]);
});

test('DAI paid in USDC, sent and then refused by Ethereum: the row and its figure go, and the amount comes back to the form', async () => {
  asked.length = 0;
  click(document.querySelector('#sf-card [data-asset="usdc"]'));
  click(document.querySelector('#sf-card [data-smode="out"]'));   // the 100 is what is had: the USDC follows
  type('100');
  await eventually(() => assert.match($('sfc-line').textContent, /You pay\s*≈ 100\.\d+ USDC/), 20000);
  const d = await start('100');
  await eventually(() => assert.equal(rows().length, 2));
  const li = rows()[1];
  assert.match(li.textContent, /^Deposit\+100 DAI/, 'the DAI that lands, not the USDC paid');
  d.stage('proof', { attempt: 1, of: 3, fits: true });
  d.stage('approve', { step: 'wallet', amount: '100000000' });
  assert.equal(li.querySelector('.sfc-prog span').textContent, 'Approve in your wallet, once');
  d.stage('approve', { step: 'mining' });
  assert.equal(li.querySelector('.sfc-prog span').textContent, 'Waiting for the approval to confirm');
  d.stage('sign', { amount: '100600000' });
  assert.equal(li.querySelector('.sfc-prog span').textContent, 'Sign in your wallet');
  assert.equal(steps(li), '+Proof >Wallet  Ethereum  Block');
  d.stage('wallet', { id: 'n3' });
  d.stage('sent', { id: 'n3', txHash: '0x' + 'cd'.repeat(32) });
  assert.equal(figure(3), '100');
  assert.deepEqual(under(3), ['100 arriving']);
  assert.equal($('sfc-amt').value, '');
  d.fail(new Error('Ethereum ran the deposit transaction and refused it, so nothing moved (only its network fee was paid). Try again with a fresh quote.'));
  await eventually(() => assert.match($('sfc-say').textContent, /refused it, so nothing moved/));
  assert.equal(rows().length, 1);
  assert.equal(figure(3), '0');
  assert.deepEqual(under(3), []);
  assert.equal($('sfc-amt').value, '100');
  assert.deepEqual(asked, [{ id: 3, amount: '10000000000', kind: 'stable-swap', payToken: 'usdc', payExact: null, direct: false }]);
});

test('each way of paying asks the wallet for the same deposit as before, and its row is in the coin that lands', async () => {
  const run = async (set, amount, shown) => {
    asked.length = 0;
    await set();
    const d = await start(amount);
    await eventually(() => assert.equal(rows().length, 2));
    assert.match(rows()[1].textContent, shown);
    d.fail(Object.assign(new Error('x'), { code: 4001 }));
    await eventually(() => assert.equal(rows().length, 1));
    return asked[0];
  };
  const asset = (k) => () => click(document.querySelector(`#sf-card [data-asset="${k}"]`));
  const pay = (how) => click(document.querySelector(`#sf-card [data-pay="${how}"]`));
  assert.deepEqual(await run(() => { asset('dai')(); pay('token'); }, '40', /^Deposit\+39\.\d+ DAI/), { id: 3, amount: '4000000000', kind: null, payToken: null, payExact: null, direct: false });
  assert.deepEqual(await run(asset('wsteth'), '2', /^Deposit\+1\.\d+ wstETH/), { id: 4, amount: '200000000', kind: null, payToken: null, payExact: null, direct: false });
  // DAI bought with ETH: the typed DAI is what lands
  assert.deepEqual(await run(() => { asset('dai')(); pay('eth'); assert.equal($('sfc-amt-label').textContent, 'You get'); }, '40', /^Deposit\+40 DAI/), { id: 3, amount: '4000000000', kind: 'eth-swap', payToken: null, payExact: null, direct: false });
  pay('token');
  // exactly 50 USDT paid: the DAI that lands follows from the swap, less its cushion and the fee
  const exact = await run(async () => { asset('usdt')(); click(document.querySelector('#sf-card [data-smode="in"]')); type('50'); await eventually(() => assert.match($('sfc-line').textContent, /You pay exactly 50 USDT/), 20000); }, '50', /^Deposit\+49\.\d+ DAI/);
  assert.deepEqual(exact, { id: 3, amount: '5000000000', kind: 'stable-swap', payToken: 'usdt', payExact: '50000000', direct: false });
  click(document.querySelector('#sf-card [data-smode="out"]'));
  // ETH staked on the way in: the wallet is asked for wstETH, and the row is a wstETH row
  const staked = await run(async () => { asset('wsteth')(); pay('eth'); assert.equal($('sfc-unit').textContent, 'ETH', 'the ETH paid is what is typed'); await sleep(300); }, '1.2', /^Deposit\+0\.9\d* wstETH/);
  assert.deepEqual(staked, { id: 4, amount: String(100000000n - 10000000n), kind: 'eth-swap', payToken: null, payExact: null, direct: false });
  // and from the other side, the typed wstETH bought with ETH
  assert.deepEqual(await run(() => { click(document.querySelector('#sf-card [data-smode="out"]')); assert.equal($('sfc-unit').textContent, 'wstETH'); }, '2', /^Deposit\+2 wstETH/), { id: 4, amount: '200000000', kind: 'eth-swap', payToken: null, payExact: null, direct: false });
  // ETH on its way to being staked is held as wstETH on the other tabs
  click(document.querySelector('#sf-card [data-smode="in"]'));
  click(document.querySelector('#sf-card [data-tab="withdraw"]'));
  assert.deepEqual([$('sfc-unit').textContent, document.querySelector('#sfc-coins [aria-checked="true"]').dataset.asset], ['wstETH', 'wsteth']);
  click(document.querySelector('#sf-card [data-tab="deposit"]'));
  asset('eth')();
});

test('a wallet with no wstETH of its own pays for it in ETH, typed as the ETH paid; a figure already typed as wstETH stays wstETH', async () => {
  const on = (sel) => click(document.querySelector(`#sf-card ${sel}`)), at = () => [$('sfc-pay-name').textContent, $('sfc-amt-label').textContent, $('sfc-unit').textContent, $('sfc-amt').value];
  noWsteth = true;
  on('[data-asset="wsteth"]');
  assert.deepEqual(at(), ['wstETH', 'You deposit', 'wstETH', ''], 'as last read, there is some');
  type('2');   // typed before the wallet has been read again
  await eventually(() => assert.equal($('sfc-pay-name').textContent, 'ETH'));
  assert.deepEqual(at(), ['ETH', 'You get', 'wstETH', '2'], 'the 2 is still 2 wstETH, now bought with ETH');
  on('[data-asset="eth"]'); on('[data-asset="wsteth"]');
  assert.deepEqual(at(), ['ETH', 'You pay', 'ETH', ''], 'nothing typed: what is paid is asked for');
  assert.equal(document.querySelector('#sfc-coins [aria-checked="true"]').dataset.asset, 'wsteth');
  on('[data-pct="100"]');
  assert.ok(Number($('sfc-amt').value) > 90, 'and Max is there, of the ETH');
  // the person's own choice stands, whatever the wallet holds
  on('[data-pay="token"]');
  noWsteth = false;
  await sleep(300);
  assert.deepEqual(at(), ['wstETH', 'You deposit', 'wstETH', '']);
  on('[data-asset="eth"]');
});

test('a pasted figure keeps its size: thousands are not read as decimals, and what cannot be read is not guessed', async () => {
  const el = () => $('sfc-amt');
  const paste = (v) => { el().value = v; el().dispatchEvent(new window.InputEvent('input', { bubbles: true, inputType: 'insertFromPaste' })); return el().value; };
  const typed = (v) => { el().value = v; el().dispatchEvent(new window.InputEvent('input', { bubbles: true, inputType: 'insertText', data: v.slice(-1) })); return el().value; };
  for (const [given, read] of [['1,000', '1000'], ['12,500.25', '12500.25'], ['1,000,000', '1000000'], ['1.000,5', '1000.5'], ['0,5', '0.5'], ['1,5', '1.5'], ['1 000', '1000'], ['0.5 ETH', '0.5']]) assert.equal(paste(given), read, given);
  asked.length = 0;
  for (const given of ['1.5e3', '1.000.000', '12,34.5']) {
    assert.equal(paste(given), given, given);
    press();
    await eventually(() => assert.equal($('sfc-say').textContent, 'Enter the amount in digits, like 0.5.', given));
  }
  assert.equal(asked.length, 0, 'nothing was asked of the wallet');
  assert.equal(typed('1,'), '1.', 'a typed comma is the decimal mark, as before');
  assert.equal(typed('1.5,'), '1.5', 'and a second mark is dropped, as before');
  type('');
});

test('another coin starts with a clean line: the last coin\'s message goes with it', async () => {
  click(document.querySelector('#sf-card [data-asset="eth"]'));
  type(''); press();   // no amount: a message, and nothing asked of the wallet
  await eventually(() => assert.match($('sfc-say').textContent, /\S/));
  click(document.querySelector('#sf-card [data-asset="dai"]'));
  assert.equal($('sfc-say').textContent, '');
  click(document.querySelector('#sf-card [data-asset="eth"]'));
});

test('Max of the ETH paid for wstETH leaves room for what the swap may pay over the typed ETH', async () => {
  const max = () => { click(document.querySelector('#sf-card [data-pct="100"]')); return $('sfc-amt').value; };
  click(document.querySelector('#sf-card [data-asset="eth"]'));
  await eventually(() => assert.equal(max(), '99.9995'));
  click(document.querySelector('#sf-card [data-asset="wsteth"]')); click(document.querySelector('#sf-card [data-pay="eth"]'));
  // the wallet holds 100 ETH: the swap's ceiling is 1% over the price and the pool's rate room up to 0.5% more, all paid from that
  assert.equal(max(), '98.03872549');
  assert.ok(Number(max()) * 1.01 * 1.005 < 100 - 0.0005);
  click(document.querySelector('#sf-card [data-asset="eth"]'));
  type('');
});

test('a wallet left on another network is switched to Ethereum before it signs a permit, not only before it sends', async () => {
  const spent = { payload: () => new Uint8Array(400), body: () => new Uint8Array(32), depositShares: () => 1000n, depositAmount: () => 100000000n };
  const proving = { shortAddress: () => 'beef', counters: () => [0n, 0n], deposit: () => spent };
  const node = globalThis.__tacitV2.routeFetch, plainFetch = globalThis.fetch, asked = [];
  // (this file's chain answers zero for the pool; a deposit needs a rate, a cap and a token address)
  const pool = (250_000_000_000n).toString(16).padStart(64, '0'), sums = { b5217bb4: pool + pool + '0'.repeat(64), '6cc6a48c': 'f'.repeat(64), '60a0d00d': '11'.repeat(32), e6fa71d8: '44'.repeat(32), e0bab4c4: '22'.repeat(32), d9fb643a: '33'.repeat(32) };
  globalThis.fetch = globalThis.__tacitV2.routeFetch = async (url, init = {}) => {
    const ok = (v) => ({ ok: true, status: 200, headers: new Map(), json: async () => v, text: async () => JSON.stringify(v) });
    if (String(url).endsWith('/spend')) return ok({ id: 'n1', status: 'queued' });
    let body = null; try { body = JSON.parse(init.body); } catch {}
    const known = (c) => c?.method === 'eth_call' && sums[String(c.params[0].data).slice(2, 10)];
    if (!body || ![].concat(body).some(known)) return node(url, init);
    const out = [].concat(body).map((c) => ({ jsonrpc: '2.0', id: c.id, result: known(c) ? '0x' + known(c) : '0x' + '0'.repeat(64) }));
    return ok(Array.isArray(body) ? out : out[0]);
  };
  let chain = '0x2105';   // (this file's wallet is fixed on Ethereum: this one is on Base until it is switched)
  requestOverride = async (a) => {
    if (a.method === 'eth_chainId') return chain;
    if (a.method === 'wallet_switchEthereumChain') { chain = a.params[0].chainId; return null; }
    if (a.method === 'eth_signTypedData_v4') { asked.push(`signs for chain ${JSON.parse(a.params[1]).domain.chainId} while on chain ${Number(chain)}`); return '0x' + '11'.repeat(64) + '1b'; }
    if (a.method === 'eth_sendTransaction') {
      asked.push(`sends on chain ${Number(chain)}`);
      // Simulate a deliberate refusal outside the prompt guard's quick-retry window.
      const { QUICK_MS } = await import('/wallet-prompts.js');
      await new Promise(resolve => setTimeout(resolve, QUICK_MS + 100));
      throw Object.assign(new Error('User rejected the request.'), { code: 4001 });
    }
    if (a.method === 'eth_accounts') return [ACCOUNT];
    throw new Error('Unexpected request: ' + a.method);
  };
  try {
    await assert.rejects(wm.__test.deposit(proving, 2, 500000000n, { confirm: () => true, onStage: () => {} }), /cancelled/);
  } finally { requestOverride = undefined; globalThis.__tacitV2.routeFetch = node; globalThis.fetch = plainFetch; }
  assert.deepEqual(asked, ['signs for chain 1 while on chain 1', 'sends on chain 1']);
});

test('two deposits, the second pressed before the wallet has read the first back: both rows stay, each counted once', async () => {
  asked.length = 0; held.rows = []; held.totals = {}; held.balances = { 1: '79870000', 2: '0', 3: '0', 4: '0' };
  click(document.querySelector('#sf-card [data-asset="eth"]'));
  const a = await start('0.5');
  await a.options.confirm({ kind: 'deposit', asset: 'ETH', amount: '50000000', fee: '10010011', lands: '9000000' });
  a.stage('wallet', { id: 'p1' }); a.stage('sent', { id: 'p1', txHash: '0x' + '11'.repeat(32) });
  // (the read the card makes when the first is accepted is held back until the second is out)
  let release; const gate = new Promise((ok) => { release = ok; }), view = stub.view;
  stub.view = async () => { await gate; return view(); };
  a.stage('accepted', { id: 'p1' });
  const b = await start('0.6');
  await b.options.confirm({ kind: 'deposit', asset: 'ETH', amount: '60000000', fee: '10010011', lands: '19000000' });
  b.stage('wallet', { id: 'p2' }); b.stage('sent', { id: 'p2', txHash: '0x' + '22'.repeat(32) });
  assert.deepEqual(rows().map((li) => li.dataset.key).slice(-2), ['p1', 'p2']);
  assert.equal(figure(1), '1.0787', '0.7987 held, 0.09 and 0.19 on their way');
  assert.deepEqual(under(1), ['0.28 arriving']);
  // the wallet now has the first as its own row and counts it; the second is still the card's
  held.rows = [{ id: 'p1', kind: 'deposit', asset: 1, units: '9000000', state: 'waiting', at: Date.now(), mined: true }];
  held.totals = { 1: { arriving: 9000000n, leaving: 0n } };
  stub.view = view; release();
  await sleep(80);
  assert.deepEqual(rows().map((li) => li.dataset.key).slice(-2), ['p1', 'p2']);
  assert.equal(figure(1), '1.0787');
  assert.deepEqual(under(1), ['0.28 arriving']);
  b.fail(Object.assign(new Error('Ethereum ran the deposit transaction and refused it, so nothing moved.'), {}));
  await eventually(() => assert.equal(figure(1), '0.8887'));
  assert.deepEqual(under(1), ['0.09 arriving']);
});

test('a Deposit press asks for the chime\'s sound ahead of the coins: the silence plays during the proof and the context is made then, not when the coins fly', async () => {
  // a computer's Chrome with motion on: the only place the sound is opened ahead (reward-pop.js). Every case above ran with reduced motion, so the module is first loaded here.
  const before = { matchMedia: globalThis.matchMedia, Audio: globalThis.Audio, ctx: window.AudioContext };
  const clips = []; let contexts = 0;
  globalThis.matchMedia = (q) => ({ matches: !/reduced-motion/.test(q), addEventListener() {} });
  navigator.userAgentData = { mobile: false, platform: 'macOS' };
  globalThis.Audio = class { constructor(src) { this.src = src; this.on = {}; clips.push(this); } addEventListener(name, f) { this.on[name] = f; } play() { return Promise.resolve(); } };
  window.AudioContext = class { constructor() { contexts++; this.state = 'running'; } };
  try {
    asked.length = 0; held.rows = []; held.totals = {};
    click(document.querySelector('#sf-card [data-asset="tac"]'));
    const d = await start('250');
    await eventually(() => assert.deepEqual(clips.map((c) => c.src), ['/silence.wav']));
    assert.equal(contexts, 0, 'nothing blocks the press: the context waits for the silence to end');
    d.stage('proof', { attempt: 1, of: 3, fits: true });
    clips[0].on.ended();
    await eventually(() => assert.equal(contexts, 1));
    d.fail(Object.assign(new Error('User rejected the request.'), { code: 4001 }));
    await eventually(() => assert.equal($('sfc-say').textContent, 'Cancelled. Nothing was sent.'));
    assert.equal(clips.length, 1);
  } finally {
    globalThis.matchMedia = before.matchMedia; globalThis.Audio = before.Audio; window.AudioContext = before.ctx; delete navigator.userAgentData;
  }
});

test('the account changes while the wallet is asking: the card is free at once, and the run left behind draws nothing', async () => {
  asked.length = 0; held.rows = []; held.totals = {};
  click(document.querySelector('#sf-card [data-asset="eth"]'));
  await sleep(100);
  const d = await start('0.5');
  d.stage('wallet', { id: 'n9' });
  await eventually(() => assert.ok(rows().some((li) => li.dataset.key === 'n9')));
  window.dispatchEvent(new window.CustomEvent('tacit:evm-accounts', { detail: { accounts: ['0x' + '99'.repeat(20)] } }));
  await eventually(() => assert.equal($('sfc-go').textContent, 'Connect wallet'));
  assert.equal($('sfc-go').disabled, false, 'not left busy on a prompt that may never answer');
  assert.equal(rows().length, 0);
  d.stage('sent', { id: 'n9', txHash: '0x' + '12'.repeat(32) });
  d.done({ receipt: { status: 'landed' } });
  await sleep(40);
  assert.equal($('sfc-say').textContent, '');
  assert.equal(rows().length, 0);
});
