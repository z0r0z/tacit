#!/usr/bin/env node
// The TAC Tide Pool page, /tac/tide/ (dapp/tac/tide/index.html, made from the front page by `npm run build`, with its parts in dapp/tac/tide/): what is in the file, then the
// built page in a browser with no Tacit key, its Tide Pool panel reading slot 4 (TAC/ETH liquidity of Tacit's Precision pool) live from Ethereum through the page's own route,
// and a stand-in Ethereum wallet that refuses every send and signature (nothing is ever sent or signed).
//   file: made for /tac/tide/ (data-page, title, address), the front page's own CSP and code, one h1, its parts name TAC and the Precision pool and no other address, the
//   addresses are slot 4's in spx/tide.js, outside links open without the opener, every file it names is there, every CSS rule is scoped to the page, no inline handler, none
//   of the words the copy rules forbid;
//   browser: the panel mounts in the hero and reads slot 4 live (its block line, the Precision pool's yield and the slot's total), the hero figure is the panel's; the zap quotes
//   for 0.01 ETH and 1,000 TAC are shown (read-only) and are at the Precision pool's price, read through the same route; the LP entry is offered; Exit and Send are slot 4's; the
//   V1 tile and the V1 move are not shown; the coin is drawn; the waiting animation steps through the stages; every host reached is one the front page's CSP names; nothing
//   scrolls sideways at 1280, 820 and 390; no script error and no CSP violation; /tac/tide goes to /tac/tide/; /tac/, /spx/, /pepe/ and the front page are still themselves.
//
//   node tests/tac-tide-page.mjs          (PLAYWRIGHT=<playwright-core> CHROME=<chrome binary> SHOTS=<dir> to save screenshots)
import { createRequire } from 'node:module';
import http from 'node:http';
import { readFileSync, existsSync, statSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, extname } from 'node:path';
import { frontPage } from './lib/front-page.mjs';
import { selectorsWith } from '../dapp/spx/tide-lp.js';
import { keccak_256 } from '../dapp/vendor/tacit-deps.min.js';

const DAPP = new URL('../dapp/', import.meta.url).pathname;
const TAC = '0xa1313eb9f3a445606d9583bcac3ebeb56a858279', POOL = '0x0155358241411db868ba714ae7c83a27087e3d6e';
const ZAP4 = '0x00000015260cf6bca2af92b72ea04275a2a1502d';
let n = 0, fails = 0;
const ok = (c, s) => { if (c) { n++; console.log('  ok   ' + s); } else { fails++; console.log('FAIL   ' + s); } };
const read = (p) => readFileSync(join(DAPP, p), 'utf8');

