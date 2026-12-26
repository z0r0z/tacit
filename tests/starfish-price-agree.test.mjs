// A swap floor comes from a price read across endpoints: one endpoint answering high (the swap would revert) or low (it could be taken) must not set it.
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
const wm = await import('../dapp/starfish/wallet/starfish-v2-wallet.js');
const w = (n) => '0x' + BigInt(n).toString(16).padStart(64, '0');
const with_ = (answers) => { wm.configureV2Wallet({ readEach: async () => answers.map((a) => (a == null ? null : w(a))) }); return wm.__test.readAgreedWord('0x' + '11'.repeat(20), '00'); };
test('agreeing endpoints: the lowest of them', async () => {
  assert.equal(await with_([1000000n, 1000300n, 999900n]), 999900n);
});
test('one high answer among three is left out', async () => {
  assert.equal(await with_([1000000n, 1000100n, 2000000n]), 1000000n);
});
test('one low answer among three is left out', async () => {
  assert.equal(await with_([1000000n, 1000100n, 10n]), 1000000n);
});
test('two that disagree: refused, nothing sent', async () => {
  await assert.rejects(with_([1000000n, 1100000n]), /disagree/);
});
test('too few answers: refused', async () => {
  await assert.rejects(with_([1000000n, null]), /Too few/);
});
