// Withdraw as a stablecoin (DAI out as USDC, USDT or USDS): the picker on the Withdraw tab, the price line, the confirmation text, the swaps-to-finish
// list, and the wallet's own calldata for the Curve and Uniswap legs checked against `cast calldata`. Real card.js and card markup in jsdom, chain reads stubbed.
//   node --test tests/starfish-card-stable-out.test.mjs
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

const html = readFileSync(new URL('../dapp/starfish/index.html', import.meta.url), 'utf8');
const dom = new JSDOM(html, { url: 'https://tacit.finance/starfish/', pretendToBeVisual: true });
const { window } = dom;
for (const k of ['document', 'location', 'history', 'localStorage', 'Event', 'HTMLElement', 'URL']) {
  try { Object.defineProperty(globalThis, k, { value: window[k] ?? globalThis[k], configurable: true, writable: true }); } catch { /* already there */ }
}
globalThis.window = window;
globalThis.matchMedia = () => ({ matches: true, addEventListener() {} });
globalThis.requestAnimationFrame = (f) => setTimeout(f, 0);
globalThis.IntersectionObserver = class { observe() {} disconnect() {} };

// DAI paid 1:1 less 0.014% for USDC, as the zap's own view would say; the node's state and fee as a quiet beta
const quotes = [];
const word = (n) => '0x' + BigInt(n).toString(16).padStart(64, '0');
const fee = (id) => ({ asset: id, pool: '250000000000', shares: '250000000000', depositFee: '10010011', least: '1000', tip: '10000000', fee: '10000000', cap: '1000000000000000', depositRoom: '1' });
globalThis.fetch = async (url, init = {}) => {
  const u = String(url);
  const json = (v) => ({ ok: true, status: 200, headers: new Map(), json: async () => v, text: async () => JSON.stringify(v) });
  if (u.endsWith('/fee')) return json({ assets: [1, 2, 3, 4].map(fee), height: 1, feeTo: '0x' + '11'.repeat(20) });
  if (u.endsWith('/state')) return json({ height: 1, pools: [1, 2, 3, 4].map((a) => ({ asset: a, cap: '1000000000000000', pool: '250000000000', shares: '250000000000' })) });
  if (init.body) {
    const b = JSON.parse(init.body), calls = Array.isArray(b) ? b : [b];
    const out = calls.map((c) => {
      if (c.method === 'eth_call') {
        const d = c.params[0].data;
        if (d.startsWith('0x5e0d443f')) { const amt = BigInt('0x' + d.slice(-64)); quotes.push(amt); return { jsonrpc: '2.0', id: c.id, result: word(amt / 10n ** 12n * 99_986n / 100_000n) }; }
        if (d.startsWith('0xc6a5026a')) { const amt = BigInt('0x' + d.slice(10 + 64 * 2, 10 + 64 * 3)); quotes.push(amt); const cap = 55n * 10n ** 18n; return { jsonrpc: '2.0', id: c.id, result: word((amt > cap ? cap : amt) * 99_900n / 100_000n) }; }   // a thin pool quotes a partial fill
        if (d.startsWith('0xcdca1753')) {
          const amt = BigInt('0x' + d.slice(10 + 64, 10 + 128)), first = d.slice(10 + 64 * 3, 10 + 64 * 3 + 40).toLowerCase(); quotes.push(amt);
          const isDai = first === '6b175474e89094c44da98b954eedeac495271d0f', cap = isDai ? 150_000n * 10n ** 18n : 55n * 10n ** 18n, a = amt > cap ? cap : amt;
          return { jsonrpc: '2.0', id: c.id, result: word(isDai ? a / 1500n : a * 125n / 100n) };
        }
        return { jsonrpc: '2.0', id: c.id, result: word(0) };
      }
      return { jsonrpc: '2.0', id: c.id, result: '0x1' };
    });
    return json(Array.isArray(b) ? out : out[0]);
  }
  return json({});
};

