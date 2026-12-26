// A form that only withdraws takes an Ethereum address, and points a Starfish address or a .wei name to Send.
//   node --test tests/starfish-withdraw-only.test.mjs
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
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {}, key: () => null, length: 0 };
const { withdrawRecipient, classifyRecipient } = await import('../dapp/starfish/wallet/starfish-v2.js');

test('withdraw-only: 0x and names pass, anything private is pointed to Send', () => {
  assert.equal(withdrawRecipient('0x' + '12'.repeat(20)).kind, 'ethereum');
  for (const x of ['alice.wei', 'alice.gwei', 'sub.alice.eth']) assert.equal(withdrawRecipient(x).kind, 'ethereum-name', x);
  for (const x of ['alice.com', 'tacit2:' + 'ab'.repeat(32), 'nonsense']) {
    const r = withdrawRecipient(x);
    assert.equal(r.kind, 'unknown', x);
    assert.match(r.label, /use Send/);
  }
  assert.equal(withdrawRecipient('').kind, 'empty');
  assert.equal(classifyRecipient('alice.wei').kind, 'name', 'the ordinary send form is unchanged');
});
