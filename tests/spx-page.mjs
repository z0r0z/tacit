#!/usr/bin/env node
// The SPX page, /spx/ (dapp/spx/index.html, made from the front page by `npm run build`, with its parts in dapp/spx/): what is in the file, then the
// built page in a browser with no wallet.
//   file: made for /spx/ (data-page, title, address, share card), the front page's own CSP and script, one h1, every file the page names exists, outside links
//   open without the opener, the contract address is shown whole and is the token the swap card lists as SPX;
//   browser: the Tide Pool's panel is the page's one action, in the place the hero keeps for it, and the V1 tile is never shown (not on the first paint either);
//   the Project Aeon piece turns to the next every few seconds, holds while the pointer is on it, and links to the piece shown on OpenSea; SPX's address sits
//   beside it, with the pool's yield and three lines; the page wears the ground, faces and dark scheme of the other Tide pages; none of the old parts (ticker, wordmark card, Other ways in, roster, commandments, links); nothing scrolls sideways at 1280, 820 and 390; no
//   script error and no CSP violation.
//
//   PLAYWRIGHT=/Users/z/zFi/node_modules/playwright-core node tests/spx-page.mjs
import { createRequire } from 'node:module';
import http from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { join, extname } from 'node:path';
import { frontPage } from './lib/front-page.mjs';

const DAPP = new URL('../dapp/', import.meta.url).pathname;
const SPX = '0xe0f63a424a4439cbe457d80e4f4b51ad25b2c56c';
let n = 0, fails = 0;
const ok = (c, s) => { if (c) { n++; console.log('  ok   ' + s); } else { fails++; console.log('FAIL   ' + s); } };
const read = (p) => readFileSync(join(DAPP, p), 'utf8');

