// PLAYWRIGHT=/absolute/path/to/playwright-core CHROMIUM=/path/to/chrome node tests/pool-v2-shield-recovery.browser.mjs
// The browser uses a fresh profile. All page requests are fulfilled in memory or refused.
// No server, wallet extension, artifacts, Anvil, proof or live RPC is needed.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT || 'playwright-core');
const origin = 'https://shield.test';
const hash = '0x' + 'ef'.repeat(32);
const pool = '0x' + '77'.repeat(20);
const from = '0x' + 'aa'.repeat(20);
const html = '<!doctype html><meta charset="utf-8"><main></main>';
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM || undefined, headless: true, chromiumSandbox: true,
  // Page interception does not cover Chromium's own background services.
  args: ['--host-resolver-rules=MAP * ~NOTFOUND'],
});

async function mount(page) {
  await page.evaluate(async ({ hash, from, pool }) => {
    const { mountPoolV2Card } = await import('/dapp/pool-v2/card.js');
    const { SEL } = await import('/dapp/pool-v2/abi.js');
    const { fakeChain } = await import('/tests/wallet-audit/harness.mjs');
    const chain = fakeChain();
    const provider = {
      async request({ method, params }) {
        if (method === 'eth_chainId') return '0x1';
        if (method === 'eth_accounts' || method === 'eth_requestAccounts') return [from];
        // the alpha card reads the pool balance before a mainnet shield: an empty pool
        if (method === 'eth_getBalance') return '0x0';
        const reserved = method === 'eth_sendTransaction' && !!localStorage.getItem(window.journal);
        const mode = await window.providerCall(method, params, reserved);
        if (method === 'eth_sendTransaction') {
          if (mode === 'hold') { window.approvalOpen = true; return new Promise(() => {}); }
          if (mode === 'lost') throw Error('provider disconnected');
          if (mode === 'quota-after') window.denyJournal();
          return hash;
        }
        if (method === 'eth_getTransactionReceipt') {
          if (mode === 'pending') return null;
          if (mode === 'poll') {
            window.checkingReceipt = true;
            return new Promise(() => {});
          }
          if (mode !== 'mined') throw Error('receipt unavailable');
          return { from, to: pool, transactionHash: hash, blockHash: '0x' + 'cc'.repeat(32), status: '0x1' };
        }
        throw Error(method);
      },
    };
    // Inject only journal write failures. Reads, other keys and peer tabs stay native.
    window.denyJournal = () => {
      const write = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        if (key === window.journal) throw new DOMException('quota', 'QuotaExceededError');
        return write.call(this, key, value);
      };
    };
    const card = mountPoolV2Card(document.querySelector('main'), {
      config: { chainId: 1, pool, layout: 'bls', api: 'mock' },
      snarkjs: {},
      getRoot: () => new Uint8Array(32).fill(5),
      getProvider: () => provider,
      fetchRpc: async (_, init) => {
        const { method, params } = JSON.parse(init.body);
        const result = params[0]?.data?.startsWith('0x' + SEL.unitOf)
          ? '0x' + (10n ** 10n).toString(16).padStart(64, '0')
          : await chain.rpc(method, params);
        return { json: async () => ({ result }) };
      },
    });
    window.journal = card.wallet().shieldHistory.name;
  }, { hash, from, pool });
  await ready(page);
  assert.equal(await field(page, 'status').textContent(), '');
}

