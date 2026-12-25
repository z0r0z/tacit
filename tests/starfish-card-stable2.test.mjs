// USDe and BOLD, in and out. Zap-in: the dropdown entries stay hidden while TacitV2StableZap2's address is the zero address and show once it is set, the price comes
// from that zap's own view, and a pool that holds little is refused with the way out. Zap-out (Withdraw as USDe or BOLD): the price line, the thin-pool refusal, and the
// wallet's calldata for each route checked against `cast calldata` (one Curve swap for USDe; two in one call list for BOLD, the second sized to the first's floor).
// Real card.js and card markup in jsdom, chain reads stubbed.
//   node --test tests/starfish-card-stable2.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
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
for (const k of ['document', 'location', 'history', 'localStorage', 'Event', 'CustomEvent', 'HTMLElement', 'URL']) {
  try { Object.defineProperty(globalThis, k, { value: window[k] ?? globalThis[k], configurable: true, writable: true }); } catch { /* already there */ }
}
globalThis.window = window;
globalThis.matchMedia = () => ({ matches: true, addEventListener() {} });
globalThis.requestAnimationFrame = (f) => setTimeout(f, 0);
globalThis.IntersectionObserver = class { observe() {} disconnect() {} };

const ZAP2 = '0x00000000000000000000000000000000000fa2a2';
const USDE = '0x4c9edd5852cd905f086c759e8383e09bff1e68b3', BOLD = '0x6440f144b7e50d6a8439336510312d2f54beb01d';
const DAI = '0x6b175474e89094c44da98b954eedeac495271d0f', USDC = '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48';
const USDE_POOL = '0xf36a4ba50c603204c3fc6d2da8b78a7b69cbc67d', BOLD_POOL = '0xefc6516323fbd28e80b85a497b65a86243a54b3e', POOL3 = '0xbebc44782c7db0a1a60cb6fe97d0b483032ff1c7';
let boldThin = false;   // a BOLD pool that slips hard beyond 1,000 USDC
const asked = [];   // every eth_call this stub answered: { to, sel, data }
const word = (n) => '0x' + BigInt(n).toString(16).padStart(64, '0');
const arg = (d, k) => BigInt('0x' + d.slice(10 + 64 * k, 10 + 64 * (k + 1)));
const E18 = 10n ** 18n;
// what the stub's pools say (DAI = 18 decimals, USDC = 6):
//   zap2.quote(USDe | BOLD, in): USDe pays 0.9990 DAI, BOLD (a little above a dollar) pays 1.0130 DAI
//   USDe pool get_dy(1, 0, dai): 0.9989 USDe per DAI, capped at 50 USDe (a pool that holds little)
//   3pool get_dy(0, 1, dai): 0.99986 USDC per DAI (6 decimals); BOLD pool get_dy(1, 0, usdc): 0.9850 BOLD per USDC (a flat rate, unless `boldThin`)
const poolHolds = { [DAI]: 65n * E18, [USDC]: 4_400_000n * 10n ** 6n };   // balanceOf(pool): the DAI the USDe pool holds, the USDC the BOLD pool holds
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
        const to = String(c.params[0].to).toLowerCase(), d = c.params[0].data, sel = d.slice(0, 10);
        asked.push({ to, sel, data: d });
        let v = 0n;
        if (sel === '0x8f79306e' && to === ZAP2) { const tok = '0x' + d.slice(34, 74).toLowerCase(), amt = arg(d, 1); v = tok === USDE ? amt * 9_990n / 10_000n : tok === BOLD ? amt * 10_130n / 10_000n : 0n; }
        else if (sel === '0x70a08231') v = poolHolds[to] ?? 0n;
        else if (sel === '0x5e0d443f' && to === USDE_POOL) { const dx = arg(d, 2), o = dx * 9_989n / 10_000n; v = o > 50n * E18 ? 50n * E18 : o; }
        else if (sel === '0x5e0d443f' && to === POOL3) v = arg(d, 2) / 10n ** 12n * 99_986n / 100_000n;
        else if (sel === '0x5e0d443f' && to === BOLD_POOL) { const dx = arg(d, 2), rate = boldThin && dx > 1_000n * 10n ** 6n ? 9_500n : 9_850n; v = dx * 10n ** 12n * rate / 10_000n; }
        return { jsonrpc: '2.0', id: c.id, result: word(v) };
      }
      return { jsonrpc: '2.0', id: c.id, result: '0x1' };
    });
    return json(Array.isArray(b) ? out : out[0]);
  }
  return json({});
};

