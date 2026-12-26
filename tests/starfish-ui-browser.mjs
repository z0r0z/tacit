#!/usr/bin/env node
// Signed-out smoke check. Run with installed Chrome and root dependencies:
// node --require ./tools/noweb.cjs tests/starfish-ui-browser.mjs
import assert from 'node:assert/strict';
import { launchChrome, offlineContext, origin } from './lib/starfish-browser.mjs';


async function checkLayout(page, label) {
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth),
    `${page.viewportSize().width}px overflow on ${label}`);
}

async function checkConnect(page, button) {
  await page.locator(button).click();
  for (const name of ['Wallet A', 'Wallet B']) {
    await page.getByRole('button', { name, exact: true }).waitFor();
  }
  await checkLayout(page, 'wallet picker');
}

async function checkCard(page) {
  await page.goto(origin + '/starfish/');
  await page.locator('.sfc-tabs [data-tab="deposit"][aria-selected="true"]').waitFor();
  await checkLayout(page, 'initial card');
  const recipient = page.locator('#sfc-to');
  for (const tab of ['send', 'withdraw', 'receive', 'deposit']) {
    const button = page.locator(`.sfc-tabs [data-tab="${tab}"]`);
    await button.click();
    assert.equal(await button.getAttribute('aria-selected'), 'true', tab);
    const needsRecipient = tab === 'send' || tab === 'withdraw';
    assert.equal(await recipient.isVisible(), needsRecipient, tab);
    if (needsRecipient) {
      assert.match(await recipient.getAttribute('placeholder'), tab === 'send' ? /tacit2:/ : /0x/);
    }
    await checkLayout(page, tab);
  }
  await checkConnect(page, '#sfc-go');
}

async function checkWallet(page) {
  await page.goto(origin + '/starfish/wallet/');
  await page.locator('#card .v2-shell').waitFor();
  await checkLayout(page, 'initial wallet');
  await page.locator('#card [data-v2-mode="send"]').click();
  const recipient = page.locator('#v2-recipient');
  const note = page.locator('#v2-recipient-note');
  for (const [value, guidance] of [
    ['tacit2:' + 'ab'.repeat(32), /privately/i],
    ['invalid', /not an address this page can pay/i],
    ['0x' + '12'.repeat(20), /public/i],
  ]) {
    await recipient.fill(value);
    await note.waitFor();
    assert.match(await note.innerText(), guidance);
    await checkLayout(page, value);
  }
  await page.locator('#card [data-v2-mode="deposit"]').click();
  assert.equal(await recipient.isVisible(), false);
  await checkLayout(page, 'wallet deposit');
  await page.locator('#card [data-v2-mode="send"]').click();
  await recipient.fill('tacit2:' + 'ab'.repeat(32));
  await checkConnect(page, '#card [data-v2-go]');
}

const browser = await launchChrome();
try {
  for (const width of [390, 1280]) {
    const ctx = await offlineContext(browser, width, { reducedMotion: 'no-preference' });
    // Exercise the real chooser without any extension, account or signing request.
    await ctx.addInitScript(() => {
      addEventListener('eip6963:requestProvider', () => {
        for (const name of ['Wallet A', 'Wallet B']) {
          const detail = { info: { uuid: name, name }, provider: {} };
          dispatchEvent(new CustomEvent('eip6963:announceProvider', { detail }));
        }
      });
    });
    const page = await ctx.newPage(), errors = [];
    page.on('pageerror', error => errors.push(String(error)));
    await checkCard(page);
    await checkWallet(page);
    assert.deepEqual(errors, [], `page errors at ${width}px`);
    await ctx.close();
  }
  console.log('starfish UI browser: phone and desktop passed');
} finally {
  await browser.close();
}
