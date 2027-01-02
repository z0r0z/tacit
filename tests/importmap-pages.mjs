#!/usr/bin/env node
// The pages that carry an import map (build/build.mjs: `<!-- importmap:begin -->` in the head). Statically, each map's tokens are the first eight hex
// digits of their files' sha-256, every preload link names the URL the map sends its module to, and the map's hash is pinned in the page's CSP. In a
// real browser, the page loads with its modules under those URLs, no module is fetched under two URLs, the CSP refuses nothing, and the second visit
// (with the service worker, dapp/sw.js) asks the server for none of them.
//
//   PLAYWRIGHT=<a playwright-core> node tests/importmap-pages.mjs              every page, 4 at a time (LANES=n for another number)
//   PLAYWRIGHT=<a playwright-core> node tests/importmap-pages.mjs prove help   those pages only
import { createRequire } from 'node:module';
import http from 'node:http';
import { createHash } from 'node:crypto';
import { readFileSync, existsSync, statSync, readdirSync } from 'node:fs';
import { join, extname } from 'node:path';

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT || '/Users/z/zFi/node_modules/playwright-core');
const DAPP = new URL('../dapp/', import.meta.url).pathname;
// every page that carries the block (the shielded-TAC page did until its pool moved to the front page, which is CSP-pinned and takes none)
const PAGES = ['index.html', ...readdirSync(DAPP, { withFileTypes: true }).filter((d) => d.isDirectory()).flatMap((d) => [`${d.name}/index.html`, ...readdirSync(join(DAPP, d.name), { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => `${d.name}/${e.name}/index.html`)])]
  .filter((rel) => existsSync(join(DAPP, rel)) && readFileSync(join(DAPP, rel), 'utf8').includes('<!-- importmap:begin -->'))
  .filter((rel) => process.argv.length < 3 || process.argv.slice(2).includes(rel.replace(/\/?index\.html$/, '')));
if (!PAGES.length) { console.log('no page carries an import map'); process.exit(0); }
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.wasm': 'application/wasm' };
// A host of its own for each page, so what it was asked for is that page's. What a worker asks for is told apart (Chrome says so in sec-fetch-dest): a worker has no import map.
const host = () => new Promise((up) => {
  const h = { hits: new Map(), last: 0, copied: [] };
  h.server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x'), k = u.pathname + u.search;
    h.last = Date.now();
    // How dapp/sw.js copies. It passes a worker's start on in the same words, so only a file the page has had counts.
    if (req.headers['sec-fetch-mode'] === 'same-origin' && req.headers['sec-fetch-dest'] === 'empty' && h.hits.has(k)) h.copied.push(k);
    if (req.headers['sec-fetch-dest'] !== 'worker') h.hits.set(k, (h.hits.get(k) || 0) + 1);
    let f = join(DAPP, decodeURIComponent(u.pathname));
    if (existsSync(f) && statSync(f).isDirectory()) f = join(f, 'index.html');
    if (!existsSync(f)) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, { 'content-type': TYPES[extname(f)] || 'application/octet-stream', 'cache-control': 'public, max-age=0' });
    res.end(readFileSync(f));
  }).listen(0, '127.0.0.1', () => up(h));
});

let n = 0, fails = 0;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// until the host has had nothing to do for `ms` (the page's late loads are behind timers of up to 1.5 s), 40 s at most (a busy machine)
const quiet = async (h, ms = 1900) => { const t0 = Date.now(); h.last = t0; while (Date.now() - h.last < ms && Date.now() - t0 < 40000) await sleep(100); };
const sha8 = (path) => createHash('sha256').update(readFileSync(join(DAPP, path))).digest('hex').slice(0, 8);

