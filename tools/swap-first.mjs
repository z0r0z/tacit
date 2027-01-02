#!/usr/bin/env node
// Records the card /swap/ opens on for a visitor with no wallet and nothing remembered, into build/swap-first.html. The build writes that into the page (build/build.mjs swapPageOf),
// so the card is there from the first paint and not only once every script of the page is in. Run it after a change to what that first card says or holds, then `npm run build`;
// tests/swap-first.mjs says when it is due.
//   [PLAYWRIGHT=<path to playwright-core>] node tools/swap-first.mjs
import http from 'node:http';
import { createRequire } from 'node:module';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const DAPP = fileURLToPath(new URL('../dapp/', import.meta.url));
export const FIRST_FILE = fileURLToPath(new URL('../build/swap-first.html', import.meta.url));
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.woff2': 'font/woff2', '.wasm': 'application/wasm' };

/** dapp/ over http, isolated as the site is. `gate(path)`: awaited before a file is sent. */
export async function serveDapp(gate = null) {
  const server = http.createServer(async (req, res) => {
    const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    let f = join(DAPP, path);
    if (existsSync(f) && statSync(f).isDirectory()) f = join(f, 'index.html');
    if (!f.startsWith(DAPP) || !existsSync(f)) { res.writeHead(404); return res.end('not found'); }
    await gate?.(path);
    res.writeHead(200, { 'content-type': TYPES[extname(f)] || 'application/octet-stream', 'cache-control': 'no-store', 'cross-origin-opener-policy': 'same-origin', 'cross-origin-embedder-policy': 'credentialless' });
    res.end(readFileSync(f));
  }).listen(0, '127.0.0.1');
  await new Promise((r) => server.on('listening', r));
  return { base: `http://127.0.0.1:${server.address().port}`, close: () => server.close() };
}

/** A new visitor's page, with every host but ours refused: what the card says of prices and balances is then not in it. */
export async function newVisitor(browser, { width = 390, height = 844, phone = true } = {}) {
  const ctx = await browser.newContext({ viewport: { width, height }, isMobile: phone, hasTouch: phone, serviceWorkers: 'block' });
  await ctx.route((u) => !/^(127\.0\.0\.1|localhost)$/.test(u.hostname), (r) => r.abort());
  return ctx;
}

/** Waits for the card the page's own scripts draw, and until nothing in it has changed for a moment. (Asked again and again: the page's policy has no eval for waitForFunction.) */
export async function drawn(page, timeout = 60e3) {
  const end = Date.now() + timeout, up = () => page.evaluate(() => !document.querySelector('#hx-body > .hx-sk') && !!document.querySelector('#hx-swap #go') && !document.querySelector('#hx-swap[data-first]')).catch(() => false);
  while (!await up()) { if (Date.now() > end) throw new Error('the swap card was not drawn'); await new Promise((r) => setTimeout(r, 50)); }
  await page.evaluate(() => new Promise((ok) => { let t = setTimeout(ok, 900); new MutationObserver(() => { clearTimeout(t); t = setTimeout(ok, 900); }).observe(document.getElementById('hx-body'), { childList: true, subtree: true, characterData: true }); setTimeout(ok, 15e3); }));
}

/** The card as markup, less what only the scripts that drew it use. Its `#hx-swap` is marked: what stands there is not the card itself yet. */
export const firstOf = (page) => page.evaluate(() => {
  const box = document.getElementById('hx-body').cloneNode(true);
  for (const e of box.querySelectorAll('canvas')) e.remove();
  for (const e of box.querySelectorAll('[data-gx-tone], [data-h]')) { e.removeAttribute('data-gx-tone'); e.removeAttribute('data-h'); }
  // (a logo held as data is the page's own symbol where it has one)
  for (const i of box.querySelectorAll('.coin img[src^="data:"]')) {
    const name = `tk-${i.closest('.coin').textContent.replace(/[^A-Za-z]/g, '').toLowerCase()}`;
    if (!document.getElementById(name)) continue;
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg'), use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
    svg.setAttribute('class', 'tk'); svg.setAttribute('aria-hidden', 'true'); use.setAttribute('href', `#${name}`); svg.append(use); i.replaceWith(svg);
  }
  box.querySelector('#hx-swap').dataset.first = '';
  return box.innerHTML.replace(/<!--[\s\S]*?-->/g, '').replace(/>\s+</g, '> <').replace(/=""/g, '').trim() + '\n';
});

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT || 'playwright-core');
  const site = await serveDapp(), browser = await chromium.launch();
  try {
    const page = await (await newVisitor(browser)).newPage();
    await page.goto(`${site.base}/swap/`);
    await drawn(page);
    const html = await firstOf(page), was = existsSync(FIRST_FILE) ? readFileSync(FIRST_FILE, 'utf8') : '';
    if (/\$\s?\d|≈/.test(html)) throw new Error('the card names a price: it should be recorded with no network');
    writeFileSync(FIRST_FILE, html);
    console.log(`build/swap-first.html ${html === was ? 'is as it was' : 'written'} (${html.length} characters). Now run npm run build.`);
  } finally { await browser.close(); site.close(); }
}