// the page's private route is the stub: the node's fee and state come straight back
(globalThis.__tacitV2 ||= {}).routeFetch = globalThis.fetch;
await import('../dapp/starfish/card.js');
await new Promise((r) => setTimeout(r, 1200));   // the card's first reads
// a failed check says what it saw before the process ends
const t = (name, fn) => test(name, async () => { try { await fn(); } catch (e) { console.error(`FAIL ${name}\n${String(e.message).split('\n').slice(0, 8).join('\n')}`); throw e; } });
const $ = (id) => document.getElementById(id);
const click = (el) => el.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
const type = (v) => { const el = $('sfc-amt'); el.value = v; el.dispatchEvent(new window.Event('input', { bubbles: true })); };
// until the rows under the amount have their price and stand still: a busy machine takes longer than a fixed wait
const settle = async () => { for (let was = null, k = 0; k < 40; k++) { await new Promise((r) => setTimeout(r, 300)); const now = $('sfc-line').textContent; if (k > 1 && now === was && !/Getting the/.test(now)) return; was = now; } };


// "Receive as" is one row, for ETH, DAI and wstETH: its menu holds what the chosen coin can go out as
const offered = () => [...document.querySelectorAll('#sfc-out-menu [data-out]')].filter((o) => !o.hidden).map((o) => o.dataset.out);
const chosen = () => document.querySelector('#sfc-out-menu [aria-selected="true"]').dataset.out;

t('the "Receive as" row shows on Withdraw, not on Deposit, and picking a coin shows what it comes to and the public-swap note', async () => {
  assert.equal($('sfc-out').hidden, true, 'hidden on Deposit');
  click(document.querySelector('[data-tab="withdraw"]'));
  click(document.querySelector('[data-asset="dai"]'));
  assert.equal($('sfc-out').hidden, false, 'shown on Withdraw of DAI');
  assert.deepEqual(offered(), ['', 'usdc', 'usdt', 'usds', 'usde', 'bold', 'eth', 'wbtc', 'other']);
  assert.equal(chosen(), '', 'DAI as it is, by default');
  assert.equal($('sfc-out-name').textContent, 'DAI');
  click(document.querySelector('[data-out="usdc"]'));
  assert.equal(chosen(), 'usdc');
  assert.equal($('sfc-out-name').textContent, 'USDC');
  type('100');
  await settle();
  const text = document.body.textContent;
  assert.match(text, /You get ≈ 99\.\d+ USDC/);
  assert.match(text, /At least 99\.\d+ USDC/);
  assert.match(text, /After a 0\.5% price cushion/);
  assert.match(text, /The swap is public/);
  assert.ok(quotes.length > 0, 'Curve\'s own view was asked');
});

t('USDS is priced by the Uniswap quoter; ETH and TAC offer only what the relay can swap them to', async () => {
  quotes.length = 0;
  click(document.querySelector('[data-out="usds"]'));
  type('50');
  await settle();
  assert.match(document.body.textContent, /You get ≈ 4\d\.\d+ USDS/);
  assert.ok(quotes.length > 0, 'the quoter was asked');
  click(document.querySelector('[data-asset="eth"]'));
  assert.equal($('sfc-out').hidden, false);
  assert.deepEqual(offered(), ['', 'usdc', 'usdt', 'wbtc', 'other']);
  assert.equal(chosen(), '', 'a coin ETH cannot go out as is let go');
  click(document.querySelector('[data-asset="tac"]'));
  assert.equal($('sfc-out').hidden, false);
  assert.deepEqual(offered(), ['', 'usdc', 'usdt', 'wbtc', 'other']);
});

t('"Another token" asks for an address, and says so until one reads as a token', async () => {
  click(document.querySelector('[data-asset="dai"]'));
  click(document.querySelector('[data-out="other"]'));
  type('100');
  assert.equal($('sfc-any').hidden, false);
  assert.equal($('sfc-out-name').textContent, 'Another token');
  assert.match($('sfc-line').textContent, /Paste the address of the token to receive/);
  const field = $('sfc-any-in');
  field.value = '0x1234'; field.dispatchEvent(new window.Event('input', { bubbles: true }));
  assert.match($('sfc-any-say').textContent, /not a token address/);
  click(document.querySelector('[data-out=""]'));
  assert.equal($('sfc-any').hidden, true);
});