const versioned = (k) => /\.(js|css)\?cb=[0-9a-f]{8}$/.test(k);
// Every other host is unreachable. (Answering for them with ctx.route would do, but it also turns off the browser's own cache, which a second visit leans on.)
const browser = await chromium.launch({ args: ['--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1'] });
async function check(rel) {
  const out = []; let bad = 0;
  const ok = (c, s) => { if (!c) bad++; out.push((c ? '  ok   ' : 'FAIL   ') + `${rel}: ${s}`); };
  const h = await host();
  try {
    const html = readFileSync(join(DAPP, rel), 'utf8');
    const mapText = (/<script type="importmap">([\s\S]*?)<\/script>/.exec(html) || [])[1];
    ok(!!mapText, 'has an import map');
    const imports = JSON.parse(mapText).imports, lines = Object.keys(imports).length;
    const wrong = Object.entries(imports).filter(([k, v]) => v !== `${k}?cb=${sha8(k)}`);
    ok(lines > 0 && wrong.length === 0, `${lines} modules, each sent to its own content token (${wrong.length} wrong${wrong[0] ? ': ' + wrong[0][0] : ''})`);
    const digest = 'sha256-' + createHash('sha256').update(mapText, 'utf8').digest('base64');
    ok(html.includes(`'${digest}'`) && html.indexOf('importmap:begin') < html.indexOf('preload:begin'), 'its hash is pinned in script-src, and it comes before the preload links');
    const pre = [...html.matchAll(/<link rel="modulepreload" href="([^"]+)"/g)].map((m) => m[1]);
    const stray = pre.filter((u) => !u.includes('?cb='));
    ok(pre.length > 0 && stray.length === 0, `${pre.length} preload links, each naming a versioned URL (${stray.slice(0, 3).join(', ') || 'none bare'})`);

    // in a browser, with the service worker (a test asks for it)
    const ctx = await browser.newContext({ viewport: { width: 1100, height: 800 } });
    await ctx.addInitScript(() => { window.__tacitSw = true; });
    ctx.setDefaultTimeout(90000);                                                   // (a busy machine)
    const page = await ctx.newPage(), errors = [], csp = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    page.on('console', (m) => { if (/Content Security Policy|import map|violates/i.test(m.text())) csp.push(m.text().slice(0, 160)); });
    await page.goto(`http://127.0.0.1:${h.server.address().port}/${rel.replace(/index\.html$/, '')}`, { waitUntil: 'load' });
    await quiet(h);
    const asked = [...h.hits.keys()].filter((k) => /\.js(\?|$)/.test(k));
    ok(csp.length === 0, `the CSP and the import map raise no violation${csp[0] ? ' (' + csp[0] + ')' : ''}`);
    const moduleErrors = errors.filter((e) => /export named|dynamically imported|Failed to fetch|Cannot use import|SyntaxError/i.test(e));
    ok(moduleErrors.length === 0, `every module loads (${moduleErrors[0] || 'no module errors'})`);
    const byPath = new Map();
    for (const k of asked) { const p = k.split('?')[0]; byPath.set(p, (byPath.get(p) || new Set()).add(k)); }
    const twice = [...byPath].filter(([, urls]) => urls.size > 1).map(([p]) => p);
    ok(twice.length === 0, `no module is fetched under two URLs (${twice.slice(0, 3).join(', ') || 'none'})`);
    const bare = asked.filter((k) => !k.includes('?') && imports[k]);
    ok(bare.length === 0, `no mapped module is fetched at its bare URL (${bare.slice(0, 3).join(', ') || 'none'})`);

    // The worker keeps the versioned files, those the first page loaded before it ran among them: the second visit asks the server for none it has had. (A page that holds keys takes no
    // header script, so it registers the worker with dapp/sw-register.js in place of chrome.js; a page with neither has no worker.)
    if (html.includes('/chrome.js?cb=') || html.includes('/sw-register.js?cb=')) {
      await page.waitForFunction(() => navigator.serviceWorker.controller !== null, null, { timeout: 30000 }).catch(() => {});
      await quiet(h); const had = new Set(h.hits.keys());
      ok(h.copied.length === 0, `what the page had loaded is copied from the browser's own cache, with no request (${h.copied.slice(0, 3).join(', ') || 'none'})`);
      h.hits = new Map();
      await page.reload({ waitUntil: 'load' }); await quiet(h);
      const total = [...h.hits.keys()], again = total.filter((k) => versioned(k) && had.has(k));
      ok(again.length === 0, `the second visit asks the server for no versioned file (${again.length ? again.slice(0, 4).join(', ') : `${total.length} requests in all, ${had.size} the first time`})`);
    }
    await ctx.close();
  } catch (e) { ok(false, e.stack || String(e)); }
  h.server.close();
  fails += bad; n += out.length - bad;
  console.log(out.join('\n'));
}
const todo = PAGES.slice(), lanes = Number(process.env.LANES || 4);
await Promise.all(Array.from({ length: lanes }, async () => { while (todo.length) await check(todo.shift()); }));
await browser.close();
console.log(`\n${PAGES.length} pages: ${n} passed, ${fails} failed`);
process.exit(fails ? 1 : 0);
