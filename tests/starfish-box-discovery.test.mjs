// Real wallet WASM and panel, synthetic roots and simulated RPC replies only.
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { register } from 'node:module';
import { readFileSync } from 'node:fs';
import { JSDOM } from './_jsdom.mjs';

const base = new URL('../dapp/', import.meta.url).href;
register('data:text/javascript,' + encodeURIComponent(`
  export async function resolve(s, c, next) {
    if (s.startsWith('/')) s = new URL('.' + s.split('?')[0], ${JSON.stringify(base)}).href;
    const r = await next(s, c);
    return r.url.startsWith(${JSON.stringify(base)}) ? { ...r, format: 'module' } : r;
  }
`));
const dir = base + 'starfish/wallet/';
const source = file => readFileSync(new URL(file, dir));
const glue = await import(dir + 'tacit_wallet_v2.js');
glue.initSync({ module: source('tacit_wallet_v2_bg.wasm') });
const { V2_DEPLOYMENTS } = await import(dir + 'starfish-v2.js');
const { earlierBoxes, mountEarlierBoxes } = await import(dir + 'earlier-boxes.js');
const { configureV2Wallet, v2WalletFactory } = await import(dir + 'starfish-v2-wallet.js');
const store = new Map(), writes = [], requests = [];
globalThis.localStorage = {
  getItem: k => store.get(k) ?? null,
  setItem(k, v) { writes.push(k); store.set(k, v); },
  removeItem(k) { writes.push(k); store.delete(k); },
};
globalThis.fetch = async () => { requests.push('fetch'); throw Error('unexpected network'); };
const word = n => '0x' + BigInt(n).toString(16).padStart(64, '0');
const root = new Uint8Array(32).fill(6);
const addresses = [];
for (const network of ['alpha', 'beta']) {
  store.clear();
  const contracts = V2_DEPLOYMENTS[network];
  const config = { contracts, read: async () => word(22), sendTx: () => requests.push('send') };
  // Independent module instances simulate clearing the first browser's storage and restoring elsewhere.
  const old = await import(dir + 'starfish-v2-wallet.js?before=' + network);
  old.configureV2Wallet(config);
  const original = old.v2WalletFactory().forRoot(root);
  await original.newBox(1);
  await original.newBox(3);
  const prior = await original.newBox(2);
  addresses.push(prior);
  store.clear();
  configureV2Wallet(config);
  const factory = v2WalletFactory();
  assert.equal(factory.openedForRoot(root), undefined);
  const binding = factory.forRoot(root);
  const { wallet } = await binding.ready;
  const current = await binding.newBox(2);
  assert.notEqual(prior, current);
  const targets = await Promise.all(Array.from({ length: 10 }, (_, i) => binding.boxAt(i, 2)));
  assert.equal(prior, targets[2]);
  assert.equal(current, targets[0]);
  const counters = Array.from(wallet.counters());
  writes.length = 0;
  let failHeld = true, failCode = true, failOwed = true;
  let stall, mismatch = false, live = word(33), token = word(22);
  const calls = [];
  const rpc = async (method, [arg, block]) => {
    calls.push(method);
    assert.equal(block, 'latest');
    if (method === 'eth_getCode') return arg === targets[4] ? '0x6000' : failCode && arg === targets[7] ? null : '0x';
    assert.equal(method, 'eth_call');
    if (arg.to === contracts.boxes) return arg.data === '0x2a92ee8b' ? live : mismatch ? word(99) : token;
    if (stall) await stall;
    const box = '0x' + arg.data.slice(-40);
    if (arg.data.startsWith('0xdf18e047')) {
      assert.equal(BigInt(arg.to), 33n);
      if (failOwed && box === targets[6]) throw Error('unavailable');
      return word(box === prior ? 1000n * 10n ** 18n : 0);
    }
    assert.equal(BigInt(arg.to), 22n);
    assert.match(arg.data, /^0x70a08231/);
    return failHeld && box === targets[5] ? '0x' : word(box === targets[7] ? 1 : 0);
  };
  const dom = new JSDOM(source('index.html').toString());
  globalThis.document = dom.window.document;
  const panel = document.querySelector('#earlier-boxes');
  const reset = mountEarlierBoxes(panel, rpc, network);
  const get = () => factory.openedForRoot(root);
  reset(get);
  const button = name => panel.querySelector('[data-' + name + ']');
  const rows = () => Array.from(panel.querySelectorAll('li'), li => li.textContent);
  assert.equal(button('network').textContent, network);
  assert.equal(calls.length, 0);
  const scan = button('next').onclick();
  await button('next').onclick();
  await scan;
  assert.equal(calls.length, 17);
  assert.equal(rows().length, 5);
  assert.ok(rows()[2].includes(prior));
  assert.match(rows()[2], /Held: 0 TAC · V1 owes: 1000 TAC/);
  assert.match(rows()[4], /deployed: yes/);
  await button('next').onclick();
  assert.match(rows()[5], /Held: unknown/);
  assert.match(rows()[6], /owes: unknown/);
  assert.match(rows()[7], /0\.000000000000000001 TAC/);
  assert.match(rows()[7], /deployed: unknown/);
  assert.equal(button('retry').hidden, false);
  failHeld = failCode = failOwed = false;
  await button('next').onclick();
  assert.equal(button('retry').hidden, false);
  assert.match(button('retry').textContent, /5–9/);
  const later = rows().slice(10);
  assert.equal(later.length, 5);
  await button('retry').onclick();
  assert.equal(rows().length, 15);
  assert.deepEqual(rows().slice(10), later);
  assert.match(button('next').textContent, /15–19/);
  assert.equal(button('retry').hidden, true);
  assert.doesNotMatch(rows().join(''), /unknown/);
  assert.ok(rows()[2].includes(prior));
  button('clear').click();
  assert.equal(rows().length, 0);
  live = token = word(0);
  const beforeZero = calls.length;
  await button('next').onclick();
  assert.equal(calls.length - beforeZero, 12, 'no owed calls without V1');
  assert.equal(rows().length, 5);
  assert.ok(rows().every(row => row.includes('V1 not configured')));
  assert.equal(button('retry').hidden, true);
  assert.doesNotMatch(panel.querySelector('[role=status]').textContent, /unknown|failed/);
  // A missing V1 deployment does not make a failed balance or code read complete.
  failHeld = true;
  await button('next').onclick();
  assert.match(rows()[5], /Held: unknown · V1 not configured/);
  assert.equal(button('retry').hidden, false);
  assert.match(button('retry').textContent, /5–9/);
  failHeld = false;
  failCode = true;
  await button('retry').onclick();
  assert.match(rows()[5], /Held: 0 TAC/);
  assert.match(rows()[7], /deployed: unknown/);
  assert.equal(button('retry').hidden, false);
  failCode = false;

  // A clean first page must not revive the previous wallet's 5–9 retry.
  const other = { ready: binding.ready, boxAt: i => targets[9 - i] };
  reset(() => other);
  await button('next').onclick();
  assert.equal(rows().length, 5);
  assert.ok(rows()[0].includes(targets[9]));
  assert.equal(button('retry').hidden, true);
  assert.doesNotMatch(panel.querySelector('[role=status]').textContent, /unknown/);
  reset(get);

  // Both getters must return full ABI zero words before V1 can be ruled out.
  for (const pair of [['0x', word(0)], [word(0), '0x'], ['0x', '0x']]) {
    [live, token] = pair;
    const beforeMalformed = calls.length;
    await button('next').onclick();
    assert.equal(calls.length - beforeMalformed, 12);
    assert.equal(rows().length, 5);
    assert.ok(rows().every(row => row.includes('V1 owes: unknown')));
    assert.equal(button('retry').hidden, false);
    button('clear').click();
  }
  live = word(0);

  // Inconsistent and malformed pairs remain unknown. Rotate through both
  // incomplete pages even when the first retry still has unknown results.
  token = word(22);
  await button('next').onclick();
  assert.match(rows()[0], /V1 owes: unknown/);
  live = '0x';
  await button('next').onclick();
  assert.match(rows()[5], /V1 owes: unknown/);
  assert.match(button('retry').textContent, /0–4/);
  await button('retry').onclick();
  assert.match(button('retry').textContent, /5–9/);
  live = word(33);
  await button('retry').onclick();
  assert.match(rows()[0], /unknown/);
  assert.doesNotMatch(rows()[5], /unknown/);
  assert.match(button('retry').textContent, /0–4/);
  button('clear').click();
  assert.equal(button('retry').hidden, true);
  await button('next').onclick();
  assert.equal(button('retry').hidden, true);
  button('clear').click();
  mismatch = true;
  const unresolved = await earlierBoxes(binding, rpc, 0, () => true);
  assert.ok(unresolved.every(r => r.owed === null && r.held === 0n));
  for (const bad of [-1, 0.5, 2 ** 32 - 4]) await assert.rejects(earlierBoxes(binding, rpc, bad, () => true), RangeError);
  let resume;
  stall = new Promise(resolve => { resume = resolve; });
  const before = calls.length;
  const pending = button('next').onclick();
  await new Promise(resolve => setImmediate(resolve));
  reset(null);
  resume();
  await pending;
  assert.equal(calls.length - before, 4, 'stop after the first address on disconnect');
  assert.ok(panel.hidden);
  assert.equal(rows().length, 0);

  // Disconnect while deriving a box, before its address reaches any RPC.
  let releaseBox;
  reset(() => ({
    ready: binding.ready,
    boxAt: () => new Promise(resolve => { releaseBox = resolve; }),
  }));
  const deriving = button('next').onclick();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(typeof releaseBox, 'function', 'address derivation has started');
  const atDisconnect = calls.length;
  reset(null);
  releaseBox(targets[0]);
  await deriving;
  assert.equal(calls.length, atDisconnect, 'no RPC reads for a box derived after disconnect');
  assert.ok(panel.hidden);
  assert.equal(rows().length, 0);
  assert.deepEqual(Array.from(wallet.counters()), counters);
  assert.deepEqual(writes, []);
  assert.deepEqual(requests, []);
  assert.equal(await binding.newBox(2), current);
  dom.window.close();
}
assert.notEqual(addresses[0], addresses[1]);
// The private RPC must fail closed when there is no gateway.
const { ROUTE, walletRpcFetch } = await import(base + 'private-route.js');
const gateway = ROUTE.rpc.gateway;
try {
  ROUTE.rpc.gateway = null;
  const routed = walletRpcFetch(1, { sensitive: () => true });
  await assert.rejects(routed('https://ethereum-rpc.publicnode.com', { method: 'POST', body: '{}' }), { routeDown: true });
  assert.deepEqual(requests, []);
} finally { ROUTE.rpc.gateway = gateway; }
const page = source('page.js').toString();
assert.match(page, /mountEarlierBoxes\([^;]+walletRpcFetch\(1, \{ sensitive: \(\) => true \}\)/);
assert.match(page, /setBoxWallet\(S.key.+openedForRoot/);
// Exercise the real Disconnect handler, including cancelling the prompt.
const disconnect = page.match(/\$\('connect'\)\.addEventListener\('click',[\s\S]*?^}\);/m);
assert.ok(disconnect);
const whenYes = page.match(/^const whenYes = .*;$/m);
assert.ok(whenYes);
for (const mode of ['sync', 'async', 'rejected']) {
  for (const confirmed of [false, true]) {
    let settle;
    const events = [];
    runInNewContext(whenYes[0] + "\n" + disconnect[0], {
      $: () => ({ addEventListener: (_, fn) => fn() }),
      S: { key: { v2Root: root } },
      askYes: () => mode === 'sync' ? confirmed : new Promise((resolve, reject) => {
        settle = () => mode === 'rejected' ? reject(new Error('dismissed')) : resolve(confirmed);
      }),
      setBoxWallet: value => { assert.equal(value, null); events.push('clear'); },
      forget: () => events.push('forget'),
      location: { reload: () => events.push('reload') },
    });
    if (mode !== 'sync') {
      assert.deepEqual(events, []);
      settle();
      await Promise.resolve();
    }
    assert.deepEqual(events, confirmed && mode !== 'rejected' ? ['clear', 'forget', 'reload'] : []);
  }
}
// Exercise the page listener separately from the panel. A provider lock must
// clear lookup results without discarding the sealed session in another tab.
const listener = page.match(/window\.addEventListener\('tacit:evm-accounts',[\s\S]*?^}\);/m);
assert.ok(listener);
for (const [accounts, connected, expected] of [
  [['0xABC'], true, []],
  [['0xdef', '0xABC'], true, []],
  [[], true, ['clear', 'reload']],
  [[], false, ['clear', 'forget', 'reload']],
  [['0xdef'], true, ['clear', 'forget', 'reload']],
]) {
  const events = [];
  runInNewContext(listener[0], {
    window: { addEventListener: (_, fn) => fn({ detail: { accounts } }) },
    S: { key: {}, address: '0xabc' },
    setBoxWallet: value => { assert.equal(value, null); events.push('clear'); },
    stillConnected: () => connected,
    forget: () => events.push('forget'),
    location: { reload: () => events.push('reload') },
  });
  assert.deepEqual(events, expected);
}
console.log('PASS earlier TAC boxes on alpha and beta, read-only restore, privacy, partial results and cancellation');
