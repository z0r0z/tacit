// Offline regression. Run with PLAYWRIGHT=/path/to/playwright-core CHROMIUM=/path/to/chrome
// node tests/pool-v2-outbound-recovery.browser.mjs.
// Every expected stop must occur before handoff. Retry only after a fresh read.
// Only mock handoffs are observed. No proof, chain settlement, or real wallet.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT || 'playwright-core');
const origin = 'https://outbound.test';
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM || undefined, headless: true, chromiumSandbox: true,
  args: ['--host-resolver-rules=MAP * ~NOTFOUND'],
});

async function mount(page, failure = '') {
  await page.evaluate(async failure => {
    const { idbStore } = await import('/dapp/pool-v2/card.js');
    const { createPoolV2Wallet } = await import('/dapp/pool-v2/wallet.js');
    const { poolKeys } = await import('/dapp/pool-v2/keys.js');
    const { decodeTxCall } = await import('/dapp/pool-v2/abi.js');
    const { fakeChain, stubProve, stubRelay, RELAYER, ETH } = await import('/tests/wallet-audit/harness.mjs');
    const at = { chainId: 11155111n, pool: '0x' + '79'.repeat(20) };
    const root = new Uint8Array(32).fill(5);
    const keys = poolKeys(root, at);
    const to = poolKeys(new Uint8Array(32).fill(8), at).address;
    const chain = fakeChain();
    chain.shield(5n, 100n, keys.depositInner(0));
    chain.shield(6n, 500n, keys.depositInner(1));
    chain.head = 8n;
    const db = idbStore('tacit-pool-v2', 'scan');
    const faults = [];
    window.faults = faults;
    let journalName;
    // Inspect only this synthetic fixture's sealed v1 journal. Compare actual
    // input membership before and after the peer writes, not ciphertext sizes.
    window.journalInputs = async () => {
      const { prf } = await import('/dapp/pool-v2/memo.js');
      const key = await crypto.subtle.importKey('raw', prf(keys.cache, 'tacit-pool-v2-tied-seal'), 'AES-GCM', false, ['decrypt']);
      const b = await db.get(journalName);
      const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b.subarray(0, 12) }, key, b.subarray(12));
      const j = JSON.parse(new TextDecoder().decode(plain));
      if (j.v !== 1) throw Error('unexpected journal version');
      return j.tied.flatMap(g => g.nfs);
    };
    const scanStore = {};
    for (const op of ['get','set']) {
      scanStore[op] = async (name, ...args) => {
        if (name.startsWith('pool-v2-tied:')) journalName = name;
        if (op === failure && name.startsWith('pool-v2-tied:')) {
          faults.push(op);
          throw new DOMException('synthetic journal failure', op === 'get' ? 'SecurityError' : 'QuotaExceededError');
        }
        return db[op](name, ...args);
      };
    }
    let fee, mode, warned, lastTx;
    const relay = {
      quote: async () => stubRelay({ fee }).quote(),
      submit: async ({ data }) => {
        lastTx = decodeTxCall(data).tx;
        const inputs = lastTx.nf.filter(n => n !== 0n).map(String);
        // Record acceptance outside the page so closing or reloading it cannot erase the observation.
        await window.handoff({ inputs, warned, faults: [...faults] });
        if (mode === 'hold') {
          window.awaitingReply = true;
          return new Promise(() => {});
        }
        if (mode === 'lost') throw new TypeError('synthetic lost response');
        return { id: 'fixture', state: 'queued' };
      },
    };
    const wallet = createPoolV2Wallet({
      ...at, root, deployBlock: 3n, rpc: chain.rpc, relay, prove: stubProve,
      relayers: [RELAYER], layout: 'bls', scanStore,
      confirm: async info => {
        warned = info.inFlight === true;
        if (mode === 'barrier') await window.meet();
        return mode !== 'cancel';
      },
    });
    await wallet.sync();
    if (wallet.balance(ETH) !== 600n) throw Error('unexpected opening balance');
    window.observePayment = async () => {
      chain.transact(9n, lastTx);
      chain.head = 10n;
      await wallet.sync();
      return wallet.balance(ETH) === 500n;
    };
    window.shortScan = async () => {
      chain.head = 4n;
      await wallet.rescan();
      return wallet.balance(ETH) === 0n;
    };
    window.pay = async (price, action) => {
      fee = BigInt(price);
      mode = action;
      warned = undefined;
      try {
        await wallet.send({ to, asset: ETH, units: 90n });
        return 'queued';
      } catch (e) {
        if (e.paymentSettling === true) return 'settling';
        if (e.journalBlocked === true) return 'blocked';
        if (action === 'lost' && e.message === 'synthetic lost response') return 'lost';
        if (action === 'cancel' && e.cancelled) return 'cancelled';
        throw e;
      }
    };
  }, failure);
}


