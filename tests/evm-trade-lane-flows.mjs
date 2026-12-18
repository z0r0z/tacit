#!/usr/bin/env node
// dapp/evm-trade-tile.js in a real browser against scripted venues, RPC and wallet: what the
// quote and the review dialog promise is what is sent — the reviewed floor rides as minOut, a
// price that falls below it asks first, a wallet rejection sends nothing, and the venues
// panel ranks what the quote ranked.
//   PLAYWRIGHT=<path to playwright-core> node tests/evm-trade-lane-flows.mjs
import { createServer } from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT || '/Users/z/zFi/node_modules/playwright-core');
const DAPP = new URL('../dapp/', import.meta.url).pathname;

function extractRootBlocks(css) {
  let out = '', idx = 0;
  while ((idx = css.indexOf(':root', idx)) !== -1) {
    const open = css.indexOf('{', idx);
    if (open === -1) break;
    let depth = 1, i = open + 1;
    while (i < css.length && depth > 0) { if (css[i] === '{') depth++; else if (css[i] === '}') depth--; i++; }
    out += css.slice(idx, i) + '\n';
    idx = i;
  }
  return out;
}
// The real market-page CSS (Bitcoin lane + the Ethereum lane's additions), real :root tokens.
const HARNESS = `<!doctype html><html><head><meta charset="utf-8"><style>${
  (() => { const h = readFileSync(join(DAPP, 'classic.html'), 'utf8'); const i = h.indexOf('/* ── Market page (btc-market.js)'); const j = h.indexOf('/* ── Shielded Send composer'); return extractRootBlocks(h) + 'body{font-family:monospace;background:#e8e0cc}' + h.slice(i, j); })()
}</style></head><body><section class="bm"><div class="bm-lane" data-lane="eth"><div id="host"></div></div></section>
<script type="module">
import { mountEvmTradeLane } from '/evm-trade-tile.js';
window.__mount = mountEvmTradeLane;
window.__ready = true;
</script></body></html>`;

const types = { '.js': 'text/javascript', '.html': 'text/html', '.png': 'image/png' };
const srv = createServer((req, res) => {
  const p = new URL(req.url, 'http://x').pathname;
  if (p === '/__harness.html') { res.writeHead(200, { 'content-type': 'text/html' }); return res.end(HARNESS); }
  const f = normalize(join(DAPP, p));
  if (!f.startsWith(DAPP) || !existsSync(f) || statSync(f).isDirectory()) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'content-type': types[extname(f)] || 'application/octet-stream', 'cache-control': 'no-store' });
  res.end(readFileSync(f));
});
await new Promise((resolve, reject) => {
  srv.once('error', reject);
  srv.listen(0, '127.0.0.1', resolve);
});
const BASE = `http://127.0.0.1:${srv.address().port}`;

// Installed into the page: scripted venues (a spot rate and a per-venue haircut), RPC and wallet.
const SETUP = () => {
  const E = 10n ** 18n;
  const W = window.__w = {
    calls: [], addr: null, connectFails: null, sendFails: null, receiptStatus: '0x1',
    ethBal: 2n * E, tacBal: 50_000n * E, allowance: 0n, gasPrice: 20n * 10n ** 9n,
    // TAC per ETH at spot; each venue pays this minus a haircut that grows with size.
    spotTacPerEth: 17_700n, haircutBps: { precision: 30n, 'tacit-amm': 60n }, impactPerEth: 50n, restingOrders: 0,
    freshDrift: 0n, // bps the re-quote falls by
    receipts: {}, board: [],
  };
  const rec = (name, args) => { W.calls.push({ name, args: JSON.parse(JSON.stringify(args, (k, v) => (typeof v === 'bigint' ? v.toString() : v))) }); };
  const outFor = (venue, dir, amountIn, driftBps = 0n) => {
    const haircut = W.haircutBps[venue];
    if (haircut == null) return null;
    const ethIn = dir === 'ETH_TO_TAC' ? amountIn : (amountIn / W.spotTacPerEth);
    const impact = (ethIn * W.impactPerEth) / E; // bps
    const bps = 10000n - haircut - impact - driftBps;
    const out = dir === 'ETH_TO_TAC' ? (amountIn * W.spotTacPerEth * bps) / 10000n : (amountIn * bps) / (W.spotTacPerEth * 10000n);
    // Precision's lens reports its fee in millionths, the AMM in basis points — as live
    return { venue, amountIn, amountOut: out, feeBps: venue === 'precision' ? haircut * 100n : haircut, tokenIn: '0x0', tokenOut: '0x1' };
  };
  const quoteAll = async ({ dir, amountIn, account }) => {
    if (W.quoteDelay) await new Promise((r) => setTimeout(r, W.quoteDelay));
    rec('quoteAll', { dir, amountIn, account, fresh: W.calls.some((c) => c.name === 'build') });
    const drift = W.calls.some((c) => c.name === 'build') ? W.freshDrift : 0n;
    const flipped = W.flipVenueAfterBuild && W.calls.some((c) => c.name === 'build');
    const ranked = ['precision', 'tacit-amm'].map((v) => outFor(v, dir, amountIn, drift)).filter(Boolean).sort((a, b) => (flipped ? (a.venue === 'tacit-amm' ? -1 : 1) : (a.amountOut > b.amountOut ? -1 : 1)));
    return { dir, amountIn, ranked, best: ranked[0] || null, precision: ranked.find((r) => r.venue === 'precision') || null, tacitAmm: ranked.find((r) => r.venue === 'tacit-amm') || null, boards: { restingOrders: W.restingOrders }, zquoter: null };
  };
  W.venues = {
    quoteAll,
    quotePrecision: async ({ dir, amountIn }) => { rec('quotePrecision', { dir, amountIn }); return outFor('precision', dir, amountIn); },
    quoteTacitAmm: async ({ dir, amountIn }) => outFor('tacit-amm', dir, amountIn),
    quoteZQuoter: async () => { rec('quoteZQuoter', {}); if (W.zq) return W.zq; throw new Error('NoRoute'); },
    build: ({ quote, dir, account, slippageBps, minOut }) => {
      rec('build', { venue: quote.venue, dir, account, slippageBps, minOut, amountOut: quote.amountOut });
      const ethIn = dir === 'ETH_TO_TAC';
      return { to: '0x' + 'ab'.repeat(20), data: '0x' + (ethIn ? '01' : '02') + quote.amountOut.toString(16).padStart(64, '0'), value: ethIn ? quote.amountIn : 0n, approval: ethIn ? null : { token: '0xA1313eb9f3A445606D9583bcAc3ebeB56a858279', spender: '0x' + (quote.venue === 'tacit-amm' ? 'ef' : 'cd').repeat(20), amount: quote.amountIn } };
    },
  };
  W.rpc = {
    call: async (to, data, block, o) => {
      rec('call', { to, sel: String(data).slice(0, 10), from: o?.from || null, value: o?.value || null });
      if (String(data).startsWith('0x70a08231')) return '0x' + W.tacBal.toString(16).padStart(64, '0');
      if (String(data).startsWith('0xdd62ed3e')) return '0x' + W.allowance.toString(16).padStart(64, '0');
      // the Swapboard (limit orders): nextId, getOrders(ids), initial(id) — rows are 11 words
      const w32 = (v) => BigInt(v).toString(16).padStart(64, '0');
      const a32 = (a) => String(a).toLowerCase().replace(/^0x/, '').padStart(64, '0');
      if (String(data).startsWith('0x2a58b330')) return '0x' + w32(W.board.length);
      if (String(data).startsWith('0x03652027')) {
        const h = String(data).slice(10 + 128), ids = (h.match(/.{64}/g) || []).map((x) => Number(BigInt('0x' + x)));
        let out = w32(32) + w32(ids.length);
        for (const id of ids) { const o = W.board[id]; out += o ? a32(o.maker) + w32(o.live === 0 ? 0 : 1) + w32(o.partial === false ? 0 : 1) + w32(o.exp || 0) + w32(0) + w32(0) + a32(o.cp || '0x0') + a32(o.tA) + w32(o.aA) + a32(o.tB) + w32(o.aB) : '0'.repeat(64 * 11); }
        return '0x' + out;
      }
      if (String(data).startsWith('0xf325beda')) { // quoteFill(id, pay) -> (get, pay), floored like the board
        const o = W.board[Number(BigInt('0x' + String(data).slice(10, 74)))], pay = BigInt('0x' + String(data).slice(74, 138));
        if (W.quoteFails || !o) return '0x';
        const quotedPay = pay + (W.fillAdjustment ?? 0n);
        const get = (quotedPay * BigInt(o.aA)) / BigInt(o.aB);
        if (W.holdNextFillQuote) {
          W.holdNextFillQuote = false;
          await new Promise(resolve => { W.releaseFillQuote = resolve; });
        }
        return '0x' + w32(get) + w32(quotedPay);
      }
      if (String(data).startsWith('0x878ea250')) { const o = W.board[Number(BigInt('0x' + String(data).slice(10, 74)))]; return '0x' + w32(o?.initialB ?? o?.aB ?? 0); }
      if (W.simFails) throw Object.assign(new Error(W.simFails), { data: W.simData || null });
      return '0x';
    },
    getBalance: async () => W.ethBal,
    gasPrice: async () => W.gasPrice,
    receipt: async (hash) => (W.pending ? null : (W.receipts[hash] || { status: W.receiptStatus, logs: W.logs || [] })),
  };
  W.wallet = {
    address: () => W.addr,
    connect: async () => { rec('connect', {}); if (W.connectFails) throw new Error(W.connectFails); W.addr = '0x' + '11'.repeat(20); },
    sendTx: async (tx) => { rec('sendTx', tx); if (W.sendFails) throw W.sendFails; const h = '0x' + (W.calls.length).toString(16).padStart(64, '0'); return h; },
    market: { markUnit: () => W.markUnit ?? 250, btcUsd: () => 100_000, iconHtml: () => '<b>T</b>' },
    txUrl: (h) => 'https://etherscan.io/tx/' + h,
    venues: W.venues, rpc: W.rpc, ethUsd: () => 4000,
  };
};

