// The intent codec the swap recovery rests on: what `announce` emits must decode back to the very intent (its escrow is derived from those bytes).
import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
const DAPP = new URL('../dapp/', import.meta.url).href;
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, next) {
  if (s.startsWith('/') && s.includes('?cb=')) return { url: new URL('.' + s.split('?')[0], ${JSON.stringify(DAPP)}).href, format: 'module', shortCircuit: true };
  if (s.startsWith('/') && s.endsWith('.js')) return { url: new URL('.' + s, ${JSON.stringify(DAPP)}).href, format: 'module', shortCircuit: true };
  const r = await next(s, c);
  return r.url.startsWith(${JSON.stringify(DAPP)}) && r.url.endsWith('.js') ? { ...r, format: 'module' } : r;
}`));
const { __test: T } = await import('../dapp/starfish/wallet/starfish-v2-wallet.js');
const j = (x) => JSON.stringify(x, (k, v) => typeof v === 'bigint' ? v.toString() : v);
const intent = { asset: '0x' + '00'.repeat(31) + '03', amount: 123456789n * 10n ** 10n, bounty: 7n,
  calls: [{ target: '0x' + 'aa'.repeat(20), value: 0n, token: '0x' + 'bb'.repeat(20), amount: 99n, push: true, data: '0xdeadbeef00' },
    { target: '0x' + 'cc'.repeat(20), value: 5n, token: '0x' + '00'.repeat(20), amount: 0n, push: false, data: '0x' }],
  outTokens: ['0x' + 'dd'.repeat(20), '0x' + 'de'.repeat(20)], minOuts: [42n, 1n], to: '0x' + 'ee'.repeat(20), refund: '0x' + 'ef'.repeat(20), deadline: 1767000000n, nonce: 2n ** 200n + 3n, canceller: '0x' + '12'.repeat(20) };
test('decodeIntent reads back exactly what encodeIntent wrote', () => {
  const enc = T.encodeIntent(intent);
  assert.equal(j(T.decodeIntent(enc)), j(intent));
  assert.equal(T.encodeIntent(T.decodeIntent(enc)), enc);
  const none = { ...intent, calls: [], outTokens: [], minOuts: [] };
  assert.equal(j(T.decodeIntent(T.encodeIntent(none))), j(none));
});
test('decodeIntent refuses cut or inflated data', () => {
  const enc = T.encodeIntent(intent);
  assert.throws(() => T.decodeIntent(enc.slice(0, 700)));
  assert.throws(() => T.decodeIntent(enc.slice(0, 192) + 'f'.repeat(64) + enc.slice(256)));
});
