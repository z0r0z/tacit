#!/usr/bin/env node
// Checks the header's page menu and the footer that every page wears (build/chrome.mjs) in a real browser, with nothing reaching a live
// service and no fork needed:
//   menu     the pages a holder goes to, in order, with no divider; the desktop sidebar, the five sections in a compact header, and on a phone four in the bar; the bridge and
//            borrowing first in the menu at every width, and on the More page
//   footer   icons for the places outside the app, Build and Stats among them, and the whole row on the page down to a 320 px phone
//   here     the page you are on is marked in the menu; the Tacit chain has no entry of its own, and its old address goes on to TAC's page
//   PLAYWRIGHT=<path to playwright-core> node tools/chrome-check.mjs
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { join, normalize, extname, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT || '/Users/z/zFi/node_modules/playwright-core');
const DAPP = join(dirname(fileURLToPath(import.meta.url)), '..', 'dapp');
const WEB = 8890 + Math.floor(Math.random() * 90);
const TYPES = { '.js': 'text/javascript', '.html': 'text/html; charset=utf-8', '.json': 'application/json', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.png': 'image/png', '.wasm': 'application/wasm' };
const server = createServer((req, res) => {
  let f = normalize(join(DAPP, decodeURIComponent(new URL(req.url, 'http://x').pathname)));
  if (!f.startsWith(DAPP)) { res.writeHead(403); return res.end(); }
  if (existsSync(f) && statSync(f).isDirectory()) f = join(f, 'index.html');
  if (!existsSync(f)) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'content-type': TYPES[extname(f)] || 'application/octet-stream' });
  res.end(readFileSync(f));
}).listen(WEB);

let failed = 0;
const ok = (c, m, extra = '') => { console.log(`${c ? 'ok  ' : 'FAIL'} ${m}${extra ? ` (${extra})` : ''}`); if (!c) failed++; };

// (2026-12-24: swapping, the pools, bridging, borrowing and paying are the front page's card, so the header has five sections and no panel under any; the bridge
// is the menu's first entry, at every width; nothing lists borrowing, which is off for now)
const HEADER = 'Home:/ Portfolio:/#portfolio $TAC:/trade/tac/ Rewards:/rewards/ Starfish:/starfish/';
const BAR = 'Portfolio:/#portfolio $TAC:/trade/tac/ Rewards:/rewards/ Starfish:/starfish/ More:/#/menu', FIRST = 'Bridge:/#/chains';
const SIDE = 'Home Portfolio $TAC Rewards NFT shop Prove More Starfish';
// (2026-11-28: the menu is in three named groups on main, Yours, Make and Help build, and every way between the chains is the Bridge section's)
const MENU = 'Assets:/assets/ Tacit chain:/tac/ Pay pool:/pay/ TAC orders:/trade/tac/orders/ Etch:/etch/ Shop:/shop/ FACE:/face/ Taxis:/taxis/ Prove:/prove/ Tasks:/tasks/ Praxis:/praxis/ Govern:/govern/ Crowd:/crowd/ Q-Day:/pq/#qday';
const FOOTER = 'Whitepaper | Build | Security | Source | Pool contract | Stats | DefiLlama | Listed on ETHBeat | @tacitfi on X | Tacit Discord community';
// page → the section or menu entry marked as the page you are on (none for a page neither lists)
const PAGES = { '/': 'Home', '/tac/': 'Tacit chain', '/chain/': 'Tacit chain', '/trade/tac/': '$TAC', '/fast/': '$TAC', '/fast/?in=tac': '$TAC', '/govern/': '$TAC', '/vault/': null, '/bridge/': 'Bridge', '/pay/': 'Pay pool', '/shop/': 'Shop', '/build/': null, '/docs/chain/': null, '/docs/btc/': null, '/stats/': null, '/crowd/': 'Crowd' };
const VIEWS = { desktop: { width: 1280, height: 800 }, tablet: { width: 959, height: 800 }, 'phone 390': { width: 390, height: 800 }, 'phone 360': { width: 360, height: 800 }, 'phone 320': { width: 320, height: 700 } };

const browser = await chromium.launch();
const ctx = await browser.newContext();
// Whatever is not the page's own answers as an empty reading (a node, the API, an explorer), so the page settles without a network.
await ctx.route((u) => u.hostname !== '127.0.0.1', (route) => {
  let body = null; try { body = JSON.parse(route.request().postData() || 'null'); } catch {}      // (a body that is not JSON, as a relay's, gets the 404)
  const one = (b) => ({ jsonrpc: '2.0', id: b?.id ?? 1, result: '0x0' });
  return route.fulfill({ status: body ? 200 : 404, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(Array.isArray(body) ? body.map(one) : body ? one(body) : {}) });
});

