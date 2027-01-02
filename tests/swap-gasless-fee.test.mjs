// The network fee of a swap sent with no ETH (dapp/swap/card.js `relayGo`): at most a quarter of the swap and 25 dollars, and never in TAC where there is no price to hold it to.
// The check is taken out of the card's source, over stand-in prices.
//   node --test tests/swap-gasless-fee.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const card = readFileSync(process.env.CARD_JS || new URL('../dapp/swap/card.js', import.meta.url), 'utf8');
const src = /^ {4}const feeOk = .*$/m.exec(card)[0];
const check = (prices, amt) => new Function('usdOf', 'lc', 'P', 'amt', `${src} return feeOk;`)((k, u) => (prices[k] == null ? null : prices[k] * Number(u)), (x) => String(x).toLowerCase(), { pay: 'USDC' }, amt);

test('with both prices known, a fee is at most a quarter of the swap and 25 dollars', () => {
  const ok = check({ usdc: 1, tac: 0.1 }, 100n);
  assert.equal(ok('USDC', 25n), true); assert.equal(ok('USDC', 26n), false); assert.equal(ok('TAC', 250n), true); assert.equal(ok('TAC', 260n), false);
  const large = check({ usdc: 1, tac: 0.1 }, 10_000n); assert.equal(large('USDC', 26n), false); assert.equal(large('TAC', 251n), false);
});
test('a fee in TAC is not taken where either price is missing, and then the coin paid carries it', () => {
  for (const prices of [{}, { usdc: 1 }, { tac: 0.1 }]) assert.equal(check(prices, 100n)('TAC', 10n), false, JSON.stringify(prices));
  assert.equal(check({}, 100n)('USDC', 10n), true, 'held against the amount itself by the line after it');
  assert.match(card, /if \(lc\(feeToken\) === lc\(P\.pay\) && fee \* 4n > amt\) throw new Error\(/);
});
