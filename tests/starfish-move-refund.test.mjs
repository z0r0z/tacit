// After a completed move, the deposit's refund lands in the move box: that balance reads as a refund, not as a new move to make.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
const DAPP = new URL('../dapp/', import.meta.url).href;
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, next) {
  if (s.startsWith('/') && s.includes('?cb=')) return { url: new URL('.' + s.split('?')[0], ${JSON.stringify(DAPP)}).href, format: 'module', shortCircuit: true };
  if (s.startsWith('/') && s.endsWith('.js')) return { url: new URL('.' + s, ${JSON.stringify(DAPP)}).href, format: 'module', shortCircuit: true };
  const r = await next(s, c);
  return r.url.startsWith(${JSON.stringify(DAPP)}) && r.url.endsWith('.js') ? { ...r, format: 'module' } : r;
}`));
const store = new Map();
const storage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
const M = await import('../dapp/starfish/wallet/move.js');
const TAC = 10n ** 18n;
test('a balance of about 0.25% of the last move in its box is that move\'s refund', () => {
  M.writeLast('s', { n: 3, held: String(1000n * TAC), at: 1 }, storage);
  const last = M.readLast('s', storage);
  assert.equal(M.isMoveRefund(last, 3, 25n * TAC / 10n), true, '2.5 TAC after a 1,000 TAC move');
  assert.equal(M.isMoveRefund(last, 3, 50n * TAC), false, '50 TAC is a new move');
  assert.equal(M.isMoveRefund(last, 4, 25n * TAC / 10n), false, 'another box');
  assert.equal(M.isMoveRefund(null, 3, 1n), false, 'no move completed here');
  assert.equal(M.isMoveRefund({ n: 3, held: String(10n * TAC) }, 3, 4n * TAC, 5n * TAC), true, 'under the tip and fee it cannot be moved anyway');
});
