#!/usr/bin/env node
// node --require ./tools/noweb.cjs tests/starfish-deposit.browser.mjs
// Real compact card, quote, activity journal and polling. Stand-ins for the
// account, deposit builder and chain observations. No proofs or transactions.
import assert from 'node:assert/strict';
import { emptySession, launchChrome, offlineContext, origin } from './lib/starfish-browser.mjs';

const hash = '0x' + '11'.repeat(32);
// For 0.4 units at parity, reserve 0.001 for price movement and
// 0.001 in shares for the 0.000999 tip, then apply the 0.1% exit fee to 0.398.
const symbols = ['ETH', 'TAC', 'DAI', 'wstETH'];
const mocks = {
  '/starfish/tracker.js': '',
  '/starfish/glyphs.js': '',
  '/json-rpc.js': `export const jsonRpc = () => async () => '1000000000000000000';`,
  '/starfish/wallet/remember.js': emptySession,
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
        onStage('sent', { id: 'one', txHash });
        // The page will be reloaded before the original call gets an answer.
        return new Promise(() => {});
      },
      async view() {
        const before = readRows(localStorage, short);
        const seen = { deposits: new Set(window.landed ? [body] : []) };
        const settled = await settleRows(before, seen, { txStatus: () => window.statusFromChain });
        const rows = commitRows(localStorage, short, before, settled);
        const balances = { 1: '0', 2: '0', 3: '0', 4: '0' };
        if (window.landed) balances[before[0].asset] = '39760200';
        if (rows.length) window.journalRead = true;
        return { rows, totals: totalsOf(rows), balances };
      },
    };
    window.__tacitV2Wallet = { forRoot: () => wallet };`,
};

async function journey(browser, width, asset, revert = false) {
  const symbol = symbols[asset - 1];
  const ctx = await offlineContext(browser, width, { mocks });
  await ctx.addInitScript(symbols => {
    const assets = symbols.map((_, i) => ({ asset: i + 1, pool: '0', shares: '0', tip: '99900' }));
    window.__tacitV2 = { routeFetch: async url => Response.json(url.endsWith('/fee') ? { assets } : {}) };
  }, symbols);
  const page = await ctx.newPage(), errors = [], dialogs = [];
  page.on('pageerror', e => errors.push(e.message));
  let reloading = false, unloadWarnings = 0;
  page.on('dialog', async dialog => {
    if (reloading && dialog.type() === 'beforeunload') {
      unloadWarnings++;
      return dialog.accept();
    }
    dialogs.push(dialog.message());
    await dialog.dismiss();
  });
  await page.clock.install();
  await page.goto(origin + '/starfish/');
  const go = page.locator('#sfc-go'), amount = page.locator('#sfc-amt');
  const balance = page.locator('#sfc-bal li').filter({ has: page.getByText(symbol, { exact: true }) });
  const row = page.locator('#sfc-acts > li');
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

  // Cancelling the fee prompt must release the navigation lock.
  assert.ok(await page.evaluate(() => window.dispatchEvent(new Event('beforeunload', { cancelable: true }))),
    'cancelled deposit still blocks navigation');
  await page.evaluate(() => { window.changedFee = false; });
  await go.click();
  await page.locator('#sfc-say').filter({ hasText: 'Deposit sent' }).waitFor();
  assert.equal(await amount.inputValue(), '');
  const expected = [{ asset, amount: '40000000', kind: null }];
  // The displayed total includes arrivals. The Send tab must still exclude them.
  async function arriving() {
    assert.equal(await balance.locator('b').innerText(), '0.397602');
    assert.equal(await balance.locator('[data-arriving]').innerText(), '0.397602 arriving');
  }
  async function pending() {
    assert.deepEqual(await calls(), expected);
    await page.locator('#sfc-acts > li[data-state="sent"] [data-t0]').waitFor();
    assert.equal(await row.count(), 1);
    assert.equal(await row.locator('a').getAttribute('href'), 'https://etherscan.io/tx/' + hash);
    await arriving();
  }
  await pending();
  // Let the card read the journal while its optimistic row still exists.
  // Both sources must represent one deposit, counted once before reload.
  await page.clock.fastForward(61000);
  await page.waitForFunction(() => window.journalRead);
  await pending();
  // Explicitly leave the locked page while the original deposit is unresolved.
  reloading = true;
  await page.reload();
  reloading = false;
  assert.equal(unloadWarnings, 1);
  await go.click();
  await pending();

  await page.click('[data-tab="send"]');
  await page.click('#sfc-coin');
  await page.click(`#sfc-menu [data-asset="${symbol.toLowerCase()}"]`);
  const available = page.locator('#sfc-avail');
  assert.equal(await available.innerText(), `Spendable now 0 ${symbol} · 0.397602 still arriving`);

  // Mining alone cannot establish private credit. Advance only the card's clock.
  await page.evaluate(revert => { window.statusFromChain = revert ? 'reverted' : 'mined'; }, revert);
  await page.clock.fastForward(16000);
  if (revert) {
    await page.locator('#sfc-acts > li[data-state="failed"]').waitFor();
    assert.match(await row.innerText(), /Nothing was deposited/);
    assert.equal(await balance.locator('b').innerText(), '0');
  } else {
    await page.locator('#sfc-acts > li[data-state="waiting"] [data-t0]').waitFor();
    await arriving();
    assert.equal(await available.innerText(), `Spendable now 0 ${symbol} · 0.397602 still arriving`);
    await page.evaluate(() => { window.landed = true; });
    await page.clock.fastForward(16000);
    await page.locator('#sfc-acts > li[data-state="landed"] [data-done]').waitFor();
    assert.equal(await balance.locator('b').innerText(), '0.397602');
    assert.match(await row.innerText(), /refund address/);
  }
  assert.equal(await available.innerText(), `Private balance ${revert ? '0' : '0.397602'} ${symbol}`);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), 'terminal state overflow');
  assert.equal(await row.locator('[data-t0]').count(), 0);
  assert.doesNotMatch(await balance.innerText(), /arriving/);
  assert.deepEqual(await calls(), expected);
  assert.equal(dialogs.length, 1);
  assert.deepEqual(errors, []);
  await ctx.close();
  console.log(width, symbol, revert ? 'reverted' : 'landed');
}

const browser = await launchChrome();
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
