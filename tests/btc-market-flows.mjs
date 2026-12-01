#!/usr/bin/env node
// dapp/btc-market.js in a real browser against a scripted wallet: every executor call the
// page makes is recorded and checked against what its review screen promised — amounts,
// prices, the confirmed bounds on re-routes, stopping on errors that aren't safe to retry.
//   PLAYWRIGHT=<path to playwright-core> node tests/btc-market-flows.mjs
import { createServer } from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT || '/Users/z/zFi/node_modules/playwright-core');
const DAPP = new URL('../dapp/', import.meta.url).pathname;

// Pull every top-level `:root { … }` token block straight out of the real stylesheet
// (brace-balanced, not line-scoped) instead of hand-copying a token subset — a hand-copy
// silently drifts as tokens are added/renamed and lets a real "this var doesn't resolve"
// bug (e.g. a background using an undefined custom property) render invisibly-but-"fine"
// in tests while broken live. Only :root is pulled; component styles still come from the
// real market-page CSS slice below.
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
const HARNESS = `<!doctype html><html><head><meta charset="utf-8"><style>${
  (() => { const h = readFileSync(join(DAPP, 'classic.html'), 'utf8'); const i = h.indexOf('/* ── Market page (btc-market.js)'); const j = h.indexOf("/* ── TAC's Ethereum trading lane"); return extractRootBlocks(h) + 'body{font-family:monospace;background:#e8e0cc}' + h.slice(i, j); })()
}</style></head><body><div id="host"></div><div id="host2"></div>
<script type="module">
import { mountBtcMarket } from '/btc-market.js';
window.__mount = mountBtcMarket;
window.__ready = true;
</script></body></html>`;

const types = { '.js': 'text/javascript', '.html': 'text/html' };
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

// Installed into the page: a fake ctx whose book and executors each test scripts.
const SETUP = () => {
  const AID = 'aa'.repeat(32);
  const now = Math.floor(Date.now() / 1000);
  const TAC = (n) => String(BigInt(Math.round(n * 1e8)));
  const preauth = (id, tac, sats, extra = {}) => ({ kind: 'preauth', asset_id: AID, sale_id: id, seller_pubkey: '02' + id.padEnd(64, '0'), asset_opening: { amount: TAC(tac), blinding: '11'.repeat(32) }, min_price_sats: sats, expiry: now + 86400, created_at: now - 100, ...extra });
  const intent = (id, tac, sats, extra = {}) => ({ kind: 'intent', asset_id: AID, intent_id: id, maker_pubkey: '03' + id.padEnd(64, '0'), amount: TAC(tac), price_sats: sats, expiry: now + 86400, created_at: now - 100, ...extra });
  const bid = (id, tac, sats, extra = {}) => ({ bid_id: id, asset_id: AID, buyer_pubkey: '02' + id.padEnd(64, 'b'), amount: TAC(tac), price_sats: sats, expiry: now + 86400, created_at: now - 50, min_fill_amount: TAC(tac / 10), remaining_amount: TAC(tac), state: 'OPEN', ...extra });
  const W = window.__w = {
    calls: [], listings: [], bids: [], confirmAnswer: true, fail: {}, statuses: {},
    me: { pubHex: '02' + 'ee'.repeat(32), h160: 'ff'.repeat(20), unlocked: true, sats: 5_000_000, assetBase: BigInt(TAC(1000)) },
    preauth, intent, bid, TAC, AID,
  };
  const rec = (name, args) => { W.calls.push({ name, args: JSON.parse(JSON.stringify(args, (k, v) => (typeof v === 'bigint' ? v.toString() : v))) }); };
  const maybeFail = async (name, key) => {
    const f = W.fail[name];
    if (!f) return;
    const hit = typeof f === 'function' ? f(key) : f;
    if (hit) throw new Error(hit);
  };
  W.ctx = (aid = AID) => ({
    aid,
    asset: () => ({ ticker: W.ticker || 'TAC', decimals: 8, identityHtml: '<b>TAC</b>', markUnit: 200, change24h: -1.5, lastTradeTs: now - 600, vol24Sats: 100000, mcapSats: 1e9, holders: 12 }),
    listings: () => W.listings,
    loadListings: async () => { rec('loadListings', {}); },
    loadBids: async () => W.bids,
    // which lots the bridge tracks, by outpoint, as the wallet library answers it; W.track is { 'txid:vout': 'tracked' | 'untracked' | 'new' }
    tracking: async (raws) => new Map(raws.map((r) => r.asset_outpoint && `${r.asset_outpoint.txid}:${r.asset_outpoint.vout}`).filter((k) => k && W.track?.[k]).map((k) => [k, W.track[k]])),
    loadStats: async () => ({ trades: [{ ts: now - 60, price_sats: 20000, amount: TAC(100), txid: 'ab'.repeat(32) }] }),
    btcUsd: () => 100000,
    me: () => W.me,
    unlock: async () => { rec('unlock', {}); },
    fundSats: () => rec('fundSats', {}),
    feeRate: () => W.feeRate,
    takenIds: () => new Set(),
    flags: { varIntents: false, watchtower: { enabled: true, maxSats: 250000 } },
    exec: {
      takePreauthBatch: async (raws) => { rec('takePreauthBatch', raws.map((r) => r.sale_id)); await maybeFail('takePreauthBatch', raws.map((r) => r.sale_id).join()); return { commit_txid: 'c1'.repeat(32), reveal_txid: 'r1'.repeat(32) }; },
      takeAsk: async (raw, kind, amt, cb) => {
        const id = raw.sale_id || raw.intent_id;
        rec('takeAsk', { id, kind, amt: String(amt) });
        if (kind !== 'preauth') cb?.onClaimed?.();
        await maybeFail('takeAsk', id);
        return { reveal_txid: 'r2'.repeat(32) };
      },
      sellToBid: async (raw, fill) => {
        rec('sellToBid', { id: raw.bid_id, fill: fill == null ? null : String(fill) });
        await maybeFail('sellToBid', raw.bid_id);
        return { offer: { intent_id: 'i' + raw.bid_id.padEnd(31, '0') }, commit_txid: 'c3'.repeat(32) };
      },
      placeBid: async (o) => { rec('placeBid', o); return { bid_id: 'nb'.padEnd(32, '0'), expiry: now + o.expirySec }; },
      registerWatchtower: async (o) => { rec('registerWatchtower', o); },
      listForSale: async (o) => { rec('listForSale', { amountBase: String(o.amountBase), k: o.shape.k, perLotSats: o.shape.perLotSats, unit: o.unit, expirySec: o.expirySec }); return { txid: 'f1'.repeat(32) }; },
      cancelListing: async (raw) => { rec('cancelListing', raw.sale_id); await maybeFail('cancelListing', raw.sale_id); if (W.hold) await W.hold; },
      cancelOffer: async (raw) => rec('cancelOffer', raw.intent_id),
      offerNeedsSpend: async (raw) => { rec('offerNeedsSpend', raw.intent_id); return !!W.needsSpend; },
      cancelBid: async (raw) => rec('cancelBid', raw.bid_id),
      ensureAutoConfirm: () => rec('ensureAutoConfirm', {}),
      offerStatus: async ({ intentId }) => W.statuses[intentId] || 'posted',
    },
    bridged: W.bridgedNotes ? { list: async () => ({ notes: W.bridgedNotes, unread: 0 }), move: async (n, cb) => { rec('move', n.txid); cb?.('commit-start'); cb?.('reveal-start'); if (W.moveFail) throw new Error(W.moveFail); return { reveal_txid: 'cd'.repeat(32) }; } } : undefined,
    prepare: (raws) => rec('prepare', raws.map((r) => r.sale_id || r.intent_id)),
    onLotCheck: (fn) => { W.lotCheck = fn; return () => { if (W.lotCheck === fn) W.lotCheck = null; }; },
    afterBuyNote: (o) => (W.buyNote ? `<p class="bm-q">Shield it: ${o.got} for ${o.spent} sats</p>` : ''),   // (the page that hosts the sheet may say what to do with what was bought)
    after: {
      bought: async (o) => rec('bought', { amount: String(o.amount), ids: o.ids }),
      sold: async (o) => rec('sold', { amount: String(o.amount), ids: o.ids }),
      listed: async () => rec('listed', {}),
    },
    confirm: async (o) => { rec('confirm', { title: o.title, body: o.body }); return W.confirmAnswer; },
    toast: (m, k) => rec('toast', { m, k }),
    // Mirrors the real formatter: a verb names the operation, so a failed cancel is never "Trade failed".
    friendlyError: (e, o) => `${o?.verb || 'Trade'} failed: ${e?.message || String(e)}`,
    onError: (e) => rec('onError', { m: e?.message }),
    goBack: () => rec('goBack', {}),
  });
};