(globalThis.__tacitV2 ||= {}).routeFetch = globalThis.fetch;
await import('../dapp/starfish/card.js');
await new Promise((r) => setTimeout(r, 1200));   // the card's first reads
const t = (name, fn) => test(name, async () => { try { await fn(); } catch (e) { console.error(`FAIL ${name}\n${String(e.message).split('\n').slice(0, 8).join('\n')}`); throw e; } });
const $ = (id) => document.getElementById(id);
const click = (el) => el.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
const type = (v) => { const el = $('sfc-amt'); el.value = v; el.dispatchEvent(new window.Event('input', { bubbles: true })); };
// until the rows under the amount have their price and stand still: a busy machine takes longer than a fixed wait
const settle = async () => { for (let was = null, k = 0; k < 40; k++) { await new Promise((r) => setTimeout(r, 300)); const now = $('sfc-line').textContent; if (k > 1 && now === was && !/Getting the/.test(now)) return; was = now; } };
const wm = await import('../dapp/starfish/wallet/starfish-v2-wallet.js');
wm.configureV2Wallet({
  chainId: 1,
  readEach: async (to, data) => [await globalThis.fetch('x', { body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_call', params: [{ to, data }, 'latest'] }) }).then((r) => r.json()).then((j) => j.result)],
  read: async (to, data) => (await (await globalThis.fetch('x', { body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_call', params: [{ to, data }, 'latest'] }) })).json()).result,
});
const cast = (...a) => execFileSync('cast', a, { encoding: 'utf8' }).trim();
const hasCast = (() => { try { execFileSync('cast', ['--version'], { stdio: 'ignore' }); return true; } catch { return false; } })();   // without foundry's `cast` the calldata checks are skipped
const TO = '0x' + 'ab'.repeat(20);

// ───────────── zap in ─────────────

t('USDe and BOLD are ways to pay for DAI, with their logos, and hidden while the zap is the zero address', () => {
  globalThis.__tacitV2.contracts = { stableZap2: '0x' + '00'.repeat(20) };   // the page ships with the deployed address; this is the not-yet-deployed case
  click(document.querySelector('[data-asset="dai"]'));
  assert.equal(document.querySelector('[data-asset="usdc"]').hidden, false, 'DAI is chosen, so its other ways to pay show');
  for (const k of ['usde', 'bold']) {
    const b = document.querySelector(`[data-asset="${k}"]`);
    assert.ok(b, `${k} entry`);
    assert.equal(b.querySelector('use').getAttribute('href'), `#tk-${k}`);
    assert.ok(document.getElementById(`tk-${k}`), `${k} logo symbol exists in the page`);
    assert.match(b.textContent, /Zapped into DAI/);
    assert.equal(b.hidden, true, `${k} is hidden while stableZap2 is unset`);
  }
});

t('with the zap set they show on Deposit of DAI, and the price comes from that zap', async () => {
  globalThis.__tacitV2.contracts = { stableZap2: ZAP2 };
  click(document.querySelector('[data-tab="withdraw"]'));
  click(document.querySelector('[data-tab="deposit"]'));
  click(document.querySelector('[data-asset="dai"]'));
  for (const k of ['usde', 'bold']) assert.equal(document.querySelector(`[data-asset="${k}"]`).hidden, false, `${k} shows`);
  asked.length = 0;
  click(document.querySelector('[data-asset="usde"]'));
  type('10');
  await settle();
  const text = document.body.textContent;
  assert.match(text, /You pay exactly 10 USDe/);
  assert.match(text, /You get ≈ 9\.\d+ DAI private/);
  assert.match(text, /1 USDe ≈ 0\.99\d+ DAI/);
  assert.ok(asked.some((x) => x.to === ZAP2 && x.sel === '0x8f79306e' && x.data.slice(34, 74).toLowerCase() === USDE.slice(2)), 'the zap2 view was asked for USDe');
});

t('BOLD is priced at its own rate, a little above a dollar', async () => {
  click(document.querySelector('[data-asset="bold"]'));
  type('10');
  await settle();
  const text = document.body.textContent;
  assert.match(text, /You pay exactly 10 BOLD/);
  assert.match(text, /1 BOLD ≈ 1\.01\d+ DAI/);
});

t('USDe beyond what its pool holds is refused with the way out, and BOLD (a deep pool) is not', async () => {
  click(document.querySelector('[data-asset="usde"]'));
  type('100');   // the stub's USDe pool holds 65 DAI: three quarters is 48
  await settle();
  assert.match(document.body.textContent, /The USDe pool holds little DAI right now/);
  assert.match(document.body.textContent, /Use USDC or USDT for more/);
  click(document.querySelector('[data-asset="bold"]'));
  type('100');
  await settle();
  assert.doesNotMatch(document.body.textContent, /pool holds little/);
});

t('leaving Deposit takes the row away; an unset zap hides them from it', async () => {
  click(document.querySelector('[data-tab="withdraw"]'));
  assert.equal($('sfc-pay').hidden, true);
  globalThis.__tacitV2.contracts = { stableZap2: '0x' + '00'.repeat(20) };
  click(document.querySelector('[data-tab="deposit"]'));
  assert.equal($('sfc-pay').hidden, false);
  for (const k of ['usde', 'bold']) assert.equal(document.querySelector(`[data-asset="${k}"]`).hidden, true);
});

// ───────────── zap out ─────────────

t('Withdraw offers DAI as USDe and as BOLD, and prices them', async () => {
  click(document.querySelector('[data-tab="withdraw"]'));
  click(document.querySelector('[data-asset="dai"]'));
  for (const k of ['usde', 'bold']) assert.ok(document.querySelector(`[data-out="${k}"]`), `${k} out button`);
  click(document.querySelector('[data-out="usde"]'));
  type('30');
  await settle();
  assert.match(document.body.textContent, /You get ≈ 2\d\.\d+ USDe/);
  click(document.querySelector('[data-out="bold"]'));
  type('1000');
  await settle();
  assert.match(document.body.textContent, /You get ≈ 9\d\d\.\d+ BOLD/);
  assert.match(document.body.textContent, /The swap is public/);
});

t('USDe out beyond the pool is too thin, and the card says how to get out', async () => {
  click(document.querySelector('[data-out="usde"]'));
  type('300');   // the stub's pool pays at most 50 USDe
  await settle();
  assert.match(document.body.textContent, /The USDe pool is too thin for that much right now/);
  assert.match(document.body.textContent, /receive USDC, USDT or DAI/);
  await assert.rejects(() => wm.stableExitPlan('usde', TO, 300n * E18), /too thin for this much/);
});

t('BOLD out is refused only when the rate at the full size is 2% worse than at a tenth of it, not for trading above a dollar', async () => {
  const flat = await wm.stableOutCheck('bold', 4_000n * E18);   // the stub's BOLD pool is flat at 0.985 BOLD per USDC below 5,000 USDC: above par per BOLD, but no slippage
  assert.equal(flat.thin, false, 'a premium over a dollar is not a thin pool');
  boldThin = true;   // the stub's rate falls to 0.95 above 1,000 USDC: 3.5% worse than at a tenth of the size
  const thin = await wm.stableOutCheck('bold', 4_000n * E18);
  assert.equal(thin.thin, true);
  await assert.rejects(() => wm.stableExitPlan('bold', TO, 4_000n * E18), /BOLD pool is too thin for this much/);
  boldThin = false;
});

// ---- the wallet's calldata, against `cast calldata`
t('USDe: one Curve exchange(1, 0, dx, floor) on the USDe/DAI pool, the output swept to the typed address', async () => {
  if (!hasCast) return;
  const dx = 40n * E18, plan = await wm.stableExitPlan('usde', TO, dx);
  assert.equal(plan.calls.length, 1);
  assert.equal(plan.calls[0].target, '0xF36a4BA50C603204c3FC6d2dA8b78A7b69CBC67d');
  assert.equal(plan.calls[0].token, '0x6B175474E89094C44Da98b954EedeAC495271d0F');
  assert.equal(plan.calls[0].amount, dx);
  assert.equal(plan.calls[0].push, false);
  const floor = plan.minOuts[0];
  assert.equal(plan.calls[0].data, cast('calldata', 'exchange(int128,int128,uint256,uint256)', '1', '0', String(dx), String(floor)));
  assert.deepEqual(plan.outTokens, ['0x4c9EDD5852cd905f086C759E8383e09bff1E68B3']);
  assert.ok(floor < plan.swap.quoted && floor >= plan.swap.quoted * 995n / 1000n, 'the floor is the quote less 0.5%');
});

t('BOLD: DAI to USDC on the 3pool then USDC to BOLD on its pool, the second sized to the first floor, USDC dust swept too', async () => {
  if (!hasCast) return;
  const dx = 1000n * E18, plan = await wm.stableExitPlan('bold', TO, dx);
  const usdcQuote = dx / 10n ** 12n * 99_986n / 100_000n, usdcIn = usdcQuote * 9_990n / 10_000n;   // the 3pool's quote less 10 basis points
  assert.equal(plan.calls.length, 2);
  assert.equal(plan.calls[0].target, '0xbEbc44782C7dB0a1A60Cb6fe97d0b483032FF1C7');
  assert.equal(plan.calls[0].token, '0x6B175474E89094C44Da98b954EedeAC495271d0F');
  assert.equal(plan.calls[0].amount, dx);
  assert.equal(plan.calls[0].data, cast('calldata', 'exchange(int128,int128,uint256,uint256)', '0', '1', String(dx), String(usdcIn)));
  const hop2 = usdcIn * 10n ** 12n * 9_850n / 10_000n, floor = hop2 * 9_960n / 10_000n;   // the BOLD pool's quote of that USDC, less 40 basis points
  assert.equal(plan.calls[1].target, '0xEFc6516323FbD28e80B85A497B65A86243a54B3E');
  assert.equal(plan.calls[1].token, '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48');
  assert.equal(plan.calls[1].amount, usdcIn);
  assert.equal(plan.calls[1].push, false);
  assert.equal(plan.calls[1].data, cast('calldata', 'exchange(int128,int128,uint256,uint256)', '1', '0', String(usdcIn), String(floor)));
  assert.deepEqual(plan.outTokens, ['0x6440f144b7e50D6a8439336510312d2F54beB01D', '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48']);
  assert.deepEqual(plan.minOuts, [floor, 1n]);   // an intent needs a floor above zero on every output
  assert.equal(plan.swap.floor, floor);
  assert.ok(floor * 10_000n >= hop2 * 9_959n, 'about 0.5% all in, 0.1% of it on the first hop');
});

after(() => { setTimeout(() => process.exit(process.exitCode || 0), 2500).unref?.(); });
