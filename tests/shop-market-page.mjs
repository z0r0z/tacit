// The shop page's market view (dapp/shop/market.js) in a real browser, with the API's /shop/market, /shop/market/history and a card's /nft/history answering from made-up data (the
// shelf, the sales feed and the nodes are the live site's): the strip's floor, listed, sales and volume; dashes for a collection with nothing; the chart, its hover and keys; a history row
// that was a sale; what is listed, and the floor, are the shelf's own (live). Serve dapp/ first: (cd dapp && python3 -m http.server 8139)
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
// Zombis and the Zorgified are one contract: the answer says what each of the two did beside what the contract did
const ZOMBIS = { floor: { tac: W(12.97), eth: W(0.004) }, listed: 49, sales24h: { count: 42, tac: W(890.968), eth: '0' }, sales7d: { count: 46, tac: W(929.968), eth: W(0.25) }, salesAll: { count: 46, tac: W(929.968), eth: '0' }, last: { price: W(12.99), eth: false, at: now - 1800, id: '1106' } };
const group = (key, name, o) => ({ key, name, floor: { tac: null, eth: null }, listed: 0, sales24h: empty, sales7d: empty, salesAll: empty, last: null, ...o });
const MARKET = { ok: true, block: 26540000, at: now, salesTruncated: false, collections: [
  row(ZOMBI, 'zombi', 'Project Zombi', { ...ZOMBIS, listed: 64, groups: [group('zombi', 'Zombis', ZOMBIS), group('zorgified', 'Zorgified', { floor: { tac: W(40), eth: null }, listed: 15, salesAll: { count: 4, tac: '0', eth: W(0.2) }, last: { price: W(0.05), eth: true, at: now - 13 * 86400, id: '1005227' } })] }),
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
      if (u.pathname === '/shop/market/history') { const c = u.searchParams.get('c'), grp = u.searchParams.get('g'); asked.push(`history ${c} ${u.searchParams.get('days')}${grp ? ` ${grp}` : ''}`);
        if (grp) return json(200, { ok: true, c, g: grp, points: HIST.points.slice(-2).map((x) => ({ ...x, floorTac: W(40), floorEth: null })) });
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
  const text = async (sel) => (await page.locator(sel).first().innerText()).replace(/\s+/g, ' ').trim();
  const shot = async (name) => { if (SHOTS) await page.locator(name === 'card' ? '.cm' : '#cards').first().screenshot({ path: `${SHOTS}/${name}-${TAG}.png`, animations: 'disabled' }).catch(() => {}); };
  const cells = () => page.$$eval('#cards .mk-stats > div', (a) => Object.fromEntries(a.map((d) => [d.querySelector('dt').textContent.trim(), [...d.querySelectorAll('dd')].map((x) => x.innerText.replace(/\s+/g, ' ').trim()).filter(Boolean).join(' | ')])));
  const pane = async (name) => { await page.click(`.panes [data-pane="${name}"]`); await page.waitForTimeout(150); };

  // ---- all collections: what sold, each currency by itself ----
  await page.waitForFunction(() => /46 sold/.test(document.querySelector('#cards .mk-stats')?.textContent || ''), null, { timeout: 20000 });
  const all = await cells(), forSale = await page.evaluate(() => Number(document.querySelector('.kcs [data-kind="all"] small').textContent.replace(/,/g, '')));
  ok(all['For sale'].startsWith(`${forSale} |`), `the figures lead with what is for sale, the same count as the shelf's (${all['For sale']})`);
  ok(all['Last 24 h'] === '46 sold | 1,015.96 TAC', `and what sold in the last day (${all['Last 24 h']})`);
  ok(/^50 sold \| 1,054\.96 TAC \+ 0\.25 ETH$/.test(all['Last 7 days']), `seven days: TAC and ETH each by themselves, never added (${all['Last 7 days']})`);
  await page.click('#cards .mk-spark.txt');
  await page.waitForSelector('#cards .mk-tab', { state: 'visible', timeout: 5000 });
  const rows = (await page.locator('#cards .mk-tab tbody tr').allInnerTexts()).map((t) => t.replace(/\s+/g, ' '));
  ok(/^Zombis/.test(rows[0]) && /^zOrgz/.test(rows[1]), `every collection side by side, the busiest first (${rows.length} rows)`);
  const zg = rows.find((t) => /^Zorgified/.test(t)) || '';
  ok(/40 TAC/.test(zg) && /0\.05 ETH/.test(zg) && !/929\.96/.test(zg), `Zorgified on a line of its own, with its own floor and sales (${zg})`);
  ok(/12\.97 TAC/.test(rows[0]) && /\b49\b/.test(rows[0]) && /12\.99 TAC/.test(rows[0]) && /46\s*929\.96 TAC/.test(rows[0]), `the Zombis' row: their floor, what is listed, the last sale and the week (${rows[0]})`);
  ok(await page.locator('#cards .mk-plot').count() === 0, 'no chart for all collections together');
  await shot('all');

  // ---- Project Zombi chosen, from the table: its own figures ----
  await page.click('#cards .mk-tab [data-mk-kind="zombi"]');
  await pane('items');
  const z = await cells(), first = await page.evaluate(() => { const p = document.querySelector('#cards li.card[data-id] .cprice').cloneNode(true); p.querySelector('.usd')?.remove(); return p.textContent.trim(); }), shown = await page.evaluate(() => document.querySelector('.kcs [data-kind="zombi"] small').textContent);
  ok(z.Floor.startsWith(first), `the floor is the cheapest card on the shelf (${z.Floor} | ${first})`);
  ok(z.Listed.startsWith(`${shown} |`), `and the count is the shelf's own (${z.Listed})`);
  ok(z['24 h'] === '42 sold | 890.96 TAC', `24 h: 42 sold, 890.96 TAC, and no ETH volume for a zero (${z['24 h']})`);
  ok(z['7 days'] === '46 sold | 929.96 TAC + 0.25 ETH', `7 days (${z['7 days']})`);
  ok(/^12\.99 TAC \| \d+ min ago/.test(z['Last sale']), `the last sale, and when (${z['Last sale']})`);
  ok('Best offer' in z, 'the best offer cell is there');
  await page.waitForFunction(() => /\$\d/.test(document.querySelector('#cards .mk-stats dd.s')?.textContent || ''), null, { timeout: 20000 }).catch(() => {});   // the page's prices arrive on their own time
  ok(/\$\d/.test((await cells()).Floor), 'the floor in dollars once the page has a price');
  ok(await page.locator('#cards button.mk-spark svg path.l').count() === 1, 'the week as a small line beside the figures');

  // ---- its chart: one currency at a time, on its own scale ----
  await page.click('#cards button.mk-spark');
  await page.waitForSelector('#cards .mk-plot svg.plot path.l', { timeout: 15000 });
  ok(/^12\.97 TAC ▼ -7\.4% floor, over 7 d$/.test(await text('#cards .mk-now')), `where the floor stands and how far it moved (${await text('#cards .mk-now')})`);
  ok(await page.locator('#cards .mk-plot path.l').count() === 1, 'one line: the TAC floor');
  const label = await page.locator('#cards .mk-plot svg.plot').getAttribute('aria-label');
  ok(/TAC floor 14 then 12\.97, low 12\.5, high 14/.test(label), `the chart says the same in words (${label.slice(0, 150)})`);
  await page.click('#cards [data-mk-cur="eth"]');
  ok(/^0\.009 ETH/.test(await text('#cards .mk-now')) && await page.locator('#cards .mk-plot path.l').count() === 1, `the ETH floor, on a scale of its own (${await text('#cards .mk-now')})`);
  await page.click('#cards [data-mk-cur="tac"]');
  // hover: the left edge is the first point, the right edge the last
  await page.locator('#cards .mk-plot svg.plot').scrollIntoViewIfNeeded();
  const box = await page.locator('#cards .mk-plot svg.plot').boundingBox();
  const hover = async (x) => { for (let i = 0; i < 20; i++) { await page.mouse.move(x - 3, box.y + box.height / 2); await page.mouse.move(x, box.y + box.height / 2); if (await text('#cards [data-mk-tip]')) return; await page.waitForTimeout(250); } };
  const stamp = (i) => new Date(HIST.points[i].t * 1000).toISOString().slice(0, 16).replace('T', ' ');
  await hover(box.x + 2);
  const left = await text('#cards [data-mk-tip]');
  ok(left.startsWith(`${stamp(0)} UTC`) && /\b14 TAC\b/.test(left), `hover at the left: ${left}`);
  await hover(box.x + box.width - 2);
  const last = await text('#cards [data-mk-tip]');
  ok(last.startsWith(`${stamp(9)} UTC`) && /12\.97 TAC/.test(last), `hover at the right: ${last}`);
  ok(await page.locator('#cards .mk-plot path.hv').count() === 2 && await page.locator('#cards .mk-plot line.x').getAttribute('visibility') === 'visible', 'a ring on the line and a crosshair');
  // keys
  await page.mouse.move(5, 5);
  await page.focus('#cards .mk-plot svg.plot');
  await page.keyboard.press('Home');
  ok((await text('#cards [data-mk-tip]')).startsWith(stamp(0)), 'Home reads the first point');
  await page.keyboard.press('ArrowRight');
  ok((await text('#cards [data-mk-tip]')).startsWith(stamp(1)), 'ArrowRight reads the next one');
  await page.keyboard.press('End');
  ok((await text('#cards [data-mk-tip]')).startsWith(stamp(9)), 'End reads the last');
  ok(await page.locator('#cards [data-mk-tip]').getAttribute('aria-live') === 'polite' && await page.locator('#cards .mk-plot svg.plot').getAttribute('tabindex') === '0', 'the hover text is a polite live region, and the chart can be focused');
  await shot('zombi');

  // ranges ask for their days, and are kept when the page redraws
  await page.click('#cards [data-mk-days="30"]');
  await page.waitForTimeout(400);
  ok(asked.some((a) => a === `history ${ZOMBI} 30`) && await page.locator('#cards [data-mk-days="30"][aria-pressed="true"]').count() === 1, `30 d asks for 30 days (${asked.filter((a) => a.startsWith('history')).join(' | ')})`);
  await pane('items'); await pane('activity');
  ok(await page.locator('#cards [data-mk-days="30"][aria-pressed="true"]').count() === 1 && await page.locator('#cards .mk-plot svg.plot').count() === 1, 'going to the cards and back keeps the range');
  await page.click('#cards [data-mk-days="7"]');

  // ---- a collection with nothing: dashes, and a history that is not there yet ----
  await page.click('.kcs [data-kind="milady"]');
  await page.waitForFunction(() => /builds up/.test(document.querySelector('#cards .mk-chart')?.textContent || ''), null, { timeout: 10000 }).catch(() => {});
  const e = await cells();
  ok(e['Last sale'] === '– | none yet' && !('24 h' in e) && !('7 days' in e), `Milady: a window in which nothing sold is not a figure, and the last sale says there was none (${JSON.stringify(e)})`);
  ok(/builds up hour by hour/.test(await text('#cards .mk-chart')) && await page.locator('#cards .mk-plot').count() === 0, 'a history that is not there yet says it builds up hour by hour (503), and draws no chart');
  // ---- a collection with only three hours of history: one quiet line that says it is still filling ----
  await page.click('.kcs [data-kind="zorgz"]');
  await page.waitForFunction(() => /3 points so far/.test(document.querySelector('#cards .mk-chart')?.textContent || ''), null, { timeout: 10000 });
  ok(await page.locator('#cards .mk-plot').count() === 0, 'few points: one line ("3 points so far"), and no empty chart taking up the screen');
  // ---- Zorgified and the Zombis share a contract: each has its own floor, count, sales and history ----
  await page.click('.kcs [data-kind="zorgified"]');
  const g = await cells(), gn = await page.evaluate(() => document.querySelector('.kcs [data-kind="zorgified"] small').textContent);
  ok(g.Listed === `${gn} | 4 sold in all` && !('7 days' in g) && /^0\.05 ETH \| 13 days ago/.test(g['Last sale']), `Zorgified has its own count and its own sales, and no figure for a week in which nothing sold (${JSON.stringify(g)})`);
  await page.waitForFunction(() => /2 points so far/.test(document.querySelector('#cards .mk-chart')?.textContent || ''), null, { timeout: 10000 }).catch(() => {});
  ok(asked.includes(`history ${ZOMBI} 7 zorgified`) && /2 points so far/.test(await text('#cards .mk-chart')), 'and a floor history of its own, never the Zombis\'');
  await page.click('.kcs [data-kind="all"]');
  await pane('items');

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
