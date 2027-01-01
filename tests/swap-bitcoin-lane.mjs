#!/usr/bin/env node
// The swap card on its test harness (tests/swap-harness/, the retired /swap/ page, served at /swap/) in a real browser, under the page's own CSP: the Bitcoin lane (the third switch under the card's title) swaps tETH and TAC in the Bitcoin pool with a
// Tacit key. The lane is the real files (on the harness page); tacit.js (through /trade/btc.js) is a stand-in that holds a key, a pool and a few balances and
// records what the lane asks of it, so nothing here reaches Bitcoin or Ethereum. The stand-in's quote is the pool's constant-product formula.
//   checks: the switch and its address; the pool and a quote before any key is open; the price warning and the acknowledgement it asks for; opening the key;
//   balances; the bridged note's move (asked first, then made); the swap (its floor, the exact amount, what it says while it settles and after);
//   flipping the pair; going back to the wallet lane; a link to #bitcoin; a phone width.
//
//   PLAYWRIGHT=/Users/z/zFi/node_modules/playwright-core node tests/swap-bitcoin-lane.mjs
import { createRequire } from 'node:module';
import http from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { join, extname } from 'node:path';

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT || '/Users/z/zFi/node_modules/playwright-core');
const DAPP = new URL('../dapp/', import.meta.url).pathname;
// /swap/ is the swap card's test harness (tests/swap-harness/, made from the retired /swap/ page); everything else is dapp/
const SH = new URL('./swap-harness/', import.meta.url).pathname;
const HARNESS = { '/swap/': join(SH, 'index.html'), '/swap/index.html': join(SH, 'index.html'), '/swap/app.js': join(SH, 'app.js') };
const TETH = '3cba71e1114af183cdeacc6b8457a474d17529fd28704480ca799d0d03126f34', TAC = 'f0bbe868af10c6c67652a99709bf32048d1aa7194efe3e9a1ef1bde43f94762b';
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' };
const server = http.createServer((req, res) => {
  const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  let f = HARNESS[p] || join(DAPP, p);
  if (existsSync(f) && statSync(f).isDirectory()) f = p.endsWith('/') ? join(f, 'index.html') : join(DAPP, 'index.html');
  if (!existsSync(f) && !extname(p)) f = join(DAPP, 'index.html');
  if (!existsSync(f)) { res.writeHead(404); return res.end('not found'); }
  res.writeHead(200, { 'content-type': TYPES[extname(f)] || 'application/octet-stream' });
  res.end(readFileSync(f));
}).listen(0);
await new Promise((r) => server.on('listening', r));
const BASE = `http://127.0.0.1:${server.address().port}`;

// The stand-in for /trade/btc.js: the lane's only door to tacit.js.
const STUB = `
const TETH = '${TETH}', TAC = '${TAC}';
const W = window.__stub = { calls: [], unlocked: false, outcome: 'waiting', sats: 60000, need: 4000, bridged: true, bal: { [TETH]: 5000000n, [TAC]: 0n }, fail: {} };
const rec = (name, args) => W.calls.push({ name, args });
const pool = { pool_id: 'aa'.repeat(32), asset_a: TETH, asset_b: TAC, reserve_a: '20000', reserve_b: '182704255', fee_bps: 30, validation: 'xcurve-verified' };
const T = {
  wallet: { address: () => 'bc1qtestaddress0000000000000000000000000' },
  bitcoinSwapPools: async () => [pool],
  bitcoinSwapFundsNeeded: async () => W.need,
  bitcoinSwapQuote: async ({ fromAid, toAid, amountIn, slipBps = 100 }) => {
    const din = BigInt(amountIn), dir = fromAid === pool.asset_a ? 0 : 1, ra = BigInt(pool.reserve_a), rb = BigInt(pool.reserve_b), g = 9970n;
    const out = dir === 0 ? (rb * g * din) / (ra * 10000n + g * din) : (ra * g * din) / (rb * 10000n + g * din);
    return { kind: 'direct', poolId: pool.pool_id, direction: dir, feeBps: 30, reserveA: ra, reserveB: rb, deltaOut: out, minOut: (out * (10000n - BigInt(slipBps))) / 10000n, pending: W.pending || 0 };
  },
  getUtxos: async () => [{ txid: 'ee'.repeat(32), vout: 0, value: W.sats }],
  scanHoldings: async () => new Map([[TETH, { balance: W.bal[TETH], utxos: [] }], [TAC, { balance: W.bal[TAC], utxos: [] }]]),
  bridgedAtTaproot: async () => ({ count: W.bridged ? 1 : 0, address: 'bc1ptest' }),
  bridgedNotes: async (aid) => ({ notes: W.bridged && aid === TETH ? [{ txid: 'bb'.repeat(32), vout: 0, sats: 546, amount: 10000000n, confirmed: !W.unconfirmed, openErr: null }] : [], unread: 0 }),
  swapReceiptNotes: async () => W.receipts || [],
  bitcoinPoolRead: async () => ({ poolId: pool.pool_id, assetA: TETH, assetB: TAC, lpAssetId: '1f'.repeat(32), reserveA: 20000n, reserveB: 182704255n, supply: 1911566n, feeBps: 30, pending: W.pending || 0, lastSwapHeight: 978339, lastSwapTxid: 'cd'.repeat(32) }),
  bitcoinPoolPositions: async () => (W.position ? [{ poolId: pool.pool_id, assetA: TETH, assetB: TAC, shares: 19115n, total: 1911566n, notes: W.noteList || [{ txid: 'ab'.repeat(32), vout: 0, amount: 19115n, confirmed: true }], worth: { deltaA: 200n, deltaB: 1827042n } }] : []),
  bitcoinPoolCheck: async () => ({ ok: !W.diverged, verified: true }),
  bitcoinPoolRemoveFundsNeeded: async () => 4000,
  bitcoinPoolRemoveOutputs: ({ shares, reserveA, reserveB, supply }) => ({ deltaA: (reserveA * shares) / supply, deltaB: (reserveB * shares) / supply }),
  bitcoinPoolRemove: async (o) => { rec('remove', { poolId: o.poolId, notes: o.notes }); for (const s of ['check', 'proof:groth16', 'proof:key', 'proof:prove', 'tx:reveal:broadcast']) { o.onProgress?.(s); await new Promise((r) => setTimeout(r, 30)); } if (W.fail.remove) throw new Error(W.fail.remove); return { commitTxid: 'c2'.repeat(32), revealTxid: 'd2'.repeat(32), shares: 19115n, deltaA: 199n, deltaB: 1827042n }; },
  bitcoinPoolFundsNeeded: async () => W.poolNeed || W.need,
  bitcoinPoolAdd: async (o) => { rec('add', { poolId: o.poolId, deltaA: String(o.deltaA), deltaB: String(o.deltaB) }); for (const s of ['check', 'carve:assetA', 'carve:assetB', 'tx:reveal:broadcast']) { o.onProgress?.(s); await new Promise((r) => setTimeout(r, 30)); } if (W.fail.add) throw new Error(W.fail.add); W.afterAdd?.(); return { commitTxid: 'c1'.repeat(32), revealTxid: 'd1'.repeat(32), shares: (o.deltaA * 1911566n) / 20000n, deltaA: o.deltaA, deltaB: o.deltaB }; },
  bitcoinPoolOpState: async () => ({ state: W.poolOp || 'waiting' }),
  getFeeRate: async () => { if (W.feeDelay) await new Promise((r) => setTimeout(r, W.feeDelay)); return W.feeRate; },
  moveBridgedNote: async (o) => { rec('move', { txid: o.txid, assetIdHex: o.assetIdHex, vout: o.vout, swap: o.swap }); W.receipts = []; o.onProgress?.('commit-start'); o.onProgress?.('reveal-start'); if (W.fail.move) throw new Error(W.fail.move); W.bridged = false; return { reveal_txid: 'dd'.repeat(32) }; },
  bitcoinSwap: async (o) => { rec('swap', { fromAid: o.fromAid, toAid: o.toAid, amountIn: String(o.amountIn), minOut: String(o.minOut) }); for (const s of ['check', 'prepare', 'send']) { o.onProgress?.(s); await new Promise((r) => setTimeout(r, 30)); } if (W.fail.swap) throw new Error(W.fail.swap); return { revealTxid: 'cc'.repeat(32), quoted: 1n, floor: o.minOut }; },
  bitcoinSwapOutcome: async () => (W.outcome === 'filled' ? { state: 'filled', got: 16500000n } : W.outcome === 'filled-nofigure' ? { state: 'filled', got: null } : W.outcome === 'refunded' ? { state: 'refunded', reason: W.reason || 'floor miss', refund: 2000n } : { state: 'waiting' }),
};
const session = { key: null, get unlocked() { return W.unlocked; }, load: async () => T };
export function makeBitcoin({ onChange }) {
  return { session, signIn: async () => { W.unlocked = true; session.key = { pubHex: '02' + 'ab'.repeat(32) }; rec('signIn', {}); onChange?.(); }, fund: () => rec('fund', {}) };
}`;

