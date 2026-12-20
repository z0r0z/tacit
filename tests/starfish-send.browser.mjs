#!/usr/bin/env node
// node --require ./tools/noweb.cjs tests/starfish-send.browser.mjs
// Real compact card, full wallet UI and activity journal. Stand-ins for the
// account, spend builder and chain observations. No proofs or transactions.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT || 'playwright-core');
const origin = 'https://starfish.test';
const dapp = fileURLToPath(new URL('../dapp/', import.meta.url));
const mocks = {
  '/starfish/tracker.js': '',
  '/private-route.js': `
    export const walletRpcFetch = () => null, bundlerFetch = walletRpcFetch, poolHistory = walletRpcFetch;
    const assets = [{ asset: 1, pool: '0', shares: '0', least: '1000', tip: '98900' }];
    export const apiFetch = () => async url => Response.json(url.endsWith('/fee') ? { assets } : {});`,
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
    const short = 'test-wallet', leaf = '12'.repeat(32);
    const wallet = {
      async send(asset, amount, recipient, { confirm, onStage }) {
        const exit = recipient.startsWith('0x');
        const spend = { asset, amount: String(amount), recipient };
        localStorage.attempts = JSON.stringify([...JSON.parse(localStorage.attempts || '[]'), spend]);
        const info = { kind: 'send', asset: 'ETH', amount: String(amount), recipient, exit, fee: '99900' };
        if (exit) info.exitProceeds = '39960000';
        if (!await confirm(info)) throw Error('Cancelled. Nothing was sent.');
        localStorage.posts = Number(localStorage.posts || 0) + 1;
        const pending = { ...spend, id: 'one', kind: 'send', acceptedAt: Date.now() };
        addRow(localStorage, short, { ...pending, at: pending.acceptedAt, kind: exit ? 'withdraw' : 'send',
          units: String(amount + 99900n), marks: { out: [leaf], nf: [] } });
        onStage('accepted', pending);
        return new Promise(resolve => {
          window.finish = status => {
            window.result = status;
            resolve({ id: pending.id, pending, receipt: { id: pending.id, status } });
          };
        });
      },
      async balances() { return { 1: window.result === 'landed' ? '59900100' : '100000000' }; },
      async view() {
        const before = readRows(localStorage, short);
        const seen = { leaves: new Set(window.result === 'landed' ? [leaf] : []) };
        const settled = await settleRows(before, seen, { receipt: () => window.result });
        const rows = commitRows(localStorage, short, before, settled);
        return { rows, totals: totalsOf(rows), balances: await this.balances() };
      },
    };
    window.__tacitV2Wallet = { forRoot: () => wallet };`,
};

const ethereum = '0x' + '34'.repeat(20);
const privateAddress = 'tacit2:' + 'ab'.repeat(32);
const trace = page => page.evaluate(() => ({
  attempts: JSON.parse(localStorage.attempts || '[]'), posts: Number(localStorage.posts || 0),
}));

async function journey(browser, width, full, withdraw, outcome) {
  const phone = width === 390;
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
  const page = await ctx.newPage(), errors = [], dialogs = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('dialog', async dialog => {
    dialogs.push(dialog.message());
    if (dialogs.length === 2) await dialog.accept();
    else await dialog.dismiss();
  });
  await page.clock.install();
  await page.goto(origin + (full ? '/starfish/wallet/' : '/starfish/'));
  const go = page.locator(full ? '#card [data-v2-go]' : '#sfc-go');
  const eth = page.locator(full ? '#acct li' : '#sfc-bal li').filter({ has: page.getByText('ETH', { exact: true }) });
  const balance = eth.locator(full ? '.v2-account-value' : 'b');
  const status = page.locator(full ? '#card .v2-status' : '#sfc-say');
  const recipient = page.locator(full ? '#v2-recipient' : '#sfc-to');
  const amount = page.locator(full ? '#v2-amount' : '#sfc-amt');
  const to = withdraw ? ethereum : privateAddress;
  if (full) {
    await page.click('#connect');
    await page.locator('#connect').filter({ hasText: 'Disconnect' }).waitFor();
    await page.click('[data-v2-refresh]');
    await page.click('#card [data-v2-mode="send"]');
    await amount.fill('0.4');
    await recipient.fill('invalid');
    await go.click();
    await status.filter({ hasText: /Enter a Starfish/ }).waitFor();
    await recipient.fill(to);
    assert.equal(await go.innerText(), withdraw ? 'Withdraw' : 'Send privately');
    assert.match(await page.innerText('#v2-recipient-note'), withdraw ? /public/ : /privately/);
    await page.locator('.v2-fee b').filter({ hasText: /0\.000999 ETH/ }).waitFor();
  } else {
    await go.click();
    await balance.waitFor();
    await page.click('[data-tab="withdraw"]');
    await page.click('#sfc-mine');
    assert.equal(await recipient.inputValue(), '0x' + 'ab'.repeat(20));
    await page.click('[data-tab="send"]');
    assert.equal(await recipient.inputValue(), '');
    if (withdraw) {
      await recipient.fill(privateAddress);
      await page.click('[data-tab="withdraw"]');
      assert.equal(await recipient.inputValue(), '');
    }
    await amount.fill('0.4');
    await recipient.fill(withdraw ? privateAddress : ethereum);
    await go.click();
    await status.filter({ hasText: withdraw ? /Enter an Ethereum address/ : /Use Withdraw/ }).waitFor();
    await recipient.fill(to);
    const quote = await page.locator('#sfc-line').filter({ hasText: /fee/ }).innerText();
    assert.match(quote, withdraw ? /0\.3996 ETH lands on Ethereum/ : /They get 0\.4 ETH/);
    assert.match(quote, /fee 0\.000999 ETH/);
  }
  await balance.filter({ hasText: /^1$/ }).waitFor();
  assert.deepEqual(await trace(page), { attempts: [], posts: 0 });

  // Cancel first, then retry the same spend. Only one submission may be made.
  await go.click();
  await status.filter({ hasText: 'Cancelled' }).waitFor();
  const spend = { asset: 1, amount: '40000000', recipient: to };
  assert.deepEqual(await trace(page), { attempts: [spend], posts: 0 });
  assert.equal(dialogs.length, 1);
  const lines = dialogs[0].split('\n');
  assert.equal(lines[0], withdraw ? 'Withdraw 0.4 ETH to Ethereum' : full ? 'Send privately 0.4 ETH' : 'Send 0.4 ETH privately');
  assert.ok(lines.includes('To: ' + to));
  assert.match(dialogs[0], /fee: 0\.000999 ETH/i);
  if (!full) assert.ok(lines.includes('From your private balance: about 0.400999 ETH'));
  if (withdraw) {
    assert.match(dialogs[0], full ? /Recipient credit at settlement: 0\.3996 ETH/ : /About 0\.3996 ETH lands on Ethereum/);
    assert.match(dialogs[0], /0\.1% exit fee/);
  } else assert.doesNotMatch(dialogs[0], /exit fee/);
  assert.equal(await recipient.inputValue(), to);
  assert.equal(await amount.inputValue(), '0.4');
  await go.click();

  if (full) {
    const progress = page.locator('.v2-progress-title');
    await progress.filter({ hasText: /^Accepted/ }).waitFor();
    assert.equal(await balance.innerText(), '1');
    await page.evaluate(status => window.finish(status), outcome);
    await progress.filter({ hasText: outcome === 'landed' ? /^Landed/ : /refused/ }).waitFor();
    await page.click('[data-v2-refresh]');
  } else {
    const row = page.locator('#sfc-acts li');
    const wait = state => page.locator(`#sfc-acts li[data-state="${state}"]`).waitFor();
    await wait('waiting');
    assert.equal(await amount.inputValue(), '');
    await page.reload();
    await go.click();
    await wait('waiting');
    assert.equal(await row.count(), 1);
    assert.match(await row.innerText(), withdraw ? /Withdrawal/ : /Private send/);
    assert.match(await row.innerText(), /0\.400999 ETH/);
    assert.equal(await balance.innerText(), '1');
    assert.match(await page.innerText('#sfc-bal'), /0\.400999 leaving/);
    await page.evaluate(status => { window.result = status; }, outcome);
    await page.clock.fastForward(16000);
    await wait(outcome);
    assert.match(await row.innerText(), outcome === 'landed' ? /Done/ : /refused/);
    assert.doesNotMatch(await page.innerText('#sfc-bal'), /leaving/);
  }
  await balance.filter({ hasText: outcome === 'landed' ? /^0\.599001$/ : /^1$/ }).waitFor();
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), 'terminal state overflow');
  assert.deepEqual(dialogs, [dialogs[0], dialogs[0]]);
  assert.deepEqual(await trace(page), { attempts: [spend, spend], posts: 1 });
  assert.deepEqual(errors, []);
  await ctx.close();
  console.log(width, full ? 'wallet' : 'card', withdraw ? 'withdraw' : 'send', outcome);
}

const browser = await chromium.launch({ channel: process.env.CHANNEL || 'chrome' });
try {
  for (const width of [390, 1280]) {
    for (const full of [false, true]) {
      for (const withdraw of [false, true]) {
        for (const outcome of ['landed', 'refused']) await journey(browser, width, full, withdraw, outcome);
      }
    }
  }
} finally {
  await browser.close();
}
