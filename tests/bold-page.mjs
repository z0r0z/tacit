#!/usr/bin/env node
// The BOLD page, /bold/ (dapp/bold/index.html, made from the front page by `npm run build`, with its parts in dapp/bold/): what is in the file, then the built page in
// Chrome, its panel reading the Tide Pool over the page's private route (no stub: the live chain and the live node).
//   file: made for /bold/ (data-page, title, address), the front page's own CSP and script, one h1, the page's own parts name only BOLD and the Tide Pool (the ones tide.js
//   names for slot 3), link out only to Etherscan and without the opener, load nothing from another site, say nothing this project does not say, carry no inline handler; the
//   panel's code fetches nothing itself; every stylesheet rule starts at html[data-page="bold"]; the router and the redirects know /bold/; the front page has none of it.
//   browser, no wallet: at 1280, 820 and 390 the page stays at /bold/, reads the pool (block height, BOLD in the pool), nothing scrolls sideways, no script error and no CSP
//   violation, the front page's own parts are hidden, the tabs switch.
//   browser, a stand-in sign-in (a wallet object that proves and sends nothing, an Ethereum wallet that refuses every transaction): the private balance shows; Send and Exit
//   ask first (the page's own sheet, answered no here) and nothing is sent; an exit to the BOLD token is refused before the wallet is asked; Enter reads the account's BOLD
//   and refuses an account with none before anything is asked; a deposit no block took in offers to go back, and asks first; the Tide Pool address shows.
//   Screenshots go to $SHOTS (default /Users/z/fv-work/previews/bold-page).
//
//   PLAYWRIGHT=/Users/z/zFi/node_modules/playwright-core node tests/bold-page.mjs
import { createRequire } from 'node:module';
import http from 'node:http';
import { readFileSync, existsSync, statSync, mkdirSync } from 'node:fs';
import { join, extname } from 'node:path';
import { frontPage } from './lib/front-page.mjs';
import { answerAsks } from './helpers/ask-sheet.mjs';

const DAPP = new URL('../dapp/', import.meta.url).pathname;
const SHOTS = process.env.SHOTS || '/Users/z/fv-work/previews/bold-page';
const BOLD = '0x6440f144b7e50d6a8439336510312d2f54beb01d', CHAIN = '0x0000000042f1e6b752c846853c337fa0d767004d';
let n = 0, fails = 0;
const ok = (c, s) => { if (c) { n++; console.log('  ok   ' + s); } else { fails++; console.log('FAIL   ' + s); } };
const read = (p) => readFileSync(join(DAPP, p), 'utf8');

