#!/usr/bin/env node
// The pool line under the chain row of /pay/eth/ (#poolstat), and the chain row itself (#chains, shown to a visitor whose last chain was not Ethereum), in a real browser under the page's own CSP. It holds the room its figures take (two lines, three on a phone) whether they
// are in yet or not, so nothing under it moves when they arrive: not when the read for them fails (the form would jump up 64px on a phone, 46px at a desktop), and not when they come
// in two pieces (the pool's balance first, the tally of what it has carried a moment after: the box shrank to the first piece's one line and grew back). A visitor with a wallet
// connected arrives as /pay/ -> /pay/eth/, one with none arrives on it; every host but the page's own is refused (the read fails) or, in the last checks, answers.
//   · the read fails: the pool line stays in the page at the room it held, and the form is where it was before the read ended (a phone and a desktop, connected and not);
//   · the read answers, the tally a second behind: the line shows the pool's figures and then the tally's, and in every frame from the form's first the form is at one height;
//   · the chain row holds one height from the form's first frame: its tabs carry their figure line from the first (a blank one while there is no figure) and the empty row holds the height
//     they settle at, on a phone and at a desktop, whether the pool reads answer, come late or fail;
//   · with all three tabs (?chains=all) on a narrow phone the figure line would wrap to two lines: a tab whose figure would wrap drops its " in pool" (its label for a screen reader keeps it),
//     so the row holds one height at 320, 360, 375 and 390px, and at a desktop keeps the whole line;
//   · the read answers: the line shows the pool's figures;
//   · Robinhood Chain's line, with big figures, on a 360 or 375px phone: it names the chain as its tab does (Robinhood), so it keeps to three lines like the others, not four;
//   · the line on a 320 or 340px phone, where its sentence would take a fourth line: it takes the short lead ("Ethereum pool: …"), keeps three lines and the form stays put; from 360px up the
//     sentence stays, and the line follows the window as it changes.
//
//   PLAYWRIGHT=/Users/z/zFi/node_modules/playwright-core node tests/pay-eth-poolstat.mjs
import { createRequire } from 'node:module';
import http from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { join, extname } from 'node:path';

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT || '/Users/z/zFi/node_modules/playwright-core');
const DAPP = process.env.DAPP || new URL('../dapp/', import.meta.url).pathname, WEB = 27100 + Math.floor(Math.random() * 90);
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.wasm': 'application/wasm' };
const server = http.createServer((req, res) => {
  let f = join(DAPP, decodeURIComponent(new URL(req.url, 'http://x').pathname));
  if (existsSync(f) && statSync(f).isDirectory()) f = join(f, 'index.html');
  if (!existsSync(f)) { res.writeHead(404); return res.end('not found'); }
  res.writeHead(200, { 'content-type': TYPES[extname(f)] || 'application/octet-stream' });
  res.end(readFileSync(f));
}).listen(WEB);

let n = 0, fails = 0;
const ok = (c, s) => { if (c) { n++; console.log('  ok   ' + s); } else { fails++; console.log('FAIL   ' + s); } };

const A = '0xabcdefabcdefabcdefabcdefabcdefabcdefabcd';
// A browser wallet that allowed this site before, remembered as the one the pages restore (as wallet-restore.mjs sets it up).
const WALLET = `(() => { localStorage.setItem('stub-allowed-main', '1'); localStorage.setItem('tacit-trade-wallet', 'test.wallet');
  const provider = { async request({ method }) { if (method === 'eth_requestAccounts' || method === 'eth_accounts') return ['${A}']; if (method === 'eth_chainId') return '0x1'; if (method === 'eth_getCode') return '0x'; throw Object.assign(new Error('stub'), { code: -32601 }); }, on() {}, removeListener() {} };
  window.ethereum = provider;
  const detail = Object.freeze({ info: Object.freeze({ uuid: 'main', name: 'Test Wallet', icon: '', rdns: 'test.wallet' }), provider });
  const say = () => window.dispatchEvent(new CustomEvent('eip6963:announceProvider', { detail }));
  window.addEventListener('eip6963:requestProvider', say); say(); })();`;
