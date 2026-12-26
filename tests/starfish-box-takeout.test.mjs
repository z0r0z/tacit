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
test('so is every other contract the page is set to (a zap, the deposit boxes, the swap router): a swap paid to one could never be finished or refunded', async () => {
  const { V2_CONTRACTS } = await import('../dapp/starfish/wallet/starfish-v2.js');
  for (const k of ['zap', 'boxes', 'calls', 'stableZap', 'swapZap']) {
    assert.match(String(V2_CONTRACTS[k]), /^0x[0-9a-fA-F]{40}$/, k);
    await assert.rejects(T.reclaimBox({}, 3, 2, T.checksumAddress(V2_CONTRACTS[k].toLowerCase()), notAsked), /can never be taken out/, k);
  }
});
test('a good address goes on to the confirm', async () => {
  await assert.rejects(T.reclaimBox({}, 3, 2, good, notAsked), /the confirm was reached/);
  await assert.rejects(T.reclaimBox({}, 3, 2, good.toLowerCase(), notAsked), /the confirm was reached/);
});

// What a deposit paid in a stablecoin asks the wallet for (stableAmountIn): sized from the zap's quote, which the endpoints must agree on.
test('a stablecoin payment is sized from a quote the endpoints agree on; a quote that cannot be read, or is never met, stops the deposit', async () => {
  const c = { usdc: '0x' + '0c'.repeat(20), stableZap: '0x' + '5a'.repeat(20) }, base = 100n * 10n ** 18n;   // 100 DAI wanted, paid in USDC (6 decimals)
  const quote = (f) => wm.configureV2Wallet({ readEach: async (to, data) => (data.startsWith('0x8f79306e') ? f(BigInt('0x' + data.slice(74, 138))) : [word(TOKEN), word(TOKEN)]) });
  const w = (n) => '0x' + n.toString(16).padStart(64, '0');
  try {
    // the pool gives 1 DAI per USDC less 0.2%: the first size (0.5% over) is enough
    quote((usdc) => { const dy = w(usdc * 10n ** 12n * 998n / 1000n); return [dy, dy]; });
    assert.equal(await T.stableAmountIn(c, 'usdc', base), 100_500_001n);
    // no endpoint answers for the quote: nothing is sized, where six rounds used to add a sixth to the payment
    quote(() => [null, null]);
    await assert.rejects(T.stableAmountIn(c, 'usdc', base), /Too few Ethereum endpoints answered for a price/);
    // the endpoints disagree about it
    quote((usdc) => [w(usdc * 10n ** 12n), w(usdc * 10n ** 12n / 2n)]);
    await assert.rejects(T.stableAmountIn(c, 'usdc', base), /disagree about the swap price/);
    // the pool never gives the amount, at any size the page would ask for
    quote(() => [w(1n), w(1n)]);
    await assert.rejects(T.stableAmountIn(c, 'usdc', base), /does not give that much DAI for USDC/);
  } finally { wm.configureV2Wallet({ readEach: async (to, data) => { reads.push(data); return [word(TOKEN), word(TOKEN)]; } }); }
});