let n = 0, fails = 0;
const ok = (c, s) => { if (c) { n++; console.log('  ok   ' + s); } else { fails++; console.log('FAIL   ' + s); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const b = await chromium.launch();
let MEMPOOL_STATUS = { confirmed: false };   // what the explorer says of a sent swap (null: it has never seen it); the tests move it

async function fresh(path = '/swap/', viewport = { width: 1100, height: 1000 }, seed = null) {
  const page = await b.newPage({ viewport });
  await page.addInitScript(() => { globalThis.__TACIT_PAIR_SWAPS__ = 'on'; });   // the live lane (swap/atomic.js PAUSED)
  // the market the lane compares the pool with (the card reads it on Ethereum, which these tests block): here the stub pool's own price
  await page.addInitScript(() => { window.__tacitBtcMarket = { perEth: 9135.2, ethUsd: 2000 }; });
  if (!process.env.LANE_HELD) await page.addInitScript(() => { window.__tacitLaneOpen = true; });
  if (seed) await page.addInitScript((kv) => { if (!sessionStorage.getItem('seeded')) { sessionStorage.setItem('seeded', '1'); for (const [k, v] of Object.entries(kv)) localStorage.setItem(k, v); } }, seed);
  const errs = [], csp = [];
  page.on('pageerror', (e) => errs.push(e.message));
  page.on('console', (m) => { const t = m.text(); if (/Content Security Policy|Refused to/i.test(t)) csp.push(t.slice(0, 160)); });
  await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, async (route) => {
    const req = route.request();
    if (/publicnode|drpc|1rpc|tenderly|mevblocker|blastapi/.test(req.url())) {
      let body = {}; try { body = JSON.parse(req.postData() || '{}'); } catch { /* not JSON */ }
      const err = (id) => ({ jsonrpc: '2.0', id, error: { code: -32000, message: 'offline in this test' } });
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(Array.isArray(body) ? body.map((x) => err(x.id)) : err(body.id)) });
    }
    return route.abort();
  });
  await page.route(/^https:\/\/mempool\.space\/api\/tx\/[0-9a-f]{64}$/, (route) => route.fulfill({ status: MEMPOOL_STATUS ? 200 : 404, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(MEMPOOL_STATUS ? { status: MEMPOOL_STATUS } : { error: 'not found' }) }));
  await page.route(/\/trade\/btc\.js/, (route) => route.fulfill({ status: 200, contentType: 'text/javascript', body: STUB }));
  // the explorer read goes through the private route when the page names a gateway for it (dapp/esplora-route.js); this page has no forwarder to reach, so it names none and reads the explorer as it did
  await page.route(/\/private-route\.js/, async (route) => {
    try {
      const r = await route.fetch();
      await route.fulfill({ response: r, body: (await r.text()).replace(/(api: \{ url: 'https:\/\/api\.tacit\.finance', id: 'a', gateway: ')[0-9a-f]+'/, "$1'") });
    } catch (e) { if (!page.isClosed() && !/disposed|closed/i.test(String(e?.message))) throw e; } // the page closed while the file was being read: nothing waits for it
  });
  await page.goto(`${BASE}${path}`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#sw');
  return { page, errs, csp };
}
const text = async (page, sel) => (await page.textContent(sel).catch(() => '') || '').replace(/\s+/g, ' ').trim();
const visible = (page, sel) => page.isVisible(sel);
const calls = (page, name) => page.evaluate((nm) => window.__stub.calls.filter((c) => c.name === nm).map((c) => c.args), name);
const laneReady = (page) => page.waitForFunction(() => document.querySelector('#b-go') && document.querySelector('#b-go').textContent !== 'Loading…' && !/Loading/.test(document.querySelector('#b-q')?.textContent || ''), null, { timeout: 15000 });
const type = async (page, v) => { await page.fill('#b-amt', v); await page.waitForFunction(() => !document.querySelector('#b-out').classList.contains('ph'), null, { timeout: 8000 }); };

console.log('the switch');
{
  const { page, errs, csp } = await fresh();
  const radios = await page.$$eval('.mode [role=radio]', (els) => els.map((e) => [e.dataset.mode, e.getAttribute('aria-checked')]));
  ok(radios.length === 2 && radios[1][0] === 'bitcoin' && radios[0][1] === 'true', `a Bitcoin switch sits after To your wallet (Private is each side's own switch since 5f915905) (${JSON.stringify(radios)})`);
  ok(await page.getAttribute('[data-mode=bitcoin]', 'aria-label') === 'On Bitcoin', 'it is named "On Bitcoin" for a screen reader');
  ok(!(await visible(page, '#btc')) && await visible(page, '#f-pay'), 'the wallet card is shown and the lane is not');
  await page.click('[data-mode=bitcoin]');
  await laneReady(page);
  ok(page.url().endsWith('/swap/#bitcoin'), `the address says #bitcoin (${page.url()})`);
  ok(await visible(page, '#btc') && !(await visible(page, '#f-pay')) && !(await visible(page, '#go')), 'the lane replaces the wallet card');
  ok(await page.getAttribute('[data-mode=bitcoin]', 'aria-checked') === 'true' && await page.getAttribute('[data-mode=wallet]', 'aria-checked') === 'false', 'the switch shows Bitcoin');
  ok(/Open your Tacit wallet/.test(await text(page, '#b-go')), 'with no key open the button asks to open it');
  ok(/0\.0002 tETH · 1\.82704255 TAC/.test(await text(page, '#b-rcpt')) && /0\.30%/.test(await text(page, '#b-rcpt')), 'the pool and its fee are shown before any key is open');
  await page.click('[data-mode=wallet]');
  ok(await visible(page, '#f-pay') && !(await visible(page, '#btc')) && !page.url().includes('#bitcoin'), 'back to To your wallet: the wallet card returns and the address is clean');
  ok(errs.length === 0 && csp.length === 0, `no page errors or CSP violations (${errs.concat(csp).join(' | ')})`);
  await page.close();
}

console.log('a quote, a price warning, the key, the balances');
{
  const { page, errs, csp } = await fresh('/swap/#bitcoin');
  await laneReady(page);
  ok(await visible(page, '#btc') && !(await visible(page, '#f-pay')), 'a link to #bitcoin opens the lane');
  await type(page, '0.00002');
  ok(await text(page, '#b-out') === '0.16564166', `0.00002 tETH quotes 0.16564166 TAC from the pool's formula (${await text(page, '#b-out')})`);
  const r = await text(page, '#b-rcpt');
  ok(/1 tETH ≈ 8282/.test(r) && /At least\s*0\.16398524 TAC/.test(r), `the price and the floor (1% under) are shown (${r.slice(0, 160)})`);
  ok(/Price impact\s*9\.3%/.test(r) && await page.$eval('#b-rcpt dd.warn', (e) => !!e).catch(() => false), 'the price impact is stated and marked as a warning');
  ok(!(await visible(page, '#b-ack')), 'under 10% worse it asks for no acknowledgement');
  ok(/Open your Tacit wallet/.test(await text(page, '#b-go')) && !(await page.$eval('#b-go', (e) => e.disabled)), 'the button still asks for the key');
  await page.click('#b-go');
  await page.waitForFunction(() => window.__stub.unlocked && /Balance 0\.05 tETH/.test(document.querySelector('#b-bal').textContent), null, { timeout: 8000 });
  ok(true, 'opening the key reads the balance: Balance 0.05 tETH');
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/lane-quote.png` });
  ok(/^Swap$/.test(await text(page, '#b-go')) && !(await page.$eval('#b-go', (e) => e.disabled)), 'the button now says Swap');
  await type(page, '0.001');
  ok(/83%/.test(await text(page, '#b-rcpt')) && await visible(page, '#b-ack') && await visible(page, '#b-typel') && !(await visible(page, '#b-ackl')) && await page.$eval('#b-go', (e) => e.disabled), 'a swap 83% under the market asks for the number to be typed, and waits for it');
  ok(/Against the market\s*about 83% less/.test(await text(page, '#b-rcpt')) && /Type 83 to accept/.test(await text(page, '#b-typetext')), 'and says how far under the market it is');
  await page.fill('#b-acktype', '8');
  ok(await page.$eval('#b-go', (e) => e.disabled), 'a part of the number is not enough');
  await page.fill('#b-acktype', '83');
  ok(!(await page.$eval('#b-go', (e) => e.disabled)), 'accepting enables the swap');
  // the lane reads the pool again every 45 s and re-quotes: the same quote keeps the box ticked and the button ready
  await page.waitForTimeout(47000);
  ok((await page.inputValue('#b-acktype')) === '83' && !(await page.$eval('#b-go', (e) => e.disabled)), 'the acceptance stands through the lane\'s own refresh when the quote is unchanged');
  await type(page, '0.002');
  await page.waitForFunction(() => !document.querySelector('#b-out').classList.contains('ph'), null, { timeout: 8000 });
  ok((await page.inputValue('#b-acktype')) === '' && (await page.$eval('#b-go', (e) => e.disabled)), 'a new amount asks again');
  await type(page, '0.001');
  await page.waitForFunction(() => !document.querySelector('#b-out').classList.contains('ph'), null, { timeout: 8000 });
  await page.fill('#b-acktype', '83');
  await type(page, '0.5');
  ok(/Move your bridged tETH first/.test(await text(page, '#b-go')) && !(await page.$eval('#b-go', (e) => e.disabled)), 'more than the trading address holds, with a bridged note waiting, leads to the move and not to a dead end (TAC the key does not hold is still refused, below)');
  await page.click('[data-quick="0.0125"]');
  await page.waitForFunction(() => !document.querySelector('#b-out').classList.contains('ph'), null, { timeout: 8000 });
  ok(await page.inputValue('#b-amt') === '0.0125', 'a quick amount fills the box (25% of the balance) and quotes');
  await page.click('#b-slip [data-slip="300"]');
  await page.waitForFunction(() => document.querySelector('#b-slip [data-slip="300"]').getAttribute('aria-pressed') === 'true', null, { timeout: 4000 });
  ok(/At least/.test(await text(page, '#b-rcpt')), 'a wider slippage is kept and the quote is read again');
  ok(errs.length === 0 && csp.length === 0, `no page errors or CSP violations (${errs.concat(csp).join(' | ')})`);
  await page.close();
}

console.log('the bridged note');
{
  const { page } = await fresh('/swap/#bitcoin');
  await laneReady(page);
  await page.click('#b-go');
  await page.waitForFunction(() => document.querySelector('#b-brd') && !document.querySelector('#b-brd').hidden, null, { timeout: 8000 });
  const t = await text(page, '#b-brd');
  ok(/0\.1 tETH you bridged sits at your Taproot address, which a swap does not spend from/.test(t), `the note is named (${t})`);
  await page.click('[data-move]');
  const ask = await text(page, '#b-brd');
  ok(/Move 0\.1 tETH to your trading address\? Costs (up to 5,000|about [\d,]+) sats in Bitcoin fees/.test(ask) && (await calls(page, 'move')).length === 0, 'it asks first, naming the fee, and moves nothing');
  await page.click('[data-move-no]');
  ok(!/Move 0\.1 tETH to your trading address\?/.test(await text(page, '#b-brd')) && (await calls(page, 'move')).length === 0, 'Cancel leaves it as it was');
  await page.evaluate(() => { window.__stub.feeRate = 1; });
  await page.click('[data-move]');
  await page.waitForFunction(() => /Costs about 1,000 sats in Bitcoin fees/.test(document.querySelector('#b-brd').textContent), null, { timeout: 8000 });
  ok(!/5,000|2,000/.test(await text(page, '#b-brd')), 'at 1 sat/vB the ask names what the move pays (about 1,000 sats: the commit and the reveal), not the balance it must hold');
  await page.click('[data-move-no]');
  await page.evaluate(() => { window.__stub.feeRate = undefined; });
  // two presses of Move while the fee is being read move the note once
  await page.evaluate(() => { window.__stub.feeDelay = 600; });
  await page.click('[data-move]');
  await page.dblclick('[data-move-yes]');
  await page.waitForFunction(() => /Moved 0\.1 tETH/.test(document.querySelector('#b-q').textContent), null, { timeout: 8000 });
  await page.waitForTimeout(900);
  const mv = await calls(page, 'move');
  ok(mv.length === 1 && mv[0].txid === 'bb'.repeat(32) && mv[0].assetIdHex === TETH, `the move is asked for that note, as tETH, once for a double press (${mv.length})`);
  ok(/Moved 0\.1 tETH/.test(await text(page, '#b-q')) && !(await page.$('[data-move]')), 'and the note is gone from the list');
  ok(/next Bitcoin block/.test(await text(page, '#b-q')) && await page.$eval('#b-q', (e) => e.classList.contains('ok')), 'it says it confirms with the next block');
  await page.close();
}
{
  const { page } = await fresh('/swap/#bitcoin');
  await page.waitForFunction(() => window.__stub);
  await page.evaluate(() => { window.__stub.sats = 1000; });
  await laneReady(page);
  await page.click('#b-go');
  await page.waitForFunction(() => document.querySelector('#b-brd') && !document.querySelector('#b-brd').hidden, null, { timeout: 8000 });
  await page.waitForFunction(() => document.querySelector('#b-bal').textContent.includes('Balance'), null, { timeout: 8000 });
  await page.click('[data-move]'); await page.click('[data-move-yes]');
  await page.waitForTimeout(300);
  ok((await calls(page, 'move')).length === 0 && /Add sats, then try again/.test(await text(page, '#b-q')) && (await calls(page, 'fund')).length === 1, 'with too few sats the move is not made, and the fund dialog opens');
  await page.close();
}

console.log('the nudge to move a bridged note');
{
  const PUB_A = '02' + 'cd'.repeat(32), PUB_STUB = '02' + 'ab'.repeat(32);
  const held = (extra = {}, pub = PUB_A) => ({ 'tacit-bridged-v1': JSON.stringify({ [pub]: extra }) });
  const dot = (page) => page.$eval('[data-mode=bitcoin]', (e) => ({ on: e.hasAttribute('data-nudge'), title: e.title, label: e.getAttribute('aria-label') }));
  let r = await fresh('/swap/', undefined, held({ teth: { v: '10000000', n: 1, ready: 1, at: Date.now() } }));
  let d = await dot(r.page);
  ok(d.on && /bridged tETH waits there to be moved/.test(d.title) && d.title === d.label, `a key that last read tETH bridged to its Taproot address puts a dot on the Bitcoin switch, and says why (${d.title})`);
  ok(await r.page.$eval('[data-mode=bitcoin]', (e) => getComputedStyle(e, '::after').content !== 'none'), 'the dot is drawn');
  await r.page.click('[data-mode=bitcoin]'); await laneReady(r.page);
  ok(!(await dot(r.page)).on && (await dot(r.page)).title === 'On Bitcoin', 'with the lane open the dot goes: the lane has the move');
  await r.page.click('[data-mode=wallet]');
  ok((await dot(r.page)).on, 'back on the wallet lane it returns while the note is still there');
  ok(r.errs.length === 0 && r.csp.length === 0, `no page errors or CSP violations (${r.errs.concat(r.csp).join(' | ')})`);
  await r.page.close();

  r = await fresh('/swap/', undefined, held({ tac: { v: '500000000', n: 2, ready: 2, at: Date.now() } }));
  ok(/bridged TAC waits/.test((await dot(r.page)).title), 'bridged TAC is named the same way');
  await r.page.close();
  for (const [what, seed] of [['a note count of zero', held({ teth: { v: '0', n: 0, ready: 0, at: Date.now() } })], ['nothing kept', {}], ['a damaged record', { 'tacit-bridged-v1': '{not json' }], ['a sum that is not a number', held({ teth: { v: 'lots', n: 1 } })]]) {
    r = await fresh('/swap/', undefined, seed);
    const x = await dot(r.page);
    ok(!x.on && x.title === 'On Bitcoin' && r.errs.length === 0, `${what} puts no dot on the switch`);
    await r.page.close();
  }

  // The lane: nothing to pay with at the trading address and the tETH bridged: the button leads to the move, which is asked first.
  r = await fresh('/swap/#bitcoin', undefined, held({ teth: { v: '10000000', n: 1, ready: 1, at: Date.now() } }, PUB_STUB));
  await laneReady(r.page);
  await r.page.evaluate((t) => { window.__stub.bal[t] = 0n; }, TETH);
  await r.page.click('#b-go');
  await r.page.waitForFunction(() => /Balance 0 tETH/.test(document.querySelector('#b-bal').textContent), null, { timeout: 8000 });
  await r.page.waitForFunction(() => /Move your bridged tETH first/.test(document.querySelector('#b-go').textContent), null, { timeout: 8000 });
  ok(!(await r.page.$eval('#b-go', (e) => e.disabled)), 'with 0 tETH at the trading address and a bridged note, the button reads "Move your bridged tETH first" and is live');
  const kept = await r.page.evaluate((pub) => JSON.parse(localStorage.getItem('tacit-bridged-v1'))[pub]?.teth, PUB_STUB);
  ok(kept && kept.n === 1 && kept.v === '10000000' && kept.ready === 1, `reading the Taproot address keeps a count and a sum for the key, no note (${JSON.stringify(kept)})`);
  ok(!JSON.stringify(await r.page.evaluate(() => localStorage.getItem('tacit-bridged-v1'))).includes('bbbbbbbb'), 'and no transaction id');
  await r.page.click('#b-go');
  ok(/Move 0\.1 tETH to your trading address\? Costs (up to 5,000|about [\d,]+) sats in Bitcoin fees/.test(await text(r.page, '#b-brd')) && (await calls(r.page, 'move')).length === 0, 'pressing it asks first, naming the fee, and moves nothing');
  await r.page.click('[data-move-no]');
  ok((await calls(r.page, 'move')).length === 0 && /Move your bridged tETH first/.test(await text(r.page, '#b-go')), 'Cancel leaves the button as it was');
  await r.page.click('#b-go'); await r.page.click('[data-move-yes]');
  await r.page.waitForFunction(() => /Moved 0\.1 tETH/.test(document.querySelector('#b-q').textContent), null, { timeout: 8000 });
  const mv = await calls(r.page, 'move');
  ok(mv.length === 1 && mv[0].txid === 'bb'.repeat(32) && mv[0].assetIdHex === TETH, 'confirming moves that note, as tETH');
  const after = await r.page.evaluate((pub) => JSON.parse(localStorage.getItem('tacit-bridged-v1'))[pub]?.teth, PUB_STUB);
  ok(after && after.n === 0 && after.v === '0', `the moment it is moved the kept count is zero (${JSON.stringify(after)})`);
  ok(!/Move your bridged/.test(await text(r.page, '#b-go')), 'and the button no longer asks for it');
  await r.page.click('[data-mode=wallet]');
  ok(!(await dot(r.page)).on, 'back on the wallet lane the Bitcoin switch has no dot: nothing is left to move');
  await r.page.close();

  // With tETH at the trading address the lane is as before, however much is bridged.
  r = await fresh('/swap/#bitcoin', undefined, held({ teth: { v: '10000000', n: 1, ready: 1, at: Date.now() } }));
  await laneReady(r.page);
  await r.page.click('#b-go');
  await r.page.waitForFunction(() => /Balance 0\.05 tETH/.test(document.querySelector('#b-bal').textContent), null, { timeout: 8000 });
  ok(/^Enter an amount$/.test(await text(r.page, '#b-go')), 'holding tETH to pay with, the button is the ordinary one');
  await type(r.page, '0.00002');
  ok(/^Swap$/.test(await text(r.page, '#b-go')), 'and it swaps');
  await r.page.fill('#b-amt', '0.5');
  await r.page.waitForFunction(() => /Move your bridged tETH first/.test(document.querySelector('#b-go').textContent), null, { timeout: 8000 });
  ok(true, 'asking for more than the trading address holds, with a bridged note waiting, leads to the move');
  await r.page.close();

  // A bridged note that is not ready (waiting for its block) is no call to move yet: it is listed, with what it waits for.
  r = await fresh('/swap/#bitcoin', undefined, held({ teth: { v: '10000000', n: 1, ready: 0, at: Date.now() } }, PUB_STUB));
  await laneReady(r.page);
  await r.page.evaluate((t) => { window.__stub.bal[t] = 0n; window.__stub.unconfirmed = true; }, TETH);
  await r.page.click('#b-go');
  await r.page.waitForFunction(() => /Balance 0 tETH/.test(document.querySelector('#b-bal').textContent), null, { timeout: 8000 });
  await r.page.waitForFunction(() => /Waiting for its Bitcoin confirmation/.test(document.querySelector('#b-brd').textContent), null, { timeout: 8000 });
  ok(/^Enter an amount$/.test(await text(r.page, '#b-go')) && !/Move your bridged/.test(await text(r.page, '#b-go')), 'a note still waiting for its block does not turn the button into a move');
  ok(/Waiting for its Bitcoin confirmation/.test(await text(r.page, '#b-brd')) && !(await r.page.$('[data-move]')), 'it is listed with what it waits for, and offers no move yet');
  await r.page.close();
}

console.log('a swap\'s receipt at the Taproot address');
{
  // The TAC a swap bought sits at the key's Taproot address, which the balance (the trading address) does not count: the lane lists it, and the move brings it here.
  const { page } = await fresh('/swap/#bitcoin');
  await laneReady(page);
  await page.evaluate(([txid, tac]) => { window.__stub.receipts = [{ txid, vout: 1, sats: 546, amount: 101366801n, assetIdHex: tac, confirmed: true, source: 'swap' }]; }, ['ee'.repeat(32), TAC]);
  await page.click('#b-go');
  await page.waitForFunction(() => /Balance 0\.05 tETH/.test(document.querySelector('#b-bal').textContent), null, { timeout: 8000 });
  await page.click('#b-flip');
  await page.waitForFunction(() => /from your swap sits at your Taproot address/.test(document.querySelector('#b-brd').textContent), null, { timeout: 8000 });
  ok(/1\.01366801 TAC from your swap sits at your Taproot address, which a swap does not spend from/.test(await text(page, '#b-brd')), 'the TAC a swap bought is listed, as from the swap and not as bridged');
  {
    // the swap that paid it is in this browser's list: its own row carries the move, one press with the fee on it, and the line above does not say it twice
    const two = await fresh('/swap/#bitcoin', undefined, { 'tacit-swap-btc-sent-v1': JSON.stringify([{ txid: 'ee'.repeat(32), from: TETH, to: TAC, din: '2000', quoted: '101366801', floor: '100000000', got: '101366801', at: Date.now(), state: 'filled', block: 800123 }]) });
    await laneReady(two.page);
    await two.page.evaluate(([txid, tac]) => { window.__stub.receipts = [{ txid, vout: 1, sats: 546, amount: 101366801n, assetIdHex: tac, confirmed: true, source: 'swap' }]; }, ['ee'.repeat(32), TAC]);
    await two.page.click('#b-go');
    await two.page.waitForSelector('#b-sent [data-move-now]', { timeout: 8000 });
    ok(/Paid to your Taproot address/.test(await text(two.page, '#b-sent')) && /Move 1\.01366801 TAC · fee (about|up to) [\d,]+ sats/.test(await text(two.page, '#b-sent [data-move-now]')), `the filled swap says where it paid and offers the move with its fee (${await text(two.page, '#b-sent')})`);
    ok(!/from your swap/.test(await text(two.page, '#b-brd')), 'and it is not said twice');
    ok(/\+1\.01366801 to move/.test(await text(two.page, '#b-get-bal')), `the balance says what is waiting (${await text(two.page, '#b-get-bal')})`);
    await two.page.click('#b-sent [data-move-now]');
    await two.page.waitForFunction(() => /Moved 1\.01366801 TAC/.test(document.querySelector('#b-q').textContent), null, { timeout: 8000 });
    const mv = await calls(two.page, 'move');
    ok(mv.length === 1 && mv[0].swap === true && mv[0].vout === 1, `one press moves that output (${JSON.stringify(mv)})`);
    await two.page.close();
  }
  ok(/Balance 0 TAC/.test(await text(page, '#b-bal')) && /^Move your TAC first$/.test(await text(page, '#b-go')), 'paying TAC, the balance is still the trading address\'s, and the button leads to the move');
  await page.click('#b-go'); await page.click('[data-move-yes]');
  await page.waitForFunction(() => /Moved 1\.01366801 TAC/.test(document.querySelector('#b-q').textContent), null, { timeout: 8000 });
  const mv = (await calls(page, 'move'))[0];
  ok(mv && mv.txid === 'ee'.repeat(32) && mv.vout === 1 && mv.swap === true && mv.assetIdHex === TAC, `the move is of output 1, as a swap's receipt (${JSON.stringify(mv)})`);
  await page.close();
}

console.log('the swap');
{
  const { page, errs, csp } = await fresh('/swap/#bitcoin');
  await laneReady(page);
  await page.click('#b-go');
  await page.waitForFunction(() => /Balance 0\.05 tETH/.test(document.querySelector('#b-bal').textContent), null, { timeout: 8000 });
  await type(page, '0.00002');
  await page.click('#b-go');
  await page.waitForFunction(() => /Waiting for a Bitcoin block/.test(document.querySelector('#b-sent').textContent), null, { timeout: 8000 });
  const sw = await calls(page, 'swap');
  ok(sw.length === 1 && sw[0].fromAid === TETH && sw[0].toAid === TAC && sw[0].amountIn === '2000' && sw[0].minOut === '16398524', `the swap is asked for the exact amount with the floor shown (${JSON.stringify(sw[0])})`);
  const sent = await text(page, '#b-sent');
  ok(/Waiting for a Bitcoin block/.test(sent) && /0\.00002 tETH → about 0\.16564166 TAC/.test(sent), `while it waits it says what is expected (${sent})`);
  ok(/At least 0\.16398524 TAC, or your tETH comes back/.test(sent) && /Sent just now/.test(sent) && sent.includes('cccccccccc'), 'with the floor, that a miss returns the tETH, and how long ago it was sent');
  ok((await page.getAttribute('#b-sent a', 'href')) === `https://mempool.space/tx/${'cc'.repeat(32)}`, 'it links the transaction');
  ok(await page.inputValue('#b-amt') === '' && (await text(page, '#b-q')) === '', 'the amount is cleared, and no progress line is left behind');
  ok(!(await page.$('#b-sent [data-dismiss]')), 'a swap still waiting cannot be dismissed');
  // the explorer sees it in a block: the swap says so, still unsettled
  MEMPOOL_STATUS = { confirmed: true, block_height: 800123 };
  await page.waitForFunction(() => /In block 800123/.test(document.querySelector('#b-sent').textContent), null, { timeout: 40000 });
  ok(/The pool settles it/.test(await text(page, '#b-sent')), 'once it is in a block it says the pool settles it');
  await page.evaluate(() => { window.__stub.outcome = 'filled'; });
  await page.waitForFunction(() => /Filled/.test(document.querySelector('#b-sent').textContent), null, { timeout: 40000 });
  ok(/Filled.*0\.00002 tETH → 0\.165 TAC/.test(await text(page, '#b-sent')) && await page.$eval('#b-sent > div', (e) => e.classList.contains('ok')), 'when the pool takes it, it says what was got');
  // a refund: a second row above the first
  await type(page, '0.00002');
  await page.evaluate(() => { window.__stub.outcome = 'refunded'; });
  await page.click('#b-go');
  await page.waitForFunction(() => /Returned/.test(document.querySelector('#b-sent > div').textContent), null, { timeout: 40000 });
  ok(/Returned.*0\.00002 tETH back/.test(await text(page, '#b-sent > div')) && /The pool had moved past your floor/.test(await text(page, '#b-sent > div')) && await page.$eval('#b-sent > div', (e) => e.classList.contains('warn')), 'a swap the pool moved past says the tETH came back');
  ok((await page.$$('#b-sent > div')).length === 2, 'and the filled one is kept below it');
  const kept = await page.evaluate(() => JSON.parse(localStorage.getItem('tacit-swap-btc-sent-v1')).map((x) => x.state));
  ok(kept.join() === 'refunded,filled', `both are kept for the next visit (${kept})`);
  await page.click('#b-sent > div:first-child [data-dismiss]');
  ok((await page.$$('#b-sent > div')).length === 1 && (await page.evaluate(() => JSON.parse(localStorage.getItem('tacit-swap-btc-sent-v1')).length)) === 1, 'a settled swap can be dismissed, and stays dismissed');
  // a failure
  await page.evaluate(() => { window.__stub.fail.swap = 'the pool moved past your floor: quote it again'; });
  await type(page, '0.00001');
  await page.click('#b-go');
  await page.waitForFunction(() => /quote it again/.test(document.querySelector('#b-q').textContent), null, { timeout: 8000 });
  ok(await page.$eval('#b-q', (e) => e.classList.contains('err')) && !(await page.$eval('#b-go', (e) => /Swapping/.test(e.textContent))), 'a swap that fails says why and frees the button');
  ok(errs.length === 0 && csp.length === 0, `no page errors or CSP violations (${errs.concat(csp).join(' | ')})`);
  await page.close();
}

console.log('a swap sent before a reload');
{
  MEMPOOL_STATUS = { confirmed: false };
  const entry = { txid: 'dd'.repeat(32), from: TETH, to: TAC, din: '2000', quoted: '16564166', floor: '16398524', at: Date.now() - 4 * 60e3, state: 'waiting', block: null };
  const r = await fresh('/swap/#bitcoin', undefined, { 'tacit-swap-btc-sent-v1': JSON.stringify([entry]) });
  await laneReady(r.page);
  await r.page.waitForFunction(() => /Waiting for a Bitcoin block/.test(document.querySelector('#b-sent').textContent), null, { timeout: 8000 });
  ok(/Sent 4 min ago/.test(await text(r.page, '#b-sent')) && (await calls(r.page, 'swap')).length === 0, 'a swap sent before the page was reloaded is still shown, with its age, and nothing is sent again');
  await r.page.evaluate(() => { window.__stub.outcome = 'filled'; });
  await r.page.waitForFunction(() => /Filled/.test(document.querySelector('#b-sent').textContent), null, { timeout: 15000 });
  ok(/Filled.*0\.00002 tETH → 0\.165 TAC/.test(await text(r.page, '#b-sent')), 'and it is followed to the end: it was filled');
  await r.page.close();
  // the explorer does not know it, and it was sent long enough ago for that to mean something: it says so, and that nothing was spent if it was dropped
  MEMPOOL_STATUS = null;
  const lost = await fresh('/swap/#bitcoin', undefined, { 'tacit-swap-btc-sent-v1': JSON.stringify([{ ...entry, at: Date.now() - 30 * 60e3 }]) });
  await laneReady(lost.page);
  await lost.page.waitForFunction(() => /Not showing on mempool\.space/.test(document.querySelector('#b-sent').textContent), null, { timeout: 8000 });
  ok(/If it was dropped, nothing was spent/.test(await text(lost.page, '#b-sent')) && !!(await lost.page.$('#b-sent [data-dismiss]')), 'a swap the explorer has never seen says so, that a dropped one spent nothing, and can be dismissed');
  await lost.page.close();
  MEMPOOL_STATUS = { confirmed: false };
  const bad = await fresh('/swap/#bitcoin', undefined, { 'tacit-swap-btc-sent-v1': JSON.stringify([{ ...entry, txid: 'zz', din: 'x' }, { ...entry, state: 'filled', got: '16500000', at: Date.now() - 3 * 864e5 }]) });
  await laneReady(bad.page);
  ok(await bad.page.isHidden('#b-sent'), 'a damaged record, or a settled one a day old, is ignored');
  await bad.page.close();
}

console.log('swaps still waiting are never dropped');
{
  MEMPOOL_STATUS = { confirmed: false };
  const mk = (i, o = {}) => ({ txid: i.toString(16).padStart(2, '0').repeat(32), from: TETH, to: TAC, din: '2000', quoted: '16564166', floor: '16398524', at: Date.now() - i * 60e3, state: 'waiting', block: null, ...o });
  const settled = (i) => mk(i, { state: 'filled', got: '16500000' });
  // seven waiting (one of them over a day old) and two settled: the waiting ones all stay, the settled ones have no room
  let r = await fresh('/swap/#bitcoin', undefined, { 'tacit-swap-btc-sent-v1': JSON.stringify([mk(1), mk(2), mk(3), mk(4), mk(5), mk(6, { at: Date.now() - 30 * 3600e3 }), mk(7), settled(8), settled(9)]) });
  await laneReady(r.page);
  await r.page.waitForFunction(() => document.querySelector('#b-sent') && !document.querySelector('#b-sent').hidden, null, { timeout: 8000 });
  let rows = await r.page.$$eval('#b-sent > div', (els) => els.map((e) => e.textContent.replace(/\s+/g, ' ')));
  ok(rows.length === 7 && rows.every((t) => /Waiting|In block|Not showing/.test(t)), `seven swaps waiting are all kept, a day old or not, past the five that settled ones are held to (${rows.length})`);
  await r.page.close();
  // two waiting and five settled: the settled ones fill what is left of the five
  r = await fresh('/swap/#bitcoin', undefined, { 'tacit-swap-btc-sent-v1': JSON.stringify([settled(1), mk(2), settled(3), settled(4), mk(5), settled(6), settled(7)]) });
  await laneReady(r.page);
  await r.page.waitForFunction(() => document.querySelector('#b-sent') && !document.querySelector('#b-sent').hidden, null, { timeout: 8000 });
  rows = await r.page.$$eval('#b-sent > div', (els) => els.map((e) => e.textContent.replace(/\s+/g, ' ')));
  ok(rows.length === 5 && rows.filter((t) => /Waiting for a Bitcoin block/.test(t)).length === 2 && rows.filter((t) => /Filled/.test(t)).length === 3, `two waiting and three of the settled ones make the five (${rows.length})`);
  await r.page.close();
  // a swap sent while five are waiting is not the one that pushes the oldest out
  r = await fresh('/swap/#bitcoin', undefined, { 'tacit-swap-btc-sent-v1': JSON.stringify([mk(1), mk(2), mk(3), mk(4), mk(5)]) });
  await laneReady(r.page);
  await r.page.click('#b-go');
  await r.page.waitForFunction(() => /Balance 0\.05 tETH/.test(document.querySelector('#b-bal').textContent), null, { timeout: 8000 });
  await type(r.page, '0.00002');
  await r.page.click('#b-go');
  await r.page.waitForFunction(() => document.querySelectorAll('#b-sent > div').length === 6, null, { timeout: 8000 });
  const kept = await r.page.evaluate(() => JSON.parse(localStorage.getItem('tacit-swap-btc-sent-v1')).length);
  ok(kept === 6, `a sixth swap sent beside five waiting evicts none of them (${kept} kept)`);
  await r.page.close();
}

console.log('how a settled swap is told');
{
  MEMPOOL_STATUS = { confirmed: false };
  const entry = { txid: 'dd'.repeat(32), from: TETH, to: TAC, din: '2000', quoted: '16564166', floor: '16398524', at: Date.now() - 4 * 60e3, state: 'waiting', block: null };
  const told = async (outcome, reason) => {
    const r = await fresh('/swap/#bitcoin', undefined, { 'tacit-swap-btc-sent-v1': JSON.stringify([entry]) });
    await laneReady(r.page);
    await r.page.evaluate(([o, why]) => { window.__stub.outcome = o; window.__stub.reason = why; }, [outcome, reason]);
    await r.page.waitForFunction(() => /Filled|Returned/.test(document.querySelector('#b-sent').textContent), null, { timeout: 15000 });
    const t = await text(r.page, '#b-sent');
    await r.page.close();
    return t;
  };
  let t = await told('refunded', 'slippage: delta_out_actual < max(1, min_out)');
  ok(/Returned/.test(t) && /The pool had moved past your floor/.test(t), `a refund for slippage says the pool moved past the floor (${t})`);
  t = await told('refunded', 'expired');
  ok(/Returned/.test(t) && /expired before the pool settled it/.test(t) && !/moved past your floor/.test(t), `a refund because the swap expired says that (${t})`);
  t = await told('refunded', 'pool validation tag not verified');
  ok(/The pool passed on it \(pool validation tag not verified\)/.test(t) && !/moved past your floor/.test(t), `any other reason is named, not called a price move (${t})`);
  t = await told('filled-nofigure');
  ok(/Filled.*0\.00002 tETH → about 0\.16564166 TAC/.test(t), `a fill whose figure was not read shows the quote as about (${t})`);
}

console.log('a price at every size');
{
  const { page } = await fresh('/swap/#bitcoin');
  const got = await page.evaluate(async () => { const m = await import('/swap/bitcoin.js'); return [100000, 120000, 123456, 99999.96, 1e6, 1234567.89, 3e9, 8282.4167, 1, 10, 100.5, 0.5, 0.0012, 0.00123456, 1.5e-9, 0, NaN].map((x) => m.priceText(x)); });
  const want = ['100000', '120000', '123456', '100000', '1000000', '1234568', '3000000000', '8282.42', '1', '10', '100.5', '0.5', '0.0012', '0.001235', '0.0000000015', '0', '0'];
  ok(got.join() === want.join(), `prices read in plain notation, zeros dropped only after a decimal point (${got.join(' ')})`);
  await page.close();
}

console.log('two quick turns of the switch make one lane');
{
  const { page } = await fresh('/swap/');
  // the switch turned on, off and on again before the lane's code has arrived
  await page.evaluate(() => { const on = document.querySelector('[data-mode=bitcoin]'); on.click(); document.querySelector('[data-mode=wallet]').click(); on.click(); });
  await laneReady(page);
  await page.click('#b-go');
  await page.waitForFunction(() => window.__stub.unlocked, null, { timeout: 8000 });
  await sleep(300);
  ok((await calls(page, 'signIn')).length === 1, `one press of the button opens the key once, not once for each lane bound to the host (${(await calls(page, 'signIn')).length})`);
  await page.close();
}

console.log('the other direction, and sats');
{
  const { page } = await fresh('/swap/#bitcoin');
  await laneReady(page);
  await page.click('#b-go');
  await page.waitForFunction(() => /Balance 0\.05 tETH/.test(document.querySelector('#b-bal').textContent), null, { timeout: 8000 });
  await type(page, '0.00002');
  await page.click('#b-flip');
  ok(/TAC/.test(await text(page, '#b-pay-coin')) && /tETH/.test(await text(page, '#b-get-coin')) && await page.inputValue('#b-amt') === '', 'flipping swaps the two sides and clears the amount');
  ok(/Balance 0 TAC/.test(await text(page, '#b-bal')), 'the balance follows the pay side');
  await type(page, '1');
  ok(/Not enough TAC on Bitcoin/.test(await text(page, '#b-go')), 'TAC the key does not hold is refused');
  await page.close();
}
{
  const { page } = await fresh('/swap/#bitcoin');
  await page.waitForFunction(() => window.__stub);
  await page.evaluate(() => { window.__stub.sats = 1000; });
  await laneReady(page);
  await page.click('#b-go');
  await page.waitForFunction(() => /Balance 0\.05 tETH/.test(document.querySelector('#b-bal').textContent), null, { timeout: 8000 });
  await type(page, '0.00002');
  await page.waitForFunction(() => /Add sats for the Bitcoin fees/.test(document.querySelector('#b-go').textContent), null, { timeout: 8000 });
  ok(true, 'with fewer sats than the fees need, the button asks for sats');
  await page.click('#b-go');
  ok((await calls(page, 'fund')).length === 1 && (await calls(page, 'swap')).length === 0, 'pressing it opens the fund dialog and sends nothing');
  await page.close();
}

console.log('the pool view');
const FLAG = { 'tacit-btc-pool-add-v1': '1' };
const poolReady = (page) => page.waitForFunction(() => /Holds/.test(document.querySelector('#pl-stats')?.textContent || ''), null, { timeout: 10000 });
{
  const { page, errs, csp } = await fresh('/swap/#bitcoin');
  await laneReady(page);
  const sw = await page.$$eval('#b-lm [role=radio]', (els) => els.map((e) => [e.dataset.lview, e.getAttribute('aria-checked')]));
  ok(sw.length === 2 && sw[0][0] === 'swap' && sw[0][1] === 'true' && sw[1][0] === 'pool', `the lane has a Swap and a Pool view, on Swap (${JSON.stringify(sw)})`);
  ok(await visible(page, '#b-swapv') && !(await visible(page, '#b-pool')), 'the swap form is shown and the pool is not');
  await page.click('[data-lview=pool]');
  await poolReady(page);
  ok(!(await visible(page, '#b-swapv')) && await visible(page, '#b-pool') && await page.getAttribute('[data-lview=pool]', 'aria-checked') === 'true', 'the Pool view replaces the swap form');
  const st = await text(page, '#pl-stats');
  ok(/Holds\s*\S+\s*0\.0002 tETH · 1\.82704255 TAC/.test(st), `it says what the pool holds, in dollars first (${st.slice(0, 120)})`);
  ok(/1 tETH\s*9135\.\d+ TAC/.test(st) && /market 9135\.\d+ · in line/.test(st), `and the price against the market (${st.slice(0, 200)})`);
  ok(/0\.30% of each swap/.test(await text(page, '#pl-line')) && /Last swap in block 978,339/.test(await text(page, '#pl-line')), 'its fee and the block of its last swap');
  ok(/tETH \/ TAC/.test(await text(page, '#b-pool .pl-t')) && (await page.$$('#b-pool .pl-t svg')).length === 2, 'the pair is named, with both marks');
  ok(!(await visible(page, '#pl-addbox')) && /paused for maintenance/.test(await text(page, '#pl-off')), 'adding is paused: no form without the flag, and the page says so');
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/pool-on.png`, fullPage: true });
  await page.click('#b-pool [data-view=swap]');
  ok(await visible(page, '#b-swapv') && !(await visible(page, '#b-pool')), '"Swap in this pool" returns to the swap form');
  ok(errs.length === 0 && csp.filter((x) => !/tacit-node-gw/.test(x)).length === 0, `no page errors or CSP violations from the pool view (${errs.concat(csp).join(' | ')})`);
  await page.close();
}

console.log('a pool far from the market');
{
  // the market prices tETH 16 times higher than the stub pool does, as the live pool stood on 2026-12-02
  const { page, errs, csp } = await fresh('/swap/#bitcoin', { width: 1100, height: 1400 }, FLAG);
  await page.addInitScript(() => { window.__tacitBtcMarket = { perEth: 150000, ethUsd: 1663 }; });
  await page.reload();
  await laneReady(page);
  await page.evaluate((u) => { window.__stub.bal[u.TAC] = 1000000000n; window.__stub.bridged = false; }, { TAC });
  await page.click('#b-go');
  await page.waitForFunction(() => window.__stub.unlocked && /Balance 0\.05 tETH/.test(document.querySelector('#b-bal').textContent), null, { timeout: 8000 });
  await type(page, '0.00002');
  const r = await text(page, '#b-rcpt');
  ok(/Market price\s*1 tETH ≈ 150000 TAC/.test(r) && /Against the market\s*about 94% less/.test(r) && await page.$eval('#b-rcpt dd.err', () => true).catch(() => false), `a swap says the market price and how far under it is (${r.slice(0, 220)})`);
  ok(/Type 94 to accept/.test(await text(page, '#b-typetext')) && await page.$eval('#b-go', (e) => e.disabled), 'a 1.4% price impact does not hide it: the swap waits for the number');
  await page.fill('#b-acktype', '94');
  ok(!(await page.$eval('#b-go', (e) => e.disabled)) && (await calls(page, 'swap')).length === 0, 'typed, the button is ready (and nothing was sent by typing)');
  await page.click('#b-flip');
  await type(page, '0.1');
  ok(/about \d+% more/.test(await text(page, '#b-rcpt')) && !(await visible(page, '#b-ack')), 'the cheap direction says it is above the market and asks for nothing');
  await page.click('[data-lview=pool]');
  await poolReady(page);
  const st = await text(page, '#pl-stats');
  ok(/Holds\$/.test(st.replace(/\s+/g, '')) && /market 150000 · 94% below/.test(st), `the pool says what it holds is worth and the market (${st.slice(0, 260)})`);
  ok(/priced far from the market: it gives 94% less TAC for tETH/.test(await text(page, '#pl-mkt')), `and warns in words (${await text(page, '#pl-mkt')})`);
  await page.fill('#pl-amt-a', '0.00002');
  await page.waitForFunction(() => !document.querySelector('#pl-ack').hidden, null, { timeout: 5000 });
  const t = await text(page, '#pl-typetext');
  const m = /lose about (\d+)% .*Type (\d+) to add anyway/.exec(t);
  ok(!!m && m[1] === m[2] && Number(m[1]) > 40 && await page.$eval('#pl-go', (e) => e.disabled), `adding says what is lost and waits for the number (${t})`);
  await page.fill('#pl-acktype', m ? m[1] : '0');
  ok((await calls(page, 'add')).length === 0 && /Add liquidity/.test(await text(page, '#pl-go')), `typed, still nothing is sent until the press (${await text(page, '#pl-go')})`);
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/pool-off-market.png`, fullPage: true });
  ok(errs.length === 0 && csp.filter((x) => !/tacit-node-gw|api\.tacit/.test(x)).length === 0, `no page errors or CSP violations (${errs.concat(csp).join(' | ')})`);
  await page.close();
}