// ── the file ──
const page = frontPage(join(DAPP, 'spx/index.html')), front = frontPage(join(DAPP, 'index.html'));
ok(/<html lang="en" data-page="spx">/.test(page) && /<html lang="en">/.test(front), 'the page is marked data-page="spx" and the front page is not');
{
  // the zap's transaction finishes the proof job it spends (else its Activity item never closes and offers to send the spent proof again),
  // and the hand-off says the page sends it
  const zap = front.slice(front.indexOf('async function xtZapSend('), front.indexOf('async function xtStartCore('));
  ok(/finishes: \[nest, proven\.jobId && 'job:' \+ proven\.jobId\]\.filter\(Boolean\)/.test(zap) && /nest, finishes/.test(zap), 'the zap transaction is nested in its op and finishes the proof job, so Activity closes when it lands');
  ok((front.match(/, mine: true\b/g) || []).length === 2 && /run\.to\.mine \? `It is proved in about a minute, then sent from your account\./.test(front), 'both zap runs say the page sends it, not "you can close this"');
  // a farm zap's item is done when its transaction lands, but the share is not in the farm for minutes more: the tile line and the Activity row say so until it is
  ok(/mid: farm \? `added, \$\{FARMING\.charAt\(0\)\.toLowerCase\(\)\}\$\{FARMING\.slice\(1\)\}` : undefined/.test(front) && front.includes("const FARMING = 'Putting it in the farm…';") && (front.match(/\$\{it\.mid \|\| 'done\.'\}/g) || []).length === 2 && /closing: to\.done \|\| undefined, mid: to\.mid \|\| undefined/.test(front), 'a farm zap’s line says “added, putting it in the farm…”, not “done”, when its transaction lands');
  ok(/farmNote\(run, FARMING\);/.test(front) && /farmNote\(run, inFarm\);\s+farmSay\(run, st, html`<span class="ok">✓ \$\{inFarm\}<\/span>`\);/.test(front) && /Added, but not in the farm yet: \$\{errText\(e\)\} Farm it from Your Tacit\./.test(front), 'and then that it is in the farm, or that it is not yet and why (Activity row and tile)');
  // the line that says the share is not in the farm yet is the last word: the run's own failure line (the bare error) does not write over it
  ok(/Farm it from Your Tacit\.<\/span>`\);\s+throw run\.away \? e : Object\.assign\(e, \{ offered: true \}\);/.test(front) && /const sayErr = \(el, e\) => \{ if \(e\?\.offered\) return;/.test(front), 'a farm entry that fails after the zap landed keeps its own line, not the bare error over it');
  // the zap is run as a call from the account that sends it (the Tacit account when it pays, not a wallet that is also connected), and a node that did not answer is not a refusal
  const starts = front.slice(front.indexOf('async function xtStartCore('), front.indexOf('async function xtStartBoth(')), adds = front.slice(front.indexOf('async function xtAddCore('), front.indexOf('const farmEpoch'));
  ok(/from = usdtOwner\(\)/.test(starts) && /from = usdtOwner\(\)/.test(adds) && !/from = S\.wallet \|\| S\.address/.test(starts + adds), 'the call is run from the account that pays');
  const why = new Function('revertText', `${front.match(/^const simWhy = .*$/m)[0]}\nreturn simWhy;`)((e) => (e?.data ? 'Reason.' : undefined));
  ok(why(Object.assign(new Error('x'), { revert: true, data: '0x' }), 'the router') === 'Nothing was sent: the router refuses this as it stands. Reason.' && /could not be checked just now/.test(why(new Error('Ethereum is unreachable'), 'the router')) && !/refuses/.test(why(new Error('Ethereum is unreachable'), 'the router')), 'a revert is the router refusing; an unreachable node is said to be that');
  const sims = ['async function xtZapSend(', 'async function xtStartBoth(', 'async function zapShareFirst('].map((f) => { const at = front.indexOf(f); return front.slice(at, front.indexOf('\n}\n', at)); });
  ok(sims.every((b) => /catch \(e\) \{ throw [^\n]*simWhy\(e, /.test(b) && !/refuses this[^\n]*revertText/.test(b)), 'the calls that run a zap first say a node that did not answer is that, not a refusal');
  ok(/await waitTx\(hash, \{ gone: \(\) => protectGone\(hash\) \}\);[^\n]*\n\s+return hash;\s+\}\s+async function xtStartCore/.test(front), 'a protected zap no builder took says it cost nothing');
  ok(/const PROTECT_RPC = 'https:\/\/rpc\.flashbots\.net\/fast\?hint=hash';/.test(front), 'a protected send goes to Flashbots Protect in fast mode (every builder), not the default that left a zap unmined for minutes');
}
ok(/<title>tacit SPX<\/title>/.test(page) && /<link rel="canonical" href="https:\/\/tacit\.finance\/spx\/">/.test(page), 'it is called tacit SPX, at /spx/');
ok(/<meta property="og:image" content="https:\/\/tacit\.finance\/spx\/card\.jpg">/.test(page) && existsSync(join(DAPP, 'spx/card.jpg')), 'its share card is its own, and the file is there');
const cspOf = (t) => /<meta http-equiv="Content-Security-Policy" content="([^"]*)"/.exec(t)?.[1];
ok(!!cspOf(page) && cspOf(page) === cspOf(front), 'its CSP is the front page’s');
const scriptOf = (t) => /<script type="module">([\s\S]*?)<\/script>/.exec(t)?.[1];
ok(!!scriptOf(page) && scriptOf(page) === scriptOf(front), 'and its code (/front/main.js) is the front page’s, byte for byte');
ok((page.match(/<h1\b/g) || []).length === (front.match(/<h1\b/g) || []).length && /<h1 id="hero-h">SPX6900, <span class="tt-w2">private and paid<\/span><\/h1>/.test(page) && !page.includes('Private DeFi<span class="sr">'), 'its one h1 names the page, in the place of the front page’s');
ok(!/data-hx="(?:shield|send|bridge|earn):/.test(read('spx/hero.html')) && !/spx-other|spx-ops|spx-tick|spx-flip|spx-roster|spx-law|spx-links/.test(read('spx/hero.html') + read('spx/below.html')), 'none of the old parts: no V1 moves, ticker, wordmark card, roster, commandments or links');
const parts = read('spx/hero.html') + read('spx/below.html'), AEON = '0xc374a204334d4edd4c6a62f0867c752d65e9579c', PAIR = '0x52c77b0cb827afbad022e6d6caf2c44452edbc39';
ok(parts.includes(`https://app.uniswap.org/explore/pools/ethereum/${PAIR}`) && parts.includes(`<code>${PAIR}</code>`), 'the SPX/ETH pool is shown whole too, and links to Uniswap');
const addrs = new Set((parts.match(/0x[0-9a-fA-F]{40}/g) || []).map((a) => a.toLowerCase()));
ok([...addrs].sort().join() === [AEON, SPX, PAIR].sort().join(), 'the page’s own parts name three addresses, $SPX, its Uniswap pool and the Project Aeon collection, and no other');
const uni = read('swap/uni-tokens.js');
ok(new RegExp(`\\{"a":"${SPX}","s":"SPX"`).test(uni), 'the address is the token the swap card lists as SPX');
ok(page.includes(`<code>${SPX}</code>`) && page.includes(`https://etherscan.io/token/${SPX}`), 'the contract address is shown whole, and links to the token on Etherscan');
const out = [...parts.matchAll(/<a\b[^>]*href="(https?:\/\/[^"]+)"[^>]*>/g)];
ok(out.length >= 2 && out.every((m) => /target="_blank"/.test(m[0]) && /rel="noopener"/.test(m[0])), `the ${out.length} outside links in the page’s own parts open in a new tab without the opener`);
const site = [...new Set([...page.matchAll(/(?:src|href)="(\/spx\/[^"?]+|\/fonts\/[^"?]+)(?:\?[^"]*)?"/g)].map((m) => m[1]))];
ok(site.length >= 4 && site.every((f) => existsSync(join(DAPP, f))), `every file the page names under /spx/ and /fonts/ is there (${site.length})`);
const css = read('spx/spx.css');
const cssFiles = [...css.matchAll(/url\('(\/[^')?]+)'\)/g)].map((m) => m[1]);
ok(cssFiles.length >= 1 && cssFiles.every((f) => existsSync(join(DAPP, f))), `and every file its stylesheet names (${cssFiles.length})`);
ok(new RegExp(`<link rel="stylesheet" href="/spx/spx\\.css\\?cb=[0-9a-f]{8}">`).test(page), 'the stylesheet is linked with its cache token');
const preludes = [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{/g)].map((m) => m[1].trim()).filter((x) => x && !x.startsWith('@') && !/^(?:\d+%|from|to)$/.test(x));
const splitTop = (x) => { const o = []; let d = 0, c = ''; for (const ch of x) { if (ch === '(' || ch === '[') d++; if (ch === ')' || ch === ']') d--; if (ch === ',' && !d) { o.push(c); c = ''; } else c += ch; } return [...o, c]; };
ok(preludes.length > 80 && preludes.every((x) => splitTop(x).every((sel) => sel.trim().startsWith('html[data-page="spx"]'))), `every rule of its stylesheet starts at html[data-page="spx"], so none reaches another page (${preludes.length} rules)`);
ok(!/ on[a-z]+=|javascript:/.test(parts), 'its parts carry no inline handler and no javascript: link');

// ── the page ──
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT || '/Users/z/zFi/node_modules/playwright-core');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.woff2': 'font/woff2', '.webp': 'image/webp', '.wasm': 'application/wasm' };
const server = http.createServer((req, res) => {
  const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  let f = join(DAPP, p);
  if (existsSync(f) && statSync(f).isDirectory()) f = p.endsWith('/') ? join(f, 'index.html') : join(DAPP, 'index.html');
  if (!existsSync(f)) { res.writeHead(404); return res.end('not found'); }
  res.writeHead(200, { 'content-type': TYPES[extname(f)] || 'application/octet-stream' });
  res.end(readFileSync(f));
}).listen(0);
await new Promise((r) => server.on('listening', r));
const BASE = `http://127.0.0.1:${server.address().port}`;
const MAC_CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const b = await chromium.launch(process.env.CHROME || existsSync(MAC_CHROME) ? { executablePath: process.env.CHROME || MAC_CHROME } : {});
// the api answers a page from tacit.finance only, so a page served from here is refused its CORS check: that is this test's origin, not the page
const NOISE = /CORS policy|ERR_FAILED|Failed to load resource/;
async function open(path, width = 1280, init = null) {
  const ctx = await b.newContext({ viewport: { width, height: 900 } }), p = await ctx.newPage(), bad = [];
  p.on('pageerror', (e) => bad.push('script error: ' + e.message));
  p.on('console', (m) => { if (m.type() === 'error' && !NOISE.test(m.text())) bad.push('console: ' + m.text().slice(0, 160)); if (/Content Security Policy/.test(m.text())) bad.push('CSP: ' + m.text().slice(0, 160)); });
  if (init) await init(p);
  await p.goto(BASE + path, { waitUntil: 'load' });
  return { ctx, p, bad };
}
const name = (p) => p.evaluate(() => document.getElementById('aeon-name')?.textContent || '');
{
  // the first paint, before the page's script has run: no V1 tile, and the panel's place is kept
  const { ctx, p } = await open('/spx/', 1280, (q) => q.route('**/front/main.js*', (r) => r.abort()));
  await p.waitForTimeout(800);
  ok(await p.evaluate(() => { const hx = document.querySelector('.hx'); return !(hx && hx.offsetParent) && !!document.getElementById('tide-hold')?.offsetHeight; }), 'the first paint shows no V1 tile, and keeps the panel’s place beside the piece');
  await ctx.close();
}
{
  const { ctx, p, bad } = await open('/spx/');
  await p.waitForSelector('#tide .tide', { timeout: 40000 }).catch(() => {});
  ok(await p.evaluate(() => { const t = document.getElementById('tide'); return !!t?.closest('.hero') && !document.getElementById('tide-hold') && !document.querySelector('.hx')?.offsetParent; }), 'the Tide Pool’s panel takes that place, and the V1 tile never shows');
  ok(await p.evaluate(() => { const a = document.getElementById('aeon-stage'); return a?.tagName === 'A' && a.target === '_blank' && /^https:\/\/opensea\.io\/assets\/ethereum\/0xc374a204334d4edd4c6a62f0867c752d65e9579c\/\d+$/.test(a.href) && a.href.endsWith(`/${(document.getElementById('aeon-name').textContent.match(/\d+/) || [])[0]}`); }), 'the piece links to the one shown, on OpenSea');
  const n0 = await name(p); await p.waitForTimeout(5600); const n1 = await name(p);
  ok(n0 && n1 && n0 !== n1, `the piece turns to the next by itself (${n0} > ${n1})`);
  await p.hover('#aeon-stage'); await p.waitForTimeout(300); const h0 = await name(p); await p.waitForTimeout(9500); const h1 = await name(p);
  ok(h0 === h1 && await p.evaluate(() => document.querySelectorAll('#aeon-stage img').length === 1), `and holds while the pointer is on it (${h0})`);
  ok(await p.evaluate((a) => { const c = document.querySelector('.spx-side .tt-ca'); return !!c && c.textContent.includes(a) && c.querySelector('a')?.href === `https://etherscan.io/token/${a}`; }, SPX), 'SPX’s address sits beside the piece, linked to Etherscan');
  // the shared Tide look, with the piece still crisp
  const look = () => p.evaluate(() => { const g = (s, k, e) => getComputedStyle(document.querySelector(s), e)[k]; return { ground: g('html', 'backgroundColor'), h1: g('#hero-h', 'fontFamily'), px: g('.spx-art-stage > img', 'imageRendering'), br: g('.spx-art', 'backgroundImage', '::after'), r: g('#tide .tide', 'borderRadius') }; });
  const lt = await look(); await p.emulateMedia({ colorScheme: 'dark' }); const dk = await look();
  ok(lt.ground === 'rgb(230, 230, 228)' && dk.ground === 'rgb(19, 20, 23)' && /^"?Instrument Serif/.test(lt.h1) && lt.r === '18px', `it wears the Tide pages’ look, light and dark (${lt.ground}, ${dk.ground})`);
  ok(lt.px === 'pixelated' && !/gradient/.test(lt.br), 'and the piece stays crisp, with nothing drawn round it');
  ok(bad.length === 0, `no script error and no CSP violation${bad.length ? ': ' + bad.join(' | ') : ''}`);
  await ctx.close();
}
for (const w of [820, 390]) {
  const { ctx, p, bad } = await open('/spx/', w);
  await p.waitForSelector('#tide .tide', { timeout: 40000 }).catch(() => {});
  ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `at ${w} nothing scrolls sideways`);
  // a tablet keeps the two columns (the piece beside the panel); a phone has the panel first, the piece under it
  ok(await p.evaluate((w) => { const r = (s) => document.querySelector(s)?.getBoundingClientRect(), t = r('#tide'), a = r('#spx-art'); if (!t || !a) return false; return w >= 720 ? a.right <= t.left + 1 : t.bottom <= a.top + 1; }, w), `at ${w} ${w >= 720 ? 'the piece is beside the panel' : 'the panel comes first, the piece under it'}`);
  ok(bad.length === 0, `at ${w}: no script error and no CSP violation${bad.length ? ': ' + bad.join(' | ') : ''}`);
  await ctx.close();
}
{
  const ctx = await b.newContext({ viewport: { width: 1280, height: 900 } }), p = await ctx.newPage();
  await p.goto(BASE + '/spx', { waitUntil: 'commit' });
  let there = false;
  for (let i = 0; i < 50 && !there; i++) { await p.waitForTimeout(400); there = new URL(p.url()).pathname === '/spx/' && await p.evaluate(() => document.documentElement.dataset.page === 'spx').catch(() => false); }
  await p.waitForTimeout(2500);   // the routing script runs after the redirect: the address must still be /spx/ once it has
  there = there && new URL(p.url()).pathname === '/spx/';
  ok(there, 'the address without its slash (/spx) is taken to /spx/, whichever the host serves it as');
  await ctx.close();
}
await b.close(); server.close();
console.log(`\n${fails ? `${fails} FAILED, ${n} ok` : `${n} spx page checks passed`}`);
process.exit(fails ? 1 : 0);
