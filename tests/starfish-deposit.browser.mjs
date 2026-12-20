#!/usr/bin/env node
// node --require ./tools/noweb.cjs tests/starfish-deposit.browser.mjs
// Real compact card, quote, activity journal and polling. Stand-ins for the
// account, deposit builder and chain observations. No proofs or transactions.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT || 'playwright-core');
const origin = 'https://starfish.test';
const dapp = fileURLToPath(new URL('../dapp/', import.meta.url));
const hash = '0x' + '11'.repeat(32);
// For 0.4 units at parity, reserve 0.001 for price movement and
// 0.001 in shares for the 0.000999 tip, then apply the 0.1% exit fee to 0.398.
const symbols = ['ETH', 'TAC', 'DAI', 'wstETH'];
const mocks = {
  '/starfish/tracker.js': '',
  '/starfish/glyphs.js': '',
  '/json-rpc.js': `export const jsonRpc = () => async () => '1000000000000000000';`,
  '/starfish/wallet/remember.js': `
    export function keep() {}
    export function forget() {}
    export async function recall() { return null; }`,
  '/evm-wallet.js': `
    import { guardProvider } from '/wallet-prompts.js';
    const provider = guardProvider({ request() { throw Error('Unexpected wallet request'); } });
    export const makeEvmWallet = () => ({
      connect: async () => ({ address: 'ab'.repeat(20) }),
      deriveV2Root: async () => ({}),
      provider: () => provider,
    });`,
  '/starfish/wallet/starfish-v2-wallet.js': `
    import { addRow, readRows, settleRows, commitRows, totalsOf } from '/starfish/wallet/activity.js';
    export function configureV2Wallet() {}
    const short = 'test-wallet', body = 'ab'.repeat(32);
    const wallet = {
      async deposit(asset, amount, { kind, confirm, onStage }) {
        const fee = window.changedFee ? '200000' : '99900';
        if (!await confirm({ kind: 'deposit', asset: ${JSON.stringify(symbols)}[asset - 1], amount: String(amount), fee }))
          throw Error('Cancelled. Nothing was sent.');
        const calls = JSON.parse(localStorage.calls || '[]');
        localStorage.calls = JSON.stringify([...calls, { asset, amount: String(amount), kind }]);
        const txHash = '${hash}';
        addRow(localStorage, short, { id: 'one', kind: 'deposit', asset, units: '39760200', at: Date.now(), txHash, marks: { body } });
        onStage('accepted', { txHash });
        // The page will be reloaded before the original call gets an answer.
        return new Promise(() => {});
      },
      async view() {
        const before = readRows(localStorage, short);
        const seen = { deposits: new Set(window.landed ? [body] : []) };
        const settled = await settleRows(before, seen, { txStatus: () => window.statusFromChain });
        const rows = commitRows(localStorage, short, before, settled);
        const balances = window.landed ? { [before[0].asset]: '39760200' } : {};
        return { rows, totals: totalsOf(rows), balances };
      },
    };
    window.__tacitV2Wallet = { forRoot: () => wallet };`,
};