console.log('no market price');
{
  const { page } = await fresh('/swap/#bitcoin');
  await page.addInitScript(() => { window.__tacitBtcMarket = null; });
  await page.reload();
  await laneReady(page);
  await page.click('#b-go');
  await page.waitForFunction(() => window.__stub.unlocked, null, { timeout: 8000 });
  await type(page, '0.00002');
  await page.waitForFunction(() => /could not be read/.test(document.querySelector('#b-rcpt')?.textContent || ''), null, { timeout: 12000 });
  ok(await visible(page, '#b-ackl') && /compared this price with the market myself/.test(await text(page, '#b-acktext')) && await page.$eval('#b-go', (e) => e.disabled), 'with no market price the swap asks for a tick and says why');
  await page.close();
}

console.log('adding liquidity');
{
  const { page, errs, csp } = await fresh('/swap/#bitcoin', { width: 1100, height: 1400 }, FLAG);
  await laneReady(page);
  await page.evaluate((u) => { window.__stub.bal[u.TAC] = 1000000000n; window.__stub.bridged = false; }, { TAC });
  await page.click('[data-lview=pool]');
  await poolReady(page);
  ok(await visible(page, '#pl-addbox') && !(await visible(page, '#pl-off')), 'a key that has switched adding on sees the form');
  ok(/Open your Tacit wallet/.test(await text(page, '#pl-go')), 'with no key open the button asks to open it');
  await page.click('#pl-go');
  await page.waitForFunction(() => window.__stub.unlocked && /Balance 0\.05 tETH/.test(document.querySelector('#pl-ba').textContent) && /Balance 10 TAC/.test(document.querySelector('#pl-bb').textContent), null, { timeout: 8000 });
  ok(true, 'opening the key shows both balances');
  ok(/Enter an amount/.test(await text(page, '#pl-go')) && await page.$eval('#pl-go', (e) => e.disabled), 'with nothing typed it waits for an amount');
  await page.fill('#pl-amt-a', '0.00002');
  await page.waitForFunction(() => document.querySelector('#pl-amt-b').value === '0.18270426', null, { timeout: 5000 });
  ok(true, 'typing tETH fills the TAC at the pool’s price (0.18270426, rounded up)');
  const rc = await text(page, '#pl-rcpt');
  ok(/You put in\s*0\.00002 tETH \+ 0\.18270426 TAC/.test(rc) && /191,156 of the pool’s 2,102,722 shares/.test(rc) && /Your share\s*9\.1%/.test(rc), `the receipt names both deposits, the shares and the share of the pool (${rc})`);
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/pool-add.png`, fullPage: true });
  ok(/^Add liquidity$/.test(await text(page, '#pl-go')) && !(await page.$eval('#pl-go', (e) => e.disabled)), 'the button says Add liquidity');
  await page.fill('#pl-amt-b', '1');
  await page.waitForFunction(() => document.querySelector('#pl-amt-a').value !== '0.00002', null, { timeout: 5000 });
  ok(await page.inputValue('#pl-amt-a') === '0.00010947', `typing 1 TAC fills the tETH the other way, rounded up (${await page.inputValue('#pl-amt-a')})`);
  await page.click('[data-pmax]');
  await page.waitForFunction(() => /Add liquidity/.test(document.querySelector('#pl-go').textContent), null, { timeout: 5000 });
  const mx = [await page.inputValue('#pl-amt-a'), await page.inputValue('#pl-amt-b')];
  ok(mx[1] === '10' || Number(mx[1]) <= 10, `Max takes what both balances allow, no more than the TAC held (${mx.join(' tETH / ')} TAC)`);
  await page.fill('#pl-amt-a', '0.00002');
  await page.waitForFunction(() => document.querySelector('#pl-amt-b').value === '0.18270426', null, { timeout: 5000 });
  await page.click('#pl-go');
  await page.waitForFunction(() => document.querySelectorAll('#pl-sent > div').length === 1, null, { timeout: 8000 });
  const add = (await calls(page, 'add'))[0];
  ok(add && add.deltaA === '2000' && add.deltaB === '18270426' && add.poolId === 'aa'.repeat(32), `it sends the add for exactly those amounts (${JSON.stringify(add)})`);
  ok(/Waiting for Bitcoin/.test(await text(page, '#pl-sent')) && /0\.00002 tETH \+ 0\.18270426 TAC/.test(await text(page, '#pl-sent')) && await page.inputValue('#pl-amt-a') === '', 'the sent add is listed as waiting, and the form is cleared');
  await page.evaluate(() => { window.__stub.poolOp = 'added'; });
  await page.waitForFunction(() => /In the pool/.test(document.querySelector('#pl-sent').textContent), null, { timeout: 25000 });
  ok(true, 'once the pool has taken it, it says In the pool');
  ok(errs.length === 0 && csp.filter((x) => !/tacit-node-gw/.test(x)).length === 0, `no page errors or CSP violations from the pool view (${errs.concat(csp).join(' | ')})`);
  await page.close();
}

console.log('adding liquidity: what stops it');
{
  const { page } = await fresh('/swap/#bitcoin', { width: 1100, height: 1400 }, FLAG);
  await laneReady(page);
  await page.evaluate(() => { window.__stub.bridged = false; });
  await page.click('[data-lview=pool]'); await poolReady(page);
  await page.click('#pl-go');
  await page.waitForFunction(() => window.__stub.unlocked && /Balance 0\.05 tETH/.test(document.querySelector('#pl-ba').textContent), null, { timeout: 8000 });
  ok(/swap part of it for TAC/.test(await text(page, '#pl-q')), `holding only tETH, it says why and points to the swap (${await text(page, '#pl-q')})`);
  await page.fill('#pl-amt-a', '0.00002');
  await page.waitForFunction(() => /Not enough TAC/.test(document.querySelector('#pl-go').textContent), null, { timeout: 5000 });
  ok(await page.$eval('#pl-go', (e) => e.disabled), 'and the button names the token that is short');
  await page.click('#pl-q [data-view=swap]');
  ok(await visible(page, '#b-swapv'), 'the link goes to the swap form');
  await page.close();
}
{
  const { page } = await fresh('/swap/#bitcoin', { width: 1100, height: 1400 }, FLAG);
  await laneReady(page);
  await page.evaluate((u) => { window.__stub.bal[u.TAC] = 1000000000n; window.__stub.sats = 1000; window.__stub.bridged = false; }, { TAC });
  await page.click('[data-lview=pool]'); await poolReady(page);
  await page.click('#pl-go');
  await page.waitForFunction(() => window.__stub.unlocked && /Balance 10 TAC/.test(document.querySelector('#pl-bb').textContent), null, { timeout: 8000 });
  await page.fill('#pl-amt-a', '0.00002');
  await page.waitForFunction(() => /Add sats for the Bitcoin fees/.test(document.querySelector('#pl-go').textContent), null, { timeout: 5000 });
  await page.click('#pl-go');
  ok((await calls(page, 'fund')).length === 1 && (await calls(page, 'add')).length === 0, 'with too few sats the button asks for them, opens the fund dialog and sends nothing');
  await page.close();
}
{
  const { page } = await fresh('/swap/#bitcoin', { width: 1100, height: 1400 }, FLAG);
  await laneReady(page);
  await page.evaluate((u) => { window.__stub.bal[u.TAC] = 1000000000n; window.__stub.pending = 2; window.__stub.bridged = false; }, { TAC });
  await page.click('[data-lview=pool]'); await poolReady(page);
  await page.click('#pl-go');
  await page.waitForFunction(() => window.__stub.unlocked && /Balance 10 TAC/.test(document.querySelector('#pl-bb').textContent), null, { timeout: 8000 });
  await page.fill('#pl-amt-a', '0.00002');
  await page.waitForFunction(() => /A swap is settling/.test(document.querySelector('#pl-go').textContent), null, { timeout: 5000 });
  ok(await page.$eval('#pl-go', (e) => e.disabled) && /2 swaps settling/.test(await text(page, '#pl-line')), 'while swaps are settling in the pool the add waits, and the pool says how many');
  await page.close();
}
{
  const { page } = await fresh('/swap/#bitcoin', { width: 1100, height: 1400 }, FLAG);
  await laneReady(page);
  await page.evaluate((u) => { window.__stub.bal[u.TETH] = 0n; window.__stub.bal[u.TAC] = 1000000000n; }, { TETH, TAC });
  await page.click('[data-lview=pool]'); await poolReady(page);
  await page.click('#pl-go');
  await page.waitForFunction(() => window.__stub.unlocked && /Balance 10 TAC/.test(document.querySelector('#pl-bb').textContent), null, { timeout: 8000 });
  await page.waitForFunction(() => /Move your bridged tETH first/.test(document.querySelector('#pl-go').textContent), null, { timeout: 8000 });
  ok(/0\.1 tETH you bridged sits at your Taproot address/.test(await text(page, '#pl-brd')), 'tETH bridged to the Taproot address is named in the pool view, and the button says to move it first');
  await page.click('#pl-go');
  await page.waitForSelector('#pl-brd [data-move-yes]');
  ok(/Move 0\.1 tETH to your trading address/.test(await text(page, '#pl-brd')), 'pressing it asks to move the note, with the fee');
  await page.click('#pl-brd [data-move-yes]');
  await page.waitForFunction(() => window.__stub.calls.some((c) => c.name === 'move'), null, { timeout: 8000 });
  ok((await calls(page, 'move')).length === 1, 'confirming moves it');
  await page.close();
}
{
  const { page } = await fresh('/swap/#bitcoin', { width: 1100, height: 1400 });
  await laneReady(page);
  await page.evaluate(() => { window.__stub.position = true; });
  await page.click('[data-lview=pool]'); await poolReady(page);
  ok(/Open your Tacit wallet/.test(await text(page, '#pl-pos')), 'with no key open, the pool offers to open it to show the key\'s share');
  await page.click('#pl-pos [data-punlock]');
  await page.waitForFunction(() => /of the pool/.test(document.querySelector('#pl-pos')?.textContent || ''), null, { timeout: 8000 });
  const ps = await text(page, '#pl-pos');
  ok(/1%.*of the pool/.test(ps) || /\d+(\.\d+)?% of the pool/.test(ps), `a key with liquidity sees its share (${ps})`);
  ok(/about 0\.000002 tETH and 0\.01827042 TAC/.test(ps) && (!!(await page.$('#pl-pos [data-prgo]')) || /paused for maintenance/.test(ps)), 'with what it is worth, and the way to take it out (or a plain note while that is paused)');
  await page.close();
}
{
  const { page } = await fresh('/swap/#bitcoin');
  const m = await page.evaluate(async () => {
    const x = await import('/swap/bitcoin-pool.js'), ra = 178275n, rb = 20668520n, S = 1911566n, out = [];
    for (let a = 1n; a < 400000n; a += 7919n) {
      const p = x.addPlan({ ra, rb, supply: S, side: 'a', amount: a }), q = x.addPlan({ ra, rb, supply: S, side: 'b', amount: a * 100n });
      for (const r of [p, q]) {
        const want = (r.da * S) / ra < (r.db * S) / rb ? (r.da * S) / ra : (r.db * S) / rb;
        out.push(r.shares === want && r.shares === x.sharesFor(r.da, r.db, ra, rb, S) && r.da * rb >= r.db * ra - ra && r.db * ra >= r.da * rb - rb);
      }
    }
    const mx = x.addMax({ ra, rb, supply: S, ba: 5000n, bb: 10n ** 9n }), mb = x.addMax({ ra, rb, supply: S, ba: 10n ** 9n, bb: 500000n });
    return { all: out.every(Boolean), n: out.length, mx: mx && [String(mx.da), String(mx.db)], mb: mb && mb.db <= 500000n && mb.da <= 10n ** 9n, none: x.addPlan({ ra, rb, supply: S, side: 'a', amount: 0n }), pct: [x.pctText(0), x.pctText(0.4), x.pctText(909), x.pctText(2500)] };
  });
  ok(m.all && m.n > 100, `an add's share is always the pool's own floor(min(a·S/Ra, b·S/Rb)), and its two sides are at the pool's price within a unit (${m.n} amounts)`);
  ok(m.mx && m.mx[0] === '5000' && m.mb === true && m.none === null, `Max stops at the side that runs out first (${JSON.stringify(m.mx)})`);
  ok(m.pct.join() === '0%,<0.01%,9.1%,25.0%', `shares read as percentages (${m.pct.join(' ')})`);
  await page.close();
}

