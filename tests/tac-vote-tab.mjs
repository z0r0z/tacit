// Govern is $TAC's Vote tab, at its one address, /govern/, however it is opened (dapp/chrome.js). An open vote this browser has not shown puts a dot on $TAC's entry and on the Vote tab, from what the
// Govern page and the front page keep in the browser (dapp/gov-open.js); chrome.js asks for nothing. In a real browser, under each page's own CSP.
//   node tests/tac-vote-tab.mjs
import { readFileSync, existsSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { dirname, join, normalize, extname } from 'node:path';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT || 'playwright-core');
const DAPP = join(dirname(fileURLToPath(import.meta.url)), '..', 'dapp');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.wasm': 'application/wasm', '.png': 'image/png', '.ico': 'image/x-icon' };
const server = createServer((req, res) => {
  let p = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname));
  let f = join(DAPP, p);
  if (!f.startsWith(DAPP)) { res.writeHead(403); return res.end(); }
  if (existsSync(f) && statSync(f).isDirectory()) f = join(f, 'index.html');
  if (!existsSync(f)) { res.writeHead(404); return res.end('not found'); }
  res.writeHead(200, { 'content-type': TYPES[extname(f)] || 'application/octet-stream', 'cache-control': 'no-store' });
  res.end(readFileSync(f));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const BASE = `http://127.0.0.1:${server.address().port}`;

let n = 0, fails = 0;
const ok = (c, s) => { if (c) { n++; console.log('  ok   ' + s); } else { fails++; console.log('FAIL   ' + s); } };

const NOW_S = Math.floor(Date.now() / 1000);
const A = 'aa'.repeat(32), B = 'bb'.repeat(32);
const prop = (id, title, o = {}) => ({ id, network: 'mainnet', title, body: 'b', choices: ['Yes', 'No'], category: 'general', status: 'active', created_at: NOW_S - 600, voting_ends_at: NOW_S + 86400, quorum: '0', snapshot_height: 900000, eth_snapshot_block: 1, tally: { totals: ['0', '0'], voters: 0, total_weight: '0', public_voters: 0, private_voters: 0, chain_voters: 0 }, ...o });
let PROPS = [prop(A, 'A question for holders')];
const CORS = { 'access-control-allow-origin': '*', 'content-type': 'application/json' };
const asked = [];