const field = (page, name) => page.locator('[data-pv2="' + name + '"]');
const ready = page => page.waitForSelector('#pv2-sa + button:enabled');
const marker = page => page.evaluate(() => localStorage.getItem(window.journal));
async function submit(page) {
  await page.fill('#pv2-sa', '0.01');
  await field(page, 'shield').locator('button').click();
}
async function status(page, expected) {
  await ready(page);
  assert.match(await field(page, 'status').textContent(), expected);
}
async function scenario(name, test) {
  const ctx = await browser.newContext({ serviceWorkers: 'block' });
  ctx.setDefaultTimeout(8000);
  const errors = [];
  const sim = { mode: 'lost', sends: [], receipts: [] };
  try {
    await ctx.route('**/*', async route => {
      const url = new URL(route.request().url());
      const path = url.pathname;
      if (url.origin === origin && path === '/') return route.fulfill({ contentType: 'text/html', body: html });
      if (url.origin === origin && /^\/(dapp\/pool-v2\/[\w-]+\.js|dapp\/evm-tx\.js|dapp\/vendor\/tacit-(deps|pq)\.min\.js|tests\/wallet-audit\/harness\.mjs)$/.test(path)) {
        return route.fulfill({ contentType: 'text/javascript', body: await readFile(new URL('..' + path, import.meta.url)) });
      }
      errors.push(url.href);
      await route.abort();
    });
    await ctx.exposeBinding('providerCall', (_, method, params, reserved) => {
      if (method === 'eth_sendTransaction' && !reserved) errors.push('handoff without reservation');
      if (method === 'eth_sendTransaction') sim.sends.push(params[0]);
      else if (method === 'eth_getTransactionReceipt') sim.receipts.push(params);
      else errors.push(method);
      return sim.mode;
    });
    const open = async () => {
      const page = await ctx.newPage();
      page.on('pageerror', e => errors.push(e.message));
      await page.goto(origin);
      await mount(page);
      return page;
    };
    await test(sim, open);
    for (const tx of sim.sends) {
      assert.equal(tx.from, from);
      assert.equal(tx.to, pool);
      assert.equal(BigInt(tx.value), 10n ** 16n);
    }
    assert.deepEqual(errors, []);
    console.log('ok -', name);
  } finally {
    await ctx.close();
  }
}

