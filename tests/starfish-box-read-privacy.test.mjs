// A read that names one of the person's deposit boxes goes through the private route or not at all. The real wasm wallet and the real private-route reader, set up as
// starfish/card.js sets them up (no `sensitive`), with the route down: no request a node gets in the open carries a box address, a held read fails (never zero), and a
// public read still falls back.
//   node --test tests/starfish-box-read-privacy.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { readFileSync } from 'node:fs';

const DAPP = new URL('../dapp/', import.meta.url).href;
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, next) {
  if (s.startsWith('/') && s.split('?')[0].endsWith('.js')) return { url: new URL('.' + s.split('?')[0], ${JSON.stringify(DAPP)}).href, format: 'module', shortCircuit: true };
  const r = await next(s, c);
  return r.url.startsWith(${JSON.stringify(DAPP)}) && r.url.endsWith('.js') ? { ...r, format: 'module' } : r;
}`));
const store = new Map();
globalThis.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => { store.set(k, String(v)); }, removeItem: (k) => { store.delete(k); } };

const word = `0x${'00'.repeat(12)}${'11'.repeat(20)}`;
const open = [];   // every request body a node got in the open
globalThis.fetch = async (url, init = {}) => {
  if (!String(url).startsWith('https://node')) throw new TypeError('the route is down');
  open.push(String(init.body));
  const q = JSON.parse(init.body);
  return new Response(JSON.stringify({ jsonrpc: '2.0', id: q.id, result: word }));
};

const glue = await import('../dapp/starfish/wallet/tacit_wallet_v2.js');
glue.initSync({ module: readFileSync(new URL('../dapp/starfish/wallet/tacit_wallet_v2_bg.wasm', import.meta.url)) });
const { walletRpcFetch, ROUTE } = await import('../dapp/private-route.js');
const { jsonRpc } = await import('../dapp/json-rpc.js');
const { keccak_256 } = await import('../dapp/vendor/tacit-deps.min.js');
const { configureV2Wallet, v2WalletFactory } = await import('../dapp/starfish/wallet/starfish-v2-wallet.js');
ROUTE.nostr = [];

const URLS = ['https://node1.test', 'https://node2.test', 'https://node3.test'];
const rpc = jsonRpc(URLS, walletRpcFetch(1)), each = URLS.map((u, i) => jsonRpc([u], walletRpcFetch(1, { voice: i + 1 })));
const call = (to, data) => [{ to, data }, 'latest'];
const addr = (b) => `0x${b.repeat(20)}`;
configureV2Wallet({
  chainId: 1, keccak: keccak_256, owner: () => addr('bb'),
  contracts: { chain: addr('aa'), zap: addr('a1'), boxes: addr('a2'), registry: addr('a3'), tac: null, switchedTac: null, dai: null, wsteth: null, boxHash: null },
  read: (to, data) => rpc('eth_call', call(to, data)),
  readEach: async (to, data) => (await Promise.allSettled(each.map((r) => r('eth_call', call(to, data))))).map((r) => (r.status === 'fulfilled' ? r.value : null)),
});
const wallet = v2WalletFactory().forRoot(new Uint8Array(32).fill(7));
const named = (a) => open.filter((b) => b.toLowerCase().includes(a.slice(2).toLowerCase()));

test('no read of a deposit box reaches a node in the open when the route is down', async () => {
  const boxes = [];
  // the card's Receive: a new address, then what it holds
  for (const asset of [1, 2]) boxes.push(await wallet.newBox(asset));
  // Find: earlier addresses of the account
  for (let i = 0; i < 3; i++) boxes.push(await wallet.boxAt(i, 3));
  for (const box of boxes) {
    await assert.rejects(rpc('eth_getBalance', [box, 'latest']), /was not checked/);
    await assert.rejects(rpc('eth_getCode', [box, 'latest']), /was not checked/);
    await assert.rejects(rpc('eth_call', call(addr('77'), `0x70a08231${box.slice(2).padStart(64, '0')}`)), /was not checked/);
  }
  for (const [i, box] of boxes.slice(2).entries()) await assert.rejects(wallet.boxHeld(1, box), /was not checked/, `box ${i}`);
  await assert.rejects(wallet.boxHeld(3, boxes[2]), /./);
  // the swap addresses, found from the keys alone
  await assert.rejects(wallet.swapScan(), /was not checked/);
  for (const box of boxes) assert.deepEqual(named(box), [], `a node was asked about ${box}`);
  assert.deepEqual(open.filter((b) => b.includes('0x4397f764')), [], 'a node was asked for a box epoch');
  assert.deepEqual(open.filter((b) => b.includes('0x4d2301cc') && !b.includes('bb'.repeat(20))), [], 'a node was asked for the ETH of a swap address');
});

test('a public read still falls back to a node', async () => {
  const before = open.length;
  assert.equal(await rpc('eth_call', call(addr('aa'), '0x054f7d9c')), word);
  assert.equal(open.length, before + 1);
});
