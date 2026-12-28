// Offline Chrome regression. Run with node tests/shop-collection-scroll.mjs.
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium } from 'playwright-core';

const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: 'chrome' });
try {
  for (const width of [960, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 830 }, serviceWorkers: 'block' });
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url());
      const file = resolve('dapp', '.' + (url.pathname === '/shop/' ? '/shop/index.html' : url.pathname));
      if (url.host !== 'localhost' || !file.startsWith(resolve('dapp') + '/') || !existsSync(file)) return route.abort();
      if (url.pathname !== '/shop/cards-app.js') return route.fulfill({ path: file });
      // Drive the real rail with a synthetic shelf, without a wallet or an RPC.
      const body = readFileSync(file, 'utf8').replace('function drawRail() {', `
        window.drawShelf = list => { C.list = list; drawRail(); };
        function drawRail() {`);
      return route.fulfill({ contentType: 'text/javascript', body });
    });
    await page.goto('http://localhost/shop/#habit', { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.drawShelf !== undefined);
    await page.evaluate(() => window.drawShelf([]));
    const row = page.locator('.crail .kinds');
    const left = () => row.evaluate(el => el.scrollLeft);
    const before = await left();
    const { x, y, width: w, height } = await row.boundingBox();
    await row.evaluate(el => el.parentElement.addEventListener('click', e => {
      const button = e.target.closest('[data-kind]');
      if (button) (window.clicks ??= []).push(button.dataset.kind);
      e.stopPropagation();
    }));
    await page.mouse.move(x + w / 4, y + height / 2);
    await page.mouse.down();
    await page.mouse.move(x + 3 * w / 4, y + height / 2, { steps: 15 });
    await page.mouse.up();
    const at = await left();
    assert.ok(at < before - w / 3, 'mouse drag scrolls');
    await row.evaluate(el => el.querySelector('[data-kind="habit"]').focus({ preventScroll: true }));
    await page.evaluate(() => window.drawShelf([{ listing: { collection: '0x1111111111111111111111111111111111111111', tokenId: 1n } }]));
    assert.equal(await left(), at);
    assert.equal(await page.evaluate(() => document.activeElement.dataset.kind), 'habit');
    await page.keyboard.press('ArrowLeft');
    await page.waitForFunction(pos => document.querySelector('.crail .kinds').scrollLeft < pos, at, { timeout: 2000 });
    await row.locator('[data-kind="all"]').click();
    assert.deepEqual(await page.evaluate(() => window.clicks), ['all'], 'only a deliberate click selects a collection');
    await page.close();
    console.log('ok', width);
  }
} finally { await browser.close(); }