async function journey(browser, width, asset, revert = false) {
  const symbol = symbols[asset - 1], phone = width === 390;
  const ctx = await browser.newContext({
    viewport: { width, height: phone ? 844 : 900 }, isMobile: phone, hasTouch: phone,
    reducedMotion: 'reduce', serviceWorkers: 'block',
  });
  ctx.setDefaultTimeout(20_000);
  await ctx.routeWebSocket('**/*', socket => socket.close());
  await ctx.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin || route.request().method() !== 'GET') return route.abort();
    if (Object.hasOwn(mocks, url.pathname)) return route.fulfill({ contentType: 'text/javascript', body: mocks[url.pathname] });
    return route.fulfill({ path: dapp + url.pathname.slice(1).replace(/\/$/, '/index.html') });
  });
  await ctx.addInitScript(symbols => {
    const assets = symbols.map((_, i) => ({ asset: i + 1, pool: '0', shares: '0', tip: '99900' }));
    window.__tacitV2 = { routeFetch: async url => Response.json(url.endsWith('/fee') ? { assets } : {}) };
  }, symbols);
  const page = await ctx.newPage(), errors = [], dialogs = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('dialog', async dialog => { dialogs.push(dialog.message()); await dialog.dismiss(); });
  await page.clock.install();
  await page.goto(origin + '/starfish/');
  const go = page.locator('#sfc-go'), amount = page.locator('#sfc-amt');
  const balance = page.locator('#sfc-bal li').filter({ has: page.getByText(symbol, { exact: true }) });
  const row = page.locator('#sfc-acts li');
  const calls = () => page.evaluate(() => JSON.parse(localStorage.calls || '[]'));
  await go.click();
  await balance.waitFor();
  await page.click('#sfc-coin');
  await page.click(`#sfc-menu [data-asset="${symbol.toLowerCase()}"]`);
  await amount.fill('0.4');
  const quote = await page.locator('#sfc-line').filter({ hasText: 'private value' }).innerText();
  assert.ok(quote.includes('0.397602 ' + symbol + ' private value'), quote);
  assert.ok(quote.includes('Node fee 0.000999 ' + symbol), quote);

  // The card asks again when the builder returns a materially higher fee.
  await page.evaluate(() => { window.changedFee = true; });
  await go.click();
  await page.locator('#sfc-say').filter({ hasText: 'Cancelled' }).waitFor();
  assert.equal(dialogs.length, 1);
  assert.ok(dialogs[0].includes('Deposit 0.4 ' + symbol));
  assert.ok(dialogs[0].includes('Fee: 0.002 ' + symbol));
  assert.deepEqual(await calls(), []);
  assert.equal(await row.count(), 0);
  assert.equal(await amount.inputValue(), '0.4');

  await page.evaluate(() => { window.changedFee = false; });
  await go.click();
  await page.locator('#sfc-say').filter({ hasText: 'Deposit sent' }).waitFor();
  assert.equal(await amount.inputValue(), '');
  const expected = [{ asset, amount: '40000000', kind: null }];
  async function pending() {
    assert.deepEqual(await calls(), expected);
    await page.locator('#sfc-acts li[data-state="sent"] [data-t0]').waitFor();
    assert.equal(await row.count(), 1);
    assert.equal(await row.locator('a').getAttribute('href'), 'https://etherscan.io/tx/' + hash);
    assert.equal(await balance.locator('b').innerText(), '0');
    assert.match(await balance.innerText(), /0\.397602 arriving/);
  }
  await pending();
  await page.reload();
  await go.click();
  await pending();

  // Mining alone cannot establish private credit. Advance only the card's clock.
  await page.evaluate(revert => { window.statusFromChain = revert ? 'reverted' : 'mined'; }, revert);
  await page.clock.fastForward(16000);
  if (revert) {
    await page.locator('#sfc-acts li[data-state="failed"]').waitFor();
    assert.match(await row.innerText(), /Nothing was deposited/);
    assert.equal(await balance.locator('b').innerText(), '0');
  } else {
    await page.locator('#sfc-acts li[data-state="waiting"] [data-t0]').waitFor();
    assert.equal(await balance.locator('b').innerText(), '0');
    assert.match(await balance.innerText(), /0\.397602 arriving/);
    await page.evaluate(() => { window.landed = true; });
    await page.clock.fastForward(16000);
    await page.locator('#sfc-acts li[data-state="landed"] [data-done]').waitFor();
    assert.equal(await balance.locator('b').innerText(), '0.397602');
    assert.match(await row.innerText(), /refund address/);
  }
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), 'terminal state overflow');
  assert.equal(await row.locator('[data-t0]').count(), 0);
  assert.doesNotMatch(await balance.innerText(), /arriving/);
  assert.deepEqual(await calls(), expected);
  assert.equal(dialogs.length, 1);
  assert.deepEqual(errors, []);
  await ctx.close();
  console.log(width, symbol, revert ? 'reverted' : 'landed');
}

const browser = await chromium.launch({ channel: process.env.CHANNEL || 'chrome' });
try {
  for (const width of [390, 1280]) {
    for (const asset of [1, 2, 3, 4]) {
      await journey(browser, width, asset);
      await journey(browser, width, asset, true);
    }
  }
} finally {
  await browser.close();
}