const browser = await chromium.launch();
const errors = [];
async function open(size, path, seed = {}) {
  const ctx = await browser.newContext({ viewport: size, serviceWorkers: 'block' });
  await ctx.addInitScript((s) => { for (const [k, v] of Object.entries(s)) if (localStorage.getItem(k) === null) localStorage.setItem(k, JSON.stringify(v)); }, seed);
  await ctx.route('**/*', (r) => {
    const u = r.request().url();
    if (u.startsWith(BASE)) return r.continue();
    if (/api\.tacit\.finance\/governance\/proposals(\?|$)/.test(u)) { asked.push(u); return r.fulfill({ status: 200, headers: CORS, body: JSON.stringify({ proposals: PROPS }) }); }
    return r.abort();
  });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(`${path}: ${e.message}`));
  await page.goto(BASE + path, { waitUntil: 'domcontentloaded' });
  return { ctx, page };
}
const TAC_HREF = '/trade/tac/';
const state = (page) => page.evaluate((TAC_HREF) => {
  const tabs = [...document.querySelectorAll('#sec-head .sh-t a')];
  const shown = (el) => !!el && getComputedStyle(el).display !== 'none' && el.getClientRects().length > 0;
  const entry = document.querySelector(`.sn > a[href="${TAC_HREF}"]`), bar = document.querySelector(`.bn a[href="${TAC_HREF}"]`), vote = tabs.find((a) => a.dataset.v === 'vote');
  return {
    sec: document.documentElement.dataset.sec || '', head: document.querySelector('#sec-head h1')?.textContent || '', of: document.querySelector('#sec-head')?.dataset.of || '',
    tabs: tabs.map((a) => a.textContent.trim()), current: tabs.find((a) => a.getAttribute('aria-current') === 'page')?.textContent.trim() || '',
    voteHref: vote?.getAttribute('href') || '', rows: [...new Set(tabs.map((a) => a.offsetTop))].map((t) => tabs.filter((a) => a.offsetTop === t).length), cut: tabs.filter((a) => a.scrollWidth > a.clientWidth + 1 || a.offsetHeight > 46).map((a) => a.textContent.trim()),
    heads: [...document.querySelectorAll('h1')].filter(shown).map((h) => h.textContent.trim()).join('|'),
    entryOn: entry?.getAttribute('aria-current') === 'page', entryDot: !!entry?.querySelector(':scope > .bd'), entrySays: entry?.getAttribute('aria-label') || '',
    barDot: shown(bar?.querySelector(':scope > .bd')), tabDot: !!vote?.querySelector(':scope > .bd'), tabSays: vote?.getAttribute('aria-label') || '',
    menuGovern: !!document.querySelector('.sm-p a[href="/govern/"]'),
    // which of the header's entries wear the "you are here" ground: $TAC's, and the menu's button
    lit: (() => { const bg = (el) => (el ? getComputedStyle(el).backgroundColor : ''), off = (c) => !c || c === 'rgba(0, 0, 0, 0)' || c === 'transparent'; return { tac: !off(bg(entry)), more: !off(bg(document.querySelector('.sn .sm > summary'))) }; })(), votes: typeof window.tacitVotes === 'function' ? window.tacitVotes() : null,
    sideways: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
    pill: (() => { const i = document.querySelector('#sec-head .sh-i'), on = tabs.find((a) => a.getAttribute('aria-current') === 'page'); if (!i || !on) return null; const a = i.getBoundingClientRect(), b = on.getBoundingClientRect(); return Math.abs(a.left - b.left) < 2 && Math.abs(a.width - b.width) < 2 && Math.abs(a.top - b.top) < 2; })(),
  };
}, TAC_HREF);
// the pill is put under the current tab in the frame's own turn, and again once the fonts are in: looked at after that, not in the gap (one that never gets there is read as it is, and fails)
const pillSet = (page) => page.waitForFunction(() => {
  const i = document.querySelector('#sec-head .sh-i')?.getBoundingClientRect(), on = document.querySelector('#sec-head .sh-t a[aria-current="page"]')?.getBoundingClientRect();
  return !!i && !!on && document.fonts.status === 'loaded' && Math.abs(i.left - on.left) < 2 && Math.abs(i.width - on.width) < 2;
}, null, { timeout: 5000 }).catch(() => {});
const OPEN = (ids, ends = NOW_S + 86400) => ({ 'tacit-gov-open-v1': { at: Date.now(), open: ids.map((id) => ({ id, ends })) } });

