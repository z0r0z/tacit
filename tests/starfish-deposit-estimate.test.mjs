// The unauthenticated card must agree with the wallet without loading its WASM on the page.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { VIRTUAL } from '../dapp/starfish/tracker-core.js';
import { initSync, AssetTerms } from '../dapp/starfish/wallet/tacit_wallet_v2.js';

const src = readFileSync(new URL('../dapp/starfish/card.js', import.meta.url), 'utf8');
const estimate = runInNewContext(src.slice(src.indexOf('function depositEstimate('), src.indexOf('function privateValue(')) +
  '; depositEstimate', { VIRTUAL });
initSync({ module: readFileSync(new URL('../dapp/starfish/wallet/tacit_wallet_v2_bg.wasm', import.meta.url)) });

for (const asset of [1, 2, 3, 4]) {
  for (const [pool, shares] of [[0n, 0n], [300001n, 200000n], [345678901234n, 300000000000n], [10000000000000001n, 9007199254740993n]]) {
    const terms = new AssetTerms(asset, pool, shares);
    for (const tip of [0n, 1n, 10000000n]) {
      const fee = terms.feeForTip(tip, false);
      const quote = { asset, pool: String(pool), shares: String(shares), tip: String(tip) };
      for (const amount of [1n, 399n, 400n, 401n, tip + 1n, 50000000000n, 9007199254740993n]) {
        const bought = terms.bought(amount, 25n);
        const expected = bought > fee ? terms.paidOut(bought - fee) : 0n;
        assert.equal(estimate(amount, { ...quote, depositFee: String(fee) }), expected);
        assert.equal(estimate(amount, quote), expected);
      }
    }
    terms.free();
  }
}
const quote = { asset: 2, pool: '10', shares: '10', tip: '1' };
for (const bad of [{ pool: null }, { pool: -1 }, { shares: '11' }, { pool: '1.3' }, { asset: 5 },
  { tip: 'oops' }, { depositFee: '1' }, { pool: 2 ** 54 }, { pool: String(1n << 64n) }]) {
  assert.equal(estimate(1000n, { ...quote, ...bad }), null);
}
for (const bad of [0n, -1n, 1n << 64n]) assert.equal(estimate(bad, quote), null);
