#!/usr/bin/env node
// node --require ./tools/noweb.cjs tests/starfish-send.browser.mjs
// Real compact card, full wallet UI and activity journal. Stand-ins for the
// account, spend builder and chain observations. No proofs or transactions.
import assert from 'node:assert/strict';
import { emptySession, launchChrome, offlineContext, origin } from './lib/starfish-browser.mjs';

const mocks = {
  '/starfish/tracker.js': '',
  '/private-route.js': `
    export const walletRpcFetch = () => null, bundlerFetch = walletRpcFetch, poolHistory = walletRpcFetch;
    const assets = [{ asset: 1, pool: '0', shares: '0', least: '1000', tip: '98900' }];
    export const apiFetch = () => async url => Response.json(url.endsWith('/fee') ? { assets } : {});`,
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
      onLate() {}, // No delayed provider connection in this fixture.
    });`,
  '/starfish/wallet/starfish-v2-wallet.js': `
    import { addRow, readRows, settleRows, commitRows, totalsOf } from '/starfish/wallet/activity.js';
    export function configureV2Wallet() {}
    export function depositReceiptFrom() { throw Error('Unexpected deposit receipt in a send'); }
    export function minedTxStatus() {
      // Preserve evidence across reload even if the caller catches the error.
      sessionStorage.statusCalls = Number(sessionStorage.statusCalls || 0) + 1;
      throw Error('Unexpected transaction status in a send');
    }
    const short = 'test-wallet', leaf = '12'.repeat(32);
    let scannedId;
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
            // A leader receipt and the wallet's scan are separate events.
            if (status === 'landed') window.scan = () => { scannedId = pending.id; };
            resolve({ id: pending.id, pending, receipt: { id: pending.id, status } });
          };
        });
      },
      async pending({ onStage }) {
        if (scannedId) onStage('landed', { id: scannedId, kind: 'send', seen: true, scannedSend: true });
        return [];
      },
      async balances() { return { 1: scannedId || window.result === 'landed' ? '59900100' : '100000000' }; },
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
  const ctx = await offlineContext(browser, width, { mocks });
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
    await status.filter({ hasText: /Enter a tacit2: address.*Ethereum \(0x\) address/ }).waitFor();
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
    await progress.filter({ hasText: outcome === 'landed' ? /^Landing$/ : /^Not accepted$/ }).waitFor();
    assert.equal(await balance.innerText(), '1');
    if (outcome === 'landed') await page.evaluate(() => window.scan());
    await page.click('[data-v2-refresh]');
    await progress.filter({ hasText: outcome === 'landed' ? /^Landed$/ : /^Not accepted$/ }).waitFor();
  } else {
    const row = page.locator('#sfc-acts > li');
    const wait = state => page.locator(`#sfc-acts > li[data-state="${state}"]`).waitFor();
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
  assert.equal(await page.evaluate(() => Number(sessionStorage.statusCalls || 0)), 0,
    'unexpected transaction status read');
  assert.deepEqual(errors, []);
  await ctx.close();
  console.log(width, full ? 'wallet' : 'card', withdraw ? 'withdraw' : 'send', outcome);
}

const browser = await launchChrome();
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
