// The shop page's market view (dapp/shop/market.js) in a real browser, with the API's /shop/market, /shop/market/history and a card's /nft/history answering from made-up data (the
// shelf, the sales feed and the nodes are the live site's): the strip's floor, listed, sales and volume; dashes for a collection with nothing; the chart, its hover and keys; a history row
// that was a sale. Serve dapp/ first: (cd dapp && python3 -m http.server 8139)
//   BASE=http://127.0.0.1:8139 node tests/shop-market-page.mjs        (SHOTS=/some/dir also saves screenshots at 1280 and 390 wide, light and dark)
import { chromium } from 'playwright-core';

const BASE = process.env.BASE || 'http://127.0.0.1:8139', SHOTS = process.env.SHOTS || '';
let fails = 0;
const ok = (c, m) => { console.log(`${c ? 'ok' : 'FAIL'} - ${m}`); if (!c) fails++; };
const ZOMBI = '0x000000000000765241e6295cd414deabd647a1a1', ZORGZ = '0x00000000008835cef3e0d2333695f288ee6b63a6', MILADY = '0x5af0d9827e0c53e4799bb226655a1de152a425a5', AEON = '0xc374a204334d4edd4c6a62f0867c752d65e9579c', FACE = '0x000000effdc3c95de4385781007bb89467182050', VANITY = '0x000000000000b361194cfe6312ee3210d53c15aa';
const E18 = 10n ** 18n, W = (n) => (BigInt(Math.round(n * 1000)) * 10n ** 15n).toString();
const now = Math.floor(Date.now() / 1000), H = 3600;
const empty = { count: 0, tac: '0', eth: '0' };
const row = (c, key, name, o = {}) => ({ c, key, name, floor: { tac: null, eth: null }, listed: 0, sales24h: empty, sales7d: empty, salesAll: empty, last: null, ...o });
const MARKET = { ok: true, block: 26540000, at: now, salesTruncated: false, collections: [
  row(ZOMBI, 'zombi', 'Project Zombi', { floor: { tac: W(12.97), eth: W(0.004) }, listed: 49, sales24h: { count: 42, tac: W(890.968), eth: '0' }, sales7d: { count: 46, tac: W(929.968), eth: W(0.25) }, salesAll: { count: 46, tac: W(929.968), eth: '0' }, last: { price: W(12.99), eth: false, at: now - 1800, id: '1106' } }),
  row(ZORGZ, 'zorgz', 'zOrgz', { floor: { tac: W(25), eth: null }, listed: 17, sales24h: { count: 4, tac: W(125), eth: '0' }, sales7d: { count: 4, tac: W(125), eth: '0' }, last: { price: W(30), eth: false, at: now - 7200, id: '4092' } }),
  row(MILADY, 'milady', 'Milady Maker'), row(AEON, 'aeon', 'Project AEON'), row(FACE, 'face', 'FACE Contributors'), row(VANITY, 'vanity', 'Vanity addresses')] };
// 10 hourly points of the Zombi floor (TAC always, ETH in some)
const TAC_FLOORS = [14, 14, 13.5, 13, 13, 12.5, 12.97, 12.97, 12.97, 12.97];
const HIST = { ok: true, c: ZOMBI, points: TAC_FLOORS.map((f, i) => ({ t: now - (9 - i) * H, floorTac: W(f), floorEth: i >= 5 ? W(0.004 + (i - 4) * 0.001) : null, listed: 40 + i, sales: i % 3, volTac: '0', volEth: '0' })) };
const hist503 = { ok: false, error: 'the market history is still being read; try again in a minute' };
const shopTx = '0x' + 'a1'.repeat(32), plainTx = '0x' + 'b2'.repeat(32), mintTx = '0x' + 'c3'.repeat(32);
const NFT_HISTORY = { ok: true, more: false, transfers: [
  { block: 1, at: now - 9 * 86400, kind: 'mint', from: '0x' + '0'.repeat(40), to: '0x' + '11'.repeat(20), tx: mintTx },
  { block: 2, at: now - 5 * 86400, kind: 'transfer', from: '0x' + '11'.repeat(20), to: '0x' + '22'.repeat(20), tx: plainTx },
  { block: 3, at: now - 3600, kind: 'transfer', from: '0x' + '22'.repeat(20), to: '0x' + '33'.repeat(20), tx: shopTx, sale: { price: W(12), eth: false, via: 'shop' } }] };

