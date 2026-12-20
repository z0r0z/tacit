#!/usr/bin/env node
// node --require ./tools/noweb.cjs tests/starfish-receive.browser.mjs
// Drive the real Receive card and box-complete.js up to the wallet handoff.
// Each attempt sees the same funded box. No proof, signing or broadcast.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT || 'playwright-core');
const origin = 'https://starfish.test';
const dapp = fileURLToPath(new URL('../dapp/', import.meta.url));
const relay = '0x' + '66'.repeat(20);
const symbols = ['ETH', 'TAC', 'DAI', 'wstETH'];
const one = 10n ** 18n, normal = one / 100n, limit = one / 20n;

const mocks = {
  '/starfish/tracker.js': '',
  '/starfish/glyphs.js': '',
  '/json-rpc.js': `
    export const jsonRpc = () => async (method, [arg]) => {
      const { asset, box, token, held } = window.fixture;
      if (method === 'eth_getBalance' && asset === 1 && arg === box) return held;
      if (method === 'eth_call' && asset !== 1) {
        if (arg.data === '0xbae667bc' + asset.toString(16).padStart(64, '0')) return token;
        if (arg.to === token && arg.data === '0x70a08231' + box.slice(2).padStart(64, '0')) return held;
      }
      return '0';
    };`,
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
  '/starfish/wallet/tornado.js': 'export async function ethRoom() { return window.fixture.room; }',
  '/starfish/wallet/move.js': `
    export async function relayQuote(path) {
      const { trace, tip } = window.fixture;
      trace.push(path);
      if (tip === null) throw Error('Relay offline');
      return { relay: '${relay}', tip };
    }
    export async function relaySubmit(data, { onSent }) {
      window.fixture.trace.push(data);
      onSent();
      return '0x' + '11'.repeat(32);
    }`,
  '/starfish/wallet/starfish-v2-wallet.js': `
    export function configureV2Wallet() {}
    const wallet = {
      view: async () => ({ balances: {}, rows: [] }),
      shortAddress: async () => 'fixture',
      newBox: async asset => {
        const { box, legacy } = window.fixture;
        const record = { v: 1, address: box, asset, index: 17 };
        localStorage.setItem('tacit-v2-box:fixture:' + asset, legacy ? box : JSON.stringify(record));
        return box;
      },
      async completeBox(index, asset, units, { refund, tip, tipTo, submit }) {
        window.fixture.trace.push({ index, asset, units, refund, tip, tipTo });
        if (submit) await submit('0x1234');
        return {};
      },
    };
    window.__tacitV2Wallet = { forRoot: () => wallet };`,
};

async function journey(browser, width, asset, legacy) {
  const symbol = symbols[asset - 1], phone = width === 390;
  const box = '0x' + String(asset).repeat(40);
  const quote = '/starfish-move/quote' + ['-eth', '', '-dai', '-wsteth'][asset - 1];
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
  await ctx.addInitScript(({ asset, box, legacy }) => {
    const assets = [{ asset, pool: '0', shares: '0', tip: '99900' }];
    window.__tacitV2 = { routeFetch: async url => Response.json(url.endsWith('/fee') ? { assets } : {}) };
    window.fixture = { asset, box, legacy, token: '0x' + 'cd'.repeat(20), held: 0n, trace: [] };
  }, { asset, box, legacy });
  const page = await ctx.newPage(), errors = [], dialogs = [];
  let accept = false;
  page.on('pageerror', error => errors.push(error.message));
  page.on('dialog', async dialog => {
    dialogs.push(dialog.message());
    if (accept) await dialog.accept();
    else await dialog.dismiss();
  });
  await page.goto(origin + '/starfish/');
  const go = page.locator('#sfc-go'), self = page.locator('#sfc-box-self');
  const trace = () => page.evaluate(() => window.fixture.trace.splice(0));
  async function press(button = go) {
    await button.click();
    await page.locator('#sfc-go:enabled').waitFor();
  }
  await press();
  await page.locator('#sfc-bal').waitFor();
  await page.click('#sfc-coin');
  await page.click(`#sfc-menu [data-asset="${symbol.toLowerCase()}"]`);
  await page.click('[data-tab="receive"]');
  await press();
  assert.equal(await page.innerText('#sfc-box-addr'), box);
  await press();
  assert.match(await page.innerText('#sfc-say'), /Nothing has arrived/);
  assert.equal(await self.isVisible(), false);

  await page.evaluate(held => { window.fixture.held = held; }, one);
  await press();
  assert.equal(await page.innerText('#sfc-box-has'), '1 ' + symbol + ' arrived');
  await self.waitFor();
  const preview = await page.locator('#sfc-line').filter({ hasText: 'private value' }).innerText();
  assert.ok(preview.includes('0.995503 ' + symbol + ' private value before any relay tip'), preview);
  assert.ok(preview.includes('Node fee 0.000999 ' + symbol), preview);
  assert.deepEqual(await trace(), []);
  assert.deepEqual(dialogs, []);

  // A null tip simulates a failed quote. Self completion must skip the quote.
  async function attempt({ tip = normal, room = null, explicit = false, yes = false, prompt, stop, units }) {
    accept = yes;
    await page.evaluate(options => Object.assign(window.fixture, options), { tip, room });
    await press(explicit ? self : go);
    const calls = await trace();
    if (!explicit && !legacy) assert.equal(calls.shift(), quote);
    assert.equal(dialogs.length, prompt ? 1 : 0);
    if (prompt) {
      const text = dialogs.pop();
      assert.match(text, prompt);
      if (explicit || tip === null) {
        assert.match(text, /pays its gas/);
        assert.match(text, /address shows on this deposit/);
        assert.match(text, /Waiting for the relay keeps it private/);
      }
    }
    if (stop) assert.match(await page.innerText('#sfc-say'), stop);
    const expected = [];
    if (units) {
      const wallet = explicit || tip === null;
      expected.push({ index: 17, asset, units, refund: box, tip: wallet ? undefined : tip, tipTo: wallet ? undefined : relay });
      if (!wallet) expected.push('0x1234');
    }
    assert.deepEqual(calls, expected);
  }

  if (legacy) {
    // An old plain-address record has no index. Neither control may guess one.
    await attempt({});
    await attempt({ explicit: true });
  } else {
    await attempt({ tip: one, stop: /relay takes/ });
    if (asset === 1) {
      await attempt({ room: one / 2n, stop: /room for 0.5 ETH/ });
      await attempt({ explicit: true, room: one / 2n, stop: /room for 0.5 ETH/ });
    }
    await attempt({ tip: limit, units: 95_000_000n });
    const high = { tip: limit + 1n, prompt: /Gas is high/ };
    await attempt({ ...high, stop: /stays in your box/ });
    await attempt({ ...high, yes: true, units: 94_999_999n });
    for (const route of [{ tip: null, prompt: /Relay offline/ }, { explicit: true, prompt: /You chose/ }]) {
      await attempt({ ...route, stop: /stays in your box/ });
      await attempt({ ...route, yes: true, units: 100_000_000n });
      await attempt({ units: 99_000_000n }); // Previous consent never makes the wallet the default.
    }
  }
  assert.deepEqual(errors, []);
  await ctx.close();
  console.log(width, symbol, legacy ? 'legacy index absent' : 'receive');
}

const browser = await chromium.launch({ channel: process.env.CHANNEL || 'chrome' });
try {
  for (const width of [390, 1280]) {
    for (const asset of [1, 2, 3, 4]) {
      await journey(browser, width, asset, false);
      await journey(browser, width, asset, true);
    }
  }
} finally {
  await browser.close();
}