console.log('what the form says around an add');
{
  // the one test key opens the pool's forms in this browser alone (the public switches stay off)
  const { page } = await fresh('/swap/#bitcoin', { width: 1100, height: 1400 }, { 'tacit-btc-pool-test-v1': '1' });
  await laneReady(page);
  await page.evaluate((u) => { window.__stub.bal[u.TAC] = 1000000000n; window.__stub.bridged = false; }, { TAC });
  await page.click('[data-lview=pool]'); await poolReady(page);
  await page.click('#pl-go');
  await page.waitForFunction(() => window.__stub.unlocked && /Balance 10 TAC/.test(document.querySelector('#pl-bb').textContent), null, { timeout: 8000 });
  await page.fill('#pl-amt-a', '0.00002');
  const rc = await text(page, '#pl-rcpt');
  ok(/up to 3 pairs of Bitcoin transactions/.test(rc) && /keep about 4,000 sats/.test(rc) && /one Bitcoin block or several/.test(rc) && !/Taking it out/.test(rc), `before the press it says what is sent, the fees, how long, and that it cannot be taken out here (${rc.slice(0, 300)})`);
  await page.evaluate((u) => { window.__stub.afterAdd = () => { window.__stub.bal[u.TAC] = 0n; }; }, { TAC });
  await page.click('#pl-go');
  await page.waitForFunction(() => /Waiting for Bitcoin/.test(document.querySelector('#pl-sent')?.textContent || ''), null, { timeout: 8000 });
  ok(await page.inputValue('#pl-amt-a') === '' && (await calls(page, 'add')).length === 1, 'one press sends one add and clears the fields');
  await page.waitForFunction(() => /Balance 0 TAC/.test(document.querySelector('#pl-bb').textContent), null, { timeout: 25000 });
  await page.fill('#pl-amt-a', '0.00002');
  await page.waitForFunction(() => /Waiting for your change/.test(document.querySelector('#pl-go').textContent), null, { timeout: 25000 });
  const q = await text(page, '#pl-q');
  ok(/change from your last add is on its way/.test(q) && !/swap part of it/.test(q), `while the change is unconfirmed it says so, and does not advise a swap (${q})`);
  await page.evaluate(() => { window.__stub.poolOp = 'passed'; });
  await page.waitForFunction(() => /The pool did not take it/.test(document.querySelector('#pl-sent')?.textContent || ''), null, { timeout: 25000 });
  ok(/ask in support/.test(await text(page, '#pl-sent')), 'an add the pool did not take is said to be, with what to do');
  await page.evaluate(() => { localStorage.setItem('tacit-btc-pool-adds-v1', JSON.stringify(JSON.parse(localStorage.getItem('tacit-btc-pool-adds-v1')).map((x) => ({ ...x, state: 'refunded' })))); });
  await page.reload(); await laneReady(page); await page.click('[data-lview=pool]'); await poolReady(page);
  await page.waitForFunction(() => /Returned to you/.test(document.querySelector('#pl-sent')?.textContent || ''), null, { timeout: 8000 });
  ok(/returned both tokens to your Taproot address\. Move them back/.test(await text(page, '#pl-sent')), 'a refunded add says where the tokens are and how to move them');
  await page.close();
}
{
  const { page } = await fresh('/swap/#bitcoin', { width: 1100, height: 1400 }, { 'tacit-btc-pool-test-v1': '1' });
  await laneReady(page);
  await page.evaluate((u) => { window.__stub.bal[u.TAC] = 1000000000n; window.__stub.bridged = false; window.__stub.diverged = true; }, { TAC });
  await page.click('[data-lview=pool]'); await poolReady(page);
  await page.waitForFunction(() => /Adding is paused/.test(document.querySelector('#pl-go').textContent), null, { timeout: 8000 });
  ok(await page.$eval('#pl-go', (e) => e.disabled) && /paused while the pool’s records are checked/.test(await text(page, '#pl-paused')), 'where the pool\u2019s records differ from the replay, adding is paused and says so plainly');
  await page.close();
}
console.log('taking liquidity out (switched on for this key)');
{
  const { page, errs } = await fresh('/swap/#bitcoin', { width: 1100, height: 1600 }, { 'tacit-btc-pool-remove-v1': '1' });
  await laneReady(page);
  await page.evaluate(() => { window.__stub.position = true; window.__stub.bridged = false; });
  await page.click('[data-lview=pool]'); await poolReady(page);
  await page.click('#pl-pos [data-punlock]');
  await page.waitForSelector('#pl-pos [data-prgo]', { timeout: 8000 });
  const t = await text(page, '#pl-pos');
  ok(/Burns\s*19,115 shares/.test(t) && /You get back\s*about 0\.00000199 tETH \+ 0\.018\d+ TAC/.test(t) && /your Bitcoin address, bc1qtestad/.test(t) && /6\.4 MB/.test(t) && /as it stands when it settles/.test(t), `it shows what burns, what comes back, where, the download and the risk (${t.slice(0, 400)})`);
  await page.click('#pl-pos [data-prgo]');
  await page.waitForFunction(() => /Confirm: remove liquidity/.test(document.querySelector('#pl-pos [data-prgo]')?.textContent || ''), null, { timeout: 5000 });
  ok((await calls(page, 'remove')).length === 0, 'the first press only asks to confirm');
  await page.click('#pl-pos [data-prgo]');
  await page.waitForFunction(() => /Remove:/.test(document.querySelector('#pl-sent')?.textContent || ''), null, { timeout: 8000 });
  const c = await calls(page, 'remove');
  ok(c.length === 1 && c[0].notes.length === 1 && c[0].notes[0].vout === 0, 'the second sends one remove of that share note');
  await page.evaluate(() => { window.__stub.poolOp = 'removed'; });
  await page.waitForFunction(() => /Taken out/.test(document.querySelector('#pl-sent')?.textContent || ''), null, { timeout: 25000 });
  ok(errs.length === 0, `no page errors (${errs.join(' | ')})`);
  await page.close();
}

console.log('a phone');
{
  const { page, errs, csp } = await fresh('/swap/#bitcoin', { width: 360, height: 800 });
  await laneReady(page);
  await page.click('#b-go');
  await page.waitForFunction(() => /Balance 0\.05 tETH/.test(document.querySelector('#b-bal').textContent), null, { timeout: 8000 });
  await type(page, '0.00002');
  await sleep(300);
  const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  ok(over <= 0, `the lane has no sideways scroll at 360 px (${over})`);
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/lane-phone.png`, fullPage: true });
  ok(errs.length === 0 && csp.length === 0, `no page errors or CSP violations (${errs.concat(csp).join(' | ')})`);
  await page.close();
}

await b.close(); server.close();
console.log(`\n${n} checks passed${fails ? `, ${fails} FAILED` : ''}`);
process.exit(fails ? 1 : 0);