let passed = 0;
const systemChrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
  || (existsSync(systemChrome) ? systemChrome : undefined);
const b = await chromium.launch(executablePath ? { executablePath } : {});
async function fresh() {
  const page = await b.newPage({ viewport: { width: 1100, height: 900 } });
  const errs = [];
  page.on('pageerror', (e) => errs.push(e.message));
  await page.goto(`${BASE}/__harness.html`);
  await page.waitForFunction(() => window.__ready);
  await page.evaluate(SETUP);
  page.errs = errs;
  return page;
}
const mount = (page) => page.evaluate(() => { window.__ctl = window.__mount(document.getElementById('host'), window.__w.ctx()); });
const shot = async (page, n) => { if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${n}.png` }); };
const calls = (page, name) => page.evaluate((n) => window.__w.calls.filter((c) => !n || c.name === n), name);
const settle = (page, ms = 150) => page.waitForTimeout(ms);
async function clickGo(page) { await page.click('[data-k=go]'); await settle(page); }
// The dialog's confirm button ignores clicks for its first 600 ms (a second Enter or tap right
// after it opens must not confirm); a person reading the review takes longer than that.
async function modalPrimary(page) { await page.waitForTimeout(650); await page.click('.bm-modal .bm-mfoot .bm-go'); }
async function waitModal(page, re, timeout = 8000) {
  await page.waitForFunction((src) => new RegExp(src).test(document.querySelector('.bm-modal h2')?.textContent || ''), re.source, { timeout });
  return page.textContent('.bm-modal');
}
const test = async (name, fn) => {
  const page = await fresh();
  try { await fn(page); passed++; console.log('  ok  ', name); }
  catch (e) { console.log('  FAIL', name, '\n', e); process.exitCode = 1; }
  finally { if (page.errs.length) { console.log('  page errors:', page.errs); process.exitCode = 1; } await page.close(); }
};

await test('market buy: two listings in one batch, then the seller-confirmed offer; review numbers = what runs', async (page) => {
  await page.evaluate(() => { const W = window.__w; W.buyNote = true; W.listings = [W.preauth('p1', 100, 20000), W.preauth('p2', 50, 10100), W.intent('i1', 10, 2050)]; });
  await mount(page); await settle(page, 300);
  await page.fill('[data-k=amount]', '40000'); await settle(page);
  const q = await page.textContent('[data-k=quote]');
  assert.match(q, /You pay32,150 sats/);
  await clickGo(page);
  await shot(page, 'review-buy');
  const rv = await page.textContent('.bm-modal');
  assert.match(rv, /32,150 sats/);
  await modalPrimary(page);
  const done = await waitModal(page, /Bought/);
  await shot(page, 'done-buy');
  assert.match(done, /Bought 160 TAC/);
  assert.match(done, /Shield it: 16000000000 for 32150 sats/, 'a page that hosts the sheet can say what to do with what was bought, under the receipt');
  const batch = await calls(page, 'takePreauthBatch');
  assert.deepEqual(batch[0].args, ['p1', 'p2']);
  const takes = await calls(page, 'takeAsk');
  assert.deepEqual(takes.map((c) => c.args.id), ['i1']);
  const bought = await calls(page, 'bought');
  assert.equal(bought.reduce((t, c) => t + BigInt(c.args.amount), 0n), 16000000000n);
});

await test('a taken listing re-routes to the next one inside the confirmed price and budget', async (page) => {
  await page.evaluate(() => { const W = window.__w; W.buyNote = false; W.listings = [W.preauth('p1', 100, 20000), W.preauth('p2', 100, 20200)]; W.fail.takeAsk = (id) => (id === 'p1' ? 'preauth sale not found — refresh listings' : null); });
  await mount(page); await settle(page, 300);
  await page.fill('[data-k=amount]', '20500'); await settle(page);
  await clickGo(page);
  // Confirmed plan: p1 for 20,000 sats at 200/TAC, limit = best × 1.05 = 210.
  await page.evaluate(() => { const W = window.__w; W.listings = W.listings.filter((l) => l.sale_id !== 'p1'); });
  await modalPrimary(page);
  const done = await waitModal(page, /Bought|Nothing/);
  assert.match(done, /Bought 100 TAC/);
  assert.doesNotMatch(done, /Shield it/, 'a host that says nothing adds nothing');
  assert.match(done, /re-routed/);
  const takes = (await calls(page, 'takeAsk')).map((c) => c.args.id);
  assert.deepEqual(takes, ['p1', 'p2']);
});

await test('an offer found spent stays out of later quotes while the feed still lists it', async (page) => {
  await page.evaluate(() => { const W = window.__w; W.buyNote = false; W.listings = [W.preauth('p1', 100, 20000), W.preauth('p2', 100, 20200)]; W.fail.takeAsk = (id) => (id === 'p1' ? 'asset outpoint already spent' : null); });
  await mount(page); await settle(page, 300);
  await page.fill('[data-k=amount]', '20500'); await settle(page);
  await clickGo(page); await modalPrimary(page);
  assert.match(await waitModal(page, /Bought|Nothing/), /Bought 100 TAC/);
  assert.deepEqual((await calls(page, 'takeAsk')).map((c) => c.args.id), ['p1', 'p2']);
  await page.waitForTimeout(650); await page.click('.bm-modal .bm-mfoot .bm-go');
  await page.evaluate(() => { const W = window.__w; W.listings = [W.preauth('p1', 100, 20000), W.preauth('p4', 100, 20800)]; return window.__ctl.refresh({ force: true }); });
  await page.fill('[data-k=amount]', '21000'); await settle(page, 400);
  const quote = await page.evaluate(() => document.querySelector('[data-k=quote]')?.textContent.replace(/\s+/g, ' ') || '');
  assert.match(quote, /20,800/); assert.doesNotMatch(quote, /20,000/);
});

await test('a re-route that would break the price limit stops instead', async (page) => {
  await page.evaluate(() => { const W = window.__w; W.listings = [W.preauth('p1', 100, 20000), W.preauth('p9', 100, 30000)]; W.fail.takeAsk = (id) => (id === 'p1' ? 'already spent' : null); });
  await mount(page); await settle(page, 300);
  await page.fill('[data-k=amount]', '20000'); await settle(page);
  await clickGo(page);
  await page.evaluate(() => { const W = window.__w; W.listings = W.listings.filter((l) => l.sale_id !== 'p1'); });
  await modalPrimary(page);
  const done = await waitModal(page, /Bought|Nothing/);
  assert.match(done, /Nothing bought/);
  assert.match(done, /within your price limit/);
  assert.deepEqual((await calls(page, 'takeAsk')).map((c) => c.args.id), ['p1']);
});

await test('an error after sats are in flight stops at once and opens recovery', async (page) => {
  await page.evaluate(() => { const W = window.__w; W.listings = [W.preauth('p1', 10, 2000), W.intent('i1', 10, 2100)]; W.fail.takeAsk = (id) => (id === 'p1' ? 'reveal rejected · Commit tx broadcast — 1200 sats locked at abc:0' : null); });
  await mount(page); await settle(page, 300);
  await page.fill('[data-k=amount]', '4200'); await settle(page);
  await clickGo(page); await modalPrimary(page);
  const done = await waitModal(page, /Nothing|Bought/);
  assert.match(done, /locked at/);
  assert.deepEqual((await calls(page, 'takeAsk')).map((c) => c.args.id), ['p1']);
  assert.equal((await calls(page, 'onError')).length, 1);
});

await test('sell: only auto-settling bids by default; variable bids get an exact chunk; offers tracked to settled', async (page) => {
  await page.evaluate(() => { const W = window.__w; W.bids = [W.bid('b1', 40, 8400, { watchtower: true }), W.bid('b2', 100, 22000)]; });
  await mount(page); await settle(page, 300);
  await page.click('[data-act=side][data-v=sell]');
  await page.fill('[data-k=amount]', '25'); await settle(page);
  const q = await page.textContent('[data-k=quote]');
  assert.match(q, /You get5,250 sats/);
  await clickGo(page); await modalPrimary(page);
  await waitModal(page, /Waiting for buyers|Sold/);
  const s = await calls(page, 'sellToBid');
  assert.deepEqual(s.map((c) => c.args), [{ id: 'b1', fill: '2500000000' }]);
  assert.equal((await calls(page, 'ensureAutoConfirm')).length, 1);
  await page.evaluate(() => { window.__w.statuses['i' + 'b1'.padEnd(31, '0')] = 'settled'; });
  await page.evaluate(() => window.__ctl.refresh({ force: true }));
  await waitModal(page, /Sold 25 TAC/, 12000);
  await shot(page, 'sold');
  const toasts = (await calls(page, 'toast')).map((c) => c.args.m);
  assert.ok(toasts.some((m) => /Sold 25 TAC for 5,250 sats/.test(m)));
});

await test('limit buy: crossing part fills now, the rest rests as a bid, watchtower funded for exactly that bid', async (page) => {
  await page.evaluate(() => { const W = window.__w; W.listings = [W.preauth('p1', 10, 1900)]; });
  await mount(page); await settle(page, 300);
  await page.click('[data-act=type][data-v=limit]'); await settle(page);
  await page.fill('[data-k=limit-price]', '195');
  await page.fill('[data-k=amount]', '100'); await settle(page);
  const q = await page.textContent('[data-k=quote]');
  assert.match(q, /Totalup to 19,500 sats/);
  assert.match(q, /Fills now10 TAC for 1,900 sats/);
  await clickGo(page); await modalPrimary(page);
  await waitModal(page, /bid is live|not completed|Done/);
  const pb = (await calls(page, 'placeBid'))[0].args;
  assert.equal(BigInt(pb.amountBase) * 195n <= (19500n - 1900n) * 100000000n, true);
  assert.ok(pb.priceSats <= 19500 - 1900);
  const wt = (await calls(page, 'registerWatchtower'))[0].args;
  assert.equal(wt.priceSats, pb.priceSats);
  assert.equal(wt.amountBase, pb.amountBase);
});

await test('limit sell lists in walk-away pieces', async (page) => {
  await mount(page); await settle(page, 300);
  await page.click('[data-act=side][data-v=sell]');
  await page.click('[data-act=type][data-v=limit]'); await settle(page);
  await page.fill('[data-k=limit-price]', '250');
  await page.fill('[data-k=amount]', '750'); await settle(page);
  await clickGo(page); await modalPrimary(page);
  await waitModal(page, /Listed/);
  const l = (await calls(page, 'listForSale'))[0].args;
  assert.equal(l.k, 3);
  assert.equal(l.amountBase, '75000000000');
  assert.equal(l.perLotSats, 62500);
});

await test('the lots of a plan are checked ahead while its review is open, and the buy says how far the check has got', async (page) => {
  await page.evaluate(() => { const W = window.__w; W.listings = [W.preauth('p1', 100, 20000)];
    const orig = W.ctx; W.ctx = () => { const c = orig(); const t = c.exec.takeAsk; c.exec.takeAsk = async (...a) => { W.lotCheck?.({ phase: 'start', n: 0 }); W.lotCheck?.({ phase: 'read', n: 37 }); await new Promise((r) => setTimeout(r, 900)); W.lotCheck?.({ phase: 'end', n: 37 }); return t(...a); }; return c; }; });
  await mount(page); await settle(page, 300);
  await page.fill('[data-k=amount]', '20500'); await settle(page);
  await clickGo(page); await settle(page, 1000);
  assert.equal((await calls(page, 'prepare')).length, 0, 'nothing is checked ahead the moment a review opens');
  await settle(page, 3600);
  assert.deepEqual((await calls(page, 'prepare')).map((c) => c.args), [['p1']], 'the lots of the plan are handed over for checking once the review has stayed open');
  await modalPrimary(page);
  await page.waitForFunction(() => /checking this lot on Bitcoin · 37 transactions/.test(document.querySelector('.bm-modal')?.textContent || ''), null, { timeout: 5000 });
  const done = await waitModal(page, /Bought/);
  assert.doesNotMatch(done, /checking this lot/, 'the progress line is gone once the check has ended');
});

await test('a review that is cancelled, or confirmed, before it has been open a while checks nothing ahead', async (page) => {
  await page.evaluate(() => { const W = window.__w; W.listings = [W.preauth('p1', 100, 20000)]; });
  await mount(page); await settle(page, 300);
  await page.fill('[data-k=amount]', '20500'); await settle(page);
  await clickGo(page); await settle(page, 400);
  await page.click('.bm-modal .bm-mfoot button:not(.bm-go)');
  await settle(page, 4600);
  assert.equal((await calls(page, 'prepare')).length, 0, 'a cancelled review checked lots ahead');
  await clickGo(page); await modalPrimary(page);
  await waitModal(page, /Bought/); await settle(page, 4600);
  assert.equal((await calls(page, 'prepare')).length, 0, 'a confirmed review checked lots ahead');
});

await test('notes bridged to Bitcoin are named on the sell side, only when there are some, and not on the buy side', async (page) => {
  await page.evaluate(() => { const W = window.__w; W.listings = [W.bid ? W.bid('b1', 10, 2000) : W.preauth('p1', 10, 2000)]; W.me = { ...W.me, bridged: 2 }; });
  await mount(page); await settle(page, 300);
  assert.equal(await page.$('[data-k=bridged]'), null, 'the buy side names them');
  await page.click('[data-act=side][data-v=sell]'); await settle(page, 400);
  const t = await page.textContent('[data-k=bridged]');
  assert.match(t, /bridged to Bitcoin.*Taproot address.*can't be sold here yet/, t);
  assert.equal(await page.getAttribute('[data-k=bridged] a', 'href'), '/bridge/');
  await page.evaluate(() => { window.__w.me = { ...window.__w.me, bridged: 0 }; });
  await page.click('[data-act=side][data-v=buy]'); await settle(page, 200); await page.click('[data-act=side][data-v=sell]'); await settle(page, 600);
  assert.equal(await page.$('[data-k=bridged]'), null, 'it is named with nothing bridged');
});

const openMove = async (page, setup) => {
  await page.evaluate(setup);
  await mount(page); await settle(page, 300);
  await page.click('[data-act=side][data-v=sell]'); await settle(page, 400);
  await page.click('[data-k=bridged] [data-act=moveBridged]');
  await page.waitForSelector('.bm-modal'); await settle(page, 400);
};
const NOTE = (extra = '') => `{ txid: 'aa'.repeat(32), vout: 0, sats: 546, amount: TAC(100), confirmed: true, openErr: null${extra} }`;

await test('a bridged note is moved to the trading address after one confirmation, and the dialog says what it costs', async (page) => {
  await openMove(page, `const W = window.__w; const TAC = (n) => BigInt(n) * 100000000n; W.listings = [W.preauth('p1', 10, 2000)]; W.me = { ...W.me, bridged: 1 }; W.bridgedNotes = [${NOTE()}];`);
  const t = (await page.textContent('.bm-modal')).replace(/\s+/g, ' ');
  assert.match(t, /Move 100 TAC here/); assert.match(t, /one Bitcoin transaction/); assert.match(t, /5,000 sats/);
  await page.click('.bm-modal .bm-mfoot button:not(.bm-go)'); await settle(page, 300);
  assert.equal(await page.$('.bm-modal'), null, 'Cancel closes it'); assert.equal((await calls(page, 'move')).length, 0, 'cancelling moved nothing');
  await page.click('[data-k=bridged] [data-act=moveBridged]'); await page.waitForSelector('.bm-modal'); await settle(page, 400);
  await modalPrimary(page);
  const done = await waitModal(page, /Moved|Not moved/);
  assert.match(done, /Moved/); assert.match(done, /next Bitcoin block/);
  assert.deepEqual((await calls(page, 'move')).map((c) => c.args), ['aa'.repeat(32)]);
});

await test('a bridged note that is not ready is listed with why, and nothing can be moved', async (page) => {
  await openMove(page, `const W = window.__w; const TAC = (n) => BigInt(n) * 100000000n; W.listings = [W.preauth('p1', 10, 2000)]; W.me = { ...W.me, bridged: 1 }; W.bridgedNotes = [${NOTE(", confirmed: false")}];`);
  const t = (await page.textContent('.bm-modal')).replace(/\s+/g, ' ');
  assert.match(t, /Nothing to move yet/); assert.match(t, /waiting for its Bitcoin confirmation/);
  assert.equal(await page.$('.bm-modal .bm-go:not(:has-text("Close"))'), null, 'no Move button');
  assert.equal((await calls(page, 'move')).length, 0);
});

await test('with nothing bridged at the address the dialog says so', async (page) => {
  await openMove(page, `const W = window.__w; W.listings = [W.preauth('p1', 10, 2000)]; W.me = { ...W.me, bridged: 1 }; W.bridgedNotes = [];`);
  assert.match((await page.textContent('.bm-modal')).replace(/\s+/g, ' '), /No bridged TAC found/);
});

await test('a bridged tETH note is moved the same way, and everything the dialog says names tETH', async (page) => {
  await openMove(page, `const W = window.__w; W.ticker = 'tETH'; W.listings = [W.preauth('p1', 10, 2000)]; W.me = { ...W.me, bridged: 1 }; W.bridgedNotes = [{ txid: 'bb'.repeat(32), vout: 0, sats: 546, amount: 5000000n, confirmed: true, openErr: null }];`);
  assert.match((await page.textContent('[data-k=bridged]')).replace(/\s+/g, ' '), /^\s*tETH you bridged to Bitcoin sits at your Taproot address/);
  const t = (await page.textContent('.bm-modal')).replace(/\s+/g, ' ');
  assert.match(t, /Move 0\.05 tETH here/); assert.match(t, /sends your bridged tETH to your own trading address/); assert.doesNotMatch(t, /TAC/);
  await modalPrimary(page);
  const done = await waitModal(page, /Moved|Not moved/);
  assert.match(done, /Moved/); assert.match(done, /then the tETH shows here/);
  assert.deepEqual((await calls(page, 'move')).map((c) => c.args), ['bb'.repeat(32)]);
});

await test('with too few sats the dialog offers to add them before anything is moved', async (page) => {
  await openMove(page, `const W = window.__w; const TAC = (n) => BigInt(n) * 100000000n; W.listings = [W.preauth('p1', 10, 2000)]; W.me = { ...W.me, sats: 1000, bridged: 1 }; W.bridgedNotes = [${NOTE()}];`);
  const t = (await page.textContent('.bm-modal')).replace(/\s+/g, ' ');
  assert.match(t, /Add sats first/); assert.match(t, /5,000 sats/);
  assert.equal((await calls(page, 'move')).length, 0);
});

await test('the sats a move asks for follow the fee rate: 2,000 at 1 sat/vB, so 2,500 is enough and 1,000 is not', async (page) => {
  await openMove(page, `const W = window.__w; const TAC = (n) => BigInt(n) * 100000000n; W.listings = [W.preauth('p1', 10, 2000)]; W.me = { ...W.me, sats: 1000, bridged: 1 }; W.feeRate = 1; W.bridgedNotes = [${NOTE()}];`);
  let t = (await page.textContent('.bm-modal')).replace(/\s+/g, ' ');
  assert.match(t, /Add sats first/); assert.match(t, /about 2,000 sats/); assert.doesNotMatch(t, /5,000/);
  await page.click('.bm-modal .bm-mfoot button:not(.bm-go)'); await settle(page, 300);
  await page.evaluate(() => { window.__w.me = { ...window.__w.me, sats: 2500 }; });
  await page.click('[data-k=bridged] [data-act=moveBridged]'); await page.waitForSelector('.bm-modal'); await settle(page, 400);
  t = (await page.textContent('.bm-modal')).replace(/\s+/g, ' ');
  assert.match(t, /Move 100 TAC here/); assert.match(t, /about 2,000 sats/); assert.doesNotMatch(t, /Add sats first/);
  assert.equal((await calls(page, 'move')).length, 0);
});

await test('at 10 sat/vB the dialog asks for more than the flat 5,000 it used to', async (page) => {
  await openMove(page, `const W = window.__w; const TAC = (n) => BigInt(n) * 100000000n; W.listings = [W.preauth('p1', 10, 2000)]; W.me = { ...W.me, sats: 6000, bridged: 1 }; W.feeRate = 10; W.bridgedNotes = [${NOTE()}];`);
  const t = (await page.textContent('.bm-modal')).replace(/\s+/g, ' ');
  assert.match(t, /Add sats first/); assert.match(t, /about 9,500 sats/);
});

await test('a move that fails says why and opens recovery, and spends nothing the page knows of', async (page) => {
  await openMove(page, `const W = window.__w; const TAC = (n) => BigInt(n) * 100000000n; W.listings = [W.preauth('p1', 10, 2000)]; W.me = { ...W.me, bridged: 1 }; W.bridgedNotes = [${NOTE()}]; W.moveFail = 'insufficient sats for commit (need ~2030, have 0)';`);
  await modalPrimary(page);
  const done = await waitModal(page, /Moved|Not moved/);
  assert.match(done, /Not moved/); assert.match(done, /Add sats, then try again/);
  assert.equal((await calls(page, 'onError')).length, 1);
});

await test('stop after the current step', async (page) => {
  await page.evaluate(() => { const W = window.__w; W.listings = [W.intent('i1', 10, 2000), W.intent('i2', 10, 2010), W.intent('i3', 10, 2020)];
    const orig = W.ctx; W.ctx = () => { const c = orig(); const t = c.exec.takeAsk; c.exec.takeAsk = async (...a) => { await new Promise((r) => setTimeout(r, 400)); return t(...a); }; return c; }; });
  await mount(page); await settle(page, 300);
  await page.fill('[data-k=amount]', '6100'); await settle(page);
  await clickGo(page); await modalPrimary(page);
  await settle(page, 100);
  await page.click('.bm-modal .bm-mfoot button');
  await waitModal(page, /Bought/);
  assert.equal((await calls(page, 'takeAsk')).length, 1);
});

await test('cancel your own orders, each with its own executor', async (page) => {
  await page.evaluate(() => { const W = window.__w; const me = W.me.pubHex;
    W.listings = [W.preauth('mp', 10, 3000, { seller_pubkey: me }), W.intent('mi', 10, 3100, { maker_pubkey: me })];
    W.bids = [W.bid('mb', 10, 1500, { buyer_pubkey: me })]; });
  await mount(page); await settle(page, 300);
  const rows = await page.$$eval('.bm-orow', (ns) => ns.length);
  assert.equal(rows, 3);
  for (let i = 0; i < 3; i++) { await page.click(`.bm-orow:nth-child(${i + 1}) [data-act=cancel]`); await settle(page, 200); }
  assert.deepEqual((await calls(page, 'cancelListing')).map((c) => c.args), ['mp']);
  assert.deepEqual((await calls(page, 'cancelOffer')).map((c) => c.args), ['mi']);
  assert.deepEqual((await calls(page, 'cancelBid')).map((c) => c.args), ['mb']);
});

await test('a cancel runs once however often it is clicked, and says so while it runs', async (page) => {
  await page.evaluate(() => { const W = window.__w; W.listings = [W.preauth('mp', 10, 3000, { seller_pubkey: W.me.pubHex })]; W.hold = new Promise((r) => { W.release = r; }); });
  await mount(page); await settle(page, 300);
  await page.click('.bm-orow [data-act=cancel]'); await settle(page, 150);
  assert.equal(await page.$('.bm-orow [data-act=cancel]'), null, 'no second Cancel while one runs');
  assert.match(await page.$eval('.bm-orow', (n) => n.textContent), /cancelling/);
  await page.evaluate(() => window.__ctl.refresh({ force: true })); await settle(page, 150);
  assert.match(await page.$eval('.bm-orow', (n) => n.textContent), /cancelling/, 'a live refresh keeps it');
  await page.evaluate(() => window.__w.release()); await settle(page, 300);
  assert.equal((await calls(page, 'cancelListing')).length, 1);
  assert.equal((await calls(page, 'confirm')).length, 1);
  assert.equal((await calls(page, 'toast')).filter((c) => /Order cancelled/.test(c.args.m)).length, 1);
});

await test('a failed cancel names the cancel, not a trade', async (page) => {
  await page.evaluate(() => { const W = window.__w; W.listings = [W.preauth('mp', 10, 3000, { seller_pubkey: W.me.pubHex })]; W.fail.cancelListing = 'listed UTXO no longer in your wallet'; });
  await mount(page); await settle(page, 300);
  await page.click('.bm-orow [data-act=cancel]'); await settle(page, 200);
  const toasts = (await calls(page, 'toast')).map((c) => c.args);
  assert.deepEqual(toasts.map((t) => t.m), ['Cancel failed: listed UTXO no longer in your wallet']);
  assert.equal(toasts[0].k, 'error');
  assert.ok(await page.$('.bm-orow [data-act=cancel]'), 'the Cancel button is back to retry');
});

await test('a buy that finds no match becomes a bid worth the sats typed, not that many tokens', async (page) => {
  await page.evaluate(() => { const W = window.__w; W.listings = [W.preauth('p1', 100, 20000)]; });
  await mount(page); await settle(page, 300);
  await page.fill('[data-k=amount]', '5000'); await settle(page);
  assert.match(await page.textContent('[data-k=quote]'), /more than you entered/);
  await page.click('[data-act=to-limit]'); await settle(page);
  assert.equal(await page.$eval('[data-k=total]', (n) => n.value), '5000');
  assert.equal(await page.$eval('[data-k=amount]', (n) => n.value), '25');
});

await test('switching between Now and At my price carries the amount over in the other unit', async (page) => {
  await page.evaluate(() => { const W = window.__w; W.listings = [W.preauth('p1', 100, 20000)]; });
  await mount(page); await settle(page, 300);
  await page.fill('[data-k=amount]', '5000'); await settle(page);
  await page.click('[data-act=type][data-v=limit]'); await settle(page);
  assert.equal(await page.$eval('[data-k=amount]', (n) => n.value), '25', '5,000 sats at 200 sats/TAC are 25 TAC, not 5,000 TAC');
  assert.equal(await page.$eval('[data-k=total]', (n) => n.value), '5000');
  await page.fill('[data-k=amount]', '30'); await settle(page);
  await page.click('[data-act=type][data-v=market]'); await settle(page);
  assert.equal(await page.$eval('[data-k=amount]', (n) => n.value), '6000', '30 TAC at 200 are 6,000 sats, not 30 sats');
  await page.click('[data-act=type][data-v=limit]'); await settle(page);
  assert.equal(await page.$eval('[data-k=amount]', (n) => n.value), '30');
});

await test('selling keeps its token amount when moving to At my price and back', async (page) => {
  await page.evaluate(() => { const W = window.__w; W.bids = [W.bid('b1', 100, 15000)]; });
  await mount(page); await settle(page, 300);
  await page.click('[data-act=side][data-v=sell]'); await settle(page);
  await page.fill('[data-k=amount]', '40'); await settle(page);
  await page.click('[data-act=type][data-v=limit]'); await settle(page);
  assert.equal(await page.$eval('[data-k=amount]', (n) => n.value), '40');
  await page.click('[data-act=type][data-v=market]'); await settle(page);
  assert.equal(await page.$eval('[data-k=amount]', (n) => n.value), '40');
});

await test('cancelling an offer a buyer already holds a signed settlement for says it spends the coins, once', async (page) => {
  await page.evaluate(() => { const W = window.__w; W.listings = [W.intent('mi', 10, 3100, { maker_pubkey: W.me.pubHex })]; W.needsSpend = true; });
  await mount(page); await settle(page, 300);
  await page.click('.bm-orow [data-act=cancel]'); await settle(page, 300);
  const confirms = await calls(page, 'confirm');
  assert.equal(confirms.length, 1);
  assert.match(confirms[0].args.body, /signed settlement/);
  assert.match(confirms[0].args.body, /spends the listed coins back to your own wallet/);
  assert.match(confirms[0].args.body, /about 800 sats/);
  assert.deepEqual((await calls(page, 'cancelOffer')).map((c) => c.args), ['mi']);
  // an offer nobody holds a settlement for is just removed, with no fee mentioned
  await page.evaluate(() => { const W = window.__w; W.needsSpend = false; W.calls = []; });
  await page.click('.bm-orow [data-act=cancel]'); await settle(page, 300);
  const plain = (await calls(page, 'confirm'))[0].args.body;
  assert.doesNotMatch(plain, /network fee|settlement/);
});

await test('selling counts only tokens not already in your open listings and offers', async (page) => {
  await page.evaluate(() => { const W = window.__w; W.listings = [W.preauth('mp', 400, 90000, { seller_pubkey: W.me.pubHex }), W.intent('mi', 100, 22000, { maker_pubkey: W.me.pubHex })]; W.bids = [W.bid('b1', 500, 75000, { watchtower: true })]; });
  await mount(page); await settle(page, 300);
  await page.click('[data-act=side][data-v=sell]'); await settle(page);
  assert.match(await page.textContent('[data-k=bal]'), /Balance: 500 TAC · 500 TAC in your open orders/);
  const chips = await page.$$eval('[data-k=chips] button', (bs) => bs.map((x) => [x.textContent, x.dataset.v]));
  assert.deepEqual(chips.map((c) => c[1]), ['125', '250', '500'], 'chips are shares of what is free');
  await page.fill('[data-k=amount]', '700'); await settle(page);
  assert.equal(await page.textContent('[data-k=go]'), 'Not enough TAC');
  assert.match(await page.textContent('[data-k=quote]'), /You have 500 TAC available.*in your open orders/);
  await page.fill('[data-k=amount]', '500'); await settle(page);
  assert.equal(await page.textContent('[data-k=go]'), 'Review sell');
  await page.click('[data-act=type][data-v=limit]'); await settle(page);
  await page.fill('[data-k=limit-price]', '300'); await page.fill('[data-k=amount]', '600'); await settle(page);
  assert.equal(await page.textContent('[data-k=go]'), 'Not enough TAC');
});

await test('a second Enter right after the review opens does not confirm the order', async (page) => {
  await page.evaluate(() => { const W = window.__w; W.listings = [W.preauth('p1', 100, 20000)]; });
  await mount(page); await settle(page, 300);
  await page.fill('[data-k=amount]', '20000'); await settle(page);
  await page.focus('[data-k=amount]');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await settle(page, 300);
  assert.equal((await page.$$('.bm-modal')).length, 1, 'one review dialog');
  assert.match(await page.textContent('.bm-modal'), /Buy 100 TAC/, 'still on the review');
  assert.equal((await calls(page, 'takeAsk')).length + (await calls(page, 'takePreauthBatch')).length, 0, 'nothing was bought');
  // a deliberate click once the dialog has been up is honored
  await settle(page, 500);
  await page.click('.bm-modal .bm-mfoot .bm-go');
  await waitModal(page, /Bought/);
  assert.equal((await calls(page, 'takeAsk')).length, 1);
});

await test('only one review dialog is open at a time, even from the keyboard behind it', async (page) => {
  await page.evaluate(() => { const W = window.__w; W.listings = [W.preauth('p1', 100, 20000)]; });
  await mount(page); await settle(page, 300);
  await page.fill('[data-k=amount]', '20000'); await settle(page);
  await page.focus('[data-k=amount]');
  await page.keyboard.press('Enter'); await settle(page, 300);
  assert.equal((await page.$$('.bm-modal')).length, 1);
  await page.focus('[data-k=amount]');
  await page.keyboard.press('Enter'); await settle(page, 300);
  assert.equal((await page.$$('.bm-modal')).length, 1, 'a second Enter behind the dialog opens nothing');
  await page.keyboard.press('Escape'); await settle(page, 100);
  assert.equal((await page.$$('.bm-modal')).length, 0);
  await page.focus('[data-k=amount]'); await page.keyboard.press('Enter'); await settle(page, 300);
  assert.equal((await page.$$('.bm-modal')).length, 1, 'closing it frees the ticket again');
});

await test('closing the review dialog returns the keyboard to where it was', async (page) => {
  await page.evaluate(() => { const W = window.__w; W.listings = [W.preauth('p1', 100, 20000)]; });
  await mount(page); await settle(page, 300);
  await page.fill('[data-k=amount]', '20000'); await settle(page);
  await page.focus('[data-k=amount]');
  await page.keyboard.press('Enter'); await settle(page, 300);
  assert.equal(await page.evaluate(() => document.activeElement?.closest('.bm-modal') ? 'dialog' : 'page'), 'dialog');
  await page.keyboard.press('Escape'); await settle(page, 100);
  assert.equal(await page.evaluate(() => document.activeElement?.dataset?.k), 'amount', 'focus is back in the amount box');
});

// The live TAC book's shape: the best price comes in pieces far bigger than a small budget, and
// the only auto-settling bid is a lone 1 sat per token.
const THIN = `const W = window.__w;
  W.listings = [W.preauth('big', 20000, 3540000), W.preauth('mid', 1021, 212368), W.preauth('small', 35.7142, 17857)];`;

await test('a buy that no piece fits states the book plainly and offers each outcome with its size', async (page) => {
  await page.evaluate(`(() => { ${THIN} })()`);
  await mount(page); await settle(page, 300);
  assert.match(await page.textContent('[data-k=avail]'), /Best price 177\.00 sats\/TAC · pieces from 3,540,000 sats · smallest piece 35\.7142 TAC for 17,857 sats at 500\.00/);
  await page.fill('[data-k=amount]', '20000'); await settle(page);
  const q = await page.textContent('[data-k=quote]');
  assert.match(q, /Your 20,000 sats reach one piece: 35\.7142 TAC at 500\.00 sats\/TAC\./);
  assert.match(q, /Best price here is 177\.00 sats\/TAC, in pieces from 3,540,000 sats\./);
  assert.doesNotMatch(q, /\d+% above/, 'plain figures, no percentages to read into');
  assert.equal((await page.textContent('[data-act=allow-price]')).trim(), 'Buy 35.7142 TAC at 500.00');
  assert.equal((await page.textContent('[data-act=to-limit]')).trim(), 'Bid 112.9943 TAC at 177.00');
  await page.click('[data-act=to-limit]'); await settle(page);
  assert.equal(await page.inputValue('[data-k=limit-price]'), '177.00', 'the bid joins the best price');
  assert.match(await page.inputValue('[data-k=amount]'), /^112\.994/);
  const total = Number(await page.inputValue('[data-k=total]'));
  assert.ok(total >= 19990 && total <= 20000, `the bid is worth the sats typed (${total})`);
});

await test('the Bid offered for a buy with no match is worth what the ticket then quotes', async (page) => {
  await page.evaluate(() => { const W = window.__w; W.listings = [W.preauth('big', 228.7, 39793), W.preauth('small', 35.7142, 17857)]; });
  await mount(page); await settle(page, 300);
  await page.fill('[data-k=amount]', '20000'); await settle(page);
  const label = (await page.textContent('[data-act=to-limit]')).trim();
  const [, base] = label.match(/^Bid ([\d.,]+) TAC at/);
  await page.click('[data-act=to-limit]'); await settle(page);
  assert.match(await page.textContent('[data-k=quote]'), new RegExp(`Your bid${base.replace(/\./g, '\\.')} TAC at`), 'the button and the quote name the same bid');
});

await test('a market sell stays inside a band around the last trade; a lone far bid is one explicit tap', async (page) => {
  await page.evaluate(() => { const W = window.__w; W.me.assetBase = BigInt(W.TAC(5000)); W.bids = [W.bid('lone', 12000, 12000, { watchtower: true })]; });
  await mount(page); await settle(page, 300);
  await page.click('[data-act=side][data-v=sell]'); await settle(page);
  await page.fill('[data-k=amount]', '1500'); await settle(page);
  assert.equal(await page.textContent('[data-k=go]'), 'No match at this price');
  const q = await page.textContent('[data-k=quote]');
  assert.match(q, /The best bid you can sell into is 1 sats\/TAC; the last trade was 200\.00\./);
  assert.doesNotMatch(q, /\d+% below/);
  assert.equal((await page.textContent('[data-act=allow-price]')).trim(), 'Sell at 1 sats/TAC');
  assert.equal((await calls(page, 'sellToBid')).length, 0);
  await page.click('[data-act=allow-price]'); await settle(page);
  assert.equal(await page.textContent('[data-k=go]'), 'Review sell');
  assert.match(await page.textContent('[data-k=quote]'), /You get1,500 sats/);
});

await test('a sell that finds only online-only bids and a far bid shows both choices', async (page) => {
  await page.evaluate(() => { const W = window.__w; W.bids = [W.bid('lone', 12000, 12000, { watchtower: true }), W.bid('man', 150, 30000)]; });
  await mount(page); await settle(page, 300);
  await page.click('[data-act=side][data-v=sell]'); await settle(page);
  await page.fill('[data-k=amount]', '1000'); await settle(page);
  assert.ok(await page.$('[data-act=inc-manual-now]'), 'online-only bids can be included');
  assert.ok(await page.$('[data-act=allow-price]'), 'the far bid can be taken explicitly');
  assert.ok(await page.$('[data-act=to-limit]'), 'listing at a price stays on offer');
});

await test('a sell that passes over better online-only bids says so, names them, and offers them on the spot', async (page) => {
  await page.evaluate(() => { const W = window.__w; W.bids = [W.bid('auto', 300, 54000, { watchtower: true }), W.bid('top', 888, 176712), W.bid('mid', 2000, 380000)]; });
  await mount(page); await settle(page, 300);
  // the book tells the two kinds of bid apart where the bids are
  assert.equal(await page.$$eval('[data-k=bids] .bm-row.bid.slow', (r) => r.length), 2, 'both online-only bids are marked slow');
  assert.equal(await page.$$eval('[data-k=bids] .bm-row.bid:not(.slow) .bm-dot.auto', (r) => r.length), 1, 'the auto-settling bid keeps its dot');
  assert.match(await page.textContent('[data-k=bid-kinds]'), /sells in about a minute.*slow.*only when the bidder is online · can take hours/);
  await page.click('[data-act=side][data-v=sell]'); await settle(page);
  await page.fill('[data-k=amount]', '888'); await settle(page);
  const q = await page.textContent('[data-k=quote]');
  assert.match(q, /You sell300 TAC of 888/);
  assert.match(q, /Only 300 of your 888 TAC sells now; 588 TAC stays in your wallet\. 2 bids up to 199\.00 sats\/TAC \(2,888 TAC\) are left out: they sell only when the bidder is online, which can take hours\./);
  assert.doesNotMatch(q, /has no matching bid/);
  assert.equal(await page.textContent('[data-k=go]'), 'Review sell of 300 TAC');
  await page.click('[data-act=inc-manual-now]'); await settle(page);
  assert.equal(await page.textContent('[data-k=go]'), 'Review sell');
  const q2 = await page.textContent('[data-k=quote]');
  assert.match(q2, /You sell888 TAC/);
  assert.match(q2, /Average price199\.00 sats\/TAC/);
  assert.match(q2, /Completes when each bidder's wallet settles — some may take hours\./);
  assert.equal(await page.$('[data-act=inc-manual-now]'), null, 'nothing is left to include');
});

await test('a lot the bridge does not track is marked in the book, named before a buy, and can be left out', async (page) => {
  await page.evaluate(() => {
    const W = window.__w, op = (c, vout) => ({ asset_outpoint: { txid: c.repeat(64), vout, value: 546 } });
    W.listings = [W.preauth('stay', 100, 19000, op('a', 0)), W.preauth('ok', 100, 20000, op('b', 1)), W.preauth('fresh', 100, 21000, op('c', 0))];
    W.track = { [`${'a'.repeat(64)}:0`]: 'untracked', [`${'b'.repeat(64)}:1`]: 'tracked', [`${'c'.repeat(64)}:0`]: 'new' };
  });
  await mount(page); await settle(page, 400);
  assert.equal(await page.$$eval('[data-k=asks] .bm-row.ask .bm-tag.stay', (r) => r.map((x) => x.textContent).join()), 'no bridge', 'only the untracked lot is marked');
  assert.match(await page.textContent('[data-k=ask-kinds]'), /no bridge.*the bridge to Ethereum does not track this TAC · it may have to stay on Bitcoin/);
  // a lot made since the bridge last looked is marked as its own thing, so a lot with no mark is one the bridge tracks
  assert.equal(await page.$$eval('[data-k=asks] .bm-row.ask .bm-tag.young', (r) => r.map((x) => x.textContent).join()), 'not checked', 'the lot the bridge has not reached is marked too');
  assert.equal(await page.$$eval('[data-k=asks] .bm-row.ask', (rows) => rows.filter((r) => !r.querySelector('.bm-tag.stay, .bm-tag.young')).length), 1, 'and only the tracked lot has no mark');
  assert.match(await page.textContent('[data-k=ask-kinds]'), /not checked.*the bridge has not checked this TAC yet · it cannot say if it will cross/);
  // a buy that reaches it says so, with the same way to leave it out; and leaving out takes neither kind
  await page.fill('[data-k=amount]', '60000'); await settle(page);
  const q0 = await page.textContent('[data-k=quote]');
  assert.match(q0, /You get300 TAC/);
  assert.match(q0, /100 TAC of this \(one piece\) is TAC the bridge to Ethereum has not checked yet\. It cannot say whether it will be able to cross\./);
  await page.click('[data-act=tracked-only]'); await settle(page);
  assert.match(await page.textContent('[data-k=quote]'), /You get100 TAC/, 'with 60,000 sats and only tracked TAC wanted, neither the untracked lot nor the too-new one is taken');
  assert.match(await page.textContent('[data-k=ask-kinds]'), /buying only TAC the bridge tracks · undo/);
  await page.click('[data-act=all-lots]'); await settle(page);
  await page.fill('[data-k=amount]', '40000'); await settle(page);
  const q = await page.textContent('[data-k=quote]');
  assert.match(q, /You get200 TAC/);
  assert.match(q, /100 TAC of this \(one piece\) is TAC the bridge to Ethereum does not track\. It trades on Bitcoin, and may never be able to cross\./);
  await page.click('[data-act=tracked-only]'); await settle(page);
  const q2 = await page.textContent('[data-k=quote]');
  assert.doesNotMatch(q2, /does not track/);
  assert.match(q2, /Buying only TAC the bridge to Ethereum tracks\./);
  assert.match(q2, /You get100 TAC/, 'the 40,000 sats now reach the tracked lot alone (the next one is past the budget)');
  await clickGo(page);
  await modalPrimary(page);
  await waitModal(page, /Bought/);
  assert.deepEqual([...(await calls(page, 'takePreauthBatch')).flatMap((c) => c.args), ...(await calls(page, 'takeAsk')).map((c) => c.args.id)], ['ok'], 'the untracked lot was not bought');
});

await test('a lot nothing is known of is marked not checked once the bridge\'s list has been read, and its mark is not lost while the list is read again', async (page) => {
  await page.evaluate(() => {
    const W = window.__w, op = (c, vout) => ({ asset_outpoint: { txid: c.repeat(64), vout, value: 546 } });
    W.listings = [W.preauth('stay', 100, 19000, op('a', 0)), W.preauth('unread', 100, 20000, op('b', 1)), W.preauth('ok', 100, 21000, op('c', 0))];
    W.track = { [`${'a'.repeat(64)}:0`]: 'untracked', [`${'c'.repeat(64)}:0`]: 'tracked' };      // nothing is said of the second
  });
  await mount(page); await settle(page, 400);
  const marks = () => page.$$eval('[data-k=asks] .bm-row.ask', (rows) => rows.map((r) => r.querySelector('.bm-tag.stay, .bm-tag.young')?.textContent || '-').sort().join());
  assert.equal(await marks(), '-,no bridge,not checked', 'the unread lot is not left looking like a tracked one');
  // the host has nothing to say for a moment (it is loading the bridge's list again): the marks stand
  await page.evaluate(() => { window.__w.track = {}; });
  await page.evaluate(() => window.__ctl.refresh({ force: true })); await settle(page, 400);
  assert.equal(await marks(), '-,no bridge,not checked', 'a lot that was marked keeps its mark');
  // with only tracked TAC wanted and none within reach, the way back is in the quote
  await page.fill('[data-k=amount]', '20000'); await settle(page);
  assert.match(await page.textContent('[data-k=quote]'), /100 TAC of this \(one piece\) is TAC the bridge to Ethereum does not track/);
  await page.click('[data-act=tracked-only]'); await settle(page);
  const q = await page.textContent('[data-k=quote]');
  assert.doesNotMatch(q, /You get/, 'the 20,000 sats reach no tracked lot (it is at 21,000)');
  assert.match(q, /Buying only TAC the bridge to Ethereum tracks\./, 'and the quote that finds nothing still says why');
  await page.click('[data-k=quote] [data-act=all-lots]'); await settle(page);
  assert.match(await page.textContent('[data-k=quote]'), /You get100 TAC/, 'its Include the rest brings the lots back');
});

await test('a resting order joins the book only where the book is near the last trade', async (page) => {
  await page.evaluate(() => { const W = window.__w; W.bids = [W.bid('lone', 12000, 12000, { watchtower: true })]; });
  await mount(page); await settle(page, 300);
  await page.click('[data-act=side][data-v=sell]'); await settle(page);
  await page.click('[data-act=type][data-v=limit]'); await settle(page);
  assert.equal(await page.inputValue('[data-k=limit-price]'), '200.00', 'with no asks the price starts at the last trade, not at a 1 sat bid');
  await page.click('[data-act=side][data-v=buy]'); await settle(page);
  assert.equal(await page.inputValue('[data-k=limit-price]'), '200.00');
});

await test('a bid above the cheapest ask is explained in the book notes', async (page) => {
  await page.evaluate(() => { const W = window.__w; W.listings = [W.preauth('a', 100, 17700)]; W.bids = [W.bid('hi', 150, 31950)]; });
  await mount(page); await settle(page, 300);
  assert.match(await page.textContent('[data-k=book-note]'), /A bid above the cheapest ask settles when its bidder is online\./);
  await page.evaluate(() => { const W = window.__w; W.bids = [W.bid('hi', 150, 31950, { watchtower: true })]; });
  await page.evaluate(() => window.__ctl.refresh({ force: true })); await settle(page, 300);
  assert.match(await page.textContent('[data-k=book-note]'), /A bid above the cheapest ask settles automatically — sell into it now\./);
});

await test('typing and focus survive live refreshes; a row click primes the ticket', async (page) => {
  await page.evaluate(() => { const W = window.__w; W.listings = [W.preauth('p1', 100, 20000)]; W.bids = [W.bid('b1', 10, 1800, { watchtower: true })]; });
  await mount(page); await settle(page, 300);
  await page.fill('[data-k=amount]', '1234'); await page.focus('[data-k=amount]');
  for (let i = 0; i < 3; i++) await page.evaluate(() => window.__ctl.refresh({ force: true }));
  await settle(page, 200);
  assert.equal(await page.inputValue('[data-k=amount]'), '1234');
  assert.equal(await page.evaluate(() => document.activeElement?.dataset?.k), 'amount');
  await page.click('.bm-row.bid');
  assert.equal(await page.getAttribute('[data-act=side][data-v=sell]', 'aria-selected'), 'true');
  assert.equal(await page.inputValue('[data-k=amount]'), '10');
});

await test('mounting a different asset replaces the page instead of reusing it', async (page) => {
  await mount(page); await settle(page, 200);
  await page.fill('[data-k=amount]', '999');
  await page.evaluate(() => { window.__ctl2 = window.__mount(document.getElementById('host'), window.__w.ctx('bb'.repeat(32))); });
  await settle(page, 200);
  assert.equal(await page.getAttribute('.bm', 'data-aid'), 'bb'.repeat(32));
  assert.equal(await page.inputValue('[data-k=amount]'), '');
});

await test('after switching asset, one Review click opens exactly one dialog (the new asset\'s)', async (page) => {
  await page.evaluate(() => { const W = window.__w; W.listings = [W.preauth('p1', 100, 20000)]; });
  await mount(page); await settle(page, 300);
  await page.fill('[data-k=amount]', '20000');
  await page.evaluate(() => { const W = window.__w; W.listings = [W.preauth('q1', 100, 20000, { asset_id: 'bb'.repeat(32) })];
    window.__ctl = window.__mount(document.getElementById('host'), W.ctx('bb'.repeat(32))); });
  await settle(page, 300);
  await page.fill('[data-k=amount]', '20000'); await settle(page);
  await clickGo(page);
  assert.equal(await page.$$eval('.bm-modal', (n) => n.length), 1);
});

await test('a listing edited since review is not paid — the page re-routes instead', async (page) => {
  await page.evaluate(() => { const W = window.__w; W.listings = [W.preauth('p1', 100, 20000), W.preauth('p2', 100, 20100)]; W.fail.takeAsk = (id) => (id === 'p1' ? 'listing changed since you reviewed it — stale' : null); });
  await mount(page); await settle(page, 300);
  await page.fill('[data-k=amount]', '20500'); await settle(page);
  await clickGo(page); await modalPrimary(page);
  const done = await waitModal(page, /Bought|Nothing/);
  assert.match(done, /Bought 100 TAC/);
  assert.deepEqual((await calls(page, 'takeAsk')).map((c) => c.args.id), ['p1', 'p2']);
});

await test('a sell whose bid claim fails after the offer posted stops — no re-route onto other bids', async (page) => {
  await page.evaluate(() => { const W = window.__w; W.bids = [W.bid('b1', 10, 2100, { watchtower: true }), W.bid('b2', 10, 2000, { watchtower: true })];
    const orig = W.ctx; W.ctx = (a) => { const c = orig(a); c.exec.sellToBid = async (raw) => { W.calls.push({ name: 'sellToBid', args: raw.bid_id }); throw Object.assign(new Error("the bid couldn't take your offer (<b>bid already claimed</b>). Your offer was withdrawn"), { noReroute: true }); }; return c; }; });
  await mount(page); await settle(page, 300);
  await page.click('[data-act=side][data-v=sell]');
  await page.fill('[data-k=amount]', '10'); await settle(page);
  await clickGo(page); await modalPrimary(page);
  const done = await waitModal(page, /Nothing sold|Waiting/);
  assert.match(done, /withdrawn/);
  assert.deepEqual((await calls(page, 'sellToBid')).map((c) => c.args), ['b1']);
  assert.equal(await page.$$eval('.bm-modal b', (n) => n.length), 0, 'error text is escaped, not rendered as HTML');
});

await test('Escape does not close a running order', async (page) => {
  await page.evaluate(() => { const W = window.__w; W.listings = [W.intent('i1', 10, 2000)];
    const orig = W.ctx; W.ctx = (a) => { const c = orig(a); const t = c.exec.takeAsk; c.exec.takeAsk = async (...x) => { await new Promise((r) => setTimeout(r, 600)); return t(...x); }; return c; }; });
  await mount(page); await settle(page, 300);
  await page.fill('[data-k=amount]', '2000'); await settle(page);
  await clickGo(page); await modalPrimary(page);
  await settle(page, 100);
  await page.keyboard.press('Escape');
  await settle(page, 100);
  assert.equal(await page.$$eval('.bm-modal', (n) => n.length), 1);
  await waitModal(page, /Bought/);
});

await test('at my price: any two of price, amount, total set the third; a row click sets the price', async (page) => {
  await page.evaluate(() => { const W = window.__w; W.listings = [W.preauth('p1', 100, 25000)]; W.bids = [W.bid('b1', 10, 1900, { watchtower: true })]; });
  await mount(page); await settle(page, 300);
  await page.click('[data-act=type][data-v=limit]'); await settle(page);
  await page.fill('[data-k=limit-price]', '200');
  await page.fill('[data-k=amount]', '50'); await settle(page);
  assert.equal(await page.inputValue('[data-k=total]'), '10000');
  await page.fill('[data-k=total]', '30000'); await settle(page);
  assert.equal(await page.inputValue('[data-k=amount]'), '150');
  await page.fill('[data-k=limit-price]', '300'); await page.dispatchEvent('[data-k=limit-price]', 'input'); await settle(page);
  assert.equal(await page.inputValue('[data-k=amount]'), '100', 'total anchored: amount follows the price');
  await page.click('.bm-row.bid'); await settle(page);
  assert.equal(await page.inputValue('[data-k=limit-price]'), '190.00');
  assert.equal(await page.getAttribute('[data-act=type][data-v=limit]', 'aria-pressed'), 'true');
  assert.match(await page.textContent('[data-k=mode-note]'), /Name your price/);
});

await test('a buy that only fits above the price limit offers a one-tap raise, and the review keeps it', async (page) => {
  await page.evaluate(() => { const W = window.__w; W.listings = [W.preauth('big', 5000, 1000000), W.preauth('p2', 100, 26500)]; });
  await mount(page); await settle(page, 300);
  await page.fill('[data-k=amount]', '60000'); await settle(page);
  assert.equal(await page.isDisabled('[data-k=go]'), true);
  await page.click('[data-act=allow-price]'); await settle(page);
  assert.match(await page.textContent('[data-k=quote]'), /You pay26,500 sats/);
  assert.match(await page.textContent('[data-k=opts-sum]'), /Max price 265\.00/);
  await clickGo(page);
  assert.match(await page.textContent('.bm-modal'), /at most 265\.00 sats\/TAC/);
});

await test('at my price warns when you already have an open order at that price', async (page) => {
  await page.evaluate(() => { const W = window.__w; W.bids = [W.bid('mine', 25, 5000, { buyer_pubkey: W.me.pubHex })]; });
  await mount(page); await settle(page, 300);
  await page.click('[data-act=type][data-v=limit]'); await settle(page);
  await page.fill('[data-k=limit-price]', '200');
  await page.fill('[data-k=amount]', '30'); await settle(page);
  assert.match(await page.textContent('[data-k=quote]'), /already have an open bid for 25 TAC at this price/);
  await page.fill('[data-k=limit-price]', '150'); await page.dispatchEvent('[data-k=limit-price]', 'input'); await settle(page);
  assert.doesNotMatch(await page.textContent('[data-k=quote]'), /already have an open/);
});

await test('a limit buy never fills more than the amount asked for', async (page) => {
  await page.evaluate(() => { const W = window.__w; W.listings = [W.preauth('big', 200, 1000)]; });
  await mount(page); await settle(page, 300);
  await page.click('[data-act=type][data-v=limit]'); await settle(page);
  await page.fill('[data-k=limit-price]', '10');
  await page.fill('[data-k=amount]', '100'); await settle(page);
  await clickGo(page);
  assert.doesNotMatch(await page.textContent('.bm-modal'), /Fills now/);
  await modalPrimary(page);
  await waitModal(page, /bid is live/i);
  assert.equal((await calls(page, 'takeAsk')).length, 0);
  assert.equal((await calls(page, 'placeBid'))[0].args.amountBase, '10000000000');
});

await test('a buy far above the last trade says so before review', async (page) => {
  await page.evaluate(() => { const W = window.__w; W.listings = [W.preauth('hi', 10, 3000)]; });
  await mount(page); await settle(page, 300);
  await page.fill('[data-k=amount]', '3000'); await settle(page);
  assert.match(await page.textContent('[data-k=quote]'), /above the last trade/);
});

await test('review re-reads a stale book and shows the new quote instead of a gone offer', async (page) => {
  await page.evaluate(() => { const W = window.__w; W.listings = [W.preauth('p1', 10, 2000), W.preauth('p2', 10, 2600)]; });
  await mount(page); await settle(page, 300);
  await page.fill('[data-k=amount]', '2000'); await settle(page);
  await page.evaluate(() => { window.__ctl.state.lastOk = Date.now() - 60_000; window.__w.listings = [window.__w.preauth('p2', 10, 2600)]; });
  await page.click('[data-k=go]'); await settle(page, 400);
  assert.equal(await page.$$eval('.bm-modal', (n) => n.length), 0);
  assert.ok((await calls(page, 'toast')).some((c) => /Prices changed/.test(c.args.m)));
});

await test('a finished order closes with Escape', async (page) => {
  await page.evaluate(() => { const W = window.__w; W.listings = [W.preauth('p1', 10, 2000)]; });
  await mount(page); await settle(page, 300);
  await page.fill('[data-k=amount]', '2000'); await settle(page);
  await clickGo(page); await modalPrimary(page);
  await waitModal(page, /Bought/);
  await page.keyboard.press('Escape'); await settle(page, 100);
  assert.equal(await page.$$eval('.bm-modal', (n) => n.length), 0);
});

await b.close();
srv.close();
console.log(`btc-market flows: ${passed} passed${process.exitCode ? ' — FAILURES above' : ''}`);