// ── the file ──
const page = frontPage(join(DAPP, 'tac/tide/index.html')), front = frontPage(join(DAPP, 'index.html')), raw = read('tac/tide/index.html');
ok(/<html lang="en" data-page="tac-tide">/.test(page) && /<html lang="en">/.test(front), 'the page is marked data-page="tac-tide" and the front page is not');
ok(/<title>tacit TAC Tide Pool<\/title>/.test(page) && /<link rel="canonical" href="https:\/\/tacit\.finance\/tac\/tide\/">/.test(page) && /<meta property="og:url" content="https:\/\/tacit\.finance\/tac\/tide\/">/.test(page), 'it is called tacit TAC Tide Pool, at /tac/tide/');
ok(/<meta property="og:image" content="https:\/\/tacit\.finance\/tacit-card\.png">/.test(page) && existsSync(join(DAPP, 'tacit-card.png')), 'its share card is Tacit’s own, and the file is there');
const cspOf = (t) => /<meta http-equiv="Content-Security-Policy" content="([^"]*)"/.exec(t)?.[1];
ok(!!cspOf(page) && cspOf(page) === cspOf(front), 'its CSP is the front page’s');
const scriptOf = (t) => /<script type="module">([\s\S]*?)<\/script>/.exec(t)?.[1];
ok(scriptOf(page) === scriptOf(front), 'and its code is the front page’s, byte for byte');
const srcs = (t) => [...t.matchAll(/<script\b[^>]*\bsrc="([^"?]+)/g)].map((m) => m[1]);
ok(JSON.stringify(srcs(raw).filter((s) => !s.startsWith('/tac/tide/') && s !== '/spx/tide-open.js')) === JSON.stringify(srcs(read('index.html'))) && srcs(raw).filter((s) => s === '/spx/tide-open.js').length === 1 && JSON.stringify(srcs(raw).filter((s) => s.startsWith('/tac/tide/'))) === '["/tac/tide/tac-wait.js"]', 'its scripts are the front page’s, the Tide pages’ early question (/spx/tide-open.js), and its one own, the waiting animation');
ok((page.match(/<h1\b/g) || []).length === (front.match(/<h1\b/g) || []).length && /<h1 id="hero-h">TAC, <span class="tt-w2">private and paid<\/span><\/h1>/.test(page), 'its hero h1 is its own, in the place of the front page’s title');
const parts = read('tac/tide/hero.html') + read('tac/tide/below.html');
const addrs = new Set((parts.match(/0x[0-9a-fA-F]{40}/g) || []).map((a) => a.toLowerCase()));
ok([...addrs].sort().join() === [POOL, TAC].sort().join(), 'the page’s own parts name two addresses, TAC and the TAC/ETH Precision pool, and no other');
const tide = read('spx/tide.js');
ok(new RegExp(`4: \\{ key: 'taclp', name: 'TAC/ETH',[^}]*token: '${TAC}', pool: '${POOL}',[^}]*zap: '${ZAP4}'`).test(tide), 'they are slot 4’s token and pool in spx/tide.js, whose zap the panel uses');
ok(page.includes(`<code>${TAC}</code>`) && page.includes(`https://etherscan.io/token/${TAC}`) && page.includes(`<code>${POOL}</code>`) && page.includes(`https://etherscan.io/address/${POOL}`), 'the token and pool addresses are shown whole, and link to Etherscan');
const out = [...parts.matchAll(/<a\b[^>]*href="(https?:\/\/[^"]+)"[^>]*>/g)];
ok(out.length >= 2 && out.every((m) => /target="_blank"/.test(m[0]) && /rel="noopener[^"]*"/.test(m[0])), `the ${out.length} outside links in the page’s own parts open in a new tab without the opener`);
ok(!/<img\b|url\(\s*['"]?https?:/i.test(parts + read('tac/tide/tide.css')) && !/https?:\/\//.test(read('tac/tide/tac-wait.js')), 'its art is drawn in the page: no image file named in its parts, no outside URL in its CSS or its animation');
const site = [...new Set([...page.matchAll(/(?:src|href)="(\/tac\/tide\/[^"?]+|\/fonts\/[^"?]+)(?:\?[^"]*)?"/g)].map((m) => m[1]))];
ok(site.length >= 2 && site.every((f) => existsSync(join(DAPP, f))), `every file the page names under /tac/tide/ and /fonts/ is there (${site.join(', ')})`);
ok(/<link rel="stylesheet" href="\/tac\/tide\/tide\.css\?cb=[0-9a-f]{8}">/.test(page) && /<script src="\/tac\/tide\/tac-wait\.js\?cb=[0-9a-f]{8}" defer><\/script>/.test(page), 'the stylesheet and the animation are linked with their cache tokens');
const css = read('tac/tide/tide.css');
const preludes = [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{/g)].map((m) => m[1].trim()).filter((x) => x && !x.startsWith('@') && !/^(?:[\d.]+%\s*,?\s*)+$|^(?:from|to)$/.test(x));
const splitTop = (x) => { const o = []; let d = 0, c = ''; for (const ch of x) { if (ch === '(' || ch === '[') d++; if (ch === ')' || ch === ']') d--; if (ch === ',' && !d) { o.push(c); c = ''; } else c += ch; } return [...o, c]; };
const loose = preludes.filter((x) => !splitTop(x).every((sel) => sel.trim().startsWith('html[data-page="tac-tide"]')));
ok(preludes.length > 80 && !loose.length, `every rule of its stylesheet starts at html[data-page="tac-tide"], so none reaches another page (${preludes.length} rules)${loose.length ? ': ' + loose.slice(0, 3).join(' | ') : ''}`);
ok(!/ on[a-z]+=|javascript:/.test(parts), 'its parts carry no inline handler and no javascript: link');
const block = read('front/main.js').match(/if \(document\.documentElement\.dataset\.page === 'tac-tide'\)[\s\S]*?\n\}\)\.catch/)?.[0];
const words = parts + read('tac/tide/tac-wait.js') + (block || 'MISSING');
ok(!!block && !/proven private|formally verified|machine-checked|trustless|zero-knowledge/i.test(words), 'none of the words the copy rules forbid, in its parts, its animation or its code');
ok(/quantum-resistant/i.test(parts) && /every private spend and exit/i.test(parts), 'the pitch is there: quantum-resistant, and paid on every spend and exit');
ok(!/migrat|Move from V1|V1 pool/i.test(parts + (block || '')) && /slot: 4, aprId: 'tac-tide-apr'/.test(block || ''), 'no migration and no V1 tile of its own; the panel is slot 4’s, writing the hero’s figure');

// ── the page ──
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT || '/Users/z/zFi/node_modules/playwright-core');
const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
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
const b = await chromium.launch({ ...(existsSync(CHROME) ? { executablePath: CHROME } : {}), headless: true });
const SHOTS = process.env.SHOTS || '';
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
async function small(buf, w, name) {
  if (!SHOTS) return;
  const pg = await b.newPage();
  const png = await pg.evaluate(async ([src, w]) => { const i = new Image(); i.src = src; await i.decode(); const c = document.createElement('canvas'), k = Math.min(1, w / i.width); c.width = Math.round(i.width * k); c.height = Math.round(i.height * k); const x = c.getContext('2d'); x.imageSmoothingQuality = 'high'; x.drawImage(i, 0, 0, c.width, c.height); return c.toDataURL('image/png'); }, ['data:image/png;base64,' + buf.toString('base64'), w]);
  writeFileSync(join(SHOTS, name), Buffer.from(png.split(',')[1], 'base64'));
  await pg.close();
}
// the api answers a page from tacit.finance only, so a page served from here is refused its CORS check: that is this test's origin, not the page
const NOISE = /CORS policy|ERR_FAILED|Failed to load resource/;
const hosts = { tac: new Set(), other: new Set() };
const WALLET = () => {
  window.__asked = [];
  const refuse = new Set(['eth_sendTransaction', 'eth_sendRawTransaction', 'eth_sign', 'personal_sign', 'eth_signTypedData', 'eth_signTypedData_v3', 'eth_signTypedData_v4', 'wallet_sendCalls']);
  window.ethereum = { isMetaMask: false, on() {}, removeListener() {}, request: async ({ method }) => { window.__asked.push(method); if (refuse.has(method)) throw Object.assign(new Error('User rejected the request.'), { code: 4001 }); if (method === 'eth_chainId') return '0x1'; if (method === 'eth_accounts') return []; throw Object.assign(new Error('unsupported'), { code: 4200 }); } };
};
async function open(path, width = 1280, which = 'tac') {
  const ctx = await b.newContext({ viewport: { width, height: 900 } }), p = await ctx.newPage(), bad = [];
  await ctx.addInitScript(WALLET);
  p.on('pageerror', (e) => bad.push('script error: ' + e.message));
  p.on('console', (m) => { if (m.type() === 'error' && !NOISE.test(m.text())) bad.push('console: ' + m.text().slice(0, 160)); if (/Content Security Policy/.test(m.text())) bad.push('CSP: ' + m.text().slice(0, 160)); });
  p.on('request', (r) => { const u = new URL(r.url()); if (u.hostname !== '127.0.0.1') hosts[which].add(u.hostname); });
  await p.goto(BASE + path, { waitUntil: 'load' });
  return { ctx, p, bad };
}
const panel = (p) => p.evaluate(() => (document.querySelector('#tide')?.innerText || '').replace(/\s+/g, ' '));
const waitFor = async (p, re, ms = 40000) => { const t0 = Date.now(); let t = ''; while (Date.now() - t0 < ms) { t = await panel(p); if (re.test(t)) return t; await p.waitForTimeout(400); } return t; };
const num = (s) => Number(String(s).replace(/,/g, ''));

{
  const { ctx, p, bad } = await open('/tac/tide/');
  let t = await waitFor(p, /IN THE POOL[\s\S]*SIGN IN TO ENTER/i);
  ok(await p.evaluate(() => { const s = document.querySelector('#tide'); return !!s && !!s.closest('.hero') && !document.getElementById('tac-tide-hold') && getComputedStyle(s).gridArea.startsWith('tile'); }), 'the Tide Pool panel takes the placeholder’s place in the hero, in the grid’s tile column');
  ok(/The quantum-resistant privacy pool for TAC\./i.test(t) && !/Private TAC\/ETH liquidity that pays you/i.test(t), 'it is the TAC panel: its heading, and no lead repeating the masthead');
  t = await waitFor(p, /\d+(?:\.\d+)?% APR[\s\S]*IN THE POOL\s*(?:≈|Nothing yet)/i, 45000);
  const apr = /([\d.]+)% APR/.exec(t)?.[1], hero = await p.evaluate(() => document.getElementById('tac-tide-apr')?.textContent.trim());
  ok(!!apr && /IN THE POOL\s*(?:≈|Nothing yet)/i.test(t) && /Precision pool's swap fees over the last (\d+ days|day|\d+ hours)/i.test(t), `it reads the pool live: what it holds, and ${apr}% APR from the Precision pool’s swap fees (${/over the last ([^.,]*)/.exec(t)?.[1]})`);
  ok(!!hero && hero === apr, `the hero’s yield figure is the panel’s (${hero})`);
  t = await waitFor(p, /IN THE POOL (Nothing yet|(?:≈|under) [\d,.]+ TAC(?=, its ETH side counted too))/i, 30000);
  const total = /IN THE POOL (Nothing yet|(?:≈|under) [\d,.]+ TAC(?=, its ETH side counted too))/i.exec(t)?.[1];
  ok(!!total, `and the pool’s total for slot 4, as TAC with its ETH side counted (${total ?? /IN THE POOL (.{0,40})/i.exec(t)?.[1]})`);
  // the hero is written after the panel may already show the total (the token rate is one more read), so wait for it
  let held = '—';
  for (let i = 0; i < 75 && held === '—'; i++) { held = await p.evaluate(() => document.getElementById('tac-tide-held')?.textContent.trim()); if (held === '—') await p.waitForTimeout(400); }
  ok(!!total && (/^nothing/i.test(total) ? held === '0' : total.endsWith(` ${held?.slice(1)} TAC`)), `and the hero’s pooled figure says the same (${held})`);
  // the Precision pool's price, read here through the page's own route: its reserves and band, so the price the curve gives (TAC an ETH, at the virtual reserves)
  const SEL = selectorsWith(keccak_256), views = ['reserve0', 'reserve1', 'totalSupply', 'sqrtPLow', 'sqrtPHigh'].map((k) => '0x' + SEL[k]);
  const px = await p.evaluate(async ([pool, views]) => {
    const m = await import('/spx/tide.js'), c = m.chainOf(), w = async (s) => BigInt('0x' + (await c.read(pool, s)).slice(2, 66));
    return (await Promise.all(views.map((s) => w(s).catch(() => null)))).map(String);
  }, [POOL, views]).catch(() => null);
  let tacPerEth = 0;
  if (px && !px.includes('null')) {
    const [r0, r1, S, lo, hi] = px.map(BigInt), x = r0 + S * 10n ** 18n / hi, y = r1 + S * lo / 10n ** 18n;
    tacPerEth = Number(y * 1000000n / x) / 1e6;
  }
  ok(tacPerEth > 100 && tacPerEth < 100000, `the TAC/ETH Precision pool answers through the page’s route (${Math.round(tacPerEth).toLocaleString('en-US')} TAC per ETH${px ? '' : ': no answer'})`);
  ok(!/\bSPX\b|\bPEPE\b/.test(t), 'no SPX or PEPE on the panel');
  // the zap quotes, read-only: 0.01 ETH, then 1,000 TAC. The panel says what is got as TAC alone: the ETH side of a share counted as if swapped back
  const figure = /YOU GET, AT LEAST ≈ ([\d,]+(?:\.\d+)?) TAC in the pool/i;
  // the figure is what lands at least: the leader's fee, said under it, is added back to compare with the Precision pool's price, and the headroom a deposit
  // leaves for spends landing first (it comes back as change; most on an empty pool) is allowed for
  const room = await p.evaluate(async () => (await import('/spx/tide.js')).depositRoom(4, { pool: 0n }) / 10000);
  const worth = (t) => { const m = figure.exec(t), f = /After the leader’s fee, (?:≈|under) ([\d,]+(?:\.\d+)?) TAC/i.exec(t), n = (s) => Number(s.replace(/,/g, '')); return m ? { all: n(m[1]) + (f ? n(f[1]) : 0), text: m[0].slice(18) } : null; };
  await p.check('#tide input[name="tl-pay"][value="eth"]');
  await p.fill('#tide input[aria-label="Amount to pay"]', '0.01');
  t = await waitFor(p, figure, 30000);
  const q1 = worth(t), in1 = q1 && tacPerEth ? q1.all / tacPerEth : 0;
  ok(!!q1 && in1 > 0.0095 * (1 - room) && in1 <= 0.0101, `the zap quotes 0.01 ETH at the Precision pool’s price: ${q1?.text}, worth ${in1.toFixed(5)} ETH with the fee`);
  ok(/Price limit 0\.1%/.test(t) && !/This pool is thin/.test(t), 'with its 0.1% price limit, and no thin-pool warning for 0.01 ETH');
  await p.fill('#tide input[aria-label="Amount to pay"]', '');   // the last quote goes, so the next figure read is the new one
  await p.check('#tide input[name="tl-pay"][value="token"]');
  await p.fill('#tide input[aria-label="Amount to pay"]', '1000');
  t = await waitFor(p, figure, 30000);
  const q2 = worth(t);
  ok(!!q2 && q2.all > 950 * (1 - room) && q2.all <= 1010, `and 1,000 TAC comes to about that in TAC: ${q2?.text}, ${q2?.all.toFixed(1)} with the fee`);
  await p.fill('#tide input[aria-label="Amount to pay"]', String(Math.ceil(tacPerEth * 1.5)));
  t = await waitFor(p, /This pool is thin/i, 15000);
  ok(/Try less than 1 ETH's worth of TAC at a time\./.test(t), `about 1.5 ETH’s worth of TAC (${Math.ceil(tacPerEth * 1.5)} TAC) is warned of, as the thin pool it is`);
  await p.fill('#tide input[aria-label="Amount to pay"]', '');
  ok(/SIGN IN TO ENTER/i.test(t), 'with no key the button is the sign-in, so nothing can be sent');
  ok(/I already have TAC\/ETH LP/i.test(await panel(p)), 'entering with the TAC/ETH LP already held is offered (the LP deposit zap answered as slot 4’s)');
  if (SHOTS) await small(await p.screenshot(), 960, 'desktop-1280.png');
  await p.click('#tide .tl-tabs button:nth-child(2)');
  t = await waitFor(p, /as TAC\/ETH LP/i, 8000);
  ok(/as TAC\/ETH LP/i.test(t) && /SIGN IN TO EXIT/i.test(t), 'EXIT offers ETH, TAC or the TAC/ETH LP, behind a sign-in');
  await p.click('#tide .tl-tabs button:nth-child(3)');
  t = await panel(p);
  ok(/SEND/i.test(t) && !/\bSPX\b|\bPEPE\b/.test(t), 'SEND is this slot’s');
  ok(await p.evaluate(() => { const h = document.getElementById('hx'); return !h || !h.offsetParent; }) && !/Move in one click|from the V1 pool/i.test(await p.evaluate(() => document.body.innerText)), 'the V1 tile and the V1 move are not shown');
  ok(await p.evaluate(() => !/proven private|formally verified|machine-checked|trustless|zero-knowledge/i.test(document.querySelector('.hero').innerText + (document.getElementById('tt-below')?.innerText || ''))), 'the words the copy rules forbid are nowhere on the page’s own parts');
  const fonts = await p.evaluate(async () => { await document.fonts.ready; const first = (el) => getComputedStyle(el).fontFamily.split(',')[0].replace(/["']/g, '').trim(); return { loaded: [...document.fonts].filter((f) => f.status === 'loaded').map((f) => f.family.replace(/"/g, '')), h1: first(document.querySelector('.hero h1')), body: first(document.querySelector('.tt-pts span')), serif: getComputedStyle(document.documentElement).getPropertyValue('--serif').split(',')[0].replace(/["']/g, '').trim() }; });
  ok(fonts.h1 === fonts.serif && fonts.loaded.includes(fonts.h1) && fonts.loaded.includes(fonts.body), `the headline is in the front page’s serif and the words in its grotesk, both loaded (${fonts.h1}, ${fonts.body})`);
  const coin = await p.evaluate(() => { const c = document.querySelector('.tt-art canvas[data-coin="tac"]'); return c && { w: c.width, h: c.height, css: Math.round(c.getBoundingClientRect().width) }; });
  ok(!!coin && coin.w > 0 && coin.h > 0 && coin.css >= 120, `the TAC coin is drawn in glyphs by the front page’s coins (${coin && `${coin.css}px, ${coin.w}x${coin.h}`})`);
  // the waiting animation: the panel's box, stepped through as the wallet and the pool's node would
  await p.click('#tide .tl-tabs button:nth-child(1)');
  const lw = await p.evaluate(() => ({ v: window.lunaWait?.version, st: window.lunaWait?.stages }));
  ok(lw.v === '1.0-tac' && JSON.stringify(lw.st) === JSON.stringify(['fee', 'sending', 'approve', 'sign', 'proof', 'wallet', 'sent', 'accepted', 'waiting', 'proving', 'landing', 'done']), 'the page’s own waiting animation is there, with every stage the panel hands it');
  await p.evaluate(() => window.lunaWait.show('proving', { since: Date.now() - 150e3 }));
  await p.waitForTimeout(1200);
  const w1 = await p.evaluate(() => { const r = document.querySelector('#tide [data-luna-wait] .ttw'); return r && { shown: !r.hidden && !!r.offsetParent, status: r.querySelector('.ttw-status').textContent, cur: [...r.querySelectorAll('.ttw-steps li')].findIndex((li) => li.getAttribute('aria-current') === 'step'), el: r.querySelector('.ttw-el').textContent, scene: r.querySelector('.ttw-stage').dataset.scene, coin: r.querySelector('.ttw-coin').style.left, mark: !!r.querySelector('.ttw-coin use[href="#tk-tac"]') }; });
  ok(!!w1 && w1.shown && /STEP 3 OF 5/.test(w1.status) && /proving the block/.test(w1.status) && /Usually 5 to 20 minutes\./.test(w1.status) && w1.cur === 2 && /^2:\d\d so far$/.test(w1.el) && w1.scene === 'prove' && w1.coin === '50%' && w1.mark, `while a block proves the TAC coin sits on PROOF, step 3 of 5, with the time so far (${w1 && w1.status} · ${w1 && w1.el})`);
  if (SHOTS) { const el = await p.$('#tide [data-luna-wait] .ttw'); await el.evaluate((e) => e.scrollIntoView({ block: 'center' })); await p.waitForTimeout(400); await small(await el.screenshot(), 460, 'waiting-proving.png'); }
  await p.evaluate(() => window.lunaWait.show('done'));
  await p.waitForTimeout(900);
  const w2 = await p.evaluate(() => { const r = document.querySelector('#tide [data-luna-wait] .ttw'); return { status: r.querySelector('.ttw-status').textContent, el: r.querySelector('.ttw-el').textContent, scene: r.querySelector('.ttw-stage').dataset.scene }; });
  ok(/STEP 5 OF 5/.test(w2.status) && /Landed on Ethereum\./.test(w2.status) && /^took 2:\d\d$/.test(w2.el) && w2.scene === 'done', `once it lands it says so, with the time it took (${w2.el})`);
  if (SHOTS) { const el = await p.$('#tide [data-luna-wait] .ttw'); await small(await el.screenshot(), 460, 'waiting-done.png'); }
  await p.evaluate(() => { window.lunaWait.stop(); window.lunaWait.show('waiting', { since: Date.now() - 50 * 60e3 }); });
  await p.waitForTimeout(1300);
  const w3 = await p.evaluate(() => document.querySelector('#tide [data-luna-wait] .ttw .ttw-status').textContent);
  ok(/STEP 2 OF 5/.test(w3) && /Longer than usual\. Your funds stay yours the whole time\./.test(w3), 'a wait past 45 minutes says it is longer than usual, and that the funds stay the reader’s');
  await p.evaluate(() => window.lunaWait.stop());
  ok(await p.evaluate(() => document.querySelector('#tide [data-luna-wait] .ttw').hidden), 'and it goes away when stopped');
  const asked = await p.evaluate(() => window.__asked);
  ok(!asked.some((m) => /send|sign/i.test(m)), `the stand-in wallet was never asked to send or sign (${asked.join(', ') || 'nothing asked'})`);
  ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'at 1280 nothing scrolls sideways');
  ok(bad.length === 0, `no script error and no CSP violation${bad.length ? ': ' + bad.join(' | ') : ''}`);
  await ctx.close();
}
for (const w of [820, 390]) {
  const { ctx, p, bad } = await open('/tac/tide/', w);
  await waitFor(p, /IN THE POOL[\s\S]*SIGN IN TO ENTER/i);
  await p.waitForTimeout(1500);
  ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `at ${w} nothing scrolls sideways`);
  ok(await p.evaluate((w) => { const r = (s) => document.querySelector(s)?.getBoundingClientRect(), t = r('#tide'), m = r('.tt-mast'), a = r('.tt-art'); if (!t || !m || !a) return false; const fits = t.left >= 0 && t.right <= innerWidth + 1; return w >= 760 ? fits && t.left >= m.right - 1 && t.top < innerHeight / 2 : fits && t.top >= m.bottom - 1 && a.top >= t.bottom - 1; }, w), `at ${w} ${w >= 760 ? 'the panel is beside the masthead, in the first screen' : 'the panel follows the masthead, the coin after it'}, and fits the screen`);
  if (SHOTS && w === 390) { await small(await p.screenshot(), 390, 'phone-390.png'); await small(await p.screenshot({ fullPage: true }), 390, 'phone-390-full.png'); }
  if (SHOTS && w === 820) await small(await p.screenshot(), 820, 'tablet-820.png');
  ok(bad.length === 0, `at ${w}: no script error and no CSP violation${bad.length ? ': ' + bad.join(' | ') : ''}`);
  await ctx.close();
}
{
  const ctx = await b.newContext({ viewport: { width: 1280, height: 900 } }), p = await ctx.newPage();
  await p.goto(BASE + '/tac/tide', { waitUntil: 'commit' });
  let there = false;
  for (let i = 0; i < 50 && !there; i++) { await p.waitForTimeout(400); there = new URL(p.url()).pathname === '/tac/tide/' && await p.evaluate(() => document.documentElement.dataset.page === 'tac-tide').catch(() => false); }
  await p.waitForTimeout(2500);
  there = there && new URL(p.url()).pathname === '/tac/tide/';
  ok(there, 'the address without its slash (/tac/tide) is taken to /tac/tide/, and stays there');
  await ctx.close();
}
// /pepe/ wears this page's look (its own sheet, the same parts by name), so what tells it apart is its mark and its slot
for (const [path, mark, re, what] of [['/tac/', 'tac', null, 'TAC’s own page'], ['/spx/', 'spx', /IN THE POOL/i, 'the SPX page'], ['/pepe/', 'pepe', /privacy pool for PEPE\.[\s\S]*IN THE POOL/i, 'the PEPE page']]) {
  const { ctx, p, bad } = await open(path, 1280, 'other');
  if (re) await waitFor(p, re); else await p.waitForTimeout(5000);
  const t = await panel(p);
  ok(await p.evaluate((mark) => document.documentElement.dataset.page === mark && !document.querySelector(mark === 'pepe' || mark === 'spx' ? '#tac-tide-apr, #ttw-css, canvas[data-coin="tac"].tt-c' : '.tt-top, #tt-below, #ttw-css') && new URL(location.href).pathname !== '/tac/tide/', mark) && (!re || !/TAC\/ETH/.test(t)), `${path} is still ${what}, with none of this page’s parts${re ? ' and its own slot in its panel' : ''}`);
  ok(bad.length === 0, `no script error and no CSP violation on ${path}${bad.length ? ': ' + bad.join(' | ') : ''}`);
  await ctx.close();
}
{
  const { ctx, p, bad } = await open('/', 1280, 'other');
  await p.waitForSelector('#hx .go', { timeout: 40000 }).catch(() => {});
  await p.waitForTimeout(4000);
  ok(await p.evaluate(() => !document.querySelector('.tt-top, #tt-below, #tide') && !document.documentElement.dataset.page), 'the front page is still the front page: none of this page’s parts and no Tide panel');
  ok(bad.length === 0, `no script error and no CSP violation on the front page${bad.length ? ': ' + bad.join(' | ') : ''}`);
  await ctx.close();
}
const allowed = (cspOf(front).match(/connect-src ([^;]*)/)?.[1] || '').split(/\s+/).filter((x) => /^(https|wss):\/\//.test(x)).map((x) => new URL(x.replace('*.', 'wild.')).hostname);
const allows = (h) => allowed.some((a) => a === h || (a.startsWith('wild.') && h.endsWith(a.slice(4))));
const extra = [...hosts.tac].filter((h) => !allows(h));
ok(hosts.tac.size > 0 && extra.length === 0, `the TAC Tide Pool page reaches only hosts the front page’s CSP names (${[...hosts.tac].sort().join(', ')})${extra.length ? ': not named ' + extra.join(', ') : ''}`);
await b.close(); server.close();
console.log(`\n${fails ? `${fails} FAILED, ${n} ok` : `${n} TAC Tide Pool page checks passed`}`);
process.exit(fails ? 1 : 0);
