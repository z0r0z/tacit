#!/usr/bin/env node
// The PEPE page, /pepe/ (dapp/pepe/index.html, made from the front page by `npm run build`, with its parts in dapp/pepe/): what is in the file, then the built page in a
// browser with no Tacit key, its Tide Pool panel reading slot 2 (PEPE/WETH) live from Ethereum through the page's own route, and a stand-in Ethereum wallet that refuses
// every send and signature (nothing is ever sent or signed).
//   file: made for /pepe/ (data-page, title, address, share card), the front page's own CSP and code, one h1, its parts name PEPE and the pair and no other address, the
//   addresses are the slot's in spx/tide.js and the token the swap card lists as PEPE, outside links open without the opener, every file it names is there, every CSS
//   rule is scoped to the page, no inline handler, none of the words the copy rules forbid;
//   browser: the panel mounts in the hero and reads slot 2 live (its block line, yield and pool total), the hero figure is the panel's; the zap
//   quotes for 0.01 ETH and 1,000,000 PEPE are shown (read-only) and are at the PEPE/WETH pair's price, read through the same route; Exit and Send are slot 2's; the V1 tile and the V1 move are not
//   shown; the waiting animation steps through the stages; every host reached is one the front page's CSP names; nothing scrolls sideways at 1280, 820
//   and 390; no script error and no CSP violation; /pepe goes to /pepe/; the front page and /spx/ are still themselves.
//
//   node tests/pepe-page.mjs          (PLAYWRIGHT=<playwright-core> CHROME=<chrome binary> SHOTS=<dir> to save screenshots)
import { createRequire } from 'node:module';
import http from 'node:http';
import { readFileSync, existsSync, statSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, extname } from 'node:path';
import { frontPage } from './lib/front-page.mjs';

const DAPP = new URL('../dapp/', import.meta.url).pathname;
const PEPE = '0x6982508145454ce325ddbe47a25d4ec3d2311933', PAIR = '0xa43fe16908251ee70ef74718545e4fe6c5ccec9f';
const ZAP2 = '0x00000021bd2c6a18c53d3eeeaded21cecf08cbc1';
let n = 0, fails = 0;
const ok = (c, s) => { if (c) { n++; console.log('  ok   ' + s); } else { fails++; console.log('FAIL   ' + s); } };
const read = (p) => readFileSync(join(DAPP, p), 'utf8');

