// the relayer lists the venues a swap may go to, but not the asset it swaps INTO. Pool v2's `register` is open, so the output can be a
// token its author can make revert (or short-change) after the relayer simulated the spend: the whole transaction then reverts on chain, the
// relayer has paid for it and gets no fee.
//   node tests/pool-v2-swap-assetout.test.mjs
import assert from 'node:assert/strict';
import { txCall, word } from '../dapp/pool-v2/abi.js';
import { hexToBytes } from '../dapp/vendor/tacit-deps.min.js';
import { checkSubmit, pricesOf, RelayError } from '../worker/src/pool-v2-relay.js';
import { ASSET } from '../dapp/pool-v2/model.js';

const GWEI = 10n ** 9n;
const POOL = '0x' + '70'.repeat(20), ROUTER = '0x' + '72'.repeat(20), VENUE = '0x' + '73'.repeat(20), RELAYER = '0x' + '99'.repeat(20);
const info = {
  chainId: '31337', address: RELAYER, contracts: { pool: POOL, swapRouter: ROUTER }, venues: [VENUE],
  assets: { [ASSET.ETH]: { weiPerUnit: String(10n ** 10n) }, 5: { weiPerUnit: '333333333300' } }, gas: undefined, tip: String(GWEI), ethAsset: String(ASSET.ETH),
  ...Object.fromEntries(Object.entries(pricesOf(GWEI, GWEI)).map(([k, v]) => [k, String(v)])),
};
// SwapShieldRouter exitData: abi.encode(uint8(1), Swap(venue, venueCall, assetOut, minOut, deadline, innerOut, memoOut))
const swap = (assetOut) => hexToBytes(word(1) + word(64) + word(BigInt(VENUE)) + word(224) + word(assetOut) + word(1) + word(2_000_000_000) + word(9) + word(288) + word(4) + 'deadbeef'.padEnd(64, '0') + word(0));
const data = (assetOut, salt) => {
  const proof = new Uint8Array(512); proof[0] = salt;
  return txCall('run', { proof, root: 1n, asset: ASSET.ETH, nf: [1000n + BigInt(salt), 0n], out: [3n, 4n], recipient: ROUTER, exit: 5_000n, relayer: RELAYER, fee: 10_000_000n, caller: ROUTER,
    memo0: new Uint8Array(1152), memo1: new Uint8Array(1152), exitData: swap(assetOut) });
};
const submit = (assetOut, salt) => checkSubmit(info, { chainId: '31337', to: ROUTER, data: data(assetOut, salt) });

// the control: a swap into txBTC (a fee asset of this relayer) and into ETH's own id is taken
assert.equal(submit(5n, 1).kind, 'swapRouter');
// an output asset that is a token someone registered (its id is derived from the token address, so anyone can make one): must be refused
const TOKEN_ASSET = 0x1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdefn;
assert.throws(() => submit(TOKEN_ASSET, 2), (e) => e instanceof RelayError && e.status === 400 && /swaps only into/.test(e.message), 'a swap into an unlisted, anyone-registered asset was accepted');
console.log('ok - pool-v2 swap assetOut');
