// Offline, with Chrome and playwright-core. PLAYWRIGHT=/path/to/playwright-core node tests/starfish-move-recovery.browser.mjs
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT || 'playwright-core');
const browser = await chromium.launch({ channel: 'chrome' });
const origin = 'https://move.test';
const root = new URL('../dapp/', import.meta.url);
const context = await browser.newContext({ serviceWorkers: 'block' });
context.setDefaultTimeout(8000);
const errors = [];
const calls = [];
try {
  // No server, network, wallet extension or funded account.
  await context.routeWebSocket('**/*', socket => socket.close());
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === origin && url.pathname === '/') {
      return route.fulfill({ contentType: 'text/html', body: '<main></main>' });
    }
    if (url.origin === origin && /\.(js|wasm)$/.test(url.pathname)) {
      const file = new URL('.' + url.pathname, root);
      if (file.href.startsWith(root.href)) return route.fulfill({ path: fileURLToPath(file) });
    }
    errors.push(url.href);
    return route.abort();
  });
  await context.exposeFunction('recordCall', path => calls.push(path));
  await context.addInitScript(() => {
    // Observe actual Web Lock decisions, including a competing tab losing the lock.
    const request = navigator.locks.request.bind(navigator.locks);
    window.decisions = [];
    navigator.locks.request = (name, opts, cb) => request(name, opts, async lock => {
      // Wait for any work the losing tab started before checking for duplicate submissions.
      const result = await cb(lock);
      window.decisions.push([name, !!lock]);
      return result;
    });
    window.addEventListener('DOMContentLoaded', async () => {
      const { mountMove, MOVE_BASE, readRec } = await import('/starfish/wallet/move.js');
      const { __test: w } = await import('/starfish/wallet/starfish-v2-wallet.js');
      const { default: init } = await import('/starfish/wallet/tacit_wallet_v2.js');
      await init();
      const short = 'browser-test', owner = new Uint8Array(20).fill(3);
      const boxAt = async i => '0x' + (i - MOVE_BASE + 1).toString(16).padStart(40, '0');
      const box = await boxAt(MOVE_BASE);
      const phase = () => localStorage.phase;
      const word = n => '0x' + n.toString(16).padStart(64, '0');
      const read = async (_, data) => {
        if (data.startsWith('0x6cc6a48c')) return word(10n ** 16n);
        if (data.startsWith('0x70a08231') && data.endsWith(box.slice(2)) && phase() === 'funded') return word(100n * 10n ** 18n);
        return word(0n);
      };
      w.configure({ read: async () => '0x' + '0'.repeat(128) });
      // Distinct spends let us check that a refused retry drops only its own row.
      const signer = {
        shortAddress: () => short, boxOwner: () => owner,
        completeBox: (_i, _terms, shares, amount) => ({
          owner: () => owner, signature: () => new Uint8Array(65),
          spent: () => ({
            payload: () => Uint8Array.of(localStorage.posted ? 2 : 1),
            body: () => new Uint8Array(32).fill(localStorage.posted ? 2 : 1),
            depositShares: () => shares, depositAmount: () => amount,
          }),
        }),
      };
      window.__tacitV2 = {
        movePollMs: 100,
        routeFetch: async (url, init) => {
          if (url.endsWith('/fee')) return Response.json({ assets: [] });
          if (url.endsWith('/spend')) {
            const id = JSON.parse(init.body).payload.slice(2);
            await recordCall('spend-' + id);
            return Response.json({ id, status: 'queued' });
          }
          if (url.endsWith('/receipt/01')) return Response.json({ status: phase() === 'landed' ? 'landed' : 'queued' });
          throw Error(url);
        },
        moveFetch: async url => {
          if (url.endsWith('/quote')) return Response.json({ ready: true, tip: String(10n ** 18n), relay: '0x' + '66'.repeat(20) });
          if (!url.endsWith('/complete')) throw Error(url);
          await recordCall('complete');
          if (localStorage.posted) return Response.json({ error: 'already being sent' }, { status: 409 });
          localStorage.posted = 'yes';
          return new Promise(() => {}); // reload before the first response
        },
      };
      const wallet = { shortAddress: signer.shortAddress, boxAt, completeBox: (...args) => w.completeBox(signer, ...args) };
      window.rows = () => w.pendingRead(short);
      window.record = () => readRec(short);
      window.reconcile = () => w.reconcilePending(signer);
      const move = mountMove(document.querySelector('main'), {
        wallet: () => wallet, address: () => null, read, getLogs: async () => [],
        rpc: async (_, [a]) => a === box && phase() === 'landed' ? '0x01' : '0x',
      });
      window.emptyBox = () => move.state.used.some(b => b.address === box && b.created && b.held === 0n);
    });
  });
  async function open() {
    const page = await context.newPage();
    page.on('pageerror', e => errors.push(e.message));
    await page.goto(origin);
    return page;
  }
  const first = await open();
  await first.locator('input[name=amount]').fill('100');
  await first.getByText('Move to Starfish', { exact: true }).click();
  await first.getByText('Send from my Tacit wallet').waitFor();
  await first.evaluate(() => { localStorage.phase = 'funded'; });
  await first.waitForFunction(() => localStorage.posted);
  const original = await first.evaluate(() => window.rows());
  assert.equal(original.length, 1);
  assert.equal(original[0].id, '01');
  assert.equal(original[0].reclaim.body, '0x' + '01'.repeat(32));
  const second = await open();
  await second.waitForFunction(() => window.decisions.length);
  assert.deepEqual(await second.evaluate(() => window.decisions), [['tacit-starfish-move:browser-test', false]]);
  assert.deepEqual(calls, ['spend-01', 'complete']);
  await second.close();
  console.log('ok - another tab cannot submit while the first holds the Move lock');

  await first.reload();
  await first.getByText(/already being sent/).waitFor();
  assert.deepEqual(calls, ['spend-01', 'complete', 'spend-02', 'complete']);
  assert.deepEqual(await first.evaluate(() => window.rows()), original);
  assert.equal(await first.evaluate(() => window.record().auto), true);
  console.log('ok - automatic retry after reload gets 409 and preserves the original reclaim');

  await first.evaluate(() => { localStorage.phase = 'landed'; });
  await first.close();
  const reopened = await open();
  // Wait for the empty box itself. The wallet hasn't scanned the deposit yet.
  await reopened.waitForFunction(() => window.emptyBox?.());
  await reopened.getByText('Where is your TAC?', { exact: true }).waitFor();
  assert.equal(await reopened.evaluate(() => window.record()), null);
  assert.deepEqual(await reopened.evaluate(() => window.rows()), original);
  // A leader receipt alone must leave the original proof available until the wallet scans the block.
  const retained = { ...original[0], status: 'landed', receipt: { status: 'landed' } };
  assert.deepEqual(await reopened.evaluate(() => window.reconcile()), [{ ...retained, frozen: false }]);
  assert.deepEqual(await reopened.evaluate(() => window.rows()), [retained]);
  assert.deepEqual(calls, ['spend-01', 'complete', 'spend-02', 'complete']);
  assert.deepEqual(errors, []);
  console.log('ok - reopening detects the emptied box without resubmitting, then the receipt preserves the proof until a wallet scan');
} catch (e) {
  console.error({ errors, calls });
  throw e;
} finally {
  await browser.close();
}
