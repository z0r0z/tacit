// What moving a one-time address's TAC into a Tacit balance takes, worked out in ONE place and agreed by every part that needs it.
//   - minShieldUnits (tacit-chain-client.js): the least a shield can carry. `shield` refuses an amount whose shares do not exceed the leader's fee's
//     (the chain's own fee, taken out of what the shield carries, in its block), so the least is the chain's fee and a hair over it: the margin a
//     shield keeps and the rounding of shares.
//   - moveMinimumWei (stealth-withdraw.js): what the one-time address needs to hold, in TAC wei: the leader's sweep fee and a fifth over it (the
//     leader's price can rise before it sends), and that least shield.
//   - reshieldAmount (stealth-receive.js): the recipient's own check, which must agree with the number the sender is shown.
// A Move at 0.2 TAC stopped on 2026-12-06 because the chain's fee was not counted: the one-time address held 0.2, the leader's fee and a fifth over it
// left 0.056, and the shield needed 0.067. Offline: node tests/tacit-chain-move-minimum.test.mjs
import assert from 'node:assert/strict';
import { minShieldUnits, sharesWorth } from '../dapp/tacit-chain-client.js';
import { sharesFor, worthOf } from '../dapp/tacit-chain-wallet.js';
import * as SW from '../dapp/stealth-withdraw.js';
import * as SR from '../dapp/stealth-receive.js';

let n = 0;
const t = async (name, f) => { await f(); n++; console.log('ok', name); };
const U = SW.TAC_UNIT;
const J = (x) => JSON.stringify(x, (k, v) => (typeof v === 'bigint' ? String(v) : v));
// a pool with nothing in it, one where a share is worth 3 units, one where it is worth a quarter of a unit, and a big young one
const RATES = [{ pool: 0, shares: 0 }, { pool: 3n * 10n ** 12n, shares: 10n ** 12n }, { pool: 10n ** 10n, shares: 4n * 10n ** 10n }, { pool: 10n ** 15n, shares: 10n ** 15n }, { pool: 123_456_789_012n, shares: 98_765_432_101n }];
const FEES = [0n, 1n, 5_000n, 6_660_000n, 10n ** 8n, 123_456_789n];

await t('the least a shield can carry is the least amount whose shares exceed the fee\'s shares, at every rate and fee', () => {
  for (const rate of RATES) for (const fee of FEES) {
    const feeSh = fee > 0n ? sharesWorth(fee, rate) : 0n, ok = (u) => sharesFor(u, rate) > feeSh;
    const min = minShieldUnits(fee, rate);
    assert.ok(typeof min === 'bigint' && min >= fee, `at least the fee: ${J(rate)} ${fee}`);
    assert.ok(ok(min), `a shield of the least goes through: ${J(rate)} ${fee}`);
    assert.ok(min === fee || !ok(min - 1n), `and one unit under does not: ${J(rate)} ${fee} -> ${min}`);
  }
});

await t('for an ordinary pool it is the chain\'s fee and about a hundredth over it, so the fee itself is never enough', () => {
  const rate = { pool: 0, shares: 0 };
  // an empty pool keeps a margin of 100 basis points: 0.99 of the amount buys shares, and those must exceed the fee's 6,660,000: 6,660,001 / 0.99 = 6,727,273.7
  assert.equal(minShieldUnits(6_660_000n, rate), 6_727_274n);
  assert.equal(sharesFor(6_727_274n, rate), 6_660_001n);
  assert.equal(sharesFor(6_727_273n, rate), 6_660_000n, 'one unit under buys only as many shares as the fee, which the shield refuses');
  for (const fee of [5_000n, 6_660_000n, 10n ** 8n]) assert.ok(minShieldUnits(fee, rate) > fee);
  assert.equal(minShieldUnits(0n, rate), 2n, 'with no chain fee, a shield only has to buy a share: 0.99 of one unit buys none, of two buys one');
});

await t('what the one-time address needs is the leader\'s fee, a fifth over it, and that least shield', () => {
  const sweep = 12n * 10n ** 16n;                                       // 0.12 TAC
  assert.equal(SW.moveMinimumWei(sweep, 6_700_000n), 211_000_000_000_000_000n, '0.144 TAC + 0.067 TAC');
  assert.equal(SW.moveMinimumWei(0n, 0n), 0n);
  assert.equal(SW.moveMinimumWei(sweep), 144_000_000_000_000_000n, 'no minimum: the leader’s fee and its margin');
  assert.equal(SW.moveMinimumWei(sweep, 0n, { margin: 0 }), sweep);
  assert.equal(SW.moveMinimumWei(String(sweep), '6700000'), 211_000_000_000_000_000n, 'strings read as numbers');
  assert.equal(SW.moveMinimumWei(7n, 3n), 7n + 1n + 3n * U, 'a fee that does not divide by five rounds the margin down, as the receive side does');
});

await t('the recipient\'s own check agrees with that number to the unit: the least moves, one unit under is refused', () => {
  for (const sweep of [0n, 7n, 12n * 10n ** 16n, 123_456_789_012_345_678n, 2n * 10n ** 18n]) for (const minUnits of [1n, 5_000n, 6_700_000n, 10n ** 8n]) {
    const least = SW.moveMinimumWei(sweep, minUnits);
    const fit = SR.reshieldAmount(least, sweep, { minUnits });
    assert.ok(fit && fit.units === minUnits, `the least moves: sweep ${sweep}, min ${minUnits}`);
    assert.equal(SR.reshieldAmount(least - 1n, sweep, { minUnits }), null, `one wei under does not: sweep ${sweep}, min ${minUnits}`);
    assert.equal(SR.reshieldAmount(least + 5n * U, sweep, { minUnits }).units, minUnits + 5n, 'and more moves more');
  }
});

await t('the 0.2 TAC and 0.3 TAC cases from the live run: 0.2 is under what a move takes, 0.3 is over it', () => {
  const sweep = 12n * 10n ** 16n, chainFee = 6_660_000n, rate = { pool: 0, shares: 0 }, minUnits = minShieldUnits(chainFee, rate);
  const least = SW.moveMinimumWei(sweep, minUnits);
  assert.ok(2n * 10n ** 17n < least && least < 3n * 10n ** 17n);
  assert.equal(SR.reshieldAmount(2n * 10n ** 17n, sweep, { minUnits }), null);
  const fit = SR.reshieldAmount(3n * 10n ** 17n, sweep, { minUnits });
  assert.ok(fit && fit.units >= minUnits);
  // what reaches the balance is what the shield carries less the chain's fee: worth the shares left after the leader's, in this rate
  const sh = sharesFor(fit.units, rate), feeSh = sharesWorth(chainFee, rate);
  assert.ok(sh > feeSh && worthOf(sh - feeSh, rate) > 0n);
  // the figure shown for it rounds UP (a minimum is never shown below what it is)
  assert.equal(least, 211_272_740_000_000_000n);
  assert.equal(SR.tacUp(least), '0.2113', 'the least is 0.21127274 TAC, shown as 0.2113');
  assert.equal(SR.tacUp(211_000_000_000_000_000n), '0.211');
  assert.equal(SR.tacUp(211_000_000_000_000_001n), '0.2111', 'a wei over the fourth place is shown over');
  assert.equal(SR.tacUp(10n ** 18n), '1');
  assert.equal(SR.tacUp(0n), '0');
  assert.equal(SR.tacUp(1n), '0.0001', 'never rounded down to nothing');
});

console.log(`${n} passed`);