try {
  await scenario('simultaneous submissions in two tabs reach the provider once', async (sim, open) => {
    const a = await open(), b = await open();
    sim.mode = 'hold';
    await Promise.all([submit(a), submit(b)]);
    await Promise.all([a, b].map(page => page.waitForFunction(() =>
      window.approvalOpen || document.querySelector('[data-pv2="status"]').textContent.includes('Another tab'))));
    const winners = await Promise.all([a, b].map(page => page.evaluate(() => !!window.approvalOpen)));
    assert.equal(winners.filter(Boolean).length, 1);
    await status(winners[0] ? b : a, /Another tab/);
    assert.equal(sim.sends.length, 1);
    assert.equal(await marker(a), await marker(b));
  });

  for (const action of ['close', 'reload']) {
    await scenario(action + ' during approval preserves the reservation across tabs', async (sim, open) => {
      const a = await open(), b = await open();
      sim.mode = 'hold';
      await submit(a);
      await a.waitForFunction(async () => window.approvalOpen && (await navigator.locks.query()).held.some(l => l.name === window.journal));
      await field(a, 'previous').waitFor();
      assert.ok(await marker(b));
      await submit(b);
      await status(b, /Another tab/);
      assert.equal(sim.sends.length, 1);
      if (action === 'close') await a.close();
      else {
        await a.reload();
        await mount(a);
        assert.match(await field(a, 'detail').textContent(), /No transaction hash/);
      }
      await b.waitForFunction(async () => !(await navigator.locks.query()).held.some(l => l.name === window.journal));
      sim.mode = 'lost';
      await submit(b);
      await status(b, /outcome unknown/);
      assert.equal(sim.sends.length, 1);
    });
  }

  for (const outcome of ['poll', 'unknown']) {
    await scenario('reload after receipt ' + outcome + ' reconciles without another send', async (sim, open) => {
      const page = await open();
      sim.mode = outcome;
      await submit(page);
      if (outcome === 'poll') await page.waitForFunction(() => window.checkingReceipt);
      else await status(page, /outcome unknown/);
      assert.ok(!(await marker(page)).includes(hash.slice(2)));
      // Read the actual scan record, not just the database name.
      const cached = await page.evaluate(() => new Promise((resolve, reject) => {
        const request = indexedDB.open('tacit-pool-v2');
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result;
          try {
            const cursor = db.transaction('scan').objectStore('scan').openCursor(IDBKeyRange.lowerBound('pool-v2-scan:'));
            cursor.onerror = () => reject(cursor.error);
            cursor.onsuccess = () => resolve(cursor.result?.key.startsWith('pool-v2-scan:') &&
              cursor.result.value instanceof Uint8Array && cursor.result.value.length > 28);
          } catch (e) { reject(e); } finally { db.close(); }
        };
      }));
      assert.equal(cached, true);
      await page.reload();
      await mount(page);
      assert.ok((await field(page, 'detail').textContent()).includes(hash));
      sim.mode = 'mined';
      await field(page, 'check').click();
      await status(page, /Shielded 0.01 ETH/);
      assert.equal(await marker(page), null);
      assert.deepEqual(sim.receipts, [[hash], [hash]]);
      assert.equal(sim.sends.length, 1);
    });
  }

  await scenario('pending check uses the in-tab hash after a failed hash write', async (sim, open) => {
    const page = await open();
    sim.mode = 'quota-after';
    await submit(page);
    await status(page, /Save the transaction hash/);
    const prior = await marker(page);
    assert.ok(prior);
    sim.mode = 'pending';
    await field(page, 'check').click();
    await status(page, /pending or not yet visible/);
    assert.equal(await marker(page), prior);
    assert.deepEqual(sim.receipts, [[hash]]);
    sim.mode = 'mined';
    await field(page, 'check').click();
    await status(page, /Shielded 0\.01 ETH/);
    assert.equal(await marker(page), null);
    assert.deepEqual(sim.receipts, [[hash], [hash]]);
    assert.equal(sim.sends.length, 1);
  });

  await scenario('a failed IndexedDB open cannot hide a pending shield on reload', async (sim, open) => {
    const page = await open();
    await submit(page);
    await status(page, /outcome unknown/);
    const prior = await marker(page);
    assert.ok(prior);
    await page.reload();
    await page.evaluate(() => {
      window.scanFailures = 0;
      const openDB = IDBFactory.prototype.open;
      IDBFactory.prototype.open = function (name, ...args) {
        if (name !== 'tacit-pool-v2') return openDB.call(this, name, ...args);
        window.scanFailures++;
        throw new DOMException('blocked', 'SecurityError');
      };
    });
    await mount(page);
    assert.ok(await page.evaluate(() => window.scanFailures > 0));
    assert.match(await field(page, 'detail').textContent(), /No transaction hash/);
    await submit(page);
    await status(page, /outcome unknown/);
    assert.equal(await marker(page), prior);
    assert.equal(sim.sends.length, 1);
  });

  await scenario('journal write failures before and after handoff', async (sim, open) => {
    const page = await open();
    await page.evaluate(() => window.denyJournal());
    await submit(page);
    await status(page, /Cannot read or save shield history/);
    assert.equal(sim.sends.length, 0);
    await page.reload();
    await mount(page);
    sim.mode = 'quota-after';
    await submit(page);
    await status(page, /Save the transaction hash/);
    assert.ok((await field(page, 'detail').textContent()).includes(hash));
    await page.reload();
    await mount(page);
    assert.match(await field(page, 'detail').textContent(), /No transaction hash/);
    await submit(page);
    await status(page, /outcome unknown/);
    assert.equal(sim.sends.length, 1);
  });

  await scenario('a stale acknowledgement cannot clear a newer reservation', async (sim, open) => {
    const a = await open(), b = await open();
    await submit(a);
    await status(a, /outcome unknown/);
    await field(b, 'refresh').click();
    await field(b, 'ack').click();
    await field(b, 'clear').waitFor();
    const first = await marker(b);
    await field(a, 'ack').click();
    await field(a, 'clear').click();
    await status(a, /Warning cleared/);
    await submit(a);
    await status(a, /outcome unknown/);
    const next = await marker(a);
    assert.ok(next && next !== first);
    await field(b, 'clear').click();
    await status(b, /Review the current warning/);
    assert.equal(await marker(b), next);
    assert.equal(sim.sends.length, 2);
  });
} finally {
  await browser.close();
}