for (const [vname, viewport] of Object.entries(VIEWS)) {
  console.log(`== ${vname}`);
  for (const [path, here] of Object.entries(PAGES)) {
    const page = await ctx.newPage();
    await page.setViewportSize(viewport);
    const errs = [];
    page.on('pageerror', (e) => errs.push(e.message.split('\n')[0]));
    page.on('console', (m) => { if (m.type() === 'error' && /Content Security Policy|Refused to/.test(m.text())) errs.push(m.text().slice(0, 140)); });
    await page.goto(`http://127.0.0.1:${WEB}${path}`, { waitUntil: 'domcontentloaded' }).catch(() => {});      // /chain/ goes on at once
    if (path === '/chain/') await page.waitForURL(/\/tac\/$/);
    await page.waitForSelector('.sn .sm > summary', { state: 'attached' });
    await page.waitForTimeout(600);
    if (vname === 'desktop' && path === '/') {      // the front page has the menu across the top until it is scrolled; then it is the sidebar's, as on every other page
      ok(await page.locator('header.top .sn > a[href="/rewards/"]').isVisible() && !(await page.locator('#tacit-sidebar').isVisible()), `${vname} ${path}: at its top the front page has the menu in the header`);
      await page.evaluate(() => scrollTo({ top: 200, behavior: 'instant' }));
      await page.waitForFunction(() => !document.documentElement.dataset.menu && document.querySelector('#tacit-sidebar').getBoundingClientRect().left === 0);
    }
    const seen = await page.evaluate(() => {
      const list = (s) => [...document.querySelectorAll(s)].map((a) => `${a.textContent.trim()}:${a.getAttribute('href')}`).join(' ');
      const foot = [...document.querySelectorAll('footer.sf nav a')], fr = document.querySelector('footer.sf nav')?.getBoundingClientRect();
      const visible = (a) => { const b = a.getBoundingClientRect(); return b.width > 0 && b.height > 0; };
      return {
        at: location.pathname, header: [...document.querySelectorAll('.sn > a')].filter(visible).map((a) => `${a.textContent.trim()}:${a.getAttribute('href')}`).join(' '),
        sidebar: !!document.querySelector('#tacit-sidebar'),
        topMore: visible(document.querySelector('.sn .sm > summary')),
        menu: list('.sm-p a:not(.pr)'), phone: list('.sm-p a.pr'), dividers: document.querySelectorAll('.sm-p hr:not(.pr)').length,
        marked: [...new Set([...document.querySelectorAll('.sn > a[aria-current="page"], .sn-d a[aria-current="page"], .sm-p a[aria-current="page"]')].map((a) => a.textContent.trim()))].join(','),
        bar: [...document.querySelectorAll('nav.bn a')].filter(visible).map((a) => `${a.textContent.trim()}:${a.getAttribute('href')}`).join(' '),
        under: list('.sn-d a'), side: [...document.querySelectorAll('#tacit-sidebar nav a')].map((a) => a.textContent.trim()).join(' '),
        chain: document.querySelectorAll('.sn a[href="/chain/"], .sm-p a[href="/chain/"]').length,
        foot: foot.map((a) => a.getAttribute('aria-label')).join(' | '), footHref: Object.fromEntries(foot.map((a) => [a.getAttribute('aria-label'), a.getAttribute('href')])),
        footIn: !!fr && fr.left >= -12 && fr.right <= window.innerWidth + 1, scroll: document.documentElement.scrollWidth > window.innerWidth + 1,
      };
    });
    const tag = `${vname} ${path}`;
    if (path === '/chain/') ok(seen.at === '/tac/', `${tag}: the old address goes on to TAC's page`, seen.at);
    ok(seen.menu === MENU && seen.dividers === 0, `${tag}: the menu is every page that is not a section, with no divider`, seen.menu);
    const sidebar = vname === 'desktop';
    const wide = viewport.width >= 540;
    ok(seen.sidebar === sidebar, `${tag}: the sidebar is desktop-only`);
    if (sidebar) ok(!seen.header && !seen.bar, `${tag}: the sidebar replaces the header links`);
    else if (wide) ok(seen.header === HEADER && seen.bar === '', `${tag}: and the five sections sit beside the mark, with no bar at the foot`, `${seen.header} | ${seen.bar}`);
    else ok(seen.bar === BAR && seen.header === '', `${tag}: and on a phone four sections and More are the bar at the foot`, `${seen.bar} | ${seen.header}`);
    ok(seen.under === '', `${tag}: no section has a panel under it`, seen.under);
    ok(seen.phone === FIRST, `${tag}: the bridge is the menu's first entry`, seen.phone);
    if (sidebar) ok(seen.side === SIDE, `${tag}: the sidebar lists its own rows, with More for the rest`, seen.side);
    ok(seen.chain === 0, `${tag}: the Tacit chain has no entry of its own`);
    ok(seen.marked === (here || ''), `${tag}: the page you are on is marked${here ? ` (${here})` : ' (none)'}`, seen.marked);
    ok(seen.foot === FOOTER && seen.footHref.Build === '/build/' && seen.footHref.Stats === '/stats/', `${tag}: the footer has Build and Stats among its icons`, seen.foot);
    ok(seen.footIn && !seen.scroll, `${tag}: the footer is on the page, which does not scroll sideways`);
    ok(errs.length === 0, `${tag}: no page or CSP errors`, errs.slice(0, 2).join(' | '));
    ok(seen.topMore === (wide && !sidebar), `${tag}: the header menu appears with the header links`);
    if (path === '/' && vname === 'desktop') {
      await page.click('#tacit-sidebar button');
      await page.waitForSelector('html[data-sidebar="icon"]');
      await page.setViewportSize(VIEWS.tablet);
      await page.waitForSelector('#tacit-sidebar', { state: 'detached' });
      // swapping, bridging, borrowing and paying are the front page's card (z, 12-24): the header has no DeFi or Pay section, and no panel under any link
      ok(!(await page.$('.sn > a[href="/#/defi"], .sn > a[href="/#/payments"], .sn-d')), `${tag}: no DeFi or Pay section in the header, and no panel`);
      await page.click('.sn .sm > summary');
      ok(await page.$eval('.sm', (d) => d.open), `${tag}: the menu opens`);
      await page.keyboard.press('Escape');
      ok(!(await page.$eval('.sm', (d) => d.open)), `${tag}: and Escape shuts it`);
      await page.keyboard.press('Control+b');
      await page.setViewportSize({ width: 960, height: 800 });
      await page.evaluate(() => scrollTo({ top: 200, behavior: 'instant' }));      // opening the header's menu took the page back to its top
      await page.waitForSelector('html[data-sidebar="icon"] #tacit-sidebar button');
      await page.click('#tacit-sidebar button');
      ok(await page.locator('html[data-sidebar="expanded"]').count() === 1, `${tag}: the tablet shortcut stays inactive and the desktop layout returns`);
    } else if (path === '/' && !wide) {
      await page.click('.bn a[href="/#/menu"]');
      await page.waitForSelector('html[data-sec="menu/"] #sec-head a[href="/#/chains"]');
      ok(new URL(page.url()).hash === '#/menu', `${tag}: bottom More opens the menu with Bridge`);
    }
    await page.close();
  }
}
// The bridge and borrowing have no row in the side menu: the More page lists the bridge at every width, and More is the row marked on their pages.
console.log('== the bridge and borrowing, on a wide window');
{
  const page = await ctx.newPage();
  await page.setViewportSize(VIEWS.desktop);
  await page.goto(`http://127.0.0.1:${WEB}/#/menu`, { waitUntil: 'domcontentloaded' }).catch(() => {});
  await page.waitForSelector('html[data-sec="menu/"] #sec-head a[href="/#/chains"]', { timeout: 15000 }).catch(() => {});
  const shown = await page.evaluate(() => { const b = document.querySelector('#sec-head a[href="/#/chains"]')?.getBoundingClientRect(); return !!b && b.width > 0 && b.height > 0 && !document.querySelector('#sec-head a[href^="/vault/"]'); });
  ok(shown, 'desktop: the More page lists the bridge, and no way to borrow');
  for (const path of ['/bridge/', '/vault/']) {
    await page.goto(`http://127.0.0.1:${WEB}${path}`, { waitUntil: 'domcontentloaded' }).catch(() => {});
    await page.waitForSelector('#tacit-sidebar a[aria-current="page"]', { timeout: 15000 }).catch(() => {});
    const lit = await page.$$eval('#tacit-sidebar a[aria-current="page"]', (as) => as.map((a) => a.textContent.trim()).join(','));
    ok(lit === 'More', `desktop ${path}: the side menu marks More, as the phone's bar does`, lit);
  }
  await page.close();
}
// The old /chain/ address is a stub: a link made for it keeps its search and hash on the way to TAC's page, and a browser without scripts is sent there too.
console.log('== the old /chain/ address');
{
  const page = await ctx.newPage();
  const seenUrls = [];
  page.on('framenavigated', (f) => { if (f === page.mainFrame()) seenUrls.push(new URL(f.url()).pathname + new URL(f.url()).search + new URL(f.url()).hash); });
  await page.goto(`http://127.0.0.1:${WEB}/chain/?ref=a#card=swap:eth:tac`, { waitUntil: 'domcontentloaded' }).catch(() => {});
  await page.waitForURL(/\/tac\//);
  ok(seenUrls.includes('/tac/?ref=a#card=swap:eth:tac'), 'a link with a search and a hash arrives on /tac/ with both', seenUrls.join(' → '));
  await page.close();
  const quiet = await browser.newContext({ javaScriptEnabled: false });
  const bare = await quiet.newPage();
  await bare.goto(`http://127.0.0.1:${WEB}/chain/`, { waitUntil: 'domcontentloaded' }).catch(() => {});
  await bare.waitForURL(/\/tac\/$/, { timeout: 15000 }).then(() => ok(true, 'and a browser without scripts is sent to /tac/'), () => ok(false, 'and a browser without scripts is sent to /tac/', bare.url()));
  await quiet.close();
  const size = readFileSync(join(DAPP, 'chain', 'index.html')).length;
  ok(size < 2048, 'and the stub stays a stub', `${size} bytes`);
}
await browser.close();
server.close();
console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);