t('a pool too thin for the amount is refused with the way out, in the card and in the wallet', async () => {
  click(document.querySelector('[data-asset="dai"]'));
  click(document.querySelector('[data-out="usds"]'));
  type('250');
  await settle();
  assert.match(document.body.textContent, /The USDS pool is too thin for that much right now/);
  await assert.rejects(() => wm.stableExitPlan('usds', TO, 250n * 10n ** 18n), /too thin for this much/);
  type('40');
  await settle();
  assert.match(document.body.textContent, /You get ≈ 3\d\.\d+ USDS/);
});

t('DAI goes out as ETH too: one Uniswap route, priced by the quoter, with DAI as the way out of a thin pool', async () => {
  quotes.length = 0;
  click(document.querySelector('[data-asset="dai"]'));
  click($('sfc-out').querySelector('[data-out="eth"]'));
  assert.equal(chosen(), 'eth');
  type('3000');
  await settle();
  assert.match(document.body.textContent, /You get ≈ 1\.99\d* ETH/);
  assert.ok(quotes.length > 0, 'the quoter was asked');
  type('200000');
  await settle();
  assert.match(document.body.textContent, /too thin for that much right now\.\s*Try less, or receive DAI/);
});

t('leaving Withdraw clears the choice', () => {
  click(document.querySelector('[data-tab="deposit"]'));
  click(document.querySelector('[data-tab="withdraw"]'));
  click(document.querySelector('[data-asset="dai"]'));
  assert.equal(chosen(), '');
});

t('wstETH goes out as itself or as ETH: priced by the Uniswap quoter, public, and gone again on DAI', async () => {
  quotes.length = 0;
  click(document.querySelector('[data-asset="wsteth"]'));
  assert.equal($('sfc-out').hidden, false, 'shown on Withdraw of wstETH');
  assert.deepEqual(offered(), ['', 'usdc', 'usdt', 'eth', 'wbtc', 'other'], 'DAI’s own stablecoin routes are for DAI only');
  assert.equal(chosen(), '', 'wstETH as it is, by default');
  assert.equal($('sfc-out-name').textContent, 'wstETH');
  click($('sfc-out').querySelector('[data-out="eth"]'));
  assert.equal(chosen(), 'eth');
  type('2');
  await settle();
  const text = document.body.textContent;
  assert.match(text, /You get ≈ 2\.49\d* ETH/);
  assert.match(text, /At least 2\.4\d+ ETH/);
  assert.match(text, /The swap is public/);
  assert.ok(quotes.length > 0, 'the quoter was asked');
  click(document.querySelector('[data-asset="dai"]'));
  assert.equal(offered().length, 9);
  assert.equal(chosen(), '', 'switching coin clears the choice');
});