// ── the file ──
const page = frontPage(join(DAPP, 'pepe/index.html')), front = frontPage(join(DAPP, 'index.html')), raw = read('pepe/index.html');
ok(/<html lang="en" data-page="pepe">/.test(page) && /<html lang="en">/.test(front), 'the page is marked data-page="pepe" and the front page is not');
ok(/<title>tacit PEPE<\/title>/.test(page) && /<link rel="canonical" href="https:\/\/tacit\.finance\/pepe\/">/.test(page), 'it is called tacit PEPE, at /pepe/');
ok(/<meta property="og:image" content="https:\/\/tacit\.finance\/pepe\/card\.jpg">/.test(page) && existsSync(join(DAPP, 'pepe/card.jpg')) && statSync(join(DAPP, 'pepe/card.jpg')).size < 200e3, 'its share card is its own, the file is there, and small');
const cspOf = (t) => /<meta http-equiv="Content-Security-Policy" content="([^"]*)"/.exec(t)?.[1];
ok(!!cspOf(page) && cspOf(page) === cspOf(front), 'its CSP is the front page’s');
const scriptOf = (t) => /<script type="module">([\s\S]*?)<\/script>/.exec(t)?.[1];
ok(!!scriptOf(page) && scriptOf(page) === scriptOf(front), 'and its code (/front/main.js) is the front page’s, byte for byte');
const srcs = (t) => [...t.matchAll(/<script\b[^>]*\bsrc="([^"?]+)/g)].map((m) => m[1]);
ok(JSON.stringify(srcs(raw).filter((s) => !s.startsWith('/pepe/') && s !== '/spx/tide-open.js')) === JSON.stringify(srcs(read('index.html'))) && srcs(raw).filter((s) => s === '/spx/tide-open.js').length === 1 && JSON.stringify(srcs(raw).filter((s) => s.startsWith('/pepe/'))) === '["/pepe/frog-wait.js"]', 'its scripts are the front page’s, the Tide pages’ early question (/spx/tide-open.js), and its one own, the waiting animation');
ok((page.match(/<h1\b/g) || []).length === (front.match(/<h1\b/g) || []).length && /<h1 id="hero-h">PEPE, <span class="tt-w2">private and paid<\/span><\/h1>/.test(page), 'its hero h1 is its own, in the place of the front page’s title');
const parts = read('pepe/hero.html') + read('pepe/below.html');
const addrs = new Set((parts.match(/0x[0-9a-fA-F]{40}/g) || []).map((a) => a.toLowerCase()));
ok([...addrs].sort().join() === [PAIR, PEPE].sort().join(), 'the page’s own parts name two addresses, $PEPE and the PEPE/WETH pair, and no other');
const tide = read('spx/tide.js');
ok(new RegExp(`2: \\{ key: 'pepelp', name: 'PEPE/ETH',[^}]*token: '${PEPE}', pair: '${PAIR}',[^}]*zap: '${ZAP2}', wrapper: '${PAIR}'`).test(tide), 'they are slot 2’s token and pair in spx/tide.js, whose zap the panel uses');
ok(new RegExp(`\\{"a":"${PEPE}","s":"PEPE","n":"Pepe","d":18`).test(read('swap/uni-tokens.js')), 'and the token the swap card lists as PEPE (18 decimals)');
ok(page.includes(`<code>${PEPE}</code>`) && page.includes(`https://etherscan.io/token/${PEPE}`), 'the contract address is shown whole, and links to the token on Etherscan');
const out = [...parts.matchAll(/<a\b[^>]*href="(https?:\/\/[^"]+)"[^>]*>/g)];
ok(out.length >= 4 && out.every((m) => /target="_blank"/.test(m[0]) && /rel="noopener[^"]*"/.test(m[0])), `the ${out.length} outside links in the page’s own parts open in a new tab without the opener`);
// its art is PEPE's own logo, drawn in the page: the page sprite's #tk-pepe, as the tag's small mark and struck in glyphs as the coin; no image file is named
ok(!/<img\b|url\(/i.test(parts + read('pepe/pepe.css')) && /<symbol id="tk-pepe"/.test(page) && /<use href="#tk-pepe"\/>/.test(parts) && /<canvas class="tt-c" data-coin="pepe" data-logo data-grid="1"><\/canvas>/.test(parts) && /<use href="#tk-pepe"\/>/.test(read('pepe/frog-wait.js')), 'its art is PEPE’s logo from the page’s own sprite: the tag’s mark, the glyph coin and the waiting animation’s coin, with no image file named');
ok(!/url\(\s*['"]?https?:|src="https?:/i.test(parts + read('pepe/pepe.css')) && !/https?:\/\//.test(read('pepe/frog-wait.js')), 'no outside URL for an image in its parts or its CSS, and none at all in its animation');
const site = [...new Set([...page.matchAll(/(?:src|href)="(\/pepe\/[^"?]+|\/fonts\/[^"?]+)(?:\?[^"]*)?"/g)].map((m) => m[1]))];
ok(site.length >= 2 && site.every((f) => existsSync(join(DAPP, f))), `every file the page names under /pepe/ and /fonts/ is there (${site.join(', ')})`);
const css = read('pepe/pepe.css');
ok(!/url\(|@font-face|@import/.test(css), 'and its stylesheet names no file: no image, no font of its own');
ok(/<link rel="stylesheet" href="\/pepe\/pepe\.css\?cb=[0-9a-f]{8}">/.test(page) && /<script src="\/pepe\/frog-wait\.js\?cb=[0-9a-f]{8}" defer><\/script>/.test(page), 'the stylesheet and the animation are linked with their cache tokens');
const preludes = [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{/g)].map((m) => m[1].trim()).filter((x) => x && !x.startsWith('@') && !/^(?:[\d.]+%\s*,?\s*)+$|^(?:from|to)$/.test(x));
const splitTop = (x) => { const o = []; let d = 0, c = ''; for (const ch of x) { if (ch === '(' || ch === '[') d++; if (ch === ')' || ch === ']') d--; if (ch === ',' && !d) { o.push(c); c = ''; } else c += ch; } return [...o, c]; };
const loose = preludes.filter((x) => !splitTop(x).every((sel) => sel.trim().startsWith('html[data-page="pepe"]')));
ok(preludes.length > 80 && !loose.length, `every rule of its stylesheet starts at html[data-page="pepe"], so none reaches another page (${preludes.length} rules)${loose.length ? ': ' + loose.slice(0, 3).join(' | ') : ''}`);
ok(!/ on[a-z]+=|javascript:/.test(parts), 'its parts carry no inline handler and no javascript: link');
const words = parts + read('pepe/frog-wait.js') + (front.match(/if \(document\.documentElement\.dataset\.page === 'pepe'\)[\s\S]*?\n\}\)\.catch/)?.[0] || 'MISSING');
ok(!words.includes('MISSING') && !/proven private|formally verified|machine-checked|trustless|zero-knowledge/i.test(words), 'none of the words the copy rules forbid, in its parts, its animation or its code');
ok(/not made or endorsed by the PEPE project/.test(parts), 'it says it is not made or endorsed by the PEPE project');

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
// a screenshot made small: drawn again at `w` CSS pixels wide in a blank page
async function small(buf, w, name) {
  if (!SHOTS) return;
  const pg = await b.newPage();
  const png = await pg.evaluate(async ([src, w]) => { const i = new Image(); i.src = src; await i.decode(); const c = document.createElement('canvas'), k = Math.min(1, w / i.width); c.width = Math.round(i.width * k); c.height = Math.round(i.height * k); const x = c.getContext('2d'); x.imageSmoothingQuality = 'high'; x.drawImage(i, 0, 0, c.width, c.height); return c.toDataURL('image/png'); }, ['data:image/png;base64,' + buf.toString('base64'), w]);
  writeFileSync(join(SHOTS, name), Buffer.from(png.split(',')[1], 'base64'));
  await pg.close();
}
// the api answers a page from tacit.finance only, so a page served from here is refused its CORS check: that is this test's origin, not the page
const NOISE = /CORS policy|ERR_FAILED|Failed to load resource/;
const hosts = { pepe: new Set(), other: new Set() };
// a stand-in Ethereum wallet: it names an account and refuses every send and signature, noting each ask
const WALLET = () => {
  window.__asked = [];
  const refuse = new Set(['eth_sendTransaction', 'eth_sendRawTransaction', 'eth_sign', 'personal_sign', 'eth_signTypedData', 'eth_signTypedData_v3', 'eth_signTypedData_v4', 'wallet_sendCalls']);
  window.ethereum = { isMetaMask: false, on() {}, removeListener() {}, request: async ({ method }) => { window.__asked.push(method); if (refuse.has(method)) throw Object.assign(new Error('User rejected the request.'), { code: 4001 }); if (method === 'eth_chainId') return '0x1'; if (method === 'eth_accounts') return []; throw Object.assign(new Error('unsupported'), { code: 4200 }); } };
};
async function open(path, width = 1280, which = 'pepe') {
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

{
  const { ctx, p, bad } = await open('/pepe/');
  let t = await waitFor(p, /IN THE POOL[\s\S]*SIGN IN TO ENTER/i);
  ok(await p.evaluate(() => { const s = document.querySelector('#tide'); return !!s && !!s.closest('.hero') && !document.getElementById('pepe-hold') && getComputedStyle(s).gridArea.startsWith('tile'); }), 'the Tide Pool panel takes the placeholder’s place in the hero, in the grid’s tile column');
  ok(/The quantum-resistant privacy pool for PEPE\./.test(t) && !/Private PEPE\/ETH liquidity that pays you/i.test(t), 'it is the PEPE panel: its heading, in the page’s own case, and no lead repeating the masthead');
  t = await waitFor(p, /\d+(?:\.\d+)?% APR[\s\S]*IN THE POOL\s*(?:≈|Nothing yet)/i, 30000);
  const apr = /([\d.]+)% APR/.exec(t)?.[1], hero = await p.evaluate(() => document.getElementById('pepe-apr')?.textContent.trim());
  ok(!!apr && /IN THE POOL\s*(?:≈|Nothing yet)/i.test(t), `it reads the pool live: what it holds, and ${apr}% APR from the pair’s last 7 days of swap fees`);
  ok(!!hero && hero === apr, `the hero’s yield figure is the panel’s (${hero})`);
  t = await waitFor(p, /IN THE POOL (Nothing yet|(?:≈|under) [\d,.]+ PEPE(?=, its ETH side counted too))/i, 30000);
  const total = /IN THE POOL (Nothing yet|(?:≈|under) [\d,.]+ PEPE(?=, its ETH side counted too))/i.exec(t)?.[1];
  ok(!!total, `and the pool’s total for slot 2, as PEPE with its ETH side counted (${total ?? /IN THE POOL (.{0,40})/i.exec(t)?.[1]})`);
  // the hero is written after the panel may already show the total (the token rate is one more read), so wait for it
  let held = '—';
  for (let i = 0; i < 75 && held === '—'; i++) { held = await p.evaluate(() => document.getElementById('pepe-held')?.textContent.trim()); if (held === '—') await p.waitForTimeout(400); }
  ok(!!total && (/^nothing/i.test(total) ? held === '0' : total.endsWith(` ${held?.slice(1)} PEPE`)), `and the hero’s pooled figure says the same (${held})`);
  // the pair's price, read here through the page's own route (the reads are sealed on the wire, so they are checked by what they return): the quotes below must be at it
  const px = await p.evaluate(async (pair) => { const m = await import('/spx/tide.js'); const r = await m.chainOf().read(pair, '0x0902f1ac'); return [BigInt('0x' + r.slice(2, 66)).toString(), BigInt('0x' + r.slice(66, 130)).toString()]; }, PAIR).catch(() => null);
  const pepePerEth = px ? Number(BigInt(px[0]) * 1000000n / BigInt(px[1])) / 1e6 : 0;
  ok(pepePerEth > 1e6, `the PEPE/WETH pair answers through the page’s route (${Math.round(pepePerEth).toLocaleString('en-US')} PEPE per ETH)`);
  ok(!t.includes('SPX'), 'no SPX on the panel');
  // the zap quotes, read-only: 0.01 ETH, then 1,000,000 PEPE. The panel says what is got as PEPE alone: the ETH side of a share counted as if swapped back
  const figure = /YOU GET, AT LEAST ≈ ([\d,]+(?:\.\d+)?) PEPE in the pool/i;
  // the figure is what lands at least: the leader's fee, said under it, is added back to compare with the PEPE/WETH pair's price, and the headroom a deposit
  // leaves for spends landing first (it comes back as change; most on an empty pool) is allowed for
  const room = await p.evaluate(async () => (await import('/spx/tide.js')).depositRoom(2, { pool: 0n }) / 10000);
  const worth = (t) => { const m = figure.exec(t), f = /After the leader’s fee, (?:≈|under) ([\d,]+(?:\.\d+)?) PEPE/i.exec(t), n = (s) => Number(s.replace(/,/g, '')); return m ? { all: n(m[1]) + (f ? n(f[1]) : 0), text: m[0].slice(18) } : null; };
  await p.check('#tide input[name="tl-pay"][value="eth"]');
  await p.fill('#tide input[aria-label="Amount to pay"]', '0.01');
  t = await waitFor(p, figure, 30000);
  const q1 = worth(t), in1 = q1 && pepePerEth ? q1.all / pepePerEth : 0;
  ok(!!q1 && in1 > 0.0095 * (1 - room) && in1 <= 0.01, `the zap quotes 0.01 ETH at the PEPE/WETH pair’s price: ${q1?.text}, worth ${in1.toFixed(5)} ETH with the fee`);
  await p.fill('#tide input[aria-label="Amount to pay"]', '');   // the last quote goes, so the next figure read is the new one
  await p.check('#tide input[name="tl-pay"][value="token"]');
  await p.fill('#tide input[aria-label="Amount to pay"]', '1000000');
  t = await waitFor(p, figure, 30000);
  const q2 = worth(t);
  ok(!!q2 && q2.all > 950000 * (1 - room) && q2.all <= 1000000, `and 1,000,000 PEPE comes to about that in PEPE: ${q2?.text}, ${Math.round(q2?.all ?? 0).toLocaleString('en-US')} with the fee`);
  ok(/SIGN IN TO ENTER/i.test(t), 'with no key the button is the sign-in, so nothing can be sent');
  if (SHOTS) await small(await p.screenshot(), 960, 'desktop-1280.png');
  await p.click('#tide .tl-tabs button:nth-child(2)');
  t = await waitFor(p, /as PEPE\/ETH LP/i, 8000);
  ok(/as PEPE\/ETH LP/i.test(t) && /SIGN IN TO EXIT/i.test(t), 'EXIT offers ETH, PEPE or the PEPE/ETH LP, behind a sign-in');
  await p.click('#tide .tl-tabs button:nth-child(3)');
  t = await panel(p);
  ok(/SEND/i.test(t) && !t.includes('SPX'), 'SEND is this slot’s');
  ok(await p.evaluate(() => { const h = document.getElementById('hx'); return !h || !h.offsetParent; }) && !/Move in one click|from the V1 pool/i.test(await p.evaluate(() => document.body.innerText)), 'the V1 tile and the V1 move are not shown');
  ok(await p.evaluate(() => !/proven private|formally verified|machine-checked|trustless/i.test(document.querySelector('.hero').innerText + (document.getElementById('tt-below')?.innerText || ''))), 'the words the copy rules forbid are nowhere on the page’s own parts');
  const fonts = await p.evaluate(async () => { await document.fonts.ready; const first = (el) => getComputedStyle(el).fontFamily.split(',')[0].replace(/["']/g, '').trim(); return { loaded: [...document.fonts].filter((f) => f.status === 'loaded').map((f) => f.family.replace(/"/g, '')), h1: first(document.querySelector('.hero h1')), body: first(document.querySelector('.tt-pts span')), serif: getComputedStyle(document.documentElement).getPropertyValue('--serif').split(',')[0].replace(/["']/g, '').trim() }; });
  ok(fonts.h1 === fonts.serif && fonts.loaded.includes(fonts.h1) && fonts.loaded.includes(fonts.body) && !fonts.loaded.includes('Pepe Chunk'), `the headline is in the front page’s serif and the words in its grotesk, both loaded, and no type of its own (${fonts.h1}, ${fonts.body})`);
  const coin = await p.evaluate(() => { const c = document.querySelector('.tt-art canvas[data-coin="pepe"][data-logo]'); return c && { w: c.width, h: c.height, css: Math.round(c.getBoundingClientRect().width) }; });
  ok(!!coin && coin.w > 0 && coin.h > 0 && coin.css >= 120, `the PEPE coin is its logo drawn in glyphs by the front page’s coins (${coin && `${coin.css}px, ${coin.w}x${coin.h}`})`);
  // the waiting animation: the panel's box, stepped through as the wallet and the pool's node would
  await p.click('#tide .tl-tabs button:nth-child(1)');
  const lw = await p.evaluate(() => ({ v: window.lunaWait?.version, st: window.lunaWait?.stages }));
  ok(lw.v === '2.0-pepe' && JSON.stringify(lw.st) === JSON.stringify(['fee', 'sending', 'approve', 'sign', 'proof', 'wallet', 'sent', 'accepted', 'waiting', 'proving', 'landing', 'done']), 'the page’s own waiting animation is there, with every stage the panel hands it');
  await p.evaluate(() => window.lunaWait.show('proving', { since: Date.now() - 150e3 }));
  await p.waitForTimeout(1200);
  const w1 = await p.evaluate(() => { const r = document.querySelector('#tide [data-luna-wait] .ttw'); return r && { shown: !r.hidden && !!r.offsetParent, status: r.querySelector('.ttw-status').textContent, cur: [...r.querySelectorAll('.ttw-steps li')].findIndex((li) => li.getAttribute('aria-current') === 'step'), el: r.querySelector('.ttw-el').textContent, scene: r.querySelector('.ttw-stage').dataset.scene, coin: r.querySelector('.ttw-coin').style.left, mark: !!r.querySelector('.ttw-coin use[href="#tk-pepe"]') }; });
  ok(!!w1 && w1.shown && /STEP 3 OF 5/.test(w1.status) && /proving the block/.test(w1.status) && /Usually 5 to 20 minutes\./.test(w1.status) && w1.cur === 2 && /^2:\d\d so far$/.test(w1.el) && w1.scene === 'prove' && w1.coin === '50%' && w1.mark, `while a block proves the PEPE coin sits on PROOF, step 3 of 5, with the time so far (${w1 && w1.status} · ${w1 && w1.el})`);
  if (SHOTS) { const el = await p.$('#tide [data-luna-wait] .ttw'); await el.evaluate((e) => e.scrollIntoView({ block: 'center' })); await p.waitForTimeout(400); await small(await el.screenshot(), 440, 'waiting-proving.png'); }
  await p.evaluate(() => window.lunaWait.show('done'));
  await p.waitForTimeout(900);
  const w2 = await p.evaluate(() => { const r = document.querySelector('#tide [data-luna-wait] .ttw'); return { status: r.querySelector('.ttw-status').textContent, el: r.querySelector('.ttw-el').textContent, scene: r.querySelector('.ttw-stage').dataset.scene }; });
  ok(/STEP 5 OF 5/.test(w2.status) && /Landed on Ethereum\./.test(w2.status) && /^took 2:\d\d$/.test(w2.el) && w2.scene === 'done', `once it lands it says so, with the time it took (${w2.el})`);
  if (SHOTS) { const el = await p.$('#tide [data-luna-wait] .ttw'); await small(await el.screenshot(), 440, 'waiting-done.png'); }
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
  const { ctx, p, bad } = await open('/pepe/', w);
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
  await p.goto(BASE + '/pepe', { waitUntil: 'commit' });
  let there = false;
  for (let i = 0; i < 50 && !there; i++) { await p.waitForTimeout(400); there = new URL(p.url()).pathname === '/pepe/' && await p.evaluate(() => document.documentElement.dataset.page === 'pepe').catch(() => false); }
  await p.waitForTimeout(2500);
  there = there && new URL(p.url()).pathname === '/pepe/';
  ok(there, 'the address without its slash (/pepe) is taken to /pepe/, and stays there');
  await ctx.close();
}
{
  const { ctx, p, bad } = await open('/spx/', 1280, 'other');
  const t = await waitFor(p, /IN THE POOL/i);
  ok(/SPX/.test(t) && !/PEPE/.test(t), '/spx/ keeps its own panel: SPX/ETH, no PEPE');
  ok(await p.evaluate(() => !document.querySelector('#pepe-apr, .tt-art canvas[data-coin="pepe"]') && document.documentElement.dataset.page === 'spx'), 'and has none of this page’s parts');
  ok(bad.length === 0, `no script error and no CSP violation on /spx/${bad.length ? ': ' + bad.join(' | ') : ''}`);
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
// every host the page reached is one the front page's own CSP names (the page carries that CSP unchanged), and none is the PEPE project's or any other outside site of its own
const allowed = (cspOf(front).match(/connect-src ([^;]*)/)?.[1] || '').split(/\s+/).filter((x) => /^(https|wss):\/\//.test(x)).map((x) => new URL(x.replace('*.', 'wild.')).hostname);
const allows = (h) => allowed.some((a) => a === h || (a.startsWith('wild.') && h.endsWith(a.slice(4))));
const extra = [...hosts.pepe].filter((h) => !allows(h));
ok(hosts.pepe.size > 0 && extra.length === 0 && ![...hosts.pepe].some((h) => /pepe/i.test(h)), `the PEPE page reaches only hosts the front page’s CSP names (${[...hosts.pepe].sort().join(', ')})${extra.length ? ': not named ' + extra.join(', ') : ''}`);
await b.close(); server.close();
console.log(`\n${fails ? `${fails} FAILED, ${n} ok` : `${n} pepe page checks passed`}`);
process.exit(fails ? 1 : 0);