const browser = await chromium.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' });
try {
  const TAG = process.env.TAG || '1280-light';
  const ctx = await browser.newContext({ viewport: { width: Number(process.env.VW || 1280), height: 1000 }, colorScheme: process.env.SCHEME || 'light' });
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET, POST, OPTIONS' };
  const asked = [];
  let histMode = 'ok';
  await ctx.route(/^https:\/\//, async (route) => {
    const req = route.request(), u = new URL(req.url());
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    const json = (status, body) => route.fulfill({ status, contentType: 'application/json', headers: cors, body: JSON.stringify(body) });
    if (u.hostname === 'api.tacit.finance') {
      if (u.pathname === '/shop/market') { asked.push('market'); return json(200, MARKET); }
      if (u.pathname === '/shop/market/history') { asked.push(`history ${u.searchParams.get('c')} ${u.searchParams.get('days')}`); const c = u.searchParams.get('c');
        if (c === ZORGZ) return json(200, { ok: true, c, points: [0, 1, 2].map((i) => ({ t: now - (2 - i) * H, floorTac: W(25 + i), floorEth: null, listed: 17, sales: 0, volTac: '0', volEth: '0' })) });
        return c === ZOMBI && histMode === 'ok' ? json(200, HIST) : json(503, hist503); }
      if (u.pathname === '/nft/history') { asked.push('nft/history'); return json(200, NFT_HISTORY); }
    }
    try { const r = await route.fetch(); return route.fulfill({ response: r, headers: { ...r.headers(), ...cors } }); } catch { return route.abort(); }
  });
  const page = await ctx.newPage(); const errs = [];
  page.on('pageerror', (e) => errs.push(e.message)); if (process.env.DEBUG) page.on('console', (m) => console.log('console:', m.text().slice(0, 200)));
  await page.goto(`${BASE}/shop/#cards`, { waitUntil: 'commit' });
  await page.waitForSelector('#cards li.card[data-id]', { timeout: 60000 });
  await page.waitForSelector('#cards .mk-line', { timeout: 20000 });
  const text = async (sel) => (await page.locator(sel).first().innerText()).replace(/\s+/g, ' ').trim();
  const shot = async (name) => { if (SHOTS) await page.locator(name === 'card' ? '.cm' : '#cards .mk-host').first().screenshot({ path: `${SHOTS}/${name}-${TAG}.png`, animations: 'disabled' }).catch(() => {}); };

  // ---- all collections: one quiet line of what sold, the breakdown shut, and a row only for a collection that sold ----
  const line = await text('#cards .mk-line');
  ok(/46 sold in the last 24 h/.test(line) && /1,?0?\d*\.?\d* TAC/.test(line) && /traded/.test(line), `the headline leads with what sold: ${line}`);
  ok(!/No sales yet/.test(await text('#cards .mk-host')), 'no sentence about what has not sold');
  ok(await page.locator('#cards .mk-fold').evaluate((d) => !d.open), 'the breakdown starts shut');
  await page.click('#cards .mk-fold > summary');
  await page.waitForSelector('#cards .mk-tab', { state: 'visible', timeout: 5000 });
  const rows = await page.locator('#cards .mk-tab tbody tr').allInnerTexts();
  ok(rows.length === 2, `a row for each collection that sold, and none for the four that did not (${rows.length})`);
  const z = rows.find((r) => /Project Zombi/.test(r)).replace(/\s+/g, ' ');
  ok(/12\.97 TAC/.test(z) && /0\.004 ETH/.test(z) && /\b49\b/.test(z) && /42/.test(z) && /890\.96 TAC/.test(z), `Zombi row: floor, ETH floor, listed, 24 h sales and volume (${z})`);
  ok(!rows.some((r) => /Milady|AEON|FACE|Vanity/.test(r)), 'Milady, AEON, FACE and Vanity have no row');
  ok(await page.locator('#cards .mk-plot').count() === 0, 'no chart for all collections together');
  await shot('all');

  // ---- Project Zombi chosen ----
  await page.click('#cards [data-kind="zombi"]');
  await page.waitForSelector('#cards .mk-plot svg', { timeout: 15000 });
  await page.waitForFunction(() => /≈ \$\d/.test(document.querySelector('#cards .mk-stats')?.textContent || ''), null, { timeout: 20000 }).catch(() => {});   // the page's prices arrive on their own time and redraw the strip once
  const strip = await text('#cards .mk-stats');
  ok(/Floor\s+12\.97 TAC/.test(strip) && /0\.004 ETH/.test(strip), `the strip's floor in TAC first, ETH second (${strip.slice(0, 80)})`);
  ok(/Listed 49/.test(strip), 'listed 49');
  ok(/24 h 42 sales 890\.96 TAC/.test(strip), `24 h: 42 sales, 890.96 TAC (and no ETH volume line for a zero)`);
  ok(/7 d 46 sales 929\.96 TAC 0\.25 ETH/.test(strip), 'seven days: TAC and ETH volumes each in their own line, never added');
  ok(/Last sale 12\.99 TAC .*\d+ min ago · \+0\.2% vs floor/.test(strip), `last sale with its place against the floor (${strip.match(/Last sale.{0,60}/)?.[0]})`);
  ok(/Best offer/.test(strip), 'the best offer cell is there');
  ok(/≈ \$\d/.test(strip), 'dollar value shown when the page has a price');
  ok(await page.locator('#cards .mk-plot path.l.t').count() === 1 && await page.locator('#cards .mk-plot path.l.e').count() === 1, 'the chart draws a TAC line and an ETH line');
  ok(await page.locator('#cards .mk-plot path.dt').count() === 10, `ten TAC points (${await page.locator('#cards .mk-plot path.dt').count()})`);
  const sum = await text('#cards .mk-sum');
  ok(/Floor over the last 7 d: TAC floor 14 then 12\.97, low 12\.5, high 14; ETH floor 0\.005 then 0\.009, low 0\.005, high 0\.009/.test(sum), `the text summary: ${sum}`);
  ok((await page.locator('#cards .mk-plot svg').getAttribute('aria-label')).startsWith('Floor over the last 7 d'), 'the chart has the summary as its label');
  // hover: the left edge is the first point, the right edge the last
  await page.locator('#cards .mk-plot svg').scrollIntoViewIfNeeded();
  const box = await page.locator('#cards .mk-plot svg').boundingBox();
  // the chart answers the pointer once the shelf has stopped redrawing: nudge the pointer until the tip changes
  const hover = async (x) => { for (let i = 0; i < 20; i++) { await page.mouse.move(x - 3, box.y + box.height / 2); await page.mouse.move(x, box.y + box.height / 2); if (!/^Point at the chart/.test(await text('#cards [data-mk-tip]'))) return; await page.waitForTimeout(250); } };
  await hover(box.x + 2);
  const first = await text('#cards [data-mk-tip]');
  const t0 = new Date(HIST.points[0].t * 1000).toISOString().slice(0, 16).replace('T', ' ');
  ok(first === `${t0} UTC · TAC floor 14 TAC · 40 listed`, `hover at the left: ${first}`);
  await hover(box.x + box.width - 2);
  const last = await text('#cards [data-mk-tip]');
  ok(/TAC floor 12\.97 TAC · ETH floor 0\.009 ETH · 49 listed$/.test(last), `hover at the right: ${last}`);
  ok(await page.locator('#cards .mk-plot path.hv:not(.core)').count() === 2 && await page.locator('#cards .mk-plot line.x').getAttribute('visibility') === 'visible', 'a marker on each line and a crosshair');
  // keys
  await page.mouse.move(5, 5);
  await page.focus('#cards .mk-plot svg');
  await page.keyboard.press('Home');
  ok((await text('#cards [data-mk-tip]')).includes('TAC floor 14 TAC'), 'Home reads the first point');
  await page.keyboard.press('ArrowRight');
  ok((await text('#cards [data-mk-tip]')).includes(new Date(HIST.points[1].t * 1000).toISOString().slice(0, 16).replace('T', ' ')), 'ArrowRight reads the next one');
  await page.keyboard.press('End');
  ok((await text('#cards [data-mk-tip]')).includes('49 listed'), 'End reads the last');
  ok(await page.locator('#cards [data-mk-tip]').getAttribute('aria-live') === 'polite', 'the hover text is a polite live region');
  ok(await page.locator('#cards .mk-plot svg').getAttribute('tabindex') === '0', 'the chart can be focused');
  // the chart has few points: it says the history is still building
  ok(!/builds up/.test(await text('#cards .mk-chart')), 'ten points are enough: no "builds up" note');
  await shot('zombi');

  // ranges ask for their days
  await page.click('#cards [data-mk-days="30"]');
  await page.waitForFunction(() => document.querySelector('#cards [data-mk-days="30"][aria-pressed="true"]'), null, { timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(400);
  ok(asked.some((a) => a === `history ${ZOMBI} 30`), `30 d asks for 30 days (${asked.filter((a) => a.startsWith('history')).join(' | ')})`);
  ok(await page.locator('#cards [data-mk-days="30"][aria-pressed="true"]').count() === 1, 'and shows 30 d pressed');
  // the strip is the same strip after the shelf redraws (the chip, the sort): chosen range kept
  await page.click('#cards [data-sort="rare"]');
  ok(await page.locator('#cards [data-mk-days="30"][aria-pressed="true"]').count() === 1 && await page.locator('#cards .mk-plot svg').count() === 1, 'a redraw of the shelf keeps the strip and its range');
  ok(await page.locator('#cards .mk').count() === 1, 'one strip, not two');
  await page.click('#cards [data-mk-days="7"]');

  // ---- an empty collection: dashes, and a history that is not there yet ----
  await page.click('#cards [data-kind="milady"]');
  await page.waitForFunction(() => /builds up/.test(document.querySelector('#cards .mk-chart')?.textContent || ''), null, { timeout: 10000 }).catch(() => {});
  const e = await text('#cards .mk');
  ok(/Floor\s+– TAC\s+– ETH/.test(e) && !/\bsales?\b/i.test(e) && !/\b24 h\b/.test(e), `Milady: dashes for the floor, nothing about sales that did not happen (${e.slice(0, 160)})`);
  ok(/builds up hour by hour/.test(await text('#cards .mk-chart')), 'a history that is not there yet says it builds up hour by hour (503)');
  ok(await page.locator('#cards .mk-plot').count() === 0, 'and draws no chart');
  await shot('milady');

  // ---- a collection with only three hours of history: no chart yet, one quiet line that says it is still filling ----
  await page.click('#cards [data-kind="zorgz"]');
  await page.waitForFunction(() => /3 points so far/.test(document.querySelector('#cards .mk-chart')?.textContent || ''), null, { timeout: 10000 });
  ok(/builds up hour by hour \(3 points so far\)/.test(await text('#cards .mk-chart')), 'few points: one line, "builds up hour by hour (3 points so far)"');
  ok(await page.locator('#cards .mk-plot').count() === 0, 'and no empty chart taking up the screen');
  ok(/Floor\s+25 TAC.*– ETH/.test(await text('#cards .mk-stats')), 'zOrgz: 25 TAC floor, ETH a dash');
  await shot('zorgz');

  // ---- Zorgified is Project Zombi's numbers ----
  await page.click('#cards [data-kind="zorgified"]');
  await page.waitForSelector('#cards .mk-h h3');
  ok(/Project Zombi/.test(await text('#cards .mk-h')) && /Zorgified Zombis are Project Zombi tokens/.test(await text('#cards .mk-h')), 'Zorgified shows the Zombi collection with a short note');
  await page.click('#cards [data-kind="all"]');

  // ---- a card's history: the sale shows its price, the other rows do not ----
  await page.locator('#cards li.card [data-view]').first().click();
  await page.waitForSelector('.cm-hist li', { timeout: 15000 });
  const items = (await page.locator('.cm-hist li').allInnerTexts()).map((t) => t.replace(/\s+/g, ' '));
  ok(items.length === 3, `three history rows (${items.length})`);
  const sold = items.filter((t) => /Sold for/.test(t));
  ok(sold.length === 1 && /Sold for 12 TAC/.test(sold[0]), `exactly the sale row says "Sold for 12 TAC" (${sold.join(' | ')})`);
  ok(/Minted/.test(items[items.length - 1]) && !/Sold/.test(items[items.length - 1]) && !/Sold/.test(items.find((t) => /→/.test(t) && !/Sold/.test(t)) || ''), 'the mint and the plain transfer have no price');
  const tip = await page.locator('.h-sale').first().getAttribute('title');
  ok(tip === null || /at today's price, not at the price of the day/.test(tip), `the dollar value, when shown, says it is at today's price (${tip})`);
  ok(!/buyer|bought by/i.test(await page.locator('.cm-hist').innerText()), 'nothing about who bought');
  await shot('card');
  ok(errs.length === 0, `no page errors ${errs.slice(0, 2).join(' ')}`);
} finally { await browser.close(); }
console.log(fails ? `${fails} FAILED` : 'all passed');
process.exit(fails ? 1 : 0);