try {
  const DESK = { width: 1280, height: 860 }, PHONE = { width: 390, height: 844 };

  // ── $TAC has a Vote tab, the last of six, and an open vote not yet shown is a dot on $TAC and on the tab
  {
    const { ctx, page } = await open(DESK, '/trade/tac/', OPEN([A]));
    await page.waitForFunction(() => typeof window.tacitVotes === 'function'); await pillSet(page);
    const s = await state(page);
    ok(s.sec === 'tac/price' && JSON.stringify(s.tabs) === JSON.stringify(['Price', 'Orders', 'Shield', 'Bridge', 'Fast bridge', 'Vote']), `$TAC's tabs end in Vote (${s.tabs.join(' · ')})`);
    ok(s.voteHref === '/govern/', `the tab opens the Govern page (${s.voteHref})`);
    ok(s.votes === 1 && s.entryDot && s.entrySays === '$TAC, 1 vote open', `an open vote not yet shown: a dot on $TAC's entry, said in words (${s.entrySays})`);
    ok(s.tabDot && s.tabSays === 'Vote, 1 vote open', `and on the Vote tab (${s.tabSays})`);
    ok(s.pill === true, 'the pill is still under the current tab');
    ok(asked.length === 0, 'the header asked for nothing');
    await ctx.close();
  }
  // ── a vote that has ended, or none read, is no dot
  {
    const { ctx, page } = await open(DESK, '/trade/tac/', OPEN([A], NOW_S - 5));
    await page.waitForFunction(() => typeof window.tacitVotes === 'function');
    const s = await state(page);
    ok(s.votes === 0 && !s.entryDot && !s.tabDot && s.entrySays === '', 'a vote that has ended is no dot');
    await ctx.close();
  }
  // ── the Vote tab: the Govern page under $TAC's head, its own name out of the way; listing the proposals is showing them, so the dot goes
  {
    const { ctx, page } = await open(DESK, '/govern/', OPEN([A]));
    await page.waitForFunction(() => /A question for holders/.test(document.querySelector('#app')?.textContent || ''), null, { timeout: 30000 }).catch(() => {});
    await page.waitForFunction(() => window.tacitVotes?.() === 0, null, { timeout: 10000 }).catch(() => {});
    await page.waitForTimeout(400); await pillSet(page);      // (an entry takes its ground over 150 ms: read after it has, not at its start)
    const s = await state(page);
    ok(s.sec === 'tac/vote' && s.of === 'tac' && s.head === '$TAC' && s.current === 'Vote', `/govern/ is $TAC › Vote (${s.sec}, ${s.head}, ${s.current})`);
    ok(s.entryOn, '$TAC is the header entry marked');
    ok(s.lit.tac && !s.lit.more, `and the only one lit (${JSON.stringify(s.lit)})`);
    ok(s.heads === '$TAC', `the section's head is the page's one heading (${s.heads})`);
    ok(/A question for holders/.test(await page.textContent('#app')), 'the proposals are listed');
    ok(s.votes === 0 && !s.entryDot && !s.tabDot, 'listed is shown: the dot is gone');
    ok(s.pill === true, 'the pill sits under Vote');
    ok(s.menuGovern, 'Govern is still in the menu');
    // a proposal opened from the list stays under the tab
    await page.click(`#app a[href="#${A}"]`);
    await page.waitForTimeout(400);
    const d = await state(page);
    ok(d.sec === 'tac/vote' && d.current === 'Vote' && new URL(page.url()).search === '' && new URL(page.url()).hash === `#${A}`, `a proposal opened from the list stays under Vote (${page.url().replace(BASE, '')})`);
    await ctx.close();
  }
  // ── a new proposal brings the dot back on any page, and opening the Govern page from an old link shows it too: the link's mark is taken off, its proposal kept
  {
    PROPS = [prop(A, 'A question for holders'), prop(B, 'A second question')];
    const { ctx, page } = await open(DESK, `/govern/?in=tac#${B}`, { ...OPEN([A, B]), 'tacit-gov-seen-v1': [A] });
    await page.waitForFunction(() => typeof window.tacitVotes === 'function');
    const first = await state(page), at = page.url().replace(BASE, '');
    ok(at === `/govern/#${B}`, `an old link's address becomes the page's one address (${at})`);
    await page.goto(`${BASE}/govern/`, { waitUntil: 'domcontentloaded' });
    ok(first.sec === 'tac/vote' && first.head === '$TAC' && first.heads === '$TAC' && first.lit.tac && !first.lit.more, `and it is $TAC › Vote all the same (${first.sec}, ${JSON.stringify(first.lit)})`);
    await page.waitForFunction(() => /A second question/.test(document.querySelector('#app')?.textContent || ''), null, { timeout: 30000 }).catch(() => {});
    await page.waitForFunction(() => window.tacitVotes?.() === 0, null, { timeout: 10000 }).catch(() => {});
    const s = await state(page);
    const kept = await page.evaluate(() => ({ open: JSON.parse(localStorage.getItem('tacit-gov-open-v1') || 'null'), seen: JSON.parse(localStorage.getItem('tacit-gov-seen-v1') || 'null') }));
    ok(kept.open?.open?.length === 2 && kept.seen?.length === 2 && s.votes === 0 && !s.entryDot, 'it keeps what is open and marks both shown');
    await ctx.close();
  }
  // ── a phone: six tabs in one row, each name whole; the dot is on the bar's $TAC
  {
    const { ctx, page } = await open(PHONE, '/trade/tac/', { ...OPEN([A, B]), 'tacit-gov-seen-v1': [A] });
    await page.waitForFunction(() => typeof window.tacitVotes === 'function'); await pillSet(page);
    const s = await state(page);
    ok(JSON.stringify(s.rows) === '[6]' && s.cut.length === 0, `on a phone the six tabs are one row, none cut (${JSON.stringify(s.rows)}${s.cut.length ? `, cut: ${s.cut}` : ''})`);
    ok(s.votes === 1 && s.barDot && s.tabDot, 'one vote not yet shown: a dot on the bar\'s $TAC and on the Vote tab');
    ok(!s.sideways, 'and the page does not scroll sideways');
    ok(s.pill === true, 'the pill is under the current tab, in its row');
    await ctx.close();
  }
  {
    const { ctx, page } = await open({ width: 320, height: 700 }, '/govern/', {});
    await page.waitForFunction(() => document.documentElement.dataset.sec === 'tac/vote', null, { timeout: 10000 }).catch(() => {}); await pillSet(page);
    const s = await state(page);
    ok(JSON.stringify(s.rows) === '[6]' && s.cut.length === 0 && !s.sideways && s.current === 'Vote' && s.pill === true, `at 320 px too, with Vote current (${JSON.stringify(s.rows)}${s.cut.length ? `, cut: ${s.cut}` : ''})`);
    await ctx.close();
  }
  // ── a browser that refuses the page its storage (cookies blocked): the Govern page still lists its proposals, and there is simply no dot
  {
    const ctx = await browser.newContext({ viewport: DESK, serviceWorkers: 'block' });
    await ctx.addInitScript(() => { Object.defineProperty(window, 'localStorage', { configurable: true, get() { throw new DOMException('Access is denied for this document.', 'SecurityError'); } }); });
    await ctx.route('**/*', (r) => {
      const u = r.request().url();
      if (u.startsWith(BASE)) return r.continue();
      if (/api\.tacit\.finance\/governance\/proposals(\?|$)/.test(u)) return r.fulfill({ status: 200, headers: CORS, body: JSON.stringify({ proposals: PROPS }) });
      return r.abort();
    });
    const page = await ctx.newPage();
    const mine = [];
    page.on('pageerror', (e) => { if (/gov-open|chrome\.js/.test(String(e.stack || ''))) mine.push(e.message); });
    await page.goto(BASE + '/govern/', { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => /A second question/.test(document.querySelector('#app')?.textContent || ''), null, { timeout: 30000 }).catch(() => {});
    const s = await state(page);
    ok(/A question for holders/.test(await page.textContent('#app')) && /A second question/.test(await page.textContent('#app')), 'with storage refused the proposals are still listed');
    ok(s.sec === 'tac/vote' && s.current === 'Vote' && !s.entryDot && !s.tabDot && mine.length === 0, `under the Vote tab, with no dot and nothing thrown by the header or the vote list (${mine.join(' | ') || 'none'})`);
    await ctx.close();
  }
  ok(errors.length === 0, `no page errors${errors.length ? ': ' + errors.slice(0, 3).join(' | ') : ''}`);
} finally {
  await browser.close(); server.close();
}
console.log(fails ? `\n${fails} FAILED, ${n} ok` : `\ntac vote tab checks passed (${n})`);
process.exit(fails ? 1 : 0);
