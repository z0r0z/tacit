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
  let partial = true, stall, mismatch = false;
  const calls = [];
  const rpc = async (method, [arg, block]) => {
    calls.push(method);
    assert.equal(block, 'latest');
    if (method === 'eth_getCode') return arg === targets[4] ? '0x6000' : partial && arg === targets[7] ? null : '0x';
    assert.equal(method, 'eth_call');
    if (arg.to === contracts.boxes) return arg.data === '0x2a92ee8b' ? word(33) : word(mismatch ? 99 : 22);
    if (stall) await stall;
    const box = '0x' + arg.data.slice(-40);
    if (arg.data.startsWith('0xdf18e047')) {
      assert.equal(BigInt(arg.to), 33n);
      if (partial && box === targets[6]) throw Error('unavailable');
      return word(box === prior ? 1000n * 10n ** 18n : 0);
    }
    assert.equal(BigInt(arg.to), 22n);
    assert.match(arg.data, /^0x70a08231/);
    return partial && box === targets[5] ? '0x' : word(box === targets[7] ? 1 : 0);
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
  partial = false;
  await button('retry').onclick();
  assert.equal(rows().length, 10);
  assert.doesNotMatch(rows().join(''), /unknown/);
  assert.ok(rows()[2].includes(prior));
  button('clear').click();
  assert.equal(rows().length, 0);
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
// Exercise the page listener separately from the panel. A provider lock must
// clear lookup results without discarding the sealed session in another tab.
const listener = page.match(/window\.addEventListener\('tacit:evm-accounts',[\s\S]*?^}\);/m);
assert.ok(listener);
for (const [accounts, connected, expected] of [
  [['0xABC'], true, []],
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
