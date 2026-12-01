// The hint under Withdraw when the debt holds every TAC in the vault (dapp/vault/math.js lockedHint): a member who repaid what they held and found Max reading 0 had no word
// on why or what to do until they typed an amount.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as M from '../dapp/vault/math.js';

const E = 10n ** 18n;
const base = { mint: 35000n, mintText: '350%', dp: 2, sym: 'TACD', pB: E / 4n, minDebt: 100n * E };   // TAC at 0.25 TACD; the vault stays at 350%; the smallest debt is 100
const maxed = { ...base, collateral: 5000n * E, debt: 357142857142857142857n };                      // borrowed all it could: 357.14 owed against 5,000 TAC

test('the wallet holds less than the debt (the fee): it says why Max is 0, what repaying takes out, and what closing still needs', () => {
  const h = M.lockedHint({ ...maxed, balance: 353606789250353606790n });
  assert.equal(h, 'The 357.14 TACD you owe holds all your TAC: the vault has to stay at 350%. Repay up to 257.14 TACD to take out 3,599.96 TAC now. To close it you need 3.54 more TACD; the debt includes the borrow fee.');
});
test('the TAC it says leaves is exactly what the vault accepts: the contract\'s own test passes for it and fails one wei over', () => {
  const part = 257140000000000000000n, left = maxed.debt - part, free = M.withdrawLimit({ collateral: maxed.collateral, debt: left, pB: base.pB, mint: base.mint });
  const holds = (c) => left * base.mint <= M.valueOf(c, base.pB) * M.BPS;                             // TacVault._requireBorrowHealthy
  assert.ok(holds(maxed.collateral - free) && !holds(maxed.collateral - free - 1n));
  assert.match(M.lockedHint({ ...maxed, balance: 353606789250353606790n }), new RegExp(`take out ${M.fmtAmount(free, 2).replace(/[,.]/g, '\\$&')} TAC now`));
  assert.equal(M.repayLimit({ debt: maxed.debt, balance: 353606789250353606790n, minDebt: base.minDebt }).max, maxed.debt - base.minDebt);   // and the part it names is one the vault takes
});
test('the wallet holds the whole debt: repay it all and all of the TAC leaves', () => {
  assert.equal(M.lockedHint({ ...maxed, balance: 360n * E }), 'The 357.14 TACD you owe holds all your TAC: the vault has to stay at 350%. Repay all 357.14 TACD to take out all 5,000 TAC.');
});
test('the wallet holds none: it says what closing takes, not "repay some"', () => {
  assert.equal(M.lockedHint({ ...maxed, balance: 0n }), 'The 357.14 TACD you owe holds all your TAC: the vault has to stay at 350%. You hold 0 TACD. To close it you need 357.15 more TACD; the debt includes the borrow fee.');
});
test('a debt at the smallest one cannot be repaid in part, so only what closing takes is said', () => {
  const h = M.lockedHint({ ...base, collateral: 400n * E, debt: 100n * E, balance: 99n * E });
  assert.equal(h, 'The 100 TACD you owe holds all your TAC: the vault has to stay at 350%. You hold 99 TACD. To close it you need 1 more TACD; the debt includes the borrow fee.');
  assert.doesNotMatch(h, /Repay up to/);
});
test('a part that would free nothing is not offered (the vault is under its line and the wallet holds little)', () => {
  const h = M.lockedHint({ ...base, collateral: 1400n * E, debt: 400n * E, balance: 20n * E });
  assert.doesNotMatch(h, /take out/);
  assert.match(h, /You hold 20 TACD\. To close it you need 380 more TACD/);
});
test('the amounts follow the vault\'s own places: four for the ether vault', () => {
  const eth = { collateral: 5n * E, debt: 12345n * 10n ** 14n, balance: 1000n * 10n ** 14n, minDebt: E / 25n, pB: E / 2n, mint: 35000n, mintText: '350%', dp: 4, sym: 'TACE' };   // 5 TAC at 0.5 TACE: room for 0.5 owed at 350%... the debt is 1.2345
  const h = M.lockedHint(eth);
  assert.match(h, /^The 1\.2345 TACE you owe holds all your TAC/);
  assert.match(h, /To close it you need 1\.1345 more TACE;/);
});