// ---- the wallet's calldata, against `cast calldata`
import { execFileSync } from 'node:child_process';
const wm = await import('../dapp/starfish/wallet/starfish-v2-wallet.js');
wm.configureV2Wallet({
  chainId: 1,
  readEach: async (to, data) => [await globalThis.fetch('x', { body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_call', params: [{ to, data }, 'latest'] }) }).then((r) => r.json()).then((j) => j.result)],
  read: async (to, data) => (await (await globalThis.fetch('x', { body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_call', params: [{ to, data }, 'latest'] }) })).json()).result,
});
const cast = (...a) => execFileSync('cast', a, { encoding: 'utf8' }).trim();
const hasCast = (() => { try { execFileSync('cast', ['--version'], { stdio: 'ignore' }); return true; } catch { return false; } })();   // foundry's `cast` is the reference encoder: without it the two calldata checks are skipped
const DAI = '0x6B175474E89094C44Da98b954EedeAC495271d0F', TO = '0x' + 'ab'.repeat(20);

t('the Curve legs: exchange(0, j, dx, floor) with the output swept to the typed address', async () => {
  if (!hasCast) return;
  const dx = 100n * 10n ** 18n;
  for (const [key, j] of [['usdc', 1], ['usdt', 2]]) {
    const plan = await wm.stableExitPlan(key, TO, dx);
    const floor = plan.minOuts[0];
    assert.equal(plan.calls.length, 1);
    assert.equal(plan.calls[0].target, '0xbEbc44782C7dB0a1A60Cb6fe97d0b483032FF1C7');
    assert.equal(plan.calls[0].token, DAI);
    assert.equal(plan.calls[0].amount, dx);
    assert.equal(plan.calls[0].data, cast('calldata', 'exchange(int128,int128,uint256,uint256)', '0', String(j), String(dx), String(floor)));
    assert.equal(plan.outTokens.length, 1);
    assert.ok(floor > 0n && floor < plan.swap.quoted && floor >= plan.swap.quoted * 995n / 1000n, 'the floor is the quote less 0.5%');
  }
});

t('the USDS leg: exactInputSingle pays the typed address itself, nothing is swept', async () => {
  if (!hasCast) return;
  const dx = 50n * 10n ** 18n, plan = await wm.stableExitPlan('usds', TO, dx), floor = plan.swap.floor;
  assert.equal(plan.calls[0].target, '0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45');
  assert.equal(plan.calls[0].data, cast('calldata', 'exactInputSingle((address,address,uint24,address,uint256,uint256,uint160))', `(${DAI},0xdC035D45d973E3EC169d2276DDab16f1e407384F,3000,${TO},${dx},${floor},0)`));
  assert.equal(plan.outTokens.length, 0);
  assert.equal(plan.minOuts.length, 0);
});

t('the ETH legs: one multicall, an exact-input Uniswap route kept by SwapRouter02 then unwrapped to the typed address, floor on both', async () => {
  if (!hasCast) return;
  const WST = '0x7f39C581F595B53c5cb19bD0b3f8dA6c935E2Ca0', WETH = '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2', USDC = '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48';
  const strip = (x) => x.slice(2).toLowerCase();
  for (const [key, token, dx, path] of [
    ['wsteth-eth', WST, 2n * 10n ** 18n, `0x${strip(WST)}000064${strip(WETH)}`],
    ['eth', DAI, 3000n * 10n ** 18n, `0x${strip(DAI)}000064${strip(USDC)}0001f4${strip(WETH)}`],
  ]) {
    const plan = await wm.stableExitPlan(key, TO, dx), floor = plan.swap.floor;
    assert.equal(plan.calls.length, 1);
    assert.equal(plan.calls[0].target, '0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45');
    assert.equal(plan.calls[0].token, token);
    assert.equal(plan.calls[0].amount, dx);
    const swap = cast('calldata', 'exactInput((bytes,address,uint256,uint256))', `(${path},0x0000000000000000000000000000000000000002,${dx},${floor})`);
    const unwrap = cast('calldata', 'unwrapWETH9(uint256,address)', String(floor), TO);
    assert.equal(plan.calls[0].data, cast('calldata', 'multicall(bytes[])', `[${swap},${unwrap}]`), key);
    assert.equal(plan.outTokens.length, 0);
    assert.ok(floor > 0n && floor < plan.swap.quoted && floor >= plan.swap.quoted * 995n / 1000n, 'the floor is the quote less 0.5%');
  }
  await assert.rejects(() => wm.stableExitPlan('wsteth-eth', TO, 60n * 10n ** 18n), /too thin for this much/);
});

t('a coin this page does not route is refused before anything is built', async () => {
  await assert.rejects(() => wm.stableExitPlan('usdx', TO, 10n ** 18n), /cannot be received here/);
});

after(() => { setTimeout(() => process.exit(process.exitCode || 0), 2500).unref?.(); });
