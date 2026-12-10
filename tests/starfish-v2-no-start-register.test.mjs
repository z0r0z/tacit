// L-15: opening the v2 tile must not hand the node the browser's whole address. The wallet is the real wasm; the node, the chain and storage are stand-ins.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { initSync } from '../dapp/tacit_wallet_v2.js';
import { __test as T, v2WalletFactory } from '../dapp/starfish-v2-wallet.js';

initSync({ module: readFileSync(new URL('../dapp/tacit_wallet_v2_bg.wasm', import.meta.url)) });

const store = new Map();
globalThis.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => { store.set(k, String(v)); }, removeItem: (k) => { store.delete(k); } };
const calls = [];
globalThis.__tacitV2 = { node: 'http://127.0.0.1:1' };
globalThis.fetch = async (url, init = {}) => {
  const u = new URL(url), method = init.method || 'GET';
  calls.push(`${method} ${u.pathname}`);
  if (method === 'POST' && u.pathname === '/address') return { ok: true, status: 200, json: async () => ({ short: 'tacit2:' + 'ab'.repeat(32) }) };
  return { ok: false, status: 404, json: async () => ({}) };
};
const WORD = `0x${'00'.repeat(12)}${'22'.repeat(20)}`;
const base = { owner: '0x' + '11'.repeat(20), chainId: 1, read: async () => WORD, contracts: { tac: null, switchedTac: null, dai: null, wsteth: null, boxHash: null } };
let n = 0;
const root = () => new Uint8Array(32).fill(++n);
const posts = () => calls.filter((c) => c.startsWith('POST'));

// 1. opening the tile, which is what the page does when the user turns v2 on, sends nothing to the node about the address
T.configure({ ...base });
{
  const a = v2WalletFactory().forRoot(root());
  await a.ready;
  const short = await a.shortAddress();
  assert.match(short, /^tacit2:[0-9a-f]{64}$/);
  assert.deepEqual(posts(), [], `opening the tile posted ${posts().join(', ')}`);
}

// 2. the page can still register on purpose (to be paid by short address): that is the one place the address goes out
calls.length = 0;
{
  const a = v2WalletFactory().forRoot(root());
  await a.ready;
  assert.deepEqual(posts(), []);
  await a.register();
  assert.deepEqual(posts(), ['POST /address']);
}

// 3. the old behaviour stays available behind an explicit switch, so an integrator who wants it must say so
calls.length = 0;
T.configure({ ...base, registerAtStart: true });
{
  const a = v2WalletFactory().forRoot(root());
  await a.ready;
  assert.deepEqual(posts(), ['POST /address']);
}
console.log('ok: opening the v2 tile sends no address (L-15)');
