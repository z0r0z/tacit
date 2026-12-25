// Taking funds out of a deposit box holds a typed address to the same rules Send and Withdraw do (starfish-v2-wallet.js reclaimBox).
//   node --test tests/starfish-box-takeout.test.mjs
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
globalThis.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => { store.set(k, String(v)); }, removeItem: (k) => { store.delete(k); } };

const { keccak_256 } = await import('../dapp/vendor/tacit-deps.min.js');
const wm = await import('../dapp/starfish/wallet/starfish-v2-wallet.js');
const T = wm.__test;
const word = (a) => '0x' + a.replace(/^0x/, '').padStart(64, '0');
const CHAIN = '0x' + 'aa'.repeat(20), TOKEN = '0x' + '77'.repeat(20);
const reads = [];
wm.configureV2Wallet({ chainId: 1, keccak: keccak_256, contracts: { chain: CHAIN }, read: async () => word(TOKEN), readEach: async (to, data) => { reads.push(data); return [word(TOKEN), word(TOKEN)]; } });

// a valid mixed-case (EIP-55) address, and the same with one letter's case flipped: a mistyped character
const good = T.checksumAddress('0x52908400098527886e0f7030069857d2e4169ee7');
const at = [...good].findIndex((c, i) => i > 1 && /[a-f]/i.test(c));
const bad = good.slice(0, at) + (good[at] === good[at].toLowerCase() ? good[at].toUpperCase() : good[at].toLowerCase()) + good.slice(at + 1);
const notAsked = { confirm: () => { throw new Error('the confirm was reached'); } };

test('a mistyped address is refused before anything is asked or signed', async () => {
  await assert.rejects(T.reclaimBox({}, 3, 2, bad, notAsked), /bad checksum/);
});
test('one of the pool\'s own contracts or tokens is refused', async () => {
  for (const to of [CHAIN, TOKEN]) await assert.rejects(T.reclaimBox({}, 3, 2, to, notAsked), /can never be taken out/);
});
test('a good address goes on to the confirm', async () => {
  await assert.rejects(T.reclaimBox({}, 3, 2, good, notAsked), /the confirm was reached/);
  await assert.rejects(T.reclaimBox({}, 3, 2, good.toLowerCase(), notAsked), /the confirm was reached/);
});
