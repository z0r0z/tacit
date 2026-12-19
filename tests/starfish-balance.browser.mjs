// PLAYWRIGHT=/path/to/playwright-core node tests/starfish-balance.browser.mjs
// Serve the actual card from disk. No wallet, RPC or network access.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT || 'playwright');
const browser = await chromium.launch({ channel: process.env.CHANNEL || 'chrome' });
const mocks = {
  '/starfish/tracker.js': '',
  '/starfish/glyphs.js': '',
  '/starfish/wallet/remember.js': `
    export function forget() {}
    export function keep() {}
    export async function recall(load) { await load(); return { address: '0x' + 'ab'.repeat(20), root: {} }; }`,
  '/evm-wallet.js': `export const makeEvmWallet = () => ({
    provider: () => ({}), connect: async () => ({ address: 'cd'.repeat(20) }), deriveV2Root: async () => ({})
  });`,
  '/starfish/wallet/starfish-v2-wallet.js': `
    export function configureV2Wallet() {}
    window.reads = [];
    window.deposits = [];
    const w = {
      view: () => new Promise((resolve, reject) => reads.push((n, rows = []) =>
        n == null ? reject(Error('offline')) : resolve({ rows, balances: { 1: String(BigInt(n) * 100000000n) } }))),
      deposit: (_, __, { onStage }) => new Promise((resolve, reject) => {
        onStage('wallet');
        deposits.push({ accept: () => onStage('accepted', { txHash: '0x' + '11'.repeat(32) }),
          finish: status => resolve({ receipt: { status }, txHash: '0x' + '11'.repeat(32) }), reject });
      }),
    };
    window.__tacitV2Wallet = { forRoot: () => w };`,
};
try {
  for (const width of [390, 1280]) {
    const page = await browser.newPage({ viewport: { width, height: 850 }, serviceWorkers: 'block' });
    page.setDefaultTimeout(4000);
    const errors = [];
    page.on('pageerror', e => { errors.push(e.message); console.error(e.message); });
    await page.route('**/*', route => {
      const { origin, pathname } = new URL(route.request().url());
      if (origin !== 'https://test.invalid') return route.abort();
      if (Object.hasOwn(mocks, pathname)) return route.fulfill({ contentType: 'text/javascript', body: mocks[pathname] });
      const path = fileURLToPath(new URL('../dapp' + pathname, import.meta.url));
      return existsSync(path) && !pathname.endsWith('/') ? route.fulfill({ path }) : route.abort();
    });
    await page.clock.install();
    await page.goto('https://test.invalid/starfish/index.html');
    await page.waitForFunction(() => window.reads?.length === 1);
    const finish = (i, value) => page.evaluate(([i, value]) => reads[i](value), [i, value]);
    const tick = ms => page.clock.fastForward(ms);
    const balance = () => page.locator('#sfc-bal b').first().textContent();
    const state = () => page.locator('#sfc-read-state').textContent();
    const age = () => page.locator('#sfc-age').textContent();
    const retry = page.locator('#sfc-retry');
    await tick(3100);
    assert.match(await state(), /Updating/);
    await finish(0, null);
    assert.match(await state(), /load balances/);
    assert.equal(await age(), '');
    assert.equal(await balance(), '');
    await retry.click();
    assert.equal(await retry.isVisible(), false);
    await finish(1, 4);
    assert.equal(await balance(), '4');
    assert.equal(await state(), '');
    await tick(61000);
    await tick(3100);
    assert.match(await state(), /Updating/);
    assert.equal(await balance(), '4');
    await finish(2, null);
    assert.match(await state(), /refresh balances/);
    assert.match(await age(), /1 min ago/);
    assert.equal(await balance(), '4');
    assert.equal(await page.locator('#sfc-read').evaluate(el => el.scrollWidth <= el.clientWidth), true);
    await retry.click();
    await finish(3, 5);
    assert.equal(await balance(), '5');
    assert.match(await age(), /less than a minute/);
    assert.equal(await state(), '');
    await tick(61000);
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('tacit:evm-accounts', { detail: { accounts: [] } })));
    assert.equal(await page.locator('#sfc-read').isVisible(), false);
    await page.click('#sfc-go');
    await page.waitForFunction(() => reads.length === 6);
    assert.equal(await age(), '');
    await finish(5, 7);
    await finish(4, null);
    assert.equal(await balance(), '7');
    assert.equal(await state(), '');
    assert.equal(await retry.isVisible(), false);
    await tick(61000);
    await finish(6, null);
    await tick(61000);
    assert.match(await age(), /2 min ago/);
    await finish(7, 8);
    assert.equal(await balance(), '8');
    assert.equal(await state(), '');
    // The same wallet object backs both sessions. A late success must not
    // replace the new view, even on a later repaint that reads cached state.
    await tick(61000);
    const disconnect = () => page.evaluate(() => window.dispatchEvent(
      new CustomEvent('tacit:evm-accounts', { detail: { accounts: [] } })));
    await disconnect();
    await page.click('#sfc-go');
    await page.waitForFunction(() => reads.length === 10);
    await finish(9, 9);
    await page.evaluate(() => reads[8](42, [
      { id: 'old', kind: 'deposit', asset: 1, units: '500', state: 'failed', txHash: '0x' + '11'.repeat(32) },
    ]));
    const amount = page.locator('#sfc-amt');
    await amount.fill('0.1');
    assert.equal(await balance(), '9');
    assert.equal(await page.locator('#sfc-acts li').count(), 0);

    const notice = () => page.locator('#sfc-say').textContent();
    const submit = async () => {
      await page.click('#sfc-go');
      await tick(50);
      assert.match(await notice(), /Confirm the deposit/);
    };
    await submit();
    page.once('dialog', dialog => dialog.accept());
    await page.click('#sfc-who');
    assert.equal(await notice(), '');
    await page.evaluate(() => deposits[0].accept());
    assert.equal(await notice(), '');
    assert.equal(await amount.inputValue(), '0.1');
    assert.equal(await page.locator('#sfc-go').isEnabled(), true);

    await page.click('#sfc-go');
    await page.waitForFunction(() => reads.length === 11);
    await finish(10, 10);
    await submit();
    // The old receipt cannot overwrite the new prompt or unlock its controls.
    await page.evaluate(() => deposits[0].finish('refused'));
    assert.match(await notice(), /Confirm the deposit/);
    assert.equal(await page.locator('#sfc-go').isDisabled(), true);
    await disconnect();
    await page.evaluate(() => deposits[1].reject(Error('old session')));
    assert.equal(await notice(), '');
    assert.equal(await page.locator('#sfc-go').isEnabled(), true);

    await page.click('#sfc-go');
    await page.waitForFunction(() => reads.length === 12);
    await finish(11, 11);
    await submit();
    await page.evaluate(() => deposits[2].accept());
    assert.match(await notice(), /Deposit sent/);
    assert.equal(await amount.inputValue(), '');
    await disconnect();
    await page.evaluate(() => deposits[2].finish('refused'));
    assert.equal(await notice(), '');

    // Disconnect before the short pre-submit delay expires.
    await page.click('#sfc-go');
    await page.waitForFunction(() => reads.length === 14);
    await finish(13, 12);
    await amount.fill('0.2');
    await page.evaluate(() => {
      document.querySelector('#sfc-form').requestSubmit();
      window.dispatchEvent(new CustomEvent('tacit:evm-accounts', { detail: { accounts: [] } }));
    });
    await tick(50);
    assert.equal(await page.evaluate(() => deposits.length), 3);
    assert.equal(await notice(), '');
    assert.equal(await page.locator('#sfc-go').isEnabled(), true);
    assert.deepEqual(errors, []);
    await page.close();
    console.log('Balance refresh passed at width', width);
  }
} finally { await browser.close(); }