let passed = 0;
const systemChrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
  || (existsSync(systemChrome) ? systemChrome : undefined);
const b = await chromium.launch(executablePath ? { executablePath } : {});
async function fresh() {
  const page = await b.newPage({ viewport: { width: Number(process.env.W || 1100), height: 900 } });
  const errs = [];
  page.on('pageerror', (e) => errs.push(e.message));
  await page.goto(`${BASE}/__harness.html`);
  await page.waitForFunction(() => window.__ready);
  await page.evaluate(SETUP);
  page.errs = errs;
  return page;
}
const mount = (page) => page.evaluate(() => { window.__ctl = window.__mount(document.getElementById('host'), window.__w.wallet); });
const settle = (page, ms = 150) => page.waitForTimeout(ms);
const calls = (page, name) => page.evaluate((n) => window.__w.calls.filter((c) => !n || c.name === n), name);
const shot = async (page, n) => { if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${n}.png`, fullPage: true }); };
async function waitModal(page, re, timeout = 8000) {
  await page.waitForFunction((src) => new RegExp(src).test(document.querySelector('.bm-modal')?.textContent || ''), re.source, { timeout });
  return page.textContent('.bm-modal');
}
// The dialog's confirm button ignores clicks for its first 600 ms (a second Enter or tap right
// after it opens must not confirm); a person reading the review takes longer than that.
async function clickPrimary(page) { await page.waitForTimeout(650); await page.click('.bm-modal .bm-mfoot .bm-go'); }
async function typeAmount(page, v) { await page.fill('[data-k=eamount]', v); await page.waitForTimeout(450); }

async function test(name, fn) {
  const page = await fresh();
  try {
    await fn(page);
    assert.deepEqual(page.errs, [], 'no page errors');
    passed++; console.log(`  ok   ${name}`);
  } catch (e) {
    process.exitCode = 1;
    console.log(`  FAIL ${name}\n       ${String(e.message).split('\n').join('\n       ')}`);
    await shot(page, 'fail-' + name.replace(/\W+/g, '-').slice(0, 40));
  } finally { await page.close(); }
}

await test('spot price and venues show before any amount; a quote names what you get, the floor, the price, its impact and the route', async (page) => {
  await mount(page); await settle(page, 300);
  assert.match(await page.textContent('[data-k=espot]'), /1 TAC ≈ .* ETH.*1 ETH ≈ 17,6\d\d TAC/s);
  assert.match(await page.textContent('[data-k=evenues]'), /Precision.*1 ETH ≈ 17,6\d\d TAC.*Enter an amount to compare/s);
  assert.equal(await page.textContent('[data-k=ego]'), 'Enter an amount');
  await typeAmount(page, '1');
  const q = await page.textContent('[data-k=equote]');
  assert.match(q, /You get17,5\d\d TAC/);
  assert.match(q, /At least17,4\d\d TAC after 0.5% slippage/);
  assert.match(q, /Price1 TAC = .* ETH .*1 ETH = 17,5\d\d TAC/);
  assert.match(q, /Price impact0\.5\d%/); // 50 bps per ETH on top of the probe's own
  assert.match(q, /RoutePrecision 0.30% fee/);
  assert.match(q, /Network fee≈ 0\.0044 ETH/);
  assert.match(q, /On Bitcoin the last trade was 250 sats per TAC \(\$0\.25\)/);
  const v = await page.textContent('[data-k=evenues]');
  assert.match(v, /bestPrecision17,5\d\d0\.30%Tacit AMM17,5\d\d0\.60%zQuoterno routeOrder boardsno resting orders/s);
  // an aggregator quote that pays more is shown as a comparison with a link to fill it on
  // zSwap — this page cannot send through it, so it is never the route
  await page.evaluate(() => { window.__w.zq = { venue: 'zquoter', status: 'ok', amountIn: 10n ** 18n, amountOut: 18_000n * 10n ** 18n, feeBps: 5n }; });
  await typeAmount(page, '1.0');
  const withZ = await page.textContent('[data-k=equote]');
  assert.match(withZ, /You get17,5\d\d TAC.*RoutePrecision 0\.30% fee/s);
  assert.match(withZ, /zQuoter quotes 18,000 TAC for this — more than the routes this page sends through\. Fill it on zSwap/);
  assert.equal(await page.getAttribute('[data-k=equote] a', 'href'), 'https://zswap.wei.limo/#token=ETH&out=0xA1313eb9f3A445606D9583bcAc3ebeB56a858279&amount=1.0');
  const venuesZ = await page.textContent('[data-k=evenues]');
  assert.match(venuesZ, /bestPrecision17,5\d\d0\.30%Tacit AMM17,5\d\d0\.60%zQuoter18,000 fill on zSwap ↗0\.05%/);
  assert.doesNotMatch(venuesZ, /bestzQuoter/);
  // not connected: the quote shows, the button offers to connect
  assert.equal(await page.textContent('[data-k=ego]'), 'Connect wallet');
  assert.equal(await page.isDisabled('[data-k=ego]'), false);
  await shot(page, 'eth-quote');
});

await test('connect shows the address and balances; chips fill 25/50/Max and Max keeps the network fee back', async (page) => {
  await mount(page); await settle(page, 300);
  await page.click('[data-act=econnect]'); await settle(page, 300);
  assert.match(await page.textContent('[data-k=ebal]'), /Balance: 2 ETH · 0x1111…1111/);
  const chips = await page.$$eval('[data-k=echips] button', (bs) => bs.map((x) => [x.textContent, x.dataset.v]));
  assert.deepEqual(chips.map((c) => c[0]), ['25%', '50%', 'Max']);
  // reserve = 220k gas × 20 gwei × 1.5 = 0.0066 ETH
  assert.equal(chips[2][1], '1.9934');
  assert.equal(chips[0][1], '0.49835');
  await page.click('[data-act=echip]:nth-child(3)'); await settle(page, 450);
  assert.equal(await page.inputValue('[data-k=eamount]'), '1.9934');
  assert.equal(await page.textContent('[data-k=ego]'), 'Review buy');
  // sell side reads the TAC balance
  await page.click('[data-act=eside][data-v=sell]'); await settle(page, 300);
  assert.match(await page.textContent('[data-k=ebal]'), /Balance: 50,000 TAC/);
  assert.equal(await page.textContent('[data-k=elabel]'), 'You sell');
  assert.equal(await page.inputValue('[data-k=eamount]'), '');
});

await test('more than the balance, or no ETH left for the fee, cannot be reviewed', async (page) => {
  await mount(page); await settle(page, 300);
  await page.click('[data-act=econnect]'); await settle(page, 300);
  await typeAmount(page, '3');
  assert.equal(await page.textContent('[data-k=ego]'), 'Not enough ETH');
  assert.equal(await page.isDisabled('[data-k=ego]'), true);
  await typeAmount(page, '1.999');
  assert.equal(await page.textContent('[data-k=ego]'), 'Not enough ETH for the network fee');
  await page.click('[data-act=eside][data-v=sell]'); await settle(page);
  await typeAmount(page, '60000');
  assert.equal(await page.textContent('[data-k=ego]'), 'Not enough TAC');
});

await test('buy: the review is what is sent — ETH as value, no approval, the reviewed floor as minOut, then the receipt\'s TAC', async (page) => {
  await mount(page); await settle(page, 300);
  await page.click('[data-act=econnect]'); await settle(page, 300);
  await typeAmount(page, '0.5');
  await page.click('[data-k=ego]');
  const m = await waitModal(page, /Buy 8,80\d TAC/);
  assert.match(m, /You pay0\.5 ETH \$2,000\.00/);
  assert.match(m, /At least8,7\d\d TAC or the swap reverts/);
  assert.match(m, /RoutePrecision on Ethereum/);
  assert.match(m, /Confirm in your wallet.*Confirming on Ethereum/s);
  const floor = (await page.textContent('.bm-modal')).match(/At least([\d,]+) TAC/)[1];
  await page.evaluate(() => { const W = window.__w; W.logs = [{ address: '0xA1313eb9f3A445606D9583bcAc3ebeB56a858279', topics: ['0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef', '0x' + '0'.repeat(64), '0x' + '11'.repeat(20).padStart(64, '0')], data: '0x' + (8765n * 10n ** 18n).toString(16).padStart(64, '0') }]; });
  await clickPrimary(page);
  await waitModal(page, /Bought 8,765 TAC/);
  const sends = await calls(page, 'sendTx');
  assert.equal(sends.length, 1, 'one transaction, no approval for ETH in');
  assert.equal(sends[0].args.value, '0x' + (5n * 10n ** 17n).toString(16));
  assert.equal(sends[0].args.from, '0x' + '11'.repeat(20));
  const builds = await calls(page, 'build');
  const last = builds[builds.length - 1].args;
  assert.equal(fmt(BigInt(last.minOut)), floor.replace(/,/g, ''), 'the floor shown is the floor built');
  // the simulate call carried the sender and the value
  const sims = (await calls(page, 'call')).filter((c) => c.args.from);
  assert.equal(sims.length, 1); assert.equal(sims[0].args.value, sends[0].args.value);
  assert.match(await page.textContent('.bm-modal'), /View on Etherscan/);
  assert.equal(await page.inputValue('[data-k=eamount]'), '');
  await shot(page, 'eth-bought');
});
function fmt(v) { return Math.round(Number(v) / 1e18).toString(); }

await test('sell: an allowance is granted first when short, then the swap; both are steps the user can follow', async (page) => {
  await mount(page); await settle(page, 300);
  await page.click('[data-act=econnect]'); await settle(page, 300);
  await page.click('[data-act=eside][data-v=sell]'); await settle(page);
  await typeAmount(page, '1000');
  await page.click('[data-k=ego]');
  const m = await waitModal(page, /Sell 1,000 TAC/);
  assert.match(m, /Allow the venue to take your TACskipped if already allowed/);
  assert.match(m, /two transactions the first time/);
  await clickPrimary(page);
  await waitModal(page, /Sold 1,000 TAC/);
  const sends = await calls(page, 'sendTx');
  assert.equal(sends.length, 2);
  assert.match(sends[0].args.data, /^0x095ea7b3/, 'approve first');
  assert.equal(sends[0].args.to, '0xA1313eb9f3A445606D9583bcAc3ebeB56a858279');
  assert.equal(sends[1].args.value, undefined);
  assert.match(await page.textContent('.bm-modal'), /Allow the venue to take your TAC.*Confirm in your wallet.*Confirming on Ethereum/s);
  // enough allowance already: one transaction
  await page.evaluate(() => { window.__w.allowance = 10n ** 30n; window.__w.calls = []; });
  await clickPrimary(page); await settle(page);
  await typeAmount(page, '10');
  await page.click('[data-k=ego]'); await waitModal(page, /Sell 10 TAC/);
  await clickPrimary(page);
  await waitModal(page, /Sold 10 TAC/);
  assert.equal((await calls(page, 'sendTx')).length, 1);
  assert.match(await page.textContent('.bm-modal'), /already allowed/);
});

await test('a re-quote that falls below the reviewed floor asks first; stopping sends nothing, continuing uses the new floor', async (page) => {
  await mount(page); await settle(page, 300);
  await page.click('[data-act=econnect]'); await settle(page, 300);
  await page.evaluate(() => { window.__w.freshDrift = 200n; });
  await typeAmount(page, '0.1');
  await page.click('[data-k=ego]'); await waitModal(page, /Buy 1,7\d\d TAC/);
  await clickPrimary(page);
  const m = await waitModal(page, /The price moved/);
  assert.match(m, /You were shown≈ 1,7\d\d TAC.*It is now≈ 1,7\d\d TAC/s);
  assert.match(m, /Nothing has been sent/);
  await page.click('.bm-modal .bm-mfoot button:not(.bm-go)');
  await waitModal(page, /Nothing sent/);
  assert.equal((await calls(page, 'sendTx')).length, 0);
  await clickPrimary(page); await settle(page);
  // the page's quote was refreshed to the lower price
  assert.match(await page.textContent('[data-k=equote]'), /You get1,7\d\d TAC/);
  // continue path
  await page.click('[data-k=ego]'); await waitModal(page, /Buy 1,7\d\d TAC/);
  await page.evaluate(() => { window.__w.freshDrift = 400n; });
  await clickPrimary(page);
  await waitModal(page, /The price moved/);
  const shownNew = (await page.textContent('.bm-modal')).match(/It is now≈ ([\d,]+) TAC at least ([\d,]+)/);
  await clickPrimary(page);
  await waitModal(page, /Bought/);
  const builds = await calls(page, 'build');
  const last = builds[builds.length - 1].args;
  assert.equal(fmt(BigInt(last.minOut)), shownNew[2].replace(/,/g, ''), 'the accepted floor is what was built');
  assert.equal((await calls(page, 'sendTx')).length, 1);
});

await test('a changed amount or side cannot be reviewed until its own quote lands', async (page) => {
  await mount(page); await settle(page, 300);
  await page.click('[data-act=econnect]'); await settle(page, 300);
  await typeAmount(page, '0.5');
  assert.equal(await page.textContent('[data-k=ego]'), 'Review buy');
  await page.fill('[data-k=eamount]', '1.5');
  assert.equal(await page.textContent('[data-k=ego]'), 'Finding the best price…', 'the 0.5 quote does not answer for 1.5');
  assert.equal(await page.isDisabled('[data-k=ego]'), true);
  assert.match(await page.textContent('[data-k=equote]'), /Finding the best price/, 'no figures for another amount are shown');
  await settle(page, 700);
  assert.equal(await page.textContent('[data-k=ego]'), 'Review buy');
  await page.click('[data-k=ego]');
  const m = await waitModal(page, /Buy 2\d,\d{3} TAC/);
  assert.match(m, /You pay1\.5 ETH/);
  await page.keyboard.press('Escape');
  // a quote still in flight when the side flips does not answer for the other side
  await page.evaluate(() => { window.__w.quoteDelay = 900; });
  await typeAmount(page, '1');
  await page.click('[data-act=eside][data-v=sell]');
  await page.fill('[data-k=eamount]', '5000');
  await settle(page, 1200);
  await page.evaluate(() => { window.__w.quoteDelay = 0; });
  await page.fill('[data-k=eamount]', '5001');
  assert.equal(await page.textContent('[data-k=ego]'), 'Finding the best price…');
});

await test('a finished or failed swap dialog closes with Escape', async (page) => {
  await mount(page); await settle(page, 300);
  await page.click('[data-act=econnect]'); await settle(page, 300);
  await typeAmount(page, '0.2');
  await page.click('[data-k=ego]'); await waitModal(page, /Buy/);
  await clickPrimary(page);
  await waitModal(page, /Bought/);
  await page.keyboard.press('Escape'); await settle(page, 100);
  assert.equal(await page.$('.bm-modal'), null, 'Escape closes the result');
  await page.evaluate(() => { window.__w.sendFails = Object.assign(new Error('denied'), { code: 4001 }); });
  await typeAmount(page, '0.2');
  await page.click('[data-k=ego]'); await waitModal(page, /Buy/);
  await clickPrimary(page);
  await waitModal(page, /Nothing sent/);
  await page.keyboard.press('Escape'); await settle(page, 100);
  assert.equal(await page.$('.bm-modal'), null, 'Escape closes the failure too');
  // while the swap is running, Escape does nothing
  await page.evaluate(() => { window.__w.sendFails = null; window.__w.pending = true; });
  await typeAmount(page, '0.2');
  await page.click('[data-k=ego]'); await waitModal(page, /Buy/);
  await clickPrimary(page);
  await waitModal(page, /Confirming on Ethereum/); await settle(page, 200);
  await page.keyboard.press('Escape'); await settle(page, 100);
  assert.ok(await page.$('.bm-modal'), 'a swap in flight keeps its dialog');
});

await test('sell: if the winning venue changes after the allowance, the new venue is allowed too', async (page) => {
  await mount(page); await settle(page, 300);
  await page.click('[data-act=econnect]'); await settle(page, 300);
  await page.click('[data-act=eside][data-v=sell]'); await settle(page);
  await page.evaluate(() => { window.__w.flipVenueAfterBuild = true; });
  await typeAmount(page, '1000');
  await page.click('[data-k=ego]'); await waitModal(page, /Sell 1,000 TAC/);
  await clickPrimary(page);
  await waitModal(page, /Sold 1,000 TAC|Nothing sent|Swap failed/);
  const sends = await calls(page, 'sendTx');
  const spenders = sends.filter((c) => /^0x095ea7b3/.test(c.args.data)).map((c) => '0x' + c.args.data.slice(10 + 24, 10 + 64));
  assert.deepEqual(spenders, ['0x' + 'cd'.repeat(20), '0x' + 'ef'.repeat(20)], 'each venue the swap went to was allowed before it ran');
  assert.equal(sends.length, 3);
});

await test('selling TAC with no ETH for the network fee cannot be reviewed', async (page) => {
  await page.evaluate(() => { window.__w.ethBal = 0n; });
  await mount(page); await settle(page, 300);
  await page.click('[data-act=econnect]'); await settle(page, 300);
  await page.click('[data-act=eside][data-v=sell]'); await settle(page);
  await typeAmount(page, '100');
  assert.equal(await page.textContent('[data-k=ego]'), 'Not enough ETH for the network fee');
  assert.equal(await page.isDisabled('[data-k=ego]'), true);
});

await test('a zQuoter quote above the pools does not change the route: the review names the pool and the swap runs on it', async (page) => {
  await mount(page); await settle(page, 300);
  await page.click('[data-act=econnect]'); await settle(page, 300);
  await page.evaluate(() => { window.__w.zq = { venue: 'zquoter', status: 'ok', amountIn: 5n * 10n ** 17n, amountOut: 9_000n * 10n ** 18n, feeBps: 5n }; });
  await typeAmount(page, '0.5');
  await page.click('[data-k=ego]');
  const m = await waitModal(page, /Buy 8,\d{3} TAC/);
  assert.match(m, /RoutePrecision on Ethereum/);
  await clickPrimary(page);
  await waitModal(page, /Bought/);
  assert.doesNotMatch(await page.textContent('.bm-modal'), /The price moved/);
  const builds = await calls(page, 'build');
  assert.ok(builds.every((c) => c.args.venue === 'precision'), 'every build is for the venue the review named');
  assert.equal((await calls(page, 'sendTx')).length, 1);
});

await test('a second Enter right after the review opens does not send the swap', async (page) => {
  await mount(page); await settle(page, 300);
  await page.click('[data-act=econnect]'); await settle(page, 300);
  await typeAmount(page, '0.2');
  await page.focus('[data-k=eamount]');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await settle(page, 400);
  assert.equal((await page.$$('.bm-modal')).length, 1, 'one review dialog');
  assert.match(await page.textContent('.bm-modal'), /Buy .* TAC/);
  assert.equal((await calls(page, 'sendTx')).length, 0, 'nothing was sent');
  await settle(page, 500);
  await clickPrimary(page);
  await waitModal(page, /Bought/);
  assert.equal((await calls(page, 'sendTx')).length, 1);
});

await test('only one swap review is open at a time, even from the keyboard behind it', async (page) => {
  await mount(page); await settle(page, 300);
  await page.click('[data-act=econnect]'); await settle(page, 300);
  await typeAmount(page, '0.2');
  await page.focus('[data-k=eamount]');
  await page.keyboard.press('Enter'); await settle(page, 300);
  assert.equal((await page.$$('.bm-modal')).length, 1);
  await page.focus('[data-k=eamount]');
  await page.keyboard.press('Enter'); await settle(page, 300);
  assert.equal((await page.$$('.bm-modal')).length, 1, 'a second Enter behind the dialog opens nothing');
  await page.keyboard.press('Escape'); await settle(page, 100);
  assert.equal((await page.$$('.bm-modal')).length, 0);
  await page.focus('[data-k=eamount]'); await page.keyboard.press('Enter'); await settle(page, 300);
  assert.equal((await page.$$('.bm-modal')).length, 1, 'closing it frees the ticket again');
});

await test('closing the swap review returns the keyboard to where it was', async (page) => {
  await mount(page); await settle(page, 300);
  await page.click('[data-act=econnect]'); await settle(page, 300);
  await typeAmount(page, '0.2');
  await page.focus('[data-k=eamount]');
  await page.keyboard.press('Enter'); await settle(page, 300);
  assert.equal(await page.evaluate(() => document.activeElement?.closest('.bm-modal') ? 'dialog' : 'page'), 'dialog');
  await page.keyboard.press('Escape'); await settle(page, 100);
  assert.equal(await page.evaluate(() => document.activeElement?.dataset?.k), 'eamount', 'focus is back in the amount box');
});

await test('a wallet rejection sends nothing and says so plainly; a failing simulation never reaches the wallet', async (page) => {
  await mount(page); await settle(page, 300);
  await page.click('[data-act=econnect]'); await settle(page, 300);
  await typeAmount(page, '0.2');
  await page.evaluate(() => { window.__w.sendFails = Object.assign(new Error('MetaMask Tx Signature: User denied transaction signature.'), { code: 4001 }); });
  await page.click('[data-k=ego]'); await waitModal(page, /Buy/);
  await clickPrimary(page);
  const m = await waitModal(page, /Nothing sent/);
  assert.match(m, /Cancelled in your wallet — nothing was sent/);
  assert.doesNotMatch(m, /MetaMask/);
  await clickPrimary(page); await settle(page);
  assert.equal(await page.inputValue('[data-k=eamount]'), '0.2', 'the amount stays for a retry');
  await page.evaluate(() => { window.__w.sendFails = null; window.__w.simFails = 'execution reverted'; window.__w.simData = '0x08c379a0' + '20'.padStart(64, '0') + '0e'.padStart(64, '0') + '546f6f206c6974746c65206f7574'.padEnd(64, '0'); window.__w.calls = []; });
  await page.click('[data-k=ego]'); await waitModal(page, /Buy/);
  await clickPrimary(page);
  const m2 = await waitModal(page, /Nothing sent/);
  assert.match(m2, /It would fail: Too little out/);
  assert.equal((await calls(page, 'sendTx')).length, 0);
});

await test('a trade that moves the price past 10% must be acknowledged before review; past 3% it is called out', async (page) => {
  await mount(page); await settle(page, 300);
  await page.evaluate(() => { window.__w.ethBal = 100n * 10n ** 18n; window.__w.impactPerEth = 100n; });
  await page.click('[data-act=econnect]'); await settle(page, 300);
  await typeAmount(page, '4');
  assert.match(await page.textContent('[data-k=equote]'), /Price impact4\.0\d%.*A large trade for this pool/s);
  assert.equal(await page.textContent('[data-k=ego]'), 'Review buy');
  await typeAmount(page, '12');
  assert.match(await page.textContent('[data-k=equote]'), /Price impact12\.0\d%.*I understand I'm trading well off the market price/s);
  assert.equal(await page.textContent('[data-k=ego]'), 'Confirm the price impact above');
  assert.equal(await page.isDisabled('[data-k=ego]'), true);
  await page.check('[data-act=eack]'); await settle(page);
  assert.equal(await page.textContent('[data-k=ego]'), 'Review buy');
  await typeAmount(page, '13');
  assert.equal(await page.isDisabled('[data-k=ego]'), true, 'a changed amount needs a fresh acknowledgement');
});

await test('slippage changes the floor; the choice is remembered; typing survives a background re-quote', async (page) => {
  await mount(page); await settle(page, 300);
  await typeAmount(page, '1');
  assert.match(await page.textContent('[data-k=equote]'), /after 0.5% slippage/);
  await page.click('[data-k=eopts-sum]'); await page.selectOption('[data-act=eslip]', '300'); await settle(page);
  assert.match(await page.textContent('[data-k=equote]'), /At least17,0\d\d TAC after 3% slippage/);
  assert.match(await page.textContent('[data-k=eopts-sum]'), /Slippage 3%/);
  await page.focus('[data-k=eamount]');
  await page.evaluate(() => window.__ctl.refresh()); await settle(page, 400);
  assert.equal(await page.inputValue('[data-k=eamount]'), '1');
  assert.equal(await page.evaluate(() => document.activeElement?.dataset.k), 'eamount');
  // a second mount on the same host reuses the lane instead of wiping the typed amount
  await mount(page); await settle(page);
  assert.equal(await page.inputValue('[data-k=eamount]'), '1');
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('tacit-eth-lane-v1')).slippageBps), 300);
});

await test('no route: says so and points at resting board orders; a connect failure is a toast, not a stuck button', async (page) => {
  await mount(page); await settle(page, 300);
  await page.evaluate(() => { const W = window.__w; W.haircutBps = {}; W.restingOrders = 2; });
  await typeAmount(page, '1');
  const q = await page.textContent('[data-k=equote]');
  assert.match(q, /No venue can fill this amount right now/);
  assert.match(q, /2 resting orders on zSwap's boards may — fill there/);
  assert.equal(await page.getAttribute('[data-k=equote] a', 'href'), 'https://zswap.wei.limo/#token=ETH&out=0xA1313eb9f3A445606D9583bcAc3ebeB56a858279&amount=1');
  await page.evaluate(() => { window.__w.connectFails = 'no Ethereum wallet detected — install MetaMask'; });
  await page.click('[data-k=ego]'); await settle(page, 300);
  assert.equal(await page.textContent('[data-k=ego]'), 'Connect wallet');
  assert.equal(await page.isDisabled('[data-k=ego]'), false);
});

const TAC_ADDR = '0xA1313eb9f3A445606D9583bcAc3ebeB56a858279', WETH_ADDR = '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2';
const ZROUTER_ADDR = '0x000000000000FB114709235f1ccBFfb925F600e4', SWAPBOARD_ADDR = '0x000000dA7bb4B2A9E3e80e9A4D4157E26CA6189b';
const toLimit = async (page) => { await page.click('[data-act=emode][data-v=limit]'); await settle(page, 300); };
const connectIt = async (page) => { await page.click('[data-act=econnect]'); await settle(page, 300); };

await test('limit mode: the ticket asks for a price, prefilled at the market, with chips; the board replaces the venues; nothing is quoted', async (page) => {
  await mount(page); await settle(page, 300);
  await page.evaluate(() => { const E = 10n ** 18n; window.__w.board = [
    { maker: '0x' + '22'.repeat(20), tA: '0xA1313eb9f3A445606D9583bcAc3ebeB56a858279', aA: 1000n * E, tB: '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2', aB: 2n * 10n ** 17n },
    { maker: '0x' + '33'.repeat(20), tA: '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2', aA: 10n ** 17n, tB: '0xA1313eb9f3A445606D9583bcAc3ebeB56a858279', aB: 4000n * E },
    { maker: '0x' + '44'.repeat(20), tA: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48', aA: 1400000n, tB: '0xA1313eb9f3A445606D9583bcAc3ebeB56a858279', aB: 14n * E },
  ]; });
  await toLimit(page);
  assert.equal(await page.getAttribute('[data-k=eticket]', 'data-mode'), 'limit');
  assert.equal(await page.isHidden('[data-k=elimit]'), false);
  const price = await page.inputValue('[data-k=eprice]');
  assert.match(price, /^0\.0000\d+$/, 'prefilled with the market price: ' + price);
  assert.match(await page.textContent('[data-k=epricehint]'), /^Market ≈ .* ETH per TAC$/);
  await page.fill('[data-k=eamount]', '1000'); await settle(page, 150);
  assert.match(await page.textContent('[data-k=epricehint]'), /Market ≈ .* ETH per TAC · yours is (at market|0\.\d% (better|worse))/);
  await page.fill('[data-k=eamount]', '');
  // buying: a better price is a lower one; selling: a higher one
  assert.deepEqual(await page.$$eval('[data-k=epricechips] button', (bs) => bs.map((x) => x.textContent)), ['Market', '−1%', '−5%', '−10%']);
  await page.click('[data-act=eside][data-v=sell]'); await settle(page, 200);
  assert.deepEqual(await page.$$eval('[data-k=epricechips] button', (bs) => bs.map((x) => x.textContent)), ['Market', '+1%', '+5%', '+10%']);
  await page.click('[data-act=eside][data-v=buy]'); await settle(page, 200);
  // the board: the TAC/ETH orders, asks over bids, the USDC one is not a TAC/ETH order
  const board = await page.textContent('[data-k=evenues]');
  assert.match(board, /Selling TAC.*0\.0002.*1,000.*0\.2.*Buying TAC.*0\.000025.*4,000.*0\.1/s);
  assert.doesNotMatch(board, /1\.4|14/);
  assert.equal((await calls(page, 'quoteAll')).length, 0, 'limit mode asks no venue for a market quote');
  assert.equal(await page.textContent('[data-k=ego]'), 'Enter an amount');
  // the open-orders panel is there, asking to connect
  assert.match(await page.textContent('[data-k=eorders]'), /Your open orders.*Connect an Ethereum wallet/s);
  // back to market: the venues return and the choice is remembered
  await page.click('[data-act=emode][data-v=market]'); await settle(page, 300);
  assert.match(await page.textContent('[data-k=evenues]'), /Precision/);
  assert.equal(await page.isHidden('[data-k=elimit]'), true);
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('tacit-eth-lane-v1')).mode), 'market');
});

await test('limit sell: allowance first, then one router call that escrows the TAC with the typed price; the order then shows under Your open orders', async (page) => {
  await mount(page); await settle(page, 300);
  await toLimit(page); await connectIt(page);
  await page.click('[data-act=eside][data-v=sell]'); await settle(page, 200);
  await page.fill('[data-k=eprice]', '0.0001');
  await page.fill('[data-k=eamount]', '1000'); await settle(page, 200);
  const q = await page.textContent('[data-k=equote]');
  assert.match(q, /You get, once filled0\.1 ETH/);
  assert.match(q, /Price1 TAC = 0\.0001 ETH/);
  assert.match(q, /Locked until filled1,000 TAC/);
  assert.match(q, /paid in WETH|buyer pays in WETH/);
  assert.equal(await page.textContent('[data-k=ego]'), 'Review limit sell');
  await page.click('[data-k=ego]');
  const rev = await waitModal(page, /Place limit order/);
  assert.match(rev, /Sell 1,000 TAC at a limit/);
  assert.match(rev, /You lock1,000 TAC/);
  assert.match(rev, /You get, once filled0\.1 ETH paid as WETH/);
  assert.match(rev, /Rests for7 days partial fills allowed/);
  assert.match(rev, /Allow the order router to take your TAC/);
  await clickPrimary(page);
  await waitModal(page, /Limit order placed/);
  const sent = await calls(page, 'sendTx');
  assert.equal(sent.length, 2);
  assert.equal(sent[0].args.to.toLowerCase(), TAC_ADDR.toLowerCase());
  assert.ok(sent[0].args.data.startsWith('0x095ea7b3'), 'approve');
  assert.equal(sent[1].args.to, ZROUTER_ADDR);
  assert.ok(sent[1].args.data.startsWith('0xac9650d8'), 'router multicall');
  assert.ok(!sent[1].args.value, 'no ETH sent for a TAC order');
  const d = sent[1].args.data.toLowerCase();
  assert.ok(d.includes(SWAPBOARD_ADDR.slice(2).toLowerCase()), 'names the Swapboard');
  assert.ok(d.includes((1000n * 10n ** 18n).toString(16).padStart(64, '0')), 'escrows 1,000 TAC');
  assert.ok(d.includes((10n ** 17n).toString(16).padStart(64, '0')), 'asks 0.1 ETH of WETH');
  assert.ok(d.includes(WETH_ADDR.slice(2).toLowerCase()), 'asks for WETH');
  // placed → the board now holds it, and the panel tracks it
  await page.evaluate(() => { const E = 10n ** 18n; window.__w.board.push({ maker: window.__w.addr, tA: '0xA1313eb9f3A445606D9583bcAc3ebeB56a858279', aA: 1000n * E, tB: '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2', aB: 10n ** 17n, exp: Math.floor(Date.now() / 1000) + 3 * 86400 + 600 }); });
  await clickPrimary(page); await settle(page, 200);
  await page.evaluate(() => window.__ctl.refresh()); await settle(page, 400);
  const ord = await page.textContent('[data-k=eorders]');
  assert.match(ord, /1 open/);
  assert.match(ord, /Sell.*1,000 TAC.*at 0\.0001 ETH/s);
  assert.match(ord, /0\.1 ETH \(as WETH\) to come.*not filled yet.*3d 0h left/s);
  assert.match(await page.textContent('[data-k=evenues]'), /yours/);
});

await test('a sell priced under the market must be acknowledged; a buy priced over it too', async (page) => {
  await mount(page); await settle(page, 300);
  await toLimit(page); await connectIt(page);
  await page.click('[data-act=eside][data-v=sell]'); await settle(page, 200);
  await page.fill('[data-k=eamount]', '1000');
  const m = Number(await page.inputValue('[data-k=eprice]'));
  await page.fill('[data-k=eprice]', String(m * 0.9)); await settle(page, 200);
  assert.equal(await page.textContent('[data-k=ego]'), 'Confirm the price above');
  assert.match(await page.textContent('[data-k=equote]'), /anyone can take your TAC straight away.*\d+\.\d% less than a Market sell/s);
  assert.match(await page.textContent('[data-k=epricehint]'), /\d+% worse/);
  await page.check('[data-act=elack]'); await settle(page, 100);
  assert.equal(await page.textContent('[data-k=ego]'), 'Review limit sell');
  // a better-than-market price needs no acknowledgement
  await page.fill('[data-k=eprice]', String(m * 1.1)); await settle(page, 200);
  assert.equal(await page.textContent('[data-k=ego]'), 'Review limit sell');
  assert.doesNotMatch(await page.textContent('[data-k=equote]'), /straight away/);
  // buy side: pricing above the market is the worse direction
  await page.click('[data-act=eside][data-v=buy]'); await settle(page, 200);
  await page.fill('[data-k=eamount]', '0.5');
  const mb = Number(await page.inputValue('[data-k=eprice]'));
  await page.fill('[data-k=eprice]', String(mb * 1.2)); await settle(page, 200);
  assert.equal(await page.textContent('[data-k=ego]'), 'Confirm the price above');
});

await test('limit buy: ETH is the value of one router call, no allowance; no balance or no price blocks the button', async (page) => {
  await mount(page); await settle(page, 300);
  await toLimit(page); await connectIt(page);
  await page.fill('[data-k=eamount]', '5'); await settle(page, 200);
  assert.equal(await page.textContent('[data-k=ego]'), 'Not enough ETH');
  await page.fill('[data-k=eamount]', '0.5');
  await page.fill('[data-k=eprice]', ''); await settle(page, 100);
  assert.equal(await page.textContent('[data-k=ego]'), 'Set a limit price');
  await page.fill('[data-k=eprice]', '0.00004'); await settle(page, 200);
  assert.match(await page.textContent('[data-k=equote]'), /You get, once filled12,500 TAC/);
  await page.click('[data-k=eopts] summary');
  await page.selectOption('[data-act=eexp]', '86400');
  await page.uncheck('[data-act=epartial]');
  await page.click('[data-k=ego]');
  assert.match(await waitModal(page, /Place limit order/), /Buy 12,500 TAC at a limit.*You lock0\.5 ETH.*Rests for1 day fills whole or not at all/s);
  assert.doesNotMatch(await page.textContent('.bm-modal'), /Allow the order router/);
  await clickPrimary(page);
  await waitModal(page, /Limit order placed/);
  const sent = await calls(page, 'sendTx');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].args.to, ZROUTER_ADDR);
  assert.ok(sent[0].args.data.startsWith('0x5f3bd1c8'), 'snwap');
  assert.equal(BigInt(sent[0].args.value), 5n * 10n ** 17n);
  assert.deepEqual(await page.evaluate(() => { const p = JSON.parse(localStorage.getItem('tacit-eth-lane-v1')); return [p.expirySecs, p.partial]; }), ['86400', false]);
});

await test('a failing simulation never reaches the wallet; a wallet rejection sends nothing', async (page) => {
  await mount(page); await settle(page, 300);
  await toLimit(page); await connectIt(page);
  await page.fill('[data-k=eamount]', '0.5'); await page.fill('[data-k=eprice]', '0.00004'); await settle(page, 200);
  await page.evaluate(() => { window.__w.calls = []; window.__w.simFails = 'execution reverted'; });
  await page.click('[data-k=ego]'); await waitModal(page, /Place limit order/); await clickPrimary(page);
  assert.match(await waitModal(page, /Nothing sent/), /board would refuse this order/);
  assert.equal((await calls(page, 'sendTx')).length, 0);
  await clickPrimary(page); await settle(page, 100);
  await page.evaluate(() => { window.__w.simFails = null; window.__w.sendFails = Object.assign(new Error('User rejected the request.'), { code: 4001 }); });
  await page.click('[data-k=ego]'); await waitModal(page, /Place limit order/); await clickPrimary(page);
  assert.match(await waitModal(page, /Nothing sent/), /Cancelled in your wallet/);
});

await test('cancel: the Swapboard is called with the order id (ETH-side orders unwrap), the order moves to Recently closed', async (page) => {
  await mount(page); await settle(page, 300);
  const E = '10n ** 18n';
  await page.evaluate(() => { window.__w.addr = '0x' + '11'.repeat(20); });
  await page.evaluate(() => { const E = 10n ** 18n, me = window.__w.addr; window.__w.board = [
    { maker: me, tA: '0xA1313eb9f3A445606D9583bcAc3ebeB56a858279', aA: 600n * E, tB: '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2', aB: 6n * 10n ** 16n, initialB: 10n ** 17n },
    { maker: me, tA: '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2', aA: 10n ** 17n, tB: '0xA1313eb9f3A445606D9583bcAc3ebeB56a858279', aB: 2500n * E, exp: 1 },
  ]; });
  await page.evaluate(() => window.__ctl.refresh()); await settle(page, 200);
  await toLimit(page); await settle(page, 400);
  await shot(page, 'limit-orders');
  const ord = await page.textContent('[data-k=eorders]');
  assert.match(ord, /2 open/);
  assert.match(ord, /Sell.*600 TAC.*40% filled/s, 'fill progress is read from initial()');
  assert.match(ord, /Buy.*2,500 TAC.*expired/s);
  assert.deepEqual(await page.$$eval('[data-act=ecancel]', (bs) => bs.map((x) => x.textContent)), ['Reclaim', 'Cancel']); // newest first
  // cancel the TAC order (id 0): plain cancel
  await page.click('[data-act=ecancel][data-id="0"]');
  assert.match(await waitModal(page, /Cancel order/), /Cancel this order\?.*Sell 600 TAC.*You get back600 TAC/s);
  await clickPrimary(page);
  await waitModal(page, /Order cancelled/);
  let sent = await calls(page, 'sendTx');
  assert.equal(sent[0].args.to, SWAPBOARD_ADDR);
  assert.equal(sent[0].args.data, '0x514fcac7' + '0'.repeat(64));
  // the board drops it; it is reported as cancelled by you
  await page.evaluate(() => { window.__w.board[0].live = 0; });
  await clickPrimary(page); await settle(page, 100);
  await page.evaluate(() => window.__ctl.refresh()); await settle(page, 400);
  const after = await page.textContent('[data-k=eorders]');
  assert.match(after, /1 open/);
  assert.match(after, /Recently closed.*Sell.*600 TAC.*Cancelled by you/s);
  // reclaim the ETH-side order (id 1): the unwrap variant, so ETH comes back as ETH
  await page.click('[data-act=ecancel][data-id="1"]');
  assert.match(await waitModal(page, /Reclaim/), /Reclaim this order\?.*You get back0\.1 ETH/s);
  await clickPrimary(page);
  await waitModal(page, /Order cancelled/);
  sent = await calls(page, 'sendTx');
  assert.equal(sent[1].args.data, '0x21dd76f9' + '0'.repeat(63) + '1');
});

const fillBoard = () => { const E = 10n ** 18n, TAC = '0xA1313eb9f3A445606D9583bcAc3ebeB56a858279', WETH = '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2'; window.__w.board = [
  { maker: '0x' + '22'.repeat(20), tA: TAC, aA: 2000n * E, tB: WETH, aB: 8n * 10n ** 16n },                    // 0: sells TAC at 0.00004 (better than market), partial
  { maker: '0x' + '33'.repeat(20), tA: WETH, aA: 10n ** 17n, tB: TAC, aB: 4000n * E },                         // 1: buys TAC at 0.000025 (worse for a seller)
  { maker: '0x' + '44'.repeat(20), tA: TAC, aA: 500n * E, tB: WETH, aB: 2n * 10n ** 16n, partial: false },    // 2: whole-only
  { maker: '0x' + '11'.repeat(20), tA: TAC, aA: 300n * E, tB: WETH, aB: 12n * 10n ** 15n },                    // 3: mine
]; };

await test('fill: buy part of a sell order with ETH — the board quotes it, one call to the Swapboard carries the ETH', async (page) => {
  await mount(page); await settle(page, 300);
  await page.evaluate(fillBoard); await page.evaluate(() => { window.__w.addr = '0x' + '11'.repeat(20); });
  await page.evaluate(() => window.__ctl.refresh()); await settle(page, 200);
  await toLimit(page); await settle(page, 300);
  const buttons = await page.$$eval('[data-act=efill]', (bs) => bs.map((x) => [x.dataset.id, x.textContent]));
  assert.deepEqual(buttons.sort(), [['0', 'Buy'], ['1', 'Sell'], ['2', 'Buy']], 'your own order has no fill button');
  await page.click('[data-act=efill][data-id="0"]');
  const d = await waitModal(page, /Buy TAC from this order/);
  assert.match(d, /Sell 2,000 TAC.*at 0\.00004 ETH/s);
  await page.waitForSelector('.bm-mfoot .bm-go:enabled');
  await settle(page, 650); // let the dialog's initial double-click guard expire
  assert.equal(await page.inputValue('[data-k=fpay]'), '0.08');
  const disabledOnEdit = await page.evaluate(() => {
    const input = document.querySelector('[data-k=fpay]');
    const confirm = document.querySelector('.bm-mfoot .bm-go');
    input.value = '0.02';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    const disabled = confirm.disabled;
    confirm.click();
    return disabled;
  });
  assert.equal(disabledOnEdit, true, 'editing revokes the previous confirmation immediately');
  await page.waitForSelector('.bm-mfoot .bm-go:enabled');
  assert.equal((await calls(page, 'sendTx')).length, 0);
  await shot(page, 'fill-modal');
  let t = await page.textContent('.bm-modal');
  assert.match(t, /You get500 TAC/);
  assert.match(t, /You pay0\.02 ETH/);
  assert.match(t, /0\.06 ETH of the order stays open for others/);
  assert.doesNotMatch(t, /worse than/, 'a better-than-market price needs no acknowledgement');
  await clickPrimary(page);
  await waitModal(page, /Bought 500 TAC/);
  const sent = await calls(page, 'sendTx');
  assert.equal(sent.length, 1, 'no allowance for an ETH buy');
  assert.equal(sent[0].args.to, SWAPBOARD_ADDR);
  assert.ok(sent[0].args.data.startsWith('0x6f608bab'), 'fill paying native ETH');
  assert.equal(BigInt(sent[0].args.value), 2n * 10n ** 16n);
  assert.equal(BigInt('0x' + sent[0].args.data.slice(10 + 128, 10 + 192)), 500n * 10n ** 18n, 'asks 500 TAC');
  // over the order's cost is refused with the cost named
  await clickPrimary(page); await settle(page, 100);
  await page.click('[data-act=efill][data-id="0"]'); await waitModal(page, /Buy TAC from this order/);
  await page.fill('[data-k=fpay]', '1'); await settle(page, 500);
  assert.match(await page.textContent('.bm-modal'), /more than the order needs — it costs 0\.08 ETH in full/);
  assert.equal(await page.isDisabled('.bm-mfoot .bm-go'), true);
});

await test('fill: the board may round down but cannot increase the entered spend', async (page) => {
  await mount(page);
  await page.evaluate(fillBoard);
  await page.evaluate(() => { window.__w.addr = '0x' + '11'.repeat(20); });
  await page.evaluate(() => window.__ctl.refresh());
  await toLimit(page);
  await page.click('[data-act=efill][data-id="0"]');
  await waitModal(page, /Buy TAC from this order/);
  await page.evaluate(() => { window.__w.fillAdjustment = 1n; });
  await page.fill('[data-k=fpay]', '0.02');
  await page.waitForFunction(() => window.__w.calls.some(c => c.name === 'call' && c.args.sel === '0xf325beda'));
  await page.waitForFunction(() => !document.querySelector('[data-k=fquote]').textContent.includes('Asking the board'));
  assert.equal(await page.isDisabled('.bm-mfoot .bm-go'), true, 'a quote even one wei over the input cannot be confirmed');
  assert.equal((await calls(page, 'sendTx')).length, 0);

  await page.evaluate(() => {
    window.__w.fillAdjustment = 0n;
    window.__w.holdNextFillQuote = true;
  });
  await page.fill('[data-k=fpay]', '0.025');
  await page.waitForFunction(() => typeof window.__w.releaseFillQuote === 'function');
  const disabledAfterOldQuote = await page.evaluate(async () => {
    window.__w.fillAdjustment = -(10n ** 16n);
    const input = document.querySelector('[data-k=fpay]');
    input.value = '0.03';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    window.__w.releaseFillQuote();
    await new Promise(resolve => setTimeout(resolve, 0));
    return document.querySelector('.bm-mfoot .bm-go').disabled;
  });
  assert.equal(disabledAfterOldQuote, true, 'a pending quote cannot re-enable the previous amount');
  await waitModal(page, /the board rounds to its steps/);
  await clickPrimary(page);
  await waitModal(page, /Bought 500 TAC/);
  const sent = await calls(page, 'sendTx');
  assert.equal(sent.length, 1);
  assert.equal(BigInt(sent[0].args.value), 2n * 10n ** 16n);
});

await test('fill: sell TAC into a bid — allowance to the board first, then the unwrap fill; a worse-than-market price must be acknowledged', async (page) => {
  await mount(page); await settle(page, 300);
  await page.evaluate(fillBoard); await page.evaluate(() => { window.__w.addr = '0x' + '11'.repeat(20); });
  await page.evaluate(() => window.__ctl.refresh()); await settle(page, 200);
  await toLimit(page); await settle(page, 300);
  await page.click('[data-act=efill][data-id="1"]');
  await waitModal(page, /Sell TAC from this order/);
  await page.fill('[data-k=fpay]', '1000'); await settle(page, 500);
  const t = await page.textContent('.bm-modal');
  assert.match(t, /You get0\.025 ETH/);
  assert.match(t, /You pay1,000 TAC/);
  assert.match(t, /worse than the market/);
  assert.match(t, /paid in ETH/);
  assert.equal(await page.isDisabled('.bm-mfoot .bm-go'), true, 'acknowledge first');
  await page.check('[data-k=fack]'); await settle(page, 100);
  assert.equal(await page.isDisabled('.bm-mfoot .bm-go'), false);
  await clickPrimary(page);
  await waitModal(page, /Sold 1,000 TAC/);
  const sent = await calls(page, 'sendTx');
  assert.equal(sent.length, 2);
  assert.equal(sent[0].args.to.toLowerCase(), TAC_ADDR.toLowerCase());
  assert.ok(sent[0].args.data.startsWith('0x095ea7b3' + '000000000000000000000000' + SWAPBOARD_ADDR.slice(2).toLowerCase()), 'approves the board, not the router');
  assert.equal(sent[1].args.to, SWAPBOARD_ADDR);
  assert.ok(sent[1].args.data.startsWith('0x3987baf4'), 'the unwrapping fill');
  assert.ok(!sent[1].args.value);
});

await test('fill: an all-or-nothing order is taken whole, at its full cost; a failing simulation or a quote the board refuses sends nothing', async (page) => {
  await mount(page); await settle(page, 300);
  await page.evaluate(fillBoard); await page.evaluate(() => { window.__w.addr = '0x' + '11'.repeat(20); });
  await page.evaluate(() => window.__ctl.refresh()); await settle(page, 200);
  await toLimit(page); await settle(page, 300);
  await page.click('[data-act=efill][data-id="2"]');
  const d = await waitModal(page, /Buy TAC from this order/);
  assert.match(d, /all or nothing/);
  assert.equal(await page.getAttribute('[data-k=fpay]', 'readonly'), '');
  assert.equal(await page.inputValue('[data-k=fpay]'), '0.02');
  await settle(page, 500);
  assert.match(await page.textContent('.bm-modal'), /You get500 TAC/);
  await page.check('[data-k=fack]').catch(() => {});
  await page.evaluate(() => { window.__w.calls = []; window.__w.simFails = 'execution reverted'; });
  await clickPrimary(page);
  assert.match(await waitModal(page, /Nothing sent/), /order changed or was taken/);
  assert.equal((await calls(page, 'sendTx')).length, 0);
  await clickPrimary(page); await settle(page, 100);
  // the board refuses to quote a part-amount
  await page.evaluate(() => { window.__w.simFails = null; window.__w.quoteFails = true; });
  await page.click('[data-act=efill][data-id="0"]'); await waitModal(page, /Buy TAC from this order/);
  await page.fill('[data-k=fpay]', '0.01'); await settle(page, 500);
  assert.match(await page.textContent('.bm-modal'), /board would not quote that amount/);
  assert.equal(await page.isDisabled('.bm-mfoot .bm-go'), true);
});

await b.close();
srv.close();
console.log(`evm-trade-lane flows: ${passed} passed${process.exitCode ? ' — FAILURES above' : ''}`);
