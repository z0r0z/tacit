// The Starfish wallet adapter after a start that failed: the next ask makes a fresh one, so a visitor whose first read of the chain failed (a dropped connection,
// two of three endpoints down) is not left with a wallet that answers every call with the same old error until the tab is reloaded. The real wasm, stubbed chain reads.
//   node --test tests/starfish-wallet-retry.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { readFileSync } from 'node:fs';

const DAPP = new URL('../dapp/', import.meta.url).href;
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, next) {
  if (s.startsWith('/') && s.includes('?cb=')) return { url: new URL('.' + s.split('?')[0], ${JSON.stringify(DAPP)}).href, format: 'module', shortCircuit: true };
  const r = await next(s, c);
  return r.url.startsWith(${JSON.stringify(DAPP)}) && r.url.endsWith('.js') ? { ...r, format: 'module' } : r;
}`));
const glue = await import('../dapp/starfish/wallet/tacit_wallet_v2.js');
glue.initSync({ module: readFileSync(new URL('../dapp/starfish/wallet/tacit_wallet_v2_bg.wasm', import.meta.url)) });
const { configureV2Wallet, v2WalletFactory } = await import('../dapp/starfish/wallet/starfish-v2-wallet.js');

const addr = (b) => '0x' + b.repeat(20);
const word = '0x' + '00'.repeat(12) + '11'.repeat(20);

test('a wallet that could not start is made again on the next ask, and works once the chain answers', async () => {
  let failing = true, reads = 0;
  configureV2Wallet({
    chainId: 1,
    owner: () => addr('bb'),
    contracts: { chain: addr('aa'), zap: addr('a1'), boxes: addr('a2'), registry: addr('a3'), tac: null, switchedTac: null, dai: null, wsteth: null, boxHash: null },
    read: async () => { reads++; if (failing) throw new Error('the connection dropped'); return word; },
  });
  const factory = v2WalletFactory(), root = new Uint8Array(32).fill(7);
  const first = factory.forRoot(root);
  assert.equal(factory.forRoot(root), first, 'while it is starting, everyone gets the same one');
  await assert.rejects(first.address(), /connection dropped/);
  await new Promise((r) => setImmediate(r));
  failing = false;
  const second = factory.forRoot(root);
  assert.notEqual(second, first, 'a failed start is not handed out again');
  const mine = await second.address();
  assert.ok(typeof mine === 'string' && mine.length > 10, 'the fresh wallet has an address');
  assert.equal(factory.forRoot(root), second, 'and once it has started it is the one kept');
  assert.ok(reads > 0);
});

// The factory discards a failed adapter. This is still the same sign-in.
// Drive the retry timers without another sign-in. Ordinary redraws cannot skip the backoff.
// The real factory caches a successful start per root across tests.
for (const [leaderDown, key, switchVia] of [[true, 8], [false, 9], [true, 10, 'render'], [false, 12, 'refresh']]) {
  const title = switchVia ? 'a new wallet skips the previous 30 second wait on ' + switchVia
    : 'the wallet retries a failed start even when the leader is ' + (leaderDown ? 'down' : 'up');
  test(title, async (t) => {
    const { createV2Ui } = await import('../dapp/starfish/wallet/starfish-v2.js');
    const timers = [], requests = [], starts = new Set();
    let down = true, now = Date.now();
    const timeout = globalThis.setTimeout, clear = globalThis.clearTimeout, clock = Date.now, node = globalThis.__tacitV2, storage = globalThis.localStorage;
    t.after(() => {
      globalThis.setTimeout = timeout;
      globalThis.clearTimeout = clear;
      Date.now = clock;
      globalThis.__tacitV2 = node;
      globalThis.localStorage = storage;
    });
    Date.now = () => now;
    globalThis.clearTimeout = timer => {
      const i = timers.indexOf(timer);
      if (i === -1) return clear(timer);
      timers.splice(i, 1);
    };
    globalThis.setTimeout = (fn, ms, ...args) => {
      if (![3050, 6050, 12050, 24050, 30050].includes(ms)) return timeout(fn, ms, ...args);
      const timer = { fn, ms, unref() {} };
      timers.push(timer);
      return timer;
    };
    globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
    globalThis.__tacitV2 = { enabled: true, routeFetch: async (url, init) => {
      requests.push(init.method || 'GET');
      if (down && leaderDown) throw new Error('leader down');
      const data = url.endsWith('/state') ? { height: 0 } : url.endsWith('/deposits') ? { deposits: [] }
        : url.endsWith('/fee') ? { assets: [{ asset: 1, fee: '1', cap: '100', pool: '2' }] } : {};
      return { ok: true, json: async () => data };
    } };
    configureV2Wallet({
      chainId: 1, owner: () => addr('bb'),
      contracts: { chain: addr('aa'), zap: addr('a1'), boxes: addr('a2'), registry: addr('a3'), tac: null, switchedTac: null, dai: null, wsteth: null, boxHash: null },
      read: async (_, data) => {
        if (down) throw new Error('chain down');
        return data.startsWith('0xb5217bb4') ? '0x' + '0'.repeat(128) : word;
      },
    });
    const real = v2WalletFactory(), session = { v2Root: new Uint8Array(32).fill(key) };
    const factory = { forRoot(key) {
      const w = real.forRoot(key);
      starts.add(w);
      return w;
    } };
    const root = { innerHTML: '', querySelector: () => null, addEventListener() {} };
    const account = { innerHTML: '' };
    const accountRoot = { querySelector: () => account, addEventListener() {} };
    const getWallet = () => {
      if (!switchVia) return session;
      const view = session.v2Root.slice();
      return { v2Root: switchVia === 'refresh' ? view.buffer : view };
    };
    const ui = createV2Ui({ getWallet, getBinding: () => factory });
    ui.render({ root, accountRoot });
    await ui.refresh();
    const delays = [3050, 6050, 12050, 24050, 30050, 30050];
    for (const [i, delay] of delays.entries()) {
      assert.deepEqual(timers.map(t => t.ms), [delay], 'one bounded retry');
      if (i === 0) ui.render();
      assert.equal(starts.size, i + 1, 'one wallet start per attempt');
      assert.equal(ui.state.readFailed, leaderDown);
      assert.equal(ui.state.balances, null);
      assert.match(root.innerHTML, /Trying again/);
      assert.match(account.innerHTML, /Emergency exit.*Could not open your Starfish wallet\. Trying again/s);
      assert.match(account.innerHTML, /data-v2-refresh/);
      assert.doesNotMatch(account.innerHTML, /Connect an Ethereum wallet|data-v2-resign|data-v2-freeze/);
      if (!leaderDown) assert.doesNotMatch(root.innerHTML, /leader did not answer/);
      if (i === delays.length - 1) down = false;
      if (!down && switchVia) {
        session.v2Root = session.v2Root.slice();
        session.v2Root[31]++;
        if (switchVia === 'render') {
          ui.render();
          assert.doesNotMatch(root.innerHTML + account.innerHTML, /Trying again/);
          await new Promise(resolve => setImmediate(resolve));
        } else await ui.refresh();
        assert.deepEqual(timers, [], 'cancel the previous retry without advancing the clock');
        break;
      }
      now += delay;
      timers.shift().fn();
      await new Promise(resolve => setImmediate(resolve));
    }
    assert.equal(starts.size, delays.length + 1);
    assert.equal(ui.state.balances?.[1], '0', 'the actual scan completed on its own');
    assert.equal(ui.state.depositIndex, 'ok');
    assert.equal(ui.state.readFailed, false);
    assert.doesNotMatch(root.innerHTML, /Trying again/);
    assert.doesNotMatch(account.innerHTML, /Trying again|Connect an Ethereum wallet/);
    assert.match(account.innerHTML, /data-v2-freeze/);
    assert.deepEqual(timers, []);
    assert.ok(requests.length && requests.every(method => method === 'GET'));
  });
}