// ── the file ──
const page = frontPage(join(DAPP, 'bold/index.html')), front = frontPage(join(DAPP, 'index.html'));
ok(/<html lang="en" data-page="bold">/.test(page) && /<html lang="en">/.test(front), 'the page is marked data-page="bold" and the front page is not');
ok(/<title>tacit BOLD<\/title>/.test(page) && /<link rel="canonical" href="https:\/\/tacit\.finance\/bold\/">/.test(page) && /<meta property="og:url" content="https:\/\/tacit\.finance\/bold\/">/.test(page), 'it is called tacit BOLD, at /bold/');
const cspOf = (t) => /<meta http-equiv="Content-Security-Policy" content="([^"]*)"/.exec(t)?.[1];
ok(!!cspOf(page) && cspOf(page) === cspOf(front), 'its CSP is the front page’s');
const scriptOf = (t) => /<script type="module">([\s\S]*?)<\/script>/.exec(t)?.[1];
ok(!!scriptOf(page) && scriptOf(page) === scriptOf(front), 'and its code (/front/main.js) is the front page’s, byte for byte');
ok((page.match(/<h1\b/g) || []).length === (front.match(/<h1\b/g) || []).length && page.includes('<h1 id="hero-h">BOLD, held <em>privately</em>.</h1>') && !page.includes('Private DeFi<span class="sr">'), 'its h1 is the page’s own, in the place of the front page’s title');
const parts = read('bold/hero.html') + read('bold/below.html'), js = read('bold/bold.js'), css = read('bold/bold.css'), tide = read('spx/tide.js');
const addrs = new Set((parts.match(/0x[0-9a-fA-F]{40}/g) || []).map((a) => a.toLowerCase()));
ok([...addrs].sort().join() === [BOLD, CHAIN].sort().join(), 'the page’s own parts name two addresses, BOLD and the Tide Pool, and no other');
ok(new RegExp(`chain: '${CHAIN}'`, 'i').test(tide) && new RegExp(`3: \\{[^}]*token: '${BOLD}'`, 'i').test(tide), 'and they are the ones tide.js names: the chain, and slot 3’s token');
const out = [...parts.matchAll(/<a\b[^>]*href="(https?:\/\/[^"]+)"[^>]*>/g)];
ok(out.length === 2 && out.every((m) => /^https:\/\/etherscan\.io\//.test(m[1]) && /target="_blank"/.test(m[0]) && /rel="noopener"/.test(m[0])), `its ${out.length} outside links go to Etherscan, in a new tab, without the opener`);
ok(!/(?:src|srcset|href)="https?:\/\/(?!etherscan\.io\/)/.test(parts) && !/url\(\s*['"]?https?:/.test(css) && !/liquity\.org/i.test(parts + css + js), 'nothing is loaded from another site, and nothing of Liquity’s is linked or drawn in');
ok(/not made, run or endorsed by Liquity/.test(parts), 'it says it is not Liquity’s');
const words = parts + js;
ok(!/proven private|formally verified|machine-checked|trustless|zero-knowledge/i.test(words), 'none of the words this project does not say');
ok(!/\bfetch\(|https?:\/\/|XMLHttpRequest|WebSocket/.test(js.replace(/^\s*\/\/.*$/gm, '')), 'the panel’s code fetches nothing itself: every read goes through tide.js (the private route)');
ok(!/ on[a-z]+=|javascript:/.test(parts), 'its parts carry no inline handler and no javascript: link');
const site = [...new Set([...page.matchAll(/(?:src|href)="(\/bold\/[^"?]+|\/fonts\/[^"?]+)(?:\?[^"]*)?"/g)].map((m) => m[1]))];
ok(site.length >= 2 && site.every((f) => existsSync(join(DAPP, f))), `every file the page names under /bold/ and /fonts/ is there (${site.length})`);
ok(/<link rel="stylesheet" href="\/bold\/bold\.css\?cb=[0-9a-f]{8}">/.test(page), 'the stylesheet is linked with its cache token');
const preludes = [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{/g)].map((m) => m[1].trim()).filter((x) => x && !x.startsWith('@') && !/^(?:\d+%|from|to)$/.test(x));
const splitTop = (x) => { const o = []; let d = 0, c = ''; for (const ch of x) { if (ch === '(' || ch === '[') d++; if (ch === ')' || ch === ']') d--; if (ch === ',' && !d) { o.push(c); c = ''; } else c += ch; } return [...o, c]; };
ok(preludes.length > 60 && preludes.every((x) => splitTop(x).every((sel) => sel.trim().startsWith('html[data-page="bold"]'))), `every rule of its stylesheet starts at html[data-page="bold"], so none reaches another page (${preludes.length} rules)`);
const route = read('front-route.js');
ok(/'bold'/.test(route) && /seg === 'bold'\) return;/.test(route) && /^\/bold\s+\/bold\/\s+301$/m.test(read('_redirects')), 'the router keeps /bold/ (no move to the front page), and /bold goes to /bold/');
const frontHtml = front.replace(/<script type="module">[\s\S]*?<\/script>/, '');
ok(!frontHtml.includes('bold-tide') && !/class="bd-/.test(frontHtml) && !frontHtml.includes('/bold/bold.css'), 'the front page has none of this page’s parts');
const boldUrl = /import\('(\/bold\/bold\.js\?cb=[0-9a-f]{8})'\)/.exec(read('front/main.js'))?.[1];
ok(!!boldUrl && /dataset\.page === 'bold'\) import\('\/bold\/bold\.js/.test(read('front/main.js')), 'the front page’s code loads the panel on this page alone');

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
const b = await chromium.launch({ executablePath: process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true });
mkdirSync(SHOTS, { recursive: true });
// the api answers a page from tacit.finance only, so the front page's own reads from here are refused their CORS check: that is this test's origin, not the page
const NOISE = /CORS policy|ERR_FAILED|Failed to load resource/;
async function open(width, init = null) {
  const ctx = await b.newContext({ viewport: { width, height: width < 600 ? 844 : 900 }, deviceScaleFactor: 1 }), p = await ctx.newPage(), bad = [];
  if (init) await ctx.addInitScript(init);
  p.on('pageerror', (e) => bad.push('script error: ' + e.message));
  p.on('console', (m) => { if (m.type() === 'error' && !NOISE.test(m.text())) bad.push('console: ' + m.text().slice(0, 160)); if (/Content Security Policy/.test(m.text())) bad.push('CSP: ' + m.text().slice(0, 160)); });
  await p.goto(BASE + '/bold/', { waitUntil: 'load' });
  return { ctx, p, bad };
}
const live = (p) => p.waitForFunction(() => /^Block \d+ landed/.test(document.querySelector('#bold-tide .bd-state')?.textContent || '') && /BOLD$/.test(document.querySelector('#bold-tide .bd-stats strong')?.textContent || ''), null, { timeout: 30000 }).then(() => true, () => false);

try {
  for (const width of [1280, 820, 390]) {
    const { ctx, p, bad } = await open(width);
    const got = await live(p);
    const s = await p.evaluate(() => ({
      path: location.pathname, title: document.title, sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth,
      state: document.querySelector('#bold-tide .bd-state')?.textContent, pool: document.querySelector('#bold-tide .bd-stats strong')?.textContent,
      shown: [...document.querySelectorAll('.hero > :not(.bd-top), main > #how, main > #tac, main > .pi')].filter((e) => getComputedStyle(e).display !== 'none').length,
      ground: getComputedStyle(document.documentElement).backgroundColor, h1: [...document.querySelectorAll('h1')].filter((e) => e.offsetParent).length,
    }));
    ok(got, `${width}: the panel reads the pool over the private route (${s.state}; in the pool: ${s.pool})`);
    ok(s.path === '/bold/' && s.title === 'tacit BOLD', `${width}: it stays at /bold/, called “${s.title}”`);
    ok(s.sw <= s.cw, `${width}: nothing scrolls sideways (${s.sw} ≤ ${s.cw})`);
    ok(s.shown === 0 && s.h1 === 1, `${width}: the front page’s own tile, story and lists are hidden, one h1 shown`);
    ok(s.ground === 'rgb(230, 230, 228)', `${width}: it sits on the site’s own ground (${s.ground}), as the other Tide Pool pages do`);
    if (width === 1280) {
      for (const [tab, field] of [['send', 'Tide Pool address to send to'], ['exit', 'Ethereum address to pay out to'], ['enter', 'BOLD to deposit']]) {
        await p.click(`#bd-tab-${tab}`);
        const t = await p.evaluate((f) => ({ sel: document.querySelector('#bold-tide [role="tab"][aria-selected="true"]')?.id, vis: !!document.querySelector(`input[aria-label="${f}"]`)?.offsetParent, btn: [...document.querySelectorAll('#bold-tide .bd-go')].find((x) => x.offsetParent)?.textContent }), field);
        ok(t.sel === `bd-tab-${tab}` && t.vis && /^Sign in to /.test(t.btn), `the ${tab} tab opens its own pane (${t.btn})`);
      }
    }
    await p.screenshot({ path: join(SHOTS, `bold-${width}.png`) });
    if (width !== 820) await p.screenshot({ path: join(SHOTS, `bold-${width}-full.png`), fullPage: true });
    ok(bad.length === 0, `${width}: no script error and no CSP violation${bad.length ? ': ' + bad.slice(0, 3).join(' | ') : ''}`);
    await ctx.close();
  }

  // ── a stand-in sign-in: nothing here can prove, sign or send ──
  const ME = '0x5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a';
  const init = () => {
    const calls = (window.__boldCalls = []);
    const now = Math.floor(Date.now() / 1000);
    const standIn = {
      balances: async () => ({ 1: '0', 2: '0', 3: '1234500000000', 4: '0' }),
      sendable: async () => ({ send: 1234000000000n }),
      pending: async () => [{ kind: 'deposit', asset: 3, id: 'dd'.repeat(32), reclaim: { amount: '2500000000', refund: '0x5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a' }, reclaimAt: now - 60, onChain: true }],
      // the reader's receiving addresses: the first is an account that holds BOLD on mainnet (read live), the rest were never used
      boxAt: async (i, asset) => { calls.push(['boxAt', String(i), String(asset)]); const k = i - 0x54500000 - 0x30000; return k === 0 ? '0xefc6516323fbd28e80b85a497b65a86243a54b3e' : '0x' + (0xb0c5d1e2f3a4n * 2n ** 100n + BigInt(k)).toString(16).padStart(40, '0'); },
      completeBox: async (i, asset, units, o) => { calls.push(['completeBox', String(i - 0x54500000 - 0x30000), String(asset), String(units), o.tipTo, String(o.tip)]); throw new Error('the stand-in wallet completes nothing'); },
      register: async () => ({ short: 'tacit2:' + 'ab'.repeat(40) }),
      deposit: async (...a) => { calls.push(['deposit', ...a.slice(0, 2).map(String)]); throw new Error('the stand-in wallet deposits nothing'); },
      send: async (asset, units, to, o) => { calls.push(['send', String(asset), String(units), to]); if (!(await o.confirm({ amount: String(units), fee: '19252420', recipient: to, exitProceeds: String(BigInt(units) * 999n / 1000n) }))) throw new Error('Cancelled. Nothing was sent.'); throw new Error('the stand-in wallet sends nothing'); },
      reclaim: async (id) => { calls.push(['reclaim', id]); throw new Error('the stand-in wallet sends nothing'); },
    };
    window.__tacitTide = { walletFactory: { forRoot: () => standIn } };
  };
  const { ctx, p, bad } = await open(1280, init);
  await live(p);
  const dialogs = [];
  p.on('dialog', (d) => { dialogs.push(d.message()); d.dismiss().catch(() => {}); });
  await answerAsks(p, { accept: false, onText: (t) => dialogs.push(t) });   // the page asks in its own sheet (ask.js): answered no, its words kept like a dialog's
  await p.evaluate(({ ME }) => {
    const calls = window.__boldCalls;
    const provider = { request: async ({ method }) => { calls.push(['provider', method]); if (method === 'eth_chainId') return '0x1'; throw Object.assign(new Error('User rejected the request.'), { code: 4001 }); } };
    const m = document.getElementById('bold-tide').__bold;
    m.host = { pub: () => 'ab'.repeat(33), root: () => new Uint8Array(32).fill(7), canResign: () => false, resign: async () => {}, signIn: () => calls.push(['signIn']), address: () => ME, provider: () => provider };
    m.look();
  }, { ME });
  const mine = await p.waitForFunction(() => /Yours, privately\s*12,345(\.00)? BOLD/.test(document.querySelector('#bold-tide .bd-mine')?.innerText || ''), null, { timeout: 20000 }).then(() => true, () => false);
  ok(mine, 'signed in, the private balance shows: 12,345 BOLD');
  const back = await p.waitForFunction(() => /was not taken in by a block/.test(document.querySelector('#bold-tide .bd-refunds')?.textContent || ''), null, { timeout: 20000 }).then(() => true, () => false);
  ok(back, 'a deposit no block took in, past the chain’s wait, offers to go back to the wallet');
  const say = () => p.evaluate(() => document.querySelector('#bold-tide .bd-say')?.textContent || '');
  const idle = () => p.waitForFunction(() => !/Working/.test([...document.querySelectorAll('#bold-tide .bd-go')].map((x) => x.textContent).join()), null, { timeout: 30000 });
  const calls = () => p.evaluate(() => window.__boldCalls.map((x) => x.join(':')));
  // SEND
  await p.click('#bd-tab-send');
  await p.fill('input[aria-label="Tide Pool address to send to"]', 'tacit2:' + 'cd'.repeat(40));
  await p.fill('input[aria-label="BOLD to send"]', '1.5');
  await p.click('#bold-tide .bd-pane:not([hidden]) .bd-go'); await idle();
  ok(dialogs.length === 1 && /^Send 1\.5 BOLD inside the Tide Pool to tacit2:/.test(dialogs[0]) && /Continue\?$/.test(dialogs[0]), `Send asks first: “${(dialogs[0] || '').split('\n')[0]}”`);
  ok((await say()) === 'Cancelled. Nothing was sent.' && (await calls()).includes(`send:3:150000000:tacit2:${'cd'.repeat(40)}`), 'dismissed, nothing is sent; the wallet was asked for slot 3, 1.5 BOLD, to that address');
  // EXIT: to the BOLD token, refused before the wallet is asked; then to the connected account, asked first
  await p.click('#bd-tab-exit');
  await p.fill('input[aria-label="BOLD to take out"]', '2');
  await p.fill('input[aria-label="Ethereum address to pay out to"]', BOLD);
  const before = (await calls()).length;
  await p.click('#bold-tide .bd-pane:not([hidden]) .bd-go'); await idle();
  ok(/BOLD paid there is lost\. Nothing was sent\./.test(await say()) && (await calls()).length === before && dialogs.length === 1, 'an exit to the BOLD token is refused before anything is asked');
  await p.fill('input[aria-label="Ethereum address to pay out to"]', '');
  await p.click('#bold-tide .bd-pane:not([hidden]) .bd-go'); await idle();
  ok(dialogs.length === 2 && /^Exit 2 BOLD to 0x5a5a/.test(dialogs[1]) && /Paid to that address: 1\.998 BOLD/.test(dialogs[1]), `Exit asks first, to the connected account: “${(dialogs[1] || '').split('\n')[0]}”`);
  ok((await say()) === 'Cancelled. Nothing was sent.' && (await calls()).includes(`send:3:200000000:${ME}`), 'dismissed, nothing is sent');
  // ENTER: the account's BOLD is read (live, over the private route); this stand-in account has none, so the panel holds the button and says why (enter() refuses it too:
  // tests/bold-tide.test.mjs)
  await p.click('#bd-tab-enter');
  await p.fill('input[aria-label="BOLD to deposit"]', '1');
  const e1 = await p.evaluate(() => { const pane = document.querySelector('#bold-tide .bd-pane:not([hidden])'); return { hint: pane.querySelector('.bd-hint')?.textContent, warn: pane.querySelector('.bd-warn')?.textContent, off: pane.querySelector('.bd-go')?.disabled }; });
  const c1 = await calls();
  ok(e1.hint === 'In your wallet: 0 BOLD' && e1.warn === 'That is more BOLD than your wallet holds.' && e1.off === true && !c1.some((x) => x.startsWith('deposit')) && dialogs.length === 2, `Enter reads the account’s BOLD and holds the button for more than it has (${e1.hint}; ${e1.warn})`);
  // a deposit going back: asked first, and nothing is sent when dismissed
  await p.click('#bold-tide .bd-refunds .bd-link'); await idle();
  ok(dialogs.length === 3 && /sends this deposit back to your account/.test(dialogs[2]) && !(await calls()).some((x) => x.startsWith('reclaim')), 'sending a waiting deposit back asks first, and dismissed nothing is sent');
  // RECEIVE: what an address holds is read live; one press sweeps that address, slot 3, for the relay
  await p.evaluate(() => { const ok2 = (b) => ({ ok: true, status: 200, json: async () => b }); window.__tacitTide.nodeFetch = async () => ok2({}); window.__tacitTide.relayFetch = async (u) => { window.__boldCalls.push(['relay', new URL(u).pathname]); return ok2({ ready: true, relay: '0x0d48f69393164031edf0d4f4bfcc812405cc2d64', tip: '270000000000000000' }); }; });
  await p.click('#bd-tab-receive');
  await p.waitForFunction(() => document.querySelector('#bold-tide .bd-inbox') && /Arrived/.test(document.querySelector('#bold-tide .bd-pane:not([hidden])').textContent), null, { timeout: 30000 }).catch(() => {});
  const rc = await p.evaluate(() => { const q = document.querySelector('#bold-tide .bd-pane:not([hidden])'); return { t: q.textContent, a: q.querySelector('.bd-inbox')?.textContent }; });
  ok(/Arrived[\d,.]+ BOLD/.test(rc.t) && rc.a === '0x' + (0xb0c5d1e2f3a4n * 2n ** 100n + 1n).toString(16).padStart(40, '0') && /only BOLD, on Ethereum/.test(rc.t), 'Receive shows what arrived, and the next unused address to be paid at');
  await p.click('#bold-tide .bd-pane:not([hidden]) .bd-go'); await idle();
  const cb = (await calls()).filter((x) => x.startsWith('completeBox'));
  ok(cb.length === 1 && /^completeBox:0:3:\d+:0x0d48f69393164031edf0d4f4bfcc812405cc2d64:270000000000000000$/.test(cb[0]) && (await calls()).includes('relay:/tide-move/quote-3'), 'one press sweeps that address into slot 3, tipping the relay what it quoted in BOLD');
  // the Tide Pool address
  await p.click('#bd-tab-send');
  await p.click('#bold-tide .bd-pane:not([hidden]) .bd-link'); await idle();
  ok(await p.evaluate(() => /^tacit2:(ab){40}$/.test(document.querySelector('#bold-tide .bd-addr')?.textContent || '')), 'the Tide Pool address shows, to share');
  ok(!(await calls()).includes('provider:eth_sendTransaction'), 'the Ethereum wallet was never asked to send anything');
  await p.click('#bd-tab-enter');
  await p.evaluate(() => window.scrollTo(0, 0));
  await p.waitForTimeout(400);   // the tabs' colour eases over 0.15 s
  ok(await p.evaluate(() => document.querySelector('#bold-tide [role="tab"][aria-selected="true"]')?.id === 'bd-tab-enter' && !document.querySelector('#bold-tide [aria-labelledby="bd-tab-enter"]').hidden), 'back on Enter, its tab and pane are the ones shown');
  await p.screenshot({ path: join(SHOTS, 'bold-1280-signed-in.png') });
  ok(bad.length === 0, `signed in: no script error and no CSP violation${bad.length ? ': ' + bad.slice(0, 3).join(' | ') : ''}`);
  await ctx.close();
  // phone, signed in, the panel alone
  {
    const { ctx: c2, p: p2 } = await open(390, init);
    await live(p2);
    await p2.evaluate(({ ME }) => { const m = document.getElementById('bold-tide').__bold; m.host = { pub: () => 'ab'.repeat(33), root: () => new Uint8Array(32).fill(7), canResign: () => false, resign: async () => {}, signIn: () => {}, address: () => ME, provider: () => ({ request: async () => { throw new Error('no'); } }) }; m.look(); }, { ME });
    await p2.waitForFunction(() => /12,345/.test(document.querySelector('#bold-tide .bd-mine')?.innerText || ''), null, { timeout: 20000 }).catch(() => {});
    const s2 = await p2.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth }));
    ok(s2.sw <= s2.cw, `390 signed in: nothing scrolls sideways (${s2.sw} ≤ ${s2.cw})`);
    await p2.locator('#bold-tide').screenshot({ path: join(SHOTS, 'bold-390-signed-in-panel.png') });
    await c2.close();
  }
} finally {
  await b.close(); server.close();
}
console.log(`\n${n} ok, ${fails} failed`);
process.exit(fails ? 1 : 0);
