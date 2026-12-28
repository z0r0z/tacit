#!/usr/bin/env node
// A small phone/desktop smoke check for the Starfish wallet's card (/starfish/wallet/).
// Run with: PLAYWRIGHT=/Users/z/zFi/node_modules/playwright-core node tests/starfish-ui-browser.mjs
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import http from 'node:http';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname, join } from 'node:path';

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT || '/Users/z/zFi/node_modules/playwright-core');
const DAPP = new URL('../dapp/', import.meta.url).pathname;
const PORT = 31000 + Math.floor(Math.random() * 900);
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.wasm': 'application/wasm' };
const server = http.createServer((req, res) => {
  let file = join(DAPP, decodeURIComponent(new URL(req.url, 'http://local').pathname));
  if (existsSync(file) && statSync(file).isDirectory()) file = join(file, 'index.html');
  if (!existsSync(file)) { res.writeHead(404); return res.end('not found'); }
  res.writeHead(200, { 'content-type': TYPES[extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
  res.end(readFileSync(file));
}).listen(PORT);

const browser = await chromium.launch();
try {
  for (const [width, height, phone] of [[390, 844, true], [1280, 900, false]]) {
    const ctx = await browser.newContext({ viewport: { width, height }, isMobile: phone, hasTouch: phone, serviceWorkers: 'block' });
    await ctx.route('**/*', async (route) => {
      const u = new URL(route.request().url());
      if (u.hostname !== '127.0.0.1' && u.hostname !== 'localhost') return route.abort();
      return route.continue();
    });
    const page = await ctx.newPage(), errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.goto(`http://127.0.0.1:${PORT}/starfish/wallet/`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#card .v2-shell', { timeout: 30000 });
    assert.equal(await page.$eval('#card .v2-head h2', (e) => e.textContent), 'Starfish beta');
    assert.equal(await page.$eval('#card .v2-mode', (e) => e.textContent.replace(/\s+/g, ' ').trim()), 'DepositSend or withdraw');
    await page.click('#card [data-v2-mode="send"]');
    await page.fill('#v2-recipient', `tacit2:${'ab'.repeat(32)}`);
    assert.match(await page.$eval('#v2-recipient-note', (e) => e.textContent), /Sends privately, after checking the whole address/);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), true);
    // the main button, signed out: it opens the sign-in and throws nothing
    await page.click('#card [data-v2-go]');
    await page.waitForTimeout(300);
    assert.equal(errors.length, 0, `${phone ? 'phone' : 'desktop'} page errors: ${errors.join(' | ')}`);
    await ctx.close();
  }
  console.log('starfish UI browser: phone and desktop passed');
} finally {
  await browser.close();
  server.close();
}
