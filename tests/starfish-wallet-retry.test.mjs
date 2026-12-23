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