async function scenario(name, run) {
  const context = await browser.newContext({ serviceWorkers: 'block' });
  const events = [], errors = [];
  let arrivals = 0, release;
  const barrier = new Promise(resolve => { release = resolve; });
  let timer;
  try {
    await context.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.origin === origin && url.pathname === '/') {
        return route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>offline</title>' });
      }
      if (url.origin === origin && /^\/(dapp\/pool-v2\/[\w-]+\.js|dapp\/evm-tx\.js|dapp\/vendor\/tacit-(deps|pq)\.min\.js|tests\/wallet-audit\/harness\.mjs)$/.test(url.pathname)) {
        return route.fulfill({ contentType: 'text/javascript', body: await readFile(new URL('..' + url.pathname, import.meta.url)) });
      }
      errors.push('unexpected request');
      return route.abort();
    });
    await context.exposeBinding('handoff', (_, event) => { events.push(event); });
    await context.exposeBinding('meet', async () => {
      if (++arrivals === 2) release();
      await barrier;
    });
    const open = async failure => {
      const page = await context.newPage();
      page.on('pageerror', e => errors.push(e.message));
      await page.goto(origin);
      await mount(page, failure);
      return page;
    };
    const limit = new Promise((_, reject) => { timer = setTimeout(() => reject(Error('scenario timed out')), 15000); });
    const expected = await Promise.race([run(open, events), limit]);
    assert.deepEqual(errors, []);
    if (expected === 'concurrent') assert.equal(arrivals, 2);
    assert.equal(events.length, 2);
    for (const event of events) {
      assert.equal(typeof event.warned, 'boolean');
      assert.ok(event.inputs.length && event.inputs.every(n => BigInt(n) > 0n));
    }
    const overlap = events[0].inputs.some(n => events[1].inputs.includes(n));
    assert.equal(events[0].warned, false, name);
    assert.equal(events[1].warned, expected === 'second', name);
    if (expected !== 'second') assert.ok(overlap, name);
    console.log('ok -', name);
  } finally {
    clearTimeout(timer);
    release();
    await context.close();
  }
}
const pay = (page, fee, action = 'queue') => page.evaluate(([f, a]) => window.pay(f, a), [fee, action]);
try {
  await scenario('same tab warns before an additional payment', async (open, events) => {
    const a = await open();
    assert.equal(await pay(a, 10, 'cancel'), 'cancelled');
    assert.equal(events.length, 0);
    await pay(a, 10);
    await pay(a, 12);
    return 'second';
  });
  for (const mode of ['queue', 'lost']) {
    await scenario('reload after ' + mode, async open => {
      const a = await open();
      assert.equal(await pay(a, 10, mode), mode === 'lost' ? 'lost' : 'queued');
      await a.reload();
      await mount(a);
      await pay(a, 12);
      return 'retry';
    });
  }
  for (const action of ['reload', 'close']) {
    await scenario(action + ' during unanswered submit', async (open, events) => {
      const a = await open();
      await a.evaluate(() => {
        window.pay(10, 'hold').then(() => { throw Error('unexpected relay reply'); });
      });
      await a.waitForFunction(() => window.awaitingReply === true, null, { timeout: 5000 });
      assert.equal(events.length, 1);
      if (action === 'reload') {
        await a.reload();
        await mount(a);
        await pay(a, 12);
      } else {
        await a.close();
        await pay(await open(), 12);
      }
      return 'retry';
    });
  }
  for (const op of ['get', 'set']) {
    await scenario('journal ' + op + ' failure across reload', async (open, events) => {
      const a = await open(op === 'set' ? op : '');
      if (op === 'set') {
        assert.equal(await pay(a, 10), 'blocked');
        assert.equal(events.length, 0);
      } else {
        assert.equal(await pay(a, 10, 'lost'), 'lost');
        await a.reload();
        await mount(a, 'get');
        assert.equal(await pay(a, 12), 'blocked');
        assert.equal(events.length, 1);
      }
      const faults = await a.evaluate(() => window.faults);
      assert.ok(faults.length > 0 && faults.every(f => f === op));
      await a.reload();
      await mount(a);
      if (op === 'set') {
        assert.equal(await pay(a, 10, 'lost'), 'lost');
        await a.reload();
        await mount(a);
      }
      assert.equal(await pay(a, 12), 'queued');
      return 'retry';
    });
  }
  await scenario('observed payment disappears across reload', async (open, events) => {
    const a = await open();
    assert.equal(await pay(a, 10), 'queued');
    assert.equal(await a.evaluate(() => window.observePayment()), true);
    assert.equal(await pay(a, 12), 'settling');
    assert.equal(events.length, 1);
    // A new fixture has the original deposits but no payment in block 9.
    await a.reload();
    await mount(a);
    assert.equal(await pay(a, 12), 'queued');
    return 'retry';
  });
  await scenario('lagging rescan and reload after lost response', async open => {
    const a = await open();
    assert.equal(await pay(a, 10, 'lost'), 'lost');
    const before = await a.evaluate(() => window.journalInputs());
    assert.ok(before.length > 0);
    assert.equal(await a.evaluate(() => window.shortScan()), true);
    assert.deepEqual(await a.evaluate(() => window.journalInputs()), before);
    await a.reload();
    await mount(a);
    assert.equal(await pay(a, 12), 'queued');
    return 'retry';
  });
  await scenario('peer opened after lost response', async open => {
    const a = await open();
    assert.equal(await pay(a, 10, 'lost'), 'lost');
    const b = await open();
    await pay(b, 12);
    return 'retry';
  });
  await scenario('previously opened peer tab', async (open, events) => {
    const a = await open(), b = await open();
    assert.equal(await pay(a, 10, 'lost'), 'lost');
    const before = await a.evaluate(() => window.journalInputs());
    assert.ok(events[0].inputs.every(n => before.includes(n)));
    assert.equal(await pay(b, 12), 'blocked');
    assert.equal(events.length, 1);
    assert.deepEqual(await a.evaluate(() => window.journalInputs()), before);
    await b.reload();
    await mount(b);
    assert.equal(await pay(b, 12), 'queued');
    return 'retry';
  });
  await scenario('overlapping confirmations', async (open, events) => {
    const a = await open(), b = await open();
    const results = await Promise.all([pay(a, 10, 'barrier'), pay(b, 12, 'barrier')]);
    assert.deepEqual([...results].sort(), ['blocked', 'queued']);
    assert.equal(events.length, 1);
    const retry = await open();
    assert.equal(await pay(retry, results[0] === 'blocked' ? 10 : 12), 'queued');
    return 'concurrent';
  });
} finally {
  await browser.close();
}