const NODES = /^https:\/\/(rpc\.mainnet\.chain\.robinhood\.com|robinhood-rpc\.publicnode\.com|robinhood\.drpc\.org|ethereum-rpc\.publicnode\.com|rpc\.mevblocker\.io|mainnet\.rpc\.buidlguidl\.com|eth\.drpc\.org|1\.rpc\.thirdweb\.com|eth-mainnet\.public\.blastapi\.io|ethereum-json-rpc\.stakely\.io|1rpc\.io|eth-mainnet\.nodereal\.io)/;
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'content-type': 'application/json' };
// the pool holds 123.456789 ETH in 4,321 notes (12,345.6789 ETH in 123,456 notes, with `big`), on chain `chain`
const answer = (m, chain = 1, big = false) => (m.method === 'eth_chainId' ? '0x' + chain.toString(16) : m.method === 'eth_getBalance' ? '0x' + (big ? 12345678900000000000000n : 123456789000000000000n).toString(16) : m.method === 'eth_call' ? '0x' + (big ? 123456 : 4321).toString(16).padStart(64, '0') : m.method === 'eth_blockNumber' ? '0x1900000' : null);

const browser = await chromium.launch();
async function open({ width, connected, reads, tally = 0, chain = 1, big = false, all = false }) {
  const ctx = await browser.newContext({ viewport: { width, height: 844 }, colorScheme: 'light' });
  if (connected) await ctx.addInitScript(WALLET);
  if (chain !== 1) await ctx.addInitScript((c) => { try { localStorage.setItem('tacit-pay-chains', 'all'); localStorage.setItem('tacit-pay-chain-v1', JSON.stringify(c)); } catch { } }, chain);       // the chain the page was last on
  await ctx.route(/^https?:\/\/(?!127\.0\.0\.1)/, (r) => r.abort());
  await ctx.routeWebSocket(/^wss?:\/\/(?!127\.0\.0\.1|localhost)/, (ws) => ws.close());
  await ctx.route('http://127.0.0.1:47815/**', (r) => r.abort('connectionrefused'));
  if (reads) await ctx.route(NODES, (r) => {                                       // registered last, so asked first
    const q = r.request();
    if (q.method() !== 'POST') return r.fulfill({ status: 204, headers: CORS });
    let j = {}; try { j = JSON.parse(q.postData() || '{}'); } catch { }
    const one = (m) => { const v = answer(m, chain, big); return v == null ? { jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'unsupported' } } : { jsonrpc: '2.0', id: m.id, result: v }; };
    return r.fulfill({ status: 200, headers: CORS, body: JSON.stringify(Array.isArray(j) ? j.map(one) : one(j)) });
  });
  if (tally) await ctx.route(/^https:\/\/api\.tacit\.finance\/stats/, async (r) => {            // what the pool has carried, `tally` ms after the pool's own figures
    await new Promise((res) => setTimeout(res, tally));
    return r.fulfill({ status: 200, headers: CORS, body: JSON.stringify({ dev: [1, 8453, 4663].map((c) => ({ chain: c, dep: { $n: (big ? 123456780000000000000000n : 1234560000000000000000n).toString() }, nd: big ? 98765 : 987 })) }) });
  });
  await ctx.addInitScript(() => {                                                    // every frame: where the form is, how tall the pool line is, whether the form and the figures are in
    window.__frames = [];
    const f = () => {
      const form = document.querySelector('#form'), p = document.querySelector('#poolstat');
      const row = document.querySelector('#chains');
      if (form && p) window.__frames.push({ top: Math.round(form.getBoundingClientRect().top * 10) / 10, h: Math.round(p.getBoundingClientRect().height), c: row && !row.hidden ? Math.round(row.getBoundingClientRect().height) : 0, form: form.textContent.trim().length > 0, stage: /transacted/.test(p.textContent) ? 2 : /holds/.test(p.textContent) ? 1 : 0 });
      requestAnimationFrame(f);
    };
    requestAnimationFrame(f);
  });
  const page = await ctx.newPage(), pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(String(e.message || e)));
  let ended; const readEnded = new Promise((res) => { ended = res; });
  page.on('console', (m) => { if (/^pool on Ethereum:/.test(m.text())) ended(); });          // the page says so when its read of the pool fails
  await page.goto(`http://127.0.0.1:${WEB}${connected ? '/pay/' : '/pay/eth/' + (all ? '?chains=all' : '')}`);
  return { ctx, page, pageErrors, readEnded };
}
const top = (page, sel) => page.evaluate((s) => { const e = document.querySelector(s); return e ? Math.round(e.getBoundingClientRect().top * 10) / 10 : null; }, sel);
const room = (page) => page.evaluate(() => { const e = document.querySelector('#poolstat'); const b = e?.getBoundingClientRect(); return { here: !!e && !e.hidden && getComputedStyle(e).display !== 'none', h: Math.round(b?.height || 0) }; });

