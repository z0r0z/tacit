// The calls the settle relay makes at each of the two shops (lib/shop-solver.js), encoded as it encodes them, against the bytes the shop's page makes for the same fill
// (dapp/shop/cards.js, checked against the contracts by tests/shop-cards.test.mjs).   node --test tests/shop-solver-calls.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encodeFunctionData, toFunctionSelector } from 'viem';
import { fillCall, refundCall, shopAbi, isRoyaltyShop } from '../src/lib/shop-solver.js';
import { fillData } from '../../dapp/shop/cards.js';

const L = { collection: '0x000000000000765241e6295cd414deabd647a1a1', tokenId: '1001410', seller: '0x1111111111111111111111111111111111111111', priceTac: '50000000000000000000', priceEth: '20000000000000000',
  tacCommit: '0x' + 'aa'.repeat(32), ethCommit: '0x' + 'bb'.repeat(32), payTo: '0x2222222222222222222222222222222222222222', expiry: '1800000000', nonce: '3' };
const O = { listing: '0x' + 'dd'.repeat(32), recipient: '0x3333333333333333333333333333333333333333', eth: true, pay: '20000000000000000', refundCommit: '0x' + 'ee'.repeat(32), refundTo: '0x4444444444444444444444444444444444444444', deadline: '1800003600' };
const sig = '0x' + 'cc'.repeat(64) + '1b';
const big = (l) => ({ ...l, tokenId: BigInt(l.tokenId), priceTac: BigInt(l.priceTac), priceEth: BigInt(l.priceEth), expiry: BigInt(l.expiry), nonce: BigInt(l.nonce), ...(l.royaltyBps != null ? { feeBps: Number(l.feeBps), royaltyBps: Number(l.royaltyBps) } : {}) });
const order = { ...O, pay: BigInt(O.pay), deadline: BigInt(O.deadline) };

for (const [name, listing, royalty] of [['the first shop', L, false], ['the royalty shop', { ...L, feeBps: '50', royaltyBps: '250' }, true], ['the royalty shop, a listing with no royalty', { ...L, feeBps: '50', royaltyBps: '0' }, true]]) {
  test(`${name}: the fill is the page's own bytes, and the refund carries the same order`, () => {
    const x = { listing, sig, order: O };
    assert.equal(isRoyaltyShop(x), royalty);
    const fill = encodeFunctionData({ abi: shopAbi(x), ...fillCall(x) });
    assert.equal(fill, fillData(big(listing), sig, order));
    assert.equal(fill.slice(2, 10), royalty ? '3144d460' : 'fae4b389');
    // a refund carries the order alone: its seven words after the selector, as the fill's own order
    const refund = encodeFunctionData({ abi: shopAbi(x), ...refundCall(x) }), words = 64 * 7, at = 10 + 64 * ((royalty ? 12 : 10) + 1);
    assert.equal(refund.slice(10), fill.slice(at, at + words));
  });
}
test('the two shops take different fills and the same refund', () => {
  const of = (x, fn) => toFunctionSelector(shopAbi(x).find((f) => f.name === fn));
  const one = { listing: L }, two = { listing: { ...L, feeBps: '0', royaltyBps: '0' } };
  assert.notEqual(of(one, 'fill'), of(two, 'fill')); assert.equal(of(one, 'refund'), of(two, 'refund'));
});
