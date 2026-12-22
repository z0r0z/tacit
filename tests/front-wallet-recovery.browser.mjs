// PLAYWRIGHT=/path/to/playwright-core node tests/front-wallet-recovery.browser.mjs
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT || 'playwright-core');
const browser = await chromium.launch({ channel: process.env.CHANNEL || 'chrome' });
const origin = 'https://test.invalid';
try {
  for (const width of [390, 1280]) {
    const ctx = await browser.newContext({ viewport: { width, height: 844 }, serviceWorkers: 'block', reducedMotion: 'reduce' });
    ctx.setDefaultTimeout(8000);
    // Route both tabs entirely from disk. No wallet extension or real accounts.
    await ctx.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      const name = url.pathname.replace(/\/$/, '/index.html');
      const path = fileURLToPath(new URL('../dapp' + name, import.meta.url));
      return statSync(path, { throwIfNoEntry: false })?.isFile() ? route.fulfill({ path }) : route.abort();
    });
    const page = await ctx.newPage();
    const errors = [];
    ctx.on('weberror', e => errors.push(e.error().message));
    for (const view of ['entry', 'remembered', 'backup']) {
      if (view === 'backup') await page.evaluate(() => {
        // Synthetic session in the isolated context. Recovery must not inherit it.
        sessionStorage.setItem('tacit-tab-key-v1', JSON.stringify({ mode: 'key', priv: '01'.repeat(32), at: Date.now() }));
      });
      if (view === 'remembered') await page.evaluate(() => {
        localStorage.setItem('tacit-active-mode-v1:mainnet', 'btc');
        localStorage.setItem('tacit-btc-identity:mainnet', JSON.stringify({ address: 'bc1qexample', tacitPubkey: '02' + 'ab'.repeat(32) }));
      });
      await page.goto(origin, { waitUntil: 'domcontentloaded' });
      await page.locator('#wallet').click();
      if (view === 'backup') await page.locator('[data-acct="wallet"]').click();
      await page.locator(view === 'backup' ? '#w-key' : '#ws-' + view).waitFor();
      const link = page.getByRole('link', { name: view === 'backup' ? /another Tacit address/i : /find your wallet/i });
      await link.waitFor();
      const rect = await link.boundingBox();
      assert.ok(rect.height >= 44 && rect.x >= 0 && rect.x + rect.width <= width);
      const [recovery] = await Promise.all([ctx.waitForEvent('page'), link.click()]);
      await recovery.waitForSelector('#recover .primary-card');
      assert.equal(recovery.url(), origin + '/recover/');
      assert.equal(await recovery.evaluate(() => window.opener === null && !sessionStorage.getItem('tacit-tab-key-v1')), true);
      assert.match(await recovery.locator('main').innerText(), /same Bitcoin wallet may show a different Tacit address/);
      assert.match(await recovery.locator('#recover').innerText(), /No saved wallet was found/);
      assert.equal(await page.locator('#sheet-wallet').isVisible(), true);
      await recovery.close();
    }
    assert.deepEqual(errors, []);
    console.log('Wallet recovery links passed at width', width);
    await ctx.close();
  }
} finally { await browser.close(); }
