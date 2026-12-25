// A deposit on a Tide page leaves room for the pool's rate to rise before its block lands (dapp/spx/tide.js depositRoom), by the wallet's own arithmetic.
//   node --test tests/tide-deposit-room.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';

const DAPP = new URL('../dapp/', import.meta.url).href;
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, next) {
  if (s.startsWith('/') && s.includes('?cb=')) return { url: new URL('.' + s.split('?')[0], ${JSON.stringify(DAPP)}).href, format: 'module', shortCircuit: true };
  if (s.startsWith('/') && s.endsWith('.js')) return { url: new URL('.' + s, ${JSON.stringify(DAPP)}).href, format: 'module', shortCircuit: true };
  const r = await next(s, c);
  return r.url.startsWith(${JSON.stringify(DAPP)}) && r.url.endsWith('.js') ? { ...r, format: 'module' } : r;
}`));
const { depositRoom } = await import('../dapp/spx/tide.js');
const tw = await import('../dapp/starfish/wallet/tacit_wallet_v2.js');
tw.initSync({ module: readFileSync(new URL('../dapp/starfish/wallet/tacit_wallet_v2_bg.wasm', import.meta.url)) });

const LEAST = [1_000n, 1_000_000n, 2_000_000n, 1_000n];   // the block program's MIN_FEE, units, by asset
const terms = (asset, pool, shares) => new tw.AssetTerms(asset, pool, shares);
// whether `shares` bought earlier are still covered once `spends` more have left their least fee in the pool
const covered = (asset, pool, shares, value, bought, spends) => BigInt(terms(asset, pool + spends * LEAST[asset - 1], shares).bought(value, 0n)) >= bought;

test('the SPX sweep of 12-24 as it was made, at the usual 25 bps: one spend landing first was enough to leave it untaken', () => {
  // mainnet: 181032 units asked for 175848 shares; after the next block the pool stood at 179163 units and 170842 shares
  assert.ok(BigInt(terms(1, 179163n, 170842n).bought(181032n, 0n)) < 175848n);
});

test('with the room a Tide page leaves, five spends can land first, in every slot, from an empty pool up', () => {
  for (const asset of [1, 2, 3, 4]) for (const size of [0n, 1n, 3n, 30n, 3000n]) {
    const pool = size * LEAST[asset - 1] * 100n, shares = pool, value = 100n * LEAST[asset - 1];
    const bps = depositRoom(asset, { pool, shares });
    const bought = BigInt(terms(asset, pool, shares).bought(value, BigInt(bps)));
    assert.ok(covered(asset, pool, shares, value, bought, 5n), `asset ${asset}, pool ${pool}, ${bps} bps`);
  }
});

test('the room is the wallet\'s 25 bps once the pool is large, and never over 10%', () => {
  assert.equal(depositRoom(1, { pool: 0n }), 500); assert.equal(depositRoom(3, { pool: 0n }), 1000);
  assert.equal(depositRoom(1, { pool: 179163n }), 180);
  assert.equal(depositRoom(1, { pool: 10n ** 9n }), 25); assert.equal(depositRoom(3, { pool: 10n ** 12n }), 25);
  assert.equal(depositRoom(9, { pool: 0n }), 25);
});