try {
  for (const [width, label, reserve] of [[390, 'a phone', 54], [1280, 'a desktop', 36]]) {
    for (const connected of [true, false]) {
      const who = `${label}, ${connected ? 'arriving with a wallet connected' : 'arriving with none'}`;
      const { ctx, page, pageErrors, readEnded } = await open({ width, connected, reads: false });
      await page.waitForFunction(() => location.pathname === '/pay/eth/' && !!document.querySelector('#form') && !document.querySelector('#form:empty'), null, { timeout: 30000 });
      const before = await top(page, '#form');                                          // as the page shows it before the read has ended
      const said = await Promise.race([readEnded.then(() => true), new Promise((r) => setTimeout(() => r(false), 20000))]);
      await page.waitForTimeout(600);
      const after = await top(page, '#form'), r = await room(page);
      await page.waitForTimeout(1500);
      const later = await top(page, '#form');
      ok(said, `${who}: the page's read of the pool fails here, as it is meant to in this check`);
      ok(r.here && r.h >= reserve, `${who}: the pool line stays in the page at the room it held (${r.h}px, at least ${reserve}px, shown: ${r.here})`);
      ok(Math.abs(after - before) <= 0.5 && Math.abs(later - before) <= 0.5, `${who}: the form is where it was when the read ended (${before}px, then ${after}px, then ${later}px)`);
      ok(!pageErrors.length, `${who}: no page errors${pageErrors.length ? ': ' + pageErrors[0] : ''}`);
      await ctx.close();
    }
  }

  // the read answers, the tally some seconds behind it: the form holds one height from its first frame on, through the figures arriving in two pieces
  for (const [width, label, reserve] of [[390, 'a phone', 54], [1280, 'a desktop', 36]]) {
    const { ctx, page } = await open({ width, connected: false, reads: true, tally: 4000 });
    await page.waitForFunction(() => /transacted in/.test(document.querySelector('#poolstat')?.textContent || ''), null, { timeout: 30000 }).catch(() => {});
    await page.waitForTimeout(500);
    const frames = (await page.evaluate(() => window.__frames)), live = frames.slice(frames.findIndex((f) => f.form));
    const tops = [...new Set(live.map((f) => f.top))], stages = [...new Set(live.map((f) => f.stage))], low = Math.min(...live.map((f) => f.h));
    ok(stages.includes(1) && stages.includes(2), `${label}: the figures arrived in two pieces (the pool's, then the tally's; stages seen ${stages.join(', ')})`);
    ok(tops.length === 1, `${label}: the form held one height through the form's first frame to the last (${tops.join('px, ')}px, over ${live.length} frames)`);
    ok(low >= reserve, `${label}: the pool line never fell below its room (${low}px, at least ${reserve}px)`);
    await ctx.close();
  }

  // Robinhood Chain's line with big figures on a narrow phone: three lines, the room it holds, through the figures arriving in two pieces
  for (const width of [360, 375]) {
    const { ctx, page } = await open({ width, connected: false, reads: true, tally: 800, chain: 4663, big: true });
    await page.waitForFunction(() => /transacted in/.test(document.querySelector('#poolstat')?.textContent || ''), null, { timeout: 30000 }).catch(() => {});
    await page.waitForTimeout(500);
    const frames = (await page.evaluate(() => window.__frames)), live = frames.slice(frames.findIndex((f) => f.form));
    const heights = [...new Set(live.map((f) => f.h))], rows = [...new Set(frames.filter((f) => f.c > 0).map((f) => f.c))], tops = [...new Set(live.map((f) => f.top))], text = (await page.$eval('#poolstat', (e) => e.innerText)).replace(/\s+/g, ' ').trim();
    ok(/^The pool on Robinhood holds 12,345\.679 ETH in 123,456 notes · 123,456\.78 ETH transacted in 98,765 deposits\.$/.test(text), `${width}px: Robinhood's line names the chain as its tab does (${text.slice(0, 48)}…)`);
    ok(heights.length === 1 && heights[0] === 54, `${width}px: the line keeps to three lines through the figures arriving, never a fourth (heights ${heights.join('px, ')}px over ${live.length} frames)`);
    ok(rows.length === 1 && rows[0] > 0 && tops.length === 1, `${width}px: the chain row holds one height (${rows.join('px, ')}px) and so does the form (${tops.join('px, ')}px)`);
    await ctx.close();
  }

  // the chain row of a visitor whose last chain was Base: its tabs hold their height as the figures arrive in two pieces, come not at all, or the page is a desktop
  for (const [width, label, reads] of [[390, 'a phone', true], [430, 'a wide phone', true], [641, 'a narrow desktop', true], [1280, 'a desktop', true], [390, 'a phone, the reads failing', false]]) {
    const { ctx, page, readEnded } = await open({ width, connected: false, reads, tally: reads ? 800 : 0, chain: 8453 });
    if (reads) await page.waitForFunction(() => /in pool/.test(document.querySelector('#chains')?.textContent || ''), null, { timeout: 30000 }).catch(() => {});
    else await Promise.race([readEnded, new Promise((r) => setTimeout(r, 20000))]);
    await page.waitForTimeout(reads ? 1500 : 800);
    const frames = (await page.evaluate(() => window.__frames)), live = frames.slice(frames.findIndex((f) => f.form));
    const rows = [...new Set(frames.filter((f) => f.c > 0).map((f) => f.c))], tops = [...new Set(live.map((f) => f.top))];       // the row over every frame from the first, the empty row before its tabs included
    const tabs = await page.$$eval('#chains button', (bs) => bs.map((b) => b.querySelector('small') ? b.querySelector('small').textContent.replace(/\u00a0/g, '·').trim() : 'no figure line'));
    ok(tabs.length === 3 && tabs.every((t) => t !== 'no figure line'), `${label}: every tab has its figure line, from the first (${tabs.join(' | ')})`);
    ok(rows.length === 1 && rows[0] >= 69 && tops.length === 1, `${label}: the chain row held one height (${rows.join('px, ')}px) and the form one place (${tops.join('px, ')}px), over ${live.length} frames`);
    await ctx.close();
  }

  // all three tabs: at 360px and under the Ethereum tab's "14.859 in pool" would wrap and take the row from 73px to 87px; it drops " in pool" instead (a 320 or 360px tab has 73 or 87px, the
  // line needs 90 and a half), and at 375px up it keeps it
  for (const [width, tight] of [[320, true], [360, true], [375, null], [390, null], [1280, false]]) {          // (null: it depends on the figure's digits, and either is one line)
    const { ctx, page } = await open({ width, connected: false, reads: true, tally: 800, all: true });
    await page.waitForFunction(() => /\d in pool|\d$/.test(document.querySelector('#chains button small')?.textContent.trim() || ''), null, { timeout: 30000 }).catch(() => {});
    await page.waitForTimeout(1500);
    const frames = (await page.evaluate(() => window.__frames)), live = frames.slice(frames.findIndex((f) => f.form));
    const rows = [...new Set(frames.filter((f) => f.c > 0).map((f) => f.c))], tops = [...new Set(live.map((f) => f.top))];
    const what = await page.evaluate(() => {
      const tabs = [...document.querySelectorAll('#chains button')], ip = document.querySelector('#chains .ip'), first = tabs[0];
      return { n: tabs.length, lines: tabs.map((b) => Math.round(b.querySelector('small').getBoundingClientRect().height)), ip: ip ? getComputedStyle(ip).display : 'none', label: first?.getAttribute('aria-label') || '', text: first?.querySelector('small')?.textContent.trim() };
    });
    ok(what.n === 3 && what.lines.every((h) => h <= 16), `${width}px: three tabs, each figure line on one line (${what.lines.join('px, ')}px)`);
    ok((tight === null || (what.ip === 'none') === tight) && /in the pool/.test(what.label), `${width}px: the tab ${what.ip === 'none' ? 'drops' : 'keeps'} " in pool" (shows "${what.text}"), and its label still says "in the pool"`);
    ok(rows.length === 1 && tops.length === 1, `${width}px: the chain row held one height (${rows.join('px, ')}px) and the form one place (${tops.join('px, ')}px), over ${live.length} frames`);
    await ctx.close();
  }

  // the row fits again when the window changes (a phone turned, a window dragged): narrow drops " in pool", wide brings it back
  {
    const { ctx, page } = await open({ width: 1280, connected: false, reads: true, tally: 0, all: true });
    await page.waitForFunction(() => /\d in pool/.test(document.querySelector('#chains button small')?.textContent.trim() || ''), null, { timeout: 30000 }).catch(() => {});
    const shown = () => page.evaluate(() => { const ip = document.querySelector('#chains .ip'); return { ip: ip ? getComputedStyle(ip).display : 'none', row: Math.round(document.querySelector('#chains').getBoundingClientRect().height) }; });
    const wide = await shown();
    await page.setViewportSize({ width: 320, height: 844 }); await page.waitForTimeout(400);
    const narrow = await shown();
    await page.setViewportSize({ width: 1280, height: 844 }); await page.waitForTimeout(400);
    const back = await shown();
    ok(wide.ip !== 'none' && narrow.ip === 'none' && back.ip !== 'none', `the row fits again as the window changes: " in pool" shown at 1280px (${wide.ip}), dropped at 320px (${narrow.ip}), shown again at 1280px (${back.ip})`);
    ok(narrow.row === 73 && back.row === wide.row, `and at 320px the row is 73px (${narrow.row}px), and back at 1280px it is as it was (${back.row}px, from ${wide.row}px)`);
    await ctx.close();
  }

  // the pool line on the narrowest phones: its sentence ("The pool on Ethereum holds 123.457 ETH in 4,321 notes · 1,234.56 ETH transacted in 987 deposits.") takes four lines at 320px, a line
  // more than the room it holds; it takes the short lead ("Ethereum pool: …") there, keeps its three lines, and the form is where it was. At 360px up, the sentence stays.
  for (const [width, chain, big, short] of [[320, 1, false, true], [320, 4663, true, true], [340, 1, true, true], [360, 1, false, false]]) {
    const { ctx, page } = await open({ width, connected: false, reads: true, tally: 800, chain, big });
    await page.waitForFunction(() => /transacted in/.test(document.querySelector('#poolstat')?.textContent || ''), null, { timeout: 30000 }).catch(() => {});
    await page.waitForTimeout(500);
    const frames = (await page.evaluate(() => window.__frames)), live = frames.slice(frames.findIndex((f) => f.form));
    const heights = [...new Set(live.map((f) => f.h))], tops = [...new Set(live.map((f) => f.top))], text = (await page.$eval('#poolstat', (e) => e.innerText)).replace(/\s+/g, ' ').trim();
    const name = chain === 1 ? 'Ethereum' : 'Robinhood';
    // whether the sentence takes a fourth line is a matter of how wide the system draws its letters, so it is measured here; on a Mac it is known too
    const over = await page.evaluate(() => { const e = document.querySelector('#poolstat'), was = e.className, min = e.style.minHeight; e.classList.remove('tight'); e.style.minHeight = '0'; const h = e.getBoundingClientRect().height; e.className = was; e.style.minHeight = min; return h > 55; });
    if (process.platform === 'darwin') ok(over === short, `${width}px: the sentence ${over ? 'would take a fourth line' : 'fits in three lines'} here, as it did when this was written`);
    ok(text.startsWith(over ? `${name} pool: ` : `The pool on ${name} holds `), `${width}px: the line reads "${text.slice(0, 40)}…", ${over ? 'the short lead, the sentence being a line too long' : 'the sentence, which fits'}`);
    ok(/ transacted in [\d,]+ deposits\.$/.test(text) && /[\d.,]+ ETH in [\d,]+ notes · /.test(text), `${width}px: whichever lead, the figures are all there (${text.slice(-60)})`);
    ok(heights.length === 1 && heights[0] === 54 && tops.length === 1, `${width}px: the line held three lines' room (${heights.join('px, ')}px) and the form one place (${tops.join('px, ')}px), over ${live.length} frames`);
    await ctx.close();
  }

  // the line fits again when the window changes: narrow takes the short lead, wide brings the sentence back
  {
    const { ctx, page } = await open({ width: 1280, connected: false, reads: true, tally: 400, big: true });
    await page.waitForFunction(() => /transacted in/.test(document.querySelector('#poolstat')?.textContent || ''), null, { timeout: 30000 }).catch(() => {});
    const lead = () => page.$eval('#poolstat', (e) => e.innerText.replace(/\s+/g, ' ').trim().slice(0, 22));
    const wide = await lead();
    await page.setViewportSize({ width: 320, height: 844 }); await page.waitForTimeout(400);
    const narrow = await lead();
    await page.setViewportSize({ width: 1280, height: 844 }); await page.waitForTimeout(400);
    const back = await lead();
    ok(wide.startsWith('The pool on Ethereum') && narrow.startsWith('Ethereum pool:') && back === wide, `the line fits again as the window changes: "${wide}" at 1280px, "${narrow}" at 320px, "${back}" at 1280px`);
    await ctx.close();
  }

  // the read answers: the line is the pool's figures
  {
    const { ctx, page } = await open({ width: 390, connected: false, reads: true });
    await page.waitForFunction(() => /holds .* ETH in 4,321 notes/.test(document.querySelector('#poolstat')?.innerText || ''), null, { timeout: 30000 }).catch(() => {});
    const text = (await page.$eval('#poolstat', (e) => e.innerText)).replace(/\s+/g, ' ').trim();
    ok(/^The pool on Ethereum holds 123\.457 ETH in 4,321 notes/.test(text) && (await room(page)).here, `the read answers: the line gives the pool's figures (${text.slice(0, 70)})`);
    await ctx.close();
  }
} finally { await browser.close(); server.close(); }
console.log(`\n${n} passed, ${fails} failed`);
process.exit(fails ? 1 : 0);
