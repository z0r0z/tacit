// Where the wallet keeps the blocks it has scanned: IndexedDB unless the host names a place of its own (`scanStore`). The real wallet module and the real wasm wallet, over a
// chain with no blocks yet.
//   node --test tests/starfish-scan-store.test.mjs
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
globalThis.__tacitV2 = { routeFetch: async (url) => {
  const p = url.replace(/^.*\/v2-beta/, ''), ok = (v) => ({ ok: true, json: async () => v });
  if (p === '/state') return ok({ height: 0 });
  if (p === '/deposits') return ok({ deposits: [] });
  if (p === '/pending-notes') return ok({ leaves: [], memos: [] });
  return { ok: false, status: 404 };
} };
const glue = await import('../dapp/starfish/wallet/tacit_wallet_v2.js');
glue.initSync({ module: readFileSync(new URL('../dapp/starfish/wallet/tacit_wallet_v2_bg.wasm', import.meta.url)) });
const { configureV2Wallet, v2WalletFactory } = await import('../dapp/starfish/wallet/starfish-v2-wallet.js');
const { makeScanCache } = await import('../dapp/starfish/wallet/scan-cache.js');

const word = `0x${'00'.repeat(12)}${'11'.repeat(20)}`, addr = (b) => `0x${b.repeat(20)}`, chain = addr('aa');
configureV2Wallet({
  chainId: 1, read: async () => word, readEach: async () => [word + word.slice(2), word + word.slice(2)],
  contracts: { chain, zap: addr('a1'), boxes: addr('a2'), registry: addr('a3'), tac: null, switchedTac: null, dai: null, wsteth: null, boxHash: null },
});
const memStore = () => { const m = new Map(), asked = []; return { m, asked, get: async (k) => { asked.push(k); return m.get(k); }, put: async (k, v) => void m.set(k, v), del: async (k) => void m.delete(k) }; };
const root = (n) => new Uint8Array(32).fill(n);

test('a host that names a scan store has the kept blocks read from it, under the name the cache gives them', async () => {
  const mine = memStore();
  configureV2Wallet({ scanStore: mine });
  const wallet = v2WalletFactory().forRoot(root(7));
  await wallet.balances();
  const { id } = await makeScanCache({ root: root(7), chainId: 1, core: chain, short: await wallet.shortAddress(), store: mine });
  assert.deepEqual(mine.asked, [id]);
});

test('a host that names none has IndexedDB, as before', async () => {
  const opened = [];
  globalThis.indexedDB = { open: (name) => { opened.push(name); const r = {}; queueMicrotask(() => { r.error = new Error('blocked'); r.onerror(); }); return r; } };
  configureV2Wallet({ scanStore: undefined });
  await v2WalletFactory().forRoot(root(9)).balances();
  assert.ok(opened.length && opened.every((n) => n === 'tacit-starfish-scan'), String(opened));
});
